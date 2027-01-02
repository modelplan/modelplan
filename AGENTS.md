# ModelPlan public development

This repository is the canonical source for the public clients and publication reader. Write GitHub issues, PRs, comments and commits in English; discuss with the owner in their language.

## Before you start

Decided questions are not re-derived. Read the index in [docs/adr/README.md](docs/adr/README.md) and the ADRs that touch your task; if your plan contradicts one, name it and ask the owner before acting.

- Design and visual work takes maker colours from `desktop/cockpit/src/livery-table.ts` only ([ADR 0007](docs/adr/0007-maker-colours-one-table.md)); a test fails on hard-coded maker colours elsewhere.
- Reader, detection and metric work follows a reference app and names it in the PR's `Reference:` line ([ADR 0008](docs/adr/0008-reference-apps-for-readers.md)).

One pull request per independently verifiable change: ready issues that share an implementation and an acceptance test go into one pull request; a shared file alone is no reason; work stays apart when it has a real prerequisite, its own acceptance or rollback, or needs another approval.

Dependencies between issues are GitHub issue dependencies ("blocked by"), with sub-issues for breakdown. A stack of pull requests uses the real PR base; no workflow reads a dependency written as a line in an issue or PR body.

Every pull request names its issue or issues, from the first draft push: `Closes #<n>` when it finishes one, `Part of #<n>, left: ...` when it does not; an issue it only mentions with `Refs #<n>`. Each named issue is open, sits in an open milestone other than "Later", has a "Done when" with text and no open blocker. `checks` asks this on every pull request event and again in the merge queue. Before you start, ask it yourself: `GITHUB_TOKEN=... node scripts/approved-target.mjs --issue <n>` (#3052).

## Source, data, visual and license changes

PR-body rules (Reference:, Ported from:, Deviations:, Decisions:/Supersedes:, Scenarios:) have one source, the code the merge gate runs. Write the PR body to `.pr-body.md` (gitignored) or set `PR_BODY_FILE`, then `node scripts/check-pr-body.mjs --body-file <file> [--base origin/main]` prints each problem with the exact fix.
`node scripts/preflight.mjs` runs it plus the Visual-change line check when a body draft exists (`--pr-body <file>`, `PR_BODY_FILE`, `.pr-body.md` or `.git/PR_BODY.md`) and fails on errors; without one it prints what the body must contain. It runs the third-party notices check whenever that check's inputs change, with or without a draft (offline-safe: a missing Go module cache is a recorded SKIP) ([docs/agents/preflight-pr-format.md](docs/agents/preflight-pr-format.md)). Do not copy rules into scripts or docs; extend `bodyVerdict` in `scripts/merge-gates/rules.mjs`.

Before adding/exporting source, changing a dependency or license, editing visual assets, or changing a workflow, read [docs/source-policy.md](docs/source-policy.md). Run `node scripts/check-source-policy.mjs` before pushing. In reader, detection, widget/Dock, menu-bar and native-shell areas (scripts/merge-gates/reference-map.json; each carries its own AGENTS.md), also run `node scripts/merge-gates/check-reference.mjs --diff origin/main --body <file with the PR body>` so the PR names the reference app it follows. The root MIT license covers its declared software scope; per-file data and third-party notices govern their own material.

Public clients render published verdicts. Method explanations and source weights stay public. Production scoring/recommendation implementation, full calibration records and model entry/exit automation stay private. Do not export these, client-specific scorers, raw benchmark fixtures or collection/review/publishing/deployment machinery here.

## Implementation and verification

Before every push run `node scripts/preflight.mjs`, with the actual PR body once there is one, and fix all findings. A pull request that needs a Mac gets one push per review round: collect the actionable findings (design, code review, known conflicts), then push once and let the automatic event start the Mac, with no speculative manual start and no push for a single remark. Push at once for a real blocker or when fresh diagnostic evidence is needed; a late reviewer does not hold up a round that can be acted on. Never run the whole browser suite locally. The branch stays on its chosen base, and main is not merged again only to stay current.

Commit first. Preflight (D481) refuses uncommitted changes and checks the diff against `origin/main` in a detached snapshot. It runs relevant checks, including the cockpit unit suite for changes under `desktop/`, `schema/` or `testdata/`, selected WebKit specs, related script tests and Go package checks. Independent Node test files run with bounded concurrency. A missing tool, timeout or incomplete check prevents a pass stamp. Swift is not checked on Linux. TE visual PRs can add the opt-in `--te-proto-diff` step (prototype vs build report, [desktop/cockpit/README.md](desktop/cockpit/README.md)).

A draft gets native pictures from the label `pictures`: the author of a change that draws something native sets it in their last turn, once no conflict is left ([docs/design-captures.md](docs/design-captures.md#pictures-of-a-draft)).

An assertion about words or rules only moves to a test that runs without a Mac.

A pull request that changes nothing under `scripts/`, `.github/`, `desktop/native/tools/ci/` or `desktop/native/verification/` leaves out the self-test steps of `repo-checks.yml` that ask for `process-tests` (#3368). In a test file of such a step, write a test that reads product files as `product.test(…)`, so it still runs.

Keep the community build complete without private files, credentials or a sibling private checkout. Run the applicable checks documented in CONTRIBUTING.md, plus `npm ci --prefix reader && npm test --prefix reader` for reader changes. Preserve generated plugin runtime bundles and dependency locks. Hosted runners are the default; owner-only Mac checks may use the pinned reusable workflow under [the Mac CI admission contract](docs/mac-ci.md). Public PR code never uses private publishing runners.

Read the task's current issue/comments before editing and report concrete checks. Preserve existing MIT/CC grants and contributor/third-party notices when changing future licensing. Official visuals live in `desktop/official-visuals/` under their reserved license (`LicenseRef-ModelPlan-Visuals-1.0`, not MIT); put new official visual creations there and nowhere else, with the SPDX header or a listed hash. Unreleased designs (studies and prototypes) stay out of this repository until the owner releases them. Scoring, calibration and operations stay private.

## Review guidelines

Report defects introduced by the diff, one finding per defect. Mark a finding [P0] for immediate critical harm or [P1] for a material regression. Both need evidence (a changed line, a reachable input or state, and the wrong outcome) and both block the merge. An issue that looks plausible but that you cannot prove from the diff may be reported as [P2]; P2 findings do not block. A compile, link or build setting error that the required build of the same head proves or disproves is reported as [P2], never as [P1]. Leave style to lint.

Before reviewing the code, read the PR body. Verify every invariant it states and every row of its path table against the diff, and check that the diff does what the body says it fixes. Name the stated requirement a finding violates.

- Check live scoped consent at dispatch, including before listing protected data. Revocation stops reads. Switching accounts or keys must isolate cached values. Forget must erase derived history.
- Flag undocumented credential sources, secret exposure in output, captures or artifacts, credential forwarding to unintended hosts, rewriting another tool’s tokens, and paid calls from readers.
- Trace duplicates, migrations, cached tokens, units and reset windows through displayed totals. Flag materially wrong quota, cost or model/provider/plan attribution, unsupported shapes producing plausible numbers, and stale readings presented as current.
- Flag queue admission when required work failed, was cancelled, is missing or unexpectedly skipped on the combined SHA, or approval belongs to an older head. Flag untrusted code gaining secrets or owner-runner access.
- Identify the supported consumer or stored record broken by a CLI, wire or on-disk format change.
- Flag a change that makes the merge gate, a required check or the main build red: workflow and gate files (job conditions, path filters, skip rules, required-check names, matrix and partition changes, runner or permission scope), tests the diff breaks without updating, and a PR-body line the gate rejects.
- Check backward and forward compatibility of readers and stored data: a published map, schema or key added, removed or renamed; strict readers on older data; older readers on newer data; validation that accepts an invalid key or silently ignores a misspelt one. Name the supported consumer that breaks.
- Check rollout and ordering constraints: a PR body, plan or linked issue that says what must merge or land first, a hold, or a staged release. Flag a diff that violates that order or ships something half-wired.
- For UI, window, focus, drag, retry and timing code, trace the state machine on the unusual orders: reopen or close while a transition is pending, reversal of a drag, an app switch the user started, a retry that is dropped, two surfaces visible at once. State the sequence that reaches the wrong state.
- Check that new or changed tests prove the claim: a test that passes on the old code, a fixture that cannot fail, a hard-coded environment assumption (display size, platform, home directory), or coverage the PR body promises but the diff lacks. Report a test that proves nothing as [P2] unless it hides a defect, which is [P1].
- On privacy and consent paths, follow the revoked, upgraded and legacy-profile states, symlinks and inherited environment variables, and every entry point that reaches the same read (CLI command, status line, desktop callback, watcher).
- For quota, history and model data, check what happens when history is capped, a read fails, a window is refreshed or another window is exhausted: stale or missing rows must not be presented as current, and unrelated data must not disappear.
