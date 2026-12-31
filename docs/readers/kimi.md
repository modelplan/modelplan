<!-- SPDX-License-Identifier: MIT -->
# Kimi Code reader card

- Vendor source: [Kimi CLI usage@9ab1286b](https://github.com/MoonshotAI/kimi-cli/blob/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82/src/kimi_cli/ui/shell/usage.py) and [Kimi CLI auth@9ab1286b](https://github.com/MoonshotAI/kimi-cli/blob/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82/src/kimi_cli/auth/oauth.py); source evidence, not a frozen endpoint guarantee.
- References compared: [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Kimi/KimiUsageFetcher.swift) (MIT), [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/kimi-code.md) (Apache-2.0).
- Reviewed ModelPlan artifact: `670fe9e7f9c2ac44ec64ac22e647b3baac73f11e`; [kimi.go](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi.go); [fixed HTTP pins](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/readers/request_set.go). Public-source review only, 2026-10-29.
- Scope: `kimi.account_usage.api_key` and `kimi.account_usage.saved_login` (separate grants). Local history and other access classes do not grant this account route.
- Status: card/evidence inventory, not a catalogue enablement or owner-shaped acceptance. This docs change enables no source and changes no consent/default.

## Data

### Local history

The separate local history grant covers the legacy CLI and Kimi Code session logs. The reader uses an absolute `KIMI_CODE_HOME` for the Code store when configured. The existing `KIMI_DATA_DIR` list takes precedence over both default stores. Migrated copies pair one for one by second and token counts, preferring the copy with a model. [Pulse store discovery](https://github.com/qunqin24/Pulse/blob/bdbd4ca0/Sources/Pulse/Usage/SpendAgent.swift#L448-L452) and [request pairing](https://github.com/qunqin24/Pulse/blob/bdbd4ca0/Sources/Pulse/Usage/KimiCLIStore.swift#L66-L70)

Missing additive counters contribute zero. Invalid counts discard the turn. Overflow in a turn or the combined history marks coverage partial and the reader continues with later turns. A recorded legacy total can leave output unknown. The Pulse fixtures exercise both stores, invalid counts and overflow in `kimi_reference_test.go`. [Pulse validation](https://github.com/qunqin24/Pulse/blob/0a220151/Sources/Pulse/Usage/KimiCLIStore.swift#L160-L197)

Supported legacy usage/limit counters and explicit five-hour, seven-day, monthly and other duration/ratio windows. Preserve provided reset times, native counts and duration labels; do not invent request units, a model, MCP quota, cash balance or unlimited entitlement.

- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Kimi/KimiUsageFetcher.swift): Supports key, saved-login/device and optional web paths. Usage/schema and credential layout are compared; custom-host/web/session/refresh behaviors are not adopted.
- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/kimi-code.md): Uses a user-configured key for the China usages GET and its usage/limits fields. Its duration and concurrency notes do not justify guessing a window length or presenting parallelism as quota.

### Pulse reference watch (#4198)

Compared the Kimi provider, session reader and supporting changes through [Pulse@64754ef5](https://github.com/qunqin24/Pulse/tree/64754ef541c2959e452a954d1290eaa4a437ae5a) against ModelPlan `1ba500fa9456c7c8676dfad2dcc1740d18162a13`. The local review continues from `0a220151`. The quota comparison also covers the earlier monthly change. The Rust implementations preserve the Swift inputs. No reader change is needed.

| Pulse commit | Comparison |
| --- | --- |
| [6332483e](https://github.com/qunqin24/Pulse/commit/6332483e526f2bf2661ce33e8e0c9083f8ffaa00) | `Sources/Pulse/Providers/KimiCodeUsageService.swift:139–155` displays separate Code and Total months. Both key and login use `parseKimi` in `cli/internal/quota/kimi.go:223–254`. It already reads the total and the shorter pools. Code overlaps Total, so a Code-only ratio cannot stand in for the total. |
| [1af06c4e](https://github.com/qunqin24/Pulse/commit/1af06c4e5d283d44cdcdd31b7e76dffcec4657bf) | Comment cleanup in `Sources/Pulse/Usage/KimiCLIStore.swift:138–163` and `Sources/Pulse/Providers/KimiCodeUsageService.swift:4–25`. No decoding change. |
| [4d3fcfc1](https://github.com/qunqin24/Pulse/commit/4d3fcfc1c2b3913e457782cac61bed856921b44d) | `KimiCodeUsageService.swift:59–64` uses the injected clock. `cli/internal/quota/kimi.go:120–145,391–405` already uses the caller's observation time on both routes. |
| [bffe26db](https://github.com/qunqin24/Pulse/commit/bffe26db8d787c4853836e4fa2ce34b37903040b) | `core/crates/pulse-providers/src/providers/kimi_code.rs:84–120,139–258` ports the China key GET, status handling and window parsing. ModelPlan already selects one host and refuses redirects in `cli/internal/quota/kimi.go:120–142`. It keeps its separate login grant, international key option and unknown values for expired windows. |
| [30718c44](https://github.com/qunqin24/Pulse/commit/30718c44597a9a47c9d34288adb1557c11e3fba5) | `Sources/Pulse/Usage/KimiCLIStore.swift:55–58` optionally delegates to Rust. `core/crates/pulse-spend/src/stores.rs:549–632` reads the same two wire formats and checks the sum. `cli/internal/localusage/history_adapters.go:349–403` excludes cumulative session records. `cli/internal/localusage/history_incremental.go:532–604` pairs copies one for one because a set of signatures can discard distinct turns in one second. |
| [418817f2](https://github.com/qunqin24/Pulse/commit/418817f28bbab857582d56d93837fb3ed3105f23) | `core/crates/pulse-spend/src/agents.rs:168–193` discovers both stores. `cli/internal/localusage/production.go:74–102` already does this with absolute paths and explicit `KIMI_DATA_DIR` precedence. |
| [4630c4b4](https://github.com/qunqin24/Pulse/commit/4630c4b4cb4c5fdb55358f1c99cd2cdbbebad4a0) | `core/crates/pulse-spend/src/stores.rs:675–683` normalizes Windows session paths. ModelPlan uses keyed file and turn identities in `cli/internal/localusage/history_incremental.go:1144,1352`. |
| [41c505f3](https://github.com/qunqin24/Pulse/commit/41c505f3bf6fe966a5fec150f15a4ee80d97be1d), [d00703c0](https://github.com/qunqin24/Pulse/commit/d00703c0db30afbcf2137677fbd0fe85876e1a74) | Website translation and its merge. `Docs/setup/zh-Hans/kimi-code.md:11–14` describes Pulse's key entry UI. ModelPlan uses the selected environment variable (`docs/kimi-code-quota.md:3`). |

For the China key GET, Pulse's `Reply` reads two fields beyond ModelPlan's quota selection. `user.membership.level` supplies the plan label and `usages.limit_month_code.{used_ratio,reset_time}` supplies the Code-only row. ModelPlan uses a fixed plan label and the combined monthly pool. Pulse accepts second-based durations in `limits[].window.timeUnit`, while ModelPlan supports minutes, hours and days. Pulse has no counterpart for the international key, saved login or models GET. [Reply and window selection](https://github.com/qunqin24/Pulse/blob/bffe26db8d787c4853836e4fa2ce34b37903040b/core/crates/pulse-providers/src/providers/kimi_code.rs#L30-L76)

Pulse also reads `state.json` for `custom_title`, `title` and `cwd`, and `workspaces.json` for `workspaces.*.root`. These fields label sessions and projects. ModelPlan's history scope uses only the wire logs at the supported depths (`cli/internal/localusage/history_adapters.go:208–210`). [Pulse session metadata](https://github.com/qunqin24/Pulse/blob/64754ef541c2959e452a954d1290eaa4a437ae5a/core/crates/pulse-spend/src/stores.rs#L651-L704)

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| Selected plan key | H | K | Compatibility GET; vendor source exists, stability unguaranteed | One regional call | Chosen key scope |
| Saved China login | L → H | O | Same usage GET | Reads supported credential and existing device ID | Chosen independent login scope, beta |
| Saved international/foreign login | L → H | O | Issuing region not established | Could forward the wrong credential | Rejected before request |
| Browser/web token | S → H | C | Undocumented | Different credential class | Excluded |
| Moonshot balance/local token history | H / L | K / none | Different capability | Not subscription quota | Not an alternative for these scopes |

## Incidents and pitfalls

The reference links above are source-reported behavior/pitfalls, not new incidents observed with a real account by this card.
- [CodexBar@0b23a3d6c](https://github.com/steipete/CodexBar/blob/0b23a3d6c0a551a9a08caf9f33e806d89f9377a4/Sources/CodexBarCore/Providers/Kimi/KimiAPIError.swift#L39-L44) classifies expired Code credentials as authentication failures. ModelPlan reports `login_expired` when the saved expiry or the token expiry falls inside the one-minute safety margin. `TestKimiChangedInvalidBindingNeverInheritsQuota` checks both paths without sending a request.
- A login file does not establish international issuing region; guessed host switching could expose a credential. → fixture [TestKimiLoginUnsupportedModesMakeNoRequests](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginUnsupportedModesMakeNoRequests`).
- Changed expired/unsupported credentials or a missing device ID must not inherit old quota. → fixture [TestKimiChangedInvalidBindingNeverInheritsQuota](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_review_test.go) (`TestKimiChangedInvalidBindingNeverInheritsQuota`).
- Other durations and overlapping monthly counters must not be mislabelled or added twice. → fixture [TestKimiOtherDurationRetainsLabel](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiOtherDurationRetainsLabel`).

## Choice

- Chosen path and tier: Key route: H/K, standard key; explicitly configured ModelPlan keys keep enabled behavior, an environment-only key is offered unchecked. Login route: L→H/O, standard, not pre-selected; Automatic consent only. A blocked new login grant does not fall back to the legacy key route.
- Why: The fixed usage endpoint returns coding-plan windows. Separate scopes preserve the distinction between an explicitly supplied plan key and another tool’s saved login/device identity.
- Licence: Independent Go adapter. CodexBar MIT and Pulse Apache-2.0 are schema/behavior comparisons, with no code or upstream account fixture copied by this card.
- [CodexBar@0b23a3d6c](https://github.com/steipete/CodexBar/blob/0b23a3d6c0a551a9a08caf9f33e806d89f9377a4/Sources/CodexBarCore/Providers/Kimi/KimiAPIError.swift#L39-L44) classifies expired Code credentials as authentication failures. ModelPlan reports `login_expired` when the saved expiry or the token expiry falls inside the one-minute safety margin. `TestKimiChangedInvalidBindingNeverInheritsQuota` checks both paths without sending a request.
- Rejected paths and their red lines are listed in Candidate paths. No W/web scraping, automatic source waterfall or catalogue-driven authority expansion is admitted.

### Fixed request set

| Stage | Method / carrier | Host / peer | Path / RPC | Header names only |
| --- | --- | --- | --- | --- |
| Key, China | GET | api.kimi.com | /coding/v1/usages | Accept, Authorization, User-Agent |
| Key, international | GET | api.kimi.ai | /coding/v1/usages | Accept, Authorization, User-Agent |
| Saved login, China only | GET | api.kimi.com | /coding/v1/usages | Accept, Authorization, User-Agent, X-Msh-Platform, X-Msh-Version, X-Msh-Device-Id, X-Msh-Device-Name, X-Msh-Device-Model, X-Msh-Os-Version |
| Saved login models (D99, after usage succeeded) | GET | api.kimi.com | /coding/v1/models | Same as the saved-login usage request |

The model list is read on the saved-login route only: slugs only, best effort, 3 seconds, never affects the quota read.

All listed URLs use HTTPS. GET bodies are empty. URL queries are forbidden. Header **values are intentionally absent**. Transport-managed names such as `Host` and `Accept-Encoding` may be added below the application guard; ambient cookies, changed authorities/ports, unlisted application headers, extra stages and redirect following are refused.

### Authentication source and refresh

Key scope reads only KIMI_CODE_API_KEY or the selected environment-variable name. Saved-login scope reads the admitted KIMI_CODE_HOME (default ~/.kimi-code) credential file credentials/kimi-code.json and an already-existing device_id. Only supported access-token/expiry/subject information is used; the refresh token is not used. Saved login is China-only and rejects endpoint/OAuth-host overrides, unsupported login modes and missing device identity.

Refresh behavior: None by ModelPlan. It never launches Kimi, creates a device ID, imports a web token, renews a login or rewrites config/credentials. The user opens Kimi Code to renew an expired login. The vendor’s own token manager has refresh/write logic and is deliberately not imported.

### Budget and stop rules

Exactly one selected-region GET, no cross-region/source retry, with the native 20-second/1-MiB bounds. Key route uses 10-minute success/30-minute error cadence; login route uses a five-minute floor, the shared read rhythm after success (../claude-native-quota.md) and 10/20/40/60 failures plus Retry-After. Both share provider/source gates; Forget/reconnect must preserve their union.

One guarded client is created for the whole logical read. HTTP 401/403 and every 3xx response terminate further calls through that transport; it is never recreated to retry a rejection. A failed/missing credential or unsupported shape never grants a new source. Expired/absent values stay unknown. The auth stop lasts for this read, so later backoff-based attempts are a known limit, not a claimed durable stop.

## Tests

Existing test references are pinned to the reviewed implementation, not new executions or live-account evidence from this docs task.

- Fixtures: [TestKimiResponseGenerations](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_test.go) (`TestKimiResponseGenerations`).
- Fixtures: [TestKimiOptInRegionsCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_test.go) (`TestKimiOptInRegionsCacheAndPrivacy`).
- Fixtures: [TestKimiLoginChinaBudgetCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginChinaBudgetCacheAndPrivacy`).
- Fixtures: [TestKimiLoginRefusesCredentialRedirect](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginRefusesCredentialRedirect`).
- Fixtures: [TestKimiForgetReconnectRestartRetainsUnionOfGates](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_review_test.go) (`TestKimiForgetReconnectRestartRetainsUnionOfGates`).
- Owner-shaped case: Separate local history/key/login grants; selected key environment and region; existing versus missing device ID; expired/JWT-shorter expiry; custom admitted root; login/key switches and old capture provenance; concurrent processes sharing the same gates.
- Required L2: use an isolated owner-shaped synthetic home with the real CLI/app-server, independent clients, recorded providers/processes and retained settings. Check consent, no credential bytes in any output/store, no off-list or excess calls, revoke/new-epoch late results, source provenance, budget retention and recovery. Runtime paths also require the exact executable/version and observable no-refresh/write/prompt evidence.
- Outcome here: documentation/link/request-pin audit only. Owner-shaped reader L2, native identity/UI, live vendors and final-package/L3 are **not-run** by this card-writing change.

### Red lines and evidence

| Red line | Enforcement / test evidence and its limit |
| --- | --- |
| No refresh or other-tool writes | [TestKimiLoginChinaBudgetCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginChinaBudgetCacheAndPrivacy`) checks supported local-source behavior; it is not a whole-OS write trace. |
| No credential persistence/copy | [TestKimiLoginChinaBudgetCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginChinaBudgetCacheAndPrivacy`) is a synthetic fixture, not a scan of every output writer. |
| No inference/paid or off-list calls | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) and [TestAccountUsageProductionTransportRejectsOffHost](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestAccountUsageProductionTransportRejectsOffHost`); off-list or extra calls never reach the recorder. |
| One vendor read per five minutes, shared | [TestKimiForgetReconnectRestartRetainsUnionOfGates](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_review_test.go) (`TestKimiForgetReconnectRestartRetainsUnionOfGates`) provides source/cadence coverage; independent concurrent CLI/plugin/app L2 on the same home is not certified by this card. |
| Stop after authorization rejection | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) stops all later calls in the same logical read. Later scheduler reads are not a proved durable auth latch. |
| Detection reads presence only | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) covers compiled presence signals; it does not prove every real-OS I/O path. |
| No browser detection scan | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) is partial evidence. No exhaustive browser-directory trap/native audit is claimed. |
| Only keyed identity storage | [TestNativeAndCodexBarSubscriptions](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/identity_test.go) (`TestNativeAndCodexBarSubscriptions`) plus [TestKimiLoginChinaBudgetCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginChinaBudgetCacheAndPrivacy`) cover fixture bindings. A whole-writer audit is not-run. |
| Route and time on every value | [TestKimiLoginChinaBudgetCacheAndPrivacy](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/kimi_login_test.go) (`TestKimiLoginChinaBudgetCacheAndPrivacy`) and [TestNullableWireFieldsStayExplicit](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/rows/types_test.go) (`TestNullableWireFieldsStayExplicit`) cover fixture provenance and explicit unknown fields. Exhaustive route/time validation and native “time unknown” rendering are not certified by these fixtures. |
| Fixed destinations / no redirect | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) plus the compiled authority/stage pins. No jar or followed redirect. |
| Catalogue switch-off and revocation | [TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes`) and [TestProductionManagedAdmission](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionManagedAdmission`). Known violations cannot be enabled by catalogue data. |
| Keychain identity / interaction | Not used by this chosen path. No browser/Keychain fallback is granted by the account scope. |

## Known gaps and unknowns

- Saved international login remains unsupported; the key and China saved-login contracts must not be merged by convenience.
- The compared sources have different region/window assumptions and optional web paths. A source calling an endpoint documented is not a vendor stability or no-write guarantee; this card treats the exact route as compatibility.
- The native X-Msh client metadata is fixed ModelPlan metadata, not proof of an installed Kimi runtime version. Source/OS/device behavior and full owner-shaped L2 are not newly verified by these docs.
- Per-read HTTP auth-stop recording does not establish a persisted cross-read scope latch. Later scheduled reads remain possible after backoff; this is a standard-completion gap.
- Public source/reference behavior is not a guarantee of server-side no-write/no-charge effects. Catalogue enablement requires the card’s red lines and L2; creating this document supplies neither permission nor a pass.
