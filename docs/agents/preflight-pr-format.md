# Preflight pr-format (D664)

`node scripts/preflight.mjs` checks the PR body format before you push, with the merge gate's own code (`scripts/merge-gates/*.mjs`) read from `origin/main`, as the gate does, so a PR's own edit to a gate table does not pass it; no rule is copied.

Local `go test -short` runs only in packages with changed Go files. `go vet` also checks their importers and checks all packages when `cli/go.mod` or `cli/go.sum` changes. Local WebKit runs up to three specs that changed or import a changed module, one at a time, with changed specs first. The `CI will run` note names other related specs. GitHub Actions runs the full Go checks and WebKit suite for PRs in scope, including drafts.

Preflight checks that the registered inputs of every affected route exist, with the hosted runner's own check (`route-contracts.mjs --inputs-only`, no Go needed). A reader route contract runs locally only when a file of that route changed (its reader, fixtures or own test), at most three routes, in registry order. Contracts affected through shared files, and routes past the cap, are not run here; a `CI will run` note gives their number. The `ci` workflow runs every affected contract, and `node scripts/merge-gates/route-contracts.mjs --base origin/main` runs them all by hand.

Go checks run on CI's Go 1.24: under a newer Go they run through `GOTOOLCHAIN`, which downloads it once. A check that fails or cannot run leaves no stamp, except that a plugin, data, skill or cloud cockpit check reported UNAVAILABLE (a blocked download) is recorded and does not block. Go source and app-contract changes also run the release guard and the app contract, plus the CI canaries of changed canary packages; plugin and workflow changes run their `ci.yml` commands through `scripts/ci-ok/linux-ci.sh`. These steps can use the network. `--stress`, or a commit subject naming a timing fix or flake, repeats the changed Go packages and the selected WebKit specs five times.

## Cloud preflight (D913)

A cloud attempt runs `node scripts/preflight.mjs --cloud`; the mode is never guessed from the environment. It replaces the narrow Go, WebKit and route selection above with the Linux CI commands, through `scripts/ci-ok/linux-ci.sh`: full Go vet and tests, every affected route contract, all canaries, the release guard and the app contract for Go changes; cockpit types, unit tests and the full behaviour WebKit suite for the paths `u11-cockpit.yml` watches; and the plugin and workflow matrices. Each check is reported PASS, FAIL or UNAVAILABLE, never passed when it could not run, and the stamp lists the unavailable ones. The WebKit suite needs Playwright's download host to be allowed. Hosted CI stays the evidence. D913 replaces D891 for the cloud preflight only; a local run keeps D891's selective scope.

## Supplying the body draft

Write the PR body to one of these (first found wins), commit your work, and run preflight:

1. `--pr-body <path>` (`node scripts/preflight.mjs --pr-body /tmp/body.md`)
2. `PR_BODY_FILE=<path>`
3. `.pr-body.md` in the worktree root (gitignored)
4. `PR_BODY.md` in the git common dir (`.git/PR_BODY.md`, shared by every worktree of the clone)

Without a draft nothing fails: preflight prints what the body must contain for your diff (Reference:, Ported from:, Deviations:, Visual-change:, Decisions: test titles) and moves on.

## What is checked

| Rule | Where it runs |
| --- | --- |
| D239/D507: reader and adapter paths need `Reference:`, `Ported from:`, `Deviations:`, or `Reference: none (<reason>)` | `scripts/check-pr-body.mjs` (`bodyVerdict`), called by preflight when a draft exists |
| D493: every D<n> on the `Decisions:` line has an added test whose title names it, or `D<n> (no-build)` | same |
| Visual paths changed (`VISUAL_PATHS` in `scripts/merge-gates/visual.mjs`) need a `Visual-change: <area>` or `Visual-change: none` line | preflight `prFormatReport` (draft required to fail) |
| Third-party notices: `python3 scripts/third-party-notices.py` when its inputs change (the `repo-checks.yml` scope), with or without a body draft | preflight step; needs go and python3, else a recorded SKIP and CI runs it |

The only network use is the citation lookup `check-pr-body.mjs` already does for reader paths; offline it reports SKIP, never a pass. The notices step runs with `GOPROXY=off`, so it never downloads Go modules; when `go list` cannot resolve them from the local module cache (fresh clone, empty cache, offline) the step is a recorded SKIP named in the stamp's `skipped:` line ("Go module cache missing; CI runs this check"), not a failure. Any other notices failure (an out-of-date catalog) still fails.
