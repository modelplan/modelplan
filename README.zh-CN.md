<div align="center">

<a href="https://modelplan.ai/?lang=zh"><img src="docs/assets/banner-zh.jpg" alt="ModelPlan：所有 AI 编程额度，抬眼就见" width="100%"></a>

**所有 AI 编程额度，在 Mac 菜单栏里抬眼就见；再告诉你该用哪个模型、开哪一档。**<br>
支持 Claude Code、Codex、Gemini CLI、Cursor、ZCode 等的额度驾驶舱，数据来自可核对的公开发布 [modelplan.ai](https://modelplan.ai/?lang=zh)。

[![Release](https://img.shields.io/github/v/release/modelplan/modelplan?style=flat-square&color=df604c&label=release)](https://github.com/modelplan/modelplan/releases)
[![macOS 15+](https://img.shields.io/badge/macOS-15%2B%20·%20Apple%20芯片-8fa3b0?style=flat-square)](docs/mac-beta-install.zh-CN.md)
[![CI](https://img.shields.io/github/actions/workflow/status/modelplan/modelplan/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/modelplan/modelplan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-d4b994?style=flat-square)](LICENSE)
[![Website](https://img.shields.io/badge/modelplan.ai-live-f0a35e?style=flat-square)](https://modelplan.ai)
[![Stars](https://img.shields.io/github/stars/modelplan/modelplan?style=flat-square&color=f6d38a)](https://github.com/modelplan/modelplan/stargazers)

[Mac App](#mac-app) · [独有功能](#只有-modelplan-有的) · [网站](#modelplanai) · [插件与 Skill](#在编程助手里用) · [隐私](#工作原理与隐私) · [常见问题](#常见问题) · [English](README.md)

</div>

<!-- 动图 1（测试版 10 之后）：点菜单栏图标 → 驾驶舱展开 → 引擎表里一格变红（预计用完）→ 一个喷口亮起 -->

> [!NOTE]
> **Mac 测试版：未签名测试版。** 需要 macOS 15 或更新版本、Apple 芯片。它还没有经过 Apple 签名和公证，第一次打开要在系统设置里多点一步：[安装说明](docs/mac-beta-install.zh-CN.md) · [下载页](https://modelplan.ai/download)。之后会提供已签名、能自动更新的版本。

## Mac App

ModelPlan 待在菜单栏里。点一下图标，**驾驶舱**就会展开：每个订阅一台引擎，每个模型一根推杆。

- **所有额度，一张表看清（引擎表）。** 每个订阅一列，5 小时、每周和额外额度并排（MCP、Opus 这类单独额度会写明名称），各自带重置倒计时。够用时安安静静，只有可能在重置前用完才变红。喷口亮着，表示那个工具正在干活。
- **贴在屏幕边的额度挂件。** 一排圆环，每个订阅一个，停在你的工作窗口旁边，不用打开任何东西就能看到额度。鼠标指向哪个圆环，它就放大；点一下弹出详情卡，列出每个额度周期和重置时间。挂件可以拖到左、右或下边自动吸附，有 S、M、L 三种大小，也可以收成一条细边；额度用光的订阅在细边上照样是红的。
- **靠得住的提醒。** 额度快用完、厂商公告或确认额度重置、储备快到期时，告警灯会闪；按一下看全部提醒。
- **连上你已经在用的工具。** 自动检测这台 Mac 上的 Codex、Claude Code、Gemini CLI、Cursor、ZCode 等，你允许之后才读取。

<!-- 动图 2（测试版 10 之后）：屏幕边的额度挂件：一个圆环慢慢变少变红，鼠标移上去放大，弹出详情卡，拖到另一边吸附，收成细边 -->

## 只有 ModelPlan 有的

### 先试一档，再决定

每根推杆是你在用的一个模型，★ 推荐档就刻在旁边。把推杆推一格，公共屏上马上显示这一档能力多多少、成本和耗时是几倍。这只是本机比较，不会改动你正在跑的会话。按一下模型名牌，打开它的档位对比页：每一档并排列出，包括开 Fast 的效果。

<!-- 动图 3（测试版 10 之后）：推杆推一格，屏幕刷新 ±能力、×成本、×耗时；按名牌打开档位对比页 -->
<img src="docs/assets/effort-zh.webp" alt="档位控制台：每一档的能力、成本和任务耗时，含 Fast" width="100%">

### 所有模型的 3D 发射场

舷窗里是整支舰队：每枚火箭是一个已发布的模型，按它在 ★ 档的能力和成本排名。点一下舷窗，3D 发射场铺满大半个屏幕：在"我的"和"全部"之间切换、搜索模型、飞近任何一枚火箭。[modelplan.ai](https://modelplan.ai) 首页就是同一片发射场。

<!-- 动图 4（测试版 10 之后）：点舷窗，3D 发射场展开，镜头转动，飞近一枚火箭 -->
<img src="docs/assets/launch-zh.webp" alt="发射场：每个模型按 ★ 档的能力升空" width="100%">

### 日历和官方重置预告

每个订阅都有 7 天日历：5 小时、每周、每月的额度重置，高峰和闲时，预计什么时候用完，储备什么时候到期。厂商公告额度重置时，日历上先标"已公告"，再变成"已确认"；官方额外重置会作为 +1 次存进你的储备。每个订阅那一列下面还有一条"接下来 24 小时"。

<!-- 动图 5（测试版 10 之后）：日历页：一次官方重置从"已公告"变成"已确认"，高峰和闲时色带，预计用完标记 -->

### 用量花在哪了

公共屏上还有：今天、7 天、30 天的用量和费用，可以看柱状图，也可以看按小时的热力图；你用到的模型和各自的用量份额（模型页）；按项目和会话拆开的去向。

## 不装 App 也能用

### modelplan.ai

打开就能看：发射场、按各模型 ★ 档排的排行榜、[档位控制台](https://modelplan.ai/effort)、按厂商和价位整理的[编程套餐](https://modelplan.ai/plans)，以及[闲时与重置日历](https://modelplan.ai/windows)。App 里关于模型和套餐的一切，都来自这份公开、可核对的发布。

<img src="docs/assets/engine-zh.jpg" alt="选哪台引擎：能力对成本，金线连起值得选的模型" width="100%">

想自己用这份数据：只读 API 不需要密钥（[OpenAPI](https://modelplan.ai/openapi.json)），给代理看的 [llms.txt](https://modelplan.ai/llms.txt)，重置日历也有 [ICS](https://modelplan.ai/calendar.ics) 订阅。

### 在编程助手里用

Claude Code 和 Codex 插件，以及适用于各种代理的 Skill，把同样的建议带进会话里，macOS 和 Linux 都能用。App 的设置里可以直接帮你装插件。

<details>
<summary><b>Claude Code 插件</b>：Skill、<code>/modelplan:*</code> 命令和可选的状态栏</summary>

```text
/plugin marketplace add modelplan/modelplan
/plugin install modelplan@modelplan
```

插件会在后台下载它自己的 `modelplan` CLI（固定版本，校验过 SHA-256）；`/modelplan:setup` 逐项检查。命令：`/modelplan:plan`、`/modelplan:effort`、`/modelplan:lineup`，以及加状态栏的 `/modelplan:statusline`（改设置前会先问你）。[详情](claude-code/)

<img src="docs/assets/statusline-zh.png" alt="Claude Code 状态栏：当前档位、5 小时和每周额度、重置倒计时和提示">

</details>

<details>
<summary><b>Codex 插件</b>：Skill 加一个 GPT 档位面板</summary>

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

对 Codex 说 *"打开 ModelPlan 面板"*。需要 Node.js 22+，Codex 自带时会自动找到。[详情](codex/)

<img src="docs/assets/codex-zh.jpg" alt="Codex 里的 ModelPlan 面板">

</details>

<details>
<summary><b>Skill</b>：Cline、Amp 等 15 个以上的代理都能用</summary>

```sh
npx skills add modelplan/modelplan
```

然后问你的代理：*"这次重构该用哪个模型、开哪一档？"* 或 *"我的 5 小时额度 40 分钟后重置，要不要升一档？"* 手动安装：把 [`skills/model-plan`](skills/model-plan/) 复制到代理的 skills 目录，只需要 shell 和匿名 HTTPS。

</details>

<details>
<summary><b>modelplan CLI</b>（进阶）：macOS 和 Linux 上的单个静态二进制</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh
modelplan lineup --dev anthropic
modelplan quota
```

App 和插件都自带它，大多数人不用单独安装。阵容、档位阶梯、额度、建议、本机用量历史，以及更多套餐的可选读取：[cli/README.md](cli/)。

</details>

## 工作原理与隐私

```mermaid
flowchart LR
  S["公开来源<br/>基准测试 · 厂商页面 · 套餐页面 · 重置公告"] --> P["ModelPlan 发布<br/>校验过、内容哈希，每几小时重建"]
  P --> W["modelplan.ai"]
  P --> A["只读 API<br/>/v1/client · llms.txt"]
  A --> C["modelplan CLI"]
  A --> K["Skill"]
  C --> M["Mac App<br/>驾驶舱 · 挂件 · 日历"]
  C --> CC["Claude Code 和 Codex 插件"]
  Q["你的编程工具的登录和日志<br/>（在你的 Mac 上读取，逐个允许）"] --> C
```

排名、★ 档和倍数都来自发布；客户端不自己算。公式和来源：[METHODOLOGY.zh-CN.md](METHODOLOGY.zh-CN.md)。

- **读数只留在你的 Mac 上。** 额度、用量历史和设置都存在本机，从不上传。
- **登录凭据不去新的地方。** 每个工具都要你允许后才读取，凭据只发给那个工具自己的服务商，不经过 ModelPlan。
- **公开数据匿名下载。** 没有账号，没有遥测。
- **只给建议。** 不会替你切换模型或档位。

详情：[modelplan.ai/privacy](https://modelplan.ai/privacy)。

## 常见问题

<details>
<summary><b>Mac App 签名了吗？</b></summary>

还没有。现在的测试版是 ad-hoc 签名、没有经过 Apple 公证的测试版，第一次打开要在"系统设置 > 隐私与安全性"里允许一次，[安装说明](docs/mac-beta-install.zh-CN.md)有一步步的图文。之后会提供签名、公证并能自动更新的版本。App 需要 macOS 15 或更新版本、Apple 芯片。

</details>

<details>
<summary><b>支持 Windows 或 Linux 吗？</b></summary>

App 只支持 macOS，不支持 Windows。Linux 上可以用 Claude Code 或 Codex 插件、Skill 或 CLI。

</details>

<details>
<summary><b>★ 推荐档是什么？</b></summary>

每个模型自带的档位（Low、Medium、High、XHigh、Max……）里，能力、成本和任务耗时最平衡的那一档。更高的档位会列出它多给多少能力、多花多少成本，由你决定什么任务值得。它不一定是最高档，也不一定是厂商默认档：便宜的模型往往推荐更高的档，因为升一档只多花几分钱。见[方法说明](METHODOLOGY.zh-CN.md)。

</details>

<details>
<summary><b>数字从哪来，多新？</b></summary>

能力来自公开基准测试，换算到同一尺度；成本是按官方价格跑一个参考编程任务的 API 费用；耗时来自公开的任务计时，缺的部分是估算并会标出。套餐和重置预告来自官方页面和公告。每几个小时构建并校验一次新的发布，每个界面都会显示发布时间。

</details>

<details>
<summary><b>覆盖哪些模型、套餐和工具？</b></summary>

Anthropic、OpenAI、Google、xAI、智谱、月之暗面（Kimi）、小米、MiniMax、Meta、阿里、DeepSeek 等厂商的当前编程模型和编程套餐，实时列表见 [modelplan.ai](https://modelplan.ai)。额度读取支持 Codex、Claude Code、Gemini CLI、Cursor、ZCode 等，每一个的说明在 [docs/readers](docs/readers/)。

</details>

<details>
<summary><b>它会改我的模型或档位吗？</b></summary>

不会。它只建议，切换由你来。在推杆上试档只是本机比较，不会动你的会话。

</details>

## 仓库内容

| | 目录 | 是什么 |
| --- | --- | --- |
| **Mac App** | [`desktop/`](desktop/) | 菜单栏驾驶舱、额度挂件和日历 |
| Claude Code 插件 | [`claude-code/`](claude-code/) | Skill、`/modelplan:*` 命令、可选状态栏，以及提示钩子：有新的额度提示时显示给你，只在某个窗口撑不到重置时给 Claude 一行额度事实 |
| Codex 插件 | [`codex/`](codex/) | Skill 和 GPT 档位面板，含你的 Codex 额度和公开重置通知 |
| Skill | [`skills/model-plan/`](skills/model-plan/) | 给任何支持 Skill 的代理选模型和档位 |
| `modelplan` CLI | [`cli/`](cli/) | 共用引擎：发布读取、额度读取、本机历史 |
| 开放数据 | [`data/`](data/) | 网站背后的审核数据：套餐档位、价格、额度计量、日历、模型身份和档位策略 |
| 方法说明 | [`METHODOLOGY.zh-CN.md`](METHODOLOGY.zh-CN.md) | 能力、成本、耗时和 ★ 档怎么算，以及来源 |

## 参与

在用 Mac 测试版？[提交测试版反馈](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml)。价格、额度或重置不对？[报告数据问题](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml)；modelplan.ai 上的**报告**链接会自动填好页面和条目。欢迎提交问题、想法和 PR：见 [CONTRIBUTING.md](CONTRIBUTING.md)。更新记录在 [CHANGELOG.md](CHANGELOG.md)。

如果 ModelPlan 帮你省了额度或钱，点个 ⭐ 能让更多人找到它。

[![Star History Chart](https://api.star-history.com/svg?repos=modelplan/modelplan&type=Date)](https://star-history.com/#modelplan/modelplan&Date)

## 许可

代码：[MIT](LICENSE)。开放数据：[按文件授权](data/LICENSE)，需注明 ModelPlan；新的原创数据发布采用 CC BY-SA 4.0，历史上的 CC BY 4.0 授权继续有效，第三方数据沿用来源的条款。[`desktop/official-visuals/`](desktop/official-visuals/) 里的官方桌面视觉素材使用单独的[保留许可](desktop/official-visuals/LICENSE.md)，不是 MIT；品牌也另行约定：[许可说明](LICENSING.md)。ModelPlan 是独立项目，与任何模型厂商无关；厂商名称和标志归各自所有者。
