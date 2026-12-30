// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanInstruments
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

@MainActor final class StatusHelpMenuTests: XCTestCase {
    private func application(language: String = "en", cockpitEnabled: Bool? = nil) async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-help-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [language])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: cockpitEnabled, dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        await app.prepare()
        return app
    }
    private func invoke(_ title: String, on app: EngineDockMenuApplication) throws {
        let item = try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == title })
        XCTAssertTrue(item.isEnabled)
        _ = try XCTUnwrap(item.target as? NSObject).perform(try XCTUnwrap(item.action), with: item)
    }
    func testShowFeedbackNeverDecoratesTheStatusItemTitle() async throws {
        let app = try await application()
        defer { app.composition.dock.close() }
        let expected = app.composition.menuPresentation.title
        _ = try await app.foundationStore.update { $0.showDock = false; $0.dockEdge = .left }
        await app.settingsHost.application.editor.reload()
        // The settings folder becomes read-only, so the explicit Show cannot be saved.
        let status = await app.foundationStore.foundationStatus()
        let folder = try XCTUnwrap(status).path.deletingLastPathComponent()
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        addTeardownBlock { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path) }
        try invoke("Show Quota Bar", on: app)
        let feedback = "Could not change Show Quota Bar. Check Settings and try again."
        for _ in 0..<250 {
            if app.showFeedbackText(.english) == feedback { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(app.showFeedbackText(.english), feedback)
        XCTAssertFalse(app.liveStatusMenu?.items.contains(where: { $0.title == feedback }) == true)
        let button = NSButton(), icon = NSImage(size: .init(width: 16, height: 16))
        button.image = icon
        app.applyStatusContent(to: button, detail: feedback)
        XCTAssertTrue(button.image === icon, "Feedback must preserve the status icon")
        XCTAssertEqual(button.title, expected)
        XCTAssertEqual(button.title, app.composition.menuPresentation.title)
        XCTAssertFalse(button.title.contains("!"))
        XCTAssertEqual(button.toolTip, feedback)
        let saved = await app.foundationStore.snapshot()
        XCTAssertFalse(saved.preferences.showDock, "Failed Show must not pretend to reveal the widget")
    }
    func testS06HelpHasAStableMenuActionIdentifier() async throws {
        let app = try await application()
        defer { app.composition.dock.close() }
        let help = try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == "Help…" })
        XCTAssertEqual(help.accessibilityIdentifier(), "status.help")
        app.requestHelpMap = { true }
        try invoke("Help…", on: app)
        let request = try XCTUnwrap(app.statusHelpRequestID)
        app.statusHelpDidDismiss(UUID())
        XCTAssertEqual(app.statusHelpRequestID, request)
        app.statusHelpDidDismiss(request)
        XCTAssertNil(app.statusHelpRequestID)
        XCTAssertFalse(app.statusHelpButtonFocused, "A detached view cannot report native status focus")
    }

    func testS07NormalEntryIgnitionReportsItsOwnFocus() async throws {
        let app = try await application(cockpitEnabled: true)
        let dock = app.composition.dock
        defer { dock.close() }
        app.allowDockPresentation()
        let container = try XCTUnwrap(dock.dockView.superview)
        let label = EngineRowsText.openCockpit.value(.english)
        let ignition = try XCTUnwrap(container.subviews.compactMap { $0 as? NSButton }
            .first { $0.accessibilityLabel() == label })
        XCTAssertTrue(ignition.isEnabled)
        XCTAssertFalse(ignition.isHiddenOrHasHiddenAncestor)
        XCTAssertFalse(ignition.bounds.isEmpty)
        XCTAssertNil(dock.focusedDockHelpAnchorID)

        ignition.setAccessibilityFocused(true)
        XCTAssertEqual(dock.focusedDockHelpAnchorID, "dock.ignition")
        ignition.setAccessibilityFocused(false)
        XCTAssertNil(dock.focusedDockHelpAnchorID)

        ignition.setAccessibilityFocused(true)
        dock.cockpitEntryEnabled = false
        XCTAssertNil(dock.focusedDockHelpAnchorID)
        ignition.setAccessibilityFocused(true)
        dock.cockpitEntryEnabled = true
        XCTAssertNil(dock.focusedDockHelpAnchorID, "A disabled ignition cannot carry stale focus into the enabled state")

        ignition.setAccessibilityFocused(true)
        XCTAssertEqual(dock.focusedDockHelpAnchorID, "dock.ignition")
        dock.setPresentationAllowed(false)
        XCTAssertNil(dock.focusedDockHelpAnchorID)
    }

    func testS10NormalEntryRegistersThePaintedTEBodyAsADragTarget() async throws {
        let app = try await application(cockpitEnabled: true)
        defer { app.composition.dock.close() }
        app.allowDockPresentation()
        let view = app.composition.dock.dockView
        let regions = try XCTUnwrap(view.registeredDragRegions(excluding: []))
        let drag = try XCTUnwrap(view.backgroundDragDelegate)
        let layout = TEWidgetLayout(side: view.bounds.width, count: 0)
        let tile = try XCTUnwrap(layout.tiles.first)
        let gap = CGPoint(x: layout.topKey.midX, y: (layout.topKey.maxY + tile.minY) / 2)
        XCTAssertTrue(view.isPainted(atLocal: gap))
        XCTAssertTrue(regions.contains(gap))
        XCTAssertTrue(drag.backgroundCanDrag(local: gap))
        let grip = CGPoint(x: layout.grip.midX, y: layout.grip.midY)
        XCTAssertEqual(view.registeredGripArtRects, [layout.grip])
        XCTAssertTrue(regions.contains(grip))
        XCTAssertTrue(drag.backgroundCanDrag(local: grip))
        let nodes = try XCTUnwrap(view.accessibilityChildren() as? [NSAccessibilityElement])
        XCTAssertTrue(nodes.contains { $0.accessibilityIdentifier() == "dock.grip.0" })
        XCTAssertFalse(drag.backgroundCanDrag(local: CGPoint(x: tile.midX, y: tile.midY)))
        XCTAssertFalse(drag.backgroundCanDrag(local: CGPoint(x: layout.topKey.midX, y: layout.topKey.midY)))
        XCTAssertFalse(drag.backgroundCanDrag(local: CGPoint(x: -1, y: gap.y)))
    }

    func testHelpMapBesideTheMenuBarWithTheQuotaBarShown() async throws {
        try await Self.checkMenuBarCaptions(output: nil)
    }

    func testHelpMapOmitsTheParkedStatusButton() async throws {
        try await Self.checkMenuBarCaptions(output: nil, parkedFrame: CGRect(x: 8, y: -23, width: 22, height: 22))
    }

    static func menuBarFrame(on screen: NSScreen) -> CGRect {
        CGRect(x: screen.frame.maxX - 200, y: screen.frame.maxY - 24, width: 22, height: 24)
    }

    static func checkMenuBarCaptions(output: URL?, parkedFrame: CGRect? = nil) async throws {
        _ = NSApplication.shared
        for (locale, suffix, caption) in [
            ("en", "en", "Right-click the menu bar icon to show or hide the Quota Bar."),
            ("zh-CN", "zh", "右键点菜单栏图标，可显示或隐藏额度条。")
        ] {
            do {
                try await checkMenuBarCaption(locale: locale, suffix: suffix, caption: caption,
                                              output: output, parkedFrame: parkedFrame)
            } catch {
                guard output != nil else { throw error }
                XCTFail("help-map-menu-bar-\(suffix).png: \(error)")
            }
        }
    }

    private static func checkMenuBarCaption(locale: String, suffix: String, caption: String,
                                            output: URL?, parkedFrame: CGRect?) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [locale])
        // The app shows the Quota Bar only after the first run, and the Help map is admitted only then.
        _ = try await store.update { $0.showDock = true; $0.dockEdge = .left; $0.onboarding.next(in: .task65) }
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: true, cockpitEntryEnabled: false, activateSettings: {})
        await app.prepare()
        app.installStatusItem()
        app.allowDockPresentation()
        app.renderMenu()
        do {
            let dock = app.composition.dock
            try await g1Wait("the expanded Quota Bar") {
                dock.currentDockHelpSurface?.visible == true
            }
            let target = try XCTUnwrap(dock.currentDockHelpSurface?.mapAnchors.first)
            let screen = try XCTUnwrap(NSScreen.screens.first { $0.visibleFrame.intersects(target.rect) })
            let frame = parkedFrame ?? menuBarFrame(on: screen)
            app.statusButtonFrameForTesting = frame
            let diagnostic = "locale=\(locale) frame=\(frame) screens=\(NSScreen.screens.map(\.frame))"
            let status = try XCTUnwrap(app.liveStatusMenu)
            XCTAssertEqual(status.item(withTitle: locale == "en" ? "Show Quota Bar" : "显示额度条")?.state, .on)
            let menu = dock.menu()
            let help = try XCTUnwrap(menu.item(withTitle: locale == "en" ? "Help…" : "帮助…"))
            XCTAssertTrue(help.isEnabled)
            menu.performActionForItem(at: menu.index(of: help))
            try await g1Wait("the requested Help map") { dock.helpMapHold }
            let panel = try XCTUnwrap(app.helpPanelForChecks, "Missing Help panel for \(locale)")
            XCTAssertTrue(panel.isVisible)
            let layer = try XCTUnwrap(panel.contentView as? HelpUILayerView)
            let input = try XCTUnwrap(layer.input, diagnostic)
            let presentation = try XCTUnwrap(layer.presentation, diagnostic)
            let bounds = CGRect(origin: .zero, size: screen.frame.size)
            XCTAssertEqual(panel.frame, screen.frame, diagnostic)
            XCTAssertEqual(input.viewport, bounds.size, diagnostic)
            XCTAssertTrue(bounds.contains(try XCTUnwrap(presentation.mapHeader)), diagnostic)
            XCTAssertTrue(presentation.unresolvedMapIDs.isEmpty, diagnostic)
            XCTAssertFalse(presentation.mapLabels.isEmpty, diagnostic)
            XCTAssertEqual(Set(presentation.mapLabels.map(\.anchorID)), Set(input.anchors.map(\.id)), diagnostic)
            for label in presentation.mapLabels {
                XCTAssertTrue(bounds.contains(label.frame), diagnostic)
                XCTAssertTrue(label.leader.allSatisfy { bounds.contains($0) }, diagnostic)
            }
            let anchor = input.anchors.first { $0.id == "status.menu" }
            let label = presentation.mapLabels.first { $0.anchorID == "status.menu" }
            if parkedFrame == nil {
                let local = CGRect(x: frame.minX - screen.frame.minX, y: screen.frame.maxY - frame.maxY,
                                   width: frame.width, height: frame.height)
                XCTAssertEqual(try XCTUnwrap(anchor, diagnostic).rect, local)
                XCTAssertEqual(try XCTUnwrap(label, diagnostic).text, caption)
            } else {
                XCTAssertNil(anchor, diagnostic)
                XCTAssertNil(label, diagnostic)
            }
            if let output {
                // The transparent panel can lack a WindowServer visibility flag. Capture its
                // live view while the verified presentation is still installed.
                layer.layoutSubtreeIfNeeded()
                layer.displayIfNeeded()
                let bitmap = try XCTUnwrap(layer.bitmapImageRepForCachingDisplay(in: layer.bounds))
                layer.cacheDisplay(in: layer.bounds, to: bitmap)
                let image = try XCTUnwrap(bitmap.cgImage)
                try DesignCapture3051.writePNG(image, to: output.appendingPathComponent("help-map-menu-bar-\(suffix).png"))
            }
        } catch {
            app.removeStatusItem()
            await app.prepareForTermination()
            throw error
        }
        app.removeStatusItem()
        await app.prepareForTermination()
    }

    /// G3-12 (owner: Help missing or inactive). Help is chosen from the menu bar while the
    /// widget is turned off from the status menu. Help must show the widget again and then present
    /// the map over it, instead of reporting "Help unavailable".
    func testG312HelpShowsAHiddenWidgetThenPresentsTheMap() async throws {
        for (language, title, failure) in [("en", "Help…", "Help is unavailable. Try again when the Quota Bar is visible."),
                                           ("zh-CN", "帮助…", "帮助暂时打不开，请先显示额度条再试。")] {
            let app = try await application(language: language)
            defer { app.composition.dock.close() }
            app.allowDockPresentation()
            let dock = app.composition.dock
            for _ in 0..<250 where dock.edgePresentation?.state != .expanded { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertEqual(dock.edgePresentation?.state, .expanded, "precondition: first show, " + language)
            // Turn the widget off from the status menu's checkable item (G3-18 path, owner 11-06).
            try await chooseShowQuotaWidget(app, checked: true, title: language == "en" ? "Show Quota Bar" : "显示额度条")
            let editor = app.settingsHost.application.editor
            XCTAssertFalse(dock.interactionEnvironment().active, "precondition: the widget is hidden, " + language)
            // The map can only be drawn over a shown, painted, expanded widget. Without native
            // panels the edge state stays expanded, so the shown state is the host's own gate.
            var requests = 0, presented = 0
            app.requestHelpMap = {
                requests += 1
                guard dock.interactionEnvironment().active, dock.edgePresentation?.state == .expanded,
                      dock.edgePresentation?.paintedFrame != nil else { return false }
                presented += 1
                return true
            }
            try invoke(title, on: app)
            for _ in 0..<250 where presented == 0 { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertEqual(presented, 1, "Help shows the widget and then presents the map, " + language)
            XCTAssertGreaterThanOrEqual(requests, 2, language)
            XCTAssertTrue(dock.interactionEnvironment().active, language)
            let saved = await app.foundationStore.snapshot()
            XCTAssertTrue(saved.preferences.showDock, "Help shows the widget the same way Show Quota Gauges does, " + language)
            XCTAssertNotNil(app.statusHelpRequestID, "The presented map keeps the status request for focus return, " + language)
            XCTAssertFalse(app.liveStatusMenu?.items.contains(where: { $0.title == failure }) == true, language)
        }
    }
    func testHelpMenuRequestsExistingMapAndReportsFailureInBothLanguages() async throws {
        for (language, title, failure) in [("en", "Help…", "Help is unavailable. Try again when the Quota Bar is visible."), ("zh-CN", "帮助…", "帮助暂时打不开，请先显示额度条再试。")] {
            let app = try await application(language: language)
            defer { app.composition.dock.close() }
            var requests = 0, succeeds = true
            app.requestHelpMap = { requests += 1; return succeeds }
            try invoke(title, on: app)
            XCTAssertEqual(requests, 1)
            succeeds = false
            try invoke(title, on: app)
            XCTAssertEqual(requests, 2)
            XCTAssertTrue(app.helpMapUnavailable)
            XCTAssertFalse(app.liveStatusMenu?.items.contains(where: { $0.title == failure }) == true)
            succeeds = true
            try invoke(title, on: app)
            XCTAssertEqual(requests, 3)
            XCTAssertFalse(app.helpMapUnavailable)
            XCTAssertFalse(app.liveStatusMenu?.items.contains(where: { $0.title == failure }) == true)
        }
    }
    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testNativeJourneyCleanupRetiresTheStatusMenu() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-teardown-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        await app.prepare()
        app.renderMenu()
        let retired = try XCTUnwrap(app.liveStatusMenu)
        XCTAssertFalse(retired.items.isEmpty)
        await app.stopNativeDockJourney()
        XCTAssertNil(app.liveStatusMenu)
        XCTAssertTrue(retired.items.isEmpty)
    }

    func testS14NormalLaunchDoesNotOverrideSystemAppearance() async throws {
        let application = NSApplication.shared
        let previousAppearance = application.appearance
        let previousPolicy = application.activationPolicy()
        defer {
            application.appearance = previousAppearance
            application.setActivationPolicy(previousPolicy)
        }
        // Restore inheritance within the test process only.
        application.appearance = nil
        let systemDark = SettingsWindowController.systemEnvironment().darkAppearance
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("system-appearance-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store,
            createsNativePanels: false, bundleURL: root.appendingPathComponent("Synthetic.app"),
            dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        app.setActivityPaused(true)
        app.applicationDidFinishLaunching(.init(name: NSApplication.didFinishLaunchingNotification, object: application))
        XCTAssertNil(application.appearance, "The normal launch must inherit rather than pin an appearance")
        XCTAssertEqual(SettingsWindowController.systemEnvironment().darkAppearance, systemDark)
        await app.stopNativeDockJourney()
    }
    #endif

}
