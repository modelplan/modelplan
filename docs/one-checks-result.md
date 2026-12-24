# One required result for all checks (#3034)

**Draft. Nothing here is live.** No ruleset, required check, job name, trigger or existing workflow file has changed. By the
decision of 2026-12-24 on the issue, it is built the native way: one workflow calls the present ones and its last job reads
`needs`. It goes live after #3036, not before. Order: lanes and native auto-merge (#2565), then the review result (#3036), then
this. State of the repository described here: main at `d64600881`.

## What exists now

| File | What it does |
|---|---|
| `.github/workflows/checks.yml` | The one workflow. One scope job, a call of `ci.yml` and of the 20 family workflows, and the last job `checks result`. Its only trigger is `workflow_call`, and nothing calls it |
| `scripts/ci-ok/needs-verdict.mjs` | The verdict of the last job, from `needs` alone: **0 API requests** |
| `scripts/ci-ok/queue-scope.mjs` | Today's scope script of merge groups. New: it can also decide a pull request, only when asked with `PR_HEAD`; no live workflow asks |
| `scripts/tests/queue-scope.test.mjs` | Replays the real workflow files as one run, for a pull request and a merge group, and holds the negative tests |
| `scripts/ci-ok/checks.mjs`, `checks-compare.mjs` | Proof only: an independent verdict over finished runs, for the replay. No workflow runs them |

The earlier `checks-draft.yml`, which read other runs over the API, is gone.

| Finding | The one result |
|---|---|
| A called workflow is missing, failed or was cancelled | red |
| A job behind a required result failed, was cancelled, is missing, or was skipped although it had to run | red, with the job's name |
| A job ran although the scope said it was not needed | red, scope and job conditions disagree |
| The scope job failed, looked at another commit, or left a decision unreadable | red |
| A Mac family has a red leg in a merge group | red (see point 3 below) |
| The pull request is a draft | reported as `checks result (draft)`, so the required name stays open |

A stale commit cannot be judged: `needs` only holds jobs of the same run, and the scope job stops when the checkout is not the
event's own commit. Main's copy of the verdict judges the change, not the change's own copy.

## What the switch changes

All in one change. Existing workflow files edited for this draft: **none**.

**Names**

| Today | After the switch |
|---|---|
| 13 required results (`scripts/ci-ok/results.json`) | one, `checks result`, bound to the GitHub Actions app |
| Pull request jobs `cli`, `engine`, `webkit-shard / 1` and so on | `ci / cli`, `u14-harness / engine`, `u11-cockpit / webkit-shard / 1`, as merge groups show the families today |
| Workflow names `ci`, `desktop`, `repo checks` and the others on pull requests | one run named `checks`; the old names stay for main pushes and manual starts |

The name is not `checks` alone: `ci.yml` and `repo-checks.yml` have a job of that name, and every head tested before the switch
already carries a green check called `checks` that would satisfy the rule.

**Inputs.** No workflow gets a new input. On pull requests the families now receive the same `queue_run` (and `queue_visual`,
`queue_rocket_frozen_base`) as in merge groups, so their own scope and result jobs skip. `desktop.yml` is the exception: its Mac
jobs on pull requests hang on its own scope job, so it keeps deciding there, and both decisions must agree. New output:
`native-smoke` in `desktop.yml` (point 3).

**Concurrency groups.** New: `checks-pr-<number>`, cancelled by a newer head; `checks-<run id>` for merge groups. The groups of
the called workflows stay, because GitHub applies them to called workflows as well. Two consequences:

- While a family still has its own `pull_request` trigger, its run and the called one share a group and cancel each other. Old
  and new cannot run side by side on pull requests. In merge groups the group is the run id, so there they could, at twice the cost.
- A newer head now also cancels the older head's repo-checks, which today run to the end.

**Permissions.** The top level is `contents: read`. Each call grants what `ci.yml` grants it today, including `issues: write`
for `desktop.yml` (only its nightly alert uses it, but GitHub checks the grant before a run starts). New on pull requests: that
grant is now part of a pull request run; a pull request from a fork still gets a read-only token. The call of `ci.yml` also
grants `checks: read` and `issues: write`, but only until its family calls are gone.

**Files edited at the switch**

| File | Edit |
|---|---|
| `checks.yml` | add the triggers `pull_request` (opened, synchronize, reopened, ready_for_review) and `merge_group` |
| `ci.yml` | remove both triggers, `shared-queue-scope`, the 20 family calls and the 12 `<family>-result` jobs; drop the scope condition from cli, codex and checks. The tests replay `ci.yml` with exactly this edit |
| the 12 family workflows with a required result | remove `pull_request`; remove the `result` job, and the `queue-scope` job where nothing else reads it (not in `desktop.yml`) |
| `desktop.yml` | add the output `native-smoke` |
| `needs-verdict.mjs` | judge `native-smoke` |
| `draft-proof.mjs`, the reuse step in `repo-checks.yml` | both look for earlier runs of their own workflow. Until they look for `checks.yml`, they find none and run everything again: safe, but slower |
| `codex-review.yml`, `pr-review.yml`, `pr-review-sol.yml`, `design-capture-readiness.yml`, `rerun-once.yml`, and the scripts in `scripts/pr-review/` that read runs of `ci.yml` | they wait for the old workflow names on pull requests |
| `data-sync.yml` | starts `ci.yml` and `repo-checks.yml` by hand for its own pull request; it needs a start of `checks.yml` |
| `queue-mac.mjs`, `rules.mjs`, `hosted-retry.mjs`, `unfinished.mjs`, `scripts/auto-merge/` | they know the old names; what #3036 has not removed by then has to change here |

**Files deleted at the switch:** `scripts/ci-ok/results.json`, `scripts/ci-ok/checks.mjs`, `scripts/ci-ok/checks-compare.mjs` and
their tests in `scripts/tests/ci-ok.test.mjs`. `final.mjs` stays, the new verdict uses it. No workflow file is deleted: main
pushes, the train and manual starts still use them.

## Must be settled before the switch

1. **Metadata events.** `repo-checks.yml` also runs when a title, body or label changes (rows 18 and 63 to 66). A run of only
   those checks must not replace a red `checks result` on the same head, and `needs` cannot see the earlier run. Recommended:
   these five rows move into the review result of #3036, which reads head, body and labels again before it publishes. Until then
   `repo-checks result` has to stay required beside the one result.
2. **How long reviews wait.** Reviews start when `ci` is green. In one run they would wait for all families. Either they
   read the `ci / ci result` job, or the caller takes the path `ci.yml` and today's three jobs move to a new file. The second
   leaves every reader of `ci.yml` as it is, but still makes them wait for the whole run.
3. **Native smoke and Mac legs.** Today `modelplan-gates` judges them and waits for a retry when no hosted Mac was free. #3036
   removes that gate. The one result is red when the smoke fails or is cancelled, so a group without a free Mac drops out of the
   queue. A smoke that was wrongly skipped is seen only with the new `desktop.yml` output. #3032 edits that file now, so the
   output is left for the switch.
4. **Some families are not in the train.** `train.yml` does not call official-visuals, transport-fuzz, u11-cockpit,
   u11a-aggregate or u14-harness, and it runs only the macOS side of u4b-engine-client and u6-engine-store-core. This change keeps
   the whole coverage of the merge group. Before any of them leaves the group later, it must be added to `train.yml` and
   `scripts/train/policy.json`, or its assertions are lost.
5. **The replay contradicts "eight families failed 0 times".** u14-engine-drive, u14-harness and u10-candidate did fail in merge
   groups that week (see the replay). This too only matters when families leave the merge group.

## Every assertion of today

111 assertions in the thirteen required families. Left out are steps that only prepare or clean up (checkout, tool set-up,
installs, scratch folders, uploads, scope and reuse bookkeeping, the refusal of the GUI Mac), and the result jobs themselves.

- **always**: on every ready PR head or every merge group. A ready PR may reuse the ci jobs of its own passing draft run, and
  repo-checks runs its full set once per head and base (#2740).
- **scope**: when a path of the family's list changed. A merge group that touches workflows, `ci-ok`, `ci-pool` or
  `merge-gates` runs all families.
- **visual scope**: when the change can alter rendered cockpit pages.
- **Main push**: "yes" on each push, "scope" on pushes that match the workflow's paths.
- **Candidate, train proof**: `release.yml` and `macos-release.yml` do not run the step again. They refuse a commit without a
  full train proof (`train.mjs verify`), so what is missing in the train is also missing for the candidate.

| # | Workflow / job | Assertion | PR head | Merge group | Main push | Train | Candidate |
|---|---|---|---|---|---|---|---|
| 1 | ci / cli | Reader route contracts | always | always | yes | yes | train proof |
| 2 | ci / cli | CLI tests | always | always | yes | yes | train proof |
| 3 | ci / cli | Reader reason codes and writer canaries (uncached) | always | always | yes | yes | train proof |
| 4 | ci / cli | Reader journey with the fixture-enabled binary (uncached) | always | always | yes | yes | train proof |
| 5 | ci / cli | Release source rejects private Apple SPI | always | always | yes | yes | train proof |
| 6 | ci / cli | Real-binary app contract schemas and fixture drift (uncached) | always | always | yes | yes | train proof |
| 7 | ci / codex | Codex plugin on Node 22 | always | always | yes | yes | train proof |
| 8 | ci / codex | The Node 22 bundle and its notices are committed as built | always | always | yes | yes | train proof |
| 9 | ci / codex | Codex plugin on Node 24 | always | always | yes | yes | train proof |
| 10 | ci / codex | The Node 24 bundle and its notices are committed as built | always | always | yes | yes | train proof |
| 11 | ci / checks | claude-code: plugin tests | always | always | yes | yes | train proof |
| 12 | ci / checks | claude-code: native and cockpit strings follow the label rules; the Swift handshake matches the server capabilities | always | always | yes | yes | train proof |
| 13 | ci / checks | claude-code: the plugins pin a published CLI release, checksums matching | always | always | yes | yes | train proof |
| 14 | ci / checks | claude-code: the CLI pins a published CodexBar release, checksums matching | always | always | yes | yes | train proof |
| 15 | ci / checks | data: data/ is an exact mirror of the open data | always | always | yes | yes | train proof |
| 16 | ci / checks | skill: package is current | always | always | yes | yes | train proof |
| 17 | ci / checks | skill: evals | always | always | yes | yes | train proof |
| 18 | repo-checks / checks | Verify PR stack and undeclared dependencies | always | no | no | no | no |
| 19 | repo-checks / checks | source-policy: check-source-policy | always | always | yes | yes | train proof |
| 20 | repo-checks / checks | Provider literal inventory and shrink-only baseline | always | always | yes | yes | train proof |
| 21 | repo-checks / checks | source-policy: i18n pairs (D18) | always | always | yes | yes | train proof |
| 22 | repo-checks / checks | source-policy: train and release workflow syntax (actionlint) | always | always | yes | yes | train proof |
| 23 | repo-checks / checks | source-policy: once per head and base (#2740) | always | always | yes | yes | train proof |
| 24 | repo-checks / checks | source-policy: workflow policy tests | always | always | yes | yes | train proof |
| 25 | repo-checks / checks | source-policy: auto-merge on approval tests (WP5) | always | always | yes | yes | train proof |
| 26 | repo-checks / checks | source-policy: mac-compile plan tests | always | always | yes | yes | train proof |
| 27 | repo-checks / checks | source-policy: mac-compile runner tests | always | always | yes | yes | train proof |
| 28 | repo-checks / checks | source-policy: mac-compile sweep tests | always | always | yes | yes | train proof |
| 29 | repo-checks / checks | source-policy: mac-compile hosted overflow tests | always | always | yes | yes | train proof |
| 30 | repo-checks / checks | source-policy: rerun-once tests | always | always | yes | yes | train proof |
| 31 | repo-checks / checks | source-policy: hosted retry tests | always | always | yes | yes | train proof |
| 32 | repo-checks / checks | source-policy: native-headless build seed tests | always | always | yes | yes | train proof |
| 33 | repo-checks / checks | source-policy: changelog tests and fragment check | always | always | yes | yes | train proof |
| 34 | repo-checks / checks | source-policy: plugin version tests | always | always | yes | yes | train proof |
| 35 | repo-checks / checks | source-policy: CLI pin command tests | always | always | yes | yes | train proof |
| 36 | repo-checks / checks | source-policy: mac-scope tests | always | always | yes | yes | train proof |
| 37 | repo-checks / checks | source-policy: merge-gates tests | always | always | yes | yes | train proof |
| 38 | repo-checks / checks | source-policy: native stack gate tests | always | always | yes | yes | train proof |
| 39 | repo-checks / checks | source-policy: route selector pins (D507 amendment) | always | always | yes | yes | train proof |
| 40 | repo-checks / checks | source-policy: PR-body checker parity with the gate | always | always | yes | yes | train proof |
| 41 | repo-checks / checks | source-policy: merge-gates hosted-leg tests (D314) | always | always | yes | yes | train proof |
| 42 | repo-checks / checks | final.mjs verdict tests | always | always | yes | yes | train proof |
| 43 | repo-checks / checks | source-policy: native CI result producers | always | always | yes | yes | train proof |
| 44 | repo-checks / checks | source-policy: Linux-only merge queue switch (D587 WP1) | always | always | yes | yes | train proof |
| 45 | repo-checks / checks | source-policy: one shared scope job per merge group (#2312) | always | always | yes | yes | train proof |
| 46 | repo-checks / checks | source-policy: queue parity, no post-merge-only check (D508) | always | always | yes | yes | train proof |
| 47 | repo-checks / checks | source-policy: Mac CI routing table (D512) | always | always | yes | yes | train proof |
| 48 | repo-checks / checks | source-policy: Mac pool selector and runner inventory (#2430) | always | always | yes | yes | train proof |
| 49 | repo-checks / checks | source-policy: main train evidence and green ref (D587 WP2) | always | always | yes | yes | train proof |
| 50 | repo-checks / checks | source-policy: main train GUI fallback (#2507) | always | always | yes | yes | train proof |
| 51 | repo-checks / checks | source-policy: hosted macOS capacity while trains wait | always | always | yes | yes | train proof |
| 52 | repo-checks / checks | source-policy: red train attribution and revert (D587 WP3) | always | always | yes | yes | train proof |
| 53 | repo-checks / checks | source-policy: merge-gates visual check (D489) | always | always | yes | yes | train proof |
| 54 | repo-checks / checks | source-policy: GUI test map (D481) | always | always | yes | yes | train proof |
| 55 | repo-checks / checks | source-policy: workflow reviewer tests | always | always | yes | yes | train proof |
| 56 | repo-checks / checks | source-policy: Sol workflow reviewer tests | always | always | yes | yes | train proof |
| 57 | repo-checks / checks | source-policy: Claude reviewer tests | always | always | yes | yes | train proof |
| 58 | repo-checks / checks | source-policy: no sound or haptics (MOT-2.3-12) | always | always | yes | yes | train proof |
| 59 | repo-checks / checks | source-policy: adapter levels inventory (D540) | always | always | yes | yes | train proof |
| 60 | repo-checks / checks | source-policy: reader tests | always | always | yes | yes | train proof |
| 61 | repo-checks / checks | third-party notices: shipped coverage and generated notices | inputs changed | always | yes | yes | train proof |
| 62 | repo-checks / checks | third-party notices: coverage regressions and missing-entry negative controls | inputs changed | always | yes | yes | train proof |
| 63 | repo-checks / checks | CLI candidate pin: test the candidate gate | always | no | no | no | no |
| 64 | repo-checks / checks | PR-open gate lint: test lint rules | always | no | no | no | no |
| 65 | repo-checks / checks | CLI candidate pin: compare candidate or changed native pin to its release tag | always | no | no | no | no |
| 66 | repo-checks / checks | PR-open gate lint: warn on missing design IDs or unlisted staging | always | no | no | no | no |
| 67 | official-visuals / integrity | `node --test scripts/tests/visual-pack.test.mjs` | scope | scope | scope | no | no |
| 68 | official-visuals / integrity | `node scripts/check-visual-pack.mjs` | scope | scope | scope | no | no |
| 69 | official-visuals / integrity | `node --test scripts/tests/porthole-pack.test.mjs` | scope | scope | scope | no | no |
| 70 | official-visuals / integrity | `node scripts/check-porthole-pack.mjs` | scope | scope | scope | no | no |
| 71 | official-visuals / integrity | `node --test scripts/tests/font-pack.test.mjs` | scope | scope | scope | no | no |
| 72 | official-visuals / integrity | `node scripts/check-font-pack.mjs` | scope | scope | scope | no | no |
| 73 | official-visuals / integrity | `node scripts/check-source-policy.mjs` | scope | scope | scope | no | no |
| 74 | transport-fuzz / linux | Go native fuzz, thirty seconds per target | scope | scope | scope | no | no |
| 75 | transport-fuzz / linux | Linux Swift mutation and framing fuzz | scope | scope | scope | no | no |
| 76 | transport-fuzz / linux | Public source policy | scope | scope | scope | no | no |
| 77 | u11-cockpit / webkit-shard | `npm run check --prefix desktop/cockpit` | scope | scope | scope | no | no |
| 78 | u11-cockpit / webkit-shard | `npm test --prefix desktop/cockpit` | scope | scope | scope | no | no |
| 79 | u11-cockpit / webkit-shard | WebKit behaviour and callback counts (shard n of 8) | scope | scope | scope | no | no |
| 80 | u11-cockpit / webkit-shard | Verify the callback counts evidence | scope | scope | scope | no | no |
| 81 | u11-cockpit / webkit-shard | Verify walk failure evidence and replay | scope | scope | scope | no | no |
| 82 | u11-cockpit / webkit-shard | `node scripts/check-source-policy.mjs` | scope | scope | scope | no | no |
| 83 | u11-cockpit / webkit-shard | Capture rocket scenes for the owner report | scope | scope | scope | no | no |
| 84 | u11-cockpit / webkit | Every webkit shard passed | scope | scope | scope | no | no |
| 85 | u11-cockpit / visual | Render the subject | visual scope | visual scope | scope | no | no |
| 86 | u11-cockpit / visual | Diff base and subject | visual scope | visual scope | scope | no | no |
| 87 | u11-cockpit / visual | Render TE pages at the exact PR head | visual scope | no | no | no | no |
| 88 | u11a-aggregate / synthetic-samples | `python3 -m unittest discover -s scripts/tests -p test_u11a_aggregate.py -v` | scope | scope | scope | no | no |
| 89 | u14-harness / engine | Fixture tooling tests and vet | scope | scope | scope | no | no |
| 90 | u14-harness / engine | Real-binary driver regressions | scope | scope | scope | no | no |
| 91 | u14-harness / engine | U14 L1 profile with synthetic evidence | scope | scope | scope | no | no |
| 92 | u14-harness / engine | Real-binary engine scenarios and part-B bundle | scope | scope | scope | no | no |
| 93 | desktop / native-partition | `python3 -m unittest discover -s desktop/native/tools/ci -p 'test_*.py' -v` | scope | scope | scope | yes | train proof |
| 94 | desktop / native-partition | `python3 desktop/native/tools/ci/native_test_partition.py check` | scope | scope | scope | yes | train proof |
| 95 | desktop / native-partition | Check the Linux reader and engine budgets | scope | scope | scope | yes | train proof |
| 96 | desktop / cockpit-pins | Pin generator and checker | scope | scope | scope | yes | train proof |
| 97 | desktop / cockpit-pins | Build both editions, generate their pins, rebuild from scratch and require the same pins | scope | scope | scope | yes | train proof |
| 98 | u10-candidate / contracts | Source, visual and OFL font integrity | scope | scope | scope | yes | train proof |
| 99 | u10-candidate / contracts | Packaging identity, release scaffold and U14 contracts | scope | scope | scope | yes | train proof |
| 100 | u14-engine-drive / engine-drive-linux | Driver contract regressions | scope | scope | scope | yes | train proof |
| 101 | u14-engine-drive / engine-drive-linux | Execute engine Drive as L1 | scope | scope | scope | yes | train proof |
| 102 | u4-swift-wire / generated-contract | Go generator tests and vet | scope | scope | scope | yes | train proof |
| 103 | u4-swift-wire / generated-contract | Production schema and Swift drift | scope | scope | scope | yes | train proof |
| 104 | u4-swift-wire / generated-contract | Portable Swift preflight when provided by the hosted image | scope | scope | scope | yes | train proof |
| 105 | u4-swift-wire / generated-contract | `node scripts/check-source-policy.mjs` | scope | scope | scope | yes | train proof |
| 106 | u4b-engine-client / transport-linux | Build ordinary engine and labeled test-only pipe proxy | scope | scope | scope | no | no |
| 107 | u4b-engine-client / transport-linux | Client tests against the real binary | scope | scope | scope | no | no |
| 108 | u4b-engine-client / transport-linux | Repeat credential result race regressions 20 times | scope | scope | scope | no | no |
| 109 | u4b-engine-client / transport-linux | Public source policy | scope | scope | scope | no | no |
| 110 | u6-engine-store-core / sequences-linux | Event sequence tables with real Go captures | scope | scope | scope | no | no |
| 111 | u6-engine-store-core / sequences-linux | Source policy | scope | scope | scope | no | no |

Assertions that the thirteen results do not cover, listed so that they are not lost:

| Assertion | Where it runs | Who judges it |
|---|---|---|
| desktop native smoke | merge group, when affected | `modelplan-gates` |
| macOS legs (native tests, transport, sequences, engine Drive, app smoke, packaging) | train | train proof |
| Visual report, review, reference and PR body rules | PR head | `modelplan-gates` |
| Go tests of the release tag | CLI candidate | `release.yml` |
| Distribution tests, reviewed CLI pin, app name and edition, bundled helper, private SPI scan, signing and notarization | macOS candidate | `macos-release.yml` |

## Later target for the merge group

Not part of this change, which keeps the present coverage.

Stays: ci, repo-checks, the desktop pins, compile, native partition and smoke when affected, affected browser tests
(u11-cockpit) and engine tests (u14-harness, u14-engine-drive), and the u10-candidate contracts until its two failures are
explained. Leaves, for the head and the train: official-visuals, transport-fuzz, u11a-aggregate, u4-swift-wire,
u4b-engine-client and u6-engine-store-core. This leaves six families, not the eight the issue counts; the engine families stay
because the issue wants affected engine tests in the group and because they (and u10-candidate) did fail there.

## Replay through the new verdict

The job records already read were also put through `needs-verdict.mjs`, without any new request. 132 merge groups had records
of all 13 workflows; 78 more were incomplete and are not counted.

| Old results | New result | Groups |
|---|---|---:|
| green | green | 70 |
| red | red | 39 |
| green | red | 20 |
| red | green | 3 |

- **20 stricter.** In 5 the native smoke was cancelled, which the thirteen do not judge. In 9 a job had failed or been cancelled
  in a family that did not report a result job yet. In 6 `ci.yml` had skipped its jobs under the old reuse rule for equal trees,
  which no longer exists.
- **3 less strict** (`a19705c9f`, `638656026`, `0eb09b376`): only old result jobs had been cancelled; every needed job had passed.
- **Not covered:** all 132 are from the time of separate runs. No record of the present layout, where one `ci.yml` run calls the
  families (since 2026-12-23T05:12Z), was complete in the data. Pull request heads were not put through this verdict, because the
  scope of their tested merge commit is not in the data.

## Replay of 2026-12-17 to 2026-12-24 with the independent verdict

**Incomplete.** Nine of the 14 half-day windows were read in full: 2026-12-17 to 2026-12-19, 2026-12-20 from 12:00, 2026-12-21
until 12:00 and 2026-12-22 until 12:00. The hourly API budget ended the replay; the rest will be delivered as a file.

Each failed or cancelled attempt of the thirteen workflows is one case, plus the 20 newest green commits per event and window.
In the nine complete windows:

| Cases | Same verdict | Other verdict |
|---|---:|---:|
| Merge group, failed or cancelled | 154 | 11 |
| Merge group, green | 166 | 0 |
| Pull request, failed or cancelled | 987 | 24 |
| Pull request, green | 180 | 0 |
| **Total** | **1487** | **35** |

What the 35 differences are:

- **32 are red in the old results and green in the new one.** Every job the change needed had passed. The old side was red
  because the run was cancelled or failed outside those jobs (for example the result job itself was cancelled), or, before the
  native result jobs existed, because only the conclusion of the whole run could be compared. They were grouped by pattern and
  not all examined one by one; each needs a look before landing, because here the new result is less strict.
- **3 are green in the old results and red in the new one**: the new result found no complete evidence for the commit.

The four windows that were read in part gave 225 more cases: 219 the same and 6 different. Those 6 are ready PR heads whose
engine Drive job had been skipped as a draft; the old result was green, the new one is red.

Limits of the comparison:

- PR heads before 2026-12-19T19:49:45Z did not have all thirteen results, so 1012 cases compare only the workflows that had a
  result job then.
- The scope could be computed again only for commits that contain `scripts/ci-ok/producer-scope.mjs`. For older ones the
  recorded scope was taken as it is, so "wrong scope" was not tested on them. It is covered by the negative tests.
- For 10 cases the scope was unreadable because the CI run named no single tested merge commit.

Failures of expected jobs in merge groups that contradict "eight families failed 0 times":

| Family | Runs | Failed step |
|---|---|---|
| u14-engine-drive | 50069488499, 50228166576, 50441295280 | Execute engine Drive as L1 |
| u14-engine-drive | 50463534539 | Driver contract regressions |
| u14-harness | 50410963902, 50410961910 | Fixture tooling tests and vet |
| u10-candidate | 50420571523, 50424661047 (two attempts each) | Packaging identity, release scaffold and U14 contracts |

**Missing** (all other attempts of that week were read):

| Window (UTC) | Not read |
|---|---|
| 2026-12-23 00:00 to 12:00 | everything: all 13 workflows, `pull_request` and `merge_group` |
| 2026-12-20 00:00 to 12:00 | 9: merge group ci 9 |
| 2026-12-21 12:00 to 24:00 | 94: merge group ci 16, desktop 2; pull request ci 25, repo-checks 23, desktop 18, u11-cockpit 7, official-visuals 1, u14-engine-drive 1, u14-harness 1 |
| 2026-12-22 12:00 to 24:00 | 40: merge group ci 20, desktop 2; pull request ci 16, desktop 2 |
| 2026-12-23 12:00 to 24:00 | 87: merge group ci 32, desktop 1, repo-checks 1, u11-cockpit 1, u14-harness 1; pull request ci 25, repo-checks 17, u11-cockpit 7, desktop 2 |

Needed for these windows, for every commit that has a listed attempt, from all 13 workflows:

- per run: `id`, `path`, `event`, `head_sha`, `head_branch`, `head_repository.full_name`, `display_title`, `run_number`, `run_attempt`, `status`, `conclusion`, `created_at`, `referenced_workflows` (`ref`, `sha`);
- per attempt: `status`, `conclusion`, `updated_at`;
- for the present layout: merge group runs of `ci.yml` from 2026-12-23T05:12Z on, with all their jobs (more than 100 per run);
- per job of each attempt: `run_id`, `head_sha`, `name`, `status`, `conclusion`, and `steps` (`name`, `conclusion`).

## Steps to delete later

After the switch has held for seven days. No assertion is lost: each runs elsewhere on the same commit.

| What | Where | Condition |
|---|---|---|
| Repeated `check-source-policy.mjs` steps (rows 73, 76, 82, 105, 109, 111 and the part in row 98) | official-visuals, transport-fuzz, u11-cockpit, u4-swift-wire, u4b-engine-client, u6-engine-store-core, u10-candidate | repo-checks (row 19) runs it on the same commit |
| Visual and font pack checks inside row 98 | u10-candidate | official-visuals is in the train |

## Order and way back

1. #2565, then #3036.
2. Architecture review, and a decision on points 1 to 3 above.
3. The missing replay data is judged, and injected faults (missing, cancelled, wrongly skipped, wrong scope, stale commit) block on
   GitHub itself, not only in the tests.
4. Export ruleset 26672630. Make the switch, then replace the 13 contexts with `checks result`.

**Way back:** restore the exported ruleset first, then revert the switch. The restored ruleset asks for the 13 old results, and
the switch removes their jobs, so a pull request needs the revert before it can merge. To have the old jobs ready for seven days,
as the issue asks, remove only the triggers at the switch and delete the jobs a week later. Rehearse the way back first.
