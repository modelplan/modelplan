---
name: setup
description: Check ModelPlan setup after installation or upgrade, explain missing quota hints or task briefs, or change automatic hints at the user's request.
---

Run `sh "<plugin root>/hooks/setup-status.sh"` and report the plugin, CLI, hook and hints briefly in the user's language. Use the installed plugin containing this skill. The check reads local state. A hook record describes the last run on this machine across conversations. It cannot establish trust.

Before asking the user to allow the hook, explain that `UserPromptSubmit` runs `sh "$PLUGIN_ROOT/hooks/modelplan-quota-hints.sh" --fetch-pinned-cli`. With hints on, it downloads the pinned modelplan CLI archive for this macOS or Linux machine from https://github.com/modelplan/modelplan/releases in the background when missing. It checks the SHA-256 in `cli-pin.json` before storing the executable in `~/.cache/modelplan-cli/<version>/modelplan`. Set `MODELPLAN_PLUGIN_CLI=off` in Codex's environment to disable this download. Turning hints off also stops it.

Give only the next step that matches the result.

- If hints are off by choice, acknowledge that choice. If the CLI is missing, explain that nothing downloads it while hints are off. With downloads enabled, the user can turn hints on and send a message after allowing the hook, or install `modelplan` themselves. Only on request run `sh "<plugin root>/hooks/automatic-hints.sh" off` or `on` and verify with `status`. Explicit questions still work with an available CLI.
- If hints are on and the hook has never run or its definition changed, say “allow the hook in Codex”. In the desktop app use the hook icon next to the input, or use `/hooks` in the CLI. Review UserPromptSubmit from `modelplan-codex@modelplan`. The new command needs one review after upgrade. With downloads enabled, send a message after allowing the hook to start the background download if the CLI is missing. Never change trust yourself.
- If downloading is disabled and the CLI is absent, suggest using an installed modelplan CLI. If the fetch failed, give the error and suggest retrying with a message after ten minutes. For a checksum mismatch explain that the archive was rejected. For an unsupported system explain the macOS and Linux requirement.
- If the hook ran and the pinned CLI is still downloading, suggest sending the next message once ready. If computing hints failed, report the error and suggest retrying on the next message. If hints were computed, say so. A conversation may have no new notice due.

For optional other plans, report only the connections the CLI lists. Before enabling a provider, explain its local sign-in access and vendor requests, and that CodexBar, when selected, downloads a pinned, checksum-checked helper from https://github.com/steipete/CodexBar. Only after the user names providers and agrees, use the reported CLI path with `codexbar enable <ids…>` or `codexbar disable <ids…>`. Never handle credentials or change the model, effort or speed tier.
