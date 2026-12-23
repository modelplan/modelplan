# Shadow lander (#2209)

The `lander shadow` workflow runs alongside the current lander from main, with the read-only GitHub job token. It follows merge-gates evaluations and sweeps every 15 minutes. It runs independently of `AUTO_MERGE_ON_APPROVAL`, which retains its existing active behavior. The shadow never sends a mutation. The canary and switch decision are separate changes.

## Admission

The proposal uses the existing trust, current-head, ruleset, review, hold, conflict and queue-removal rules. It additionally requires the newest `modelplan-gates` commit status on the exact head to be successful and created by the `modelplan-gates[bot]` account (ID 364911924). A fallback publisher or a check run of the same name cannot qualify a head.

The initial policy interpretation for parity review is as follows.

- A release freeze (`RELEASE_FREEZE` set to a value other than empty, `off` or `false`) holds all heads. No variable is created by this workflow.
- `overlap` holds a head until the label is cleared.
- An ordinary PR waits until each applicable queue-required push workflow has a successful run at the current main SHA. A skipped standalone macOS run counts when the main train covers every job that would run on the push. The shadow workflow records the push's previous SHA in its run title without starting a job. A missing run is excused only when the complete push diff and the workflow's path filters at that SHA show it was out of scope. A `queue-unblock` PR may proceed through this stop if all its own gates pass. Advisory post-merge train incidents retain their existing policy.
- Among eligible waiting heads, `queue-unblock` goes first, followed by P0 through P3, then unspecified priority. Equal priority is allowed. The fix-first exception never overrides hold, freeze or required checks.
- Existing manual-removal protection and the one delayed retry are preserved. Two distinct failed group commits with the same workflow, job and product step at the exact PR head require a changed head. The shadow attaches this evidence to the PR's log record, with group SHAs. No comment or label is posted in shadow. Missing or ambiguous attribution cannot authorize a retry past the existing removal limit.
- A failed-checks removal does not hold the head when every failed job of its merge group was a confirmed missing hosted Mac (#2724). The lander submits that head again 20 minutes later, at most four submissions of a PR in 24 hours, and only while no other PR that needs a hosted Mac is in the queue or was submitted in the same run. After the fourth the log names the next time. A real failure, unreadable evidence or a manual removal holds as before. The shadow reports the same decision, without the submissions of a lander run.
- The lander also waits while a workflow run that reports a required check is unfinished at the head, even after an older success of that check, and while the list of those runs is unreadable (#2705). The shadow does not read these runs, so it can report `arm` for such a head.

## Starting a release freeze during the native auto-merge trial

From a reviewed main checkout, the operator with repository administration, Actions variables and pull request write access runs `GITHUB_REPOSITORY=modelplan/modelplan node scripts/auto-merge/arm.mjs --freeze` with their `GH_TOKEN` set. Use this command to set the existing `RELEASE_FREEZE` variable to `on`. It disables the repository's native auto-merge setting and verifies that setting before withdrawing and reading back the requests for all trial PRs, independent of the lander switch or canary scope.

If any trial PR is queued at that point, the command reports its number and exits unsuccessfully without setting the variable. Wait for the queue entries to leave and retry.

Otherwise it sets the variable, creating it if it does not exist, and waits for a lander run that started afterwards, has finished and has itself reported the freeze. All lander jobs share one concurrency group and never overlap, so no earlier sweep is alive then. Every later sweep starts with the new value. The command then checks all trial PRs again. The lander switch must be on for this, and the freeze is active only when the command prints `Release freeze active`. It reads the public run data with the operator's own login; no workflow token needs another permission.

A sweep records each submission before it sends it. When a sweep ends without seeing the outcome, the next one asks GitHub, and no time limit settles it. While one is unresolved, activation ends with `Release freeze not confirmed`, names the PR and its state, and exits unsuccessfully. The same happens when no run reports the freeze within 25 minutes. Leave the variable set and repeat the command after the next lander run; the retry keeps the original change time. A submission whose response was lost settles once its PR is merged, closed or on another head. The record travels in the lander's cache. When it could not be restored, activation ends with `submission record unavailable`, and the next run starts a new record. A run whose machine disappeared, or whose cache could not be saved, leaves only the older record: check the log of such a run for submissions before you rely on the freeze. PRs that the lander queued before the freeze, other than trial PRs, stay in the queue and are not reported.

A hold label added after the lander's final read of a PR can still be followed by its submission. GitHub's merge endpoint accepts only the head commit as a precondition, so this window cannot be closed on the lander's side. Dequeue the PR in that case.

A failed activation leaves native auto-merge disabled if the setting was applied. Keep it disabled throughout the freeze. After the release freeze ends, clear the variable before restoring the repository's previous native auto-merge setting, and enable trial requests only when the trial is authorized again.

## Log and report

Each record begins with `LANDER_SHADOW ` and a single JSON object (version 1). Fields are `pr`, full `head`, `at` (decision time), `isDraft` at evaluation, `decision` (`arm`, `none`, `disarm`), `reason`, optional `failure` (`workflow`, `job`, `step`, `groups`), `observed` (`admitted` for an actual queue entry or auto-merge request, `waiting` otherwise), and `observedAt`. A moved head is excluded until the next sweep. The comparison is a snapshot of actual current lander state and can show timing differences, including a waiting head that the current lander admits later. Review differences against the actual lander timeline before declaring parity.

Download the shadow job logs from GitHub and run `node scripts/auto-merge/shadow.mjs --report <log> [<log> ...]`. The JSON report selects the earliest observation per PR and full head across all provided logs. It counts observed admissions, drafts, and records with unknown draft state. For older records, an explicit draft decision reason also counts as draft evidence. It reports matches and mismatches, with counts and individual evidence for `shadow-allows/current-blocks` and `shadow-blocks/current-allows`. Fewer than 50 distinct heads exits nonzero. Differences require investigation against production observations, including the policy source for release freeze and the current lander's decisions over time. No canary or switch follows automatically.
