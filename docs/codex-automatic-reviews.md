# Codex automatic review pilot (#2357)

Owner checklist, after PR 2a lands:

- Open Codex settings, select the GitHub integration and enable automatic code reviews for `modelplan/modelplan`. Confirm the connector is installed on this repository. See the [Codex GitHub integration](https://developers.openai.com/codex/integrations/github/).
- The translator ships disabled. The coordinator can set `CODEX_TRANSLATOR_PRS` to the canary PR number (comma/space-separated PR numbers or `all` are also accepted). An unset, empty or `off` value disables translation. The legacy dispatcher retains request and fallback ownership for every PR, including the canary. The existing `REVIEWER_APP_PRS` selection remains independent. Confirm the automatic connector summary names the current head. The translator runs from main on connector review/comment events and a periodic reconciliation sweep for thread resolutions.
- On one pilot PR, prove P2-only approval, a P1 change request, approval after resolution (the translator approves only a head the merge gate's Codex reading passes, so a resolved P0/P1 that Codex still flags also needs the reviewer App's clearance for that head or a fresh summary; a clearance names the commit it was given for and does not carry over to a later push), another change request after reopening the same thread, and waiting for a fresh summary after changing the head.
- `REVIEW_RESULT_MODE` (#3036, unset today): on `on`, the translator and the hosted reviewers no longer submit their own result. `submitDecision` in `scripts/pr-review/app.mjs` approves the exact head only when the gate's review rules pass (verdicts, connector findings, sensitive paths, PR body, design receipt) and requests changes otherwise. A dismissed decision stays dismissed until a new verdict, receipt or connector result arrives.
- Confirm GitHub counts the App review on genuine product, sensitive, stacked and data-sync PRs before requiring native approval. Retain existing review enforcement through PR 1b and the review paths until the PR 2b canary decision. Keep the legacy scheduled model reviewers off for the canary, as they are today, and leave their code available for rollback. Verify automatic review coverage before retiring the legacy request scheduler.

The translator uses the existing reviewer App installation. No ruleset or repository settings are changed by PR 2a.

## Automatic review wait and recovery (#2414)

The legacy scheduler reads the authenticated Codex summary's `codex-review-state` marker. A queued or running review, or a usable completed review, at the current head suppresses the initial explicit request. A missing, unreadable or older-head review, or a completed review that the evaluator still reports as pending, receives a 30-minute grace period starting at the successful CI run's completion time. After that period, the scheduler can post one recovery request for that head. The existing timeout and quota fallback after an explicit request remains in place. A trusted Codex quota reply since the current head's CI run began can trigger the configured fallback immediately.

The merge gate continues to require the same usable review evidence and applies the same finding and fallback rules. After a day of observed automatic review coverage, remove the recovery request path in a follow-up.

## Claude as the automatic reviewer (#2802)

The repository variable `AUTO_REVIEW_PROVIDER` selects who reviews ordinary heads. `claude` starts the three Claude jobs of `pr-review-sol.yml`. Unset, `codex` or any other value starts none of them, and the connector rules above apply unchanged. Automatic connector reviews are switched off in the Codex settings while the value is `claude`.

- **Whose heads.** `claudeReviews` in `scripts/merge-gates/rules.mjs` is the only answer: `LOCAL_REVIEW_SCOPE` is `off`, the trusted author, this repository, base `main`, no `review:codex` or `review:gpt` label, no `REVIEW-TIER` comment, and `sensitiveReview` finds nothing. Every other head stays with the connector, which is then asked as soon as `ci` is green.
- **What counts.** Only a native review by the reviewer App with the first line `REVIEWER-APP: merge|block @ <head> (ghclaude)`, at the exact head. The findings comment and any `(ghclaude)` line in a comment count for nothing. While `REVIEW_RESULT_MODE` is `on` (#3036, unset today), that line is the second line of the App's decision.
- **Gate.** A usable connector pass or a Claude merge admits; a block of either, or an open or unreadable connector finding, does not. This holds under every value of the variable, so switching back keeps the reviews already given.
- **A clearance from an older commit.** When Codex reviewed the head and only such a clearance stands behind its flag, the gate status names the finding and the commit. On a head Claude merged, add the label `review:codex`: the connector is then asked once, with the usual fallback. Other heads are asked without the label.
- **Failure.** The head gets one comment with a fixed code, and the gate stays pending with that code. The 10-minute sweep of `codex-review.yml` starts the review again, at most three attempts per head. One count covers ci completions, reruns and the sweep, and it is checked before every model call. After that push a new head, or add the label `review:codex` to have the connector review it. The provider is never changed automatically.

Rollback: delete the variable or set it to `codex`, and switch automatic connector reviews on again.
