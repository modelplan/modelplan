# Codex automatic review pilot (#2357)

Owner checklist, after PR 2a lands:

- Open Codex settings, select the GitHub integration and enable automatic code reviews for `modelplan/modelplan`. Confirm the connector is installed on this repository. See the [Codex GitHub integration](https://developers.openai.com/codex/integrations/github/).
- The translator ships disabled. The coordinator can set `CODEX_TRANSLATOR_PRS` to the canary PR number (comma/space-separated PR numbers or `all` are also accepted). An unset, empty or `off` value disables translation. The legacy dispatcher retains request and fallback ownership for every PR, including the canary. The existing `REVIEWER_APP_PRS` selection remains independent. Confirm the automatic connector summary names the current head. The translator runs from main on connector review/comment events and a periodic reconciliation sweep for thread resolutions.
- On one pilot PR, prove P2-only approval, a P1 change request, approval after resolution (the translator approves only a head the merge gate's Codex reading passes, so a resolved P0/P1 that Codex still flags also needs the reviewer App's clearance or a fresh summary), another change request after reopening the same thread, and waiting for a fresh summary after changing the head.
- Confirm GitHub counts the App review on genuine product, sensitive, stacked and data-sync PRs before requiring native approval. Retain existing review enforcement through PR 1b and the review paths until the PR 2b canary decision. Keep the legacy scheduled model reviewers off for the canary, as they are today, and leave their code available for rollback. Verify automatic review coverage before retiring the legacy request scheduler.

The translator uses the existing reviewer App installation. No ruleset or repository settings are changed by PR 2a.

## Automatic review wait and recovery (#2414)

The legacy scheduler reads the authenticated Codex summary's `codex-review-state` marker. A queued or running review, or a usable completed review, at the current head suppresses the initial explicit request. A missing, unreadable or older-head review, or a completed review that the evaluator still reports as pending, receives a 30-minute grace period starting at the successful CI run's completion time. After that period, the scheduler can post one recovery request for that head. The existing timeout and quota fallback after an explicit request remains in place. A trusted Codex quota reply since the current head's CI run began can trigger the configured fallback immediately.

The merge gate continues to require the same usable review evidence and applies the same finding and fallback rules. After a day of observed automatic review coverage, remove the recovery request path in a follow-up.
