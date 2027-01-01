// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4632RetainedReminder() async throws {
        try await edgeCaptures("4632-te-retained-reminder") { capture, suffix, locale, dark in
            var images: [[String: Any]] = []
            for name in ["alerts-retained-unread", "deck-retained-unread", "alerts-retained-forecast-advice"] {
                do {
                    images += try await edgeDeck(capture, area: name, suffix: suffix, locale: locale, dark: dark) { page in
                        let key = "document.querySelector('[data-role=te-alert]')"
                        let list = "document.querySelector('[data-role=te-reminder-list]')"
                        let forecast = name == "alerts-retained-forecast-advice"
                        let count = forecast ? 2 : 1
                        let remaining = forecast ? 65 : 15
                        try await page.waitDOM("\(key)?.dataset.unread === '\(count)' && " +
                            "\(key)?.getAttribute('aria-pressed') === 'false' && !\(list)")
                        try await page.waitDOM("!!document.querySelector('.te-reading.stale [data-role=quota-value][data-remaining=\"\(remaining)\"]')")
                        if name.hasPrefix("alerts-") {
                            try await page.press("key-alert")
                            try await page.waitDOM("\(key)?.getAttribute('aria-pressed') === 'true' && " +
                                "\(list)?.querySelectorAll('li[data-unread=true]').length === \(count) && " +
                                "!!\(list)?.querySelector('li[data-level=grey] small')")
                        }
                        return [try await page.image(name)]
                    }
                } catch {
                    XCTFail("\(name)-\(suffix).png: \(error)")
                }
            }
            return images
        }
    }
}
