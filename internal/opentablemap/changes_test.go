package opentablemap

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func changeRequest(t *testing.T) func(string, string, string, int) document {
	t.Helper()
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	mux := http.NewServeMux()
	if err := Register(mux, testDB(t)); err != nil {
		t.Fatal(err)
	}
	return func(method, path, payload string, want int) document {
		t.Helper()
		r := httptest.NewRequest(method, "/opentablemap/api/"+path, strings.NewReader(payload))
		r.SetBasicAuth("map", "test-pass")
		r.Header.Set("X-Map-Write", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		var data document
		if want == 200 && json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatal(w.Body)
		}
		return data
	}
}

func TestWorldChanges(t *testing.T) {
	call := changeRequest(t)
	patch := `{"rev":0,"token":"one","changes":[
 {"path":["objects",{"id":"a"}],"after":{"id":"a","x":1}},
 {"path":["objects",{"id":"b"}],"after":{"id":"b"}},
 {"path":["objects",{"order":true}],"after":["b","a"]},
 {"path":["types",{"id":"t"}],"after":{"id":"t"}},
 {"path":["history",{"id":"h"}],"after":{"id":"h"}},
 {"path":["draft"],"after":{"objects":[]}},
 {"path":["draft","objects",{"id":"c"}],"after":{"id":"c"}}
 ]}`
	call("PATCH", "state", patch, 200)
	call("PATCH", "state", patch, 409)
	call("PUT", "state", `{"rev":0,"body":{}}`, 409)
	for _, op := range []string{
		`{"path":["dungeons"],"after":[]}`,
		`{"path":["objects",{"id":"missing"},"x"],"after":2}`,
		`{"path":["objects",{"order":true}],"after":["a","a"]}`,
		`{"path":["objects",{"id":"a"},"id"],"after":"b"}`,
		`{"path":["__proto__","x"],"after":true}`,
	} {
		call("PATCH", "state", `{"rev":1,"token":"invalid","changes":[{"path":["draft"],"after":null},`+op+`]}`, 400)
	}
	data := call("GET", "state", "", 200)
	body := data["body"].(map[string]any)
	if data["rev"] != float64(1) || body["draft"] == nil || body["objects"].([]any)[0].(map[string]any)["id"] != "b" {
		t.Fatal(data)
	}
	call("PATCH", "state", `{"rev":1,"token":"two","changes":[{"path":["objects",{"id":"b"}]},{"path":["objects",{"id":"a"},"x"],"after":3},{"path":["draft"],"after":null}]}`, 200)
	delta := call("GET", "state?since=0", "", 200)
	batches := delta["batches"].([]any)
	if len(batches) != 2 || batches[0].(map[string]any)["token"] != "one" || delta["body"] != nil {
		t.Fatal(delta)
	}
	data = call("GET", "state", "", 200)
	body = data["body"].(map[string]any)
	items := body["objects"].([]any)
	if v, ok := body["draft"]; !ok || v != nil || len(items) != 1 || items[0].(map[string]any)["x"] != float64(3) {
		t.Fatal(data)
	}
	call("PUT", "state", `{"rev":2,"body":{"objects":[]}}`, 200)
	if call("GET", "state?since=1", "", 200)["body"] == nil {
		t.Fatal("missing full state across legacy PUT")
	}
}

func TestBoundedChanges(t *testing.T) {
	call := changeRequest(t)
	for i := 0; i < 129; i++ {
		call("PATCH", "state", fmt.Sprintf(`{"rev":%d,"token":"t%d","changes":[{"path":["x"],"after":%d}]}`, i, i, i), 200)
	}
	if call("GET", "state?since=0", "", 200)["body"] == nil {
		t.Fatal("expected full state after eviction")
	}
	if len(call("GET", "state?since=1", "", 200)["batches"].([]any)) != 128 {
		t.Fatal("lost continuous revisions")
	}
	var l changeLog
	for i := 0; i < 3; i++ {
		data, _ := json.Marshal(strings.Repeat("x", 1<<20))
		l.add("d", i, data)
	}
	if len(l.entries) != 1 || l.size > 2<<20 {
		t.Fatal("byte limit exceeded")
	}
}

func TestDungeonChanges(t *testing.T) {
	call := changeRequest(t)
	const path = "dungeons?id=d"
	call("PATCH", path, `{"rev":0,"changes":[{"kind":"meta","id":"d","body":{"id":"d","image":"","name":"Hall","width":50,"height":50}}]}`, 200)
	call("PATCH", path, `{"rev":1,"changes":[{"kind":"objects","id":"a","body":{"id":"a","note":{"description":{"ref":"r"}}},"text":"secret note"}]}`, 200)
	data := call("GET", path+"&since=1", "", 200)
	if data["body"] != nil || len(data["batches"].([]any)) != 1 || strings.Contains(fmt.Sprint(data), "secret note") {
		t.Fatal(data)
	}
	call("DELETE", path+"&rev=2", "", 204)
	call("GET", path+"&since=1", "", 404)
}
