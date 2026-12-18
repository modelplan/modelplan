# Main train scope shadow

The `shadow-scope` job records a JSON plan for the actual train SHA against the protected `green` branch. It runs independently of the existing Mac and Linux legs. Plans have three possible scopes:

- `inert` proposes cheap checks for an enumerated list of documentation paths.
- `affected` proposes cheap checks, the mapped Mac families and native smoke (app smoke and native headless).
- `full` proposes the existing train. Dispatches, unknown paths, sensitive changes, missing or uncertain ancestry, empty diffs and a new UTC day relative to the baseline commit all select full.

The initial path allowlist is intentionally small. The plan is a prediction. The existing exact-SHA `train-ok` proof still decides green, including after a predicted inert or affected run. There is no activation setting in this change.

## Compare a replay or live shadow

On a machine with the full main history and access to Actions records, export a JSON object with `initialGreen` (the verified green SHA immediately before the replay window, or null if unavailable) and `records` (all main train runs in chronological start order). Each record contains `run` (GitHub workflow run record), `jobs` (all jobs from its current attempt), and optionally `carried` (all earlier attempt jobs). Include superseded and cancelled runs. For a live comparison, optionally include `plan` (the JSON logged by the shadow job at that run and attempt). Use a seven-day window for the historical comparison.

Run `node scripts/train/scope-report.mjs records.json` from the full checkout. The Markdown report compares failures against the proposed families, including logical steps of shared Mac jobs and owner fallbacks. Unclassified failures need manual review. Replay advances its baseline only on a passing exact-SHA train verdict with complete job evidence and a known completion timestamp. A missing baseline selects full. Any misses require reviewing the affected family before a separate activation decision. A report from incomplete records cannot establish that there were zero misses.
