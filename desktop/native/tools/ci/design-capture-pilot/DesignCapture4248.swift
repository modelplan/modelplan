// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest
import ModelPlanTEShell
import ModelPlanWire

extension SettingsWindowCaptureTests {
    func testHostedDesignCapture4248() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let output = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let app = NSApplication.shared
        let appearance = app.appearance
        defer { app.appearance = appearance }
        continueAfterFailure = true

        let rows = try WidgetTableRow.live("readers_off").0
        let pages = [("settings-diag", "diagnostics", "section-diag"),
                     ("settings-subscriptions", "subscriptions", "section-subs")]
        for finish in TEWindowFrame.Finish.allCases {
            app.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "readers-off-\(finish.rawValue)-\(locale).png"
                for (name, pane, key) in pages {
                    let file = "\(name)-\(suffix)"
                    do {
                        try await drawReadersOffSettings(rows, pane: pane, key: key, finish: finish,
                                                         locale: locale, file: file, into: output)
                    } catch {
                        XCTFail("\(file): \(error)")
                    }
                }
                let file = "status-menu-\(suffix)"
                do {
                    let menu = try await readersOffMenu(rows, finish: finish, locale: locale)
                    try await captureReadersOffMenu(menu, to: output.appendingPathComponent(file))
                } catch {
                    XCTFail("\(file): \(error)")
                }
            }
        }
    }

    // AppKit draws the real menu in a tracking loop. Capture only its popup window.
    private func captureReadersOffMenu(_ menu: NSMenu, to file: URL) async throws {
        let screen = try XCTUnwrap(NSScreen.main).visibleFrame
        let point = NSPoint(x: screen.minX + 80, y: screen.maxY - 40)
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
        let level = Int(CGWindowLevelForKey(.popUpMenuWindow))
        let process = ProcessInfo.processInfo.processIdentifier
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            let number = (menu.accessibilityWindow() as? NSWindow)?.windowNumber
            guard let window = content.windows.first(where: {
                $0.owningApplication?.processID == process && $0.isOnScreen && $0.windowLayer == level &&
                    $0.frame.height > 40 && (number == nil || Int($0.windowID) == number)
            }) else { continue }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let config = SCStreamConfiguration()
            config.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
            config.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
            config.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            try DesignCapture3051.writePNG(image, to: file)
            return
        }
        throw CocoaError(.fileReadUnknown)
    }
}
