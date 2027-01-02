// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanDock
@testable import ModelPlanAppIntegration

/// The Deck, widget, status, application and system Dock menus. No window or page is created.
@MainActor final class CockpitContextMenusTests: XCTestCase {
    /// performActionForItem sends the action through NSApp: without NSApplication.shared the items do nothing, which is
    /// what happened when this class ran alone (the CI selects the changed test classes; the full suite always had it).
    override func setUp() { super.setUp(); _ = NSApplication.shared }
    private func titles(_ menu: NSMenu) -> [String] { menu.items.map { $0.isSeparatorItem ? "—" : $0.title } }

    private static let rows: [(SurfaceMenu, [String], [String])] = [
            (.dockIcon(deckOpen: false), [], []),
            (.dockIcon(deckOpen: true), ["Close Deck"], ["收起大面板"]),
            (.application, ["About ModelPlan", "Settings…", "Close", "—", "Quit ModelPlan"],
             ["关于 ModelPlan", "设置…", "关闭", "—", "退出 ModelPlan"]),
            (.deck(moved: false), ["Open Glance", "Close", "—", "Settings…", "Help…"],
             ["打开速览", "关闭", "—", "设置…", "帮助…"]),
            (.deck(moved: true), ["Open Glance", "Put back under the menu bar", "Close", "—", "Settings…", "Help…"],
             ["打开速览", "放回菜单栏下方", "关闭", "—", "设置…", "帮助…"]),
            (.widget, ["Size", "Auto-collapse", "Hide Quota Bar", "—", "Settings…", "Help…"],
             ["大小", "自动收起", "隐藏额度条", "—", "设置…", "帮助…"]),
            (.status(hasUpdate: false),
             ["Open Deck", "Open Glance", "Show Quota Bar", "—", "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan"],
             ["打开完整面板", "打开速览", "显示额度条", "—", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan"]),
            (.status(hasUpdate: true),
             ["New Version 1.0 Available…", "—", "Open Deck", "Open Glance", "Show Quota Bar", "—", "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan"],
             ["新版本 1.0 可安装…", "—", "打开完整面板", "打开速览", "显示额度条", "—", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan"]),
            // #4671: Find Quota Bar sits directly below Show Quota Bar, only while the bar is switched on.
            (.status(hasUpdate: false, quotaBarOn: true),
             ["Open Deck", "Open Glance", "Show Quota Bar", "Find Quota Bar", "—", "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan"],
             ["打开完整面板", "打开速览", "显示额度条", "找到额度条", "—", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan"]),
            (.status(hasUpdate: true, quotaBarOn: true),
             ["New Version 1.0 Available…", "—", "Open Deck", "Open Glance", "Show Quota Bar", "Find Quota Bar", "—", "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan"],
             ["新版本 1.0 可安装…", "—", "打开完整面板", "打开速览", "显示额度条", "找到额度条", "—", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan"])
    ]

    func testCockpitMenuItemsFollowTheAppLanguage() throws {
        for (surface, english, chinese) in Self.rows {
            for (language, expected) in [(SettingsLanguage.english, english), (.chinese, chinese)] {
                let component = DockSliverMenu(labels: [:], handlers: [:])
                let update = DockMenuPresentationItem(title: expected.first)
                component.replace(with: surface.items(language: language, actions: [:], update: update))
                XCTAssertEqual(titles(component.menu), expected)
                if case .application = surface {
                    let commands = component.menu.items.filter { !$0.isSeparatorItem }
                    XCTAssertEqual(commands.map(\.keyEquivalent), ["", ",", "w", "q"])
                    XCTAssertTrue(commands.dropFirst().allSatisfy { $0.keyEquivalentModifierMask == .command })
                    continue
                }
                if case .status = surface { continue }
                XCTAssertTrue(component.menu.items.allSatisfy { $0.keyEquivalent.isEmpty })
            }
        }
    }

    /// Check the same live rows that go into the review files, including disabled commands.
    static func checkedRows(_ menu: NSMenu, surface: SurfaceMenu, language: SettingsLanguage,
                            disabled: Set<SurfaceMenu.Key> = [], tick: SurfaceMenu.Key? = nil) throws -> String {
        let chinese = language == .chinese
        // The recovery block owns its trailing separator. The ordinary menu has
        // two separators of its own, and an update may add another at the top.
        var ordinary = surface.keys
        if case .status(let update, let barOn, let recovery, _) = surface, recovery != nil {
            ordinary = SurfaceMenu.status(hasUpdate: update, quotaBarOn: barOn).keys
        }
        let table = try XCTUnwrap(rows.first { $0.0.keys == ordinary }, "Unlisted menu keys: \(ordinary)")
        var expected = chinese ? table.2 : table.1
        if case .status(let update, _, let recovery?, _) = surface {
            let prefix = [recovery.value(language), chinese ? "刷新" : "Refresh", "—"]
            expected.insert(contentsOf: prefix, at: update ? 2 : 0)
        }
        XCTAssertEqual(menu.items.map { $0.isSeparatorItem ? "—" : $0.title }, expected)
        for (key, item) in zip(surface.keys, menu.items) where key != .separator {
            XCTAssertEqual(item.isEnabled, !disabled.contains(key), item.title)
            XCTAssertEqual(item.state, key == tick ? .on : .off, item.title)
            if disabled.contains(key) { XCTAssertNil(item.action, item.title) }
            if key == .size && !disabled.contains(key) {
                let sizes = try XCTUnwrap(item.submenu).items
                XCTAssertEqual(sizes.map(\.title), chinese ? ["小", "中", "大"] : ["Small", "Medium", "Large"])
                XCTAssertEqual(sizes.map(\.state), [.off, .on, .off])
                XCTAssertTrue(sizes.allSatisfy { $0.isEnabled })
            } else {
                XCTAssertNil(item.submenu, item.title)
            }
        }
        return text(menu)
    }

    private static func text(_ menu: NSMenu, indent: String = "") -> String {
        menu.items.map { item in
            if item.isSeparatorItem { return indent + "—\n" }
            let tick = item.state == .on ? "✓" : " "
            let state = item.isEnabled ? "enabled" : "disabled"
            let children = item.submenu.map { text($0, indent: indent + "  ") } ?? ""
            return "\(indent)\(tick) [\(state)] \(item.title)\n" + children
        }.joined()
    }

    /// Paused, Find cannot run: with the bar switched on its line stays and is disabled.
    func testPausedStatusMatchesTheBilingualMenuTable() throws {
        for barOn in [true, false] {
            let surface = SurfaceMenu.status(hasUpdate: false, quotaBarOn: barOn, recovery: EngineRowsText.paused)
            var disabled: Set<SurfaceMenu.Key> = [.recovery, .refresh, .openDeck, .openGlance, .settings, .help]
            if barOn { disabled.insert(.findQuotaBar) }
            for language in [SettingsLanguage.english, .chinese] {
                let component = DockSliverMenu(labels: [:], handlers: [:])
                component.replace(with: surface.items(language: language, actions: [
                    .showQuotaBar: {}, .about: {}, .feedback: {}
                ], checked: [.showQuotaBar: barOn]))
                _ = try Self.checkedRows(component.menu, surface: surface, language: language,
                                         disabled: disabled, tick: barOn ? .showQuotaBar : nil)
            }
        }
    }

    func testSizeMenuItemsCarryStableAccessibilityIdentifiers() throws {
        let host = StaticDockPreviewHost(purpose: .selfTest)
        defer { host.close() }
        host.setPresentationAllowed(true)
        let value = host.menu()
        XCTAssertEqual(value.items[0].accessibilityIdentifier(), "dock.menu.size")
        XCTAssertEqual(try XCTUnwrap(value.items[0].submenu).items.map { $0.accessibilityIdentifier() },
                       ["dock.menu.size.small", "dock.menu.size.medium", "dock.menu.size.large"])
    }

    func testCockpitMenuActionsAndCurrentSizeCheckmark() throws {
        var log: [String] = []
        let host = StaticDockPreviewHost(purpose: .selfTest)
        defer { host.close() }
        host.setPresentationAllowed(true)
        host.requestSize = { log.append("size:" + $0.rawValue) }
        host.requestHide = { log.append("hide") }
        host.requestHelp = { log.append("help") }
        let value = host.menu()
        value.performActionForItem(at: 2)
        value.performActionForItem(at: 5)
        let sizes = try XCTUnwrap(value.items[0].submenu)
        let recorded = try Self.checkedRows(value, surface: .widget, language: .english, disabled: [.autoCollapse])
        XCTAssertTrue(recorded.contains("  ✓ [enabled] Medium\n"))
        XCTAssertTrue(recorded.contains("  [disabled] Auto-collapse\n"))
        XCTAssertEqual(sizes.items.filter { $0.state == .on }.count, 1)
        sizes.performActionForItem(at: 0)
        sizes.performActionForItem(at: 2)
        XCTAssertEqual(log, ["hide", "help", "size:S", "size:L"])
    }
}
