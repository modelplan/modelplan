// SPDX-License-Identifier: MIT
package swiftwire

import (
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"
)

type captureRoot struct {
	Name, Swift string
	Type        reflect.Type
}

func captureRoots() []captureRoot {
	roots := []reflect.Type{
		reflect.TypeFor[wire.DisplayMessage](), reflect.TypeFor[wire.DisplayMessageArgs](),
		reflect.TypeFor[wire.CockpitPastQuotaWeeks](),
		reflect.TypeFor[rows.DisplayEventCandidate](),
		reflect.TypeFor[wire.Request](), reflect.TypeFor[wire.ErrorContext](), reflect.TypeFor[wire.RPCError](), reflect.TypeFor[wire.Failure](),
		reflect.TypeFor[wire.InitializeParams](), reflect.TypeFor[wire.SystemSignal](), reflect.TypeFor[wire.ReadExclusions](), reflect.TypeFor[wire.InitializeResult](), reflect.TypeFor[wire.Empty](), reflect.TypeFor[wire.CancelParams](),
		reflect.TypeFor[wire.RowsSnapshot](), reflect.TypeFor[wire.ConsentScope](), reflect.TypeFor[wire.ConsentFacts](), reflect.TypeFor[wire.ReaderRouteFact](), reflect.TypeFor[wire.FirstRunUsage](), reflect.TypeFor[wire.ConsentGrantParams](), reflect.TypeFor[wire.ConsentReceipt](), reflect.TypeFor[wire.ConsentRefusal](),
		reflect.TypeFor[wire.CredentialRequest](), reflect.TypeFor[wire.CredentialResult](), reflect.TypeFor[wire.RefreshRequestParams](), reflect.TypeFor[wire.RefreshMember](), reflect.TypeFor[wire.MemberRefreshResult](), reflect.TypeFor[wire.RefreshScheduled](), reflect.TypeFor[wire.PluginInstallParams](), reflect.TypeFor[wire.PluginInstallResult](), reflect.TypeFor[wire.ReaderKeyParams](), reflect.TypeFor[wire.ReaderKeyResult](), reflect.TypeFor[wire.ReaderKeyHandoff](), reflect.TypeFor[wire.HistoryImportStartParams](), reflect.TypeFor[wire.HistoryImportSource](), reflect.TypeFor[wire.HistoryImportCoverage](), reflect.TypeFor[wire.HistoryImportStatus](), reflect.TypeFor[wire.PublicationResult](), reflect.TypeFor[wire.PublicationUnits](), reflect.TypeFor[wire.PublicationCapability](), reflect.TypeFor[wire.CockpitQueryParams](), reflect.TypeFor[wire.CockpitData](), reflect.TypeFor[wire.CockpitSubscription](), reflect.TypeFor[wire.CockpitAccount](), reflect.TypeFor[wire.CockpitDetails](), reflect.TypeFor[wire.CockpitPublication](), reflect.TypeFor[wire.CockpitPublicationModel](), reflect.TypeFor[wire.CockpitEarlierScore](), reflect.TypeFor[wire.CockpitPublicationEffort](), reflect.TypeFor[wire.CockpitPlanModels](), reflect.TypeFor[wire.CockpitSpeedTier](), reflect.TypeFor[wire.CockpitSpeedEligibility](), reflect.TypeFor[wire.CockpitSpeedTierModel](), reflect.TypeFor[wire.CockpitSpeedRatio](), reflect.TypeFor[wire.CockpitSpeedBilling](), reflect.TypeFor[wire.CockpitSubscriptionDetails](), reflect.TypeFor[wire.CockpitMainModel](), reflect.TypeFor[wire.CockpitResetCount](), reflect.TypeFor[wire.CockpitCredits](), reflect.TypeFor[wire.CockpitToday](), reflect.TypeFor[wire.CockpitSession](), reflect.TypeFor[wire.CockpitRecentSession](), reflect.TypeFor[wire.CockpitPeak](), reflect.TypeFor[wire.CockpitAlert](), reflect.TypeFor[wire.CockpitForecast](), reflect.TypeFor[wire.CockpitEffortComparisons](), reflect.TypeFor[wire.CockpitComparisonScope](), reflect.TypeFor[wire.CockpitComparisonModel](), reflect.TypeFor[wire.CockpitCurrentEffort](), reflect.TypeFor[wire.CockpitEffortLadder](), reflect.TypeFor[wire.CockpitLadderBaseline](), reflect.TypeFor[wire.CockpitEffortComparison](), reflect.TypeFor[wire.CockpitHistory](), reflect.TypeFor[wire.CockpitQuotaDays](), reflect.TypeFor[wire.CockpitQuotaDay](), reflect.TypeFor[wire.CockpitProviderHistory](), reflect.TypeFor[wire.CockpitLocalCountSource](), reflect.TypeFor[wire.CockpitLocalCountWindow](), reflect.TypeFor[wire.CockpitLocalCountModel](), reflect.TypeFor[wire.CockpitSubscriptionHistory](), reflect.TypeFor[wire.CockpitSubscriptionUsage](), reflect.TypeFor[wire.CockpitRangeUsage](), reflect.TypeFor[wire.CockpitSourceHistory](), reflect.TypeFor[wire.CockpitHistorySums](), reflect.TypeFor[wire.CockpitCycleGroup](), reflect.TypeFor[wire.CockpitCycle](), reflect.TypeFor[wire.CockpitCycleShare](), reflect.TypeFor[wire.CockpitSourceBucket](), reflect.TypeFor[wire.CockpitCost](), reflect.TypeFor[wire.CockpitCostBucket](), reflect.TypeFor[wire.CockpitCostModels](), reflect.TypeFor[wire.CockpitModelCost](), reflect.TypeFor[wire.CockpitProjectRanking](), reflect.TypeFor[wire.CockpitRankedProject](), reflect.TypeFor[wire.CockpitEntityRanking](), reflect.TypeFor[wire.CockpitEntityWindow](), reflect.TypeFor[wire.CockpitRankedEntity](), reflect.TypeFor[wire.CockpitUsage](), reflect.TypeFor[wire.CockpitUsageWindow](), reflect.TypeFor[wire.CockpitUsageTokens](), reflect.TypeFor[wire.CockpitUsageProject](), reflect.TypeFor[wire.CockpitUsageSession](), reflect.TypeFor[wire.CockpitUsageOther](), reflect.TypeFor[wire.CockpitBackgroundReview](),
		reflect.TypeFor[wire.HistoryQueryParams](), reflect.TypeFor[wire.HistoryItem](), reflect.TypeFor[wire.HistoryPage](), reflect.TypeFor[wire.Diagnostics](), reflect.TypeFor[wire.RefreshDecision](), reflect.TypeFor[wire.ScopeDiag](), reflect.TypeFor[wire.Health](),
		reflect.TypeFor[wire.CockpitUsageBinding](), reflect.TypeFor[wire.CockpitUsageProjectScope](), reflect.TypeFor[wire.CockpitUsageScopedProject](), reflect.TypeFor[wire.CockpitUsageScopedModel](), reflect.TypeFor[wire.CockpitTokenShare](), reflect.TypeFor[wire.CockpitLastModel](),
		reflect.TypeFor[rows.Text](), reflect.TypeFor[rows.Name](), reflect.TypeFor[rows.Reason](), reflect.TypeFor[rows.NextStep](), reflect.TypeFor[rows.Hint](), reflect.TypeFor[rows.Row](), reflect.TypeFor[rows.ExpiryState](), reflect.TypeFor[rows.AccountToday](), reflect.TypeFor[rows.LiveSpeed](),
		reflect.TypeFor[rows.AccountActivity](), reflect.TypeFor[rows.ResetEvent](), reflect.TypeFor[rows.ResetArrival](), reflect.TypeFor[rows.ResetLink](), reflect.TypeFor[rows.ResetSource](), reflect.TypeFor[rows.ResetSchedule](), reflect.TypeFor[rows.ModelScope](), reflect.TypeFor[rows.ResetCards](), reflect.TypeFor[rows.ResetCardItem](), reflect.TypeFor[rows.ResetCardSource](), reflect.TypeFor[rows.Account](), reflect.TypeFor[rows.Plan](), reflect.TypeFor[rows.Credits](), reflect.TypeFor[rows.Failure](), reflect.TypeFor[rows.Window](), reflect.TypeFor[rows.QuotaDisplay](), reflect.TypeFor[rows.QuotaConclusion](), reflect.TypeFor[rows.QuotaSpan](), reflect.TypeFor[rows.QuotaConclusionAt](), reflect.TypeFor[rows.WidgetRefill](), reflect.TypeFor[rows.QuotaAvailabilityNotice](), reflect.TypeFor[rows.QuotaCell](), reflect.TypeFor[rows.QuotaWindowDisplay](), reflect.TypeFor[rows.QuotaHeadline](), reflect.TypeFor[rows.QuotaBalance](), reflect.TypeFor[rows.RowsSummary](), reflect.TypeFor[wire.RowsProjection](),
		reflect.TypeFor[wire.DesktopNotice](), reflect.TypeFor[wire.DesktopNoticeSettings](),
		reflect.TypeFor[wire.UnreadAcknowledgeParams](), reflect.TypeFor[wire.UnreadState](), reflect.TypeFor[wire.UnreadRecord](),
		reflect.TypeFor[wire.SurfaceGlanceExpiry](),
		reflect.TypeFor[wire.SurfaceSecondLine](),
		reflect.TypeFor[wire.SurfaceHoverLine](), reflect.TypeFor[wire.SurfaceOldAmount](),
		reflect.TypeFor[wire.SurfacesQueryParams](), reflect.TypeFor[wire.SurfaceLastRead](), reflect.TypeFor[wire.SurfaceAlias](), reflect.TypeFor[wire.Surfaces](), reflect.TypeFor[wire.Surface](), reflect.TypeFor[wire.SurfaceRow](), reflect.TypeFor[wire.SurfaceCard](), reflect.TypeFor[wire.SurfaceWalletMenu](), reflect.TypeFor[wire.SurfaceSpeech](), reflect.TypeFor[wire.SurfaceCell](), reflect.TypeFor[wire.SurfaceColumns](), reflect.TypeFor[wire.SurfaceBar](), reflect.TypeFor[wire.SurfaceDay](), reflect.TypeFor[wire.SurfaceLane](), reflect.TypeFor[wire.SurfaceBand](), reflect.TypeFor[wire.SurfaceSingle](), reflect.TypeFor[wire.SurfaceWindow](), reflect.TypeFor[wire.SurfaceReserve](), reflect.TypeFor[wire.SurfaceStripLane](), reflect.TypeFor[wire.SurfaceSubject](), reflect.TypeFor[wire.SurfacePeak](),
	}
	out := []captureRoot{}
	for _, t := range roots {
		pkg := "wire"
		if strings.HasSuffix(t.PkgPath(), "/rows") {
			pkg = "rows"
		}
		name := swiftName(pkg, t.Name())
		out = append(out, captureRoot{name, name, t})
	}
	return append(out,
		captureRoot{"WireEnvelope", "WireEnvelope<WireRowsSnapshot>", reflect.TypeFor[wire.Envelope[wire.RowsSnapshot]]()},
		captureRoot{"WireSuccess", "WireSuccess<WireRowsSnapshot>", reflect.TypeFor[wire.Success[wire.RowsSnapshot]]()},
		captureRoot{"WireNotification", "WireNotification<WireRowsSnapshot>", reflect.TypeFor[wire.Notification[wire.RowsSnapshot]]()},
	)
}
func (m *model) seed(t reflect.Type, name string) (reflect.Value, error) {
	if t == reflect.TypeFor[wire.CockpitPastQuotaWeeks]() {
		left := 35
		return reflect.ValueOf(wire.CockpitPastQuotaWeeks{State: "some_ran_out", Counted: 8, RanOut: 3, Lasted: 5, AverageLeft: &left}), nil
	}
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	if t == reflect.TypeFor[rows.DisplayEventCandidate]() {
		// Same window, timeline and clock as the Q2 "runs_out over runs_out" contract.
		at := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
		forecast, reset, stale := at.Add(time.Hour), at.Add(72*time.Hour), at.Add(9*time.Minute)
		left := 70.0
		account := rows.Account{ValueState: rows.ValueStateCurrent,
			Windows: []rows.Window{{ID: "w", PoolKey: "main", RemainingPercent: &left, ResetsAt: &reset}},
			QuotaDisplay: []rows.QuotaDisplay{
				{State: rows.QuotaStateRunsOut, Windows: []rows.QuotaWindowDisplay{{ID: "w", State: rows.QuotaStateRunsOut, RunsOutAt: &forecast}}},
				{From: &stale, State: rows.QuotaStateStale},
			}}
		projected := rows.WithDisplayEvents([]rows.Row{{Accounts: []rows.Account{account}}}, nil, at)
		return reflect.ValueOf((*projected[0].Accounts[0].QuotaDisplay[0].Events)[0]), nil
	}
	if t == reflect.TypeFor[wire.DisplayMessage]() {
		return reflect.ValueOf(wire.DisplayMessage{Key: rows.SummaryAction, Args: wire.DisplayMessageArgs{
			Tools: &rows.Text{EN: "Tool A, Tool B", ZH: "工具 A、工具 B"}, Action: &rows.Text{EN: "Sign in", ZH: "登录"},
		}}), nil
	}
	if t == reflect.TypeFor[wire.CockpitUsageBinding]() {
		return reflect.ValueOf(wire.CockpitUsageBinding{Source: "zcode", State: "unbound", Reason: "signed_out_at_read", Sessions: 1, Tokens: wire.CockpitUsageTokens{Total: 300, Output: 300, Complete: true}}), nil
	}
	if t == reflect.TypeFor[wire.ReaderRouteFact]() {
		return reflect.ValueOf(wire.ReaderRouteFact{Route: "saved-login", Scope: "zai.account_usage.saved_login", Consent: "granted", Presence: "present", Reason: "last_login_expired"}), nil
	}
	if t == reflect.TypeFor[wire.ConsentRefusal]() {
		return reflect.ValueOf(wire.ConsentRefusal{Tool: "codex", Reason: "reader_unavailable"}), nil
	}
	if t == reflect.TypeFor[wire.DesktopNotice]() {
		used, days, out := 70.0, 2, now.Add(time.Hour)
		return reflect.ValueOf(wire.DesktopNotice{ID: strings.Repeat("b", 32), Kind: wire.DesktopNoticeForecast,
			SubscriptionRef: "0123456789abcdef", WindowID: "weekly", TextKey: wire.DesktopPaceTooFast,
			Text: rows.Text{EN: "Quota used: {usedPercent}%. Days begun: {daysBegun}. Expected run-out: {runsOutAt}.",
				ZH: "已用额度 {usedPercent}%。已开始 {daysBegun} 天。预计用完时间：{runsOutAt}。"},
			Form: wire.DesktopFormDeck, ExpiresAt: &out, UsedPercent: &used, DaysBegun: &days, RunsOutAt: &out}), nil
	}
	if t == reflect.TypeFor[wire.DesktopNoticeSettings]() {
		return reflect.ValueOf(wire.DesktopNoticeSettings{Enabled: true, Forecast: true, Expiring: true,
			HiddenSubscriptions: []string{"0123456789abcdef"}}), nil
	}
	if t == reflect.TypeFor[wire.UnreadRecord]() {
		return reflect.ValueOf(wire.UnreadRecord{ID: strings.Repeat("a", 32), Source: "codex", SubscriptionRef: "0123456789abcdef", WindowID: "five_hour:18000:main:main", Severity: wire.UnreadCritical, ExpiresAt: now.Add(time.Minute)}), nil
	}
	if t == reflect.TypeFor[wire.UnreadAcknowledgeParams]() {
		return reflect.ValueOf(wire.UnreadAcknowledgeParams{IDs: []string{strings.Repeat("a", 32)}}), nil
	}
	if t == reflect.TypeFor[rows.QuotaDisplay]() {
		return reflect.ValueOf(rows.QuotaDisplay{From: &now, State: rows.QuotaStateRunsOut, Available: true, ReadingUsable: true, Order: "00812500000000040.00", LimitingWindowID: "weekly", TightestWindowID: "weekly",
			Cells: []rows.QuotaCell{{}, {WindowID: "weekly", Scoped: true}}, Windows: []rows.QuotaWindowDisplay{{ID: "weekly", State: rows.QuotaStateRunsOut, RunsOutAt: &now}},
			Headline:   &rows.QuotaHeadline{WindowID: "weekly", State: rows.QuotaStateRunsOut, Text: rows.Text{EN: "! Opus out ~2 h early", ZH: "! Opus预计早用完约 2 小时"}},
			Balance:    &rows.QuotaBalance{Label: rows.Text{EN: "Wallet balance", ZH: "钱包余额"}, Amount: rows.Text{EN: "¥12.50", ZH: "¥12.50"}, Read: rows.Text{EN: "last read 12:00", ZH: "上次成功 12:00"}},
			Conclusion: &rows.QuotaConclusion{State: rows.QuotaConclusionRunsOut, WindowID: "weekly", ReturnsAt: &now, RunsOutAt: &now, Span: &rows.QuotaSpan{Count: 2, Unit: rows.QuotaSpanHours}}}), nil
	}
	if value, ok := surfaceSeed(t, now); ok {
		return value, nil
	}
	if t == reflect.TypeFor[rows.WidgetRefill]() {
		return reflect.ValueOf(rows.WidgetRefill{WindowID: "weekly:604800:main:main", At: now, FromEmpty: true}), nil
	}
	if t == reflect.TypeFor[rows.AccountToday]() {
		tokens, rate, count := int64(12000), 42.0, 1
		return reflect.ValueOf(rows.AccountToday{ObservedOutputTokens: &tokens, GenerationTps: &rate, RunningSessions: &count, BindingBasis: "source-wide-current-binding"}), nil
	}
	if t == reflect.TypeFor[rows.LiveSpeed]() {
		value, usual := 41.0, 86.0
		return reflect.ValueOf(*rows.NewLiveSpeed(true, &value, &usual, &now)), nil
	}
	if t == reflect.TypeFor[wire.CockpitPublicationEffort]() {
		ability, cost, elapsed, multiplier := 50.0, 2.0, 1.2, 1.5
		return reflect.ValueOf(wire.CockpitPublicationEffort{Effort: "medium", Label: "Med", Star: true, Multiplier: &multiplier, Ability: &ability, Cost: &cost, Time: &elapsed, Provisional: true}), nil
	}
	if t == reflect.TypeFor[wire.CockpitEarlierScore]() {
		effort := "medium"
		return reflect.ValueOf(wire.CockpitEarlierScore{Version: "v1", AsOf: "2026-10-01", Ability: 41, Effort: &effort}), nil
	}
	if t == reflect.TypeFor[wire.CockpitPublicationModel]() {
		ability, cost, elapsed := 50.0, 2.0, 1.2
		line, status, selected, effort := "synthetic-line", "older", false, "medium"
		return reflect.ValueOf(wire.CockpitPublicationModel{ID: "synthetic-model", Name: "Synthetic model", DeveloperID: "openai", Recommended: "medium", Efforts: []wire.CockpitPublicationEffort{{Effort: "medium", Label: "Med", Star: true, Ability: &ability, Cost: &cost, Time: &elapsed}},
			LineageID: &line, LineageStatus: &status, DefaultSelected: &selected, EarlierScore: &wire.CockpitEarlierScore{Version: "v1", AsOf: "2026-10-01", Ability: 41, Effort: &effort}}), nil
	}
	if t == reflect.TypeFor[wire.CockpitPublication]() {
		ability, cost, elapsed := 50.0, 2.0, 1.2
		return reflect.ValueOf(wire.CockpitPublication{ContractVersion: 1, PublicationID: "0123456789abcdef01234567", PublishedAt: now, Source: "client", Models: []wire.CockpitPublicationModel{{ID: "synthetic-model", Name: "Synthetic model", DeveloperID: "openai", Recommended: "medium", Efforts: []wire.CockpitPublicationEffort{{Effort: "medium", Label: "Med", Star: true, Ability: &ability, Cost: &cost, Time: &elapsed}}}}}), nil
	}
	if t == reflect.TypeFor[rows.AccountActivity]() {
		return reflect.ValueOf(rows.AccountActivity{SessionRef: "aaaaaaaaaaaaaaaa", SubscriptionRef: "bbbbbbbbbbbbbbbb", BindingVerified: true, Phase: rows.ActivityPhaseTool, RecordAt: now, ExpiresAt: now.Add(5 * time.Minute)}), nil
	}
	if t == reflect.TypeFor[rows.Hint]() {
		return reflect.ValueOf(rows.Hint{SignInCommand: "codex login", InstallCommand: "npm i -g @openai/codex", InstallURL: "https://kiro.dev", Text: rows.Text{EN: "To sign in, run this in Terminal", ZH: "在终端运行这条命令登录"}}), nil
	}
	if t == reflect.TypeFor[rows.ResetCardItem]() {
		return reflect.ValueOf(rows.ResetCardItem{ID: strings.Repeat("a", 64), ExpiresAt: &now}), nil
	}
	if t == reflect.TypeFor[rows.ResetCardSource]() {
		return reflect.ValueOf(rows.ResetCardSource{Source: rows.ResetCardCodexAccount, ObservedAt: now}), nil
	}
	if t == reflect.TypeFor[rows.ResetCards]() {
		count := 1
		return reflect.ValueOf(rows.ResetCards{State: rows.ResetCardComplete, Count: &count, Items: []rows.ResetCardItem{{ID: strings.Repeat("a", 64), ExpiresAt: &now}}, EarliestExpiresAt: &now, Sources: []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: now}}}), nil
	}
	if t == reflect.TypeFor[rows.ResetArrival]() {
		return reflect.ValueOf(rows.ResetArrival{SubscriptionRef: "0123456789abcdef", State: resetevents.Arrived, ArrivedAt: &now}), nil
	}
	if t == reflect.TypeFor[rows.ResetSource]() {
		return reflect.ValueOf(rows.ResetSource{Kind: "publication", PublicationID: "0123456789abcdef01234567", Links: []rows.ResetLink{{Type: "aihot", URL: "https://aihot.news/codex-reset"}}}), nil
	}
	if t == reflect.TypeFor[rows.ResetSchedule]() {
		return reflect.ValueOf(rows.ResetSchedule{Precision: "window", From: now.Add(time.Hour), Through: now.Add(3 * time.Hour)}), nil
	}
	// Reset events come from the real projector (resetevents.CaptureEvents), never typed by hand (G3-96).
	if t == reflect.TypeFor[[]rows.ResetEvent]() || t == reflect.TypeFor[rows.ResetEvent]() {
		events, err := resetevents.CaptureEvents(now)
		if err != nil || len(events) == 0 {
			return reflect.Value{}, fmt.Errorf("reset event capture: %v (%d events)", err, len(events))
		}
		if t == reflect.TypeFor[rows.ResetEvent]() {
			return reflect.ValueOf(events[0]), nil
		}
		return reflect.ValueOf(events), nil
	}

	if t == reflect.TypeFor[wire.RefreshMember]() {
		return reflect.ValueOf(wire.RefreshMember{RowID: "codex", Route: rows.RouteRuntimeRPC, SubscriptionRef: "0123456789abcdef"}), nil
	}
	if t == reflect.TypeFor[wire.RefreshRequestParams]() {
		return reflect.ValueOf(wire.RefreshRequestParams{Member: &wire.RefreshMember{RowID: "codex", Route: rows.RouteRuntimeRPC, SubscriptionRef: "0123456789abcdef"}}), nil
	}
	if t == reflect.TypeFor[wire.MemberRefreshResult]() {
		at, reason := now.Add(time.Minute), wire.MemberRefreshFloor
		return reflect.ValueOf(wire.MemberRefreshResult{Outcome: wire.MemberRefreshDeferred, NotBefore: &at, Reason: &reason}), nil
	}
	if t == reflect.TypeFor[rows.ModelScope]() {
		return reflect.ValueOf(rows.ModelScope{Models: []string{"opus"}}), nil
	}
	if t == reflect.TypeFor[wire.PluginInstallResult]() {
		return reflect.ValueOf(wire.PluginInstallResult{SchemaVersion: 1, Tool: wire.PluginCodex,
			Status: wire.PluginPlanned, Commands: [][]string{{"codex", "plugin", "marketplace", "add", "modelplan/modelplan"}, {"codex", "plugin", "add", "modelplan-codex@modelplan"}},
			Completed: 0, Docs: "https://github.com/modelplan/modelplan/tree/main/codex"}), nil
	}
	if t == reflect.TypeFor[wire.CockpitComparisonScope]() {
		// Scope is "all" or a subscription reference, never a consent scope (the name-based seed below).
		models, err := m.seed(reflect.TypeFor[[]wire.CockpitComparisonModel](), "Models")
		if err != nil {
			return reflect.Value{}, err
		}
		modelList := models.Interface().([]wire.CockpitComparisonModel)
		return reflect.ValueOf(wire.CockpitComparisonScope{Scope: "all", Models: modelList, OtherModels: 1, LiveModels: modelList}), nil
	}
	if t == reflect.TypeFor[time.Time]() {
		return reflect.ValueOf(time.Date(2026, 10, 29, 12, 0, 0, 123456789, time.UTC)), nil
	}
	if t == reflect.TypeFor[json.RawMessage]() {
		value := `{}`
		if name == "ID" {
			value = `9007199254740993`
		} else if name == "SelectionRevision" {
			value = `"synthetic"`
		}
		return reflect.ValueOf(json.RawMessage(value)), nil
	}
	if t.Kind() == reflect.Pointer {
		v, err := m.seed(t.Elem(), name)
		if err != nil {
			return reflect.Value{}, err
		}
		p := reflect.New(t.Elem())
		p.Elem().Set(v)
		return p, nil
	}
	v := reflect.New(t).Elem()
	switch t.Kind() {
	case reflect.String:
		s := "synthetic"
		pkg := "wire"
		if strings.HasSuffix(t.PkgPath(), "/rows") {
			pkg = "rows"
		}
		if d := m.Types[pkg+"."+t.Name()]; d != nil && len(d.Enum) > 0 {
			s = d.Enum[0]
		} else {
			switch name {
			case "JSONRPC":
				s = wire.JSONRPC
			case "ProtocolVersion":
				s = wire.ProtocolVersion
			case "ID", "Tool":
				s = "codex"
			case "SessionID":
				s = "s-synthetic"
			case "StoreEpoch", "ExpectStoreEpoch":
				s = "e-synthetic"
			case "Scope":
				s = "codex.runtime_usage"
			case "SubscriptionRef", "AccountLocator", "SessionRef", "HiddenSubscriptions":
				s = "0123456789abcdef"
			case "AccessToken":
				s = "TOKEN-CANARY-U4"
			case "Provider":
				s = "claude"
			case "Kind":
				s = "tokens"
			case "CalculatedOn":
				s = "2026-12-15" // a local calendar day
			case "Currency":
				s = "USD" // ISO 4217 pattern ^[A-Z]{3}$
			}
		}
		v.SetString(s)
	case reflect.Bool:
		v.SetBool(false)
	case reflect.Int, reflect.Int64:
		if name == "RedBelow" {
			v.SetInt(25)
		} else {
			v.SetInt(1)
		}
	case reflect.Uint64:
		v.SetUint(7)
	case reflect.Float64:
		v.SetFloat(42.5)
	case reflect.Slice:
		v = reflect.MakeSlice(t, 1, 1)
		elem, err := m.seed(t.Elem(), name)
		if err != nil {
			return reflect.Value{}, err
		}
		v.Index(0).Set(elem)
	case reflect.Map:
		v = reflect.MakeMap(t)
		elem, err := m.seed(t.Elem(), name)
		if err != nil {
			return reflect.Value{}, err
		}
		v.SetMapIndex(reflect.ValueOf("codex.runtime_usage"), elem)
	case reflect.Struct:
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if !f.IsExported() {
				continue
			}
			elem, err := m.seed(f.Type, f.Name)
			if err != nil {
				return reflect.Value{}, err
			}
			boundSeed(elem, f.Tag.Get("schema"))
			v.Field(i).Set(elem)
		}
	default:
		return reflect.Value{}, fmt.Errorf("unsupported capture seed %s", t)
	}
	return v, nil
}

// boundSeed keeps a seeded number inside the schema bounds its field declares (macrevb-1299-1): the clients
// reject a capture outside them, so the seed is the midpoint of a range that excludes the default.
func boundSeed(v reflect.Value, tag string) {
	if v.Kind() == reflect.Pointer && !v.IsNil() {
		v = v.Elem()
	}
	if v.Kind() != reflect.Float64 || tag == "" || !v.CanSet() {
		return
	}
	low, high, hasLow, hasHigh := 0.0, 0.0, false, false
	for _, part := range strings.Split(tag, ",") {
		k, val, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		n, err := strconv.ParseFloat(val, 64)
		if err != nil {
			continue
		}
		switch k {
		case "minimum":
			low, hasLow = n, true
		case "maximum":
			high, hasHigh = n, true
		}
	}
	x := v.Float()
	switch {
	case hasLow && hasHigh && (x < low || x > high):
		v.SetFloat(low + (high-low)*0.425)
	case hasHigh && x > high:
		v.SetFloat(high)
	case hasLow && x < low:
		v.SetFloat(low)
	}
}

type mutation struct {
	Field      string          `json:"field"`
	Omission   bool            `json:"omission"`
	Null       bool            `json:"null"`
	WrongType  bool            `json:"wrongType"`
	Strict     bool            `json:"strict"`
	NullPolicy wire.NullPolicy `json:"nullPolicy"`
}
type captureCase struct {
	File     string     `json:"file"`
	Type     string     `json:"type"`
	Optional []mutation `json:"optional"`
	Required []string   `json:"required"`
}
type captureIndex struct {
	Version int           `json:"version"`
	Cases   []captureCase `json:"cases"`
}

// Captures marshals the production Go types, not a separately transcribed JSON fixture.
func Captures(root string) (map[string][]byte, error) {
	m, err := load(root)
	if err != nil {
		return nil, err
	}
	if err = m.prepare(); err != nil {
		return nil, err
	}
	files := map[string][]byte{}
	index := captureIndex{Version: 1, Cases: []captureCase{}}
	roots := captureRoots()
	sort.Slice(roots, func(i, j int) bool { return roots[i].Name < roots[j].Name })
	covered := map[string]bool{}
	var dispatcher, roundTrips strings.Builder
	roundTrips.WriteString("func roundTripCapture(_ type: String, _ data: Data) throws -> Data {\n    switch type {\n")
	dispatcher.WriteString("// SPDX-License-Identifier: MIT\n// Code generated from Go capture roots. DO NOT EDIT.\nimport Foundation\nimport ModelPlanWire\n\nfunc decodeCapture(_ type: String, _ data: Data) throws {\n    switch type {\n")
	for _, r := range roots {
		covered[r.Name] = true
		v, err := m.seed(r.Type, "")
		if err != nil {
			return nil, err
		}
		b, err := json.MarshalIndent(v.Interface(), "", "  ")
		if err != nil {
			return nil, err
		}
		files[r.Name+".json"] = append(b, '\n')
		c := captureCase{File: r.Name + ".json", Type: r.Swift, Optional: []mutation{}, Required: []string{}}
		var d *declaration
		for _, candidate := range m.Types {
			if candidate.Swift == r.Name {
				d = candidate
				break
			}
		}
		if d == nil {
			return nil, fmt.Errorf("capture root missing: %s", r.Name)
		}
		for _, f := range d.Fields {
			if f.Optional {
				safeNull := f.NullPolicy != wire.NullForbidden
				c.Optional = append(c.Optional, mutation{Field: f.JSON, Omission: !(r.Name == "WireCredentialResult" && f.JSON == "accessToken") && !f.RequiredNullable, Null: safeNull, WrongType: !f.Strict || f.Swift == "WireJSONValue", Strict: f.Strict, NullPolicy: f.NullPolicy})
			} else {
				c.Required = append(c.Required, f.JSON)
			}
		}
		index.Cases = append(index.Cases, c)
		fmt.Fprintf(&dispatcher, "    case %s: _ = try WireDecoder.decode(%s.self, from: data)\n", quoted(r.Swift), r.Swift)
		fmt.Fprintf(&roundTrips, "    case %s: return try JSONEncoder().encode(WireDecoder.decode(%s.self, from: data))\n", quoted(r.Swift), r.Swift)
	}
	for key := range m.Used {
		d := m.Types[key]
		if len(d.Enum) == 0 && !covered[d.Swift] {
			return nil, fmt.Errorf("new DTO needs a capture root: %s", d.Swift)
		}
	}
	dispatcher.WriteString("    default: throw WireDecodeError.invalidIdentity\n    }\n}\n")
	roundTrips.WriteString("    default: throw WireDecodeError.invalidIdentity\n    }\n}\n")
	files[captureDispatcher] = []byte(dispatcher.String() + "\n" + roundTrips.String())
	b, err := json.MarshalIndent(index, "", "  ")
	if err != nil {
		return nil, err
	}
	files["index.json"] = append(b, '\n')
	// A row projection from the production builder is kept in addition to full-field DTO captures.
	input := rows.Input{Now: time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC), ConsentGeneration: 7, DeclaredPlanIDs: []string{"team"}}
	projection := rows.Build(input)
	if err = rows.Validate(input, projection); err != nil {
		return nil, err
	}
	b, err = json.MarshalIndent(wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`9007199254740993`), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s-synthetic", StoreEpoch: "e-synthetic", ConsentGeneration: 7, Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.Project(projection)}}}, "", "  ")
	if err != nil {
		return nil, err
	}
	files["production-rows.json"] = append(b, '\n')
	b, err = json.MarshalIndent(wire.Failure{JSONRPC: wire.JSONRPC, ID: json.RawMessage("null"), Error: wire.RPCError{Code: wire.CodeParseError, Message: wire.ErrorName(wire.CodeParseError), Data: wire.ErrorContext{SessionID: "s-synthetic"}}}, "", "  ")
	if err != nil {
		return nil, err
	}
	files["null-error.json"] = append(b, '\n')
	files["retired-with-account.json"], err = retiredAccountCapture()
	if err != nil {
		return nil, err
	}
	// D544: the same DeepSeek API account as a client that declared apiAccountsV1 reads it, and as an
	// older app reads it (no kind, no baseline: the balance-only account it already showed).
	if files["rows-api-account.json"], err = apiAccountCapture(true); err != nil {
		return nil, err
	}
	if files["rows-api-account-legacy.json"], err = apiAccountCapture(false); err != nil {
		return nil, err
	}
	// Q1: one subscription with a short window ending at its reset, a weekly window and a wallet ending at
	// their own retention ceilings, as a windowDeadlinesV1 client and an older app read it.
	if files["rows-window-deadlines.json"], err = windowDeadlinesCapture(true); err != nil {
		return nil, err
	}
	if files["rows-window-deadlines-legacy.json"], err = windowDeadlinesCapture(false); err != nil {
		return nil, err
	}
	// Q2: the same subscription as a quotaDisplayV1 client reads it; without the capability it is the legacy reply above.
	if files["rows-quota-display.json"], err = quotaCapture(false, true, false); err != nil {
		return nil, err
	}
	// Rebuild from the same producer input at the last window's display deadline.
	if files["rows-quota-display-rebuilt.json"], err = quotaCapture(false, true, true); err != nil {
		return nil, err
	}
	return files, nil
}

// windowDeadlinesCapture is built and validated by the real projector (Q1): every value carries its own
// display deadline, and the account names the next instant a client should ask for a new snapshot.
func windowDeadlinesCapture(negotiated bool) ([]byte, error) {
	return quotaCapture(negotiated, false, false)
}

func quotaCapture(deadlines, display, rebuilt bool) ([]byte, error) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	shortObserved, weeklyObserved, walletObserved := now.Add(-time.Hour), now.Add(-20*time.Hour), now.Add(-23*time.Hour)
	fresh, shortReset, weeklyReset := shortObserved.Add(time.Hour), now.Add(2*time.Hour), now.Add(5*24*time.Hour)
	shortKeep, weeklyKeep, walletKeep := shortObserved.Add(24*time.Hour), weeklyObserved.Add(24*time.Hour), walletObserved.Add(24*time.Hour)
	fiveHours, week := int64(5*3600), int64(7*86400)
	balance, shortLeft, weeklyLeft := 12.0, 40.0, 70.0
	input := rows.Input{Now: now, ConsentGeneration: 7,
		Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed, Generation: 7}},
		Profiles:  []rows.ProfileState{{ToolID: "kimi", ProfileKey: "kimi", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &shortObserved, FreshUntil: &fresh}},
		Accounts: []rows.AccountInput{{ToolID: "kimi", ProfileKey: "kimi", Source: "native:kimi", Route: rows.RouteSavedLoginAPI, PlanID: "pro",
			Credits: &rows.CreditsInput{Balance: &balance, Unit: "credits", ObservedAt: &walletObserved, KeepUntil: &walletKeep},
			Windows: []rows.WindowInput{
				{Kind: "five_hour", DurationSeconds: &fiveHours, RemainingPercent: &shortLeft, ObservedAt: &shortObserved, ResetsAt: &shortReset, KeepUntil: &shortKeep},
				{Kind: "weekly", DurationSeconds: &week, RemainingPercent: &weeklyLeft, ObservedAt: &weeklyObserved, ResetsAt: &weeklyReset, KeepUntil: &weeklyKeep},
			}}},
	}
	if rebuilt {
		input.Now = weeklyKeep
	}
	projection := rows.Build(input)
	if err := rows.Validate(input, projection); err != nil {
		return nil, err
	}
	message := wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`45`), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s-deadlines", StoreEpoch: "e-deadlines", ConsentGeneration: 7, Scopes: []string{"kimi.account_usage.saved_login"}, Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.ProjectWithEvents(projection, nil, false, false, false, false, false, false, false, false, deadlines, display)}}}
	b, err := json.MarshalIndent(message, "", "  ")
	return append(b, '\n'), err
}

// apiAccountCapture is a DeepSeek API account built and validated by the real projector (D544): a
// CNY 36.00 balance watched up to 60.00 since its last top-up. The reader input also carries a stray
// window, which the projector must drop: an API account never has a quota window or a reset.
func apiAccountCapture(negotiated bool) ([]byte, error) {
	now := time.Date(2026, 12, 3, 5, 20, 0, 0, time.UTC)
	observed, fresh, since, resets := now.Add(-time.Minute), now.Add(time.Hour), time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC), now.Add(2*time.Hour)
	balance, peak, remaining := 36.0, 60.0, 60.0
	input := rows.Input{Now: now, ConsentGeneration: 7,
		Catalogue: []rows.CatalogueEntry{{ToolID: "deepseek", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "deepseek", State: rows.ConsentAllowed, Generation: 7}},
		Profiles:  []rows.ProfileState{{ToolID: "deepseek", ProfileKey: "deepseek", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &observed, WithinFreshness: true, FreshUntil: &fresh}},
		Accounts: []rows.AccountInput{{ToolID: "deepseek", ProfileKey: "deepseek", Source: "native:deepseek", Route: rows.RouteAPIKeyAPI,
			Credits: &rows.CreditsInput{Balance: &balance, Unit: "money", Currency: "CNY", Peak: &peak, PeakSince: &since},
			Windows: []rows.WindowInput{{Kind: "monthly", RemainingPercent: &remaining, ObservedAt: &observed, ResetsAt: &resets}}}},
	}
	projection := rows.Build(input)
	if err := rows.Validate(input, projection); err != nil {
		return nil, err
	}
	message := wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`44`), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s-api", StoreEpoch: "e-api", ConsentGeneration: 7, Scopes: []string{"deepseek.account_usage.api_key"}, Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.ProjectWithEvents(projection, nil, false, false, false, false, false, false, false, negotiated)}}}
	b, err := json.MarshalIndent(message, "", "  ")
	return append(b, '\n'), err
}

// retiredAccountCapture is built and validated by the real projector. Retirement
// preserves admitted accounts; it is not revocation or an unset grant.
func retiredAccountCapture() ([]byte, error) {
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	observed, fresh, resets := now.Add(-time.Minute), now.Add(time.Hour), now.Add(2*time.Hour)
	duration := int64(18000)
	remaining := 75.0
	input := rows.Input{Now: now, ConsentGeneration: 7,
		Catalogue: []rows.CatalogueEntry{
			{ToolID: "codex", Detected: true, ReaderExists: true, Retired: true},
			{ToolID: "claude", Detected: true, ReaderExists: true},
		},
		Consents: []rows.ConsentRecord{
			{ToolID: "codex", State: rows.ConsentAllowed, Generation: 7},
			{ToolID: "claude", State: rows.ConsentAllowed, Generation: 7},
		},
	}
	for _, tool := range []string{"codex", "claude"} {
		route := rows.RouteRuntimeRPC
		if tool == "claude" {
			route = rows.RouteSavedLoginAPI
		}
		input.Profiles = append(input.Profiles, rows.ProfileState{ToolID: tool, ProfileKey: tool, LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &observed, WithinFreshness: true, FreshUntil: &fresh})
		input.Accounts = append(input.Accounts, rows.AccountInput{ToolID: tool, ProfileKey: tool, Source: "native:" + tool, Route: route, PlanID: "pro", Windows: []rows.WindowInput{{Kind: "five_hour", DurationSeconds: &duration, RemainingPercent: &remaining, ObservedAt: &observed, ResetsAt: &resets}}})
	}
	projection := rows.Build(input)
	if err := rows.Validate(input, projection); err != nil {
		return nil, err
	}
	message := wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`31`), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s-retired", StoreEpoch: "e-retired", ConsentGeneration: 7, Scopes: []string{"claude.account_usage.saved_login", "codex.runtime_usage"}, Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.Project(projection)}}}
	b, err := json.MarshalIndent(message, "", "  ")
	return append(b, '\n'), err
}
