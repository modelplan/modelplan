// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"sort"
	"strings"
	"time"
)

type candidate struct {
	id, declared string
	catalogue    CatalogueEntry
	hasCatalogue bool
	consent      ConsentRecord
	profiles     []ProfileState
	accounts     []AccountInput
	sources      []SourceState
	veto         Code
	keychain     Code
	busy         bool
}

// Build projects one immutable set of facts. It performs no I/O, identity
// allocation or mutation of Input. The publishing adapter owns the retry fence.
func Build(in Input) Projection {
	// Mixed consent views are not a usable snapshot. The command fence owns
	// retries; the pure builder can still fail closed instead of exporting data.
	if !in.ConsentChanged {
		for _, record := range in.Consents {
			if record.Generation != in.ConsentGeneration {
				in.ConsentChanged = true
				break
			}
		}
	}
	out := Projection{RowsVersion: Version, ConsentGeneration: in.ConsentGeneration, Rows: []Row{}}
	tools := map[string]*candidate{}
	declared := map[string]*candidate{}
	tool := func(id string) *candidate {
		id = CanonicalTool(id)
		if !toolPattern.MatchString(id) {
			return nil
		}
		if c := tools[id]; c != nil {
			return c
		}
		c := &candidate{id: id, consent: ConsentRecord{State: ConsentUnset}}
		tools[id] = c
		return c
	}
	plan := func(id string) *candidate {
		if id == "" {
			return nil
		}
		if c := declared[id]; c != nil {
			return c
		}
		c := &candidate{id: declaredID(id), declared: id, consent: ConsentRecord{State: ConsentNotRequired}}
		declared[id] = c
		return c
	}
	for _, v := range in.Catalogue {
		if c := tool(v.ToolID); c != nil {
			c.catalogue = v
			c.hasCatalogue = true
		}
	}
	for _, v := range in.Consents {
		switch v.State {
		case ConsentAllowed, ConsentImplicit, ConsentDenied, ConsentUnset, ConsentNotRequired, ConsentRetired:
		default:
			v.State = ConsentUnset
		}
		if c := tool(v.ToolID); c != nil {
			c.consent = v
		}
	}
	for _, v := range in.DeclaredPlanIDs {
		plan(v)
	}
	// Only trusted catalogue/consent keys can turn an account into a tool row.
	// A provider string in a reading cannot create a new canonical tool identity.
	for _, a := range in.Accounts {
		var c *candidate
		if a.DeclaredPlanID != "" {
			c = plan(a.DeclaredPlanID)
		} else {
			c = tools[CanonicalTool(a.ToolID)]
		}
		if c != nil && permitted(c.consent.State) {
			c.accounts = append(c.accounts, a)
		}
	}
	for _, p := range in.Profiles {
		var c *candidate
		if p.DeclaredPlanID != "" {
			c = declared[p.DeclaredPlanID]
		} else {
			c = tools[CanonicalTool(p.ToolID)]
		}
		if c != nil {
			c.profiles = append(c.profiles, p)
		}
	}
	for _, s := range in.Sources {
		if c := tools[CanonicalTool(s.ToolID)]; c != nil {
			c.sources = append(c.sources, s)
		}
	}
	for _, a := range in.Admissions {
		if c := tools[CanonicalTool(a.ToolID)]; c != nil && a.Veto != "" {
			mapped, _ := MapSignal(SignalBlocked, a.Veto)
			if mapped.Code == CodeNoReader {
				c.catalogue.ReaderExists = false
			} else {
				c.veto = mapped.Code
			}
		}
	}
	for _, k := range in.KeychainBlocks {
		// Only Claude's native reader uses ModelPlan-managed Keychain access.
		if CanonicalTool(k.ToolID) != "claude" {
			continue
		}
		if c := tools[CanonicalTool(k.ToolID)]; c != nil && k.Blocked {
			mapped, _ := MapSignal(SignalKeychain, k.Status)
			c.keychain = mapped.Code
		}
	}
	allowed, declaredCount := 0, len(declared)
	for _, c := range tools {
		if in.ReadersOff || in.ConsentChanged {
			continue
		}
		allow := permitted(c.consent.State)
		if allow {
			allowed++
		}
		// Persisted denials/cleanup remain inspectable even after detection vanishes.
		if !allow && c.consent.State != ConsentDenied && !c.consent.CleanupPending && !c.catalogue.Detected {
			continue
		}
		out.Rows = append(out.Rows, buildCandidate(in, c))
	}
	for _, c := range declared {
		out.Rows = append(out.Rows, buildCandidate(in, c))
	}
	sort.Slice(out.Rows, func(i, j int) bool {
		if out.Rows[i].Order != out.Rows[j].Order {
			return out.Rows[i].Order < out.Rows[j].Order
		}
		return out.Rows[i].ID < out.Rows[j].ID
	})
	for i := range out.Rows {
		if out.Rows[i].Kind == KindDeclared {
			out.Rows[i].Order = 1000 + i
		}
	}
	mergeProjectionResetCards(&out)
	attachQuotaDisplays(out.Rows, in.Now)
	out.RowsSummary = summary(in, out.Rows, allowed, declaredCount)
	return out
}

func offeredLater(c *candidate, f classification) bool {
	return !f.Declared && c.consent.State == ConsentUnset && !c.consent.CleanupPending && c.hasCatalogue &&
		c.catalogue.InstalledLater && c.catalogue.Detected && !f.Retired && f.ReaderExists && f.Veto == ""
}

func permitted(c Consent) bool {
	return c == ConsentAllowed || c == ConsentImplicit || c == ConsentNotRequired || c == ConsentRetired
}

func buildCandidate(in Input, c *candidate) Row {
	name, vendor, order := rowTitle(c.id)
	row := Row{ID: c.id, Kind: KindTool, Order: order, Name: name, VendorKey: vendor, Consent: c.consent.State, Surfaces: []Surface{SurfaceSettings}, Accounts: []Account{}}
	f := classification{Consent: c.consent.State, Outdated: c.consent.Outdated, Cleanup: c.consent.CleanupPending, Detected: c.catalogue.Detected, Retired: !c.hasCatalogue || c.catalogue.Retired, ReaderExists: c.catalogue.ReaderExists, Veto: c.veto, Latest: AttemptResultNever, Keychain: c.keychain, NeverRead: c.catalogue.NeverRead}
	f.Retired = f.Retired || c.consent.State == ConsentRetired
	if c.declared != "" {
		row.Kind = KindDeclared
		row.Name = *declaredPlanValue(c.declared, in.DeclaredPlanNames[c.declared]).Name
		row.VendorKey = nil
		row.Order = 1000
		f.Declared = true
	}
	// Contextual source/catalogue facts can supply real admission vetoes,
	// but reader status strings never establish reader consent.
	for _, source := range c.sources {
		out, known := sourceOutcome(source)
		// #3081: a refused link explains the missing key, so the key route's own report does not replace it.
		if known && admissionCode(out.Code) && source.Status != "consent_required" && (f.Veto != CodeFileLinked || out.Code != CodeKeyMissing) {
			f.Veto = out.Code
		}
		if known && out.Code == CodeNoReader {
			f.ReaderExists = false
		}
	}
	if detected, known := MapSignal(SignalDetection, c.catalogue.Status); known && admissionCode(detected.Code) {
		f.Veto = detected.Code
	}
	if in.PrivacyBlocked {
		f.Veto = CodePrivacyBlocked
	}
	allow := permitted(c.consent.State) && !c.consent.CleanupPending
	if allow {
		row.Surfaces = []Surface{SurfaceDock, SurfaceMenu, SurfaceSettings}
	} else if permitted(c.consent.State) && c.consent.CleanupPending {
		row.Surfaces = []Surface{SurfaceMenu, SurfaceSettings}
	}
	if !f.Declared && f.Retired && allow {
		row.Consent = ConsentRetired
	}
	// Revoked/outdated/vetoed facts can never republish cached numbers.
	exportValues := allow && !f.Outdated && f.Veto == ""
	if f.Declared {
		exportValues = f.Veto != CodePrivacyBlocked
	}
	if exportValues {
		row.Accounts = buildAccounts(in, c)
		// D228: every current reading carries a balance and none a usage percentage (Grok's
		// X Subscription bills reports only the prepaid balance), so the row says so plainly.
		balanceOnly, anyCurrent := true, false
		for _, a := range row.Accounts {
			if a.ValueState != ValueStateCurrent {
				continue
			}
			anyCurrent = true
			percent := false
			for _, w := range a.Windows {
				percent = percent || w.RemainingPercent != nil
			}
			balanceOnly = balanceOnly && a.Credits != nil && !percent
		}
		f.UsageNotReported = anyCurrent && balanceOnly
		for _, a := range row.Accounts {
			switch a.ValueState {
			case ValueStateCurrent:
				f.Current++
			case ValueStateRetained:
				f.Retained++
				if a.ObservedAt == nil {
					f.UnknownTime = true
				}
			default:
				f.None++
			}
		}
	}
	var latest *time.Time
	for _, p := range c.profiles {
		if p.LoginChanged || p.GenerationChanged {
			continue
		}
		if p.AttemptedAt != nil && (latest == nil || p.AttemptedAt.After(*latest)) {
			latest = p.AttemptedAt
			f.Latest = p.LatestAttempt
			f.Failure = profileFailure(p)
		} else if latest == nil && p.LatestAttempt != "" && p.LatestAttempt != AttemptResultNever {
			f.Latest = p.LatestAttempt
			f.Failure = profileFailure(p)
		}
		c.busy = c.busy || p.Busy
		f.Busy = f.Busy || p.Busy || p.CoolingDown
	}
	if f.Latest == AttemptResultNever && len(c.profiles) == 0 {
		for _, s := range c.sources {
			if s.ErrorCode != "" {
				f.Latest = AttemptResultFailed
				out, _ := MapSignal(SignalError, s.ErrorCode)
				f.Failure = out.Code
				break
			}
			if out, known := sourceOutcome(s); known {
				switch out.State {
				case StateFailed, StateNeedsAction:
					f.Latest = AttemptResultFailed
					f.Failure = out.Code
				case StateEmpty, StateFresh:
					f.Latest = AttemptResultSucceeded
				case StatePending:
					if out.Code == CodeReaderBusy {
						f.Busy = true
						c.busy = true
					}
				}
			} else if s.Status != "" || s.Reason != "" {
				f.Latest = AttemptResultFailed
				f.Failure = CodeOther
			}
		}
	}
	for _, a := range c.accounts {
		if !a.Estimated {
			continue
		}
		for _, p := range c.profiles {
			if p.ProfileKey == a.ProfileKey && !p.LoginChanged && !p.GenerationChanged && p.LatestAttempt == AttemptResultSucceeded && observed(p.ObservedAt, in.Now) != nil && p.WithinFreshness && knownTime(p.FreshUntil) != nil && in.Now.Before(*p.FreshUntil) {
				f.Estimated = true
			}
		}
	}
	// Keychain busy is explicitly not a credential-store denial or read failure.
	if f.Keychain == CodeReaderBusy {
		f.Keychain = ""
		f.Busy = true
		f.Latest = AttemptResultNever
	}
	outcome := classify(f)
	applyOutcome(&row, in, c, outcome)
	if f.Latest == AttemptResultFailed {
		exit := kiroExitFor(c.id, c.sources, outcome.Code, f.Failure)
		row.Reason = attemptReason(c.id, outcome, f.Failure, exit)
		if exit != nil {
			row.NextStep.Text = exit.nextStep()
		}
	}
	if offeredLater(c, f) {
		// D238: a tool installed after the first run and not yet decided is offered in the menu
		// as detected-not-enabled. Consent stays unset, so no reader runs and no values are
		// exported; like every unreadable tool it has no Dock ring (G3-38, owner D76).
		row.Surfaces = []Surface{SurfaceMenu, SurfaceSettings}
	}
	// An expired reading still establishes the subscription and carries its quota notice.
	keepExpired := row.Reason.Code == CodeNoUsageWindows && slices.ContainsFunc(row.Accounts, func(a Account) bool {
		return a.expiredQuotaReading && !readFailed(row, a)
	})
	// D943, the one rule for a subscription without a valid reading, by the class of the cause and never by a tool's name:
	// when the user must act and it was read before on this Mac, it keeps its place and shows "?". Any other cause
	// leaves it in Settings and the menu until the next good reading.
	kept := false
	// A veto that the user must act on (#3081, a refused link) exports no value and still keeps the place.
	mayPlace := exportValues || allow && !f.Outdated && needsUser(f.Veto)
	if readBefore, ok := in.Established[c.id]; ok && mayPlace && !f.Declared && !f.Retired && !keepExpired {
		row.Accounts, kept = keepPlaces(in, readBefore, row)
	}
	if row.Reason.Code == CodeNotSignedIn {
		// G3-38 (owner D52): a signed-out tool has no ring. Settings and the menu still say why.
		row.Surfaces = []Surface{SurfaceMenu, SurfaceSettings}
	}
	for _, a := range row.Accounts {
		if a.ValueState == ValueStateCurrent {
			row.ExpiresAt = earlier(row.ExpiresAt, a.FreshUntil)
		}
		for _, w := range a.Windows {
			if w.Current {
				row.ExpiresAt = earlier(row.ExpiresAt, w.ValidUntil)
			}
		}
	}
	if row.ExpiresAt != nil {
		expired := f
		expired.Retained += expired.Current
		expired.Current = 0
		latch := classify(expired)
		if latch.State == StateFresh {
			latch = Describe(CodeStaleReading)
		}
		latchInput := in
		latchInput.Now = *row.ExpiresAt
		row.StateAfterExpiry = &ExpiryState{State: latch.State, Reason: reasonForTool(c.id, latch), NextStep: nextStep(latchInput, c, latch)}
	}
	if row.Kind == KindTool && freeGrok(row) {
		// D322: a free Grok Build subscription ($0, no usage percentage) has no ring and no cockpit column
		// (both follow the Dock surface). One line in Settings says why.
		row.Surfaces = []Surface{SurfaceSettings}
	}
	if row.Kind == KindTool && unreadable(row) && !kept && !keepExpired {
		// G3-38 (owner decision D76): a detected subscription with no reading and no way to get
		// one from ModelPlan has no ring. Settings and the menu still list it with the reason.
		surfaces := row.Surfaces[:0:0]
		for _, s := range row.Surfaces {
			if s != SurfaceDock {
				surfaces = append(surfaces, s)
			}
		}
		row.Surfaces = surfaces
	}
	return row
}

// keepPlaces gives every subscription that was read before and whose own cause needs the user its "?" placeholder. An
// account without a failure of its own takes the row's cause. It reports whether any place was kept.
func keepPlaces(in Input, before Established, row Row) (out []Account, kept bool) {
	out = []Account{}    // never nil: the app reads a list, and refuses the whole rows message for a null (#3351)
	absent := []string{} // read before, and not named by any account of this read
	for i := range before.SubscriptionRefs {
		if ref := safeRef(&before.SubscriptionRefs[i], in.IdentityOff); ref != nil {
			absent = append(absent, *ref)
		}
	}
	unnamed := len(absent) == 0 // the reading before proved no account
	refused := []Account{}      // failed reads that name no account and need the user
	if len(row.Accounts) == 0 && needsUser(row.Reason.Code) {
		refused = append(refused, placeholder(in, row.ID, nil, row.Reason.Code, before.ReadAt[""], nil))
	}
	for _, a := range row.Accounts {
		known := a.SubscriptionRef != nil && slices.Contains(absent, *a.SubscriptionRef)
		if known {
			absent = slices.DeleteFunc(absent, func(ref string) bool { return ref == *a.SubscriptionRef })
		}
		code := row.Reason.Code
		if a.LastFailure != nil {
			code = a.LastFailure.Code
		}
		switch {
		case a.ValueState != ValueStateNone || !needsUser(code) || a.SubscriptionRef != nil && !known:
			out = append(out, a)
		case known:
			out, kept = append(out, placeholder(in, row.ID, a.SubscriptionRef, code, before.ReadAt[*a.SubscriptionRef], a.ObservedAt)), true
		default:
			a.LastFailure = &Failure{Code: code, At: in.Now}
			refused = append(refused, a)
		}
	}
	switch {
	case len(refused) == 0:
		return out, kept
	case unnamed:
		return append(out, placeholder(in, row.ID, nil, refused[0].LastFailure.Code, before.ReadAt[""], refused[0].ObservedAt)), true
	case len(absent) == 0: // every subscription that was read before is here, so these were never read
		return append(out, refused...), kept
	}
	for i := range absent {
		out = append(out, placeholder(in, row.ID, &absent[i], refused[0].LastFailure.Code, before.ReadAt[absent[i]], nil))
	}
	return out, true
}

func needsUser(code Code) bool { return Describe(code).Class == ClassUserMustAct }

// placeholder (b8-owner-61; Pulse UsageStore.start keeps an enabled account's slot as .unavailable(reason)): the place of
// a subscription that needs the user. It has no measurements to borrow. It keeps the last verified subscription reference
// when one is known and not proven to be another account's, so every surface keeps the member it showed, and it always
// carries the cause. Clients know it by its unknown route without a value and the failed verdict, which no other account
// without a value has.
// readAt and seen are the recorded and the reader's own time of the last good reading; the later one says how old it is.
func placeholder(in Input, tool string, ref *string, code Code, readAt time.Time, seen *time.Time) Account {
	last := observed(seen, in.Now)
	if at := observed(knownTime(&readAt), in.Now); at != nil && !readAt.IsZero() && (last == nil || at.After(*last)) {
		last = at
	}
	return Account{ObservedAt: last, Route: RouteUnknown, Plan: planValue(tool, "", ""), ValueState: ValueStateNone, Windows: []Window{}, SubscriptionRef: ref,
		LastFailure: &Failure{Code: code, At: in.Now}, keepsPlace: true}
}

// unreadable: the row holds no value. G3-38 (D76): a subscription with no reading has no ring from
// the first frame, whatever the state: not signed in, unsupported login, waiting for consent or
// the first read (pending), a reader error with no reading ever. It gets its ring when a reading
// arrives. A row that once had a reading keeps it (retained) and so is not here.
func unreadable(row Row) bool {
	return !hasValue(row.Accounts)
}

func profileFailure(p ProfileState) Code {
	if p.LastFailure != nil {
		if out, ok := MapSignal(SignalError, p.LastFailure.Code); ok {
			return out.Code
		}
		if out, ok := MapSignal(SignalStatus, p.LastFailure.Code); ok {
			return out.Code
		}
	}
	return CodeOther
}
func admissionCode(code Code) bool {
	switch code {
	case CodePolicyPending, CodePrivacyBlocked, CodeCatalogueOff, CodeUpdateRequired, CodeKeyMissing, CodeCodexBarNotAudited, CodeCodexBarNotRead, CodeCodexBarAccessUnknown, CodeBrowserSessionConsentRequired, CodeNotAdmitted:
		return true
	}
	return false
}
func sourceOutcome(s SourceState) (Outcome, bool) {
	if s.ErrorCode != "" {
		return MapSignal(SignalError, s.ErrorCode)
	}
	if s.Blocked != "" {
		return MapSignal(SignalBlocked, s.Blocked)
	}
	// A bounded reason code is more specific than the generic status channel.
	if out, ok := MapSignal(SignalError, s.Reason); ok {
		return out, true
	}
	return MapSignal(SignalStatus, s.Status)
}
func earlier(a, b *time.Time) *time.Time {
	if b == nil {
		return a
	}
	if a == nil || b.Before(*a) {
		v := b.UTC()
		return &v
	}
	return a
}
func applyOutcome(row *Row, in Input, c *candidate, outcome Outcome) {
	row.State = outcome.State
	row.Reason = reasonForTool(c.id, outcome)
	row.NextStep = nextStep(in, c, outcome)
	if outcome.Code == CodeNotSignedIn && row.NextStep != nil {
		// One sentence pair across first run, Settings and the rows (G3-38): the Chinese line
		// carries no English words besides the tool's own name.
		row.NextStep.Text = NotSignedInText(row.Name.EN, row.Name.ZH)
	}
}

// toolStepText: a tool's own next-step sentence for a reason. D369: ZCode's QR-code sign-in was
// found but its own consent is off, or the sign-in has ended (ModelPlan never renews it).
func toolStepText(tool string, code Code) (Text, bool) {
	if code == CodeKeychainNotFound && takesPastedKey(tool) {
		return Text{EN: "Paste the key again in Settings", ZH: "在设置中重新粘贴密钥"}, true // P2-54
	}
	if code == CodeSavedKeyRefused {
		return replaceKeyStep, true
	}
	if code == CodeParseError {
		return commonCauses[code].Button, true
	}
	if display, ok := specialCause(tool, code); ok {
		return display.Step, true
	}
	if code == CodeNeverRead || code == CodeRegionRefused || code == CodeOptionRejected || code == CodeUnsupportedClient {
		return commonCauses[code].Step, true
	}
	if notOpen(tool, code) {
		name, _, _ := rowTitle(tool)
		return Text{EN: "Open " + name.EN + " to read the quota", ZH: "打开 " + name.ZH + " 后读取额度"}, true
	}
	if tool != "zai" {
		return Text{}, false
	}
	switch code {
	case CodeConsentRequired:
		return Text{EN: "ZCode sign-in found. Allow reading it in Settings to show its quota.", ZH: "已找到 ZCode 登录。在设置中允许读取后显示额度。"}, true
	case CodeLoginExpired:
		return Text{EN: "Sign in to ZCode again. ModelPlan reads it after you do.", ZH: "请重新登录 ZCode。登录后会自动读取。"}, true
	case CodeKeychainUnset, CodeKeychainDenied, CodeKeychainCanceled, CodeKeychainConfirmationNeeded, CodeKeychainUnavailable:
		// D380: ZCode 3.19+ keeps its sign-in key in the macOS Keychain.
		return ZCodeKeychainText, true
	case CodeUnsupportedLogin:
		// Owner 11-22: a store ModelPlan cannot read automatically offers the pasted-key route.
		return ZCodeUnreadableText, true
	}
	return Text{}, false
}

// ZCodeKeychainText (D380) and ZCodeUnreadableText (owner 11-22) are ZCode's own next steps.
var (
	ZCodeKeychainText = Text{EN: "ZCode may keep its sign-in key in the Keychain. Allow ModelPlan to read it in Settings; when macOS asks, choose Always Allow.",
		ZH: "ZCode 的登录密钥可能保存在钥匙串中。请在设置中允许 ModelPlan 读取；macOS 询问时请选择“始终允许”。"}
	ZCodeUnreadableText = Text{EN: "Can't read the ZCode sign-in automatically · Paste a Zhipu / Z.ai API key to read the quota",
		ZH: "无法自动读取 ZCode 登录 · 可粘贴智谱 / Z.ai 的 API key 读取额度"}
)

// NotSignedInText is the single not-signed-in sentence. The Swift copies in Settings and
// first run (SettingsScopeConsentView.blockLine) use the same words; a test pins them.
func NotSignedInText(nameEN, nameZH string) Text {
	return Text{EN: "Not signed in to " + nameEN + ". ModelPlan reads it after you sign in.", ZH: "未登录 " + nameZH + "。登录后会自动读取。"}
}

var actionTexts = map[Action]Text{
	ActionOpenSettingsConsent:  {EN: "Review reader consent in Settings", ZH: "在设置中检查读取授权"},
	ActionOpenSettingsKeychain: {EN: "Allow Keychain for Claude Code in Settings", ZH: "在设置中允许 Claude Code 访问钥匙串"},
	ActionOpenTool:             {EN: "Open the tool to renew its sign-in", ZH: "打开这个工具重新登录"},
	ActionInstallRuntime:       {EN: "Install the tool runtime", ZH: "安装它需要的运行环境"},
	ActionRefresh:              {EN: "Refresh later", ZH: "稍后再刷新"},
	ActionUpdateCLI:            {EN: "Update ModelPlan", ZH: "更新 ModelPlan"},
	ActionNone:                 {EN: "Wait for the next reading", ZH: "等下一次读取"},
}

// stepAction: an app that is only not open needs no action control and is never a tool that waits for the user.
func stepAction(tool string, outcome Outcome) Action {
	if notOpen(tool, outcome.Code) {
		return ActionNone
	}
	return outcome.Action
}

func nextStep(in Input, c *candidate, outcome Outcome) *NextStep {
	if outcome.State == StateFresh {
		return nil
	}
	step := &NextStep{Action: outcome.Action, Text: actionTexts[outcome.Action]}
	if c != nil {
		step.Action = stepAction(c.id, outcome)
		step.Hint = toolHint(c.id, outcome.Code)
	}
	if outcome.Code == CodeNoReader {
		step.Text = Text{EN: "ModelPlan cannot read this tool yet", ZH: "还读不了这个工具"}
	}
	if c != nil {
		if text, ok := toolStepText(c.id, outcome.Code); ok {
			step.Text = text
		}
	}
	if outcome.Code == CodeNoManualReading {
		step.Text = Text{EN: "Add a manual reading in Settings", ZH: "在设置中填写手动读数"}
	}
	if outcome.Action == ActionRefresh {
		cooling := c.busy || c.keychain == CodeReaderBusy
		for _, p := range c.profiles {
			// A time bound does not prove every budget/busy hold cleared.
			cooling = cooling || p.Busy || p.CoolingDown
			if at := knownTime(p.NextAttemptAt); at != nil && at.After(in.Now) {
				if step.AvailableAt == nil || at.After(*step.AvailableAt) {
					step.AvailableAt = at
				}
			}
		}
		var disabled DisabledReason
		switch {
		case in.ReadOnly:
			disabled = DisabledReasonReadOnly
		case in.Offline:
			disabled = DisabledReasonOffline
		case cooling || step.AvailableAt != nil:
			disabled = DisabledReasonCooldown
		}
		if disabled != "" {
			step.DisabledReason = &disabled
		}
	}
	return step
}

var summaryTexts = map[Code]Text{
	CodeOK:             {EN: "Readings and actions are available", ZH: "读数或操作可用"},
	CodeConsentChanged: {EN: "Consent changed; waiting for a stable snapshot", ZH: "授权已更改，等待稳定快照"},
	CodeReadersOff:     {EN: "Reading is off", ZH: "读取已关闭"},
	CodeNoConsent:      {EN: "Choose tools to allow in Settings", ZH: "在设置中选择允许读取的工具"},
	CodeNoDockRows:     {EN: "No quota to show yet", ZH: "还没有可显示的额度"},
}

func summary(in Input, rows []Row, allowed, declared int) RowsSummary {
	state, code := SummaryStateOK, CodeOK
	switch {
	case in.ConsentChanged:
		state, code = SummaryStatePending, CodeConsentChanged
	case in.ReadersOff:
		state, code = SummaryStateReadersOff, CodeReadersOff
	case allowed == 0 && declared == 0:
		state, code = SummaryStateNoConsent, CodeNoConsent
	default:
		usable := false
		for _, row := range rows {
			if hasSurface(row, SurfaceDock) && (row.Kind == KindTool || hasValue(row.Accounts) ||
				row.NextStep != nil && row.NextStep.Action != ActionNone) {
				usable = true
			}
		}
		if !usable {
			if names := summaryReadingNames(rows); len(names) > 0 {
				return readingSummary(names)
			}
			if step, names := summaryActionNeeded(rows); step != nil {
				return actionSummary(rows, step, names)
			}
			state, code = SummaryStateEmpty, CodeNoDockRows
		}
	}
	text := summaryTexts[code]
	result := RowsSummary{State: state, Reason: Reason{Code: code, Text: text}, Text: text}
	if state != SummaryStateOK && state != SummaryStatePending {
		result.NextStep = &NextStep{Action: ActionOpenSettingsConsent, Text: actionTexts[ActionOpenSettingsConsent]}
	}
	return result
}

func hasSurface(row Row, s Surface) bool {
	for _, x := range row.Surfaces {
		if x == s {
			return true
		}
	}
	return false
}

// summaryTool: an allowed tool that holds no value. These are the rows G3-38 keeps off the Dock.
func summaryTool(row Row) bool {
	return row.Kind == KindTool && !hasSurface(row, SurfaceDock) && permitted(row.Consent) &&
		row.Reason.Code != CodeCleanupPending && !hasValue(row.Accounts)
}

// summaryReadingNames lists the allowed tools still waiting for their first read.
func summaryReadingNames(rows []Row) []Name {
	var names []Name
	for _, row := range rows {
		if summaryTool(row) && row.State == StatePending && (row.Reason.Code == CodeNotReadYet || row.Reason.Code == CodeReaderBusy) {
			names = append(names, row.Name)
		}
	}
	return names
}

func joinNames(names []Name) Text {
	var en, zh []string
	for _, n := range names {
		en, zh = append(en, n.EN), append(zh, n.ZH)
	}
	return Text{EN: strings.Join(en, ", "), ZH: strings.Join(zh, "、")}
}

func readingSummary(names []Name) RowsSummary {
	j := joinNames(names)
	text := Text{EN: "Reading " + j.EN + "…", ZH: "正在读取 " + j.ZH + "…"}
	return RowsSummary{State: SummaryStatePending, Reason: Reason{Code: CodeNotReadYet, Text: outcomes[CodeNotReadYet].Text}, Text: text}
}

// summaryActionNeeded finds the first user action (sign in, allow Keychain, install) among the
// allowed tools with no value, and the names of every tool that needs that same action.
func summaryActionNeeded(rows []Row) (*NextStep, []Name) {
	var step *NextStep
	var names []Name
	for _, row := range rows {
		if !summaryTool(row) || row.NextStep == nil {
			continue
		}
		switch row.NextStep.Action {
		case ActionOpenTool, ActionOpenSettingsKeychain, ActionInstallRuntime:
		default:
			continue
		}
		if step == nil {
			step = &NextStep{Action: row.NextStep.Action, Text: row.NextStep.Text}
		}
		if row.NextStep.Action == step.Action {
			names = append(names, row.Name)
		}
	}
	return step, names
}

func actionSummary(rows []Row, step *NextStep, names []Name) RowsSummary {
	j := joinNames(names)
	text := Text{EN: j.EN + ": " + step.Text.EN, ZH: j.ZH + "：" + step.Text.ZH}
	var reason Reason
	for _, row := range rows {
		if summaryTool(row) && row.NextStep != nil && row.NextStep.Action == step.Action {
			reason = row.Reason
			break
		}
	}
	return RowsSummary{State: SummaryStateEmpty, Reason: reason, Text: text, NextStep: step}
}

func hasValue(accounts []Account) bool {
	for _, a := range accounts {
		if a.ValueState != ValueStateNone {
			return true
		}
	}
	return false
}

// freeGrok reports a Grok row whose every reading, current or retained, is a $0 balance with no usage
// percentage. An expired reading is still the same free account, so it keeps the Settings-only surface.
func freeGrok(row Row) bool {
	if row.ID != "grok" || (row.State != StateFresh && row.State != StateStale) {
		return false
	}
	seen := false
	for _, a := range row.Accounts {
		if a.ValueState != ValueStateCurrent && a.ValueState != ValueStateRetained {
			continue
		}
		if a.Credits == nil || a.Credits.Balance == nil || *a.Credits.Balance != 0 {
			return false
		}
		for _, w := range a.Windows {
			if w.RemainingPercent != nil {
				return false
			}
		}
		seen = true
	}
	return seen
}
