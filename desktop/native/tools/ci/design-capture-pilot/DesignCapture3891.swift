// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest
@testable import ModelPlanCockpitWeb
import ModelPlanSettings
@testable import ModelPlanAppIntegration

// The menus use a console with no window. Only the moved-Deck action opens a real panel.
@MainActor private final class CaptureDeck: EngineRowsConsoleSurface {
    var page: CockpitWindowController?
    private var shown = false
    var isShowing: Bool { page?.window?.isVisible ?? shown }
    var isDetached: Bool { page?.isAwayFromMark == true }
    var isClosing: Bool { page?.isClosing == true }
    var deckFrame: CGRect? { page?.window?.frame }
    func show() {
        if let page { page.open() }
        else { shown = true }
    }
    func render() {}
    func hide() {
        shown = false
        page?.discard()
    }
    func requestClose() {
        shown = false
        page?.requestClose()
    }
}

extension CommunityCockpitEntryTests {
    @MainActor func testHostedDesignCapture3891SurfaceMenus() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let output = URL(fileURLWithPath: path, isDirectory: true)
        let displays = NSScreen.screens.map { "frame=\($0.frame) visible=\($0.visibleFrame)" }
        let placement = "The scene sets the status item position for Help and Glance, 200 points from the right edge of the screen and flush with the top. The frame is 22 × 24 points."
        try placement.write(to: output.appendingPathComponent("status-item-placement.txt"), atomically: true, encoding: .utf8)
        let variants = [("en", "en", SettingsLanguage.english), ("zh-CN", "zh", .chinese)]
        for (locale, suffix, language) in variants {
            do {
                try await withMenuCapture(locale: locale, language: language) { app, owner, page, _ in
                    try await recordMenus(app, owner: owner, page: page, language: language, suffix: suffix, output: output)
                }
            } catch {
                XCTFail("Menus \(locale) on \(displays): \(error)")
            }
        }
        for (locale, suffix, language) in variants {
            do {
                try await withMenuCapture(locale: locale, language: language) { app, owner, page, deck in
                    deck.page = page
                    try await captureGlance(app, owner: owner, page: page, suffix: suffix, output: output)
                }
            } catch {
                XCTFail("Glance \(locale) on \(displays): \(error)")
            }
        }
        do {
            try await StatusHelpMenuTests.checkMenuBarCaptions(output: output)
        } catch {
            XCTFail("Help map on displays \(displays): \(error)")
        }
    }

    @MainActor private func withMenuCapture(locale: String, language: SettingsLanguage,
                                            capture: @MainActor (EngineDockMenuApplication, CockpitConsoleOwner,
                                                                 CockpitWindowController, CaptureDeck) async throws -> Void) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [locale])
        _ = try await store.update { $0.showDock = true; $0.size = .medium }
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try Self.betaReleaseShapedApp(at: root.appendingPathComponent("package"), helper: helper, official: nil)
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let verified = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: official, settingsStore: store)
        owner.verifiedBundle = verified
        owner.appearance = .init(theme: .night, locale: language == .english ? .en : .zhCN, profile: .full,
                                 reduceMotion: true, size: .percent100, skin: .teSilver)
        owner.hasSubscriptions = { true }
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
        let page = owner.makePage(context: context, verified: verified)
        page.verificationIgnoreDesktopOcclusion = true
        page.verificationApplicationActive = { true }
        let deck = CaptureDeck()
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, makeConsole: { _ in deck }, activateSettings: {})
        owner.canOpenGlance = { [weak app] in app?.canOpenGlanceFromDeck == true }
        owner.openGlance = { [weak app] in app?.openGlanceFromDeck() }
        await app.prepare()
        app.installStatusItem()
        app.allowDockPresentation()
        app.renderMenu()
        do {
            try await capture(app, owner, page, deck)
        } catch {
            app.removeStatusItem()
            await app.prepareForTermination()
            throw error
        }
        app.removeStatusItem()
        await app.prepareForTermination()
    }

    @MainActor private func recordMenus(_ app: EngineDockMenuApplication, owner: CockpitConsoleOwner,
                                        page: CockpitWindowController, language: SettingsLanguage,
                                        suffix: String, output: URL) async throws {
        @MainActor func record(_ name: String, _ menu: NSMenu, _ surface: SurfaceMenu,
                    disabled: Set<SurfaceMenu.Key> = [], tick: SurfaceMenu.Key? = nil) async throws {
            let rows = try CockpitContextMenusTests.checkedRows(menu, surface: surface, language: language,
                                                                disabled: disabled, tick: tick)
            let stem = "menu-\(name)-\(suffix)"
            try rows.write(to: output.appendingPathComponent(stem + ".txt"), atomically: true, encoding: .utf8)
            do {
                let image = try await captureMenu(menu, openSize: name == "widget-docked-size-open")
                try DesignCapture3051.writePNG(image, to: output.appendingPathComponent(stem + ".png"))
            } catch {
                XCTFail("\(stem) on \(String(describing: NSScreen.main?.visibleFrame)): \(error)")
            }
        }
        let dock = app.composition.dock
        try await g1Wait("the docked Quota Bar") {
            dock.edgePresentation?.state == .expanded
        }
        try await record("widget-docked-size-open", dock.menu(), .widget)
        try await record("status-normal", XCTUnwrap(app.liveStatusMenu), .status(hasUpdate: false), tick: .showQuotaBar)
        try await record("app", XCTUnwrap(app.applicationMenu.items.first?.submenu), .application)

        app.showConsole()
        XCTAssertNil(page.window)
        try await record("deck-docked", XCTUnwrap(page.contextMenuProvider?()), .deck(moved: false))
        owner.shell.detached = true
        XCTAssertTrue(page.isAwayFromMark)
        try await record("deck-moved", XCTUnwrap(page.contextMenuProvider?()), .deck(moved: true))
        try await record("dock", XCTUnwrap(app.applicationDockMenu(NSApp)), .dockIcon(deckOpen: true))

        _ = try await app.foundationStore.update {
            $0.dockFloating = true
            $0.dockFloatingSpot = SettingsDockFloating(x: 700, ratio: 0.5)
        }
        await app.settingsCoordinatorForChecks.reload()
        try await g1Wait("the floating Quota Bar") { dock.edgePresentation?.placement?.floating != nil }
        try await record("widget-floating", dock.menu(), .widget, disabled: [.autoCollapse])
        app.setActivityPaused(true)
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { true })
        try await g1Wait("the paused menus") { app.lifecyclePaused && !dock.presentationPermittedForChecks }
        try await record("widget-paused", dock.menu(), .widget, disabled: [.size, .autoCollapse, .hideQuotaBar, .settings, .help])
        try await record("status-paused", XCTUnwrap(app.liveStatusMenu), .status(hasUpdate: false, recovery: EngineRowsText.paused),
                   disabled: [.recovery, .refresh, .openDeck, .openGlance, .settings, .help], tick: .showQuotaBar)
    }

    // AppKit draws NSMenu in its own tracking window. Keep the run loop free for
    // tracking, as in TERetryAnswerNativePictures, and close it even on failure.
    @MainActor private func captureMenu(_ menu: NSMenu, openSize: Bool) async throws -> CGImage {
        let screen = try XCTUnwrap(NSScreen.main)
        let visible = screen.visibleFrame
        let point = NSPoint(x: visible.minX + 80, y: visible.maxY - 40)
        let number = try XCTUnwrap(screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)
        let before = try await SCShareableContent.current
        let display = try XCTUnwrap(before.displays.first { $0.displayID == number.uint32Value })
        let previous = Set(before.windows.filter(\.isOnScreen).map(\.windowID))
        let process = ProcessInfo.processInfo.processIdentifier
        let level = Int(CGWindowLevelForKey(.popUpMenuWindow))
        let limit = Timer(timeInterval: 20, repeats: false) { _ in
            MainActor.assumeIsolated { menu.cancelTrackingWithoutAnimation() }
        }
        RunLoop.main.add(limit, forMode: .common)
        defer {
            limit.invalidate()
            menu.cancelTrackingWithoutAnimation()
        }
        RunLoop.main.perform {
            MainActor.assumeIsolated { _ = menu.popUp(positioning: nil, at: point, in: nil) }
        }
        var hovered = false
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            let windows = content.windows.filter {
                $0.owningApplication?.processID == process && $0.windowLayer == level &&
                $0.isOnScreen && !previous.contains($0.windowID) && display.frame.contains($0.frame)
            }
            guard let parent = windows.first else { continue }
            if openSize && !hovered {
                // Size is the first row. ScreenCaptureKit and CGEvent both use a top-left origin.
                let row = CGPoint(x: parent.frame.midX, y: parent.frame.minY + 16)
                let move = try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                                 mouseCursorPosition: row, mouseButton: .left))
                move.post(tap: .cgSessionEventTap)
                hovered = true
                continue
            }
            guard windows.count == (openSize ? 2 : 1) else { continue }
            let region = windows.reduce(parent.frame) { $0.union($1.frame) }
            let filter = SCContentFilter(display: display, including: windows)
            let config = SCStreamConfiguration()
            config.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            config.width = Int(region.width)
            config.height = Int(region.height)
            config.showsCursor = false
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        XCTFail("Missing native menu windows for \(menu.items.map(\.title)) on \(visible)")
        throw CocoaError(.fileReadUnknown)
    }

    @MainActor private func captureGlance(_ app: EngineDockMenuApplication, owner: CockpitConsoleOwner,
                                          page: CockpitWindowController, suffix: String, output: URL) async throws {
        let screen = try XCTUnwrap(NSScreen.main, "No display for the moved Deck")
        let visible = screen.visibleFrame
        let mark = StatusHelpMenuTests.menuBarFrame(on: screen)
        owner.anchor = { mark }
        owner.statusScreen = { screen.frame }
        app.statusButtonFrameForTesting = mark
        app.showConsole()
        let window = try XCTUnwrap(page.window, "Deck did not open on \(visible)")
        page.setAttached(false)
        XCTAssertTrue(page.isAwayFromMark)
        window.setFrameOrigin(CGPoint(x: visible.minX + 40, y: visible.minY + 40))
        let moved = try XCTUnwrap(page.contextMenuProvider?())
        let glance = try XCTUnwrap(app.teGlance as? TEGlanceWindow)
        let expected = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: mark, visible: visible))
        XCTAssertTrue(visible.contains(expected.frame), "Glance \(expected.frame) exceeds the usable display \(visible)")
        moved.performActionForItem(at: 0)
        try await g1Wait("the Deck to close and Glance to settle on \(visible)") {
            !window.isVisible && glance.phase == .open && glance.panel?.occlusionState.contains(.visible) == true
        }
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertEqual(panel.frame, expected.frame)
        XCTAssertTrue(visible.contains(panel.frame))
        XCTAssertEqual(NSApp.windows.filter { $0 is TEGlancePanel && $0.isVisible }.count, 1)
        let image = try await captureSingleWindow(panel, scale: 1)
        try DesignCapture3051.writePNG(image, to: output.appendingPathComponent("glance-from-moved-deck-\(suffix).png"))
        glance.closeAtOnce()
    }
}
