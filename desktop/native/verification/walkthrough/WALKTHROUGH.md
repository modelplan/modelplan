<!-- SPDX-License-Identifier: MIT -->
# Hosted test build walkthrough

A low-cost look at a packaged owner test app. It launches the real app on a disposable hosted Mac,
walks a fixed script with real pointer input, and writes screenshots and a manifest that a person or a
vision model can compare with the prototype. It uses no model and no accounts. It is an early look, not
acceptance: real readers, real tools and device checks stay with the booked runs in [SKILL.md](../SKILL.md).

## Run it

A scheduled run (daily, main's head) needs nothing: it walks the commit it was triggered at. For any other commit, dispatch:

```sh
gh workflow run test-build-walkthrough.yml -R modelplan/modelplan -f ref=<branch or commit>
```

One job builds the CLI and packages the resolved commit with `--owner-test-parts`. Only the
checked closed app and separate cockpit page travel in the parts zip. Each leg checks the
digest, permissions and signature, assembles and signs its own app locally, then verifies
the signature and the bundled helper's version, source and hashes before launch.
If the parts have expired, a failed leg rerun rebuilds them locally from the same commit.
The synthetic artifact is `walkthrough-<sha>`. The four finish and language artifacts below are the
packaged macOS capture input for batch D766 comparisons. Artifacts are kept seven days and upload even when
an assertion fails. To test a change to the walkthrough itself, also specify `--ref <walkthrough-branch>`.

## Walking the official TE Deck

The official app mounts the native TE Deck on a Mac that can draw it. Open it
through the usual Deck entry and target its physical controls by accessibility
part ID. For page changes, verify the LCD shows the requested page as well as
checking the control itself. A result from the full web shell does not establish
native input or accessibility coverage. When the app falls back, its log records
`native-deck unavailable reason=… shell=web`.

The existing `steps.json` targets the older web controls. The packaged TE
walkthrough and its native control steps are tracked in the linked changes.
[Packaged TE walkthrough](https://github.com/modelplan/modelplan/pull/1841)
[Native control steps](https://github.com/modelplan/modelplan/pull/1877)

## Why a separate hosted workflow

`trusted-mac.yml` is pinned and its runner group change needs the owner. A `macos-15` hosted runner is free
here and has what the walkthrough needs: a logged-in window server, Accessibility and screen capture already
granted to the job's shell, and a paravirtual Metal device. It needs no booking, guardian or release, because
nothing else shares the machine and it is discarded afterwards. For the same reason `walkthrough.py` refuses
to run unless `RUNNER_ENVIRONMENT` is `github-hosted`: it posts real input.

The tool switches to the largest listed display mode before opening the TE Deck. Hosted modes are 1x only, so pictures are not Retina; compare layout, colour and state, not fine edges.
Do not click the wallpaper in a step: macOS then sweeps every window aside, the widget too.

## Synthetic readers

The hosted legs load profiles from `desktop/tests/shared/used-profiles/walkthrough/`. The Go writer creates the files the bundled CLI already
reads, in a fresh `HOME` (`CFFIXED_USER_HOME` too):

- `.config/modelplan/local.json`: declared plans, as the Dock real-server journeys write it.
- `Library/Caches/modelplan/observed/codex-account.json`: a Codex reading, bound to a real `consent grant`
  of `codex.runtime_usage` in that profile, as `DockQuotaWindowsRealServerTests` writes it.

`synthetic.json` holds the invented values. No credential exists in the profile, so no reader can reach a provider,
and the runner's Keychain is empty. Never put real readings here.

The Codex account is the only verified one in `synthetic.json`, and only a verified account can give an unread reminder.
Its model limit at 20 % is the unread reminder that `j-alert-open` waits for; its weekly 41 % is listed as read and stays
the figure on the tile. `test_the_walked_homes_agree_with_the_reminder_limit` in `tests/test_walkthrough.py` asks the
engine of the checkout for both, so a changed limit or changed data fails before landing.

Before the walk the tool runs `modelplan sync`, because the app's normal entry does not fetch public data by
itself (see `publication-fresh-profile` below). That is the only network use, and it is public data.

## Files

| File | Purpose |
|---|---|
| `steps.json` | The fixed script: per step the actions, what to expect, what to compare with, and scripted checks |
| `synthetic.json` | Invented readings (synthetic leg) |
| `dogfood.json` | Realistic invented readings, the step subset and the zh-Hans target names (dogfood legs) |
| `keychain.json` | The synthetic readings beside one reader that needs Keychain access (keychain leg) |
| `dogfood_seed.py` | Builds sessions and reset news; tested in `tests/test_walkthrough.py` |
| `walkthrough.py` | Runner, checks, manifest. Pure parts are tested in `tests/test_walkthrough.py` |
| `walkthrough_input.swift` | Reads windows and accessibility for one PID, posts mouse and keys, measures a picture |

## Feature journeys

At `widget-rest` the walk checks the figure on each tile reporting a quota percentage.
It crops the readout from the window PNG using the tile's accessibility frame and records
the area of bright strokes above the plate in `measures.figureStrokeArea`.
The warning badge's columns are left out, and the strokes left must reach further than the unit alone.

The Widget walk checks hover cards against their tiles’ accessibility frames, carries and snaps the widget by its
painted body, and measures S/M/L tiles at 48/56/64 points. It captures the collapsed edge sliver separately, then
hovers it to recover the previous placement. After the Deck closes, a click on the real menu-bar item opens Glance
and the walk checks its localized Alerts label and that the window has the size in `TEGlanceGeometry.swift`, read from the
walkthrough's own checkout; the Swift tests of that file hold the approved numbers. The Widget top key opens
the Deck for the guide, subscription selection, Today/7 days/30 days, Usage, Where, Models and Alerts. The walk drags the
Deck away from the menu bar and back to its original frame and checks Command-A against both accessibility
selection and the previous Deck crop. The dogfood profiles also scroll the effort knob to an actual preview. Command-comma opens Settings. Select Subscriptions and press Add to capture the available tools in Settings. Press Add again to collapse the list, then Command-W to close Settings.

The synthetic leg ends with `cockpit-widget-raise` (#2097). It drags the Deck off the menu bar, starts a second
application (`walkthrough_input cover`) and clicks its window, which lies over part of the Deck. The step first requires that
application to be frontmost with its window ahead of the Deck; if the runner cannot reach that state the step fails and
says so. It then clicks the widget's top key and requires ModelPlan to be the frontmost application, the same Deck
window to be ahead of the other one, and the Deck to be the app's focused window. `raise-from-widget-before.png` and
`raise-from-widget-after.png` show both states. Other Spaces and full-screen applications are not covered.

## Output

`manifest.json` records `sourceSHA`, `cliOrigin`, `cliVersion`, `cliSourceCommit` or `cliReleaseTag`, `finish`, `language`, and `host` (display, permissions and GPU).

The Usage journey records just the Deck's Usage key. The stills are `usage-rest.png`, `usage-held.png` and `usage-released.png`.
Open `usage-press.png` in a browser to see the animated PNG at one eighth speed. The manifest records the capture times for
twenty further quick clicks. Compare the same finish, language and display mode on the base and draft builds.
Stream timestamps show the captured frames. Use the Metal presentation times to check for dropped drawables.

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

The card name must match the hovered tile. A tile of the medium widget says the engine's whole sentence and has no value
of its own (#3138), so the card must carry the name that sentence begins with. The hover observation supplies the card's saved tree, capture frame and checks.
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
with the approved designs. Each run packages once and walks the following profiles:

| Leg | Finish | Language | Artifact |
|---|---|---|---|
| `synthetic` | Default | en | `walkthrough-<sha>` |
| `dogfood-zh` | Silver | zh-Hans | `walkthrough-dogfood-zh-<sha>` |
| `dogfood-en` | Silver | en | `walkthrough-dogfood-en-<sha>` |
| `dogfood-zh-black` | Black | zh-Hans | `walkthrough-dogfood-zh-black-<sha>` |
| `dogfood-en-black` | Black | en | `walkthrough-dogfood-en-black-<sha>` |
| `keychain` | Default | en | `walkthrough-keychain-<sha>` |

The synthetic leg uses `synthetic.json`. The four dogfood legs use the `walk.only` steps in `dogfood.json` and save the
finish and language through the packaged app's settings file. Each leg decides the run's verdict and uploads
its evidence even on failure. The `notch-geometry` job is described below.

`dogfood.json` holds, all invented and written through the files the bundled CLI reads:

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
  Deck, the runner watches for a counted session of every seeded live model at medium effort, each with the completion
  time of its rewritten turn. The knob step takes the first of those models that the run's own publication
  (`modelplan publication --json --offline`) lists with that effort, presses its key, requires the display beside the knob
  to show the published name with that effort, and sends a scroll event across the Deck's detent threshold.
  It requires that model's localized Preview label and a changed Deck capture. The step names no model: the live
  publication decides which models have effort levels, and the Deck selects the running one by itself (#2495).
  Last, `d-freshen` renews the observation times of the seeded Codex reading (nothing else in it), because the runner has
  no `codex` command and the engine's own read, due five minutes after them, fails and ends its unread reminders (#4347).
- A 30-day Codex history over four models and four project paths, imported before launch with
  `modelplan history --import --first-run --offline` (the first-run import path). The manifest checks that the CLI
  imported Codex turns.
- Reset news: an announced reset credit (AIHot link) and a confirmed one, added to the synced public data after
  `modelplan sync` (`add_reset_events`: the client object, manifest and state are re-addressed exactly as the CLI
  verifies them; in a schemaVersion 2 client the news goes inside the record table, since any other key there makes the
  CLI reject the whole publication and every model reads Unlisted, #2753; when the manifest's identity cannot be reproduced nothing is changed and the check
  `dogfood-reset-events` says why).
- `walk.brightDesktop` sets the light desktop picture before the first step, so every shot shows seams and halos as
  the owner sees them. `walk.skipFreshProfile` skips the 120-second fresh-profile probe (the synthetic leg keeps it).

The zh-Hans leg launches with `-AppleLanguages (zh-Hans)`. `walk.targets` supplies localized AX labels for the TE
Deck, Settings and tour. The dogfood fixture has two readable tiles. All four dogfood legs capture their hover cards.
The synthetic leg also captures a third tile and the exhausted tile. The 13-inch display checks use 1600x900 or
1280x960 when the exact dimensions are unavailable.

### Keychain leg (#2587)

`keychain.json` is `synthetic.json` plus a Claude Code settings file with no credential file, so on macOS Claude Code's
sign-in can only be in the Keychain. Its first-run row waits for its own consent (`keychain-waits`) and the walk allows
nothing there, so nothing reads the Keychain. `walk.readable` lists the readings of the readable
subscriptions. The `readable-tiles` check (after the walk) and `restart-readings` (after quit and relaunch) require a
widget tile for each, so the unreadable reader may not hide them. A tile without a value says its percentage in its
label, and an empty window as "used up".

Every leg decides the result of the run: one red leg makes it red, and the others still walk and report (`fail-fast:
false`). Before #3362 only the synthetic leg decided, so an older run that reads `success` can hold red dogfood or
keychain jobs.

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
recorded trees: Usage on the start of its range heading ("7 days …", never a figure) and no session count in it, Where on a
session count in its heading or its "No projects recorded" line, Models on its "Compare only,
nothing changes" line or, with no scored model, on a table whose body holds no rows and no text (`anyOf` + `emptyBody`), and
Models also needs the other bodies' headings absent. Quota's body under the right key and title fails each of them. The
upper screen is an accessibility table, so its column titles are not in the tree and cannot be witnesses.
`nonblank` with `orText` lets an empty state count as drawn when its own text is in the tree and has ink of its own
(recorded: 30 colours, 0.98 dominant for the table on the black desktop, 18 colours for the "No projects recorded" line);
a really empty render still fails. `tests/fixtures/walk1841` holds the recorded trees (synthetic data) the tests replay.
The recorded Usage and Where trees predate the #2501 layout and are kept as recorded; the test of the new conclusion lines
puts a hand-written heading into the synthetic ones, because a tree of the new pages takes a Mac to record.

## Beta.5 acceptance data

Use `--seed desktop/native/verification/walkthrough/seed-acceptance.json` with
`--acceptance-case CASE` and the applicable `--steps` when running an acceptance
profile. The browser adapter imports the same seed. The reference clock is
fixed in the browser and relative to launch in the package. The package
adapter writes Codex readings and rollouts, local declarations, and the
synthetic reset announcement and saved visibility. Its declared plans exercise account count and
ordering. The Where case writes four Codex rollouts for one Workshop project
from the shared 20K-token ledger. The browser case distributes those same
observations across four providers. Provider-specific failures and pay-as-you-go,
live refresh, the forecast with an unknown reset, and multi-provider history
still require native seeding and evidence before this profile can certify the
answer sheet.
