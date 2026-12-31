// SPDX-License-Identifier: MIT
// #4290: a refused key on the hover card, the Deck, the subscription list, the first run and the Settings window.
// Staged by the 4290-te-rejected-key scenario beside DesignCapture2487.swift, whose Deck loop it uses.
import AppKit
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4290() async throws {
        let harness = DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
        let names = ["saved-key-kept", "saved-key-no-reading", "key-rejected-kimi-kept", "key-rejected-minimax-no-reading"]
        let states = try names.map { (area: "unread-" + $0, rows: try harness.rejectedKeyRows([$0])) }
        try await edgeCaptures("rejected-key", added: EdgeAddedScenario(states: states) { capture, suffix, locale, dark in
            try await harness.drawRejectedKeyCards(into: capture.output, dark: dark, locale: locale)
            try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                .drawRejectedKeySettings(try harness.rejectedKeyRows(["key-rejected-deepseek-no-reading",
                                                                      "key-rejected-minimax-no-reading",
                                                                      "paused-key-rejected-kimi"]),
                                         into: capture.output, dark: dark, locale: locale)
            try await FirstRunWindowTests(selector: NSSelectorFromString("testTheWindowShowsTheListOneConsentNoToolAndAFailedEngine"))
                .drawRejectedKeyFirstRun(try harness.rejectedKeyRows(["key-rejected-minimax-no-reading"]),
                                         into: capture.output, dark: dark, locale: locale)
            let listed = try harness.rejectedKeyRows(["key-rejected-kimi-kept"])
            try await self.captureManagerRow(capture, suffix: suffix, locale: locale, dark: dark,
                                             rows: listed, named: "subscriptions-manager-key-rejected-")
        })
    }
}
