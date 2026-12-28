package opentablemap

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func testDB(t *testing.T) *sql.DB {
	t.Helper()
	db, e := sql.Open("sqlite", filepath.Join(t.TempDir(), "map.db"))
	if e != nil {
		t.Fatal(e)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { db.Close() })
	return db
}
func mustExec(t *testing.T, db *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := db.Exec(q, args...); err != nil {
		t.Fatal(err)
	}
}
func pngData(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if e := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h))); e != nil {
		t.Fatal(e)
	}
	return buf.Bytes()
}
func stateWith(keys ...string) string {
	d := []map[string]string{}
	for i, k := range keys {
		d = append(d, map[string]string{"image": k, "name": "test", "id": fmt.Sprint(i)})
	}
	b, _ := json.Marshal(map[string]any{"dungeons": d})
	return string(b)
}
func TestDungeonImages(t *testing.T) {
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	dir := t.TempDir()
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	db := testDB(t)
	mux := http.NewServeMux()
	if e := Register(mux, db); e != nil {
		t.Fatal(e)
	}
	const ep = "/opentablemap/api/dungeon-image"
	call := func(method, path string, data []byte, auth, write bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(data))
		if auth {
			r.SetBasicAuth("map", "test-pass")
		}
		if write {
			r.Header.Set("X-Map-Write", "1")
			if method == "PUT" || method == "PATCH" {
				r.Header.Set("Content-Type", "application/json")
			} else {
				r.Header.Set("Content-Type", "application/octet-stream")
			}
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	assertCode := func(w *httptest.ResponseRecorder, code int) {
		t.Helper()
		if w.Code != code {
			t.Fatalf("want %d got %d: %s", code, w.Code, w.Body.String())
		}
	}
	a, b := pngData(t, 20, 10), pngData(t, 40, 20)
	assertCode(call("POST", ep, a, false, true), 401)
	assertCode(call("POST", ep, a, true, false), 403)
	assertCode(call("POST", ep, []byte("<svg/>"), true, true), 400)
	r := httptest.NewRequest("POST", ep, bytes.NewReader(a))
	r.ContentLength = dungeonMaxBytes + 1
	r.SetBasicAuth("map", "test-pass")
	r.Header.Set("X-Map-Write", "1")
	r.Header.Set("Content-Type", "application/octet-stream")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	assertCode(w, 413)
	upload := func(data []byte) string {
		w := call("POST", ep, data, true, true)
		assertCode(w, 200)
		var v struct {
			Image         string
			Width, Height int
		}
		if e := json.Unmarshal(w.Body.Bytes(), &v); e != nil || len(v.Image) != 64 || v.Width <= 0 {
			t.Fatal(v, e)
		}
		return v.Image
	}
	ka, kb := upload(a), upload(b)
	if upload(a) != ka {
		t.Fatal("dedup")
	}
	if _, e := os.Stat(filepath.Join(dir, ka+".png")); e != nil {
		t.Fatal(e)
	}
	assertCode(call("GET", ep+"/"+ka, nil, false, false), 401)
	w = call("GET", ep+"/"+ka, nil, true, false)
	assertCode(w, 200)
	if !bytes.Equal(w.Body.Bytes(), a) || w.Header().Get("Content-Type") != "image/png" {
		t.Fatal("image contents")
	}
	put := func(id string, rev int, key string) *httptest.ResponseRecorder {
		v, _ := json.Marshal(dungeonPatch{rev, []dungeonChange{{Kind: "meta", ID: id, Body: document{"id": id, "name": "test", "image": key}}}})
		return call("PATCH", "/opentablemap/api/dungeons?id="+id, v, true, true)
	}
	assertCode(put("a", 0, ka), 200)
	assertCode(put("b", 0, ka), 200)
	assertCode(put("a", 0, kb), 409)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200)
	mustExec(t, db, "CREATE TRIGGER broken BEFORE UPDATE ON otm_dungeons BEGIN SELECT RAISE(ABORT,'failure'); END")
	assertCode(put("a", 1, kb), 500)
	mustExec(t, db, "DROP TRIGGER broken")
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200)
	assertCode(put("a", 1, kb), 200)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200)
	assertCode(put("b", 1, kb), 200)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 404)
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 200)
	assertCode(put("a", 2, ka), 400)
	if d, e := loadDungeon(db, "a"); e != nil || d["rev"] != 2 {
		t.Fatal(d, e)
	}
	// An uncommitted upload is removed when the service restarts.
	orphan := upload(pngData(t, 5, 5))
	if _, e := newDungeonStore(db); e != nil {
		t.Fatal(e)
	}
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 200)
	if _, e := os.Stat(filepath.Join(dir, orphan+".png")); !os.IsNotExist(e) {
		t.Fatal("orphan", e)
	}
	const del = "/opentablemap/api/dungeons?id=a&rev="
	assertCode(call("DELETE", del+"2", nil, false, true), 401)
	assertCode(call("DELETE", del+"2", nil, true, false), 403)
	assertCode(call("DELETE", del, nil, true, true), 400)
	assertCode(call("DELETE", del+"1", nil, true, true), 409)
	mustExec(t, db, "INSERT INTO otm_descriptions VALUES('a','note','description')")
	mustExec(t, db, "CREATE TRIGGER broken BEFORE DELETE ON otm_parts BEGIN SELECT RAISE(ABORT,'failure'); END")
	assertCode(call("DELETE", del+"2", nil, true, true), 500)
	mustExec(t, db, "DROP TRIGGER broken")
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 200)
	assertCode(call("DELETE", del+"2", nil, true, true), 204)
	assertCode(call("GET", "/opentablemap/api/dungeons?id=a", nil, true, false), 404)
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 200)
	var left int
	if err := db.QueryRow("SELECT (SELECT count(*) FROM otm_parts WHERE dungeon='a')+(SELECT count(*) FROM otm_descriptions WHERE dungeon='a')").Scan(&left); err != nil || left != 0 {
		t.Fatal(left, err)
	}
	assertCode(call("DELETE", "/opentablemap/api/dungeons?id=b&rev=2", nil, true, true), 204)
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 404)
}
func TestLegacyMigration(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	data := pngData(t, 20, 10)
	sum := sha256.Sum256(data)
	key := hex.EncodeToString(sum[:])
	missing := strings.Repeat("a", 64)
	db := testDB(t)
	mustExec(t, db, "CREATE TABLE opentablemap_state(id INTEGER PRIMARY KEY, rev INTEGER, body TEXT); CREATE TABLE opentablemap_images(id TEXT,mime TEXT,data BLOB)")
	mustExec(t, db, "INSERT INTO opentablemap_state VALUES(1,0,?)", stateWith(key, missing))
	mustExec(t, db, "INSERT INTO opentablemap_images VALUES(?,'image/png',?)", key, data)
	if _, e := newDungeonStore(db); e == nil {
		t.Fatal("missing image")
	}
	var n int
	if e := db.QueryRow("SELECT count(*) FROM opentablemap_images").Scan(&n); e != nil || n != 1 {
		t.Fatal("legacy table lost")
	}
	mustExec(t, db, "UPDATE opentablemap_state SET body=?", stateWith(key))
	if _, e := newDungeonStore(db); e != nil {
		t.Fatal(e)
	}
	if e := db.QueryRow("SELECT count(*) FROM opentablemap_images").Scan(&n); e == nil {
		t.Fatal("legacy table retained")
	}
	got, e := os.ReadFile(filepath.Join(dir, key+".png"))
	if e != nil || !bytes.Equal(got, data) {
		t.Fatal("migration contents", e)
	}
	if _, e = newDungeonStore(db); e != nil {
		t.Fatal("restart", e)
	}
}

func TestDungeonRoundTrip(t *testing.T) {
	db := testDB(t)
	dir := t.TempDir()
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	data := pngData(t, 40, 30)
	key := fmt.Sprintf("%x", sha256.Sum256(data))
	if err := os.WriteFile(filepath.Join(dir, key+".png"), data, 0600); err != nil {
		t.Fatal(err)
	}
	old := fmt.Sprintf(`{"objects":[{"id":"world"}],"dungeons":[{"id":"d","name":"Склеп","image":"%s","width":40,"height":30,"description":"Подземелье","objects":[{"kind":"hex","id":"h","x":2.5,"y":3,"w":8,"h":10,"type":"room"},{"kind":"icon","id":"i","note":{"name":"Страж","description":"Ключ"}}],"types":[{"id":"room","name":"Зал","description":"Текст"}]}]}`, key)
	mustExec(t, db, "CREATE TABLE opentablemap_state(id INTEGER PRIMARY KEY, rev INTEGER, body TEXT)")
	mustExec(t, db, "INSERT INTO opentablemap_state VALUES(1,7,?)", old)
	mux := http.NewServeMux()
	if err := Register(mux, db); err != nil {
		t.Fatal(err)
	}
	call := func(method, path, payload string, code int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/opentablemap/api/"+path, strings.NewReader(payload))
		r.SetBasicAuth("test", "test-pass")
		r.Header.Set("X-Map-Write", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %d: %s", path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	world := call("GET", "state", "", 200)
	if strings.Contains(world, "dungeons") || !strings.Contains(world, `"id":"world"`) {
		t.Fatal(world)
	}
	call("PUT", "state", `{"rev":8,"body":{"dungeons":[]}}`, 409)
	if list := call("GET", "dungeons", "", 200); strings.TrimSpace(list) != `[{"id":"d","name":"Склеп"}]` {
		t.Fatal(list)
	}
	const path = "dungeons?id=d"
	read := func() document {
		t.Helper()
		raw := call("GET", path, "", 200)
		if strings.Contains(raw, "Ключ") || strings.Contains(raw, "Текст") || strings.Contains(raw, "Подземелье") {
			t.Fatal(raw)
		}
		var v struct{ Body document }
		if e := json.Unmarshal([]byte(raw), &v); e != nil {
			t.Fatal(e)
		}
		return v.Body
	}
	check := func(d document, expected float64) {
		t.Helper()
		objs := d["objects"].([]any)
		h := objs[0].(map[string]any)
		if d["width"] != 40.0 || d["height"] != 30.0 || h["x"] != expected || h["type"] != "room" || h["kind"] != "hex" {
			t.Fatal(d)
		}
		note := objs[1].(map[string]any)["note"].(map[string]any)
		room := d["types"].([]any)[0].(map[string]any)
		for want, owner := range map[string]document{"Ключ": note, "Текст": room, "Подземелье": d} {
			ref := owner["description"].(map[string]any)["ref"].(string)
			if got := call("GET", path+"&ref="+ref, "", 200); strings.TrimSpace(got) != `"`+want+`"` {
				t.Fatal(got)
			}
			call("GET", "dungeons?id=other&ref="+ref, "", 404)
		}
	}
	check(read(), 2.5)
	patch := `{"rev":1,"changes":[{"kind":"objects","id":"h","body":{"kind":"hex","id":"h","x":4,"y":3,"w":8,"h":10,"type":"room"}},{"kind":"geometry","id":"tile","body":{"id":"tile","cells":[0,1]}}]}`
	call("PATCH", path, strings.Replace(patch, "geometry", "unknown", 1), 400)
	check(read(), 2.5)
	call("PATCH", path, patch, 200)
	call("PATCH", path, patch, 409)
	if _, err := newDungeonStore(db); err != nil {
		t.Fatal(err)
	}
	d := read()
	check(d, 4)
	if len(d["geometry"].([]any)) != 1 || call("GET", "state", "", 200) != world {
		t.Fatal("state isolation")
	}
	if v := call("GET", "revisions?id=d", "", 200); !strings.Contains(v, `"rev":2`) {
		t.Fatal(v)
	}

	const roomPatch = `{"rev":2,"changes":[{"kind":"rooms","id":"chapel","body":{"id":"chapel","number":7,"name":"Часовня","summary":"Фрески","rows":[[1,2,4],[2,2,3]],"description":{"ref":"details"}},"text":"Текст"}]}`
	call("PATCH", path, strings.Replace(roomPatch, "[1,2,4]", "[1,4,2]", 1), 400)
	call("PATCH", path, roomPatch, 200)
	call("PATCH", path, roomPatch, 409)
	call("PATCH", path, `{"rev":3,"changes":[{"kind":"geometry","id":"tile","body":null}]}`, 200)
	saved := read()
	check(saved, 4)
	room := saved["rooms"].([]any)[0].(map[string]any)
	if room["id"] != "chapel" || room["number"] != 7.0 || room["summary"] != "Фрески" || len(room["rows"].([]any)) != 2 {
		t.Fatal(room)
	}
	if got := call("GET", path+"&ref=details", "", 200); strings.TrimSpace(got) != `"Текст"` {
		t.Fatal(got)
	}
	call("PATCH", path, `{"rev":4,"changes":[{"kind":"rooms","id":"chapel","body":null}]}`, 200)
	if len(read()["rooms"].([]any)) != 0 {
		t.Fatal("room not removed")
	}
}

func TestDungeonMigrationRollback(t *testing.T) {
	db := testDB(t)
	mustExec(t, db, "CREATE TABLE opentablemap_state(id INTEGER PRIMARY KEY, rev INTEGER, body TEXT)")
	raw := []byte(`{"dungeons":[{"id":"a","image":"one","name":"A"},{"id":"b","image":"two","name":"B","objects":[{"id":"same"},{"id":"same"}]}]}`)
	mustExec(t, db, "INSERT INTO opentablemap_state VALUES(1,7,?)", string(raw))
	if err := migrateDungeons(db, raw); err == nil {
		t.Fatal("duplicate id accepted")
	}
	var body string
	if err := db.QueryRow("SELECT body FROM opentablemap_state WHERE rev=7").Scan(&body); err != nil || body != string(raw) {
		t.Fatal("world changed on failure", err)
	}
	var tables int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='otm_dungeons'").Scan(&tables); err != nil || tables != 0 {
		t.Fatal("partial migration", err)
	}
}

func TestBlankBoard(t *testing.T) {
	db := testDB(t)
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	mux := http.NewServeMux()
	if e := Register(mux, db); e != nil {
		t.Fatal(e)
	}
	patch := func(data string, want int) {
		t.Helper()
		r := httptest.NewRequest("PATCH", "/opentablemap/api/dungeons?id=board", strings.NewReader(data))
		r.SetBasicAuth("test", "test-pass")
		r.Header.Set("X-Map-Write", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("got %d %s", w.Code, w.Body.String())
		}
	}
	create := `{"rev":0,"changes":[{"kind":"meta","id":"board","body":{"id":"board","name":"Зал","image":"","width":3000,"height":2000,"grid":{"step":50,"x":7}}}]}`
	patch(strings.Replace(create, "3000", "0", 1), 400)
	patch(create, 200)
	patch(`{"rev":1,"changes":[{"kind":"objects","id":"o","body":{"id":"o","kind":"stroke","points":[[12,8],[21,31]]}}]}`, 200)
	if _, e := newDungeonStore(db); e != nil {
		t.Fatal(e)
	}
	d, e := loadDungeon(db, "board")
	if e != nil {
		t.Fatal(e)
	}
	b, _ := json.Marshal(d)
	for _, part := range []string{`"step":50`, `"x":7`, `"rev":2`, `"points":[[12,8],[21,31]]`} {
		if !bytes.Contains(b, []byte(part)) {
			t.Fatal(string(b))
		}
	}
}

func TestConcurrentWorldWrites(t *testing.T) {
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	mux := http.NewServeMux()
	if err := Register(mux, testDB(t)); err != nil {
		t.Fatal(err)
	}
	request := func(method, payload string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/opentablemap/api/state", strings.NewReader(payload))
		r.SetBasicAuth("map", "test-pass")
		r.Header.Set("X-Map-Write", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}

	for _, payload := range []string{`{"body":{}}`, `{"rev":null,"body":{}}`} {
		if w := request("PUT", payload); w.Code != http.StatusBadRequest {
			t.Fatalf("missing revision: %d", w.Code)
		}
	}

	// Both editors start from revision zero. Either may win, but only one may commit.
	start := make(chan struct{})
	type result struct {
		id       string
		response *httptest.ResponseRecorder
	}
	results := make(chan result, 2)
	for _, id := range []string{"a", "b"} {
		go func() {
			<-start
			payload := fmt.Sprintf(`{"rev":0,"body":{"objects":[{"id":%q}]}}`, id)
			results <- result{id, request("PUT", payload)}
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first.response.Code == http.StatusConflict {
		first, second = second, first
	}
	if first.response.Code != http.StatusOK || second.response.Code != http.StatusConflict {
		t.Fatalf("expected one success and one conflict, got %d and %d", first.response.Code, second.response.Code)
	}
	checkWorld := func(rev int, ids ...string) {
		t.Helper()
		w := request("GET", "")
		var world struct {
			Rev  int
			Body struct{ Objects []struct{ ID string } }
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &world) != nil || world.Rev != rev || len(world.Body.Objects) != len(ids) {
			t.Fatalf("unexpected world: %s", w.Body)
		}
		for i, id := range ids {
			if world.Body.Objects[i].ID != id {
				t.Fatalf("expected object %s at %d: %s", id, i, w.Body)
			}
		}
	}
	checkWorld(1, first.id)
	// The second editor retries on top of the committed state.
	merged := fmt.Sprintf(`{"rev":1,"body":{"objects":[{"id":%q},{"id":%q}]}}`, first.id, second.id)
	if w := request("PUT", merged); w.Code != http.StatusOK {
		t.Fatalf("retry: %d %s", w.Code, w.Body)
	}
	if w := request("PUT", merged); w.Code != http.StatusConflict {
		t.Fatalf("replayed write: %d", w.Code)
	}
	checkWorld(2, first.id, second.id)
}
