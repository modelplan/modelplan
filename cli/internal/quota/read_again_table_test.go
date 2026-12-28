// SPDX-License-Identifier: MIT
package quota_test

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

// The whole rule of #3219 in one table: every tool, every signal, every kind of reading. Each cell is
// the earliest next read, counted from the last attempt, as the app's scheduler makes it. The signal
// comes 10 seconds after that attempt.

// readAgainWait: a signal's read goes exactly then. An ordinary back-off also has the scheduler's spread
// of up to 30 seconds.
type readAgainWait struct {
	after  time.Duration
	spread bool
}

type readAgainRow struct {
	signal string
	// never: the first read failed. kept: the last read was good. failed: it failed after a good one.
	never, kept, failed readAgainWait
}

func readAgainTable() map[string][]readAgainRow {
	exactly := func(d time.Duration) readAgainWait { return readAgainWait{after: d} }
	ordinary := func(minutes time.Duration) readAgainWait { return readAgainWait{minutes * time.Minute, true} }
	floor, minute, asked := exactly(5*time.Minute), exactly(time.Minute), exactly(30*time.Second)
	first := exactly(20 * time.Second)
	all := func(signal string) readAgainRow { return readAgainRow{signal, floor, floor, floor} }
	// Saved logins: 30 minutes is the slowest step of the read rhythm (#3166). They read with no key.
	login := []readAgainRow{all("manual"), {"network back", floor, ordinary(30), floor}, all("other account"), all("signed in again")}
	// A key pasted in ModelPlan; there is no sign-in.
	pasted := []readAgainRow{all("manual"), {"network back", floor, ordinary(10), floor}, all("new key"), all("other account")}
	return map[string][]readAgainRow{
		"claude": login,
		"gemini": login,
		"grok":   login,
		"kimi":   login,
		// Cursor keeps its sign-in in the database it writes all the time, so after a good read, or a failure
		// that is not about the sign-in, a change there says nothing.
		"cursor": {all("manual"), {"network back", floor, ordinary(30), floor}, {"other account", ordinary(10), ordinary(30), ordinary(10)}, {"signed in again", floor, ordinary(30), floor}},
		// A requested retry of a failed Codex or GLM read goes after 30 seconds (K6). A Codex that never
		// answered is asked again after 20 seconds (G3-36), and one that did after five minutes when the
		// failure clears by itself, so no signal is needed there.
		"codex": {{"manual", first, floor, asked}, {"network back", first, floor, ordinary(5)}, {"other account", first, floor, floor}, {"signed in again", first, floor, floor}},
		// Antigravity's local server, Kiro and Copilot show no account and no sign-in before they are read.
		// A lost network is no code of its own in Antigravity's local server.
		// The first good reading of either runtime is a change, so the rhythm calls for the floor (#3345).
		"antigravity": {all("manual"), {"network back", ordinary(10), floor, ordinary(10)}, {"other account", ordinary(10), floor, ordinary(10)}, {"signed in again", ordinary(10), floor, ordinary(10)}},
		"kiro":        {all("manual"), {"network back", floor, floor, floor}, {"other account", ordinary(30), floor, ordinary(30)}, {"signed in again", ordinary(30), floor, ordinary(30)}},
		"copilot":     {all("manual"), {"network back", floor, ordinary(10), floor}, {"other account", ordinary(10), ordinary(10), ordinary(10)}, {"signed in again", ordinary(10), ordinary(10), ordinary(10)}},
		// ZCode's files that name another key or account are read a minute after a failure while a reading of
		// the old one is kept (b8-owner-61).
		"zcode key":       {{"manual", asked, floor, asked}, {"network back", floor, ordinary(10), floor}, {"new key", floor, floor, minute}, {"other account", floor, floor, minute}},
		"zcode sign-in":   {{"manual", asked, floor, asked}, {"network back", floor, ordinary(10), floor}, {"other account", floor, floor, minute}, all("signed in again")},
		"glm key":         {{"manual", asked, floor, asked}, {"network back", floor, ordinary(10), floor}, all("new key"), all("other account")},
		"opencode go key": pasted,
		// These keys come from the environment alone: a running app sees no new one.
		// The app reads Kimi's key only when asked; TestReadAgainKimiKey has its automatic rows.
		"kimi key":    {all("manual")},
		"minimax key": {all("manual"), {"network back", floor, ordinary(10), floor}},
	}
}

func TestReadAgainTable(t *testing.T) {
	for tool, rows := range readAgainTable() {
		for _, row := range rows {
			for _, cell := range []struct {
				reading string
				want    readAgainWait
			}{{"never read", row.never}, {"kept", row.kept}, {"failed with a kept reading", row.failed}} {
				t.Run(tool+"/"+row.signal+"/"+cell.reading, func(t *testing.T) { readAgainCell(t, tool, row.signal, cell.reading, cell.want) })
			}
		}
	}
}

func readAgainCell(t *testing.T, tool, signal, reading string, want readAgainWait) {
	failure := "network"
	if signal == "signed in again" {
		failure = "expired"
	}
	first := ""
	if reading == "never read" {
		first = failure
	}
	r := newReadAgainRig(t, tool, first)
	last := time.Duration(0)
	if r.tool.Quiet != nil && reading == "kept" {
		r.tool.Quiet()
	}
	if reading == "failed with a kept reading" {
		last = 5 * time.Minute
		r.tool.Answer(failure)
		r.after(last)
		r.refresh()
		r.wantRead("the read that fails")
	}
	if failure == "network" && reading != "kept" && r.tool.TimedOut != nil {
		r.tool.TimedOut()
	}
	r.after(last + 10*time.Second)
	r.tool.Answer("")
	switch signal {
	case "network back":
		r.signal(wire.SignalNetworkLost)
		r.signal(wire.SignalNetworkReturned)
	case "new key", "signed in again":
		if r.tool.SignIn != nil {
			r.tool.SignIn()
		}
	case "other account":
		if r.tool.OtherAccount != nil {
			r.tool.OtherAccount()
		}
	}
	step := func(d time.Duration) {
		r.after(last + d)
		if signal == "manual" {
			r.refresh()
		}
	}
	step(want.after - time.Second)
	time.Sleep(60 * time.Millisecond)
	due := want.after
	if want.spread {
		due += 31 * time.Second
	}
	step(due)
	r.wantRead("the earliest next read")
	r.mu.Lock()
	defer r.mu.Unlock()
	// A read that began too early shows its own time, however late its call came.
	if got := r.readAt.Sub(r.tool.Start) - last; got != due {
		t.Fatalf("read %v after the last attempt, want %v", got, due)
	}
}

// A GLM key pasted in ModelPlan stays saved while ZCode's sign-in is what is read. It is no new key then.
func TestReadAgainUnusedPastedKey(t *testing.T) {
	for _, first := range []string{"", "network"} {
		r := newReadAgainRig(t, "zcode sign-in beside a pasted key", first)
		r.after(9*time.Minute + 59*time.Second)
		r.wantNone("inside the ordinary wait")
		r.after(10*time.Minute + 31*time.Second)
		r.wantRead("after the ordinary wait")
	}
}

// Claude Code writes its account file with every use. After a good read that alone is no sign-in.
func TestReadAgainClaudeAccountFileInUse(t *testing.T) {
	r := newReadAgainRig(t, "claude", "")
	r.tool.Quiet()
	r.after(time.Minute)
	r.tool.InUse()
	r.after(29*time.Minute + 59*time.Second)
	r.wantNone("inside the read rhythm")
	r.after(30 * time.Minute)
	r.wantRead("after the read rhythm")
}
