<!-- SPDX-License-Identifier: MIT -->
# Optional wire null audit

This inventory covers the 97 optional/nullable fields reachable from the production
wire roots, including shared rows. It audits the consumer, not just Go's pointer
representation. `null` tags describe the field's state model; required-key and
outcome/authorization constraints apply separately. In particular, a required
nullable response field does not become optional, and a credential field is legal
only for the permitted outcome.

The Go encoder inventory, generator rule and compiled Swift catalog test cover
every row below. Input declarations are also tied to production decoding/handler
tests in [optional_null_test.go](../appserver/optional_null_test.go). Output rows
are consumed by the generated DTO's actual `init(from:)`, then by the engine
client's [delivery path](../../../clients/swift/ModelPlanEngineClient/Sources/ModelPlanEngineClient/Delivery.swift)
and the store's typed `apply` path. They are not accepted as Go request parameters.
The compiled catalog mutates the capture for each output field through that
production decoder and checks normalization/preservation, including any required
key or authorization rejection.

## Inputs and RPC framing (11 fields)

| Field | Declaration | Actual consumer and observed rule | Regression evidence |
| --- | --- | --- | --- |
| CockpitQueryParams.RedBelow | forbidden | `cockpitParams` accepts an omitted default or one of the App's committed thresholds for a negotiated client; explicit null and unsupported values are rejected before admission. |
| CockpitData.SummaryMessage | forbidden | `ReadCockpit` emits the row summary key and arguments with displayMessagesV1. Its absence uses the existing bilingual summary. |
| DisplayMessageArgs.Tools | forbidden | `SummaryMessage` supplies the joined, localized tool names only for reading and action messages. |
| DisplayMessageArgs.Action | forbidden | `SummaryMessage` supplies the engine's localized next step only for action messages. |
| CockpitQueryParams.HiddenSubscriptions | forbidden | `cockpitParams` accepts at most 128 distinct references from a client that negotiated `cockpitVisibleScopeV1`; explicit null, malformed or repeated references and an unnegotiated parameter are rejected before admission. |
| CockpitEffortComparisons.HiddenSubscriptions | forbidden | The verified references the `all` scope leaves out. Omission means none was applied, so `all` holds every verified subscription. |
| SurfacesQueryParams.LastReads | forbidden | `surfacesParams` ([surfaces.go](../appserver/queries/surfaces.go)): omit when no successful dates are saved. Null is refused. |
| SurfacesQueryParams.Seen | forbidden | `surfacesParams` ([surfaces.go](../appserver/queries/surfaces.go)): absence means the host keeps no memory of good readings; an empty list is a memory that knows none. Null is refused. |
| Request.ID | forbidden | [frame.go:108](../appserver/frame.go#L108), `decodeRequest`/`validID`: absent notification ID is legal; explicit null is rejected. | `TestRequestNullPoliciesAtProductionDecoderAndDispatch`; compiled Swift catalog forbidden-null case. |
| Request.Params | distinct | [frame.go:98](../appserver/frame.go#L98) preserves raw absence/null. [frame.go:133](../appserver/frame.go#L133), `params[T]`, treats absent as `{}` but rejects null; a raw value must survive until method validation. | Same Go test dispatches both forms to `diagnostics/get`; `testOptionalRawRequestParamsRetainExplicitNull`. |
| ConsentGrantParams.StopHistory | coalesced | The grant handler and backend treat absence and null as an empty list. | Compiled catalog. |
| ConsentGrantParams.Forget | coalesced | [server.go:395](../appserver/server.go#L395), `validGrant`, and [shared_backend.go:248](../appserver/shared_backend.go#L248), `Grant`, receive the same empty list for absence/null; neither inspects raw presence. | `TestConsentOptionalNullsThroughGrantHandler`; compiled catalog. |
| ConsentGrantParams.Keychain | coalesced | Same grant path receives the same nil map for absence/null. Entries, when present, must be allow/deny; map absence/null authorizes no Keychain action. | Same Go test; compiled catalog and credential presence tests. |
| ConsentGrantParams.Partial | coalesced | Same grant path: absence, null and false all mean the grant is saved whole or not at all. | `TestPartialGrantReadsNothingForTheRefusedTool`, `TestOnlyAToolRefusalIsPartial`. |
| CredentialResult.AccessToken | forbidden | [credentials.go:27](../appserver/credentials.go#L27), `validCredential`, requires a nonempty token for `ok`. `credentialParams` rejects token-key presence for other outcomes, including null. Omission is legal only for non-success. | `TestCredentialSuccessOptionalNullsThroughHandler`, `TestCredentialNonSuccessNullPresenceMatchesSwiftAndSchema`; `testCredentialOptionalNullsRespectOutcomePresence`. |
| CredentialResult.ExpiresAt | coalesced | `credentialParams`/`validCredential`: for `ok`, absent/null both mean no expiry; a supplied expiry must be future. For non-success, any expiry-key presence is forbidden by the independent outcome rule. | Same paired Go/Swift outcome tests cover all six non-success outcomes, both keys, and success omission/null controls. |
| RefreshRequestParams.Scopes | coalesced | [refresh.go:92](../appserver/refresh.go#L92), `Request`, defaults a zero-length list to admitted view scopes. Absent/null both take that path. | `TestRefreshOptionalNullThroughHandler` exercises `Handler().Handle`, admitted defaults and offline deferral; compiled catalog. |
| PluginInstallParams.Offline | coalesced | [plugin.go:17](../appserver/plugin.go#L17), `PluginInstallHandler`, uses the decoded false value for absent/null. Neither overrides the server's own offline/read-only policy. | `TestPluginOptionalNullThroughHandler` compares fixed offline installation plans; compiled catalog. |
| HistoryQueryParams.Ref | forbidden | [queries/history.go:62](../appserver/queries/history.go#L62), `historyParams`, rejects raw null before admission/read; omission and empty string are accepted. | Declaration assertions in both `TestHistoryRejectsNullOptionalSelectors` and `TestHistoryAllowsOmittedOptionalSelectors`; ordinary executable `TestU3cHistorySelectorsRealBinary`; `testHistorySelectorsMatchHandlerOmissionAndNullRules`. |
| HistoryQueryParams.Cursor | forbidden | Same handler: raw null is invalid params before admission/read; omitted/empty means the first page. A nonempty cursor must authenticate against the query/session/fence. | Same Go handler, ordinary executable and Swift omission/null regressions. |

The history audit corrected two false coalesced declarations and generated Swift
rejection guards. It also found a pre-existing credential discrepancy: Go's typed
decoder discarded explicit null keys on non-success results, while the schema and
Swift rejected their presence. `credentialParams` now enforces the existing
schema/Swift rule before the operation can be consumed; rejected input leaves the
operation available for a valid result. AccessToken is therefore forbidden-null.
No credential content is logged or included in assertion messages.

## Outputs (79 fields)

Evidence references name the producer and the production decoder consuming each
field. `coalesced` means no third state is exposed: absence/null both produce the
same unavailable/empty optional state when key presence is permitted. The Go
encoder probe independently checks normalization. Publication's required nullable
containers and failure ID retain their required-key checks.

| Field | Declaration | Producer and consumer behavior |
| --- | --- | --- |
| CockpitDetails.Publication | forbidden | Omission means no verified publication; explicit null is not a publication. The producer never synthesizes one. |
| CockpitDetails.PublicationState | forbidden | The producer includes the view’s publication cache status with `cockpitPublicationStateV1`. Omission means the status is unavailable or was not negotiated; `absent`, `stale`, `rejected` and `current` are distinct reported states. The cockpit decoder rejects explicit null and malformed values, and preserves future string values as `.unknown`. |
| CockpitPublicationEffort.Multiplier | forbidden | Omission means no published multiplier; null is not a published value. The producer does not calculate one. |
| CockpitPublicationEffort.Ability | coalesced | Null is an unknown published ability, never zero. |
| CockpitPublicationEffort.Cost | coalesced | Null is an unknown published cost, never zero. |
| CockpitPublicationEffort.Time | coalesced | Null is an unknown published time, never zero. |
| CockpitPublicationEffort.Provisional | forbidden | Omission means the publication did not mark the effort provisional; explicit null is rejected. |
| CockpitPublicationModel.LineageID | forbidden | Omission means the publication gives the model no line; the producer never derives one. Explicit null is rejected. |
| CockpitPublicationModel.LineageStatus | forbidden | Omission means no published status; the producer passes only `current`, `older`, `preview` or `retired`. Explicit null is rejected. |
| CockpitPublicationModel.DefaultSelected | forbidden | Omission means not published, which is not `false`; explicit null is rejected. |
| CockpitPublicationModel.EarlierScore | forbidden | Omission means the publication has no earlier score for the model; the producer never synthesizes one. Explicit null is rejected. |
| CockpitEarlierScore.Effort | coalesced | Null or absent means the publication does not know the effort level; no level is assumed. |
| CockpitData.Details | coalesced | The cockpit producer omits this field without `cockpitDetailsV1`; absence/null both mean unavailable, never an empty details projection. |
| CockpitSubscriptionDetails.Credits | coalesced | The admitted producer uses null for unknown credits; generated decoding preserves that as no reading. |
| CockpitResetCount.Count | coalesced | Null is an unknown count, distinct from zero; required-key validation is separate. |
| CockpitResetCount.ExpiresAt | coalesced | Null means no known expiry; expired cards are withheld by the producer. |
| CockpitCredits.Balance | coalesced | Null is unavailable balance, distinct from a reported zero. |
| CockpitToday.GenerationTps | coalesced | Null means insufficient or unavailable eligible observations; it never becomes zero. |
| CockpitDetails.PublishedModels | forbidden | Omission means not negotiated or nothing published; explicit null is rejected. |
| CockpitDetails.Forecasts | forbidden | Omission means not negotiated or nothing to report; explicit null is rejected. |
| RowsProjection.Forecasts | forbidden | Omission means not negotiated; explicit null is rejected. |
| RowsProjection.PublicationState | forbidden | The rows producer supplies the same negotiated cache status as cockpit details. Omission means the status is unavailable or was not negotiated. The generated rows decoder rejects explicit null, preserves future strings as `.unknown`, and drops a malformed non-string value so valid rows survive. A missing or unknown status supplies no evidence that the cache is current. |
| RowsProjection.Unread | forbidden | Omission means not negotiated. A negotiated empty set contains `records: []`. |
| RowsProjection.DesktopNotices | forbidden | Omission means the client did not negotiate `desktopNoticesV1` or has not sent `desktopNotices/configure`. A configured empty set (`[]`) cancels every earlier notice; explicit null is rejected. |
| DesktopNotice.WindowID | forbidden | `desktopNoticeCandidates`: the extra-reset card ID or the quota window ID; omitted for a stale-data notice, which concerns the whole subscription. |
| DesktopNotice.ExpiresAt | forbidden | `desktopNoticeCandidates`, `add`: the end of the notice's eligibility; omitted when the notice has no end. |
| DesktopNotice.UsedPercent | forbidden | `desktopNoticeCandidates`: present only for forecast notices, from the shared pace rule. |
| DesktopNotice.DaysBegun | forbidden | `desktopNoticeCandidates`: present only for weekly forecast notices. |
| DesktopNotice.RunsOutAt | forbidden | `desktopNoticeCandidates`: present only for forecast notices with a trusted run-out time. |
| CockpitCycleShare.Model | coalesced | Null means no verified publication ID; the local string never crosses. |
| CockpitCycleShare.Effort | coalesced | Null means an unknown or default effort. |
| CockpitForecast.RunsOutAt | coalesced | Null means no run-out before the reset is forecast; it is never a past or invented moment. |
| WindowForecast.RunsOutAt | coalesced | In-process only (the field is not on the wire); nil matches the cockpit field. |
| CockpitSession.SubscriptionRef | coalesced | Null means no verified session binding; present identity remains strictly validated and is never inferred from a source-wide account. |
| CockpitSession.Effort | coalesced | Null means an unreported or unsupported effort. |
| CockpitSession.ProjectLabel | coalesced | Null means no permitted local label; the producer honors the project-label switch. |
| CockpitSession.Rate | coalesced | Null means insufficient or unavailable samples, not zero throughput. |
| Envelope.Scopes | coalesced | [server.go:228](../appserver/server.go#L228), `envelope`, emits optional scopes. Generated `WireEnvelope.init(from:)` maps absent/null to nil; empty scopes grant no private permission. |
| ErrorContext.StoreEpoch | coalesced | [server.go:213](../appserver/server.go#L213), `errorMessage`; generated `WireErrorContext` returns nil for absent/null. Delivery observes a floor only with both epoch and generation. |
| ErrorContext.ConsentGeneration | coalesced | Same error and delivery path: absent/null cannot advance the floor. |
| Failure.ID | coalesced | `errorMessage` emits an ID or required null ID; generated `WireFailure` treats null as no correlated request. Required-key validation is separate from its nil state. |
| ConsentScope.Keychain | coalesced | [shared_backend.go:162](../appserver/shared_backend.go#L162), `buildView`, builds facts. Generated `WireConsentScope` returns nil for absent/null; the credential intent path requires an explicit allow choice. |
| ConsentScope.Disabled | coalesced | Same facts producer; generated `disabledReason` absent/null both yield no disabled reason. Unknown display reasons retain the existing tolerant behavior. |
| ConsentScope.HistoryKept | coalesced | Absence and null both mean no saved usage is reported as kept. | Compiled catalog. |
| ConsentFacts.ReaderRoutes | coalesced | [shared_backend.go](../appserver/shared_backend.go) supplies optional presence and admission metadata. Missing or null means no route diagnostics from this engine. It grants no permission, and the existing scope confirmation remains required. |
| ConsentFacts.FirstRunUsage | coalesced | [shared_backend.go:506](../appserver/shared_backend.go#L506) attaches the Go-owned disclosure. In the first-run Settings view, omission and null both mean no engine-provided usage copy, and neither grants consent. |
| FirstRunUsage.AfterDone | coalesced | [first_run_usage.go](../appserver/first_run_usage.go) includes the background-import paragraph only when at least one offered scope can import history. The first-run view renders its ordinary small print for omission or null. |
| ConsentReceipt.CommittedGeneration | coalesced | [shared_backend.go:248](../appserver/shared_backend.go#L248), `Grant`, emits the committed generation or null. `WireConsentReceipt`/Delivery require a generation for committed receipts; absent/null both fail that contextual check, and neither creates a fabricated generation. |
| ConsentReceipt.CleanupPending | coalesced | Same grant producer; `WireConsentReceipt` returns nil for absent/null, with no pending cleanup entries. |
| ConsentReceipt.Refused | coalesced | Same grant producer, for a partial grant only; `WireConsentReceipt` returns nil for absent/null, with no refused tool named. |
| Diagnostics.RefreshDecisions | forbidden | Omission means capability not negotiated; null or malformed data is rejected. |
| Diagnostics.LastErrorClass | coalesced | [server.go:382](../appserver/server.go#L382), diagnostics reply; `WireDiagnostics` absent/null both mean no last-error class. |
| ScopeDiag.LastRead | coalesced | [shared_backend.go:191](../appserver/shared_backend.go#L191), diagnostics projection; `WireScopeDiag` absent/null both yield no timestamp. |
| ScopeDiag.NextDueAt | coalesced | Same projection/decoder: absent/null both yield no scheduled timestamp. |
| RefreshRequestParams.Member | forbidden | Omission selects the legacy scopes form; null is rejected. |
| MemberRefreshResult.NotBefore | forbidden | Omission means no trustworthy deadline; null is rejected. |
| MemberRefreshResult.Reason | forbidden | Omission means a started result; null is rejected. |
| RefreshScheduled.DisabledReason | coalesced | [refresh.go:114](../appserver/refresh.go#L114), `Request`, attaches a reason only for deferral. `WireRefreshScheduled` absent/null both yield no reason. |
| HistoryItem.Model | coalesced | [queries/history.go:155](../appserver/queries/history.go#L155), page construction; generated `WireHistoryItem` absent/null mean unknown model, never a manufactured model label. |
| HistoryItem.Tokens | coalesced | Same page/decoder: absent/null are unavailable, not numeric zero. |
| HistoryItem.Window | coalesced | Same page/decoder: absent/null both mean no window label. |
| HistoryItem.Value | coalesced | Same page/decoder: absent/null are unavailable, not numeric zero. |
| HistoryPage.NextCursor | coalesced | [queries/history.go:156](../appserver/queries/history.go#L156), only encodes a cursor for a next position. `WireHistoryPage` absent/null both mean no next cursor. |
| HistoryImportSource.Reason | forbidden | [history_import.go](../../cmd/modelplan/history_import.go#L272), `importEngine.run`, forwards the incomplete import reason and omits the empty string. `WireHistoryImportSource.init(from:)` rejects explicit null before decoding. An omitted key or a value of the wrong type yields nil. For an incomplete source, `HistoryImportText.line` shows the generic message when the reason is missing or unrecognised. | `testEveryOptionalFieldOmittedNullAndWrongType` and `testEveryDeclaredOptionalNullPolicyThroughProductionDecoder` cover the generated capture. |
| HistoryImportStatus.Revision | coalesced | [history_import.go](../appserver/history_import.go), `ImportController.status`, always encodes the process counter (settled runs and removals). An older engine omits it; `WireHistoryImportStatus` absent/null both mean no reported revision, and the cockpit coordinator then treats every settled status as a possible new completion. |
| PublicationResult.PublishedAt | coalesced | [queries/publication.go:85](../appserver/queries/publication.go#L85), public projection conversion; `WirePublicationResult` requires the key, accepts null as no date. It does not expose an absent state. |
| PublicationResult.SelectionRevision | distinct | Same conversion preserves raw published JSON. `WirePublicationResult` uses key presence to distinguish nil, `.null`, and value; the store retains the typed result. `TestSelectionRevisionPresenceRegression`/the wire encoder probes and `testSelectionRevisionPreservesAbsenceNullAndString` guard preservation. |
| PublicationResult.Multipliers | coalesced | Same conversion; `WirePublicationResult` requires this nullable container. Null is unavailable; absent fails its independent required-key guard. |
| PublicationResult.MultiplierHorizon | coalesced | Same projection and required-nullable decoder rule; no extra absent state is exposed. |
| PublicationResult.PlanMetering | coalesced | Same projection and required-nullable decoder rule; no extra absent state is exposed. |
| PublicationCapability.Reason | coalesced | Same publication capability projection; generated `WirePublicationCapability` absent/null both mean no reason text. |
| rows.Name.UserAuthored | coalesced | [catalogue.go:85](../rows/catalogue.go#L85), declared-name projection; `RowsName` absent/null both have no authorship marker. |
| rows.NextStep.AvailableAt | coalesced | [build.go:367](../rows/build.go#L367), `nextStep`; `RowsNextStep` absent/null both have no availability timestamp. |
| rows.NextStep.DisabledReason | coalesced | Same projection/decoder: absent/null both have no disabled reason. |
| rows.NextStep.Hint | forbidden | [hints.go](../rows/hints.go), `toolHint` (D232); absent means the tool has no compiled command for this cause, never null. |
| rows.Hint.SignInCommand | forbidden | Same table; absent means no sign-in command for this cause. |
| rows.Hint.InstallCommand | forbidden | Same table; absent means no install command (Kiro has a URL only). |
| rows.Hint.InstallURL | forbidden | Same table; absent means no install page. |
| rows.Row.VendorKey | coalesced | [build.go:168](../rows/build.go#L168), row construction and expiry latching at lines 288–304; `RowsRow` absent/null both have no vendor key. Row authorization validation remains mandatory. |
| rows.Row.NextStep | coalesced | Same projection/decoder: absent/null both have no action. |
| rows.Row.ExpiresAt | coalesced | Same projection/decoder: absent/null both have no expiry. |
| rows.Row.StateAfterExpiry | coalesced | Same projection/decoder: absent/null both have no expiry-state override. |
| rows.ExpiryState.NextStep | coalesced | [build.go:304](../rows/build.go#L304), expiry-latch projection; `RowsExpiryState` absent/null both have no post-expiry action. |
| rows.ResetArrival.ArrivedAt | forbidden | Only an arrived reading carries a time. |
| rows.ResetEvent.Arrivals | forbidden | Omission means local arrival is unknown or unavailable to this client. |
| rows.ResetEvent.Kind | coalesced | Absent/null both mean an older producer; the App reads it as a direct reset. |
| rows.ResetEvent.ConfirmedAt | coalesced | Absent/null both mean no confirmation time; the App falls back to the event's publishedAt. |
| rows.ResetEvent.ConfirmedAtBasis | coalesced | Absent/null both mean the basis is unstated; the App shows the time without a qualifier only for published or observed. |
| rows.ResetEvent.Confirms | coalesced | An absent or null confirmation reference yields no reference; the producer drops confirmations without an eligible reference. |
| rows.ResetEvent.PlanIDs | coalesced | Absent/null both mean no published structured plan links; no plan is inferred. |
| rows.ResetEvent.Schedule | coalesced | Absent/null both mean no published schedule. |
| rows.ResetSource.Links | coalesced | Absent/null both mean no typed source links; only policy-admitted links are published, and a failing candidate is omitted without dropping the event. |
| rows.ResetSource.URL | coalesced | Absent/null both mean no source link; only producer-approved links can be emitted. |
| rows.Account.SubscriptionRef | coalesced | [values.go:56](../rows/values.go#L56), `buildAccounts`; `RowsAccount` absent/null both have no subscription reference; present references still validate. |
| rows.Account.Activity | coalesced | `rows.buildAccounts` publishes admitted per-session activity only for its verified account. Generated `RowsAccount.init(from:)` normalizes absent/null or malformed optional lists to nil. `EngineDockContentProvider` then has no working evidence; valid lists still require matching member/binding, phase and record/expiry times, never a provider or peer-rate fallback. Generated capture mutations and `NormalEntryActivityTests` cover absent, working, stale, mismatched, expiry and lifecycle behavior. |
| rows.AccountActivity.SubagentAt | forbidden | [validate.go](../rows/validate.go), `validActivityWindow`: ordinary turns omit the child write time. `RowsAccountActivity` rejects explicit null and treats a malformed timestamp as missing. Without the child time the Dock uses the ordinary phase deadline. |
| rows.Account.AccountLocator | coalesced | Same projection/decoder: absent/null both have no account locator; present locators still validate. |
| rows.Account.Credits | coalesced | Same projection/decoder: absent/null both have no credit reading. |
| rows.Account.ObservedAt | coalesced | Same projection/decoder: absent/null both have no observation timestamp. |
| rows.Account.FreshUntil | coalesced | Same projection/decoder: absent/null both have no freshness deadline. |
| rows.Account.LastFailure | coalesced | Same projection/decoder: absent/null both have no recorded failure. |
| rows.Plan.Name | coalesced | [catalogue.go:81](../rows/catalogue.go#L81), `planValue`; `RowsPlan` absent/null both have no plan name. |
| rows.Credits.Balance | coalesced | [values.go:77](../rows/values.go#L77), credit projection; `RowsCredits` absent/null both have unavailable balance, not zero. |
| rows.Account.Kind | forbidden | [values.go](../rows/values.go), `buildAccounts` (D544): "api" for a pay-as-you-go API account, absent for a subscription ("subscription" is accepted and means the same); sent only with `apiAccountsV1` (wire.project). Never null; an unknown value decodes to `.unknown` and the app treats the account as a subscription. |
| rows.Credits.Baseline | forbidden | [values.go](../rows/values.go), API money projection (D544): the watched since-top-up peak; absent when unknown or not positive (no denominator, Pulse `DeepSeekBaseline.usedFraction`), never null or zero. |
| rows.Credits.BaselineSince | forbidden | Same projection: when the baseline peak was seen; absent when unknown, never null. |
| rows.Credits.Currency | forbidden | [values.go](../rows/values.go), money projection; absent means the reader reported no currency (the app says so), never null. |
| rows.Row.RefreshNotBefore | coalesced | Omitted when the capability or live grant is absent; null means the budget deadline is unknown. |
| rows.Account.RefreshNotBefore | coalesced | Omitted when the capability or live grant is absent; null means the member deadline is unknown. |
| rows.Account.SourceDetail | forbidden | `rows.buildAccounts` sets it only for a reviewed lane (`safeSourceDetail`: "cli", D563 agy CLI); absent means the route alone names the source. Null is refused; an unknown value decodes to nil and the label falls back to the route. Display only: `EngineAccountMemberCatalogue` keys members by row and route, never by this field (`AntigravityAgySourceDetailTests`). |
| rows.Window.Source | forbidden | Omission means provenance unavailable; null or malformed data is rejected. |
| rows.Window.ModelScope | forbidden | Omission means plan-wide; explicit null or a malformed object is rejected rather than interpreted as plan-wide. |
| rows.Window.Full | forbidden | Omission means the limit cannot run over (or the engine did not say); explicit null is rejected. A malformed value reads as absent, so the window shows as used up rather than as overage. |
| rows.Window.UsedCredits | coalesced | [quota.ts](../../desktop/cockpit/src/display/quota.ts), absent or null means no monthly amount. |
| rows.Window.MCPRemaining | coalesced | [quota.ts](../../desktop/cockpit/src/skins/te/pages/quota.ts), absent or null keeps the percentage. |
| rows.Window.DurationSeconds | coalesced | [values.go:160](../rows/values.go#L160), `buildWindows`; `RowsWindow` absent/null both have no duration. |
| rows.Window.RemainingPercent | coalesced | Same projection/decoder: absent/null both are unavailable, not zero percent. |
| rows.Window.ResetsAt | coalesced | Same projection/decoder: absent/null both have no reset timestamp. |
| rows.Window.ExpiresAt | forbidden | [values.go](../rows/values.go), `buildWindows`: when a one-time grant lapses; sent only with `windowExpiryV1` (wire.project). Absent for every window that refills and for a grant without a known date; explicit null is rejected. |
| rows.Window.ObservedAt | coalesced | Same projection/decoder: absent/null both have no observation timestamp. |
| rows.Window.ValidUntil | coalesced | Same projection/decoder: absent/null both have no validity deadline. |
| rows.Window.DisplayUntil | forbidden | [deadlines.go](../rows/deadlines.go), `windowDisplayEnd` (Q1): the earlier of the reset and the producer's retention ceiling for this window's own observation; sent only with `windowDeadlinesV1` (wire.project). Absent means no deadline is known; null is refused. |
| rows.Window.DisplayEnds | forbidden | Same projection (Q1): "reset" or "retention", the clock that set DisplayUntil; absent exactly when DisplayUntil is. An unknown value decodes to `.unknown`. |
| rows.Window.NextChangeAt | forbidden | Same projection (Q1), `windowNextChange`: the next stale hint, validity end or display deadline after the snapshot; absent when none is scheduled or nothing is shown. |
| rows.Credits.ObservedAt | forbidden | [values.go](../rows/values.go), `buildAccounts` (Q1): when the balance was read; absent when unknown; sent only with `windowDeadlinesV1`. |
| rows.Credits.DisplayUntil | forbidden | Same projection (Q1), `creditsDisplayUntil`: the balance's own retention ceiling, independent of every window; absent when unknown. |
| rows.Account.NextChangeAt | forbidden | Same projection (Q1), `accountNextChange`: the earliest clock-only change of anything the account shows; the client asks for a new snapshot then. Absent when none is scheduled. |
| rows.Row.QuotaDisplay | forbidden | [quota_display.go](../rows/quota_display.go), `attachQuotaDisplays` (Q2): the verdict of a row with no account; absent when the row has accounts, and without `quotaDisplayV1`. |
| rows.Row.LocalUsage | forbidden | [history_state.go](../localusage/history_state.go), `UsageState` (#2991): absent for a tool whose figures come from the history ledgers, and without `localUsageV1`. Null is refused. |
| rows.Reason.LastCause | forbidden | [build.go](../rows/build.go), `neverReadReason` (#3001): the last cause of a paused `never_read` row; absent on every other row and without `lastCauseV1`. Null is refused. |
| rows.Reason.Class | forbidden | [mapping.go](../rows/mapping.go), `outcomes` (#3313): what the cause asks of the user; absent without `causeFactsV1`. Null is refused. |
| rows.Failure.Class | forbidden | [causes.go](../rows/causes.go), `explainFailures` (#3313): the class of the account's own cause; absent without `causeFactsV1`. Null is refused. |
| rows.Failure.Text | forbidden | Same projection (#3313): the sentence of that cause for this tool; absent without `causeFactsV1`. Null is refused. |
| rows.Failure.Action | forbidden | Same projection (#4196) with the recovery action of this failure. |
| rows.Failure.NextStep | forbidden | Same projection (#3313): the one thing to do about it; absent without `causeFactsV1`. Null is refused. |
| rows.Account.QuotaDisplay | forbidden | Same projection (Q2): the account's verdict timeline, never empty; absent only without `quotaDisplayV1`. Null is refused. |
| rows.Account.WidgetRefill | forbidden | [widget_refill.go](../appserver/widget_refill.go), `widgetRefills.apply` (P2-48): one confirmed refill of the shown window, a one-shot cue keyed by its observation time; absent without `widgetRefillV1` and whenever nothing was confirmed. Null is refused; a malformed cue is dropped and the bar is updated directly. |
| rows.WidgetRefill.FromEmpty | forbidden | [widget_refill.go](../appserver/widget_refill.go): present only when the shown window reset and the display moved to another window. Omission means the fill starts from the bar as drawn; null is refused; a malformed value reads as absent. |
| rows.QuotaDisplay.Conclusion | forbidden | [quota_conclusion.go](../rows/quota_conclusion.go), `conclude` (#4253): absent for a subscription that cannot be read or has no quota value, for an API account and without `quotaConclusionV1`. Null is refused. |
| rows.Account.QuotaConclusionPreview | forbidden | `quotaPreview` (#4253): absent when nothing later differs from the present conclusion, and without `quotaConclusionV1`. Null is refused. |
| rows.QuotaConclusion.Reason | forbidden | `statement` and `cannotTell` (#4585): present only for `cannot_tell`, as `just_reset` or `too_few_readings`. |
| rows.QuotaConclusion.ModelCount | forbidden | `conclude` (#4585): the number of distinct exhausted models for `model_used_up` alone. |
| rows.QuotaConclusion.PayAsYouGo | forbidden | `conclude`: true only for a used-up quota whose further use is billed. Omission means false. |
| rows.QuotaConclusion.WindowID | forbidden | `conclude` and `statement`: for `cannot_tell`, present only with `just_reset` to name the renewed window. |
| rows.QuotaConclusion.ReturnsAt | forbidden | `conclude`: the named window's reset; absent when unknown and for `cannot_tell`. |
| rows.QuotaConclusion.RunsOutAt | forbidden | `conclude`: present with `runs_out` alone. |
| rows.QuotaConclusion.Span | forbidden | `conclude`: present with `runs_out` alone. |
| wire.CockpitHistory.QuotaDays | forbidden | [cockpit_quota_days.go](../../cmd/modelplan/cockpit_quota_days.go), `cockpitQuotaDays` (#4253): absent without `cockpitQuotaDaysV1`. |
| wire.CockpitQuotaDay.Today | forbidden | Same: present and true on today's date alone. |
| wire.CockpitQuotaDay.UsedPercent | forbidden | Same: present for `complete`, `since` and `nothing_used` alone. |
| wire.CockpitQuotaDay.Since | forbidden | Same: present for `since` alone. |
| rows.QuotaDisplay.From | forbidden | Same projection (Q2), `quotaTimeline`: absent on the first entry, which holds at the snapshot. |
| rows.QuotaDisplay.Events | forbidden | `WithDisplayEvents` attaches complete candidate lists only for a negotiated cockpit display. Omission uses the common timeline adapter. |
| rows.DisplayEventCandidate.WindowID | forbidden | `displayEvents` omits the window on an account-wide restoration or published reset. |
| rows.DisplayEventCandidate.DateOnly | forbidden | `displayEvents` sets true only for a publication with date precision. Omission means a timed event. |
| rows.QuotaDisplay.AvailabilityNotice | forbidden | `quotaAvailabilityNotice`: absent when the account is usable or awaiting consent. |
| rows.QuotaAvailabilityNotice.ShowWithAvailable | forbidden | `quotaAvailabilityNotice`: omission keeps the available list ahead of the notice. |
| rows.QuotaAvailabilityNotice.Detail | forbidden | `quotaAvailabilityNotice`: present for expired readings and describes the next successful read. |
| rows.QuotaDisplay.Headline | forbidden | `quotaHeadline` (#3206): absent when the card shows a plan window, or has no value to show. |
| rows.QuotaDisplay.Balance | forbidden | `quotaBalance` (#3289): the wallet of a pay-as-you-go account in finished words; absent on any other account and without a money balance to show. |
| rows.QuotaDisplay.LimitingWindowID | forbidden | Same projection (Q2), `decideQuota`: absent when no plan-wide window limits the user. |
| rows.QuotaDisplay.TightestWindowID | forbidden | Same projection (Q2), `fillQuotaCells`: absent when neither cell holds a usable window. |
| rows.QuotaCell.WindowID | forbidden | Same projection (D794): absent when the group has no plan-wide window. |
| rows.QuotaCell.Scoped | forbidden | Same projection (D794): omission means the window is plan-wide. |
| rows.QuotaCell.PlanWindowID | forbidden | `fillQuotaCells` (#3278) supplies the underlying plan column only when a narrower scope takes the cell. |
| rows.QuotaWindowDisplay.Conclusion | forbidden | `quotaTimelineHeld` (#4585): present for a shown plan window with a subscription conclusion. Omitted without `quotaDisplayV1` and `quotaConclusionV1`. |
| rows.QuotaWindowDisplay.RunsOutAt | forbidden | Same projection (Q2): present only for a trusted early run-out. |
| Surfaces.NextChangeAt | forbidden | [surfaces.go](../surfaces/surfaces.go), `Build` (P2-31): the first instant at which any drawn text, mark or lamp changes by the clock; absent when nothing is scheduled. |
| SurfaceSubject.ResetEventID | forbidden | Same producer, `conclusion` (#4487): present for the chosen announcement or conditional deadline. Absent for other conclusions and older engines. |
| SurfaceRow.VendorKey | forbidden | Same producer, `base`: absent for a tool without a vendor mark and on "+N" and "add". |
| SurfaceRow.Reason | forbidden | [surfaces.go](../surfaces/surfaces.go), `base`: only a subscription has a reading reason. |
| SurfaceRow.PlanIsAge | forbidden | Same producer, `glanceRow` (#3639): present when the dense Glance puts a kept reading's age in Plan. Absent on other rows and from older engines. |
| Surface.RangeDays | forbidden | Same producer, `Build` (#2967): 7 or 30, always present on the Glance; absent on the widget, on the offline rows and from an engine before it, which means seven. |
| Surface.Columns | forbidden | Same producer, `columns` (#2967): the two column titles of the Glance; absent on the widget, on the offline rows and from an engine before it. |
| SurfaceRow.Bar | forbidden | Same producer: absent when the row has no percentage (consent, failed, wallet, "+N"). |
| SurfaceRow.Short | forbidden | Same producer, `cell` (#2967): absent when the subscription has no quota of a day or less, when the row shows no quota, and on the widget. |
| SurfaceRow.Long | forbidden | Same producer, `cell` (#2967): absent when the subscription has no weekly, monthly or other longer quota, when the row shows no quota, and on the widget. |
| SurfaceCell.Bar | forbidden | Same producer, `cell` (#2967): always sent with a quota; the client accepts its absence. |
| SurfaceRow.Tile | forbidden | [widget.go](../surfaces/widget.go), `tile` (#3272): present on every widget row; absent on the Glance and from an engine before it. |
| SurfaceRow.Reset | forbidden | Same producer, `widgetRow`: absent on the Glance, without a known reset and on tiles that name no reset. |
| SurfaceRow.NeedsUser | forbidden | Same producer, `mustAct`: omission means the user has nothing to do. |
| SurfaceRow.SpokenPlain | forbidden | Same producer, `widgetRow`: absent on the Glance and on a tile without a number. |
| SurfaceRow.RunningUntil | forbidden | Same producer, `running`: present only for verified activity of a fresh account. |
| SurfaceCard.MainWindowID | forbidden | [hover.go](../surfaces/hover.go), `hover` (#3278) omits the large bar's window when there is no quota to draw. |
| SurfaceCard.HoverReserve | forbidden | Same producer, `hoverReserve`: absent without an admitted banked reset or credit balance. |
| SurfaceWindow.WindowID | forbidden | [widget.go](../surfaces/widget.go), `card` (#3278) identifies the window in a card. The Glance's single view omits it. |
| SurfaceWindow.RemainingFraction | forbidden | Same producer, `card` (#3278) sends the continuous fill on the card, absent from the Glance's segmented bars. |
| SurfaceWindow.DetailOnly | forbidden | Same producer, `card`: true only for the MCP count of a hover card; omission means a quota. |
| SurfaceWindow.Second | forbidden | [hover.go](../surfaces/hover.go), `secondLine`: absent without a second line and on the Glance. |
| SurfaceWindow.Hover | forbidden | Same producer, `hoverWindow`: only a hover card uses the narrow headings. |
| SurfaceHoverLine.Age | forbidden | [hover.go](../surfaces/hover.go), `hoverWindow`: a retained window carries its own read age for a pinned card. |
| SurfaceRow.Lane | forbidden | [strip.go](../surfaces/strip.go), `lane`: present on every Glance row with a member; absent on the widget, "+N", "add" and a tool without a member. |
| SurfaceBand.Until | forbidden | Same producer: absent on the last band, which runs to the right edge. |
| SurfaceDay.At | forbidden | Same producer, `days`: absent on the first label, which stands at the moment now. |
| SurfaceBar.Needle | forbidden | Same producer, `bar`: absent when the reset is unknown. |
| rows.RowsSummary.NextStep | coalesced | [build.go:435](../rows/build.go#L435), `summary`; `RowsRowsSummary` absent/null both have no summary action. |
| InitializeParams.Signals | forbidden | [types.go](../appserver/wire/types.go), client to engine only: omission means the app saw no wake or network loss before this engine started. The engine refuses an invalid signal with `invalid_params`. |
| InitializeParams.DoNotRead | forbidden | [types.go](../appserver/wire/types.go), client to engine only: omission means nothing is hidden in the app, so everything is read. The engine refuses an invalid list with `invalid_params`. |
| RowsProjection.ResetEvents | forbidden | Omission means the source is unavailable; an empty array is known empty. Explicit null or a malformed array is rejected. |
| ReaderKeyResult.Refused | forbidden | [readerkey.go](../appserver/readerkey.go), engine to client only: omission means the saved key is not known to be refused (or an engine that does not say), so the app shows no refusal. |
| ReaderKeyResult.Unusable | forbidden | [readerkey.go](../appserver/readerkey.go), engine to client only: omission means the saved entry is not known to hold no usable key (or an engine that does not say), so the app keeps the wording of a refused key. |
| CockpitUsageSession.TitleOrigin / TokenShares / LastModel / SameMinuteNumber | forbidden | [cockpit_usage.go](../../cmd/modelplan/cockpit_usage.go), engine to client only: omission means an older engine, or nothing to say (labels off, no known model, a session alone in its minute). The row is shown without them. |
| CockpitTokenShare.Percent | forbidden | Omission means the share is not a stated percent; State says why. |
| CockpitLastModel.Model / ModelDisplay / Approx / Effort / Fast | forbidden | Omission means not known, not a fallback, not reported and not in fast mode; at least one of Model and ModelDisplay is present. |
| ReaderKeyResult.SavedGeneration | forbidden | [readerkey.go](../appserver/readerkey.go), engine to client only: omission means the record of the saved key cannot be read (or an engine that does not say), so the app keeps both keys of an unconfirmed save. |

The output DTO implementations are generated together in
[Generated.swift](../../../clients/swift/ModelPlanWire/Sources/ModelPlanWire/Generated.swift).
The compiled `testEveryDeclaredOptionalNullPolicyThroughProductionDecoder` uses
all capture roots to exercise the real initializers, not a substitute decoder.
The row semantic-recovery tests additionally verify that malformed/unauthorized
rows become safe placeholders and cannot retain accounts or private optional data.

No additional null/absence state mismatch was found in the remaining output
consumers. This inventory is a source-backed audit, not a claim that a type-only
encoder probe can prove handler semantics for future fields.

| ResetCards.Count | coalesced | Null represents an unknown count; the key remains required. |
| ResetCardItem.ExpiresAt | coalesced | Null represents no known expiry; it does not invent a deadline. |
