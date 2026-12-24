# One required result for all checks (#3034)

**Preparation. Nothing here is live.** No ruleset, required check, job name or trigger has changed. Landing is not before
2026-12-26 22:00Z, only after the architecture review, and never on the same day as #3036. State of the repository described
here: main at `d64600881`.

## What exists now

| File | What it does |
|---|---|
| `scripts/ci-ok/checks.mjs` | The verdict: compares the jobs a change needs with the jobs that ran on one commit |
| `scripts/ci-ok/checks-compare.mjs` | Puts the verdict beside the thirteen old results, for the replay and for the day both run |
| `.github/workflows/checks-draft.yml` | Starts the verdict by hand (`workflow_dispatch` only), as "checks (draft, not required)" |
| `scripts/tests/ci-ok.test.mjs` | The negative tests; repo-checks already runs this file |

The expected jobs come from the table the merge gate uses (`TRAIN_REQUIRED` and `WEBKIT_SHARDS` in
`scripts/merge-gates/queue-mac.mjs`), so there is no second list. The scope is read twice: as each run recorded it, and
computed again from the change and the path lists of the tested commit.

| Finding | Verdict |
|---|---|
| A needed job is missing, failed, was cancelled, was skipped or appears twice | failure, with the job's name |
| A run recorded "not needed" although the change needs the family | failure, "wrong scope" |
| A family ran although it was not needed | accepted |
| A job has not finished, or a draft defers it | pending |
| GitHub's data cannot be read | the command fails |

Only success ends with exit code 0. Every job keeps its own name and log; the verdict only reads them.

The desktop native smoke is reported but not judged. `modelplan-gates` judges it today and waits for a retry when no hosted Mac
was free. A red required check would instead drop the group from the queue.

## Must be settled before landing

1. **The name "checks" is taken.** `ci.yml` and `repo-checks.yml` each have a job that already reports a check called `checks`
   from the same app. A ruleset that asks for `checks` would accept either of them. Use another name, for example
   `checks result` (recommended), or rename both jobs first, which also touches `TRAIN_REQUIRED`, `draft-proof.mjs` and the
   repo-checks reuse marker.
2. **Some families are not in the train.** `train.yml` does not call official-visuals, transport-fuzz, u11-cockpit,
   u11a-aggregate or u14-harness, and it runs only the macOS side of u4b-engine-client and u6-engine-store-core. If these leave
   the merge group first, their assertions no longer run on every combined commit. Add them to `train.yml` and
   `scripts/train/policy.json` before that. The runs on main pushes do not replace this: they are filtered by path and the
   train proof does not read them.
3. **The replay contradicts "eight families failed 0 times".** See the replay below: u14-engine-drive, u14-harness and
   u10-candidate did fail in merge groups that week. Check the reason for each before its family leaves the merge group.
4. **Where the live result lives.** It has to be a direct job of `ci.yml` that needs every family and always runs. A check
   inside a called workflow is named "caller / job" and would not match a plain name.
5. **Metadata events.** repo-checks also runs when a PR body or label changes. Those checks (rows 18 and 63 to 66) need a
   required result on these events too.
6. **The gate changes in the same landing**, because it expects the jobs of the merge group: `queue-mac.mjs`, `rules.mjs`
   (1945-1955), `hosted-retry.mjs`, `unfinished.mjs`, `draft-proof.mjs` in `scripts/merge-gates/`, `decide.mjs` and `shadow.mjs`
   in `scripts/auto-merge/`, `scripts/ci-ok/results.json`, and their tests.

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

## Target for the merge group

Stays: ci, repo-checks, the desktop pins, compile, native partition and smoke when affected, affected browser tests
(u11-cockpit) and engine tests (u14-harness, u14-engine-drive), and the u10-candidate contracts until its two failures are
explained. Leaves, for the head and the train: official-visuals, transport-fuzz, u11a-aggregate, u4-swift-wire,
u4b-engine-client and u6-engine-store-core. This leaves six families, not the eight the issue counts; the engine families stay
because the issue wants affected engine tests in the group and because they (and u10-candidate) did fail there.

## Replay of 2026-12-17 to 2026-12-24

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
- per job of each attempt: `run_id`, `head_sha`, `name`, `status`, `conclusion`, and `steps` (`name`, `conclusion`).

## To delete later

Not in this change, and only after the ruleset asks for the one result.

| What | Where | Condition |
|---|---|---|
| Each family's own result job | the 13 files named in `scripts/ci-ok/results.json` | the ruleset no longer asks for the 13 names |
| The `<family>-result` jobs | `ci.yml` | same |
| The local `queue-scope` jobs and the families' own `pull_request` triggers | the 12 family workflows | `ci.yml` calls the families at the PR head too |
| Repeated `check-source-policy.mjs` steps (rows 73, 76, 82, 105, 109, 111 and the part in row 98) | official-visuals, transport-fuzz, u11-cockpit, u4-swift-wire, u4b-engine-client, u6-engine-store-core, u10-candidate | repo-checks (row 19) runs it on the same commit |
| Visual and font pack checks inside row 98 | u10-candidate | official-visuals is in the train |
| `checks-draft.yml`, `checks-compare.mjs` | this preparation | the parallel day is over |

No family workflow file can go: `ci.yml` and the train call them, and the jobs keep their names and logs.

## Landing order

1. Architecture review, and a decision on points 1 to 3 above.
2. Add the missing families to the train and see one full green train.
3. From 2026-12-26 22:00Z at the earliest: run the one result beside the thirteen for 24 hours and compare them with
   `checks-compare.mjs`. Any difference stops the landing. That tool can use up the hourly API budget that other tools of the
   same login need: use short windows and a high `--reserve`, or give it delivered data.
   The missing replay windows must be judged before this step.
4. Export ruleset 26672630, then replace its 13 CI contexts with the one result. `modelplan-gates` stays required.
5. Change the merge group and the gate together, then delete what is listed above.

**Way back:** restore the exported ruleset. The thirteen result jobs must stay until the one result has proved itself, because
the restored ruleset asks for them.
