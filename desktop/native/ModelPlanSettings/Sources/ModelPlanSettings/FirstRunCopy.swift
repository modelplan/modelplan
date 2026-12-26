// SPDX-License-Identifier: MIT
import Foundation

/// The menu bar's words while the first-run page could not be shown yet (E6).
public enum FirstRunCopy {
    public static let menuSettingUp = SettingsText("ModelPlan is setting up\u{2026}", "ModelPlan 正在设置\u{2026}")
    public static let menuContinue = SettingsText("Continue Setup\u{2026}", "继续设置\u{2026}")
    /// Setup stopped before the page could be shown: the permission store was not confirmed, so no tool was read.
    public static let menuFailed = SettingsText("Setup did not finish \u{00B7} nothing was read", "设置没有完成 \u{00B7} 什么都没读")
    public static let menuRetry = SettingsText("Try Again\u{2026}", "重试\u{2026}")
    public static let menuTip = SettingsText("ModelPlan is setting up · click to return to setup", "ModelPlan 正在设置 · 点按回到设置窗口")
}
