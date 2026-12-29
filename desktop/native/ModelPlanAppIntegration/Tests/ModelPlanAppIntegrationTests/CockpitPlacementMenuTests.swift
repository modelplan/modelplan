// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

@MainActor private final class PlacementConsole: EngineRowsConsoleSurface {
    var showing = false, detached = false
    var isVisibleToUser: Bool { showing && ownedWindow?.isMiniaturized != true }
    var closeRequests = 0
    var centered: [CGRect?] = [], broughtBack = 0
    var ownedWindow: NSWindow?
    var onShowingChanged: (() -> Void)?
    func show() { showing = true }
    func render() {}
    func hide() { showing = false }
    var isShowing: Bool { showing }
    var isDetached: Bool { detached }
    func requestClose() { closeRequests += 1; showing = false; onShowingChanged?() }
    func centerCockpit(onDisplay displayFrame: CGRect?) { centered.append(displayFrame) }
    func bringCockpitBack() { broughtBack += 1 }
    func ownsWindow(_ window: NSWindow?) -> Bool { window != nil && window === ownedWindow }
}

/// D635: the standard Window menu in the app menu bar, and the menu bar icon menu's cockpit placement items (attached and detached).
@MainActor final class CockpitPlacementMenuTests: XCTestCase {
    private var console: PlacementConsole?
    private let left = CGRect(x: 0, y: 0, width: 1512, height: 982), right = CGRect(x: 1512, y: 0, width: 2560, height: 1440)

    private func makeApp(language: SettingsLanguage = .english) async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("placement-menu-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await store.update { $0.language = language; $0.autoHide = false }
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            makeConsole: { [weak self] _ in let surface = PlacementConsole(); self?.console = surface; return surface }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation()
        addTeardownBlock { @MainActor in app.composition.dock.close() }
        let (first, second) = (left, right)
        app.displayList = { [(name: "Built-in Display", frame: first), (name: "Studio Display", frame: second)] }
        app.windowCommandTargetProvider = { nil }
        return app
    }

    func testTheAppMenuBarHasTheStandardWindowMenu() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        let root = app.applicationMenu
        let windowItem = try XCTUnwrap(root.items.first { $0.submenu === app.applicationWindowMenu }, "the main menu carries the Window menu")
        XCTAssertEqual(windowItem.submenu?.title, "Window")
        app.menuNeedsUpdate(app.applicationWindowMenu)
        let titles = app.applicationWindowMenu.items.filter { !$0.isSeparatorItem }.map(\.title)
        XCTAssertEqual(titles, ["Minimize", "Zoom", "Fill", "Center", "Move to Built-in Display", "Move to Studio Display", "Bring All to Front"])
        let byTitle = Dictionary(uniqueKeysWithValues: app.applicationWindowMenu.items.filter { !$0.isSeparatorItem }.map { ($0.title, $0) })
        XCTAssertEqual(byTitle["Minimize"]?.action, #selector(NSWindow.performMiniaturize(_:)))
        XCTAssertEqual(byTitle["Minimize"]?.keyEquivalent, "m")
        XCTAssertEqual(byTitle["Minimize"]?.keyEquivalentModifierMask, .command)
        XCTAssertEqual(byTitle["Zoom"]?.action, #selector(NSWindow.performZoom(_:)))
        XCTAssertEqual(byTitle["Bring All to Front"]?.action, #selector(NSApplication.arrangeInFront(_:)))
        XCTAssertEqual((byTitle["Move to Studio Display"]?.representedObject as? NSValue)?.rectValue, right)
        // One display: no Move to items, and the menu is rebuilt (not doubled) on every open.
        let only = left
        app.displayList = { [(name: "Built-in Display", frame: only)] }
        app.menuNeedsUpdate(app.applicationWindowMenu)
        XCTAssertEqual(app.applicationWindowMenu.items.filter { !$0.isSeparatorItem }.map(\.title), ["Minimize", "Zoom", "Fill", "Center", "Bring All to Front"])
    }

    func testTheWindowMenuFollowsTheAppLanguage() async throws {
        _ = NSApplication.shared
        let app = try await makeApp(language: .chinese)
        app.menuNeedsUpdate(app.applicationWindowMenu)
        XCTAssertEqual(app.applicationWindowMenu.title, "窗口")
        XCTAssertEqual(app.applicationWindowMenu.items.filter { !$0.isSeparatorItem }.map(\.title),
                       ["最小化", "缩放", "填充", "居中", "移到 Built-in Display", "移到 Studio Display", "全部置于前面"])
    }

    func testWindowCenterAndMoveActOnTheCockpitWhenItIsTheKeyWindow() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        app.toggleConsole()
        let console = try XCTUnwrap(console)
        XCTAssertTrue(console.isShowing)
        app.windowCenter(nil)
        XCTAssertEqual(console.centered.count, 1)
        let first: CGRect?? = console.centered.first
        XCTAssertNotNil(first, "one request")
        XCTAssertNil(first ?? nil, "Center: where the cockpit is")
        app.moveWindowCommandTarget(toDisplay: right)
        let last: CGRect? = console.centered.last ?? nil
        XCTAssertEqual(last, Optional(right), "Move to display")
        let fill = app.applicationWindowMenu.items.first { $0.action == #selector(EngineDockMenuApplication.windowFill(_:)) }
        XCTAssertFalse(app.validateMenuItem(try XCTUnwrap(fill)), "Fill is for resizable windows, not the cockpit")
    }

    func testDockIconClosesOnlyTheOpenDeckAcrossReopens() async throws {
        let application = NSApplication.shared
        for (language, title) in [(SettingsLanguage.english, "Close Deck"), (.chinese, "收起大面板")] {
            let app = try await makeApp(language: language)
            XCTAssertNil(app.applicationDockMenu(application))
            app.showConsole()
            let deck = try XCTUnwrap(console)
            let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 240),
                                  styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            deck.ownedWindow = window
            deck.detached = true
            for attempt in 1...2 {
                if attempt == 2 {
                    app.showConsole()
                    window.orderFront(nil)
                    window.miniaturize(nil)
                    XCTAssertTrue(window.isMiniaturized)
                    XCTAssertFalse(deck.isVisibleToUser)
                }
                let menu = try XCTUnwrap(app.applicationDockMenu(application))
                XCTAssertEqual(menu.items.map(\.title), [title])
                XCTAssertTrue(menu.items[0].isEnabled)
                XCTAssertTrue(menu.items[0].keyEquivalent.isEmpty)
                menu.performActionForItem(at: 0)
                XCTAssertFalse(deck.isShowing)
                XCTAssertNil(app.applicationDockMenu(application))
                menu.performActionForItem(at: 0)
                XCTAssertEqual(deck.closeRequests, attempt, "a stale command cannot close the Deck twice")
            }
        }
    }

    func testTheIconMenuOffersTheCockpitPlacementItemsAttachedAndDetached() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        app.renderMenu()
        let menu = try XCTUnwrap(app.liveStatusMenu)
        let titles = menu.items.map(\.title)
        XCTAssertEqual(titles.first, "Open Deck")
        XCTAssertFalse(titles.contains("Center"))
        XCTAssertFalse(titles.contains { $0.hasPrefix("Move to ") })
        menu.performActionForItem(at: 0)
        let console = try XCTUnwrap(console)
        XCTAssertTrue(console.isShowing, "a closed cockpit opens")
        for detached in [false, true] {
            console.detached = detached
            app.renderMenu()
            XCTAssertEqual(menu.items.map(\.title), titles)
        }
    }
}
