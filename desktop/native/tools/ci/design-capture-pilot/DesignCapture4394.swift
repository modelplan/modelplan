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

    // Hover the installed button and wait for AppKit's help window. Include only the two
    // windows in the image, with their actual positions and the display's backing scale.
    @MainActor private func captureStatusTooltip(_ button: NSStatusBarButton) async throws -> CGImage {
        let window = try XCTUnwrap(button.window)
        // Let the status bar finish resizing the item for its new title.
        try await Task.sleep(for: .milliseconds(250))
        let initial = try await SCShareableContent.current
        let item = try XCTUnwrap(initial.windows.first { $0.windowID == window.windowNumber && $0.isOnScreen })
        let display = try XCTUnwrap(initial.displays.first { $0.frame.contains(item.frame) })
        let point = CGPoint(x: item.frame.midX, y: item.frame.midY)
        let away = CGPoint(x: display.frame.midX, y: display.frame.midY)
        let move = try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                        mouseCursorPosition: away, mouseButton: .left))
        defer {
            move.location = away
            move.post(tap: .cgSessionEventTap)
        }
        move.post(tap: .cgSessionEventTap)
        try await Task.sleep(for: .milliseconds(250))
        move.location = point
        move.post(tap: .cgSessionEventTap)
        let process = ProcessInfo.processInfo.processIdentifier
        let level = Int(CGWindowLevelForKey(.helpWindow))
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            guard let tip = content.windows.first(where: {
                $0.isOnScreen && $0.owningApplication?.processID == process &&
                $0.windowLayer == level && $0.frame.minX <= point.x && point.x <= $0.frame.maxX &&
                $0.frame.minY >= item.frame.minY
            }) else { continue }
            let region = item.frame.union(tip.frame).insetBy(dx: -8, dy: -8).intersection(display.frame)
            XCTAssertTrue(region.contains(tip.frame), "The tooltip must fit on the display")
            let filter = SCContentFilter(display: display, including: [item, tip])
            let config = SCStreamConfiguration()
            config.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            let scale = CGFloat(filter.pointPixelScale)
            config.width = Int((region.width * scale).rounded())
            config.height = Int((region.height * scale).rounded())
            config.showsCursor = false
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        throw NSError(domain: "StatusTooltipCapture", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "AppKit did not show a tooltip for the installed status item"])
    }
}
