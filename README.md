<div align="center">

<img src="desktop/official-visuals/readme/logo-512.webp" alt="" width="72">

# ModelPlan

### Don't run out mid-task. Don't let quota go to waste.

Track the quota of all your AI coding tools in one Mac panel.<br>See when you'll run out, which effort to use, and when your quota resets.

<a href="https://modelplan.ai/download?lang=en"><img src="desktop/official-visuals/readme/button-download-en.png" alt="Download the Mac beta" height="52"></a>&nbsp;&nbsp;<a href="https://modelplan.ai"><img src="desktop/official-visuals/readme/button-site-en.png" alt="Open modelplan.ai" height="52"></a>

<sub>Free and open source · macOS 15+ · Apple silicon · notarized by Apple</sub>

[![CLI release](https://img.shields.io/github/v/release/modelplan/modelplan?style=flat-square&color=df604c&label=CLI)](https://github.com/modelplan/modelplan/releases)
[![Code: MIT](https://img.shields.io/badge/code-MIT-444?style=flat-square)](LICENSE)
[![Stars](https://img.shields.io/github/stars/modelplan/modelplan?style=flat-square&color=444)](https://github.com/modelplan/modelplan)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="desktop/official-visuals/readme/hero-dark-en.webp">
<img src="desktop/official-visuals/readme/hero-en.webp" alt="The Deck, Glance and Quota Bar, showing the remaining quota of four subscriptions" width="100%">
</picture>

https://github.com/user-attachments/assets/a1172216-fa5e-420c-9890-cb82da6d4cb9

<sub>The film and the app pictures use demo data and show the look of the next version.</sub>

[Features](#what-it-watches-for-you) · [Website](#no-app-needed) · [Install](#install) · [Privacy](#privacy) · [FAQ](#faq) · [简体中文](README.zh-CN.md)

</div>

## What it watches for you

<table>
<tr>
<td width="50%" valign="top">

<img src="desktop/official-visuals/readme/quota-en.webp" alt="At this pace, the weekly quota runs out around 05:30 on Friday, and the time tape breaks there" width="100%">

### Running out on Friday?<br>Know it on Wednesday.

ModelPlan estimates from your recent usage when you'll run out. An exclamation mark appears if your quota won't last until the next reset.

</td>
<td width="50%" valign="top">

<img src="desktop/official-visuals/readme/knob-en.webp" alt="The knob points to the recommended effort; the screen shows the change in ability, cost and speed" width="100%">

### The right effort,<br>marked ★

The recommended effort balances ability, cost and time. Turn the knob to compare effort levels. It only compares and never changes your tools' settings.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<img src="desktop/official-visuals/readme/reset-en.webp" alt="A diamond on the time tape: announced reset Sat 16:00, unconfirmed" width="100%">

### Announced resets<br>show up on your panel

When a vendor announces an early reset for your plan, the time tape marks it with the time and "unconfirmed". If it covers your account, you can use what's left today.

<sub>The post in the picture is a [public announcement](https://x.com/thsottiaux/status/2134162240869916889) on X by Tibo from OpenAI's Codex team. The quota and dates are demo data.</sub>

</td>
<td width="50%" valign="top">

<img src="desktop/official-visuals/readme/usage-en.webp" alt="The Usage page: daily tokens over seven days, 113M in total" width="100%">

### Where your<br>tokens went

Switch between today, 7 days and 30 days. See usage by day, model, project and session.

</td>
</tr>
</table>

### Four keys, four answers

- **Quota**: how much is left, whether it will last until the reset, and how much you used today.
- **Usage**: tokens by day and model, for today, 7 days or 30 days.
- **Where**: which session, project and tool the tokens went to.
- **Models**: your models side by side at their ★ recommended effort, by ability, cost and speed, also in 3D.

### One time tape for what comes next

Drag it forward to see which subscriptions will still have quota at that moment, when each one runs out and when it resets. Announced resets are marked on it. During a plan's peak hours, its bar is hatched on the Quota Bar and in Glance, and the hover card says when the peak ends.

### Three views

- **Quota Bar**: a small widget at the edge of your screen, with up to eight tiles.
- **Glance**: opens from the menu bar and shows up to eight subscriptions at once.
- **Deck**: the full panel, with all four pages, the time tape and the knob.

Choose silver or black, or match your Mac's appearance.

## No app needed

[modelplan.ai](https://modelplan.ai) is free, with no sign-up.

<a href="https://modelplan.ai"><img src="desktop/official-visuals/readme/rockets-en.webp" alt="The 3D rocket ranking on modelplan.ai: one rocket per model, higher means more capable" width="100%"></a>

Each rocket is a model at its ★ recommended effort. The higher it flies, the more capable the model.

- [Compare](https://modelplan.ai/compare) — Ability, cost and time, side by side
- [Plans](https://modelplan.ai/plans) — Prices and quotas for coding plans
- [Quota timetable](https://modelplan.ai/windows) — Peak hours, off-peak offers and resets, with a calendar you can subscribe to
- [Chronicle](https://modelplan.ai/chronicle) — How model capabilities have changed

**We maintain the data ourselves.** One public dataset covers model ability, recommended efforts, plan prices and reset rules. It is updated every few hours, and every number links to its source. [How it works](METHODOLOGY.md)

## Install

1. [Download the Mac beta](https://modelplan.ai/download?lang=en): on the release page take the file ending in `arm64.zip`, open it and drag **ModelPlan** to Applications.
2. Open it. The app is signed with a Developer ID and notarized by Apple, so there are no system settings to change. ModelPlan tells you when an update is available, and you choose when to install it.
3. The first launch lists the subscriptions it finds on your Mac and asks about each one. Allow the ones you want; you can change this later in Settings.

<details>
<summary><b>Use it in your terminal or coding agent</b></summary>

Let your agent know how much quota is left, when it resets and which effort fits:

```sh
npx skills add modelplan/modelplan
```

Just the command-line tool:

```sh
curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh
```

More: [CLI](cli/) · [Claude Code](claude-code/) · [Codex](codex/)

</details>

## Something wrong? Tell us

- [Something does not work](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml)
- [A price, a quota or a reset is wrong](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml)
- [I have an idea](https://github.com/modelplan/modelplan/issues/new?template=feature.yml)

Questions are welcome in [Discussions](https://github.com/modelplan/modelplan/discussions/categories/q-a). See [what others have reported](https://github.com/modelplan/modelplan/issues?q=is%3Aissue+label%3Auser-report).

## Privacy

- **We never receive your usage.** Quota, usage and settings are stored on your Mac. Some of it leaves your Mac only in two cases, both your choice: the GitHub feedback form includes versions, enabled tools and error codes, and the agent plugins tell your coding agent how much quota is left.
- **You decide what it reads.** After a new install, ModelPlan reads nothing until you allow it, one tool at a time. Credentials go only to that tool's own vendor.
- **No account, no telemetry.**
- **Advice only.** It never switches your model or effort.

[Full details](https://modelplan.ai/privacy)

## FAQ

<details><summary><b>Is it really free?</b></summary>

Yes. The code is open source under MIT; the app's official visuals have [a separate license](LICENSING.md). The website and the API need no sign-up.

</details>
<details><summary><b>Which tools does it support?</b></summary>

Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, ZCode (GLM), Kimi Code, Antigravity and more. [Full list and how each is read](docs/readers/)

</details>
<details><summary><b>How is the ★ effort chosen?</b></summary>

We use public benchmarks to find the effort that best balances ability, cost and time for each model. For higher efforts you see the gain and the extra cost, and decide whether the task is worth it. [Methodology](METHODOLOGY.md)

</details>
<details><summary><b>Can I use the data?</b></summary>

Yes, without a key: [API](https://modelplan.ai/openapi.json) · [llms.txt](https://modelplan.ai/llms.txt) · [calendar](https://modelplan.ai/calendar.ics). Each open data file has [its own license](data/LICENSE); the API has [separate terms](https://modelplan.ai/api-terms.md).

</details>

## Contributing

Pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

If it saves you some quota, a ⭐ helps others find it.

## License

Code: [MIT](LICENSE). Open data: [per-file licenses](data/LICENSE). Official visuals: [rights reserved](desktop/official-visuals/LICENSE.md). [Licensing map](LICENSING.md). ModelPlan is independent and not affiliated with any model vendor. Vendor names and marks belong to their owners.
