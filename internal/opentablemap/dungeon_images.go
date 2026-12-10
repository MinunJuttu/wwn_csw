package opentablemap

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const dungeonMaxBytes = 100 << 20
const dungeonMaxPixels = 32000000

type dungeonStore struct {
	dir    string
	mu     sync.Mutex // serializes state updates and publication/deletion of files
	upload chan struct{}
}

// State continues to use the original 64-character image identifier, so no
// coordinate changes or JSON migration are necessary.
func imageRefs(body []byte) (map[string]bool, error) {
	var v struct {
		Dungeons []struct {
			Image string `json:"image"`
		} `json:"dungeons"`
	}
	if err := json.Unmarshal(body, &v); err != nil {
		return nil, err
	}
	refs := map[string]bool{}
	for _, d := range v.Dungeons {
		if !validImageID(d.Image) {
			return nil, fmt.Errorf("invalid dungeon image identifier")
		}
		refs[d.Image] = true
	}
	return refs, nil
}
func validImageID(key string) bool {
	if len(key) != 64 || strings.ToLower(key) != key {
		return false
	}
	_, err := hex.DecodeString(key)
	return err == nil
}
func (s *dungeonStore) path(key string) (string, string, error) {
	if !validImageID(key) {
		return "", "", os.ErrNotExist
	}
	for _, ext := range []string{"png", "jpeg"} {
		p := filepath.Join(s.dir, key+"."+ext)
		fi, err := os.Lstat(p)
		if err == nil {
			if !fi.Mode().IsRegular() {
				return "", "", fmt.Errorf("not a regular image file")
			}
			return p, "image/" + ext, nil
		}
		if !os.IsNotExist(err) {
			return "", "", err
		}
	}
	return "", "", os.ErrNotExist
}
func syncDirectory(dir string) error {
	f, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer f.Close()
	return f.Sync()
}

func newDungeonStore(db *sql.DB) (*dungeonStore, error) {
	dir := os.Getenv("OPENTABLEMAP_DUNGEON_DIR")
	if dir == "" {
		dir = filepath.Join("data", "opentablemap_dungeons")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	s := &dungeonStore{dir: dir, upload: make(chan struct{}, 1)}
	var body []byte
	if err := db.QueryRow(`SELECT body FROM opentablemap_state WHERE id=1`).Scan(&body); err != nil {
		return nil, err
	}
	refs, err := imageRefs(body)
	if err != nil {
		return nil, err
	}
	var legacy int
	if err = db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='opentablemap_images'`).Scan(&legacy); err != nil {
		return nil, err
	}
	// Only migrate images actually referenced by saved dungeons. The old table
	// remains untouched until every required image has been written and synced.
	for key := range refs {
		if _, _, e := s.path(key); e == nil {
			continue
		} else if !os.IsNotExist(e) {
			return nil, e
		}
		if legacy == 0 {
			return nil, fmt.Errorf("missing dungeon image %s", key)
		}
		var mime string
		var data []byte
		if e := db.QueryRow(`SELECT mime,data FROM opentablemap_images WHERE id=?`, key).Scan(&mime, &data); e != nil {
			return nil, fmt.Errorf("migrate %s: %w", key, e)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != key {
			return nil, fmt.Errorf("legacy image checksum mismatch: %s", key)
		}
		cfg, format, e := image.DecodeConfig(bytes.NewReader(data))
		if e != nil || cfg.Width <= 0 || cfg.Height <= 0 || (format != "png" && format != "jpeg") || mime != "image/"+format {
			return nil, fmt.Errorf("invalid legacy image %s", key)
		}
		if e = s.writeLegacy(key, format, data); e != nil {
			return nil, e
		}
	}
	if legacy != 0 {
		if err = syncDirectory(dir); err != nil {
			return nil, err
		}
		if _, err = db.Exec(`DROP TABLE opentablemap_images`); err != nil {
			return nil, err
		}
		log.Print("opentablemap: legacy dungeon images migrated; SQLite free pages can be reclaimed with VACUUM offline")
	}
	// No upload can be in flight during initialization. Reclaim stale staging
	// files and orphaned backgrounds (e.g. crash between upload and state save).
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, f := range entries {
		if !f.Type().IsRegular() {
			continue
		}
		name := f.Name()
		ext := filepath.Ext(name)
		key := strings.TrimSuffix(name, ext)
		if (validImageID(key) && (ext == ".png" || ext == ".jpeg") && !refs[key]) || strings.HasPrefix(name, ".upload-") {
			if e := os.Remove(filepath.Join(dir, name)); e != nil {
				log.Printf("opentablemap: cleanup %s: %v", name, e)
			}
		}
	}
	return s, nil
}
func (s *dungeonStore) writeLegacy(key, format string, data []byte) error {
	f, e := os.CreateTemp(s.dir, ".upload-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, e = f.Write(data); e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return os.Rename(f.Name(), filepath.Join(s.dir, key+"."+format))
}
func (s *dungeonStore) updateState(db *sql.DB, rev int, body []byte) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var old []byte
	var current int
	if e := db.QueryRow(`SELECT rev,body FROM opentablemap_state WHERE id=1`).Scan(&current, &old); e != nil {
		return 0, e
	}
	if current != rev {
		return 0, nil
	}
	before, e := imageRefs(old)
	if e != nil {
		return 0, e
	}
	after, e := imageRefs(body)
	if e != nil {
		return 0, e
	}
	for key := range after {
		if _, _, e = s.path(key); e != nil {
			return 0, fmt.Errorf("dungeon background missing; reload before saving")
		}
	}
	res, e := db.Exec(`UPDATE opentablemap_state SET rev=rev+1,body=? WHERE id=1 AND rev=?`, string(body), rev)
	if e != nil {
		return 0, e
	}
	n, e := res.RowsAffected()
	if e != nil || n != 1 {
		return n, e
	}
	// SQLite committed first. Only images no longer referenced by any dungeon
	// are removed; failed/conflicting saves cannot delete the old background.
	for key := range before {
		if after[key] {
			continue
		}
		p, _, e := s.path(key)
		if e == nil {
			e = os.Remove(p)
		}
		if e != nil && !os.IsNotExist(e) {
			log.Printf("opentablemap: cannot remove old dungeon image %s: %v", key, e)
		}
	}
	return n, nil
}
func (s *dungeonStore) serve(w http.ResponseWriter, r *http.Request, path string) {
	const prefix = "/api/dungeon-image"
	if path == prefix {
		if r.Method != "POST" {
			http.Error(w, "Method", 405)
			return
		}
		if r.Header.Get("X-Map-Write") != "1" || r.Header.Get("Content-Type") != "application/octet-stream" {
			http.Error(w, "Forbidden", 403)
			return
		}
		select {
		case s.upload <- struct{}{}:
			defer func() { <-s.upload }()
		default:
			http.Error(w, "Another image upload is in progress; retry", 429)
			return
		}
		if r.ContentLength > dungeonMaxBytes {
			http.Error(w, "Image exceeds 100 MiB", 413)
			return
		}
		f, e := os.CreateTemp(s.dir, ".upload-")
		if e != nil {
			http.Error(w, "Cannot create image file", 500)
			return
		}
		defer os.Remove(f.Name())
		defer f.Close()
		hash := sha256.New()
		_, e = io.Copy(io.MultiWriter(f, hash), http.MaxBytesReader(w, r.Body, dungeonMaxBytes))
		if e != nil {
			if _, ok := e.(*http.MaxBytesError); ok {
				http.Error(w, "Image exceeds 100 MiB", 413)
			} else {
				http.Error(w, "Upload failed", 500)
			}
			return
		}
		if _, e = f.Seek(0, io.SeekStart); e != nil {
			http.Error(w, "File error", 500)
			return
		}
		cfg, format, e := image.DecodeConfig(f)
		if e != nil || (format != "png" && format != "jpeg") || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32768 || cfg.Height > 32768 || int64(cfg.Width)*int64(cfg.Height) > dungeonMaxPixels {
			http.Error(w, "Only PNG/JPEG, up to 32 million pixels", 400)
			return
		}
		if _, e = f.Seek(0, io.SeekStart); e != nil {
			http.Error(w, "File error", 500)
			return
		}
		if _, _, e = image.Decode(f); e != nil {
			http.Error(w, "Invalid image", 400)
			return
		}
		if e = f.Sync(); e != nil {
			http.Error(w, "File sync failed", 500)
			return
		}
		if e = f.Close(); e != nil {
			http.Error(w, "File close failed", 500)
			return
		}
		key := hex.EncodeToString(hash.Sum(nil))
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, _, e = s.path(key); os.IsNotExist(e) {
			e = os.Rename(f.Name(), filepath.Join(s.dir, key+"."+format))
			if e == nil {
				e = syncDirectory(s.dir)
			}
		}
		if e != nil {
			http.Error(w, "Cannot save image", 500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"image": key, "width": cfg.Width, "height": cfg.Height})
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "Method", 405)
		return
	}
	key := strings.TrimPrefix(path, prefix+"/")
	s.mu.Lock()
	p, mime, e := s.path(key)
	if e != nil {
		s.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	f, e := os.Open(p)
	s.mu.Unlock()
	if e != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "image", time.Time{}, f)
}
