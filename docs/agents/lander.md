# Lander

The `auto-merge-on-approval` workflow runs the lander (`scripts/auto-merge/arm.mjs`), which submits approved, green pull requests to the merge queue.

## Starting a release freeze during the native auto-merge trial

From a reviewed main checkout, the operator with repository administration, Actions variables and pull request write access runs `GITHUB_REPOSITORY=modelplan/modelplan node scripts/auto-merge/arm.mjs --freeze` with their `GH_TOKEN` set. Use this command to set the existing `RELEASE_FREEZE` variable to `on`. It disables the repository's native auto-merge setting and verifies that setting before withdrawing and reading back the requests for all trial PRs, independent of the lander switch or canary scope.

If any trial PR is queued at that point, the command reports its number and exits unsuccessfully without setting the variable. Wait for the queue entries to leave and retry.

Otherwise it sets the variable, creating it if it does not exist, and waits for a lander run that started afterwards, has finished and has itself reported the freeze. All lander jobs share one concurrency group and never overlap, so no earlier sweep is alive then. Every later sweep starts with the new value. The command then checks all trial PRs again. The lander switch must be on for this, and the freeze is active only when the command prints `Release freeze active`. It reads the public run data with the operator's own login; no workflow token needs another permission.

A sweep records each submission before it sends it. When a sweep ends without seeing the outcome, the next one asks GitHub, and no time limit settles it. While one is unresolved, activation ends with `Release freeze not confirmed`, names the PR and its state, and exits unsuccessfully. The same happens when no run reports the freeze within 25 minutes. Leave the variable set and repeat the command after the next lander run; the retry keeps the original change time. A submission whose response was lost settles once its PR is merged, closed or on another head. The record travels in the lander's cache. When it could not be restored, activation ends with `submission record unavailable`, and the next run starts a new record. A run whose machine disappeared, or whose cache could not be saved, leaves only the older record: check the log of such a run for submissions before you rely on the freeze. PRs that the lander queued before the freeze, other than trial PRs, stay in the queue and are not reported.

A hold label added after the lander's final read of a PR can still be followed by its submission. GitHub's merge endpoint accepts only the head commit as a precondition, so this window cannot be closed on the lander's side. Dequeue the PR in that case.

A failed activation leaves native auto-merge disabled if the setting was applied. Keep it disabled throughout the freeze. After the release freeze ends, clear the variable before restoring the repository's previous native auto-merge setting, and enable trial requests only when the trial is authorized again.
