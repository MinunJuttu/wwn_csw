package opentablemap

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

type templateEntry struct {
	ID   string          `json:"id"`
	Name string          `json:"name"`
	Rev  int             `json:"rev"`
	Body json.RawMessage `json:"body,omitempty"`
}

func listTemplates(db *sql.DB) ([]templateEntry, error) {
	rows, err := db.Query("SELECT id,name,rev FROM otm_templates ORDER BY name,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []templateEntry{}
	for rows.Next() {
		var item templateEntry
		if err := rows.Scan(&item.ID, &item.Name, &item.Rev); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// Coordinates are relative to the selected rectangle. Only edges may sit on
// the far boundary. Bound the total room area before the client expands runs.
func validTemplate(raw json.RawMessage) bool {
	var data struct {
		Width, Height int
		Tiles         [][]int
		Parts         []struct {
			Kind, Axis string
			X, Y       int
		}
		Objects []struct {
			Kind, Path string
			X, Y, Size float64
		}
		Rooms []struct {
			ID, Name, Description string
			Number                int
			Rows                  [][]int
		}
	}
	if json.Unmarshal(raw, &data) != nil {
		return false
	}
	w, h := data.Width, data.Height
	if w < 1 || h < 1 || w > 40000/h || data.Tiles == nil || data.Parts == nil || data.Objects == nil || data.Rooms == nil || len(data.Tiles)+len(data.Parts)+len(data.Objects)+len(data.Rooms) == 0 {
		return false
	}
	for _, cell := range data.Tiles {
		if len(cell) != 3 || cell[0] < 0 || cell[0] >= w || cell[1] < 0 || cell[1] >= h || cell[2] < 1 || cell[2] > 7 {
			return false
		}
	}
	for _, part := range data.Parts {
		if part.X < 0 || part.Y < 0 || part.X > w || part.Y > h {
			return false
		}
		switch part.Kind {
		case "stairs":
			if part.X == w || part.Y == h {
				return false
			}
		case "door", "wall":
			if !(part.Axis == "v" && part.Y < h || part.Axis == "h" && part.X < w) {
				return false
			}
		default:
			return false
		}
	}
	for _, obj := range data.Objects {
		if obj.X < 0 || obj.Y < 0 || obj.X >= float64(w) || obj.Y >= float64(h) || obj.Size <= 0 {
			return false
		}
		if obj.Kind != "text" && !(obj.Kind == "icon" && obj.Path != "") {
			return false
		}
	}
	occupied := make([]bool, w*h)
	for _, room := range data.Rooms {
		if room.ID == "" || room.Number < 1 || strings.TrimSpace(room.Name) == "" || len(room.Rows) == 0 {
			return false
		}
		if room.Description != "" {
			var fields map[string]string
			if json.Unmarshal([]byte(room.Description), &fields) != nil || fields == nil {
				return false
			}
		}
		for _, row := range room.Rows {
			if len(row) != 3 || row[0] < 0 || row[0] >= h || row[1] < 0 || row[2] >= w || row[1] > row[2] {
				return false
			}
			for x := row[1]; x <= row[2]; x++ {
				i := row[0]*w + x
				if occupied[i] {
					return false
				}
				occupied[i] = true
			}
		}
	}
	return true
}

func changeTemplate(db *sql.DB, method string, t *templateEntry) error {
	t.Name = strings.TrimSpace(t.Name)
	if method != "DELETE" && t.Name == "" {
		return errInvalidPart
	}
	if method == "POST" {
		if !validTemplate(t.Body) {
			return errInvalidPart
		}
		t.ID = rand.Text()
		t.Rev = 0
	} else if t.ID == "" || t.Rev < 1 {
		return errInvalidPart
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var result sql.Result
	switch method {
	case "POST":
		result, err = tx.Exec("INSERT INTO otm_templates VALUES(?,?,1,?)", t.ID, t.Name, string(t.Body))
	case "PATCH":
		result, err = tx.Exec("UPDATE otm_templates SET name=?,rev=rev+1 WHERE id=? AND rev=?", t.Name, t.ID, t.Rev)
	case "DELETE":
		result, err = tx.Exec("DELETE FROM otm_templates WHERE id=? AND rev=?", t.ID, t.Rev)
	}
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil {
		return err
	} else if count != 1 {
		return errConflict
	}
	// Catalog 2 notifies other masters without changing the open dungeon's revision.
	if _, err = tx.Exec("UPDATE otm_catalog SET rev=rev+1 WHERE id=2"); err != nil {
		return err
	}
	t.Rev++
	t.Body = nil
	return tx.Commit()
}

func (s *dungeonStore) serveTemplates(db *sql.DB, w http.ResponseWriter, r *http.Request) {
	var item templateEntry
	var err error
	var result any = &item
	switch r.Method {
	case "GET":
		item.ID = r.URL.Query().Get("id")
		if item.ID == "" {
			result, err = listTemplates(db)
		} else {
			var raw []byte
			err = db.QueryRow("SELECT name,rev,body FROM otm_templates WHERE id=?", item.ID).Scan(&item.Name, &item.Rev, &raw)
			item.Body = raw
		}
	case "POST", "PATCH", "DELETE":
		if r.Header.Get("X-Map-Write") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "Forbidden", 403)
			return
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 10<<20))
		if dec.Decode(&item) != nil || dec.Decode(new(any)) != io.EOF {
			err = errInvalidPart
		} else {
			err = changeTemplate(db, r.Method, &item)
			if err == nil {
				s.events.notify()
			}
		}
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
		http.Error(w, "Invalid template", 400)
	case sql.ErrNoRows:
		http.NotFound(w, r)
	default:
		http.Error(w, "DB error", 500)
	}
}
