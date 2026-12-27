<!-- Use "Closes #<n>" once per finished issue, up to three with shared implementation and proof.
     Before readiness, ask the dispatcher to split any remaining work into its own issue.
     Use "Refs #<n>" for a mention. Check GitHub's closing links against the proof below. -->

## What and why

<!-- What changes, and which decision it helps (model, effort, plan). -->

<!-- Reader, detection, metric, widget/Dock, menu-bar or native-shell changes (areas: scripts/merge-gates/reference-map.json):
     name the reference you followed; reviewers check the change matches it
     (docs/readers/integration-standard.md section 3). A deviation needs a reason here.
     Form: Reference: <app>@<commit-or-tag> <path>  or  Reference: none (<reason, 20+ characters>)
     Reader changes (cli/internal/quota, detect, localusage, speed, consent) are enforced by the merge gate:
     also fill the two blocks below, and "none" passes only with the reference-none-ok label.
-->

Ported from:
<!-- one line per ported behaviour: - <app>@<sha> <path>:<function> -> <our path>:<function> -->
Deviations: none
<!-- reader files shared by several tools (listed under "shared" in scripts/merge-gates/reference-map.json) need no more; to bind one to a tool add: Tool: <tool>/<part>, e.g. Tool: kimi/quota. A brand-new tool: add its entry to reference-map.json first (docs/readers/integration-standard.md section 3a) -->
<!-- or one line per deviation with its reason, e.g. "- no token refresh because the app never renews credentials" -->

## Checks

- Which expected behaviour changed, and which tests, golden files or fixtures state it now ("none" when no behaviour changed):
- [ ] No local ranking: numbers and verdicts come from the publication
- [ ] Read-only, anonymous, nothing uploaded; never switches model or effort
- [ ] English and Chinese text updated together
