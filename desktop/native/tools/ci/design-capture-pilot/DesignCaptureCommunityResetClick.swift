// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanTEShell
@testable import ModelPlanAppIntegration

/// #4054: photograph the window the default action opened, with the same account in both reading states.
@MainActor final class DesignCaptureCommunityResetClick: XCTestCase, NoticeClickJourney {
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
                }
            }
        }
    }
}
