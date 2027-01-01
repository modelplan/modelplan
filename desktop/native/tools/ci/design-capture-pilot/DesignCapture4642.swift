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
                ("sign-in", try WP15Rows.monthly(12.5, at: now, failure: "not_signed_in"), "12.5"),
                ("reset", try WP15Rows.monthly(12.5, at: now, mixed: true, reset: true), ""),
                ("large", try WP15Rows.monthly(19614.375, at: now), "19,614"),
                ("one", try WP15Rows.monthly(1, at: now), "1")
            ]
            var images: [[String: Any]] = []
            for (state, rows, amount) in scenes {
                try await self.monthlyWidget(rows, amount: amount, now: now, name: state + "-" + suffix,
                                             locale: locale, dark: dark, output: capture.output)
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
                    if state == "mixed" {
                        try await page.waitDOM("document.querySelector('.te-quota-home-row small')?.textContent.includes('Pro 200') === true")
                        try await page.waitDOM("document.querySelectorAll('.te-quota-home-row .te-home-quota-cell sup').length === 2")
                    }
                    let expiry = locale == "en-US" ? "out of date" : "过期"
                    if state == "expired" {
                        try await page.waitDOM("document.querySelector('.te-quota-conclusion')?.title.includes('\(expiry)') === true")
                    }
                    let all = try await page.image("deck-quota-overview-" + state)
                    try await page.press("key-sub-1")
                    try await page.waitDOM("!!document.querySelector('.te-home-window-row')")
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
                               locale: String, dark: Bool, output: URL) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = language
            p.te.appearance = dark ? .night : .day
            for _ in 0..<16 { p.onboarding.next() }
        }
        let ref = WP15Rows.Member.tight.ref
        let account = try XCTUnwrap(rows.projection.rows.first?.accounts.first)
        let failed = account.lastFailure?.code.rawValue == "not_signed_in"
        let kept = account.valueState == .retained
        let tile: WireSurfaceRow
        if account.windows.contains(where: { $0.remainingPercent != nil }) {
            tile = try engineTile(ref, .normal, vendor: "openai", label: ("5小时", "5h"),
                                  value: ("9", "9"), unit: ("%", "%"), lit: 1, spoken: ("9%", "9%"))
        } else {
            let label = kept ? ("旧", "old") : (
                try XCTUnwrap(WireCatalogue.sentence("widget.monthlyUsed", locale: "zh-CN")),
                try XCTUnwrap(WireCatalogue.sentence("widget.monthlyUsed", locale: "en")))
            tile = try engineTile(ref, kept ? .kept : .amount, vendor: "openai", label: label,
                                  value: (amount, amount), mark: failed ? .question : .none,
                                  needsUser: failed, spoken: (amount, amount))
        }
        let finished = try engineWidget([tile])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let host = app.composition.dock
        let harness = DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
        do {
            try await g1Wait("monthly widget") { host.dockView.teTilesForChecks.first?.spoken == tile.spoken.en }
            try presentSyntheticHostCard(host, id: ref)
            let content = try XCTUnwrap(host.cardContent(for: ref, at: now))
            let text = content.rows.map(\.value).joined()
            if amount.isEmpty { XCTAssertFalse(text.contains("12.5")) }
            else { XCTAssertTrue(text.contains(amount), name) }
            XCTAssertFalse(content.rows.contains { $0.id == "quota:monthly" })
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
