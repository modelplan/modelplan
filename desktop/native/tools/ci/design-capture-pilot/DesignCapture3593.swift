// SPDX-License-Identifier: MIT
// #3593: an outdated reading format in the Settings window, the subscription manager and the Deck. Staged by the
// 3593-te-kiro-format scenario beside DesignCapture2487.swift, whose Deck and manager it uses.
import AppKit
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture3593() async throws {
        try await edgeCaptures("kiro-format") { capture, suffix, locale, dark in
            let states = try [("none", causeRows("schema_changed", kept: false)),
                              ("old", causeRows("schema_changed", kept: true))]
            try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                .drawKiroSettings(states, tool: try DesignCapture3051.providerID(for: "schema_changed"),
                                  into: capture.output, dark: dark, locale: locale)
            try await captureManager(capture: capture, suffix: suffix, locale: locale, dark: dark)
            var images: [[String: Any]] = []
            for variant in ["kiro-format-update", "kiro-format-no-updater"] {
                images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
            }
            return images
        }
    }
}
