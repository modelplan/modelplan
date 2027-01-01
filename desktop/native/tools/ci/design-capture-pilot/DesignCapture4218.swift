// SPDX-License-Identifier: MIT
// #4218: a model key opens its comparison on Quota, Usage and Where without a turn of the knob.
import AppKit
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4218ModelComparison() async throws {
        try await edgeCaptures("model-comparison") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "models-five", suffix: suffix, locale: locale, dark: dark) { page in
                let key = "document.querySelector('[data-act=model1]:enabled')"
                let heading = "document.querySelector('.te-lower .te-compare-head')"
                let reminders = "document.querySelector('[data-role=te-reminder-list]')"
                let sessions = "document.querySelector('[data-role=te-where-sessions] [role=row]')"
                let projects = "document.querySelector('[data-role=te-where-projects]')"
                let usageRows = "document.querySelector('[data-role=te-usage-rows] [role=row]')"
                let usageChart = "document.querySelector('[data-role=te-usage-chart]')"
                let usageDate = "document.querySelector('.te-usage-date [data-role=te-usage-retained]')"
                let whereDate = "document.querySelector('.te-where-labels [data-role=te-where-retained]')"
                var images: [[String: Any]] = []

                /// The comparison of the second model key stands in the lower half of the page with this index.
                func compared(_ index: Int, _ also: String = "true") async throws {
                    try await page.waitDOM("""
                        document.documentElement.lang === '\(locale == "en-US" ? "en" : "zh-CN")' &&
                        !!document.querySelector('[data-act=page\(index)][aria-pressed=true]') &&
                        \(key)?.getAttribute('aria-pressed') === 'true' &&
                        \(heading)?.querySelector('.te-compare-name')?.title === \(key).title &&
                        \(heading)?.querySelector('[data-lead=model-comparison] .te-lead-mark')?.getClientRects().length > 0 &&
                        document.querySelectorAll('.te-lower [data-role=comparison-value]').length === 3 &&
                        \(also)
                        """)
                }
                /// The same Deck with measured use for each subscription, counted this many days ago. Without
                /// figures Usage shows no record, and no date for kept readings.
                @MainActor func counted(daysAgo: Int) throws -> WireCockpitData {
                    let clock = ISO8601DateFormatter().string(from: Date())
                    var wire = try XCTUnwrap(JSONSerialization.jsonObject(
                        with: self.edgeOutput(["models-five", clock])) as? [String: Any])
                    let day = DateFormatter()
                    day.locale = Locale(identifier: "en_US_POSIX")
                    day.dateFormat = "yyyy-MM-dd"
                    wire["calculatedOn"] = day.string(from: try XCTUnwrap(
                        Calendar.current.date(byAdding: .day, value: -daysAgo, to: Date())))
                    var history = try XCTUnwrap(wire["history"] as? [String: Any])
                    var subscriptions = try XCTUnwrap(history["subscriptions"] as? [[String: Any]])
                    for index in subscriptions.indices {
                        let measured: [String: Any] = ["state": "measured", "tokens": (index + 1) * 100_000, "unit": "total"]
                        subscriptions[index]["usage"] = ["today": measured, "recent7d": measured, "recent30d": measured]
                    }
                    history["subscriptions"] = subscriptions
                    wire["history"] = history
                    return try WireDecoder.decode(WireCockpitData.self,
                                                  from: JSONSerialization.data(withJSONObject: wire))
                }
                func photograph(_ name: String) async throws {
                    images.append(try await page.scaledImage(name, 2))
                }

                try await page.waitDOM("!!\(key)?.title && !!document.querySelector('.te-lower [data-role=quota-tape]')")
                try await page.press("key-model-2")
                try await compared(0)
                try await photograph("deck-model-comparison")

                page.showData(try counted(daysAgo: 0))
                try await page.press("key-page-usage")
                try await page.waitDOM("!!\(usageRows)?.querySelector('[data-role=reading-number]') && !!\(usageChart)")
                try await page.press("key-model-2")
                try await compared(1, "!!\(usageRows) && !\(usageChart)")
                try await photograph("deck-model-comparison-usage")

                try await page.press("key-page-where")
                try await page.waitDOM("!!\(sessions) && !!\(projects)")
                try await page.press("key-model-2")
                try await compared(2, "!!\(sessions) && !\(projects)")
                try await photograph("deck-model-comparison-where")

                // The linked name has no hull key. WebKit takes a trusted key event on the glass.
                page.window.makeFirstResponder(page.web)
                _ = try await page.web.callAsyncJavaScript(
                    "document.querySelector('.te-lower [data-lead=model-comparison]').focus(); return true",
                    arguments: [:], in: nil, contentWorld: .page)
                for type in [NSEvent.EventType.keyDown, .keyUp] {
                    let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: page.window.windowNumber,
                        context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
                    if type == .keyDown { page.web.keyDown(with: event) } else { page.web.keyUp(with: event) }
                }
                try await page.waitDOM("""
                    !!document.querySelector('[data-act=page3][aria-pressed=true]') &&
                    \(key)?.getAttribute('aria-pressed') === 'true' &&
                    !!document.querySelector('[data-role=te-screen] [data-back]')?.getClientRects().length
                    """)
                try await photograph("deck-model-comparison-models-back")

                // Readings counted yesterday stay on the 7-day pages, with the day they were counted on.
                let kept = try counted(daysAgo: 1)

                try await page.press("key-page-quota")
                page.showData(kept)
                try await page.press("key-page-where")
                try await page.waitDOM("!!\(sessions) && !!\(projects)?.querySelector('[data-role=te-where-retained]')")
                try await page.press("key-model-2")
                try await compared(2, "!!\(sessions) && !\(projects) && !!\(whereDate)?.getClientRects().length")
                try await photograph("deck-model-comparison-where-retained")

                // The same key puts the project totals back, then Alerts covers them.
                try await page.press("key-model-2")
                try await page.waitDOM("!!\(projects) && !\(heading)")
                try await page.press("key-alert")
                try await page.waitDOM("!!\(reminders) && !!\(sessions) && !!\(whereDate)?.getClientRects().length")
                try await photograph("deck-where-retained-alerts")
                try await page.press("key-alert")
                try await page.waitDOM("!\(reminders) && !!\(projects)")

                try await page.press("key-page-usage")
                try await page.waitDOM("!!\(usageRows) && !!\(usageChart)?.querySelector('[data-role=te-usage-retained]')")
                try await page.press("key-model-2")
                try await compared(1, "!!\(usageRows) && !\(usageChart) && !!\(usageDate)?.getClientRects().length")
                try await photograph("deck-model-comparison-usage-retained")
                return images
            }
        }
    }
}
