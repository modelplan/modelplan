// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// Plain key lines for a tool row, shared by the Settings view (main actor) and the pure row model
/// (`SubscriptionRowModel`, nonisolated). Text only; nothing here reads a key.
public enum ToolKeyLines {
    public static func hasOpenCodeGoSubscription(_ tool: FirstRunTool) -> Bool { tool.routes.contains(.apiKeyApi) }
    /// G3-105: an installed tool whose subscription key is missing, in plain words; nil keeps the generic row.
    /// #910-2: detection also counts the OpenCode Go key OpenCode saved itself. D529 (amends D230): the reader takes
    /// that key only after its own consent ("Read the key OpenCode saved…"); until then only OPENCODE_API_KEY or an
    /// entered key is used. So a found subscription with the engine's key_missing row still says why no quota is shown.
    /// D90: with the optional key entry on the row (Settings), the line also points to it.
    public static func keyMissingLine(_ tool: FirstRunTool, keyEntry: Bool = false) -> SettingsText? {
        guard tool.tool == "opencodego" else { return nil }
        if keyEntry {
            if hasOpenCodeGoSubscription(tool) {
                return .init("An OpenCode Go key was found in OpenCode, but ModelPlan reads it only if you allow it, so no OpenCode Go quota is shown yet. Allow it, set the key in OPENCODE_API_KEY, or add it below. OpenCode's local history is still read.",
                             "在 OpenCode 里找到了 OpenCode Go 密钥，但只有你允许后 ModelPlan 才会读取，因此暂不显示 OpenCode Go 额度。可以允许读取、把密钥设置到 OPENCODE_API_KEY 环境变量，或在下面添加。仍会读取 OpenCode 的本机历史记录。")
            }
            return .init("No OpenCode Go subscription key was found, so no OpenCode Go quota is shown. Add a key below to show it. OpenCode's local history is still read.",
                         "没有找到 OpenCode Go 订阅密钥，因此不显示 OpenCode Go 额度；在下面添加密钥后才会显示。仍会读取 OpenCode 的本机历史记录。")
        }
        if hasOpenCodeGoSubscription(tool) {
            return .init("An OpenCode Go key was found in OpenCode, but ModelPlan reads it only if you allow it, so no OpenCode Go quota is shown yet. Allow it, or set the key in OPENCODE_API_KEY. OpenCode's local history is still read.",
                         "在 OpenCode 里找到了 OpenCode Go 密钥，但只有你允许后 ModelPlan 才会读取，因此暂不显示 OpenCode Go 额度。可以允许读取，或把密钥设置到 OPENCODE_API_KEY 环境变量。仍会读取 OpenCode 的本机历史记录。")
        }
        return .init("No OpenCode Go subscription key was found, so no OpenCode Go quota is shown. OpenCode's local history is still read.",
                     "没有找到 OpenCode Go 订阅密钥，因此不显示 OpenCode Go 额度；仍会读取 OpenCode 的本机历史记录。")
    }
}
