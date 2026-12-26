// SPDX-License-Identifier: MIT
// The Remove subscription confirmation sheet with an invented subscription (#3621): silver and black, en and zh-CN, 1x.
// The app's own builder makes the sheet and it is presented as the app presents it, so its words and buttons are those
// of the head under review. The harness names none of them. Staged by the Design-captures registry into the integration
// target.
import AppKit
import ModelPlanSettings
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class DesignCapture3621: XCTestCase {
    func testHostedDesignCapture3621RemoveSheet() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, appearance) in [("silver", NSAppearance.Name.aqua), ("black", .darkAqua)] {
            app.appearance = NSAppearance(named: appearance)
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                images.append(try await removeSheet(capture, scenario: "remove-sheet-\(finish)-\(locale)",
                                                    locale: locale, language: language))
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "remove-sheet", "captures": images
        ])
    }

    /// The window behind the sheet is not pictured: the capture takes the sheet's own window.
    private func removeSheet(_ capture: HostedDesignCapture, scenario: String, locale: String,
                             language: SettingsLanguage) async throws -> [String: Any] {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 480),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = TEManagedSubscriptions.removalAlert(name: "Nimbus Code", language: language)
        alert.beginSheetModal(for: window) { _ in }
        defer {
            window.endSheet(alert.window)
            window.orderOut(nil)
        }
        try await g1Wait("the removal sheet") { window.attachedSheet === alert.window }
        XCTAssertNil(alert.window.defaultButtonCell, "\(scenario): the sheet has no default button")
        XCTAssertFalse(alert.buttons.contains { $0.keyEquivalent == "\r" }, "\(scenario): Return presses no button")
        return try await capture.capture(alert.window, scenario: scenario, locale: locale, scale: 1, activate: false)
    }
}
