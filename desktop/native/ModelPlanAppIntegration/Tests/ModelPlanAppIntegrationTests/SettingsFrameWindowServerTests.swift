// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Real AppKit windows in WindowServer order, so this class runs on the GUI leg (not in the headless list).
@MainActor final class SettingsFrameWindowServerTests: XCTestCase {
    private func application() throws -> SettingsApplicationCoordinator {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("settings-frame-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return SettingsApplicationCoordinator(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json"))) { _ in }
    }

    func testP239SettingsSwitchDefaultsToTheExistingWindowAndRaisesTheFrameOverTheWidget() async throws {
        let name = "P239Settings-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }

        let widget = ProductionDockFactory.community()
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() },
                                      internalDefaults: defaults)
        defer { host.suspend(); widget.close() }

        await host.present(origin: .userInitiated)
        let classic = try XCTUnwrap((host.surface as? NativeSettingsWindowSurface)?.controller.window)
        let classicContent = try XCTUnwrap(classic.contentView)
        XCTAssertEqual(classicContent.bounds.width, 980)
        XCTAssertEqual(classic.level, .normal)
        XCTAssertTrue(classic.isVisible)

        try await app.editor.commit(SettingsB21Edit.showDock(true))
        widget.apply(try XCTUnwrap(app.latest))
        widget.setPresentationAllowed(true)
        widget.revealForUser(highlight: false)
        let widgetWindow = try XCTUnwrap(widget.nativePanel)
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let existingWindows = Set(NSApp.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let framed = try XCTUnwrap(NSApp.windows.first { !existingWindows.contains($0.windowNumber) && $0.isVisible })
        XCTAssertFalse(classic.isVisible)
        XCTAssertEqual(framed.contentView?.bounds.width, 640)
        XCTAssertGreaterThan(framed.level.rawValue, widgetWindow.level.rawValue)

        let sidebarOverlap = NSRect(x: framed.frame.minX + 12, y: framed.frame.midY - 10, width: 92, height: 20)
        widgetWindow.setFrameOrigin(sidebarOverlap.origin)
        widgetWindow.orderFrontRegardless()
        XCTAssertTrue(widgetWindow.isVisible)
        XCTAssertFalse(widgetWindow.frame.intersection(sidebarOverlap).isEmpty)
        // Let AppKit finish committing the overlapping windows to the window server.
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(1))
        var order = NSWindow.windowNumbers(options: [])?.map(\.intValue) ?? []
        while (!order.contains(framed.windowNumber) || !order.contains(widgetWindow.windowNumber)), clock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
            order = NSWindow.windowNumbers(options: [])?.map(\.intValue) ?? []
        }
        let settingsIndex = try XCTUnwrap(order.firstIndex(of: framed.windowNumber), "Settings is on screen")
        let widgetIndex = try XCTUnwrap(order.firstIndex(of: widgetWindow.windowNumber), "The overlapping widget is on screen")
        XCTAssertLessThan(settingsIndex, widgetIndex)

        defaults.removeObject(forKey: "ModelPlanInternalTEWindowFrame")
        await host.present(origin: .userInitiated)
        XCTAssertFalse(framed.isVisible)
        XCTAssertTrue(classic.isVisible)
        XCTAssertTrue(classic.contentView === classicContent)
    }

    /// Review finding on #1860: the cached frame kept the language and finish it was built with.
    func testP239ReopeningRebuildsTheFrameAfterLanguageOrAppearanceChanges() async throws {
        let name = "P239Reopen-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, internalDefaults: defaults)
        defer { host.suspend() }
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))

        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let first = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        XCTAssertEqual(first.title, "设置")
        XCTAssertEqual((first.contentView as? TEWindowFrame)?.finish, .silver)

        try await app.editor.commit(SettingsB21Edit.language(.english))
        try await app.editor.commit(TESurfaceEdit.appearance(.night))
        await host.present(origin: .userInitiated)
        let second = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        XCTAssertTrue(second === first, "The live preview replaces the frame in the same window")
        XCTAssertEqual(second.title, "Settings")
        XCTAssertEqual((second.contentView as? TEWindowFrame)?.finish, .black)
    }
}
