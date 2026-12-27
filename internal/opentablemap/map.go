package opentablemap

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

//go:embed index.html app.js templates.js game.js rooms.js dungeon_editor.js construction.js workspace.js style.css
var assets embed.FS

func Register(mux *http.ServeMux, db *sql.DB) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS opentablemap_state (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL); INSERT OR IGNORE INTO opentablemap_state VALUES(1,0,'{"objects":[],"types":[],"history":[],"draft":null}')`)
	if err != nil {
		return err
	}
	images, err := newDungeonStore(db)
	if err != nil {
		return fmt.Errorf("dungeon images: %w", err)
	}
	root := os.Getenv("OPENTABLEMAP_ASSETS")
	if root == "" {
		root = "map_assets"
	}
	const base = "/opentablemap"
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'")
		pass := os.Getenv("OPENTABLEMAP_PASSWORD")
		if pass == "" {
			http.Error(w, "Map password not configured", 503)
			return
		}
		_, p, ok := r.BasicAuth()
		a, b := sha256.Sum256([]byte(p)), sha256.Sum256([]byte(pass))
		if !ok || subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="Open Table Map"`)
			http.Error(w, "Password required", 401)
			return
		}
		path := strings.TrimPrefix(r.URL.Path, base)
		if path == "/api/dungeon-image" || strings.HasPrefix(path, "/api/dungeon-image/") {
			images.serve(w, r, path)
			return
		}
		if path == "/api/templates" {
			serveTemplates(db, w, r)
			return
		}
		if path == "/api/dungeons" {
			images.serveDungeon(db, w, r)
			return
		}
		if path == "/api/events" || path == "/api/revisions" {
			if r.Method != "GET" {
				http.Error(w, "Method", 405)
				return
			}
			id := r.URL.Query().Get("id")
			if path == "/api/revisions" {
				data, err := revisions(r.Context(), db, id)
				if err != nil {
					http.Error(w, "DB error", 500)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprint(w, data)
				return
			}
			f, ok := w.(http.Flusher)
			if !ok {
				http.Error(w, "Streaming unavailable", 500)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("X-Accel-Buffering", "no")
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			last := ""
			controller := http.NewResponseController(w)
			for {
				rev, err := revisions(r.Context(), db, id)
				if err != nil {
					return
				}
				// Keep the write timeout per event rather than per SSE session.
				_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
				if rev != last {
					if _, err := fmt.Fprintf(w, "data: %s\n\n", rev); err != nil {
						return
					}
					f.Flush()
					last = rev
				} else {
					if _, err := fmt.Fprint(w, ": heartbeat\n\n"); err != nil {
						return
					}
					f.Flush()
				}
				select {
				case <-r.Context().Done():
					return
				case <-ticker.C:
				}
			}
		}
		if path == "/api/state" {
			w.Header().Set("Content-Type", "application/json")
			switch r.Method {
			case "GET":
				var rev int
				var body string
				if db.QueryRow(`SELECT rev,body FROM opentablemap_state WHERE id=1`).Scan(&rev, &body) != nil {
					http.Error(w, "DB error", 500)
					return
				}
				json.NewEncoder(w).Encode(map[string]any{"rev": rev, "body": json.RawMessage(body)})
			case "PUT":
				if r.Header.Get("X-Map-Write") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
					http.Error(w, "Forbidden", 403)
					return
				}
				var v struct {
					Rev  int             `json:"rev"`
					Body json.RawMessage `json:"body"`
				}
				if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&v) != nil || len(v.Body) == 0 || v.Body[0] != '{' {
					http.Error(w, "Invalid state", 400)
					return
				}
				n, e := images.updateState(db, v.Rev, v.Body)
				if e != nil {
					http.Error(w, "State save failed: "+e.Error(), 500)
					return
				}
				if n != 1 {
					http.Error(w, "Conflict", 409)
					return
				}
				json.NewEncoder(w).Encode(map[string]int{"rev": v.Rev + 1})
			default:
				http.Error(w, "Method", 405)
			}
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "Method", 405)
			return
		}
		if path == "/api/assets" {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(assetCatalog(root))
			return
		}
		if strings.HasPrefix(path, "/assets/") {
			serveAsset(w, r, root, strings.TrimPrefix(path, "/assets/"))
			return
		}
		name := strings.TrimPrefix(path, "/")
		if name == "" {
			name = "index.html"
		}
		if name != "index.html" && name != "app.js" && name != "templates.js" && name != "game.js" && name != "rooms.js" && name != "dungeon_editor.js" && name != "construction.js" && name != "workspace.js" && name != "style.css" {
			http.NotFound(w, r)
			return
		}
		data, _ := assets.ReadFile(name)
		types := map[string]string{"index.html": "text/html; charset=utf-8", "templates.js": "text/javascript; charset=utf-8", "game.js": "text/javascript; charset=utf-8", "rooms.js": "text/javascript; charset=utf-8", "app.js": "text/javascript; charset=utf-8", "dungeon_editor.js": "text/javascript; charset=utf-8", "construction.js": "text/javascript; charset=utf-8", "workspace.js": "text/javascript; charset=utf-8", "style.css": "text/css; charset=utf-8"}
		w.Header().Set("Content-Type", types[name])
		w.Write(data)
	})
	mux.Handle(base, h)
	mux.Handle(base+"/", h)
	return nil
}
