# Codex automatic review pilot (#2357)

Owner checklist, after PR 2a lands:

- Open Codex settings, select the GitHub integration and enable automatic code reviews for `modelplan/modelplan`. Confirm the connector is installed on this repository. See the [Codex GitHub integration](https://developers.openai.com/codex/integrations/github/).
- Select a canary PR using the existing `REVIEWER_APP_PRS` switch. Confirm its automatic connector summary names the current head. The translator runs from main, on connector review/comment events and a periodic reconciliation sweep for thread resolutions.
- Check native approval for a clean review, a native change request for P0/P1, and a fresh review after a changed head. Verify that the existing Sol fallback is enabled for an exact-head quota dispatch and that the owner comment token can dispatch it. A quota reservation is written before dispatch to avoid duplicate paid reviews; inspect Actions if a dispatch fails after reservation.
- Confirm GitHub counts the App review on genuine product, sensitive, stacked and data-sync PRs before considering native approval enforcement. Retain the existing review paths until the PR 2b canary decision. Keep the legacy scheduled model reviewers off for the canary, as they are today, and leave their code available for rollback. Verify automatic review coverage before retiring the legacy request scheduler.

The translator uses the existing reviewer App installation and owner dispatch token. No ruleset or repository settings are changed by PR 2a.
