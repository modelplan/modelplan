<div align="center">

# ModelPlan

**Your AI coding quota cockpit**<br>
See your remaining quota, reset times and model efforts on your Mac, and decide what to run next using checkable public data.

[![Release](https://img.shields.io/github/v/release/modelplan/modelplan?style=flat-square&color=df604c&label=release)](https://github.com/modelplan/modelplan/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/modelplan/modelplan/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/modelplan/modelplan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-d4b994?style=flat-square)](LICENSE)
[![Data: CC BY 4.0](https://img.shields.io/badge/data-CC%20BY%204.0-d4b994?style=flat-square)](data/)
[![Website](https://img.shields.io/badge/modelplan.ai-live-f0a35e?style=flat-square)](https://modelplan.ai)
[![Stars](https://img.shields.io/github/stars/modelplan/modelplan?style=flat-square&color=f6d38a)](https://github.com/modelplan/modelplan/stargazers)

[Quota cockpit](#quota-cockpit) · [Website](#website) · [Plugins](#plugins) · [Skill](#skill) · [Quick start](#quick-start) · [How it works](#how-it-works) · [FAQ](#faq) · [简体中文](README.zh-CN.md)

</div>

## Quota cockpit

The ModelPlan Mac app (beta) brings your coding tools' quota, models and efforts together in one dashboard. It reads verified public data and processes personal quota and usage history on your machine.

### Quota widget

Glance at connected tools' quota windows, remaining allowance and reset times. Open the full panel to see sessions and local activity. You authorize reads that require permission, and missing or unsupported quota stays unknown.

<!-- GIF slot: quota widget; demo data only; neutral grey backdrop. -->

### Effort comparison

Compare ability, reference coding task cost and task time across a model's native reasoning efforts. The ★ marks the recommended effort. See the gain and cost of stepping up and compare modes such as Fast where supported. ModelPlan advises and you decide when to switch.

<!-- GIF slot: effort comparison; demo data only; neutral grey backdrop. -->

### Launch field

In the official app, explore the model lineup by ability at each model's ★ recommended effort. The launch field uses public model data, and the effort comparison helps you choose a configuration for your task.

<!-- GIF slot: launch field; demo data only; neutral grey backdrop. -->

### Calendar and official reset news

See regular quota resets, known peak and off-peak periods, and extra quota resets announced by vendors on the calendar. Official announcements are distinguished from personal quota windows and estimated run-out times, so you can plan your next stretch of work.

<!-- GIF slot: calendar and official reset news; demo data only; neutral grey backdrop. -->

**[Download the Mac beta](https://modelplan.ai/download)** · [Installation guide](docs/install-beta.md) · [Desktop source](desktop/)

Requires Apple silicon and macOS 15 or later. The Mac beta is signed with Developer ID and notarized by Apple. ModelPlan checks for updates automatically by default and asks before installing them.

## Website

Explore models and coding plans at [modelplan.ai](https://modelplan.ai) without installing the app. Models are ranked at their own ★ recommended efforts, with ability, reference task cost and time side by side. Compare other efforts, supported Fast / Ultrafast modes, and vendor plan prices, quotas, off-peak periods and reset news. See the [methodology](METHODOLOGY.md) for the data, calculations and sources.

## Plugins

The Claude Code and Codex plugins bring ModelPlan into your coding sessions. They bundle the Skill and fetch a pinned CLI for automatic hints and on-demand questions. Automatic hints can be turned off.

<details>
<summary><b>Claude Code plugin</b>: the Skill, <code>/modelplan:*</code> commands and a status line</summary>

```text
/plugin marketplace add modelplan/modelplan
/plugin install modelplan@modelplan
```

The plugin fetches its own `modelplan` CLI (a pinned release, checksum-checked) in the background, so there is nothing else to install or upgrade; `/modelplan:setup` checks each part. Commands: `/modelplan:plan`, `/modelplan:effort`, `/modelplan:lineup`, and `/modelplan:statusline` to add the status line (asks before changing your settings). [More](claude-code/)

</details>

<details>
<summary><b>Codex plugin</b>: text answers and automatic hints</summary>

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

Ask Codex which model and effort fit your task and remaining quota. With hints on, the prompt hook downloads the pinned modelplan CLI from GitHub Releases, checks its SHA-256 and caches it in `~/.cache/modelplan-cli`. Set `MODELPLAN_PLUGIN_CLI=off` to disable downloads.

Allow UserPromptSubmit from `modelplan-codex@modelplan` using the hook icon next to the input or `/hooks`. To update, run `codex plugin marketplace upgrade modelplan` and repeat the plugin add command. Review the changed hook once and open a new conversation. [Setup and updates](codex/)

</details>

## Skill

**The Skill** works in Claude Code, Codex, Cline, Amp and other agents with Skill support:

```sh
npx skills add modelplan/modelplan
```

Then ask your agent: *"Which model and effort should I use for this refactor?"* or *"My 5-hour window resets in 40 minutes, should I step up?"*

<details>
<summary><b>Skill by hand</b></summary>

Copy [`skills/model-plan`](skills/model-plan/) into `~/.claude/skills/model-plan` or your agent's skills directory. It needs only a shell and anonymous HTTPS.

</details>

## Quick start

Use the [Mac app](#quota-cockpit), [plugins](#plugins) or [Skill](#skill) independently as needed. See the [product surfaces guide](docs/product-surfaces.md). Terminal users and integrations can also install the CLI directly.

<details>
<summary><b>modelplan CLI</b>: a single static binary for macOS and Linux</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh
modelplan lineup --dev anthropic
```

With Go: `go install github.com/modelplan/modelplan/cli/cmd/modelplan@latest`. The app and plugins bundle the CLI. The standalone Skill can answer public model and effort questions without it. [More](cli/)

</details>

<details>
<summary><b>Optional CLI usage and quota connections</b></summary>

- **Gemini CLI local usage (optional).** `modelplan usage gemini enable` allows read-only tokens/model/day/session accounting from Gemini’s own local chat history. `modelplan usage gemini` displays it; `disable` stops it. No credentials or remote quota are read, and no host is called. Missing counters stay `--`.

- **Other plans (optional).** `modelplan connect zai` reads Z.ai / GLM Coding Plan usage natively, with the API key you keep in `Z_AI_API_KEY` (`--region bigmodel-cn` for open.bigmodel.cn), `modelplan connect opencodego` reads OpenCode Go with `OPENCODE_API_KEY`, and `modelplan connect kiro` asks Kiro's own CLI (`kiro-cli acp`, no prompt sent; Kiro keeps its sign-in). Each key is sent only to its vendor's usage endpoint and never stored; `modelplan connections` shows which reader serves each plan. For the rest, `modelplan codexbar enable cursor zai` reads Copilot, Cursor, Z.ai / GLM, Kiro or OpenCode Go usage through the open-source [CodexBar](https://github.com/steipete/CodexBar) CLI, fetched at a pinned, checksum-checked release (macOS and Linux only). CodexBar keeps the sign-ins; this client keeps only percentages and reset times. Tell it which plan pays (`modelplan declare zhipu-global-pro legacy-v2`) and advice follows how that plan counts: on a per-request plan it never says step down, and points to the next off-peak hours instead.

`modelplan connect cursor` opts into native personal quota using Cursor’s local editor sign-in read-only. It calls private dashboard endpoints on `cursor.com` / `api2.cursor.sh`, never refreshes or stores credentials, and keeps unsupported sign-ins unknown. `--backend codexbar` explicitly selects the existing fallback. [Source paths and limitations](docs/cursor-native-quota.md).

`modelplan connect minimax` opts into plan quota using `MINIMAX_CODING_API_KEY` (or `--key-env NAME`), with `--region international` (default) or `china`. It calls only the selected region, stores no key, and leaves unsupported quota unknown. [Endpoints and privacy](docs/minimax-quota.md).

`modelplan connect copilot` opts in to monthly premium-request usage from the installed, signed-in Copilot runtime (`account.getQuota`), without starting a session or importing tokens. `modelplan disconnect copilot` disables it. If the runtime is missing or incompatible, explicitly choose the existing bridge with `modelplan connect copilot --backend codexbar`; its sign-in remains in CodexBar. `modelplan connections` discloses the runtime command, host boundary and credential handling.

</details>

## How it works

Public benchmarks, vendor pages, plan rules and news feed a verified, content-hashed publication. The Mac app, website, plugins, Skill and CLI share this data. The CLI is the app and plugins' shared data engine, reading authorized personal quota and usage data and keeping records on your machine. Rankings, verdicts and multipliers come from the publication. See [METHODOLOGY.md](METHODOLOGY.md) for formulas and sources.

**Principles:** open source (MIT) · read-only · anonymous, no account, no telemetry · quota is read on your machine only · it never switches your model or effort for you.

## FAQ

<details>
<summary><b>What is the ★ recommended effort?</b></summary>

For each model, the native effort (Low, Medium, High, XHigh, Max…) with the best balance of ability, cost and task time. Higher efforts are shown with what they add and cost, so you can decide when a task deserves them. See [Methodology](METHODOLOGY.md).

</details>

<details>
<summary><b>Why isn't ★ the top effort, or the vendor's default?</b></summary>

By design. ★ is the best-value effort among a model's own efforts; the top effort is always listed beside it, and the website can switch every model to its top effort. Cheap models often get higher efforts than expensive ones because one step up costs cents rather than dollars. Vendor defaults also weigh responsiveness and rate limits, so they are shown beside ★ as a reference, not copied. The ability score is a frozen scale (50 = the September 2026 frontier average), so it can be below 0 or above 100.

</details>

<details>
<summary><b>Where do the numbers come from, and how fresh are they?</b></summary>

Ability comes from public benchmarks (such as Artificial Analysis) on one scale; cost is the API cost of one reference coding task at official prices; time comes from public task timings, estimated and marked where missing. Plans come from official pages. A new publication is built and verified every few hours; the website and every client show when it was published.

</details>

<details>
<summary><b>Does anything about me leave my machine?</b></summary>

Clients download the public publication anonymously. Personal quota and usage records stay on your machine. Authorized quota readers may make requests to the corresponding vendor’s usage endpoint. The CLI's own records stay there too: the quota history, your measured speed, tokens per day for up to a year, and the folder names that name your projects in the desktop app (on by default). None of them is synced or uploaded. `modelplan project-labels off` hides the folder names and deletes the stored ones; `MODELPLAN_HISTORY=off` stops the records. There is no account and no telemetry.

</details>

<details>
<summary><b>Will it change my model or effort?</b></summary>

Never. It advises; you switch. Quota hints are shown to you, not your agent; the agent gets one short task-start brief per session and stays quiet about models unless the setting clearly does not fit the task.

</details>

<details>
<summary><b>Which models and plans are covered?</b></summary>

Current coding models from OpenAI, Anthropic, Google, xAI, Zhipu, Moonshot (Kimi), Xiaomi, MiniMax, Meta, Alibaba, DeepSeek, Tencent and others, and their coding plans. The live list is on [modelplan.ai](https://modelplan.ai) and in [`/v1/client`](https://modelplan.ai/v1/client).

</details>

<details>
<summary><b>Can I use the data in my own tool or agent?</b></summary>

Yes: the read-only API needs no key ([OpenAPI](https://modelplan.ai/openapi.json)), agents can start from [llms.txt](https://modelplan.ai/llms.txt), and the off-peak and reset calendar is available as [ICS](https://modelplan.ai/calendar.ics).

</details>

## Repository

| | Directory | What it is |
| --- | --- | --- |
| Desktop app (preview) | [`desktop/`](desktop/) | A native macOS quota cockpit with a widget, effort comparison, launch field in the official edition, calendar and local sessions. Signed with Developer ID and notarized by Apple |
| **ModelPlan Skill** | [`skills/model-plan/`](skills/model-plan/) | For any agent with Skills: model and effort choice, the multiplier for each step up, planning around your remaining quota and reset times |
| Claude Code plugin | [`claude-code/`](claude-code/) | The Skill, `/modelplan:*` commands, status line and a prompt hook that shows you new hints and gives Claude a short task-start brief once per session and a factual line only when a window will not last to its reset (re-sent after compaction) |
| Codex plugin | [`codex/`](codex/) | Model and effort advice, quota answers and automatic hints |
| `modelplan` CLI | [`cli/`](cli/) | Single static binary: `lineup`, `effort`, `models`, `quota`, `advise`, `statusline`, `sync`, `doctor` |
| Open data | [`data/`](data/) | The reviewed data behind the site: plan tiers, prices, quota metering, calendars, model identities and effort policies. Mirrored from modelplan.ai on every change, one pull request each |
| Methodology | [`METHODOLOGY.md`](METHODOLOGY.md) | How ability, cost, time and the ★ effort are worked out, and the sources |

Mac beta installation: [English](docs/install-beta.md) · [简体中文](docs/mac-beta-install.zh-CN.md).

## Contributing

Wrong price, quota, effort or news item? [Report a data problem](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml); the **Report** links on modelplan.ai fill in the page and item for you. Bugs, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Release notes are in [CHANGELOG.md](CHANGELOG.md).

If ModelPlan saves you quota or money, a ⭐ helps others find it.

[![Star History Chart](https://api.star-history.com/svg?repos=modelplan/modelplan&type=Date)](https://star-history.com/#modelplan/modelplan&Date)

## License

Code: [MIT](LICENSE). Open data: [per-file licenses](data/LICENSE), crediting ModelPlan; the new original-data publication uses CC BY-SA 4.0, historical CC BY 4.0 grants remain valid, and third-party figures keep their sources' terms. The official desktop visuals in [`desktop/official-visuals/`](desktop/official-visuals/) are under their own [reserved license](desktop/official-visuals/LICENSE.md), not MIT; branding is separate too: [licensing map](LICENSING.md). ModelPlan is independent and not affiliated with any model vendor; vendor names and marks belong to their owners.
