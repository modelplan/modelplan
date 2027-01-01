// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanShell
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// A view of the app that does not take a saved change in time.
@MainActor private final class StuckView {
    private var continuation: CheckedContinuation<Void, Never>?
    func wait() async { await withCheckedContinuation { continuation = $0 } }
    func release() { let old = continuation; continuation = nil; old?.resume() }
}

/// Real AppKit windows in WindowServer order, so this class runs on the GUI leg (not in the headless list).
@MainActor final class SettingsFrameWindowServerTests: XCTestCase {
    /// #4039: time each mouse press separately, including the first visit to every page.
    func testPageClicksDrawWithin100MillisecondsOnFirstAndLaterVisits() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() },
                                      scopeConsentEntry: try entry())
        tearDownOnMain { host.suspend() }
        await host.present(origin: .userInitiated)
        let window = try XCTUnwrap(host.window)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        let table = try XCTUnwrap(frame.navigationTable)
        XCTAssertEqual(table.numberOfRows, 8)
        window.makeKeyAndOrderFront(nil)
        frame.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        CATransaction.flush()

        for visit in 1...2 {
            for index in [1, 2, 3, 4, 5, 6, 7, 0] {
                let button = try XCTUnwrap(table.rowView(atRow: index, makeIfNecessary: true))
                let id = try XCTUnwrap(button.accessibilityIdentifier())
                let oldPage = try XCTUnwrap(frame.bodyView.subviews.first)
                let point = button.convert(NSPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
                // #4236: read before the click, and said only if the page does not change. A hosted Mac's click lands
                // with neither, so they are no precondition.
                let focus = "app active \(NSApp.isActive ? "yes" : "no"), window key \(window.isKeyWindow ? "yes" : "no")"
                let start = ProcessInfo.processInfo.systemUptime
                func mouse(_ type: NSEvent.EventType) throws -> NSEvent {
                    try XCTUnwrap(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: start,
                        windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                        pressure: type == .leftMouseDown ? 1 : 0))
                }
                // The sidebar selects on mouse down. Deliver both events to the window in order.
                window.sendEvent(try mouse(.leftMouseDown))
                window.sendEvent(try mouse(.leftMouseUp))
                frame.layoutSubtreeIfNeeded()
                window.displayIfNeeded()
                CATransaction.flush()
                let milliseconds = (ProcessInfo.processInfo.systemUptime - start) * 1000
                print("Settings \(id) visit \(visit): \(milliseconds) ms")
                XCTAssertLessThanOrEqual(milliseconds, 100, "\(id) visit \(visit)")
                XCTAssertEqual(frame.selectedSection, id)
                XCTAssertEqual(table.selectedRow, index)
                XCTAssertEqual(window.title, (table.view(atColumn: 0, row: index, makeIfNecessary: true) as? NSTableCellView)?.textField?.stringValue)
                let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
                XCTAssertFalse(page === oldPage, "\(id) visit \(visit): \(focus)")
                XCTAssertTrue(page.window === window)
                XCTAssertGreaterThan(page.contentHeight, 0)
                XCTAssertFalse(page.subviews.isEmpty)
                XCTAssertFalse(page.needsDisplay)
            }
        }
    }

    /// The file the last `application()` saves to.
    private var storeFile: URL?

    private func newDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("settings-frame-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return directory
    }

    /// From here on a save is refused: a folder stands where the store puts its file. With `false` it can save again.
    private func refuseWrites(_ refuse: Bool = true) throws {
        let file = try XCTUnwrap(storeFile)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        if refuse { try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false) }
    }

    /// The switch or menu with this spoken name.
    private func control(_ name: String, in view: NSView) -> NSControl? {
        if let found = view as? NSControl, found.accessibilityLabel() == name,
           found is NSSegmentedControl || found is NSPopUpButton || found is NSSwitch { return found }
        for child in view.subviews { if let found = control(name, in: child) { return found } }
        return nil
    }

    private func position(_ control: NSControl?) -> Int {
        if let toggle = control as? NSSwitch { return toggle.state == .on ? 1 : 0 }
        return (control as? NSSegmentedControl)?.selectedSegment ?? (control as? NSPopUpButton)?.indexOfSelectedItem ?? -1
    }

    private func press(_ control: NSControl) {
        let next = position(control) == 0 ? 1 : 0
        if let menu = control as? NSPopUpButton { menu.selectItem(at: next) }
        else if let toggle = control as? NSSwitch { toggle.state = next == 1 ? .on : .off }
        else { (control as? NSSegmentedControl)?.selectedSegment = next }
        _ = control.sendAction(control.action, to: control.target)
    }

    /// #3151: every page that saves says a refused save in the window's one status line, and its control goes back.
    func testARefusedSaveIsSaidInTheStatusLineAndTheControlShowsTheSavedValue() async throws {
        let sentences: [(SettingsLanguage, String)] = [
            (.english, "Could not save this change. The saved settings are retained."),
            (.chinese, "无法保存此次更改，已保留原设置。"),
        ]
        for (language, sentence) in sentences {
            let app = try application()
            await app.reload()
            try await app.editor.commit(SettingsB21Edit.language(language))
            var context = app.editor.context
            context.configureV1NormalEntry()
            context.notificationAuthorization = .authorized
            context.notificationServiceObserved = true
            context.unavailableControls.removeValue(forKey: .notificationConsent)
            context.observeNotificationDelivery(true)
            app.editor.update(context: context)
            let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
            try refuseWrites()
            let english = language == .english
            let notifications = try XCTUnwrap(SettingsCatalogue.rows(preferences: app.editor.snapshot?.preferences ?? .init(),
                context: app.editor.context, paneID: "notifications", structure: .te).first { $0.key == .notificationConsent })
            let models = english ? "Show all models" : "显示全部模型"
            // One control of every page that saves, each in a window that has had nothing to say yet.
            let pages = [("general", english ? "Language" : "语言"),
                         ("appearance", english ? "Contrast" : "对比度"),
                         ("dock", english ? "Show the Quota Bar" : "显示额度条"),
                         ("notifications", notifications.title.value(language)),
                         ("models", models),
                         ("privacy", english ? "Show project names" : "显示项目名")]
            for (pane, name) in pages {
                let what = "\(language.rawValue) \(pane)"
                let preview = try SettingsFramePreview(editor: app.editor, presence: presence)
                defer { preview.hide() }
                preview.show(paneID: pane)
                let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
                frame.layoutSubtreeIfNeeded()
                XCTAssertNil(frame.statusText, what)
                let pressed = try XCTUnwrap(control(name, in: frame.bodyView), what)
                let saved = position(pressed)
                press(pressed)
                try await wait(what + ": the sentence appears") { frame.statusText == sentence }
                try await wait(what + ": the control shows the saved value") {
                    self.position(self.control(name, in: frame.bodyView)) == saved
                }
                preview.show(paneID: "about")
                XCTAssertEqual(frame.statusText, sentence, what + ": the line is the window's, on every page")
                if pane == "models" {
                    // The next change that is saved takes the sentence away.
                    try refuseWrites(false)
                    preview.show(paneID: pane)
                    press(try XCTUnwrap(control(name, in: frame.bodyView), what))
                    try await wait(what + ": the sentence is gone") { frame.statusText == nil }
                    try refuseWrites()
                }
            }
        }
    }

    /// #3151: a change that is saved but that an app view missed warns in the same line.
    func testASavedChangeThatAViewMissedWarnsInTheStatusLine() async throws {
        let warnings: [(SettingsLanguage, String)] = [
            (.english, "Settings saved, but some app views could not update. Reopen the app to retry."),
            (.chinese, "设置已保存，但部分应用视图未能更新。请重新打开应用后重试。"),
        ]
        for (language, warning) in warnings {
            let file = try newDirectory().appendingPathComponent("preferences.json")
            let store = try SettingsStore(url: file)
            try await store.update { $0.language = language; $0.followsSystemLanguage = false }
            let editor = SettingsEditor(store: store, commitObserverLimit: .milliseconds(30))
            await editor.reload()
            let view = StuckView()
            defer { view.release() }
            _ = editor.observeCommittedEdits { _ in await view.wait() }
            let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
            let preview = try SettingsFramePreview(editor: editor, presence: presence)
            defer { preview.hide() }
            preview.show(paneID: "privacy")
            let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
            frame.layoutSubtreeIfNeeded()
            XCTAssertNil(frame.statusText, language.rawValue)
            let name = language == .english ? "Show project names" : "显示项目名"
            let pressed = try XCTUnwrap(control(name, in: frame.bodyView))
            let before = position(pressed)
            press(pressed)
            try await wait("the warning appears") { frame.statusText == warning }
            try await wait("the change is saved and shown") {
                !editor.isSaving && self.position(self.control(name, in: frame.bodyView)) != before
            }
        }
    }

    /// The Subscriptions rows use the same line, and the page has none of its own.
    func testARefusedRowChangeOnSubscriptionsIsSaidInTheSameLine() async throws {
        let (app, _, frame, ids) = try await subscriptions(maximumHeight: 600)
        try refuseWrites()
        let id = try XCTUnwrap(ids.last)
        let toggle = try XCTUnwrap(find("subscriptions.visible." + id, in: frame.bodyView) as? NSSwitch)
        toggle.scrollToVisible(toggle.bounds)
        XCTAssertTrue(inSight(toggle, frame))
        XCTAssertTrue(toggle.sendAction(toggle.action, to: toggle.target))
        try await wait("the window says so") {
            frame.statusText == "Could not save this change. The saved settings are retained."
        }
        XCTAssertNil(find("settings.status", in: frame.bodyView), "no second line inside the page")
        frame.layoutSubtreeIfNeeded()
        let footer = try XCTUnwrap(find("settings.status", in: frame))
        XCTAssertTrue(frame.bounds.contains(frame.convert(footer.bounds, from: footer)))
        try await wait("the switch shows the saved value") {
            (self.find("subscriptions.visible." + id, in: frame.bodyView) as? NSSwitch)?.state == .on
        }
        XCTAssertEqual(app.editor.snapshot?.preferences.subscriptions.hiddenIDs.contains(id), false)
    }

    private func application() throws -> SettingsApplicationCoordinator {
        let file = try newDirectory().appendingPathComponent("preferences.json")
        storeFile = file
        return SettingsApplicationCoordinator(store: try SettingsStore(url: file)) { _ in }
    }

    func testOfficialEditionOpensTheNewWindowAndRaisesItOverTheWidget() async throws {
        let widget = ProductionDockFactory.community()
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend(); widget.close() }
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.showDock(true))
        widget.apply(try XCTUnwrap(app.latest))
        widget.setPresentationAllowed(true)
        widget.revealForUser(highlight: false)
        let widgetWindow = try XCTUnwrap(widget.nativePanel)
        let existingWindows = Set(NSApp.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let framed = try XCTUnwrap(NSApp.windows.first { !existingWindows.contains($0.windowNumber) && $0.isVisible })
        XCTAssertNil(host.surface)
        XCTAssertTrue(host.window === framed)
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

        await host.present(origin: .userInitiated)
        XCTAssertTrue(host.window === framed)
        XCTAssertNil(host.surface)
        // Other tests of this process may have left their Settings windows open.
        XCTAssertEqual(NSApp.windows.filter {
            !existingWindows.contains($0.windowNumber) && $0.isVisible && $0.contentView is TEWindowFrame
        }.count, 1)
    }

    /// A change submitted before the first snapshot is refused (never half-applied), and the window cannot offer one:
    /// `present` loads first, so the controls only exist once a snapshot does.
    func testP239ChangeBeforeTheFirstSnapshotIsRefusedAndPresentLoadsFirst() async throws {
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

        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend() }
        await host.present(origin: .userInitiated)
        XCTAssertNotNil(app.editor.snapshot, "the window is only shown after the snapshot is loaded")
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(app.editor.snapshot?.preferences.language, .chinese)
    }

    /// Review finding on #1860: the cached frame kept the language and finish it was built with.
    func testP239ReopeningRebuildsTheFrameAfterLanguageOrAppearanceChanges() async throws {
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend() }
        // The app loads the editor at launch and `host.present` reloads before it shows anything; a user never
        // edits an unloaded editor. Load it the same way before the first edit.
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))

        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let first = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        XCTAssertEqual(first.title, "通用")
        XCTAssertEqual((first.contentView as? TEWindowFrame)?.finish, .silver)

        try await app.editor.commit(SettingsB21Edit.language(.english))
        try await app.editor.commit(TESurfaceEdit.appearance(.night))
        await host.present(origin: .userInitiated)
        let second = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        XCTAssertTrue(second === first, "The live preview replaces the frame in the same window")
        XCTAssertEqual(second.title, "General")
        XCTAssertEqual((second.contentView as? TEWindowFrame)?.finish, .black)
    }

    /// #2007: rebuilding the frame for new inputs keeps the place the user moved it to.
    func testRebuiltFrameKeepsThePlaceTheUserMovedItTo() async throws {
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend() }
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
        await host.present(paneID: "privacy")
        first.close()

        try await app.editor.commit(SettingsB21Edit.language(.english))
        let second = try await presentNewFrame()
        XCTAssertEqual((second.contentView as? TEWindowFrame)?.selectedSection, "section-privacy")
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
        tearDownOnMain { preview.hide() }
        preview.show(paneID: "subscriptions")
        let window = preview.hostWindow
        func words(in view: NSView) -> [String] {
            let own = (view as? NSTextField).map { [$0.stringValue] } ?? (view as? NSButton).map { [$0.title] } ?? []
            return own + view.subviews.flatMap(words)
        }
        func isChinese(_ text: String) -> Bool { text.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) } }
        XCTAssertEqual(window.title, "Subscriptions")
        // A heading inside the hosted view is in the window's small capitals.
        let heading = "READ ACCESS AND TOOL PLUGINS"
        XCTAssertTrue(words(in: entry.view).contains(heading))

        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(preview.hostWindow === window)
        XCTAssertTrue(window.isVisible)
        XCTAssertEqual(window.title, "订阅")
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        let table = try XCTUnwrap(frame.navigationTable)
        for index in 0..<table.numberOfRows {
            let cell = try XCTUnwrap(table.view(atColumn: 0, row: index, makeIfNecessary: true) as? NSTableCellView)
            XCTAssertTrue(isChinese(cell.textField?.stringValue ?? ""))
        }
        XCTAssertTrue(entry.view.window === window, "the consent view stays on the page")
        XCTAssertTrue(words(in: entry.view).contains("读取和工具插件"))
        XCTAssertFalse(words(in: entry.view).contains(heading))

        // Another page open: the consent view follows too, so it is right when the page comes back.
        preview.show(paneID: "general")
        try await app.editor.commit(SettingsB21Edit.language(.english))
        XCTAssertTrue(words(in: entry.view).contains(heading))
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
        tearDownOnMain { preview.hide() }
        func checkSplit() throws {
            let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
            frame.layoutSubtreeIfNeeded()
            let sidebar = try XCTUnwrap(frame.navigationTable?.superview)
            let detail = try XCTUnwrap(frame.bodyView.enclosingScrollView?.superview)
            XCTAssertEqual(sidebar.frame.minX, 0)
            XCTAssertEqual(sidebar.frame.width, 163)
            XCTAssertEqual(detail.frame.minX, 164)
            XCTAssertEqual(detail.frame.width, 476)
        }
        preview.show(paneID: "subscriptions")
        XCTAssertTrue(entry.view.window === preview.hostWindow)
        try checkSplit()
        preview.show(paneID: "general")
        XCTAssertNil(entry.view.window)
        try checkSplit()
        preview.show(paneID: "subscriptions")
        XCTAssertTrue(entry.view.window === preview.hostWindow)
        try checkSplit()
    }

    /// #3151: every pane a menu, Glance, Deck, notice or first-run link names opens that section of the new window.
    func testEveryPaneLinkLandsOnItsSection() async throws {
        let app = try application()
        await app.reload()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend() }
        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-general", "no pane name: the window opens on General")
        let links = [("privacy", "section-privacy"), ("subscriptions", "section-subs"), ("about", "section-about"),
                     ("diagnostics", "section-diag"), ("notifications", "section-notify"), ("dock", "section-widget"),
                     ("models", "section-appearance"), ("appearance", "section-appearance"), ("general", "section-general"),
                     ("plugins", "section-subs"), ("order", "section-subs"), ("updates", "section-general"),
                     ("updateStatus", "section-general"), ("updateChannelSummary", "section-general"),
                     ("exportDiagnosticsAbout", "section-diag"), ("feedback", "section-diag")]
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
        let preview = try SettingsFramePreview(editor: app.editor, presence: presence, consentEntry: try entry())
        tearDownOnMain { preview.hide() }
        preview.show(paneID: "about")
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        frame.navigationTable?.selectRowIndexes(IndexSet(integer: 4), byExtendingSelection: false)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        func buttons(in view: NSView) -> [NSButton] {
            view.subviews.flatMap { ($0 as? NSButton).map { [$0] } ?? buttons(in: $0) }
        }
        frame.layoutSubtreeIfNeeded()
        let manage = try XCTUnwrap(buttons(in: frame.bodyView).first { $0.title == "Add…" })
        manage.performClick(nil)
        XCTAssertTrue(window === preview.hostWindow)
        XCTAssertEqual(frame.selectedSection, "section-subs")
    }

    func testPageSelectionFitsTheContentAndLinksKeyboardFocus() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: {
            var environment = SettingsEnvironment()
            environment.reduceMotion = true
            return environment
        })
        tearDownOnMain { host.suspend() }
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
        for (index, id) in [(5, "privacy"), (1, "appearance"), (2, "widget"), (4, "subs"), (0, "general")] {
            frame.navigationTable?.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
            frame.layoutSubtreeIfNeeded()
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            XCTAssertEqual(window.frame.height, 580, accuracy: 0.5, id)
            XCTAssertEqual(window.frame.maxY, top, accuracy: 1, id)
            XCTAssertTrue(frame.navigationTable?.nextKeyView === page.controls.first, id)
            XCTAssertTrue(page.controls.last?.nextKeyView === frame.navigationTable, id)
            let first = try XCTUnwrap(page.controls.first)
            XCTAssertTrue(window.makeFirstResponder(first), id)
            XCTAssertTrue(window.firstResponder === first, id)
        }
    }

    // MARK: - #3151: the carried-over parts are part of the page

    /// Invented subscriptions; no account on this Mac is read.
    private static let inventedTools = ["claude", "codex", "cursor", "kiro", "gemini", "kimi", "zai", "qwen", "copilot"]

    private func nineSubscriptions(_ app: SettingsApplicationCoordinator) -> [String] {
        var context = app.editor.context
        context.subscriptions = Self.inventedTools.enumerated().map { index, tool in
            let name = "Invented plan \(index + 1) with a longer name"
            return SettingsSubscription(id: tool + "#invented", name: .init(name, name), source: .fresh, tool: tool)
        }
        app.editor.update(context: context)
        return context.subscriptions.map(\.id)
    }

    private func entry() throws -> ScopeConsentEntry {
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        return ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
    }

    private func find(_ id: String, in view: NSView) -> NSView? {
        if view.accessibilityIdentifier() == id { return view }
        for child in view.subviews { if let found = find(id, in: child) { return found } }
        return nil
    }

    /// The whole view is inside what the right side shows. Not `visibleRect`: since macOS 14 it reaches past the bounds
    /// of a view that does not clip.
    private func inSight(_ view: NSView, _ frame: TEWindowFrame) -> Bool {
        guard let clip = frame.bodyView.superview as? NSClipView, view.bounds.height > 0 else { return false }
        return clip.bounds.insetBy(dx: -1, dy: -1).contains(clip.convert(view.bounds, from: view))
    }

    private func wait(_ what: String, _ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(10))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition(), what)
    }

    private func subscriptions(maximumHeight: CGFloat, plugins: Bool = false, pane: String = "subscriptions")
        async throws -> (SettingsApplicationCoordinator, SettingsFramePreview, TEWindowFrame, [String]) {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let ids = nineSubscriptions(app)
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: app.editor, presence: presence, consentEntry: try entry(),
                                               cockpitPlugins: plugins ? CockpitPluginSettingsModel() : nil)
        tearDownOnMain { preview.hide() }
        let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
        frame.maximumContentHeight = maximumHeight
        preview.show(paneID: pane)
        try await wait("the rows are on the page") { self.find("subscriptions.row." + ids[8], in: frame.bodyView) != nil }
        frame.layoutSubtreeIfNeeded(); frame.layoutSubtreeIfNeeded()
        return (app, preview, frame, ids)
    }

    func testSubscriptionsIsPartOfThePageAndEveryRowFitsItsColumn() async throws {
        let (_, _, frame, ids) = try await subscriptions(maximumHeight: 600)
        let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
        try await wait("the page has the pane's height") { page.contentHeight > 700 }
        frame.layoutSubtreeIfNeeded()
        let scroll = try XCTUnwrap(frame.bodyView.enclosingScrollView, "the right side scrolls as one")
        XCTAssertFalse(scroll.hasHorizontalScroller)
        XCTAssertEqual(frame.window?.frame.height, 580)
        let panes = page.subviews.compactMap { $0 as? SettingsHostedPane }
        XCTAssertEqual(panes.count, 2)
        let list = try XCTUnwrap(find("subscriptions.rows", in: page) as? NSStackView)
        let listPane = try XCTUnwrap(panes.first)
        XCTAssertTrue(list.isDescendant(of: listPane))
        XCTAssertEqual(list.edgeInsets.top, 8)
        let caption = try XCTUnwrap(find("subscriptions.added.note", in: list))
        XCTAssertGreaterThanOrEqual(caption.convert(caption.bounds, to: page).minY - listPane.frame.minY, 7)
        let permissionPane = try XCTUnwrap(panes.last as? SettingsSubscriptionsPane)
        let heading = try XCTUnwrap(permissionPane.permissionsHeading)
        XCTAssertGreaterThan(heading.convert(heading.bounds, to: page).minY, listPane.frame.maxY)
        XCTAssertNil(find("scope.row.permissions", in: listPane))
        XCTAssertNotNil(find("scope.row.permissions", in: permissionPane))
        for id in ids {
            let row = try XCTUnwrap(find("subscriptions.row." + id, in: frame.bodyView), id)
            let index = try XCTUnwrap(list.arrangedSubviews.firstIndex(of: row))
            if id != ids.last {
                let divider = try XCTUnwrap(list.arrangedSubviews.dropFirst(index + 1).first as? NSStackView)
                let line = try XCTUnwrap(divider.arrangedSubviews.first as? NSBox)
                XCTAssertEqual(line.boxType, .separator)
                XCTAssertGreaterThan(line.bounds.width, 0)
                XCTAssertGreaterThan(line.convert(line.bounds, to: list).minX, 0)
            }
            let top = try XCTUnwrap((row as? NSStackView)?.arrangedSubviews.first as? NSStackView)
            let disclosure = try XCTUnwrap(find("subscriptions.details." + id, in: row) as? NSButton)
            XCTAssertTrue(top.arrangedSubviews.first === disclosure)
            XCTAssertEqual(disclosure.imagePosition, .imageOnly)
            XCTAssertEqual(disclosure.contentTintColor, .secondaryLabelColor)
            XCTAssertNotNil(disclosure.image)
            XCTAssertTrue(row.enclosingScrollView === scroll, "\(id): no scroll box of its own")
            let across = row.convert(row.bounds, to: frame.bodyView)
            XCTAssertGreaterThanOrEqual(across.minX, 0, id)
            XCTAssertLessThanOrEqual(across.maxX, 432 + 20.5, id)
            let name = try XCTUnwrap(find("subscriptions.name." + id, in: row) as? NSButton)
            XCTAssertTrue(name.toolTip?.contains(name.title) == true, id)
            for part in ["name", "visible", "drag", "details", "cap.quota", "cap.history", "cap.session"] {
                let view = try XCTUnwrap(find("subscriptions.\(part)." + id, in: row), "\(id) \(part)")
                XCTAssertFalse(view.isHiddenOrHasHiddenAncestor, "\(id) \(part)")
                XCTAssertGreaterThan(view.bounds.width, 10, "\(id) \(part)")
                XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(view.convert(view.bounds, to: row)), "\(id) \(part)")
            }
        }
        // A row with wide keys keeps its text readable: the keys go under it, so no word is broken in two.
        let permissions = try XCTUnwrap(find("scope.row.permissions", in: frame.bodyView))
        let access = try XCTUnwrap(heading.superview as? NSStackView)
        let permissionIndex = try XCTUnwrap(access.arrangedSubviews.firstIndex(of: permissions))
        XCTAssertEqual((access.arrangedSubviews.dropFirst(permissionIndex + 1).first as? NSBox)?.boxType, .separator)
        func fields(_ view: NSView) -> [NSTextField] { ((view as? NSTextField).map { [$0] } ?? []) + view.subviews.flatMap(fields) }
        XCTAssertFalse(fields(permissions).isEmpty)
        for field in fields(permissions) { XCTAssertGreaterThanOrEqual(field.bounds.width, 200, field.stringValue) }
        // The card starts seven points under its heading. Its first line and its end keep clear of the border.
        let name = try XCTUnwrap(fields(permissions).first)
        let cardTop = heading.convert(heading.bounds, to: page).maxY + 7
        XCTAssertEqual(name.convert(name.bounds, to: page).minY - cardTop, 6, accuracy: 1)
        let lowest = try XCTUnwrap(access.arrangedSubviews.last)
        XCTAssertNotEqual((lowest as? NSBox)?.boxType, .separator, "no divider ends the card")
        XCTAssertGreaterThanOrEqual(permissionPane.frame.maxY - lowest.convert(lowest.bounds, to: page).maxY, 5.5)
        let reset = try XCTUnwrap(find("subscriptions.resetOrder", in: frame.bodyView) as? NSButton)
        XCTAssertFalse(reset.isEnabled)
        let first = try XCTUnwrap(find("subscriptions.visible." + ids[0], in: frame.bodyView) as? NSSwitch)
        XCTAssertEqual(first.accessibilityCustomActions()?.count, 1)
        XCTAssertNil(find("subscriptions.up." + ids[0], in: frame.bodyView))
        XCTAssertNil(find("subscriptions.down." + ids[0], in: frame.bodyView))
        XCTAssertGreaterThanOrEqual(reset.bounds.width, reset.intrinsicContentSize.width - 0.5, "the whole title shows")
        // The last row is reached by scrolling the one right side.
        let last = try XCTUnwrap(find("subscriptions.row." + ids[8], in: frame.bodyView))
        let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
        XCTAssertGreaterThan(frame.bodyView.bounds.height, clip.bounds.height)
        let before = clip.bounds.origin
        XCTAssertFalse(inSight(last, frame), "nine rows are more than one display's worth")
        last.scrollToVisible(last.bounds)
        XCTAssertNotEqual(clip.bounds.origin, before)
        XCTAssertTrue(inSight(last, frame))
        let details = try XCTUnwrap(find("subscriptions.details." + ids[8], in: last) as? NSButton)
        let collapsedHeight = last.bounds.height
        details.performClick(nil)
        try await wait("the last row expands") {
            frame.layoutSubtreeIfNeeded()
            return (self.find("subscriptions.row." + ids[8], in: frame.bodyView)?.bounds.height ?? 0) > collapsedHeight
        }
        let expanded = try XCTUnwrap(find("subscriptions.row." + ids[8], in: frame.bodyView))
        let opened = try XCTUnwrap(find("subscriptions.details." + ids[8], in: expanded) as? NSButton)
        XCTAssertNotEqual(opened.image?.tiffRepresentation, details.image?.tiffRepresentation)
        expanded.scrollToVisible(expanded.bounds)
        XCTAssertTrue(inSight(expanded, frame))
    }

    func testSubscriptionLinkExpandsTheAccountAndRepeatSelectionKeepsDraftAndScroll() async throws {
        let (_, preview, frame, ids) = try await subscriptions(maximumHeight: 600)
        let window = preview.hostWindow
        let page = try XCTUnwrap(frame.bodyView.subviews.first)
        let id = try XCTUnwrap(ids.last)
        window.miniaturize(nil)
        preview.show(paneID: "subscriptions")
        preview.reveal(id)
        try await wait("the last subscription is expanded") {
            guard let row = self.find("subscriptions.row." + id, in: frame.bodyView) else { return false }
            return self.inSight(row, frame) && self.find("subscriptions.management." + id, in: row) != nil
        }
        XCTAssertFalse(window.isMiniaturized)
        let key = try XCTUnwrap(find("subscriptions.name." + id, in: page) as? NSButton)
        key.performClick(nil)
        let field = try XCTUnwrap(find("settings.alias." + id, in: page) as? NSTextField)
        field.stringValue = "Draft"
        let scroll = try XCTUnwrap(frame.bodyView.enclosingScrollView)
        let origin = scroll.contentView.bounds.origin
        frame.navigationTable?.selectRowIndexes(IndexSet(integer: 4), byExtendingSelection: false)
        XCTAssertTrue(frame.bodyView.subviews.first === page)
        XCTAssertEqual(field.stringValue, "Draft")
        XCTAssertEqual(scroll.contentView.bounds.origin, origin)
        preview.show(paneID: "subscriptions")
        XCTAssertEqual(scroll.contentView.bounds.origin, origin)
        XCTAssertEqual(field.stringValue, "Draft")
        preview.reveal("missing")
        XCTAssertEqual(frame.selectedSection, "section-subs")
        XCTAssertTrue(window.isVisible)
    }

    func testAnAliasIsEditedInTheRowWithoutAMouse() async throws {
        let (app, preview, frame, ids) = try await subscriptions(maximumHeight: 600)
        let window = preview.hostWindow
        let key = try XCTUnwrap(find("subscriptions.name." + ids[0], in: frame.bodyView) as? NSButton, "the name is a key")
        let field = try XCTUnwrap(find("settings.alias." + ids[0], in: frame.bodyView) as? NSTextField)
        XCTAssertTrue(field.isHiddenOrHasHiddenAncestor, "no field stands open")
        XCTAssertTrue(window.makeFirstResponder(key), "the name is reached by keyboard")

        key.performClick(nil)
        XCTAssertFalse(field.isHiddenOrHasHiddenAncestor)
        let editor = try XCTUnwrap(field.currentEditor() as? NSTextView, "the cursor is in the field")
        editor.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        try await wait("Escape puts the name back") { field.isHiddenOrHasHiddenAncestor && window.firstResponder === key }

        key.performClick(nil)
        let second = try XCTUnwrap(field.currentEditor() as? NSTextView)
        second.insertText("Work", replacementRange: NSRange(location: 0, length: second.string.utf16.count))
        second.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try await wait("the alias is saved") { app.editor.snapshot?.preferences.subscriptionSettings[ids[0]]?.alias == "Work" }
        try await wait("the row shows it and the field is away") {
            guard let now = self.find("subscriptions.name." + ids[0], in: frame.bodyView) as? NSButton else { return false }
            return now.title == "Work" && !now.isHidden
        }
    }

    func testAPluginsLinkLandsWithItsRowsInSight() async throws {
        let (_, _, frame, _) = try await subscriptions(maximumHeight: 500, plugins: true, pane: "plugins")
        let first = try XCTUnwrap(CockpitPluginCatalogue.listed().first?.id)
        try await wait("the plugin rows are on the page") {
            self.find("settings.cockpitPlugins.\(first).name", in: frame.bodyView) != nil
        }
        for id in ["settings.section.plugins", "settings.cockpitPlugins.\(first).name"] {
            try await wait(id + " is in sight without scrolling by hand") {
                frame.layoutSubtreeIfNeeded()
                guard let view = self.find(id, in: frame.bodyView) else { return false }
                return self.inSight(view, frame)
            }
        }
    }

    /// The design review's cut-off title: the window takes the height the page has once the cache size is there.
    func testDataAndPrivacyFitsItsWindowAfterTheCacheSizeArrives() async throws {
        for (language, bytes) in [(SettingsLanguage.english, Int64(0)), (.english, 12_345_000_000), (.chinese, 0)] {
            let app = try application()
            await app.reload()
            try await app.editor.commit(SettingsB21Edit.language(language))
            let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
            let preview = try SettingsFramePreview(editor: app.editor, presence: presence, measureCache: { bytes })
            defer { preview.hide() }
            preview.show(paneID: "privacy")
            let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
            let size = TEPrivacySection.sizeLabel(bytes)
            func shows(_ view: NSView) -> Bool {
                (view is TEWindowValueText && view.accessibilityLabel() == size) || view.subviews.contains(where: shows)
            }
            try await wait("the size arrives") { shows(frame.bodyView) }
            try await wait("the window fits the privacy page after the size arrives") {
                frame.layoutSubtreeIfNeeded()
                guard let page = frame.bodyView.subviews.first as? TESettingsPage else { return false }
                let window = preview.hostWindow
                let height = max(window.contentMinSize.height, page.contentHeight)
                return abs(frame.bounds.height - height) <= 0.5 &&
                    abs(window.contentRect(forFrameRect: window.frame).height - frame.bounds.height) <= 0.5
            }
            frame.layoutSubtreeIfNeeded()
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            let context = "\(language.rawValue) \(bytes)"
            XCTAssertEqual(preview.hostWindow.frame.height, 580, accuracy: 0.5, context)
            XCTAssertEqual(preview.hostWindow.contentRect(forFrameRect: preview.hostWindow.frame).height, frame.bounds.height,
                           accuracy: 0.5, context)
            XCTAssertEqual(frame.bodyView.superview?.bounds.minY ?? -1, 0, accuracy: 0.5, context)
        }
    }

    /// The words and controls offered by each page in either appearance.
    private struct Offer {
        var controls: Set<String> = []
        var words: Set<String> = []
    }

    private func collect(_ view: NSView, into offer: inout Offer) {
        var words = [view.accessibilityLabel() ?? ""]
        if let button = view as? NSButton, !(view is NSPopUpButton) { words.append(button.title) }
        if let menu = view as? NSPopUpButton { words += menu.itemTitles }
        if let field = view as? NSTextField { words.append(field.stringValue) }
        if let choices = view as? NSSegmentedControl { words += (0..<choices.segmentCount).map { choices.label(forSegment: $0) ?? "" } }
        words.removeAll(where: \.isEmpty)
        offer.words.formUnion(words)
        if view is NSButton || view is NSSegmentedControl || view is NSStepper || (view as? NSTextField)?.isEditable == true {
            let identifier: String? = view.accessibilityIdentifier()
            offer.controls.insert(([identifier ?? ""] + words).joined(separator: "|"))
        }
        for child in view.subviews { collect(child, into: &offer) }
    }

    func testSettingsWindowUsesSystemChromeAndKeepsTheSelectedButtonOn() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        tearDownOnMain { host.suspend() }
        let before = Set(NSApplication.shared.windows.map(\.windowNumber))
        await host.present(origin: .userInitiated)
        let window = try XCTUnwrap(NSApp.windows.first { !before.contains($0.windowNumber) && $0.isVisible })
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertNil(host.surface, "the former window is not built")
        XCTAssertFalse(window.styleMask.contains(.fullSizeContentView), "the content leaves the system's title bar alone")
        XCTAssertEqual(window.titleVisibility, .visible)
        XCTAssertFalse(window.titlebarAppearsTransparent)
        XCTAssertTrue(window.isOpaque)
        XCTAssertEqual(window.title, "General", "the title names the page shown")
        XCTAssertEqual(frame.bounds.width, 640)
        let table = try XCTUnwrap(frame.navigationTable)
        XCTAssertEqual(table.numberOfRows, 8)
        XCTAssertEqual(table.selectedRow, 0)
        XCTAssertEqual(table.accessibilityRole(), .table)
        XCTAssertFalse(table.allowsMultipleSelection)
        XCTAssertFalse(table.allowsEmptySelection)
        table.selectRowIndexes(IndexSet(integer: 0), byExtendingSelection: false)
        XCTAssertEqual(table.selectedRow, 0, "the selected page stays marked")
        table.selectRowIndexes(IndexSet(integer: 1), byExtendingSelection: false)
        XCTAssertEqual(window.title, "Appearance")
    }

    func testTheDeckFollowsSystemAppearanceOnlyWhenSelected() async throws {
        let app = try application()
        await app.reload()
        let editor = app.editor
        try await editor.commit(TESurfaceEdit.appearance(.system))
        var environment = editor.environment
        environment.darkAppearance = false
        editor.update(environment: environment)
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence)
        defer { preview.hide() }
        preview.show(paneID: "appearance")
        let window = preview.hostWindow
        XCTAssertEqual((window.contentView as? TEWindowFrame)?.finish, .silver)
        environment.darkAppearance = true
        environment.increaseContrast = true
        environment.reduceMotion = true
        editor.update(environment: environment)
        XCTAssertEqual((window.contentView as? TEWindowFrame)?.finish, .black)
        XCTAssertEqual(preview.selectedSection, "section-appearance")
        try await editor.commit(TESurfaceEdit.appearance(.day))
        XCTAssertEqual((window.contentView as? TEWindowFrame)?.finish, .silver)
        try await editor.commit(TESurfaceEdit.appearance(.night))
        environment.darkAppearance = false
        editor.update(environment: environment)
        XCTAssertEqual((window.contentView as? TEWindowFrame)?.finish, .black)
        XCTAssertNil(window.appearance)
        XCTAssertEqual(window.frame.size, NSSize(width: 640, height: 580))
    }

    func testEveryPageOffersTheSameControlsAndWordsInLightAndDark() async throws {
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.english))
        let ids = nineSubscriptions(app)
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let plugin = try XCTUnwrap(CockpitPluginCatalogue.listed().first?.id)
        let panes = ["general", "appearance", "dock", "notifications", "subscriptions", "privacy", "diagnostics", "about"]
        var offers: [TEWindowFrame.Finish: [String: Offer]] = [:]
        for finish in TEWindowFrame.Finish.allCases {
            try await app.editor.commit(TESurfaceEdit.appearance(finish == .black ? .night : .day))
            let preview = try SettingsFramePreview(editor: app.editor, presence: presence, consentEntry: try entry(),
                                                   cockpitPlugins: CockpitPluginSettingsModel(), measureCache: { 0 })
            defer { preview.hide() }
            let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
            XCTAssertEqual(frame.finish, finish)
            XCTAssertNil(preview.hostWindow.appearance)
            for pane in panes {
                preview.show(paneID: pane)
                XCTAssertEqual(preview.hostWindow.frame.size, NSSize(width: 640, height: 580), pane)
                XCTAssertEqual(frame.navigationTable?.selectedRow, panes.firstIndex(of: pane), pane)
                if pane == "subscriptions" {
                    try await wait("the rows are on the page") {
                        self.find("subscriptions.row." + ids[8], in: frame.bodyView) != nil
                            && self.find("settings.cockpitPlugins.\(plugin).name", in: frame.bodyView) != nil
                    }
                }
                // Rows that wait for an answer (the cache size, the consent facts) have it before they are read.
                try await Task.sleep(for: .milliseconds(300))
                if pane == "privacy" { // the size is measured at utility priority, late on a busy Mac (#4477)
                    try await wait("the cache size is shown") {
                        var shown = Offer()
                        self.collect(frame.bodyView, into: &shown)
                        return shown.words.contains(TEPrivacySection.sizeLabel(0))
                    }
                }
                frame.layoutSubtreeIfNeeded()
                var offer = Offer()
                collect(frame.bodyView, into: &offer)
                XCTAssertFalse(offer.controls.isEmpty, "\(finish) \(pane)")
                XCTAssertFalse(offer.words.isEmpty, "\(finish) \(pane)")
                offers[finish, default: [:]][pane] = offer
                if pane == "subscriptions" {
                    for id in ids {
                        let row = try XCTUnwrap(find("subscriptions.row." + id, in: frame.bodyView), id)
                        for part in ["name", "visible", "drag", "details", "cap.quota", "cap.history", "cap.session"] {
                            let view = try XCTUnwrap(find("subscriptions.\(part)." + id, in: row), "\(id) \(part)")
                            let box = view.convert(view.bounds, to: row)
                            XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(box), "\(id) \(part): \(box) in \(row.bounds)")
                        }
                        XCTAssertLessThanOrEqual(row.convert(row.bounds, to: frame.bodyView).maxX, 432 + 20.5, id)
                        // A name that is pressed to edit it has a row name's ink, also once it reads differently.
                        let name = try XCTUnwrap(find("subscriptions.name." + id, in: row) as? NSButton, id)
                        for title in [name.title, "Renamed"] {
                            name.title = title
                            XCTAssertEqual(name.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor,
                                           .labelColor, "\(id) \(title)")
                        }
                    }
                }
            }
        }
        for pane in panes {
            let light = try XCTUnwrap(offers[.silver]?[pane]), dark = try XCTUnwrap(offers[.black]?[pane])
            XCTAssertEqual(light.controls, dark.controls, "\(pane): controls")
            XCTAssertEqual(light.words, dark.words, "\(pane): texts")
        }
    }
}
