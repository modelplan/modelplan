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
        try await edgeCaptures("wallet") { capture, suffix, locale, dark in
            let theme: SettingsTheme = dark ? .night : .day
            let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
            let save: @MainActor (String, NSView) throws -> Void = { name, view in
                let file = capture.output.appendingPathComponent("card-\(name)-\(suffix).png")
                try DesignCapture3051.writePNG(DesignCapture3051.cardImage(view), to: file)
            }
            try await cards.drawWalletCards(theme: theme, language: language, save: save)
            try await cards.drawBaselineWalletCard(theme: theme, language: language, save: save)
            var images: [[String: Any]] = []
            for state in states {
                images += try await edgeDeck(capture, area: state.area, suffix: suffix, locale: locale, dark: dark,
                                             given: state.rows, fixedNow: wallets.now) { page in
                    try await self.walletPictures(state.area, page: page)
                }
            }
            return images
        }
    }

    private func walletPictures(_ area: String, page: EdgeDeckPage) async throws -> [[String: Any]] {
        let waitDOM = page.waitDOM, image = page.image
        switch area {
        case "wallet-usd", "wallet-cny":
            let amount = area == "wallet-usd" ? "$12.34" : "¥1234.50"
            try await waitDOM("document.querySelector('.te-quota-home-row .te-payg-value b')?.textContent === '\(amount)'")
            let list = try await image("deck-\(area)-list")
            try await page.press("key-sub-1")
            try await waitDOM("document.querySelector('[data-role=quota-home-balance] .te-payg-value b')?.textContent === '\(amount)'")
            return [list, try await image("deck-\(area)-opened")]
        case "wallet-expired", "wallet-expired-signin":
            // The wallet cell holds the empty mark, or "?" when the user must act, and never the raw $12.34.
            let mark = area == "wallet-expired" ? ".te-missing" : "[data-role=never-read]"
            try await waitDOM("!!document.querySelector('.te-quota-home-row .te-home-quota-cell > \(mark)')"
                + " && !document.querySelector('.te-quota-home-row').textContent.includes('12.34')")
            return [try await image("deck-\(area)-list")]
        default:
            XCTFail("Unknown wallet state: \(area)")
            return []
        }
    }
}
