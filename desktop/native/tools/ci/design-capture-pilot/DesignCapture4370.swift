// SPDX-License-Identifier: MIT
// #4370: the same synthetic engine readings on both Deck pages and the native hover card.
import AppKit
import ModelPlanSettings
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCapture4370() async throws {
        let wallets = try SurfaceFiguresTests.walletSnapshots()
        let cards = SurfaceFiguresTests(selector: NSSelectorFromString("testTheNativeSurfacesPrintTheFiguresOfEveryCase"))
        try await edgeCaptures("wallet", added: EdgeAddedScenario(states: wallets.states, fixedNow: wallets.now) {
            capture, suffix, locale, dark in
            try await cards.drawWalletCards(theme: dark ? .night : .day, language: locale == "en-US" ? .english : .chinese) {
                name, view in
                let file = capture.output.appendingPathComponent("card-\(name)-\(suffix).png")
                try DesignCapture3051.writePNG(DesignCapture3051.cardImage(view), to: file)
            }
        })
    }
}
