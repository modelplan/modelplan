# Contributing to ModelPlan

Thanks for helping. [简体中文](#参与贡献)

## Report a problem or suggest an idea

Choose one of the [three public issue forms](https://github.com/modelplan/modelplan/issues/new/choose).

## Wrong data / 数据不对

Prices, quotas, efforts, plan rules and news come from ModelPlan's publication. Its reviewed data is mirrored in [`data/`](data/) (one pull request per change, so the history shows what changed and when), but it is edited upstream: a pull request that edits `data/` cannot be merged, and the next sync would overwrite it. If something is wrong, [open a data problem](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml) with the page or command, what you saw, what it should be, and a source (an official page is best). The **Report** links on [modelplan.ai](https://modelplan.ai) fill in the page and the item for you.

## Bugs and ideas

- **Something is wrong / 出错了** — Choose the affected area and describe what happened. Include the version and steps to reproduce if available.
- **Idea / 想法** — Describe the decision you were trying to make about a model, effort or plan and what would help.

## Pull requests

The clients live here:

| Directory | Stack | Check locally |
| --- | --- | --- |
| `cli/` | Go 1.24 | `cd cli && go vet ./... && go test ./...` |
| `codex/` | POSIX shell, Node.js for tests only | `node --test codex/tests/*.test.mjs` |
| `skills/model-plan/` | Markdown, Python 3.12 evals | `python -m unittest discover -s skills/model-plan/evals -p 'test_*.py'`; then `node scripts/package-skill.mjs` copies the Skill into both plugins (`--check` in CI) |
| `claude-code/` | plugin manifest, commands, hooks | edit the Skill in `skills/model-plan/`, not the plugin copy |

Ground rules:

- Clients never rank on their own. Numbers, verdicts and multipliers come from the publication; a client only selects and displays them.
- Read-only and anonymous: no accounts, no telemetry, no uploads. Quota stays on the user's machine.
- Never switch the user's model or effort; advise only.
- Keep English and Chinese text in step (READMEs, Skill answers, CLI strings). Use English for CLI releases and prepare both languages for app updates.
- Keep PRs small and focused, describe the change clearly, and make sure CI passes.
- A draft, from a fork too, also runs the Linux jobs of the U10 candidate and U11 cockpit workflows when its paths match them, and their required result checks report on it; marking it ready for review does not run them again.

### Your first change from a fork

The merge gate lands only pull requests that the maintainer account opens from a branch of this repository. A pull request from a fork is reviewed but not merged itself: an accepted change lands through a maintainer's pull request that keeps your name and address as the author of your commits.

**Agree on the issue first.** Find or [open](https://github.com/modelplan/modelplan/issues/new/choose) an issue and agree there on what will change and how one sees that it is finished. The issue your pull request names must be open, have a "Done when" section, sit in an open milestone other than "Later" (a maintainer sets it) and have no open blocker; the `repo checks` workflow reports what is missing.

**Issue labels.** For open issues marked `priority:P0`, `priority:P1` or `priority:P2` in an open milestone other than Later, GitHub adds `needs-order` until the issue has both a nonempty `## Done when` section and exactly one of `cloud:auto` or `cloud:codex`. A line beginning with `No order:` followed by a reason also clears the label. Holds and blockers can stay in place.

Use `node scripts/issue-order.mjs 4437` to check one issue or `node scripts/issue-order.mjs --milestone 4` to list the open issues that need the label. Both commands read through `gh` and leave GitHub unchanged.

**Put into the pull request:**

- `Closes #<n>` when it finishes the issue, or `Part of #<n>, left: ...` when it does not.
- What changes and why, and which tests state the new behaviour.
- English and Chinese text together, and a file in `changelog.d/` for a change users see.
- For reader, detection, metric, widget/Dock, menu-bar or native-shell changes, the reference lines that the pull request template describes.

Commit with the name and address you want to see on `main`.

**After you open it:**

- GitHub may hold the check runs until a maintainer approves them.
- On a pull request that is ready for review, the `modelplan-gates` status is red with "not a trusted same-repository PR; coordinator decides". Every pull request from a fork gets this; it says nothing about your code. If another check fails and you cannot tell why, ask on the pull request.
- The Mac compile run (`mac pr`) and draft pictures start only for branches of this repository. A change that needs them gets them on the maintainer's pull request.
- A maintainer reviews on your pull request; push fixes to the same branch. When the change is accepted, the maintainer says so there, lands your commits through their own pull request and closes yours once the change is on `main`.

### Reader and release regression checks

CI runs the reader reason conformance tables without the test cache. They inject
synthetic runtime/vendor errors and validate actual reason/error fields against
closed code vocabularies. Retained files, connection diagnostics, returned errors
and JSON are checked; real helper logging and stdout/stderr are captured and
checked for code-only records. Wrapped prose and non-canary text must fail. New native readers need an error fixture;
fixed reason codes must survive failure and retained-read paths.

From `cli/`, run `go test -count=1 ./internal/testenv ./internal/quota ./internal/connections ./cmd/modelplan -run 'Test(ReaderReason|NativeConnectionReasons|.*ErrorOutput|RuntimeErrorsStayOutOfCLIJSONAndLogs)'`
and `go run ./internal/releaseguard/cmd --root ..`.
The release scan covers Swift, Go, Objective-C and cgo under `desktop/native` and
`clients/swift`. Private selectors/KVC require `MODELPLAN_TEST_ONLY_SPI` to exclude
the code from release; `DEBUG`, test directory names and `flag || platform` are
not exceptions. This literal-source guard does not resolve computed selectors.

### Quota reader adapters

Keep each tool's detection, consent scope, read, window parser, and bounded failure codes in its adapter module under `cli/internal/quota/`. Register its routes in `routes.registry.json` and use the existing live consent check before accessing protected data. Follow the D692 display decision for failures, resets, and account changes. The local black box can record the route, phase, reason code, response shape, and resulting window count.

Add synthetic replays through the refresh entry point to the displayed card, including a prior reading followed by a failure. Compare the replay with a pinned reference app and describe any differences in the PR. See the [reader integration standard](docs/readers/integration-standard.md) and [black box](docs/readers/blackbox.md).

### Changelog entries

Do not edit `CHANGELOG.md` in a PR: add one small file under `changelog.d/` instead, so parallel PRs do not conflict. Entries are English only; see the [changelog fragment guide](changelog.d/README.md). CI runs `node scripts/changelog.mjs --check`.

### Releasing

CLI release notes use English only. App updates use separate English and Chinese files (see [app notes](desktop/native/update/notes/README.md)). Prepare and review the English notes before publication. If the release workflow generates notes, replace them with the reviewed English notes after publication and verify the published text.

The plugins bring their own CLI: each pins one release in `cli-pin.json` (version and per-platform SHA-256) and fetches it with `hooks/fetch-cli.sh`. To ship a CLI change, follow these steps.

1. Merge the CLI change. Choose an unused version `X.Y.Z` without the `v` prefix and a commit on `main` with a passing main train. Replace `<sha>` with its full 40-character SHA and run `gh workflow run release.yml --ref main -f version=X.Y.Z -f sha=<sha>`.
2. Check the draft release for the archives and `checksums.txt`. Publish it at the same commit with `gh release edit vX.Y.Z --target <sha> --draft=false --latest`. Publishing creates the tag `vX.Y.Z`.
3. Run `node scripts/pin-cli.mjs vX.Y.Z` (writes both plugins' `cli-pin.json`) and `node scripts/changelog.mjs --collate vX.Y.Z` (moves the `Unreleased` entries and `changelog.d/` fragments under a version heading and deletes the fragments), bump both plugin versions, open a PR. CI runs `node scripts/pin-cli.mjs --check` against the published release.

The CLI itself pins the CodexBar CLI release that `modelplan codexbar` fetches, in `cli/internal/quota/codexbar-pin.json`. The weekly `codexbar-pin` workflow runs `node scripts/pin-codexbar.mjs --latest` and the live contract test, then opens a PR. Close and reopen that PR to run CI; a new pin ships with the next CLI release.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE). The official visuals in `desktop/official-visuals/` are the exception: they are under their own [license](desktop/official-visuals/LICENSE.md), and outside changes to them need a separate written agreement.

---

## 参与贡献

请从[三个公开问题表单](https://github.com/modelplan/modelplan/issues/new/choose)中选择一个。

**Wrong data / 数据不对**：价格、额度、档位、套餐规则和新闻都来自 ModelPlan 的公开发布。审核过的数据镜像在 [`data/`](data/)（每次变化一个 PR，历史里能看到改了什么、何时改的），但编辑在上游进行：直接修改 `data/` 的 PR 无法合并，下次同步也会覆盖。发现错误请[报告数据问题](https://github.com/modelplan/modelplan/issues/new?template=data-problem.yml)，写明页面或命令、看到的内容、应该是什么，并附来源（官方页面最好）。modelplan.ai 上的「报错」链接会自动填好页面和条目。

**Something is wrong / 出错了**：请选择出错位置，描述发生了什么，尽量注明版本和复现步骤。

**Idea / 想法**：请说明你当时想决定用哪个模型、开哪一档或买哪个套餐，以及什么能帮你做决定。

**额度读取适配器**：在 `cli/internal/quota/` 的工具模块实现检测、授权范围、读取、窗口解析和固定错误码，并把路径登记到 `routes.registry.json`。读取受保护数据前检查当前授权。使用 D692 的展示裁决处理失败、重置和切换账号。本机黑匣子可记录路径、阶段、原因码、响应结构和窗口数。为真实刷新入口到卡片添加合成回放，覆盖已有读数后刷新失败。用固定版本的参考应用核对，并在 PR 中说明差异。[读取器接入标准](docs/readers/integration-standard.md) · [黑匣子](docs/readers/blackbox.md)

**更新日志**：PR 不直接改 `CHANGELOG.md`，而是在 `changelog.d/` 下新增一个小文件，这样并行的 PR 不会冲突。条目只用英文，详见 `changelog.d/README.md`；CI 运行 `node scripts/changelog.mjs --check`。

**发版**：CLI 的发布说明只使用英文；Mac 应用的更新说明分别用英文和中文编写。CLI 发布前准备并审核英文说明，若流程自动生成说明，发布后须替换为已审核的英文说明并核验发布内容。插件自带 CLI，各自在 `cli-pin.json` 里锁定一个版本和各平台的 SHA-256。发布 CLI 改动时，先合并改动，选用未使用的版本号 `X.Y.Z`（不带 `v` 前缀），并在 `main` 上选择一个已通过 main train 检查的提交。将 `<sha>` 替换为该提交的完整 40 位 SHA，运行 `gh workflow run release.yml --ref main -f version=X.Y.Z -f sha=<sha>`。检查草稿中是否包含程序包和 `checksums.txt`，再运行 `gh release edit vX.Y.Z --target <sha> --draft=false --latest`，在同一提交上发布该草稿。发布时会创建标签 `vX.Y.Z`。发布后运行 `node scripts/pin-cli.mjs vX.Y.Z` 写入两个插件的 `cli-pin.json`，运行 `node scripts/changelog.mjs --collate vX.Y.Z` 把 `Unreleased` 条目和 `changelog.d/` 片段移到版本标题下并删除片段，升两个插件的版本号并开 PR，CI 会用 `node scripts/pin-cli.mjs --check` 对照已发布的版本核验。CLI 自己锁定 `modelplan codexbar` 下载的 CodexBar CLI 版本，写在 `cli/internal/quota/codexbar-pin.json`。每周的 `codexbar-pin` 流程会运行 `node scripts/pin-codexbar.mjs --latest` 和实时格式检查，再开 PR；关闭并重新打开这个 PR 才会跑 CI，新锁定的版本随下一次 CLI 发版生效。

**Pull request**：按上表在本地跑对应检查。客户端不自己排名、只读匿名不上传、从不替用户切换模型或档位、中英文同步更新。提交即表示你同意以 [MIT 许可](LICENSE)发布你的贡献。`desktop/official-visuals/` 里的官方视觉例外：它有自己的[许可](desktop/official-visuals/LICENSE.md)，外部修改需要另签书面协议。

### 第一次从 fork 提交改动

合并关卡只合入维护者账号从本仓库分支发起的 pull request。来自 fork 的 pull request 会有人审查，但它本身不会被合并：改动被接受后，由维护者另开一个 pull request 合入，你的提交仍以你的名字和邮箱作为作者。

**先在 issue 里谈定。** 找到或[新建](https://github.com/modelplan/modelplan/issues/new/choose)一个 issue，在里面谈定改什么、怎样算完成。pull request 写到的 issue 必须处于打开状态、有 “Done when” 段落、归在一个打开的、不是 “Later” 的里程碑下（由维护者设置），并且没有未解决的阻塞项；缺哪一项，`repo checks` 工作流会指出。

**pull request 里要写：**

- 能完成该 issue 时写 `Closes #<n>`，不能完成时写 `Part of #<n>, left: ...`。
- 改了什么、为什么改，以及哪些测试说明了新的行为。
- 中英文同步修改；用户能看到的改动，在 `changelog.d/` 下加一个文件。
- 改到读取器、检测、指标、小组件/Dock、菜单栏或原生外壳时，按 pull request 模板写参考应用的几行。

提交时请使用你希望出现在 `main` 上的名字和邮箱。

**发起之后：**

- GitHub 可能会暂缓运行检查，等维护者批准后才运行。
- pull request 处于可审查（非草稿）状态时，`modelplan-gates` 状态是红色，写着 “not a trusted same-repository PR; coordinator decides”。来自 fork 的 pull request 都会这样，与你的代码无关。其他检查失败而你看不出原因时，在 pull request 里问。
- Mac 编译（`mac pr`）和草稿截图只对本仓库的分支启动；需要它们的改动，会在维护者的 pull request 上运行。
- 维护者在你的 pull request 上审查；修改请推到同一个分支。改动被接受后，维护者会在那里说明，通过自己的 pull request 合入你的提交，并在改动进入 `main` 后关闭你的 pull request。
