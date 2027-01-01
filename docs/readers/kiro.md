<!-- SPDX-License-Identifier: MIT -->
# Kiro reader card

- Reviewed ModelPlan source: `61ef253f0667a5e10a2c438212757775e116559a`; [kiro.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/kiro.go), [quota_native.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/quota_native.go).
- Scope: `kiro.runtime_usage`. Scope authority, catalogue presence and account membership are separate.
- Review date: 2026-10-29. Public-source inspection only; no real data, credentials, installed runtime execution or live vendor request. This docs change enables no reader and changes no default.

- Vendor source: [Kiro V3 ACP migration](https://kiro.dev/docs/cli/v3/acp-migration/) and [ACP reference](https://kiro.dev/docs/cli/acp/) (checked on the review date; mutable documentation).
- References compared: [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/kiro.md) (Apache-2.0), [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Kiro/KiroStatusProbe.swift) (MIT). Existing port attribution: [Pulse@8410d081](https://github.com/qunqin24/Pulse/blob/8410d0817d092011b2106ed6df04eb2693117ca7/Sources/Pulse/Providers/KiroACPClient.swift). Pool identity (the ACP `resourceType` names a pool, not its label or position) is ported from [Pulse@637e08d](https://github.com/qunqin24/Pulse/blob/637e08d/Sources/Pulse/Providers/KiroUsageService.swift) `windows`; unlike Pulse it does not fall back to the display name, so a pool without `resourceType` reads as "Usage".

## Pulse reference watch #4199

Reviewed the three commits in `refwatch-3ebfe108e661`, `refwatch-9534abcb4931` and `refwatch-9aa28d965d5d` against ModelPlan `1ba500fa9`. The [quota pin](../../scripts/merge-gates/reference-map.json#L657-L672) is Pulse `8f56b6fc`. The [Swift usage decoder](https://github.com/qunqin24/Pulse/blob/e19d565c/Sources/Pulse/Providers/KiroUsageService.swift#L48-L84) and [Rust decoder](https://github.com/qunqin24/Pulse/blob/e19d565c/core/crates/pulse-providers/src/providers/kiro.rs#L46-L74) read the same ACP fields. The [Go decoder](../../cli/internal/quota/kiro.go#L362-L451) already consumes them except `result.data.usageBreakdowns[].displayName`, which Pulse uses for scope and fallback identity. ModelPlan keeps the resource type or “Usage” so a translated label cannot change pool identity.

- [e19d565c](https://github.com/qunqin24/Pulse/blob/e19d565c/Docs/providers/kiro.md#L3-L5) adds a Windows-only check. After finding the CLI, [`service_answers` and `acp_usage`](https://github.com/qunqin24/Pulse/blob/e19d565c/core/crates/pulse-providers/src/providers/kiro.rs#L286-L326) send an empty HEAD to `https://codewhisperer.us-east-1.amazonaws.com/` with a four-second timeout. Any HTTP response permits launch. A transport failure stops it. The [replay test](https://github.com/qunqin24/Pulse/blob/e19d565c/core/crates/pulse-providers/src/providers/kiro.rs#L415-L453) counts launches for offline Windows, Windows with a 403 and macOS. It cannot establish whether offline ACP opens a sign-in page.
- [b9b8206c](https://github.com/qunqin24/Pulse/blob/b9b8206c/Sources/Pulse/Providers/KiroACPClient.swift#L102-L117) makes `locateKiro` visible within the Swift module. The search order stays the same. [`kiroBin`](../../cli/internal/quota/kiro.go#L60-L70) already supplies the Go adapter with the standalone CLI path and excludes app bundles.
- [9613e77c](https://github.com/qunqin24/Pulse/blob/9613e77c/Docs/providers/kiro.md#L3) flags native Windows executable support and WSL for separate verification. It adds no discovery rule or runtime evidence.

ModelPlan keeps the [direct ACP launch](../../cli/internal/quota/kiro.go#L122-L181) under [#3221 C1](../../cli/internal/quota/routes.registry.json#L1990-L2000). The cited sign-in report concerns CodexBar CLI commands. Adding a service probe would introduce a separate network request outside the two documented runtime calls. Revisit this decision if a Windows ACP trace shows the prompt and the probe's network and consent boundaries have been reviewed.

## Data

Plan label, billing-cycle reset date and bounded credit/resource pools. Native `used`/`limit`, or explicit percentage with a limit, supply a clamped percentage. Unbounded overage and missing limits are excluded. The adapter labels the cycle monthly; a date-only reset does not establish a 30-day duration. No raw account identifier or account linkage is inferred.

- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/kiro.md): owning-runtime ACP with CLI authentication; bounded resource pools and date-only reset. Its Kiro CLI 2.22.1 / ACP server 0.66.4 observation establishes reported-value compatibility in that reference, not ModelPlan runtime safety.
- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Kiro/KiroStatusProbe.swift): CLI usage reporting with separate usage-limits/auth machinery. Different HTTP or credential paths in the reference are not adopted by this ACP reader.

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| Owning Kiro ACP | R | runtime | Kiro extension; version/capability dependent | Initializes authentication; inner behavior unknown | Chosen outer protocol; side-effect qualification incomplete |
| Borrow saved login / direct limits HTTP | L → H | O | Separate compatibility interface | Extracts credential; may add refresh logic | Rejected for this scope |
| Chat or terminal usage scraping | R / terminal | runtime | Different commands | Could create sessions or turns | Rejected; no session/prompt request |

## Incidents and pitfalls

- The pinned Pulse ACP client waits for `initialize`: its comment says authentication installs its connection while that request completes. Sending usage first races that setup. → [TestKiroUsageOverACP](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/kiro_test.go) (`TestKiroUsageOverACP`) checks ordering/arguments only.
- Kiro's current V3 guide requires advertised capability negotiation rather than inferring support from a version or fixed catalog. The reference notes usage was not advertised in its tested extension list. ModelPlan's direct call can fail on a changed version. → [TestParseKiroFailures](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/kiro_test.go) (`TestParseKiroFailures`) is a parser seam, not a live-version guarantee.

## Choice

- R/runtime, standard pre-selection **only after** a side-effect review. The compiled runtime definition currently has `defaultCheck: true`; this card does not establish the missing versioned safety proof. Display: “Read by Kiro's own runtime”.
- The CLI owns authentication; ModelPlan does not read its token database or send a prompt. This does not prove the CLI cannot refresh or write.
- Licence: `kiro.go` attributes an existing Apache-2.0 Pulse port at the full pin above. This documentation introduces no code, fixture, dependency or licence change; preserve that attribution. CodexBar (MIT) is the source of the bonus-grant fields; everything else in it is comparison-only.

### Fixed request set and runtime side-effect review

Executable selection: absolute `MODELPLAN_KIRO`, PATH, then supported install locations. Invocation is `kiro-cli acp --agent-engine v3 --auth-method cli` on private stdio. If the CLI rejects an option, or exits before answering `initialize`, the same two RPCs are tried once more with `kiro-cli acp` and no options (the vendor's V3 guide defaults to a CLI login; CodexBar f20961a91 retries without its harness option the same way). A CLI that answered `initialize` is never retried. The ACP reply may also carry overage (`currentOveragesWithPrecision`, `overageCapWithPrecision`, `overageConfiguration`) and `bonuses[]`; they become their own windows. A bonus is a one-time grant: its `expiresAt` (or `expiryDate`) is an expiry and never a reset, so it has no pace, run-out or refill and never limits the plan. Its fields follow CodexBar 10a4c0bbc `KiroUsageLimitsAPI.swift` (`BonusEntry`): the precise counters, else `currentUsage` / `usageLimit`, and the first of `displayName`, `bonusCode`, `description` as its name. A grant that has already expired is not shown.

| Call | Parameters / purpose | Refresh, writes or paid/state effects |
| --- | --- | --- |
| `initialize` | protocolVersion 1, empty clientCapabilities, fixed clientInfo | Auth connection setup is known; renewal, config/credential writes and prompts are unproved |
| `_kiro/account/getUsage` | empty params | Returns usage; vendor calls/retries, renewal and internal state writes are unknown |

Runtime version reviewed: **none installed or observed**. Reference compatibility version: Kiro CLI **2.22.1**, ACP server **0.66.4**, reported by Pulse; it is not a safety-reviewed executable/hash. Official V3 documentation leaves access-token requests to the CLI for CLI-owned authentication. No official no-refresh mechanism was established for these calls. ModelPlan sends no `authenticate`, session/new, session/prompt, model-selection, login/logout or mutation command. Absence of those outer methods does not prove no paid/background work inside the runtime.

Outer request set: two RPCs, one data query; no HTTP method/host/path/header pin inside the child is known. `askKiro` has a 40-second parent deadline, a 4-MiB scanner-line bound and kill/reap cleanup. The shared rhythm (#3166, #3345) schedules successful reads 5 to 30 minutes apart. A wake, a recent look or a passed reset brings the next read forward to the five-minute floor. Failures keep the thirty-minute wait and the shared provider reservation. A requested refresh waits only for the five-minute floor, after a success and when signed out too, and a returned network ends the wait after a network failure or a timeout at that floor (#3219). ACP gives no sign that the user signed in again. The first terminal RPC/protocol failure ends this sequence. Inner HTTP 401/403, redirects, cumulative request count and lasting auth stops are not observable in the process fake.

## Tests

- Fixtures: [TestKiroUsageOverACP](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/kiro_test.go) (`TestKiroUsageOverACP`), [TestParseKiroFailures](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/kiro_test.go) (`TestParseKiroFailures`); production scheduling/admission remains shared code.
- Red lines: the recorded method list excludes prompts/sessions and credential extraction by ModelPlan. It does **not** observe runtime filesystem/Keychain writes, token refresh or vendor traffic. At the reviewed pin, `kiroReason` can return unknown text at the transient collector boundary, but the production dispatcher in [quota_native.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/quota_native.go#L326) replaces failed entries' Error with the allow-listed ReaderErrorCode before serialization. No retained-raw-error defect is asserted for Kiro. [TestNativeRuntimeReaderErrorCodes](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/reader_errors_test.go) (`TestNativeRuntimeReaderErrorCodes`) and [TestReaderErrorCodesRejectUntrustedText](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/reader_errors_test.go) (`TestReaderErrorCodesRejectUntrustedText`) cover structured error vocabulary; they do not establish every runtime-owned writer is canary-safe.
- ModelPlan-owned error writers now have [hostile collector/cache regressions](../../cli/internal/quota/runtime_error_output_test.go) and [real CLI stderr/log/JSON regressions](../../cli/cmd/modelplan/runtime_error_output_test.go). Unknown collector messages map to `other`; the fixed sign-in/version remedies remain. These synthetic tests do not audit runtime-owned logs or side effects.
- Journey: the `kiro-acp` case of the route registry puts an invented `kiro-cli` program through consent and the reader (`cli/internal/quota/kiro_reader_journey_fixture.go`; run by `cli/cmd/modelplan/d726_reader_journey_binary_test.go` and `desktop/native/tools/ci/run-reader-journeys.sh`). Not covered: a second sign-in (an answer names no account), signing in again after a sign-out, and a failed program call. After the last two an automatic read waits 30 minutes; a requested refresh, or a returned network after a timeout, reads at the five-minute floor (`cli/internal/quota/read_again_table_test.go`).
- Owner-shaped case: exact executable/version/hash, all supported authentication states, initialization versus usage errors, expired login, old/new ACP capability sets, EOF/timeout, concurrent shared-home clients, revoke and reset.
- Required seam: recorded child RPC **plus** native credential/config/Keychain write and prompt events and vendor-network recording at initialization and usage. Include expired-login and error-path canaries. Current outer fake supplies none of that inner proof.

## Known gaps and unknowns

The P1 runtime side-effect gap is reported for coordinator routing. The current native writer already sanitizes Kiro failure text; this is distinct from the separately documented Codex account-snapshot error path. No installed runtime is certified; no general no-refresh, no-write, no-paid-call or two-vendor-request proof exists here. Owner-shaped L2, native prompts, live vendors and L3 are not-run. Unknowns remain unknown; this card is not permission to promote the path.
