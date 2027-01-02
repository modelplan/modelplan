// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4642() async throws {
        try await edgeCaptures("4642-te-monthly-credits") { capture, suffix, locale, dark in
            let now = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
            let scenes: [(String, WireRowsSnapshot, String)] = [
                ("only", try WP15Rows.monthly(12.5, at: now), "12.5"),
                ("mixed", try WP15Rows.monthly(12.5, at: now, mixed: true), "12.5"),
                ("old", try WP15Rows.monthly(12.5, at: now, old: true), "12.5"),
                ("expired", try WP15Rows.monthly(12.5, at: now, expired: true), "12.5"),
                ("network", try WP15Rows.monthly(12.5, at: now, failure: "network"), "12.5"),
                ("sign-in", try WP15Rows.monthly(12.5, at: now, failure: "login_expired"), "12.5"),
                ("reset", try WP15Rows.monthly(12.5, at: now, mixed: true, reset: true), ""),
                ("large", try WP15Rows.monthly(19614.375, at: now), "19,614"),
                ("one", try WP15Rows.monthly(1, at: now), "1")
            ]
            var images: [[String: Any]] = []
            for (state, rows, amount) in scenes {
                let name = state + "-" + suffix
                try await self.monthlyWidget(rows, amount: amount, now: now, name: name,
                                             locale: locale, dark: dark, output: capture.output)
                // The mixed Glance has two subscriptions. The mixed widget and Deck keep their single account.
                if ["only", "mixed", "old", "large", "one"].contains(state) {
                    let png = try TEGlanceFaceTests.capturePNG("monthly-credits-" + state, chinese: locale == "zh-CN",
                                                               dark: dark, countsUsed: false)
                    try png.write(to: capture.output.appendingPathComponent("glance-" + name + ".png"))
                }
                if ["only", "large", "one"].contains(state) {
                    for (size, word) in [(SettingsSize.small, "small"), (.large, "large")] {
                        try await self.monthlyWidget(rows, amount: amount, now: now, name: state + "-" + word + "-" + suffix,
                                                     locale: locale, dark: dark, output: capture.output, size: size)
                    }
                }
                // The shared Deck harness accepts a supplied snapshot through its unread route.
                images += try await self.edgeDeck(capture, area: "unread-" + state, suffix: suffix,
                                                  locale: locale, dark: dark, given: rows) { page in
                    let source = try XCTUnwrap(rows.projection.rows.first?.accounts.first)
                    let delivered = try XCTUnwrap(page.rows.projection.rows.first?.accounts.first)
                    XCTAssertEqual(delivered.valueState, source.valueState, state)
                    XCTAssertEqual(delivered.windows.map(\.id), source.windows.map(\.id), state)
                    XCTAssertEqual(delivered.windows.map(\.usedCredits), source.windows.map(\.usedCredits), state)
                    try await page.waitDOM("!!document.querySelector('.te-quota-home-row')")
                    let shown = "document.querySelector('.te-monthly-credits')"
                    try await page.waitDOM(amount.isEmpty ? "!\(shown)" : "\(shown)?.textContent.includes('\(amount)') === true")
                    if !amount.isEmpty {
                        try await page.waitDOM("""
                            (() => {
                              const text = document.querySelector('.te-monthly-credits');
                              const row = text.closest('.te-quota-home-row').getBoundingClientRect();
                              const box = text.getBoundingClientRect();
                              const range = document.createRange();
                              range.selectNodeContents(text);
                              const ink = range.getBoundingClientRect();
                              return ink.width <= box.width && box.top > row.top && box.bottom <= row.bottom;
                            })()
                            """)
                    }
                    if state == "mixed" {
                        try await page.waitDOM("document.querySelectorAll('.te-quota-home-row').length === 2")
                        try await page.waitDOM("document.querySelector('.te-quota-home-row small')?.textContent.includes('Pro 200') === true")
                        try await page.waitDOM("document.querySelector('.te-quota-home-row').querySelectorAll('.te-home-quota-cell sup').length === 2")
                        try await page.waitDOM("""
                            (() => {
                              const text = document.querySelector('.te-monthly-credits');
                              const cell = text.parentElement;
                              const box = text.getBoundingClientRect();
                              const number = cell.querySelector('[data-role=reading-number]').getBoundingClientRect();
                              const bar = cell.querySelector('.te-bar').getBoundingClientRect();
                              const reset = cell.querySelector('.te-value small').getBoundingClientRect();
                              const next = document.querySelectorAll('.te-quota-home-row')[1].getBoundingClientRect();
                              return number.right <= box.left && box.bottom <= bar.top && bar.bottom <= reset.top && reset.bottom <= next.top;
                            })()
                            """)
                    }
                    if state == "old" || state == "only" {
                        try await page.waitDOM("!!document.querySelector('.te-tape-track') && !document.querySelector('.te-tape-retained, .te-tape-track rect')")
                    }
                    let expiry = locale == "en-US" ? "out of date" : "过期"
                    if state == "expired" {
                        try await page.waitDOM("document.querySelector('.te-quota-conclusion')?.title.includes('\(expiry)') === true")
                    }
                    let all = try await page.image("deck-quota-overview-" + state)
                    try await page.press("key-sub-1")
                    try await page.waitDOM("!!document.querySelector('.te-home-window-row')")
                    if state == "old" || state == "only" {
                        try await page.waitDOM("!!document.querySelector('.te-tape-track') && !document.querySelector('.te-tape-retained, .te-tape-track rect')")
                    }
                    if state == "expired" {
                        try await page.waitDOM("document.querySelector('.te-quota-conclusion')?.title.includes('\(expiry)') === true")
                    }
                    if state == "mixed" {
                        try await page.waitDOM("!!document.querySelector('.te-home-reserve')")
                    }
                    let notes = "document.querySelector('[data-role=quota-home-window-scroll]')?.textContent"
                    let expected = amount.isEmpty ? "12.5" : amount
                    let present = amount.isEmpty ? "false" : "true"
                    try await page.waitDOM("\(notes).includes('\(expected)') === \(present)")
                    return [all, try await page.image("deck-quota-single-" + state)]
                }
            }
            return images
        }
    }

    private func monthlyWidget(_ rows: WireRowsSnapshot, amount: String, now: Date, name: String,
                               locale: String, dark: Bool, output: URL, size: SettingsSize = .medium) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language
            p.te.appearance = dark ? .night : .day
            for _ in 0..<16 { p.onboarding.next() }
        }
        let ref = WP15Rows.Member.tight.ref
        let account = try XCTUnwrap(rows.projection.rows.first?.accounts.first)
        let failed = account.lastFailure?.class == .userMustAct
        let kept = account.valueState == .retained
        let tile: WireSurfaceRow
        if account.windows.contains(where: { $0.remainingPercent != nil }) {
            tile = try engineTile(ref, .normal, vendor: "openai", label: ("5小时", "5h"),
                                  value: ("9", "9"), unit: ("%", "%"), lit: 1, spoken: ("9%", "9%"))
        } else {
            let detail = (
                try XCTUnwrap(WireCatalogue.sentence("widget.monthlyUsed", locale: "zh-CN")),
                try XCTUnwrap(WireCatalogue.sentence("widget.monthlyUsed", locale: "en")))
            tile = try engineTile(ref, kept ? .kept : .amount, vendor: "openai", label: kept ? ("旧", "old") : detail,
                                  value: (amount, amount), under: detail, mark: failed ? .question : .none,
                                  needsUser: failed, spoken: (amount, amount))
        }
        // The card is the engine's; a mixed account has the figures of the shared current card.
        let mixed = account.windows.contains { $0.remainingPercent != nil }
        let failure = account.lastFailure.map { $0.code.rawValue }
        let card = try mixed ? teHoverCard("current") : WP15Rows.monthlyCard(old: kept && failure == nil, failure: failure)
        var answer = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(tile)) as? [String: Any])
        answer["rowId"] = try XCTUnwrap(rows.projection.rows.first?.id)
        answer["card"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(card))
        let row = try JSONDecoder().decode(WireSurfaceRow.self, from: JSONSerialization.data(withJSONObject: answer))
        let finished = try engineWidget([row])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let host = app.composition.dock
        let harness = DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
        do {
            try await g1Wait("monthly widget") { host.dockView.teTilesForChecks.first?.spoken == tile.spoken.en }
            if tile.tile == .amount {
                let words = try XCTUnwrap(host.dockView.teTileWordsForChecks(ref))
                XCTAssertTrue(words.contains(amount), name)
                XCTAssertTrue(words.contains(locale == "en-US" ? tile.detail.en : tile.detail.zh), name)
            }
            if size != .medium {
                try DesignCapture3051.writePNG(harness.draw(host.dockView),
                                               to: output.appendingPathComponent("widget-" + name + ".png"))
                host.close(); await app.composition.stop()
                return
            }
            try presentSyntheticHostCard(host, id: ref)
            let content = try XCTUnwrap(host.cardContent(for: ref, at: now))
            let text = content.rows.map(\.value).joined()
            if amount.isEmpty { XCTAssertFalse(text.contains("12.5")) }
            else { XCTAssertTrue(text.contains(amount), name) }
            XCTAssertFalse(content.rows.contains { $0.id == "quota:monthly" })
            if failed {
                let view = host.card
                XCTAssertEqual(view.teLinesForChecks("sign").map(\.text), ["?"], name)
                let cause = locale == "en-US" ? card.cause.en : card.cause.zh
                let title = view.teLinesForChecks("te.conclusion").map(\.text).joined()
                XCTAssertFalse(cause.isEmpty, name)
                XCTAssertTrue(title.hasPrefix(cause), name)
                let value = view.teLinesForChecks("row.monthly-credits.value").map(\.text).joined()
                XCTAssertTrue(value.contains(amount), name)
                let headline = try XCTUnwrap(view.subviews.first {
                    $0.accessibilityIdentifier() == "dock.card.text.te.conclusion"
                })
                let credits = try XCTUnwrap(view.rowFrameForChecks("monthly-credits"))
                XCTAssertLessThan(headline.frame.maxY, credits.minY, name)
            }
            try DesignCapture3051.writePNG(DesignCapture3051.cardImage(host.card),
                                           to: output.appendingPathComponent("card-" + name + ".png"))
            try DesignCapture3051.writePNG(harness.draw(host.dockView),
                                           to: output.appendingPathComponent("widget-" + name + ".png"))
        } catch {
            host.close(); await app.composition.stop()
            throw error
        }
        host.close(); await app.composition.stop()
    }
}
