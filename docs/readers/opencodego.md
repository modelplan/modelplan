<!-- SPDX-License-Identifier: MIT -->
# OpenCode Go reader card

- Vendor source: [Official OpenCode Go documentation](https://opencode.ai/v2/docs/console/go/) (checked 2026-10-29; product/key context, not a documented usage-endpoint stability contract).
- References compared: [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/OpenCodeGo/OpenCodeGoUsageFetcher.swift) (MIT), [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/opencode-go.md) (Apache-2.0).
- Reviewed ModelPlan artifact: `670fe9e7f9c2ac44ec64ac22e647b3baac73f11e`; [opencodego.go](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/opencodego.go); [fixed HTTP pins](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/readers/request_set.go). Public-source review only, 2026-10-29.
- Scope: `opencodego.account_usage.api_key`; and (D529, owner 2026-12-01) `opencodego.account_usage.opencode_store` for the key OpenCode saved in its own store. Neither grants the other; local history and other access classes grant neither.
- Status: card/evidence inventory, not a catalogue enablement or owner-shaped acceptance. This docs change enables no source and changes no consent/default.

## Data

The usage object’s required rolling five-hour meter and supported weekly/monthly meters: supplied percentages or used/limit counters and relative/absolute reset fields. Unknown optional monthly values are omitted; no prepaid balance, spend, request allowance or total is inferred.

- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/OpenCodeGo/OpenCodeGoUsageFetcher.swift): Key-auth usage API plus optional console/browser/billing enrichment. The existing ModelPlan port selects the API usage subset, not the larger source waterfall.
- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/opencode-go.md): Key-auth usage and optional console-cookie workspace/history routes; a pasted key first, else OpenCode’s `auth.json` ([Pulse@1baba4b Docs/providers/opencode-go.md](https://github.com/qunqin24/Pulse/blob/1baba4b/Docs/providers/opencode-go.md)). [Token Monitor@30cb21d1 src/shared/providers/opencode/goApi.js](https://github.com/Javis603/token-monitor/blob/30cb21d1/src/shared/providers/opencode/goApi.js) reads `$XDG_DATA_HOME/opencode/auth.json` (default `~/.local/share/opencode/auth.json`), entry `opencode-go` = `{"type":"api","key":…}`. ModelPlan reads OpenCode’s store only under its own opt-in scope (D529) and does not read a browser session or fetch request logs.

### Pulse reference watch [#4200](https://github.com/modelplan/modelplan/issues/4200)

Both changes concern the excluded console session. The [key response](https://github.com/qunqin24/Pulse/blob/acc1992b4668bb5a55a0aa6a2bbb023678cb866a/Docs/providers/opencode-go.md#L31-L39) still describes `usage.{rolling,weekly,monthly}` with `percent`, `resetsAt` and `status`. ModelPlan's [parser](../../cli/internal/quota/opencodego.go#L80-L151) reads the percentage and reset, with compatibility aliases and counters. Pulse's separate `status` verdict predates this watch.

- [Pulse@acc1992b, Docs/providers/opencode-go.md:29](https://github.com/qunqin24/Pulse/blob/acc1992b4668bb5a55a0aa6a2bbb023678cb866a/Docs/providers/opencode-go.md#L29) adds Windows browser or in-app sign-in and cached account request history. The [source selector](../../cli/internal/quota/opencodego_store.go#L237-L277) admits keys only. The [request guard](../../cli/internal/readers/request_set.go#L102) permits only the usage path for OpenCode Go. Neither scope authorizes a console session or request logs.
- [Pulse@7757e611, Sources/Pulse/Providers/OpenCodeConsole.swift:297–303](https://github.com/qunqin24/Pulse/blob/7757e611381aa6e376cdacee0e9b80f91e49b4a9/Sources/Pulse/Providers/OpenCodeConsole.swift#L297-L303) makes `OpenCodeConsoleWorkspace.workspaceID(for:)` return the cached ID only for the matching cookie. ModelPlan [sends the selected key directly](../../cli/internal/quota/opencodego.go#L58-L77) without workspace discovery. A future console route would need separate consent and session-bound workspace lookup.

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| Key you enter in the app (manual key) | H | K | Undocumented compatibility usage GET | One request | Chosen, first source (D90, owner 2026-11-14); a signed app keeps it in its own Keychain item (P2-54, ADR 0003 addendum) |
| Explicit ModelPlan key (OPENCODE_API_KEY or the selected variable) | H | K | Same GET | One request, only when no key is entered | Chosen, second source |
| Borrow OpenCode auth store | L → H | K (OpenCode’s saved OpenCode Go key) | Same GET | Reads another tool’s credential store, read-only | Chosen, third source, only under `opencodego.account_usage.opencode_store` (D529) |
| Console session/billing/history | S → H | C | Undocumented console paths | Browser/session and multi-request capability | Excluded |
| Local OpenCode history | S | none | Local | Token history only | Separate capability; not account quota |

## Incidents and pitfalls

The reference links above are source-reported behavior/pitfalls, not new incidents observed with a real account by this card.
- A rolling meter is the supported five-hour slot; a bad present weekly meter must not silently become a healthy partial reading. → fixture [TestParseOpenCodeGo](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestParseOpenCodeGo`).
- Reference console/browser enrichment would change both credential class and fixed request budget. → fixture [TestAccountUsageProductionTransportRejectsOffHost](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestAccountUsageProductionTransportRejectsOffHost`).
- A refused request must not copy its body or follow an inference/console redirect. → fixture [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`).

## Choice

- Chosen path and tier: H/K, standard key. Explicit ModelPlan configuration keeps enabled behavior; an OPENCODE_API_KEY merely present in the environment is offered unchecked and does not itself enable a reader.
- Why: The one pinned key request reports the plan’s rolling windows without web scraping, browser auth or a console session.
- Licence: Existing opencodego.go attributes the earlier MIT CodexBar fetch/parse port at [8de11fff](https://github.com/steipete/CodexBar/commit/8de11fffdf1a5db45f4d26197f947e2b4a37b6a7). This card changes no code/notice/license; CodexBar MIT and Pulse Apache-2.0 comparisons do not license adopting their broader capabilities.
- Rejected paths and their red lines are listed in Candidate paths. No W/web scraping, automatic source waterfall or catalogue-driven authority expansion is admitted.

### Fixed request set

| Stage | Method / carrier | Host / peer | Path / RPC | Header names only |
| --- | --- | --- | --- | --- |
| Only request | GET | opencode.ai | /zen/go/v1/usage | Accept, Authorization, User-Agent |

All listed URLs use HTTPS. GET bodies are empty. URL queries are forbidden. Header **values are intentionally absent**. Transport-managed names such as `Host` and `Accept-Encoding` may be added below the application guard; ambient cookies, changed authorities/ports, unlisted application headers, extra stages and redirect following are refused.

### Authentication source and refresh

A key file that ModelPlan cannot classify (no usable provider index, and the user has not decided on the key scope) counts as neither a saved nor a missing key: it blocks the environment variable and the OpenCode store until the user decides, and no request is sent (#4291). The row then has the cause `saved_key_waits`, and its control asks for `opencodego.account_usage.api_key`; GLM and DeepSeek have the same state. `doctor readers` opens no key file: without the environment variable it calls such a key `unknown`, not `present`, with the reason `consent_required`, and gives a route whose source it cannot confirm the reason `not_verified`. An entry that holds no usable key has the cause `saved_key_refused`, so that the user replaces or removes it, and no other source stands in. In order (owner decisions 2026-11-14 and D529, 2026-12-01): (1) the key the user entered in Settings, kept in a 0600 file in the app support directory and sent only to opencode.ai; (2) only when none is entered, OPENCODE_API_KEY or the ModelPlan-selected environment variable (the selection's configured variable, when one is set), under the OpenCode Go key consent scope (saving a key in the app, an explicit user action, also grants it); (3) only when neither is used and `opencodego.account_usage.opencode_store` is allowed, the key OpenCode saved itself, read as [CodexBar@a26ca57b OpenCodeGoLocalUsageReader.loadCLICredential](https://github.com/steipete/CodexBar/blob/a26ca57b518667a659d69524c473af2735069612/Sources/CodexBarCore/Providers/OpenCodeGo/OpenCodeGoLocalUsageReader.swift) reads it: the single active `opencode-go` row of type `key` in `opencode.db`’s `credential` table (read from a private copy of the database and its `-wal` in a new 0700 temporary directory, opened read-only and query-only and removed afterwards, also on error, so OpenCode's directory is never written and a committed row still in the WAL counts; the database and `-wal` are stat'ed (size, modification time, inode) before and after copying, and a copy taken while either changed is discarded and retried up to three times, then the read fails closed with no key; the copy is made only after this scope is granted, each copy directory carries its owner's pid and start stamp and an owner lock held while it reads, and startup and every read remove, whatever their age, the copies whose owner process is gone or whose marker is missing (never a live reader's); a copy is deleted database and sidecars first, owner marker last, so an interrupted deletion is finished by the next start; two active rows are ambiguous and read as none) and, only when that database has no credential table, the `opencode-go` entry of type `api` in the legacy `auth.json`, both under `$XDG_DATA_HOME/opencode` or `~/.local/share/opencode`. The generic `opencode` login and OAuth rows are not read. That scope is a credential read, off by default and Automatic-only: first run asks for it with its own tick when the store has an entry, a Settings row that cannot read for want of a key offers “Read the key OpenCode saved…” / “Don’t read it” once (a refusal is remembered), and Settings › Data & Privacy withdraws it; withdrawal is checked live before the key is read and again by the read transport before the request is sent, and hides the reading taken with it; Forget also deletes that reading from the cache. Allowing only this scope never sends the entered key or the environment's key: an entered key whose key scope is refused is not sent at all. The stored key is held in memory for the one request and never written to ModelPlan’s storage, cache, report or logs; OpenCode’s files are never changed. Without the scope, detection only checks that an `opencode-go` entry exists (D230). No browser cookie, device flow, workspace-header search or another provider’s key is read. The key goes only to the compiled opencode.ai host and is never logged, cached or shown.

Refresh behavior: None. A key from the environment is not renewed or persisted by ModelPlan (only a key the user enters is stored, as above), no browser sign-in is started and no inference/billing/history request is used to test it.

### Budget and stop rules

One GET, no region/source/endpoint fallback. Native 20-second/1-MiB bounds, 10-minute cadence and 30-minute failure wait apply with shared native lock and persisted dispatcher gates. Missing key returns unknown without I/O.

One guarded client is created for the whole logical read. HTTP 401/403 and every 3xx response terminate further calls through that transport; it is never recreated to retry a rejection. A failed/missing credential or unsupported shape never grants a new source. Expired/absent values stay unknown. The auth stop lasts for this read, so later backoff-based attempts are a known limit, not a claimed durable stop.

## Tests

Existing test references are pinned to the reviewed implementation, not new executions or live-account evidence from this docs task.

- Fixtures: [TestParseOpenCodeGo](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestParseOpenCodeGo`).
- Fixtures: [TestNativeOpenCodeGoRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeOpenCodeGoRefresh`).
- Fixtures: [TestDoctorReadersLegacyCachedIntervalAndBackoff](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/readerattempt_dispatch_test.go) (`TestDoctorReadersLegacyCachedIntervalAndBackoff`).
- Owner-shaped case: Explicit connection and key variable; missing/wrong key; rolling-only, bad weekly and unknown monthly shapes; off/passive behavior under key policy; redirects; personal-data purge and shared-home concurrent callers.
- Required L2: use an isolated owner-shaped synthetic home with the real CLI/app-server, independent clients, recorded providers/processes and retained settings. Check consent, no credential bytes in any output/store, no off-list or excess calls, revoke/new-epoch late results, source provenance, budget retention and recovery. Runtime paths also require the exact executable/version and observable no-refresh/write/prompt evidence.
- Outcome here: documentation/link/request-pin audit only. Owner-shaped reader L2, native identity/UI, live vendors and final-package/L3 are **not-run** by this card-writing change.

### Red lines and evidence

| Red line | Enforcement / test evidence and its limit |
| --- | --- |
| No refresh or other-tool writes | [TestNativeOpenCodeGoRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeOpenCodeGoRefresh`) checks supported local-source behavior; it is not a whole-OS write trace. |
| No credential persistence/copy | [TestNativeOpenCodeGoRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeOpenCodeGoRefresh`) is a synthetic fixture, not a scan of every output writer. |
| No inference/paid or off-list calls | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) and [TestAccountUsageProductionTransportRejectsOffHost](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestAccountUsageProductionTransportRejectsOffHost`); off-list or extra calls never reach the recorder. |
| One vendor read per five minutes, shared | [TestDoctorReadersLegacyBudgetSharedWithSessionSweeps](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/readerattempt_dispatch_test.go) (`TestDoctorReadersLegacyBudgetSharedWithSessionSweeps`) provides source/cadence coverage; independent concurrent CLI/plugin/app L2 on the same home is not certified by this card. |
| Stop after authorization rejection | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) stops all later calls in the same logical read. Later scheduler reads are not a proved durable auth latch. |
| Detection reads presence only | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) covers compiled presence signals; it does not prove every real-OS I/O path. |
| No browser detection scan | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) is partial evidence. No exhaustive browser-directory trap/native audit is claimed. |
| Only keyed identity storage | [TestNativeAndCodexBarSubscriptions](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/identity_test.go) (`TestNativeAndCodexBarSubscriptions`) plus [TestNativeOpenCodeGoRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeOpenCodeGoRefresh`) cover fixture bindings. A whole-writer audit is not-run. |
| Route and time on every value | [TestNativeOpenCodeGoRefresh](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/native_test.go) (`TestNativeOpenCodeGoRefresh`) and [TestNullableWireFieldsStayExplicit](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/rows/types_test.go) (`TestNullableWireFieldsStayExplicit`) cover fixture provenance and explicit unknown fields. Exhaustive route/time validation and native “time unknown” rendering are not certified by these fixtures. |
| Fixed destinations / no redirect | [TestProductionReaderClientsEnforceReadBoundary](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/reader_transport_test.go) (`TestProductionReaderClientsEnforceReadBoundary`) plus the compiled authority/stage pins. No jar or followed redirect. |
| Catalogue switch-off and revocation | [TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes`) and [TestProductionLegacyAdmission](https://github.com/modelplan/modelplan/blob/670fe9e7f9c2ac44ec64ac22e647b3baac73f11e/cli/internal/quota/production_test.go) (`TestProductionLegacyAdmission`). Known violations cannot be enabled by catalogue data. |
| Keychain identity / interaction | Not used by this chosen path. No browser/Keychain fallback is granted by the account scope. |

## Known gaps and unknowns

- The official product page does not document /zen/go/v1/usage as a stable API. Current reference console migrations do not authorize a new endpoint or browser fallback.
- Native source flags and successful synthetic parsing do not establish live entitlement, vendor-side no-write effects or owner-shaped L2.
- The parser supports a bounded compatibility family of aliases; an unrecognized server shape stays unavailable rather than enabling broader probing.
- Per-read HTTP auth-stop recording does not establish a persisted cross-read scope latch. Later scheduled reads remain possible after backoff; this is a standard-completion gap.
- Public source/reference behavior is not a guarantee of server-side no-write/no-charge effects. Catalogue enablement requires the card’s red lines and L2; creating this document supplies neither permission nor a pass.
