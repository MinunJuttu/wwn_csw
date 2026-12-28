//go:build !linux && !darwin

package opentablemap

import "os"

func assetChangeTime(info os.FileInfo) int64 { return info.ModTime().UnixNano() }
