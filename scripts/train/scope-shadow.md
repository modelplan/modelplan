# Main train scope planner

`TRAIN_SCOPE_PLANNER` is the single activation variable. Only the exact string `on` activates selection. Unset and other values run every existing full train leg; the independent shadow job records the proposed scope. When active, the plan job logs the selection and its exact-SHA job record carries the selected scope. Missing planning output defaults to full.

- `inert` runs the hosted repository checks for enumerated documentation changes.
- `affected` runs the hosted repository and CI checks, the mapped Claude Code macOS check, and the desktop native smoke workloads (app smoke, cockpit SPI and native headless).
- `full` runs all existing legs. Dispatches, unknown paths, sensitive changes, missing or uncertain ancestry, empty diffs and a new UTC day relative to the verified baseline commit all select full. The first train on a new UTC day is full; on a day without a push a main dispatch can request the daily full train.

The scoped outcome is published as `train-scoped` success or failure, with a neutral `train-ok` and `green` unchanged. Only the existing full exact-SHA proof can authorize a build or advance green. A release/build request or candidate reservation must dispatch `train.yml` on `main` and wait for the full proof at its reserved SHA before requesting a build. The public build-check command already requires that proof and rejects a scoped or superseded run. A request arriving after a scoped push needs a new full dispatch; the dispatcher must verify its SHA before consuming it.

The initial path allowlist is intentionally small. The committed `scope-forced-full.json` is an array of logical family keys, empty by default. A recorded miss forces the entire train full conservatively, including that family; malformed or missing policy also forces full. Keep the array until the missed coverage has been corrected and replayed.

## Compare a replay or live shadow

On a machine with all main history and access to Actions records, export a JSON object with `initialGreen` (verified green SHA immediately before the replay window, or null if unavailable) and `records` (all main train runs in chronological start order). Each record contains `run` (GitHub workflow run record), `jobs` (all jobs from its current attempt), and optionally `carried` (all earlier attempt jobs). Include superseded and cancelled runs. For live comparison, optionally include `plan` (the JSON logged by the shadow or plan job at that run and attempt). Use a three-day window for the historical comparison.

Run `node scripts/train/scope-report.mjs records.json` for Markdown, or `node scripts/train/scope-report.mjs records.json --json` for an object with `rows`, `forcedFullFamilies`, `missedFamilies` and `unclassifiedFailures`. The replay worker may also import `replay`, `compare`, `report` and `comparisonSummary` directly. Each row retains `run`, `sha`, `plan`, `misses`, `unknown` and `state`. The comparison includes logical steps of shared Mac jobs and owner fallbacks. Unclassified failures need manual review. Replay advances its baseline only on a passing exact-SHA full train verdict with complete job evidence and a known completion timestamp. A missing baseline selects full. Review complete input, every miss and unclassified failure before activation; a report from incomplete records cannot establish that there were zero misses.
