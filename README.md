<div align="center">

<a href="https://modelplan.ai"><img src="docs/assets/banner.jpg" alt="ModelPlan: every AI coding quota at a glance" width="100%"></a>

**Every AI coding quota at a glance, right from your Mac menu bar, and which model and effort is worth spending it on.**<br>
A quota cockpit for Claude Code, Codex, Gemini CLI, Cursor, ZCode and more, built on public data you can check at [modelplan.ai](https://modelplan.ai).

[![Release](https://img.shields.io/github/v/release/modelplan/modelplan?style=flat-square&color=df604c&label=release)](https://github.com/modelplan/modelplan/releases)
[![macOS 15+](https://img.shields.io/badge/macOS-15%2B%20·%20Apple%20silicon-8fa3b0?style=flat-square)](docs/install-beta.md)
[![CI](https://img.shields.io/github/actions/workflow/status/modelplan/modelplan/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/modelplan/modelplan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-d4b994?style=flat-square)](LICENSE)
[![Website](https://img.shields.io/badge/modelplan.ai-live-f0a35e?style=flat-square)](https://modelplan.ai)
[![Stars](https://img.shields.io/github/stars/modelplan/modelplan?style=flat-square&color=f6d38a)](https://github.com/modelplan/modelplan/stargazers)

[Mac app](#the-mac-app) · [Only in ModelPlan](#only-in-modelplan) · [Website](#modelplanai) · [Plugins and Skill](#inside-your-coding-agent) · [Privacy](#how-it-works-and-privacy) · [FAQ](#faq) · [简体中文](README.zh-CN.md)

</div>

<!-- GIF 1 (after test build 10): menu bar icon → cockpit opens → engine table, one cell turns red ("est. run-out"), a nozzle glows -->

> [!NOTE]
> **Mac beta: unsigned test build.** macOS 15 or later on Apple silicon. It is not yet signed or notarized by Apple, so the first launch needs one extra step in System Settings: [install guide](docs/install-beta.md) · [download page](https://modelplan.ai/download). Signed builds that update themselves come later.

## The Mac app

ModelPlan lives in your menu bar. Click the icon and the **cockpit** opens: one engine per subscription, one fader per model.

- **Every quota in one table (the engine table).** Each subscription gets a column with its 5-hour, weekly and extra limits side by side (scoped windows such as MCP or Opus are named), each with its reset countdown. It stays quiet while you have enough, and turns red only when a window may run out before it resets. A glowing nozzle shows which tool is working right now.
- **The Quota Widget on your screen edge.** A row of rings, one per subscription, docks beside your work, so you see your quota without opening anything. Point at a ring and it magnifies; click it for a card with every window and its reset time. Drag the widget to the left, right or bottom edge and it snaps there; pick size S, M or L, or let it fold into a thin sliver that still shows a used-up plan in red.
- **Alerts you can trust.** The alert lamp flashes when a window is about to run out, when a vendor announces or confirms a quota reset, or when a reserve expires. Press it for the list.
- **Connects to the tools you already use.** It detects Codex, Claude Code, Gemini CLI, Cursor, ZCode and more on your Mac, and reads each one only after you allow it.

<!-- GIF 2 (after test build 10): quota widget at the screen edge: a ring drains and turns red, hover magnifies, the card opens, drag and snap to another edge, fold into the sliver -->

## Only in ModelPlan

### Try an effort before you commit

Each fader is a model you use, with its ★ recommended effort engraved beside it. Push a fader one step and the main screen shows what that step adds in ability and multiplies in cost and time. It is a local comparison: your running session is never changed. Press the model's name for its effort page, every effort side by side, Fast included.

<!-- GIF 3 (after test build 10): push a fader one detent, the screen updates ± ability, × cost, × time; press the name strip, the effort page opens -->
<img src="docs/assets/effort-en.webp" alt="Effort console: ability, cost and task time at every effort, with Fast" width="100%">

### A 3D launch field of every model

The porthole shows the fleet: every rocket is a published model, ranked by ability and cost at its ★ effort. Click the porthole and the 3D launch field opens across most of your screen. Switch between your models and all of them, search, and fly in to any rocket. The same field is the front page of [modelplan.ai](https://modelplan.ai).

<!-- GIF 4 (after test build 10): click the porthole, the 3D launch field opens, the camera turns, fly in to one rocket -->
<img src="docs/assets/launch-en.webp" alt="Launch field: every model climbs to its ability at its recommended effort" width="100%">

### Calendar and official reset news

A 7-day calendar for every subscription: 5-hour, weekly and monthly resets, peak and off-peak hours, when you are expected to run out, and when a reserve expires. When a vendor announces a quota reset, it shows up as announced, then confirmed, and a banked extra reset lands in your reserve. Each subscription column also carries a 24-hour strip of what comes next.

<!-- GIF 5 (after test build 10): calendar page: an official reset turns from announced to confirmed, peak and off-peak bands, est. run-out marker -->

### Where your usage went

The main screen keeps the rest: usage and cost for today, 7 or 30 days, as bars or an hour-by-day heatmap; the models you use and their share (Models page); and a breakdown by project and session.

## Without the app

### modelplan.ai

No install: the launch field, a leaderboard at each model's ★ effort, the [effort console](https://modelplan.ai/effort), [coding plans](https://modelplan.ai/plans) by maker and price, and the [off-peak and reset calendar](https://modelplan.ai/windows). Everything the app shows about models and plans comes from this public, checkable publication.

<img src="docs/assets/engine-en.jpg" alt="Which engine: ability against cost; the gold line joins the models worth picking" width="100%">

Build on it: a read-only API with no key ([OpenAPI](https://modelplan.ai/openapi.json)), [llms.txt](https://modelplan.ai/llms.txt) for agents, and the reset calendar as [ICS](https://modelplan.ai/calendar.ics).

### Inside your coding agent

Plugins for Claude Code and Codex, and a Skill for any agent, bring the same advice into the session, on macOS and Linux. The app's Settings can install the plugins for you.

<details>
<summary><b>Claude Code plugin</b>: the Skill, <code>/modelplan:*</code> commands and an optional status line</summary>

```text
/plugin marketplace add modelplan/modelplan
/plugin install modelplan@modelplan
```

The plugin fetches its own `modelplan` CLI (a pinned, checksum-checked release) in the background; `/modelplan:setup` checks each part. Commands: `/modelplan:plan`, `/modelplan:effort`, `/modelplan:lineup`, and `/modelplan:statusline` for the status line (it asks before changing your settings). [More](claude-code/)

<img src="docs/assets/statusline-en.png" alt="Claude Code status line: live effort, 5-hour and weekly quota, reset countdown and a hint">

</details>

<details>
<summary><b>Codex plugin</b>: the Skill plus a GPT effort dashboard</summary>

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

Ask Codex to *"Open the ModelPlan dashboard"*. Needs Node.js 22+, found automatically when Codex has one. [More](codex/)

<img src="docs/assets/codex-en.jpg" alt="ModelPlan dashboard in Codex">

</details>

<details>
<summary><b>Skill</b>: for Cline, Amp and 15+ other agents</summary>

```sh
npx skills add modelplan/modelplan
```

Then ask your agent: *"Which model and effort should I use for this refactor?"* or *"My 5-hour window resets in 40 minutes, should I step up?"* To install by hand, copy [`skills/model-plan`](skills/model-plan/) into your agent's skills directory; it needs only a shell and anonymous HTTPS.

</details>

<details>
<summary><b>modelplan CLI</b> (advanced): a single static binary for macOS and Linux</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh
modelplan lineup --dev anthropic
modelplan quota
```

The app and the plugins bundle it, so most people never install it directly. Lineups, effort ladders, quota, advice, local usage history and opt-in readers for more plans: [cli/README.md](cli/).

</details>

## How it works and privacy

```mermaid
flowchart LR
  S["Public sources<br/>benchmarks · vendor pages · plan pages · reset news"] --> P["ModelPlan publication<br/>verified, content-hashed, rebuilt every few hours"]
  P --> W["modelplan.ai"]
  P --> A["Read-only API<br/>/v1/client · llms.txt"]
  A --> C["modelplan CLI"]
  A --> K["Skill"]
  C --> M["Mac app<br/>cockpit · widget · calendar"]
  C --> CC["Claude Code and Codex plugins"]
  Q["Your coding tools' sign-ins and logs<br/>(read on your Mac, after you allow each)"] --> C
```

Rankings, ★ efforts and multipliers come from the publication; no client computes its own. Formulas and sources: [METHODOLOGY.md](METHODOLOGY.md).

- **Your readings stay on your Mac.** Quota, usage history and settings are kept locally and never uploaded.
- **Sign-ins go nowhere new.** Each tool is read only after you allow it, and its credentials are sent only to that tool's own provider, never to ModelPlan.
- **Public data comes in anonymously.** No account, no telemetry.
- **Advice only.** It never switches your model or effort for you.

Details: [modelplan.ai/privacy](https://modelplan.ai/privacy).

## FAQ

<details>
<summary><b>Is the Mac app signed?</b></summary>

Not yet. The current beta is an ad-hoc signed test build that Apple has not notarized, so macOS asks you to approve the first launch in System Settings > Privacy & Security; the [install guide](docs/install-beta.md) walks through it. Signed and notarized builds with automatic updates come later. The app needs macOS 15 or later on Apple silicon.

</details>

<details>
<summary><b>Windows or Linux?</b></summary>

The app is macOS only, and Windows is not supported. On Linux, use the Claude Code or Codex plugin, the Skill or the CLI.

</details>

<details>
<summary><b>What is the ★ recommended effort?</b></summary>

For each model, the native effort (Low, Medium, High, XHigh, Max…) with the best balance of ability, cost and task time. Higher efforts are shown with what they add and cost, so you can decide when a task deserves them. It is not always the top effort or the vendor's default: cheap models often get higher efforts than expensive ones because one step up costs cents rather than dollars. See [Methodology](METHODOLOGY.md).

</details>

<details>
<summary><b>Where do the numbers come from, and how fresh are they?</b></summary>

Ability comes from public benchmarks on one scale; cost is the API cost of one reference coding task at official prices; time comes from public task timings, estimated and marked where missing. Plans and reset news come from official pages and announcements. A new publication is built and verified every few hours, and every surface shows when it was published.

</details>

<details>
<summary><b>Which models, plans and tools are covered?</b></summary>

Current coding models from Anthropic, OpenAI, Google, xAI, Zhipu, Moonshot (Kimi), Xiaomi, MiniMax, Meta, Alibaba, DeepSeek and others, and their coding plans: the live list is on [modelplan.ai](https://modelplan.ai). Quota readers cover Codex, Claude Code, Gemini CLI, Cursor, ZCode and more; [docs/readers](docs/readers/) describes each one.

</details>

<details>
<summary><b>Will it change my model or effort?</b></summary>

Never. It advises; you switch. Trying an effort on a fader is a local comparison and leaves your session alone.

</details>

## Repository

| | Directory | What it is |
| --- | --- | --- |
| **Mac app** | [`desktop/`](desktop/) | The menu bar cockpit, quota widget and calendar |
| Claude Code plugin | [`claude-code/`](claude-code/) | The Skill, `/modelplan:*` commands, an optional status line and a prompt hook that shows you new hints and gives Claude a factual line only when a window will not last to its reset |
| Codex plugin | [`codex/`](codex/) | The Skill and a GPT effort dashboard with your Codex quota and public reset notices |
| Skill | [`skills/model-plan/`](skills/model-plan/) | Model and effort choice for any agent with Skills |
| `modelplan` CLI | [`cli/`](cli/) | The shared engine: publication reader, quota readers, local history |
| Open data | [`data/`](data/) | The reviewed data behind the site: plan tiers, prices, quota metering, calendars, model identities and effort policies |
| Methodology | [`METHODOLOGY.md`](METHODOLOGY.md) | How ability, cost, time and the ★ effort are worked out, and the sources |

## Contributing

Trying the Mac beta? [Send beta feedback](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml). Wrong price, quota or reset? [Report a data problem](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml); the **Report** links on modelplan.ai fill in the page and item for you. Bugs, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Release notes are in [CHANGELOG.md](CHANGELOG.md).

If ModelPlan saves you quota or money, a ⭐ helps others find it.

[![Star History Chart](https://api.star-history.com/svg?repos=modelplan/modelplan&type=Date)](https://star-history.com/#modelplan/modelplan&Date)

## License

Code: [MIT](LICENSE). Open data: [per-file licenses](data/LICENSE), crediting ModelPlan; the new original-data publication uses CC BY-SA 4.0, historical CC BY 4.0 grants remain valid, and third-party figures keep their sources' terms. The official desktop visuals in [`desktop/official-visuals/`](desktop/official-visuals/) are under their own [reserved license](desktop/official-visuals/LICENSE.md), not MIT; branding is separate too: [licensing map](LICENSING.md). ModelPlan is independent and not affiliated with any model vendor; vendor names and marks belong to their owners.
