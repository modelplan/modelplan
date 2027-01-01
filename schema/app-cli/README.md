<!-- SPDX-License-Identifier: MIT -->
# App–CLI contract

These Draft 2020-12 schemas describe the public helper boundary. `commands.json`
is the full argv inventory from `desktop/native/Sources/ModelPlanCore/CLITransport.swift`
and the CommunityApp helper diagnostic. Connections and reader diagnostics are
included for the Settings/support boundary; the current app transport does not
invoke them. Settings invokes the two online plugin-install commands only after
explicit confirmation, through its separate typed command port. Offline plugin
planning remains CLI-only. `common.json` contains shared definitions.

| Command | Schema | Collection / side effects |
| --- | --- | --- |
| `desktop --json` | [desktop.json](desktop.json) | Returns cached/local observations; online polls can schedule due readers and update derived history. |
| `desktop --json --read-only` | [desktop.json](desktop.json) | Cache/presence only; starts no refresh and writes nothing. `--offline` also starts no refresh. |
| `consent --json` | [consent.json](consent.json) | Cache/presence only; neither grants nor refreshes. |
| `consent grant --json` | [stdin](consent-grant-request.json), [stdout](consent-grant-response.json) | Atomic generation/text-version checks and replay receipts; denial revokes before scoped cleanup. No provider contact, except one foreground Claude read (≤12 s, may show the Keychain prompt) after a committed claude+Keychain allow; never on replay or deny. |
| `detect --json` | [detect.json](detect.json) | Presence only, without credential values, reader execution or writes. |
| `publication --json` | [publication.json](publication.json) | Synchronously checks public data (30-second bound), then returns verified cache. |
| `publication --json --offline` | [publication.json](publication.json) | Verified cache only, no sync. |
| `quota --refresh-account --quiet` | [refresh-account.json](refresh-account.json) | Explicit synchronous Codex runtime refresh, consent gated. The app ignores stdout. |
| `plugin install claude-code --json` / `plugin install codex --json` | [plugin-install.json](plugin-install.json) | Explicit foreground host marketplace commands; host output goes to stderr. |
| Same plugin commands with `--offline` | [plugin-install.json](plugin-install.json) | Plan only; no host lookup, execution or network. |
| `--help` | [help.json](help.json) | Human text, no collection. |
| `version` | [version.json](version.json) | About checks the CLI on PATH. One text line, no collection or writes. |
| `app-reset-files --preview` | [app-reset-preview.json](app-reset-preview.json) | The Mac app lists the paths its helper would clear. |
| `app-reset-files --confirm` | [app-reset-confirm.json](app-reset-confirm.json) | After confirmation and Keychain deletion, the app replaces itself with the helper. The helper checks for a running app and applies the file reset. |
| `connections --json` | [connections.json](connections.json) | Cached status/presence only. |
| `connections` | [connections-text.json](connections-text.json) | Human presentation of the same status, not JSON. |
| `doctor readers --json` | [doctor-readers.json](doctor-readers.json) | Cached diagnostics only. An explicit `--refresh` is foreground collection. |

Each command schema's `x-behavior` records network, credentials, writes, exit
codes and display/machine distinctions. These annotations are documentation;
JSON Schema validates shapes, while real-command tests enforce state and side
effects. Nonzero exits are never silently treated as successful data. JSON
schemas for text-only commands describe a JSON string containing their stdout;
the manifest records the actual transport encoding and exit code separately.
An empty stdout on failure is likewise represented as a JSON string, not an
invented JSON error object.

## Plugin installation

The actual command path is `cmd/modelplan.run` → `pluginCmd` in
`cli/cmd/modelplan/plugin_install.go` → `plugininstall.Install` in
`cli/internal/plugininstall/install.go`. The result always has
`schemaVersion`, `tool`, `status`, `commands`, `completed` and `docs`; the
[schema](plugin-install.json) defines every field, fixed argv/docs and progress
constraints, without changing command behavior.

| `status` | Exit | `completed` | Existing meaning |
| --- | --- | --- | --- |
| `installed` | 0 | 2 | Both host commands returned success; no independent verification. |
| `instructions` | 0 | 0 | Host executable missing; return the same commands and docs for manual use. |
| `planned` | 0 | 0 | `--offline`; no host lookup or execution, even when a host is present. |
| `failed` | 1 | 0 or 1 | First or second host command failed; no later step and no rollback. |

A host-present manual-step error is **failed**, not instructions. There is no
separate manual-required status. A host that exits successfully despite printing
manual guidance still yields installed. M4 should decode the result and inspect
the exit status; host text on stderr is not a structured app status. Usage errors
exit 2, with no JSON stdout. Real online installs may use host-managed network,
credentials and configuration; only an explicit install invocation runs them.

The existing generator builds the real CLI from this checkout and invokes both
supported commands in ten separate synthetic homes, using the same manifest
provenance, raw schema validation and uncached drift gate as other app commands.
Only the fake host tools run; they record fixed argv, emit synthetic progress and
return success/failure, with no network or real plugin/config installation.
The tests assert exact command prefixes, stdout/stderr separation, completed
counts, stopping on failure, no host invocation for planning/missing-host cases,
and no ModelPlan cache or configuration writes. Plugin outcomes use `state: fresh`
because each starts in a fresh home; filenames distinguish installer outcomes
from the separate consent/quota lifecycle.

For each of `claude-code` and `codex`, these actual-binary captures are committed:

| Filename suffix after `fresh-plugin-install-<tool>-` | Synthetic condition |
| --- | --- |
| `installed.json` | Both fake host commands succeed. |
| `instructions.json` | Requested host absent from the isolated PATH. |
| `planned.json` | Fake host present; `--offline` must not invoke it. |
| `failed-first.json` | First fake host command errors; second is not invoked. |
| `failed-manual-step.json` | First succeeds, second requests a manual step and errors. |

`plugin_install_test.go` compares the schema's serialized fields/types/required
set against the real Go `plugininstall.Result` and its status enum against every
production status assignment. It also requires a capture for every tool/status.
No parallel handwritten positive result set is introduced. The native
`PluginInstallFlowTests` consume these files through `GeneratedAppCLIFixtures`
and use the corresponding manifest exit codes. The Settings service validates
fixed commands/docs, tool, progress and exit status before mapping a safe receipt;
it never renders host stderr or arbitrary producer URLs/commands.

插件安装契约覆盖两个宿主的真实 CLI 输出；缺少宿主返回 `instructions`，
宿主命令失败返回 `failed`，`--offline` 返回 `planned` 且不执行宿主。
样例仅在合成 HOME 中运行假宿主，不安装真实插件、不访问网络。

## Retired consent records

The same-checkout binary generator also captures `retired` (real grant, catalogue
retirement, rejected re-grant, revoke receipt, then readback) and `retired-legacy`
(a synthetic persisted grant with no reader/backend metadata, rejected re-grant,
revoke receipt, then readback). Every raw command response is schema-validated
before normalization; read-only views must leave the synthetic home unchanged.

A retired record's `readerId` is logical display/revocation metadata. If its
stored route is missing or invalid, the CLI emits `native:<toolId>` without
persisting that fallback or claiming reader availability. New grants still
require current detection. The backend enum keeps `codexbar` and
`codexbar-compat` so that clients can decode older stored receipts; the CLI
drops such a persisted selection when it reads it.

退役授权的样例覆盖真实 CLI 的授权、目录移除、拒绝重新授权、撤销回执与读回，
也覆盖缺少旧读取器元数据的记录。显示用的回退标识不写回授权，也不允许新授权。

## Scheduling and consent

A normal desktop poll returns its current snapshot before detached work finishes.
After consent, a native reader with no attempt is due immediately. The next poll
starts one cross-process-locked native worker, and a later poll sees its result.
Native provider requests retain the five-minute minimum attempt floor, provider-specific
intervals, budgets, backoff and generation fences; polling faster does not make
requests faster. Unreadable readers are reported with empty readings and a reason,
not fabricated values. The separate scheduled Codex account path waits five
minutes after success and thirty after failure. The explicit app account-refresh
command bypasses that due check; the app spaces calls by 300 seconds and the CLI
locks overlapping refreshes. Background Keychain reads are non-interactive and bounded
to about two seconds; the only foreground one is the read right after a committed Claude Keychain grant. Read-only/offline paths start nothing.

`allowed` in a consent readback is saved standard permission, not proof of a login
or current admission. Catalogue/privacy restrictions still apply. The grant
receipt is not current permission: reread consent after mutation. A nonzero
`cleanup_pending` receipt with a matching request and committed generation means
denial is committed but deletion needs a retry. A replay can retain an older
receipt shape without additive `hostDetails`.

Use IDs, enums, booleans, timestamps and observations as machine values. `hosts`,
`notice`, `nextStep`, names and human reasons are display strings. Native reader
failures expose optional `sources[].errorCode` (also `connections[].reading.errorCode`
in the connections command), with the bounded vocabulary in
`common.json#/$defs/readerErrorCode`. Native failure reasons and desktop
`connections[].quota.reason` use these same machine codes; doctor readers
includes the code in `unavailable:reader_error:<code>`. Raw errors are never part
of that contract. The unreadable synthetic runtime yields `parse_error`. Only
`hostDetails[].host` supplies bare DNS metadata, never a URL or a permission to
contact that host. The existing display labels remain unchanged.

With `displayMessagesV1`, `cockpit/query` can include `summaryMessage`. Its key and localized
`tools` and `action` arguments represent the same summary as `projection.rowsSummary.text`.
The Go summary functions supply both the compatibility text and the generated catalog.
Clients preserve the delivered text if the message is absent or the catalog has drifted.
A key held by the text catalogue in `scripts/catalogue` is left out of `display-messages.json`:
the client shows the catalogue's sentence for that key, whatever the delivered text says, and
the delivered text when it does not know the key.

`displayEventsV1` together with `quotaDisplayV1` adds `events` to current account timeline
entries on the `cockpit/query` projection. A candidate expires at the earliest of the next
verdict, its effective time and the publication expiry. For a date-only announcement the
local midnight starting the date anchors the marker and the next local midnight
limits its lifetime. The client chooses across visible
accounts. Within fifteen minutes a confirmed event takes priority over an estimate, then
an announcement. An empty list is authoritative. An absent list uses the earlier timeline
adapter, including when a complete entry would exceed 256 candidates or 1,024 in the reply.

## Generate and verify

A wire change has four generators. From the repository root (Go 1.24 and Node
on PATH), run them in this order:

```sh
(cd cli && go run ./internal/appserver/wire/cmd/schema)   # 1. app-server.json
(cd cli && go run ./internal/swiftwire/cmd --write)       # 2. Swift DTOs, captures, catalogues
node desktop/cockpit/generate-wire.mjs                    # 3. cockpit TypeScript
make app-cli-fixtures                                     # 4. command fixtures
make app-cli-contract-check
(cd cli && go vet ./... && go test ./...)
```

`make app-cli-fixtures` runs generator 1 again before the fixtures, and
`make app-cli-contract-check` fails on drift in `app-server.json` as well as in
the fixtures. Generators 2 and 3 read that schema, so run it first. The
[full regeneration procedure](../../clients/swift/ModelPlanWire/README.md#one-source-and-reproducible-generation)
also covers the model-scope rows fixture and the Swift and cockpit drift checks.

`cli/internal/appcontract` builds the actual CLI from this checkout and executes
all inventory commands in separate synthetic homes. It validates raw stdout
before normalization and compares every generated file byte-for-byte. It never
uses the caller's homes, credentials or provider runtimes. Inert CLI presence
markers cover the connection reporter's PATH and absolute-install probes, so
developer and hosted-runner tool installations cannot affect captures. A synthetic cached,
content-addressed public graph avoids public-network dependencies. The generator
itself serves synthetic Copilot metadata JSON-RPC and fixed installer replies;
it has no inference, real installation or sign-in methods. No test flags are added to the shipped CLI.

States: **fresh**, **consented**, **refreshed**, **unreadable**, **revoked**, and
**cleanup-pending**. Refreshed data is produced by the real desktop's detached
worker, rather than a prefilled native cache. Stale-generation and unknown-tool
errors are captured from actual grant requests; a missing public cache captures
publication exit 3 with empty stdout. Read-only commands are checked
for filesystem changes. Claude is detected but ungranted so these captures
never touch an OS Keychain. Codex is granted through the API, but its runtime
is disabled in this suite; existing scheduling tests cover that separate worker.

Only nondeterministic presentation is normalized: synthetic home paths become
`$HOME`; the report clock moves to `2030-01-02T03:04:05Z`, with relative timestamp
and day offsets retained at minute precision; elapsed ages become zero; fixed
future reset countdowns move with the clock. Authored publication/reset instants
are retained. Derived `dataRevision` is recomputed after normalization. The CLI
build version is fixed to `1.0.0` to keep release labels out of captures. No
permissions, hosts, states, quota values, errors or arbitrary fields are removed.
The first asynchronous desktop response is validated but not committed as a
fixture because collection may finish on either side of that response.

`fixtures/manifest.json` records each command, state, schema, encoding, real exit
code and stderr, and pairs mutation stdout with its stdin file. Do not edit
fixture JSON by hand. Review regenerated diffs with schema and consumer changes.
The reset pair runs last against an isolated profile. The generator checks
that preview leaves the profile intact and confirmation removes its app settings
folder. On every host the CLI test binary enables the Mac dispatch and supplies
an empty process list for the synthetic profile so an open app cannot affect the capture.
Both captures are display text. The app checks the exit status of each step.
The standard hosted CLI CI job also runs `make app-cli-contract-check` explicitly,
so Go test caching cannot skip regeneration when only production command code
changes. The normal Go suite includes conformance as well.
The existing hosted macOS Swift jobs run these two new fixture-consuming targets:

```sh
swift test --package-path desktop/native --filter GeneratedDecoderTests
swift test --package-path desktop/native/ModelPlanAppIntegration --filter GeneratedConsentPortTests
```

## App test migration / M4 handoff

Current positive cases now load this directory directly in:

- `desktop/native/AppCLIContractTests/GeneratedDecoderTests.swift`: production desktop, consent, detection and publication decoders, every state and transport argv.
- `desktop/native/ModelPlanAppIntegration/AppCLIContractTests/GeneratedConsentPortTests.swift`: real consent port, Settings projection, matched success/error/cleanup receipts.
- `desktop/native/CommunityHostTests/ConsentPreviewTests.swift`: current readback and fail-closed mutations.
- `desktop/native/CommunityHostTests/ConsentGatedDesktopTransportTests.swift`: current generated canonical admission, with explicit negative mutations.
- `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CLIConsentPortTests.swift`: matched receipt plus deliberate malformed mutations.
- `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/ConsentHostDisplayTests.swift`: generated base for deliberate legacy/structured host forms.

The semantic/fault mock also now uses generated bases in
`desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/ConsentCoreQ2Tests.swift`:
`consented-consent.json` / `revoked-consent.json` supply the base for Claude
semantic/fault mutations and `cleanup-pending-revoke.json` supplies the matched
committed cleanup receipt. Its intentional fault and request-ID matching remain.
M4 can extend these exact files when adding app behavior; do not introduce a
second current positive wire fixture set.
Typed Settings-domain fixtures are not wire captures. Frozen v1 and pinned
v0.5.43/v0.5.45 release captures intentionally remain historical compatibility
checks; they are not the source of current output expectations.

Every contract change updates its schema, generated fixtures, CLI conformance
and Swift decoder tests in the same PR. Additive compatibility stays allowed;
fixture drift still requires an explicit reviewed update.

## Consent store 2 and scope mutations

Readback includes `storeEpoch` and `scopes`. Call `consent init --json` before
mutating an uninitialized store; fresh read-only views return an empty epoch.
Every mutation supplies `expectStoreEpoch`. Scope requests use the stable IDs
in `cli/internal/consent/scopes.go`, with disjoint `allow`, `deny`, and `forget`.
Scope receipts carry `committed`, `committedGeneration`, `storeEpoch` and a
bounded `code`; legacy tool requests retain their existing receipt shape.
`scoped-*` captures exercise the same-checkout binary with allow, readers-off
revoke, and a retired-scope Forget. All new scope facts and receipts are validated
before capture normalization. Epoch normalization applies only to fixtures.

Schema 1 is migrated under lock and retained as `consent.v1.bak`. Schema-1
binaries refuse schema 2. Reset is an explicit confirmed command, creates a
new epoch at generation 1, and never restores defaults or receipts from the old
epoch. A Keychain grant's credential interaction cannot bypass remote budgets.

Both scoped and legacy tool mutation receipts preserve the durable commit
outcome if final cleanup/status persistence fails. `committedGeneration` and
`storeEpoch` remain the committed floor, `code` is `cleanup_pending`, and bounded
`cleanupError` is separate from the receipt outcome. A replay returns the same
durable result. A failure before the first save is an ordinary non-commit error.

Capture provenance and per-scope revoke watermarks are internal storage metadata,
not additional private data in account wire DTOs. They prevent retained quota
from returning after a pending revoke/regrant or epoch reset.

### Live refresh provenance

Clients can declare `windowSourcesV1` at initialization to receive the optional
`source` on each quota window in rows and cockpit projections. The source is a
fixed classification (`local_history`, `runtime`, `saved_login`, `api_key`, or
`other`); the window's own `observedAt` remains its capture time. Omission means
source is unavailable. Without the capability the field is omitted.

Clients can declare `cockpitForecastV1`, together with `cockpitDetailsV1`, to
receive `details.forecasts` from `cockpit/query`: one entry per current window of
a verified subscription, with `pace`, `basis` (`recent-rate`, `cycle-average` or
`none`), the reading's `observedAt`, and `runsOutAt` only when the window is
forecast to run out before its reset. `runsOutAt` is derived from the reading and
does not move with the clock. Without the capability the field is omitted. An
engine that produces forecasts also reports `forecastProducerV1`, so the App can
offer the forecast notification. The same capability adds `forecasts` to rows
snapshots and changes, so the App can notify while the cockpit is closed.

Clients can declare `cockpitModelsV1`, together with `cockpitDetailsV1`, to receive
`details.publishedModels`: public data of every published model, in publication
order, for the Model Map and the frontier. `details.publication` keeps its
three-model lineup. Without the capability the field is omitted.

Clients can declare `cockpitVisibleScopeV1`, together with `cockpitModelsV1`, to send
`hiddenSubscriptions` in `cockpit/query`: the references (at most 128, distinct) of the
subscriptions they do not show. The `all` scope of `details.effortComparisons` then leaves those
out of its ranking and its current efforts, and `effortComparisons.hiddenSubscriptions` names the
ones that were applied; a reference that is not a verified subscription is ignored. A client uses
`all` only when that set is exactly the one it hides. Without the capability the parameter is
rejected.

Clients can declare `cockpitSessionsV1`, together with `cockpitDetailsV1`, to receive
`details.recentSessions`: the sessions this device recorded with a last sighting within the past
seven days, newest first, at most 200, from admitted sources only. Each has its reference, source,
published model ID (or `unknown`), the effort reported on its last recorded day, the project label
while project labels are on, a subscription only under a verified binding, and `lastObservedAt`,
which is a last sighting, never an end time. There are no titles or token counts. Without the
capability the field is omitted.

The same capability adds `details.subscriptions[].mainModel` when an observed,
published model has positive known tokens. The engine ranks every admitted
recorded session last seen within the same seven-day window for each verified
subscription. The basis is `total-tokens` (the whole recorded session's token
total). Approximate/unlisted models and unknown totals are excluded from the
ranking. `sessionCount` and `totalTokens` describe the winner;
`windowSessionCount` and `tokenSessionCount` describe all bound sessions and
the sessions eligible for ranking respectively. Coverage is `complete` when
all recorded sessions in that window qualify, and `partial` otherwise.
The result carries the winner's public name and newest recorded effort with
its recommendation flag. The 200-row tape limit does not affect this result.
`validUntil` is the last instant at which this winner still ranks first as
recorded sessions age past seven days; a consumer holding an older reply stops
showing the winner after it.

A live session in `details.sessions` carries `fast: true` when the engine recorded its speed
mode as the harness's Fast mode, so the comparison measures it as Fast. The field is absent
otherwise: the ledger does not tell an unreported mode from the standard one.

Clients can declare `cockpitPeaksV1`, together with `cockpitDetailsV1`, to receive
`details.peaks`: for each declared plan row, its current or next window within 24 hours in
which the publication's time-of-day multiplier is higher than outside it, read from the same
multiplier windows as the advice. Each has the plan's `rowId`, `startsAt`, `endsAt` (null when
the window does not end within the published horizon) and `status` (`confirmed` or
`tentative`). A plan without published windows, or with an unknown rate, has no entry. Without
the capability the field is omitted.

Clients can declare `cockpitHistoryV1` to receive `history` from `cockpit/query`:
7/30-day sums per subscription and source, model and tool rankings, `daily` (last
182 local days from `dailyFrom`) and `hourly` (last 48 local hours) buckets per
source, and `projects` (labels only while the project-labels preference is on).
All of it is observed on this device. A day or hour that is not listed has no
observation, which is not a known zero.
`cycles` lists up to ten newest closed cycles, oldest first, of each window kind for a subscription, with
its one current binding; a meter drop inside a cycle cannot be told apart from a
correction.

Clients can declare `refreshDecisionsV1` to receive `refreshDecisions` from
`diagnostics/get`. The array holds at most 20 recent in-memory scheduling and
read outcome codes with relative ages and scope names. It contains no quota
values, account identifiers, paths, credentials, or raw error text, and is
cleared with the app-server process. Omission means the capability was not
negotiated; an empty array means no decisions have been recorded.

`memberRefreshV1` adds the member form of `refresh/request` and the optional
`refreshNotBefore` row and account properties. A member names the existing
row, route, and account locator and/or verified subscription reference. The
server resolves it under current consent and returns `started` or a bounded
`deferred` reason; it never treats a client-supplied reference as a grant.
An absent deadline means the member-refresh capability or live grant is absent;
`null` means the grant exists but the deadline or account binding is unknown.
A timestamp in the past means the reader is already due. Every request still
rechecks the provider-wide floor, backoff, budget, and current consent.

`accountTodayV1` permits an optional `today` object on rows accounts in
`rows/subscribe`, `rows/changed`, and `cockpit/query`. Each positive
`observedOutputTokens` is an output-token count for the current local day;
`generationTps` is eligible output tokens per second across at least five
samples; `runningSessions` is a count of bound, currently running local
sessions. Missing properties mean unknown; explicit null is forbidden, and
zero is not synthesized. `bindingBasis` is `source-wide-current-binding` for
totals from a uniquely bound current source, which does not prove historical
account ownership, or `session-binding` when only an explicitly bound live
session count is known. Unverified, stale, ambiguous, revoked or unrecorded
data stay absent. Existing clients do not receive the field without the
capability. These are local observed facts, not provider billing totals.

`liveSpeedV1` (#4254) adds optional `liveSpeed`, the measured output speed ready to
draw, on a cockpit session and on a rows account. `state` is `idle` (nothing runs, no
value), `missing` (running, under 100 output tokens or no timing) or `measured`. Only a
measured one carries `tokensPerSecond`, `measuredAt` (when the newest request behind
it ended) and `text`, `short` and `spoken` in both languages; a session also carries
`usualTokensPerSecond` when the same model, effort and speed mode have at least five
requests in the last 28 days. An account's value pools all its sessions' answers of
the last minute; it is never the sum of their speeds, and it is absent where no local
session names the account. A client computes, cuts and classifies nothing. Without the
capability the field is removed. The session's `rate` follows the same live rule with or
without it, and is null for an idle session.

`apiAccountsV1` (D544) permits `kind: "api"` on a rows account and
`baseline`/`baselineSince` on its `credits`. An API account is prepaid
pay-as-you-go money (DeepSeek): its `windows` are always empty and it has no
`resetCards`, so no surface shows a quota window or a reset for it. A missing
`kind` (or `"subscription"`) is a subscription. `baseline` is the highest balance this Mac has
watched since the balance last rose, in the same currency (the ring's default
"observed baseline" denominator); it is absent when unknown or not positive.
Without the capability both fields are removed and the account reads as the
balance-only account older apps already show.

`windowDeadlinesV1` (Q1, "last read") adds the display deadlines Go computes once,
so no client judges retention on its own. Each window may carry `displayUntil`
(the earlier of its `resetsAt` and 24 hours after its own `observedAt`; a
failed or partial refresh never renews it), `displayEnds` (`reset` or
`retention`, which clock set it) and `nextChangeAt` (its next stale hint at
10 minutes, `validUntil` or `displayUntil`). `credits` may carry its own
`observedAt` and `displayUntil`, independent of every window. The account's
`nextChangeAt` is the earliest of these, the account going stale and an
activity lamp going out. A client drops a value at its `displayUntil` and asks
for a new snapshot at `nextChangeAt`; it never extends a value past its
deadline. Without the capability every one of these fields is removed.
Captures: `rows-window-deadlines.json` / `rows-window-deadlines-legacy.json`.

`quotaDisplayV1` (Q2) adds `quotaDisplay` to each account and to a row with no
account. The first timeline entry holds at the snapshot, and later entries take
effect at their `from` timestamp. The timeline carries the quota state (in priority order `consent`, `failed`,
`stale`, `used_up`, `runs_out`, `normal`; `none` means no reading yet), reading
usability, availability and order, the two overview cells, and the shown
windows. The optional `availabilityNotice` carries localized copy and a priority
for the Deck conclusion. An expired reading can supply a notice alongside
available subscriptions. Clients without the capability receive neither field.
The generator captures the timeline in `rows-quota-display.json` and the
snapshot rebuilt at its last window's deadline in `rows-quota-display-rebuilt.json`.

`quotaDisplayV1` together with `quotaConclusionV1` adds one statement over all
windows of a subscription: `conclusion` on each timeline entry. Its `state` is the
first that applies of `used_up`, `model_used_up` (either with `payAsYouGo` when
further use is billed per use), `runs_out`, `cannot_tell` and `lasts`. `windowId` names the window
it speaks of and `returnsAt` that window's reset, absent when unknown. `runs_out`
also gives `runsOutAt` and `span`, how long before the reset that is, in days from
36 hours on and in hours below. A subscription that cannot be read, one without a
quota value and an API account have no conclusion. The account's
`quotaConclusionPreview` gives the statement at later preview moments, projected
from the same reading as the window forecasts are: each entry holds from `from` on,
and before the first one the first timeline entry's conclusion holds. It does not
age as the timeline does. Without the capability neither is sent.

`widgetRefillV1` (D875) adds optional `widgetRefill` on the account in
the rows stream. `windowId` matches the displayed window's ID. `at` is the
observation time of a confirmed fresh increase across that window's reset.
A repeated observation keeps the same cue. A widget can play the cue once,
when that window was already displayed for the same account in this session.

`windowExpiryV1` adds optional `expiresAt` on a window: the instant a one-time
grant, such as Kiro's bonus credits, lapses with whatever is left of it. It is
not a reset. Beside it `resetsAt` is null, `resetMode` is `unknown`, `poolKey`
is `other`, and `displayUntil` is never later, with `displayEnds: "retention"`.
A client words it as an expiry and draws no reset. Without the capability the
field is removed, and the window reads as one with no known reset.

`localUsageV1` (#2991) adds optional `localUsage` on a tool row: what is known of
the tool's local usage records. `not_offered` means no reader exists,
`consent_required` that it is not allowed yet, `empty` that it ran and the last
30 days hold nothing, and `not_counted` that records exist but the usage totals,
which sum the history ledgers only, leave them out. Other values are the
reader's own codes (`stale`, `partial`, `not_detected`, `not_supported_yet`,
`denied`, `off`, `privacy_blocked`). The field is absent for a tool whose figures come
from the ledgers. The cockpit's `history.providerHistory` carries the same code
from the same function. Without the capability the field is removed.

`lastCauseV1` (#3001) adds optional `lastCause` on the `reason` of a paused
`never_read` row: the reason code of the last failed read. `reason.text` already
names it in words; the code lets a client keep that cause's own button and
diagnosis. Without the capability the field is removed.

`causeFactsV1` (#3313) adds the engine's facts of a cause: `class` on a
`reason` and `class`, `text`, `nextStep` and optional `action` on an account's `lastFailure`. `class`
says what the cause asks of the user: `reading` (there is a reading),
`user_must_act`, `nothing_to_do` or `not_applicable` (Settings only). `text` is the
sentence and `nextStep` the one step for this tool, both in both languages, the
same as the row's own `reason.text` and `nextStep.text` when it has no reading. A
client draws them and keeps no list of causes. The account's `action` gives the
same recovery as `nextStep.action` for that failure even when the row is stale.
Without the capability the four fields are removed.

`surfaces/query` (P2-31, P2-34; capability `surfacesV1`) returns the finished
content of the two native forms, the Glance and the widget: rows in the shared
order, numbers, marks, the conclusion, what VoiceOver says, all in both
languages. It reads the current view. On opening Glance the client sends
`glanceOpened: true` once, even when the widget already has rows. The engine
records a look and replans queued reads under the usual limits. Widget queries,
previews and background updates omit this field. The client asks
again at `nextChangeAt`, on `rows/changed` and when a preference changes. The
reply may have no scope: before the first consent the rows say what is waiting.
When the Glance conclusion shows an announcement, including a conditional deadline,
its optional `subject.resetEventId` names the selected reset event. Older clients
can ignore it. Older engines omit it.
For a live query, optional `glanceExpiries` gives successive Glance pictures in
time order. At each entry's `at`, use its `glance` until the next entry or a new
answer, even during a pending query. These pictures change expired readings
and their conclusions. A countdown alone only calls for another query.
A Glance row has two quotas, `short` (five hours) and `long` (the week or the
month, whichever blocks first), under the titles in `columns`; `value` to `bar`
repeat the main one. ZCode's MCP call count is in none of them. `rangeDays` is
the width of the strip: 30 while every plan has monthly quotas only, else 7. From
nine subscriptions on the last row, `rest`, names the others in `plan`;
`restRows` is always empty. The new fields are optional, for an older engine.
The time strip is in `days` and in each row's
`lane`: instants, not positions, so the strip moves without a new query. A widget
tile in paid use writes the included quota's return time, rounded up, as its
number ("—" when unknown), and in `detail` the word under it, as a tile with an
amount of money does. While the numbers count what is used, `counted` is the
word under the window. With `at`, the instant the Deck's time strip previews,
the widget's return times count from it (a limit the trusted forecast has run out
by then is used up, a reset one is back) and the reply repeats `at`. While
there is no engine to ask, the client draws `WireOfflineSurfaces`.
A conclusion about one subscription carries it in `subject`: `sentence` ends with its
`name` and `rest`, so the client may shorten the name and make it a control. Before
them a run-out says what it assumes, which goes first when there is no room.
`noteDrops` says that `note` is only the basis of a forecast and may go when there is no room;
any other note is always written. `lanesRest` is there whenever a subscription has no
lane; the number in it and the lanes add up to the title's. `peaks` of a lane are the
official peak hours in the strip's range and `peakLegend` the line that names them for
a single subscription. `tooltip` of a row or a window is the full sentence behind its
short form, with the time of its last good read. A row without a `memberId` opens
nothing. These fields are optional as well.
The `label` of a widget tile is the decided word of
`desktop/tests/shared/states/widget.json`.
The engine writes one file per named scene in `surfaces/scenes/` and a file for each shared key.
During a merge from main, keep either side's old `surfaces/scenes.json` and run `node scripts/surfaces/split.mjs` from the root.
Resolve the generator changes, then run `go test ./internal/surfaces -args -update-surfaces` in `cli/` and stage the directory and deletion.

The `noticeScenes` are the states of the Settings
notifications section: the macOS permission (`authorized`, `notDetermined`,
`denied`), the user's switch, and the notice policy the app sends in that state.
Which scene shows each row of the Glance state table, and what the
engine still lacks there, is in `desktop/tests/shared/glance-scenes.json`;
`go test ./internal/surfaces` holds the two together.

Clients that also declare `cockpitLocalCountsV1` receive optional `history.localCounts` from existing admitted local count caches. Each entry has an exact source identity, reader availability and observed counts for today, seven and thirty local calendar days. Each range specifies its measure (`reader-total`, `input-output`, or `output`) and has nullable tokens. A range without usable observations is unknown. A current verified source-wide display binding may provide a subscription reference, but carries no historical session ownership. These observations do not establish complete range coverage, billed usage, cost, generation speed, or quota. Older clients continue to receive their existing history contract. Antigravity's UTC cache view remains available to existing readers; local-day rows are computed from the admitted deduplicated events during refresh.

Clients declaring both `cockpitHistoryV1` and `cockpitQuotaDaysV1` receive
`history.quotaDays`, one entry per verified subscription with a weekly quota, else
a monthly one (`kind`, `windowId`). `usedPercent` is what the present cycle has
used, from the present reading and never a sum of days. `days` lists the local
dates of that cycle through today. Each has a `state`: `complete`, `since` (the
first reading came more than an hour after midnight; `since` gives its time),
`nothing_used`, `no_reading` or `not_enough_readings` (one reading, a long gap, a
drop or a reset inside the day); `usedPercent` is present for the first three. A
rise across midnight belongs to neither date, and nothing is subtracted across a
cycle or a plan change. Only Codex and Claude Code have daily values, under the
source's local history scope and with history recording on; elsewhere `days` is
empty.

Clients declaring both `cockpitHistoryV1` and `cockpitDisplayCoverageV1` receive the ledger `accountingVersion` and, when priced, the verified `pricingPublicationId` in `history.usage`. The windows give the number of omitted subscription scopes (`otherSubscriptionProjects`) and unbound models (`otherUnboundModels`). Each listed scope gives its omitted model count (`otherModels`). A negotiated reply omits zero counts. Earlier replies give no guarantee that a bounded list is complete. The counts describe the ranking after grouping by safe model identity, before clipping it for transport.

### Desktop notices (P2-41)

Clients opt in with `desktopNoticesV1` and send the complete policy with
`desktopNotices/configure`. Send the policy again after reconnecting and whenever
notification preferences or hidden subscriptions change. Without a policy, the
engine starts with all three delivery paths disabled. The app's defaults enable
forecast and extra-reset expiry and leave stale-data delivery off.

An extra-reset notice becomes eligible 24 hours before expiry and is sent once
per extra reset (coordinator, CR-1886-lead).

The consent-fenced `rows/changed` projection carries `desktopNotices` as the
complete active set. Reconcile by ID, drop a notice at its `expiresAt`, and
remove IDs absent from the set. Absent `desktopNotices` means the capability
has no policy yet. Each notice has a subscription reference, a window or
reset-card ID where relevant, a bilingual text template, and a target form.
Format the accompanying numeric and timestamp values in the user's locale.

The engine stores opaque episode marks before publishing notices. A new engine
skips conditions already due at startup. Waking into a still-valid interval may
deliver a notice once. Reaching the end of the interval cancels it. Forecast
notices use the D889 quota rule on the admitted plan-wide window. The shared
quota policy supplies the thresholds, and the rows display verdict supplies
freshness. The five-hour case uses the reader's recent-rate deadline.
