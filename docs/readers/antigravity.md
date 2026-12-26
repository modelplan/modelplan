<!-- SPDX-License-Identifier: MIT -->
# Antigravity reader card

- Reviewed ModelPlan source: `61ef253f0667a5e10a2c438212757775e116559a`; [antigravity.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity.go), [antigravity_state.go](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_state.go).
- Scope: `antigravity.runtime_usage`. Scope authority, catalogue presence and account membership are separate.
- Review date: 2026-10-29. Public-source inspection only; no real data, credentials, installed runtime execution or live vendor request. This docs change enables no reader and changes no default.

- Vendor source: [Google Antigravity authentication](https://antigravity.google/docs/install) (checked on the review date; product context, not a documented no-refresh GetUserStatus contract).
- References compared: [antigravity-panel@dc1c63dd](https://github.com/n2ns/antigravity-panel/blob/dc1c63dd16c4621f115310fdea37b4c86fecc0cd/src/model/services/quota.service.ts) (Apache-2.0), [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Antigravity/AntigravityStatusProbe+LocalEndpoints.swift) (MIT), [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/antigravity.md) (Apache-2.0).

## Data

`userStatus.cascadeModelConfigData.clientModelConfigs`: each model/pool's explicit remaining fraction and reset time. Convert a bounded fraction to used percentage; skip duplicate/invalid/past-reset entries. Duration/kind stays unknown. No Claude/Codex plan, membership, identity or shared account is inferred from model names.

- Panel, pinned above: local language-server quota/status family, including a different quota-summary RPC; the summary supplies the grouped quota.
- [CodexBar@ee890b5f](https://github.com/steipete/CodexBar/blob/ee890b5f392e70d6e20162d3e95cf9f1be265b60/Sources/CodexBarCore/Providers/Antigravity/AntigravityStatusProbe+LocalEndpoints.swift): alternate local endpoint/source selection. Its broader fallback/auth sources do not authorize a ModelPlan waterfall.
- [Pulse@78eddaaf](https://github.com/qunqin24/Pulse/blob/78eddaaf9f19bc17c5a5446aee8d98724961b8f9/Docs/providers/antigravity.md): local quota summary and optional CLI fallback; documents why older `agy` print-mode slash commands could become paid prompts and why CLI logging matters. ModelPlan launches that CLI only as the fallback in the standalone `agy` row below (D563, widened by D628 and D634).

## Candidate paths

| Path | Carrier | Auth | Endpoint status | Side effects | Red-line check |
| --- | --- | --- | --- | --- | --- |
| Already-running verified language server | R, loopback HTTP | runtime; transient local CSRF nonce | Undocumented local RPC | Runtime's inner network/auth/storage effects unknown | Selected, with listener binding; review incomplete |
| Extra quota-summary / alternate port probing | R | runtime | Different RPCs or ambiguous peer | Extra calls or nonce to wrong process | Rejected |
| Standalone `agy` (D563, 2026-12-04; widened by D628, 2026-12-08) | R | runtime (the CLI's own saved login) | `agy usage --json` since 1.5.22; print-mode `/usage` from 1.1.11 | Starts the CLI's runtime incl. the user's MCP servers (vendor issue google-antigravity/antigravity-cli#2169); network call | Selected as fallback: on any refresh (the shared attempt floor and backoff apply) when no language server produced figures; agy >= 1.1.11 (`usage --json` from 1.5.22, else `-p /usage --output-format json --log-file <null device>`); not started without a network; `AGY_CLI_DISABLE_AUTO_UPDATE=true`, do-nothing `open`/`xdg-open` first on PATH and as `BROWSER`, 3 s version / 30 s usage, process group and tagged descendants stopped, reply used only with `num_turns` 0 and no conversation id, credentials never read, consent admission re-checked immediately before every launch. Found on PATH, the usual folders, then `~/.gemini/bin/agy`, then the copy inside Gemini.app (`Contents/Helpers/agy` in `/Applications` or `~/Applications`, D634: the one bundle exception besides the Codex desktop CLI; no other program in that bundle runs). Reference: Token Monitor@282dbc6c `cliQuota.js`; Pulse@e66568f `AntigravityCLIUsage.swift`; CodexBar@fb5adb1a5 `runPrintUsage` |
| OAuth HTTP, browser or Keychain fallback | H / S | O / C | Different capabilities | Credential extraction risk | Excluded |

## Incidents and pitfalls

- A PID/port descriptor can become stale between discovery and connect. → [TestAntigravityListenerBindingBeforeHTTP](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityListenerBindingBeforeHTTP`) checks revalidation before nonce transmission.
- Reference CLI behavior is version dependent: Pulse reports print-mode `/usage` could become a prompt before its supported version, and logging can alter the CLI log pointer. This is why the `agy` fallback refuses versions before 1.1.11 and points `--log-file` at the null device; it is not evidence about ModelPlan's loopback RPC. A refusal committed while a refresh runs (Deny, revoke, privacy downgrade) is re-checked before the fallback and before each `agy` launch, so it starts no CLI process. → `TestAgyBelow1111IsNeverAskedForUsage`, `TestCollectDoesNotRunAgyAfterRevokeDuringServerRead`, `TestCollectDoesNotRunAgyUsageAfterRevokeDuringVersionProbe`. → [TestAntigravityNoRedirectRetryOrOAuth](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityNoRedirectRetryOrOAuth`).

## Choice

- R/runtime; standard pre-selection requires completed side-effect review. The compiled definition has `defaultCheck: true`, but no reviewed language-server version/hash or inner side-effect evidence is supplied here. Display: “Read by Antigravity's own runtime”.
- Use the already-running same-user process, exact app marker, verified listener and nonce; no app launch, browser scan or OAuth file read. The only fallback is the standalone `agy` CLI (row above), on any refresh where no language server produced figures, re-admitted before each launch.
- Licence: the existing Go implementation identifies independent contract use from the pinned Panel source. All three upstream licences remain attached to their own sources; this card copies no implementation or account fixture.

### Fixed request set and runtime side-effect review

| Method | Peer | Path | Header names only | Body schema |
| --- | --- | --- | --- | --- |
| POST | `127.0.0.1`, exact verified process port | `/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary` | Content-Type, Connect-Protocol-Version, X-Codeium-Csrf-Token | Fixed `forceRefresh: true` |
| POST | `127.0.0.1`, exact verified process port | `/exa.language_server_pb.LanguageServerService/GetUserStatus` | Content-Type, Connect-Protocol-Version, X-Codeium-Csrf-Token | Fixed metadata: ideName, extensionName, ideVersion, locale; no user input |

The language server tries HTTPS then HTTP on verified loopback listeners. The body fields are compiled constants. The CSRF nonce is local connection metadata, used transiently; the owning app retains its vendor login. ModelPlan removes proxies for this verified local connection, disables redirects, binds the exact address and rechecks ownership after connecting before sending headers. Each verified endpoint gets a summary request first. A usable summary gets a one-second plan lookup. Older servers can report per-model quota through GetUserStatus when the summary is unavailable. Discovery uses bounded same-user process/listener metadata commands after admission, not a vendor call.

Runtime version reviewed: **none installed or observed**. The Panel/source pins identify comparison code, not a tested Google executable. No official no-refresh flag was established for GetUserStatus. ModelPlan issues no login, session creation, generation or state-change method; whether this RPC can trigger vendor authentication renewal, config/credential writes, audit/state updates or paid calls inside the language server remains unknown. A loopback recording cannot prove zero vendor network activity.

The local `--version` probe checks compatibility and does not spend the quota attempt. An admitted
`agy` usage subprocess counts as a dispatch as soon as it starts, even if it exits without a reply.

The wrapper preserves a five-minute attempt floor, ten-minute success cadence and 10/20/40/60-minute failure backoff. The dispatcher waits that same backoff. HTTP 401/403 ends this call; an expired sign-in is tried again after the backoff like any other failure (#3219), so no durable auth-stop claim is made. A requested refresh waits only for the five-minute floor or a Retry-After, after a success too, and a returned network ends the wait after a network failure or a timeout at that floor.

## Tests

- Fixtures: [TestAntigravityLocalRPCAndCache](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityLocalRPCAndCache`), [TestAntigravityAdmissionAndDiscovery](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityAdmissionAndDiscovery`), [TestAntigravityNoRedirectRetryOrOAuth](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityNoRedirectRetryOrOAuth`), [TestAntigravityListenerBindingBeforeHTTP](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityListenerBindingBeforeHTTP`), [TestAntigravityNativeFailureGenerationAndLegacyRecovery](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityNativeFailureGenerationAndLegacyRecovery`), [TestAntigravityVerifiedLoopbackBypassesSuppliedProxy](https://github.com/modelplan/modelplan/blob/61ef253f0667a5e10a2c438212757775e116559a/cli/internal/quota/antigravity_test.go) (`TestAntigravityVerifiedLoopbackBypassesSuppliedProxy`).
- Red lines covered by synthetic seams: no nonce to a changed listener/off-loopback peer; no redirect/retry/OAuth fallback; privacy/generation gates and cache binding. No inner vendor-network or credential/config/Keychain-write observation is established.
- Journey: the `antigravity-hub`, `antigravity-agy` and `antigravity-language-server` cases of the route registry put an invented running app or `agy` program through consent and the reader (`cli/internal/quota/antigravity_reader_journey_fixture.go`; run by `cli/cmd/modelplan/d726_reader_journey_binary_test.go` and `desktop/native/tools/ci/run-reader-journeys.sh`). Not covered: a second sign-in (an answer names no account), and the recovery after a rejected sign-in: the reader tries again after its own 10/20/40/60-minute backoff, or on a requested refresh at the five-minute floor (`cli/internal/quota/read_again_journey_test.go` covers both).
- Owner-shaped case: exact app executable/version/hash, running versus absent/ambiguous/replaced listener, HTTP/TLS descriptor, proxy present, expired login with/without a verified generation, revoke/reset and concurrent clients.
- Required seam: connect the verified real runtime to independent vendor traffic and filesystem/Keychain/prompt recorders, including auth-expiry and error paths. Outer local-server tests cannot replace it.

## Known gaps and unknowns

The runtime side-effect gap is P1 for coordinator routing. Local identity checks prove the peer, not what it does internally. No runtime safety qualification, live quota, native app prompt proof, device L2 or L3 is claimed by this card. Do not infer plan duration or shared subscription from returned model pools.

D99: on per-model fallback, the model ids of `clientModelConfigs` in the same `GetUserStatus` reply are also reported (slugs only, no extra request).

## D507 follow-ups

- Detection also recognizes the executable `agy` using [CodexBar@8c0541ec4](https://github.com/steipete/CodexBar/blob/8c0541ec4/Sources/CodexBarCore/PathEnvironment.swift). Its explicit `ANTIGRAVITY_CLI_PATH` controls helper lookup. Otherwise, the detector checks PATH and the normal install directories before checking the macOS Gemini.app helper in the system and user Applications folders. The check uses file metadata.
- A reset at or before the Unix epoch (what `agy` sends for an untouched quota) is no reset: the quota stays, without a countdown ([CodexBar@39dbfc2b5](https://github.com/steipete/CodexBar/blob/39dbfc2b5/Sources/CodexBarCore/Providers/Antigravity/AntigravityStatusProbe.swift), Token Monitor `cliQuota.js`).
- A group's own `Models within this group:` list names the Claude/GPT pool: Claude only shows Claude, GPT only shows GPT, anything mixed or unknown keeps Claude/GPT. Without a list, a group called Claude or GPT models is that pool. Only the label changes; the limit key and window ID stay. ([CodexBar@4f9045bfa](https://github.com/steipete/CodexBar/blob/4f9045bfa/Sources/CodexBarCore/Providers/Antigravity/AntigravityStatusProbe.swift))
- Antigravity 2.34 Hub reads use the same-user daemon descriptor and verified loopback socket from [Token Monitor@417f84d2](https://github.com/Javis603/token-monitor/blob/417f84d2/src/shared/providers/antigravity/probe.js). This covers servers without a command-line nonce. The linked route registry records the difference from Pulse's process-environment path.
- Once the current generation has valid grouped windows, a running Hub supplies that reading via `RetrieveUserQuotaSummary`. An incomplete or transient reply retains the prior windows and observation time, with stale availability, following [Token Monitor@0afcf6fe](https://github.com/Javis603/token-monitor/blob/0afcf6fe/src/shared/providers/antigravity/limits.js). The legacy per-model read remains available for first reads and when only legacy servers are running. Hub readings have no account identity.
