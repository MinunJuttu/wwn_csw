package opentablemap

import (
	"os"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// A single nonblocking descriptor for the whole tree. No idle polling or
// goroutine. Any event (including queue overflow) invalidates the snapshot.
type assetWatch struct {
	events *os.File
	retry  time.Time
}

func newAssetWatch(root string) *assetWatch {
	w := &assetWatch{retry: time.Now().Add(30 * time.Second)}
	if fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC); err == nil {
		w.events = os.NewFile(uintptr(fd), "map assets")
		w.addDir(root)
	}
	return w
}

func (w *assetWatch) addDir(dir string) {
	if w.events == nil {
		return
	}
	const mask = unix.IN_CREATE | unix.IN_DELETE | unix.IN_MOVED_FROM | unix.IN_MOVED_TO | unix.IN_MODIFY | unix.IN_CLOSE_WRITE | unix.IN_ATTRIB | unix.IN_DELETE_SELF | unix.IN_MOVE_SELF
	if _, err := unix.InotifyAddWatch(int(w.events.Fd()), dir, mask); err != nil {
		w.close()
	}
}

func (w *assetWatch) changed() bool {
	if w.events == nil {
		return !time.Now().Before(w.retry)
	}
	var buf [4096]byte
	_, err := unix.Read(int(w.events.Fd()), buf[:])
	return err != unix.EAGAIN
}

func (w *assetWatch) close() {
	if w.events != nil {
		w.events.Close()
		w.events = nil
	}
}

func (w *assetWatch) addFile(string, os.FileInfo) {}

func assetChangeTime(info os.FileInfo) int64 {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return st.Ctim.Nano()
	}
	return info.ModTime().UnixNano()
}
