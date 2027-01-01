<!-- SPDX-License-Identifier: MIT -->
# D590 reader contracts

Companion to [the auto-detection design](agent-usage-auto-detection.md); direction approved, with maintainer corrections required before Step B. FEEDFIX owns the shared quota contracts and its M-reader files; the second reader lane owns the assigned S-provider and local-history files. CLIJIT consumes the additive DTOs/status codes and publication schema; App/client lanes render them. Research only: no real credentials, Keychain queries or authenticated provider calls.

## Step B two-lane acceptance contract

The [main note's exclusive file table](agent-usage-auto-detection.md#step-b-delivery-order-and-exclusive-provider-files) controls the split: FEEDFIX owns the M quota readers in **Claude → Cursor → Gemini → Grok → China-only Kimi** order; the second lane owns Copilot runtime, running-server Antigravity, GLM config recognition, Amp usage, Qwen local stats and **all** local-history/speed files. CLIJIT retains command/consent/publication wiring. The same provider has different quota and history files; neither lane edits the other's file. Direction approval does not authorise Step B until this revision is approved.

| Acceptance | Required evidence in synthetic tests |
| --- | --- |
| Last good / capture age | A failed refresh does not overwrite the last successful same-binding values or advance their capture timestamps. Status/last-attempt time is separate. A valid zero is preserved; unavailable is not zero. Failed optional credit reading does not erase valid quota or falsely freshen a retained wallet. |
| Drop expired windows | At `resetsAt <= now`, omit that window from the current result, including cached/JSON/failed-refresh results. Preserve other unexpired windows and separately aged balances. No automatic rollover, inferred 0%/100%, extra reset request or reset-credit consumption. Historical records may remain in the local ledger, explicitly historical. |
| `--json` cache only | Reader-facing JSON loads ModelPlan cache only; no vendor/loopback request, credential/config discovery, child process, log ingestion, detached worker or write. Test an empty and stale cache with collectors that fail if touched. Compute capture age and reset-pruned projection without changing stored observation/gate state. CLIJIT wires explicit workers separately. |
| Unsupported auth | Synthetic API-key/Vertex/non-China/ambiguous-key cases return unavailable **with request count zero**. No inference/login/renewal/cross-account hunt. GLM host/path/provider selection must match the selected stored key; malformed/custom-proxy/non-HTTPS/lookalike hosts fail before a request. |
| Adaptive cadence | Each provider keeps its own interval plus one cross-process/account attempt gate. Prove 5-min minimum, the pinned read rhythm (routes.registry.json `rhythm`): 5-min pace while an agent works, a number moved or someone looked, 15 then 30 min idle, error/backoff/Retry-After, resume/clock rollback and hidden/asleep suspension. No public plan value or reset proximity bypasses the floor. Local ingestion has a bounded independent I/O budget and performs no usage calls. |
| Incremental logs | Unchanged files read **zero content bytes**; appends read only new complete records. Commit a cursor only with its sanitised aggregate/session result. Restart resumes that checkpoint; torn final lines, streaming duplicates, retries and interrupted commits neither double-count nor omit committed observations. No full historical rescans. |

**Claude v1 budget (owner decision, 2026-10-27):** cold reads use usage + profile
(at most two requests); same-binding warm reads use usage only. Prepaid credits
are **dropped from v1**. No sanitised OAuth response exists, and we must not call
that endpoint with real credentials to obtain one. TODO: add prepaid in a later
PR only after a sanitised fixture establishes the response and units. V1 keeps
only evidenced `five_hour`, `seven_day`, model-week windows and extra-usage
spend/limit; no wallet amount is inferred from CodexBar's web parser.

**Antigravity S route:** bind a single `GetUserStatus` request to an already-running local language server's verified loopback listener. No app/CLI/server launch, OAuth file, Keychain lookup or account credential. A version requiring a local CSRF nonce can use only approved transient local transport metadata; failure to discover it is unavailable, not another credential source. Test wrong-process/non-loopback listeners, redirects, inaccessible/absent server and invalid nonce with no remote requests or fallback calls. Returned model fractions/reset metadata keep their scope; missing duration or quota stays unknown.

**GLM-from-config S route:** use only approved Claude Code/OpenCode profile config and the selected already-stored Coding Plan key, under the existing consent. Verify effective base URL/provider/key precedence locally. Use fixed `api.z.ai` or `open.bigmodel.cn` quota hosts according to that provenance, never forward to the configured arbitrary URL or Anthropic. No config writes, credential decryption, helper/script execution, remote config fetch or model probe. Store only keyed account/credential-generation bindings. ZCode's encrypted `credentials.json` remains outside v1. UI detection still reads presence only; credential resolution happens after consent inside this native reader.

**Incremental history implementation:** the second lane owns the shared cursor/ledger implementation in `cli/internal/speed/` and the seven `history_<provider>.go` adapters (Amp, Droid/Factory, Kimi, Qwen, Copilot CLI, Gemini, Grok). A ModelPlan-owned checkpoint may hold a keyed source/profile/session reference, file-generation fingerprint and committed byte offset or database watermark; no raw source path, prompt, response, project name or secret is a checkpoint. Use bounded in-memory partial-record/turn state and only sanitised persisted aggregates. Keep parser version and account/source scope so incompatible data is not silently merged.

Initial discovery is bounded by files/bytes/depth/time and can bootstrap from a bounded tail, marked partial; it does not claim complete lifetime totals. Appends seek to the last committed boundary. Rotation, truncation, same-size replacement or parser-version change invalidate only the affected source checkpoint, with bounded recovery, never replay every provider's history. Database sources use a stable row/event watermark and consistent snapshots. Small Qwen stats snapshots may be reparsed only when changed and within their size bound; that is not permission to rescan historical logs. Deduplicate streaming/cumulative records before aggregating; missing token/request/model fields remain unknown. Keep the last valid capture age when a source is unreadable or recovery is incomplete.

FEEDFIX's passive Claude session reader consumes the same agreed incremental interface without editing the speed files. Its public/cache payload still contains only model/effort/Fast, keyed session reference and observation/attribution metadata; technical checkpoint state is separate and contains no transcript content. Project labels retain their existing preference/purge behavior. No reader-facing `--json` command advances this checkpoint. Tests assert byte counts, checkpoint restart behavior, partial coverage, HMAC isolation, same-size replacement, privacy canaries and quota/history separation; no real log is ever used.

## Claude Code passive current-session reader

**Owner requirement, 2026-10-27:** Claude detection, login quota and current-session metadata work with no ModelPlan plugin, hook or status line installed. Implement session reading separately from login quota, following the bounded passive approach of `readCodex`. Optional extra snapshots override neither native quota nor native session fields, even when a field is unknown; they cannot select the current session or grant access. Unrelated existing optional metrics may remain separately attributed.

**Evidence and limits.** Official [session documentation][CS] defines the project JSONL location and `CLAUDE_CONFIG_DIR` override. [Application-data documentation][CDIR] describes main/subagent transcripts and warns that their bodies contain sensitive content. The official SDK's [session reader][CSP] confirms `sessionId`, `uuid`, `parentUuid`, `isSidechain`, `isMeta` and `isCompactSummary` conventions. This is not a stable, complete on-disk schema. The [published TypeScript SDK 0.3.301][CSDK] (Claude Code 2.1.301) supplies additional first-party session-selection evidence; do not equate its live stream types with persisted records. Retain versioned evidence and handwritten fixtures for each accepted transcript shape. FEEDFIX has not inspected or generated a host transcript. On 2026-10-27 the owner supplied sanitised field names/short enums from his newest Claude Code session; that direct confirmation establishes the three field locations below, without exposing transcript content.

| Value | Accepted record field and meaning | Unknown / excluded evidence |
| --- | --- | --- |
| Model | Assistant record **`message.model`**, owner-confirmed as `claude-opus-5-5`. | Missing/null/invalid ID stays unknown. Internal `<synthetic>` responses and error placeholders do not establish a responding model. No alias-to-latest guessing or global default. |
| Reasoning effort | Assistant record **top-level `effort`**, owner-confirmed as `high`. Preserve supported named levels (e.g. `low`, `medium`, `high`, `xhigh`, `max`) without inventing a default. | Older records may omit it: absent/null/unrecognised representations stay unknown. No `message.effort` guess, settings `effortLevel`, thinking-text inspection, token-count inference or model default. |
| Fast / speed | Assistant record **`message.usage.speed`**, owner-confirmed as `standard` → `fastMode:false`; the supported `fast` enum maps to true. The [first-party API type][CUS] documents the speed enums. This is observed turn speed, not the next turn's toggle. | Older records may omit `usage` or `speed`: absent/null/unrecognised values stay `fastMode:null`. `service_tier`, geography, iterations, saved preferences, latency, model/prices and SDK-only `fast_mode_state` do not establish Fast state. |

The same owner probe confirmed that usage has keys **`service_tier`, `inference_geo`, `iterations`**. Their presence is not another source of model/effort/Fast, and their values/types were not supplied. The reader ignores them for this projection. [The synthetic fixture](../cli/internal/quota/testdata/claude-sessions/owner-confirmed.jsonl) uses exactly the reported model/effort/speed values and synthetic placeholders for those other keys; [its README](../cli/internal/quota/testdata/claude-sessions/README.md) records that distinction. The earlier [upstream report][CE] is corroborating background, not a remaining evidence gate.

The passive reader remains beta until implementation/integration acceptance, but **these three field locations are confirmed and need no further transcript probe**. Optionality supports older records; it is not a reason to discard present confirmed values. The [Fast documentation][CF] distinguishes a saved preference, session opt-in and next-turn toggles. Label output **last observed session state** with its original timestamp. Model/effort/Fast come from **one** selected turn, never a mosaic; absent newer fields clear older values to unknown. No file mtime or saved preference establishes a live/focused state.

**Discovery and selection.** CLIJIT supplies only authorised profile roots and an optional explicit caller session selector. Within `<root>/projects/`, discover main session files with bounded depth/file count/bytes/deadline, regular-file and symlink-escape checks; bootstrap from a bounded tail, then consume only appended complete records through the second lane's incremental cursor interface, **never full rescans**. Do not open prompt history, debug logs, tool-results, memory, orphaned/superseded copies or subagent trees. Never execute Claude or shell commands to discover state. If the bounded discovery/index cannot establish the newest eligible session, report incomplete/stale selection rather than assert it is current. Parsing uses an allowlisted header projection and skips all message content/tool payloads, including arbitrary nested objects resembling metadata.

Group by profile and session ID; validate filename/header agreement and reconstruct eligible main-chain ancestry using transient `uuid/parentUuid` where needed for forks/resumes. Deduplicate repeated streaming blocks by `message.id`; take the newest complete assistant record on the selected main chain, with deterministic append-order tie handling. Later partial blocks cannot splice fields from another turn; if same-message fragments conflict, mark the affected value unknown. Ignore sidechains, `agentId`/team workers, compaction summaries, meta/progress records and synthetic/error responses. Use source timestamps for freshness/ordering, never a copied file's mtime; malformed/truncated final lines leave the previous complete observation aged, not freshly observed. No assistant record means no observed state.

Keep each session's latest observation independently, then select the **newest interactive** session by its latest eligible assistant timestamp as **`recent-thread`**. Read known transcript `entrypoint` metadata and `sessionKind` only for classification: the pinned SDK excludes `sdk-cli`, `sdk-ts`, `sdk-py` and `daemon`/`daemon-worker` from interactive session pickers. These exclusions and sidechain filtering are required; a main-file location alone cannot prove interactivity. Positive attended/legacy classification must have versioned first-party evidence; unclassified sessions remain origin-unknown and cannot displace a confirmed interactive session. No interactive candidate means unknown attribution, not a fabricated recent thread. A matched explicit caller selector permits **`current-thread`**; a missing selector match reports that fact and may separately offer `recent-thread`, never relabel it current. No foreground-window/process inspection or hook is required.

**Storage and admission.** Retain only model, effort, nullable Fast and `HMAC-SHA256(installation key, domain + opaque profile ref + session ID)`, with existing observation/attribution/source status metadata. No plain SHA: today's `SessionKey` helper is unkeyed, so the new PR must use the existing installation-key facility and version/migrate its own cache without exposing old raw IDs. If the key is unavailable, do not persist the session identity. Raw IDs, ancestry, paths and classification fields are transient; no transcript copy or raw-path persisted index. Separate minimal keyed technical checkpoints may hold committed offsets/file-generation markers under the incremental contract above, never transcript bodies. Project-label preference may permit the existing local short label only; labels off/unreadable suppress and purge it. Full paths, encoded project-directory names, titles, prompts, responses, thinking, tool inputs/results and arbitrary provider text never enter cache/output/errors/doctor. A synthetic canary in each sensitive field must be absent from all outputs and persisted bytes.

Validate projected fields as bounded model identifiers, supported effort levels and a nullable Boolean; reject arbitrary text, custom endpoint/account-bearing resource IDs and malformed values rather than passing them through. The inspected TypeScript package carries Anthropic's reserved-rights/legal notice, not CodexBar's MIT licence: it is read-only protocol evidence, **not vendored code or a new dependency**. Implement the parser and fixtures independently; retain applicable notices if any later reuse is proposed.

This credential-free reader works in Automatic and Passive-only under the single consent, independent of Keychain denial/login expiry and the five-minute **network** quota gate. `MODELPLAN_READERS=off`, disconnect/revocation and App hidden/asleep rules suspend new scheduled reads; no always-on watcher is necessary. Missing/denied transcripts do not trigger a plugin/status-line prompt and do not erase valid account quota. Conversely a session model does not prove a subscription/account binding or remaining quota.

**Handwritten fixture matching the owner-confirmed field shape (not a captured transcript):**

```jsonl
{"type":"assistant","effort":"high","message":{"model":"claude-opus-5-5","usage":{"speed":"standard","service_tier":null,"inference_geo":null,"iterations":[]}}}
```

Expected projection: **Opus 5.5 / high / Fast off**. The `service_tier:null`, `inference_geo:null` and `iterations:[]` values are synthetic placeholders for confirmed **key names only**, not claims about the owner's values/types. The minimal fixture has no content, identities, paths or session metadata. The [older-record cases](../cli/internal/quota/testdata/claude-sessions/older-optional.jsonl) and [expected logical projections](../cli/internal/quota/testdata/claude-sessions/expected-fields.json) require independently unknown model/effort/Fast when their respective field is absent. These are independent field cases, not a chronological session; full synthetic selection/streaming tests belong to the reader PR. A fixture cannot establish interactivity or clear the reader's beta flag.

**Separate PR acceptance:** `[D590] Read Claude Code session state passively`, after this note revision is approved. Quota-owned `claudesession.go`/tests/fixtures; CLIJIT integrates profile/caller selectors. Tests cover default/custom/multiple roots; newest assistant per session and main-chain forks/resumes; newer subagent/headless/daemon/meta/synthetic records not winning; explicit current versus recent attribution; **present owner-confirmed fields retained, older absent/null/unrecognised fields independently unknown**, with extra usage keys ignored; streaming duplicates/conflicts; simultaneous sessions/timestamp ties; truncated/oversized/malformed records and bounded scan uncertainty; stale/deleted/unreadable files; HMAC isolation and unavailable key; labels off/purge; consent/passive/off/hide/asleep/revocation; and conflicting/missing optional snapshots overriding nothing. Temp homes only, no real transcript/credential access, inference or vendor calls. CI uses the handwritten owner-confirmed/older-record fixtures and separate synthetic selection cases; it never launches Claude or incorporates a real transcript.

## Section 9 result contract and validation

Keep **availability, confidence, freshness, billing mode and beta** as independent fields so combinations remain truthful. These are stable codes for CLIJIT/App localisation, with one next step:

| State | Display / next step |
| --- | --- |
| `not_detected` | No tool detected / Missing your tool? Tell us. |
| `consent_required` / `privacy_blocked` / `off` | Not enabled / review consent or privacy settings; never a background prompt. |
| `denied` | Keychain access denied / explicit **Retry in Settings** only; all CLI copies retain the denial. |
| `expired_login` | Open the named tool to refresh; no token repair or alternate-account hunt. |
| `not_supported_yet` | Not supported yet / report tool and version; no numeric placeholder. |
| `unbound` (membership) | Reading found, subscription unverified / retain the source reading and safe reason; never invent a subscription card or report the source missing. |
| `rate_limited` / `network_error` / `upstream_changed` | Wait until stated retry time / check connection-proxy / await a native fix, respectively. No credential/error-body dump. |
| `stale` | Last reading at its original time / refresh when needed and allowed. |
| `estimated` (confidence) | Estimated, with source/provenance; never an exact quota bar. |
| `pay_as_you_go` / `organisation_managed` (billing mode) | Pay-as-you-go / managed by your organisation; money/counts only when returned, never 0%/100% manufactured windows. Missing data alone cannot prove an organisation plan. |

Applicable reader PRs in both lanes must exercise audited read-only CLI arguments/no-refresh evidence, no detection-time browser-data access, provider-read 300-second spacing with exact 2/2/2/1 endpoint limits, same-transaction identity/usage validation, 24-hour metadata cache expiry/invalidation and no cross-slot splicing; Automatic/Passive-only/off admission, persistent denial across restart/update/fallback/item rename, multiple account/profile refs with one provider-wide call gate, proxy propagation to native clients and RPC children, beta/mapping metadata, and catalogue rollback. CLIJIT owns environment/consent persistence, the proxy policy (`cli/internal/netproxy`: environment first, then the macOS system proxy), publication admission and doctor/update output; FEEDFIX supplies typed results and honours those inputs before any file/Keychain/subprocess/network operation. Synthetic tests on this worktree never query real credentials or provider accounts.

[CS]: https://code.claude.com/docs/en/agent-sdk/sessions#resume-by-id
[CDIR]: https://code.claude.com/docs/en/claude-directory#application-data
[CSP]: https://github.com/anthropics/claude-agent-sdk-python/blob/717cea09021fac3654879f0a362ed254a73ec35d/src/claude_agent_sdk/_internal/sessions.py
[CSDK]: https://unpkg.com/@anthropic-ai/claude-agent-sdk@0.3.301/sdk.mjs
[CE]: https://github.com/anthropics/claude-code/issues/97829
[CUS]: https://github.com/anthropics/anthropic-sdk-typescript/blob/cb5fba419808e3844fa6407e59577ab7ba346b79/src/resources/messages/messages.ts
[CF]: https://code.claude.com/docs/en/fast-mode

### Native Keychain hybrid policy (owner decision, 2026-10-27)

Background calls through `/usr/bin/security` reuse a prior grant with an about
two-second kill/reap deadline. Timeout records `keychain-confirmation-needed`;
Deny records `denied`. Both persist provider-wide and suspend background Keychain
calls while retaining the last good reading and capture age. The sole next step
is **Allow in Settings**. Only an explicit Settings/App refresh or CLI action may
make an interactive call with a longer deadline. No automatic retry after Deny,
including a renamed/recreated item or profile change. Forgetting readings must
preserve this access state; only an explicit successful interactive read clears
it. Tests inject success, a slow killed process and Deny OS exit codes. Neither
secret bytes nor stderr/error bodies may enter serialization or diagnostics.
