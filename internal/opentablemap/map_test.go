package opentablemap

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// SQL test double: exercises filesystem and HTTP handlers, not SQLite itself.
type imageDriver struct {
	data   map[string][]driver.Value
	body   string
	rev    int64
	legacy bool
	fail   bool
}
type imageConn struct{ d *imageDriver }
type imageRows struct {
	cols []string
	row  []driver.Value
}

func (d *imageDriver) Open(string) (driver.Conn, error)  { return &imageConn{d}, nil }
func (c *imageConn) Prepare(string) (driver.Stmt, error) { return nil, driver.ErrSkip }
func (c *imageConn) Close() error                        { return nil }
func (c *imageConn) Begin() (driver.Tx, error)           { return nil, driver.ErrSkip }
func (c *imageConn) ExecContext(_ context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	switch {
	case strings.HasPrefix(q, "UPDATE opentablemap_state"):
		if c.d.fail {
			return nil, io.ErrUnexpectedEOF
		}
		if args[1].Value.(int64) != c.d.rev {
			return driver.RowsAffected(0), nil
		}
		c.d.body = args[0].Value.(string)
		c.d.rev++
	case strings.HasPrefix(q, "DROP TABLE opentablemap_images"):
		c.d.legacy = false
		c.d.data = nil
	}
	return driver.RowsAffected(1), nil
}
func (c *imageConn) QueryContext(_ context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.HasPrefix(q, "SELECT body FROM"):
		return &imageRows{[]string{"body"}, []driver.Value{c.d.body}}, nil
	case strings.HasPrefix(q, "SELECT rev,body"):
		return &imageRows{[]string{"rev", "body"}, []driver.Value{c.d.rev, c.d.body}}, nil
	case strings.HasPrefix(q, "SELECT count(*)"):
		var n int64
		if c.d.legacy {
			n = 1
		}
		return &imageRows{[]string{"count"}, []driver.Value{n}}, nil
	case strings.HasPrefix(q, "SELECT mime,data"):
		return &imageRows{[]string{"mime", "data"}, c.d.data[args[0].Value.(string)]}, nil
	}
	return nil, io.ErrUnexpectedEOF
}
func (r *imageRows) Columns() []string { return r.cols }
func (r *imageRows) Close() error      { return nil }
func (r *imageRows) Next(dest []driver.Value) error {
	if r.row == nil {
		return io.EOF
	}
	copy(dest, r.row)
	r.row = nil
	return nil
}

type imageConnector struct{ d *imageDriver }

func (c imageConnector) Connect(context.Context) (driver.Conn, error) { return c.d.Open("") }
func (c imageConnector) Driver() driver.Driver                        { return c.d }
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
	for _, k := range keys {
		d = append(d, map[string]string{"image": k})
	}
	b, _ := json.Marshal(map[string]any{"dungeons": d})
	return string(b)
}
func TestDungeonImages(t *testing.T) {
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	dir := t.TempDir()
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	store := &imageDriver{body: stateWith()}
	db := sql.OpenDB(imageConnector{store})
	defer db.Close()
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
			if method == "PUT" {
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
	put := func(rev int64, keys ...string) *httptest.ResponseRecorder {
		v, _ := json.Marshal(map[string]any{"rev": rev, "body": json.RawMessage(stateWith(keys...))})
		return call("PUT", "/opentablemap/api/state", v, true, true)
	}
	assertCode(put(0, ka, ka), 200)
	assertCode(put(0, kb), 409)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200)
	store.fail = true
	assertCode(put(1, kb), 500)
	store.fail = false
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200)
	assertCode(put(1, ka, kb), 200)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 200) // still shared
	assertCode(put(2, kb, kb), 200)
	assertCode(call("GET", ep+"/"+ka, nil, true, false), 404)
	assertCode(call("GET", ep+"/"+kb, nil, true, false), 200)
	assertCode(put(3, ka), 500)
	if store.rev != 3 {
		t.Fatal("missing file saved")
	}
	// An uncommitted upload is removed when the service restarts.
	orphan := upload(pngData(t, 5, 5))
	if _, e := newDungeonStore(db); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(filepath.Join(dir, orphan+".png")); !os.IsNotExist(e) {
		t.Fatal("orphan", e)
	}
}
func TestLegacyMigration(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	data := pngData(t, 20, 10)
	sum := sha256.Sum256(data)
	key := hex.EncodeToString(sum[:])
	missing := strings.Repeat("a", 64)
	store := &imageDriver{body: stateWith(key, missing), legacy: true, data: map[string][]driver.Value{key: {"image/png", data}}}
	db := sql.OpenDB(imageConnector{store})
	defer db.Close()
	if _, e := newDungeonStore(db); e == nil || !store.legacy {
		t.Fatal("missing legacy image must abort before deleting table")
	}
	store.body = stateWith(key)
	if _, e := newDungeonStore(db); e != nil {
		t.Fatal(e)
	}
	if store.legacy {
		t.Fatal("legacy table not removed")
	}
	got, e := os.ReadFile(filepath.Join(dir, key+".png"))
	if e != nil || !bytes.Equal(got, data) {
		t.Fatal("migration contents", e)
	}
	if _, e = newDungeonStore(db); e != nil {
		t.Fatal("restart", e)
	}
}
