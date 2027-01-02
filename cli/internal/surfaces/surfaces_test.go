// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

var update = flag.Bool("update-surfaces", false, "rewrite schema/app-cli/surfaces/scenes")

const golden = "../../../schema/app-cli/surfaces/scenes"

// A Tuesday, 10:30 in Shanghai.
var now = time.Date(2026, 12, 15, 2, 30, 0, 0, time.UTC)

func ptr[T any](v T) *T             { return &v }
func in(d time.Duration) *time.Time { return ptr(now.Add(d)) }

const (
	hour = time.Hour
	day  = 24 * time.Hour
)

// sub is one tool as the engine would report it. The scenes go through rows.Build, so they hold the whole Go path.
type sub struct {
	tool, plan string
	windows    []rows.WindowInput
	age        time.Duration
	failed     string
	balance    *float64
	keepUntil  *time.Time
	credits    *rows.CreditsInput // the credits of a plan, beside its quotas
	reserve    int
	lapses     *time.Time // when the first banked reset lapses
	running    bool
	consent    rows.Consent // default allowed
	unread     bool         // allowed, never read
	never      bool         // every attempt failed: nothing was ever read
	before     bool         // the engine's record says it was read on this Mac before, which keeps its place (D943)
	ref        string
	key        bool // read with a pasted API key
}

func window(kind string, length time.Duration, left float64, reset time.Duration) rows.WindowInput {
	return rows.WindowInput{Kind: kind, DurationSeconds: ptr(int64(length / time.Second)), Limit: "main", Pool: "main", ResetMode: "fixed", RemainingPercent: &left, ResetsAt: in(reset)}
}
func week(left float64, reset time.Duration) rows.WindowInput {
	return window("weekly", 7*day, left, reset)
}
func five(left float64, reset time.Duration) rows.WindowInput {
	return window("session", 5*hour, left, reset)
}
func month(left float64, reset time.Duration) rows.WindowInput {
	return window("monthly", 30*day, left, reset)
}
func mcp(left float64, reset time.Duration) rows.WindowInput {
	w := month(left, reset)
	w.Limit = "MCP"
	return w
}
func full(w rows.WindowInput) rows.WindowInput {
	w.Forecast = &rows.WindowForecast{Pace: "full", Basis: "recent-rate"}
	return w
}
func noReset(w rows.WindowInput) rows.WindowInput {
	w.ResetsAt = nil
	return w
}
func runsOut(w rows.WindowInput, after time.Duration) rows.WindowInput {
	w.Forecast = &rows.WindowForecast{Pace: "tight", Basis: "recent-rate", RunsOutAt: in(after)}
	return w
}

func project(subs ...sub) rows.Projection {
	return projectAt(now, subs...)
}

func projectAt(clock time.Time, subs ...sub) rows.Projection {
	input := rows.Input{Now: clock}
	for i, s := range subs {
		consent := s.consent
		if consent == "" {
			consent = rows.ConsentAllowed
		}
		if !slices.ContainsFunc(input.Catalogue, func(e rows.CatalogueEntry) bool { return e.ToolID == s.tool }) { // two accounts of one tool
			input.Catalogue = append(input.Catalogue, rows.CatalogueEntry{ToolID: s.tool, Detected: true, ReaderExists: true, SavedKey: s.key})
			input.Consents = append(input.Consents, rows.ConsentRecord{ToolID: s.tool, State: consent})
		}
		if consent != rows.ConsentAllowed {
			continue
		}
		if s.unread {
			input.Profiles = append(input.Profiles, rows.ProfileState{ToolID: s.tool, LatestAttempt: rows.AttemptResultNever})
			continue
		}
		if s.never {
			attempt := ptr(clock.Add(-time.Minute))
			input.Profiles = append(input.Profiles, rows.ProfileState{ToolID: s.tool, LatestAttempt: rows.AttemptResultFailed, AttemptedAt: attempt,
				LastFailure: &rows.FailureInput{Code: s.failed, At: attempt}})
			continue
		}
		if s.age == 0 {
			s.age = time.Minute
		}
		ref := s.ref
		if ref == "" {
			ref = fmt.Sprintf("%016x", i+1)
		}
		observed := ptr(clock.Add(-s.age))
		profile := rows.ProfileState{ToolID: s.tool, ProfileKey: ref, LatestAttempt: rows.AttemptResultSucceeded, AttemptedAt: observed, ObservedAt: observed,
			WithinFreshness: s.age < 30*time.Minute, FreshUntil: ptr(observed.Add(30 * time.Minute))}
		if s.failed != "" {
			profile.LatestAttempt, profile.WithinFreshness = rows.AttemptResultFailed, false
			profile.LastFailure = &rows.FailureInput{Code: s.failed, At: ptr(clock.Add(-time.Minute))}
		}
		account := rows.AccountInput{ToolID: s.tool, ProfileKey: ref, Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref, PlanID: s.plan}
		for _, w := range s.windows {
			if w.ObservedAt == nil {
				w.ObservedAt = observed
			}
			account.Windows = append(account.Windows, w)
		}
		if s.key {
			account.Route = rows.RouteAPIKeyAPI
		}
		if s.balance != nil {
			account.Route = rows.RouteAPIKeyAPI
			account.Credits = &rows.CreditsInput{Balance: s.balance, Unit: "money", Currency: "USD", ObservedAt: observed, KeepUntil: s.keepUntil}
		}
		if s.credits != nil {
			account.Credits = s.credits
		}
		if s.reserve > 0 {
			account.ResetCards = &rows.ResetCards{State: rows.ResetCardPartial, Count: &s.reserve, Truncated: true,
				Sources: []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: *observed}}}
		}
		if s.lapses != nil { // a complete list, the only kind that states its first expiry
			account.ResetCards.State, account.ResetCards.Truncated = rows.ResetCardComplete, false
			for n := range s.reserve {
				account.ResetCards.Items = append(account.ResetCards.Items, rows.ResetCardItem{ID: fmt.Sprintf("%064x", n+1), ExpiresAt: ptr(s.lapses.Add(time.Duration(n) * day))})
			}
		}
		if s.running {
			input.Activities = append(input.Activities, rows.ActivityInput{ToolID: s.tool, SubscriptionRef: ref, SessionRef: "aaaaaaaaaaaaaaaa", BindingVerified: true,
				Phase: rows.ActivityPhaseTool, RecordAt: clock.Add(-30 * time.Second), ExpiresAt: clock.Add(270 * time.Second)})
		}
		input.Profiles = append(input.Profiles, profile)
		input.Accounts = append(input.Accounts, account)
		if s.before {
			if input.Established == nil {
				input.Established = map[string]rows.Established{}
			}
			input.Established[s.tool] = rows.Established{SubscriptionRefs: []string{ref}, ReadAt: map[string]time.Time{ref: *observed}}
		}
	}
	return rows.Build(input)
}

func params() wire.SurfacesQueryParams {
	return wire.SurfacesQueryParams{Order: []string{}, Hidden: []string{}, Aliases: []wire.SurfaceAlias{}, Basis: wire.SurfaceBasisRemaining, TimeZone: "Asia/Shanghai", GlanceSlots: 8}
}

func at(p rows.Projection, when time.Time, change ...func(*Input)) wire.Surfaces {
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		panic(err)
	}
	input := Input{Projection: p, Params: params(), Zone: zone, Now: when}
	for _, f := range change {
		f(&input)
	}
	return Build(input)
}

var (
	codexOK   = sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{five(82, 3*hour), week(64, 4*day+3*hour)}, reserve: 1, running: true}
	codexOut  = sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{five(100, 5*hour), week(0, 26*hour)}, reserve: 1}
	claudeOK  = sub{tool: "claude", plan: "max", windows: []rows.WindowInput{five(62, 130*time.Minute), week(71, 98*hour)}}
	zcodeRisk = sub{tool: "zai", plan: "pro", windows: []rows.WindowInput{runsOut(week(56, 125*hour), 53*hour)}}
	gravity   = sub{tool: "antigravity", plan: "pro", windows: []rows.WindowInput{week(88, 140*hour)}}
	wallet    = sub{tool: "deepseek", balance: ptr(18.46)}
	kimi      = sub{tool: "kimi", plan: "kimi code", windows: []rows.WindowInput{week(34, 40*hour)}}
	gemini    = sub{tool: "gemini", plan: "pro", windows: []rows.WindowInput{week(74, 88*hour)}}
	minimax   = sub{tool: "minimax", plan: "minimax", windows: []rows.WindowInput{five(80, 204*time.Minute)}}
	kimiMonth = sub{tool: "kimi", plan: "kimi code", windows: []rows.WindowInput{five(90, 2*hour), week(60, 3*day), month(20, 9*day+hour)}}
	cursorLow = sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{runsOut(month(18, 310*hour), 90*hour)}}
)

func sceneNamed(t *testing.T, name string) scene {
	t.Helper()
	list := scenes()
	i := slices.IndexFunc(list, func(s scene) bool { return s.Name == name })
	if i < 0 {
		t.Fatalf("no scene %q", name)
	}
	return list[i]
}

type scene struct {
	Name string `json:"name"`
	// Projection is the snapshot the scene was drawn from, for the web page's own check.
	Projection rows.Projection `json:"projection"`
	// Order is the saved order the scene was asked with, when it has one.
	Order []string `json:"order,omitempty"`
	// Hidden and ResetEvents are what else the scene was asked with.
	Hidden      []string          `json:"hidden,omitempty"`
	ResetEvents []rows.ResetEvent `json:"resetEvents,omitempty"`
	// The native card reads its forecast from the snapshot alongside the projection.
	Forecasts []wire.CockpitForecast `json:"forecasts,omitempty"`
	// Aliases are the user's own names the scene was asked with.
	Aliases    []wire.SurfaceAlias `json:"aliases,omitempty"`
	Surfaces   wire.Surfaces       `json:"surfaces"`
	input      []sub
	readersOff bool
	peaks      []wire.CockpitPeak
	// Basis is what the scene's percentages count, when not what is left.
	Basis     wire.SurfaceBasis `json:"basis,omitempty"`
	spent     map[string]float64
	weekSpent map[string]float64
	unread    []wire.UnreadRecord
	refill    bool
}

// scenes are the prototype's Glance and widget states (D26 7.6, 8, 14; D880).
func scenes() []scene {
	failed := func(s sub, code string, age time.Duration) sub { s.failed, s.age = code, age; return s }
	out := []scene{
		{Name: "normal", input: []sub{codexOK, zcodeRisk, gravity, claudeOK}},
		{Name: "one", input: []sub{codexAll}},
		{Name: "used_up", input: []sub{codexOut, {tool: "claude", plan: "max", windows: []rows.WindowInput{five(0, 131*time.Minute), week(0, 140*hour)}}, {tool: "antigravity", plan: "pro", windows: []rows.WindowInput{week(0, 5*time.Minute)}}}},
		{Name: "unreadable", input: []sub{failed(codexOK, "login_expired", 70*time.Minute), failed(claudeOK, "network", 11*hour)}},
		{Name: "waiting", input: []sub{{tool: "codex", consent: rows.ConsentUnset}, {tool: "zai", consent: rows.ConsentUnset}, {tool: "antigravity", consent: rows.ConsentUnset}}},
		{Name: "loading", input: []sub{{tool: "codex", unread: true}, {tool: "claude", unread: true}}},
		{Name: "empty"},
		{Name: "old", input: []sub{func() sub { s := codexOK; s.age = 12 * time.Minute; return s }(), claudeOK}},
		{Name: "eight", input: []sub{codexOK, zcodeRisk, gravity, claudeOK, gemini, kimi, wallet, minimax}},
		{Name: "nine", input: []sub{codexOK, zcodeRisk, gravity, claudeOK, gemini, kimi, wallet, minimax, cursorLow}, Order: []string{}},
	}
	// The one that runs out early stands among the others, so its mark there is in the golden file too.
	for i := range 8 {
		out[len(out)-1].Order = append(out[len(out)-1].Order, fmt.Sprintf("%016x", i+1))
	}
	oldClaude := claudeOK
	oldClaude.age = 12 * time.Minute
	monthly := sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{month(70, 2*day)}}
	out = append(out,
		scene{Name: "months", input: []sub{cursorLow, {tool: "grok", plan: "supergrok", windows: []rows.WindowInput{month(0, 12*day)}}}},
		scene{Name: "week_and_month", input: []sub{claudeOK, kimiMonth, cursorLow}},
		// States of the widget's table that no scene above holds (#2971).
		scene{Name: "paid_use", input: []sub{claudeOK, {tool: "cursor", plan: "pro", windows: []rows.WindowInput{full(week(0, 140*hour))}}}},
		// The same widget with percentages counted as used: the numbers turn, the bar and the tick do not.
		// One of them works, so that its lamp stands beside the counted word.
		scene{Name: "counted_used", Basis: wire.SurfaceBasisUsed, input: []sub{func() sub { s := claudeOK; s.running = true; return s }(), zcodeRisk, gravity, codexOut}},
		// #3229: both Glance layouts show an early run-out, an exhausted week and a kept reading.
		scene{Name: "glance_used_four", Basis: wire.SurfaceBasisUsed, input: []sub{codexOut, zcodeRisk, gravity, oldClaude}},
		scene{Name: "glance_used_eight", Basis: wire.SurfaceBasisUsed, input: []sub{codexOut, zcodeRisk, gravity, oldClaude, gemini, kimi, minimax, monthly}},
		// Kept readings count what is used too: one asks the user, the other is only old.
		scene{Name: "kept_used", Basis: wire.SurfaceBasisUsed, input: []sub{failed(codexOK, "login_expired", 70*time.Minute), oldClaude}},
		scene{Name: "spent_today", weekSpent: map[string]float64{"0000000000000001": 21}, spent: map[string]float64{"0000000000000001": 3.4}, input: []sub{{tool: "deepseek", key: true}, wallet, claudeOK}},
		// #3272: the lit cells under a peak stay solid, and a third is no whole number of them.
		scene{Name: "peak_third", peaks: []wire.CockpitPeak{{RowID: "kimi", StartsAt: now.Add(-time.Hour), EndsAt: in(3 * hour), Status: "confirmed"}},
			input: []sub{{tool: "kimi", plan: "kimi code", windows: []rows.WindowInput{week(33, 40*hour)}}, kimi}},
		scene{Name: "mcp", input: []sub{codexOK, {tool: "zai", plan: "pro", windows: []rows.WindowInput{five(80, 3*hour), week(40, 3*day), mcp(5, 9*day)}}}},
	)
	today := announcedReset("codex", 0)
	today.Schedule = &rows.ResetSchedule{Precision: "date", From: now.Add(-10 * hour), Through: now.Add(14 * hour)}
	out = append(out, scene{Name: "glance_date_reset_today", input: []sub{codexOK}, ResetEvents: []rows.ResetEvent{today}})
	// The monthly amount has no allowance to draw on Glance. Keep the actual engine answers for the native pictures.
	monthlyCredits := func(amount float64, age time.Duration) sub {
		return sub{tool: "codex", plan: "pro", age: age, windows: []rows.WindowInput{{
			Kind: "monthly", Limit: "credits", UsedCredits: &amount, ResetsAt: in(hour),
		}}}
	}
	out = append(out,
		scene{Name: "monthly-credits-only", input: []sub{monthlyCredits(12.5, 0)}},
		scene{Name: "monthly-credits-mixed", input: []sub{monthlyCredits(12.5, 0), plan("kimi", noReset(week(0, hour)))}},
		scene{Name: "monthly-credits-old", input: []sub{monthlyCredits(12.5, hour)}},
		scene{Name: "monthly-credits-large", input: []sub{monthlyCredits(19614.375, 0)}},
		scene{Name: "monthly-credits-one", input: []sub{monthlyCredits(1, 0)}},
	)
	// #4697: the week is read now; the month's amount keeps the time of its own reading.
	oldMonth := sub{tool: "codex", plan: "pro", windows: []rows.WindowInput{week(70, 4*day), {
		Kind: "monthly", Limit: "credits", UsedCredits: ptr(12.5), ResetsAt: in(12 * day), ObservedAt: in(-25 * time.Minute),
	}}}
	out = append(out, scene{Name: "monthly_credits_old_week", input: []sub{oldMonth}})
	// The same month once the week has reset: no quota stands above its line, and it is still no headline.
	pastWeek := oldMonth
	pastWeek.windows = []rows.WindowInput{week(70, -10*time.Minute), oldMonth.windows[1]}
	out = append(out, scene{Name: "monthly_credits_old_alone", input: []sub{pastWeek}})
	// An old week above an older month: each keeps the time of its own reading.
	oldBoth := oldMonth
	oldBoth.age = 15 * time.Minute
	oldBoth.windows = []rows.WindowInput{oldMonth.windows[0], oldMonth.windows[1]}
	oldBoth.windows[1].ObservedAt = in(-40 * time.Minute)
	out = append(out, scene{Name: "monthly_credits_old_week_old", input: []sub{oldBoth}})
	// A week-only reply, then the week's reset: no quota to draw, and the month is older than the account's reading.
	noWindow := oldMonth
	noWindow.age = 15 * time.Minute
	noWindow.windows = []rows.WindowInput{week(70, -10*time.Minute), oldMonth.windows[1]}
	noWindow.windows[1].ObservedAt = in(-40 * time.Minute)
	out = append(out, scene{Name: "monthly_credits_old_no_window", input: []sub{noWindow}})
	// One credit read yesterday, and an amount read hours ago today.
	yesterday := oldMonth
	yesterday.windows = []rows.WindowInput{oldMonth.windows[0], oldMonth.windows[1]}
	yesterday.windows[1].UsedCredits, yesterday.windows[1].ObservedAt = ptr(1.0), in(-20*time.Hour)
	out = append(out, scene{Name: "monthly_credits_old_yesterday", input: []sub{yesterday}})
	hoursAgo := oldMonth
	hoursAgo.windows = []rows.WindowInput{oldMonth.windows[0], oldMonth.windows[1]}
	hoursAgo.windows[1].ObservedAt = in(-2 * time.Hour)
	out = append(out, scene{Name: "monthly_credits_old_hours", input: []sub{hoursAgo}})
	// Keep the Deck and hover card on the same engine readings.
	count := func(left float64, calls int64) rows.WindowInput {
		w := mcp(left, 9*day)
		w.MCPRemaining = &calls
		return w
	}
	alone := sub{tool: "zai", plan: "pro", windows: []rows.WindowInput{count(5, 3)}}
	old := alone
	old.age = 2 * hour
	out = append(out,
		scene{Name: "count-only", input: []sub{alone}},
		scene{Name: "count-only-old", input: []sub{old, codexOK}},
		scene{Name: "count-only-beside-used-up", input: []sub{alone, plan("codex", week(0, 3*day))}},
		scene{Name: "count-only-failed", input: []sub{failed(alone, "login_expired", 15*time.Minute)}},
		scene{Name: "count-used-up", input: []sub{{tool: "zai", plan: "pro", windows: []rows.WindowInput{five(80, 3*hour), week(40, 3*day), count(0, 0)}}}},
	)
	out = append(out, tableScenes()...)
	for i := range out {
		// The wire decoder requires both the provider and the publication identity.
		for j := range out[i].ResetEvents {
			event := &out[i].ResetEvents[j]
			if event.Provider == "" {
				event.Provider = map[string]string{"codex": "openai", "claude": "anthropic"}[event.RowID]
			}
			if event.Provider == "" {
				panic("missing provider on reset " + event.ID)
			}
			if event.Source.PublicationID == "" {
				event.Source.Kind = "publication"
				event.Source.PublicationID = "surface-scenes"
			}
		}
		out[i].Projection = project(out[i].input...)
		if out[i].Name == "glance_date_reset_today" {
			out[i].Projection.Rows = rows.WithDisplayEvents(out[i].Projection.Rows, out[i].ResetEvents, now.In(time.FixedZone("Shanghai", 8*3600)))
		}
		if out[i].refill {
			a := &out[i].Projection.Rows[0].Accounts[0]
			a.WidgetRefill = &rows.WidgetRefill{WindowID: a.Windows[0].ID, At: *a.ObservedAt, FromEmpty: true}
		}
		if out[i].readersOff {
			out[i].Projection = rows.Build(rows.Input{Now: now, ReadersOff: true})
		}
		out[i].Surfaces = at(out[i].Projection, now, func(in *Input) {
			in.Params.Order = append([]string{}, out[i].Order...)
			in.Params.Hidden = append([]string{}, out[i].Hidden...)
			in.Params.Aliases = append([]wire.SurfaceAlias{}, out[i].Aliases...)
			in.SpentSevenDays, in.Unread = out[i].weekSpent, out[i].unread
			in.ResetEvents, in.Peaks, in.SpentToday = out[i].ResetEvents, out[i].peaks, out[i].spent
			if out[i].Basis != "" {
				in.Params.Basis = out[i].Basis
			}
		})
	}
	return out
}

// #2592: a ZCode key's reading kept through a timeout stays usable for its first hour, and is still no calm state.
func TestAKeptReadingAfterATimeoutIsNotCalledCalm(t *testing.T) {
	kept := sub{tool: "zai", plan: "pro", key: true, failed: string(rows.CodeTimeout), age: 11 * time.Minute,
		windows: []rows.WindowInput{five(75, 4*hour), week(55, 5*day)}}
	broken := claudeOK
	broken.failed = string(rows.CodeNetwork)
	const cannot, early = "Nothing can be read now", "Too early to tell if it lasts"
	for _, c := range []struct {
		name, en, note string
		subs           []sub
	}{
		{"alone", cannot, "", []sub{kept}},
		{"beside a failed read", cannot, "", []sub{kept, broken}},
		{"beside one waiting for consent", cannot, "", []sub{kept, {tool: "codex", consent: rows.ConsentUnset}}},
		{"beside a failed read and one waiting for consent", cannot, "",
			[]sub{kept, broken, {tool: "codex", consent: rows.ConsentUnset}}},
		{"beside a good one", early, "", []sub{kept, gravity}},
	} {
		p := project(c.subs...)
		got := at(p, now).Glance
		if slices.ContainsFunc(got.Rows, func(r wire.SurfaceRow) bool { return r.RowID == "codex" }) {
			t.Fatalf("%s: a tool without permission is only in Settings (D943): %+v", c.name, got.Rows)
		}
		zcode := slices.IndexFunc(got.Rows, func(r wire.SurfaceRow) bool { return r.RowID == "zai" })
		if zcode < 0 || got.Rows[zcode].Plan.EN != "Can't read · last 10:19" {
			t.Fatalf("%s: the fixture is no kept reading: %+v", c.name, got.Rows)
		}
		if got.Sentence.EN != c.en || got.Note.EN != c.note {
			t.Errorf("%s: %q / %q, want %q / %q", c.name, got.Sentence.EN, got.Note.EN, c.en, c.note)
		}
	}
}

// noticeScene is one state of the Settings notifications section: what macOS says about permission,
// the user's switch, and the policy the app sends the engine in that state.
type noticeScene struct {
	Name       string                     `json:"name"`
	Permission string                     `json:"permission"`
	On         bool                       `json:"on"`
	Policy     wire.DesktopNoticeSettings `json:"policy"`
}

// noticeScenes crosses the three permission states with the switch. The switch alone sets Enabled:
// permission is a Mac fact the engine never sees. v1 asks for no forecast, expiry or stale notice.
func noticeScenes() []noticeScene {
	var out []noticeScene
	for _, permission := range []struct{ name, state string }{
		{"allowed", "authorized"}, {"not_asked", "notDetermined"}, {"denied", "denied"},
	} {
		for _, on := range []bool{true, false} {
			name := permission.name + "_off"
			if on {
				name = permission.name + "_on"
			}
			out = append(out, noticeScene{Name: name, Permission: permission.state, On: on,
				Policy: wire.DesktopNoticeSettings{Enabled: on, HiddenSubscriptions: []string{}}})
		}
	}
	return out
}

// asSent is a snapshot as a client without quotaConclusionV1 is sent it. The goldens a surface is held to carry that
// form while no surface draws the conclusion.
func asSent(p rows.Projection) rows.Projection {
	p.Rows = slices.Clone(p.Rows)
	for i := range p.Rows {
		accounts := slices.Clone(p.Rows[i].Accounts)
		for j := range accounts {
			accounts[j].QuotaConclusionPreview, accounts[j].QuotaDisplay = nil, slices.Clone(accounts[j].QuotaDisplay)
			for k := range accounts[j].QuotaDisplay {
				accounts[j].QuotaDisplay[k].Conclusion = nil
			}
		}
		p.Rows[i].Accounts = accounts
	}
	return p
}

// Generate in engine order. The filenames identify scenes independently of their position.
func sceneFiles(drawn []scene) (map[string][]byte, error) {
	files := map[string][]byte{}
	add := func(name string, value any) error {
		file := name + ".json"
		if name == "" || filepath.Base(file) != file || strings.Contains(name, "\\") {
			return fmt.Errorf("%s: invalid scene name", file)
		}
		if _, exists := files[file]; exists {
			return fmt.Errorf("%s: scene declared twice", file)
		}
		data, err := json.MarshalIndent(value, "", "  ")
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		files[file] = append(data, '\n')
		return nil
	}
	for name, value := range map[string]any{"version": 1, "now": now, "timeZone": "Asia/Shanghai",
		"hoverCards": hoverCards(), "noticeScenes": noticeScenes(), "glanceExpiry": expiryReply(),
		"walletExpiry": BuildQuery(walletExpiryInput()), "glanceExpiryPictures": expiryPictures()} {
		if err := add(name, value); err != nil {
			return nil, err
		}
	}
	for _, s := range drawn {
		s.Projection = asSent(s.Projection)
		if err := add(s.Name, s); err != nil {
			return nil, err
		}
	}
	return files, nil
}

func checkSceneFiles(dir string, files map[string][]byte, rewrite bool) error {
	if rewrite {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		file := entry.Name()
		if !entry.Type().IsRegular() {
			return fmt.Errorf("%s: expected a regular file", file)
		}
		if _, ok := files[file]; ok {
			continue
		}
		if !rewrite || filepath.Ext(file) != ".json" {
			return fmt.Errorf("%s: unexpected scene file", file)
		}
		if err := os.Remove(filepath.Join(dir, file)); err != nil {
			return err
		}
	}
	for file, data := range files {
		path := filepath.Join(dir, file)
		if rewrite {
			if err := os.WriteFile(path, data, 0644); err != nil {
				return err
			}
		}
		got, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !bytes.Equal(got, data) {
			return fmt.Errorf("%s: scene changed; run: go test ./internal/surfaces -args -update-surfaces", file)
		}
	}
	return nil
}

func TestScenesMatchTheGoldenFile(t *testing.T) {
	files, err := sceneFiles(scenes())
	if err != nil {
		t.Fatal(err)
	}
	if err := checkSceneFiles(golden, files, *update); err != nil {
		t.Fatal(err)
	}
}

func TestDuplicateSceneName(t *testing.T) {
	_, err := sceneFiles([]scene{{Name: "twice"}, {Name: "twice"}})
	if err == nil || !strings.Contains(err.Error(), "twice.json") {
		t.Fatalf("expected duplicate twice.json, got %v", err)
	}
}

func TestSceneDirectoryRejectsInvalidFiles(t *testing.T) {
	dir := t.TempDir()
	files := map[string][]byte{"one.json": []byte("{\"name\":\"one\"}\n")}
	check := func(file string) {
		t.Helper()
		if err := checkSceneFiles(dir, files, false); err == nil || !strings.Contains(err.Error(), file) {
			t.Fatalf("expected rejection naming %s, got %v", file, err)
		}
	}
	check("one.json")
	if err := checkSceneFiles(dir, files, true); err != nil {
		t.Fatal(err)
	}
	one, other := filepath.Join(dir, "one.json"), filepath.Join(dir, "other.json")
	if err := os.WriteFile(other, []byte("{\"name\":\"other\"}\n"), 0644); err != nil {
		t.Fatal(err)
	}
	check("other.json")
	if err := os.Remove(other); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(one, other); err != nil {
		t.Fatal(err)
	}
	check("other.json")
	if err := checkSceneFiles(dir, files, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(other); !os.IsNotExist(err) {
		t.Fatalf("stale scene remains: %v", err)
	}
}

func everyRow(s wire.Surfaces) []wire.SurfaceRow {
	return slices.Concat(s.Glance.Rows, s.Glance.RestRows, s.Widget.Rows)
}

// D26 8: "?" and "!" never meet; the widget inverts and never writes "!" (D826); every row can be spoken in both languages.
// The row says "inverted"; the native tile draws that as its "!" badge.
func TestD826EveryRowHasOneMarkOfItsForm(t *testing.T) {
	for _, s := range scenes() {
		for _, row := range slices.Concat(s.Surfaces.Glance.Rows, s.Surfaces.Glance.RestRows) {
			if row.Mark == wire.SurfaceMarkInverted {
				t.Errorf("%s: the Glance inverted %s", s.Name, row.Name.EN)
			}
		}
		for _, row := range s.Surfaces.Widget.Rows {
			if row.Mark == wire.SurfaceMarkWarning {
				t.Errorf("%s: the widget wrote \"!\" on %s", s.Name, row.Name.EN)
			}
			// D943, #3272: a "?" beside a number says that the user must act; it is an old, grey number.
			if row.Mark == wire.SurfaceMarkQuestion && (row.Emphasis != wire.SurfaceEmphasisNone || row.RunningUntil != nil ||
				row.Tile != wire.SurfaceTileUnreadable && !(row.Tile == wire.SurfaceTileKept && row.NeedsUser)) {
				t.Errorf("%s: a \"?\" on the wrong tile: %+v", s.Name, row)
			}
			// tile-failed-must-act-no-reading of the widget table: where no reading still holds, a dash stands beside the "?".
			if row.Tile == wire.SurfaceTileUnreadable && (row.Mark != wire.SurfaceMarkQuestion || row.Value != same("—") || row.Bar != nil) {
				t.Errorf("%s: a failed tile shows more than \"?\": %+v", s.Name, row)
			}
		}
		for _, row := range everyRow(s.Surfaces) {
			if row.Spoken.EN == "" || row.Spoken.ZH == "" {
				t.Errorf("%s: %s is silent", s.Name, row.Name.EN)
			}
		}
	}
}

// D26 8, the frozen order: projected run-out, return of something used up, no known change, nothing usable.
func TestConclusionFollowsTheFrozenOrder(t *testing.T) {
	spent := func(tool string, w rows.WindowInput) sub {
		return sub{tool: tool, plan: "pro", windows: []rows.WindowInput{w}}
	}
	for _, c := range []struct {
		name, zh, note string
		subs           []sub
	}{
		{"a run-out comes before an earlier return", "按当前速度，ZCode / GLM 每周额度约 周四 15:30 用完", "", []sub{codexOut, zcodeRisk}},
		{"the earliest run-out", "按当前速度，Codex 5时额度约 11:30 用完", "", []sub{{tool: "codex", windows: []rows.WindowInput{runsOut(five(20, 3*hour), hour)}}, zcodeRisk}},
		{"a run-out after the range is none", "7天内没有已知变化", "", []sub{{tool: "cursor", windows: []rows.WindowInput{runsOut(month(40, 20*day), 8*day)}}, gravity}},
		{"with monthly quotas only the range is 30 days", "按当前速度，Cursor 月额度约 12月23日 10:30 用完", "", []sub{{tool: "cursor", windows: []rows.WindowInput{runsOut(month(40, 20*day), 8*day)}}}},
		{"the earliest return", "Codex 周三 12:30 恢复", "", []sub{codexOut, spent("antigravity", week(0, 140*hour)), claudeOK}},
		{"the window that comes back last decides", "Claude Code 周一 06:30 恢复", "", []sub{{tool: "claude", windows: []rows.WindowInput{five(0, hour), week(0, 140*hour)}}, gravity}},
		{"an unknown reset is no return", "7天内没有已知变化", "", []sub{{tool: "codex", windows: []rows.WindowInput{{Kind: "weekly", DurationSeconds: ptr(int64(604800)), Limit: "main", Pool: "main", RemainingPercent: ptr(0.0)}}}, gravity}},
		{"nothing changes", "现在还看不出会不会提前用完", "", []sub{claudeOK, gravity}},
		{"only a wallet is left", "额度都用完了 · 按量可用：DeepSeek API", "最早恢复的是 Cursor：12天22时后", []sub{spent("cursor", month(0, 310*hour)), wallet}},
		{"nothing usable, back after the range", "Cursor 12月28日 08:30 恢复", "", []sub{spent("cursor", month(0, 310*hour)), spent("codex", week(0, 340*hour))}},
		{"a first run, no permission given yet", "找到 1 个订阅的登录，读之前先逐个问你", "", []sub{{tool: "codex", consent: rows.ConsentUnset}}},
		{"one granted, its first read running", "正在读取额度…", "ModelPlan 会自动重试", []sub{{tool: "codex", unread: true}, {tool: "zai", consent: rows.ConsentUnset}}},
	} {
		got := at(project(c.subs...), now).Glance
		if got.Sentence.ZH != c.zh || got.Note.ZH != c.note {
			t.Errorf("%s: %q / %q, want %q / %q", c.name, got.Sentence.ZH, got.Note.ZH, c.zh, c.note)
		}
	}
}

func TestHeldWindowDoesNotHidePlanOutage(t *testing.T) {
	refresh := now.Add(2 * time.Minute)
	unknown := week(0, 26*hour)
	unknown.ResetsAt = nil
	for _, tc := range []struct {
		name     string
		short    rows.WindowInput
		weekly   rows.WindowInput
		sentence string
		lane     string
	}{
		{"only the weekly window is exhausted", five(60, hour), week(0, 26*hour), "Codex 周三 12:30 恢复", "-26 + | 26"},
		{"both windows are exhausted", five(0, hour), week(0, 26*hour), "Codex 周三 12:30 恢复", "-26 + | 26"},
		{"one reset is unknown", five(0, hour), unknown, "现在都用不了 · 恢复时间未知", "-"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			makeProjection := func(windows ...rows.WindowInput) rows.Projection {
				return project(sub{tool: "codex", plan: "prolite", windows: windows})
			}
			var holds rows.QuotaWindowHolds
			initial := makeProjection(five(60, hour), week(80, 26*hour))
			holds.Apply(&initial, "consent", 1, now)
			heldID := initial.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID
			initialRow := at(initial, now).Glance.Rows[0]

			refreshed := makeProjection(tc.short, tc.weekly)
			holds.Apply(&refreshed, "consent", 1, refresh)
			verdict := refreshed.Rows[0].Accounts[0].QuotaDisplay[0]
			if heldID == "" || verdict.LimitingWindowID != heldID || verdict.Available || verdict.State != rows.QuotaStateUsedUp {
				t.Fatalf("expected a held display window and an unavailable plan, got %+v", verdict)
			}
			surfaces := at(refreshed, refresh)
			if *tc.short.RemainingPercent == 0 {
				want := "26h"
				if tc.weekly.ResetsAt == nil {
					want = "—"
				}
				widget := surfaces.Widget.Rows[0]
				if got := widget.Value.EN + widget.Unit.EN; got != want {
					t.Errorf("widget recovery = %q, want %q", got, want)
				}
				if widget.LabelLong.EN != "wk back" {
					t.Errorf("widget recovery label = %q, want wk back", widget.LabelLong.EN)
				}
			}
			glance := surfaces.Glance
			row := glance.Rows[0]
			if row.Label != initialRow.Label || (*tc.short.RemainingPercent > 0 && row.Value != initialRow.Value) {
				t.Errorf("held display changed: %v %v, previously %v %v", row.Label, row.Value, initialRow.Label, initialRow.Value)
			}
			if glance.Sentence.ZH != tc.sentence {
				t.Errorf("sentence = %q, want %q", glance.Sentence.ZH, tc.sentence)
			}
			if got := drawn(row.Lane); got != tc.lane {
				t.Errorf("lane = %q, want %q", got, tc.lane)
			}
		})
	}
}

func TestHeldWindowDoesNotHidePlanRunOut(t *testing.T) {
	refresh := now.Add(2 * time.Minute)
	for _, tc := range []struct {
		name  string
		short rows.WindowInput
	}{
		{"weekly forecast only", five(60, hour)},
		{"weekly forecast is earlier", runsOut(five(60, hour), 45*time.Minute)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			makeProjection := func(windows ...rows.WindowInput) rows.Projection {
				return project(sub{tool: "codex", plan: "prolite", windows: windows})
			}
			var holds rows.QuotaWindowHolds
			initial := makeProjection(five(60, hour), week(80, 26*hour))
			holds.Apply(&initial, "consent", 1, now)
			heldID := initial.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID
			initialRow := at(initial, now).Glance.Rows[0]

			refreshed := makeProjection(tc.short, runsOut(week(80, 26*hour), 30*time.Minute))
			holds.Apply(&refreshed, "consent", 1, refresh)
			verdict := refreshed.Rows[0].Accounts[0].QuotaDisplay[0]
			if heldID == "" || verdict.LimitingWindowID != heldID || !verdict.Available || verdict.State != rows.QuotaStateRunsOut {
				t.Fatalf("expected a held display window and an available plan with risk, got %+v", verdict)
			}
			surfaces := at(refreshed, refresh)
			row := surfaces.Glance.Rows[0]
			if row.Label != initialRow.Label || row.Value != initialRow.Value {
				t.Errorf("held display changed: %v %v, previously %v %v", row.Label, row.Value, initialRow.Label, initialRow.Value)
			}
			if got := surfaces.Glance.Sentence.ZH; got != "按当前速度，Codex 每周额度约 11:00 用完" {
				t.Errorf("sentence = %q, want the weekly forecast", got)
			}
			said := surfaces.Widget.Rows[0].Speech
			if said == nil || said.Window != text("5时", "5-hour") || said.Timing != text("周额度预计 28分后用完", "weekly quota runs out in 28m") {
				t.Errorf("speech = %+v, want the weekly run-out under the held window", said)
			}
			if row.Mark != wire.SurfaceMarkWarning || surfaces.Widget.Rows[0].Mark != wire.SurfaceMarkInverted {
				t.Errorf("warnings = %q and %q", row.Mark, surfaces.Widget.Rows[0].Mark)
			}
			if got := drawn(row.Lane); got != "+0.5 -26 + | 26" {
				t.Errorf("lane = %q, want the weekly forecast outage", got)
			}
		})
	}
}

func TestHeldWindowRetainsItsOwnFreshness(t *testing.T) {
	build := func(weekly float64) rows.Projection {
		return project(sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{five(60, hour), week(weekly, 26*hour)}})
	}
	var holds rows.QuotaWindowHolds
	initial := build(80)
	holds.Apply(&initial, "consent", 1, now)
	heldID := initial.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID
	refreshed := build(45)
	for i := range refreshed.Rows[0].Accounts[0].Windows {
		w := &refreshed.Rows[0].Accounts[0].Windows[i]
		if w.ID == heldID {
			w.ObservedAt = in(-11 * time.Minute)
		}
	}
	refresh := now.Add(2 * time.Minute)
	holds.Apply(&refreshed, "consent", 1, refresh)
	verdict := refreshed.Rows[0].Accounts[0].QuotaDisplay[0]
	if verdict.LimitingWindowID != heldID || verdict.State != rows.QuotaStateNormal || !verdict.Available {
		t.Fatalf("expected a held display window and a usable plan, got %+v", verdict)
	}
	surfaces := at(refreshed, refresh)
	glance, widget := surfaces.Glance.Rows[0], surfaces.Widget.Rows[0]
	if glance.Value.EN != "60" || glance.Emphasis != wire.SurfaceEmphasisNone || glance.Plan.EN != "13m ago" ||
		!strings.Contains(glance.Spoken.EN, "read 13 min ago") {
		t.Errorf("Glance must show the held value with its own age: %+v", glance)
	}
	if widget.Value.EN != "60" || widget.Label.EN != "old" || widget.Emphasis != wire.SurfaceEmphasisNone {
		t.Errorf("widget must caption the held value as old: %+v", widget)
	}
}

func TestTheCardDoesNotShowAKeptWindowAsCurrent(t *testing.T) {
	build := func(weekly float64) rows.Projection {
		return project(sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{five(60, hour), week(weekly, 26*hour)}})
	}
	var holds rows.QuotaWindowHolds
	initial := build(80)
	holds.Apply(&initial, "consent", 1, now)
	heldID := initial.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID
	refreshed := build(45)
	for i := range refreshed.Rows[0].Accounts[0].Windows {
		if w := &refreshed.Rows[0].Accounts[0].Windows[i]; w.ID != heldID {
			w.ObservedAt = in(-11 * time.Minute)
		}
	}
	holds.Apply(&refreshed, "consent", 1, now)
	card := at(refreshed, now).Widget.Rows[0].Card
	if card == nil || len(card.Windows) != 2 {
		t.Fatalf("card = %+v", card)
	}
	for _, w := range card.Windows {
		switch w.Name.EN {
		case "5h":
			if w.Detail == (rows.Text{}) || w.Pace == (rows.Text{}) || w.Bar.Needle == nil || w.Tooltip == nil {
				t.Errorf("the current window lost its time: %+v", w)
			}
		case "Week":
			if w.Detail != (rows.Text{}) || w.Pace != (rows.Text{}) || w.Bar.Needle != nil || w.Tooltip != nil || w.Emphasis != wire.SurfaceEmphasisNone {
				t.Errorf("the kept window reads as current: %+v", w)
			}
		default:
			t.Errorf("unexpected window: %+v", w)
		}
	}
}

func TestTheCardsKeptPaidWindowHasNoCountdown(t *testing.T) {
	card := at(project(sub{tool: "codex", age: 20 * time.Minute, windows: []rows.WindowInput{full(five(0, 2*hour))}}), now).Widget.Rows[0].Card
	if card == nil || len(card.Windows) != 1 {
		t.Fatalf("card = %+v", card)
	}
	// Paid use writes its countdown into the tooltip; a kept window has its read time there instead.
	if w := card.Windows[0]; w.Detail != (rows.Text{}) || w.Tooltip == nil || !strings.Contains(w.Tooltip.EN, "last ok") {
		t.Errorf("window = %+v, tooltip = %+v", w, w.Tooltip)
	}
}

func TestSpeechNamesTheUsedUpWindowItTimes(t *testing.T) {
	build := func(left float64) rows.Projection {
		return project(sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{five(left, hour), week(left*2, 26*hour)}})
	}
	var holds rows.QuotaWindowHolds
	initial := build(30)
	holds.Apply(&initial, "consent", 1, now)
	spent := build(0)
	holds.Apply(&spent, "consent", 1, now.Add(time.Minute))
	row := at(spent, now.Add(time.Minute)).Widget.Rows[0]
	said := row.Speech
	// The five hours stay displayed, and the week is the one that comes back last.
	if said == nil || said.Window != text("周", "weekly") || said.State != text("用完", "used up") || said.Timing != text("1天1时后恢复", "back in 1d 1h") {
		t.Errorf("speech = %+v, row = %+v", said, row)
	}
}

func TestTheCardAsksForNoPermissionForALinkedFile(t *testing.T) {
	// Every window has reset since the last read; the engine's record keeps the place because the user must act.
	linked := sub{tool: "codex", windows: []rows.WindowInput{week(71, -hour)}, failed: string(rows.CodeFileLinked), age: 3 * day, before: true}
	row := at(project(linked), now).Widget.Rows[0]
	// A link is refused whatever access the app has: the step says that, and does not repeat the cause.
	want := text("登录文件的位置是链接，出于安全没有读取", "The sign-in file is behind a link; not read, for safety")
	if card := row.Card; card == nil || card.Cause != rows.Describe(rows.CodeFileLinked).Text || card.NextStep != want {
		t.Errorf("card = %+v", card)
	}
	if row.Speech == nil || row.Speech.NextStep != want {
		t.Errorf("speech = %+v", row.Speech)
	}
}

func TestRetainedWindowAvailabilityFollowsEngine(t *testing.T) {
	for _, tc := range []struct {
		age       time.Duration
		available bool
		sentence  string
		lane      string
	}{
		{45 * time.Minute, true, "No current reading", "+ | 26"},
		{70 * time.Minute, false, "Readings are out of date", "- | 26"},
	} {
		t.Run(tc.age.String(), func(t *testing.T) {
			p := project(sub{tool: "codex", plan: "prolite", age: tc.age, windows: []rows.WindowInput{week(70, 26*hour)}})
			verdict := p.Rows[0].Accounts[0].QuotaDisplay[0]
			if verdict.State != rows.QuotaStateStale || verdict.ReadingUsable != tc.available || verdict.Available != tc.available {
				t.Fatalf("unexpected engine verdict: %+v", verdict)
			}
			glance := at(p, now).Glance
			if glance.Rows[0].Value.EN != "70" {
				t.Errorf("kept percentage = %q, want 70", glance.Rows[0].Value.EN)
			}
			if got := glance.Sentence.EN; got != tc.sentence {
				t.Errorf("sentence = %q, want %q", got, tc.sentence)
			}
			if got := drawn(glance.Rows[0].Lane); got != tc.lane {
				t.Errorf("lane = %q, want %q", got, tc.lane)
			}
		})
	}
}

func expiryReply() wire.Surfaces {
	p := project(sub{tool: "codex", windows: []rows.WindowInput{five(42, time.Minute)}}, claudeOK)
	return BuildQuery(Input{Projection: p, Now: now, Zone: time.UTC, Params: params()})
}

func TestGlanceFreshWalletExpiresWhileWaitingForAnAnswer(t *testing.T) {
	deadline := now.Add(time.Minute)
	p := project(sub{tool: "deepseek", balance: ptr(42.0), keepUntil: &deadline})
	timeline := p.Rows[0].Accounts[0].QuotaDisplay
	if len(timeline) < 2 || timeline[0].State != rows.QuotaStateNormal || timeline[1].State != rows.QuotaStateNone {
		t.Fatalf("expected a fresh wallet to go straight to none: %+v", timeline)
	}

	reply := BuildQuery(Input{Projection: p, Now: now, Zone: time.UTC, Params: params()})
	if got := reply.Glance.Rows[0].Value; got != same("$42.00") {
		t.Fatalf("balance before expiry = %+v, want $42.00", got)
	}
	if len(reply.GlanceExpiries) == 0 || !reply.GlanceExpiries[0].At.Equal(deadline) {
		t.Fatalf("missing Glance expiry at %s: %+v", deadline, reply.GlanceExpiries)
	}
	row := reply.GlanceExpiries[0].Glance.Rows[0]
	if row.Value != same("—") || strings.Contains(fmt.Sprint(row.Spoken, row.SpokenPlain, row.Tooltip), "$42") {
		t.Errorf("expired balance still present: %+v", row)
	}
}

func walletExpiryInput() Input {
	kept := wallet
	kept.age = 23 * hour
	// The production quota adapter supplies the retention ceiling to rows.
	kept.keepUntil = in(day - kept.age)
	return Input{Projection: project(kept), Now: now, Zone: time.UTC, Params: params()}
}

func TestGlanceWalletExpiresWhileWaitingForAnAnswer(t *testing.T) {
	input := walletExpiryInput()
	reply := BuildQuery(input)
	before := reply.Glance.Rows[0]
	if before.Value.EN != "$18.46" || !strings.Contains(before.Spoken.EN, "$18.46") {
		t.Fatalf("missing kept wallet: %+v", before)
	}
	deadline := now.Add(hour)
	check := func(row wire.SurfaceRow) {
		t.Helper()
		if row.Value != same("—") || strings.Contains(fmt.Sprint(row.Spoken, row.SpokenPlain, row.Tooltip), "18.46") {
			t.Errorf("expired balance still present: %+v", row)
		}
	}
	input.Now = deadline
	check(BuildQuery(input).Glance.Rows[0])
	for _, expiry := range reply.GlanceExpiries {
		if expiry.At.Equal(deadline) {
			check(expiry.Glance.Rows[0])
			return
		}
	}
	t.Errorf("no replacement picture at %s", deadline)
}

func TestGlanceSubscriptionsHasItsOwnAction(t *testing.T) {
	p := project(sub{tool: "codex", never: true, failed: string(rows.CodeNetwork)}, sub{tool: "claude", consent: rows.ConsentUnset})
	row := at(p, now).Glance.Rows[0]
	if row.Name.EN != "Subscriptions" || row.Kind != wire.SurfaceRowSubscriptions {
		t.Fatalf("Subscriptions must open management: %+v", row)
	}
	if add := at(project(), now).Glance.Rows[0]; add.Kind != wire.SurfaceRowAdd {
		t.Fatalf("new tool must still offer add: %+v", add)
	}
}

func TestGlanceExpiryWhileWaitingForAnAnswer(t *testing.T) {
	before := expiryReply()
	if len(before.GlanceExpiries) == 0 || !before.GlanceExpiries[0].At.Equal(now.Add(time.Minute)) {
		t.Fatalf("missing Glance expiry at the 42%% deadline: %+v", before.GlanceExpiries)
	}
	after := before.GlanceExpiries[0].Glance
	if len(before.Glance.Rows) != 2 || len(after.Rows) != 2 || before.Glance.Rows[1].Value.EN != "42" {
		t.Fatalf("expected two rows ending with 42%%: %+v -> %+v", before.Glance.Rows, after.Rows)
	}
	got := after.Rows[1]
	if got.Value.EN == "42" || got.Short != nil || !strings.Contains(got.Spoken.EN, "out of date") {
		t.Errorf("expired reading: %+v", got)
	}
	if !reflect.DeepEqual(before.Glance.Rows[0], after.Rows[0]) {
		t.Errorf("unrelated row changed: %+v -> %+v", before.Glance.Rows[0], after.Rows[0])
	}
}

func TestGlanceExpiryWithdrawsUsabilityOfARetainedReading(t *testing.T) {
	kept := sub{tool: "codex", age: 30 * time.Minute, windows: []rows.WindowInput{five(42, 2*hour)}}
	reply := BuildQuery(Input{Projection: project(kept, claudeOK), Now: now, Zone: time.UTC, Params: params()})
	strip := func(g wire.Surface) string {
		t.Helper()
		if g.Lanes == nil {
			t.Fatal("missing Glance strip")
		}
		lanes := *g.Lanes
		i := slices.IndexFunc(lanes, func(l wire.SurfaceStripLane) bool { return l.RowID == kept.tool })
		if i < 0 {
			t.Fatal("missing retained reading on the strip")
		}
		return drawn(&lanes[i].Lane)
	}
	if got := strip(reply.Glance); got != "+" {
		t.Fatalf("the retained reading should still be usable: %q", got)
	}
	// The reading is usable through the hour, inclusive.
	deadline := now.Add(rows.RetainedAvailability - kept.age + time.Millisecond)
	i := slices.IndexFunc(reply.GlanceExpiries, func(e wire.SurfaceGlanceExpiry) bool { return e.At.Equal(deadline) })
	if i < 0 {
		t.Fatalf("missing Glance expiry at the end of retained availability: %v", deadline)
	}
	after := reply.GlanceExpiries[i].Glance
	if got := strip(after); got != "-" {
		t.Errorf("retained reading still usable on the strip: %q", got)
	}
	if after.Sentence.EN != "Codex reading is out of date" {
		t.Errorf("conclusion at withdrawal: %q", after.Sentence.EN)
	}
}

func TestGlanceExpiryBehindRestUpdatesConclusionAndStrip(t *testing.T) {
	expiring := sub{tool: "codex", windows: []rows.WindowInput{five(42, time.Minute)}}
	p := project(claudeOK, gravity, kimi, gemini, expiring)
	query := params()
	query.GlanceSlots = 4
	for i := range 5 {
		query.Order = append(query.Order, fmt.Sprintf("%016x", i+1))
	}
	reply := BuildQuery(Input{Projection: p, Now: now, Zone: time.UTC, Params: query})
	before := reply.Glance
	if len(before.Rows) != 4 || before.Rows[3].Kind != wire.SurfaceRowRest || !strings.Contains(before.Rows[3].Plan.EN, "Codex") {
		t.Fatalf("expected Codex behind +2: %+v", before.Rows)
	}
	var deadlines []time.Time
	for _, step := range reply.GlanceExpiries {
		deadlines = append(deadlines, step.At)
	}
	if len(deadlines) < 2 || !deadlines[0].Equal(now.Add(time.Minute)) || !deadlines[1].Equal(now.Add(9*time.Minute)) {
		t.Fatalf("expected the hidden reset before the visible readings go stale, got %v", deadlines)
	}
	after := reply.GlanceExpiries[0].Glance
	if !reflect.DeepEqual(before.Rows, after.Rows) {
		t.Fatal("the hidden reset changed a visible row or the +2 row")
	}
	if after.Sentence.EN != "Codex reading is out of date" {
		t.Errorf("conclusion at reset: %q", after.Sentence.EN)
	}
	for _, step := range reply.GlanceExpiries {
		if lanes := laneNames(t, step.Glance); slices.Contains(lanes, "Codex") {
			t.Errorf("withdrawn reading in the strip at %v: %v", step.At, lanes)
		}
	}
}

func TestGlanceExpiryUsesReadTimesAcrossMidnight(t *testing.T) {
	reply := expiryReply()
	midnight := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	var stale, nextDay *wire.Surface
	for _, step := range reply.GlanceExpiries {
		switch {
		case step.At.Equal(now.Add(9 * time.Minute)):
			stale = &step.Glance
		case step.At.Equal(midnight):
			nextDay = &step.Glance
		}
		data, err := json.Marshal(step.Glance)
		if err != nil {
			t.Fatal(err)
		}
		for _, relative := range []string{"ago", "分钟前", "前读到", " min ago"} {
			if bytes.Contains(data, []byte(relative)) {
				t.Errorf("relative age %q in picture at %v", relative, step.At)
			}
		}
	}
	if stale == nil || nextDay == nil {
		t.Fatal("missing ten-minute or midnight picture")
	}
	row := drawnRow(t, *stale, "claude")
	if row.Plan != text("上次 02:29", "last 02:29") || !strings.Contains(row.Spoken.EN, "last read 02:29") ||
		!strings.Contains(row.Spoken.ZH, "上次成功 02:29") {
		t.Fatalf("expected the read time in both languages: %+v", row)
	}
	for _, row := range nextDay.Rows {
		if row.Tooltip == nil || !strings.Contains(row.Tooltip.EN, "12/15 02:29") || !strings.Contains(row.Tooltip.ZH, "12/15 02:29") {
			t.Errorf("undated tooltip after midnight: %+v", row.Tooltip)
		}
	}
}

func nineExpiryReply() wire.Surfaces {
	visible := sub{tool: "codex", windows: []rows.WindowInput{five(42, 9*time.Minute)}}
	used := sub{tool: "claude", windows: []rows.WindowInput{five(0, 9*time.Minute)}}
	subs := []sub{visible, gravity, gemini, kimi, wallet, minimax, zcodeRisk, cursorLow, used}
	for i := 1; i < 7; i++ {
		subs[i].age = time.Second
	}
	in := Input{Projection: project(subs...), Now: now, Zone: time.UTC, Params: params()}
	for i := range subs {
		in.Params.Order = append(in.Params.Order, fmt.Sprintf("%016x", i+1))
	}
	return BuildQuery(in)
}

// Keep the first expiry of each face for the native capture, with the engine's own clock.
func expiryPictures() map[string]wire.SurfaceGlanceExpiry {
	one := func(s sub) wire.SurfaceGlanceExpiry {
		reply := BuildQuery(Input{Projection: project(s), Now: now, Zone: time.UTC, Params: params()})
		return reply.GlanceExpiries[0]
	}
	return map[string]wire.SurfaceGlanceExpiry{
		"expired-one-old":   one(codexOK),
		"expired-one-reset": one(sub{tool: "codex", windows: []rows.WindowInput{five(42, time.Minute)}}),
		"expired-nine":      nineExpiryReply().GlanceExpiries[0],
	}
}

func TestGlanceExpiryRebuildsTheMoreRow(t *testing.T) {
	reply := nineExpiryReply()
	before := reply.Glance.Rows[7]
	if before.Kind != wire.SurfaceRowRest || !strings.Contains(before.Plan.EN, " !") || !strings.Contains(before.Plan.EN, " used") {
		t.Fatalf("expected two marked subscriptions behind +2: %+v", before)
	}
	if len(reply.GlanceExpiries) == 0 || !reply.GlanceExpiries[0].At.Equal(now.Add(9*time.Minute)) {
		t.Fatal("missing the first expiry")
	}
	after := reply.GlanceExpiries[0].Glance
	rest := after.Rows[7]
	for _, words := range []rows.Text{rest.Plan, rest.Spoken, *rest.Tooltip} {
		if strings.Contains(words.EN, "!") || strings.Contains(words.EN, "used") || strings.Contains(words.EN, "runs out") ||
			strings.Contains(words.ZH, "!") || strings.Contains(words.ZH, "用完") {
			t.Errorf("expired mark or speech: %+v", words)
		}
	}
	if after.Rows[0].Short != nil || !reflect.DeepEqual(reply.Glance.Rows[1:7], after.Rows[1:7]) {
		t.Fatal("expected only the expired row and the more row to change")
	}
}

func TestGlanceExpiryKeepsTheAgeInTheSingleWindowsSpeech(t *testing.T) {
	p := project(codexOK)
	reply := BuildQuery(Input{Projection: p, Now: now, Zone: time.UTC, Params: params()})
	if len(reply.GlanceExpiries) == 0 || !reply.GlanceExpiries[0].At.Equal(now.Add(9*time.Minute)) {
		t.Fatal("expected the reading to go stale ten minutes after it was read")
	}
	single := reply.GlanceExpiries[0].Glance.Single
	if single == nil || single.Plan != text("上次 02:29", "last 02:29") || len(single.Windows) != 2 ||
		single.SpokenRead == nil || *single.SpokenRead != text("上次成功 02:29", "last read 02:29") {
		t.Fatalf("expected an old reading with its age: %+v", single)
	}
	for _, window := range single.Windows {
		if window.Emphasis != wire.SurfaceEmphasisNone || window.Pace != (rows.Text{}) {
			t.Errorf("the header alone should draw the read time: %+v", window)
		}
	}
}

func TestGlanceCountdownIsNotAnExpiry(t *testing.T) {
	p := project(sub{tool: "codex", windows: []rows.WindowInput{five(42, 5*time.Minute)}})
	reply := BuildQuery(Input{Projection: p, Now: now, Zone: time.UTC, Params: params()})
	if reply.NextChangeAt == nil || !reply.NextChangeAt.Before(now.Add(5*time.Minute)) {
		t.Fatal("expected a countdown before the reset")
	}
	if len(reply.GlanceExpiries) != 2 || !reply.GlanceExpiries[0].At.Equal(now.Add(5*time.Minute)) ||
		!reply.GlanceExpiries[1].At.Equal(time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("expected the reset and the midnight date change: %+v", reply.GlanceExpiries)
	}
	reset := reply.GlanceExpiries[0].Glance
	if reset.Single != nil || reset.Rows[0].Short != nil || reset.Rows[0].Value.EN == "42" ||
		reset.Columns.Short != (rows.Text{}) || reset.Columns.Long != (rows.Text{}) {
		t.Fatal("the single window must no longer show its percentage or column titles")
	}
}

func TestD791SurfacesDrawTheEngineAvailabilityNotice(t *testing.T) {
	expiring := sub{tool: "codex", windows: []rows.WindowInput{five(42, time.Minute)}}
	deadline := now.Add(time.Minute)
	every := text("读数已过期", "Readings are out of date")
	codex := text("Codex 读数已过期", "Codex reading is out of date")
	wantDetail := text("下次成功读取后更新", "Updates after the next successful read.")

	for _, c := range []struct {
		name     string
		subs     []sub
		at       time.Time
		forecast bool
		heading  rows.Text
		widget   rows.Text
	}{
		{"clock-only expiry", []sub{expiring}, deadline, false, every, rows.Text{}},
		{"mixed current and expired", []sub{expiring, claudeOK}, deadline, false, codex, rows.Text{}},
		{"forecast still comes first in Glance", []sub{expiring, zcodeRisk}, deadline, true, codex,
			text("ZCode / GLM 会提前用完", "ZCode / GLM runs out early")},
		{"rebuilt after expiry", []sub{{tool: "codex", windows: []rows.WindowInput{five(42, -time.Minute)}}}, now, false, every, rows.Text{}},
	} {
		t.Run(c.name, func(t *testing.T) {
			projection := project(c.subs...)
			if c.at.After(now) {
				before := at(projection, now)
				if before.NextChangeAt == nil || !before.NextChangeAt.Equal(deadline) {
					t.Fatalf("next change = %v, want expiry deadline %v", before.NextChangeAt, deadline)
				}
			}
			got := at(projection, c.at, func(in *Input) { in.Params.Seen = ptr([]string{}) })
			if got.Widget.Sentence != c.widget || got.Widget.Note != wantDetail {
				t.Errorf("widget notice = %+v / %+v, want %+v / %+v", got.Widget.Sentence, got.Widget.Note, c.widget, wantDetail)
			}
			if c.forecast {
				if !strings.HasPrefix(got.Glance.Sentence.EN, "At this pace, ") {
					t.Errorf("Glance lost its forecast: %+v / %+v", got.Glance.Sentence, got.Glance.Note)
				}
			} else if got.Glance.Sentence != c.heading || got.Glance.Note != wantDetail {
				t.Errorf("Glance notice = %+v / %+v, want %+v / %+v", got.Glance.Sentence, got.Glance.Note, c.heading, wantDetail)
			}
		})
	}
}

// One old reading never sounds like all of them: beside a usable reading, used up or not, the notice names the old ones.
func TestD791TheExpiryNoticeNamesTheOldReadingsBesideAUsableOne(t *testing.T) {
	old := func(tool string) sub {
		return sub{tool: tool, windows: []rows.WindowInput{five(42, -time.Minute)}}
	}
	spentBeyondTheRange := sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{month(0, 310*hour)}}
	for _, c := range []struct {
		name         string
		subs         []sub
		want, widget rows.Text
	}{
		{"two old beside a current one", []sub{old("codex"), old("claude"), gravity},
			text("Claude Code、Codex 读数已过期", "Claude Code, Codex readings are out of date"),
			rows.Text{}},
		{"old beside a current one that is used up", []sub{old("codex"), spentBeyondTheRange},
			text("Codex 读数已过期", "Codex reading is out of date"),
			text("Cursor 已用完", "Cursor used up")},
		{"every reading old", []sub{old("codex"), old("claude")}, text("读数已过期", "Readings are out of date"),
			rows.Text{}},
	} {
		got := at(project(c.subs...), now)
		if got.Glance.Sentence != c.want || got.Widget.Sentence != c.widget {
			t.Errorf("%s: %+v / %+v, want %+v / %+v", c.name, got.Glance.Sentence, got.Widget.Sentence, c.want, c.widget)
		}
	}
}

// What comes back goes ahead of the expiry notice, directly after a run-out (D26 8, #2644).
func TestD791AReturnComesBeforeTheExpiryNotice(t *testing.T) {
	expired := sub{tool: "claude", windows: []rows.WindowInput{five(42, -time.Minute)}}
	got := at(project(codexOut, expired), now).Glance
	if got.Sentence != text("Codex 周三 12:30 恢复", "Codex back Wed 12:30") || got.Note != (rows.Text{}) {
		t.Errorf("sentence = %+v / %+v, want the return ahead of the expiry notice", got.Sentence, got.Note)
	}
}

// D26 7.4: an unknown reset is written as unknown, never as "0".
func TestAnUnknownResetIsNeverZero(t *testing.T) {
	for _, left := range []float64{0, 40} {
		s := at(project(sub{tool: "codex", windows: []rows.WindowInput{{Kind: "weekly", DurationSeconds: ptr(int64(604800)), Limit: "main", Pool: "main", RemainingPercent: &left}}}), now)
		want := unknownTime
		if left == 0 {
			want = unknownReturn
		}
		if row := s.Glance.Rows[0]; row.Detail != want || row.Bar.Needle != nil {
			t.Errorf("%v%%: %+v", left, row)
		}
		if row := s.Widget.Rows[0]; left == 0 && (row.Value.ZH != "—" || row.Unit.ZH != "") {
			t.Errorf("widget: %+v", row)
		}
	}
}

// D26 8: the widget's return time is rounded up, never earlier than true.
func TestWidgetReturnTimeIsNeverEarlierThanTrue(t *testing.T) {
	units := map[string]time.Duration{"分": time.Minute, "时": time.Hour, "天": day}
	b := &builder{in: Input{Now: now}}
	for left := time.Second; left < 12*day; left += 97 * time.Second {
		value, unit := b.compact(in(left))
		var n float64
		if _, err := fmt.Sscanf(value.ZH, "%g", &n); err != nil {
			t.Fatal(value, err)
		}
		if shown := time.Duration(n * float64(units[unit.ZH])); shown < left-time.Second {
			t.Fatalf("%v is shown as %s%s", left, value.ZH, unit.ZH)
		}
	}
	for left, want := range map[time.Duration]string{30 * time.Second: "1分", 59 * time.Minute: "59分", hour: "1时", 26 * hour: "26时", 100 * hour: "100时", 100*hour + time.Minute: "4.2天", 140 * hour: "5.9天", 10 * day: "10天"} {
		if value, unit := b.compact(in(left)); value.ZH+unit.ZH != want {
			t.Errorf("%v is %s%s, want %s", left, value.ZH, unit.ZH, want)
		}
	}
}

// nextChangeAt: nothing drawn changes before it, whatever the instant it is asked at.
func TestNothingChangesBeforeNextChangeAt(t *testing.T) {
	for _, s := range scenes() {
		projection, when := project(s.input...), now.Add(17*time.Second)
		for range 60 {
			got := at(projection, when)
			if got.NextChangeAt == nil {
				break
			}
			next := *got.NextChangeAt
			if !next.After(when) {
				t.Fatalf("%s: asked at %v, next change %v", s.Name, when, next)
			}
			got.NextChangeAt = nil
			for _, probe := range []time.Time{when.Add(next.Sub(when) / 2), next.Add(-time.Millisecond)} {
				later := at(projection, probe)
				later.NextChangeAt = nil
				if !probe.Before(when) && !reflect.DeepEqual(got, later) {
					a, _ := json.Marshal(got)
					b, _ := json.Marshal(later)
					t.Fatalf("%s: drawn at %v, different at %v before %v\n%s\n%s", s.Name, when, probe, next, a, b)
				}
			}
			when = next
		}
	}
}

// D880, D886: every subscription is in a view, whatever the number of slots; both views are full.
// Since D925 there is no second view: a subscription has a row of its own or is named in the last one.
func TestD880D886ViewsHoldEverySubscription(t *testing.T) {
	names := func(list []wire.SurfaceRow) (out []string) {
		for _, row := range list {
			if row.Kind == wire.SurfaceRowSubscription {
				out = append(out, row.MemberID)
			}
		}
		return out
	}
	all := []sub{codexOK, zcodeRisk, gravity, claudeOK, gemini, kimi, wallet, minimax, cursorLow}
	for count := 1; count <= len(all); count++ {
		for slots := 4; slots <= 8; slots++ {
			s := at(project(all[:count]...), now, func(in *Input) { in.Params.GlanceSlots = slots })
			drawn := s.Glance.Rows
			if len(s.Glance.RestRows) != 0 {
				t.Errorf("%d in %d slots: %d rows on a second page", count, slots, len(s.Glance.RestRows))
			}
			if count <= slots {
				if len(names(drawn)) != count || len(drawn) != count {
					t.Errorf("%d in %d slots: %d rows", count, slots, len(drawn))
				}
				continue
			}
			hidden := count - slots + 1
			last := drawn[len(drawn)-1]
			if len(drawn) != slots || len(names(drawn)) != slots-1 || last.Kind != wire.SurfaceRowRest ||
				last.Name != text(fmt.Sprintf("另外 %d 个", hidden), fmt.Sprintf("%d more", hidden)) || len(strings.Split(last.Plan.ZH, "、")) != hidden || len(strings.Split(last.Plan.EN, ", ")) != hidden {
				t.Errorf("%d in %d slots: %d rows, the last is %+v", count, slots, len(drawn), last)
			}
		}
	}
	nine := sceneNamed(t, "nine").Surfaces
	if rest := nine.Widget.Rows[7]; rest.Value.ZH != "+2" || rest.Detail.ZH != "最少剩 18%" || rest.Mark != wire.SurfaceMarkInverted {
		t.Errorf("+N of the widget: %+v", rest)
	}
}

// The preferences of the three forms: one order, hidden members left out, aliases, shared names, the memory of good reads.
func TestPreferencesChooseAndNameTheRows(t *testing.T) {
	second := claudeOK
	second.ref = "00000000000000ff"
	p := project(codexOK, claudeOK, gravity)
	twice := project(claudeOK, second)
	list := func(s wire.Surfaces) string {
		var glance, widget []string
		tiles := []string{} // the widget has no tile for a subscription that waits for consent (D943)
		for _, row := range s.Glance.Rows {
			glance = append(glance, row.Name.EN)
			if !strings.HasPrefix(row.MemberID, "consent:") {
				tiles = append(tiles, row.Name.EN)
			}
		}
		for _, row := range s.Widget.Rows {
			widget = append(widget, row.Name.EN)
		}
		if !slices.Equal(tiles, widget) {
			t.Errorf("the forms differ: %v, %v", glance, widget)
		}
		return strings.Join(glance, ",")
	}
	codex, claude, gravityID := "0000000000000001", "0000000000000002", "0000000000000003"
	for _, c := range []struct {
		name, want string
		in         rows.Projection
		change     func(*wire.SurfacesQueryParams)
	}{
		{"saved order first, the rest as reported", "Antigravity,Claude Code,Codex", project(codexOK, claudeOK, gravity), func(p *wire.SurfacesQueryParams) { p.Order = []string{gravityID} }},
		{"hidden", "Claude Code", p, func(p *wire.SurfacesQueryParams) { p.Hidden = []string{codex, gravityID} }},
		{"alias", "Work,Codex,Antigravity", p, func(p *wire.SurfacesQueryParams) {
			p.Aliases = []wire.SurfaceAlias{{MemberID: claude, Alias: " Work "}}
		}},
		{"shared name", "Claude Code,Claude Code · 2", twice, func(*wire.SurfacesQueryParams) {}},
		{"the number stays with the subscription", "Claude Code · 2", twice, func(p *wire.SurfacesQueryParams) { p.Hidden = []string{"0000000000000001"} }},
		{"a good reading now counts as seen", "Claude Code,Codex,Antigravity", p, func(p *wire.SurfacesQueryParams) { p.Seen = &[]string{} }},
		{"a first read beside a subscription has no slot (D76)", "Codex", project(codexOK, sub{tool: "claude", unread: true}), func(*wire.SurfacesQueryParams) {}},
		{"a refused tool is not listed", "Codex", project(codexOK, sub{tool: "claude", consent: rows.ConsentDenied}), func(*wire.SurfacesQueryParams) {}},
		{"a tool without permission is in Settings only (D943)", "Codex", project(codexOK, sub{tool: "claude", consent: rows.ConsentUnset}), func(*wire.SurfacesQueryParams) {}},
	} {
		if got := list(at(c.in, now, func(in *Input) { c.change(&in.Params) })); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestUsedBasisCountsUp(t *testing.T) {
	s := at(project(codexOut, claudeOK), now, func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed })
	if row := s.Glance.Rows[0]; row.Value.ZH != "38" || row.Bar.Lit != 8 {
		t.Errorf("claude: %+v %+v", row.Value, row.Bar)
	}
	if row := s.Glance.Rows[1]; row.Value != text("用完", "Used") || row.Unit != (rows.Text{}) || row.Detail.ZH != "1天2时后恢复" {
		t.Errorf("codex: %+v", row)
	}
}

// #2971: the bar and its tick mean one thing whatever the numbers count: what is left, and the time left.
func TestTheBarAndTickShowWhatIsLeftInBothBases(t *testing.T) {
	p := project(claudeOK, zcodeRisk, gravity, codexOut, cursorLow)
	left := at(p, now)
	used := at(p, now, func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed })
	for _, pair := range [][2]wire.Surface{{left.Widget, used.Widget}, {left.Glance, used.Glance}} {
		for i, row := range pair[0].Rows {
			other := pair[1].Rows[i]
			if !reflect.DeepEqual(row.Bar, other.Bar) {
				t.Errorf("%s: bar %+v, counted as used %+v", row.MemberID, row.Bar, other.Bar)
			}
			for j, cell := range []*wire.SurfaceCell{row.Short, row.Long} {
				if twin := []*wire.SurfaceCell{other.Short, other.Long}[j]; cell != nil && !reflect.DeepEqual(cell.Bar, twin.Bar) {
					t.Errorf("%s: column %d bar %+v, counted as used %+v", row.MemberID, j, cell.Bar, twin.Bar)
				}
			}
		}
	}
}

// The running lamp follows the account's own fresh activity and goes out with it.
func TestClaudeSubagentLampUsesChildWrite(t *testing.T) {
	claude := codexOK
	claude.tool = "claude"
	p := project(claude)
	activity := &p.Rows[0].Accounts[0].Activity[0]
	activity.RecordAt = now.Add(-12 * time.Minute)
	child := now.Add(-9 * time.Minute)
	activity.SubagentAt = &child
	activity.ExpiresAt = child.Add(10 * time.Minute)
	if end := at(p, now).Widget.Rows[0].RunningUntil; end == nil || !end.Equal(activity.ExpiresAt) {
		t.Fatalf("subagent lamp deadline: %v", end)
	}
	if at(p, activity.ExpiresAt).Widget.Rows[0].RunningUntil != nil {
		t.Fatal("expired subagent lamp stayed on")
	}
}

func TestRunningLampEnds(t *testing.T) {
	p := project(codexOK)
	s := at(p, now)
	if until := s.Glance.Rows[0].RunningUntil; until == nil || !until.Equal(now.Add(270*time.Second)) || !strings.Contains(s.Glance.Rows[0].Spoken.ZH, "运行中") {
		t.Fatalf("not running: %+v", s.Glance.Rows[0])
	}
	if s := at(p, now.Add(270*time.Second)); s.Widget.Rows[0].RunningUntil != nil {
		t.Error("the lamp stayed on")
	}
}

// D905: recent activity alone cannot light the Glance lamp on a kept reading.
func TestGlanceHidesRunningLampOnOldAndFailedReadings(t *testing.T) {
	old, failed := codexOK, codexOK
	old.age = 45 * time.Minute
	failed.failed = string(rows.CodeLoginExpired)
	for name, input := range map[string]sub{"old": old, "failed": failed} {
		t.Run(name, func(t *testing.T) {
			p := project(input)
			if len(p.Rows[0].Accounts[0].Activity) == 0 {
				t.Fatal("expected recent activity on the account")
			}
			row := at(p, now).Glance.Rows[0]
			if row.Bar == nil || row.Emphasis != wire.SurfaceEmphasisNone {
				t.Fatalf("expected kept numbers: %+v", row)
			}
			if row.RunningUntil != nil {
				t.Errorf("Glance lamp lit until %v", row.RunningUntil)
			}
		})
	}
}

func TestPeakMarksTheHoursOfTheProvider(t *testing.T) {
	peak := func(in *Input) {
		in.Peaks = []wire.CockpitPeak{{RowID: "zai", StartsAt: now.Add(time.Hour), EndsAt: ptr(now.Add(2 * time.Hour))}}
	}
	for after, want := range map[time.Duration]bool{0: false, time.Hour: true, 2 * time.Hour: false} {
		if got := at(project(zcodeRisk), now.Add(after), peak).Widget.Rows[0].Peak; got != want {
			t.Errorf("after %v: %v", after, got)
		}
	}
}

// P2-34: the words the native Glance and widget write are Go's (D887, D791).
func TestP234WidgetAndGlanceWords(t *testing.T) {
	widget := func(s sub) wire.SurfaceRow { return at(project(s), now).Widget.Rows[0] }
	one := func(w rows.WindowInput) sub {
		return sub{tool: "codex", plan: "prolite", windows: []rows.WindowInput{w}}
	}
	m := func(d time.Duration) time.Duration { return d * time.Minute }
	for _, c := range []struct {
		name   string
		sub    sub
		zh, en [2]string // label, labelLong
	}{
		{"week, whole days round up", one(week(60, 4*day+3*hour)), [2]string{"周", "周 5天"}, [2]string{"wk", "wk 5d"}},
		{"five hours, whole hours round up", one(five(50, 2*hour+10*time.Minute)), [2]string{"5时", "5时 3时"}, [2]string{"5h", "5h 3h"}},
		{"exact hours stay", one(five(50, 3*hour)), [2]string{"5时", "5时 3时"}, [2]string{"5h", "5h 3h"}},
		{"below one hour, minutes", one(five(10, m(44)+30*time.Second)), [2]string{"5时", "5时 45分"}, [2]string{"5h", "5h 45m"}},
		{"59 minutes", one(five(10, m(59))), [2]string{"5时", "5时 59分"}, [2]string{"5h", "5h 59m"}},
		{"60 minutes carry into one hour", one(five(10, m(59)+30*time.Second)), [2]string{"5时", "5时 1时"}, [2]string{"5h", "5h 1h"}},
		{"one hour exactly", one(five(10, hour)), [2]string{"5时", "5时 1时"}, [2]string{"5h", "5h 1h"}},
		{"23 hours", one(week(10, 23*hour)), [2]string{"周", "周 23时"}, [2]string{"wk", "wk 23h"}},
		{"24 hours carry into one day", one(week(10, 23*hour+30*time.Minute)), [2]string{"周", "周 1天"}, [2]string{"wk", "wk 1d"}},
		{"24 hours exactly", one(week(10, 24*hour)), [2]string{"周", "周 1天"}, [2]string{"wk", "wk 1d"}},
		{"25 hours is two days", one(week(10, 25*hour)), [2]string{"周", "周 2天"}, [2]string{"wk", "wk 2d"}},
		{"month", one(month(40, 12*day)), [2]string{"月", "月 12天"}, [2]string{"mo", "mo 12d"}},
		{"used up", one(week(0, 26*hour)), [2]string{"恢复", "周 恢复"}, [2]string{"back", "wk back"}},
	} {
		row := widget(c.sub)
		if row.Label.ZH != c.zh[0] || row.LabelLong.ZH != c.zh[1] || row.Label.EN != c.en[0] || row.LabelLong.EN != c.en[1] {
			t.Errorf("%s: %q|%q / %q|%q, want %v / %v", c.name, row.Label.ZH, row.LabelLong.ZH, row.Label.EN, row.LabelLong.EN, c.zh, c.en)
		}
	}

	// Pay as you go: two decimals on the tile; the word "Balance" only for a real balance.
	for balance, want := range map[float64]string{18.46: "$18.46", 18.4: "$18.40", 5: "$5.00", 99.999: "$99.99", 123.9: "$123", 2500: "$2k"} {
		b := balance
		row := widget(sub{tool: "deepseek", balance: &b})
		if row.Value.ZH != want || row.Label.ZH != "余额" || row.Label.EN != "Balance" || row.LabelLong != row.Label {
			t.Errorf("%v: %q %+v", balance, want, row)
		}
	}
	// An API account without a balance has no number to name and no "Balance".
	if row := widget(sub{tool: "deepseek"}); strings.Contains(row.Label.ZH+row.Label.EN, "余额") || strings.Contains(row.Label.EN, "Balance") {
		t.Errorf("no balance: %+v", row)
	}
	// The Glance: the plan side says pay as you go, the value side says balance, never both twice.
	if row := at(project(wallet), now).Glance.Rows[0]; row.Plan.ZH != "按量付费" || row.Plan.EN != "Pay as you go" || row.Detail.ZH != "余额" || row.Detail.EN != "balance" || row.Value.ZH != "$18.46" {
		t.Errorf("glance payg: %+v", row)
	}

	// #2088: the words before a grant and without a subscription. tile-no-consent of the widget table (D943): a tool that
	// waits for permission has no cell, so the add tile is all there is.
	if tiles := at(project(sub{tool: "codex", consent: rows.ConsentUnset}), now).Widget.Rows; len(tiles) != 1 || tiles[0].Kind != wire.SurfaceRowAdd || tiles[0].MemberID != "" {
		t.Errorf("a tool without permission: %+v", tiles)
	}
	if row := at(project(), now).Widget.Rows[0]; row.Kind != wire.SurfaceRowAdd || row.Label != text("接入", "Add") || row.LabelLong != row.Label {
		t.Errorf("add tile: %+v", row)
	}

	// Reading: the word under the waiting squares, at every size (#3272).
	reading := at(project(sub{tool: "codex", unread: true}), now).Widget.Rows[0]
	if reading.Kind != wire.SurfaceRowReading || reading.Label != text("读取中", "Reading") || reading.Spoken.ZH != "Codex，读取中" || reading.Spoken.EN != "Codex, reading" {
		t.Errorf("reading tile: %+v", reading)
	}
	if offline := Offline(wire.SurfaceLoading).Widget.Rows[0]; offline.Label != text("读取中", "Reading") || offline.Tile != wire.SurfaceTileReading {
		t.Errorf("offline reading tile: %+v", offline)
	}
	// The Glance keeps its own window names.
	if row := at(project(sub{tool: "codex", windows: []rows.WindowInput{week(60, 4*day)}}), now).Glance.Rows[0]; row.Label.EN != "7d" || row.Label.ZH != "周" {
		t.Errorf("glance window: %+v", row.Label)
	}

	// The second line: empty when the plan is unknown or says the name again.
	for _, c := range []struct {
		name string
		sub  sub
		want string
	}{
		{"same as the name", kimi, ""},
		{"unknown", sub{tool: "codex", windows: []rows.WindowInput{week(60, 4*day)}}, ""},
		{"a plan of its own", codexOut, "Pro Lite · 可重置 1"},
	} {
		if got := at(project(c.sub), now).Glance.Rows[0].Plan.ZH; got != c.want && !(c.name == "a plan of its own" && got != "") {
			t.Errorf("%s: plan line %q, want %q", c.name, got, c.want)
		}
	}
	if got := at(project(kimi), now).Glance.Rows[0]; got.Name.EN != "Kimi Code" || got.Plan != (rows.Text{}) {
		t.Errorf("kimi: %q / %+v", got.Name.EN, got.Plan)
	}
}

// P2-34: the spoken text of the tucked-away strip also says that records are unread (the unread ledger).
func TestP234TuckedStripSaysUnreadRecords(t *testing.T) {
	record := func(expires time.Duration) wire.UnreadRecord {
		return wire.UnreadRecord{ID: strings.Repeat("a", 32), Source: "codex", SubscriptionRef: "0123456789abcdef", WindowID: "w", Severity: wire.UnreadWarning, ExpiresAt: now.Add(expires)}
	}
	for _, c := range []struct {
		name, zh, en string
		subs         []sub
		unread       []wire.UnreadRecord
	}{
		{"nothing", "", "", []sub{claudeOK}, nil},
		{"one record", "1 条未读", "1 unread", []sub{claudeOK}, []wire.UnreadRecord{record(time.Hour)}},
		{"two records", "2 条未读", "2 unread", []sub{claudeOK}, []wire.UnreadRecord{record(time.Hour), record(2 * hour)}},
		{"an expired record is no record", "", "", []sub{claudeOK}, []wire.UnreadRecord{record(-time.Minute)}},
		{"before the marks", "1 条未读；ZCode / GLM 会提前用完", "1 unread; ZCode / GLM runs out early", []sub{claudeOK, zcodeRisk}, []wire.UnreadRecord{record(time.Hour)}},
		{"only unread beside an expired reading", "1 条未读", "1 unread", []sub{{tool: "codex", windows: []rows.WindowInput{five(42, -time.Minute)}}}, []wire.UnreadRecord{record(time.Hour)}},
		{"records and marks beside an expired reading", "1 条未读；ZCode / GLM 会提前用完", "1 unread; ZCode / GLM runs out early",
			[]sub{{tool: "codex", windows: []rows.WindowInput{five(42, -time.Minute)}}, zcodeRisk}, []wire.UnreadRecord{record(time.Hour)}},
	} {
		got := at(project(c.subs...), now, func(in *Input) { in.Unread = c.unread }).Widget.Sentence
		if got.ZH != c.zh || got.EN != c.en {
			t.Errorf("%s: %q / %q, want %q / %q", c.name, got.ZH, got.EN, c.zh, c.en)
		}
	}
	// The sentence changes when a record expires, so the client asks again then.
	s := at(project(claudeOK), now, func(in *Input) { in.Unread = []wire.UnreadRecord{record(time.Hour)} })
	if s.NextChangeAt == nil || s.NextChangeAt.After(now.Add(time.Hour)) {
		t.Errorf("next change %v", s.NextChangeAt)
	}
}

func TestTuckedStripOmitsExpiryInKeptAndOldScenes(t *testing.T) {
	for _, name := range []string{"failed_kept", "dense_old", "dense_kept_week"} {
		s := sceneNamed(t, name)
		if got := s.Surfaces.Widget.Sentence; got != (rows.Text{}) {
			t.Errorf("%s: unmarked strip spoke %+v", name, got)
		}
		widget := at(s.Projection, now, func(in *Input) {
			in.Unread = []wire.UnreadRecord{{SubscriptionRef: s.Surfaces.Widget.Rows[0].MemberID, ExpiresAt: now.Add(hour)}}
		}).Widget
		if got := widget.Sentence; got != text("1 条未读", "1 unread") {
			t.Errorf("%s with one unread alert: got %+v", name, got)
		}
	}
}

func TestTuckedStripExcludesHiddenUnreadRecords(t *testing.T) {
	records := []wire.UnreadRecord{
		{SubscriptionRef: "0000000000000001", ExpiresAt: now.Add(hour)},
		{SubscriptionRef: "0000000000000002", ExpiresAt: now.Add(hour)},
	}
	for _, c := range []struct {
		hidden []string
		count  int
		want   rows.Text
	}{
		{[]string{records[0].SubscriptionRef}, 1, text("1 条未读", "1 unread")},
		{[]string{records[0].SubscriptionRef, records[1].SubscriptionRef}, 0, rows.Text{}},
	} {
		widget := at(project(codexOK, claudeOK), now, func(in *Input) {
			in.Params.Hidden = c.hidden
			in.Unread = records
		}).Widget
		if widget.Unread != c.count || widget.Sentence != c.want {
			t.Errorf("hidden %v: got %d and %+v, want %d and %+v", c.hidden, widget.Unread, widget.Sentence, c.count, c.want)
		}
	}
}

func TestTuckedStripSpeaksOnlyMarksWithIndividualCells(t *testing.T) {
	subs := make([]sub, MaxSlots+1)
	order := make([]string, len(subs))
	for i := range subs {
		subs[i] = codexOK
		order[i] = fmt.Sprintf("%016x", i+1)
	}
	subs[MaxSlots-1], subs[MaxSlots] = codexOut, codexOut
	widget := func() wire.Surface {
		return at(project(subs...), now, func(in *Input) { in.Params.Order = order }).Widget
	}
	overflow := widget()
	if len(overflow.Rows) != MaxSlots || overflow.Rows[MaxSlots-1].Kind != wire.SurfaceRowRest || overflow.Sentence != (rows.Text{}) {
		t.Fatalf("only overflow members are used up: got %d cells and %+v", len(overflow.Rows), overflow.Sentence)
	}
	subs[MaxSlots-2] = codexOut
	visible := widget()
	name := visible.Rows[MaxSlots-2].Name
	if want := text(name.ZH+" 已用完", name.EN+" used up"); visible.Sentence != want {
		t.Errorf("last individual cell: got %+v, want %+v", visible.Sentence, want)
	}
}

// The strip has no mark beside an old used-up reading (strip-old), so it does not speak one.
func TestTuckedStripSpeaksOnlyTilesWithAMark(t *testing.T) {
	old, kept := codexOut, codexOut
	old.age, kept.failed = 40*time.Minute, string(rows.CodeTimeout)
	for name, s := range map[string]sub{"old": old, "kept after a failure": kept} {
		widget := at(project(s), now).Widget
		if widget.Rows[0].Tile != wire.SurfaceTileKept || widget.Rows[0].NeedsUser || widget.Sentence != (rows.Text{}) {
			t.Errorf("%s: got tile %v and %+v, want a kept tile and no words", name, widget.Rows[0].Tile, widget.Sentence)
		}
	}
}

// #2850: one square screen per subscription. Two sign-ins of one vendor are two subscriptions and two tiles.
func TestWidgetGivesEverySubscriptionItsOwnTile(t *testing.T) {
	second := claudeOK
	second.ref = "00000000000000ff"
	rowsOf := at(project(codexOK, claudeOK, second, gravity), now).Widget.Rows
	seen := map[string]bool{}
	for _, row := range rowsOf {
		if row.Kind != wire.SurfaceRowSubscription || row.MemberID == "" || seen[row.MemberID] {
			t.Errorf("tile %+v is not one subscription's own", row)
		}
		seen[row.MemberID] = true
	}
	if len(rowsOf) != 4 {
		t.Errorf("%d tiles for 4 subscriptions", len(rowsOf))
	}
}

// #2850: the native widget finds its used-up tiles by their state and writes their value and unit as they
// are. It leads the order with them, so they have a tile of their own however many subscriptions there are.
func TestWidgetUsedUpTilesCarryTheReturnTimeForTheClient(t *testing.T) {
	spent := sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{week(0, 140*hour)}, ref: "00000000000000ee"}
	old, failed := codexOK, claudeOK
	old.age, failed.failed, failed.age = 12*time.Minute, "network", 11*hour
	others := []sub{old, failed, {tool: "antigravity", consent: rows.ConsentUnset}, zcodeRisk, gemini, kimi, wallet, minimax}
	got := at(project(append(slices.Clone(others), spent)...), now, func(in *Input) {
		in.Params.Order, in.Params.GlanceSlots = []string{spent.ref}, 4
	}).Widget.Rows
	used := []wire.SurfaceRow{}
	for _, row := range got {
		if row.Tile == wire.SurfaceTileUsedUp {
			used = append(used, row)
		}
	}
	if len(used) != 1 || used[0].MemberID != spent.ref || used[0].Value != text("5.9", "5.9") || used[0].Unit != text("天", "d") {
		t.Errorf("used-up tiles = %+v", used)
	}
}

// #2850, design ruling on #3331: a tile in paid use writes when the included quota comes back, rounded up like a used-up
// tile's time and "—" when nobody knows, over the word for paid use. No tile with quota left carries a detail.
func TestWidgetOverageTileCarriesTheReturnTimeForTheClient(t *testing.T) {
	paid := week(0, 140*hour)
	paid.Forecast = &rows.WindowForecast{Pace: "full", Basis: "recent-rate"}
	got := at(project(sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{paid}}), now).Widget.Rows
	if len(got) != 1 || got[0].Tile != wire.SurfaceTilePaidUse || got[0].Value != same("5.9") || got[0].Unit != text("天", "d") ||
		got[0].Label != text("恢复", "back") || got[0].Detail != text("超额", "Overage") {
		t.Errorf("overage tile = %+v", got)
	}
	for _, row := range at(project(codexOK, claudeOK), now).Widget.Rows {
		if row.Detail != (rows.Text{}) {
			t.Errorf("a tile with quota left has a detail: %+v", row)
		}
	}
}

// #2967: ZCode's MCP count stops nothing, so a preview does not take the return time from it either.
func TestWidgetPreviewedReturnTimeIgnoresTheMCPCount(t *testing.T) {
	spent := sub{tool: "zai", plan: "pro", windows: []rows.WindowInput{week(0, 2*day), mcp(0, 9*day)}}
	for after, hours := range map[time.Duration]string{0: "48", hour: "47"} {
		got := at(project(spent), now, func(i *Input) {
			if after > 0 {
				i.Params.At = in(after)
			}
		}).Widget.Rows[0]
		if got.Value != same(hours) || got.Unit != text("时", "h") {
			t.Errorf("after %v: tile = %q %+v, want %s h", after, got.Value.EN, got.Unit, hours)
		}
	}
}

// #2850: while the Deck's time strip previews a later instant, the widget's return times count from it. By then a limit
// that the trusted forecast has run out is used up until its reset, as on the Glance's strip, and a reset one is back.
func TestWidgetReturnTimesCountFromThePreviewedInstant(t *testing.T) {
	tile := func(windows []rows.WindowInput, after time.Duration) (wire.SurfaceRow, bool) {
		got := at(project(sub{tool: "claude", plan: "max", windows: windows}), now, func(i *Input) {
			if after > 0 {
				i.Params.At = in(after)
			}
		})
		if after > 0 && (got.At == nil || !got.At.Equal(*in(after))) || after == 0 && got.At != nil {
			t.Errorf("after %v the reply names %v", after, got.At)
		}
		row := got.Widget.Rows[0]
		return row, row.Tile == wire.SurfaceTileUsedUp
	}
	spent := []rows.WindowInput{week(0, 140*hour)}
	paid := week(0, 140*hour)
	paid.Forecast = &rows.WindowForecast{Pace: "full", Basis: "recent-rate"}
	both := []rows.WindowInput{five(0, hour), runsOut(week(40, 100*hour), 2*hour)}
	forecast := []rows.WindowInput{runsOut(week(40, 140*hour), 2*hour)}
	for name, c := range map[string]struct {
		windows []rows.WindowInput
		after   time.Duration
		used    bool
		zh, en  string // the return time of a tile that is used up or in paid use: its value and unit
	}{
		"used up now":                    {spent, 0, true, "5.9天", "5.9d"},
		"one hour ahead":                 {spent, hour, true, "5.8天", "5.8d"},
		"26 hours ahead":                 {spent, 26 * hour, true, "4.8天", "4.8d"},
		"reset by then":                  {spent, 141 * hour, false, "", ""},
		"five hours and no run-out yet":  {both, 30 * time.Minute, true, "30分", "30m"},
		"the week has run out by then":   {both, 3 * hour, true, "97时", "97h"},
		"before the forecast run-out":    {forecast, hour, false, "", ""},
		"after the forecast run-out":     {forecast, 26 * hour, true, "4.8天", "4.8d"},
		"paid use, 26 hours ahead":       {[]rows.WindowInput{paid}, 26 * hour, false, "4.8天", "4.8d"},
		"paid use, the quota is back by": {[]rows.WindowInput{paid}, 141 * hour, false, "", ""},
	} {
		row, used := tile(c.windows, c.after)
		text := rows.Text{}
		if used || row.Tile == wire.SurfaceTilePaidUse {
			text = rows.Text{ZH: row.Value.ZH + row.Unit.ZH, EN: row.Value.EN + row.Unit.EN}
		}
		if used != c.used || text.ZH != c.zh || text.EN != c.en {
			t.Errorf("%s: used = %v, %+v; want %v %s / %s", name, used, text, c.used, c.zh, c.en)
		}
	}
}

// #2708: a reading that was withdrawn for its age is spoken as out of date, not as one that never came.
func TestAnExpiredRowIsSpokenAsOutOfDate(t *testing.T) {
	got := at(project(sub{tool: "codex", windows: []rows.WindowInput{five(42, -time.Minute)}}), now)
	for name, c := range map[string]struct {
		list []wire.SurfaceRow
		want rows.Text
	}{
		"glance": {got.Glance.Rows, text("Codex，读数已过期，按回车打开完整面板并选中", "Codex, reading is out of date, Return opens the Deck on it")},
		"widget": {got.Widget.Rows, text("Codex，读数已过期", "Codex, reading is out of date")},
	} {
		if len(c.list) == 0 || c.list[0].Spoken != c.want {
			t.Errorf("%s rows = %+v, want the first spoken %+v", name, c.list, c.want)
		}
	}
}

// consent-first-run of the Glance state table: while no tool is allowed, the sign-ins that were found have a row that
// waits for permission. The widget has no tile for them, and in every other state they are in Settings only (D943).
func TestTheFirstRunListsTheSignInsThatWaitForPermission(t *testing.T) {
	unset := func(tool string) sub { return sub{tool: tool, consent: rows.ConsentUnset} }
	first := at(project(unset("codex"), unset("zai"), sub{tool: "claude", consent: rows.ConsentDenied}), now)
	ids := []string{}
	panel := tableFacts(t, "top-key-full-panel", "")[0]
	for _, row := range first.Glance.Rows {
		ids = append(ids, row.MemberID)
		if row.Plan != wordf("等你同意 · 在%s里看要读什么", "waiting for consent · open %s to see what is read", panel) || row.Value != text("还没读", "not read yet") {
			t.Errorf("waiting row: %+v", row)
		}
	}
	if want := []string{"consent:codex", "consent:zai"}; !slices.Equal(ids, want) || first.Glance.State != wire.SurfaceConsent {
		t.Errorf("Glance: %v %s, want %v: the refused tool has no row", ids, first.Glance.State, want)
	}
	if rows := first.Widget.Rows; first.Widget.State != wire.SurfaceEmpty || len(rows) != 1 || rows[0].Kind != wire.SurfaceRowAdd {
		t.Errorf("widget: %s %+v", first.Widget.State, rows)
	}
	allowed := at(project(unset("codex"), claudeOK), now).Glance.Rows
	if len(allowed) != 1 || allowed[0].RowID != "claude" {
		t.Errorf("once a tool is allowed, the others have no row: %+v", allowed)
	}
}
