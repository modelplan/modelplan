# ModelPlan Codex 插件

[English](README.md)

问 Codex 该用哪个模型和推理档位、升一档要多花多少额度，或额度何时重置。`model-plan` 技能通过锁定版本的 CLI 查询公开的模型比较和本机额度，用文字回答。`setup` 技能检查安装状态。支持 macOS 和 Linux。

## 安装

```sh
codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex
codex plugin add modelplan-codex@modelplan
```

## 允许钩子前请先了解

自动提醒默认开启。提交消息时，钩子运行 `sh "$PLUGIN_ROOT/hooks/modelplan-quota-hints.sh" --fetch-pinned-cli`。如果缺少锁定版本的 modelplan CLI，钩子会在后台从 [ModelPlan GitHub 发布页](https://github.com/modelplan/modelplan/releases) 下载适合本机系统和处理器的压缩包，按 [cli-pin.json](cli-pin.json) 校验 SHA-256，校验通过后将程序保存到 `~/.cache/modelplan-cli/<version>/modelplan`。

启动 Codex 前在其环境中设置 `MODELPLAN_PLUGIN_CLI=off`，即可禁止下载并使用已安装的 CLI。也可以请 ModelPlan 设置关闭自动提醒，同时停止自动下载。设置会运行 `sh "<plugin root>/hooks/automatic-hints.sh" off`，再用 `status` 确认。用 `on` 恢复提醒。选择保存在 `~/.config/modelplan/codex/automatic-hints`。

在桌面版点击输入框旁的钩子图标，在命令行输入 `/hooks`。查看并允许来源为 `modelplan-codex@modelplan` 的 UserPromptSubmit 钩子。第一条消息可能会启动下载。下载完成后新建对话，Codex 就能收到任务开始简报。对 Codex 说「检查 ModelPlan 设置」可查看 CLI 和钩子上次运行的结果。

简报向 Codex 提供模型列表和推理档位比较。你发送消息时，提交消息的钩子会向你显示新的额度提醒。可选的 SessionStart 钩子会在压缩或恢复对话后将仍有效的提醒加入模型上下文。可选的 PreToolUse 钩子会在 Codex 启动子代理前提示额度不足。设置 `MODELPLAN_TASK_BRIEF=off` 会关闭简报和这两个可选钩子。模型、档位、Fast 和兑换重置额度都由你决定。

CLI 读取本机会话中的额度记录，也可通过 Codex 自己的登录查询账户额度。设置 `MODELPLAN_CODEX_ACCOUNT=off` 只读日志，设置 `MODELPLAN_HISTORY=off` 停止记录本机历史。

## 更新

```sh
codex plugin marketplace upgrade modelplan
codex plugin add modelplan-codex@modelplan
```

从 0.15 版更新后，按上面的步骤重新审核一次变更后的消息钩子，再新建对话。

## 卸载

```sh
codex plugin remove modelplan-codex@modelplan
codex plugin marketplace remove modelplan
```

CLI 缓存与 Claude Code 插件共用，公开数据缓存与 CLI 共用。

[MIT 许可证](../LICENSE)
