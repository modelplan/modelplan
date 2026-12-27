<div align="center">

# ModelPlan

**你的 AI 编程额度面板**<br>
在 Mac 上查看剩余额度、重置时间和模型档位，结合公开、可复核的数据决定下一步怎么用。

[![Release](https://img.shields.io/github/v/release/modelplan/modelplan?style=flat-square&color=df604c&label=release)](https://github.com/modelplan/modelplan/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/modelplan/modelplan/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/modelplan/modelplan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-d4b994?style=flat-square)](LICENSE)
[![Data: CC BY 4.0](https://img.shields.io/badge/data-CC%20BY%204.0-d4b994?style=flat-square)](data/)
[![Website](https://img.shields.io/badge/modelplan.ai-live-f0a35e?style=flat-square)](https://modelplan.ai/?lang=zh)
[![Stars](https://img.shields.io/github/stars/modelplan/modelplan?style=flat-square&color=f6d38a)](https://github.com/modelplan/modelplan/stargazers)

[额度面板](#额度面板) · [网站](#网站) · [插件](#插件) · [Skill](#skill) · [快速开始](#快速开始) · [工作原理](#工作原理) · [常见问题](#常见问题) · [English](README.md)

</div>

## 额度面板

ModelPlan Mac App（测试版）把编程工具的额度、模型和档位放在同一个面板里。客户端读取经过核验的公开数据，并在本机处理个人额度和使用记录。

### 额度小组件

随时查看已连接工具的额度窗口、剩余额度和重置时间。打开完整面板可以查看会话和本机使用记录。需要权限的读取由你授权，缺失或不支持的额度保持未知。

<!-- GIF slot: quota widget; demo data only; neutral grey backdrop. -->

### 档位对比

在同一模型的原生推理档位之间比较能力、完成参考编程任务的成本和耗时。★ 标记推荐档，可查看升档的收益和代价，支持的模型还可比较 Fast 等模式。ModelPlan 提供建议，切换由你决定。

<!-- GIF slot: effort comparison; demo data only; neutral grey backdrop. -->

### 发射场

在官方版 App 的发射场查看各模型在 ★ 推荐档下的能力排名，探索模型之间的差异。发射场使用公开模型数据，可结合档位对比选择适合任务的配置。

<!-- GIF slot: launch field; demo data only; neutral grey backdrop. -->

### 日历与官方重置消息

在日历中查看常规额度重置、已知的高峰和优惠时段，以及厂商公布的额外额度重置消息。官方公告与本机额度窗口、预计用尽时间分别显示，方便安排下一段工作。

<!-- GIF slot: calendar and official reset news; demo data only; neutral grey backdrop. -->

**[下载 Mac 测试版](https://modelplan.ai/download)** · [安装指南](docs/mac-beta-install.zh-CN.md) · [桌面端源码](desktop/)

适用于 Apple 芯片、macOS 15 或更高版本。Mac 测试版采用 Developer ID 签名，已通过 Apple 公证。ModelPlan 默认自动检查更新，安装前会征求你的同意。

## 网站

在 [modelplan.ai](https://modelplan.ai/?lang=zh) 查看模型与 Coding 套餐，即使没有安装 App 也能使用。各模型按自己的 ★ 推荐档排名，同时展示能力、参考任务成本和耗时。可以比较其他档位、支持的 Fast / Ultrafast 模式，以及各厂商的套餐价格、额度、优惠时段和重置消息。数据、计算口径和来源见[方法与来源](METHODOLOGY.zh-CN.md)。

## 插件

Claude Code 和 Codex 插件把 ModelPlan 带进编程会话，包含 Skill，下载锁定版本的 CLI，支持自动提示和手动查询。自动提示可关闭。

<details>
<summary><b>Claude Code 插件</b>：Skill、<code>/modelplan:*</code> 命令和状态栏</summary>

```text
/plugin marketplace add modelplan/modelplan
/plugin install modelplan@modelplan
```

插件会在后台自动下载配套的 `modelplan` CLI（锁定版本、核对校验值），不需要另外安装或升级；`/modelplan:setup` 可逐项检查。命令：`/modelplan:plan`、`/modelplan:effort`、`/modelplan:lineup`，以及 `/modelplan:statusline`（添加状态栏，改设置前会先问你）。[详情](claude-code/)

</details>

<details>
<summary><b>Codex 插件</b>：文字回答和自动提醒</summary>

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

问 Codex 哪个模型和推理档位适合你的任务和剩余额度。开启提醒后，消息钩子会从 GitHub Releases 下载锁定版本的 modelplan CLI，校验 SHA-256 后存入 `~/.cache/modelplan-cli`。设置 `MODELPLAN_PLUGIN_CLI=off` 可禁止下载。

点击输入框旁的钩子图标或输入 `/hooks`，允许来源为 `modelplan-codex@modelplan` 的 UserPromptSubmit 钩子。更新时先运行 `codex plugin marketplace upgrade modelplan`，再重复上面的插件添加命令。重新审核一次变更后的钩子，再新建对话。[设置与更新](codex/README.zh-CN.md)

</details>

## Skill

**Skill**：Claude Code、Codex、Cline、Amp 等支持 Skill 的 Agent 都能用：

```sh
npx skills add modelplan/modelplan
```

然后问你的 Agent：「这个重构任务用哪个模型、开哪一档？」或者「我的 5 小时额度 40 分钟后重置，要不要升档？」

<details>
<summary><b>手动安装 Skill</b></summary>

把 [`skills/model-plan`](skills/model-plan/) 复制到 `~/.claude/skills/model-plan` 或你所用 Agent 的 skills 目录。只需要 shell 和匿名 HTTPS。

</details>

## 快速开始

[Mac App](#额度面板)、[插件](#插件)和 [Skill](#skill) 可按需要单独使用。参见[产品入口说明](docs/product-surfaces.md)。终端用户和集成开发者也可以单独安装 CLI。

<details>
<summary><b>modelplan 命令行</b>：macOS、Linux 单个静态可执行文件</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh
modelplan lineup --dev anthropic --lang zh
```

用 Go：`go install github.com/modelplan/modelplan/cli/cmd/modelplan@latest`。App 和插件自带 CLI；独立 Skill 无需 CLI 即可回答公开模型与档位问题。[详情](cli/)

</details>

<details>
<summary><b>可选的 CLI 用量与额度连接</b></summary>

- **Gemini CLI 本机用量（可选）：** `modelplan usage gemini enable` 启用只读统计 Gemini 自己的本机聊天历史，按模型、日期和会话显示 token。用 `modelplan usage gemini` 查看，`disable` 关闭。不读取凭据或远程额度，不访问任何主机；缺失计数显示为 `--`。

- **其他套餐（可选）：** `modelplan connect zai` 用你放在 `Z_AI_API_KEY` 里的 API key 原生读取 Z.ai / GLM Coding Plan 的用量（国内站加 `--region bigmodel-cn`），`modelplan connect opencodego` 用 `OPENCODE_API_KEY` 读取 OpenCode Go，`modelplan connect kiro` 通过 Kiro 自己的命令行读取（`kiro-cli acp`，不发送任何提问，登录由 Kiro 保管）。key 只发给对应厂商的用量接口，不会保存；`modelplan connections` 显示每个套餐由哪个读取器负责。其余的用 `modelplan codexbar enable cursor zai` 通过开源的 [CodexBar](https://github.com/steipete/CodexBar) 命令行读取 Copilot、Cursor、Z.ai / GLM、Kiro、OpenCode Go 的用量，按锁定版本下载并校验（仅 macOS 和 Linux）。登录和 key 由 CodexBar 保管，本客户端只留百分比和重置时间。用 `modelplan declare zhipu-global-pro legacy-v2` 说明是哪个套餐在付费，建议就按它的计量方式给：按次计的套餐不会建议降档，而是提示下一个低倍率时段。

`modelplan connect cursor` 显式启用原生个人额度，只读 Cursor 编辑器登录状态，调用 `cursor.com` / `api2.cursor.sh` 的未公开仪表盘接口，不刷新或保存凭据。不支持的登录格式显示未知；`--backend codexbar` 显式选择已有回退。[路径与限制](docs/cursor-native-quota.md)。

`modelplan connect minimax` 显式启用套餐额度，用 `MINIMAX_CODING_API_KEY` 或 `--key-env NAME` 供给 key，`--region international`（默认）或 `china` 选择地区。只调用所选地区，不保存 key，不支持的额度保持未知。[接口与隐私](docs/minimax-quota.md)。

`modelplan connect copilot` 可选启用已登录的 Copilot 运行时，通过 `account.getQuota` 读取每月高级请求用量，不创建会话、不导入 token。`modelplan disconnect copilot` 关闭读取。运行时缺失或不兼容时，可显式选择现有桥接：`modelplan connect copilot --backend codexbar`，登录仍由 CodexBar 保管。`modelplan connections` 显示运行时命令、主机边界和凭据处理方式。

</details>

## 工作原理

公开基准、厂商页面、套餐规则和新闻经过核验后形成按内容哈希的公开发布。Mac App、网站、插件、Skill 和 CLI 共用这份数据。CLI 是 App 和插件共用的数据引擎，经授权读取个人额度和使用记录，并将记录保留在本机。排名、结论和倍数都来自公开发布。公式与来源见 [METHODOLOGY.zh-CN.md](METHODOLOGY.zh-CN.md)。

**原则：** 开源（MIT）· 只读 · 匿名、无账号、无遥测 · 额度只在本机读取 · 从不替你切换模型或档位。

## 常见问题

<details>
<summary><b>★ 推荐档是什么？</b></summary>

每个模型在原生档位（Low、Medium、High、XHigh、Max……）里，能力、成本和耗时最均衡的那一档。更高的档位会标出多拿几分、多花几倍，由你决定什么任务值得用。详见[方法与来源](METHODOLOGY.zh-CN.md)。

</details>

<details>
<summary><b>★ 为什么不是最高档，也不是厂商默认档？</b></summary>

按设计如此。★ 是同一模型各档里最值的一档，最高档始终列在旁边，网站也能把所有模型切到最高档比较。便宜模型常常推荐更高档，因为升一档只多几美分，而贵模型要多几美元。厂商默认档还考虑响应速度和限流，所以只显示在 ★ 旁边作参照，不照搬。能力分是冻结刻度（50 分是 2026 年 9 月前沿配置的平均水平），可以低于 0，也可以高于 100。

</details>

<details>
<summary><b>数据从哪来？多新？</b></summary>

能力分来自公开基准（如 Artificial Analysis），换算到统一口径；成本是按官方 API 价格完成一个参考编程任务的花费；耗时来自公开任务计时，缺失时估算并标注。套餐来自官方页面。每几小时生成并核验一次新发布，网站和每个客户端都会显示发布时间。

</details>

<details>
<summary><b>会上传我的任何信息吗？</b></summary>

客户端匿名下载公开数据。个人额度和用量记录保留在本机；经你授权的额度读取器可能会向相应厂商的用量接口发起请求。命令行自己的记录也只留在本机：额度历史、实测速度、最长一年的每日 token，以及桌面端用来称呼项目的文件夹名（默认开启）。这些都不同步、不上传。`modelplan project-labels off` 会隐藏文件夹名并删除已记下的名称；`MODELPLAN_HISTORY=off` 停止记录。没有账号，没有遥测。

</details>

<details>
<summary><b>会替我切换模型或档位吗？</b></summary>

从不。它只给建议，切换由你决定。额度提示只显示给你，不发给 Agent；Agent 每个会话只收一份简短的任务开始简报，除非当前设置明显不适合这个任务，否则不提模型和档位。

</details>

<details>
<summary><b>覆盖哪些模型和套餐？</b></summary>

OpenAI、Anthropic、Google、xAI、智谱、Kimi、小米、MiniMax、Meta、阿里、DeepSeek、腾讯等厂商的现役编程模型及其 Coding 套餐。实时列表见 [modelplan.ai](https://modelplan.ai/?lang=zh) 和 [`/v1/client`](https://modelplan.ai/v1/client)。

</details>

<details>
<summary><b>我能在自己的工具或 Agent 里用这些数据吗？</b></summary>

可以：只读 API 免 key（[OpenAPI](https://modelplan.ai/openapi.json)），Agent 可以从 [llms.txt](https://modelplan.ai/llms.txt) 开始，优惠时段和重置日历可订阅 [ICS](https://modelplan.ai/calendar.ics)。

</details>

## 仓库结构

| | 目录 | 说明 |
| --- | --- | --- |
| 桌面版（预览） | [`desktop/`](desktop/) | macOS 原生额度面板，包含额度小组件、档位对比、官方版发射场、日历和本机会话记录。采用 Developer ID 签名，已通过 Apple 公证 |
| **ModelPlan Skill** | [`skills/model-plan/`](skills/model-plan/) | 适用任何支持 Skill 的 Agent：选模型和档位、每升一档的倍数、按剩余额度和重置时间规划 |
| Claude Code 插件 | [`claude-code/`](claude-code/) | Skill、`/modelplan:*` 命令、状态栏，以及一个 prompt hook：新提示只显示给你，Claude 每个会话只收一份简短的任务开始简报，额度偏低时收一行事实（压缩后补发） |
| Codex 插件 | [`codex/`](codex/) | 模型和推理档位建议、额度查询和自动提醒 |
| `modelplan` 命令行 | [`cli/`](cli/) | 单个静态可执行文件：`lineup`、`effort`、`models`、`quota`、`advise`、`statusline`、`sync`、`doctor` |
| 开放数据 | [`data/`](data/) | 网站背后经过审核的数据：套餐档位、价格、额度计量、日历、模型身份和档位策略。每次变化从 modelplan.ai 同步过来，一次一个 PR |
| 方法与来源 | [`METHODOLOGY.zh-CN.md`](METHODOLOGY.zh-CN.md) | 能力、成本、耗时和 ★ 推荐档怎么算，以及数据源 |

Mac 测试版安装：[简体中文](docs/mac-beta-install.zh-CN.md) · [English](docs/install-beta.md)。

## 参与贡献

发现价格、额度、档位或新闻有误？[报告数据问题](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml)；modelplan.ai 上的「报错」链接会自动填好页面和条目。欢迎提 bug、想法和 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)；版本记录见 [CHANGELOG.md](CHANGELOG.md)。

如果 ModelPlan 帮你省了额度或钱，点个 ⭐ 能让更多人看到它。

[![Star History Chart](https://api.star-history.com/svg?repos=modelplan/modelplan&type=Date)](https://star-history.com/#modelplan/modelplan&Date)

## 许可

代码：[MIT](LICENSE)。[`data/`](data/) 和 API 的数据：[per-file data licenses](data/LICENSE)，注明 ModelPlan 即可；第三方数据沿用其来源条款。[`desktop/official-visuals/`](desktop/official-visuals/) 里的官方桌面视觉另有[保留许可](desktop/official-visuals/LICENSE.md)，不是 MIT；品牌也另有规定，见[许可说明](LICENSING.md)。ModelPlan 是独立项目，与任何模型厂商无关；厂商名称与商标归各自所有者。
