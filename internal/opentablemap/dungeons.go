package opentablemap

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
)

type document map[string]any
type dungeonChange struct {
	Kind string   `json:"kind"`
	ID   string   `json:"id"`
	Body document `json:"body"`
	Text *string  `json:"text,omitempty"`
}
type dungeonPatch struct {
	Rev     int             `json:"rev"`
	Changes []dungeonChange `json:"changes"`
}

const dungeonSchema = `
CREATE TABLE IF NOT EXISTS otm_dungeons(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, name TEXT NOT NULL, image TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS otm_background ON otm_dungeons(image);
CREATE TABLE IF NOT EXISTS otm_parts(
 dungeon TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, ref TEXT,
 PRIMARY KEY(dungeon,kind,id));
CREATE INDEX IF NOT EXISTS otm_part_refs ON otm_parts(dungeon,ref);
CREATE TABLE IF NOT EXISTS otm_descriptions(
 dungeon TEXT NOT NULL, ref TEXT NOT NULL, description TEXT NOT NULL, PRIMARY KEY(dungeon,ref));
CREATE INDEX IF NOT EXISTS otm_part_bytes ON otm_parts(dungeon,kind,length(CAST(body AS BLOB)));
CREATE INDEX IF NOT EXISTS otm_text_bytes ON otm_descriptions(dungeon,ref,length(CAST(description AS BLOB)));
CREATE TABLE IF NOT EXISTS otm_catalog(id INTEGER PRIMARY KEY, rev INTEGER NOT NULL);
INSERT OR IGNORE INTO otm_catalog VALUES(1,0),(2,0);
CREATE TABLE IF NOT EXISTS otm_templates(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL);`

func decodeDocument(data []byte) (document, error) {
	var d document
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	err := dec.Decode(&d)
	return d, err
}

func descriptionOwner(kind string, part document) document {
	if kind == "objects" {
		note, _ := part["note"].(map[string]any)
		return note
	}
	return part
}

// Keep descriptions immutable so undo and duplicated icons can reuse a reference.
func writePart(tx *sql.Tx, dungeon string, c dungeonChange) error {
	var ref any
	owner := descriptionOwner(c.Kind, c.Body)
	if desc, ok := owner["description"].(map[string]any); ok {
		key, _ := desc["ref"].(string)
		if key == "" || len(key) > 128 {
			return errInvalidPart
		}
		ref = key
		if c.Text != nil {
			if _, err := tx.Exec("INSERT INTO otm_descriptions VALUES(?,?,?)", dungeon, key, *c.Text); err != nil {
				return err
			}
		} else {
			var n int
			if err := tx.QueryRow("SELECT 1 FROM otm_descriptions WHERE dungeon=? AND ref=?", dungeon, key).Scan(&n); err != nil {
				return errInvalidPart
			}
		}
	} else if c.Text != nil || owner["description"] != nil {
		return errInvalidPart
	}
	raw, err := json.Marshal(c.Body)
	if err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO otm_parts VALUES(?,?,?,?,?)
 ON CONFLICT(dungeon,kind,id) DO UPDATE SET body=excluded.body,ref=excluded.ref`, dungeon, c.Kind, c.ID, string(raw), ref)
	return err
}

var errInvalidPart = errors.New("invalid dungeon record")

// The absence of the old array is the migration marker. DDL and data move together.
func migrateDungeons(db *sql.DB, raw []byte) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(dungeonSchema); err != nil {
		return err
	}
	var world map[string]json.RawMessage
	if err = json.Unmarshal(raw, &world); err != nil {
		return err
	}
	if old, ok := world["dungeons"]; ok {
		var list []json.RawMessage
		if err = json.Unmarshal(old, &list); err != nil {
			return err
		}
		for _, item := range list {
			d, e := decodeDocument(item)
			if e != nil {
				return e
			}
			id, _ := d["id"].(string)
			if id == "" {
				return errInvalidPart
			}
			if _, err = tx.Exec("INSERT INTO otm_dungeons VALUES(?,1,?,?)", id, d["name"], d["image"]); err != nil {
				return err
			}
			migrate := func(kind string, part document) error {
				key, _ := part["id"].(string)
				if key == "" {
					return errInvalidPart
				}
				c := dungeonChange{Kind: kind, ID: key, Body: part}
				owner := descriptionOwner(kind, part)
				if text, ok := owner["description"].(string); ok {
					owner["description"] = map[string]any{"ref": rand.Text()}
					c.Text = &text
				}
				return writePart(tx, id, c)
			}
			for _, kind := range []string{"objects", "types", "geometry"} {
				if d[kind] == nil {
					continue
				}
				items, ok := d[kind].([]any)
				if !ok {
					return errInvalidPart
				}
				seen := map[string]bool{}
				for _, v := range items {
					p, _ := v.(map[string]any)
					key, _ := p["id"].(string)
					if seen[key] {
						return errInvalidPart
					}
					seen[key] = true
					if err = migrate(kind, p); err != nil {
						return err
					}
				}
				delete(d, kind)
			}
			if err = migrate("meta", d); err != nil {
				return err
			}
		}
		delete(world, "dungeons")
		body, e := json.Marshal(world)
		if e != nil {
			return e
		}
		if _, err = tx.Exec("UPDATE opentablemap_state SET rev=rev+1,body=? WHERE id=1", string(body)); err != nil {
			return err
		}
	}
	// No in-memory undo stacks survive a server restart reliably.
	if _, err = tx.Exec(`DELETE FROM otm_descriptions AS t WHERE NOT EXISTS
 (SELECT 1 FROM otm_parts p WHERE p.dungeon=t.dungeon AND p.ref=t.ref)`); err != nil {
		return err
	}
	return tx.Commit()
}

func dungeonRefs(db *sql.DB, refs map[string]bool) error {
	var exists bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='otm_dungeons')").Scan(&exists); err != nil || !exists {
		return err
	}
	rows, err := db.Query("SELECT DISTINCT image FROM otm_dungeons WHERE image <> ''")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			return err
		}
		refs[key] = true
	}
	return rows.Err()
}

func loadDungeon(db *sql.DB, id string) (document, error) {
	tx, e := db.Begin()
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var rev int
	if e = tx.QueryRow("SELECT rev FROM otm_dungeons WHERE id=?", id).Scan(&rev); e != nil {
		return nil, e
	}
	rows, e := tx.Query("SELECT kind,body FROM otm_parts WHERE dungeon=? ORDER BY rowid", id)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	var meta map[string]json.RawMessage
	parts := map[string][]json.RawMessage{"objects": {}, "types": {}, "geometry": {}, "rooms": {}}
	for rows.Next() {
		var kind string
		var raw []byte
		if e = rows.Scan(&kind, &raw); e != nil {
			return nil, e
		}
		if kind == "meta" {
			if e = json.Unmarshal(raw, &meta); e != nil {
				return nil, e
			}
		} else {
			parts[kind] = append(parts[kind], raw)
		}
	}
	if e = rows.Err(); e != nil {
		return nil, e
	}
	if meta == nil {
		return nil, errInvalidPart
	}
	for k, v := range parts {
		meta[k], e = json.Marshal(v)
		if e != nil {
			return nil, e
		}
	}
	used, _, _, err := dungeonUsage(tx, id)
	return document{"rev": rev, "body": meta, "bytes": used}, err
}

var errConflict = errors.New("revision conflict")

// Room coordinates are inclusive horizontal runs [row, first column, last column].
func validRoom(body document) bool {
	name, _ := body["name"].(string)
	number, _ := body["number"].(json.Number)
	n, err := number.Int64()
	rows, _ := body["rows"].([]any)
	if err != nil || n < 1 || strings.TrimSpace(name) == "" || len(rows) == 0 {
		return false
	}
	for _, raw := range rows {
		row, _ := raw.([]any)
		if len(row) != 3 {
			return false
		}
		var run [3]int64
		for i, v := range row {
			coord, _ := v.(json.Number)
			run[i], err = coord.Int64()
			if err != nil {
				return false
			}
		}
		if run[1] > run[2] {
			return false
		}
	}
	return true
}

func (s *dungeonStore) patchDungeon(db *sql.DB, id string, p dungeonPatch) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var old string
	var rev int
	err = tx.QueryRow("SELECT rev,image FROM otm_dungeons WHERE id=?", id).Scan(&rev, &old)
	if err != nil && err != sql.ErrNoRows {
		return 0, err
	}
	if p.Rev != rev {
		return 0, errConflict
	}
	image := old
	seen := map[[2]string]bool{}
	for _, c := range p.Changes {
		key := [2]string{c.Kind, c.ID}
		if c.ID == "" || seen[key] || c.Body != nil && c.Body["id"] != c.ID {
			return 0, errInvalidPart
		}
		seen[key] = true
		if err := checkDungeonChange(tx, id, c); err != nil {
			return 0, err
		}
		switch c.Kind {
		case "meta":
			if c.ID != id || c.Body["objects"] != nil || c.Body["types"] != nil || c.Body["geometry"] != nil || c.Body["rooms"] != nil {
				return 0, errInvalidPart
			}
			name, _ := c.Body["name"].(string)
			background, ok := c.Body["image"].(string)
			if !ok || strings.TrimSpace(name) == "" {
				return 0, errInvalidPart
			}
			image = background
			if image == "" {
				// Blank boards have no file. An existing image cannot be removed by omitting it.
				if old != "" {
					return 0, errInvalidPart
				}
				for _, field := range []string{"width", "height"} {
					n, _ := c.Body[field].(json.Number)
					size, e := n.Int64()
					if e != nil || size < 1 || size > 32768 {
						return 0, errInvalidPart
					}
				}
			} else if _, _, e := s.path(image); e != nil {
				return 0, errInvalidPart
			}
			_, err = tx.Exec(`INSERT INTO otm_dungeons VALUES(?,0,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,image=excluded.image`, id, name, image)
			if err != nil {
				return 0, err
			}
			if _, err = tx.Exec("UPDATE otm_catalog SET rev=rev+1 WHERE id=1"); err != nil {
				return 0, err
			}
		case "rooms":
			if c.Body != nil && !validRoom(c.Body) {
				return 0, errInvalidPart
			}
		case "objects", "types", "geometry":
		default:
			return 0, errInvalidPart
		}
		if c.Body == nil {
			_, err = tx.Exec("DELETE FROM otm_parts WHERE dungeon=? AND kind=? AND id=?", id, c.Kind, c.ID)
		} else {
			err = writePart(tx, id, c)
		}
		if err != nil {
			return 0, err
		}
	}
	if len(seen) == 0 || rev == 0 && !seen[[2]string{"meta", id}] {
		return 0, errInvalidPart
	}
	used, rooms, objects, err := dungeonUsage(tx, id)
	if err != nil {
		return 0, err
	}
	switch {
	case rooms > 300:
		return 0, fmt.Errorf("%w. Не более 300 комнат", errDungeonLimit)
	case objects > 2000:
		return 0, fmt.Errorf("%w. Не более 2 000 объектов", errDungeonLimit)
	case used > dungeonDataLimit:
		return 0, fmt.Errorf("%w. Данные карты — до 10 МиБ", errDungeonLimit)
	}
	res, err := tx.Exec("UPDATE otm_dungeons SET rev=rev+1 WHERE id=? AND rev=?", id, rev)
	if err != nil {
		return 0, err
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return 0, errConflict
	}
	if err = tx.Commit(); err != nil {
		return 0, err
	}
	// Observers fetch descriptions lazily by reference, as with a full GET.
	for i := range p.Changes {
		p.Changes[i].Text = nil
	}
	batch, _ := json.Marshal(document{"changes": p.Changes, "bytes": used})
	s.changes.add(id, rev+1, batch)
	s.events.notify()
	if image != old {
		s.removeUnusedImage(db, old)
	}
	return used, nil
}

// Call under s.mu after committing the change to the background references.
func (s *dungeonStore) removeUnusedImage(db *sql.DB, key string) {
	if key == "" {
		return
	}
	var used bool
	if db.QueryRow("SELECT EXISTS(SELECT 1 FROM otm_dungeons WHERE image=?)", key).Scan(&used) == nil && !used {
		if path, _, e := s.path(key); e == nil {
			os.Remove(path)
		}
	}
}

func (s *dungeonStore) deleteDungeon(db *sql.DB, id string, rev int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var image string
	err = tx.QueryRow("DELETE FROM otm_dungeons WHERE id=? AND rev=? RETURNING image", id, rev).Scan(&image)
	if err == sql.ErrNoRows {
		return errConflict
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM otm_parts WHERE dungeon=?", id); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM otm_descriptions WHERE dungeon=?", id); err != nil {
		return err
	}
	if _, err = tx.Exec("UPDATE otm_catalog SET rev=rev+1 WHERE id=1"); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.changes.forget(id)
	s.events.notify()
	s.removeUnusedImage(db, image)
	return nil
}

func dungeonList(db *sql.DB) ([]document, error) {
	rows, err := db.Query("SELECT id,name FROM otm_dungeons ORDER BY rowid")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []document{}
	for rows.Next() {
		var id, name string
		if err = rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		list = append(list, document{"id": id, "name": name})
	}
	return list, rows.Err()
}

func (s *dungeonStore) serveDungeon(db *sql.DB, w http.ResponseWriter, r *http.Request) {
	id, ref := r.URL.Query().Get("id"), r.URL.Query().Get("ref")
	var result any
	var err error
	switch r.Method {
	case "GET":
		switch {
		case id == "":
			result, err = dungeonList(db)
		case ref != "":
			var text string
			err = db.QueryRow("SELECT description FROM otm_descriptions WHERE dungeon=? AND ref=?", id, ref).Scan(&text)
			result = text
		default:
			if s.serveChanges(db, w, r, id) {
				return
			}
			result, err = loadDungeon(db, id)
		}
	case "DELETE":
		if r.Header.Get("X-Map-Write") != "1" {
			http.Error(w, "Forbidden", 403)
			return
		}
		rev, e := strconv.Atoi(r.URL.Query().Get("rev"))
		if id == "" || e != nil || rev < 1 {
			http.Error(w, "Invalid revision", 400)
			return
		}
		err = s.deleteDungeon(db, id, rev)
		if err == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
	case "PATCH":
		if r.Header.Get("X-Map-Write") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "Forbidden", 403)
			return
		}
		var p dungeonPatch
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
		dec.UseNumber()
		decodeErr := dec.Decode(&p)
		var tooLarge *http.MaxBytesError
		if errors.As(decodeErr, &tooLarge) {
			http.Error(w, "Слишком много изменений за один раз", http.StatusRequestEntityTooLarge)
			return
		}
		if id == "" || len(id) > 256 || decodeErr != nil || dec.Decode(new(any)) != io.EOF {
			http.Error(w, "Invalid patch", 400)
			return
		}
		var used int
		used, err = s.patchDungeon(db, id, p)
		if errors.Is(err, errDungeonLimit) {
			http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
			return
		}
		result = document{"rev": p.Rev + 1, "bytes": used}
	default:
		http.Error(w, "Method", 405)
		return
	}
	switch err {
	case nil:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(result)
	case errConflict:
		http.Error(w, "Conflict", 409)
	case errInvalidPart:
		http.Error(w, "Invalid record", 400)
	case sql.ErrNoRows:
		http.NotFound(w, r)
	default:
		http.Error(w, "DB error", 500)
	}
}

func revisions(ctx context.Context, db *sql.DB, id string) (string, error) {
	var world, catalog, dungeon, templates int
	err := db.QueryRowContext(ctx, `SELECT rev,(SELECT rev FROM otm_catalog WHERE id=1),
 COALESCE((SELECT rev FROM otm_dungeons WHERE id=?),0),(SELECT rev FROM otm_catalog WHERE id=2) FROM opentablemap_state WHERE id=1`, id).Scan(&world, &catalog, &dungeon, &templates)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(document{"world": world, "catalog": catalog, "templates": templates, "id": id, "rev": dungeon})
	return string(data), err
}
