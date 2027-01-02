// SPDX-License-Identifier: MIT
import ModelPlanWire

/// What Settings and the first-run page say of the two tool plugins.
public enum PluginWords {
    public static func name(_ tool: WirePluginTool) -> String {
        GeneratedProviders.catalogue.provider(idOrAlias: tool.rawValue)?.en ?? "Claude Code"
    }
    public static func note(_ tool: WirePluginTool) -> SettingsText {
        tool == .codex
            ? .init("Codex can warn you before your quota runs out, and suggest a stronger model when there is room.",
                    "让 Codex 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。")
            : .init("Claude Code can warn you before your quota runs out, and suggest a stronger model when there is room.",
                    "让 Claude Code 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。")
    }
    /// The name of the "Install" key where more than one stands on a page.
    public static func installName(_ tool: WirePluginTool) -> SettingsText {
        tool == .codex ? .init("Install Codex plugin", "安装 Codex 插件") : .init("Install Claude Code plugin", "安装 Claude Code 插件")
    }
    public static func question(_ tool: WirePluginTool) -> SettingsText {
        let who = name(tool)
        return .init("Confirm installing the plugin for " + who + "? This does not grant reading permissions.",
                     "确认安装 " + who + " 插件？这不会授予读取权限。")
    }
    public static let confirm = SettingsText("Confirm plugin installation", "确认安装插件")
    public static let cancel = SettingsText("Cancel", "取消")
    public static let sending = SettingsText("Sending the plugin request…", "正在提交插件请求…")
    /// No answer confirms the installation.
    public static let unverified = SettingsText("Could not confirm the plugin was installed. Check in that tool.",
                                                "确认不了装没装上，请在那个工具里看一下。")
    /// What the installer reported. Only `installed` says that the plugin is installed.
    public static func result(_ tool: WirePluginTool, _ status: WirePluginInstallStatus) -> SettingsText {
        switch status {
        case .installed:
            tool == .codex
                ? .init("Installed. Open Codex and allow the ModelPlan hook to get quota hints.",
                        "已安装。打开 Codex，允许 ModelPlan 的钩子，就会有额度提醒。")
                : .init("The plugin is installed. Check it in that tool.", "插件装好了，请在那个工具里看一下。")
        case .planned: .init("Follow that tool's instructions to finish installing.", "按那个工具的说明完成安装。")
        case .instructions: .init("Set up the plugin by hand in that tool.", "需要在那个工具里手动设置插件。")
        case .failed: .init("The plugin installation did not finish. Check the target tool and try again.",
                            "插件安装未完成，请检查目标工具后重试。")
        case .unknown: .init("The plugin result is not recognized. Check the target tool.", "无法识别插件结果，请在目标工具中检查。")
        }
    }
}
