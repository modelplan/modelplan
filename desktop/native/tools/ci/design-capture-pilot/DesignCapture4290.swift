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
        try await edgeCaptures("rejected-key") { capture, suffix, locale, dark in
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
            try await captureManager(capture: capture, suffix: suffix, locale: locale, dark: dark,
                                     state: (listed, "subscriptions-manager-key-rejected-"))
            var images: [[String: Any]] = []
            for state in states {
                images += try await edgeDeck(capture, area: state.area, suffix: suffix, locale: locale, dark: dark,
                                             given: state.rows) { page in
                    try await page.press("key-sub-1")
                    // The picture is of the engine's step for the refused key, so it waits for those words on the glass.
                    // A kept reading has its cause on the account.
                    let shown = try XCTUnwrap(page.rows.projection.rows.first)
                    let said = try XCTUnwrap(shown.accounts.first?.lastFailure?.nextStep ?? shown.nextStep?.text)
                    let step = String(decoding: try JSONEncoder().encode(locale == "en-US" ? said.en : said.zh), as: UTF8.self)
                    try await page.waitDOM("document.querySelector('[data-role=te-screen]')?.textContent.includes(\(step)) === true")
                    return [try await page.image("deck-" + state.area)]
                }
            }
            return images
        }
    }
}
