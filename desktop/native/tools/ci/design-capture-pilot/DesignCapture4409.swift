// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest

extension FirstRunWindowTests {
    func testHostedDesignCapture4409Footer() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try await captureSubscriptionsFooter(into: folder)
    }
}

extension FirstRunLaunchJourneyTests {
    func testHostedDesignCapture4409Tooltip() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await withSetupTooltip { button in
            let window = try XCTUnwrap(button.window)
            let screen = try XCTUnwrap(NSScreen.screens.first)
            let frame = window.convertToScreen(button.convert(button.bounds, to: nil))
            let point = CGPoint(x: frame.midX, y: screen.frame.maxY - frame.midY)
            let previous = try XCTUnwrap(CGEvent(source: nil)).location
            defer { CGWarpMouseCursorPosition(previous) }
            let before = try await SCShareableContent.current
            let existing = Set(before.windows.filter(\.isOnScreen).map(\.windowID))
            let move = try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                             mouseCursorPosition: point, mouseButton: .left))
            move.post(tap: .cgSessionEventTap)
            // AppKit owns the tooltip. Capture that window alone, excluding the desktop and other menu items.
            let deadline = ContinuousClock.now + .seconds(10)
            while ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(100))
                let content = try await SCShareableContent.current
                guard let tip = content.windows.first(where: {
                    $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier &&
                    $0.isOnScreen && !existing.contains($0.windowID) &&
                    $0.frame.insetBy(dx: -32, dy: -48).contains(point) && $0.frame.width > button.bounds.width
                }) else { continue }
                let filter = SCContentFilter(desktopIndependentWindow: tip)
                let config = SCStreamConfiguration()
                config.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
                config.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
                config.showsCursor = false
                config.ignoreShadowsSingleWindow = true
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                let bitmap = NSBitmapImageRep(cgImage: image)
                let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                try png.write(to: folder.appendingPathComponent("status-tooltip-zh-CN.png"))
                return
            }
            XCTFail("The setup status item's tooltip did not appear")
        }
    }
}
