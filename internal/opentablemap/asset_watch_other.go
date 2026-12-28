//go:build !linux

package opentablemap

import (
	"os"
	"path/filepath"
	"time"
)

// Avoid opening one descriptor per asset on kqueue systems. Directory stamps
// catch additions and removals. Check in-place edits in bounded batches.
type assetStamp struct {
	path     string
	modified int64
	size     int64
}
type assetWatch struct {
	dirs, files []assetStamp
	cursor      int
	checked     time.Time
}

func stamp(path string) assetStamp {
	info, err := os.Lstat(path)
	if err != nil {
		return assetStamp{path: path}
	}
	return assetStamp{path, assetChangeTime(info), info.Size()}
}

func newAssetWatch(root string) *assetWatch {
	return &assetWatch{dirs: []assetStamp{stamp(root), stamp(filepath.Join(root, "map.png"))}, checked: time.Now()}
}

func (w *assetWatch) addDir(dir string) { w.dirs = append(w.dirs, stamp(dir)) }

func (w *assetWatch) changed() bool {
	for _, s := range w.dirs {
		if stamp(s.path) != s {
			return true
		}
	}
	n := min(64, len(w.files))
	if time.Since(w.checked) >= 30*time.Second {
		n = len(w.files)
		w.checked = time.Now()
	}
	for range n {
		s := w.files[w.cursor]
		if stamp(s.path) != s {
			return true
		}
		w.cursor = (w.cursor + 1) % len(w.files)
	}
	return false
}

func (w *assetWatch) close() {}

func (w *assetWatch) addFile(p string, info os.FileInfo) {
	w.files = append(w.files, assetStamp{p, assetChangeTime(info), info.Size()})
}
