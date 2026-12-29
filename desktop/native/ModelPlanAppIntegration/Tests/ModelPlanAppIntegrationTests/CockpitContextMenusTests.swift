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

    func testCockpitMenuItemsFollowTheAppLanguage() throws {
        let rows: [(SurfaceMenu, [String], [String])] = [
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
             ["新版本 1.0 可安装…", "—", "打开完整面板", "打开速览", "显示额度条", "—", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan"])
        ]
        for (surface, english, chinese) in rows {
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
        XCTAssertEqual(sizes.items.filter { $0.state == .on }.count, 1)
        sizes.performActionForItem(at: 0)
        sizes.performActionForItem(at: 2)
        XCTAssertEqual(log, ["hide", "help", "size:S", "size:L"])
    }
}
