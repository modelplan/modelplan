<!-- SPDX-License-Identifier: MIT -->
# Hosted test build walkthrough

A low-cost look at a packaged owner test app. It launches the real app on a disposable hosted Mac,
walks a fixed script with real pointer input, and writes screenshots and a manifest that a person or a
vision model can compare with the prototype. It uses no model and no accounts. It is an early look, not
acceptance: real readers, real tools and device checks stay with the booked runs in [SKILL.md](../SKILL.md).

## Run it

A scheduled run (daily, main's head) needs nothing: it walks the commit it was triggered at. For any other commit, dispatch:

```sh
gh workflow run test-build-walkthrough.yml -R modelplan/modelplan -f ref=<branch or commit> [-f run_id=<desktop run>]
```

The workflow looks for the artifact `native-app-test-<sha>` from a `desktop.yml` run with
`owner_test=true`. It checks that the run is `desktop.yml` at that commit and checks the inner zip against
`BUILD.txt`. With no live artifact it packages the ref with `--owner-test` itself; since #1594 / D665
`desktop.yml` no longer uploads the owner test app, so new runs always package it here.
The synthetic artifact is `walkthrough-<sha>`. The app executes with its working directory alongside the relocated package. The four finish and language artifacts below are the
packaged macOS capture input for batch D766 comparisons. Artifacts are kept seven days and upload even when
an assertion fails. To test a change to the walkthrough itself, also specify `--ref <walkthrough-branch>`.

## Walking the official TE Deck

The official app mounts the native TE Deck on a Mac that can draw it. Open it
through the usual Deck entry and target its physical controls by accessibility
part ID. For page changes, verify the LCD shows the requested page as well as
checking the control itself. A result from the full web shell does not establish
native input or accessibility coverage. When the app falls back, its log records
`native-deck unavailable reason=… shell=web`.


## Why a separate hosted workflow

`trusted-mac.yml` is pinned and its runner group change needs the owner. A `macos-15` hosted runner is free
here and has what the walkthrough needs: a logged-in window server, Accessibility and screen capture already
granted to the job's shell, and a paravirtual Metal device. It needs no booking, guardian or release, because
nothing else shares the machine and it is discarded afterwards. For the same reason `walkthrough.py` refuses
to run unless `RUNNER_ENVIRONMENT` is `github-hosted`: it posts real input.

The tool switches to the largest listed display mode before opening the TE Deck. Hosted modes are 1x only, so pictures are not Retina; compare layout, colour and state, not fine edges.
Do not click the wallpaper in a step: macOS then sweeps every window aside, the widget too.

## Synthetic readers

The packaged app has no scenario input, so the profile is seeded through the files the bundled CLI already
reads, in a fresh `HOME` (`CFFIXED_USER_HOME` too):

- `.config/modelplan/local.json`: declared plans, as the Dock real-server journeys write it.
- `Library/Caches/modelplan/observed/codex-account.json`: a Codex reading, bound to a real `consent grant`
  of `codex.runtime_usage` in that profile, as `DockQuotaWindowsRealServerTests` writes it.

`seed.json` holds the invented values. No credential exists in the profile, so no reader can reach a provider,
and the runner's Keychain is empty. Never put real readings here.

The synthetic and empty-state legs run `modelplan sync` for public data. The dogfood legs install the checked-in
`cli/internal/publication/testdata/b8-owner-62` client and manifest in the disposable profile. The app's scheduled
publication refresh is deferred until after the walk and the bundled CLI verifies the fixture with `models --offline`.

## Files

| File | Purpose |
|---|---|
| `steps.json` | The fixed script: per step the actions, what to expect, what to compare with, and scripted checks |
| `seed.json` | Invented readings (synthetic leg) |
| `seed-dogfood.json` | Realistic invented readings, the step subset and the zh-Hans target names (dogfood legs) |
| `dogfood_seed.py` | Builds and writes the dogfood seed's files; tested in `tests/test_walkthrough.py` |
| `walkthrough.py` | Runner, checks, manifest. Pure parts are tested in `tests/test_walkthrough.py` |
| `walkthrough_input.swift` | Reads windows and accessibility for one PID, posts mouse and keys, measures a picture |

## Feature journeys

The Widget walk checks hover cards against their tiles’ accessibility frames, carries and snaps the widget by its
painted body, and measures S/M/L tiles at 48/56/64 points. It captures the collapsed edge sliver separately, then
hovers it to recover the previous placement. After the Deck closes, a click on the real menu-bar item opens Glance
and the walk checks its localized Alerts label. The Widget top key opens
the Deck for the guide, subscription selection, Today/7 days/30 days, Usage, Where, Models and Alerts. The walk drags the
Deck away from the menu bar and back to its original frame and checks Command-A against both accessibility
selection and the previous Deck crop. The dogfood profiles also scroll the effort knob to an actual preview. Command-comma opens Settings, and Manage opens Subscriptions for a separate window shot.

## Output

`manifest.json` records `sourceSHA`, `artifact`, `finish`, `language`, and `host` (display, permissions and GPU).

- `steps[]`: `step`, `title`, `expected`, `prototype`, `status` (`pass`, `fail`, `not-run`, `skipped`), `reason`,
  `seconds` (how long the step took), `measures` (numbers a step records, below), `file` (full screen), `crop`
  (the named surface, when there is one), `window` (for steps whose `shot` names one: the app window holding that
  surface, captured alone with its alpha by `screencapture -o -l`, with its `bounds`; the visual comparison against
  the prototype reads it, so a clear window is transparent there and an opaque backing is not) and `tree`
  (accessibility state then). `d766State` identifies the state in the batch capture set. Use the associated
  `window.file` from a passing step, keyed by the manifest's `finish` and `language`. An absent required window capture
  fails the step. `skipped` means the host cannot walk the step, such as a display mode it does not offer.
- `checks[]`: `check`, `status`, `detail`. These need no judgement.

`pass` on a step means only that its actions ran and its scripted checks held. Whether the picture looks right
is the reviewer's call: compare `file`/`crop` with `expected` and `prototype`. A failed step is still
photographed. A step whose `requires` did not pass is `not-run`, never inferred. `SUMMARY.md` is the same table
for people and is also the job summary.

`differsFrom` and `matches` compare a crop with the crop of an earlier step by changed-pixel share, kept under
`measures`. An `await` with `timed` records `secondsTo:<target>`: compare `cockpit-reopen` with `cockpit-open` for
the second open (G3-42). `setDisplay` records the display it set and `fits` the frame it measured.

The card name must match the hovered tile. The hover observation supplies the card's saved tree, capture frame and checks.
The collapse step requires a visible sliver and no expanded tile.
Auto-Collapse is turned off again after every passed collapse, also when the reveal step failed.
The reveal step compares the widget window with its earlier frame. The Deck must fit between the menu
bar and the Dock in the display-size steps. The synthetic seed includes a subscription at 0% for the exhausted tile
and its hover card. Each step may name its owner ledger requirement.

Scripted checks: `publication-sync`, `launch`, `reader-first-reading` (seconds to the first reading on the widget),
`alive-after-walk`, `doctor-readers` (`modelplan doctor readers` before shutdown, kept as
`doctor-readers.json`), `reader-refresh-timing` (`--refresh`), `quit` (through the real menu item, no signal),
`restart-launch`, `restart-no-first-run`, `restart-widget-place` (edge, width and centre along the edge; not height), `restart-station-late` (info: height differs after relaunch, a station appeared late, G3-36 family), `restart-readings`, `restart-quit`,
`no-crash-report`.

Status `info` records a fact without passing or failing the job:

- `publication-fresh-profile`: a second profile that nothing syncs gets 120 seconds with the app running and
  the cockpit open; records whether public data arrived and what the cockpit shows (`fresh-profile-cockpit.png`).
- `restart-first-use-hint`: whether a new window appeared within 15 seconds of the relaunch.

The `tile-card-map` step records each tile frame and the name of the card it opens at that screen point.

## Dogfood seed (owner build 6, 2026-11-27)

The owner found about 30 problems in the first hour of build 6. The synthetic walk could not see them: tidy data
(`synthetic-ok`, short names, one bank), a black notch-less desktop, English only, and nobody comparing the pictures
with the approved designs. Each run packages and walks the following profiles in parallel:

| Leg | Finish | Language | Artifact |
|---|---|---|---|
| `synthetic` | Default | en | `walkthrough-<sha>` |
| `dogfood-zh` | Silver | zh-Hans | `walkthrough-dogfood-zh-<sha>` |
| `dogfood-en` | Silver | en | `walkthrough-dogfood-en-<sha>` |
| `dogfood-zh-black` | Black | zh-Hans | `walkthrough-dogfood-zh-black-<sha>` |
| `dogfood-en-black` | Black | en | `walkthrough-dogfood-en-black-<sha>` |

The synthetic leg uses `seed.json`. The four dogfood legs use the `walk.only` steps in `seed-dogfood.json` and save the
finish and language through the packaged app's settings file. Their jobs retain `continue-on-error` so the coordinator
can inspect each evidence gap. The `notch-geometry` job is described below.

`seed-dogfood.json` holds, all invented and written through the files the bundled CLI reads:

- Codex Pro 100 (`plan: prolite`) with a five-hour window at 15 % (red), a weekly window at 59 % with fixed reset
  (amber run-out forecast), one banked reset expiring in 29 days (`credits`, identity observed) and 1,865 points
  (`usageCredits`).
- A GLM Max plan (`zhipu-global-max`, declared in `local.json`) with five-hour, weekly (22 %, red) and monthly windows
  and two reset chances expiring within 48 hours. Substitute: the real ZCode reading needs a live call to z.ai, so the
  ZCode reader itself is not exercised; the monthly window stands in for the MCP limit.
- Claude Code with an `apiKeyHelper` login (unsupported), a `kiro-cli` that answers with unparsable text (cannot parse),
  and Antigravity `not_supported_yet` (`observed/antigravity-v1.json`): three unreadable subscriptions.
- Six Codex sessions over five models plus a Codex Auto Review session (`codex-auto-review`), with long paths: the
  home directory itself, Codex scratch chats under `~/Documents/Codex/<date>/<slug>`, a `~/.codex/worktrees/<uuid>`
  worktree. A session's last activity is `minutesAgo` before the moment it is written (its turns end there, never
  after it). The `d-freshen` step (`freshenSessions`) rewrites the live ones against the step's own clock and removes
  their earlier rollouts, so its live inputs are still within the five-minute activity window. The rewrite is one short
  turn per session. It waits for the app's recording ledger, records its `since` timestamp in the manifest and
  waits until every rewritten turn can start after that boundary and finish before the rewrite. Before opening the
  Deck, the runner watches for the selected seed session's counted turn and live medium effort at the rewritten
  completion time. The knob step resolves the session's model ID through the pinned publication, presses its native
  key by AX identifier, and scrolls down one detent. It checks the selected key, the localized Low preview and knob
  value, and a changed Deck capture. The knob must report Medium as current or, with #1889 and an unknown current
  tier, as recommended.
- A 30-day Codex history over four models and four project paths, imported before launch with
  `modelplan history --import --first-run --offline` (the first-run import path). The manifest checks that the CLI
  imported Codex turns.
- Reset news: an announced reset credit (AIHot link) and a confirmed one, added to the pinned client before launch.
  `add_reset_events` re-addresses the client object, manifest and state as the CLI verifies them; in a schemaVersion 2
  client the news goes inside the record table, since any other key there makes the CLI reject the whole publication and
  every model reads Unlisted (#2753). `dogfood-reset-events` fails if the patch cannot be applied.
- `walk.brightDesktop` sets the light desktop picture before the first step, so every shot shows seams and halos as
  the owner sees them. `walk.skipFreshProfile` skips the 120-second fresh-profile probe (the synthetic leg keeps it).

The zh-Hans leg launches with `-AppleLanguages (zh-Hans)`. `walk.targets` supplies localized AX labels for the TE
Deck, Settings and tour. The dogfood fixture has two readable tiles. All four dogfood legs capture their hover cards.
The synthetic leg also captures a third tile and the exhausted tile. The 13-inch display checks use 1600x900 or
1280x960 when the exact dimensions are unavailable.

### Two displays and the notch

Neither can be real on a hosted Mac. The `notch-geometry` job of this workflow runs the synthetic geometry tests at
the build's own commit beside the walk, and the coordinator's build gate requires it:

- `ShellLayoutTests` (Auto size and cap, the notched 13-inch Air at 956 points, the status item hidden behind the notch)
- `CockpitScreenSelectionTests` (the click's display wins, a second display, one size on every display, Auto and the cap across displays, remembered origins)
- `CockpitCatchZoneDisplayTests` (catch zone and Put back after a cross-display drop)
- `CockpitLaunchRackEntryTests` (a hidden status item opens under the notch's right edge, or right of the menu bar centre without a notch)
- `CockpitSnapGuideDisplayTests` (snap guides per display, when present at the commit)
- `CockpitGeometryTests` in `ModelPlanCockpitShell` (containment across display origins, sizes and preferences)

### What happens to the pictures

The coordinator downloads the run, builds a review pack (each dogfood shot beside the approved design of the same
surface, the decisions and a checklist: seams and transparency, clipped text or an ellipsis, overlaps, misalignment,
wrong order or emphasis, stale wording, decision conformance) and has one reviewer go through it. Findings become
owner-report rows that block the next owner build until they are fixed or deferred. That part lives with the
coordinator, not in this repository, because the approved designs are private.

## Page steps prove their own body (v1841)

WebKit exposes no `dom` attribute and no id for unnamed groups, so a page step cannot ask for a body id. The Usage, Models and
Where steps (`j-page-subscription`, `j-page-effort`, `j-page-breakdown`) pass only on text or structure that is really in the
recorded trees: Usage on its range heading ("7 days · daily"), Where on its "Projects" heading, Models on its "Compare only,
nothing changes" line or, with no scored model, on a table whose body holds no rows and no text (`anyOf` + `emptyBody`), and
Models also needs the other bodies' headings absent. Quota's body under the right key and title fails each of them.
`nonblank` with `orText` lets an empty state count as drawn when its own text is in the tree and has ink of its own
(recorded: 30 colours, 0.98 dominant for the table on the black desktop, 18 colours for the "No projects recorded" line);
a really empty render still fails. `tests/fixtures/walk1841` holds the recorded trees (synthetic data) the tests replay.

## The app never runs beside its build

An artifact from desktop.yml was built on another runner. When the workflow has to package the ref itself, it moves the app out
and deletes the build folder and the source checkout before the walk. `Bundle.module` falls back to the absolute build path,
so an app with a missing resource bundle starts on the Mac that built it and crashes on every other one.

## Native controls and empty profiles

Every walkthrough leg requires native part IDs. The range steps, the second subscription key and Alerts use pointer
clicks on the native control; the page keys, All and Close use AXPress; the dogfood knob uses a scroll detent. The
English synthetic leg checks the full control list in accessibility order, with roles, labels, enabled states and the
help text of disabled controls. The displayed LCD page is also checked.

The synthetic job then walks `steps-empty.json` twice using the same relocated app and helper with new disposable
profiles. The readers-off profile explicitly denies all detected scopes and requires consent for any default reader.
The process-wide `MODELPLAN_READERS=off` override would prevent granting a reader while the Deck is open.
The no-subscription profile allows the empty local history scope and has no quota provider or saved reading.
Each walk holds the empty Deck open through the recovery
alert grace period, checks the actual ink in each static key legend, uses All to dismiss Alerts, changes through all four
pages, then closes and reopens the Deck. With the reopened Deck on screen, the bundled CLI grants Codex runtime
permission and the harness publishes the invented quota through the normal observed cache file with the new consent
stamp. The Deck must show the Codex reading while retaining the same WindowServer window ID. The profile homes and
consent stores are disposable. Each subfolder in the synthetic artifact holds its own summary and captures.

The extra step has a six-minute cap for both profiles and does no build, package download, long publication probe,
or restart pass. Hosted displays have 1x resolution. Real VoiceOver, Retina, haptics and sound require a Mac session.
