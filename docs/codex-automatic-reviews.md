# Codex automatic review pilot (#2357)

Owner checklist, after PR 2a lands:

- Open Codex settings, select the GitHub integration and enable automatic code reviews for `modelplan/modelplan`. Confirm the connector is installed on this repository. See the [Codex GitHub integration](https://developers.openai.com/codex/integrations/github/).
- The translator ships disabled. The coordinator can set `CODEX_TRANSLATOR_PRS` to the canary PR number (comma/space-separated PR numbers or `all` are also accepted). An unset, empty or `off` value disables translation. The legacy dispatcher retains request and fallback ownership for every PR, including the canary. The existing `REVIEWER_APP_PRS` selection remains independent. Confirm the automatic connector summary names the current head. The translator runs from main on connector review/comment events and a periodic reconciliation sweep for thread resolutions.
- On one pilot PR, prove P2-only approval, a P1 change request, approval after resolution, another change request after reopening the same thread, and waiting for a fresh summary after changing the head.
- Confirm GitHub counts the App review on genuine product, sensitive, stacked and data-sync PRs before requiring native approval. Retain existing review enforcement through PR 1b and the review paths until the PR 2b canary decision. Keep the legacy scheduled model reviewers off for the canary, as they are today, and leave their code available for rollback. Verify automatic review coverage before retiring the legacy request scheduler.

The translator uses the existing reviewer App installation. No ruleset or repository settings are changed by PR 2a.
