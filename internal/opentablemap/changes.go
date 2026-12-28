package opentablemap

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// Shared by all boards. Only committed changes are cached, under dungeonStore.mu.
// A gap (including a legacy PUT or restart) falls back to the existing full GET.
type revisionEntry struct {
	board string
	rev   int
	data  json.RawMessage
}

type changeLog struct {
	entries []revisionEntry
	size    int
}

func (l *changeLog) add(board string, rev int, raw json.RawMessage) {
	if len(raw) == 0 || len(board)+len(raw) > 2<<20 {
		return
	}
	l.entries = append(l.entries, revisionEntry{board, rev, raw})
	l.size += len(board) + len(raw)
	for len(l.entries) > 128 || l.size > 2<<20 {
		l.size -= len(l.entries[0].board) + len(l.entries[0].data)
		l.entries[0] = revisionEntry{}
		l.entries = l.entries[1:]
	}
}

func (l *changeLog) forget(board string) {
	kept := l.entries[:0]
	for _, e := range l.entries {
		if e.board == board {
			l.size -= len(board) + len(e.data)
		} else {
			kept = append(kept, e)
		}
	}
	clear(l.entries[len(kept):])
	l.entries = kept
}

func (s *dungeonStore) serveChanges(db *sql.DB, w http.ResponseWriter, r *http.Request, board string) bool {
	since, err := strconv.Atoi(r.URL.Query().Get("since"))
	if err != nil || since < 0 {
		return false
	}
	s.mu.Lock()
	var rev int
	if board == "" {
		err = db.QueryRowContext(r.Context(), "SELECT rev FROM opentablemap_state WHERE id=1").Scan(&rev)
	} else {
		err = db.QueryRowContext(r.Context(), "SELECT rev FROM otm_dungeons WHERE id=?", board).Scan(&rev)
	}
	batches := []json.RawMessage{}
	next := since
	for _, e := range s.changes.entries {
		if e.board == board && e.rev == next+1 {
			batches = append(batches, e.data)
			next++
		}
	}
	s.mu.Unlock()
	if err != nil || next != rev {
		return false
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(document{"rev": rev, "batches": batches})
	return true
}

// The wire format uses the same field names and {id} selectors as undo.
// Absent "after" deletes a field. JSON null is a value (e.g. draft).
type worldPatch struct {
	Rev     *int       `json:"rev"`
	Token   string     `json:"token"`
	Changes []document `json:"changes"`
}

func (s *dungeonStore) serveWorldPatch(db *sql.DB, w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Map-Write") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		http.Error(w, "Forbidden", 403)
		return
	}
	var p worldPatch
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20))
	d.UseNumber()
	if d.Decode(&p) != nil || d.Decode(new(any)) != io.EOF || p.Rev == nil || *p.Rev < 0 || p.Token == "" || len(p.Token) > 128 || len(p.Changes) == 0 {
		http.Error(w, "Invalid patch", 400)
		return
	}
	code := s.patchWorld(db, p)
	if code != 200 {
		http.Error(w, http.StatusText(code), code)
		return
	}
	json.NewEncoder(w).Encode(document{"rev": *p.Rev + 1})
}

func (s *dungeonStore) patchWorld(db *sql.DB, p worldPatch) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	var raw string
	err := db.QueryRow("SELECT body FROM opentablemap_state WHERE id=1 AND rev=?", *p.Rev).Scan(&raw)
	if err == sql.ErrNoRows {
		return 409
	}
	if err != nil {
		return 500
	}
	var body map[string]any
	d := json.NewDecoder(strings.NewReader(raw))
	d.UseNumber()
	if d.Decode(&body) != nil || body == nil {
		return 500
	}
	// Applying later paths may mutate containers inserted by earlier operations.
	batch, err := json.Marshal(p)
	if err != nil {
		return 400
	}
	for _, c := range p.Changes {
		path, _ := c["path"].([]any)
		if len(path) == 0 || len(path) > 64 || path[0] == "dungeons" {
			return 400
		}
		after, set := c["after"]
		if _, ok := editWorld(body, path, after, set); !ok {
			return 400
		}
	}
	data, err := json.Marshal(body)
	if err != nil {
		return 400
	}
	if len(data) > 32<<20 {
		return 413
	}
	res, err := db.Exec("UPDATE opentablemap_state SET rev=rev+1,body=? WHERE id=1 AND rev=?", string(data), *p.Rev)
	if err != nil {
		return 500
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 500
	}
	if n != 1 {
		return 409
	}
	s.changes.add("", *p.Rev+1, batch)
	s.events.notify()
	return 200
}

func editWorld(value any, path []any, after any, set bool) (any, bool) {
	switch v := value.(type) {
	case map[string]any:
		k, ok := path[0].(string)
		if !ok || k == "__proto__" || k == "constructor" || k == "prototype" {
			return nil, false
		}
		if len(path) > 1 {
			child, ok := editWorld(v[k], path[1:], after, set)
			if !ok {
				return nil, false
			}
			v[k] = child
		} else if set {
			v[k] = after
		} else {
			delete(v, k)
		}
		return v, true
	case []any:
		key, _ := path[0].(map[string]any)
		if key["order"] == true && len(path) == 1 {
			ids, ok := after.([]any)
			if !ok || len(ids) != len(v) {
				return nil, false
			}
			items := make(map[string]any, len(v))
			for _, item := range v {
				obj, _ := item.(map[string]any)
				id, ok := obj["id"].(string)
				if !ok {
					return nil, false
				}
				items[id] = item
			}
			for i, x := range ids {
				id, ok := x.(string)
				if !ok || items[id] == nil {
					return nil, false
				}
				v[i] = items[id]
				delete(items, id)
			}
			return v, true
		}
		id, ok := key["id"].(string)
		if !ok {
			return nil, false
		}
		for i, item := range v {
			obj, _ := item.(map[string]any)
			if obj["id"] != id {
				continue
			}
			if len(path) > 1 {
				_, ok := editWorld(obj, path[1:], after, set)
				return v, ok && obj["id"] == id
			}
			if !set {
				return append(v[:i], v[i+1:]...), true
			}
			return nil, false
		}
		obj, _ := after.(map[string]any)
		if len(path) == 1 && set && obj["id"] == id {
			return append(v, after), true
		}
	}
	return nil, false
}
