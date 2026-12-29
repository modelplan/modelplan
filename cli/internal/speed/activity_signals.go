// SPDX-License-Identifier: MIT
package speed

import (
	"slices"

	"github.com/modelplan/modelplan/cli/internal/historysource"
)

// ActivitySignal declares how one adapted tool's "a turn is running now" is read (D521, D507):
// the signal kind, the reference app method it ports, and whether this engine reads it yet.
// A tool joins in historysource and lifecycleShape (activity_signals_test.go).
type ActivitySignal = historysource.Signal

// Keep the scanner's roots independent of mutations to the public inventory.
var ActivitySignals = slices.Clone(activitySignals)

var activitySignals = historysource.Activity()
