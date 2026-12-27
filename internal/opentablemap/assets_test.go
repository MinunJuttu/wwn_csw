package opentablemap

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDungeonAssetCatalog(t *testing.T) {
	root := t.TempDir()
	t.Setenv("OPENTABLEMAP_ASSETS", root)
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	mux := http.NewServeMux()
	if err := Register(mux, testDB(t)); err != nil {
		t.Fatal(err)
	}
	get := func(path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/opentablemap/"+path, nil)
		r.SetBasicAuth("map", "test-pass")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	catalog := func() map[string]string {
		var c struct {
			Dungeons []string
			Versions map[string]string
		}
		if err := json.Unmarshal(get("api/assets").Body.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		result := map[string]string{}
		for _, p := range c.Dungeons {
			result[p] = c.Versions[p]
		}
		return result
	}
	if len(catalog()) != 0 {
		t.Fatal("expected empty catalog")
	}
	write := func(path, body string) {
		p := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const svg = "dungeons/monsters/sub/skeleton.svg"
	write(svg, "<svg/>")
	write("dungeons/traps/a.PNG", "png")
	write("dungeons/decor/b.webp", "webp")
	write("dungeons/previews/decor/b.webp", "thumb")
	write("dungeons/ends/end.webp", "end")
	write("icons/world.svg", "<svg/>")
	write("dungeons/traps/a.html", "html")
	versions := catalog()
	if len(versions) != 3 {
		t.Fatal(versions)
	}
	for path, mime := range map[string]string{svg: "image/svg+xml", "dungeons/traps/a.PNG": "image/png", "dungeons/decor/b.webp": "image/webp"} {
		v := versions[path]
		w := get("assets/" + path + "?v=" + v)
		if v == "" || w.Code != 200 || w.Header().Get("Content-Type") != mime || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatal(path, w.Header())
		}
		if path == svg && !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
			t.Fatal("missing SVG sandbox")
		}
	}
	write(svg, "<svg></svg>")
	if catalog()[svg] == versions[svg] || get("assets/"+svg+"?v="+versions[svg]).Header().Get("Cache-Control") != "no-store" {
		t.Fatal("stale asset version")
	}
	for _, p := range []string{"dungeons/traps/a.html", "dungeons/missing.png", "icons/a.png"} {
		if get("assets/"+p).Code != 404 {
			t.Fatal(p)
		}
	}
}
