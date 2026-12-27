# Mac checks before merge (#3603)

Evidence for 2026-12-27. The coordinator's next check is 2026-12-28 at 12:00 UTC.
The proposal below awaits architect review. The incident links give the diagnosis;
the job links give the runner labels and timestamps. Times are elapsed minutes
and seconds from the Actions jobs API, excluding queue time. A step time is the
time for the entire step, including any build it performs. Individual test
times remain unmeasured. Swift filenames in the table are under
`desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/`
except for the placement files under `desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/`.

## Eight red trains, December 22–26

| Incident and job | First failing step or interruption | Change and evidence | Could a before-merge check have caught it? |
| --- | --- | --- | --- |
| [#2615](https://github.com/modelplan/modelplan/issues/2615) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/50982589848/job/157476982769) | `hosted-desktop / app-smoke` cancelled. GitHub reported failure to acquire a hosted runner. | No product file implicated. The job has no step records. | No. Hosted `macos-latest`, 15:12 elapsed, zero execution time evidenced. A second request would also need capacity. |
| [#2884](https://github.com/modelplan/modelplan/issues/2884) · [attempt 1](https://github.com/modelplan/modelplan/actions/runs/51320219830/job/158541597893) · [retry](https://github.com/modelplan/modelplan/actions/runs/51320219830/job/158597214745) | `native`, App integration tests, GUI leg. Retry failed at Set up runner. | [#2642](https://github.com/modelplan/modelplan/pull/2642) changed `TEEntryRouter.swift` and `EngineDockMenuApplication.swift`. The second press no longer opens the Deck twice. [#2881](https://github.com/modelplan/modelplan/issues/2881) identifies the stale assertion in `IgnitionHoldEntryTests`. | Yes, the GUI class on a hosted Mac. The [PR headless job](https://github.com/modelplan/modelplan/actions/runs/51291275003/job/158443277688) covered a different partition. Owner GUI Mac, 15:42 for the GUI step, 27:10 total. Retry setup took 0:01. |
| [#3060](https://github.com/modelplan/modelplan/issues/3060) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/51558179881/job/159413080621) | `native`, Verification Drive and Evidence pure checks. | [#2789](https://github.com/modelplan/modelplan/pull/2789) added two `fromisoformat` calls on timestamps ending in `Z` in `desktop/native/verification/tests/test_walkthrough.py`. [#3065](https://github.com/modelplan/modelplan/issues/3065) traces the Python 3.9 failure. | Yes, on Ubuntu with Python 3.9. At that merge `ci.yml` ran the skill evals but omitted this suite. The [PR headless job](https://github.com/modelplan/modelplan/actions/runs/51541269968/job/159293909674) omitted it too. Owner GUI Mac, 0:52 for the step, 2:17 total. |
| [#3186](https://github.com/modelplan/modelplan/issues/3186) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/51712674535/job/159882949620) | `native`, App integration tests, GUI leg. | [#2413](https://github.com/modelplan/modelplan/pull/2413) changed `TEManagedSubscriptions.swift` to keep move and rename on hidden connected rows. [#3187](https://github.com/modelplan/modelplan/issues/3187) identifies the old expectation in `ReaderKeyNormalEntryTests`. | Yes, the class on a hosted Mac. The [PR ran headless](https://github.com/modelplan/modelplan/actions/runs/51673114432/job/159730460348). Owner GUI Mac, 29:37 for the GUI step, 37:41 total. |
| [#3262](https://github.com/modelplan/modelplan/issues/3262) · [attempt 1](https://github.com/modelplan/modelplan/actions/runs/51766424207/job/160034066377) · [retry](https://github.com/modelplan/modelplan/actions/runs/51766424207/job/160083372094) | `perf`, Measure the cockpit (cold start, attached and detached open/close, idle CPU). The retry also lost native capacity. | [#3089](https://github.com/modelplan/modelplan/pull/3089) changed `CockpitWindowController+Layout.swift` and `CockpitDeckPlacement.swift`. Only a drag persists the position. The measurement used a key and counted zero detached cycles. [#3261](https://github.com/modelplan/modelplan/issues/3261) | Yes, the hosted `perf` dispatch with the same measurement and pass check. The owner GUI Mac took 15:20 for the step and 20:03 total. The hosted retry was cancelled after 5:17. |
| [#3326](https://github.com/modelplan/modelplan/issues/3326) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/51804167431/job/160173173592) | `hosted-mac-checks-v2`, `cockpit-spi-tests`. The train classified the composite as infrastructure. | [#1994](https://github.com/modelplan/modelplan/pull/1994) removed the reading place from the waiting Glance row in `desktop/cockpit/src/skins/te/overlays/consent.ts`. [#3329](https://github.com/modelplan/modelplan/issues/3329) identifies the stale `TEGlanceMountTests` assertion. | Yes, the official bundle and pins on hosted `macos-15`. The [PR build](https://github.com/modelplan/modelplan/actions/runs/51776188755/job/160065667592) spent 0:03 on GUI selection. The train composite took 12:01. |
| [#3491](https://github.com/modelplan/modelplan/issues/3491) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/51899368549/job/160471144191) | `native`, App integration tests, GUI leg. | [#3331](https://github.com/modelplan/modelplan/pull/3331) made every widget size request rows in `EngineDockMenuComposition.swift`. [#3483](https://github.com/modelplan/modelplan/issues/3483) and [#3504](https://github.com/modelplan/modelplan/pull/3504) trace two failures in `SurfaceRecoveryTests`, including the expectation of zero queries. | Yes, the class on hosted `macos-15`. The [PR build](https://github.com/modelplan/modelplan/actions/runs/51878697305/job/160392900506) spent 4:44 on GUI classes. The train GUI step took 13:05, 19:49 total. |
| [#3577](https://github.com/modelplan/modelplan/issues/3577) · [attempt 2](https://github.com/modelplan/modelplan/actions/runs/51938716040/job/160601964209) | `native`, Verification Drive and Evidence pure checks. | [#3539](https://github.com/modelplan/modelplan/pull/3539) changed `desktop/native/verification/tests/test_walkthrough.py` and `walkthrough/walkthrough.py`. The seed tests reached `go run` on a Mac without Go. | Yes, a no-Go run on Ubuntu. The [PR check](https://github.com/modelplan/modelplan/actions/runs/51923482701/job/160536269734) took 1:10 with Go installed. Hosted `macos-15`, 0:31 for the step, 0:57 total. |

## Smallest proposed change for review

Five incidents share two checks. Use the existing Linux job and the existing
hosted PR build. The five are a prediction from the failure mechanisms, pending
replay. The two infrastructure interruptions in #2615 and #3262 had no source
trigger. Count #2884 once for its original test failure. Count #3326 once for
the first Glance failure, before the later reader failure in #3351.

1. Follow `train.yml` to the pinned `trusted-mac.yml` and read the verification
   step's two discovery commands. In `ci.yml` keep the Go-enabled check and
   run the suites with Python 3.9 on Linux when their inputs change. Use the
   empty-PATH platform simulation in `test_needs_go.py` for the
   missing-Go case. Require the Mac simulation to succeed and the Linux case
   to fail for the expected reason. Preserve the existing Linux proof with Go.
   This covers #3060 and #3577. The latter already has a regression test in
   #3587. A test which changes its dependencies must exercise both environments.
2. For the app-integration GUI step, use the train's partition and the PR
   build's `gui_test_selection.py types` selection. Follow changed declarations
   through the app entry points to the tests that use them, including inferred
   types and changed test helpers. Prioritize those users within the existing
   five-minute budget. #2642 reaches `IgnitionHoldEntryTests` through
   `EngineRowsEntry.make` and the application's entry coordinator. #2413 has
   a direct reference to `TEManagedSubscriptions`. #3331 reaches
   `SurfaceRecoveryTests` through `app.composition.teSurfaces` and the
   changed `TEEngineSurfacesTests.page` helper. The current selector removes
   test classes from its set of referenced names. A successful build alone
   gives no evidence that a particular class ran.

Replay the five historical diffs against their comparison bases before
adoption. Require a failing test on the affected revision and a pass on the
repair, with the actual selection, elapsed time and any omissions recorded.
In particular, #3331 nearly exhausted the GUI budget. A timed-out class needs
an explicit reason and a decision about coverage before claiming that case.

## Cost and capacity

Use one build per merged change as a planning assumption. Count first-parent
merges at `ea9c0e92c` with `git log --first-parent --format=%cs`,
`--since=2026-12-22T00:00:00Z` and `--until=2026-12-26T23:59:59Z`.
Count a merge touching several paths once. For the web sample, pass the
complete first-parent diff's filenames to `needsMac` without a PR body.
This counts changes, so multiple pushes, drafts and retries can change the
actual cost. The paths here define the sample for estimating cost.

| Sample | Dec 22 | Dec 23 | Dec 24 | Dec 25 | Dec 26 | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Sources` or `Tests` under `desktop/native/ModelPlanAppIntegration` or `desktop/native/ModelPlanCockpitWeb` | 5 | 21 | 26 | 38 | 25 | 115 |
| `desktop/cockpit/src` with no Mac required by `needsMac({ paths })` on the merge diff at `ea9c0e92c` | 1 | 20 | 6 | 4 | 10 | 41 |
| `CockpitDeckPlacement.swift` or `CockpitWindowController+Layout.swift` in `ModelPlanCockpitWeb/Sources` | 0 | 0 | 2 | 3 | 3 | 8 |

The Linux work costs **zero Mac minutes**. Reusing `mac / build` adds no
runner slot. For the native sample, the existing five-minute GUI allowance
gives **at most 115 additional Mac minutes per day** under the sample
assumption (115 × 5 ÷ 5). This charges the entire allowance to the change.
Time already used by the existing selector reduces the increment. At one
extra minute per build the estimate is 23 minutes a day. Keep the four PR
lanes in [Mac CI](mac-ci.md) and the five hosted Mac limit.

Two further cases need an explicit review decision.

- **Desktop.** The train's `cockpit-spi-tests` action at #1994 ran the
  Glance test against the official bundle. Follow the bundle inputs to its
  consumers, including the test now in the GUI partition. Reuse the existing
  build when it runs. For web-only changes, a new build at the #1994 job's
  14:46 would cost about **121 Mac minutes per day** (41 × 14:46 ÷ 5).
  This is a source-only estimate before capture declarations or other
  reasons for an existing build. A web-only trigger needs review against
  the #3032 routing decision.
- **Performance.** Follow the hosted train measurement's filter and inputs
  through the Deck placement and the test harness. The two placement files
  alone give **32 Mac minutes per day** at the #3262 job's 20:03
  (8 × 20:03 ÷ 5). This sample excludes other inputs. A separate hosted
  measurement would need the same capacity limit and proof of a completed
  measurement. The existing manual dispatch is report-only.

## Acceptance after review

Start the policy test at `train.yml`. Resolve local workflow and action calls
and the exact pinned reusable workflow. Evaluate the Mac job and step
conditions for both hosted and owner routes, including matrix and fallback
legs. Match the commands, filters, build inputs and runner requirements to
the checks that can run before merge. Require a named reason for each gap.
Fail on an unresolved call, an unclassified step or an obsolete exception.
Test an added step, a changed filter and a removed check. Keep the proof
independent of the change under review. A PR must not grant itself an
exception or gain access to an owner runner.

Record the activation SHA and UTC time. Seven days later, use the daily train
outcomes and incident records to count red trains, with retries counted once
and infrastructure failures identified. Report the count and total completed
trains for that window alongside the eight incidents over the preceding five
days. The seven-day result is pending activation.
