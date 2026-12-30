// SPDX-License-Identifier: MIT
// Pictures of the open status menu, in the app's own menu: AppKit draws it only on screen, so it is opened and taken from
// there. `writeAlertUsed` is the capture scene 4301-menu-alert-used (#4301): the alert line while percentages count what
// is used, English and Chinese, light appearance. Its readings are invented: a five-hour window with 63.5 % left that
// runs out before its reset.
import AppKit
import ScreenCaptureKit
import XCTest
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor enum StatusMenuPicture {
    static func writeAlertUsed(to out: URL) async throws {
        NSApplication.shared.setActivationPolicy(.accessory)
        let app = NSApplication.shared, appearance = app.appearance
        defer { app.appearance = appearance }
        app.appearance = NSAppearance(named: .aqua)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        for (language, suffix, used) in [(SettingsLanguage.english, "en", "37% used"), (.chinese, "zh", "已用 37%")] {
            let profile = FileManager.default.temporaryDirectory.appendingPathComponent("menu-alert-used-" + UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: profile) }
            let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
            _ = try await settings.update { $0.language = language; $0.percentageMode = .used }
            let rows = try WP15Rows.snapshot([.tight], base: now, weeklyRemaining: 90, sessionRemaining: 63.5)
            let entry = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
                dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
                makeClient: { _, store in WP15Engine(store: store, rows: rows) }, activateSettings: {})
            await entry.prepare(); entry.allowDockPresentation(); await entry.composition.start()
            var failure: Error?
            do {
                func line() -> String? { entry.liveStatusMenu?.items.first { $0.accessibilityIdentifier() == "status.alert" }?.title }
                for _ in 0..<300 where line()?.contains(used) != true {
                    entry.renderMenu()
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertTrue(line()?.contains(used) == true, "the menu's alert line is \(line() ?? "missing")")
                let menu = try XCTUnwrap(entry.liveStatusMenu)
                try await png(of: menu).write(to: out.appendingPathComponent("menu-alert-used-\(suffix).png"))
            } catch { failure = error }
            entry.composition.dock.close()
            await entry.composition.stop()
            if let failure { throw failure }
        }
    }

    /// The open menu's own window. A menu tracks the mouse until it is closed, so it opens from the run loop, which then
    /// still serves this test; a timer closes it when no picture was taken.
    static func png(of menu: NSMenu) async throws -> Data {
        let screen = try XCTUnwrap(NSScreen.main).visibleFrame
        let point = NSPoint(x: screen.minX + 80, y: screen.maxY - 40)
        let limit = Timer(timeInterval: 20, repeats: false) { _ in MainActor.assumeIsolated { menu.cancelTrackingWithoutAnimation() } }
        RunLoop.main.add(limit, forMode: .common)
        defer { limit.invalidate(); menu.cancelTrackingWithoutAnimation() }
        RunLoop.main.perform { MainActor.assumeIsolated { _ = menu.popUp(positioning: nil, at: point, in: nil) } }
        let level = Int(CGWindowLevelForKey(.popUpMenuWindow)), process = ProcessInfo.processInfo.processIdentifier
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            guard let window = content.windows.first(where: {
                $0.owningApplication?.processID == process && $0.windowLayer == level && $0.isOnScreen && $0.frame.height > 40
            }) else { continue }
            let filter = SCContentFilter(desktopIndependentWindow: window), configuration = SCStreamConfiguration()
            configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
            configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
            configuration.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
            return try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        }
        XCTFail("the open menu has no window in ScreenCaptureKit's shareable content")
        throw CocoaError(.fileReadUnknown)
    }
}
