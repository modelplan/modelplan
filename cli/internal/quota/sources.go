package quota

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/klauspost/compress/zstd"
	"github.com/modelplan/modelplan/cli/internal/confine"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
)

// ---- Claude Code: the status line receives rate_limits on stdin; we keep a sanitised copy.

// StatuslineInput is the subset of Claude Code's status-line JSON that ModelPlan uses.
// Paths and costs are deliberately not decoded; the session id only becomes a one-way key.
type StatuslineInput struct {
	SessionID string `json:"session_id"`
	Model     struct {
		ID          string `json:"id"`
		DisplayName string `json:"display_name"`
	} `json:"model"`
	Version string `json:"version"`
	Effort  *struct {
		Level string `json:"level"`
	} `json:"effort"`
	FastMode *bool `json:"fast_mode"`
	// TranscriptPath: the session's transcript, read only for local speed measurement.
	TranscriptPath string `json:"transcript_path"`
	// Endpoint is not part of the status-line JSON: the caller sets it from ANTHROPIC_BASE_URL,
	// reduced to scheme, host and path.
	Endpoint string `json:"-"`
	// RanOn is ClaudeProcessEndpoint's verdict, set by the caller too. Endpoint cannot stand for it: it is
	// also empty for a cloud provider and for an address that does not reduce to scheme, host and path.
	RanOn      speed.ClaudeEndpoint `json:"-"`
	RateLimits *struct {
		FiveHour   *ccWindow `json:"five_hour"`
		SevenDay   *ccWindow `json:"seven_day"`
		SpendLimit *ccWindow `json:"spend_limit"`
	} `json:"rate_limits"`
}

type ccWindow struct {
	UsedPercentage *float64 `json:"used_percentage"`
	ResetsAt       *int64   `json:"resets_at"`
	UsedUSD        *float64 `json:"used_usd"`
	LimitUSD       *float64 `json:"limit_usd"`
	Period         string   `json:"period"`
}

type ccSnapshot struct {
	Admission     *consent.CaptureStamp `json:"admission,omitempty"`
	SchemaVersion int                   `json:"schemaVersion"`
	Source        string                `json:"source"`
	ObservedAt    time.Time             `json:"observedAt"`
	Harness       Harness               `json:"harness"`
	Windows       []Window              `json:"windows"`
	// SessionKey tells this session's model and effort from another's (the usage windows are
	// the account's either way); a hash, so the snapshot holds no session id.
	SessionKey string `json:"sessionKey,omitempty"`
	// Recent: earlier readings per window kind: a sparse day plus the dense recent hour.
	Recent map[string][]Sample `json:"recent,omitempty"`
	// Identity: the subscription of the account Claude Code is signed in to (identity.go), with
	// the size and time of the file it came from, so the file is read again only when it changes.
	Identity *ccIdentity `json:"identity,omitempty"`
	// Sessions: the latest model and effort of each recently rendered session, newest first, so
	// a session reads its own when several are open (the top level is only the latest writer's).
	Sessions []ccSession `json:"sessions,omitempty"`
	// Readings, Evidence and Conflict (claude_shared_reading.go): what each open session last
	// reported, what backs the shared windows, and whether an open session disputes them.
	Readings []ccSessionReading    `json:"readings,omitempty"`
	Evidence map[string]ccEvidence `json:"evidence,omitempty"`
	Conflict bool                  `json:"conflict,omitempty"`
	// WindowsRef is the subscription the windows belong to, "" on a custom endpoint. Pools holds the shared readings of the
	// other endpoints in use; Windows, Recent, Evidence and Conflict are the latest writer's.
	WindowsRef string   `json:"windowsRef,omitempty"`
	Pools      []ccPool `json:"pools,omitempty"`
	// Elsewhere: shortened one-way keys, separated by spaces, of the sessions last seen on a custom
	// endpoint whose reading is no longer in Readings. ElsewhereFull: some no longer fit here either.
	Elsewhere     string `json:"elsewhere,omitempty"`
	ElsewhereFull bool   `json:"elsewhereFull,omitempty"`
	// Unbound: the windows are Claude's own, but were recorded before the account in Identity was
	// known. Without it, Claude's windows that name no subscription belong to Identity.
	Unbound bool `json:"windowsUnbound,omitempty"`
}

type ccSession struct {
	Key        string    `json:"sessionKey"`
	ObservedAt time.Time `json:"observedAt"`
	Harness    Harness   `json:"harness"`
	// RanOn: where the status line saw the session run (StatuslineInput.RanOn). Absent: not known, also
	// in an entry from before it was kept. "other" stays, since a turn from then may still be unread.
	RanOn speed.ClaudeEndpoint `json:"ranOn,omitempty"`
}

// At most this many sessions, none older than a day, are kept.
const (
	ccSessionsKept = 8
	ccSessionAge   = 24 * time.Hour
)

// keepSessions puts snap's own session first and keeps prev's other recent sessions.
func keepSessions(prev *ccSnapshot, snap ccSnapshot, ranOn speed.ClaudeEndpoint) []ccSession {
	var out []ccSession
	if snap.SessionKey != "" {
		if prev != nil && slices.ContainsFunc(prev.Sessions, func(x ccSession) bool {
			return x.Key == snap.SessionKey && x.RanOn == speed.ClaudeEndpointOther
		}) {
			ranOn = speed.ClaudeEndpointOther
		}
		out = append(out, ccSession{Key: snap.SessionKey, ObservedAt: snap.ObservedAt, Harness: snap.Harness, RanOn: ranOn})
	}
	if prev == nil {
		return out
	}
	older := prev.Sessions
	if len(older) == 0 && prev.SessionKey != "" {
		older = []ccSession{{Key: prev.SessionKey, ObservedAt: prev.ObservedAt, Harness: prev.Harness}}
	}
	for _, x := range older {
		if len(out) == ccSessionsKept {
			break
		}
		// A clock step back keeps an entry; only age and the count drop one.
		if x.Key != "" && x.Key != snap.SessionKey && !x.ObservedAt.IsZero() && snap.ObservedAt.Sub(x.ObservedAt) < ccSessionAge {
			out = append(out, x)
		}
	}
	return out
}

type ccIdentity struct {
	Ref string `json:"subscriptionRef"`
	// The same account as the saved-login reader keys it, so the two readings can be told to be of
	// one subscription: keyed hashes, never the ids themselves.
	AccountKey      string    `json:"accountKey,omitempty"`
	OrganizationKey string    `json:"organizationKey,omitempty"`
	FileSize        int64     `json:"fileSize"`
	FileTime        time.Time `json:"fileTime"`
	ObservedAt      time.Time `json:"observedAt"`
}

// SessionKey is the one-way key for a Claude Code session id ("" for none).
func SessionKey(id string) string {
	if id == "" {
		return ""
	}
	h := sha256.Sum256([]byte("modelplan-session:" + id))
	return hex.EncodeToString(h[:8])
}

func snapshotPath(cache string) string { return filepath.Join(cache, "observed", "claude-code.json") }

// Account turns status-line input into an unevaluated Claude Code account.
func (in StatuslineInput) Account(now time.Time) Account {
	a := Account{Source: "claude-code", ObservedAt: now.UTC(), Windows: []Window{}}
	h := Harness{Model: clip(in.Model.ID), Version: clip(in.Version), FastMode: in.FastMode, Endpoint: clipEndpoint(in.Endpoint)}
	if in.Effort != nil {
		h.Effort = clip(in.Effort.Level)
	}
	a.Harness = &h
	if in.RateLimits == nil {
		return a
	}
	for _, x := range []struct {
		kind string
		w    *ccWindow
	}{{"five_hour", in.RateLimits.FiveHour}, {"weekly", in.RateLimits.SevenDay}, {"spend", in.RateLimits.SpendLimit}} {
		if x.w == nil {
			continue
		}
		// A five-hour entry without a percentage is no session window (weekly-only plans).
		if x.kind == "five_hour" && finite(x.w.UsedPercentage, 0, 1000) == nil {
			continue
		}
		// Origin (PRIV-09): the status line is Claude's local history, so Forget of that scope finds what
		// its readings left in the derived quota-history ledgers.
		w := Window{Kind: x.kind, UsedPercent: finite(x.w.UsedPercentage, 0, 1000), ResetsAt: unixTime(x.w.ResetsAt), ResetMode: "fixed", ObservedAt: a.ObservedAt, Origin: "local_history"}
		if x.kind == "five_hour" {
			w.WindowMinutes = 300
		} else if x.kind == "weekly" {
			w.WindowMinutes = 10080
		}
		if x.kind == "spend" {
			w.WindowMinutes = map[string]int{"daily": 1440, "weekly": 10080, "monthly": 43200}[x.w.Period]
			w.UsedUSD, w.LimitUSD = finite(x.w.UsedUSD, 0, 1e9), finite(x.w.LimitUSD, 0, 1e9)
		}
		a.Windows = append(a.Windows, w)
	}
	return a
}

// RecordClaudeCode saves the sanitised snapshot. The status line renders often, so an
// unchanged snapshot is rewritten at most once a minute. The previous day of readings
// is kept sparsely, with a dense recent hour, for quota-rate estimates. The windows saved are
// the endpoint's shared reading, not simply the latest writer's (shareReading).
func RecordClaudeCode(cache string, in StatuslineInput, now time.Time) error {
	a := in.Account(now)
	if a.Harness.Model == "" && len(a.Windows) == 0 {
		return nil
	}
	state, _ := consent.Current()
	snap := ccSnapshot{Admission: state.CaptureStamp(consent.ScopeClaudeLocalHistory), SchemaVersion: 1, Source: "claude-code-statusline", ObservedAt: a.ObservedAt, Harness: *a.Harness, Windows: a.Windows, SessionKey: SessionKey(in.SessionID)}
	p := snapshotPath(cache)
	var prev *ccSnapshot
	if old, err := os.ReadFile(p); err == nil {
		var x ccSnapshot
		if json.Unmarshal(old, &x) == nil && x.SchemaVersion == 1 && state.CaptureAllowed(x.Admission, consent.ScopeClaudeLocalHistory) {
			prev = &x
		}
	}
	snap.Identity = claudeIdentity(cache, prev, now)
	snap.Sessions = keepSessions(prev, snap, in.RanOn)
	shareReading(prev, &snap, now)
	if prev != nil && now.Sub(prev.ObservedAt) < time.Minute && bytes.Equal(content(*prev), content(snap)) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	return writeAtomic(p, snap.bounded())
}

// snapshotBudget stays under the 64 KB every reader accepts.
const snapshotBudget = 62 << 10

// bounded is the snapshot as saved, within the budget: a larger one would read as no quota at all.
// It gives up, in this order, the indentation, the endpoint unused for longest, and the oldest
// history of the window that has most.
func (s ccSnapshot) bounded() []byte {
	b := marshal(s)
	if len(b) <= snapshotBudget {
		return b
	}
	compact := func() []byte {
		b, _ := json.Marshal(s)
		return append(b, '\n')
	}
	b = compact()
	for len(b) > snapshotBudget && len(s.Pools) > 0 {
		s.Pools = s.Pools[:len(s.Pools)-1]
		b = compact()
	}
	s.Recent = maps.Clone(s.Recent)
	for len(b) > snapshotBudget {
		longest := ""
		for kind, ss := range s.Recent {
			if len(ss) > len(s.Recent[longest]) {
				longest = kind
			}
		}
		if longest == "" {
			break // the windows and sessions alone are far below it
		}
		s.Recent[longest] = s.Recent[longest][len(s.Recent[longest])/4+1:]
		b = compact()
	}
	return b
}

// AttachRecent gives a Claude Code account read from status-line input the shared reading of its
// endpoint, with the earlier readings, so every session's status line sees the same windows and recent
// rate as the hook and `quota`: also a window the session itself no longer reports, and not one that
// recording refused as the previous subscription's.
func AttachRecent(cache string, a *Account) {
	if a.Source != "claude-code" {
		return // the snapshot holds Claude Code readings only; another provider's windows must not borrow them
	}
	b, status := readBounded(snapshotPath(cache), 64<<10)
	var s ccSnapshot
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return
	}
	state, _ := consent.Current()
	if !state.CaptureAllowed(s.Admission, consent.ScopeClaudeLocalHistory) {
		return
	}
	endpoint := ""
	if a.Harness != nil {
		endpoint = a.Harness.Endpoint
	}
	// The account is the snapshot's latest writer: the status line records before it reads.
	if len(a.Windows) == 0 && s.reading(s.SessionKey, endpoint) == nil {
		return
	}
	pool, held := s.windowsFor(s.SessionKey, endpoint)
	shared := visibleQuotaWindows(held, pool.ObservedAt, a.ObservedAt) // a.ObservedAt: the render's time
	a.Windows = append([]Window{}, shared...)
	a.Subscription = s.binding(pool)
	a.ObservedAt = answeredAt(shared, a.ObservedAt)
}

// content is the snapshot without its observation times and history.
func content(s ccSnapshot) []byte {
	s.ObservedAt, s.Recent = time.Time{}, nil
	s.Sessions = append([]ccSession(nil), s.Sessions...)
	for i := range s.Sessions {
		s.Sessions[i].ObservedAt = time.Time{}
	}
	s.Readings = append([]ccSessionReading(nil), s.Readings...)
	for i := range s.Readings {
		s.Readings[i].ObservedAt = time.Time{}
	}
	s.Windows = append([]Window(nil), s.Windows...)
	for i := range s.Windows {
		s.Windows[i].ObservedAt = time.Time{}
	}
	return marshal(s)
}

// readClaudeCode: session, when known (the hook's or CLAUDE_CODE_SESSION_ID), marks whose
// model and effort the snapshot holds: current-thread (its own, from the latest writer or a kept
// reading under a day old at now) or recent-thread (another session's).
func readClaudeCode(cache, session string, now time.Time) ([]Account, SourceStatus) {
	st := SourceStatus{Source: "claude-code"}
	b, status := readBounded(snapshotPath(cache), 64<<10)
	if status != "" {
		st.Status = status
		if status == "missing" {
			st.Reason = "no status-line snapshot yet; install the ModelPlan status line in Claude Code"
		}
		return nil, st
	}
	var s ccSnapshot
	if json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		st.Status = "invalid"
		return nil, st
	}
	state, _ := consent.Current()
	if !state.CaptureAllowed(s.Admission, consent.ScopeClaudeLocalHistory) {
		st.Status = "missing"
		st.Reason = "no reading under current consent"
		return nil, st
	}
	a := Account{Source: "claude-code", ObservedAt: s.ObservedAt, Harness: &s.Harness}
	endpoint, resolved := s.Harness.Endpoint, true
	if session != "" {
		// The latest writer may be another session, or one without an id; then this session's
		// own kept reading, while under a day old, gives its model and effort.
		key := SessionKey(session)
		own := key == s.SessionKey
		for _, x := range s.Sessions {
			if !own && x.Key == key && !x.ObservedAt.IsZero() && now.Sub(x.ObservedAt) < ccSessionAge {
				h, at := x.Harness, x.ObservedAt
				h.ObservedAt = &at
				a.Harness, own = &h, true
				break
			}
		}
		endpoint = a.Harness.Endpoint
		if !own {
			endpoint, resolved = s.endpointOf(key, endpoint)
		}
		switch {
		case own:
			a.Harness.Attribution = "current-thread"
		case s.SessionKey != "":
			a.Harness.Attribution = "recent-thread"
		}
	}
	withdrawn := false
	if resolved {
		pool, held := s.windowsFor(SessionKey(session), endpoint)
		shared := visibleQuotaWindows(held, pool.ObservedAt, now)
		// With every window withdrawn the account keeps the age of the last response, not of the render.
		a.ObservedAt, a.Windows, a.Subscription = answeredAt(shared, answeredAt(held, pool.ObservedAt)), shared, s.binding(pool)
		if a.Subscription != nil {
			a.signedInAs = claudeAccountKeys{s.Identity.AccountKey, s.Identity.OrganizationKey}
		}
		if len(shared) < len(held) {
			// Retention, not a new observation, took a window away (as for the other sources).
			withdrawn = len(shared) == 0
			a.RevisionWindows = held
			a.expiredQuotaReading = expiredQuotaWindows(held, pool.ObservedAt, now, "", true)
		}
	}
	if a.Windows == nil {
		a.Windows = []Window{}
	}
	st.Status = "ok"
	switch {
	case withdrawn:
		st.Reason = "Claude Code's last reading is older than 24 hours or its window has reset"
	case len(a.Windows) == 0:
		st.Reason = "Claude Code reported no usage windows (API key or not yet a response this session)"
	}
	return []Account{a}, st
}

// ---- Codex: every turn's token_count event carries the account's rate_limits snapshot.

type rolloutLine struct {
	Timestamp string          `json:"timestamp"`
	Type      string          `json:"type"`
	Payload   json.RawMessage `json:"payload"`
}

type codexWindow struct {
	UsedPercent   *float64 `json:"used_percent"`
	WindowMinutes *int     `json:"window_minutes"`
	ResetsAt      *int64   `json:"resets_at"`
	ResetsIn      *int64   `json:"resets_in_seconds"` // older Codex versions
}

type codexLimits struct {
	LimitID   string       `json:"limit_id"`
	LimitName string       `json:"limit_name"`
	Primary   *codexWindow `json:"primary"`
	Secondary *codexWindow `json:"secondary"`
	PlanType  string       `json:"plan_type"`
	Credits   *struct {
		Has       bool            `json:"has_credits"`
		Unlimited bool            `json:"unlimited"`
		Balance   json.RawMessage `json:"balance"`
	} `json:"credits"`
}

const codexFiles = 8
const codexTail = 4 << 20
const codexHead = 1 << 20 // session_meta is the first line; it carries the instructions

// readCodex keeps three things apart. The account's windows are merged across recent rollouts,
// newest observation per limit id and window, because every thread (background reviews
// included) reports the same account meters. The model and effort come from one thread: the
// one named by thread (CODEX_THREAD_ID or a hook's session id) when its log is found, else the
// most recent interactive thread, marked as such. Background threads never supply them.
func readCodex(home, thread string) ([]Account, SourceStatus) {
	return readCodexFenced(Paths{CodexHome: home, CodexThread: thread}, codexRolloutFence())
}

// readCodexFenced is readCodex for a caller that took the memo fence before evaluating its
// consent (codexRolloutFence), so a Forget during the read leaves nothing decoded behind.
func readCodexFenced(p Paths, fence uint64) ([]Account, SourceStatus) {
	st := SourceStatus{Source: "codex"}
	if p.CodexHome == "" {
		st.Status, st.Reason = "missing", "not read"
		return nil, st
	}
	files, own := p.RecentCodexRollouts()
	keepCodexRollouts(files)
	if len(files) == 0 {
		st.Status, st.Reason = "missing", "no Codex session logs found"
		return nil, st
	}
	var rs []*rollout
	for _, f := range files {
		if r := scanRollout(f, fence); r != nil {
			rs = append(rs, r)
		}
	}
	a := mergeCodex(rs)
	if a == nil {
		st.Status, st.Reason = "empty", "recent Codex sessions carry no rate-limit snapshot (API key login or no turn yet)"
		return nil, st
	}
	a.Harness, a.Pool = codexHarness(rs, own)
	for i := range a.Windows {
		a.Windows[i].Origin = "local_history"
	}
	st.Status = "ok"
	return []Account{*a}, st
}

// CodexRollouts returns the bounded recent rollout set plus the caller's own
// thread when present, matching the files used by the local Codex reader.
func CodexRollouts(home, thread string, n int) []string {
	files, _ := discoverCodexRollouts(home, thread, n)
	return files
}

func discoverCodexRollouts(home, thread string, n int) (files []string, own string) {
	return selectRollouts(&logindex.Inventory{}, consent.Fence{}, home, thread, n, time.Now())
}

// selectRollouts picks the n newest rollouts under home's sessions/YYYY/MM/DD from the
// inventory, plus the thread's own rollout when one of the 62 newest days has it.
func selectRollouts(inv *logindex.Inventory, fence consent.Fence, home, thread string, n int, now time.Time) (files []string, own string) {
	files, own, _, _ = selectRolloutsIfChanged(inv, fence, home, thread, n, now, 0, logindex.Ticket{})
	return files, own
}

// selectRolloutsIfChanged is selectRollouts for a caller holding the selection made at
// generation have: when the inventory has not changed since, it returns changed=false and
// selects nothing (logindex.FilesIfChanged).
func selectRolloutsIfChanged(inv *logindex.Inventory, fence consent.Fence, home, thread string, n int, now time.Time, have uint64, ticket logindex.Ticket) (files []string, own string, gen uint64, changed bool) {
	if home == "" {
		return nil, "", 0, true
	}
	all, gen, changed := inv.FilesIfChanged(fence, []logindex.Root{{Dir: filepath.Join(home, "sessions"), Source: "codex"}}, now, now, have, ticket)
	if changed && gen == 0 {
		return nil, "", 0, true // refused: a withdrawal since the ticket
	}
	if !changed {
		return nil, "", gen, false
	}
	files = newestIn(all, n)
	if thread = clip(thread); thread != "" {
		own = findThreadIn(all, thread)
		if own != "" && !contains(files, own) {
			files = append([]string{own}, files...)
		}
	}
	return files, own, gen, true
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// findThread looks for rollout-*-<thread>.jsonl in the 62 most recent day directories under
// root, as findThreadIn does over a whole inventory, but lists only those days: the spawn hook
// calls it once per spawn under a deadline, and a long history must not cost it a full scan
// (#1222 sampling P3). Days are root/YYYY/MM/DD, newest name first; symlinks are not followed.
func findThread(root, thread string) string {
	// As the inventory: a sessions root that is not a real directory (a symlink) is not listed
	// at all (macrev2-1261-3).
	if info, err := os.Lstat(root); err != nil || !info.IsDir() {
		return ""
	}
	suffix, days := "-"+thread+".jsonl", 0
	for _, y := range realDirsDesc(root) {
		for _, m := range realDirsDesc(y) {
			for _, d := range realDirsDesc(m) {
				es, _ := os.ReadDir(d)
				idlework.Entries(len(es))
				rollouts, match := false, ""
				for _, e := range es {
					if e.Type()&os.ModeSymlink != 0 || !e.Type().IsRegular() || !rolloutName.MatchString(e.Name()) {
						continue
					}
					rollouts = true
					if strings.HasSuffix(e.Name(), suffix) && e.Name() > match {
						match = e.Name()
					}
				}
				if !rollouts {
					continue // as findThreadIn: a day counts when it holds a rollout
				}
				if match != "" {
					return filepath.Join(d, match)
				}
				if days++; days >= 62 {
					return ""
				}
			}
		}
	}
	return ""
}

// realDirsDesc lists dir's real subdirectories (no symlinks), newest name first.
func realDirsDesc(dir string) []string {
	es, err := os.ReadDir(dir)
	idlework.Entries(len(es))
	if err != nil {
		return nil
	}
	var out []string
	for i := len(es) - 1; i >= 0; i-- {
		if es[i].Type()&os.ModeSymlink == 0 && es[i].IsDir() {
			out = append(out, filepath.Join(dir, es[i].Name()))
		}
	}
	return out
}

// findThreadIn looks for rollout-*-<thread>.jsonl in the 62 most recent day directories.
func findThreadIn(all []logindex.File, thread string) string {
	suffix := "-" + thread + ".jsonl"
	days := map[string]bool{}
	var matches []string
	for _, f := range all {
		if !isRollout(f) {
			continue
		}
		days[filepath.Dir(f.Path)] = true
		if strings.HasSuffix(filepath.Base(f.Path), suffix) {
			matches = append(matches, f.Path)
		}
	}
	if len(matches) == 0 {
		return ""
	}
	recent := make([]string, 0, len(days))
	for d := range days {
		recent = append(recent, d)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(recent)))
	if len(recent) > 62 {
		recent = recent[:62]
	}
	sort.Sort(sort.Reverse(sort.StringSlice(matches)))
	for _, m := range matches {
		if slices.Contains(recent, filepath.Dir(m)) {
			return m
		}
	}
	return ""
}

// isRollout: a regular rollout-*.jsonl in a sessions/YYYY/MM/DD directory.
func isRollout(f logindex.File) bool {
	return f.Depth == 4 && rolloutName.MatchString(filepath.Base(f.Path))
}

func background(origin, model string) bool {
	return strings.HasPrefix(origin, "subagent") || strings.HasPrefix(origin, "internal") || model == "codex-auto-review"
}

// mergeCodex: plan and observedAt from the newest snapshot; windows from every rollout of the
// same plan, newest per limit/kind/length, each keeping its own observedAt.
func mergeCodex(rs []*rollout) *Account {
	var newest *rollout
	for _, r := range rs {
		if !r.observed.IsZero() && (newest == nil || r.observed.After(newest.observed)) {
			newest = r
		}
	}
	if newest == nil {
		return nil
	}
	a := &Account{Source: "codex", Plan: newest.plan, ObservedAt: newest.observed, Windows: []Window{}, Credits: newest.credits}
	pos := map[string]int{}
	for _, r := range append([]*rollout{newest}, rs...) {
		if r.observed.IsZero() || (r.plan != "" && newest.plan != "" && r.plan != newest.plan) {
			continue
		}
		for _, k := range r.order {
			w := r.windows[k]
			if i, ok := pos[k]; ok {
				// Rollouts arrive in file order, not reading order: thin once all are in (S7).
				if w.ObservedAt.After(a.Windows[i].ObservedAt) {
					a.Windows[i] = mergeHistory(w, a.Windows[i], false)
				} else if r != newest {
					a.Windows[i] = mergeHistory(a.Windows[i], w, false) // another thread's readings of the same meter
				}
				continue
			}
			pos[k] = len(a.Windows)
			a.Windows = append(a.Windows, w)
		}
	}
	for i := range a.Windows {
		a.Windows[i] = thinHistory(a.Windows[i])
	}
	return a
}

// codexHarness also returns the pool of the thread it picked: the allowance that thread last drew from.
func codexHarness(rs []*rollout, own string) (*Harness, string) {
	var pick *rollout
	for _, r := range rs {
		if r.harness == nil {
			continue
		}
		if r.path == own {
			pick = r
			break
		}
		if background(r.origin, r.harness.Model) {
			continue
		}
		if pick == nil || r.harness.ObservedAt.After(*pick.harness.ObservedAt) {
			pick = r
		}
	}
	if pick == nil {
		return nil, ""
	}
	h := *pick.harness
	h.Attribution = "recent-thread"
	if pick.path == own {
		h.Attribution = "current-thread"
	}
	h.Origin = pick.origin
	return &h, pick.pool
}

// codexLimit names a Codex allowance: "" for the main one (limit id codex), "reserve" for GPT
// Reserve, else the limit id.
func codexLimit(id, name string) string {
	switch id, name = clip(id), clip(name); {
	case id == "base_model_inference" || name == "gpt-reserve":
		return "reserve"
	case id == "codex":
		return ""
	}
	return id
}

var rolloutName = regexp.MustCompile(`^rollout-.*\.jsonl$`)

// newestRollouts lists sessions/YYYY/MM/DD and returns up to n files by mtime. Every day is
// listed (names and stats only, no reads): a resumed session keeps appending to the file in
// its start day's directory, so a busier newer day must not hide it.
func newestRollouts(root string, n int) []string {
	return newestIn((&logindex.Inventory{}).Files(consent.Fence{}, []logindex.Root{{Dir: root, Source: "codex"}}, time.Now(), time.Now()), n)
}

// newestIn: the n most recently modified rollouts, newest first.
func newestIn(all []logindex.File, n int) []string {
	var out []logindex.File
	for _, f := range all {
		if isRollout(f) {
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Mod.Equal(out[j].Mod) {
			return out[i].Mod.After(out[j].Mod)
		}
		return out[i].Path > out[j].Path
	})
	var paths []string
	for i := 0; i < len(out) && i < n; i++ {
		paths = append(paths, out[i].Path)
	}
	return paths
}

type rollout struct {
	path, origin, plan, pool string
	observed                 time.Time
	harness                  *Harness
	credits                  *Credits
	windows                  map[string]Window
	order                    []string
}

// originOf names where a thread came from: cli, vscode, exec, … or subagent:review,
// internal:guardian for threads Codex starts itself.
func originOf(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return clip(s)
	}
	var o map[string]json.RawMessage
	if json.Unmarshal(raw, &o) != nil || len(o) != 1 {
		return ""
	}
	for k, v := range o {
		var inner string
		if json.Unmarshal(v, &inner) != nil {
			var obj map[string]json.RawMessage
			if json.Unmarshal(v, &obj) == nil {
				for ik := range obj {
					if inner == "" || ik < inner {
						inner = ik
					}
				}
			}
		}
		return clip(k + ":" + inner)
	}
	return ""
}

// scanRollout reads the first line (session_meta) and the file's tail. It keeps the latest
// snapshot per limit id and the latest turn context; it decodes nothing else from the log.
// WP-17: what a file holds is decoded once while the file is unchanged (codexRolloutEvents);
// every call builds its own rollout from it, so no caller shares values with another.
func scanRollout(path string, fence uint64) *rollout {
	scan, ok := codexRolloutEvents(path, fence)
	if !ok {
		return nil
	}
	return buildRollout(path, scan)
}

// rolloutScan is what one rollout file says, decoded and in file order: its origin and the
// turn contexts and rate-limit snapshots of its tail. It is never changed after it is made.
type rolloutScan struct {
	origin string
	events []rolloutEvent
}

type rolloutEvent struct {
	at      time.Time
	harness *Harness     // turn_context: model, effort and tier only
	tier    *string      // thread_settings_applied
	limits  *codexLimits // token_count
}

// readRolloutEvents reads the first line (session_meta) and the file's tail.
func readRolloutEvents(path string) (rolloutScan, bool) {
	fh, err := openRollout(path)
	if err != nil {
		return rolloutScan{}, false
	}
	defer fh.Close()
	rolloutReads.Add(1)
	idlework.Open()
	idlework.Decode()
	var scan rolloutScan
	// Both bounded reads go through the counted reader (D397): the idle-work gate measures
	// the bytes a rollout costs, head and tail.
	head := bufio.NewReaderSize(idlework.Reader(io.LimitReader(fh, codexHead)), 64<<10)
	if first, err := head.ReadBytes('\n'); err == nil || err == io.EOF {
		var l rolloutLine
		if json.Unmarshal(first, &l) == nil && l.Type == "session_meta" {
			var meta struct {
				Source json.RawMessage `json:"source"`
			}
			if json.Unmarshal(l.Payload, &meta) == nil && len(meta.Source) > 0 {
				scan.origin = originOf(meta.Source)
			}
		}
	}
	fh.Seek(0, io.SeekStart)
	if info, err := fh.Stat(); err == nil && info.Size() > codexTail {
		fh.Seek(info.Size()-codexTail, io.SeekStart)
	}
	sc := bufio.NewScanner(idlework.Reader(fh))
	sc.Buffer(make([]byte, 64<<10), 16<<20)
	for sc.Scan() {
		line := sc.Bytes()
		if !bytes.Contains(line, []byte(`"rate_limits"`)) && !bytes.Contains(line, []byte(`"turn_context"`)) &&
			!bytes.Contains(line, []byte(`"thread_settings_applied"`)) {
			continue
		}
		var l rolloutLine
		if json.Unmarshal(line, &l) != nil {
			continue
		}
		ts, _ := time.Parse(time.RFC3339Nano, l.Timestamp)
		switch l.Type {
		case "turn_context":
			var tc struct {
				Model       string `json:"model"`
				Effort      string `json:"effort"`
				ServiceTier string `json:"service_tier"`
				Mode        struct {
					Settings struct {
						Effort string `json:"reasoning_effort"`
					} `json:"settings"`
				} `json:"collaboration_mode"`
			}
			if json.Unmarshal(l.Payload, &tc) == nil && !ts.IsZero() {
				h := Harness{Model: clip(tc.Model), Effort: clip(tc.Effort), ServiceTier: clip(tc.ServiceTier)}
				if h.Effort == "" {
					h.Effort = clip(tc.Mode.Settings.Effort)
				}
				if h.Model != "" || h.Effort != "" {
					scan.events = append(scan.events, rolloutEvent{at: ts.UTC(), harness: &h})
				}
			}
		case "event_msg":
			var ev struct {
				Type       string                    `json:"type"`
				RateLimits *codexLimits              `json:"rate_limits"`
				Settings   speed.CodexThreadSettings `json:"thread_settings"`
			}
			if json.Unmarshal(l.Payload, &ev) != nil || ts.IsZero() {
				continue
			}
			switch {
			case ev.Type == "thread_settings_applied" && ev.Settings.ServiceTier != nil:
				tier := clip(*ev.Settings.ServiceTier)
				scan.events = append(scan.events, rolloutEvent{at: ts.UTC(), tier: &tier})
			case ev.Type == "token_count" && ev.RateLimits != nil:
				scan.events = append(scan.events, rolloutEvent{at: ts.UTC(), limits: ev.RateLimits})
			}
		}
	}
	return scan, true
}

// buildRollout replays a scan into a new rollout. Every pointer it hands out is its own copy.
func buildRollout(path string, scan rolloutScan) *rollout {
	r := &rollout{path: path, origin: scan.origin, windows: map[string]Window{}}
	own := func(v *float64) *float64 {
		if v == nil {
			return nil
		}
		x := *v
		return &x
	}
	var tier string
	for _, ev := range scan.events {
		ts := ev.at
		if ev.tier != nil {
			tier = *ev.tier
			if r.harness != nil {
				r.harness.ServiceTier = tier
			}
			continue
		}
		if ev.harness != nil {
			h := *ev.harness
			if h.ServiceTier == "" {
				h.ServiceTier = tier
			}
			t := ts
			h.ObservedAt = &t
			r.harness = &h
			continue
		}
		rl := ev.limits
		r.observed = ts
		r.pool = codexLimit(rl.LimitID, rl.LimitName) // the allowance this thread's latest turn drew from
		if p := clip(rl.PlanType); p != "" {
			r.plan = p
		}
		if c := rl.Credits; c != nil {
			r.credits = creditsFrom(c.Has, c.Unlimited, c.Balance, ts) // the latest turn's say, none included
		}
		for _, cw := range []*codexWindow{rl.Primary, rl.Secondary} {
			if cw == nil {
				continue
			}
			w := Window{UsedPercent: own(finite(cw.UsedPercent, 0, 1000)), ResetMode: "fixed", ObservedAt: ts, Limit: r.pool}
			if cw.WindowMinutes != nil && *cw.WindowMinutes > 0 && *cw.WindowMinutes < 1e6 {
				w.WindowMinutes = *cw.WindowMinutes
			}
			w.Kind = kindOf(w.WindowMinutes)
			switch {
			case cw.ResetsAt != nil:
				w.ResetsAt = unixTime(cw.ResetsAt)
			case cw.ResetsIn != nil && *cw.ResetsIn >= 0:
				t := ts.Add(time.Duration(*cw.ResetsIn) * time.Second).UTC()
				w.ResetsAt = &t
			}
			key := w.Limit + "/" + w.Kind + "/" + itoa(w.WindowMinutes)
			if prev, seen := r.windows[key]; !seen {
				r.order = append(r.order, key)
			} else {
				w = withHistory(w, prev)
			}
			r.windows[key] = w
		}
	}
	if r.observed.IsZero() && r.harness == nil {
		return nil
	}
	return r
}

func kindOf(minutes int) string {
	switch {
	case minutes >= 240 && minutes <= 360:
		return "five_hour"
	case minutes >= 9000 && minutes <= 11000:
		return "weekly"
	case minutes >= 40000 && minutes <= 46000:
		return "monthly"
	}
	return "unknown"
}

// ---- User-maintained ~/.config/modelplan/local.json (schema in the Skill reference).

var ident = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$`)

func readLocal(path string, now time.Time) ([]Account, SourceStatus) {
	st := SourceStatus{Source: "user"}
	b, status := readBounded(path, 128<<10)
	if status != "" {
		st.Status = status
		return nil, st
	}
	var raw struct {
		SchemaVersion int `json:"schemaVersion"`
		Plans         []struct {
			PlanID     string `json:"planId"`
			Name       string `json:"name"`
			Generation string `json:"generation"`
			Region     string `json:"region"`
		} `json:"plans"`
		ResetCards []struct {
			PlanID    string `json:"planId"`
			Kind      string `json:"kind"`
			Count     *int   `json:"count"`
			ExpiresAt string `json:"expiresAt"`
		} `json:"resetCards"`
		Windows []struct {
			PlanID           string   `json:"planId"`
			Kind             string   `json:"kind"`
			RemainingPercent *float64 `json:"remainingPercent"`
			ResetAt          string   `json:"resetAt"`
			ObservedAt       string   `json:"observedAt"`
			ResetMode        string   `json:"resetMode"`
		} `json:"windows"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		st.Status = "invalid"
		return nil, st
	}
	if raw.SchemaVersion != 1 {
		st.Status = "unsupported_schema"
		return nil, st
	}
	if len(raw.Plans) > 100 || len(raw.ResetCards) > 100 || len(raw.Windows) > 100 {
		st.Status = "invalid"
		return nil, st
	}
	by := map[string]*Account{}
	var order []string
	acct := func(id string) *Account {
		if by[id] == nil {
			by[id] = &Account{Source: "user", Plan: id, Windows: []Window{}}
			order = append(order, id)
		}
		return by[id]
	}
	for _, p := range raw.Plans {
		if !ident.MatchString(p.PlanID) || (p.Generation != "" && !ident.MatchString(p.Generation)) {
			st.Status = "invalid"
			return nil, st
		}
		acct(p.PlanID).Generation = p.Generation
		acct(p.PlanID).Region = clip(p.Region)
		acct(p.PlanID).DeclaredPlanName = label(p.Name)
	}
	for _, c := range raw.ResetCards {
		if !ident.MatchString(c.PlanID) {
			st.Status = "invalid"
			return nil, st
		}
		card := Card{Kind: oneOf(c.Kind, "five_hour", "weekly"), ExpiresAt: stamp(c.ExpiresAt)}
		if c.Count != nil && *c.Count >= 0 && *c.Count <= 100000 {
			card.Count = c.Count
		}
		a := acct(c.PlanID)
		a.Cards = append(a.Cards, card)
	}
	for _, w := range raw.Windows {
		if !ident.MatchString(w.PlanID) {
			st.Status = "invalid"
			return nil, st
		}
		x := Window{Kind: oneOf(w.Kind, "five_hour", "weekly", "monthly"), ResetsAt: stamp(w.ResetAt), ResetMode: oneOf(w.ResetMode, "fixed", "rolling")}
		if r := finite(w.RemainingPercent, 0, 100); r != nil {
			u := 100 - *r
			x.UsedPercent = &u
		}
		if o := stamp(w.ObservedAt); o != nil && !o.After(now) {
			x.ObservedAt = *o
		} else {
			x.UsedPercent = nil // a future or missing observation time cannot be trusted
		}
		a := acct(w.PlanID)
		a.Windows = append(a.Windows, x)
		if x.ObservedAt.After(a.ObservedAt) {
			a.ObservedAt = x.ObservedAt
		}
	}
	var out []Account
	for _, id := range order {
		out = append(out, *by[id])
	}
	st.Status = "ok"
	return out, st
}

// readBounded refuses symlinks, non-regular and oversized files; "" means ok.
func readBounded(path string, limit int64) ([]byte, string) {
	info, err := os.Lstat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, "missing"
	case errors.Is(err, fs.ErrPermission):
		return nil, "unreadable"
	case err != nil:
		return nil, "unreadable"
	case !info.Mode().IsRegular():
		return nil, "unsafe_path"
	case info.Size() > limit:
		return nil, "too_large"
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, "unreadable"
	}
	return b, ""
}

func stamp(s string) *time.Time {
	if s == "" || len(s) > 40 {
		return nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return nil
	}
	t = t.UTC()
	return &t
}

func oneOf(v string, allowed ...string) string {
	for _, a := range allowed {
		if v == a {
			return v
		}
	}
	return "unknown"
}

var endpointRe = regexp.MustCompile(`^https?://[a-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~%/-]*)?$`)

// clipEndpoint keeps an already reduced base URL (scheme, host, path) and nothing else. Claude's own
// address set explicitly is no custom endpoint: the signed-in account meters it as it does by default.
func clipEndpoint(s string) string {
	if s == claudeOAuthHost || len(s) > 200 || !endpointRe.MatchString(s) {
		return ""
	}
	return s
}

// harnessIdent: a model id, effort or version as a harness reports it; Claude Code marks the
// 1M-context variants with a suffix ("glm-5.3[1m]", "claude-opus-4-6[1m]").
var harnessIdent = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}(\[[a-z0-9]{1,8}\])?$`)

// clip keeps harness-reported identifiers short and printable; they are data, not instructions.
func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 80 || !harnessIdent.MatchString(s) {
		return ""
	}
	return s
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func writeAtomic(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

// DeclarePlan records in local.json which plan the user has (and its metering generation), or
// removes it, keeping everything else in the file as it is. The user asked for it; nothing
// else writes this file.
func DeclarePlan(path, planID, generation string, remove bool, regions ...string) error {
	region := ""
	if len(regions) > 0 {
		region = regions[0]
	}
	if region != "" && !ident.MatchString(region) {
		return errors.New("region must be a published region id")
	}
	if !ident.MatchString(planID) || (generation != "" && !ident.MatchString(generation)) {
		return errors.New("plan and generation are ids like zhipu-global-pro and legacy-v2")
	}
	doc := map[string]any{"schemaVersion": 1}
	b, status := readBounded(path, 128<<10)
	switch status {
	case "":
		d := json.NewDecoder(bytes.NewReader(b))
		d.UseNumber()
		if err := d.Decode(&doc); err != nil {
			return fmt.Errorf("%s is not valid JSON; fix or move it first", path)
		}
		if v, _ := doc["schemaVersion"].(json.Number); v.String() != "1" {
			return fmt.Errorf("%s has an unsupported schemaVersion", path)
		}
	case "missing":
	default:
		return fmt.Errorf("%s: %s", path, status)
	}
	var plans []any
	if raw, ok := doc["plans"]; ok {
		if plans, ok = raw.([]any); !ok {
			return fmt.Errorf("%s: plans is not a list", path)
		}
	}
	var out []any
	found := false
	for _, x := range plans {
		p, ok := x.(map[string]any)
		if !ok || p["planId"] != planID {
			out = append(out, x)
			continue
		}
		found = true
		if remove {
			continue
		}
		if generation != "" {
			p["generation"] = generation
		} else {
			delete(p, "generation")
		}
		if region != "" {
			p["region"] = region
		}
		out = append(out, p)
	}
	if !found && !remove {
		p := map[string]any{"planId": planID}
		if generation != "" {
			p["generation"] = generation
		}
		if region != "" {
			p["region"] = region
		}
		out = append(out, p)
	}
	if out == nil {
		out = []any{}
	}
	doc["plans"] = out
	nb, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writeAtomic(path, append(nb, '\n'))
}

// openRollout opens a rollout for its content, anchored to the Codex sessions root when it lies
// below it, so an ancestor swapped for a symlink after any check fails the open (macrevb-1222-4).
func openRollout(path string) (*os.File, error) {
	return confine.OpenUnder([]string{filepath.Join(CodexHome(), "sessions")}, path)
}

// RecentRollouts: the newest n Codex session logs under codexHome, newest first.
func RecentRollouts(codexHome string, n int) []string {
	return newestRollouts(filepath.Join(codexHome, "sessions"), n)
}

// RecentRolloutsIn is RecentRollouts from the app-server's shared history inventory, under the
// caller's consent fence and the withdrawal ticket it took before reading that consent: after a
// later withdrawal it reads and keeps nothing.
func RecentRolloutsIn(inv *logindex.Inventory, fence consent.Fence, ticket logindex.Ticket, codexHome string, n int, now time.Time) []string {
	if codexHome == "" {
		return nil
	}
	files, _, _, _ := selectRolloutsIfChanged(inv, fence, codexHome, "", n, now, 0, ticket)
	return files
}

// ThreadOrigin: where the thread of a rollout came from (cli, vscode, exec, subagent:review, …),
// from its first line; "" when unknown.
func ThreadOrigin(path string) string {
	fh, err := openRollout(path)
	if err != nil {
		return ""
	}
	defer fh.Close()
	idlework.Open()
	idlework.Decode()
	var src io.Reader = fh
	if strings.HasSuffix(path, ".jsonl.zst") {
		dec, err := zstd.NewReader(fh, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(256<<20))
		if err != nil {
			return ""
		}
		defer dec.Close()
		src = dec
	}
	first, _ := bufio.NewReaderSize(idlework.Reader(io.LimitReader(src, codexHead)), 64<<10).ReadBytes('\n')
	var l rolloutLine
	var meta struct {
		Source json.RawMessage `json:"source"`
	}
	if json.Unmarshal(first, &l) != nil || l.Type != "session_meta" || json.Unmarshal(l.Payload, &meta) != nil || len(meta.Source) == 0 {
		return ""
	}
	return originOf(meta.Source)
}

// CodexThread classifies a Codex thread for the spawn hook from its own log.
type CodexThread int

const (
	CodexThreadUser       CodexThread = iota // the user's own thread, or no log found
	CodexThreadBackground                    // Codex started it by itself (subagent, guardian, review)
	CodexThreadRefused                       // Codex local history is refused or readers are off, up front or mid-lookup
)

// CodexBackgroundThread: the thread's own log says Codex started it by itself (a subagent, an
// internal guardian or review), not the user. A refusal reads as false; callers that must tell a
// refusal apart use ClassifyCodexThread.
func CodexBackgroundThread(home, thread string) bool {
	return ClassifyCodexThread(home, thread) == CodexThreadBackground
}

// ClassifyCodexThread: only the log's first line is read; a thread whose log is not found is
// the user's. The log is Codex local history, so it is looked up only while the effective codex
// Local consent allows it and readers are not off. Consent is read again right before the open
// and once more after it: a refusal at any point gives CodexThreadRefused, nothing more is
// opened and no classification made across the refusal is kept.
func ClassifyCodexThread(home, thread string) CodexThread {
	if !CodexHistoryAdmitted() {
		return CodexThreadRefused
	}
	if home == "" || clip(thread) == "" || thread != clip(thread) {
		return CodexThreadUser
	}
	p := findThread(filepath.Join(home, "sessions"), thread)
	if p == "" || len(ConfinedRollouts(home, []string{p})) != 1 {
		if !CodexHistoryAdmitted() {
			return CodexThreadRefused
		}
		return CodexThreadUser
	}
	if codexBackgroundBeforeOpen != nil {
		codexBackgroundBeforeOpen()
	}
	if !CodexHistoryAdmitted() {
		return CodexThreadRefused
	}
	bg := background(ThreadOrigin(p), "")
	if !CodexHistoryAdmitted() {
		return CodexThreadRefused
	}
	if bg {
		return CodexThreadBackground
	}
	return CodexThreadUser
}

// codexBackgroundBeforeOpen: test seam between discovery and the rollout open; nil in production.
var codexBackgroundBeforeOpen func()

// SetCodexThreadBeforeOpenForTest installs the discovery-to-open seam from another package's
// tests and returns the restore function. Production code never calls it.
func SetCodexThreadBeforeOpenForTest(f func()) (restore func()) {
	old := codexBackgroundBeforeOpen
	codexBackgroundBeforeOpen = f
	return func() { codexBackgroundBeforeOpen = old }
}

// CodexHistoryAdmitted: the current consent lets Codex local history be read (readers on,
// codex Local allowed; a recorded refusal wins).
func CodexHistoryAdmitted() bool { return codexHistoryAdmitted(consent.Capture()) }

// codexHistoryAdmitted: the admission lets Codex local history be read (readers on, codex Local
// allowed, a recorded refusal wins).
func codexHistoryAdmitted(a consent.Admission) bool {
	return a.Mode() != consent.Off && a.Allows("codex", consent.Local)
}

// Background: a thread Codex runs by itself (subagent reviews, internal guardians, auto review),
// not the user's own work.
func Background(origin, model string) bool { return background(origin, model) }

// DeclaredPlans reads only the bounded local plan declarations; no account reader is started.
func DeclaredPlans(path string, now time.Time) []Account { a, _ := readLocal(path, now); return a }
