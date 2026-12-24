# Agent-facing quota summaries

`modelplan agent-quota --json` prints the app engine's quota rows for a coding agent. **The summary is shared with the coding agent that runs the command.** The Codex plugin and the Skill read it. The shipped CLI pin requires a subsequent release containing `agent-quota` before published plugin installations can use this command.

## How the plugin and Skill read quota before this

The Codex plugin calls `modelplan quota --json`, picks the first Codex account, filters other accounts by `native:` and `codexbar:` source prefixes, caps their number and windows, and repairs missing thread attribution. It labels an account present as `ok` even if its source is unavailable. The dashboard and tool text use the account's raw stale flag and separately evaluate window age. This can omit additional accounts and retained/unavailable rows.

The Skill prefers the CLI's quota report and otherwise runs `scripts/quota.py`, which independently reads Codex logs, Claude status-line snapshots and local declarations. It independently chooses windows, computes age, pace and headroom, and assigns thread ownership. Its legacy consent fence refuses harness reads when it cannot apply the CLI's choices. It cannot represent managed account routes or the engine's row classifier.

## Why it is separate from `quota`

The app uses the shared backend's `rows.Build` projection, which combines admitted routes, account bindings, window deadlines and row states. The raw `quota` report cannot express all of these facts, so a summary built from it has to decide membership, staleness and ownership a second time. `agent-quota` takes those decisions from the engine instead. The `quota` command, the advice commands and the hint consent rules keep their contracts.

## What it shows

The top level has `schemaVersion`, `status` (`ok` or `unavailable`), `reason`, `evaluatedAt` and `rows`. The rows are the engine's own, with its grouping, order and verdicts:

- each tool's name, consent state, reading state, reason and next step;
- each account's route and plan, including a plan name the user typed, and whether the reading is current, retained or missing, with its observation and freshness times and last failure code;
- usage windows with the remaining percentage, reset and expiry times;
- credit balances with their unit or currency, and reset cards with their count, expiry times and opaque ids.

Account locators, subscription references, session activity and today's token figures are removed from every account. Subscriptions hidden in the app are still listed, because hiding is not stored by the engine.

## How it reads

The command builds the app server in read-only, offline mode: it reads what is already on this machine, asks no vendor, refreshes nothing, migrates no consent data and asks for no credential. A refresh offered as a next step is therefore marked disabled (`read_only`). It publishes under the engine's consent generation fence, so a summary built before a consent change is discarded.

When the engine cannot answer, for example before the consent store exists, the output is `"status": "unavailable"`, `"reason": "engine_unavailable"` and no rows. A CLI older than this command does not know it. Either case means the quota is unavailable, not that it is empty.

Assumption: the disclosure reads “Automatic hints share a quota summary with the coding agent.”
