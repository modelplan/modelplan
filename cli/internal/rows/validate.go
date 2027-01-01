// SPDX-License-Identifier: MIT
package rows

import (
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Validate checks wire fields against their own provenance/vocabulary, not a
// general charset scan. Existing random refs were verified by the cache adapter;
// the pure projector can check membership in those supplied references only.
func Validate(in Input, out Projection) error {
	fail := func(field string) error { return fmt.Errorf("invalid rows field: %s", field) }
	if out.RowsVersion != Version || out.ConsentGeneration != in.ConsentGeneration {
		return fail("version/generation")
	}
	tools := map[string]bool{}
	declared := map[string]bool{}
	refs := map[string]bool{}
	for _, c := range in.Catalogue {
		id := CanonicalTool(c.ToolID)
		if toolPattern.MatchString(id) {
			tools[id] = true
		}
	}
	for _, c := range in.Consents {
		id := CanonicalTool(c.ToolID)
		if toolPattern.MatchString(id) {
			tools[id] = true
		}
	}
	for _, p := range in.DeclaredPlanIDs {
		declared[p] = true
	}
	for _, a := range in.Accounts {
		if a.DeclaredPlanID != "" {
			declared[a.DeclaredPlanID] = true
		}
		if a.SubscriptionRef != nil && refPattern.MatchString(*a.SubscriptionRef) {
			refs[*a.SubscriptionRef] = true
		}
	}
	for _, p := range in.Profiles {
		if p.AccountLocator != nil && refPattern.MatchString(*p.AccountLocator) {
			refs[*p.AccountLocator] = true
		}
	}
	for _, e := range in.Established {
		for _, ref := range e.SubscriptionRefs {
			if refPattern.MatchString(ref) {
				refs[ref] = true
			}
		}
	}
	seen := map[string]bool{}
	for _, row := range out.Rows {
		if seen[row.ID] {
			return fail("duplicate row id")
		}
		seen[row.ID] = true
		var declaredPlan string
		switch row.Kind {
		case KindTool:
			if !tools[row.ID] {
				return fail("tool id provenance")
			}
			name, vendor, _ := rowTitle(row.ID)
			if row.Name != name || !reflect.DeepEqual(row.VendorKey, vendor) {
				return fail("compiled title/vendor")
			}
		case KindDeclared:
			plan, ok := declaredKey(row.ID)
			if !ok || !declared[plan] {
				return fail("declared id provenance")
			}
			declaredPlan = plan
			if row.Name != *declaredPlanValue(plan, in.DeclaredPlanNames[plan]).Name || row.VendorKey != nil || row.Consent != ConsentNotRequired {
				return fail("declared name/consent")
			}
		default:
			return fail("row kind")
		}
		if row.Order < 0 {
			return fail("order")
		}
		surfaces := map[Surface]bool{}
		for _, surface := range row.Surfaces {
			if surface != SurfaceDock && surface != SurfaceMenu && surface != SurfaceSettings || surfaces[surface] {
				return fail("surfaces")
			}
			surfaces[surface] = true
		}
		switch row.Consent {
		case ConsentAllowed, ConsentImplicit, ConsentDenied, ConsentUnset, ConsentNotRequired, ConsentRetired:
		default:
			return fail("consent")
		}
		if row.Consent == ConsentDenied || row.Consent == ConsentUnset || row.Reason.Code == CodeCleanupPending {
			if len(row.Accounts) > 0 {
				return fail("unpermitted values")
			}
		}
		exit := kiroExitFor(row.ID, in.Sources, row.Reason.Code, row.Reason.LastCause)
		if err := validateOutcome(row.ID, exit, usesAPIKey(row.ID, in.Sources), &row.Name, row.State, row.Reason, row.NextStep, in.Now); err != nil {
			return err
		}
		var expiry *time.Time
		for _, a := range row.Accounts {
			if err := validateAccount(in, row.ID, a, declaredPlan, refs); err != nil {
				return err
			}
			timeline, _ := quotaTimelineHeld(row, a, in.Now, nil)
			if !reflect.DeepEqual(a.QuotaDisplay, timeline) {
				return fail("account quota display")
			}
			if !reflect.DeepEqual(a.QuotaConclusionPreview, quotaPreview(a, timeline[0], in.Now)) {
				return fail(deliveredText(catalogue.Message{Key: "rows.accountQuotaConclusionPreview"}).EN)
			}
			if a.ValueState == ValueStateCurrent {
				expiry = earlier(expiry, a.FreshUntil)
			}
			for _, w := range a.Windows {
				if w.Current {
					expiry = earlier(expiry, w.ValidUntil)
				}
			}
		}
		if !reflect.DeepEqual(expiry, row.ExpiresAt) {
			return fail("row expiry")
		}
		if row.ExpiresAt == nil {
			if row.StateAfterExpiry != nil {
				return fail("latch without deadline")
			}
		} else {
			if row.StateAfterExpiry == nil || row.StateAfterExpiry.State == StateFresh {
				return fail("missing/conservative latch")
			}
			if err := validateOutcome(row.ID, nil, usesAPIKey(row.ID, in.Sources), nil, row.StateAfterExpiry.State, row.StateAfterExpiry.Reason, row.StateAfterExpiry.NextStep, in.Now); err != nil {
				return err
			}
		}
	}
	if err := validateDockSummary(out); err == errNotDockSummary {
		if err := validateSummaryTable(out); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if in.ConsentChanged {
		for _, row := range out.Rows {
			if row.Kind != KindDeclared {
				return fail("fail-closed tool row")
			}
		}
	}
	if in.ReadersOff {
		for _, row := range out.Rows {
			if row.Kind != KindDeclared {
				return fail("readers-off tool row")
			}
		}
	}
	return nil
}

// name: the row's name, whose not-signed-in sentence names the tool (G3-38); nil for the expiry
// latch, which keeps the generic action text.
func validateOutcome(tool string, exit *KiroExit, apiKey bool, name *Name, state State, reason Reason, step *NextStep, now time.Time) error {
	expected, ok := outcomes[reason.Code]
	if reason.Code == CodeNeverRead && reason.LastCause != "" {
		if _, known := outcomes[reason.LastCause]; !known || reason.LastCause == CodeNeverRead || reason.LastCause == CodeOK {
			return fmt.Errorf("invalid rows field: last cause")
		}
	}
	message := attemptReason(tool, expected, reason.LastCause, exit, apiKey)
	if !ok || expected.State != state || message != reason {
		return fmt.Errorf("invalid rows field: state/reason message table")
	}
	if step == nil {
		if state != StateFresh {
			return fmt.Errorf("invalid rows field: missing next step")
		}
		return nil
	}
	if step.Action != stepAction(tool, expected) {
		return fmt.Errorf("invalid rows field: action")
	}
	text := causeStep(tool, reason.Code, apiKey)
	if reason.Code == CodeNotSignedIn && name != nil {
		text = NotSignedInText(name.EN, name.ZH)
	}
	if exit != nil {
		text = exit.nextStep()
	}
	if step.Text != text {
		return fmt.Errorf("invalid rows field: action message table")
	}
	if !reflect.DeepEqual(step.Hint, toolHint(tool, reason.Code)) {
		return fmt.Errorf("invalid rows field: tool hint table")
	}
	if step.DisabledReason != nil {
		if step.Action != ActionRefresh {
			return fmt.Errorf("invalid rows field: disabled non-refresh")
		}
		switch *step.DisabledReason {
		case DisabledReasonCooldown, DisabledReasonReadOnly, DisabledReasonOffline:
		default:
			return fmt.Errorf("invalid rows field: disabled reason")
		}
	}
	if step.AvailableAt != nil && (!validTime(step.AvailableAt) || !step.AvailableAt.After(now)) {
		return fmt.Errorf("invalid rows field: action clock")
	}
	return nil
}

func validateAccount(in Input, tool string, a Account, declared string, refs map[string]bool) error {
	fail := func(field string) error { return fmt.Errorf("invalid rows account field: %s", field) }
	seenActivity := map[string]bool{}
	for _, v := range a.Activity {
		if a.SubscriptionRef == nil || v.SubscriptionRef != *a.SubscriptionRef || !v.BindingVerified || !refPattern.MatchString(v.SessionRef) || seenActivity[v.SessionRef] || !v.validWindow(tool, in.Now) {
			return fail("activity")
		}
		matched := false
		for _, raw := range in.Activities {
			if CanonicalTool(raw.ToolID) == tool && raw.accountActivity().matches(v) {
				matched = true
				break
			}
		}
		if !matched {
			return fail("activity provenance")
		}
		seenActivity[v.SessionRef] = true
	}
	if safeSourceDetail(a.SourceDetail) != a.SourceDetail {
		return fail("account source detail")
	}
	if c := a.Credits; c != nil {
		for _, at := range []*time.Time{c.ObservedAt, c.DisplayUntil} {
			if at != nil && !validTime(at) {
				return fail("credits time")
			}
		}
		if c.DisplayUntil != nil && (c.ObservedAt == nil || c.DisplayUntil.Before(*c.ObservedAt) || !in.Now.Before(*c.DisplayUntil)) {
			return fail("credits display deadline")
		}
	}
	if a.NextChangeAt != nil && (!validTime(a.NextChangeAt) || !a.NextChangeAt.After(in.Now)) {
		return fail("account next change")
	}
	if a.Route == "" || safeRoute(a.Route) != a.Route {
		return fail("account route")
	}
	if declared != "" && a.Route != RouteManual {
		return fail("declared route")
	}
	for _, ref := range []*string{a.SubscriptionRef, a.AccountLocator} {
		if ref != nil && (in.IdentityOff || !refPattern.MatchString(*ref) || !refs[*ref]) {
			return fail("existing reference")
		}
	}
	if declared != "" {
		if !reflect.DeepEqual(a.Plan, declaredPlanValue(declared, in.DeclaredPlanNames[declared])) {
			return fail("declared plan")
		}
	} else if a.Plan.ID == "unknown" {
		if a.Plan.Name != nil && *a.Plan.Name != unknownPlanName {
			return fail("unknown plan name")
		}
	} else {
		raw := a.Plan.ID
		if strings.HasPrefix(raw, "cursor-") {
			raw = "cursor " + strings.TrimPrefix(raw, "cursor-")
		} else if tool == "kiro" && strings.HasPrefix(raw, "kiro-") {
			raw = "kiro " + strings.TrimPrefix(raw, "kiro-")
		}
		expected := planValue(tool, raw, "")
		if expected.ID == "unknown" || !reflect.DeepEqual(a.Plan, expected) {
			return fail("plan allow-list")
		}
	}
	if !validResetCards(in, a.ResetCards, a.SubscriptionRef) {
		return fail("reset cards")
	}
	if a.Credits != nil {
		if finite(a.Credits.Balance, 0, 1e15) == nil {
			return fail("credits balance")
		}
		switch a.Credits.Unit {
		case "money", "credits", "other":
		default:
			return fail("credits unit")
		}
		if a.Credits.Currency != "" && (a.Credits.Unit != "money" || !isoCurrency(a.Credits.Currency)) {
			return fail("credits currency")
		}
	}
	if a.ObservedAt != nil && (!validTime(a.ObservedAt) || a.ObservedAt.After(in.Now)) {
		return fail("observation clock")
	}
	if a.FreshUntil != nil && !validTime(a.FreshUntil) {
		return fail("freshness clock")
	}
	if a.LastFailure != nil {
		if _, ok := outcomes[a.LastFailure.Code]; !ok || !validTime(&a.LastFailure.At) || a.LastFailure.At.After(in.Now) {
			return fail("failure code/time")
		}
		said := failureFor(tool, a.LastFailure.Code, kiroExitFor(tool, in.Sources, a.LastFailure.Code, ""), usesAPIKey(tool, in.Sources))
		said.At = a.LastFailure.At
		if !reflect.DeepEqual(said, *a.LastFailure) {
			return fail("failure words")
		}
	}
	switch a.ValueState {
	case ValueStateCurrent:
		if a.ObservedAt == nil || a.FreshUntil == nil || !a.FreshUntil.After(in.Now) || a.LastFailure != nil {
			return fail("current evidence")
		}
	case ValueStateRetained:
	case ValueStateNone:
		if len(a.Windows) > 0 || a.Credits != nil {
			return fail("none contains numbers")
		}
	default:
		return fail("valueState")
	}
	seen := map[string]bool{}
	for _, w := range a.Windows {
		if w.ModelScope != nil {
			scope, ok := modelScope(w.ModelScope.Models)
			if !ok || !reflect.DeepEqual(scope, w.ModelScope) {
				return fail("model scope")
			}
			found := false
			for _, account := range in.Accounts {
				for _, raw := range account.Windows {
					candidate, valid := modelScope(raw.ModelIDs)
					if valid && reflect.DeepEqual(candidate, w.ModelScope) {
						found = true
					}
				}
			}
			if !found {
				return fail("model scope provenance")
			}
		}
		if !limitKeys[w.LimitKey] || !poolKeys[w.PoolKey] {
			return fail("window key allow-lists")
		}
		switch w.Role {
		case RoleSession, RoleDaily, RoleWeekly, RoleMonthly, RoleOther:
		default:
			return fail("window role")
		}
		if !compiledLabel(in, w, w.Label) {
			// A number that keeps two names apart (#2988): the name under it is compiled, and another window shares it.
			base, ok := unnumbered(w.Label)
			if !ok || !compiledLabel(in, w, base) || !slices.ContainsFunc(a.Windows, func(other Window) bool {
				plain, numbered := unnumbered(other.Label)
				return other.ID != w.ID && (other.Label == base || numbered && plain == base)
			}) {
				return fail("window label")
			}
		}
		duration := "unknown"
		if w.DurationSeconds != nil {
			if *w.DurationSeconds <= 0 || *w.DurationSeconds > 366*86400 {
				return fail("duration")
			}
			duration = strconv.FormatInt(*w.DurationSeconds, 10)
		}
		base := string(w.Role) + ":" + duration + ":" + w.LimitKey + ":" + w.PoolKey
		if w.ID != base {
			suffix := strings.TrimPrefix(w.ID, base+":")
			ordinal, err := strconv.Atoi(suffix)
			if err != nil || ordinal < 1 || suffix != strconv.Itoa(ordinal) {
				return fail("window id")
			}
		}
		if seen[w.ID] {
			return fail("duplicate window id")
		}
		seen[w.ID] = true
		switch w.ResetMode {
		case ResetModeFixed, ResetModeRolling, ResetModeUnknown:
		default:
			return fail("reset mode")
		}
		if w.ExpiresAt != nil && (w.ResetsAt != nil || w.ResetMode != ResetModeUnknown || PlanWide(w)) {
			return fail("one-time window")
		}
		if w.RemainingPercent != nil && finite(w.RemainingPercent, 0, 100) == nil {
			return fail("percentage")
		}
		if w.MCPRemaining != nil && (w.LimitKey != "mcp" || w.RemainingPercent == nil || *w.MCPRemaining < 0) {
			return fail("MCP remaining")
		}
		if w.UsedCredits != nil && (w.Role != RoleMonthly || w.LimitKey != "credits" || w.RemainingPercent != nil || finite(w.UsedCredits, 0, 1e9) == nil) {
			return fail("monthly credits used")
		}
		for _, at := range []*time.Time{w.ResetsAt, w.ExpiresAt, w.ObservedAt, w.ValidUntil, w.DisplayUntil, w.NextChangeAt} {
			if at != nil && !validTime(at) {
				return fail("window time")
			}
		}
		if w.ObservedAt != nil && w.ObservedAt.After(in.Now) {
			return fail("future window observation")
		}
		until := windowValidUntil(a, w)
		if !reflect.DeepEqual(until, w.ValidUntil) {
			return fail("window validity")
		}
		current := a.ValueState == ValueStateCurrent && w.hasValue() && w.ValidUntil != nil && in.Now.Before(*w.ValidUntil)
		if w.Current != current {
			return fail("window current")
		}
		// Q1: the display deadline names its own clock, and a value past it is never shown.
		switch w.DisplayEnds {
		case "":
			if w.DisplayUntil != nil {
				return fail("window display end")
			}
		case DisplayEndReset:
			if w.DisplayUntil == nil || w.ResetsAt == nil || !w.ResetsAt.Equal(*w.DisplayUntil) {
				return fail("window display end")
			}
		case DisplayEndRetention:
			if w.DisplayUntil == nil || w.ResetsAt != nil && !w.ResetsAt.After(*w.DisplayUntil) {
				return fail("window display end")
			}
		default:
			return fail("window display end")
		}
		if w.DisplayUntil != nil && !in.Now.Before(*w.DisplayUntil) && w.hasValue() {
			return fail("window shown past its display deadline")
		}
		if !reflect.DeepEqual(w.NextChangeAt, windowNextChange(w, in.Now)) {
			return fail("window next change")
		}
	}
	return nil
}

func validActivityPhase(v ActivityPhase) bool {
	switch v {
	case ActivityPhaseModel, ActivityPhaseTool, ActivityPhaseFinished, ActivityPhaseFallback:
		return true
	}
	return false
}

func (v ActivityInput) accountActivity() AccountActivity {
	return AccountActivity{v.SessionRef, v.SubscriptionRef, v.BindingVerified, v.Phase, v.RecordAt, v.ExpiresAt, v.SubagentAt}
}

func (a AccountActivity) matches(b AccountActivity) bool {
	return a.BindingVerified && a.SubscriptionRef == b.SubscriptionRef && a.SessionRef == b.SessionRef &&
		a.Phase == b.Phase && a.RecordAt.Equal(b.RecordAt) && a.ExpiresAt.Equal(b.ExpiresAt) &&
		(a.SubagentAt == nil && b.SubagentAt == nil || a.SubagentAt != nil && b.SubagentAt != nil && a.SubagentAt.Equal(*b.SubagentAt))
}

func (a AccountActivity) validWindow(tool string, now time.Time) bool {
	return (a.SubagentAt == nil || tool == toolid.Claude) && a.validActivityWindow(now)
}

func (a AccountActivity) validActivityWindow(now time.Time) bool {
	phase, at, until := a.Phase, a.RecordAt, a.ExpiresAt
	if !validActivityPhase(phase) || at.IsZero() || at.After(now) || !now.Before(until) {
		return false
	}
	if child := a.SubagentAt; child != nil {
		return (phase == ActivityPhaseModel || phase == ActivityPhaseTool) &&
			child.After(at) && !child.After(now) && until.Equal(child.Add(10*time.Minute))
	}
	grace := 90 * time.Second
	switch phase {
	case ActivityPhaseTool, ActivityPhaseFinished:
		grace = 5 * time.Minute
	case ActivityPhaseFallback:
		grace = 30 * time.Second
	}
	return until.Equal(at.Add(grace))
}

// WorkingAt uses the Dock's two-second hold across adjacent turns. The
// timestamp still describes the original log record and is never extended.
func (a AccountActivity) WorkingAt(now time.Time) bool {
	return a.validActivityWindow(now) &&
		(a.Phase != ActivityPhaseFinished || now.Before(a.RecordAt.Add(2*time.Second)))
}

func validTime(value *time.Time) bool {
	return value != nil && !value.IsZero() && value.Year() > 1 && value.Year() <= 9999
}

// ValidateCapture additionally prevents a deterministic capture from silently
// blessing unknown input as a deliberate generic failure. Runtime lookup still
// degrades unknown values to other; only reader_errors' canonical errorCode
// "other" (canceled/untyped) is an intentional generic input.
func ValidateCapture(in Input, out Projection) error {
	if err := Validate(in, out); err != nil {
		return err
	}
	for _, row := range out.Rows {
		generic := row.Reason.Code == CodeOther
		for _, a := range row.Accounts {
			generic = generic || a.LastFailure != nil && a.LastFailure.Code == CodeOther
		}
		if !generic {
			continue
		}
		intentional := false
		for _, p := range in.Profiles {
			if CanonicalTool(p.ToolID) != row.ID || p.LatestAttempt != AttemptResultFailed || p.LastFailure == nil {
				continue
			}
			if IntentionalOther(SignalError, p.LastFailure.Code) {
				intentional = true
				continue
			}
			code := profileFailure(p)
			if code == CodeOther {
				return fmt.Errorf("capture contains unknown profile failure for %s", row.ID)
			}
		}
		for _, s := range in.Sources {
			if CanonicalTool(s.ToolID) != row.ID {
				continue
			}
			if IntentionalOther(SignalError, s.ErrorCode) {
				intentional = true
				continue
			}
			outcome, known := sourceOutcome(s)
			if outcome.Code == CodeOther && !known {
				_, registered := signalCodes[signalKey{SignalStatus, s.Status}]
				if s.ErrorCode != "" || !registered {
					return fmt.Errorf("capture contains unknown source failure for %s", row.ID)
				}
			}
		}
		if !intentional {
			return fmt.Errorf("capture contains non-intentional other for %s", row.ID)
		}
	}
	return nil
}

var errNotDockSummary = errors.New("not a dock summary")

// validateDockSummary checks the two summaries that name tools (G3-38): "Reading ..." for allowed
// tools waiting for their first read, and the user action for allowed tools that need one. It
// returns errNotDockSummary for every other summary.
func validateDockSummary(out Projection) error {
	s := out.RowsSummary
	switch {
	case s.State == SummaryStatePending && s.Reason.Code == CodeNotReadYet:
		names := summaryReadingNames(out.Rows)
		if len(names) == 0 || !reflect.DeepEqual(s, readingSummary(names)) {
			return fmt.Errorf("invalid rows field: reading summary")
		}
		return nil
	case s.State == SummaryStateEmpty && s.Reason.Code != CodeNoDockRows:
		step, names := summaryActionNeeded(out.Rows)
		if step == nil || !reflect.DeepEqual(s, actionSummary(out.Rows, step, names)) {
			return fmt.Errorf("invalid rows field: action summary")
		}
		return nil
	}
	return errNotDockSummary
}

func validateSummaryTable(out Projection) error {
	fail := func(what string) error { return fmt.Errorf("invalid rows field: %s", what) }
	summaries := map[SummaryState]Code{SummaryStateOK: CodeOK, SummaryStateReadersOff: CodeReadersOff, SummaryStateNoConsent: CodeNoConsent, SummaryStateEmpty: CodeNoDockRows, SummaryStatePending: CodeConsentChanged}
	code, ok := summaries[out.RowsSummary.State]
	if !ok || code != out.RowsSummary.Reason.Code || out.RowsSummary.Text != out.RowsSummary.Reason.Text {
		return fail("summary state/reason")
	}
	if out.RowsSummary.Text != summaryTexts[code] {
		return fail("summary message table")
	}
	var next *NextStep
	if out.RowsSummary.State != SummaryStateOK && out.RowsSummary.State != SummaryStatePending {
		next = &NextStep{Action: ActionOpenSettingsConsent, Text: actionTexts[ActionOpenSettingsConsent]}
	}
	if !reflect.DeepEqual(next, out.RowsSummary.NextStep) {
		return fail("summary next step")
	}
	return nil
}

// compiledLabel reports whether this window may carry this label: the compiled one for its role and limit, or a safe
// name one of the input windows carried.
func compiledLabel(in Input, w Window, label Text) bool {
	if w.Role == RoleMonthly && w.LimitKey == "credits" && w.RemainingPercent == nil && label == monthlyCreditsLabel {
		return true
	}
	if windowLabel(w.Role, w.DurationSeconds, w.LimitKey, w.ModelScope, "") == label {
		return true
	}
	for _, account := range in.Accounts {
		for _, raw := range account.Windows {
			// A named unknown scope: the label must be the safe form of a name some input window carried.
			if w.ModelScope != nil {
				if candidate, ok := modelScope(raw.ModelIDs); ok && reflect.DeepEqual(candidate, w.ModelScope) && windowLabel(w.Role, w.DurationSeconds, w.LimitKey, w.ModelScope, SafeScopeName(raw.ScopeName)) == label {
					return true
				}
				continue
			}
			// A shared pool named by the one family its model list holds: an input window of that pool carried the name.
			if limitKey(raw.Limit) == w.LimitKey && windowLabel(w.Role, w.DurationSeconds, w.LimitKey, nil, SafeScopeName(raw.ScopeName)) == label {
				return true
			}
		}
		// G8: an unreviewed per-model quota carries the compiled "Other model" label, numbered within its account.
		if n := otherModelCount(measured(account.Windows)); w.ModelScope != nil && n > 0 {
			for i := 1; i <= n; i++ {
				if otherModelLabel(i, n) == label && isOtherModel(WindowInput{OtherModel: true}, w.ModelScope, w.LimitKey) {
					return true
				}
			}
		}
	}
	return false
}
