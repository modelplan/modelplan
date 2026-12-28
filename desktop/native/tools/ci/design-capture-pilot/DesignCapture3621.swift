// SPDX-License-Identifier: MIT
// Removing a subscription (#3621): the confirmation sheet with an invented subscription, with and without local usage
// history, and the Deck's Usage, Where and Models pages after one of two tools with local history was removed. Silver
// and black, en and zh-CN, 1x. The app's own builder makes the sheet and it is presented as the app presents it, so its
// words and buttons are those of the head under review. The harness names none of them. The Deck shows the
// `after-remove` scene of te-edge-fixture.mjs. Staged by the Design-captures registry into the integration target.
import AppKit
import ModelPlanSettings
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture3621Remove() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let suffix = "\(finish)-\(locale)"
                images.append(try await removeSheet(capture, scenario: "remove-sheet-\(suffix)", locale: locale,
                                                    language: language, hasLocalHistory: true))
                images.append(try await removeSheet(capture, scenario: "remove-sheet-no-history-\(suffix)", locale: locale,
                                                    language: language, hasLocalHistory: false))
                images += try await edgeDeck(capture, area: "after-remove", suffix: suffix, locale: locale, dark: dark)
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "remove", "captures": images
        ])
    }

    /// The window behind the sheet is not pictured: the capture takes the sheet's own window.
    private func removeSheet(_ capture: HostedDesignCapture, scenario: String, locale: String,
                             language: SettingsLanguage, hasLocalHistory: Bool) async throws -> [String: Any] {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 480),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = TEManagedSubscriptions.removalAlert(name: "Nimbus Code", language: language, hasLocalHistory: hasLocalHistory)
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
