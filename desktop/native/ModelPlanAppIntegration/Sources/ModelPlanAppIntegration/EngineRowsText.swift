// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanSettings
import ModelPlanDock
import ModelPlanCockpitWeb

/// Strings owned by the normal-entry status menu and its fallback reading window.
enum EngineRowsText {
    static let showQuotaWidget = SettingsText("Show Quota Bar", "显示额度条")
    static let findQuotaWidget = SettingsText("Find Quota Bar", "找到额度条")
    /// The widget menu's checkable item; the same stored setting as Settings' auto-collapse switch.
    static let autoCollapse = SettingsText("Auto-Collapse", "自动收起")
    /// One-time hint after the widget is turned off from the status menu or Settings.
    static let widgetTurnedOffHint = SettingsText(
        "Quota Bar is off. Right-click the menu bar icon and choose Show Quota Bar.",
        "额度条已关闭，可右键点菜单栏图标，勾选「显示额度条」重新打开")
    /// D114: one-time hint the first time the widget collapses to its strip.
    static let widgetCollapsedHint = SettingsText(
        "Quota Bar is now a strip on the screen edge. Hover it, or right-click the menu bar icon and choose Find Quota Bar.",
        "额度条已收成屏幕边缘的细条，鼠标移上去可展开，也可右键点菜单栏图标，选「找到额度条」")
    static let refresh = SettingsText("Refresh", "刷新")
    static let settings = SettingsText("Settings…", "设置…")
    static let contextSettings = SettingsText("Settings", "设置")
    static let contextClose = SettingsText("Close", "关闭")
    static let cockpitMenu = SettingsText("Deck…", "完整面板…")
    static let cockpitAction = SettingsText("Deck", "完整面板")
    static let openCockpit = SettingsText("Open Deck", "打开完整面板")
    /// b8-owner-27: the menu bar menu's checkable item; the checkmark is the attached state, the title never changes.
    static let attachToMenuBar = SettingsText("Attach to menu bar", "贴在菜单栏")
    /// D371 B4e: the label of every Dock card's footer row (the target's name follows it, in grey).
    static let viewInCockpit = SettingsText("View in Deck", "在完整面板查看")
    static let readingsTitle = SettingsText("Quota Bar readings", "额度条读数")
    static let comingSoon = SettingsText("Coming soon", "即将推出")
    static let quit = SettingsText("Quit ModelPlan", "退出 ModelPlan")
    /// MENU-50 (WP-09): the range selector's accessible name and the grey total line's subject.
    static let rangeSelector = SettingsText("Time range", "时间段")
    static let allSubscriptions = SettingsText("All subscriptions", "全部订阅")
    /// MENU-50: one problem line; more than one subscription with a problem is counted, not listed.
    static func subscriptionProblems(_ count: Int) -> SettingsText {
        .init("\(count) subscriptions can't be read · Details…", "\(count) 个订阅读不到 · 查看…")
    }
    /// V1-FINAL §0: Today / 7d / 30d, 今天 / 7天 / 30天; the same words as the cockpit's range keys.
    static func range(_ value: CockpitRange) -> SettingsText {
        switch value {
        case .today: return .init("Today", "今天")
        case .sevenDays: return .init("7d", "7天")
        case .thirtyDays: return .init("30d", "30天")
        }
    }
    static let about = SettingsText("About ModelPlan", "关于 ModelPlan")
    /// G3-22: macOS hides status items behind the notch when the menu bar is full.
    static let statusItemHidden = SettingsText("The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Bar, the Launch button, or the shortcut below.",
                                               "菜单栏图标被遮住了。可能是菜单栏已满，或被屏幕刘海挡住，拖动也不一定有用。仍可用：额度条、启动键，或下面的快捷键。")
    /// The same notice for a build whose cockpit entry is off: neither the ignition key nor the shortcut can open anything there.
    static let statusItemHiddenWithoutCockpit = SettingsText("The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Bar.",
                                                             "菜单栏图标被遮住了。可能是菜单栏已满，或被屏幕刘海挡住，拖动也不一定有用。仍可用：额度条。")
    /// D65 (owner 11-08): the card's plain line for a window at 0 %, with the time until it resets when known.
    /// "5-hour quota used up · resets in 3h 18m" / "5 小时额度已用完 · 3 小时 18 分后重置".
    static func quotaUsedUp(period: DockQuotaPeriod, label: String, resetMinutes: Int?) -> SettingsText {
        let name: SettingsText
        switch period {
        case .fiveHour: name = SettingsText("5h", "5小时")
        case .day: name = SettingsText("Daily", "每日")
        case .week: name = SettingsText("Weekly", "每周")
        case .month: name = SettingsText("Monthly", "每月")
        case .other: name = SettingsText(label, label)
        }
        // #2988: a name that already says 额 ("其他限额", "其他限额 2") takes no second one.
        let saysQuota = name.chinese.range(of: "额度?( [0-9]+)?$", options: .regularExpression) != nil
        let english = name.english + " quota used up", chinese = name.chinese + (saysQuota ? "已用完" : "额度已用完")
        guard let minutes = resetMinutes, minutes >= 0 else { return SettingsText(english, chinese) }
        let days = minutes / 1440, hours = (minutes % 1440) / 60, rest = minutes % 60
        let en: String, zh: String
        if days > 0 { en = "\(days)d \(hours)h"; zh = "\(days) 天 \(hours) 小时" }
        else if hours > 0 { en = "\(hours)h \(rest)m"; zh = "\(hours) 小时 \(rest) 分" }
        else { en = "\(max(1, rest))m"; zh = "\(max(1, rest)) 分" }
        return SettingsText(english + " · resets in " + en, chinese + " · " + zh + "后重置")
    }
    static let waiting = SettingsText("Waiting for readings", "等待读数")
    static let paused = SettingsText("Readings paused", "读数已暂停")
    static let readingServiceUnavailable = SettingsText(
        "Readings unavailable. Check the reading service connection in Settings.",
        "读数不可用，请在设置中检查读取服务连接。")
    static let waitingForFresh = SettingsText("Waiting for current readings. Refresh to retry.", "等待读数更新，可刷新重试。")
    /// #2587: a widget the lifecycle holds states why, in its menu and on the empty ring's card.
    static func suspended(_ reason: AppLifecycleState.Reason) -> SettingsText {
        switch reason {
        case .preparing, .engineStarting: return .init("Starting the reading service", "正在启动读取服务")
        case .awaitingRows: return .init("Waiting for current readings", "等待读数更新")
        case .awaitingConsent: return .init("Checking reading permissions", "正在确认读取权限")
        case .engineUnavailable: return .init("Reading service unavailable", "读取服务不可用")
        case .consentUnavailable: return .init("Could not check reading permissions", "无法确认读取权限")
        case .rowsUnavailable: return .init("Could not load readings", "无法载入读数")
        case .ready, .paused, .terminating: return paused
        }
    }
}

/// Right-click menus (cockpit, widget, status item). Terms follow the shared glossary and Settings.
extension EngineRowsText {
    static let resetPosition = SettingsText("Reset Position", "重置位置")
    static let widgetSize = SettingsText("Quota Bar Size", "额度条大小")
    static let sizeSmall = SettingsText("Small", "小")
    static let sizeMedium = SettingsText("Medium", "中")
    static let sizeLarge = SettingsText("Large", "大")
    static let help = SettingsText("Help…", "说明…")
    static let closeWindow = SettingsText("Close Window", "关闭窗口")
    /// D510/D473: ⌘M hides the cockpit; there is no minimize. Same strings as the ignition tooltip.
    static let closeCockpit = SettingsText("Close Deck", "收起完整面板")
}
