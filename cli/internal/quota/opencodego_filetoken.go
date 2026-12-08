// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"strconv"
)

// fileToken: a change token of one file from its metadata only (never its content): device, inode, size,
// mode and mtime in nanoseconds; "-" for a missing file and "" for no path.
func fileToken(path string) string {
	if path == "" {
		return ""
	}
	fi, err := os.Lstat(path)
	if err != nil {
		return "-"
	}
	return fileIdentity(fi.Sys()) + "/" + strconv.FormatInt(fi.Size(), 10) + "/" + fi.Mode().String() + "/" + strconv.FormatInt(fi.ModTime().UnixNano(), 10)
}

func uitoa(v uint64) string { return strconv.FormatUint(v, 10) }
