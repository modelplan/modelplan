# Design captures

The [pull request Mac workflow](mac-ci.md#pull-request-mac-job-3032) starts `mac / pictures` on its own hosted
Mac when the body declares `Design-captures:`. It builds the integration test target with the requested harnesses
and cockpit assets. Scenes with their own compile flags use separate scratch directories. The job has 52 minutes.
It uploads `design-captures-pr-<pr>-<full head sha>` (14 days) as soon as the scenes pass. The reviewer can read
the artifact while `mac / build` runs its tests.

A failed declaration, capture or upload turns `design captures (report only)` red. The compile verdict and required
tests come from `mac / build`. The Linux plan reports a [missing declaration](#missing-declaration) without starting
a second Mac, including when it reuses a build after a body edit. The hold label does not stop a capture.
For earlier runs, the readers use the successful build's capture steps only when that attempt has no pictures job.

## Pictures of a draft

A draft starts no Mac job by itself. Set the label `pictures` on it: with a change under `desktop/native`, the job runs
once when the label is set. While the label stays, every later push is eligible to start it again, so push by review
round ([AGENTS.md](../AGENTS.md#implementation-and-verification)). A newer push replaces the waiting run of the pull
request; a running one finishes. Other labels start and replace nothing. No person has to start a run.

- **Who sets it, and when.** The author of the change, in their last turn, when the change draws something native and no
  conflict with `main` is left. A change that draws nothing native gets no label. Declare the scenarios as usual
  ([Choosing scenarios](#choosing-scenarios)) before you set the label.
- **Conflicts.** While the pull request conflicts with its base, GitHub starts no `pull_request` run: the head has no
  run at all, so nothing waits for a Mac. The pull request page shows the conflict. The label stays, and the push that
  resolves the conflict starts the run.
- **Which drafts.** Only a head on a branch of this repository. A fork starts nothing, with or without the label.
- **No automatic retry.** Re-run the failed jobs, or dispatch the workflow by hand.

## Design review

The external reviewer can start the design review (`Design-conformance review`, the comment `modelplan-gates` reads)
as soon as the complete artifact appears. To start it inside Actions from the end of a
successful capture, these are missing:

- A review to run: a workflow and script on `main` with the reviewer's instructions. It would start on `workflow_run` of
  `mac pr` (completed), which runs `main`'s definition; a `needs:` job inside `mac-compile-pr.yml` would run the pull
  request's definition. It must check that the pictures artifact exists, because a successful run can have made none.
- A model credential for it in an environment that only `main` may use.
- Everything it compares with: [design-reference.md](design-reference.md) says what counts. A page that is not switched
  has no approved pictures in this repository, so a job cannot judge its look.
- Admission of the comment token for this use in `scripts/workflow-policy.mjs`: the gate counts only the trusted
  account's comment.

### Picture-only reviews and the two-week report

For a review based entirely on pictures, use the following format in a trusted PR comment.
Replace the placeholders and repeat the last line for every PNG in the complete artifact.

```text
## Design-conformance review
DESIGN: pass @ <full head SHA>
EVIDENCE: pictures <mac pr run number>
PICTURE: <scene>/<file.png> <finish> <language> <table>/<row-id> <row SHA-256> <PNG SHA-256>
```

Use the scene directory and filename from the artifact, the finish (`silver`, `black`, `light` or
`dark`) and the language (`en` or `zh-CN`). The filename must identify both, with `en-US` and
`zh` also accepted for the respective languages. The table is the filename without `.json`
under `desktop/tests/shared/states/`. The revision is the lowercase SHA-256 of the UTF-8
`JSON.stringify` of the one row with that id at the reviewed commit. Hash the original PNG
bytes, including metadata. For a behaviour review or mixed evidence, use the ordinary
`EVIDENCE:` description. A fail that identifies a real fault can use `EVIDENCE: fault <description>`.

The gate checks the latest earlier review on this PR against both heads' capture runs.
It checks the requested scenes, each scene definition and all declared PNGs against the
uploaded files. A missing, extra or changed picture or a changed row calls for a new look.
A failed review requires a fresh pass on the next head. During the trial the exact-head
decision still governs every PR, including when `DESIGN_VERDICT_MODE` is `enforce`.

For the first 14 days after rollout, collect the `designPictures` JSON lines from gate logs.
Pipe them to `node scripts/merge-gates/design-picture-summary.mjs <UTC rollout timestamp>`.
The report counts each PR head once. `wouldSave` includes confirmed passes and heads still
awaiting review. `wouldPassFailure` lists matching heads that failed their own look.
`confirmedFaults` identifies the failures explicitly marked as faults. Review the remaining
failures before deciding whether to enable reuse. The maintainer decides after the trial.

## Choosing scenarios

A change of a surface that no scenario shows brings its own scenario in the same pull request and declares it.
The job takes the registry and verifiers from the pull request's head. Each declared harness file must exist
at the head. The job compiles its merged contents, including changes from the base and the pull request.

Scenes with the same ordered list of Swift flags share a SwiftPM scratch directory. Before each build the job
restores the merged test target, removes unused pilot files and preserves the modification time of each unchanged
source. SwiftPM can then reuse the build across scenes. Each scene runs its own anchored test filter.

Add one line to the PR body:

```
Design-captures: <id>[, <id>...]
```

Ids are case-insensitive and are registered in
[`desktop/native/tools/ci/design-captures.d/`](../desktop/native/tools/ci/design-captures.d/).
Without the line the default scenario (`settings-general`) runs, unless the PR changes a registered surface (next
section). An unknown id fails the capture report and the message lists the
registered ids. An empty line fails too.

| id | runs | verifier |
| --- | --- | --- |
| `settings-general` | `G1SettingsJourneys/testHostedDesignCaptureSettingsGeneral` from the PR itself | none |
| `2417-settings-alerts` | `G1SettingsJourneys/testHostedDesignCapture2417` (TE Settings About/Diagnostics, Alerts and menu-bar item; silver and black, en and zh-CN) | `design-capture-pilot/verify.py` |
| `2487-te-where`, `2487-te-usage`, `2487-te-settings`, `2487-te-alerts` | `G1SettingsJourneys/testHostedDesignCaptureStates`, for Settings `testHostedDesignCapture2487Settings` (TE edge cases; silver and black, en and zh-CN, 1x). Where and Usage also picture records that match no account (#3293): `where-unconfirmed-*` and `usage-unconfirmed-*`, at 2x, only for a PR that contains #3626 | `design-capture-pilot/verify2487.py` |
| `4230-deck-first-frame` | Silver and black Decks opening from near and far. The capture takes the area around the Deck and its separate shadow at 0, 16, 33, 66, 100, 200 and 400 ms after release. `frames.json` records the measured times and missed pictures. `names-*.png` shows the Deck before the page's first frame in both finishes, en and zh-CN, 2x: only the fixed key names and the three range words, no lit lamp and an empty screen. | none |
| `4273-te-launch-button` | the Models page with the knob, the knob partway down and at its lowest point, the launch button ready, held, one second after a press and without its picture, the 3D view under Alerts and after a preview in the flat view, and the button half faded in with Reduce Motion: silver and black, en and zh-CN, 2x. The shell's clock stands still for each picture, and the scene stands in for the host that can launch | none |
| `2487-te-deck` | the TE Deck with data: Quota overview and single, Usage, Where, Models and the keyboard help | same |
| `te-deck-key-press` | The live Deck window at 2x in silver and black, en-US and zh-CN. Each page has `usage-rest`, `usage-half-down` (29 ms), `usage-held`, `usage-half-up` (25 ms after release) and `usage-released`. The suffix gives the page, finish and locale. Quota keeps the Usage lamp off and Usage lights it. | same |
| `4042-te-deck-consent-sign-in` | `deck-consent-sign-in-*`, the Deck's consent for a tool read with its saved sign-in (Cursor), before reading is allowed (#4042) | same |
| `4370-te-wallet` | The synthetic DeepSeek balances from the shared figures, $12.34 and ¥1234.50. For each currency the Deck Quota list (`deck-wallet-{usd,cny}-list-*`), opened row (`deck-wallet-{usd,cny}-opened-*`) and Mac hover card (`card-wallet-{usd,cny}-*`) use the same reading. The Deck Quota list is also taken after the balance expired: with no failed read (`deck-wallet-expired-list-*`) and after a rejected key (`deck-wallet-expired-signin-list-*`). The CNY balance is also taken measured against a starting balance of ¥2000.00, and low, against ¥6000.00 (21% left): the Mac hover card (`card-wallet-cny-baseline-*`, `card-wallet-cny-baseline-low-*`), the widget tile (`widget-wallet-cny-baseline-*`, `widget-wallet-cny-baseline-low-*`) and, low only, the tucked strip (`widget-wallet-cny-baseline-low-strip-*`). Each suffix is `{silver,black}-{en-US,zh-CN}.png`. The community menu-bar item of the ¥2000.00 wallet and its tooltip (`menubar-wallet-cny-baseline-{en-US,zh-CN}.png`, `menubar-wallet-cny-baseline-tooltip-{en-US,zh-CN}.png`) have no finish. Deck at 1x, the other pictures at 2x, the tooltip at the display's scale. | none |
| `te-comparison-end` | Quota after turning from H to XH and back, at release and after a cover longer than four seconds. Alerts closes after the same interval on H and on XH. On XH the Deck is also pictured with Alerts still open. The five pictures show the LCD, needle, tier lamps and selected model key in silver and black, en-US and zh-CN, 1x. | none |
| `4207-te-deck-range` | Quota overview in silver and black, English and zh-CN, at 1x and 2x. The whole Deck shows each range, a halfway drag, keyboard focus and focus with increased contrast. The preview mark sits on the field for Today and on the floor for 30d. | same |
| `2083-te-deck-light` | the TE Deck (Quota overview) with the experimental light that follows it switched on and the Deck a full display away from its opening place: `deck-light-far-left-*`, `deck-light-far-right-*`, `deck-light-low-*`; silver and black, en, 1x. The harness puts the menu-bar icon at the other side for each side. Only for a PR that contains #2083; without it the light never moves and the scenario fails | same |
| `te-consent-location` | the TE Deck's consent rows with no reading place (CR-4503a): the first-run list with a tool that waits for consent, a detected-only tool and a tool with a named place (`first-run-mixed-*`), the same list during the tour (`first-run-tour-*`), and on Quota a consent row with no place beside a named one and a row with readings (`quota-consent-*`); silver and black, en and zh-CN, 1x. The app's own Deck keeps consent rows off Quota (D943), so `quota-consent-*` draws the page without the host's `seen` message | same |
| `2487-te-deck-waiting` | the TE Deck Usage, Where and Models pages while Codex waits for consent. Only for a PR that contains #2416, which makes the keys of the app's Deck open the disclosure | same |
| `2400-te-quota-counts` | tools that give local token counts only: TE Quota for all and for one subscription; silver and black, en and zh-CN, 1x. Only for a PR that contains #2400, which adds these counts to the wire | same |
| `2400-te-local-counts` | the same data on TE Usage and Where (a history notice beside the one about local counts), then Models with Qwen counts and no subscription. Only for a PR that contains #2400 | same |
| `2400-te-mixed-counts` | five subscriptions, one with ledger usage and the rest with local counts only: TE Quota, Usage with the note that local counts are not in the total, and Where with a full session list. Only for a PR that contains #2400 | same |
| `2365-te-glance-fallback-plate` | the Glance body plate without the Deck material and the two function-key places enlarged 8 times, silver and black, 1x. The key places are read from the app's drawing code | none |
| `2776-te-widget-lamp` | the TE widget's top lamp off, unread and with the Deck open: silver and black, 1x and 3x. Only for a PR that contains #2776, which adds the unread state | none |
| `2794-te-widget-float` | the TE widget on the right edge, and released away from every edge: silver and black, the whole display at 1x and the widget at 2x, with the words of the Settings position line in `position-line.txt`. Only for a PR that contains #2794; without it the widget returns to an edge and the scenario fails | none |
| `2404-te-settings-pages` | the PR's own `TEGeneralSectionTests/testCaptureGeneralWhenRequested`: General in zh-CN and English with its control states, and Appearance, Quota Bar, Models and Data & Privacy in zh-CN; silver and black; and the Subscriptions rows of paused tools (#3001) as the new window draws them at its one column width, English and zh-CN, silver and black, with the maker marks and the locked state of an unverified row (`subscriptions-paused-{en,zh}-{silver,black}.png`), and the Retry answers, including an admitted read (#3344, #3410, `subscriptions-retry-{silver,black}-{en,zh}.png`) and six held presses (`subscriptions-retry-held-{silver,black}-{en,zh}.png`); and the widget’s hover card and the open status menu showing the engine’s cause and the answer to “Read again” or Refresh (#3313, #3496, `card-retry-{en,zh}-{silver,black}.png` at 2x and `status-menu-retry-{en,zh}-{silver,black}.png` at screen size). Only for a PR that contains #2404 | none |
| `3344-te-retry-waiting` | the whole Subscriptions section of the new Settings window, opened through the app, with a tool that has no account and whose reads failed: before the reading permissions are checked, before and after a press of Retry (`settings-retry-unchecked-{before,after}-*`), and after a press with the reader down, once the reader is back, before and after the permissions arrive (`settings-retry-restart-{before,after}-permissions-*`); silver and black, en and zh-CN, 2x. Only for a PR that contains #3344 | none |
| `2592-te-widget-timeout` | the TE widget after a ZCode quota timeout that follows a good read: S, M and L, silver and black, en and zh-CN, 2x | none |
| `3151-te-settings-window` | `SettingsWindowCaptureTests/testCaptureSettingsWindowWhenRequested` opens all nine pages through the app in light and dark, en and zh-CN, at 2x. Each picture shows the whole page, including content that scrolls on smaller displays. The run includes all notification permission scenes, nine invented subscriptions, the current and kept wallet readings, DeepSeek key and reading paths, the DeepSeek and GLM rows after removal, and unmatched sessions in Diagnostics. | none |
| `2976-te-first-run` | `FirstRunWindowTests/testTheWindowShowsTheListOneConsentNoToolAndAFailedEngine` captures the system first-run window with the list, one tool's consent, no tool found and an engine that failed, in light and dark, en and zh-CN, at 2x, over invented facts. The page's own picture is laid into the picture of the window. | none |
| `te-saved-key-waits` | An older saved key waits for permission (#4291). The engine scenes in `desktop/tests/shared/saved-key-scenes.json` drive Settings › Subscriptions for OpenCode Go, GLM and DeepSeek with and without environment variables, their reading paths and the confirmation after OpenCode Go's Allow button. The capture also shows an unusable entry closed and opened with Replace and Remove, and the first-run consent page for OpenCode Go with and without its variable, the first-run list while the saved key waits, and the closed DeepSeek API row whose saved key the provider refused, with its key button. For a previous OpenCode Go reading it shows TE Quota for all and for that tool alone, Glance, the widget, its card and its tucked strip. Silver and black, en and zh-CN. The capture stops when a row lacks its sentence or control. | none |
| `3051-te-widget-states` | TE widget states in S, M and L, including return times, two plans, a kept reading, a confirmed peak and empty states. Silver and black, en and zh-CN, 2x, with the widget words in `states.json`. | none |
| `3051-te-card-states` | TE hover cards for readings, failures, pay-as-you-go spend, the empty widget, a long name with a plan, the weekly forecast and the inner edge over the Deck. Silver and black, en and zh-CN, 2x, with the card words in `states.json`. | none |
| `3048-te-card-slide` | the TE widget with its hover card beside it as it slides from the first cell to the second (whose card is taller): at rest, just after the change, halfway and at rest there; docked right, docked left and floating; silver and black, en and zh-CN, 2x, with both frames in `frames.json`. The card's shadow is not drawn. Only for a PR that contains #3142 | none |
| `4706-te-preview-model-reset` | the hover card of two model quotas that reset at different times, while the time strip is held between the two resets (`preview-model-reset-card-*`) and after both (`preview-model-reset-card-after-both-*`); silver and black, en and zh-CN, 2x. There is no menu picture: a held time does not change the menu lines. Only for a PR that contains #4706 | none |
| `te-reader-key-unconfirmed` | a pasted GLM key whose save was not confirmed: the key sheet, the dialog after a refused paste, the Subscriptions row, its key entry (as it opens, after a press of Test, with a typed key, after a refused paste and after a Save whose reply was lost) and the Deck; silver and black, en-US and zh-CN. The app's own backend holds two synthetic keys in memory | `verify_reader_key_unconfirmed.py`: the entry's sentences are not cut and lie inside the entry |
| `4380-te-quota-moment` | a moment chosen on the Quota page's time strip, by keys and under a fixed clock: rows and lines that only expect a window to be used up (All, one subscription, the used basis, the third column, a month cell, a limit of one model), the lines of a return of quota (one, All, billed, a long name), a cut name at a chosen moment and at rest, and a tentative peak with and without an end; `quota-moment-<state>-{silver,black}-{en-US,zh-CN}.png` at 2x. The states are those of `desktop/tests/cockpit/te-moment-capture-fixture.mjs`. Only for a PR that contains #4311 | none |
| `4671-te-find-paused-bar` | Find during a pause (#4671): a locked screen takes the TE Quota Bar off screen and the `Find Quota Bar` line of the menu-bar icon's menu brings it back. The display while Find dims it (`find-paused-dimmed-*`), the display after an input ended the dimming (`find-paused-after-*`) and the bar close up with the card that says why it shows no reading (`find-paused-bar-*`, 2x). Silver and black, en and zh-CN. The capture stops when the bar draws a figure of a reading or the word of a first read. Only for a PR that contains #4671 | none |

The `te-community-reset-click` scenario runs `DesignCaptureCommunityResetClick/testHostedDesignCaptureCommunityResetClick`.
It sends a single-account reset notification through the Community build's default click action and captures the
resulting Subscriptions window at 2x. The eight pictures cover readings ready and unavailable, silver and black,
and English and Simplified Chinese.

The `2487-*` and `2400-*` scenarios read `desktop/tests/cockpit/te-edge-fixture.mjs` from the PR, so merge a main that contains it
before you declare one.

The `2404-*` scenarios run capture tests that live in the PR. The workflow sets only `MODELPLAN_DESIGN_CAPTURE_OUT`, so
`design-capture-pilot/DesignCapture2404.swift` starts each test in its own process with the variable that test reads,
and builds the TE shell package for the second one.
`design-capture-pilot/DesignCapture3151.swift` starts the capture test of `3151-te-settings-window` the same way.
`design-capture-pilot/DesignCapture2976.swift` does so for `2976-te-first-run`.
Both also draw a saved sign-in: `settings-subs-sign-in-*.png` is the opened Cursor row with the open list of reading
paths below it; `first-run-list-sign-in-*.png` and `first-run-consent-sign-in-*.png` are the first-run list and consent for
Cursor, and `first-run-consent-grok-sign-in-*.png` and `first-run-consent-kimi-sign-in-*.png` the consent for Grok Build and
Kimi Code.

### Missing declaration

Each scene lists the source directories it shows in `surfaces`. A PR that changes a file there needs a
`Design-captures:` line, or a `Visual-change: none` line when nothing
visible changes. With neither, `node scripts/preflight.mjs` fails on the body draft, and in the `mac pr` run the
Linux plan checks for a missing declaration. The PR's capture report shows
“no Design-captures line” in the check name and explains how to fix it. No capture is a required
check, so this does not block a merge. Cockpit web sources, the Dock, and the menu-bar and other
`ModelPlanAppIntegration` sources are not listed.

## When a run fails

The `mac / pictures` job carries an error annotation for each failed scene, `Design capture <id>: <reason>`, and continues
with the next requested scene. The capture step has 40 minutes for all scenes. The summary gives each scene's
total elapsed time, SwiftPM build seconds, picture test seconds and picture coverage
(complete, partial with a count, or none)
and marks failures separately. Any failure leaves the capture report red. The partial upload
`design-captures-partial-pr-<pr>-<sha>` keeps passing scenes and finished pictures from failed scenes.
The job stages each passed scene before starting the next one, so the partial upload can recover it after a step timeout.
Each run starts with empty capture directories for the requested head. A job that never got a hosted
runner has no such line; GitHub's own annotation says so, and a re-run is enough.

The pictures job checks the declaration before building the integration target. If a named scene exists on `main` and is missing at the head, the
capture plan reports `merge main: scene <name> came after this branch`. The compile and test verdict is independent.

`lamps not settled after 10.0 s` comes from a `2487-*`, `2525-*` or `2400-*` Deck scenario. Before each image the harness compares the
lamps of the page, of the native frame and of the hull on screen, and it saves no image while they differ. The message
names each lamp that differs, the hull's draw count, `isOwed`, and whether one more redraw request brought the hull up to
date. If it did, the app lost or did not present its last hull drawing: that is a fault to fix in the app, not a reason to
re-run. `isOwed: true` means no picture of the newest state was handed over, or the system reported it as dropped;
`isOwed: false` means one was handed over and not reported as dropped.

## Trust boundary

- A draft is admitted by the label (which needs write or triage access to set) and only from a branch of this
  repository. The job holds a read-only token and no secret. `scripts/workflow-policy.mjs` (`MAC_PR_PLAN_IF`) pins the
  condition that starts it, line for line.
- The declaration is read from the pull request through the API when the job runs, not from the PR's checkout. A new
  body takes effect on the next run (re-run the failed jobs, or dispatch the workflow with `pr` and `sha`).
- The parser (`scripts/design-captures-plan.mjs`) is taken from `main` and checks every value of the registry; no shell text
  comes from it. The parser consults the registry on `main` only to diagnose a missing scene. The design reviewer reads
  the declared harness with the pictures. The harness SHA recorded with the pictures is the head SHA.
- The subject is the verified full head SHA of the PR (the job fails if it is no longer the head when it starts). Each scenario writes
  to `design-captures/<id>/` in the artifact.

## Calibration against a physical Mac

Not done. No hosted capture has been compared with the same window on the physical verification Mac (V1), so material,
compositing, font and Retina judgments still need V1 (#2460).

## Adding a scenario

Copy a scene to `desktop/native/tools/ci/design-captures.d/<id>.json` and set its matching `id`, harness, flags, build, outputs and verifier.
List the registered source directories it shows in `surfaces` (or `[]`), reserve `default: true` for the default scene and declare the id in the PR.

A new scene brings its own `scripts/tests/design-captures-<name>.test.mjs` and changes no shared test file.
The shared `design-captures-plan.test.mjs` checks its own source against the registry and refuses a literal scene name.

Keep capture functions within 250 lines, including nested functions. The registry test checks every pilot
source and every registered harness file.

A new area adds no branch to `design-capture-pilot/DesignCapture2487.swift`: the registry test
(`scripts/tests/design-captures-harness.test.mjs`) refuses one. An area takes one of two ways:

- **It only names Deck states** that the shared file already draws: set `filter` to
  `G1SettingsJourneys/testHostedDesignCaptureStates`, keep `DesignCapture2487.swift` in `harnessFiles` and list the states
  in `states`, in the order to draw them. Set `locales` only when the languages are not `en-US` and `zh-CN`. No Swift
  changes.
- **It has steps of its own**: put its test in its own file in `design-capture-pilot/`, add that file to `harnessFiles`
  and name the test in `filter`. `edgeCaptures` runs both finishes and each language and writes the manifest.
  `edgeDeck(...) { page in ... }` opens the Deck and hands it to the file's own presses, waits and pictures, and `given:`
  sets its rows (`DesignCapture4290.swift`).

A state that only the page draws (focus, a hover hint of the web Deck, a list) is pictured by the page's own WebKit test.
A native scene is for what the Mac draws.
