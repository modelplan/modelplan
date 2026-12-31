// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

extension DesignCapture3051 {
    @MainActor func testHostedDesignCapture4394StatusTooltip() async throws {
        let output = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]))
        _ = NSApplication.shared
        let now = Date()
        let rows = try statusTooltipRows(at: now)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { preferences in
            preferences.menuDisplay = .tightest
            preferences.showDock = false
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, engine in WP15Engine(store: engine, rows: rows) }, activateSettings: {})
        addTeardownBlock { @MainActor in
            app.removeStatusItem()
            await app.prepareForTermination()
        }
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        app.installStatusItem()
        NSApplication.shared.activate(ignoringOtherApps: true)
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let editor = app.settingsHost.application.editor
        for language in [SettingsLanguage.english, .chinese] {
            _ = try await editor.commit(SettingsB21Edit.language(language))
            for mode in [PercentageMode.used, .remaining] {
                _ = try await editor.commit(SettingsB20Edit.percentageMode(mode))
                app.renderMenu()
                let suffix = language == .english ? "en" : "zh"
                let file = output.appendingPathComponent("status-tooltip-\(mode.rawValue)-\(suffix).png")
                let title = mode == .used ? "57%" : "43%"
                let basis = EngineMenuBarTitle.menuBasis(used: mode == .used, english: language == .english)
                let lines = try XCTUnwrap(app.composition.presentedContent.menuStatusLines)
                XCTAssertEqual(lines.count, 4)
                XCTAssertEqual(button.title, title)
                XCTAssertEqual(button.toolTip, lines.joined(separator: " · "))
                XCTAssertEqual(button.accessibilityHelp(), button.toolTip)
                XCTAssertTrue(lines.contains { $0.contains(basis + " " + title) })
                XCTAssertTrue(lines.contains { $0.contains(language == .english ? "North Atlantic" : "北大西洋") })
                XCTAssertTrue(lines.contains { $0.contains("18.46") && !$0.contains(basis) })
                let kept = try XCTUnwrap(lines.first { $0.contains(language == .english ? "Can't reach the service" : "连不上服务") })
                XCTAssertTrue(kept.contains(basis + (mode == .used ? " 36%" : " 64%")))
                XCTAssertTrue(kept.contains(language == .english ? "retries on its own" : "会自动重试"))
                let picture = try await captureStatusTooltip(button)
                try Self.writePNG(picture, to: file)
            }
        }
    }

    // Quartz and ScreenCaptureKit use the same top-left coordinates. A posted move alone
    // need not put the system pointer there, which AppKit checks again when its timer fires.
    @MainActor private func movePointer(to point: CGPoint) throws {
        let event = try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                          mouseCursorPosition: point, mouseButton: .left))
        let result = CGWarpMouseCursorPosition(point)
        XCTAssertEqual(result, .success, "Moving the pointer to \(point)")
        event.post(tap: .cgSessionEventTap)
    }

    // A tooltip can be a reused window and can be absent from ScreenCaptureKit's
    // individual window list. Observe the process's on-screen windows before and after entry.
    private func visibleWindows() -> [CGWindowID: CGRect] {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        var frames: [CGWindowID: CGRect] = [:]
        for info in list as? [[String: Any]] ?? [] {
            guard info[kCGWindowOwnerPID as String] as? pid_t == ProcessInfo.processInfo.processIdentifier,
                  let id = info[kCGWindowNumber as String] as? CGWindowID,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), !rect.isEmpty else { continue }
            frames[id] = rect
        }
        return frames
    }

    // Hover the installed button and capture AppKit's own window beside it.
    @MainActor private func captureStatusTooltip(_ button: NSStatusBarButton) async throws -> CGImage {
        let window = try XCTUnwrap(button.window)
        // Let the status bar finish resizing the item for its new title.
        try await Task.sleep(for: .milliseconds(250))
        let initial = try await SCShareableContent.current
        let item = try XCTUnwrap(initial.windows.first { $0.windowID == window.windowNumber && $0.isOnScreen })
        let display = try XCTUnwrap(initial.displays.first { $0.frame.contains(item.frame) })
        let centre = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
        let screenPoint = window.convertPoint(toScreen: centre)
        let primary = try XCTUnwrap(NSScreen.screens.first)
        let point = CGPoint(x: screenPoint.x, y: primary.frame.maxY - screenPoint.y)
        XCTAssertTrue(item.frame.contains(point), "The button must be in the captured status item")
        let original = try XCTUnwrap(CGEvent(source: nil)?.location)
        let acceptsMoves = window.acceptsMouseMovedEvents
        window.acceptsMouseMovedEvents = true
        defer {
            window.acceptsMouseMovedEvents = acceptsMoves
            try? movePointer(to: original)
        }
        try movePointer(to: CGPoint(x: point.x, y: item.frame.maxY + 80))
        try await Task.sleep(for: .milliseconds(250))
        let before = visibleWindows()
        try movePointer(to: point)
        var appeared: [CGWindowID: CGRect] = [:]
        for attempt in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            if attempt == 8 {
                // A hosted session can move the pointer without delivering a mouse move
                // to the status window. Give AppKit the same move in window coordinates.
                let move = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: centre, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: 0, clickCount: 0, pressure: 0))
                window.sendEvent(move)
            }
            appeared = visibleWindows().filter { before[$0.key] == nil && $0.key != item.windowID }
            guard let tip = appeared.first(where: { _, frame in
                // AppKit can place the bubble to the side of the pointer or clamp it at an edge.
                frame.width > item.frame.width && frame.minY >= item.frame.minY && frame.minY <= item.frame.maxY + 60 &&
                frame.minX <= item.frame.maxX + 40 && frame.maxX >= item.frame.minX - 40
            }) else { continue }
            let region = item.frame.union(tip.value).insetBy(dx: -8, dy: -8).intersection(display.frame)
            XCTAssertTrue(region.contains(tip.value), "The tooltip must fit on the display")
            let content = try await SCShareableContent.current
            let filter: SCContentFilter
            if let popup = content.windows.first(where: { $0.windowID == tip.key }) {
                filter = SCContentFilter(display: display, including: [item, popup])
            } else {
                // Keep the app's transient overlay when it has no individual SCWindow.
                let owner = try XCTUnwrap(item.owningApplication)
                let others = content.windows.filter { $0.owningApplication?.processID == owner.processID && $0.windowID != item.windowID }
                filter = SCContentFilter(display: display, including: [owner], exceptingWindows: others)
            }
            let config = SCStreamConfiguration()
            config.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            let scale = CGFloat(filter.pointPixelScale)
            config.width = Int((region.width * scale).rounded())
            config.height = Int((region.height * scale).rounded())
            config.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            guard visibleWindows()[tip.key] == tip.value else { continue }
            return image
        }
        throw NSError(domain: "StatusTooltipCapture", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "No tooltip near \(item.frame), pointer \(NSEvent.mouseLocation), new windows \(appeared)"])
    }
}
