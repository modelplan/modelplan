# ModelPlan public development

This repository is the canonical source for the public clients and publication reader. Write GitHub issues, PRs, comments and commits in English; discuss with the owner in their language.

## Before you start

Decided questions are not re-derived. Read the index in [docs/adr/README.md](docs/adr/README.md) and the ADRs that touch your task; if your plan contradicts one, name it and ask the owner before acting.

- Design and visual work takes maker colours from `desktop/cockpit/src/livery-table.ts` only ([ADR 0007](docs/adr/0007-maker-colours-one-table.md)); a test fails on hard-coded maker colours elsewhere.
- Reader, detection and metric work follows a reference app and names it in the PR's `Reference:` line ([ADR 0008](docs/adr/0008-reference-apps-for-readers.md)).

## Source, data, visual and license changes

PR-body rules (Reference:, Ported from:, Deviations:, Decisions:/Supersedes:, Scenarios:) have one source, the code the merge gate runs. Write the PR body to `.pr-body.md` (gitignored) or set `PR_BODY_FILE`, then `node scripts/check-pr-body.mjs --body-file <file> [--base origin/main]` prints each problem with the exact fix.
`node scripts/preflight.mjs` runs it plus the Visual-change line check when a body draft exists (`--pr-body <file>`, `PR_BODY_FILE`, `.pr-body.md` or `.git/PR_BODY.md`) and fails on errors; without one it prints what the body must contain. It runs the third-party notices check whenever that check's inputs change, with or without a draft (offline-safe: a missing Go module cache is a recorded SKIP) ([docs/agents/preflight-pr-format.md](docs/agents/preflight-pr-format.md)). Do not copy rules into scripts or docs; extend `bodyVerdict` in `scripts/merge-gates/rules.mjs`.

Before adding/exporting source, changing a dependency or license, editing visual assets, or changing a workflow, read [docs/source-policy.md](docs/source-policy.md). Run `node scripts/check-source-policy.mjs` before pushing. In reader, detection, widget/Dock, menu-bar and native-shell areas (scripts/merge-gates/reference-map.json; each carries its own AGENTS.md), also run `node scripts/merge-gates/check-reference.mjs --diff origin/main --body <file with the PR body>` so the PR names the reference app it follows. The root MIT license covers its declared software scope; per-file data and third-party notices govern their own material.

Public clients render published verdicts. Method explanations and source weights stay public. Production scoring/recommendation implementation, full calibration records and model entry/exit automation stay private. Do not export these, client-specific scorers, raw benchmark fixtures or collection/review/publishing/deployment machinery here.

## Implementation and verification

Before every push, commit your work and run `node scripts/preflight.mjs` (D481). It runs, one at a time, only the cheap checks relevant to your diff against `origin/main` (source policy, changelog fragments, the cockpit language audit and related cockpit unit tests, related script tests, Go vet/test when Go is installed) and refuses to run with uncommitted changes. On success it writes `preflight/<HEAD sha>.ok` under `git rev-parse --git-common-dir`; a push guard requires that stamp, so a new commit needs a new run. Swift is not checked on Linux. TE visual PRs can add the opt-in `--te-proto-diff` step (prototype vs build report, [desktop/cockpit/README.md](desktop/cockpit/README.md)).

Keep the community build complete without private files, credentials or a sibling private checkout. Run the applicable checks documented in CONTRIBUTING.md, plus `npm ci --prefix reader && npm test --prefix reader` for reader changes. Preserve generated plugin runtime bundles and dependency locks. Hosted runners are the default; owner-only Mac checks may use the pinned reusable workflow under [the Mac CI admission contract](docs/mac-ci.md). Public PR code never uses private publishing runners.

Read the task's current issue/comments before editing and report concrete checks. Preserve existing MIT/CC grants and contributor/third-party notices when changing future licensing. Official visuals live in `desktop/official-visuals/` under their reserved license (`LicenseRef-ModelPlan-Visuals-1.0`, not MIT); put new official visual creations there and nowhere else, with the SPDX header or a listed hash. Unreleased designs (studies and prototypes) stay out of this repository until the owner releases them. Scoring, calibration and operations stay private.

## Review guidelines

Report defects introduced by the diff, one finding per defect. Mark a finding [P0] for immediate critical harm. Mark it [P1] for a material regression, or for a demonstrated failure of an explicit acceptance requirement on a supported path (a requirement the PR body, its linked issue or an applicable decision promises; it counts even if the old code failed the same way). Both need evidence (a changed line or the code path that owns the requirement, a reachable input or state, and the wrong outcome) and both block the merge. An issue that looks plausible but that you cannot prove may be reported as [P2]; P2 findings do not block, and an unrelated pre-existing defect or an unproven hypothesis is never raised to [P1]. Leave style to lint.

Before reviewing the code, read the PR body. Verify every invariant it states and every row of its path table against the diff, and check that the diff does what the body says it fixes. Name the stated requirement a finding violates.

1. For each required outcome, try to falsify it. Start at a supported entry point, follow the changed behavior through unchanged callers and consumers, and challenge one omitted or supposedly unaffected path.
2. Construct a minimal failing case and a passing control. Vary ordering, missing data, ownership, or prior state where relevant. Run the narrowest safe check available. Distinguish executed evidence from a static trace.
3. Report a material regression or a demonstrated failure of an explicit acceptance requirement at the responsible changed line. Give the triggering state, expected and observed outcome, and impact. Separate unrelated pre-existing issues and unproven hypotheses.

The kind of change only helps you pick counterexamples; it does not limit what you may check.

| What the change alters | A counterexample or control pair | Where to look last |
| --- | --- | --- |
| Time, ordering, expiry | The same events in swapped order, then exactly equal times | The final reader, the retry moment, whether a stale result overwrites a newer value |
| Totals, overrides, units | Same endpoints with a missing middle segment; zero and unknown swapped | The row actually booked, the denominator, the sum and the displayed state |
| Concurrency, locks, persistence | A reads the old value, B commits first, A fails or arrives late | Persisted state, the value read after reopening, partial writes after a failure |
| Permission, privacy | Allowed when queued, revoked or switched to another principal before execution | The point of execution, and isolation from old caches, history and exports |
| Authoritative sources and contracts | A valid item beside an unknown, misattributed or contradicting one | Whether admission holds per item, and whether failure is atomic |
| UI, several entry points, lifecycle | Automatic against manual, foreground against background, a callback after close | What the user finally sees and where focus is, not an internal flag |
| Compatibility, numbers, release | Old writer with new reader and the reverse; a legal extreme value through the transform; only one side released | A real old consumer, the serialized output, the release order |
