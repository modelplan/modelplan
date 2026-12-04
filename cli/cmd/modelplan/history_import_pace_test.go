// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"testing"
	"time"
)

// An automatic import rests after each log in proportion to the time that log took, bounded,
// passes every progress report on, and a cancel ends a rest at once (first-run-cpu-throttle).
func TestPacedImportRestsInProportionAndStopsOnCancel(t *testing.T) {
	var reports [][2]int
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p := pacedImport(ctx, func(done, total int) { reports = append(reports, [2]int{done, total}) }, 3, time.Second)
	p(0, 2)                           // the count before the first log: no rest
	time.Sleep(20 * time.Millisecond) // reading log 1
	start := time.Now()
	p(1, 2)
	if rest := time.Since(start); rest < 50*time.Millisecond || rest > 500*time.Millisecond {
		t.Fatalf("rest after a 20 ms log = %v, want about 60 ms", rest)
	}
	time.Sleep(2 * time.Second) // a long log: the rest is capped
	cancel()
	start = time.Now()
	p(2, 2)
	if rest := time.Since(start); rest > 100*time.Millisecond {
		t.Fatalf("a cancelled import kept resting for %v", rest)
	}
	if len(reports) != 3 || reports[2] != [2]int{2, 2} {
		t.Fatalf("progress reports = %v", reports)
	}
	// Without a caller's callback the pacing still works.
	pacedImport(context.Background(), nil, 3, time.Second)(0, 1)
}
