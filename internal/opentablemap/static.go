package opentablemap

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const immutableAsset = "private, max-age=31536000, immutable"

type staticFile struct {
	data    []byte
	version string
}

func versioned(data []byte) staticFile {
	return staticFile{data, fmt.Sprintf("%x", sha256.Sum256(data))}
}

// Revalidate private resources only after the request has passed Basic Auth.
func (f staticFile) serve(w http.ResponseWriter, r *http.Request, name string) {
	w.Header().Set("ETag", `"`+f.version+`"`)
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(f.data))
}

// Keep the HTML and the URLs for its scripts and stylesheet in the same build.
func embeddedFiles() (map[string]staticFile, error) {
	files := make(map[string]staticFile)
	entries, err := assets.ReadDir(".")
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		name := entry.Name()
		data, err := assets.ReadFile(name)
		if err != nil {
			return nil, err
		}
		files[name] = versioned(data)
	}
	index := files["index.html"].data
	for name, file := range files {
		if name == "index.html" {
			continue
		}
		path := "/opentablemap/" + name
		index = bytes.ReplaceAll(index, []byte(`"`+path+`"`), []byte(`"`+path+"?v="+file.version+`"`))
	}
	files["index.html"] = staticFile{data: index}
	return files, nil
}

func serveEmbedded(w http.ResponseWriter, r *http.Request, name string, files map[string]staticFile) {
	f, ok := files[name]
	if !ok {
		http.NotFound(w, r)
		return
	}
	switch {
	case name == "index.html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case strings.HasSuffix(name, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	default:
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	}
	if f.version != "" && r.URL.Query().Get("v") == f.version {
		w.Header().Set("Cache-Control", immutableAsset)
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(f.data))
}
