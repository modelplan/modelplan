<!-- SPDX-License-Identifier: MIT -->
# Codex runtime reader card

- Vendor source: [Official OpenAI app-server account/rate-limit contract](https://learn.chatgpt.com/docs/app-server#auth-endpoints) (checked 2026-10-29; published protocol, not a reviewed installed runtime version).
- References compared: [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/docs/codex.md) (MIT), [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/codex.md) (Apache-2.0).
- Reviewed ModelPlan artifact: `61ef253f0667a5e10a2c438212757775e116559a`; [codexaccount.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount.go); [fixed HTTP pins](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/readers/request_set.go). Public-source review only, 2026-10-29.
- Scope: `codex.runtime_usage`. Local history and other access classes do not grant this account route.
- Status: card/evidence inventory, not a catalogue enablement or owner-shaped acceptance. This docs change enables no source and changes no consent/default.

## Data

Runtime-reported quota-window percentages, durations and reset times; plan; usage-credit balance; earned reset-credit count and available expiries. Missing details stay unknown. No credit IDs, raw account identity, prompts or request-level token history enter the account snapshot; local session history is a separate scope.

- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/docs/codex.md): Compares CLI account/rateLimits/read with OAuth/PAT HTTP usage and optional web enrichment. ModelPlan chooses only the owning-runtime request set.
- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/codex.md): Uses a saved-token HTTP primary and an app-server fallback/reset-credit query. Its pipe EOF/reconnect incident is a supervision lesson, not evidence that runtime-owned authentication has no side effects.

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| Saved sign-in HTTP (first) | L → H | O | Undocumented compatibility endpoint (wham/usage) | Reads Codex's auth.json access token for one GET to chatgpt.com; no refresh, no write | Selected first by owner decision 2026-12-04 (b9-owner-105, revising D35); fixed request set |
| Owning runtime account RPC (fallback) | R | runtime | Documented account methods | Runtime may use network or renew its own login; inner behavior unproved | Fallback when the saved sign-in is missing, unreadable, without tokens, near expiry or refused (401/403) |
| Web/dashboard enrichment | S → H | C | Undocumented | Browser/session access and extra calls | Excluded |
| Local session log | L | none | Local | Token history only | Separate scope; not account quota |

## Incidents and pitfalls

The reference links above are source-reported behavior/pitfalls, not new incidents observed with a real account by this card.
- Pulse documents an EOF readability-handler spin (its issue #25); ModelPlan must close/reap the child and terminate bounded reads. → fixture [TestFailedRefreshWaitsLongerAndOffMeansOff](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestFailedRefreshWaitsLongerAndOffMeansOff`).
- Reset-credit availability must not invoke the consuming operation. → fixture [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`).
- Shortened runtime error text is not secret redaction; the error-store branch needs its own canary regression. → fixture [TestFailedRefreshWaitsLongerAndOffMeansOff](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestFailedRefreshWaitsLongerAndOffMeansOff`).
- [Pulse EOF incident #25](https://github.com/qunqin24/Pulse/issues/25) is a reference process-lifecycle incident, not a reproduced ModelPlan incident.

## Choice

- Chosen path and tier: R/runtime. Standard, pre-selected is the integration-standard target only after runtime side-effect review. This card supplies no such completed review and changes no catalogue default. The UI must say “Read by Codex’s own runtime”.
- Why: The documented runtime can return account-wide windows without ModelPlan extracting a credential. This is not a local/zero-network path.
- Licence: Existing independently written Go RPC adapter; CodexBar MIT and Pulse Apache-2.0 are comparison references only. No copied upstream implementation or account fixture is introduced.
- Rejected paths and their red lines are listed in Candidate paths. No W/web scraping, automatic source waterfall or catalogue-driven authority expansion is admitted.

### Fixed request set

| Stage | Method / carrier | Host / peer | Path / RPC | Header names only |
| --- | --- | --- | --- | --- |
| Handshake | stdio JSON-RPC | Owning codex process | initialize; initialized | No HTTP headers |
| Data 1 | stdio JSON-RPC | Owning codex process | account/rateLimits/read | No HTTP headers |
| Optional data 2 | stdio JSON-RPC | Owning codex process | account/read | No HTTP headers |

`initialize` sends fixed clientInfo and experimental capability metadata; `initialized` is a notification. Both data methods use empty params except optional `account/read`, whose sole parameter is `refreshToken:false`.

HTTP method/host/path/header values inside the owning process are not invented here. These are outer protocol pins, not a NewReadTransport wrapper or proof of a two-HTTP-request budget.

### Saved sign-in first (b9-owner-105, owner 2026-12-04, revising D35)

The owner allowed reading `~/.codex/auth.json` on 2026-12-04 ("允许读 ~/.codex/auth.json"), after a prerelease Codex app (0.171.0-alpha.13.2) whose app-server failed every rate-limit read left the Codex row stale. Every reference quota app that shows live Codex quota reads the saved sign-in first and keeps the runtime as the fallback: CodexBar a26ca57b5 (`CodexProviderDescriptor.swift` `resolveStrategies`, `CodexOAuthFetchStrategy`), Pulse 7e24822 (`CodexUsageService.swift` `fetch(source:)`), Token Monitor c4067bba (`limits.js` `readCodexUsageOrRpc`) and Tokei (live read plus session logs). The order is now (`cli/internal/quota/codex_oauth.go`):

Consent: this route has its own scope, `codex.account_usage.saved_login`, an extension of `codex.runtime_usage` (a runtime refusal also stops it). D564 (owner 2026-12-04): it is on by default like Claude Code's saved login (D27). Until the user records a choice, Settings shows a one-time notice ("ModelPlan now reads Codex's saved sign-in (~/.codex/auth.json, read-only) and sends it only to chatgpt.com ...") with Keep on and Turn off; new installs see the same line on the first-run consent page. The passive mode never allows it; Revoke withdraws its readings and Forget erases them.

1. With that scope allowed (by default, or by the user), read `$CODEX_HOME/auth.json` (else `~/.codex/auth.json`) read-only: `tokens.access_token`, `refresh_token` (presence only; an access-only sign-in, with no or an empty one, is read too unless the file also names an `OPENAI_API_KEY`, as CodexBar 83ae7b06d), `account_id` (else the JWT's `chatgpt_account_id`) and the id token's e-mail claim (turned into the subscription reference, never stored). `GET https://chatgpt.com/backend-api/wham/usage` with `Authorization`, `Accept`, `User-Agent: modelplan` and `ChatGPT-Account-Id` (only when there is one), through the reader transport's fixed request set (`cli/internal/readers/request_set.go`).
2. `codex app-server` as above, only when the saved sign-in cannot be used as it is: no or unreadable `auth.json`, no access token, or an API-key login, a token that expires within five minutes (or, without an exp claim, no `last_refresh` or one older than eight days), or HTTP 401/403. A `chatgpt_base_url` other than ChatGPT's and any `model_provider` other than `openai`/`chatgpt` (with or without `requires_openai_auth`, as CodexBar `CodexCLIBackendConfiguration` reads the active provider) also keep to the runtime. A 429, a 5xx, a network failure or an unreadable answer is the read's outcome and starts no runtime (CodexBar `shouldFallback`).
3. The session logs stay the last fallback, unchanged.

After a successful usage read, a second `GET https://chatgpt.com/backend-api/wham/rate-limit-reset-credits` on the same sign-in (plus `OpenAI-Beta: codex-1` and `originator: Codex Desktop`, as CodexBar `fetchRateLimitResetCredits`) reads the reset cards (`available_count`, each credit's id, status and expiry); its failure leaves the cards unknown and never fails the reading. No reference reads the Codex model list over the saved sign-in, so on this route `codex app-server` is started for `model/list` alone (initialize, initialized, model/list; no rate-limit or account read) at most once every 6 hours; the last list read within 7 days is kept in between, while that fails, and across failed usage reads.

Both routes show one monthly credit window from a positive `individualLimit` with reported usage or remaining percentage. The saved-login reader checks the response root, `rate_limit`, then `spend_control`. The app-server reader checks `rateLimits` before the individual buckets. The cap is separate from the wallet and reset cards. See [CodexBar@a26ca57b](https://github.com/steipete/CodexBar/blob/a26ca57b518667a659d69524c473af2735069612/Sources/CodexBarCore/UsageFetcher.swift) and #3221.

The token is never refreshed (no refresh-token exchange, no write to `auth.json`), logged, cached, stored, or put into an error; failures carry fixed codes. The snapshot records `route` (`oauth` or `app-server`), `modelsAt` and `modelsTriedAt`. This route reads plan, windows (including additional metered limits such as GPT Reserve), the usage-credit balance and the reset cards.

### Authentication source and refresh

The executable is chosen in this order (owner decision D487): `MODELPLAN_CODEX` or `CODEX_CLI_PATH`; else the CLI the ChatGPT or Codex desktop app carries (`~/Applications` then `/Applications`: `ChatGPT.app/Contents/Resources/codex`, `ChatGPT.app/Contents/Resources/codex-cli/bin/codex`, `Codex.app/Contents/Resources/codex`, the first that answers `--version`; these exact files are the only programs inside another app's bundle ModelPlan runs); else the newest by `codex --version` of every runnable `codex` on PATH and in the usual install folders (a first copy that does not answer is kept). Discovery starts programs (`--version`), so it runs only once a read is admitted and due: with the reader off, a read too soon or not permitted, no Codex program starts. Versions are asked again only when a binary's file changes, and then at most once a minute; the answers and the working fallback are kept across processes in `observed/codex-cli.json` (0600, binaries keyed by a hash of their path, no path stored). Versions compare by semantic-version precedence. CodexBar keeps PATH first and the app paths as a fallback; D487 inverts that because the desktop app keeps its CLI current while npm and Homebrew copies do not update themselves. When the chosen CLI fails the protocol itself (JSON-RPC -32601 or -32602 or "method not found", an answer it cannot decode, including a rate-limit result with incompatible field types, which is `schema_changed`), the next one in the order is tried once in the same read; a provider outage or a sign-in failure, even at initialize, tries no other CLI, and a working fallback for the app's CLI is kept until the app's CLI changes. The chosen executable runs `codex app-server` on private stdin/stdout pipes. The runtime owns its login; on this path ModelPlan sends no token of its own. HTTP method, vendor host/path and HTTP header allow-list inside that process are unknown, not ModelPlan-pinned.

Refresh behavior: Runtime-owned and not certified. The optional identity request explicitly uses `refreshToken:false`; no refresh/login/logout/turn/thread/reset-credit-consume method is sent. The official contract says this flag avoids a forced refresh for that account read; it is not a blanket no-refresh guarantee for startup, rate-limit retrieval or every authentication mode.

### Runtime side-effect review (2026-10-29)

Subject: [current main adapter](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount.go). Runtime version reviewed: **none installed, executed or safety-audited**. This is a public contract/source review, not an observed runtime recording. The [official OpenAI app-server documentation](https://learn.chatgpt.com/docs/app-server#auth-endpoints), checked on this date, is mutable documentation rather than a binary version pin.

| Boundary | Evidence and conclusion |
| --- | --- |
| Exact outer calls | `initialize` with fixed clientInfo/experimental capability; `initialized`; `account/rateLimits/read` with empty params; optional `account/read` with only `refreshToken:false`; best-effort `model/list` (limit 100, hidden models excluded, at most 4 pages; model slugs only, a failed or malformed page gives no list and never fails the quota read) |
| Login renewal | The official flag avoids forcing refresh for that identity read in managed ChatGPT mode and is ignored in external-token mode. No equivalent blanket guarantee is established for startup or rate-limit retrieval |
| Credential/config/Keychain writes | ModelPlan does not import the runtime's auth store. Runtime-owned renewal, migration, persistence or prompts are **unknown** |
| Inference, paid calls, state changes | No thread/turn, login/logout or reset-credit-consume call is sent. Process/connection and ModelPlan cache/gate bookkeeping occur; persistent runtime/backend mutations, extra vendor calls and charge effects are **unknown** |
| Observable evidence | Synthetic RPC fixture records the outer list; no installed-runtime vendor-network/filesystem/Keychain recording exists in this review |
| Required test seam | Bind an exact executable/version/hash; record startup and each RPC, expired auth and failures against vendor-traffic and credential/config-write/prompt fakes. Scan every output writer with hostile error canaries |

**P1 gap:** the four inner guarantees above are not established by the outer method list. At the reviewed pin, `short(err.Error())` also permits arbitrary runtime-error persistence. The current adapter discards RPC error text and maps returned/cached process failures to fixed reasons; [collector/cache canaries](../../cli/internal/quota/runtime_error_output_test.go) and [real CLI stderr/log/JSON canaries](../../cli/cmd/modelplan/runtime_error_output_test.go) cover ModelPlan-owned writers. These synthetic tests do not audit runtime-owned logs or side effects. The compiled R definition has `defaultCheck: true`, while the standard permits pre-selection only after the missing side-effect qualification. Admission defaults are unchanged; no runtime is certified.

### Budget and stop rules

Exactly initialize/initialized, then one rate-limit read and at most one identity read (identity is omitted when identity is off), then best-effort `model/list` pages (at most 4). These are at most six data RPCs, not an HTTP-call-count proof. The outer operation has a 15-second deadline (25 seconds until Codex has answered once, for a cold start) and kill/reap cleanup. The direct refresh entry now rechecks and reserves the shared persisted provider gate under its lock, independently of a caller checking AccountDue. Success waits five minutes. A failure that clears on its own (`rpc_error`, `http_5xx`, `http_429`, `closed`, `timeout`, `network`) waits 5, 10, 20, then 30 minutes; any other failure waits 30 minutes. A sign-in file that changed since the last attempt, or a network that returned after a network failure or a timeout, ends these waits five minutes after that attempt (#3219); a Retry-After still holds. An explicit refresh (`--refresh-account`, the app's member refresh) may ask again one minute after a transient failure. Until Codex has answered once, the first three failures wait 20 seconds, one minute and five minutes instead, so one failed first read does not hide the reading for half an hour. This gate is retained independently of the account capture.

A failed rate-limit read whose error quotes the usage response (`...; body={...}`, which Codex does when its own client cannot decode a plan or field it does not know yet) is still a reading (G3-158, as CodexBar a26ca57b5 `recoverUsageFromRPCError`): only `plan_type`, the `primary_window`/`secondary_window` windows and `credits` are taken from the body, in memory; e-mail, ids and the error text are never decoded into the snapshot or stored. A malformed 5h window or a body with no window is `schema_changed` (this Codex CLI is older than the plan).

The JSON-RPC error text is classified in memory into a fixed code and then dropped (as CodexBar a26ca57b5 `CodexConsumerProjection.swift` 130-156): an authentication-required message is `not_signed_in`; an expired token or HTTP 401 is `login_expired`; a decode error without a usable body is `schema_changed`; HTTP 429 and 5xx before the quoted body are `http_429` and `http_5xx`; anything else stays `rpc_error`. Each read records the CLI it ran for `modelplan doctor readers`: its source (explicit path, desktop app, Homebrew, npm or PATH) and its version, never a path.

Which Codex reading is shown (G3-20 option B, G3-158): a live account reading (successful, under an hour old, at least one window still in its cycle) is the only Codex account. When it is not live, the session logs stand in only when they are at least as new as the account reading (or the account read is turned off, or none of its windows is still in its cycle). An account reading that is retained after a failed refresh, or past the hour, stays over older logs, marked stale, with the failure named; a window whose reported reset has passed shows no value (`reset_passed`).

The first terminal RPC/auth/protocol/transport failure stops the listed sequence. No request to renew a token, start inference or consume credits is allowed. Inner runtime retries, HTTP auth codes, redirect behavior and subsequent network calls remain outside this recorder’s proof.

## Reference watch for #3120

[CodexBar at 9ab19e72c](https://github.com/steipete/CodexBar/blob/9ab19e72c/docs/codex.md) documents the provisional changes to local history. The Pi cache revision and Claude transcript retries concern other readers.

- [Root settings](https://github.com/steipete/CodexBar/commit/932a47eb7) already use structured TOML decoding in `cli/internal/quota/codex_oauth.go`. A profile cannot override the root provider or base URL. `TestD232CodexCustomProviderIsItsOwnCause` covers the profile-only case.
- [Compressed sessions](https://github.com/steipete/CodexBar/commit/0c772bb6a) already enter the history importer in `cli/internal/speed/import.go`. `TestImportReadsCodexZstdRollouts` covers both session folders. `TestImportCountsPlainZstdAndArchivedCopiesOnce` checks duplicate copies.

## Local history contract

The `codex.local_history` grant covers rollouts in `sessions` and `archived_sessions` under the admitted Codex home. [Decision #3554](https://github.com/modelplan/modelplan/issues/3554) declines access to external targets. A symlink inside either folder cannot extend consent beyond the folder the person approved. The importer skips linked rollouts before opening them, so they contribute no usage.

[CodexBar@0dce186dd](https://github.com/steipete/CodexBar/commit/0dce186dd) checks the containing folder in `CostUsageScanner.isWithinCodexRoots` and keeps the listed filename in `codexSessionPath`. This lets it count a linked rollout on another disk. ModelPlan's `importJob.walkDir` skips the link instead. [TestImportSkipsExternalCodexRolloutLinks](../../cli/internal/speed/import_test.go) checks both folders alongside a regular rollout.

## Tests

Existing test references are pinned to the reviewed implementation, not new executions or live-account evidence from this docs task.

- Fixtures: [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`).
- Fixtures: [TestFailedRefreshWaitsLongerAndOffMeansOff](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestFailedRefreshWaitsLongerAndOffMeansOff`).
- Fixtures: [TestCreditsWithoutDetailsAreCounted](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestCreditsWithoutDetailsAreCounted`).
- Fixtures: [TestUsageCreditsFromAccountAndLogs](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestUsageCreditsFromAccountAndLogs`).
- Journey: the `codex-oauth`, `codex-app-server` and `codex-session-logs` cases of the route registry put an invented sign-in, runtime and session log through consent and the reader (`cli/internal/quota/codex_reader_journey_fixture.go`; run by `cli/cmd/modelplan/d726_reader_journey_binary_test.go` and `desktop/native/tools/ci/run-reader-journeys.sh`). Not covered: a grant that arrives while the start-up read is under way.
- Owner-shaped case: A selected installed Codex executable and exact runtime version; signed-in ChatGPT versus unsupported/no account; runtime missing from GUI PATH; stdin/stdout EOF and timeout; identity off; count-only versus detailed reset credits; external revoke and epoch reset on a shared home.
- Required L2: use an isolated owner-shaped synthetic home with the real CLI/app-server, independent clients, recorded providers/processes and retained settings. Check consent, no credential bytes in any output/store, no off-list or excess calls, revoke/new-epoch late results, source provenance, budget retention and recovery. Runtime paths also require the exact executable/version and observable no-refresh/write/prompt evidence.
- Outcome here: documentation/link/request-pin audit only. Owner-shaped reader L2, native identity/UI, live vendors and final-package/L3 are **not-run** by this card-writing change.

### Red lines and evidence

| Red line | Enforcement / test evidence and its limit |
| --- | --- |
| No refresh or other-tool writes | Outer call list only: [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`). Inner refresh/writes are unknown; no installed-runtime side-effect pass. |
| No credential persistence/copy | [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`) is a synthetic fixture, not a scan of every output writer. Gap: shortened arbitrary runtime errors can still be persisted; no full error-path canary pass. |
| No inference/paid or off-list calls | Outer method list: [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`). Runtime-owned HTTP/paid behavior not certified. |
| One vendor read per five minutes, shared | [TestFailedRefreshWaitsLongerAndOffMeansOff](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestFailedRefreshWaitsLongerAndOffMeansOff`) provides source/cadence coverage; independent concurrent CLI/plugin/app L2 on the same home is not certified by this card. The current in-lock reservation/Forget regression is [TestCodexRepeatedRefreshUsesInLockSharedReservation](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/refresh_schedule_test.go); its existence is not a new independent-process run by this docs task. |
| Stop after authorization rejection | RPC errors end the pending read; [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`). Hidden HTTP 401/403 cannot be classified or durably stopped by ModelPlan’s HTTP guard. |
| Detection reads presence only | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) covers compiled presence signals; it does not prove every real-OS I/O path. |
| No browser detection scan | [TestPresenceOnlyAndUnknownSignals](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/detect/detect_test.go) (`TestPresenceOnlyAndUnknownSignals`) is partial evidence. No exhaustive browser-directory trap/native audit is claimed. |
| Only keyed identity storage | [TestNativeAndCodexBarSubscriptions](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/identity_test.go) (`TestNativeAndCodexBarSubscriptions`) plus [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`) cover fixture bindings. A whole-writer audit is not-run. |
| Route and time on every value | [TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/codexaccount_test.go) (`TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes`) and [TestNullableWireFieldsStayExplicit](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/rows/types_test.go) (`TestNullableWireFieldsStayExplicit`) cover fixture provenance and explicit unknown fields. Exhaustive route/time validation and native “time unknown” rendering are not certified by these fixtures. |
| Fixed destinations / no redirect | Unknown inside the runtime. The process fake is not a vendor-HTTP recording proxy. |
| Catalogue switch-off and revocation | [TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/production_test.go) (`TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes`) and [TestProductionLegacyAdmission](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/production_test.go) (`TestProductionLegacyAdmission`). Known violations cannot be enabled by catalogue data. |
| Keychain identity / interaction | ModelPlan imports no Keychain credential in this scope; runtime-owned OS prompts/writes remain unknown. Native identity/UI evidence is not-run. |

## Known gaps and unknowns

- Runtime version reviewed: none. The checked artifact is ModelPlan’s adapter and synthetic protocol fixtures, not an installed Codex binary/hash. Startup writes, token renewal, Keychain prompts, paid calls, inner HTTP destinations/redirects/counts and no-refresh across all paths remain unknown.
- The pinned error path persists `short(err.Error())` to the account snapshot, and `askCodex` can return the runtime’s arbitrary error.message. Truncation is not a canary-safe redaction boundary; current happy-path identity tests do not establish the no-credential-output red line for this branch.
- The earlier direct-refresh budget gap is resolved in this reviewed main pin: RefreshCodexAccount checks codexRefreshNext and reserves the provider attempt under the lock before launching the runtime. [TestCodexRepeatedRefreshUsesInLockSharedReservation](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/refresh_schedule_test.go) and [TestCorruptCodexCaptureCannotResetBudget](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/refresh_schedule_test.go) cover repeat/Forget and corrupt-capture cases. Runtime inner HTTP count/no-refresh remains a separate gap.
- The current HTTP/runtime equivalence and side-effect acceptance remain a contract gap; writing this card is not an approval to promote the runtime path.
- Public source/reference behavior is not a guarantee of server-side no-write/no-charge effects. Catalogue enablement requires the card’s red lines and L2; creating this document supplies neither permission nor a pass.
