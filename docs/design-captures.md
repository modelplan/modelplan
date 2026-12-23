# Design captures

The `design-captures` workflow renders the production windows of a ready native PR on hosted macOS and uploads the
images as the artifact `design-captures-pr-<pr>-<full head sha>` (14 days). It is report-only: it is not a required
check and stays in the merge gate's ignored-workflow list.

## Choosing scenarios

Add one line to the PR body:

```
Design-captures: <id>[, <id>...]
```

Ids are case-insensitive and are registered in
[`desktop/native/tools/ci/design-capture-registry.json`](../desktop/native/tools/ci/design-capture-registry.json).
Without the line the default scenario (`settings-general`) runs. An unknown id fails the job and the message lists the
registered ids. An empty line fails too.

| id | runs | verifier |
| --- | --- | --- |
| `settings-general` | `G1SettingsJourneys/testHostedDesignCaptureSettingsGeneral` from the PR itself | none |
| `2417-settings-alerts` | `G1SettingsJourneys/testHostedDesignCapture2417` (TE Settings About/Diagnostics, Alerts and menu-bar item; silver and black, en and zh-CN) | `design-capture-pilot/verify.py` |
| `2487-te-where`, `2487-te-usage`, `2487-te-settings`, `2487-te-alerts` | `G1SettingsJourneys/testHostedDesignCapture2487*` (TE edge cases; silver and black, en and zh-CN, 1x) | `design-capture-pilot/verify2487.py` |
| `2487-te-deck` | the TE Deck with data: Quota overview and single, Usage, Where, Models and the keyboard help | same |
| `2487-te-deck-waiting` | the TE Deck Usage, Where and Models pages while Codex waits for consent. Only for a PR that contains #2416, which makes the keys of the app's Deck open the disclosure | same |
| `2404-te-settings-pages` | the PR's own `TEGeneralSectionTests/testCaptureGeneralWhenRequested`: General in zh-CN and English with its control states, and Appearance, Quota Bar, Models and Data & Privacy in zh-CN; silver and black. Only for a PR that contains #2404 | none |
| `2404-te-window-frames` | the PR's own `TEWindowFrameTests/testD831CaptureFourWindowFramesWhenRequested` (TE shell package): the window frame in silver and black under light and dark system appearance, and the pressed, keyboard-focus and disabled states. `frontmost.png` is added when the runner lets the window become key | none |

The `2487-*` scenarios read `desktop/tests/cockpit/te-edge-fixture.mjs` from the PR, so merge a main that contains it
before you declare one.

The `2404-*` scenarios run capture tests that live in the PR. The workflow sets only `MODELPLAN_DESIGN_CAPTURE_OUT`, so
`design-capture-pilot/DesignCapture2404.swift` starts each test in its own process with the variable that test reads,
and builds the TE shell package for the second one.

## When a run fails

The failed job carries one error annotation, `Design capture <id>: <reason>`: the first compile or test error, the
verifier's last line, or the missing output. Scenarios after the failed one do not run; the images of those that passed
before it are uploaded as `design-captures-partial-pr-<pr>-<sha>`, which is not a complete capture. A job that never got a hosted
runner has no such line; GitHub's own annotation says so, and a re-run is enough.

A compile error in a harness file means `main`'s harness and the PR's code disagree: fix the harness on `main`, or
merge `main` into the PR.

`lamps not settled after 10.0 s` comes from a `2487-*` or `2525-*` Deck scenario. Before each image the harness compares the
lamps of the page, of the native frame and of the hull on screen, and it saves no image while they differ. The message
names each lamp that differs, the hull's draw count, and whether one more redraw request brought the hull up to date. If
it did, the app lost or did not present its last hull drawing: that is a fault to fix in the app, not a reason to re-run.

## Trust boundary

- The declaration is read from the pull request through the API when the job runs, not from the PR's checkout. A new
  body takes effect on the next run (use `workflow_dispatch` with `pr` and `sha` to re-run after editing it).
- The registry, the parser (`scripts/design-captures-plan.mjs`), the extra harness `.swift` files and the verifier are
  taken from the `main` checkout. PR content never supplies them or any shell text; only validated registry ids reach
  the job.
- The subject is the verified full head SHA of the PR (the job fails if it is no longer the head). Each scenario writes
  to `design-captures/<id>/` in the artifact.

## Adding a scenario

Add an entry to the registry in its own PR: `filter` (`Class/testName`), `harnessFiles` (`.swift` files under the
integration tests or `desktop/native/tools/ci/`, copied from `main` into the subject's test target), `swiftFlags`
(`-DNAME`), `npmBuild`, `outputs` (files that must be non-empty) and `verifier` (`null` or a `.py` under
`desktop/native/tools/ci/`). `node --test scripts/tests/design-captures-plan.test.mjs` checks the shape.
