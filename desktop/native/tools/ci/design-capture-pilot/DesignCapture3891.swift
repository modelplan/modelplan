// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest
@testable import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

// The menus use a console with no window. Glance and Help open real windows.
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

private enum MenuPicture: String {
    case deckDocked = "deck-docked", deckMoved = "deck-moved"
    case widgetDocked = "widget-docked-size-open", widgetFloating = "widget-floating", widgetPaused = "widget-paused"
    case statusNormal = "status-normal", statusPaused = "status-paused", app, dock
    case glance = "glance-from-moved-deck"
}

extension CommunityCockpitEntryTests {
    @MainActor func testHostedDesignCapture3891HelpMap() async throws {
        let output = try captureOutput3891()
        for (locale, suffix, language, title) in [
            ("en", "en", SettingsLanguage.english, "Keyboard shortcuts"),
            ("zh-CN", "zh", .chinese, "按键说明")
        ] {
            do {
                try await withMenuCapture(locale: locale, language: language, packageDeck: true) { app, owner, page, deck in
                    deck.page = page
                    try await captureQuotaBarHelp(app, owner: owner, page: page, language: language, title: title,
                                                  file: output.appendingPathComponent("quota-bar-help-\(suffix).png"))
                }
            } catch {
                XCTFail("quota-bar-help-\(suffix).png: \(error)")
            }
        }
    }

    @MainActor private func captureQuotaBarHelp(_ app: EngineDockMenuApplication, owner: CockpitConsoleOwner,
                                                page: CockpitWindowController, language: SettingsLanguage,
                                                title: String, file: URL) async throws {
        XCTAssertTrue(app.usesPackagedTEDeck)
        let dock = app.composition.dock
        try await g1Wait("the expanded Quota Bar") { dock.edgePresentation?.state == .expanded }
        let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
        let screen = try XCTUnwrap(NSScreen.screens.first { $0.visibleFrame.contains(frame) })
        app.statusWidgetFrame = { frame }
        owner.anchor = { StatusHelpMenuTests.menuBarFrame(on: screen) }
        owner.statusScreen = { [weak app] in app?.cockpitStatusScreen }
        app.requestHelpMap = { XCTFail("Quota Bar Help requested the old overlay"); return false }

        // Deliver the same synthetic reading as the native Deck tests. The page
        // reports its first render before the application's pending Help can run.
        let source = Self.repoRoot().appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")
        let data = try WireDecoder.decode(WireCockpitData.self, from: Data(contentsOf: source))
        var rendered = false
        app.currentCockpitPage = { [weak page] in page }
        app.teHelpPageReady = { rendered }
        page.onReady = { [weak page] in
            if let ticket = page?.queryTicket { page?.display(data, ticket: ticket) }
        }
        page.onRendered = { [weak app] in
            rendered = true
            app?.presentPendingTEHelp()
        }
        let menu = dock.menu()
        let help = try XCTUnwrap(menu.item(withTitle: language == .english ? "Help…" : "帮助…"))
        XCTAssertTrue(help.isEnabled)
        menu.performActionForItem(at: menu.index(of: help))
        let window = try XCTUnwrap(page.window)
        let web = try XCTUnwrap(page.verificationWebView)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let openHeading = "document.querySelector('dialog.te-keyboard-help[open] h2')?.textContent ?? ''"
        try await g1Wait("the visible \(title) dialog", seconds: 30) {
            guard rendered, window.occlusionState.contains(.visible) else { return false }
            let heading = try? await web.evaluateJavaScript(openHeading)
            return heading as? String == title
        }
        XCTAssertNil(app.helpPanelForChecks)
        XCTAssertFalse(dock.helpMapHold)
        XCTAssertTrue(screen.visibleFrame.contains(window.frame))
        // The heading is in the DOM before the dialog is on screen. The second animation frame starts after the first
        // one with the dialog was drawn. A page that gets no frames must fail here, not hang the run.
        let painted = try await web.callAsyncJavaScript("""
            return await Promise.race([
              new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
              new Promise(done => setTimeout(() => done(false), 10000))
            ]);
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(painted as? Bool, true, "The page drew no two frames after \(title) opened")
        let image = try await captureSingleWindow(window, scale: 1)
        try DesignCapture3051.writePNG(image, to: file)
        // Written first, so a dialog that closed by itself leaves its picture as evidence.
        let headingAfter = try await web.evaluateJavaScript(openHeading)
        XCTAssertEqual(headingAfter as? String, title, "The help closed before the user closed it")
    }

    @MainActor func testHostedDesignCapture3891DeckMenus() async throws {
        try await capture3891([.deckDocked, .deckMoved, .glance])
    }

    @MainActor func testHostedDesignCapture3891QuotaBarMenus() async throws {
        try await capture3891([.widgetDocked, .widgetFloating, .widgetPaused])
    }

    @MainActor func testHostedDesignCapture3891SurfaceMenus() async throws {
        try await capture3891([.statusNormal, .statusPaused, .app, .dock])
    }

    private func captureOutput3891() throws -> URL {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        return URL(fileURLWithPath: path, isDirectory: true)
    }

    // Each picture gets a fresh app. A failed popup, a paused lifecycle or a
    // closing Deck cannot change the state used by the next picture.
    @MainActor private func capture3891(_ pictures: [MenuPicture]) async throws {
        let output = try captureOutput3891()
        let variants = [("en", "en", SettingsLanguage.english), ("zh-CN", "zh", .chinese)]
        for (locale, suffix, language) in variants {
            for picture in pictures {
                let prefix = picture == .glance ? "" : "menu-"
                let stem = "\(prefix)\(picture.rawValue)-\(suffix)"
                do {
                    try await withMenuCapture(locale: locale, language: language) { app, owner, page, deck in
                        if picture == .glance {
                            deck.page = page
                            try await captureGlance(app, owner: owner, page: page, stem: stem, output: output)
                        } else {
                            try await recordMenu(picture, app: app, owner: owner, page: page,
                                                 language: language, stem: stem, output: output)
                        }
                    }
                } catch {
                    // The capture runner checks each declared PNG and keeps finished
                    // images on missing output. A thrown screenshot error must not
                    // abort swift test before that check can run.
                    print("Capture failed for \(stem).png on \(NSScreen.screens.map(\.visibleFrame)): \(error)")
                }
            }
        }
    }

    @MainActor private func withMenuCapture(locale: String, language: SettingsLanguage, packageDeck: Bool = false,
                                            capture: @MainActor (EngineDockMenuApplication, CockpitConsoleOwner,
                                                                 CockpitWindowController, CaptureDeck) async throws -> Void) async throws {
        _ = NSApplication.shared
        let screen = try XCTUnwrap(NSScreen.main, "No display for the menu")
        let visible = screen.visibleFrame
        let environment = DockEdgeEnvironment(
            displays: [.init(id: "synthetic-display", frame: screen.frame, visibleFrame: visible)],
            layouts: [], primaryDisplayID: "synthetic-display", pointer: CGPoint(x: visible.midX, y: visible.midY))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [locale])
        _ = try await store.update { $0.showDock = true; $0.size = .medium }
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let bundle = try Self.betaReleaseShapedApp(at: root.appendingPathComponent("package"), helper: helper,
                                                   official: packageDeck ? official : nil)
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
            dockEnvironment: { environment }, edition: .official, makeConsole: { _ in deck }, activateSettings: {})
        owner.canOpenGlance = { [weak app] in app?.canOpenGlanceFromDeck == true }
        owner.openGlance = { [weak app] in app?.openGlanceFromDeck() }
        await app.prepare()
        app.installStatusItem()
        app.statusButtonFrameForTesting = StatusHelpMenuTests.menuBarFrame(on: screen)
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

    @MainActor private func recordMenu(_ picture: MenuPicture, app: EngineDockMenuApplication,
                                       owner: CockpitConsoleOwner, page: CockpitWindowController,
                                       language: SettingsLanguage, stem: String, output: URL) async throws {
        let dock = app.composition.dock
        let visible = try XCTUnwrap(NSScreen.main).visibleFrame
        var point = NSPoint(x: visible.minX + 80, y: visible.maxY - 40)
        let menu: NSMenu
        let surface: SurfaceMenu
        var disabled: Set<SurfaceMenu.Key> = []
        var tick: SurfaceMenu.Key?
        if picture == .widgetPaused || picture == .statusPaused {
            app.setActivityPaused(true)
            app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                               displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { true })
            try await g1Wait("the paused menus") { app.lifecyclePaused && !dock.presentationPermittedForChecks }
        }
        switch picture {
        case .widgetDocked, .widgetFloating:
            let floating = picture == .widgetFloating
            if floating {
                _ = try await app.foundationStore.update {
                    $0.dockFloating = true
                    $0.dockFloatingSpot = SettingsDockFloating(x: Double(visible.width / 3), ratio: 0.5)
                }
                await app.settingsCoordinatorForChecks.reload()
                disabled = [.autoCollapse]
            }
            try await g1Wait("the expanded Quota Bar in \(visible)") {
                guard let state = dock.edgePresentation, let frame = state.paintedFrame else { return false }
                return state.state == .expanded && (state.placement?.floating != nil) == floating && visible.contains(frame)
            }
            let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
            point = CGPoint(x: frame.midX, y: frame.midY)
            menu = dock.menu()
            surface = .widget
        case .widgetPaused:
            menu = dock.menu()
            surface = .widget
            disabled = [.size, .autoCollapse, .hideQuotaBar, .settings, .help]
        case .statusNormal, .statusPaused:
            let paused = picture == .statusPaused
            menu = try XCTUnwrap(app.liveStatusMenu)
            surface = .status(hasUpdate: false, recovery: paused ? EngineRowsText.paused : nil)
            tick = .showQuotaBar
            if paused { disabled = [.recovery, .refresh, .openDeck, .openGlance, .settings, .help] }
        case .app:
            menu = try XCTUnwrap(app.applicationMenu.items.first?.submenu)
            surface = .application
        case .deckDocked, .deckMoved, .dock:
            app.showConsole()
            XCTAssertNil(page.window)
            if picture == .dock {
                menu = try XCTUnwrap(app.applicationDockMenu(NSApp))
                surface = .dockIcon(deckOpen: true)
            } else {
                let moved = picture == .deckMoved
                owner.shell.detached = moved
                XCTAssertEqual(page.isAwayFromMark, moved)
                menu = try XCTUnwrap(page.contextMenuProvider?())
                surface = .deck(moved: moved)
            }
        case .glance:
            throw CocoaError(.fileReadUnknown)
        }
        let rows = try CockpitContextMenusTests.checkedRows(menu, surface: surface, language: language,
                                                            disabled: disabled, tick: tick)
        try rows.write(to: output.appendingPathComponent(stem + ".txt"), atomically: true, encoding: .utf8)
        let image = try await captureMenu(menu, at: point, openSize: picture == .widgetDocked)
        try DesignCapture3051.writePNG(image, to: output.appendingPathComponent(stem + ".png"))
    }

    // AppKit can reuse a popup window. Prefer the open menu's window number.
    // When AppKit exposes only its accessibility frame, match that geometry
    // in Quartz coordinates. The app menu can also lack an accessibility frame.
    @MainActor private func menuWindow(_ menu: NSMenu, in windows: [SCWindow], screen: NSScreen,
                                       display: SCDisplay, fallback: CGRect) -> SCWindow? {
        let frame = menu.accessibilityFrame()
        let bounds = frame.isEmpty ? fallback : frame
        let rect = CGRect(x: display.frame.minX + bounds.minX - screen.frame.minX,
                          y: display.frame.minY + screen.frame.maxY - bounds.maxY,
                          width: bounds.width, height: bounds.height)
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let candidates = windows.filter { $0.frame.contains(center) }
        if let window = menu.accessibilityWindow() as? NSWindow,
           let exact = candidates.first(where: { $0.windowID == window.windowNumber }) {
            return exact
        }
        return candidates.min {
            abs($0.frame.width - rect.width) + abs($0.frame.height - rect.height) <
            abs($1.frame.width - rect.width) + abs($1.frame.height - rect.height)
        }
    }

    @MainActor private func captureMenu(_ menu: NSMenu, at point: NSPoint, openSize: Bool) async throws -> CGImage {
        let screen = try XCTUnwrap(NSScreen.main)
        let visible = screen.visibleFrame
        let number = try XCTUnwrap(screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)
        let size = menu.size
        let child = openSize ? try XCTUnwrap(menu.items.first?.submenu) : nil
        let width = size.width + (child?.size.width ?? 0)
        let origin = CGPoint(x: min(point.x, visible.maxX - width),
                             y: max(point.y, visible.minY + size.height))
        let fallback = CGRect(x: origin.x, y: origin.y - size.height, width: size.width, height: size.height)
        let process = ProcessInfo.processInfo.processIdentifier
        let limit = Timer(timeInterval: 20, repeats: false) { _ in
            MainActor.assumeIsolated { menu.cancelTrackingWithoutAnimation() }
        }
        RunLoop.main.add(limit, forMode: .common)
        defer {
            limit.invalidate()
            menu.cancelTrackingWithoutAnimation()
        }
        RunLoop.main.perform {
            MainActor.assumeIsolated { _ = menu.popUp(positioning: nil, at: origin, in: nil) }
        }
        var hovered = false
        var frames: [CGRect] = []
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            let display = try XCTUnwrap(content.displays.first { $0.displayID == number.uint32Value })
            let windows = content.windows.filter { $0.owningApplication?.processID == process && $0.isOnScreen }
            frames = windows.map(\.frame)
            if let component = menu.delegate as? DockSliverMenu, !component.isActuallyOpen { continue }
            if let component = menu.delegate as? DockStatusMenu, !component.isActuallyOpen { continue }
            guard let parent = menuWindow(menu, in: windows, screen: screen, display: display, fallback: fallback) else { continue }
            let config = SCStreamConfiguration()
            config.showsCursor = false
            let filter: SCContentFilter
            if let child {
                if !hovered {
                    let row = CGPoint(x: parent.frame.midX, y: parent.frame.minY + 16)
                    let move = try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                                     mouseCursorPosition: row, mouseButton: .left))
                    move.post(tap: .cgSessionEventTap)
                    hovered = true
                    continue
                }
                guard (child.delegate as? DockSliverMenu)?.isActuallyOpen == true else { continue }
                let beside = CGRect(x: fallback.maxX, y: fallback.maxY - child.size.height,
                                    width: child.size.width, height: child.size.height)
                guard let submenu = menuWindow(child, in: windows, screen: screen, display: display, fallback: beside),
                      submenu.windowID != parent.windowID else { continue }
                let region = parent.frame.union(submenu.frame)
                filter = SCContentFilter(display: display, including: [parent, submenu])
                config.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
                config.width = Int(region.width)
                config.height = Int(region.height)
            } else {
                filter = SCContentFilter(desktopIndependentWindow: parent)
                config.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
                config.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
            }
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        throw NSError(domain: "MenuCapture", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "Menu frame \(menu.accessibilityFrame()), popup \(fallback), Size \(String(describing: child?.accessibilityFrame())), windows \(frames)"
        ])
    }

    @MainActor private func captureGlance(_ app: EngineDockMenuApplication, owner: CockpitConsoleOwner,
                                          page: CockpitWindowController, stem: String, output: URL) async throws {
        let screen = try XCTUnwrap(NSScreen.main, "No display for the moved Deck")
        let visible = screen.visibleFrame
        let mark = StatusHelpMenuTests.menuBarFrame(on: screen)
        owner.anchor = { mark }
        owner.statusScreen = { screen.frame }
        app.showConsole()
        let window = try XCTUnwrap(page.window, "Deck did not open on \(visible)")
        page.setAttached(false)
        XCTAssertTrue(page.isAwayFromMark)
        window.setFrameOrigin(CGPoint(x: visible.minX + 40, y: visible.minY + 40))
        let moved = try XCTUnwrap(page.contextMenuProvider?())
        let action = try XCTUnwrap(moved.items.first)
        XCTAssertTrue(action.isEnabled)
        let glance = try XCTUnwrap(app.teGlance as? TEGlanceWindow)
        defer { glance.closeAtOnce() }
        let expected = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: mark, visible: visible))
        XCTAssertTrue(visible.contains(expected.frame), "Glance \(expected.frame) exceeds the usable display \(visible)")
        moved.performActionForItem(at: moved.index(of: action))
        try await g1Wait("the Deck to close and Glance to settle on \(visible)") {
            !window.isVisible && glance.phase == .open && glance.panel?.occlusionState.contains(.visible) == true
        }
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertEqual(panel.frame, expected.frame)
        XCTAssertTrue(visible.contains(panel.frame))
        XCTAssertEqual(NSApp.windows.filter { $0 is TEGlancePanel && $0.isVisible }.count, 1)
        let image = try await captureSingleWindow(panel, scale: 1)
        try DesignCapture3051.writePNG(image, to: output.appendingPathComponent(stem + ".png"))
    }
}
