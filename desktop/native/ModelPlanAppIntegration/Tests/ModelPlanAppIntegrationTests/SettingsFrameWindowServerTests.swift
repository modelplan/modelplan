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

    func testOfficialEditionOpensTheNewWindowAndRaisesItOverTheWidget() async throws {
        let widget = ProductionDockFactory.community()
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
        defer { host.suspend(); widget.close() }
        XCTAssertTrue(host.opensNewWindow, "no switch is needed: an official app opens the new window")

        host.opensNewWindow = false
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
        host.opensNewWindow = true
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

        host.opensNewWindow = false
        await host.present(origin: .userInitiated)
        XCTAssertFalse(framed.isVisible)
        XCTAssertTrue(classic.isVisible)
        XCTAssertTrue(classic.contentView === classicContent)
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
        defer { host.suspend() }
        await host.present(origin: .userInitiated)
        XCTAssertNotNil(app.editor.snapshot, "the window is only shown after the snapshot is loaded")
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(app.editor.snapshot?.preferences.language, .chinese)
    }

    /// Review finding on #1860: the cached frame kept the language and finish it was built with.
    func testP239ReopeningRebuildsTheFrameAfterLanguageOrAppearanceChanges() async throws {
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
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
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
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
        // A heading inside the hosted view is in the window's small capitals.
        let heading = "READ ACCESS AND TOOL PLUGINS"
        XCTAssertTrue(words(in: entry.view).contains(heading))

        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(preview.hostWindow === window)
        XCTAssertTrue(window.isVisible)
        XCTAssertEqual(window.title, "设置")
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        XCTAssertTrue(frame.navigationKeys.allSatisfy { isChinese(($0 as? NSButton)?.accessibilityLabel() ?? "") })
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
        let app = try application()
        await app.reload()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() })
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
        let app = try application()
        await app.reload()
        try await app.editor.commit(SettingsB21Edit.language(.chinese))
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: {
            var environment = SettingsEnvironment()
            environment.reduceMotion = true
            return environment
        })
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
        let deadline = clock.now.advanced(by: .seconds(5))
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
        addTeardownBlock { @MainActor in preview.hide() }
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
        XCTAssertEqual(frame.bounds.height, 600, accuracy: 0.5, "a page taller than the display allows stops there")
        for id in ids {
            let row = try XCTUnwrap(find("subscriptions.row." + id, in: frame.bodyView), id)
            XCTAssertTrue(row.enclosingScrollView === scroll, "\(id): no scroll box of its own")
            let across = row.convert(row.bounds, to: frame.bodyView)
            XCTAssertGreaterThanOrEqual(across.minX, 0, id)
            XCTAssertLessThanOrEqual(across.maxX, 432 + 8.5, id)
            for part in ["name", "visible", "drag", "up", "down"] {
                let view = try XCTUnwrap(find("subscriptions.\(part)." + id, in: row), "\(id) \(part)")
                XCTAssertFalse(view.isHiddenOrHasHiddenAncestor, "\(id) \(part)")
                XCTAssertGreaterThan(view.bounds.width, 10, "\(id) \(part)")
                XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(view.convert(view.bounds, to: row)), "\(id) \(part)")
            }
        }
        // A row with wide keys keeps its text readable: the keys go under it, so no word is broken in two.
        let permissions = try XCTUnwrap(find("scope.row.permissions", in: frame.bodyView))
        func fields(_ view: NSView) -> [NSTextField] { ((view as? NSTextField).map { [$0] } ?? []) + view.subviews.flatMap(fields) }
        XCTAssertFalse(fields(permissions).isEmpty)
        for field in fields(permissions) { XCTAssertGreaterThanOrEqual(field.bounds.width, 200, field.stringValue) }
        let reset = try XCTUnwrap(find("subscriptions.resetOrder", in: frame.bodyView) as? NSButton)
        XCTAssertGreaterThanOrEqual(reset.bounds.width, reset.intrinsicContentSize.width - 0.5, "the whole title shows")
        // The last row is reached by scrolling the one right side.
        let last = try XCTUnwrap(find("subscriptions.row." + ids[8], in: frame.bodyView))
        XCTAssertFalse(inSight(last, frame), "nine rows are more than one display's worth")
        last.scrollToVisible(last.bounds)
        XCTAssertTrue(inSight(last, frame))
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
            try await Task.sleep(for: .milliseconds(300))
            frame.layoutSubtreeIfNeeded()
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            let context = "\(language.rawValue) \(bytes)"
            XCTAssertEqual(frame.bounds.height, max(356, page.contentHeight + 40), accuracy: 0.5, context)
            XCTAssertEqual(preview.hostWindow.contentRect(forFrameRect: preview.hostWindow.frame).height, frame.bounds.height,
                           accuracy: 0.5, context)
            XCTAssertEqual(frame.bodyView.superview?.bounds.minY ?? -1, 0, accuracy: 0.5, context)
        }
    }
}
