// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

@MainActor private final class PlacementConsole: EngineRowsConsoleSurface {
    var showing = false, detached = false
    var centered: [CGRect?] = [], broughtBack = 0
    var ownedWindow: NSWindow?
    var onShowingChanged: (() -> Void)?
    func show() { showing = true }
    func render() {}
    func hide() { showing = false }
    var isShowing: Bool { showing }
    var isDetached: Bool { detached }
    func requestClose() { showing = false; onShowingChanged?() }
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
    private func titleList(_ items: [DockMenuPresentationItem]) -> [String] { items.map { (item: DockMenuPresentationItem) -> String in item.title ?? "" } }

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

    func testTheIconMenuOffersTheCockpitPlacementItemsAttachedAndDetached() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        // Closed: Bring Cockpit Back opens it; Center and Move to wait for an open cockpit.
        var items = app.cockpitPlacementMenuItems(english: true, available: true)
        XCTAssertEqual(titleList(items), ["Bring Full Panel Back", "Center", "Move to Built-in Display", "Move to Studio Display"])
        XCTAssertNotNil(items[0].action); XCTAssertNil(items[1].action); XCTAssertNil(items[2].action)
        items[0].action?()
        let console = try XCTUnwrap(console)
        XCTAssertTrue(console.isShowing, "a closed cockpit opens")
        for detached in [false, true] {
            console.detached = detached; console.centered = []; console.broughtBack = 0
            items = app.cockpitPlacementMenuItems(english: true, available: true)
            XCTAssertTrue(items.allSatisfy { $0.action != nil }, "detached \(detached): every item is live")
            items[0].action?(); items[1].action?(); items[3].action?()
            XCTAssertEqual(console.broughtBack, 1, "detached \(detached)")
            XCTAssertEqual(console.centered.count, 2)
            let centeredNow: CGRect? = console.centered[0] ?? nil, movedTo: CGRect? = console.centered[1] ?? nil
            XCTAssertNil(centeredNow); XCTAssertEqual(movedTo, Optional(right))
        }
        XCTAssertEqual(titleList(app.cockpitPlacementMenuItems(english: false, available: true)), ["找回完整面板", "居中", "移到 Built-in Display", "移到 Studio Display"])
        XCTAssertTrue(app.cockpitPlacementMenuItems(english: true, available: false).allSatisfy { $0.action == nil }, "paused: nothing acts")
    }
}
