// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ReaderRouteDiagnostic is a metadata-only projection of a compiled route.
// The values are fixed codes. It never opens another tool's credential or ledger.
type ReaderRouteDiagnostic struct {
	Route    string `json:"route"`
	Scope    string `json:"scope"`
	Consent  string `json:"consent"`
	Presence string `json:"presence"`
	Admitted bool   `json:"admitted"`
	Reason   string `json:"reason"`
}

// ReaderDiagnostic is an explicit allowlist, never an embedded reader DTO.
// Provider comes only from compiled inventories; all other strings are fixed
// codes or a computed UTC age. No cache/provider text reaches the output.
type ReaderDiagnostic struct {
	Provider string `json:"provider"`
	Detected string `json:"detected"`
	Consent  string `json:"consent"`
	Admitted string `json:"admitted"`
	State    string `json:"state"`
	Windows  int    `json:"windows"`
	Last     string `json:"last"`
	Beta     bool   `json:"beta"`
	// KiroExit is present only for a normal exit before an ACP reply.
	KiroExit *rows.KiroExit `json:"kiroExit,omitempty"`
	// NextRetry (b15-owner-1): seconds until the next automatic read of a reader that is waiting out a
	// failure backoff, "<n>s"; absent otherwise.
	NextRetry string `json:"nextRetry,omitempty"`
	// Cause names every unavailable state with a fixed code.
	Cause   string                `json:"cause,omitempty"`
	Refresh *ZaiRefreshDiagnostic `json:"refresh,omitempty"`
	// Failures: Codex's recent failures, oldest first (fixed codes and times only).
	Failures []DiagnosticFailure `json:"failures,omitempty"`
	// CodexCLI: the Codex CLI the newest read ran, "<source> <version>": source is override, app (the
	// desktop app's own CLI), homebrew, npm or path. Never a path (codexbin.go). Codex only.
	CodexCLI string `json:"codexCli,omitempty"`
	// RuntimeKind (#2985): what kind of file this reader's tool program is, "standalone", "script" or
	// "bundle" (toolcli.RuntimeKind). Never a path. Absent without a program.
	RuntimeKind string `json:"runtimeKind,omitempty"`
	// ZCodeLogin (b8-owner-61): which branch decided ZCode's sign-in route in this projection, a
	// fixed name (Paths.ZCodeLoginRoute: "selected", "selected_unresolved", "login_file_missing:<file>",
	// "login_dir_not_local", "login_stamp_unkeyed", "provider_key_route", ...). GLM (zai) only.
	ZCodeLogin string                  `json:"zcodeLogin,omitempty"`
	Routes     []ReaderRouteDiagnostic `json:"routes,omitempty"`
}

// readingLostState: the reader read this subscription under the current consent, but the report
// found no reading to join for the current route or generation (D506 backstop).
const readingLostState = "unavailable:reading_lost"

// refreshDeferredState (macrev2-1794-2): a user-asked refresh of an admitted ZCode/GLM reader was held by
// another read's lock or the attempt budget before any read finished.
const refreshDeferredState = "unavailable:refresh_deferred"

// DiagnosticFailure is one entry of the Codex failure ring.
type DiagnosticFailure struct {
	Code          string `json:"code"`
	At            string `json:"at"`
	StreakSeconds int64  `json:"streakSeconds"`
}

// diagnosticCause names the fixed code behind a failed diagnostic state, or "".
func diagnosticCause(state string) string {
	if code, ok := strings.CutPrefix(state, "unavailable:reader_error:"); ok {
		return ReaderErrorCode(code)
	}
	code, unavailable := strings.CutPrefix(state, "unavailable:")
	if !unavailable {
		return ""
	}
	switch code {
	case toolcli.RuntimeMissing:
		return "runtime_missing"
	case "reading_lost", "refresh_deferred", "not_read", "denied", "consent_required",
		"privacy_blocked", "not_detected", "rate_limited", "login_expired", "confirmation_needed",
		"partial", "no_key", "update_required", "catalogue_off", "not_admitted", "policy_pending",
		"config_unavailable", "no_provider_file", "cache_unavailable", "scope_not_decided",
		"native_off", "privacy_off", "privacy_passive", "consent_denied", "consent_outdated":
		return code
	default:
		return "other"
	}
}

func yesNo(v bool) string {
	if v {
		return "yes"
	}
	return "no"
}
func diagnosticConsent(s consent.State, id, class string) string {
	r, ok := s.Tools[id]
	if !ok {
		return "none"
	}
	if !r.Allowed || r.DeniedSources[class] {
		return "denied"
	}
	if r.ConsentTextVersion == consent.TextVersion {
		return "granted"
	}
	return "none"
}

// scopeConsent is the recorded decision for one scope, the one `consent --json` and the
// app-server's scope facts show. The tool record summarises every scope of the tool, so it can stand
// for a sibling's grant; here it only keeps a refusal. A reader that is on by default (D27) has no
// decision: admitted=yes says so, consent stays "none" (#2883).
func scopeConsent(s consent.State, scope string) string {
	d, _ := consent.Definition(scope)
	if diagnosticConsent(s, d.Tool, d.Class) == "denied" {
		return "denied"
	}
	r, ok := s.Scopes[scope]
	switch {
	case !ok:
		return "none"
	case !r.Allowed || r.DeniedSources[d.Class]:
		return "denied"
	case r.ConsentTextVersion != consent.TextVersion:
		return "none"
	}
	return "granted"
}
func diagnosticAge(at, now time.Time) string {
	if at.IsZero() || at.After(now) {
		return "unknown"
	}
	return fmt.Sprintf("%ds", int64(now.UTC().Sub(at.UTC())/time.Second))
}
func diagnosticState(status string) string {
	switch status {
	case toolcli.RuntimeMissing:
		return "unavailable:" + toolcli.RuntimeMissing
	case "ok":
		return "ok"
	case "stale":
		return "stale"
	case "not_supported_yet", "unsupported_schema", "unsupported-schema":
		return "not_supported_yet"
	case "denied", "keychain_denied":
		return "unavailable:denied"
	case "consent_required", "consent-required":
		return "unavailable:consent_required"
	case "off", "privacy_blocked":
		return "unavailable:privacy_blocked"
	case "not_detected", "not-detected":
		return "unavailable:not_detected"
	case "rate-limited", "rate_limited":
		return "unavailable:rate_limited"
	case "auth-expired", "auth_expired", "login_expired", "expired":
		return "unavailable:login_expired"
	case "confirmation-needed", "confirmation_needed", "keychain-confirmation-needed":
		return "unavailable:confirmation_needed"
	case "partial":
		return "unavailable:partial"
	case "":
		return "unavailable:not_read"
	default:
		return "unavailable:reader_error"
	}
}
func diagnosticBlocked(blocked string) string {
	switch blocked {
	case "no-key":
		return "unavailable:no_key"
	case "native-off", "reader-consent-or-privacy":
		return "unavailable:privacy_blocked"
	case "update-required":
		return "unavailable:update_required"
	case "catalogue-off":
		return "unavailable:catalogue_off"
	default:
		return "unavailable:not_admitted"
	}
}
func diagnosticWindows(ws []Window, observedAt, now time.Time) int {
	n := 0
	for _, w := range ws {
		if withinQuotaWindow(w, observedAt, now) {
			n++
		}
	}
	return n
}

// codexFailureState names a failed Codex read as the other readers do: runtime_missing, or
// reader_error with the fixed reason word.
func codexFailureState(s *accountSnap) string {
	if code := s.failureCode(); code != "runtime_missing" {
		return "unavailable:reader_error:" + code
	}
	return diagnosticState(toolcli.RuntimeMissing)
}

// codexAccountState is the diagnostic state of the newest Codex snapshot alone. Older failures
// live in the failure ring and never decide it: a newer ok snapshot is ok, and a failure too old
// to describe anything current is stale, not reader_error.
func codexAccountState(s *accountSnap, now time.Time) string {
	switch {
	case !now.Before(s.ObservedAt.Add(accountKeep)) || s.ObservedAt.After(now):
		return "stale"
	case s.Status != "ok":
		return codexFailureState(s)
	}
	return "ok"
}

// toolProgram is a reader adapter whose read starts a program; it says what kind of file that is.
type toolProgram interface{ programKind() string }

// readerRuntimeKind is "" for a reader that starts no program. Nothing is run.
func readerRuntimeKind(id string) string {
	if a, ok := readerAdapters[id].(toolProgram); ok {
		return a.programKind()
	}
	return ""
}

// installedKind classifies the program found. With none, a candidate that was refused because it
// leads into another app's bundle is still reported as "bundle".
func installedKind(found, name string, extra ...string) string {
	if found != "" {
		return toolcli.RuntimeKind(found)
	}
	home, _ := os.UserHomeDir()
	if _, err := toolcli.Lookup(home, name, extra...); errors.Is(err, toolcli.ErrInsideAppBundle) {
		return toolcli.KindBundle
	}
	return ""
}

// codexDiagnostic: Codex is not a native reader, so it reports its runtime route from the
// cached account snapshot alone. Session logs stay the fallback and are never opened here.
func codexDiagnostic(p Paths, policy consent.State, detected bool, now time.Time) ReaderDiagnostic {
	admission := admissionFor(p)
	admitted := !CodexAccountOff() && p.Cache != "" && admission.State().AllowsScope(consent.ScopeCodexRuntimeUsage, admission.Mode())
	row := ReaderDiagnostic{Provider: "codex", Detected: yesNo(detected), Consent: diagnosticConsent(policy, "codex", consent.Runtime), Admitted: yesNo(admitted), Last: "unknown", State: "unavailable:not_admitted", RuntimeKind: codexProgramKind()}
	if row.Consent == "none" && admitted {
		row.Consent = "granted"
	}
	if row.Consent == "denied" {
		row.State = "unavailable:denied"
	}
	if !admitted {
		return row
	}
	row.State = "unavailable:not_read"
	if s := loadAccount(p.Cache); s != nil {
		reading := s
		if s.Status != "ok" && s.Good != nil && now.Before(s.Good.ObservedAt.Add(accountKeep)) {
			reading = s.Good // the retained last good reading: its age and windows
		}
		row.Last = diagnosticAge(reading.ObservedAt, now)
		row.Windows = diagnosticWindows(reading.Windows, reading.ObservedAt, now)
		for _, f := range s.Failures {
			row.Failures = append(row.Failures, DiagnosticFailure{Code: ReaderErrorCode(f.Code), At: f.At.UTC().Format(time.RFC3339), StreakSeconds: f.StreakSeconds})
		}
		row.State = codexAccountState(s, now)
		row.CodexCLI = codexCLIDiagnostic(s.CLI)
	}
	return row
}

var codexCLIDiagnosticPattern = regexp.MustCompile(`^(override|app|homebrew|npm|path)( [0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,32})?)?$`)

// codexCLIDiagnostic re-checks the cached CLI note before printing it: "<source> [version]" only.
// No path ever reaches doctor (review macrevb-1316-1).
func codexCLIDiagnostic(c *codexCLI) string {
	if c == nil || c.Source == "" {
		return ""
	}
	out := c.Source
	if c.Version != "" {
		out += " " + c.Version
	}
	if !codexCLIDiagnosticPattern.MatchString(out) {
		return ""
	}
	return out
}

// ReaderDiagnostics uses only production admission, presence metadata and
// ModelPlan caches. In particular it never calls ReadPermitted, whose legacy
// paths can open tool-owned session files or inspect current login state.
func ReaderDiagnostics(p Paths, now time.Time) []ReaderDiagnostic {
	p.diagnosticsOnly = true
	policy, _ := consent.Current()
	cat := loadReaderCatalogue(p.Cache)
	if cat == nil {
		cat = detect.Fallback()
	}
	presence := map[string]bool{}
	antigravityRuntime, _ := consent.Definition(consent.ScopeAntigravityRuntimeUsage)
	env := p.DetectionEnv()
	env.OpenCodeStoreFilesOnly = true
	deepseekKey := ManualKeyPresence(p.Cache, deepseekVendor)
	pending := !env.DeepSeekKeySet && deepseekKey == ManualKeyMigrationNeeded
	env.DeepSeekKeySet = env.DeepSeekKeySet || deepseekKey != ""
	for _, tool := range detect.Run(cat, env, p.CLIVersion, "").Tools {
		presence[tool.ProviderID] = tool.Detected
		if tool.ProviderID == antigravityRuntime.Tool {
			presence[antigravityRuntime.ID] = tool.Detected && !slices.Contains(tool.UndetectedScopes(), antigravityRuntime.ID)
		}
	}
	selected := map[string]Selection{}
	selections, selectionErr := Selections(p)
	for _, x := range selections {
		selected[x.Provider] = x
	}
	old := map[string]codexbarEntry{}
	native := loadNative(p.Cache)
	if native != nil {
		for _, e := range native.Providers {
			old[e.Provider] = e
		}
	}
	rows := []ReaderDiagnostic{}
	for id, n := range sharedReaders {
		x := selected[id]
		g, _ := p.ReaderAccessGrant(id)
		_, managed := readerAllowed(p, id)
		managed = n.Managed != nil && managed
		admitted := managed || (selectionErr == nil && x.Backend == BackendNative && x.Blocked == "" && legacyNativeReader(p, id))
		class := consent.Credential
		if id == "copilot" || id == "kiro" {
			class = consent.Runtime
		}
		if n.KeyEnv != "" && !managed {
			class = consent.ExplicitKey
		}
		_, policyPending := PolicyPending(id)
		if policyPending {
			admitted = false
		}
		row := ReaderDiagnostic{Provider: id, Detected: yesNo(presence[id]), Consent: diagnosticConsent(policy, id, class), Admitted: yesNo(admitted), Last: "unknown", State: "unavailable:not_admitted", Beta: n.Managed != nil || id == "copilot" || id == "antigravity" || (id == "zai" && g.ConfigSource != nil), RuntimeKind: readerRuntimeKind(id)}
		if id == deepseekVendor && pending {
			row.Detected = ManualKeyMigrationNeeded
		}
		if id == "opencodego" {
			row.Routes = OpenCodeGoRouteDiagnostics(p)
		}
		var zaiSource string
		if id == "zai" {
			row.ZCodeLogin = p.ZCodeLoginRoute
			row.Routes = ZCodeRouteDiagnostics(p)
			zaiSource = zaiSelectedSource(p)
		}
		// Legacy explicit connections are existing consent, even without a new record.
		if _, decided := policy.Tools[id]; !decided && (admitted || (x.Origin == "connections.json" && x.Backend == BackendNative)) {
			row.Consent = "granted"
		}
		if login, _ := consent.Definition(consent.ScopeClaudeAccountUsageSavedLogin); id == login.Tool {
			row.Consent = scopeConsent(policy, login.ID)
		}
		if id == antigravityRuntime.Tool {
			row.Detected = yesNo(presence[antigravityRuntime.ID])
			row.Consent = scopeConsent(policy, antigravityRuntime.ID)
		}
		switch {
		case policyPending:
			row.State = "unavailable:policy_pending"
		case !admitted:
			row.State = diagnosticBlocked(x.Blocked)
			if x.Blocked == savedKeyRefusedCode {
				row.State = "unavailable:reader_error:" + savedKeyRefusedCode
			}
			if row.Consent == "denied" {
				row.State = "unavailable:denied"
			}
			if id == "opencodego" {
				row.State = openCodeGoDiagnosticBlocked(p, x.Blocked, row.Routes)
			} else if x.Backend == BackendNative && x.Blocked == "reader-consent-or-privacy" && p.manualKeyNeedsDecision(admissionFor(p), id) {
				row.State = "unavailable:consent_required"
			}
			if selectionErr != nil {
				row.State = "unavailable:config_unavailable"
			}
			if id == "zai" && p.ZCodeNoProviderFile && row.Consent != "denied" {
				row.State = "unavailable:no_provider_file"
			}
			if id == "zai" && p.ZCodeLoginConsent && row.Consent != "denied" {
				row.State = "unavailable:consent_required" // D369: ZCode's sign-in needs its own consent
			}
			if id == "zai" && p.ZCodeLoginDenied {
				row.State = "unavailable:denied" // the saved-login scope was refused
			}
		case managed:
			s, err := loadReaderState(p.Cache, id)
			if err != nil {
				row.State = "unavailable:cache_unavailable"
				break
			}
			row.State = "unavailable:not_read"
			var last time.Time
			retained := false
			failure := ""
			for _, e := range s.Entries {
				state := nativeDiagnosticState(e.Status, e.ErrorCode)
				if state != "ok" {
					failure = state
				}
				if e.Account != nil && captureAllowed(p, id, e.Admission, false) {
					row.Windows += diagnosticWindows(e.Account.Windows, e.Account.ObservedAt, now)
					if e.Account.ObservedAt.After(last) {
						last = e.Account.ObservedAt
						retained = managedReadingRetained(e)
					}
				}
			}
			if len(s.Entries) > 0 {
				row.State = "ok"
			}
			if retained || last.IsZero() || now.Sub(last) > staleAfter || last.After(now) {
				if len(s.Entries) > 0 {
					row.State = "stale"
				}
			}
			if failure != "" {
				row.State = failure
			}
			row.Last = diagnosticAge(last, now)
		default:
			e, exists := old[id]
			if exists && id == "zai" && (zaiSource == zaiPastedKey || zaiSource == zaiDetectedKey) {
				e, exists = native.nativeJoin(p, x, e, exists, now)
				if native != nil && exists && e.Status != "" {
					row.Refresh = native.ZaiRefresh
				}
			}
			row.State = "unavailable:not_read"
			if exists {
				row.State = nativeDiagnosticState(e.Status, e.ErrorCode)
				row.KiroExit = e.kiroExit(id)
				row.Last = diagnosticAge(e.ObservedAt, now)
				row.Windows = diagnosticWindows(e.Windows, e.ObservedAt, now)
				if row.State == "ok" && (e.ObservedAt.IsZero() || !now.Before(e.ObservedAt.Add(nativeKeep)) || e.ObservedAt.After(now)) {
					row.State = "stale"
				}
			}
		}
		if admitted && !managed {
			ctx := productionReaderContext(context.Background(), p, id)
			switch {
			case id == "copilot":
				r := ReadCopilotCache(ctx, p.Cache, now)
				fillDiagnosticCache(&row, r.Availability, r.Freshness, r.ObservedAt, r.Reading, now)
				if r.ErrorCode != "" {
					row.State = nativeDiagnosticState(r.Availability, r.ErrorCode)
				}
			case id == "antigravity":
				r := ReadAntigravityCache(ctx, p.Cache, now)
				fillDiagnosticCache(&row, r.Availability, r.Freshness, r.ObservedAt, r.Reading, now)
				if r.ErrorCode != "" {
					row.State = nativeDiagnosticState(r.Availability, r.ErrorCode)
				}
			case id == "zai" && (zaiSource == zaiSavedLogin || zaiSource == zaiProviderFile):
				r := ReadZaiConfigCache(ctx, p.Cache, now)
				row.Refresh = r.refresh
				fillDiagnosticCache(&row, r.Availability, r.Freshness, r.ObservedAt, r.Reading, now)
				if r.ErrorCode != "" {
					row.State = nativeDiagnosticState(r.Availability, r.ErrorCode)
					if wait := r.NextAttemptAt.Sub(now); !r.authHeld && wait > 0 {
						row.NextRetry = fmt.Sprintf("%ds", int64(wait.Seconds()))
					}
				}
				if zs := loadZaiConfigState(p.Cache); zs.Availability == "" {
					row.State = "unavailable:not_read"
				}
			}
		}
		if id == "zai" {
			if admitted && row.State == "unavailable:not_read" {
				state, next := zaiPendingRefresh(p, zaiSource, now)
				row.State = state
				if wait := next.Sub(now); wait > 0 {
					row.NextRetry = fmt.Sprintf("%ds", int64(wait.Seconds()))
				}
			}
			row.Refresh = zaiDiagnosticRefresh(p, zaiSource, row.Refresh, row.State)
		}
		// A store file can outlive its key. Keep the last reading's age and
		// window count without claiming it is current.
		if id == toolid.OpenCodeGo && row.State == "ok" && row.Routes[1].Admitted && row.Routes[1].Presence == "unknown" {
			row.State = "stale"
		}
		rows = append(rows, row)
	}
	rows = append(rows, codexDiagnostic(p, policy, presence["codex"], now))
	home, _ := os.UserHomeDir()
	for _, id := range localusage.HistoryProviders() {
		root, a := localusage.ProductionHistoryAccess(home, id, false)
		admitted := historyDiagnosticAdmission(id, root, a)
		r := localusage.ReadHistoryCache(p.Cache, id, a, now)
		state := diagnosticState(r.Availability)
		if r.Availability == "ok" && r.Freshness != "fresh" {
			state = "stale"
		}
		undecided := id == "antigravity" && policy.Tools[id].Allowed && !policy.ScopeDecided(id, consent.Local)
		if !admitted {
			state = "unavailable:not_admitted"
			if a.Denied {
				state = "unavailable:denied"
			} else if undecided {
				// D628: the quota scope is granted, the history scope was never decided.
				state = "unavailable:scope_not_decided"
			}
		}
		grant := diagnosticConsent(policy, id, consent.Local)
		if undecided {
			grant = "none" // the tool record is the quota grant's, not a decision for this scope
		}
		if grant == "denied" {
			state = "unavailable:denied"
		}
		if grant == "none" && a.Allowed {
			grant = "granted"
		}
		rows = append(rows, ReaderDiagnostic{Provider: id + ":history", Detected: yesNo(localusage.HistoryDetected(id, root)), Consent: grant, Admitted: yesNo(admitted), State: state, Last: diagnosticAge(r.ObservedAt, now), Beta: true})
	}
	rows = append(rows, importDiagnostics(p, policy, now)...)
	a := p.ClaudeSessionAccess
	row := ReaderDiagnostic{Provider: "claude:session", Detected: yesNo(presence["claude"]), Consent: scopeConsent(policy, consent.ScopeClaudeLocalHistory), Admitted: "no", State: "unavailable:not_admitted", Last: "unknown", Beta: true}
	if a != nil && historyDiagnosticAdmission("claude", p.ClaudeSessionRoot, *a) {
		row.Admitted = "yes"
		r := localusage.ReadProjectionCache(p.Cache, "claude", *a, now)
		row.State, row.Last = diagnosticState(r.Availability), diagnosticAge(r.ObservedAt, now)
		if r.Availability == "ok" && r.Freshness != "fresh" {
			row.State = "stale"
		}
	}
	rows = append(rows, row)
	// D506 backstop: a subscription read under the same consent that the report no longer joins is a
	// diagnostic event, not "not read yet".
	// A blocked selection already has a cause. Only admitted readings can be lost.
	if selectionErr == nil {
		for i := range rows {
			x, chosen := selected[rows[i].Provider]
			e, cached := old[rows[i].Provider]
			if !chosen || !cached || x.Blocked != "" || x.Backend != BackendNative || !legacyNativeReader(p, x.Provider) {
				continue
			}
			if _, joined := native.nativeJoin(p, x, e, true, now); !joined && readingLost(p, x.Provider, e) {
				rows[i].State = readingLostState
			}
		}
	}
	for i := range rows {
		rows[i].Cause = diagnosticCause(rows[i].State)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Provider < rows[j].Provider })
	return rows
}

// historyDiagnosticAdmission applies the production reader's own admission and liveness check;
// Kimi's root is a path list that is live when any listed store is.
func historyDiagnosticAdmission(tool, root string, a localusage.HistoryAccess) bool {
	return a.Allowed && !a.Denied && a.Privacy != consent.Off && os.Getenv("MODELPLAN_HISTORY") != "off" && localusage.HistoryToolRootLive(tool, root) && (a.StillValid == nil || a.StillValid())
}

// RefreshReaderDiagnostics is an explicit foreground read. Existing provider
// gates reserve before I/O; ordinary and diagnostic legacy dispatch share the
// persistent floor and cached interval/backoff. No helper fallback is run.
func RefreshReaderDiagnostics(ctx context.Context, p Paths, now time.Time) error {
	err := refreshNative(toolcli.WithUserAsked(withDeferralNote(ctx)), InteractiveReaders(p), now, true)
	home, _ := os.UserHomeDir()
	for _, id := range localusage.HistoryProviders() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		root, a := localusage.ProductionHistoryAccess(home, id, false)
		if historyDiagnosticAdmission(id, root, a) {
			localusage.RefreshProductionHistory(ctx, home, p.Cache, id, now)
		}
	}
	return err
}

func fillDiagnosticCache(row *ReaderDiagnostic, availability, freshness string, at time.Time, a *Account, now time.Time) {
	row.State, row.Last, row.Windows = diagnosticState(availability), diagnosticAge(at, now), 0
	if availability == "ok" && freshness != "fresh" {
		row.State = "stale"
	}
	if a != nil {
		row.Windows = diagnosticWindows(a.Windows, a.ObservedAt, now)
	}
}

// The session projection normally polls faster. This explicit doctor sweep
// applies the same five-minute minimum as the account/count verification reads.
func diagnosticSessionDue(p Paths, now time.Time) bool {
	if p.ClaudeSessionAccess == nil || !readerAttemptDue(p.Cache, "claude-session", now) {
		return false
	}
	r := localusage.ReadProjectionCache(p.Cache, "claude", *p.ClaudeSessionAccess, now)
	return r.CapturedAt.IsZero() || !now.Before(r.CapturedAt.Add(5*time.Minute))
}

func codexImportRoots(codexHome string) []string {
	var roots []string
	for _, d := range speed.CodexImportDirs {
		roots = append(roots, filepath.Join(codexHome, d))
	}
	return roots
}

// importDiagnostics: the Codex and Claude Code past-usage import (G3-112). It reads only
// imported.json and presence metadata: never a log. Last is the age of the imported span's end.
func importDiagnostics(p Paths, policy consent.State, now time.Time) []ReaderDiagnostic {
	admission := admissionFor(p)
	home, _ := os.UserHomeDir()
	claudeRoot := os.Getenv("CLAUDE_CONFIG_DIR")
	if claudeRoot == "" {
		claudeRoot = filepath.Join(home, ".claude")
	}
	var out []ReaderDiagnostic
	for _, src := range []struct {
		id, source, scope string
		roots             []string
	}{
		{"claude", "claude-code", consent.ScopeClaudeLocalHistory, []string{filepath.Join(claudeRoot, "projects")}},
		{"codex", "codex", consent.ScopeCodexLocalHistory, codexImportRoots(p.CodexHome)},
	} {
		detected := false
		for _, r := range src.roots {
			detected = detected || detect.LocalRoot(r)
		}
		admitted := p.Cache != "" && admission.State().AllowsScope(src.scope, admission.Mode()) && os.Getenv("MODELPLAN_HISTORY") != "off"
		row := ReaderDiagnostic{Provider: src.id + ":history", Detected: yesNo(detected), Consent: diagnosticConsent(policy, src.id, consent.Local), Admitted: yesNo(admitted), State: "unavailable:not_admitted", Last: "unknown", Beta: true}
		if row.Consent == "none" && admitted {
			row.Consent = "granted"
		}
		if src.scope == consent.ScopeClaudeLocalHistory {
			row.Consent = scopeConsent(policy, src.scope)
		}
		if row.Consent == "denied" {
			row.State = "unavailable:denied"
		}
		if admitted {
			row.State = "unavailable:not_read"
			if through, _, ok := speed.ImportedCoverage(p.Cache, src.source); ok {
				row.State, row.Last = "ok", diagnosticAge(through, now)
			}
		}
		out = append(out, row)
	}
	return out
}

func routeDiagnostic(admission consent.Admission, route, scope string, present bool) ReaderRouteDiagnostic {
	state, mode := admission.State(), admission.Mode()
	fact := ReaderRouteDiagnostic{Route: route, Scope: scope, Consent: "unset", Presence: "absent", Reason: "not_detected"}
	if record, ok := state.Scopes[scope]; ok {
		switch {
		case !record.Allowed || state.ScopeDenied(scope):
			fact.Consent = "denied"
		case record.ConsentTextVersion != consent.TextVersion:
			fact.Consent = "outdated"
		default:
			fact.Consent = "granted"
		}
	}
	if present {
		fact.Presence = "present"
	}
	switch {
	case mode == consent.Off:
		fact.Reason = "privacy_off"
	case admission.CleanupPending(scope):
		fact.Reason = "cleanup_pending"
	case fact.Consent == "denied":
		fact.Reason = "consent_denied"
	case fact.Consent == "outdated":
		fact.Reason = "consent_outdated"
	case !state.AllowsScope(scope, mode):
		if mode == consent.Passive && state.AllowsScope(scope, consent.Automatic) {
			fact.Reason = "privacy_passive"
		} else {
			fact.Reason = "consent_required"
		}
	case !present:
		fact.Reason = "not_detected"
	default:
		fact.Admitted, fact.Reason = true, "ready"
	}
	return fact
}

// unverified: a route whose source cannot be told apart from an absent one is neither ready nor missing.
// Reasons about permission, privacy or another selected source are known and stay.
func (fact *ReaderRouteDiagnostic) unverified() {
	if fact.Presence != "unknown" {
		return
	}
	switch fact.Reason {
	case "ready", "not_detected", "not_admitted":
		fact.Reason = "not_verified"
	}
}

// ZCodeRouteDiagnostics keeps the canonical Z.ai row while exposing the three
// independently scoped routes. Cached login failures are only considered under
// the same store and saved-login revocation watermark, and are labelled as last results.
func ZCodeRouteDiagnostics(p Paths) []ReaderRouteDiagnostic {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	home, _ := os.UserHomeDir()
	keyScope := consent.ScopeZaiAccountUsageAPIKey
	keyPresent := false
	if state.AllowsScope(keyScope, mode) {
		keyPresent = ManualKeyPresent(p.Cache, "zai")
	}
	key := routeDiagnostic(admission, "pasted-key", keyScope, keyPresent)
	if !state.AllowsScope(keyScope, mode) && zaiManualKeyMayBePresent(p.Cache) {
		key.Presence = "unknown"
	}
	if state.AllowsScope(keyScope, mode) && !keyPresent &&
		manualKeyFileUnclassified(p.Cache) && zaiManualKeyMayBePresent(p.Cache) {
		key.Presence = "unknown"
	}
	if p.manualKeyNeedsDecision(admission, zaiVendor) {
		// The engine holds the reading back for this key, although its scope is on by default.
		key.Admitted, key.Reason = false, "consent_required"
	}
	key.unverified()
	if key.Admitted {
		switch {
		case nativeOff():
			key.Admitted, key.Reason = false, "native_off"
		case !pastedGLMKeyRoute(p):
			key.Admitted, key.Reason = false, "not_selected"
		}
	}
	loginScope := consent.ScopeZaiAccountUsageSavedLogin
	login := routeDiagnostic(admission, "saved-login", loginScope, detect.ZCodeLoginPresent(home))
	if login.Admitted {
		switch {
		case nativeOff():
			login.Admitted, login.Reason = false, "native_off"
		case !detect.LocalRoot(ZCodeLoginDir(home)):
			login.Admitted, login.Reason = false, "file_unreadable"
		case state.ScopeKeychainStatus(loginScope, mode) != "allowed":
			login.Admitted, login.Reason = false, "keychain_required"
		case !zcodeLoginRoute(p, "zai"):
			login.Admitted, login.Reason = false, "not_selected"
		}
		if login.Reason == "ready" || login.Reason == "not_selected" {
			cached := loadZaiConfigState(p.Cache)
			prefix := state.StoreEpoch + ":" + strconv.FormatUint(state.Revoked[loginScope], 10) + ":zcode-login:"
			if cached.AttemptRoute == zaiSavedLogin && strings.HasPrefix(cached.AttemptGeneration, prefix) && cached.Availability == "expired_login" {
				login.Reason = "last_login_expired"
			}
		}
	}
	ledgerPresent := false
	if home != "" {
		info, err := os.Lstat(speed.ZCodeDB(home))
		ledgerPresent = err == nil && info.Mode().IsRegular()
	}
	history := routeDiagnostic(admission, "history", consent.ScopeZaiLocalHistory, ledgerPresent)
	if history.Admitted && os.Getenv("MODELPLAN_HISTORY") == "off" {
		history.Admitted, history.Reason = false, "history_off"
	}
	return []ReaderRouteDiagnostic{key, login, history}
}

// OpenCodeGoRouteDiagnostics projects the existing source priority and scoped
// permission results. The store probe is the existing presence-only detector;
// no credential values are read from OpenCode here.
func OpenCodeGoRouteDiagnostics(p Paths) []ReaderRouteDiagnostic {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	keyScope, storeScope := consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	keyEnv := openCodeGoKeyEnv(p)
	var saved string
	var unusable bool
	var keyPresent, storePresent bool
	if e := hiddenOpenCodeGoProjection(p); e != nil {
		storePresent = e.Admission != nil && e.Admission.Scope == storeScope
		keyPresent = !storePresent
	} else {
		saved = ManualKeyPresence(p.Cache, "opencodego")
		unusable = knownUnusableKey(p.Cache, toolid.OpenCodeGo)
		keyPresent = saved != ""
		if unusable {
			keyPresent = false
		} else if openCodeGoKeyScopeAllowed(state, mode) {
			keyPresent = keyPresent || os.Getenv(keyEnv) != ""
		} else if keyEnv == opencodegoReader.KeyEnv {
			keyPresent = keyPresent || detect.Local().OpenCodeKeySet
		}
		storePresent = p.openCodeGoStorePresent()
	}
	selected := false
	metadata := p
	metadata.diagnosticsOnly = true // the selection may look into an older key file; this projection never does
	if selections, err := Selections(metadata); err == nil {
		for _, selection := range selections {
			if selection.Provider == "opencodego" && selection.Backend == BackendNative {
				selected = selected || selection.Blocked == ""
			}
		}
	}
	key := routeDiagnostic(admission, "api-key", keyScope, keyPresent)
	// A possible saved key is enough to offer consent. After a grant, the
	// legacy counters alone cannot establish that the key is still present.
	if saved == ManualKeyMigrationNeeded && key.Admitted {
		key.Presence, key.Admitted, key.Reason = "unknown", false, "not_admitted"
	} else if unusable || !keyPresent && (!openCodeGoKeyScopeAllowed(state, mode) ||
		manualKeyFileUnclassified(p.Cache) && !openCodeGoKeyConfirmedAbsent(p.Cache)) {
		key.Presence = "unknown"
	}
	store := routeDiagnostic(admission, "stored-key", storeScope, storePresent)
	if p.diagnosticsOnly && storePresent && hiddenOpenCodeGoProjection(p) == nil {
		store.Presence = "unknown"
	}
	if mode == consent.Passive && store.Consent != "denied" {
		store.Admitted, store.Reason = false, "privacy_passive"
	}
	var source string
	if !unusable {
		source = openCodeGoSource(p, keyEnv)
	}
	for _, fact := range []*ReaderRouteDiagnostic{&key, &store} {
		switch {
		case nativeOff():
			fact.Admitted, fact.Reason = false, "native_off"
		case mode == consent.Off:
			fact.Admitted, fact.Reason = false, "privacy_off"
		case selected && fact.Route == "stored-key" && storePresent && source == openCodeGoFromStore,
			selected && fact.Route == "api-key" && fact.Presence == "present" && (source == openCodeGoFromManual || source == openCodeGoFromEnv):
			fact.Admitted, fact.Reason = true, "ready"
		case fact.Admitted:
			fact.Admitted, fact.Reason = false, "not_selected"
			if source == "" && fact.Presence == "unknown" {
				fact.Reason = "not_verified" // no other source is selected either
			}
		}
		fact.unverified()
	}
	// OpenCode history has its own permission. A database's metadata says only
	// whether a potential local history source exists, never whether it has usage.
	home, _ := os.UserHomeDir()
	present := false
	if home != "" && state.AllowsScope(consent.ScopeOpenCodeGoLocalHistory, mode) {
		info, err := os.Lstat(speed.OpenCodeDB(home))
		present = err == nil && info.Mode().IsRegular()
	}
	history := routeDiagnostic(admission, "history", consent.ScopeOpenCodeGoLocalHistory, present)
	if !state.AllowsScope(consent.ScopeOpenCodeGoLocalHistory, mode) {
		history.Presence = "unknown"
	}
	if history.Admitted && os.Getenv("MODELPLAN_HISTORY") == "off" {
		history.Admitted, history.Reason = false, "history_off"
	}
	return []ReaderRouteDiagnostic{key, store, history}
}

func openCodeGoDiagnosticBlocked(p Paths, blocked string, routes []ReaderRouteDiagnostic) string {
	// Selections can overwrite native-off with the generic consent veto. The
	// actual native switch still wins, without changing admission or priority.
	if nativeOff() {
		return "unavailable:native_off"
	}
	if admissionFor(p).Mode() == consent.Off {
		return "unavailable:privacy_off"
	}
	if blocked == "no-key" && routes[0].Reason == "not_verified" {
		return "unavailable:not_read" // the saved key was not looked at, so it cannot be called missing
	}
	if blocked != "reader-consent-or-privacy" && blocked != "no-key" && blocked != "" {
		return diagnosticBlocked(blocked)
	}
	for _, route := range routes[:2] {
		if route.Presence == "present" && route.Reason == "consent_required" {
			return "unavailable:consent_required"
		}
		if route.Presence == "present" && route.Reason == "privacy_passive" {
			return "unavailable:privacy_passive"
		}
	}
	if blocked == "reader-consent-or-privacy" || blocked == "" {
		for _, route := range routes[:2] {
			if route.Reason == "consent_outdated" {
				return "unavailable:consent_outdated"
			}
		}
		if routes[0].Reason == "consent_denied" && routes[1].Reason == "consent_denied" {
			return "unavailable:consent_denied"
		}
		return "unavailable:consent_required"
	}
	return diagnosticBlocked(blocked)
}
