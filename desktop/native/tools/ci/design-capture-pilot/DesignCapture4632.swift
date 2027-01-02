// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4632RetainedReminder() async throws {
        try await edgeCaptures("4632-te-retained-reminder") { capture, suffix, locale, dark in
            var images: [[String: Any]] = []
            for name in ["alerts-retained-unread", "deck-retained-unread", "alerts-retained-forecast-advice",
                         "alerts-partial-refresh"] {
                // #4635: a reply left the week out. A fixed clock, so that the time on the reminder is known.
                let leftOut = name == "alerts-partial-refresh"
                let stopped = leftOut ? Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 10)) : nil
                do {
                    images += try await edgeDeck(capture, area: name, suffix: suffix, locale: locale, dark: dark,
                                                 fixedNow: stopped) { page in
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
                            // The week was read 20 minutes ago, the account 1 minute ago. A failed read has its own
                            // grey row instead, with the last successful time.
                            let shown = leftOut
                                ? "\(list)?.querySelector('li[data-level=red] time')?.getAttribute('datetime') === " +
                                    "new Date(Date.now() - 20 * 60000).toISOString()"
                                : "!!\(list)?.querySelector('li[data-level=grey] small')"
                            try await page.waitDOM("\(key)?.getAttribute('aria-pressed') === 'true' && " +
                                "\(list)?.querySelectorAll('li[data-unread=true]').length === \(count) && " + shown)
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
