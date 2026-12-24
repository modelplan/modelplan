// SPDX-License-Identifier: MIT

package testenv

import "time"

// JourneyPause passes between two steps of a reader journey. It is longer than the ten minutes a
// reader waits after a reading.
const JourneyPause = 11 * time.Minute
