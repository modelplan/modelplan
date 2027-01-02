# Trusted Mac checks

Hosted runners remain the default. The `MAC_CI_RUNNER_V2=self-hosted` repository
variable opts the owner's same-repository checks into the dedicated Mac group.
An external fork, another actor or rerun actor, a draft PR, an unsupported event,
or an unset/other switch value uses hosted runners. Commit author text is not an
identity check. The allowlisted account is `guanbear` (GitHub user ID `11829005`).

## Admission boundary

Callers use the fully qualified `trusted-mac.yml` reference at an immutable
commit. Local `./.github/workflows/...` references are not equivalent: on a PR
they load the PR's definition. The runner group must allow only jobs defined in
that exact reusable workflow commit, for this repository. Do not enable all
workflows or wildcard PR refs to make a queue move. Updating the definition
requires reviewing a new pin and updating the group restriction together.

The reusable workflow accepts a fixed task selector and OS selector, not shell
commands, checkout paths, credentials, environment overrides or arbitrary refs.
Checkout uses the caller's GitHub-provided subject SHA with persisted Git
credentials disabled. Signing, publication and packaging stay hosted; the
macOS 14 is not tested in CI and not guaranteed (2026-11-02).

The runner's pre-job gate separately checks authenticated owner identity,
repository, event, PR head repository and PR author. `github.workflow_ref` is
the **caller** identity when a reusable workflow is used. It must not be
misrepresented as proof of the reusable definition; the runner group's
server-side workflow restriction supplies that boundary.

## Runner acceptance smoke (owner exception, D353)

A new or standby Mac is validated with `runner-smoke.yml` before it gets a production label. The runner carries only
a temporary `smoke-arm64-N` label, which no other workflow may name (`scripts/workflow-policy.mjs`). This is an
owner-approved exception to the rule above: the `modelplan-mac` runner group also admits
`modelplan/modelplan/.github/workflows/runner-smoke.yml@refs/heads/main` (D330), because a direct dispatch is pinned to a
branch, not a commit. The workflow starts only from `workflow_dispatch` by the owner account, from main's definition, builds
only `main` or a `refs/tags/` tag, and holds a read-only token with no secrets. After the owner adds the group entry, check
that a branch copy, another workflow and a non-owner dispatch or rerun get no smoke runner.

Register the runner under the opaque name `smoke-arm64-N` (the same N as its label), never the default host name: GitHub
records the registered name in public job metadata before any step runs. The workflow's first step refuses any other name
without printing it, so the timing table can name the runner safely. The policy check also rejects any other workflow whose
`runs-on` is an expression that is not a literal `strategy.matrix` key (an input-driven or `fromJSON` matrix fails closed).

## Graphical checks

Native checks create actual AppKit windows. They stay hosted until
`MAC_CI_GUI=enabled` is set after a graphical-session probe passes. Only one
runner in a shared desktop session receives the `modelplan-mac-gui` capability
label, so GUI jobs serialize without cancelling pending checks. Other jobs can
use both ordinary `modelplan-mac` instances. This label is a routing capability,
not permission to approve system prompts or access real user data.

Since D62 (2026-11-08) every non-GUI task (`transport`, `sequences`, `probe`, `u11-native`)
asks for `modelplan-mac-nongui` instead of the plain `modelplan-mac`, and refuses to start on a runner whose
name contains `gui`. The GUI Mac also carries `modelplan-mac`, so the plain label used to send headless jobs
there while GUI jobs waited. Only the non-GUI Macs carry `modelplan-mac-nongui`.

D198 (2026-11-12) moved `native-headless` to GitHub-hosted macOS. The non-GUI selector
reserves owner capacity for protected main only (#4149).
The selected pool does not change the task's job name, test partition or artifact collection.
The D94 "Refuse the GUI Mac" step still applies, including its lending exception.

D246 (2026-11-13, REVERTED 2026-11-21: the merge queue is hosted again, because the single non-GUI Mac queued it ~50 min; a merge-queue-only guard step requires Xcode 26.6 (17F113)): in the merge queue only, `native-headless` went back to the non-GUI Macs
(`modelplan-mac-nongui`, under the same owner gate and `MAC_CI_RUNNER_V2 == 'self-hosted'`), because hosted
macOS allows five concurrent jobs and queue groups waited behind PR runs while those Macs sat idle. The
expression admits it with `(inputs.task != 'native-headless' || github.event_name == 'merge_group')` and the
queue clause (`refs/heads/gh-readonly-queue/main/` only). A merge-queue group contains only PRs that were
enqueued, so no unreviewed head reaches those Macs. pull_request, push and dispatch runs stay hosted (D198).
When `MAC_CI_RUNNER_V2` is not `self-hosted` or the owner gate does not match, the queue leg falls back to
hosted `macos-latest`; an offline non-GUI pool makes it wait, not fall back. `app-smoke` stays on hosted
`macos-latest` in every event: it launches the packaged AppKit app, and the non-GUI Macs run their runner in
the `System` launchd domain with no window-server session.

### Lending gui-2 to non-GUI jobs (D94)

## Per-job routing (D512, 2026-11-30)

Jobs proven reliable on GitHub-hosted macOS run there (free, parallel); jobs that need a real window server, or are
known to fail or time out on hosted, stay on the owner Macs. The caller picks the route through the `os` input of the
pinned `trusted-mac.yml`: only `os: macos-latest` reaches the owner Macs (for the tasks and owner gate above), every
other value (`macos-15`, `macos-14`, `ubuntu-latest`) is hosted, so routing needs no edit to the pinned file and no
runner-group change. Callers never name a self-hosted label. `scripts/mac-ci-routing.json` is the machine-readable form of
this table; `scripts/tests/mac-ci-routing.test.mjs` fails if a self-hosted-only job is routed to hosted (or the reverse)
or if a row is missing here. Evidence window 2026-11-16 to 2026-11-30: `transport` queued up to 82 min on the owner Mac
(21 min median run, 60 max) against 3 to 5 min hosted; `sequences` queued up to 281 min against 1 to 2 min hosted.
`U6StatusItemFrameTests.testHostedStatusItemTitleChangePublishesLastSettledTopFrame` fails on hosted (environment), and
the full GUI leg hit its limit on hosted after large merges, so the GUI classes stay on the owner Macs.

| Workflow | Job | Runner | Reason |
| --- | --- | --- | --- |
| `desktop.yml` | `native` | self-hosted | GUI leg needs the owner GUI Macs (window server, Keychain prompts); the full suite hit the 70 minute limit on hosted |
| `desktop.yml` | `native-owner-gui` | self-hosted | ownerGui classes cannot pass on a hosted Mac (signature, Keychain or a system permission of the signed app) |
| `desktop.yml` | `runner-probe` | self-hosted | probes the owner runners themselves |
| `mac-compile.yml` | `compile` | self-hosted | owner compile pool (D486), started by hand; pull requests compile in the hosted build job (#3032) |
| `mac-compile.yml` | `seed` | self-hosted | the build seed lives on the runner that wrote it; one leg per runner slot label |
| `mac-compile-pr-job.yml` | `build` | hosted | compile and test the pull request head and comparison base (#3032) |
| `mac-compile-pr.yml` | `pictures` | hosted | independent AppKit captures for heads with a Design-captures declaration (#4098) |
| `desktop.yml` | `native-headless` | pooled | An admitted main dispatch prefers an idle non-GUI owner Mac in fresh inventory (#4211). Otherwise use hosted macos-latest. |
| `desktop.yml` | `native-hosted` | hosted | D62 hosted GUI pool (macos-15 has a window server) |
| `u11-native.yml` | `native` | hosted | 13 of 14 recent hosted runs passed in 18 min median (the one failure was a compile error) |
| `u4b-engine-client.yml` | `transport` | pooled | Admitted dispatches and standalone pushes on protected main prefer an idle non-GUI owner Mac in fresh inventory (#4211). Otherwise use hosted macos-15. Linux still covers PRs. |
| `u6-engine-store-core.yml` | `sequences` | pooled | Admitted dispatches and standalone pushes on protected main prefer an idle non-GUI owner Mac in fresh inventory (#4211). Otherwise use hosted macos-15. Linux still covers PRs. |

The pooled jobs use `scripts/ci-pool/select.mjs` with repository-wide occupancy for
`modelplan-mac-nongui`. They run hosted when the pool is full, discovery fails or owner
admission is unavailable. D94 lending applies. The standalone Claude Code job stays hosted because
the current pin supplies that task only inside the protected main train fallback. Linux PR coverage keeps its existing routes.
The main train and desktop main dispatches select the same non-GUI pool for `native-headless`.
All four callers require a push or dispatch on protected `refs/heads/main` for owner selection.
Pull requests, merge groups and other branches stay hosted. A missing or stale owner
selection uses hosted `macos-latest`; the train judge accepts headless evidence from either
admitted pool. The merge-queue native-headless leg stays hosted.

### Live runner inventory (#2430)

The three selectors (GUI, non-GUI, compile) place work on an owner pool only when GitHub's own runner list shows it
online. `runner-inventory.yml` reads the runner groups once per selection and returns counts per pool, plus the
numeric IDs of the runners that hold the compile seed slots.

| Inventory | Decision |
| --- | --- |
| GUI or compile: a runner online with every required label, idle, and a slot free under the configured capacity | Owner pool |
| Non-GUI: the same, on admitted main work | Owner pool |
| Online but busy, or reserved by queued jobs | Occupied: hosted, also when hosted GUI capacity is full or the GUI partition differs from main |
| Online, but a job waited longer than the fallback limit | Hosted. Occupied, unless a runner is idle and no job runs: then the pool takes no work and the run warns |
| Offline, missing, wrong labels, unreadable, incomplete, or over 90 seconds old at the decision | Hosted, also when hosted capacity is full |

The non-GUI selector checks owner capacity at the start of the run regardless of hosted load (#4211).
The owner pool takes one job at a time. A queued or running owner job reserves that slot, including within the same run.
The compile pool keeps its own order (D486).

An online runner proves only that it is connected. The existing admission and GUI session rules still apply. A pool
without jobs is not evidence of anything.

- **Required owner GUI leg.** When a run read the inventory and no GUI Mac is online, `native-owner-gui` is not queued.
  `gui-owner-unavailable` fails the run ("not measured on owner hardware"), and the nightly alert reports it. A busy Mac is
  waited for. With the switch on, a nightly run without any inventory also ends as not measured. With the
  switch off, and in the merge queue, no inventory is read and the leg waits as before.
- **Credential.** The secret `RUNNER_INVENTORY_TOKEN` (fine-grained, organization permission "Self-hosted runners: read")
  lives in the environment `runner-inventory`, which only `main` may use.
  A called workflow receives an environment secret only when each called workflow declares it and each caller passes it.
  The main train's non-GUI job passes it through `nongui-pool.yml` to `runner-inventory.yml`, and
  `runner-inventory-proof.yml` passes it directly to `runner-inventory.yml`.
  One step reads it, and that step runs main's `scripts/ci-pool/inventory.mjs`.
  `scripts/workflow-policy.mjs` (`runnerInventoryProblems`) rejects any other use.
  Pull requests, merge groups and other branches skip the read, so their selectors pick hosted.
- **Lost inventory.** With the switch on, a read that failed, timed out or never started leaves a warning on the run (job
  `warn` in `runner-inventory.yml`). It fails nothing by itself: the selectors treat every owner pool as unavailable.
- **Switch.** `MAC_POOL_INVENTORY=on` turns the read on for the selectors. Unset, automatic routing stays hosted. It does not
  decide where the main train's GUI legs run (#3250).
- **Proof before the switch.** Dispatch `runner inventory proof` on `main`. It reads the live list and prints what each selector
  would pick, and routes nothing. `credential=invalid` proves the credential-failure fallback. Record one run each for
  owner selection, busy fallback, offline fallback and credential failure.
- **Maintenance overrides.** The `gui_pool=owner-mac` input of `desktop` and the `pool=owner` input of `mac-compile` skip
  the check. No variable or automatic path does.

Owner decision D94 (2026-11-09) lets the second GUI runner help with non-GUI work when no GUI work needs it.
The "Refuse the GUI Mac" step that opens every non-GUI job still refuses a runner whose name contains `gui`,
with one exception: the runner named exactly `modelplan-mac-gui-2` is accepted while the repository variable
`MAC_GUI_LEND` is `enabled`. `modelplan-mac-arm64-1` is the V1 verification host and is refused by name
whatever the switch says; it is never lent. `scripts/workflow-policy.mjs` (`guiGuardProblems`) compares the
step line for line, so a wider pattern, a default-on switch or a missing V1 refusal fails source policy.

The coordinator's lending script runs every 5 minutes. When no GUI job is queued or running and at least
three non-GUI jobs are queued, it sets `MAC_GUI_LEND=enabled` and adds the `modelplan-mac-nongui` label to
`modelplan-mac-gui-2` (runner id 263). As soon as a GUI job is queued it removes the label and sets
`MAC_GUI_LEND=disabled`; a non-GUI job already running there finishes (at most 30 minutes, the longest non-GUI job timeout). It never touches
`modelplan-mac-arm64-1` (runner id 76). Changing labels needs an org runner-admin token, which the
coordinator holds; GitHub Actions never sees it.

The guard lives in `trusted-mac.yml`, so the change needs new caller pins. Before the pin PR merges, the
owner adds the new ref (`modelplan/modelplan/.github/workflows/trusted-mac.yml@<commit>`) under the
organization's Settings, Actions, Runner groups, `modelplan-mac`, allowed workflows. Then apply the
`mac-pin-allowed` label and post a PR comment whose first line is `MAC-PIN-ALLOWED: <full workflow SHA>`
for each new ref. The gate reads the current comments, so changing a pin requires approval for the
replacement SHA and deleting an approval withdraws it. Keep the old refs until the PR has merged,
and merge it with a merge commit so the pinned commit stays reachable.

The native suite runs as two parallel legs. `task: native` keeps the GUI
label and runs everything that may need a window server. `task: native-headless`
uses either runner pool for eligible PRs after the pin rollout and stays hosted in the merge queue (D246 reverted). It runs the app-integration XCTest classes listed in
`desktop/native/tools/ci/native-test-partition.json`, plus the pure contract,
logic and packaging-binary checks. The list is opt-in: a new class runs on the
GUI leg until it is added. `native_test_partition.py check` (Linux and both Mac
legs) refuses a listed class whose source uses window-server APIs or builds a
Dock/entry factory without `createsNativePanels: false`. Each leg derives its
share from the same `swift test list`, runs it with one shared selector
(`--filter` on one leg, `--skip` on the other) and then verifies from the XCTest
log that it executed exactly its share. Only skips named in `allowedSkips`, each
tied to one leg, are accepted, so a test cannot pass by skipping on the wrong leg.
On the hosted GUI leg a skip counts only when its entry says `ownMacSkipsToo`: a test that the owner's Mac runs must run there as well (#3053).

The desktop workflow's `mac_ci_probe=true` dispatch runs only a probe. Its
`mac_ci_probe_mode` selects `cli` or `gui`. The owner can use this narrow dispatch
to validate the runner without changing the general switch or launching all
product checks. Acceptance must verify the assigned runner identity and the
probe result; an online status alone is insufficient.

## GUI leg on hosted Macs

Hosted macOS runners have a real WindowServer session. `MAC_CI_GUI_POOL=hosted` (or a `desktop` dispatch with
`gui_pool=hosted`) splits the GUI leg in two (owner D62, 2026-11-08): `native-hosted-gui` runs the
`hosted-gui` leg on hosted `macos-15`, and `native-owner-gui` runs only the `ownerGui` classes of
`native-test-partition.json` on the owner's GUI Mac. `native_test_partition.py` derives both from the same
listed suite and verifies each, so together they are exactly the old GUI leg. The hosted leg has no off switch (#3053): it
runs all of its classes, and its step `Hosted GUI leg: every mapped class ran and passed` succeeds only after the share check.
When its test process ends by a signal, `gui-watchdog.pl` prints the frames of the crashed thread and puts the crash report of that
process into the `gui-leg-log` artifact (#3033). At the deadline it samples the live XCTest process in the test group
before stopping it. If XCTest has already gone, it samples the command that started the group. The failed PR GUI step
uploads its batch logs and diagnostics in `gui-classes-log-<sha>`. Both artifacts include the tested commit, runner image
version when available, macOS build and Xcode version. On an owner Mac the watchdog keeps no raw crash report or sample.
The GUI artifact there includes the exception codes and selected crashed-thread frames, or selected sampled frames on a
timeout. The watchdog reads the sample through a pipe and omits paths, arguments and unrelated images.
A class goes on `ownerGui` when it cannot pass on a hosted Mac, with one of the closed reasons in `ownerGuiReasons`: second
display; real sleep and unlock; signature, Keychain or a system permission of the signed app; an installed vendor app; frame
cost on a known GPU. The hosted leg's summary names each of them as NOT RUN. The list is empty since #4336:
`D41KeychainJourneyTests` and `DockAccessibilityFrameTests` passed three of three hosted runs. With an empty list a hosted run
starts no owner leg. With `QUEUE_MAC_MODE=legacy` the merge gate still asks a hosted full group for that leg, so such a group
fails until the gate reads the empty list. The hosted display has 1024 x 768 points, so the
job hides the system Dock to leave room for the cockpit window. A `gui_pool=hosted-only` dispatch runs the hosted leg alone and
starts no owner Mac; it proves nothing about the `ownerGui` classes, and the merge gate does not accept it for them. Unset, `gui-pool` (desktop.yml) chooses the owner GUI Mac when the live inventory shows it online with a free slot,
and otherwise selects the hosted split. `MAC_CI_GUI_POOL` and the `gui_pool`
dispatch input can force `hosted`; only the input can force `owner-mac`. The selector uses the read-only Actions token and defaults to one owner GUI
slot (`MAC_CI_GUI_CAPACITY`). A GUI job queued for more than `MAC_CI_POOL_FALLBACK_MINUTES` (default 15) sends
later runs hosted. The automatically routed hosted GUI leg uses two GitHub Actions concurrency groups (one with
`MAC_CI_HOSTED_GUI_CAP=1`). Explicit hosted dispatch bypasses those groups. No compile is routed to the compile Macs
automatically (#3032). The non-GUI test legs described above select their own pool independently of GUI capacity.

"Hosted" always keeps the split above: `native-hosted` takes every GUI class except the `ownerGui` ones, and the
`ownerGui` classes never run on a hosted Mac. `gui-pool` compares gui-scope's class selection with the manifest's
`ownerGui` list: with none selected (a PR GUI dispatch of other classes) `native-owner-gui` is skipped instead of
queueing for a GUI Mac, and modelplan-gates accepts that for a PR GUI run whose recorded plain class list holds no
`ownerGui` class (rules.mjs `prGuiState`; a hashed record or an unreadable manifest keeps the pair required). A targeted
dispatch checks the selected classes against main’s partition. A disagreement requires the whole owner GUI leg. The merge
queue and the nightly select `full`, so they always run it. With `ownerGui` classes in scope and the GUI Macs down
the leg keeps waiting while owner admission is enabled. When admission is disabled, a required owner leg produces an explicit failure unless approved deferral applies. Owner decision 2026-12-02: in the merge queue,
when the GUI Macs have started no GUI job for 30 minutes (`MAC_CI_OWNER_DEFER_MINUTES`) while GUI work waits (a GUI job
queued that long, with complete recent job evidence), `gui-pool` sets `deferred=true`; `native-owner-gui` is
not started and the `gui-owner-deferral` job records `pr= head= classes=` (notice annotation and job summary) in its
place. modelplan-gates accepts the group only with that recorded job (and `native-hosted` green), and only once main's
`rules.mjs` carries `GUI_OWNER_DEFER_MARKER`. The nightly main GUI run (`full`) runs the ownerGui classes; if it fails,
`gui-deferral-alert` names the deferred PRs whose queue commit is not in the commit of the last nightly with a successful owner GUI job, whatever the rest of that run concluded (error annotation, summary, an issue). A running or
recently started GUI job, or no evidence of an outage, means no deferral: the leg waits. A deferred run never covers
another group (`coverGuiState`), and a leg already queued on a dead Mac cannot be deferred in its own run.

## Ordinary owner Macs for headless workflows

`MAC_CI_NONGUI=enabled` (owner D62, 2026-11-08) moves the `u11-native` task of `trusted-mac.yml` to the
owner's ordinary Macs. It routes to the label `modelplan-mac-nongui`, which only the non-GUI runners carry,
so the GUI Mac is never selected; the job also refuses to start on a runner whose name contains `gui`.
The owner gate is the same as above. Unset or any other value, or an outside actor, uses hosted `macos-15`,
the oldest supported macOS. `U11 native cockpit` calls the task at a pinned commit, so enabling it needs
that commit admitted by the runner group as well. It runs for merge groups and main only: a pull_request never starts
it (D587 WP5), so no PR head reaches an owner Mac through this variable.

On a reused Mac the job keeps everything it writes in its runner temp: `HOME`, `CFFIXED_USER_HOME`,
`TMPDIR`, the XDG, Codex, Claude, ModelPlan, Go and npm caches are redirected there, the checkout keeps no
credentials, and a final step removes `.tmp` and `node_modules` whatever the result. The runner empties its
temp directory around each job, and the next checkout cleans the workspace.

The packaged-app walkthrough (`test-build-walkthrough.yml`) stays hosted: it needs a logged-in window
server, Accessibility and screen capture, and posts real pointer input, which an ordinary owner Mac either
lacks or shares with the GUI Mac's session.

## Main train (D587 WP2)

The protected-main `train-cadence.yml` dispatches `train.yml` if main has moved since the last train request. The
`ci` run of a push to main starts it (that run skips every job while the train is on, #3336), and so does 17 minutes
past every UTC hour, because GitHub schedule delivery is unreliable (#2481, #2804, #2955). It can also be started
manually. Every start reads main's current head. The train runs every leg on one commit at a time. Only main's protected ref joins the serialized train group.

One admission rule (`recentTrain` in `scripts/train/cadence.mjs`) holds for every trigger and for a candidate
reservation: no new train within three hours of the last one. A waiting request counts from when it was made, and a
rerun from its own start. A run cancelled before any job, a run with a skipped plan and a dispatch that main had left do
not count. If the recent trains cannot be read, no train starts. A held merge or tick dispatches nothing: the next one
reads main again. A held reservation fails. The recovery procedure is below.

The cadence run fails if main changed and no train has started for four hours. The AO automation is the missed-tick
check that does not depend on GitHub starting a run. Configure the AO check to run hourly in a reviewed
protected-main checkout of modelplan/modelplan, with Node.js 24 and a read-only Actions/contents token injected
as `GITHUB_TOKEN`. Run `GITHUB_REPOSITORY=modelplan/modelplan node scripts/train/cadence.mjs check` from the
repository root. Cancelled attempts with zero jobs cannot clear that finding. A nonzero exit is a finding. The AO check does not dispatch or cancel trains and needs no coordinator cron entry.
Rollback is to restore the main push trigger in `train.yml` and disable the cadence dispatch.

The pinned `trusted-mac.yml` runs `perf` on hosted `macos-15`, only for a train dispatched with `owner_gui` (see below), and
`native-headless` on the ordinary owner Macs when available. When native-headless falls back to hosted, every train requests
**six hosted Macs**, and one with `owner_gui` a seventh. It schedules U11 and the hosted GUI leg in sequence.

| Hosted jobs | Checks |
| --- | --- |
| `hosted-mac-cockpit` on `macos-15` | Cockpit SPI tests, sequences, pointer helper, engine Drive, fake credential contract, Swift decoder, universal helper, Claude Code and notices |
| `hosted-mac-dock` on `macos-15` | Official Dock geometry, transport and Dock host-port contracts |
| `hosted-mac-evidence-v3` on `macos-latest` | U10 candidate packaging, U14 macOS app evidence, packaged app smoke and the neutral build |
| Separate hosted jobs | U11 native, hosted GUI (ordinary trains) and native-headless (when the owner pool is unavailable) |

The three shared jobs run each check as its own named step, at the train commit, with its own timeout and artifacts.
A failed check leaves its job red and later checks run. Each job resets its checkout between checks.
Swift decoder and Claude Code use explicit 15-minute limits in the shared job. The other checks keep their original
limits. Rerun uploads with formerly SHA-only names add the attempt to preserve earlier evidence. The U10 step
still requires the portable contracts from its called workflow. U14 runs whether U10 passes or fails.

For #4429, the cockpit and Dock jobs both start after the plan. The old job took 38 minutes in run 52922798930.
The reported step times add up to about 21.3 and 16.7 minutes for the two jobs before startup and cache costs.
The Swift builds already used distinct scratch paths. Transport builds its own binaries and repeats its tests
within the same action. The extra hosted request can wait for a slot when all five are occupied.

Land only after 1.0.0-beta.7 is published. Compare three green trains before the split with three after it,
matching the dispatch mode and runner routing. Record each run ID, elapsed time from run start to finish
and the sum of start-to-finish minutes of every Mac job, including retries. Compare median elapsed times
and revert the split if the gain is less than eight minutes.

Before #1952, each of the last three successful trains requested 17 hosted Macs. Summing their standalone
wall times gives 19:26–22:06 for the short checks and 12:22–19:29 for the two evidence checks. U11 native
ran for 20:02–21:41. Removing repeated job startup, checkout and completion from the baseline gives
17:21–19:47 for the short checks and 11:49–18:49 for the evidence checks. Those workload estimates were below U11
on each baseline train. Compare the first complete trains after merge in #1952, including hosted acquisition waits
and each shared job's actual wall time against U11 native.
[Run 49687703451](https://github.com/modelplan/modelplan/actions/runs/49687703451),
[run 49517098514](https://github.com/modelplan/modelplan/actions/runs/49517098514),
[run 49499285567](https://github.com/modelplan/modelplan/actions/runs/49499285567).

While `vars.MAIN_TRAIN` is `on`, a workflow's own push run skips the macOS legs the train runs (`PRE_MERGE_SKIP` and
`TRAIN_OWN_SKIP` in `hosted.mjs`), so each main commit does not ask for the same hosted Macs twice. Path filters do not
apply in the train, so it runs every leg on the newest commit. With the variable unset or `off`, the push runs carry
the legs again. A reusable workflow called by the train uses `github.workflow_ref` to run its own Linux checks and
only the macOS legs still assigned to it. The `universal-helper` workflow always keeps its push run because it
supplies the pinned credential helper from a wholly green run. `post-merge-hosted.yml` reads the finished trains (with the
train off: the push runs) and keeps one `post-merge-red` issue for these legs, plus `native-headless`, `transport` and
`sequences`. A leg that ran on an owner Mac after hosted misses (D857, below) is read from that job.

A merge group tests exactly the commit that lands, so a push to main starts no second test run (#3336). The Linux jobs
of the workflows the merge group runs follow the same switch as the macOS legs: while the train is on, a push runs none
of them. `repo-checks` is still to be decided in #3336. `u11-cockpit`, `official-visuals`, `transport-fuzz`,
`u11a-aggregate` and `u14-harness` have no push trigger at all. `queue-parity.test.mjs` lists each push trigger that
stays, with its reason. A commit that reaches main without the queue is seen in GitHub's activity list of `main`
(`activity_type`), watched by the coordinator.

The pinned `trusted-mac.yml` admits only `train.yml@refs/heads/main` on a protected
ref for this (`TRAIN_MAC_CLAUSE` in `scripts/workflow-policy.mjs`), and each train leg's first step compares caller and
ref exactly (expressions ignore case) and stops a hosted fallback.

### GUI legs without a GUI Mac (#2507)

No train asks for the owner GUI Mac (#3250, #4336). In every train the hosted `train-native` starts after
`hosted-u11-native`, even if U11 failed or got no runner. The measurement of an `owner_gui` train starts after the plan. Neither leg reads inventory.
The daily candidate uses the performance result of the full train. A manual desktop dispatch can still measure performance.

A commit that is to be released needs a passing performance measurement. The input `owner_gui` of `train.yml` (default false)
adds it to that one train, on a hosted Mac, and again in a rerun. The GUI tests run on a hosted Mac too (#4336), so no train
proves a class listed in `ownerGui`: while that list is not empty, a public release stays refused. While the commit is the head of main:

```sh
gh workflow run train.yml --ref main -f owner_gui=true -f expected_sha=<sha>
```

A release reservation (below) dispatches the same train. Recovery from hosted misses of the other legs still follows
`MAC_POOL_INVENTORY`.

| Leg | On a hosted Mac | Owed before a public release |
| --- | --- | --- |
| `train-native` | `native-hosted-gui` on `macos-15`: native XCTests, Settings, Dock, AppKit, window/input and primitive checks, and every app-integration GUI class except those in `ownerGui` | The `ownerGui` classes of the judged commit; none since #4336 |
| `train-perf` | The WP-17 measurement on `macos-15` in an `owner_gui` train | A passing measurement at the commit |

The result of the performance measurement is a report on every pool (#3250): a failed, timed out or cancelled job fails no
train and holds `green` back from no commit. Only the ordinary plan step permits an absent report. Trains with `owner_gui` and older
trains still require the measurement job. A missing, skipped, unfinished, wrong-commit or wrong-runner required job fails the train. A
failure is told in the train's summary and check, and the sweep below opens or updates one `TRAIN-PERF-FAILED` issue (label
`train-perf-failed`). The measurement stays owed until it passes at that commit, on a hosted Mac or, in older trains, on the owner Mac;
`verify` marks a failed one `measurement FAILED`.

A hosted `train-native` counts as passed only when its proof step (`hostedFallback.proof` in `policy.json`) succeeded, that is,
every class of the hosted share ran and passed (#3053). Then `train-ok` is `success` and `green` moves, and the check lists what
is owed. The owed evidence belongs to a release candidate, not to a train: `train.mjs verify` refuses a public release without
it, and with `--allow-owed` lets a private owner build or a CLI release pass and names what was not run: the owed classes are about the Mac app.

Without that proof (no such step, a skipped or unreadable one) and with everything else passed, a separate `train-deferred`
check is `success` and lists the missing evidence, `train-ok` is `neutral`, and `green` does not move. A failure stays a
failure, and a hosted pass does not replace a test that failed on owner hardware in an earlier attempt of the run, unless
the owner Mac passed the same leg in a later attempt. A rerun keeps the inputs of its run, so a rerun of an `owner_gui` train
measures again.

An owner Mac can also take a job and refuse it at admission, before the commit is checked out (#2751). GitHub records that
as a failed `Set up runner` step with a skipped checkout. With the switch on, a refusal counts as "pool unavailable": the
`requeue` job of `train-ok.yml` retries that leg once: `native-headless` on a hosted Mac, a GUI leg of an `owner_gui` train on
the owner Mac again. Until then the leg is an infrastructure failure. A leg that failed after the checkout is a real failure: this retry never
starts it, and no hosted pass replaces it.

For `native-headless`, only the first train attempt can select the owner Mac. A retry uses hosted macOS even when
the selector ran again. `retryTrainAcquisition` in `scripts/merge-gates/hosted-retry.mjs` handles the admission refusal.
After ten minutes in the owner queue, the sweep cancels the first attempt and retries only `native-headless` on the same run
if every other job has finished with success, skipped or neutral.
If the owner Mac disappears without a failed step, the train counts the leg as not run and retries it once on hosted macOS before publication.
The pinned workflow checks Xcode 26.6 build 17F113 before building. Free memory, free disk and toolchain admission before checkout
require the trusted runner hook to refuse the job at `Set up runner` for the existing refusal path to apply.

The `train-ok` summary lists each native-headless attempt with its assigned pool, selector reason, wait from
job creation to start, runtime from start to completion and loss as classified by `headlessLoss`. Missing
timestamps and unassigned jobs have unknown times. A hosted retry has its own line. An unreadable selector
annotation leaves the reason unavailable and the verdict independent of reporting.

The runner start hook is responsible for memory and disk checks. Mac maintenance must confirm its thresholds.
The pinned Xcode check runs after checkout, so a wrong build fails the leg unless the hook refused it first.
The ten-minute queue limit covers waiting for assignment. Once running, the pin gives native-headless 90 minutes
on either pool. A separate pin PR would need an owner-only runtime limit tied to hosted duration and a distinct
infrastructure result for a slow leg or wrong Xcode, with one hosted retry and preservation of failed tests.

The `owner-evidence` job of `mac-compile-sweep.yml` (`scripts/train/owner-evidence.mjs`, every ten minutes) follows the
open obligation: a train whose hosted GUI leg proved nothing, once that lasts two hours, or at once a release candidate reserved
in the last day that owes any owner evidence. It opens one `TRAIN-OWNER-DEFERRED` issue (label `train-owner-deferred`) for Mac maintenance. It says whether a GUI Mac is offline,
online (busy, or refusing the job: no outage) or not known. Later commits update that issue, and
a full train with passing GUI legs closes it once no candidate owes evidence. The three-hour cadence measures a new commit on its own.
When main does not move, the job repeats the deferred train at the newest commit: only with an idle GUI Mac and no train
waiting or running, two hours apart, and at most twice per commit. It never repeats a failed train, whose red path stays in
charge. A candidate must be reserved again after recovery.

`train-ok.yml` (main only) evaluates finished trains. It is started, in this order:

1. **Normally by the train itself.** The last job of `train.yml`, `start-train-ok`, dispatches `train-ok.yml` with the run
   id and attempt, whether the train is green, red or cancelled, and again in every rerun. The train is still in progress
   then, so the `wait` job of `train-ok.yml` (`scripts/train/await-train.mjs`) holds the requeue and the evaluation until
   that attempt is completed. After five minutes it fails, and nothing is evaluated; an API read gets only the time that
   is left, and a result that arrives later is not accepted. The job is no leg: its result changes no verdict, retry or
   fallback. A cancelled rerun of this job alone leaves the verdict to the legs of the earlier attempts.
2. **Backstop: the sweep.** The `owner-evidence` job of `mac-compile-sweep.yml` (`scripts/train/start-publisher.mjs`) looks
   at the attempt that finished last and dispatches `train-ok.yml` if no publisher run evaluated it, at most twice per
   attempt. A publisher run that only requeued is no evaluation. The sweep is scheduled every ten minutes, but GitHub
   delivered it only four to six times a day from 18 to 22 December 2026, so this can take hours.
3. **Last resort: by hand.** Dispatch `train-ok.yml` on `main` without inputs. It evaluates at once and waits for nothing.

GitHub creates no `workflow_run` run for events of the workflow token, with which the cadence starts trains
([GitHub's rule](https://docs.github.com/en/actions/concepts/security/github_token)); only `workflow_dispatch` and
`repository_dispatch` are exempt. The `workflow_run` trigger still fires for a train that a person started, which is then
evaluated twice. A repeat is harmless, because the publisher rereads everything.

`train-ok.yml` runs `scripts/train/train.mjs publish`. It judges each recent train commit from GitHub's job records against
`scripts/train/policy.json`: the exact commit, the run's current attempt, an owner Mac for the owner legs, and every
hosted macOS leg in the same run, with the D857 substitution below. The shared jobs supply one completed step
result per check. The reader also accepts the original job records from trains before the change. The last read before any success
lists the train runs at that commit again: the judged run must still be the newest, completed, at the judged attempt. It publishes the check run `train-ok` (app github-actions;
`external_id` = `train-ok:<publisher run>:<attempt>:<train run>:<train attempt>`; the newest one on a commit wins, so a
later failed attempt supersedes an earlier success) and moves `green` forward, fast-forward only, to the newest passing
commit, written with the modelplan-gates App token (environment merge-gates), and only while green's ruleset is
publisher-only: creation, update, deletion and non_fast_forward rules, bypass for that App alone (read back each time).
`node scripts/train/train.mjs build-check --sha <sha> --walkthrough-run <id>` allows a test build only for a commit with
its own passing, re-confirmed train, at or behind `green`, and a green `Test build walkthrough <sha>` run (D553)
whose `walkthrough (synthetic)` and `notch-geometry` jobs ran and passed (#2552). Right before it allows the build it reads
the train runs and the walkthrough run again, and refuses when the walkthrough's attempt changed or it is no longer green (#2818).

For a macOS release, record the exact candidate SHA and its own current passing train run and attempt. The
[release runbook](../desktop/native/update/README.md#releasing) dispatches the release workflow with `expected_sha`; the
commit may lie behind main's head, so landing does not pause for it. A newer `green` alone does not establish proof for the candidate.

A red train (D587 WP3, `scripts/train/red.mjs`): the first red commit after `green` gets its failed legs rerun once
on the same commit. If the owner Mac is lost without a failed step and no other leg failed, the first test failure
on the hosted retry still gets one ordinary rerun. A failure that does not reproduce is a flake and opens nothing. A failure is reproduced only when
both attempts failed the same legs in the same step, each a product failure outside runner and toolchain setup. It is
then attributed over the first-parent range from `green`: only when GitHub records every commit in it as a pull
request merged into main as exactly that commit, every diff is readable, and exactly one of them changes anything
outside `docs/` and root markdown is that PR the culprit. Two candidates, a direct push, an unreadable diff,
infrastructure or a mix stay with the fixer. One `train-red` issue per red range records it; it closes when `green`
passes the red, but not while an open pull request names it as its issue (`Closes` or `Part of`): the merge queue would
refuse that repair, so the issue stays open with nothing added to it (#4281). All of this runs only with `TRAIN_RED_INCIDENT=on` (unset: no rerun, no incident, no revert). The incident shows leg keys,
classes and failing step names. A failed shared step identifies its check. Because the API reports one result covering
setup, the workload and uploads, that result alone cannot authorize an automatic revert. With `TRAIN_RED_INCIDENT=on` and `TRAIN_REVERT=on` (environment `train-revert`, secret `TRAIN_REVERT_TOKEN`) a culprit gets one
revert PR (`scripts/train/revert.mjs`), unarmed, through the normal review and checks. The writer re-reads green, the
train attempt and the attribution before any write, and finds an existing PR by its branch instead of opening another.

When a replacement already ran a hosted miss and `MAC_POOL_INVENTORY` is on, the red rerun starts one failed job only, so the covered leg does not run
again. That job may be a whole shared Mac that failed outside its named checks. If no failed job can be started on its own,
the incident opens at once (#2555).

### Hosted macOS capacity while trains wait

Owner-approved train rule (2026-12-21), `scripts/train/busy.mjs`. If the API cannot be read, the job or the train runs as before.

- **Scheduled macOS jobs.** The daily candidate skips dispatch while a main train is queued or running.
  The daily walkthrough runs one leg at a time with geometry beside it. Manual main dispatches run all legs.
  The pull request Mac job does not wait: the merge gate needs its verdict.

### First unattended red

Before activation, run `node --test scripts/tests/train-red.test.mjs`. With a
read-only token, a main checkout and `TRAIN_RED_INCIDENT=on` in the local
process environment, run `node scripts/train/red.mjs --dry-run` to inspect the
current plan. It reports the failed job retry and retained passing jobs, or the
incident state and conditional revert plan after the retry. It performs no
writes, including to the workflow output. The replay fixtures cover public job
and step outcomes from three failed trains; the repeat attempt and merge range
are controlled test inputs.

Maintainers can activate in stages:

1. Leave `TRAIN_REVERT` unset. Set the repository variable `TRAIN_RED_INCIDENT`
   to `on`. The next red completion will retry failed jobs once on the same
   SHA even while newer first attempts wait in the serialized queue. A passing retry opens no incident.
2. If the retry stays red, inspect the single `train-red` issue for the green
   and first-red SHAs, attempt numbers, failed leg keys, classes and first
   failing steps, merge range, attribution and explanation. Check any
   attributed culprit against the two attempts and verified merge range.
   Shared check failures and incomplete or setup evidence go to the fixer.
3. After reviewing that behavior, configure the `train-revert` environment
   for protected main and its `TRAIN_REVERT_TOKEN` secret (author token with
   contents, pull requests and issues write access). Enable `TRAIN_REVERT`
   only then, if automatic revert PRs are desired. The separate writer
   rechecks the evidence and opens at most one unarmed revert PR for a proved
   culprit, subject to ordinary review and checks.
4. Unset `TRAIN_REVERT` to stop revert PR creation while keeping incident
   reporting. Unset `TRAIN_RED_INCIDENT` (or set it to `off`) to stop the red
   and revert jobs. Cancel an already running job if necessary. The normal
   train publisher and build hold remain in effect.

A newer dispatch never cancels a running train. `main-train` uses `queue: max` to retain pending runs up to GitHub's
queue limit (formerly one pending run could be replaced), and every called workflow's own group is keyed by
`run_id` outside pull requests. What does end hosted legs is GitHub not starting them: a
GitHub-hosted macOS job that gets no machine is cancelled with no runner and no step, and its check run says "The job was
not acquired by Runner of type hosted even after multiple attempts" (D648, 12-08: every cancelled leg of every started
train). Before publication, `train-ok.yml`'s `requeue` job (`scripts/train/requeue.mjs`) retries confirmed
acquisition misses on the newest completed train at the same commit. #2562 allows an all-miss failed-jobs retry
while newer first attempts wait, provided no other rerun is outstanding. When main is idle, an eligible miss can
also be retried individually alongside a real failure or an exhausted miss. The retry budget is one retry per
ordinary job and two per shared Mac job. Passed jobs carry into the new attempt. Product failures, jobs that ran,
and cancellations without the acquisition annotation are ineligible for acquisition retry. Switch: `TRAIN_REQUEUE=off` stops it. A leg that an owner Mac
already ran for this commit is not requeued: its owner result stays valid while other legs are retried.

D857 keeps a hosted first attempt for its allowlisted macOS legs, including U11 on `macos-15`. After two confirmed misses
(the hosted acquisition annotation) on the same commit, the train can ask the
pinned `trusted-mac.yml` for one run on `modelplan-mac-nongui`. The selector reads the history of that commit, including
the job attempts of earlier main train runs. The pinned job checks protected main, the push or dispatch event, the
caller and the current attempt before admission. It applies the D94 runner guard and checks out the train SHA without
persistent credentials. The allowlist is `FALLBACK_LEGS` in `scripts/train/fallback.mjs`. It covers the non-GUI checks
for Claude Code, the Dock host port and geometry, notices, U11, the U14 engine drive, the Swift wire decoder, the fake
credential contract and the pointer helper. GUI, packaging and helper production stay hosted. The policy tests keep the
pinned workloads in step with their hosted commands.

Without `MAC_POOL_INVENTORY=on` that is the whole rule: no inventory is read, and a missed shared job holds every fallback
back until its last hosted attempt. With the switch on (#2507):

- One confirmed miss is enough, but the live runner inventory must show an idle non-GUI owner Mac, one leg per idle Mac.
  Otherwise the miss stays with the hosted retry, and the selector logs why.
- A shared job still waits for its last hosted attempt, because some of its checks have no owner task. Other legs do not wait for it.
- The owner result still counts in a later attempt of the same train that leaves the leg out or misses it again, but only
  while nothing ran that leg afterwards. An earlier hosted pass never covers a later miss.
- `neutral-build` is a step of the shared evidence job (#2568), so it follows that job's rule: it has no owner task and no
  second hosted start. A miss waits for the train retry.

Both recoveries run inside the same attempt, because the retry of a train starts only after the whole attempt ended.
Non-GUI legs always start hosted.

If D648 cannot retry because the budget is exhausted or another rerun is outstanding, a capacity-only train publishes a neutral `train-ok` and stays
unverified. An owner result can substitute for the missed hosted result only in the judged run, from the
attempt that recorded the miss, with proof of the miss and the owner runner. Every other required leg still has to pass before the train advances
`green` or authorizes a build. Actual job failures still hold the train as failures.

Switch: `MAIN_TRAIN=on` (unset: nothing runs, nothing is published). Rollback: unset it; `green` stays at the last
verified commit, and builds use only that commit or hold.

## Test build walkthrough

`test-build-walkthrough.yml` is a separate workflow on a hosted `macos-15`: it never uses the
pinned reusable workflow or the dedicated group. The daily candidate and manual dispatches name the full
candidate SHA. The title binds the subject and build-check reads the jobs to prove the walk ran.
It walks a packaged owner test app with synthetic
data and uploads screenshots and a manifest (45-minute cap). See
[WALKTHROUGH.md](../desktop/native/verification/walkthrough/WALKTHROUGH.md).

## Daily tested candidate

The daily candidate requires version 1.0.0-beta.8 with committed English and Chinese notes.
Set `DAILY_CANDIDATE=enabled` to enable the candidate, alarm and watchdog on protected main. At 10:17 UTC the daily
workflow checks the first-parent green commit. It waits for another day while a main train is active.
It prepares a package after an app change since the last package or published Mac release.
It also follows up on a private draft that still needs full proof.
App paths are desktop, CLI, Swift clients, app CLI schema and the Codex CLI pin. Planning checks the
required route cases, the updater key and both notes before checking the train.
The daily planner skips the pinned engine comparison. The release build compiles the engine from the app commit
and verifies the bundled helper against that commit before signing.
When performance is the only evidence owed, a deferred or failed measurement allows private delivery
after the walkthrough passes. The record lists the outstanding proof. Full readiness and publication
require a passing measurement at the candidate commit.
After private delivery, while the app is unchanged, the planner takes the newest first-parent commit
from the packaged one to green whose train passed completely, and prepares exactly that commit, also
after process-only merges. Only when there is none, and no train on that line is queued or running,
does it request a full train with `owner_gui=true` at green when it is the main head. The usual
three-hour admission rule applies. A failed train allows a new request on a later run. Once a complete
candidate covers the app changes, the planner stays idle. A failed delivery can retry with the same
proven walkthrough. A red job is reported as soon as polling sees it.

The candidate dispatch names the SHA, version and train and walkthrough run attempts.
The release job checks the evidence again before signing. Existing environment approvals apply.
Daily candidates use a separate queue and stop at the private draft before the feed job.
The readiness record includes the SHA-256 of each note at the candidate commit. A daily summary and 14-day readiness artifact report
the newest complete candidate, missing evidence at green and the oldest first-parent app change
since the highest published Mac build receipt. Ages use commit times. Without a published Mac release
the range starts at the root. The record uses the last 1,000 release workflow runs.

Every three hours the alarm checks the daily artifacts separately, even if the daily workflow never
started. It reuses one bot issue for a candidate older than 48 hours or a record gap of 30 hours.
The clock starts with the first enabled monitor run if there is no record. At 72 hours it adds `maintainer`.
Recovery closes the issue and removes that label.

The separate read-only `candidate-watchdog.yml` runs at minute 53 every three hours. It fails its own
Actions run if the last completed alarm failed, including an issue write refusal, or six hours pass
without a successful alarm. Its first enabled run starts that clock if the alarm never starts.
GitHub sends scheduled workflow failure notifications to the schedule actor. The maintainer needs to
own that schedule and enable GitHub Actions failure notifications. This channel works independently
of issue permissions.

## Cockpit perf measurement

The `perf` job of `desktop.yml` (WP-17, CKP-SHELL-19/53/54, G3-123) runs on a hosted `macos-15` when the workflow is dispatched
with `perf=true` (`gh workflow run desktop.yml -R modelplan/modelplan --ref <branch or main> -f perf=true`); that dispatch skips
every other job, and a PR or the merge queue never runs it. It builds the official cockpit and the synthetic-test CLI, runs
`CommunityCockpitEntryTests/testWP17CockpitMeasurement` (skipped unless `MODELPLAN_PERF_OUT` is set) and turns the app's own
timing lines into `perf-summary.json` and `perf-summary.md` with `desktop/native/tools/perf/perf_report.py` (median, p90 and n
per section, printed against the budgets in the step summary, uploaded as the `wp17-perf-<sha>` artifact). Since D653 it enforces
the budgets (CKP-SHELL-19/53/54, values unchanged): an over-budget median or p90 (visible 200 ms, animation 400 ms) or idle CPU mean (10%)
prints one `PERF OVER BUDGET` line per metric and fails the step. Detached timing uses four batches of ten valid cycles, with
a warm-up excluded from each batch. The summary shows each batch's animation samples and computes one median and nearest-rank
p90 across all 40. Any incomplete detached batch fails the measurement, as do fewer than ten required samples elsewhere or
fewer than 60 idle seconds. `--report-only` skips budget enforcement while still failing incomplete measurements.
A run on the GUI Mac needs a new `trusted-mac.yml`
task (its GUI leg compiles without the test SPI) and so a new pin and runner-group entry, as above.

### Linux reader and engine budgets (WP-17, Stability step S2)

On the nightly schedule, the hosted Linux `native-partition` job in `desktop.yml` builds the actual
`modelplan` binary and measures app-server startup across ten fresh homes containing the Codex accounting
fixture and a synthetic local quota snapshot. The initial subscription must show a current Codex Plus account
from local logs with the fixture's five-hour window, 77% remaining and exact reset time. The harness also
measures process CPU time and peak sampled RSS over 60 seconds after subscribing to rows in offline mode.
The scheduler fixture independently advances its injected clock over 24 hours
with six account scopes due as soon as the scheduler permits. One invocation of the synthetic reader counts as one
request. It also counts automatic backend views and times ten manual Codex dispatches through the scheduler to the
synthetic response. These results describe scheduler load and the offline engine. The packaged Mac app is required
for time to first painted rows, Dock and menu-bar interaction, native window and WebKit work, the full process tree's
idle usage, and refresh through the native client and Keychain handoff.

From the repository root on Linux, with Go and Python available:

```sh
out=$(mktemp -d)
(cd cli && go build -o "$out/modelplan" ./cmd/modelplan)
(cd cli && MODELPLAN_READER_PERF_OUT="$out/scheduler.json" go test -count=1 -run '^TestReaderPerformance$' ./internal/appserver)
python3 -B desktop/native/tools/perf/reader_perf.py --dir "$out" \
  --engine "$out/modelplan" --scheduler "$out/scheduler.json"
```

For a before-and-after comparison, build the other revision separately and run the same test fixture against it.
Pass its executable and fixture output via `--baseline-engine` and `--baseline-scheduler`. Both Markdown and
JSON are written under `--dir`. Schema 2 records startup as `firstCodexReadingMs`. Remeasure schema 1 engine
results with this harness for a like-for-like comparison because the earlier startup endpoint accepted
accountless rows and the idle sample used a home without quota data. Scheduler results use the same fixture
and remain comparable. The budget check uses the exact count in each of the 24 hours for each tool and
the exact backend view count for the day. Latency uses generous p90 ceilings to absorb runner contention.
`--report-only` prints over-budget results without a failing exit status.

### Packaged Mac reader and engine budgets

The manually dispatched `reader-perf-macos.yml` workflow on hosted macOS 15 runs the same scheduler fixture and offline
app-server probe with a 30-minute idle window. Its 50-minute job timeout includes building and measuring.
It checks the existing exact scheduler counts, 500 ms manual fixture refresh p90, 2,000 ms engine
startup p90, 96 MiB engine peak RSS, and 45,000 ms accumulated engine CPU over 1,800 seconds
(the Linux 1,500 ms per minute budget scaled to 30 minutes). The job publishes both reports with the
tested commit. The engine measurement excludes native shell and WebKit usage.

The `packaged-app` job of the same workflow packages one commit with `package-neutral.sh --owner-test`, runs that
app on throwaway profiles and measures the values below. The `packaged-table` job prints them as one table.
Leave `sha` empty to measure the commit that started the run, or enter one full commit SHA for the package.
The measuring script comes from the ref that started the run. To measure a branch with its own script,
start the run on that branch and leave `sha` empty.

The app contains the engine built from the same commit.
The job uses no account, token or stable signing identity. Stand-ins for the vendors' own command-line programs
(`packaged_fixtures.py`) answer the readers with invented quota and note the time of each quota request.

| Measurement | Package budget | How the hosted job measures it |
|---|---:|---|
| Antigravity, Codex, Copilot, Kiro automatic requests/hour | ≤ 12 each | Quota requests the stand-in answered during 60 minutes with no manual refresh |
| Claude, Z.AI automatic requests/hour | ≤ 12 each | Not measured, see below |
| Mean idle CPU (% of one core, 30 min) | ≤ 10 | `ps` once per second over the app, the processes it started and its WebKit helpers |
| Peak sampled idle RSS (MiB, 30 min) | ≤ 512 | The same samples, summed over those processes |
| Manual Codex refresh p90 (ms) | ≤ 5,000 | Ten presses of the failed Codex row's Retry button until the app logs the row as current |
| Engine start to current Codex quota p90 (ms) | ≤ 2,000 | Ten relaunches, engine process start to the first current Codex row, from the app's launch log |

The table checks the measured package against `PACKAGE_LIMITS`. The hosted report (`--packaged-hosted`) fails
on an over-budget value or a missing measurement, except for the two documented fixture gaps below.
The table shows those counts as missing with their reasons.

What the numbers leave out:

- **Claude and Z.AI requests.** Their readers have no local program to stand in for and ask only compiled-in HTTPS vendor
  hosts. Answering for those hosts would need a real account or a trusted interception certificate on the runner. Hosted CI covers
  them by the synthetic scheduler count above; the packaged count needs the manual procedure below.
- **Vendor and Keychain time.** A manual refresh is timed against a local program, so vendor latency and a Keychain handoff are not in it.
  The time starts before the accessibility press is sent, so it includes finding the button.
- **Short helper processes.** A process that lives for less than a second can fall between two samples, and its CPU time is lost. The stand-ins
  themselves are left out on purpose.
- **WebKit helpers** are started by launchd, so they are recognised as WebKit processes that appeared after the app was launched.

For a value that hosted CI cannot measure, use one Mac with consented accounts and the same account scopes, app settings and
workload as the package under test. Record the source commit, package hash, macOS version and architecture, and only counts and
durations, never credentials or payloads. Count automatic requests during 24 complete one-hour intervals with no manual
refresh and record the maximum hourly count. Use redacted dispatch counters or request metadata from the reader routes, including
retries. A tool without a working consented route stays open.

Record values as a JSON object using these keys (all values are numbers; omit unknowns, and give a reason under
`notMeasured` if there is one): `requestsPerHour.antigravity`, `requestsPerHour.claude`, `requestsPerHour.codex`,
`requestsPerHour.copilot`, `requestsPerHour.kiro`, `requestsPerHour.zai`, `idleCpuPercent`,
`idleRssMiB`, `manualRefreshMs`, `firstCodexReadingMs`. Run the same reporter against those values:

```sh
python3 -B desktop/native/tools/perf/reader_perf.py --dir results \
  --packaged current.json \
  --meta "sha=COMMIT"
```

The manual report requires every value, including the account-only counts. Missing values fail even with `--report-only`.

## Nightly GUI run (D169, D193)

The scheduled GUI run on `main` goes to the GUI Macs (`modelplan-mac-gui`) like the merge queue, not to hosted
`macos-latest`: on a hosted Mac the full suite hit the 70 minute job limit three nights running, while it takes 13 to
33 minutes on ours. A scheduled run's actor is whoever last changed the cron (the merge-queue bot), so the owner-actor
gate of the route cannot hold for it. The route therefore admits, as an alternative to the owner gate, only a
`schedule` event on `refs/heads/main` whose `github.workflow_ref` is
`modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main`, whose `github.event.schedule` is the nightly
cron `23 9 * * *`, for the `native` and `native-owner-gui` tasks. The GUI VMs' local admission check (workflow-source
and account checks before a job starts, not in this repository) must carry the same exception, validated from the
workflow ref and schedule field rather than the actor, before the runner group allows the pinned reference. There is no hosted fallback: if no GUI Mac is
online, the nightly waits in the queue.

## Merge queue

A PR does not have to merge `main` before it lands. The queue builds "PR + latest
`main`" and the `modelplan-gates` status on that commit requires `ci`, `desktop` and
the Linux path-scoped `u11-cockpit`, `official-visuals`, `u11a-aggregate`, `u14-harness`
and `transport-fuzz` workflows to pass there (`QUEUE_WORKFLOWS` in `scripts/merge-gates/rules.mjs`). Only `ci.yml` has a
`merge_group` trigger. Its `shared-queue-scope` job (`scripts/ci-ok/queue-scope.mjs`, issue #2312) decides once per group,
on the exact group commit, which workflows the group needs: it applies each workflow's own pull-request path list, because
`merge_group` has no paths filter. `ci.yml` then calls every other queue workflow in the same run with its decision, so the
jobs API lists their jobs as `<workflow file stem> / <job>`. The job records the group SHA and each decision as step names. The gate
(`scripts/merge-gates/queue-mac.mjs`) reads them and fails closed on a missing, repeated, conflicting, stale or failed
record. The required `<workflow> result` checks of a group come from `ci.yml` jobs that judge the called workflow's own jobs.
To roll back, revert that change: the workflows then get their own trigger and `queue-scope` job back, which the gate still
reads. In a group that changes a desktop path `app`, `shell`,
`native-partition`, `app-smoke` and `native-headless` run on the group commit. The
pinned `trusted-mac.yml` routes only the GUI tasks of a `merge_group` run to the self-hosted
group, and `native-headless` stays hosted in the merge queue (D246 reverted). D524 (2026-11-30): in the queue
`native-headless` runs once per group window, on the head, like the GUI leg: `needs: gui-defer`, and a non-head entry
that `gui-defer` covered skips it; the gate then also requires the verified covering run's `native-headless` to be green
(`coverGuiState`). Push and PR runs are unchanged. The full GUI leg runs in the
queue whenever the group changes a desktop path, even when its tree equals the PR head (D169,
below); the five Linux workflows have no Mac job.

### Every entry's own legs gate the head (gate-hole-1203)

The ruleset's grouping is ALLGREEN: the required `modelplan-gates` status must be green on every entry's queue commit.
The rule below was written under HEADGREEN, which merged the whole batch on the head's status alone, and it stays: the
head's status does not rest on the grouping setting. Each later entry's queue run is scoped against the previous
entry (`merge_group.base_sha`), so the head's own runs only cover its own PR. On 2026-12-02 modelplan/modelplan#1394 sat
below #1414 and #1430 with `cockpit-spi-tests` and `gui-defer` failed and `native-headless` cancelled, the head was green,
and the batch merged. `evaluateGroup` now also judges every earlier entry's queue commit (`members`: its runs, jobs and GUI
leg, same rules as the head, `queueCommitState`), so a failed, cancelled, unfinished or timed-out required leg in any entry
fails or holds the head's status; a `gui-defer` deferral counts only with its verified covering run.
`evaluate.mjs` re-evaluates the queue commits stacked on an entry when that entry's run finishes. Those evaluations run
under different concurrency keys and can overlap, so a group status write is followed by a fresh read and rewritten while
the state changed (`postSettled`): a stale pending that lands after a fresher success is corrected by its own writer.
Invariant: no merge with a failed or cancelled required leg.

### GUI leg for the group tail only (D488)

The queue builds up to four groups at once (ALLGREEN), and each group commit contains every
group before it. Every group used to start its own GUI leg on the one GUI Mac, so the tail,
whose run covers the whole batch, waited about 20 minutes behind each earlier
entry. On 2026-11-28 one batch at 09:32Z took five GUI runs when one was needed.

In a `merge_group` run that needs the GUI share, `desktop.yml`'s `gui-defer` job
(`scripts/merge-gates/gui-defer.mjs`, hosted ubuntu) runs before the GUI jobs and reads the
merge queue (GraphQL `mergeQueue` entries: position, state, head commit, PR):

- `merge-gates.yml` judges every group with `main`'s evaluator. Before `main`'s
  `scripts/merge-gates/rules.mjs` carries the line `export const GUI_COVER_MARKER = "D524-v2";`
  (for example during this change's own rollout, or after a revert), or when that file cannot
  be read, the job outputs `own=true` at once and the GUI leg runs as before. It checks the
  marker again before it uses a cover.
- If this entry is the tail of the building window (no later entry is awaiting checks,
  mergeable or locked), it outputs `own=true` after a 90-second settle, and the GUI leg runs
  in this run as before. Any doubt has the same result: a branch that is not a queue branch,
  or the queue unreadable three polls in a row.
- Otherwise it polls every 60 seconds. If a later `merge_group` desktop run whose commit
  contains this group commit (compare API: ahead, nothing behind) has a green GUI leg, it
  outputs `own=false`, records `run=<id> sha=<head>` as a `D488 GUI covered by` notice and runs
  its `GUI covered by a later group` step. If the later entries leave the queue and this
  entry becomes the tail, it outputs `own=true` and runs its own GUI leg.
- If there is no cover after 70 minutes and the entry is still not the tail, or the entry
  leaves the queue without a cover, the job fails. The GUI jobs are then skipped, and the
  group fails.

`modelplan-gates` (`rules.mjs` `guiLegState` / `guiCoverState`) does not trust the claim. It
accepts skipped GUI jobs only after it re-reads the recorded run and checks four things: it is
a `desktop.yml` `merge_group` run of this repository on a queue branch, it is not this group's
run, its commit contains this group commit (`git merge-base --is-ancestor` in `evaluate.mjs`),
and its `gui-scope` and GUI leg both succeeded. A "GUI share not needed" declaration never
covers another group. Invariant: no merge_group entry passes the GUI leg unless a passing GUI
run exists whose tree contains its head, either its own run or a verified later group head.
`trusted-mac.yml` and its pin are unchanged. The PR-stage GUI leg (D481) and the nightly and
dispatch rules (D169) are not affected.

### macOS legs for the last entry that needs them only (D547)

Owner decision 2026-12-03, step 1: in the merge queue only the group tail runs the macOS jobs; an earlier entry skips
them because a later group's tree contains its own. On 2026-12-03 one group of four queued about 30 macOS jobs on the five
hosted macOS slots and nothing merged for two and a half hours. D488's rule for the GUI leg now covers the other macOS legs:

- `desktop.yml`: `cockpit-spi-tests` and `app-smoke` follow `gui-defer` exactly like `native-headless` (D524): only a
  `gui-defer` that succeeded with `own=false` skips them, and `coverGuiState` requires the covering run's `cockpit-spi-tests`
  and `app-smoke` to be green as well (`GUI_COVER_MARKER` is `D547-v1`).
- Every other workflow with a macOS job in the queue (`MAC_TAIL_WORKFLOWS` in `rules.mjs`: `ci.yml` claude-code-macos,
  `repo-checks.yml` notices-macos, dock-host-port, macos-distribution, official-dock, u10-candidate, u11-native,
  u14-engine-drive, u14-macos, u4-swift-wire, u4b-engine-client, u6-engine-store-core, u7-credential-agent, u7-helper-producer,
  verification-pointer-helper) calls `.github/workflows/mac-tail.yml` as job `mac-tail` (hosted ubuntu,
  `scripts/merge-gates/mac-tail.mjs`) and its macOS legs run only when `needs.mac-tail.outputs.mac == 'true'`. In u14-engine-drive
  and the trusted-mac matrices (u4b, u6) only the macOS matrix entry follows it; the Linux leg still follows `queue-scope`.
  The decision looks at the group window (merge base with main up to this commit), not only the entry's own diff: a window
  that touches no watched path runs nothing, as before. The tail runs the legs whenever the window touches one, even when its
  own PR changes only docs, so an earlier entry that changes watched paths is always covered by the tail's run. An entry with
  changes of its own runs the legs only when no later active queue entry is left; otherwise it polls (90 s, 70 min deadline)
  for a later `merge_group` run of the same workflow that contains this group commit, finished green and ran its macOS legs,
  then records the step `macOS legs covered by a later group`. A later entry that fails or leaves the queue stops being waited
  for, so the earlier entry runs its own legs. An entry with nothing of its own and a later entry runs nothing. Leaving the
  queue without a cover fails the job. Push and pull-request runs are unchanged. `desktop.yml`'s `queue-scope` judges
  `gui`, `hosted` and the new `headless` (native-headless) by the entry's own diff OR the window's, so a docs-only tail, or one
  that restores the file, still runs the GUI share, `native-headless`, `cockpit-spi-tests` and `app-smoke` that `gui-defer` covered
  earlier entries with. `run`, which the Linux jobs follow, stays the entry's own diff. If every later entry's desktop run has
  finished without covering an entry (failed, or ran no GUI leg), `gui-defer` and `mac-tail` let that entry run its own legs.
  Linux never follows the Mac decision: `engine-drive`, `transport` and `sequences` are split into a `-linux` job (own scope
  only) and a macOS job (`mac-tail` only). A cover must be a finished, successful workflow run (a failed Linux job in it
  disqualifies it), and `MAC_LEG_JOBS` lists the macOS jobs it must have run green: the `mac-tail / defer` step is only the
  selection record, so a skipped or missing leg is no cover
- `modelplan-gates` (`macCoversState`, read by `evaluate.mjs` `readMacCovers`) never takes the step alone: for each deferred
  run of the group and of every member it re-finds the covering run and checks the same four things as for the GUI cover. Until
  main's `rules.mjs` carries `MAC_COVER_MARKER` (`D547-mac-v1`), `mac-tail` answers `mac=true` and nothing defers.
- Invariant: every merge-queue entry's macOS legs are either run or covered by a successful later run that contains its tree.

## Affected GUI tests on PRs, full suite in the queue and nightly (D169)

(Since #3053 the pull request's own Mac job also runs the GUI classes that name a changed type: see "Pull request Mac job".)
Owner decision D169 (2026-11-11). `pull_request` events never start a GUI leg; a ready PR head gets
`native-headless`, `app-smoke` and the Linux jobs. The coordinator's dispatcher starts the GUI leg
with a `desktop` dispatch (`gui=true`), one at a time. On an ordinary branch that dispatch runs
only the app-integration GUI classes related to the branch's changes against its merge base with
`main`: `desktop/native/tools/ci/gui_test_selection.py` (tests: `test_gui_test_selection.py`)
selects the classes declared in or extended by a changed test file, the classes whose test files
name a top-level declaration of a changed Swift file, and the classes whose test files spell a
changed repository path. Anything it cannot place selects the full share: workflow files, any
`Package.swift`/`Package.resolved`, the partition and the selector, test fixtures, deleted Swift
files, non-Swift files in the Swift package graph, a Swift file no GUI test names (headless-only users do
not count), a selection that
covers 60% or more of the GUI classes, an empty diff, or any selector error. `gui_full=true` on the
dispatch forces the full share. The other GUI-job steps (native package tests, settings tests, Dock,
window and shell checks) always run whole.

The narrowed list reaches `trusted-mac.yml` as the `gui_classes` input. The reusable workflow
accepts it only on a `workflow_dispatch` of a branch other than `main` or `release*`, checks it
against `full`, `none` or a comma-separated list of identifiers, and passes it to
`native_test_partition.py --only`, which keeps the leg's own share of the list (it never widens the
leg) and verifies that exactly that narrowed share ran. Every other run (merge queue, nightly,
push, `main`/release dispatch) runs and verifies the whole share whatever the caller passes.

The compile check is build plus touched classes: for `ModelPlanAppIntegration` (about 540 window-style cases,
longer than the compile Mac's 45 minute limit) it builds the tests and runs only the classes declared in the
test files the PR touches (at most 8, otherwise build-tests only). The full suite is the job of the GUI and
headless legs, not of the compile check.

A selection is a speed-up for the PR round, not the merge gate. The merge queue runs the full GUI
leg on the group commit, and `desktop` must pass there before anything reaches `main`. Before a PR
may enter the queue, `modelplan-gates` requires a green PR GUI run of the mapped classes at its exact
head when its paths map to any (D481, below). A `schedule` run at 09:23
UTC runs the full GUI leg on `main` (and nothing else); it is skipped when a nightly at the same `main`
commit already passed or is still queued or running. `trusted-mac.yml` admits `merge_group` (queue branches of `main`) and
`schedule` (`main`) runs to the owner's Macs for the GUI tasks only, under the same owner gate.

Non-UI Swift tests are not skipped on the strength of a Mac compile lane's earlier pass at the same
head (D169 item 3 was dropped): those lanes run on agent-operated machines, and nothing they report
(a comment, a file, or a signature made with a key on that machine) can be verified as untampered
by CI. Only GitHub-produced results count.

### macOS legs on pull requests (D254)

Hosted macOS gives 5 concurrent jobs, so a pull request starts a Mac job only when it changes something that job
tests. Every PR-triggered Mac workflow either has a `pull_request` `paths` list that ends in `'!**/*.md'`, or gates
each Mac job on a scope output (`desktop.yml` `pr-scope`, `ci.yml` and `repo-checks.yml` `mac-scope` and `notices-mac`).
`merge_group`, `push`, `schedule` and `workflow_dispatch` are never filtered and keep the full suite. A workflow or
job a PR does not trigger needs no stub: `merge-gates` counts only runs that exist (plus the `ci` anchor) and a skipped
job is green. `trusted-mac.yml` stays untouched; the filters live in its callers. Concurrency cancels only
`pull_request` runs of the same PR (`workflow-policy.test.mjs` enforces both rules). The one exception is the
[pull request Mac job](#pull-request-mac-job-3032): its `plan` job is the scope gate, and it never cancels a running job.

## PR GUI leg before the merge queue (D481)

Owner decision D481 item 2 (2026-11-27). #1208 changed the ring geometry, passed every PR check, and broke
`D65ZeroQuotaTests` on `main` through the queue's full GUI leg, which then failed every later group. A PR that touches
code a GUI test class exercises must now pass those classes at its exact head before `modelplan-gates` lets it into the
queue. The queue's full GUI leg and the nightly stay as they are.

- **Map.** `desktop/native/tools/ci/gui-test-map.json` lists areas: path globs (`**`, `*`, `?`, `{a,b}`) and the GUI test
  classes that exercise them, per package (`app-integration`, `settings`). It was seeded from the code (for each source
  file, the GUI classes whose tests name its declarations, unioned per area; the settings area is curated) and covers
  the ring and Dock presentation, the third-party Dock resources, cards, placement and drag, the widget window, the menu-bar
  status item and Settings. Each entry-point file (the status-item application `EngineDockMenuApplication.swift`, the
  normal entry, the rows console, the menu bar, the application factories, the static Dock preview host and the Settings
  hosts) has its own `entry-*` area with every class whose tests name its declarations. Every source file a non-curated
  area names must cover at least what `gui_test_selection.py` finds for it; the Settings area is marked `"curated": true`.
  Conditionally compiled classes are never mapped (R11): a mapped class must be declared outside every `#if` block
  (any condition, nesting and `#elseif`/`#else` included), the map test fails otherwise, and the seeding rule skips them.
  Journeys behind a compile flag (for example `DockStripRealServerTests` under `MODELPLAN_DOCK_REAL_STRIP_JOURNEY`) stay
  covered where their flag is enabled (their own dispatch or the queue leg); the PR-stage gate does not claim them. `scripts/tests/gui-test-map.test.mjs` (repo checks) keeps it valid: every class is declared
  in its package, `app-integration` classes are on the GUI share (not headless), and every glob, and every brace
  alternative, matches a tracked file. Add an area, or classes, when a GUI test starts covering new code. A map change
  is reviewed like the gate itself (`scripts/merge-gates/gui-map.mjs` is the shared selector).
- **Run.** The coordinator dispatches `desktop.yml` on the PR's own head branch with `pr=<n>` and `sha=<head>`, after
  `mac-compile` passed at that head, never for a draft:

  ```
  gh workflow run desktop.yml -R modelplan/modelplan --ref <headRefName> -f pr=<n> -f sha=<headRefOid>
  ```

  The run is titled `desktop PR GUI #<n> @ <sha>`. `gui-scope` fails unless the branch is exactly at `sha`, the PR is
  open, ready, from this repository, targets `main` and has that head and branch. It reads the PR's files from the API
  (renames count with their old path; a list of 3000 files or more selects every mapped class), selects the classes
  with the head's map and `main`'s map unioned, and passes the `app-integration` ones to the pinned `trusted-mac.yml`
  as `gui_classes` (`none` when only `settings` classes are mapped: that package runs whole in every GUI leg). No mapped
  class: `run=false` and nothing runs. A selected class that the head's test sources do not declare (the map on `main`
  is newer than the branch) is dropped from the run and recorded as absent. `gui-scope` writes two notice annotations
  (`gui-map.mjs`; GitHub truncates a message at 4096 characters, so each stays within 3500):
  `D481 PR GUI classes` holds the classes it ran, as `none`, a sorted `<package>:<Class>,...` list, `all@<sha256>` when
  that is every class of its maps, or `sha256:<hex>:<count>` for any other list longer than 3500 characters (the hash is
  sha256, in hex, of the sorted names joined by `,`). `D481 PR GUI absent classes` holds the absent ones (`none`, a
  list, or `many:<count>`). Only `gui-scope` and the GUI legs (`native`, or `native-hosted` +
  `native-owner-gui` under `MAC_CI_GUI_POOL=hosted`) run; `pr-ref` resolves no merge, so the Linux jobs, `app-smoke` and
  `native-headless` skip. `trusted-mac.yml` is unchanged: a branch dispatch by the owner account is already admitted to
  the GUI Macs and is the only run that narrows the share. A PR branch whose `desktop.yml` predates this has no `sha`
  input (the dispatch is rejected): merge `main` into it first.
- **Gate (no longer required, D547).** Owner decision D547 (2026-12-03) dropped the PR-stage GUI run: a PR head is never held for a PR GUI run (no `waiting for PR GUI run`), and native GUI test classes run only in the merge queue, where the group tail's GUI leg stays required and the D488 coverage rules are unchanged. The manual `sha=` dispatch above still works (label `needs-pr-gui`); a failed bound run is shown in the status as an info note only. The rest of this item describes the judgement `prGuiState` still makes for that note. Formerly (D481): `scripts/merge-gates/rules.mjs` `prGuiState`: for a ready PR whose changed paths map to at least one class
  under `main`'s map (plus the head's map when the PR changes it), the newest `desktop` dispatch run titled
  `desktop PR GUI #<n> @ <head>`, at that head on the PR's branch in this repository and dispatched by the owner account,
  must have succeeded with `gui-scope` green, a GUI leg that ran green, and records that cover every class required now.
  The gate selects with the same union as the run (`main`'s map plus the head's). A required class recorded as absent is
  PENDING `merge main first: class <X> does not exist at this head`. A plain list must contain every required class; an
  `all@` hash must equal the hash of the gate's full set; a `sha256:` hash and count must equal those of the required set
  itself. A smaller, missing or different record (for example the map changed on `main` after the run) is PENDING
  `re-run needed: …`: dispatch again at the same head. The newest bound run decides whatever its state, and
  `merge-gates.yml` re-evaluates when a PR GUI run is requested as well as when it completes, so a newer queued run turns
  an earlier green status pending at once. Until one exists the status is
  `waiting for PR GUI run (classes: …)` (after `mac-compile`); a failed or cancelled newest run, or a green one that ran
  no GUI leg (its selection disagreed with the gate's), fails it. A PR GUI run never counts as the PR's own `desktop` run
  in the CI check, and a `desktop` dispatch run with that title re-evaluates the PR it names (`merge-gates.yml`). PRs
  with no mapped class are unaffected.

## Pull request Mac job (#3032)

The workflow `mac-compile-pr.yml` (run title `mac pr #N @ <sha>`) gives each admitted head one hosted Mac per comparison base.
**#4098 amends #3032.** A head declaring captures gets one additional hosted Mac. Both jobs use the same head, comparison,
merge tip and main scripts pinned by the Linux plan. Each has its own checkout, environment and build products. Branches of this repository only; a fork never reaches it. It runs on the `pull_request` event, so it
runs the pull request's own definition, with no secret and no self-hosted runner. The scripts come from
`main`. The capture registry, harness and verifier always come from the pull request's head (docs/design-captures.md).

1. **`plan`** (Linux) decides whether a Mac is needed, with the same function as the merge gate (`needsMac` in
   `scripts/merge-gates/rules.mjs`). It is not needed only when every changed file is provably unaffected
   (`MAC_UNAFFECTED`) and the body declares no capture. The web cockpit (`desktop/cockpit/`), its tests and their shared
   tables (`desktop/tests/cockpit/`, `desktop/tests/shared/`) and the TE drawings that no Swift file reads are among
   them: their Linux checks judge them until the main train, after the merge. A file of those folders that a Swift source, a Swift test
   or the job's planner reads counts all the same; `MAC_READS` lists them, and a test finds the reads and fails on one
   the list misses. Shared schemas, generators, build settings, other test fixtures and any unknown path count, and so
   does a list of 3000 or more files, which GitHub cuts off. A change of the approved target alone
   needs none either (#3052, `scripts/approved-target.mjs`); beside any other file a target counts like every file. On
   a pull request event it also skips a head that an earlier run for this pull request already built against the same
   comparison base, and it builds the package plan (`scripts/mac-compile/pr.mjs`): the touched packages and their dependents, the test-only-SPI
   configurations, and always `desktop/native` and `ModelPlanAppIntegration`, which share one scratch. A run that did
   nothing is passed over, and nothing older than a build that did not succeed is reused. When the newest build of the
   head failed, was stopped or still runs, such a later event builds nothing and its run is red.
   Captures that were tried are not made again by an event. To turn such a red run green, re-run that run once the run
   it names has succeeded, or push. An automatic run that never built can take over a green build on retry.
   A fresh hand start can reuse the same proof only if requested during the earlier run and the body has had no
   edits since that run began. A retry of a dispatch that built or has unclear history requests a new build.

   For a pull request into `main`, the plan compares the head with its merge base with `origin/main`. For each
   layer above the bottom of a native stack on `main`, `readStackMembership` must identify the live direct parent and Git
   must prove that the head contains the parent's current commit. Only the changed paths use that parent. The plan
   reads Rocket exclusions from `origin/main` so an exclusion takes effect after merge (D709). An unreadable or
   unproven stack stops the plan. For any other base the remedy is still “base is not main: retarget it to main, then re-run this run”.
   A base change fires no event in `mac pr`. A landing on `main` that moves the merge base of a ready pull request into
   `main` (a pull request it contains landed) starts it by itself (#4305): `mac-pr-moved-base.yml` runs on each push to
   `main` and dispatches `mac pr` for that head, unless a run for the current base exists, runs or is still to plan, or
   the head never had a run. A re-run of failed jobs keeps its earlier plan and is judged by it. The planner plans and dedupes that start like one by hand; an earlier build of the old base
   runs to its end first. GitHub creates no `workflow_run` run for a run that the workflow token started, so the merge
   gate reads its result with its next batch, and `rerun once` does not retry it. Re-run `mac pr` by hand after a
   retarget that no landing on `main` caused, or a parent rewind.
2. **`mac / build`** (`macos-15` with the image's default Xcode, Swift 6.1, named in the run summary; only the main train, after
   the merge, judges the newest Xcode) checks again that the head is
   current and the pull request is open, and not back in draft unless the label `pictures` or a hand start asks for it.
   It builds the pinned merge, runs the headless leg, the GUI selection (below), the
   `desktop/native` checks and the tests of the touched packages. Compile, contract checks and tests block.
   The job has 90 minutes.
3. **`mac / pictures`** (hosted `macos-15`, 52 minutes) takes its own lane for a `Design-captures:` declaration.
   It builds the integration target with the harnesses, renders the [design captures](design-captures.md) and uploads
   them as soon as they are ready. The tests may still be running.
4. **`mac / verdict`** (Linux, the only job with `statuses: write`, runs no repository code) watches the `Build` step
   and posts the commit status `mac-compile` as soon as it ends.
5. **`design captures (report only)`** shows whether the captures were made or a declaration is missing. Red there fails nothing else.

Both Macs check the head at startup and again before their own tests or captures (#4330). Build checks again before
GUI tests, before package tests and at completion. Pictures checks before each scene and before uploading. Only a different full SHA
stops the later check as superseded. Without an answer it goes on. The later checks use `scripts/mac-compile/head.mjs`
and public Git without a token. A superseded build counts as no result. A superseded pictures job supplies no capture evidence.

**GUI classes in this job (#3053).** Directly after the headless leg, on the same build,
`desktop/native/tools/ci/pr-gui-classes.sh` runs the selected window-server classes of the app integration tests.
A red one fails the job, and so blocks the merge. A hosted `macos-15` has a window server.

- **Whole leg (#4477).** A new GUI class requires the entire hosted share in one XCTest process. The selector compares
  class names across the test target, so moving a class or editing an existing one keeps the ordinary selection.
  A new or changed class declaration of unknown kind in native tests also requires the whole leg.
  For native changes the runner checks the Swift test listing before filtering or skipping execution.
  Any listed app-integration class missing from the source inventory requires the whole hosted share.
  The whole leg also runs for changes to the shared lifecycle coordinators, window controllers and adapters, test
  teardown, timing, harness or observer, the partition and its exclusions, the GUI selector, watchdog, runner or PR Mac job.
  The hosted leg has a 30-minute step limit with a 90-second margin for cleanup. A timeout fails the job.
  The whole leg includes unstable classes and keeps the hosted partition and skip rules.
- **Selection.** `gui_test_selection.py types` reads the diff from the live base to the merged checkout. A type counts when a changed or removed line
  lies in its top-level declaration; a changed private declaration, or an extension of a type from outside the repository, stands
  for every visible type of its file. The classes of a changed test file run too. A changed row of a state table
  (`desktop/tests/shared/states/`, `glance-scenes.json`), or a changed engine scene in
  `schema/app-cli/surfaces/scenes/` that shows a row, picks the classes that read
  the table and those that name the row. Other resources, web sources, workflows and documents
  declare no type and pick nothing; the main train still runs every class.
- **Build inputs.** Before the build the job makes both cockpit editions and their admission pins, with the commands of
  `cockpit-spi-tests`, and the two CLIs that some tests start (the public one, and the one with the reader fixtures for
  `D726ReaderRouteJourneys`, which also draws the Deck of the official edition). On a hosted Mac the editions took 20 s, Go with the public CLI 45 s (train 51830642057), so there is no
  separate Linux job.
- **Skips.** A skipped test is not a passed one, here and in the headless leg of this job: it is red and named with the reason it printed, unless
  `desktop/native/tools/ci/gui-left-out.json` names it. That list holds what the machine lacks and tests that are opt-in or deferred, never
  a missing build input.
- **No selection possible.** An unreadable merge base or diff, an empty diff or more than 300 changed Swift files asks for the whole
  hosted GUI share, up to the time cap. It never becomes "nothing to run".
- **What must have run.** Exactly the selected classes, checked by `native_test_partition.py verify` as on the hosted GUI leg. A
  selected class that is missing from the built suite is an error. A selected class, or a single test of it, that did not run is
  refused, unless `main` gives a reason: it is in an `ownerGui` class, in the Rocket report, in `preexistingSkip`, or behind a build flag that
  `gui-left-out.json` names. The result line names up to five per reason, the log all of them, and a refused one always by name. A class that did not fit into the time cap is a warning.
- **Branches from before this rule.** The job reads the partition script from the merged checkout. When its
  `native_test_partition.py` has no `--left-out-ref`, the job runs as it did before, without the pins and the CLIs, and says
  "merge main to get the rule of #3053".
- **A new reason lands first.** The job reads these lists from `main`, so a pull request cannot excuse its own class or test. A new opt-in
  test, owner class or build flag gets its entry in a pull request of its own before the test arrives.
- **Time cap.** Ordinary selections end within 5 minutes (`GUI_SECONDS`, 280, plus the clean-up). The closest classes run first: the changed test
  classes, then those that name a type few others name. A class that did not finish is named in the result line, does not
  fail the job and stays in the train. A failure seen before the cap is red, also in a class that did not finish. So is a run without
  output for 90 seconds when the cap stops it, and a cap reached before one class finished.
  Measured on hosted Macs (run 51755245200, 2026-12-25): the replay of #2864, the heaviest of the last 61 pull requests with Swift
  changes, took 281 s; 61 classes ran and 23 were named as not fitting. Half of the 61 need under half a minute by the test
  times of a hosted run.
- **Unstable classes.** `desktop/native/tools/ci/gui-unstable.json` lists classes that are unstable on hosted Macs. Ordinary selections omit
  them and names them with their issue and end date. An entry needs `issue`, `until` (YYYY-MM-DD) and `evidence` (the link of
  a run); `native_test_partition.py check` is red without them. After the end date the class blocks again. The job reads the
  list from `main`, so a pull request cannot excuse its own failure; an invalid list excuses nothing.
- **Result line.** `GUI classes: N ran, M left out; ...` stands in the job summary and as a notice of `mac pr result`, which is red when
  a green Mac job gives no such line.
- **The train keeps the full GUI leg**, with every class that this job left out.

**What the gate asks for.** For a head that needs the Mac, `modelplan-gates` requires the status `mac-compile` and,
because that status comes right after the build, the success of the newest `mac / build` job of this pull request and
head that did something. The build attempt records `main:<sha>` or `parent:<sha>` with the full comparison SHA in its
`Mac comparison base` step. The adjacent merge step names the full head and pinned base SHAs. Both the planner and the gate require the comparison step to have succeeded for the current
comparison. A missing or different record requires a new build. A later run that built nothing does not replace a failed one. A `mac-compile` success that the
owner compile Mac posted (`mac-compile.yml`) counts where no `mac / build` job exists for the head; it never clears a
failed one.

**Who defines the proof.** The job runs the pull request's own workflow file. A pull request that changes
`mac-compile-pr.yml`, `mac-compile-pr-job.yml`, `scripts/mac-compile/` or `scripts/design-captures-plan.mjs` therefore
also needs the reviewer App's approval of exactly that head: the connector's
translation, or a `(ghsol)` or `(ghclaude)` merge. The gate's status says so while it is missing.

**Heads that are open when this arrives.** A `pull_request` run takes its workflow files from the merge of the head into
`main`, so a branch without the new workflow gets it on its next push, `ready_for_review` or reopen. A label does not
start it on a pull request that is ready. A head without a current build and without a new event waits. Update its
branch, or put it back to draft and ready again. The hand start below needs
the workflow file on the branch itself; the owner compile Mac can also prove such a head.

**Drafts.** A draft starts the job by itself only with the label `pictures` and a change under `desktop/native` or a
declared capture.

For a manual draft start, `plan` first decides whether a Mac is needed and checks for reuse. A new build requires
`cli` to pass in the latest attempt of the newest `ci.yml` pull request run for this exact head, including for a
stack child. The rest of CI may still be running. If the evidence is missing, running, failed or unreadable,
`plan` fails before lane selection and publishes no compile status. Follow the Linux link, fix or retry CI as
needed, then re-run the failed jobs after `cli` passes. If every earlier attempt failed in `plan` before the Mac
started, the retry can reuse a successful automatic build for the same head and comparison, including one started
by `ready_for_review` after the refusal. The usual body and capture checks apply. Reuse needs no Linux lookup or lane.
Automatic starts and ready pull requests keep their usual rules.

**Starting by hand.** For one head, dispatch on the pull request's own branch; a dispatch from `main` is refused:

```
gh workflow run mac-compile-pr.yml -R modelplan/modelplan --ref <headRefName> -f pr=<n> -f sha=<headRefOid>
```

For early diagnosis on a draft, add `-f diagnostic_reason="Investigate the native crash while cli runs"`.
The plan summary records the reason. The usual Mac tests, required checks and merge rules still apply.

**Waiting and cancelling.** One run per pull request waits while one runs; a newer head replaces the waiting one, and a
running job is never cancelled by a push. A run that will start no job (another label, a draft without `pictures`) has a
group of its own and replaces nothing. A run that waits for a lane counts as running: when its head was replaced, it
ends without building once it reaches the front, and the newer run follows it. Cancel a run to free its lane earlier.

**Back in draft or closed.** `mac-compile-pr-withdraw.yml` cancels the pull request's runs of that head that are older than the
event where neither `mac / build` nor `mac / pictures` has started. It does so only for an open draft without the label `pictures`, or a
pull request closed and not merged, and it reads the pull request again directly before each cancel. It is the one job
with `actions: write`, and it runs no repository code. A running build is left alone (one that starts between the read
and the cancel is cancelled too).

**A failed verdict.** "Re-run failed jobs" builds again and judges the new build. When the build step did not run to an
end (a lost runner, a failed checkout), no status is posted.

## Pull request Mac lanes (#3032)

Four hosted Mac jobs of pull requests share twenty lanes, so at most twenty of those run at once (four until
2026-12-30, when the organization got the Enterprise limit of 50 hosted Macs). Merge groups,
the train and `main` runs never wait for a lane. Other Mac jobs of pull requests are not in the lanes. The lanes are
the concurrency groups `mac-pr-lane-0-3`, `mac-pr-lane-2-3`, `mac-pr-lane-4-6` and `mac-pr-lane-7-9`, and
`mac-pr-lane-extra-1` to `mac-pr-lane-extra-16`, which only `plan` gives out.

**Each Mac takes its own lane (#3163).** As its last step, `plan` reads each of the lanes with
`GET /repos/{owner}/{repo}/actions/concurrency_groups/{name}` (5 s each; 404 means empty). Of the lanes with the fewest
runs and jobs, running or waiting, it takes the one the run number picks (`run number % how many tie`) and gives it
out as `lane`. When any read fails, `lane` follows the last digit of the pull request number (table below), and `plan`
does not fail over it. The `build` job uses `lane` only when it is one of those names, and `mac-pr-lane-7-9`
otherwise: that is what happens while `main`'s `plan` script gives none, as on the pull request that adds it. The run's
summary says which lane it took and why. A run that waits in a lane does not move to one that becomes free later. Two
runs planned at the same moment can pick the same lane; then one waits.

For a declared capture, `plan` also chooses the least occupied remaining lane as `picture_lane`. On a failed
read it takes the next digit lane, wrapping around. An absent or unknown pictures lane uses `mac-pr-lane-extra-1`,
or `mac-pr-lane-extra-2` when the build has the first.
Both Macs count separately against the twenty places.

A hand-started `native-headless` and the updater compile keep the lane of the last digit, and so does `plan` when it
cannot read the lanes:

| Last digit | Concurrency group |
|---|---|
| 0, 1 | `mac-pr-lane-0-3` |
| 2, 3 | `mac-pr-lane-2-3` |
| 4, 5, 6 | `mac-pr-lane-4-6` |
| 7, 8, 9 | `mac-pr-lane-7-9` |

The key `mac-pr-lane-0-3` keeps its old name on purpose, although the table gives it only the numbers ending in 0 or
1. A head with older workflow files still puts the numbers ending in 0 to 3 in that group, so old and new files share
that one place and together never hold more places than meant.

The updater compile is in the lanes since #3737: on 2026-12-26 it took a third of a Mac on average outside them, and one
merge-group Mac job waited 46 minutes. Go back to four lanes at once (#4227; look at it until 2027-01-02) if any of these happens. Remove the
`mac-pr-lane-extra-*` names from `plan`'s list in `scripts/mac-compile/pr.mjs` first: from then on no new run gets one.
Then remove them from the `mac` group:

- the median wait of merge-group Mac jobs is over 10 minutes;
- one merge-group Mac job waits over 30 minutes;
- a Mac job of the main train waits over 30 minutes.

The `mac` call in `mac-compile-pr.yml` takes the build lane before starting either `mac / build` or `mac / verdict`.
The verdict's timeout starts after admission. A cancelled wait starts neither job. Pictures takes its own lane
directly in `mac-compile-pr.yml`, so the build lane is free for the next head when the build and verdict finish.
The other jobs are `compile` (`macos-updater-compile.yml`, only for pull requests
that touch the updater's files) and a hand-started run of `native-headless` (`desktop.yml`, a dispatch with `pr=`). Each uses `queue: max` without `cancel-in-progress`: GitHub keeps up to 100
waiting jobs in a group and cancels further ones, and it does not guarantee their order. Every other run of these jobs
gets its own group. A lane cancels nothing.

A pull request labelled `priority:P0` takes no lane: its `build`, `pictures` and `compile` jobs start as soon as GitHub has a free Mac. `plan` reads
the label when it runs, so set it before the push; for a run that already waits, cancel it and re-run all jobs. A
hand-started `native-headless` keeps its lane.

## Mac compile pools

Pull requests compile in the job above. `mac-compile.yml` keeps the compile Macs: it builds the seed, and on a hand
start with `pool=owner`, the PR number and the full current head SHA it compiles one head there and posts the same
`mac-compile` status from its `report` job. The plan job validates the PR against the API. Only the Mac job runs PR
code, with read-only permissions and no persisted credentials.

- A dispatch with a SHA uses the title `mac-compile PR #N @ <sha>`; the review gate uses it to identify the PR head.
- PR runs use one concurrency group per head. An Actions rerun can retry a failure. Cancelled jobs publish no result,
  and a run that compiled nothing posts no status.

### Build seeds per runner

Each compile runner keeps its own build seed. By default one nightly or dispatched job renews whichever
runner GitHub assigns, and one recent success counts for the whole pool.

To track each runner separately:

1. Add the label `modelplan-compile-slot-1` to one compile runner and `modelplan-compile-slot-2` to the
   other. One label per runner, and both runners need one.
2. Set the repository variable `MAC_CI_SEED_SLOTS` to `on`.

The `seed` job then has one leg per due slot; a current slot queues no job. The nightly planner judges each slot by its
own last renewal in any attempt of a run, so a pending or failed leg leaves only that slot due. A renewal counts only
for the runner that made it: the planner reads the numeric ID of the runner that holds the slot label now from the
[live runner inventory](#live-runner-inventory-2430), so a replacement Mac is due on the next nightly run. A slot that no
registered runner holds is not queued. Without the inventory (switch off or read failed) the run warns and the slot
label alone decides; the next nightly run with an inventory catches a replaced Mac. Remove the old runner's registration
before the new Mac takes its name: a registration replaced in place can keep its ID. In that case, dispatch a seed, which
renews every slot.

A queued seed leg takes no compile capacity. A leg still stops for owner PR work. An offline runner's leg waits without
holding the other slot. Unset the variable to return to the single job. With one eligible runner, leave it unset:
the other slot's leg would wait for a runner that does not exist.

## Migration

Keep the legacy `MAC_CI_RUNNER` unset or `hosted`. The versioned switch prevents
old PR workflow definitions from requesting a group that no longer admits their
direct jobs. Old queued runs retain their original workflow and resolved runner
selector: update the PR branch workflow before triggering a new run; simply
rerunning the old run is not a migration.

## Scratch and recovery

After a synthetic evidence upload produces an artifact ID, the job writes a
receipt in its runner temporary directory. The completion hook checks the run
ID, attempt, and job before pruning generated compiler products. A missing or
mismatched receipt skips pruning. The workflows remove their own scratch only
when the upload produced an artifact. Cleanup preserves dependency checkouts.
Hosted fallback is selected
before a job is queued: changing a variable does not retarget an existing queued
job, and offline self-hosted jobs do not automatically migrate to hosted runners.
Recover only the affected jobs after confirming ownership and delivery state.

## Merge gate runs (#2737)

`merge-gates.yml` runs on GitHub-hosted runners only (D934); `scripts/workflow-policy.mjs` refuses any other runner for it.

Ordinary wakes (admitted comments, reviews, PR events, completed PR, group and branch checks, PR GUI runs) share one concurrency key:
one runs, one waits, and a newer one replaces the waiting one. The run name holds the subject (a PR, a head or a group), so GitHub's run
list is the record of what waits: the running one lists the cancelled, failed and timed-out runs of the last two hours (`scripts/merge-gates/waiting.mjs`,
`drain` in `evaluate.mjs`), reads all open PRs in one request per 100 and evaluates each subject once: first heads whose success must be withdrawn,
then the head of the merge queue, then oldest first. A head that belongs only to draft, closed or replaced PRs and has no success needs no
evaluation. A group that contains a subject's live head is evaluated with it. Last, within its time and budget, a drain evaluates one open PR
whose wake may be lost (#3267): ready, without `hold` or `overlap`, not queued, every check finished, the gate pending longest. A
`merge-gates pending picks` notice remembers these heads: one picked before goes behind the others and rests for 15 minutes. Each drain leaves a `merge-gates drain` notice on its job: the
time up to which every wake is served, and the exceptions (#2823). The next drain starts there. It searches the listed successful and failed
runs, newest first, for the last notice, at most 50 job reads, and logs how far it went (#2889). Without a readable notice it evaluates all
of the two hours, and without a readable run list every open PR and live group. A cancelled run is therefore normal. Group creation
probes, dispatches, recovery and the schedule keep a run of their own.

### Main train outcome rates and candidate windows (#2207)

The read-only `Daily main train outcomes` workflow publishes the previous UTC
calendar day's completed main train runs in its Actions summary. Each run is
counted once, at its latest attempt at report time. Rates use completed runs as
the denominator, including successful and superseded runs. Pending runs are
excluded. The report gives the counts, percentage and individual run evidence.
A witnessed test failure takes precedence over an admission failure, which takes
precedence over incomplete evidence and a confirmed acquisition miss. Mixed
failures remain visible. A cancellation with no started work and a newer train
is superseded. A cancellation without that evidence is incomplete evidence.
The report accepts the exact hosted-acquisition annotation and records only
bounded test identifiers emitted by the composite checks. An unknown test ID
remains unknown. Reporting has no effect on train-ok, green or revert eligibility.

Before every test build or release, reserve or join the candidate train. Dispatch
`train-ok.yml` on protected `main` as the owner with `candidate_sha=<full SHA>` while
`TRAIN_REQUEUE` is enabled. While the candidate is current main, this dispatches a train
for it with its expected SHA and `owner_gui` (#3250), also when an earlier train of that
commit passed without the owner evidence. Keep landing paused until that dispatch
is recorded at the candidate SHA. An existing active train at that SHA is joined;
an existing full passing train suffices, by the same accounting as `verify`: a proven hosted GUI leg, an empty `ownerGui`
list at that commit and a passing measurement are full proof (#4336). An older candidate with its own original
train can reserve a full rerun at that exact commit; a rerun keeps the inputs of that
train. A candidate with no original train that is no longer main cannot be dispatched
at a different ref.

If the reservation is refused, the only way to start a new train for the candidate is to dispatch
`gh workflow run train.yml --ref main -f expected_sha=<full SHA> -f owner_gui=true` by hand.
Keep landing paused and wait for the three-hour window to clear. The candidate must still be the
head of protected main. The plan stops before any leg if main has moved.

Wait for `node scripts/train/train.mjs verify --sha <full SHA>` to succeed before
starting a build or release. A test build also requires
`node scripts/train/train.mjs build-check --sha <full SHA> --walkthrough-run <id>`.
The Mac release candidate job independently verifies the exact full train and green. A public release also needs the owed
evidence; the private owner test build and the CLI release pass `--allow-owed` and name what was not run (#3053, #3440).
A train dispatched with `owner_gui=true` produces that evidence (see "GUI legs without a GUI Mac"); the refusal of `verify` prints the command (#3250).
Every `train.mjs verify` step passes `INVENTORY_SWITCH`, so it accepts exactly the trains that the publisher accepts (#2751).
Before enabling `MAC_POOL_INVENTORY=on`, include both manual commands in the live proofs of #2751.
With the switch on, prefix each manual `verify` and `build-check` command above with `INVENTORY_SWITCH=on`
so both count the same owner fallback evidence as the publisher.
A red train receives immediate investigation through the existing red procedure.
The serialized queue retains waiting candidates and acquisition retries.
