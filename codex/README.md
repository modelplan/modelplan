# ModelPlan for Codex

[中文](README.zh-CN.md)

Ask Codex which model and effort to use, what a step up costs, or when your quota resets. The `model-plan` skill answers in text using the pinned CLI, published comparisons and local quota readings. The `setup` skill checks the installation. The plugin supports macOS and Linux.

## Install

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

## Before allowing the hook

Automatic hints are on by default. The prompt hook runs `sh "$PLUGIN_ROOT/hooks/modelplan-quota-hints.sh" --fetch-pinned-cli`. When the pinned modelplan CLI is missing, it downloads the archive for your system and CPU in the background from [ModelPlan GitHub releases](https://github.com/modelplan/modelplan/releases). It checks the SHA-256 in [cli-pin.json](cli-pin.json) before saving the executable in `~/.cache/modelplan-cli/<version>/modelplan`.

Set `MODELPLAN_PLUGIN_CLI=off` in Codex's environment before launch to disable downloads and use an installed CLI. To silence hints and stop automatic downloads, ask ModelPlan setup to turn hints off. It runs `sh "<plugin root>/hooks/automatic-hints.sh" off` and checks `status`. Use `on` to restore hints. The choice persists in `~/.config/modelplan/codex/automatic-hints`.

In the desktop app, open the hook icon next to the input. In the CLI, use `/hooks`. Review and allow UserPromptSubmit from `modelplan-codex@modelplan`. The first prompt can start the download. Once it finishes, start a new conversation for the task-start brief. Ask “Check ModelPlan setup” to see the CLI and last hook result.

The brief gives Codex the model lineup and effort ladder. When you send a message, the prompt hook shows you any new quota notice. The optional SessionStart hook adds a relevant notice to the model’s context after compaction or resume. The optional PreToolUse hook warns about low quota before Codex spawns a subagent. Set `MODELPLAN_TASK_BRIEF=off` to disable the brief and both optional hooks. The plugin leaves model, effort, Fast and credit redemption to you.

The CLI reads local session quota and can ask Codex for account windows using Codex's own login. Set `MODELPLAN_CODEX_ACCOUNT=off` to use logs alone or `MODELPLAN_HISTORY=off` to stop recording local history.

## Update

```sh
codex plugin marketplace upgrade modelplan
codex plugin add modelplan-codex@modelplan
```

After updating from 0.15, review the changed prompt command once as described above. Open a new conversation.

## Uninstall

```sh
codex plugin remove modelplan-codex@modelplan
codex plugin marketplace remove modelplan
```

The CLI cache is shared with Claude Code. The public data cache is shared with the CLI.

[MIT license](../LICENSE)
