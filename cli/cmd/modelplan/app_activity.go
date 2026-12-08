// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// This observer lives in the existing app-server, not in the UI or an extra child. It runs every
// two seconds, so it opens session logs and ModelPlan's own cache only, never a credential file.
func appActivity(cache string) func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput {
	return appActivityClock(cache, time.Now, nil)
}

// appActivityClock takes the monotonic clock that paces discovery, so the idle-work gates can
// step the production observer through its discovery interval without waiting.
// The inventory is the app-server's shared history inventory; nil keeps a private one.
func appActivityClock(cache string, elapsed func() time.Time, inventory *logindex.Inventory) func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput {
	observer := speed.NewActivityObserver()
	if inventory == nil {
		inventory = &logindex.Inventory{}
	}
	logsIndex := &speed.ActivityLogIndex{Inventory: inventory}
	var reported []activityDiagnostic
	// ticket is the withdrawal ticket the caller took before it captured a (macrev2-1261-2).
	return func(ctx context.Context, a consent.Admission, ticket logindex.Ticket, now time.Time) []rows.ActivityInput {
		out, diags := observeAppActivity(ctx, observer, logsIndex, cache, a, ticket, now, elapsed())
		// The observer's own view for `doctor readers`, which opens no session itself: written only when
		// it changes, so an idle engine writes nothing.
		// Recording off is written too ("off"), so an older "yes" view does not stand.
		if ctx.Err() == nil && !reflect.DeepEqual(diags, reported) && writeActivityDiagnostics(cache, diags, now) == nil {
			reported = diags
		}
		return out
	}
}

// activityDiagnostic is one adapted tool's activity chain as one observation saw it (b10-owner-147:
// D521 shipped with no way to tell from a diagnostics export why a working tool did not turn its
// ring). Fixed words and counts only: no path, session, account or reference.
type activityDiagnostic struct {
	Tool string `json:"tool"`
	// Watched: yes; no_consent (its local history is not allowed); no_account (ZCode: no verified
	// reading of the account its configured key belongs to, so its log is not read); off.
	Watched string `json:"watched"`
	Logs    int    `json:"logs"`    // recent logs found under its history root
	Working int    `json:"working"` // turns in flight bound to an account
	// Unbound: turns in flight with no session bound to an account; they reach no ring or cockpit line.
	Unbound int `json:"unbound"`
	// Last: in doctor output, the age of the observation in whole seconds.
	Last string `json:"last,omitempty"`
}

func observeAppActivity(ctx context.Context, observer *speed.ActivityObserver, logsIndex *speed.ActivityLogIndex, cache string, a consent.Admission, ticket logindex.Ticket, now, elapsed time.Time) ([]rows.ActivityInput, []activityDiagnostic) {
	diags := []activityDiagnostic{{Tool: "claude", Watched: "off"}, {Tool: "codex", Watched: "off"}, {Tool: "zai", Watched: "off"}}
	if speed.Off() {
		observer.Observe(ctx, nil, nil, now)
		return nil, diags
	}
	home, _ := os.UserHomeDir()
	state := a.State()
	allowed := func(scope, tool string) bool {
		return state.AllowsScope(scope, a.Mode()) && !a.CleanupPending(scope) && !a.CleanupPending(tool)
	}
	claude, codex, zcode, zcodeRef := "", "", "", ""
	diags[0].Watched, diags[1].Watched, diags[2].Watched = "no_consent", "no_consent", "no_consent"
	if allowed(consent.ScopeClaudeLocalHistory, "claude") {
		claude = os.Getenv("CLAUDE_CONFIG_DIR")
		if claude == "" {
			claude = filepath.Join(home, ".claude")
		}
		diags[0].Watched = "yes"
	}
	if allowed(consent.ScopeCodexLocalHistory, "codex") {
		codex = quota.CodexHome()
		diags[1].Watched = "yes"
	}
	// ZCode's ledger has no account. Its one configured key does, and that reading also proves
	// ZCode points at Z.ai, so nothing needs to open ZCode's own settings here.
	if allowed(consent.ScopeZaiLocalHistory, "zai") {
		diags[2].Watched = "no_account"
		if zcodeRef = quota.ZCodeSubscription(cache, a, now); zcodeRef != "" {
			zcode = filepath.Join(home, ".zcode")
			diags[2].Watched = "yes"
		}
	}
	logs := logsIndex.LogsWith(claude, codex, zcode, a.Fence(), now, elapsed, ticket)
	bindings := []speed.ActivityBinding{}
	if len(logs) > 0 {
		bindings = speed.ExistingActivityBindings(cache, a)
	}
	diag := func(source string) *activityDiagnostic {
		switch source {
		case "claude-code":
			return &diags[0]
		case "codex":
			return &diags[1]
		case "zcode":
			return &diags[2]
		}
		return nil
	}
	for _, log := range logs {
		if d := diag(log.Source); d != nil {
			d.Logs++
		}
	}
	values := observer.Observe(ctx, logs, bindings, now)
	out := []rows.ActivityInput{}
	for _, v := range values {
		if v.Source == "zcode" && !v.RecordAt.Before(state.Scopes[consent.ScopeZaiLocalHistory].At) {
			v.SubscriptionRef = zcodeRef
		}
		inFlight := v.Phase != "finished" && now.Before(v.ExpiresAt)
		if v.SubscriptionRef == "" {
			if d := diag(v.Source); d != nil && inFlight {
				d.Unbound++
			}
			continue
		}
		if d := diag(v.Source); d != nil && inFlight {
			d.Working++
		}
		tool := v.Source
		switch tool {
		case "claude-code":
			tool = "claude"
		case "zcode":
			tool = "zai"
		}
		out = append(out, rows.ActivityInput{ToolID: tool, SubscriptionRef: v.SubscriptionRef, SessionRef: v.SessionRef, BindingVerified: true, Phase: rows.ActivityPhase(v.Phase), RecordAt: v.RecordAt, ExpiresAt: v.ExpiresAt})
	}
	return out, diags
}

// activityDiagnosticsFile holds the app-server observer's latest activityDiagnostic per tool.
func activityDiagnosticsFile(cache string) string {
	return filepath.Join(cache, "observed", "activity-diagnostics.json")
}

type activityDiagnostics struct {
	At    time.Time            `json:"at"`
	Tools []activityDiagnostic `json:"tools"`
}

func writeActivityDiagnostics(cache string, diags []activityDiagnostic, now time.Time) error {
	if cache == "" {
		return os.ErrInvalid
	}
	clamped := make([]activityDiagnostic, len(diags))
	for i, d := range diags {
		d.Logs, d.Working, d.Unbound = min(d.Logs, activityCountBound), min(d.Working, activityCountBound), min(d.Unbound, activityCountBound)
		clamped[i] = d
	}
	b, err := json.Marshal(activityDiagnostics{At: now.UTC().Truncate(time.Second), Tools: clamped})
	if err != nil {
		return err
	}
	path := activityDiagnosticsFile(cache)
	if err = os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".activity-*")
	if err != nil {
		return err
	}
	if _, err = f.Write(b); err == nil {
		err = f.Close()
	} else {
		f.Close()
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}

// activityTools and activityWatched are the only words an activity row may carry (review PRIV-1);
// activityCountBound is the largest count reported (DiagnosticsBundleFilter.activityCountBound).
var (
	activityTools   = map[string]bool{"claude": true, "codex": true, "zai": true}
	activityWatched = map[string]bool{"yes": true, "no_consent": true, "no_account": true, "off": true}
)

const activityCountBound = 10_000

// doctorActivity is what the running app's activity observer last saw, read from ModelPlan's cache
// (doctor readers opens no session log). Last is its age in whole seconds; nil when it never ran.
// The file is not trusted: it is read up to 64 KiB, and a row with any word outside the fixed sets
// or any count that is not a whole number in 0..activityCountBound is dropped whole.
func doctorActivity(cache string, now time.Time) []activityDiagnostic {
	f, err := os.Open(activityDiagnosticsFile(cache))
	if err != nil {
		return nil
	}
	defer f.Close()
	const limit = 64 << 10
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(b) > limit {
		return nil
	}
	var d struct {
		At    time.Time         `json:"at"`
		Tools []json.RawMessage `json:"tools"`
	}
	if json.Unmarshal(b, &d) != nil || d.At.IsZero() {
		return nil
	}
	last := "unknown"
	if age := now.Sub(d.At); age >= 0 {
		last = strconv.FormatInt(int64(age/time.Second), 10) + "s"
	}
	out := []activityDiagnostic{}
	for _, raw := range d.Tools {
		// Typed decode: a count must be a JSON number that is a whole int (a quoted number, a
		// fraction, a boolean or an array fails the row).
		var row struct {
			Tool    string `json:"tool"`
			Watched string `json:"watched"`
			Logs    *int   `json:"logs"`
			Working *int   `json:"working"`
			Unbound *int   `json:"unbound"`
		}
		if len(out) == 8 || json.Unmarshal(raw, &row) != nil || !activityTools[row.Tool] || !activityWatched[row.Watched] {
			continue
		}
		ok := true
		for _, n := range []*int{row.Logs, row.Working, row.Unbound} {
			ok = ok && n != nil && *n >= 0 && *n <= activityCountBound
		}
		if !ok {
			continue
		}
		out = append(out, activityDiagnostic{Tool: row.Tool, Watched: row.Watched, Logs: *row.Logs, Working: *row.Working, Unbound: *row.Unbound, Last: last})
	}
	return out
}
