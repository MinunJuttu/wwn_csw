package opentablemap

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

func assetAllowed(rel string) bool {
	kind, _, _ := strings.Cut(rel, "/")
	ext := strings.ToLower(filepath.Ext(rel))
	switch kind {
	case "icons":
		return ext == ".svg"
	case "dungeons":
		return ext == ".svg" || ext == ".png" || ext == ".webp"
	case "fonts":
		return ext == ".woff2" || ext == ".ttf" || ext == ".otf"
	}
	return rel == "map.png"
}

func assetVersion(info fs.FileInfo) string {
	return fmt.Sprintf("%x-%x", info.ModTime().UnixNano(), info.Size())
}

func assetCatalog(root string) map[string]any {
	versions := map[string]string{}
	out := map[string]any{"versions": versions}
	for _, kind := range []string{"icons", "fonts", "dungeons"} {
		paths := []string{}
		filepath.WalkDir(filepath.Join(root, kind), func(p string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() && kind == "dungeons" && p == filepath.Join(root, kind, "ends") {
				return filepath.SkipDir
			}
			if err != nil || !d.Type().IsRegular() {
				return nil
			}
			path, err := filepath.Rel(root, p)
			rel := filepath.ToSlash(path)
			if err != nil || !assetAllowed(rel) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			versions[rel] = assetVersion(info)
			if !strings.HasPrefix(rel, "dungeons/previews/") {
				paths = append(paths, rel)
			}
			return nil
		})
		out[kind] = paths
	}
	return out
}

func serveAsset(w http.ResponseWriter, r *http.Request, root, rel string) {
	if !fs.ValidPath(rel) || !assetAllowed(rel) {
		http.NotFound(w, r)
		return
	}
	file, err := os.OpenInRoot(root, filepath.FromSlash(rel))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	switch strings.ToLower(filepath.Ext(rel)) {
	case ".svg":
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	case ".webp":
		w.Header().Set("Content-Type", "image/webp")
	case ".png":
		w.Header().Set("Content-Type", "image/png")
	}
	if r.URL.Query().Get("v") == assetVersion(info) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	http.ServeContent(w, r, rel, info.ModTime(), file)
}
