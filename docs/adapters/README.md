<!-- SPDX-License-Identifier: MIT -->
# Adapter bar (D540)

Every tool reader in `cli/internal` is held to one bar. The machine-readable state is [levels.json](levels.json); `scripts/tests/adapter-levels.test.mjs` keeps it honest.

## Levels

| Level | Meaning |
|---|---|
| L1 | Quota: remaining and reset for the tool's account, through a route that follows the reference app's route for the same data source. |
| L2 | Usage per model: local usage by model and day, model names resolved (no "unknown" where the record names one). |
| L3 | Sessions, project and speed: per-session and per-project views and output speed from the same local records. |

L3 is declared as three capabilities per tool in levels.json (`capabilities`): **session** (sessions and projects), **title** (a session title the tool's store states as given, never a first message) and **speed** (output speed). Each has its own evidence tests; one that is not met carries a `reason`, and the product states it as "speed: not available (<reason>)". A tool is never silently without one of the three. ZCode speed follows Tokei's two tiers: generation speed where the database records the first token (`first_token_at`, `time_to_first_token_ms`, `duration_ms`), otherwise the end-to-end time, wait included, is kept apart (`endToEnd*` sums) and never counted as generation speed.

A level is **met** when the code exists and Go tests cover it, **partial** when it works with a known hole, **missing** when absent and **n/a** when no reference app has the concept (for example quota for Qwen Code). A tool's **current** level is the highest level reached with every applicable level below it met. Each tool has two targets (D542, 2026-12-03): **v1Target** is what v1 ships with and **postV1Target** is where the tool goes next. v1 focuses on six common tools: Claude Code L3, Codex L3, ZCode L2, Antigravity L2, Kiro L2 and Copilot L2. Every other tool has v1Target equal to its current level, so it is not a v1 gap. A **v1 gap** is a tool whose current level is below its v1Target.

The independent `savedResets` entry records whether the reader reports resets the account holds, with count and expiry. It contributes to no level or target. Beside any displayed level, show a missing part and its reason. A met entry cites Go tests. A missing entry gives the reason and open issue number. An inapplicable entry names the reference app, commit and review date. The saved reset review was on 2026-12-25.

## Evidence

- Tests that use the reference app's fixtures or documented record shapes (the reference app and its pinned commit are in the row).
- For L2 and L3, one real-log run on a real install, recorded as the `proof` path of that level. **proven** is the highest level whose L2 and L3 levels carry a proof. No row has a proof yet, so build-9 claims for L2 and L3 stay "met" rather than "proven".

## Keeping levels.json current

- A new reader needs a row in the same PR: tool, target, `code` files, per-level evidence (Go test files that exist), the reference app and pin per level, and `lastUpstreamCheck`.
- Files under `quota/`, `speed/` and `tokenacct/` named like one word (`kimi.go`) are readers unless listed under `notReaders`.
- Pins come from the reference survey of 2026-12-02 and move with `reference-watch`. Update `lastUpstreamCheck` when you re-read the upstream.
- The test fails when a reader exists in code without a row, when a path in a row does not exist, or when `current`/`proven` do not follow from the level statuses.

The Go local-history source declarations live in `cli/internal/historysource` with a checked JSON mirror at `cli/internal/quota/testdata/history-sources.registry.json`. They describe exact persisted ledger keys, canonical owners, local consent scopes, source formats, accounting bases, binding evidence and supported observation capabilities. The registry checks the L2 and L3 claims above against the implementations. It supplies the importer, count discovery depths, database clear policies, activity roots and legacy parser identities. Schema-one grants stay frozen to the original scopes. The activity scanner still controls admission and interprets the signals.
