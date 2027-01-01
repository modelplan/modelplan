// SPDX-License-Identifier: MIT
// #4210: a reminder read at half. Staged by the 4210-te-alerts-read-at-half scenario beside DesignCapture2487.swift,
// whose Deck it uses.
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4210Alerts() async throws {
        try await edgeCaptures("half-read") { capture, suffix, locale, dark in
            // Give each picture its own Deck. A missing detail in one must not
            // prevent the other finishes, languages or the closed list from being saved.
            var images: [[String: Any]] = []
            for name in locale == "en-US" ? ["alerts-half-read", "deck-half-read"] : ["alerts-half-read"] {
                do {
                    images += try await edgeDeck(capture, area: name, suffix: suffix, locale: locale, dark: dark)
                } catch {
                    XCTFail("\(name)-\(suffix).png: \(error)")
                }
            }
            return images
        }
    }
}
