<!-- SPDX-License-Identifier: MIT -->
# Z.ai / GLM Coding Plan reader card

- Vendor source: [Official GLM Coding Plan overview](https://docs.z.ai/devpack/overview) (checked 2026-10-29; product context, not documentation of the monitor quota response); exact compatibility request is pinned in the public reader.
- References compared: [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Resources/Plugins/zai.js) (MIT), [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/zai.md) (Apache-2.0).
- Reviewed ModelPlan artifact: `670fe9e7f9c2ac44ec64ac22e647b3baac73f11e`; [zai.go](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zai.go); [fixed HTTP pins](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/readers/request_set.go). Public-source review only, 2026-10-29.
- Scope: `zai.account_usage.api_key`. Local history and other access classes do not grant this account route.
- Status: card/evidence inventory, not a catalogue enablement or owner-shaped acceptance. This docs change enables no source and changes no consent/default.

## Data

Personal coding-plan TOKENS_LIMIT/CREDIT_LIMIT/TIME_LIMIT meters, native counts or percentages, supported unit/number duration and reset time, plan-shaped labels and the explicit MCP marker. No team/project enumeration, BigModel cash balance, model charts or local-token-to-quota inference.

- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Resources/Plugins/zai.js): Key-auth quota plugin supports additional model-usage/balance endpoints, scope selectors and endpoint overrides. ModelPlan retains one fixed personal quota GET only.
- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/zai.md): Compares the same regional quota family and optional model-usage history. Reference-reported invalid/expired subscription responses and CREDIT_LIMIT semantics motivate explicit schema/error handling; no inference probe or historical account data is adopted.

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| ModelPlan-selected environment key | H | K | Undocumented monitor GET | One fixed personal-quota request | Chosen |
| Explicit Claude Code settings profile | L → H | K | Same fixed monitor GET | Read one selected regular config and validate Coding Plan provenance | Chosen only when explicitly admitted |
| Selected OpenCode provider/auth slot | L → H | K | Parser exists for same GET | Requires an active-provider selector | Not production-admitted at this pin |
| Team/balance/model charts/custom host | H | K | Different endpoints/parameters | Extra calls or unintended key destination | Excluded |

## Incidents and pitfalls

The reference links above are source-reported behavior/pitfalls, not new incidents observed with a real account by this card.
- A Coding Plan key is not an Open Platform cash balance; optional chart/balance routes in references are not in the chosen capability. → fixture [TestParseZai](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestParseZai`).
- The selected config source must retain captured credential/region provenance across a setting switch. → fixture [TestZaiConfigCapturedGenerationSurvivesRegionSwitch](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigCapturedGenerationSurvivesRegionSwitch`).
- An OpenCode model name or arbitrary saved auth slot does not prove active-provider selection. → fixture [TestZaiConfigOpenCodeSelectedOnly](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigOpenCodeSelectedOnly`).

## Choice

- Chosen path and tier: H/K, standard key. A key explicitly configured for ModelPlan keeps its enabled behavior; mere environment/config presence does not grant access. Selecting another tool’s API-key configuration is an explicit key-source decision, not saved-login O permission.
- Why: A single regional personal-plan read supplies the required windows while keeping the key on a compiled official authority. The selected config path is provenance-checked rather than harvested.
- Licence: Existing zai.go explicitly attributes an earlier MIT CodexBar port ([8de11fff](https://github.com/steipete/CodexBar/commit/8de11fffdf1a5db45f4d26197f947e2b4a37b6a7)); this card adds no port or license change. CodexBar MIT and Pulse Apache-2.0 are compared at the full pins above. Existing grants/notices remain in place.
- Rejected paths and their red lines are listed in Candidate paths. No W/web scraping, automatic source waterfall or catalogue-driven authority expansion is admitted.

### Fixed request set

| Stage | Method / carrier | Host / peer | Path / RPC | Header names only |
| --- | --- | --- | --- | --- |
| Global | GET | api.z.ai | /api/monitor/usage/quota/limit | Accept, Authorization, User-Agent |
| Mainland China | GET | open.bigmodel.cn | /api/monitor/usage/quota/limit | Accept, Authorization, User-Agent |

All listed URLs use HTTPS. GET bodies are empty. URL queries are forbidden. Header **values are intentionally absent**. Transport-managed names such as `Host` and `Accept-Encoding` may be added below the application guard; ambient cookies, changed authorities/ports, unlisted application headers, extra stages and redirect following are refused.

### Authentication source and refresh

Source order (D90; owner decision 2026-11-14): (1) a key the user entered in Settings with a Global/China choice, kept in a 0600 file in the app support directory and sent only to the compiled host of that region; when it is saved it is the only key used (a refused entered key is reported, not swapped). (2) Only when no key is entered, the detected sources below. One row either way: each reading records only the local reference (keyed hash, `observed/subscriptions.json`) of the key detected then, and Settings compares it with the key saved now, so "Another key was also found; using the key you entered." follows Save, Remove and the next reading. The detected key is read on this Mac only, never sent, logged or stored; with `MODELPLAN_IDENTITY=off` no reference exists and the line is not shown. A detected base URL that is not one of the compiled official endpoints is refused with cause `region_refused` and its key is never read or sent. Environment source: Z_AI_API_KEY or the explicitly selected variable. Config source: the one locally selected Claude Code settings.json, matching its Coding Plan base URL, reads ANTHROPIC_AUTH_TOKEN before ANTHROPIC_API_KEY. The base URL only selects a compiled region; it is never used as the quota request URL. Symlinks, arbitrary ports/userinfo/query/fragment/foreign bases are refused. OpenCode auth/provider parsing is present but absent from the production selection branch.

Refresh behavior: None. The key is never renewed, repaired, copied into a credential store or used for an inference probe. Expiry/entitlement failure is reported without searching other auth slots or regions.

### Budget and stop rules

One selected-region GET per read; 20-second timeout and 1-MiB response cap. The environment route keeps native 10-minute cadence/30-minute errors. The selected-config state has a five-minute floor, 10-minute success wait and capped exponential 10/20/40/60-minute failure wait. After a timeout, a network error or a server error the dispatcher follows that same wait for these configured routes; a refused key or a rate limit waits at least 30 minutes. Production callers share provider locks/gates; an independent real-process budget matrix remains required.

For a pasted key, one quota GET gets up to 20 seconds for the response, including reading its body, bounded by the caller's deadline. The reader schedules no immediate retry. Automatic reads wait 10 minutes after success or 30 minutes after a timeout. An explicit retry after a failure can run 30 seconds after the last attempt, subject to any longer server hold. A timeout keeps the last verified quota for that subscription on its original window clocks. The kept numbers are drawn as old, and the quota status says that the read failed, with the time of that last successful read. The quota status reads this way for every reader that keeps a verified reading of the same subscription through a timeout, not for ZCode alone. Under one subscription's numbers, the Deck's Quota page gives the reason and offers a retry. When at least one subscription is kept like this and every other listed one has failed, the All view and the Glance say that nothing can be read right now, not that no change is known. A subscription still waiting for consent does not count. The usage column says nothing about the failed quota read.

Use the opt-in [reader black box](blackbox.md) to compare the `pasted-key` timeout rounds' elapsed `ms` with the 20,000 ms request limit and their `trigger` and `at` fields with the retry schedule. The elapsed time covers the round, so it includes local work as well as the request. A timeout code and timestamps alone cannot tell whether a particular round exhausted the request deadline or ended sooner.

One guarded client is created for the whole logical read. HTTP 401/403 and every 3xx response terminate further calls through that transport; it is never recreated to retry a rejection. A failed/missing credential or unsupported shape never grants a new source. Expired/absent values stay unknown. The auth stop lasts for this read, so later backoff-based attempts are a known limit, not a claimed durable stop.

## Tests

Existing test references are pinned to the reviewed implementation, not new executions or live-account evidence from this docs task.

- Fixtures: [TestNativeZaiRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeZaiRefresh`).
- Fixtures: [TestZaiConfigProvenanceAndRegion](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigProvenanceAndRegion`).
- Fixtures: [TestZaiConfigConsentPassiveCadenceAndRedaction](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigConsentPassiveCadenceAndRedaction`).
- Fixtures: [TestZaiConfigSameGenerationFailureRetainsOriginalAge](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigSameGenerationFailureRetainsOriginalAge`).
- Owner-shaped case: Explicit environment versus selected Claude settings source; global/China provenance; missing key; wrong base/symlink; passive/off; region/key generation changes; no OpenCode active-provider grant; concurrent CLI/plugin/app readers on one home.
- Required L2: use an isolated owner-shaped synthetic home with the real CLI/app-server, independent clients, recorded providers/processes and retained settings. Check consent, no credential bytes in any output/store, no off-list or excess calls, revoke/new-epoch late results, source provenance, budget retention and recovery. Runtime paths also require the exact executable/version and observable no-refresh/write/prompt evidence.
- Outcome here: documentation/link/request-pin audit only. Owner-shaped reader L2, native identity/UI, live vendors and final-package/L3 are **not-run** by this card-writing change.

### Red lines and evidence

| Red line | Enforcement / test evidence and its limit |
| --- | --- |
| No refresh or other-tool writes | [TestZaiConfigConsentPassiveCadenceAndRedaction](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigConsentPassiveCadenceAndRedaction`) checks supported local-source behavior; it is not a whole-OS write trace. |
| No credential persistence/copy | [TestZaiConfigConsentPassiveCadenceAndRedaction](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigConsentPassiveCadenceAndRedaction`) is a synthetic fixture, not a scan of every output writer. Gap: label-filtered vendor Msg on rejection is not proved credential redaction. |
| No inference/paid or off-list calls | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) and [TestAccountUsageProductionTransportRejectsOffHost](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestAccountUsageProductionTransportRejectsOffHost`); off-list or extra calls never reach the recorder. |
| One vendor read per five minutes, shared | [TestDoctorReadersLegacyBudgetSharedWithSessionSweeps](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/readerattempt_dispatch_test.go) (`TestDoctorReadersLegacyBudgetSharedWithSessionSweeps`) provides source/cadence coverage; independent concurrent CLI/plugin/app L2 on the same home is not certified by this card. |
| Stop after authorization rejection | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) stops all later calls in the same logical read. Later scheduler reads are not a proved durable auth latch. |
| Detection reads presence only | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) covers compiled presence signals; it does not prove every real-OS I/O path. |
| No browser detection scan | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) is partial evidence. No exhaustive browser-directory trap/native audit is claimed. |
| Only keyed identity storage | [TestNativeAndCodexBarSubscriptions](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/identity_test.go) (`TestNativeAndCodexBarSubscriptions`) plus [TestZaiConfigConsentPassiveCadenceAndRedaction](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigConsentPassiveCadenceAndRedaction`) cover fixture bindings. A whole-writer audit is not-run. |
| Route and time on every value | [TestZaiConfigConsentPassiveCadenceAndRedaction](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/zaiconfig_test.go) (`TestZaiConfigConsentPassiveCadenceAndRedaction`) and [TestNullableWireFieldsStayExplicit](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/rows/types_test.go) (`TestNullableWireFieldsStayExplicit`) cover fixture provenance and explicit unknown fields. Exhaustive route/time validation and native “time unknown” rendering are not certified by these fixtures. |
| Fixed destinations / no redirect | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) plus the compiled authority/stage pins. No jar or followed redirect. |
| Catalogue switch-off and revocation | [TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes`) and [TestProductionLegacyAdmission](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionLegacyAdmission`). Known violations cannot be enabled by catalogue data. |
| Keychain identity / interaction | Not used by this chosen path. No browser/Keychain fallback is granted by the account scope. |

## Known gaps and unknowns

- The monitor endpoint is a compatibility interface; the vendor product/inference documentation does not certify its schema or no-write semantics. Source comments and endpoint names are insufficient proof.
- The failure branch can include label-filtered vendor Msg text in the native error. Label validation is not a complete credential-redaction proof. Existing selected-config canary tests do not establish every rejection/error/diagnostic/cockpit output path; a hostile-response canary regression remains needed.
- OpenCode config-source parsing must not be described as an enabled production route. Enabling it needs a selected-provider contract and separate acceptance.
- Per-read HTTP auth-stop recording does not establish a persisted cross-read scope latch. Later scheduled reads remain possible after backoff; this is a standard-completion gap.
- Public source/reference behavior is not a guarantee of server-side no-write/no-charge effects. Catalogue enablement requires the card’s red lines and L2; creating this document supplies neither permission nor a pass.

## ZCode QR-code sign-in (D369, 2026-11-21)

- Scope: `zai.account_usage.saved_login` (credential class, `defaultCheck: false`). It is separate from `zai.account_usage.api_key`; neither grants the other. Until it is allowed, a detected sign-in shows `consent_required` with the Settings action and no numbers.
- Applies only when no key route serves GLM: no ZCode `provider_config.json`, no `Z_AI_API_KEY`, no saved manual key, no other chosen GLM source. Key first, as before. A denied `zai.account_usage.api_key` removes every key route: the provider file, `Z_AI_API_KEY` and a retained pasted key no longer hide the sign-in, and the pasted key is never sent, by the sign-in refresh or any other read (macrev2-1162-2).
- G3-158: a `provider_config.json` that selects no key (no selection, an `account:` selection, or a selected rule without a key; read only under the key route's own admission, re-read only when its size or time changes) does not count as a key route: an old file left by an earlier ZCode no longer hides the sign-in.
- Supported ZCode versions and routes (owner, 2026-11-22). The route is chosen by the store's own format, never by trial:
  | ZCode | Store | Route |
  | --- | --- | --- |
  | any | `provider_config.json` key, `Z_AI_API_KEY` or a pasted key (D90; a signed app keeps it in its own Keychain item, P2-54), while `zai.account_usage.api_key` is not denied | key route, first |
  | 3.11–3.18 | `enc:v1` entries (machine-derived secret) | QR sign-in, `zai.account_usage.saved_login` plus its Keychain choice; no Keychain operation |
  | 3.19+ | `enc:v2:os` entries, with or without `credential-source` | QR sign-in plus the scope's own Keychain choice (D380) |
  | other | `enc:v2:env`, an unknown envelope, or v1 and v2 entries mixed | `unsupported_login`: the row offers "Paste key…" (D90 field) instead; never the plaintext mirror |
- D380 Keychain route. Format: [ZCode credential-security](https://github.com/zai-org/ZCode/tree/fec975905a2abd4c07e35c40d51fa097a2258ec9/packages/shared/src/credential-security) (`CONTRACT.md`, `systemCredentialCipher.ts`). The key is a generic password, service `ZCode Credential Encryption`, account hex(sha256(absolute `credentials.json` path)), value a random 32-byte key in unpadded base64url; entries are `enc:v2:os:<first 24 hex of sha256(key)>:<iv>.<tag>.<ct>` (AES-256-GCM).
  - Consent: the saved-login scope's own Keychain choice (`keychain` on the scope, default unset), the same consent primitive as Claude Code's (D41). It is an extension of the saved-login scope: denying that scope stops it too. Before Allow nothing in `~/.zcode/v2` is opened, for every store (macrev2-1162-1): ZCode can bind a store to the Keychain without its `credential-source` marker, and only `credentials.json` would tell, so a 3.11–3.18 store also waits for this choice; after Allow it is read with no Keychain operation. Discovery is file metadata only and the row says `needs_keychain`.
  - Read: only the app's native credential agent queries the fixed item (ADR 0003); the engine receives the value in memory through `credentials/request` / `credentials/result`, never `/usr/bin/security`. The first read follows the Allow press, so the macOS dialog appears while the user is there ("Always Allow" keeps later background reads silent); background reads never prompt. A standalone CLI reports `keychain_unavailable`.
  - Read-only: the Keychain item and ZCode's files are never written, refreshed or rewritten. Key, token and plaintext stay in memory for one read; consent is checked again after the store is opened, so a revoke drops them before anything is sent.
  - States: `keychain_unset`, `keychain_denied`, `keychain_canceled`, `keychain_confirmation_needed`, `keychain_unavailable` (item missing, malformed or another path's key), `keychain_temporarily_unavailable` (the credential agent named a passing macOS state, #2157). None falls back to config.json's plaintext key.
  - Known gap: the shipped app does not yet wire the native credential agent (U7, default-deny until a Developer ID build), so in today's builds the operation answers `interaction_required` and the row stays `keychain_confirmation_needed`, exactly as for Claude Code's Keychain login.
- Reads, read-only and under the reader lock: `~/.zcode/v2/setting.json` (family and selection), `config.json` (the selected entry), `credentials.json` (ZCode's AES-256-GCM store, opened in memory with ZCode's own machine-derived secret, or `ZCODE_CREDENTIAL_SECRET`), and for a Start Plan `telemetry-state.json` (`deviceMid`). Nothing is refreshed, written, renamed or deleted; no token, key, identity or keyed hash of them is stored, logged or put in an error.
- Requests (one per read, plus the reserve call below, `readers/request_set.go`): Coding Plan → GET `/api/monitor/usage/quota/limit` with the account's own key on `api.z.ai` (z.ai family) or `open.bigmodel.cn` (BigModel family). Start Plan (z.ai family only) → GET `https://zcode.z.ai/api/v1/zcode-plan/billing/balance` with the JWT and `X-Device-Mid`. A BigModel Start Plan is not sent anywhere (`region_refused`); an entry whose base URL names the other region is refused.
- Reserve (extra resets, 2026-11-27): after a good quota or billing read, z.ai family only, one more GET `https://zcode.z.ai/api/v1/coding-plan/reset/status` (a second stage, `readers/request_set.go`) with ZCode's own `zcodejwttoken` (Bearer), the MaaS sign-in token `oauth:zai:access_token` (`X-Bigmodel-Authorization`, no prefix), `Bigmodel-Target-Type: PERSONAL` and `X-Device-Mid`. Both tokens come from the same store, in memory for one read; the call is skipped when either is missing or the JWT is expired. Response: envelope `code` 0, `available_five_hour_resets[]` and `available_week_resets[]`, each `{expire_at}` in Unix milliseconds. They become `Account.Cards` (kinds `five_hour` and `weekly`, one card per expiry) and `rows.ResetCards` (source `zcode-account`), so the cockpit reserve row and the widget card show "Reset N times, expires in ..." the way they do for Codex. Best effort: any failure or reshaped body leaves the quota as read and shows no reserve. Never `/opportunity`, `/use` or `/history/read`. Reference: ZCode itself (zai-org/ZCode a4b44451, `bigmodelUsageQuotaProvider.ts`); no panel app reads it. Tests: `cli/internal/quota/zcode_reset_test.go`.
- States: an expired JWT (checked before sending), a missing account key or HTTP/body 401/403 → `login_expired` ("Sign in to ZCode again"); body `code:500` → `no_plan`.
- Port: Token Monitor@9de6288 `src/shared/providers/zai/zcodeDiscovery.js`, `src/shared/providers/zai/limits.js` (MIT); see `docs/borrowed/token-monitor-zcode.md`.
- Tests: `cli/internal/quota/d369_zcode_login_test.go`, `cli/internal/rows/d369_zcode_login_test.go` (synthetic store and fake JWT; canary scans of every ModelPlan file, report and diagnostic).
