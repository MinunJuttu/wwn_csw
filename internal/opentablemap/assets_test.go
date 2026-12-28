package opentablemap

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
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

func TestAssetCacheInvalidation(t *testing.T) {
	root := t.TempDir()
	cache := assetCache{root: root}
	lookup := func(section string) staticFile {
		t.Helper()
		f, err := cache.lookup(section)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	write := func(rel, data string) {
		t.Helper()
		path := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("icons/a.svg", "icon")
	write("map.png", "map")
	write("fonts/a.ttf", "font")
	write("dungeons/tiles/a.webp", "tile")
	write("dungeons/previews/tiles/a.webp", "preview")
	world, dungeons := lookup("world"), lookup("dungeons")
	defer func() {
		if cache.watch != nil {
			cache.watch.close()
		}
	}()
	if again := lookup("world"); &again.data[0] != &world.data[0] {
		t.Fatal("rebuilt unchanged catalog")
	}
	for _, tc := range []struct {
		file  staticFile
		paths []string
	}{
		{world, []string{"map.png", "icons/a.svg", "fonts/a.ttf"}},
		{dungeons, []string{"dungeons/previews/tiles/a.webp", "dungeons/tiles/a.webp"}},
	} {
		var entries []assetEntry
		if err := json.Unmarshal(tc.file.data, &entries); err != nil || len(entries) != len(tc.paths) {
			t.Fatalf("catalog: %s", tc.file.data)
		}
		for i, path := range tc.paths {
			if entries[i][0] != path || entries[i][1] == "" {
				t.Fatal(entries)
			}
		}
	}
	write("dungeons/new/b.png", "b")
	if lookup("dungeons").version == dungeons.version || lookup("world").version != world.version {
		t.Fatal("addition did not invalidate just the changed ETag")
	}
	if err := os.Remove(filepath.Join(root, "dungeons/new/b.png")); err != nil {
		t.Fatal(err)
	}
	if lookup("dungeons").version != dungeons.version {
		t.Fatal("deleted asset still listed")
	}
	write("map.png", "replacement")
	replacement := lookup("world")
	if replacement.version == world.version {
		t.Fatal("map replacement not detected")
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "linux" {
		path := filepath.Join(root, "map.png")
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		write("new.png", "REPLACEMENT")
		if err = os.Chtimes(filepath.Join(root, "new.png"), info.ModTime(), info.ModTime()); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(filepath.Join(root, "new.png"), path); err != nil {
			t.Fatal(err)
		}
		if lookup("world").version == replacement.version {
			t.Fatal("replacement preserved size and mtime")
		}
	}
}

func TestPrivateMapCaching(t *testing.T) {
	root, dir := t.TempDir(), t.TempDir()
	t.Setenv("OPENTABLEMAP_ASSETS", root)
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", dir)
	t.Setenv("OPENTABLEMAP_PASSWORD", "first")
	mux := http.NewServeMux()
	if err := Register(mux, testDB(t)); err != nil {
		t.Fatal(err)
	}
	get := func(path, password, tag string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "/opentablemap/"+path, nil)
		if password != "" {
			r.SetBasicAuth("map", password)
		}
		if tag != "" {
			r.Header.Set("If-None-Match", tag)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: got %d, want %d", path, w.Code, code)
		}
		if code == 304 && w.Body.Len() != 0 {
			t.Fatal("nonempty 304")
		}
		if code == 401 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("cacheable unauthorized response")
		}
		return w
	}
	data := pngData(t, 2, 2)
	key := fmt.Sprintf("%x", sha256.Sum256(data))
	for _, path := range []string{filepath.Join(dir, key+".png"), filepath.Join(root, "map.png")} {
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	background := "api/dungeon-image/" + key
	if w := get(background, "first", "", 200); w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("dungeon background is cacheable")
	}
	t.Setenv("OPENTABLEMAP_PASSWORD", "second")
	get(background, "first", `"`+key+`"`, 401)
	t.Setenv("OPENTABLEMAP_PASSWORD", "first")
	for _, path := range []string{"api/assets", "api/assets?section=world", "api/assets?section=dungeons"} {
		w := get(path, "first", "", 200)
		tag := w.Header().Get("ETag")
		if tag == "" || w.Header().Get("Cache-Control") != "private, no-cache" {
			t.Fatal(path, w.Header())
		}
		get(path, "first", tag, 304)
		get(path, "", tag, 401)
		t.Setenv("OPENTABLEMAP_PASSWORD", "second")
		get(path, "first", tag, 401)
		get(path, "second", tag, 304)
		t.Setenv("OPENTABLEMAP_PASSWORD", "first")
	}
	html := get("", "first", "", 200)
	if html.Header().Get("Cache-Control") != "no-store" || get("api/state", "first", "", 200).Header().Get("Cache-Control") != "no-store" {
		t.Fatal("HTML and state must not be cached")
	}
	checkVersion := func(name, version string) {
		t.Helper()
		path := name + "?v=" + version
		get(path, "", "", 401)
		if get(path, "first", "", 200).Header().Get("Cache-Control") != immutableAsset || get(name+"?v=old", "first", "", 200).Header().Get("Cache-Control") != "no-store" {
			t.Fatal(name)
		}
	}
	info, err := os.Stat(filepath.Join(root, "map.png"))
	if err != nil {
		t.Fatal(err)
	}
	checkVersion("assets/map.png", assetVersion(info))
	files, err := assets.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range files {
		name := entry.Name()
		if name == "index.html" {
			continue
		}
		body, err := assets.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		version := fmt.Sprintf("%x", sha256.Sum256(body))
		if !strings.Contains(html.Body.String(), "/opentablemap/"+name+"?v="+version) {
			t.Fatal("missing version for", name)
		}
		checkVersion(name, version)
	}
}
