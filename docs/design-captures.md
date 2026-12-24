# Design captures

The `design-captures` workflow renders the production windows of a ready native PR, or of a
[labelled draft](#pictures-of-a-draft), on hosted macOS and uploads the
images as the artifact `design-captures-pr-<pr>-<full head sha>` (14 days). It is report-only: it is not a required
check and stays in the merge gate's ignored-workflow list.

## Pictures of a draft

A draft starts no capture by itself. Set the label `pictures` on it, and `design-captures` runs on its own
`pull_request` event: once when the label is set, and again for every later push while the label stays. A push cancels
the capture of the older head. Other labels start and cancel nothing. No person has to start a run.

- **Who sets it, and when.** The author of the change, in their last turn, when the change draws something native and no
  conflict with `main` is left. A change that draws nothing native gets no label. The workflow's own path filter
  (`desktop/native`, this workflow) still applies, so the label alone starts nothing elsewhere. Declare the scenarios as
  usual ([Choosing scenarios](#choosing-scenarios)) before you set the label.
- **Conflicts.** While the pull request conflicts with its base, GitHub starts no `pull_request` run: the head has no
  `design-captures` run at all, so nothing waits for a Mac. The pull request page shows the conflict. The label stays,
  and the push that resolves the conflict starts the run.
- **Which drafts.** Only a head on a branch of this repository. A fork's draft starts nothing, with or without the label.
- **No automatic retry.** `design-capture-readiness` below skips drafts. Re-run a run that failed outside the capture
  step, or dispatch the workflow by hand.

## Automatic dispatch

`design-capture-readiness` (hosted Linux, `scripts/design-capture-readiness.mjs`) dispatches this workflow for an open,
non-draft, owner-authored, same-repository PR into `main` whose current head has no stored capture of its scenario set.
Drafts are captured through the label above, not by this workflow.

- **Which PRs.** A ready PR with a `Design-captures:` line, or one that changes `desktop/native` and has a
  `Visual-change:` line other than `none` (default scenario; none when a declaration is [missing](#missing-declaration)). It never dispatches a draft; the hold label does not stop a capture.
- **When.** The build proof at that head is `mac-compile` success for Swift or `desktop/native` changes. Other PRs get no
  `mac-compile`, so their `U11 cockpit web` success at the head stands in (`ci` for paths U11 does not watch). A ready
  native PR already starts its own capture through this workflow's `pull_request` trigger, so a finished `mac-compile`
  does not wake the readiness run. A finished `U11 cockpit web` or `design-captures` run wakes it, and a sweep every 30
  minutes covers missed captures.
- **Once.** The key is PR, head SHA and scenario set, recorded by every capture run as the artifact
  `design-capture-set-pr-<pr>-<sha>-<set>`. A queued or running capture of the head is waited for, however old. A run that finds its
  set already captured, or being captured by an earlier run, skips the captures; dispatch with `force` to capture again.
  A stored capture counts for a set only when the run's latest attempt uploaded
  `design-capture-done-pr-<pr>-<sha>-<set>-attempt-<n>` after capturing it.
  A rerun replaces the images artifact, whose name carries no attempt number, so the images are the latest upload's.
- **One request.** The head is read again right before the dispatch, and the request is never retried. When it fails,
  the run is looked for; if none shows, the sweep sends nothing else and the next one looks again.
- **Retry.** A scenario that failed at a head (the capture step failed, its time limit and its cockpit build included) is not run
  again there: push a fix, or dispatch by hand. A run that failed outside that step (no runner, a lost runner, a failed
  checkout, API read or upload) gets one retry. A scenario failure
  from before a shared-harness issue was closed counts as such a run, so closing the issue allows the retry.
- **Bounds.** Two failed runs that would count as a capture (see below) end a key until a new head or set. A run that could not read the PR head counts; only a
  run that read it and found another head does not. Failed runs are asked for by conclusion, so newer runs do not renew
  the allowance. At most two captures are queued or running when it
  dispatches.
- **Shared harness failure.** Capture failures of two PRs with no success between them (in the order the runs finished) open one issue and fail that
  readiness run. Only runs that would count as a capture are evidence (`main`'s definition, or a same-repository
  `pull_request` run of a PR that leaves the workflow alone). Nothing is dispatched until the issue is closed. The request
  that opens it is never retried: when it fails, the readiness run fails, and the next sweep opens one only if none is open.

Each dispatched run is a cold `swift test` build on `macos-15`; nothing from `mac-compile` is reused. Jobs measured on
2026-12-21 ran 4.5 to 6.6 minutes.

## Design review

Nothing in Actions starts the design review (`Design-conformance review`, the comment `modelplan-gates` reads) after a
capture. It is written outside Actions, so somebody still starts it for each head. To start it from the end of a
successful capture, these are missing:

- A review to run: a workflow and script on `main` with the reviewer's instructions. It would start on `workflow_run` of
  `design-captures` (completed, successful), which runs `main`'s definition; a `needs:` job inside `design-captures`
  would run the pull request's definition. It must check that the pictures artifact exists, because a successful run can
  have skipped the capture.
- A model credential for it in an environment that only `main` may use.
- The approved reference it compares with: the file is not in this repository ([design-reference.md](design-reference.md)),
  so a job has nothing to compare with.
- Admission of the comment token for this use in `scripts/workflow-policy.mjs`: the gate counts only the trusted
  account's comment.
- For captures that `design-capture-readiness` dispatches with the job token: GitHub creates no `workflow_run` run for
  them ([mac-ci.md](mac-ci.md#main-train-d587-wp2)), so that workflow would have to start their review.

## Choosing scenarios

Add one line to the PR body:

```
Design-captures: <id>[, <id>...]
```

Ids are case-insensitive and are registered in
[`desktop/native/tools/ci/design-capture-registry.json`](../desktop/native/tools/ci/design-capture-registry.json).
Without the line the default scenario (`settings-general`) runs, unless the PR changes a registered surface (next
section). An unknown id fails the job and the message lists the
registered ids. An empty line fails too.

| id | runs | verifier |
| --- | --- | --- |
| `settings-general` | `G1SettingsJourneys/testHostedDesignCaptureSettingsGeneral` from the PR itself | none |
| `2417-settings-alerts` | `G1SettingsJourneys/testHostedDesignCapture2417` (TE Settings About/Diagnostics, Alerts and menu-bar item; silver and black, en and zh-CN) | `design-capture-pilot/verify.py` |
| `2487-te-where`, `2487-te-usage`, `2487-te-settings`, `2487-te-alerts` | `G1SettingsJourneys/testHostedDesignCapture2487*` (TE edge cases; silver and black, en and zh-CN, 1x) | `design-capture-pilot/verify2487.py` |
| `2487-te-deck` | the TE Deck with data: Quota overview and single, Usage, Where, Models and the keyboard help | same |
| `2487-te-deck-waiting` | the TE Deck Usage, Where and Models pages while Codex waits for consent. Only for a PR that contains #2416, which makes the keys of the app's Deck open the disclosure | same |
| `2400-te-quota-glance` | tools that give local token counts only: TE Quota for all and for one subscription, and the quota on Glance from the same data; silver and black, en and zh-CN, 1x. Only for a PR that contains #2400, which adds these counts to the wire | same |
| `2400-te-local-counts` | the same data on TE Usage and Where (a history notice beside the one about local counts), then Models with Qwen counts and no subscription. Only for a PR that contains #2400 | same |
| `2981-te-glance-material` | the app's Glance with data, its plate drawn by the Deck material: silver and black, en and zh-CN. `*-2x.png` is the app's body plate asked for at 2x with the page's keys and words drawn over it at 2x; `*-display.png` is the window as the 1x display composes it. The scenario fails with the renderer's error where the material cannot be drawn; it never shows the fallback plate | none |
| `2365-te-glance-fallback-plate` | the Glance body plate without the Deck material and the two function-key places enlarged 8 times, silver and black, 1x. The key places are read from the app's drawing code | none |
| `2776-te-widget-lamp` | the TE widget's top lamp off, unread and with the Deck open: silver and black, 1x and 3x. Only for a PR that contains #2776, which adds the unread state | none |
| `2794-te-widget-float` | the TE widget on the right edge, and released away from every edge: silver and black, the whole display at 1x and the widget at 2x, with the words of the Settings position line in `position-line.txt`. Only for a PR that contains #2794; without it the widget returns to an edge and the scenario fails | none |
| `2404-te-settings-pages` | the PR's own `TEGeneralSectionTests/testCaptureGeneralWhenRequested`: General in zh-CN and English with its control states, and Appearance, Quota Bar, Models and Data & Privacy in zh-CN; silver and black. Only for a PR that contains #2404 | none |
| `2404-te-window-frames` | the PR's own `TEWindowFrameTests/testD831CaptureFourWindowFramesWhenRequested` (TE shell package): the window frame in silver and black under light and dark system appearance, and the pressed, keyboard-focus and disabled states. `frontmost.png` is added when the runner lets the window become key | none |
| `2592-te-widget-timeout` | the TE widget after a ZCode quota timeout that follows a good read: S, M and L, silver and black, en and zh-CN, 2x | none |

The `2487-*` and `2400-*` scenarios read `desktop/tests/cockpit/te-edge-fixture.mjs` from the PR, so merge a main that contains it
before you declare one.

The `2404-*` scenarios run capture tests that live in the PR. The workflow sets only `MODELPLAN_DESIGN_CAPTURE_OUT`, so
`design-capture-pilot/DesignCapture2404.swift` starts each test in its own process with the variable that test reads,
and builds the TE shell package for the second one.

### Missing declaration

`surfaces` in the registry lists the source directories whose windows the scenarios show, each with the scenarios to
choose from. A PR that changes a file there needs a `Design-captures:` line, or a `Visual-change: none` line when nothing
visible changes. With neither, `node scripts/preflight.mjs` fails on the body draft, the `design-captures` run fails
before it builds, and the automatic dispatch sends nothing. The message names the directories and the ids. The run is
report-only, so this does not block a merge. Cockpit web sources, the Dock, and the menu-bar and other
`ModelPlanAppIntegration` sources are not listed.

## When a run fails

The failed job carries one error annotation, `Design capture <id>: <reason>`: the first compile or test error, the
verifier's last line, or the missing output. Scenarios after the failed one do not run; the images of those that passed
before it are uploaded as `design-captures-partial-pr-<pr>-<sha>`, which is not a complete capture. A job that never got a hosted
runner has no such line; GitHub's own annotation says so, and a re-run is enough.

A compile error in a harness file means `main`'s harness and the PR's code disagree: fix the harness on `main`, or
merge `main` into the PR.

`lamps not settled after 10.0 s` comes from a `2487-*`, `2525-*` or `2400-*` Deck scenario. Before each image the harness compares the
lamps of the page, of the native frame and of the hull on screen, and it saves no image while they differ. The message
names each lamp that differs, the hull's draw count, and whether one more redraw request brought the hull up to date. If
it did, the app lost or did not present its last hull drawing: that is a fault to fix in the app, not a reason to re-run.

## Trust boundary

- A draft is admitted by the label (which needs write or triage access to set) and only from a branch of this
  repository. The job holds a read-only token and no secret. `scripts/workflow-policy.mjs` (`DESIGN_CAPTURES_IF`) pins
  the job's condition line for line.
- The declaration is read from the pull request through the API when the job runs, not from the PR's checkout. A new
  body takes effect on the next run (use `workflow_dispatch` with `pr` and `sha` to re-run after editing it).
- The registry, the parser (`scripts/design-captures-plan.mjs`), the extra harness `.swift` files and the verifier are
  taken from the `main` checkout. PR content never supplies them or any shell text; only validated registry ids reach
  the job.
- The subject is the verified full head SHA of the PR (the job fails if it is no longer the head). Each scenario writes
  to `design-captures/<id>/` in the artifact.

## Calibration against a physical Mac

Not done. No hosted capture has been compared with the same window on the physical verification Mac (V1), so material,
compositing, font and Retina judgments still need V1 (#2460).

## Adding a scenario

The workflow reads the registry, the harness and the verifier from `main`, so a change cannot capture with a scenario
that only its own branch has: the run ends in `Unknown design-capture scenario`. Land the harness first. Add the
scenario in a PR of its own, merge it, and declare the id in the change's PR after that.

Add an entry to the registry in that PR: `filter` (`Class/testName`), `harnessFiles` (`.swift` files under the
integration tests or `desktop/native/tools/ci/`, copied from `main` into the subject's test target), `swiftFlags`
(`-DNAME`), `npmBuild`, `outputs` (files that must be non-empty) and `verifier` (`null` or a `.py` under
`desktop/native/tools/ci/`). `node --test scripts/tests/design-captures-plan.test.mjs` checks the shape.
Add the id to the `surfaces` entry of each directory it shows, once any PR into `main` can run it.
