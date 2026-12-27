package opentablemap

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTemplateLibrary(t *testing.T) {
	for _, previous := range []bool{false, true} {
		t.Run(fmt.Sprintf("previous=%t", previous), func(t *testing.T) {
			db := testDB(t)
			t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
			t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
			if previous {
				mustExec(t, db, `CREATE TABLE otm_catalog(id INTEGER PRIMARY KEY, rev INTEGER NOT NULL);
  INSERT INTO otm_catalog VALUES(1,9);`)
			}
			mux := http.NewServeMux()
			if err := Register(mux, db); err != nil {
				t.Fatal(err)
			}
			call := func(method, path, payload string, code int) string {
				t.Helper()
				req := httptest.NewRequest(method, "/opentablemap/api/"+path, strings.NewReader(payload))
				req.SetBasicAuth("map", "test-pass")
				if payload != "" {
					req.Header.Set("X-Map-Write", "1")
					req.Header.Set("Content-Type", "application/json")
				}
				w := httptest.NewRecorder()
				mux.ServeHTTP(w, req)
				if w.Code != code {
					t.Fatalf("%s %s got %d: %s", method, path, w.Code, w.Body.String())
				}
				return strings.TrimSpace(w.Body.String())
			}
			if call("GET", "templates", "", 200) != "[]" {
				t.Fatal("expected empty library")
			}
			call("POST", "templates", "", 403)
			call("POST", "templates", `{"name":"Зал","body":{}}`, 400)
			const body = `{"width":2,"height":1,"tiles":[[0,0,1]],"parts":[],"rooms":[],"objects":[]}`
			call("POST", "templates", `{"name":"Зал","body":`+strings.Replace(body, "[0,0,1]", "[2,0,1]", 1)+`}`, 400)
			var entry templateEntry
			if err := json.Unmarshal([]byte(call("POST", "templates", `{"name":"Зал","body":`+body+`}`, 200)), &entry); err != nil || entry.ID == "" || entry.Rev != 1 {
				t.Fatal(entry, err)
			}
			if _, err := newDungeonStore(db); err != nil {
				t.Fatal(err)
			}
			if list := call("GET", "templates", "", 200); strings.Contains(list, "tiles") || !strings.Contains(list, "Зал") {
				t.Fatal(list)
			}
			path := "templates?id=" + entry.ID
			if !strings.Contains(call("GET", path, "", 200), body) {
				t.Fatal("template lost on restart")
			}
			rename := fmt.Sprintf(`{"id":%q,"name":"Склеп","rev":1}`, entry.ID)
			call("PATCH", "templates", rename, 200)
			call("PATCH", "templates", rename, 409)
			call("DELETE", "templates", rename, 409)
			if !strings.Contains(call("GET", path, "", 200), "Склеп") {
				t.Fatal("rename lost")
			}
			call("DELETE", "templates", strings.Replace(rename, `"rev":1`, `"rev":2`, 1), 200)
			call("GET", path, "", 404)
			rev := call("GET", "revisions", "", 200)
			if !strings.Contains(rev, `"templates":3`) || previous && !strings.Contains(rev, `"catalog":9`) {
				t.Fatal(rev)
			}
		})
	}
}
