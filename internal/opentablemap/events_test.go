package opentablemap

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Block in Flush until the test consumes a frame, like a slow reader.
type eventWriter struct {
	*httptest.ResponseRecorder
	ctx      context.Context
	frames   chan string
	ready    chan struct{}
	deadline time.Time
}

func (w *eventWriter) SetWriteDeadline(d time.Time) error {
	w.deadline = d
	return nil
}

func (w *eventWriter) Flush() {
	if w.ready != nil {
		close(w.ready)
		w.ready = nil
	}
	if w.deadline.IsZero() {
		panic("SSE flush without write deadline")
	}
	select {
	case w.frames <- w.Body.String():
	case <-w.ctx.Done():
	}
	w.Body.Reset()
}

func TestRevisionStream(t *testing.T) {
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	t.Setenv("OPENTABLEMAP_PASSWORD", "test-pass")
	mux := http.NewServeMux()
	if err := Register(mux, testDB(t)); err != nil {
		t.Fatal(err)
	}
	request := func(method, path, data string) *http.Request {
		r := httptest.NewRequest(method, "/opentablemap/api/"+path, strings.NewReader(data))
		r.SetBasicAuth("map", "test-pass")
		r.Header.Set("X-Map-Write", "1")
		r.Header.Set("Content-Type", "application/json")
		return r
	}
	write := func(method, path, data string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, request(method, path, data))
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
	}
	type revisionsFrame struct{ World, Catalog, Rev, Templates int }
	open := func() func(revisionsFrame) {
		ctx, cancel := context.WithCancel(t.Context())
		ready := make(chan struct{})
		w := &eventWriter{ready: ready, ResponseRecorder: httptest.NewRecorder(), frames: make(chan string), ctx: ctx}
		done := make(chan struct{})
		r := request("GET", "events?id=d", "").WithContext(ctx)
		go func() { defer close(done); mux.ServeHTTP(w, r) }()
		t.Cleanup(func() {
			cancel()
			select {
			case <-done:
				if !w.deadline.IsZero() {
					t.Error("idle deadline left set")
				}
			case <-time.After(2 * time.Second):
				t.Error("stream did not exit")
			}
		})
		select {
		case <-ready:
		case <-time.After(2 * time.Second):
			t.Fatal("initial flush missing")
		}
		return func(want revisionsFrame) {
			t.Helper()
			select {
			case frame := <-w.frames:
				var got revisionsFrame
				if json.Unmarshal([]byte(strings.TrimPrefix(frame, "data: ")), &got) != nil || got != want {
					t.Fatalf("frame %q, want %+v", frame, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatalf("no frame for %+v", want)
			}
		}
	}
	slow, fast := open(), open()
	// Both have read the initial state before we commit.
	fast(revisionsFrame{})
	write("PUT", "state", `{"rev":0,"body":{}}`, 200)
	fast(revisionsFrame{World: 1})
	write("PUT", "state", `{"rev":0,"body":{}}`, 409)
	write("PATCH", "dungeons?id=d", `{"rev":0,"changes":[{"kind":"meta","id":"d","body":{"id":"d","name":"Зал","image":"","width":10,"height":10}}]}`, 200)
	fast(revisionsFrame{World: 1, Catalog: 1, Rev: 1})
	write("PATCH", "dungeons?id=d", `{"rev":1,"changes":[{"kind":"objects","id":"s","body":{"id":"s","kind":"stroke"}}]}`, 200)
	fast(revisionsFrame{World: 1, Catalog: 1, Rev: 2})
	write("POST", "templates", `{"name":"Зал","body":{"width":2,"height":1,"tiles":[[0,0,1]],"parts":[],"rooms":[],"objects":[]}}`, 200)
	fast(revisionsFrame{World: 1, Catalog: 1, Rev: 2, Templates: 1})
	write("DELETE", "dungeons?id=d&rev=2", "", 204)
	final := revisionsFrame{World: 1, Catalog: 2, Templates: 1}
	fast(final)
	slow(revisionsFrame{})
	slow(final)
	open()(final)
}
