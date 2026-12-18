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

    /// A change submitted before the first snapshot is refused (never half-applied), and the window cannot offer one:
    /// `present` loads first, so the controls only exist once a snapshot does.
    func testP239ChangeBeforeTheFirstSnapshotIsRefusedAndPresentLoadsFirst() async throws {
        let name = "P239Unloaded-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let app = try application()
        XCTAssertNil(app.editor.snapshot)
        let storedBefore = await app.editor.store.snapshot()
        do {
            try await app.editor.commit(SettingsB21Edit.language(.chinese))
            XCTFail("an edit before the first snapshot must not be accepted")
        } catch let error as SettingsEditorError { XCTAssertEqual(error, .notLoaded) }
        let stored = await app.editor.store.snapshot()
        XCTAssertEqual(stored.revision, storedBefore.revision, "nothing was written")
        XCTAssertEqual(stored.preferences.language, storedBefore.preferences.language)

        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, internalDefaults: defaults)
        defer { host.suspend() }
        await host.present(origin: .userInitiated)
        XCTAssertNotNil(app.editor.snapshot, "the window is only shown after the snapshot is loaded")
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(app.editor.snapshot?.preferences.language, .chinese)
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
        // The app loads the editor at launch and `host.present` reloads before it shows anything; a user never
        // edits an unloaded editor. Load it the same way before the first edit.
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

    /// #2007: rebuilding the frame for new inputs keeps the place the user moved it to.
    func testRebuiltFrameKeepsThePlaceTheUserMovedItTo() async throws {
        let name = "P239Placement-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, internalDefaults: defaults)
        defer { host.suspend() }
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))

        var seen = Set(NSApp.windows.map(\.windowNumber))
        func presentNewFrame() async throws -> NSWindow {
            await host.present(origin: .userInitiated)
            let window = try XCTUnwrap(NSApp.windows.first { !seen.contains($0.windowNumber) && $0.isVisible })
            seen.insert(window.windowNumber)
            return window
        }

        let first = try await presentNewFrame()
        let visible = try XCTUnwrap(first.screen ?? NSScreen.main).visibleFrame
        first.setFrameOrigin(NSPoint(x: visible.minX + 20, y: visible.minY + 30))
        let chosen = first.frame.origin
        first.close()

        await host.present(origin: .userInitiated)
        XCTAssertTrue(first.isVisible, "unchanged inputs reopen the same window")
        XCTAssertEqual(first.frame.origin, chosen)
        first.close()

        try await app.editor.commit(SettingsB21Edit.language(.english))
        let second = try await presentNewFrame()
        XCTAssertEqual(second.title, "Settings")
        XCTAssertEqual(second.frame.origin, chosen)

        // A place on no display (it was unplugged) is not carried over.
        second.close()
        let farRight = NSScreen.screens.map(\.frame.maxX).max() ?? 0
        second.setFrameOrigin(NSPoint(x: farRight + 2000, y: visible.minY + 30))
        try await app.editor.commit(TESurfaceEdit.appearance(.night))
        let third = try await presentNewFrame()
        XCTAssertTrue(NSScreen.screens.contains { $0.visibleFrame.intersects(third.frame) })
    }
}

extension SettingsFrameWindowServerTests {
    func testPageSelectionFitsTheContentAndLinksKeyboardFocus() async throws {
        let name = "P240Pages-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: {
            var environment = SettingsEnvironment()
            environment.reduceMotion = true
            return environment
        }, internalDefaults: defaults)
        defer { host.suspend() }
        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        let top = window.frame.maxY
        for id in ["models", "privacy", "appearance", "widget", "notify", "subs", "general"] {
            let key = try XCTUnwrap(frame.navigationKeys.first { $0.identifier?.rawValue == "section-" + id })
            key.performClick(nil)
            frame.layoutSubtreeIfNeeded()
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            XCTAssertEqual(frame.bounds.height, max(356, page.contentHeight + 40), accuracy: 0.5, id)
            XCTAssertEqual(window.frame.maxY, top, accuracy: 1, id)
            XCTAssertTrue(frame.navigationKeys.last?.nextKeyView === page.controls.first, id)
            XCTAssertTrue(page.controls.last?.nextKeyView === frame.navigationKeys.first, id)
            let first = try XCTUnwrap(page.controls.first)
            XCTAssertTrue(window.makeFirstResponder(first), id)
            XCTAssertTrue(window.firstResponder === first, id)
        }
    }
}
