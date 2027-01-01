// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCaptureReaderKeyLostFirstSave() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        let rows = try DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
            .unreadSnapshot(consent: "implicit", code: "key_missing", provider: .zai)
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let name = "sheet-found-\(finish)-\(locale)"
                let sheet = ReaderKeyNormalEntryTests(selector: NSSelectorFromString("testTESubscriptionsOffersTheKeyThatALostFirstSaveLeft"))
                try await sheet.withLostFirstSaveSheet(language: language) { window in
                    var image = try await capture.capture(window, scenario: name, locale: locale, scale: 1, activate: false)
                    image["file"] = name + ".png"
                    images.append(image)
                }
                let settings = SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                images.append(try await settings.drawLostFirstSave(rows, into: capture.output, dark: dark, locale: locale,
                                                                   backend: await lostFirstSaveBackend()))
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "reader-key-lost-first-save", "captures": images
        ])
    }
}
