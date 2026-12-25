// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanShell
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
    /// #3151: a language change reaches the window that is open: its title, its navigation and the consent view.
    func testChangingTheLanguageUpdatesTheOpenWindowAndTheConsentView() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true }, language: .english)
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: app.editor, presence: presence, consentEntry: entry)
        defer { preview.hide() }
        preview.show(paneID: "subscriptions")
        let window = preview.hostWindow
        func words(in view: NSView) -> [String] {
            let own = (view as? NSTextField).map { [$0.stringValue] } ?? (view as? NSButton).map { [$0.title] } ?? []
            return own + view.subviews.flatMap(words)
        }
        func isChinese(_ text: String) -> Bool { text.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) } }
        XCTAssertEqual(window.title, "Settings")
        XCTAssertTrue(words(in: entry.view).contains("Read access and tool plugins"))

        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(preview.hostWindow === window)
        XCTAssertTrue(window.isVisible)
        XCTAssertEqual(window.title, "设置")
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        XCTAssertTrue(frame.navigationKeys.allSatisfy { isChinese(($0 as? NSButton)?.accessibilityLabel() ?? "") })
        XCTAssertTrue(entry.view.window === window, "the consent view stays on the page")
        XCTAssertTrue(words(in: entry.view).contains("读取和工具插件"))
        XCTAssertFalse(words(in: entry.view).contains("Read access and tool plugins"))

        // Another page open: the consent view follows too, so it is right when the page comes back.
        preview.show(paneID: "general")
        try await app.editor.commit(SettingsB21Edit.language(.english))
        XCTAssertTrue(words(in: entry.view).contains("Read access and tool plugins"))
        XCTAssertFalse(words(in: entry.view).contains("读取和工具插件"))
    }

    /// #3151: the consent view (permissions and keys), the plugin rows and the history import of the former window
    /// are on the new pages: the same view instances, also after another page was open.
    func testSubscriptionsHostsTheConsentViewThroughPageChanges() async throws {
        let app = try application()
        await app.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: app.editor, presence: presence, consentEntry: entry)
        defer { preview.hide() }
        preview.show(paneID: "subscriptions")
        XCTAssertTrue(entry.view.window === preview.hostWindow)
        preview.show(paneID: "general")
        XCTAssertNil(entry.view.window)
        preview.show(paneID: "subscriptions")
        XCTAssertTrue(entry.view.window === preview.hostWindow)
    }

    /// #3151: every pane a menu, Glance, Deck, notice or first-run link names opens that section of the new window.
    func testEveryPaneLinkLandsOnItsSection() async throws {
        let name = "P3151Entries-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(true, forKey: "ModelPlanInternalTEWindowFrame")
        let app = try application()
        await app.reload()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, internalDefaults: defaults)
        defer { host.suspend() }
        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-general", "no pane name: the window opens on General")
        let links = [("privacy", "section-privacy"), ("subscriptions", "section-subs"), ("about", "section-about"),
                     ("diagnostics", "section-diag"), ("notifications", "section-notify"), ("dock", "section-widget"),
                     ("models", "section-models"), ("appearance", "section-appearance"), ("general", "section-general"),
                     ("plugins", "section-subs")]
        for (pane, section) in links {
            await host.present(paneID: pane, origin: .userInitiated)
            XCTAssertTrue(window.isVisible, pane)
            XCTAssertEqual(frame.selectedSection, section, pane)
            XCTAssertNil(host.surface, "the former window is not built for \(pane)")
        }
    }

    func testP243SubscriptionsKeyShowsThePageAndItsButtonOpensTheManager() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        let preview = try SettingsFramePreview(editor: app.editor, presence: presence)
        defer { preview.hide() }
        preview.show(paneID: "about")
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        var opens = 0
        preview.onManageSubscriptions = { focus in
            XCTAssertNil(focus, "the page button opens the manager without picking a subscription")
            opens += 1
        }

        let key = try XCTUnwrap(frame.navigationKeys.first { $0.identifier?.rawValue == "section-subs" })
        key.performClick(nil)

        XCTAssertEqual(opens, 0, "the section key only shows the page")
        XCTAssertEqual(frame.selectedSection, "section-subs")
        func buttons(in view: NSView) -> [NSButton] {
            view.subviews.flatMap { ($0 as? NSButton).map { [$0] } ?? buttons(in: $0) }
        }
        frame.layoutSubtreeIfNeeded()
        let manage = try XCTUnwrap(buttons(in: frame.bodyView).first { $0.title == "Manage Subscriptions…" })
        manage.performClick(nil)

        XCTAssertEqual(opens, 1)
        XCTAssertEqual(frame.selectedSection, "section-subs")
    }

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
        for (pane, key) in [("about", "section-about"), ("diagnostics", "section-diag")] {
            await host.present(paneID: pane, origin: .userInitiated)
            XCTAssertTrue(window.isVisible)
            XCTAssertEqual(frame.selectedSection, key)
        }
        let top = window.frame.maxY
        for id in ["models", "privacy", "appearance", "widget", "subs", "general"] {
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
