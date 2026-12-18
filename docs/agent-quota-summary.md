# Agent-facing quota summaries

## Before the change

The Codex plugin calls `modelplan quota --json`, picks the first Codex account, filters other accounts by `native:` and `codexbar:` source prefixes, caps their number and windows, and repairs missing thread attribution. It labels an account present as `ok` even if its source is unavailable. The dashboard and tool text use the account's raw stale flag and separately evaluate window age. This can omit additional accounts and retained/unavailable rows.

The Skill prefers the CLI's quota report and otherwise runs `scripts/quota.py`, which independently reads Codex logs, Claude status-line snapshots and local declarations. It independently chooses windows, computes age, pace and headroom, and assigns thread ownership. Its legacy consent fence refuses harness reads when it cannot apply the CLI's choices. It cannot represent managed account routes or the engine's row classifier and retention deadlines.

The app uses the shared backend's `rows.Build` projection, which combines admitted routes, account bindings, window deadlines and row states. The quota report alone cannot express all of these facts. Agent summaries need that projection, with local-only identifiers and non-quota activity omitted, and need an explicit unavailable result when the engine cannot answer.

## Shared summary

`modelplan agent-quota --json` uses the app-server constructor in read-only, offline mode and publishes under its consent generation fence. The Codex tool and Skill consume the same row payload. The summary preserves the engine's membership, account grouping, routes, values and display verdicts without publishing account locators or session activity. No CLI, an older CLI, or a failed engine results in unavailable quota. The existing raw `quota` command, advice commands and hint consent rules retain their contracts. The shipped CLI pin requires a subsequent release containing `agent-quota` before published plugin installations can use this command.

Assumption: the disclosure reads “Automatic hints share a quota summary with the coding agent.”
