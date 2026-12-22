//go:build !linux && !darwin

// SPDX-License-Identifier: MIT
package consent

import (
	"os"
	"time"
)

// Without a verified process-image census, the anonymous legacy marker is
// ambiguous. Leave it and any cleanup obligation in place.
func legacyWritersQuiescent() bool                 { return false }
func refreshLegacyMarker(*os.File, time.Time) bool { return false }

func privateLegacyMarker(string, os.FileInfo) bool { return false }
