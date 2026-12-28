package opentablemap

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

func assetAllowed(rel string) bool {
	kind, _, _ := strings.Cut(rel, "/")
	ext := strings.ToLower(filepath.Ext(rel))
	switch kind {
	case "icons":
		return ext == ".svg"
	case "dungeons":
		return ext == ".svg" || ext == ".png" || ext == ".webp"
	case "fonts":
		return ext == ".woff2" || ext == ".ttf" || ext == ".otf"
	}
	return rel == "map.png"
}

// Use the filesystem change time where available. Copies that preserve mtime
// and size must still invalidate the URL of an immutable asset.
func assetVersion(info fs.FileInfo) string {
	return fmt.Sprintf("%x-%x", assetChangeTime(info), info.Size())
}

// The legacy response remains available to tabs running the previous app.js.
// Each new section lists each path just once, in the original traversal order.
type assetEntry [2]string

type assetCache struct {
	root  string
	mu    sync.Mutex
	files map[string]staticFile
	watch *assetWatch
}

func (c *assetCache) serve(w http.ResponseWriter, r *http.Request) {
	section := r.URL.Query().Get("section")
	if section != "" && section != "world" && section != "dungeons" {
		http.NotFound(w, r)
		return
	}
	file, err := c.lookup(section)
	if err != nil {
		http.Error(w, "Asset catalog unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	file.serve(w, r, "assets.json")
}

func (c *assetCache) lookup(section string) (staticFile, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.watch == nil || c.watch.changed() {
		if c.watch != nil {
			c.watch.close()
			c.watch = nil
		}
		watch := newAssetWatch(c.root)
		files, err := buildCatalog(c.root, watch)
		if err != nil {
			watch.close()
			return staticFile{}, err
		}
		c.files, c.watch = files, watch
	}
	return c.files[section], nil
}

func buildCatalog(root string, watch *assetWatch) (map[string]staticFile, error) {
	versions := map[string]string{}
	legacy := map[string]any{"versions": versions}
	world, dungeons := []assetEntry{}, []assetEntry{}
	if info, err := os.Stat(filepath.Join(root, "map.png")); err == nil && info.Mode().IsRegular() {
		world = append(world, assetEntry{"map.png", assetVersion(info)})
	}
	for _, kind := range []string{"icons", "fonts", "dungeons"} {
		paths := []string{}
		dir := filepath.Join(root, kind)
		err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				if p == dir && os.IsNotExist(err) {
					return nil
				}
				return err
			}
			if d.IsDir() {
				if kind == "dungeons" && p == filepath.Join(dir, "ends") {
					return filepath.SkipDir
				}
				watch.addDir(p)
				return nil
			}
			if !d.Type().IsRegular() {
				return nil
			}
			path, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			rel := filepath.ToSlash(path)
			if !assetAllowed(rel) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			watch.addFile(p, info)
			v := assetVersion(info)
			versions[rel] = v
			if kind == "dungeons" {
				dungeons = append(dungeons, assetEntry{rel, v})
			} else {
				world = append(world, assetEntry{rel, v})
			}
			if !strings.HasPrefix(rel, "dungeons/previews/") {
				paths = append(paths, rel)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		legacy[kind] = paths
	}
	files := make(map[string]staticFile, 3)
	for name, section := range map[string]any{"": legacy, "world": world, "dungeons": dungeons} {
		data, err := json.Marshal(section)
		if err != nil {
			return nil, err
		}
		files[name] = versioned(data)
	}
	return files, nil
}

func serveAsset(w http.ResponseWriter, r *http.Request, root, rel string) {
	if !fs.ValidPath(rel) || !assetAllowed(rel) {
		http.NotFound(w, r)
		return
	}
	file, err := os.OpenInRoot(root, filepath.FromSlash(rel))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	switch strings.ToLower(filepath.Ext(rel)) {
	case ".svg":
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	case ".webp":
		w.Header().Set("Content-Type", "image/webp")
	case ".png":
		w.Header().Set("Content-Type", "image/png")
	}
	if r.URL.Query().Get("v") == assetVersion(info) {
		w.Header().Set("Cache-Control", immutableAsset)
	}
	http.ServeContent(w, r, rel, info.ModTime(), file)
}
