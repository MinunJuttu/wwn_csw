package opentablemap

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func uploadBackground(ctx context.Context, s *dungeonStore, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/dungeon-image", body).WithContext(ctx)
	r.Header.Set("X-Map-Write", "1")
	r.Header.Set("Content-Type", "application/octet-stream")
	w := httptest.NewRecorder()
	s.serve(w, r, r.URL.Path)
	return w
}

func TestBackgroundUploadLimits(t *testing.T) {
	t.Setenv("OPENTABLEMAP_DUNGEON_DIR", t.TempDir())
	db := testDB(t)
	if err := Register(http.NewServeMux(), db); err != nil {
		t.Fatal(err)
	}
	s, err := newDungeonStore(db)
	if err != nil {
		t.Fatal(err)
	}
	if cap(s.upload) != 2 || cap(s.decoder) != 1 {
		t.Fatal("expected two uploads sharing one decoder")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan int, 2)
	var writers []*io.PipeWriter
	for i := 0; i < 2; i++ {
		reader, writer := io.Pipe()
		defer writer.Close()
		writers = append(writers, writer)
		go func() {
			defer reader.Close()
			done <- uploadBackground(ctx, s, reader).Code
		}()
		// A completed write means this request has acquired an upload slot.
		if _, err := writer.Write([]byte{1}); err != nil {
			t.Fatal(err)
		}
	}
	png := pngData(t, 20, 10)
	if w := uploadBackground(ctx, s, bytes.NewReader(png)); w.Code != 429 || w.Header().Get("Retry-After") != "2" {
		t.Fatalf("expected retry, got %v", w)
	}
	cancel()
	for _, writer := range writers {
		writer.CloseWithError(context.Canceled)
		if code := <-done; code != 408 {
			t.Fatalf("cancelled stream: %d", code)
		}
	}

	s.decoder <- struct{}{}
	waiting, stop := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer stop()
	if w := uploadBackground(waiting, s, bytes.NewReader(png)); w.Code != 408 {
		t.Fatalf("decoder timeout: %d", w.Code)
	}
	<-s.decoder

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 20, 10)), nil); err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{png, buf.Bytes()} {
		truncated := data[:len(data)-2]
		if _, _, err := image.DecodeConfig(bytes.NewReader(truncated)); err != nil {
			t.Fatal(err)
		}
		if w := uploadBackground(context.Background(), s, bytes.NewReader(truncated)); w.Code != 400 {
			t.Fatalf("truncated image: %d", w.Code)
		}
	}
	if entries, err := os.ReadDir(s.dir); err != nil || len(entries) != 0 {
		t.Fatalf("files after failed uploads: %v, %v", entries, err)
	}
	for _, data := range [][]byte{png, buf.Bytes()} {
		if w := uploadBackground(context.Background(), s, bytes.NewReader(data)); w.Code != 200 {
			t.Fatalf("valid image: %d %s", w.Code, w.Body)
		}
	}
	if len(s.upload) != 0 || len(s.decoder) != 0 {
		t.Fatal("upload slots leaked")
	}
}
