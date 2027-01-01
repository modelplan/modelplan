// SPDX-License-Identifier: MIT
// #4205: the same engine response on the Deck's overview and on Codex's own Quota page.
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4205() async throws {
        try await edgeCaptures("quota-verdict") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "quota-verdict", suffix: suffix, locale: locale, dark: dark,
                               freezeClock: true) { page in
                try await page.waitDOM("[...document.querySelectorAll('[data-role=quota-verdict]')].filter(cell => cell.textContent.trim()).length === 4")
                let all = try await page.image("deck-quota-all")
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    ['quota-today', 'quota-days', 'quota-weeks'].every(role =>
                      document.querySelector('[data-role=' + role + ']')?.textContent.trim())
                    && document.querySelector('[data-role=quota-today]')?.textContent.includes('09:10')
                    """)
                return [all, try await page.image("deck-quota-one")]
            }
        }
    }
}
