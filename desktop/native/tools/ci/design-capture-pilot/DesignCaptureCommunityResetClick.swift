// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanTEShell
@testable import ModelPlanAppIntegration

/// #4054: photograph the window the default action opened, with the same account in both reading states.
@MainActor final class DesignCaptureCommunityResetClick: XCTestCase, NoticeClickJourney {
    private func visibleControl(_ id: String, in view: NSView) -> NSView? {
        if view.isHidden { return nil }
        if view.accessibilityIdentifier() == id { return view }
        for child in view.subviews {
            if let found = visibleControl(id, in: child) { return found }
        }
        return nil
    }

    func testHostedDesignCaptureCommunityResetClick() async throws {
        let capture = try XCTUnwrap(HostedDesignCapture())
        let application = NSApplication.shared
        let previous = application.appearance
        defer { application.appearance = previous }
        for dark in [false, true] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for language in [SettingsLanguage.english, .chinese] {
                let locale = language == .english ? "en-US" : "zh-CN"
                let finish = dark ? "black" : "silver"
                for ready in [true, false] {
                    let state = ready ? "ready" : "unavailable"
                    let name = "community-reset-click-\(state)-\(finish)-\(locale)"
                    let app = try await clickCommunityReset(language: language, dark: dark, ready: ready) {
                        if !application.isActive { application.activate(ignoringOtherApps: true) }
                    }
                    defer { app.settingsHost.suspend() }
                    try await g1Wait("\(name): Settings opens") { app.settingsHost.window != nil }
                    let window = try XCTUnwrap(app.settingsHost.window, name)
                    let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, name)
                    XCTAssertEqual(frame.selectedSection, "section-subs", name)
                    XCTAssertEqual(frame.finish, dark ? .black : .silver, name)
                    XCTAssertEqual(app.settingsHost.application.editor.snapshot?.preferences.language, language, name)
                    _ = try await capture.capture(window, scenario: name, locale: locale, scale: 2, activate: false)
                    let note = try XCTUnwrap(visibleControl("subscriptions.added.note", in: frame) as? NSTextField, name)
                    let expected = language == .english
                        ? "The order sets the Quota Bar rings. An alias changes only the displayed name."
                        : "顺序决定额度条的圈。别名只改显示名。"
                    XCTAssertEqual(note.stringValue, expected, name)
                    // The sender named this account. Check the actual row after saving the picture so a missing
                    // account still leaves evidence for review. A stopped engine can withdraw account details.
                    if ready {
                        let account = visibleControl("subscriptions.name.0123456789abcdef", in: frame)
                        XCTAssertNotNil(account, "\(name): the reset account is visible")
                    }
                }
            }
        }
    }
}
