// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// The projection from a quota Report to the rows input every surface shows. It lives next to the
// readers (D507) so a route replay reaches the displayed row through the same code the app server
// runs; the app server calls it unchanged.

// RouteForSource is the display route of a report source.
func RouteForSource(source string) rows.Route {
	if strings.HasPrefix(source, "native:") {
		tool := rows.CanonicalTool(source)
		switch tool {
		case "claude", "grok", "gemini", "cursor", "kimi":
			return rows.RouteSavedLoginAPI
		case "copilot", "kiro", "antigravity":
			return rows.RouteRuntimeRPC
		case "zai", "minimax", "opencodego", "deepseek":
			return rows.RouteAPIKeyAPI
		}
	}
	switch source {
	case "claude-code":
		return rows.RouteStatusLine
	case "codex":
		return rows.RouteLocalLog
	case "user":
		return rows.RouteManual
	}
	return rows.RouteUnknown
}

// windowPool is the pool one window meters. An account's Pool is the allowance its latest turn drew from; it
// names the windows of that limit only. Every other window (the plan-wide weekly one above all) stays in the
// main pool, so drawing from the credit reserve never files a used-up weekly window outside Weekly (b11-owner-12).
// A one-time grant is extra to the plan, so it never sits in the main pool, where it would read as the plan's limit.
func windowPool(accountPool string, w Window) string {
	if w.OneTime() {
		return "other"
	}
	if accountPool != "" && w.Limit == accountPool {
		return accountPool
	}
	return ""
}

// windowScope is the consent scope window was read under. The local feeds and Codex's two account
// routes mark their windows; any other reading has the scope its cache was captured with.
func (a Account) windowScope(w Window) string {
	tool := rows.CanonicalTool(a.Source)
	switch {
	case w.Origin == "local_history":
		return tool + ".local_history"
	case tool == toolid.Codex && w.savedLogin:
		return consent.ScopeCodexAccountUsageSavedLogin
	case tool == toolid.Codex && w.scopedCodexRuntime:
		return consent.ScopeCodexRuntimeUsage
	}
	return a.readScope
}

func reportTime(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	return &at
}

// A report marks a retained reading stale even while its observation is recent.
func (a *Account) reportProfile(now time.Time) rows.ProfileState {
	p := rows.ProfileState{
		LatestAttempt:   rows.AttemptResultSucceeded,
		ObservedAt:      reportTime(a.ObservedAt),
		WithinFreshness: !a.Stale && !a.ObservedAt.After(now),
	}
	if p.ObservedAt != nil {
		until := p.ObservedAt.Add(ObservationFreshness)
		p.FreshUntil = &until
	}
	return p
}

// ReadingFreshAt applies the rows freshness rule to an evaluated account.
func (a *Account) ReadingFreshAt(now time.Time) bool {
	return a.reportProfile(now).FreshAt(now)
}

// AppendReportRows adds a report's sources, accounts and profiles to a rows input.
func AppendReportRows(in *rows.Input, report Report, declaredOnly bool) {
	managed := map[string]bool{}
	for _, profile := range in.Profiles {
		managed[profile.ToolID] = true
	}
	for _, source := range report.Sources {
		tool := rows.CanonicalTool(source.Source)
		if tool == "codex-account" {
			tool = "codex"
		}
		if !declaredOnly && !managed[tool] {
			in.Sources = append(in.Sources, rows.SourceState{ToolID: tool, Source: source.Source, Status: source.Status, ErrorCode: source.ErrorCode, KiroExit: source.kiroExit, APIKey: source.apiKey})
		}
	}
	accounts := report.Accounts
	if len(report.expiredAccounts) != 0 {
		accounts = slices.Concat(accounts, report.expiredAccounts)
	}
	for index, account := range accounts {
		tool := rows.CanonicalTool(account.Source)
		declared := ""
		route := RouteForSource(account.Source)
		if account.Source == "user" {
			declared = account.Plan
			tool = ""
			if declared == "" {
				continue
			}
			in.DeclaredPlanIDs = append(in.DeclaredPlanIDs, declared)
			if account.DeclaredPlanName != "" {
				if in.DeclaredPlanNames == nil {
					in.DeclaredPlanNames = map[string]string{}
				}
				in.DeclaredPlanNames[declared] = account.DeclaredPlanName
			}
		} else if declaredOnly || managed[tool] && account.standsFor == "" {
			continue
		}
		profileKey := fmt.Sprintf("report:%s:%d", account.Source, index)
		standIn := account.standsFor != "" && managed[tool]
		if standIn {
			profileKey = account.standsFor
		}
		value := rows.AccountInput{ToolID: tool, DeclaredPlanID: declared, ProfileKey: profileKey, Source: account.Source, Route: route, PlanID: account.Plan, Beta: account.Beta}
		value.ExpiredQuotaReading = account.expiredQuotaReading || expiredQuotaWindows(account.Windows, account.ObservedAt, in.Now, account.Pool, false)
		if account.sourceDetail == string(rows.SourceDetailCLI) {
			value.SourceDetail = rows.SourceDetailCLI
		}
		if account.Subscription != nil && account.Subscription.Status == "verified" {
			ref := account.Subscription.Ref
			value.SubscriptionRef = &ref
		}
		value.ResetCards = account.ResetCards
		if account.Credits != nil {
			value.Credits = &rows.CreditsInput{Balance: account.Credits.Balance, Unit: account.Credits.Unit, Currency: account.Credits.Currency, Peak: account.Credits.Peak, PeakSince: account.Credits.PeakSince, ObservedAt: reportTime(account.Credits.ObservedAt)}
			if viaKeepsQuota(account.Via) {
				value.Credits.KeepUntil = retentionCeiling(account.Credits.ObservedAt)
			}
		}
		for _, window := range account.Windows {
			source := rows.WindowSourceOther
			switch window.Origin {
			case "local_history":
				source = rows.WindowSourceLocalHistory
			case "runtime":
				source = rows.WindowSourceRuntime
			default:
				switch route {
				case rows.RouteLocalLog, rows.RouteStatusLine, rows.RouteLocalSQLite:
					source = rows.WindowSourceLocalHistory
				case rows.RouteRuntimeRPC:
					source = rows.WindowSourceRuntime
				case rows.RouteSavedLoginAPI:
					source = rows.WindowSourceSavedLogin
				case rows.RouteAPIKeyAPI:
					source = rows.WindowSourceAPIKey
				}
			}
			raw := rows.WindowInput{Source: source, ReadScope: account.windowScope(window), Kind: window.Kind, Limit: window.Limit, ModelIDs: window.ModelIDs, ScopeName: window.ScopeName, OtherModel: window.OtherModel, Pool: windowPool(account.Pool, window), ResetMode: window.ResetMode, OneTime: window.OneTime(), ExpiresAt: window.ExpiresAt, RemainingPercent: window.RemainingForDisplay(), MCPRemaining: window.MCPRemaining, ResetsAt: window.ResetsAt, ObservedAt: reportTime(window.ObservedAt), Forecast: window.RunOutForecast()}
			if window.WindowMinutes > 0 && !window.DurationUnreported {
				duration := int64(window.WindowMinutes) * 60
				raw.DurationSeconds = &duration
			}
			if viaKeepsQuota(account.Via) || window.fromSession {
				// Q1: each window's own observation, never a newer envelope, sets its ceiling.
				raw.KeepUntil = retentionCeiling(quotaWindowObservedAt(window, account.ObservedAt))
			}
			value.Windows = append(value.Windows, raw)
		}
		profile := account.reportProfile(in.Now)
		profile.ToolID, profile.DeclaredPlanID, profile.ProfileKey = tool, declared, profileKey
		for _, source := range report.Sources {
			matches := rows.CanonicalTool(source.Source) == tool
			if source.Source == "codex-account" {
				// Codex's account reading fails under its own source name: its failure belongs to the
				// runtime account only, never to an independent local-history account.
				matches = account.Source == "codex" && account.Via == "codex-account"
			}
			if matches && source.ErrorCode != "" {
				profile.LatestAttempt = rows.AttemptResultFailed
				profile.LastFailure = &rows.FailureInput{Code: source.ErrorCode, At: reportTime(report.EvaluatedAt)}
			}
		}
		if account.Source == "codex" && account.Via == "codex-account" {
			value.Route = rows.RouteRuntimeRPC
		}
		if standIn {
			standInRow(in, value, profile)
			continue
		}
		in.Accounts = append(in.Accounts, value)
		in.Profiles = append(in.Profiles, profile)
	}
}

// readBefore is the fact "this tool was read before on this Mac" (D943). It holds the local references
// of the subscriptions that had a reading and when each was last read, which the "?" of a lost reading
// says ("last ok 12/18"). It holds nothing else: no value, plan or account name. It lies beside the read
// schedule, so every withdrawal, Forget and reset erases both.
type readBefore struct {
	SubscriptionRefs []string `json:"subscriptionRefs"`
	// ProfileRefs maps a local profile locator to its last verified subscription.
	ProfileRefs map[string]string `json:"profileRefs,omitempty"`
	// ReadAt is keyed by the reference; "" is a subscription without one.
	ReadAt map[string]time.Time `json:"readAt,omitempty"`
}

const readBeforeMaxRefs = 16

var readBeforeRef = regexp.MustCompile(`^[0-9a-f]{16}$`)

func readBeforePath(cache, tool string) string {
	return filepath.Join(cache, "read-schedule", tool+".read-before.json")
}

func eraseReadBefore(cache, tool string) error {
	if cache == "" || !consent.ValidTool(tool) {
		return nil
	}
	if err := os.Remove(readBeforePath(cache, tool)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func loadReadBefore(cache, tool string) (readBefore, bool) {
	if cache == "" || !consent.ValidTool(tool) {
		return readBefore{}, false
	}
	b, status := readBounded(readBeforePath(cache, tool), 4<<10)
	if status != "" {
		return readBefore{}, false
	}
	var record readBefore
	if json.Unmarshal(b, &record) != nil {
		return readBefore{}, false
	}
	refs := slices.DeleteFunc(record.SubscriptionRefs, func(ref string) bool { return !readBeforeRef.MatchString(ref) })
	record.SubscriptionRefs = refs[:min(len(refs), readBeforeMaxRefs)]
	maps.DeleteFunc(record.ProfileRefs, func(locator, ref string) bool {
		return !readBeforeRef.MatchString(locator) || !slices.Contains(record.SubscriptionRefs, ref)
	})
	return record, true
}

// A grant covers the whole tool. For a login change keep only subscriptions
// still bound to another profile, including a subscription shared by both.
func (record *readBefore) forgetProfile(cache, tool, locator string) {
	if locator == "" {
		*record = readBefore{SubscriptionRefs: []string{}}
		return
	}
	// Older records have only a list of references. Recover ownership from
	// verified readings while the previous reader state is still available.
	if len(record.ProfileRefs) == 0 && len(record.SubscriptionRefs) > 1 {
		if state, err := loadReaderState(cache, tool); err == nil {
			record.ProfileRefs = map[string]string{}
			for _, entry := range state.Entries {
				if entry.Account == nil {
					continue
				}
				ref := existingReaderSubscription(cache, tool, entry.Account.Subscription)
				if key := readerProfileLocator(cache, tool, entry.ProfileKey); key != "" && slices.Contains(record.SubscriptionRefs, ref) {
					record.ProfileRefs[key] = ref
				}
			}
		}
	}
	delete(record.ProfileRefs, locator)
	kept := map[string]bool{}
	for _, ref := range record.ProfileRefs {
		kept[ref] = true
	}
	record.SubscriptionRefs = slices.DeleteFunc(record.SubscriptionRefs, func(ref string) bool { return !kept[ref] })
	maps.DeleteFunc(record.ReadAt, func(ref string, _ time.Time) bool { return !kept[ref] })
}

// The saved-login reader calls this when it drops its readings: all of them with the grant they were
// read under (no locator), or one profile's. Reminders read in another scope's readings stay.
func forgetReadBeforeAccounts(cache, tool, locator string) error {
	scope := tool + ".account_usage.saved_login"
	if locator == "" {
		if err := forgetReminderReads(cache, tool, scope, nil); err != nil {
			return err
		}
	}
	record, ok := loadReadBefore(cache, tool)
	if !ok {
		return nil
	}
	before := slices.Clone(record.SubscriptionRefs)
	record.forgetProfile(cache, tool, locator)
	removed := slices.DeleteFunc(before, func(ref string) bool { return slices.Contains(record.SubscriptionRefs, ref) })
	if locator != "" && len(removed) > 0 {
		if err := forgetReminderReads(cache, tool, scope, removed); err != nil {
			return err
		}
	}
	return writeReadBefore(readBeforePath(cache, tool), record)
}

// AddReadBefore adds the recorded tools to in.Established. An entry the report proved itself stands: it
// knows more about the account. Apply changes seen by a read-only view here too.
func AddReadBefore(in *rows.Input, cache string) {
	for _, record := range in.Consents {
		tool := rows.CanonicalTool(record.ToolID)
		e, ok := loadReadBefore(cache, tool)
		if !ok {
			continue
		}
		for _, p := range in.Profiles {
			if p.DeclaredPlanID != "" || rows.CanonicalTool(p.ToolID) != tool {
				continue
			}
			if p.GenerationChanged {
				e.forgetProfile(cache, tool, "")
				break
			}
			if p.LoginChanged {
				locator := ""
				if p.AccountLocator != nil {
					locator = *p.AccountLocator
				}
				e.forgetProfile(cache, tool, locator)
			}
		}
		if proven, ok := in.Established[tool]; ok {
			proven.ReadAt = e.ReadAt
			if len(proven.SubscriptionRefs) == 0 {
				proven.ReadAt = nil // the reading may be another account's
			}
			in.Established[tool] = proven
			continue
		}
		if in.Established == nil {
			in.Established = map[string]rows.Established{}
		}
		in.Established[tool] = rows.Established{SubscriptionRefs: e.SubscriptionRefs, ReadAt: e.ReadAt}
	}
}

// RememberReadBefore records which tools the projection shows with a reading. It writes only when the
// fact changes, and only under the consent the projection was built with: a withdrawal in between wins.
// A busy lock is no loss, because the next view records the same.
func RememberReadBefore(cache string, projection rows.Projection, fence consent.Fence) {
	if cache == "" {
		return
	}
	for _, row := range projection.Rows {
		if row.Kind != rows.KindTool || !consent.ValidTool(row.ID) {
			continue
		}
		known, exists := loadReadBefore(cache, row.ID)
		refs, reading, readAt := []string{}, false, map[string]time.Time{}
		profileRefs := map[string]string{}
		for _, a := range row.Accounts {
			valued := a.ValueState != rows.ValueStateNone
			reading = reading || valued
			ref := ""
			if a.SubscriptionRef != nil {
				ref = *a.SubscriptionRef
			}
			if at, ok := known.ReadAt[ref]; ok {
				readAt[ref] = at
			}
			if valued && a.ObservedAt != nil && a.ObservedAt.After(readAt[ref]) {
				readAt[ref] = a.ObservedAt.UTC()
			}
			if a.SubscriptionRef == nil || !valued && !slices.Contains(known.SubscriptionRefs, ref) {
				continue
			}
			if !slices.Contains(refs, ref) {
				refs = append(refs, ref)
			}
			if a.AccountLocator != nil && readBeforeRef.MatchString(*a.AccountLocator) {
				profileRefs[*a.AccountLocator] = ref
			}
		}
		slices.Sort(refs)
		refs = refs[:min(len(refs), readBeforeMaxRefs)]
		maps.DeleteFunc(readAt, func(ref string, _ time.Time) bool { return ref != "" && !slices.Contains(refs, ref) })
		// A failed placeholder has a subscription but no locator.
		for locator, ref := range known.ProfileRefs {
			if _, seen := profileRefs[locator]; !seen && slices.Contains(refs, ref) {
				profileRefs[locator] = ref
			}
		}
		maps.DeleteFunc(profileRefs, func(_, ref string) bool { return !slices.Contains(refs, ref) })
		// A reading without a place (a free plan, D322) is no place to keep.
		placed := slices.Contains(row.Surfaces, rows.SurfaceDock)
		unchanged := slices.Equal(refs, known.SubscriptionRefs) && maps.EqualFunc(readAt, known.ReadAt, time.Time.Equal) &&
			maps.Equal(profileRefs, known.ProfileRefs)
		if !reading || placed && exists && unchanged || !placed && !exists {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		_ = consent.PublishContext(ctx, fence, func() error {
			if !placed {
				return eraseReadBefore(cache, row.ID)
			}
			return writeReadBefore(readBeforePath(cache, row.ID), readBefore{SubscriptionRefs: refs, ReadAt: readAt, ProfileRefs: profileRefs})
		})
		cancel()
	}
}

func writeReadBefore(path string, record readBefore) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, _ := json.Marshal(record)
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	if closed := f.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// standInRow puts a status-line reading that stands in (#3232) into the managed row of the login
// read that failed: the numbers and their time change; the account, its route and the failure stay.
func standInRow(in *rows.Input, line rows.AccountInput, seen rows.ProfileState) {
	for i := range in.Profiles {
		p := &in.Profiles[i]
		if p.ToolID != seen.ToolID || p.ProfileKey != seen.ProfileKey || p.LatestAttempt == rows.AttemptResultSucceeded ||
			p.ObservedAt == nil || seen.ObservedAt == nil || !seen.ObservedAt.After(*p.ObservedAt) {
			continue
		}
		for j := range in.Accounts {
			a := &in.Accounts[j]
			if a.ToolID == p.ToolID && a.ProfileKey == p.ProfileKey {
				a.Windows, a.ExpiredQuotaReading, a.Credits, a.ResetCards = line.Windows, line.ExpiredQuotaReading, line.Credits, line.ResetCards
				p.ObservedAt, p.FreshUntil, p.WithinFreshness = seen.ObservedAt, seen.FreshUntil, seen.WithinFreshness
			}
		}
	}
}

// ReminderRead is the durable part of the engine ledger. The reset is the
// quota cycle boundary, independent of reading and forecast expiry.
type ReminderRead struct {
	Tool     string `json:"tool"`
	Ref      string `json:"subscriptionRef"`
	Window   string `json:"window"`
	Severity string `json:"severity"`
	Reset    int64  `json:"reset,omitempty"`
	// Scope is the consent scope of the acknowledged reading. Without one, a cleanup of any scope of
	// the tool erases the acknowledgement.
	Scope string `json:"scope,omitempty"`
}

const maxReminderReads = 128

var reminderRef = regexp.MustCompile(`^[a-f0-9]{16}$`)

func (r ReminderRead) valid() bool {
	return len(r.Tool) > 0 && len(r.Tool) <= 32 && reminderRef.MatchString(r.Ref) &&
		len(r.Window) > 0 && len(r.Window) <= 128 && (r.Severity == "critical" || r.Severity == "warning") &&
		(r.Scope == "" || len(r.Scope) <= 128 && consent.ValidScope(r.Scope))
}

// UpdateReminderReads serializes the engine's read-modify-write with erasure.
// Check the fence inside the file lock so an older view cannot restore erased data.
func UpdateReminderReads(cache string, fence consent.Fence, update func([]ReminderRead) []ReminderRead) error {
	path := filepath.Join(cache, "observed", "reminder-reads.json")
	unlock, ok := waitForCleanupLocks(250*time.Millisecond, func() (func(), bool) { return consent.TryCacheLock(path) })
	if !ok {
		return consent.ErrBusy
	}
	defer unlock()
	if fence != (consent.Fence{}) && !consent.CurrentFence(fence) {
		return consent.ErrChanged
	}
	var reads []ReminderRead
	raw, status := readBounded(path, 128<<10)
	if status != "missing" && status != "" && status != "too_large" {
		return errors.New("reminder reads unavailable")
	}
	// A damaged cache cannot establish that any reminder was read. Leave it
	// alone until a real acknowledgement gives us something to write.
	if status == "" && (json.Unmarshal(raw, &reads) != nil || len(reads) > maxReminderReads ||
		slices.ContainsFunc(reads, func(read ReminderRead) bool { return !read.valid() })) {
		reads = nil
	}
	next := update(slices.Clone(reads))
	if len(next) > maxReminderReads {
		next = next[len(next)-maxReminderReads:]
	}
	if slices.Equal(reads, next) && (len(next) > 0 || status == "missing" || fence != (consent.Fence{})) {
		return nil
	}
	if len(next) == 0 {
		return os.Remove(path)
	}
	for _, read := range next {
		if !read.valid() {
			return errors.New("invalid reminder read")
		}
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	return writeAtomic(path, append(data, '\n'))
}

// erasesReadingOf reports whether a cleanup of scope erases readings taken under read, so that what
// was derived from them goes too. An empty scope is a cleanup of the whole tool.
func erasesReadingOf(scope, read string) bool {
	if scope == "" || read == "" || scope == read || strings.HasSuffix(scope, ".local_history"+consent.QuotaOnlySuffix) {
		return true
	}
	from, _ := consent.Definition(read)
	if from.Requires == scope {
		return true
	}
	if consent.RetiredHelperScope(scope) {
		return false // the removed helper's scope: the native readings stay
	}
	erased, known := consent.Definition(scope)
	if !known {
		return from.Class != consent.Local // a retired scope: forgetTool drops every account reading
	}
	// These two classes also drop the tool's native and old helper caches (forgetTool).
	return (erased.Class == consent.Runtime || erased.Class == consent.ExplicitKey) &&
		(consent.RetiredHelperScope(read) || read == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore)
}

// forgetReminderReads erases the acknowledgements of readings that a cleanup of scope erases, for the
// given subscriptions or, with nil, all of them. No tool means every tool.
func forgetReminderReads(cache, tool, scope string, refs []string) error {
	if cache == "" {
		return nil
	}
	return UpdateReminderReads(cache, consent.Fence{}, func(reads []ReminderRead) []ReminderRead {
		return slices.DeleteFunc(reads, func(r ReminderRead) bool {
			return tool == "" || r.Tool == tool && erasesReadingOf(scope, r.Scope) && (refs == nil || slices.Contains(refs, r.Ref))
		})
	})
}
