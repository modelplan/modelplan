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

func reportTime(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	return &at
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
			in.Sources = append(in.Sources, rows.SourceState{ToolID: tool, Source: source.Source, Status: source.Status, ErrorCode: source.ErrorCode, KiroExit: source.kiroExit})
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
			raw := rows.WindowInput{Source: source, Kind: window.Kind, Limit: window.Limit, ModelIDs: window.ModelIDs, ScopeName: window.ScopeName, OtherModel: window.OtherModel, Pool: windowPool(account.Pool, window), ResetMode: window.ResetMode, OneTime: window.OneTime(), ExpiresAt: window.ExpiresAt, RemainingPercent: window.RemainingPercent, MCPRemaining: window.MCPRemaining, ResetsAt: window.ResetsAt, ObservedAt: reportTime(window.ObservedAt), Forecast: window.RunOutForecast()}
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
		profile := rows.ProfileState{ToolID: tool, DeclaredPlanID: declared, ProfileKey: profileKey, LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: reportTime(account.ObservedAt), WithinFreshness: !account.Stale}
		if profile.ObservedAt != nil {
			until := profile.ObservedAt.Add(time.Hour)
			profile.FreshUntil = &until
		}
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

func loadReadBefore(cache, tool string) (rows.Established, bool) {
	if cache == "" || !consent.ValidTool(tool) {
		return rows.Established{}, false
	}
	b, status := readBounded(readBeforePath(cache, tool), 4<<10)
	if status != "" {
		return rows.Established{}, false
	}
	var record readBefore
	if json.Unmarshal(b, &record) != nil {
		return rows.Established{}, false
	}
	refs := slices.DeleteFunc(record.SubscriptionRefs, func(ref string) bool { return !readBeforeRef.MatchString(ref) })
	return rows.Established{SubscriptionRefs: refs[:min(len(refs), readBeforeMaxRefs)], ReadAt: record.ReadAt}, true
}

// forgetReadBeforeAccounts keeps the fact that the tool was read and drops whose readings they were: after a change of
// login or grant they may be another account's. A reader stores that when it sees the change, because its next read no
// longer does.
func forgetReadBeforeAccounts(cache, tool string) error {
	if _, ok := loadReadBefore(cache, tool); !ok {
		return nil
	}
	return writeReadBefore(readBeforePath(cache, tool), readBefore{SubscriptionRefs: []string{}})
}

// AddReadBefore adds the recorded tools to in.Established. An entry the report proved itself stands: it
// knows more about the account. The references are left out once the login or the grant changed, because
// they may then be another account's.
func AddReadBefore(in *rows.Input, cache string) {
	for _, record := range in.Consents {
		tool := rows.CanonicalTool(record.ToolID)
		e, ok := loadReadBefore(cache, tool)
		if !ok {
			continue
		}
		if proven, ok := in.Established[tool]; ok {
			proven.ReadAt = e.ReadAt
			if len(proven.SubscriptionRefs) == 0 {
				proven.ReadAt = nil // the reading may be another account's
			}
			in.Established[tool] = proven
			continue
		}
		if slices.ContainsFunc(in.Profiles, func(p rows.ProfileState) bool {
			return p.DeclaredPlanID == "" && rows.CanonicalTool(p.ToolID) == tool && (p.LoginChanged || p.GenerationChanged)
		}) {
			e = rows.Established{}
		}
		if in.Established == nil {
			in.Established = map[string]rows.Established{}
		}
		in.Established[tool] = e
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
			if a.SubscriptionRef != nil && !slices.Contains(refs, *a.SubscriptionRef) &&
				(valued || slices.Contains(known.SubscriptionRefs, *a.SubscriptionRef)) {
				refs = append(refs, *a.SubscriptionRef)
			}
		}
		slices.Sort(refs)
		refs = refs[:min(len(refs), readBeforeMaxRefs)]
		maps.DeleteFunc(readAt, func(ref string, _ time.Time) bool { return ref != "" && !slices.Contains(refs, ref) })
		// A reading without a place (a free plan, D322) is no place to keep.
		placed := slices.Contains(row.Surfaces, rows.SurfaceDock)
		if !reading || placed && exists && slices.Equal(refs, known.SubscriptionRefs) && maps.EqualFunc(readAt, known.ReadAt, time.Time.Equal) || !placed && !exists {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		_ = consent.PublishContext(ctx, fence, func() error {
			if !placed {
				return eraseReadBefore(cache, row.ID)
			}
			return writeReadBefore(readBeforePath(cache, row.ID), readBefore{SubscriptionRefs: refs, ReadAt: readAt})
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
