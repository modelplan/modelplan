// SPDX-License-Identifier: MIT
// #4218: a model key opens its comparison on Quota, Usage and Where without a turn of the knob.
// Beside it: the comparisons without figures, those of one subscription and the linked name under the keyboard.
import AppKit
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

private let comparisonHeading = "document.querySelector('.te-lower .te-compare-head')"
private let comparisonLink = "document.querySelector('.te-lower [data-lead=model-comparison]')"
/// The text of the three figures of a comparison, joined by a comma. Empty when it shows words instead.
private let comparisonFigures = "[...document.querySelectorAll('.te-lower [data-role=comparison-value]')].map(v => v.textContent).join()"

private func comparisonKey(_ index: Int) -> String { "document.querySelector('[data-act=model\(index)]:enabled')" }

/// The comparison of the model key with this index stands in the lower half of the page with this index.
private func comparisonStands(page: Int, key: Int, locale: String) -> String {
    let heading = comparisonHeading
    return """
        document.documentElement.lang === '\(locale == "en-US" ? "en" : "zh-CN")' &&
        !!document.querySelector('[data-act=page\(page)][aria-pressed=true]') &&
        \(comparisonKey(key))?.getAttribute('aria-pressed') === 'true' &&
        \(heading)?.querySelector('.te-compare-name')?.title === \(comparisonKey(key)).title
        """
}

extension G1SettingsJourneys {
    /// The same Deck with measured use for each subscription, counted this many days ago. Without
    /// figures Usage shows no record, and no date for kept readings.
    private func comparisonUse(daysAgo: Int) throws -> WireCockpitData {
        let clock = ISO8601DateFormatter().string(from: Date())
        var wire = try XCTUnwrap(JSONSerialization.jsonObject(
            with: edgeOutput(["models-five", clock])) as? [String: Any])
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
        return try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: wire))
    }

    /// The model keys hold a listed model without a score, an unpublished name and a model that no plan offers.
    private func comparisonsWithoutFigures(_ capture: HostedDesignCapture, suffix: String, locale: String,
                                           dark: Bool) async throws -> [[String: Any]] {
        try await edgeDeck(capture, area: "models-no-figures", suffix: suffix, locale: locale, dark: dark) { page in
            var images: [[String: Any]] = []
            try await page.waitDOM("!!\(comparisonKey(2))?.title && !!document.querySelector('.te-lower [data-role=quota-tape]')")

            // Without an entry in Models: a plain name with no tier, and three places that hold no figure.
            for (index, name) in [(1, "deck-model-comparison-unlisted"), (2, "deck-model-comparison-unlisted-left-off")] {
                try await page.press("key-model-\(index + 1)")
                try await page.waitDOM("""
                    \(comparisonStands(page: 0, key: index, locale: locale)) &&
                    !\(comparisonHeading).querySelector('[data-lead], .te-lead-mark, .te-badge') &&
                    \(comparisonFigures) === '—,—,—'
                    """)
                images.append(try await page.scaledImage(name, 2))
            }

            // With an entry: the chevron stays, and the words of Models stand where the figures would.
            let linked = "\(comparisonLink)?.querySelector('.te-lead-mark')?.getClientRects().length > 0"
            let score = "document.querySelector('.te-lower [data-role=te-no-score]')"
            try await page.press("key-model-1")
            try await page.waitDOM("""
                \(comparisonStands(page: 0, key: 0, locale: locale)) && \(linked) &&
                \(score)?.getClientRects().length > 0 && \(comparisonFigures) === ''
                """)
            images.append(try await page.scaledImage("deck-model-comparison-no-score", 2))

            let clock = ISO8601DateFormatter().string(from: Date())
            page.showData(try WireDecoder.decode(WireCockpitData.self,
                                                 from: self.edgeOutput(["models-former-score", clock])))
            try await page.waitDOM("""
                \(comparisonStands(page: 0, key: 0, locale: locale)) && \(linked) && !\(score) &&
                document.querySelector('.te-lower').textContent.includes('2026-05-06')
                """)
            images.append(try await page.scaledImage("deck-model-comparison-former-score", 2))
            return images
        }
    }

    /// One subscription is selected, first with today's readings and then with those counted yesterday.
    private func comparisonsOfOneSubscription(_ capture: HostedDesignCapture, suffix: String, locale: String,
                                              dark: Bool) async throws -> [[String: Any]] {
        try await edgeDeck(capture, area: "models-five", suffix: suffix, locale: locale, dark: dark) { page in
            var images: [[String: Any]] = []
            let sessions = "document.querySelector('[data-role=te-where-sessions] [role=row]')"
            let projects = "document.querySelector('[data-role=te-where-projects]')"
            let usageRows = "document.querySelector('[data-role=te-usage-rows] [role=row]')"
            let usageChart = "document.querySelector('[data-role=te-usage-chart]')"
            let usageDate = "document.querySelector('.te-usage-date [data-role=te-usage-retained]')"
            let whereDate = "document.querySelector('.te-where-labels [data-role=te-where-retained]')"

            /// The second key of this subscription opens its comparison, with its link and three figures.
            @MainActor func compare(_ index: Int, _ also: String, _ name: String) async throws {
                try await page.press("key-model-2")
                try await page.waitDOM("""
                    \(comparisonStands(page: index, key: 1, locale: locale)) &&
                    !!document.querySelector('[data-role=te-subscription][data-act="0"][aria-pressed=true]') &&
                    \(comparisonLink)?.querySelector('.te-lead-mark')?.getClientRects().length > 0 &&
                    document.querySelectorAll('.te-lower [data-role=comparison-value]').length === 3 && \(also)
                    """)
                images.append(try await page.scaledImage(name, 2))
            }

            try await page.waitDOM("!!\(comparisonKey(1))?.title && !!document.querySelector('.te-lower [data-role=quota-tape]')")
            page.showData(try self.comparisonUse(daysAgo: 0))
            try await page.press("key-sub-1")
            // One subscription has two of the models, so the third key goes dark.
            try await page.waitDOM("""
                !!document.querySelector('[data-role=te-subscription][data-act="0"][aria-pressed=true]') &&
                !!\(comparisonKey(1)) && !\(comparisonKey(2))
                """)
            try await compare(0, "true", "deck-model-comparison-one-quota")

            try await page.press("key-page-usage")
            try await page.waitDOM("!!\(usageRows)?.querySelector('[data-role=reading-number]') && !!\(usageChart)")
            try await compare(1, "!!\(usageRows) && !\(usageChart)", "deck-model-comparison-one-usage")

            try await page.press("key-page-where")
            try await page.waitDOM("!!\(sessions) && !!\(projects)")
            try await compare(2, "!!\(sessions) && !\(projects)", "deck-model-comparison-one-where")

            try await page.press("key-page-quota")
            page.showData(try self.comparisonUse(daysAgo: 1))
            try await page.press("key-page-where")
            try await page.waitDOM("!!\(sessions) && !!\(projects)?.querySelector('[data-role=te-where-retained]')")
            try await compare(2, "!!\(sessions) && !\(projects) && !!\(whereDate)?.getClientRects().length",
                              "deck-model-comparison-one-where-retained")

            try await page.press("key-page-usage")
            try await page.waitDOM("!!\(usageRows) && !!\(usageChart)?.querySelector('[data-role=te-usage-retained]')")
            try await compare(1, "!!\(usageRows) && !\(usageChart) && !!\(usageDate)?.getClientRects().length",
                              "deck-model-comparison-one-usage-retained")
            return images
        }
    }

    func testHostedDesignCapture4218ModelComparison() async throws {
        try await edgeCaptures("model-comparison") { capture, suffix, locale, dark in
            var pictures = try await edgeDeck(capture, area: "models-five", suffix: suffix, locale: locale, dark: dark) { page in
                let key = comparisonKey(1)
                let heading = comparisonHeading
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
                func photograph(_ name: String) async throws {
                    images.append(try await page.scaledImage(name, 2))
                }

                try await page.waitDOM("!!\(key)?.title && !!document.querySelector('.te-lower [data-role=quota-tape]')")
                try await page.press("key-model-2")
                try await compared(0)
                try await photograph("deck-model-comparison")

                page.showData(try self.comparisonUse(daysAgo: 0))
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

                // The linked name has no hull key. WebKit takes trusted key events on the glass: End goes to the
                // last thing the keyboard reaches, which is the linked name, and Enter follows it.
                @MainActor func send(_ characters: String, _ keyCode: UInt16) throws {
                    for type in [NSEvent.EventType.keyDown, .keyUp] {
                        let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: page.window.windowNumber,
                            context: nil, characters: characters, charactersIgnoringModifiers: characters,
                            isARepeat: false, keyCode: keyCode))
                        if type == .keyDown { page.web.keyDown(with: event) } else { page.web.keyUp(with: event) }
                    }
                }
                @MainActor func focusLink() async throws {
                    page.window.makeFirstResponder(page.web)
                    _ = try await page.web.callAsyncJavaScript(
                        "document.querySelector('[data-role=te-screen]').focus(); return true",
                        arguments: [:], in: nil, contentWorld: .page)
                    try send(String(UnicodeScalar(UInt16(NSEndFunctionKey))!), 119)
                    try await page.waitDOM("""
                        document.activeElement === \(comparisonLink) &&
                        getComputedStyle(document.activeElement).outlineStyle !== 'none'
                        """)
                }
                try await focusLink()
                try await photograph("deck-model-comparison-link-focus")
                try send("\r", 36)
                try await page.waitDOM("""
                    !!document.querySelector('[data-act=page3][aria-pressed=true]') &&
                    \(key)?.getAttribute('aria-pressed') === 'true' &&
                    !!document.querySelector('[data-role=te-screen] [data-back]')?.getClientRects().length
                    """)
                try await photograph("deck-model-comparison-models-back")

                // Readings counted yesterday stay on the 7-day pages, with the day they were counted on.
                let kept = try self.comparisonUse(daysAgo: 1)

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

                // A turn of the knob puts a note beside the name. The keyboard's mark leaves it free.
                let knob = try XCTUnwrap(page.mount.input.parts["knob"])
                try await g1Wait("knob ready") { page.mount.input.canUse(knob) && !page.deck.engineBusy }
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                try await page.waitDOM("""
                    !!document.querySelector('.te-lower .te-compare-head small')?.getClientRects().length &&
                    !!\(comparisonLink)
                    """)
                try await focusLink()
                try await photograph("deck-model-comparison-link-focus-note")
                return images
            }
            pictures += try await comparisonsWithoutFigures(capture, suffix: suffix, locale: locale, dark: dark)
            pictures += try await comparisonsOfOneSubscription(capture, suffix: suffix, locale: locale, dark: dark)
            return pictures
        }
    }
}
