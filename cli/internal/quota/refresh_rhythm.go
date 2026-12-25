// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 qunqin24. Licensed under the Apache License, Version 2.0.
//
// Ported from Pulse (github.com/qunqin24/Pulse) at 7e248229, Sources/Pulse/Usage/AdaptiveRefresh.swift,
// function interval(for:isWatched:now:); the file is the same at e02c7e6, which #3166 cites.
// Modified by ModelPlan (#3166): Swift to Go; the five-minute reader floor replaces Pulse's two
// minutes; the unwatched and constrained or hidden-panel caps are left out, for the five readers that
// use this are all watched in Pulse and no such signal reaches the engine.

package quota

import "time"

// readerFloor is the shortest time between two reads of one provider.
const readerFloor = 5 * time.Minute

// rhythmSignals are the reasons to ask soon; a zero time is a signal that was never seen.
type rhythmSignals struct {
	lastAgentActivity, lastChange, lastLooked time.Time
}

// rhythmInterval is how long to wait after a read before the next automatic one. Every signal is a
// reason to wait less than the ceiling; with none, the reader waits the ceiling.
func rhythmInterval(s rhythmSignals, now time.Time) time.Duration {
	quiet := time.Duration(-1)
	for _, at := range []time.Time{s.lastAgentActivity, s.lastChange, s.lastLooked} {
		if age := now.Sub(at); !at.IsZero() && age >= 0 && (quiet < 0 || age < quiet) {
			quiet = age
		}
	}
	wait := 30 * time.Minute
	switch {
	case quiet < 0:
	case quiet < 5*time.Minute:
		wait = 2 * time.Minute
	case quiet < time.Hour:
		wait = 5 * time.Minute
	case quiet < 4*time.Hour:
		wait = 15 * time.Minute
	}
	return max(wait, readerFloor)
}
