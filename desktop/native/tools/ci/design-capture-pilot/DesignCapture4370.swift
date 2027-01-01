// SPDX-License-Identifier: MIT
// #4370: the same synthetic engine readings on both Deck pages and the native hover card, in the Deck list the balance
// after it expired, and the hover card of a wallet with a starting balance.
import AppKit
import ModelPlanSettings
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCapture4370() async throws {
        let wallets = try SurfaceFiguresTests.walletSnapshots()
        let cards = SurfaceFiguresTests(selector: NSSelectorFromString("testTheNativeSurfacesPrintTheFiguresOfEveryCase"))
        let states = try wallets.states + SurfaceFiguresTests.expiredWalletSnapshots()
        try await edgeCaptures("wallet", added: EdgeAddedScenario(states: states, fixedNow: wallets.now) {
            capture, suffix, locale, dark in
            let theme: SettingsTheme = dark ? .night : .day
            let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
            let save: @MainActor (String, NSView) throws -> Void = { name, view in
                let file = capture.output.appendingPathComponent("card-\(name)-\(suffix).png")
                try DesignCapture3051.writePNG(DesignCapture3051.cardImage(view), to: file)
            }
            try await cards.drawWalletCards(theme: theme, language: language, save: save)
            try await cards.drawBaselineWalletCard(theme: theme, language: language, save: save)
        })
    }
}
