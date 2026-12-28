package opentablemap

import (
	"os"
	"syscall"
)

func assetChangeTime(info os.FileInfo) int64 {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return st.Ctimespec.Nano()
	}
	return info.ModTime().UnixNano()
}
