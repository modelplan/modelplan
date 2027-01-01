// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanTEShell
@testable import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// #4306: the native half of the one test over every surface's figures. The engine's half (the text command, the status
/// line, the Glance and the widget) is cli/internal/surfaces/surface_figures_test.go and the Deck's half is
/// surface-figures.test.mjs; all three hold their surfaces to the facts of desktop/tests/shared/surface-figures.json.
/// Here the rows and surfaces the Go test wrote from those readings go through the normal entry (real store, real
/// provider, real host), and what is compared is the text the widget, the Glance and the hover card draw and the menu-bar
/// item's title and tooltip. Headless: no window.
@MainActor final class SurfaceFiguresTests: XCTestCase {
    func testTheNativeSurfacesPrintTheFiguresOfEveryCase() async throws {
        let list = try Self.list()
        XCTAssertGreaterThan(list.cases.count, 0)
        for entry in list.cases {
            for language in [SettingsLanguage.english, .chinese] {
                for basis in [PercentageMode.remaining, .used] {
                    let shown = try await launch(entry, now: list.now, language: language, basis: basis)
                    let place = "\(entry.id), \(language == .english ? "en" : "zh"), \(basis == .used ? "used" : "left")"
                    try checkWidget(entry, shown, language, basis, place)
                    try checkGlance(entry, shown.surfaces.glance, list.now, language, basis, place)
                    try checkCard(entry, shown, list.now, language, place)
                    let menu = shown.app.composition.menuPresentation
                    checkMenu(entry, title: menu.title, tooltip: menu.detail, language, basis, place)
                    shown.app.composition.dock.close()
                    await shown.app.composition.stop()
                }
            }
        }
    }

    // MARK: - Surfaces

    private func checkWidget(_ entry: Case, _ shown: Shown, _ language: SettingsLanguage, _ basis: PercentageMode,
                             _ place: String) throws {
        let chinese = language == .chinese
        let words = try XCTUnwrap(shown.app.composition.dock.dockView.teTileWordsForChecks(Self.ref(entry)), "widget: \(place)")
        let figures = Self.percentages(words)
        if entry.money != nil {
            XCTAssertTrue(words.contains(try XCTUnwrap(entry.moneyShort)), "widget: \(place): \(words)")
            XCTAssertEqual(figures, [], "widget: \(place)")
            return
        }
        switch entry.state {
        case "used_up", "overage":
            // The tile counts down to the reset instead of writing the quota.
            XCTAssertTrue(words.contains(chinese ? "72时" : "72h"), "widget: \(place): \(words)")
            XCTAssertEqual(figures, [], "widget: \(place)")
        case "reset_passed":
            XCTAssertEqual(figures, [], "widget: \(place): \(words)")
            XCTAssertTrue(words.contains("—"), "widget: \(place): \(words)")
        default:
            XCTAssertEqual(figures, [try XCTUnwrap(entry.figure(basis))], "widget: \(place): \(words)")
            XCTAssertEqual(words.contains(chinese ? "旧" : "old"), entry.state == "old", "widget: \(place): \(words)")
        }
    }

    private func checkGlance(_ entry: Case, _ surface: WireSurface, _ now: Date, _ language: SettingsLanguage,
                             _ basis: PercentageMode, _ place: String) throws {
        let chinese = language == .chinese
        var face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true, zaiMarkEnabled: true,
                                panelWord: TEGlanceNativeContent.panelWord(chinese: chinese))
        face.countsUsed = basis == .used
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        face.calendar = calendar
        let lines = try draw(face)
        // A figure and its unit are two strings, one after the other.
        let figures = lines.indices.dropLast().filter { lines[$0].allSatisfy(\.isNumber) && lines[$0 + 1] == "%" }
            .map { lines[$0] + "%" }
        let all = lines.joined(separator: "\n")
        if let money = entry.money {
            XCTAssertTrue(lines.contains(money), "Glance: \(place): \(all)")
            XCTAssertEqual(figures, [], "Glance: \(place)")
            return
        }
        if entry.state == "reset_passed" {
            XCTAssertEqual(figures, [], "Glance: \(place): \(all)")
            XCTAssertTrue(lines.contains("—"), "Glance: \(place): \(all)")
        } else if entry.state == "used_up" {
            // Both modes say the window is exhausted.
            XCTAssertEqual(entry.figure(basis), basis == .used ? "100%" : "0%", "Glance: \(place)")
            XCTAssertEqual(figures, [], "Glance: \(place): \(all)")
            XCTAssertTrue(lines.contains(chinese ? "用完" : "Used"), "Glance: \(place): \(all)")
        } else {
            XCTAssertEqual(figures, [try XCTUnwrap(entry.figure(basis))], "Glance: \(place): \(all)")
        }
        XCTAssertEqual(all.contains(chinese ? "超额" : "Overage"), entry.state == "overage", "Glance: \(place): \(all)")
        if entry.state == "old" { XCTAssertTrue(all.contains("08:40"), "Glance: \(place): \(all)") }
    }

    /// The card writes what is left under either counting, and its legend says so.
    private func checkCard(_ entry: Case, _ shown: Shown, _ now: Date, _ language: SettingsLanguage, _ place: String) throws {
        let chinese = language == .chinese
        let content = try shown.app.composition.dock.cardContent(for: Self.ref(entry), at: now)
        // A reading whose window has passed may have no card at all; it then prints no figure.
        if content == nil, entry.state == "reset_passed" { return }
        let view = DockCardView(frame: .zero)
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        try view.apply(try XCTUnwrap(content, "card: \(place)"), style: style)
        let fields = view.subviews.flatMap { [$0] + $0.subviews }.compactMap { $0 as? NSTextField }
            .filter { !$0.isHidden && !$0.stringValue.isEmpty }
        func field(_ id: String) -> String? {
            fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id }?.stringValue
        }
        let all = view.paintedLinesForChecks
        // Every percentage of the quota: the time left of the window is not one.
        let quota = Self.percentages(fields.filter { $0.accessibilityIdentifier() != "dock.card.text.legend.time" }
            .map(\.stringValue))
        let sentence = field("te.conclusion") ?? ""
        if let money = entry.money {
            let printed = String(sentence.prefix { $0 != " " })
            held(entry, "hover-card", chinese ? "zh" : "en", money, printed, "card: \(place): \(all)")
            XCTAssertEqual(quota, [], "card: \(place)")
            return
        }
        if entry.state == "reset_passed" {
            XCTAssertEqual(quota, [], "card: \(place): \(all)")
            return
        }
        let left = (entry.left ?? "") + "%"
        XCTAssertTrue(quota.allSatisfy { $0 == left }, "card: \(place): \(all)")
        if entry.state == "overage" {
            XCTAssertNil(field("legend.quota"), "card: \(place): \(all)")
            XCTAssertTrue(sentence.contains(chinese ? "超额按量" : "Overage"), "card: \(place): \(all)")
        } else {
            XCTAssertEqual(field("legend.quota"), chinese ? "额度剩 \(left)" : "quota left \(left)", "card: \(place): \(all)")
        }
        if entry.state == "used_up" {
            XCTAssertTrue(sentence.contains(chinese ? "用完" : "used up"), "card: \(place): \(all)")
        }
        if entry.state == "old" { XCTAssertTrue(sentence.contains(left), "card: \(place): \(all)") }
        if entry.missing != nil {
            let missing = try XCTUnwrap(content?.rows.first { $0.id == "quota:session:18000:main:main" })
            XCTAssertNil(missing.remainingFraction)
            XCTAssertNil(missing.timeLeftFraction)
            XCTAssertEqual(missing.value, "--")
            XCTAssertEqual(field("row." + missing.id + ".value"), "--", "card: \(place): \(all)")
            XCTAssertTrue(fields.contains { $0.stringValue == "--" }, "card: \(place): \(all)")
        }
    }

    private func checkMenu(_ entry: Case, title: String, tooltip: String, _ language: SettingsLanguage,
                           _ basis: PercentageMode, _ place: String) {
        let number = Self.percentages([title]), lines = Self.percentages([tooltip])
        guard entry.money == nil, entry.state != "reset_passed" else {
            XCTAssertEqual(number, [], "menu-bar title: \(place): \(title)")
            XCTAssertEqual(lines, [], "tooltip: \(place): \(tooltip)")
            return
        }
        let want = [entry.figure(basis) ?? ""]
        XCTAssertEqual(number, want, "menu-bar title: \(place): \(title)")
        XCTAssertEqual(lines, want, "tooltip: \(place): \(tooltip)")
        if entry.state == "old" {
            XCTAssertTrue(tooltip.contains(language == .chinese ? entry.reason.zh : entry.reason.en),
                          "tooltip: \(place): \(tooltip)")
        }
    }

    /// Compares one printed string with the case, honouring a marked difference of this surface. It is strict, as in the
    /// other two tests: the surface must print exactly what the mark says, and once it is right the mark must be deleted.
    private func held(_ entry: Case, _ surface: String, _ language: String, _ want: String, _ printed: String, _ place: String) {
        guard let mark = entry.marks.first(where: { $0.surface == surface && $0.money[language] != nil }) else {
            return XCTAssertEqual(printed, want, place)
        }
        XCTAssertNotEqual(printed, want, "\(mark.issue) is repaired, delete its differs entry. \(place)")
        XCTAssertEqual(printed, mark.money[language], "marked by \(mark.issue). \(place)")
    }

    // MARK: - Reading the list

    private struct Case {
        let id: String, state: String, left: String?, used: String?, money: String?, moneyShort: String?, missing: String?
        let marks: [(surface: String, issue: String, money: [String: String])]
        /// The engine's reason words of the row.
        let reason: (en: String, zh: String)
        var projection: [String: Any]
        var surfaces: [String: Any]

        func figure(_ basis: PercentageMode) -> String? { (basis == .used ? used : left).map { $0 + "%" } }
    }

    private static func object(_ path: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(path).standardizedFileURL
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any], path)
    }

    private static func list() throws -> (now: Date, cases: [Case]) {
        let input = try object("../../../../tests/shared/surface-figures.json")
        let written = try object("../../../../tests/shared/surface-figures.generated.json")
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: try XCTUnwrap(input["now"] as? String)))
        let entries = try XCTUnwrap(input["cases"] as? [[String: Any]])
        let drawn = try XCTUnwrap(written["cases"] as? [[String: Any]])
        XCTAssertEqual(drawn.compactMap { $0["id"] as? String }, entries.compactMap { $0["id"] as? String },
                       "run go test ./internal/surfaces -run TestEverySurface -update-surface-figures in cli/")
        let cases = try zip(entries, drawn).map { entry, made -> Case in
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let marks = (entry["differs"] as? [[String: Any]] ?? []).map { mark in
                (surface: mark["surface"] as? String ?? "", issue: mark["issue"] as? String ?? "",
                 money: mark["money"] as? [String: String] ?? [:])
            }
            let projection = try XCTUnwrap(made["projection"] as? [String: Any])
            let row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            let text = try XCTUnwrap((row["reason"] as? [String: Any])?["text"] as? [String: String])
            return Case(id: try XCTUnwrap(entry["id"] as? String), state: try XCTUnwrap(expect["state"] as? String),
                        left: expect["left"] as? String, used: expect["used"] as? String,
                        money: expect["money"] as? String, moneyShort: expect["moneyShort"] as? String,
                        missing: expect["missing"] as? String, marks: marks,
                        reason: (try XCTUnwrap(text["en"]), try XCTUnwrap(text["zh"])), projection: projection,
                        surfaces: try XCTUnwrap(made["surfaces"] as? [String: Any]))
        }
        return (now, cases)
    }

    /// The subscription reference of the case's one account.
    private static func ref(_ entry: Case) -> String {
        let row = (entry.projection["rows"] as? [[String: Any]])?.first
        return (row?["accounts"] as? [[String: Any]])?.first?["subscriptionRef"] as? String ?? ""
    }

    // MARK: - The app

    private struct Shown {
        let app: EngineDockMenuApplication
        let surfaces: WireSurfaces
    }

    /// The normal entry, with the engine's rows and surfaces of the case and the clock at its instant.
    private static func snapshot(_ entry: Case) throws -> WireRowsSnapshot { try snapshot(entry.projection, entry.id) }

    private static func snapshot(_ engine: [String: Any], _ id: String) throws -> WireRowsSnapshot {
        var root = try Self.object("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        var projection = engine
        projection["resetEvents"] = [Any](); projection["forecasts"] = [Any]()
        root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(rows.projection.invalidRowCount, 0, id)
        return rows
    }

    private func launch(_ entry: Case, now: Date, language: SettingsLanguage, basis: PercentageMode,
                        theme: SettingsTheme? = nil, autoHide: Bool? = nil,
                        edition: ProductionEdition = .current) async throws -> Shown {
        let rows = try Self.snapshot(entry)
        let surfaces = try WireDecoder.decode(WireSurfaces.self, from: JSONSerialization.data(withJSONObject:
            try XCTUnwrap(entry.surfaces[basis == .used ? "used" : "remaining"])))

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("surface-figures-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: folder, preferredLanguages: ["en"],
                                                             edition: edition)
        _ = try await settings.update { preferences in
            preferences.showDock = true; preferences.language = language; preferences.size = .medium
            if let theme { preferences.te.appearance = theme }
            if let autoHide { preferences.autoHide = autoHide }
            preferences.percentageMode = basis; preferences.menuDisplay = .tightest
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: folder.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: false,
            dockEnvironment: normalEntryTestEnvironment, edition: edition, deadlineNow: { now },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: surfaces) }, activateSettings: {})
        app.composition.dock.teStatedRowsForChecks = nil
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let expected = surfaces.widget.rows.map { language == .english ? $0.spoken.en : $0.spoken.zh }
        for _ in 0..<500 where app.composition.dock.dockView.teTilesForChecks.map(\.spoken) != expected {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(app.composition.dock.dockView.teTilesForChecks.map(\.spoken), expected, entry.id)
        return Shown(app: app, surfaces: surfaces)
    }

    // MARK: - Synthetic wallet readings for the hosted design capture

    static func walletSnapshots() throws -> (now: Date, states: [(area: String, rows: WireRowsSnapshot)]) {
        let list = try list()
        let states = try list.cases.filter { $0.money != nil }.map { (area: $0.id, rows: try snapshot($0)) }
        return (list.now, states)
    }

    /// #4370: the USD wallet two days after its last read. The credits are still in the account and the verdict has no
    /// balance, once with no failed read and once after a rejected key.
    static func expiredWalletSnapshots() throws -> [(area: String, rows: WireRowsSnapshot)] {
        let wallet = try XCTUnwrap(list().cases.first { $0.id == "wallet-usd" })
        let read = "2026-12-21T10:39:00Z"
        return try [("wallet-expired", false), ("wallet-expired-signin", true)].map { area, signIn in
            var projection = wallet.projection
            var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            var credits = try XCTUnwrap(account["credits"] as? [String: Any])
            credits["observedAt"] = read
            account["credits"] = credits
            account["observedAt"] = read
            account["freshUntil"] = "2026-12-21T11:39:00Z"
            account["valueState"] = "retained"
            account.removeValue(forKey: "nextChangeAt")
            var notice: [String: Any] = signIn
                ? ["priority": 2, "heading": ["en": "Quota availability is unknown", "zh": "暂不清楚哪些订阅可用"]]
                : ["priority": 3, "heading": ["en": "Readings are out of date", "zh": "读数已过期"]]
            if !signIn {
                notice["showWithAvailable"] = true
                notice["detail"] = ["en": "Updates after the next successful read.", "zh": "下次成功读取后更新"]
            }
            let verdict: [String: Any] = ["state": signIn ? "failed" : "none", "available": false, "payAsYouGo": false,
                "readingUsable": false, "order": "010000000000000000.00", "cells": [[String: String](), [:]],
                "windows": [Any](), "availabilityNotice": notice]
            account["quotaDisplay"] = [verdict]
            if signIn {
                let reason: [String: Any] = ["code": "http_401", "class": "user_must_act",
                                             "text": ["en": "Key rejected", "zh": "密钥被拒绝"]]
                let step = ["en": "Check the DeepSeek API key", "zh": "请检查 DeepSeek 的 API 密钥"]
                row["state"] = "failed"
                row["reason"] = reason
                row["nextStep"] = ["action": "open_settings_consent", "text": step,
                                   "availableAt": NSNull(), "disabledReason": NSNull()]
                account["lastFailure"] = reason.merging(["at": "2026-12-23T10:39:00Z", "nextStep": step,
                                                         "action": "open_settings_consent"]) { _, new in new }
            }
            row["accounts"] = [account]
            projection["rows"] = [row]
            return (area, try snapshot(projection, area))
        }
    }

    func drawWalletCards(theme: SettingsTheme, language: SettingsLanguage,
                         save: @MainActor (String, NSView) throws -> Void) async throws {
        let list = try Self.list()
        for entry in list.cases where entry.money != nil {
            let shown = try await launch(entry, now: list.now, language: language, basis: .remaining, theme: theme)
            let host = shown.app.composition.dock
            do {
                try presentSyntheticHostCard(host, id: Self.ref(entry))
                let text = try XCTUnwrap(dockCardText("te.conclusion", in: host.card))
                XCTAssertEqual(String(text.prefix { $0 != " " }), entry.money, entry.id)
                try save(entry.id, host.card)
            } catch {
                host.close()
                await shown.app.composition.stop()
                throw error
            }
            host.close()
            await shown.app.composition.stop()
        }
    }

    /// The starting balances the CNY wallet of ¥1234.50 is measured against: 62% of the first is left, and 21% of the
    /// second, which is under a quarter.
    nonisolated static let startingBalance = 2000.0, lowStartingBalance = 6000.0

    /// The CNY wallet measured against a starting balance. The starting balance is the only thing this adds to the reading.
    private static func baselineWallet(_ baseline: Double) throws -> (now: Date, entry: Case) {
        let list = try list()
        var entry = try XCTUnwrap(list.cases.first { $0.id == "wallet-cny" })
        var row = try XCTUnwrap((entry.projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        var credits = try XCTUnwrap(account["credits"] as? [String: Any])
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(credits["balance"] as? Double), 1000)
        credits["baseline"] = baseline
        credits["baselineSince"] = "2026-12-01T02:00:00Z"
        account["credits"] = credits
        row["accounts"] = [account]
        entry.projection["rows"] = [row]
        // The host needs the engine's measured menu as well as the corresponding account facts.
        let card = try teHoverCard("wallet-cny-\(Int(baseline))")
        let menu = try XCTUnwrap(card.walletMenu)
        let alternative = try JSONSerialization.jsonObject(with: JSONEncoder().encode(menu))
        for basis in ["remaining", "used"] {
            var surfaces = try XCTUnwrap(entry.surfaces[basis] as? [String: Any])
            var widget = try XCTUnwrap(surfaces["widget"] as? [String: Any])
            var tiles = try XCTUnwrap(widget["rows"] as? [[String: Any]])
            var answer = try XCTUnwrap(tiles.first?["card"] as? [String: Any])
            answer["walletMenu"] = alternative
            tiles[0]["card"] = answer
            widget["rows"] = tiles
            surfaces["widget"] = widget
            entry.surfaces[basis] = surfaces
        }
        return (list.now, entry)
    }

    /// #4370: the hover card of that wallet, both figures 1,000 or more. The row the card is built from carries the
    /// product's starting-balance sentence; the TE card of an API account draws no such line, whole or cut.
    func drawBaselineWalletCard(theme: SettingsTheme, language: SettingsLanguage, baseline: Double = SurfaceFiguresTests.startingBalance,
                                name area: String = "wallet-cny-baseline",
                                save: @MainActor (String, NSView) throws -> Void) async throws {
        let (now, entry) = try Self.baselineWallet(baseline)
        let sentence = try await creditsDetail(entry, now: now, language: language)
        // The yen sign and no thousands separator, from the formatter the card's own figures come from.
        XCTAssertTrue(sentence.contains(String(format: "¥%.2f", baseline)), sentence)

        let shown = try await launch(entry, now: now, language: language, basis: .remaining, theme: theme)
        let host = shown.app.composition.dock
        do {
            try presentSyntheticHostCard(host, id: Self.ref(entry))
            let conclusion = try XCTUnwrap(dockCardText("te.conclusion", in: host.card))
            XCTAssertEqual(String(conclusion.prefix { $0 != " " }), entry.money)
            let painted = host.card.paintedLinesForChecks
            let name = String(sentence.prefix { $0 != "¥" }).trimmingCharacters(in: .whitespaces)
            XCTAssertFalse(name.isEmpty, sentence)
            for part in [name, String(Int(baseline)), "\(Int(baseline) / 1000),000", "%"] {
                XCTAssertFalse(painted.contains(part), "\(part): \(painted)")
            }
            try save(area, host.card)
        } catch {
            host.close()
            await shown.app.composition.stop()
            throw error
        }
        host.close()
        await shown.app.composition.stop()
    }

    /// #4370: the widget's tile of that wallet (widget.json tile-prepaid): the short balance and its word under it, and
    /// no percentage. The TE tile draws no ring, so a low wallet's tile says the same.
    func drawBaselineWalletTile(theme: SettingsTheme, language: SettingsLanguage, baseline: Double,
                                save: @MainActor (NSView) throws -> Void) async throws {
        try await withBaselineWallet(theme: theme, language: language, baseline: baseline, autoHide: false) { entry, shown in
            let view = shown.app.composition.dock.dockView
            let words = try XCTUnwrap(view.teTileWordsForChecks(Self.ref(entry)))
            XCTAssertTrue(words.contains(try XCTUnwrap(entry.moneyShort)), "\(words)")
            XCTAssertTrue(words.contains(language == .chinese ? "余额" : "Balance"), "\(words)")
            XCTAssertEqual(Self.percentages(words), [], "\(words)")
            try save(view)
        }
    }

    /// #4370: the tucked strip of the low wallet. It has no mark and no quota colour.
    func drawBaselineWalletStrip(theme: SettingsTheme, language: SettingsLanguage,
                                 save: @MainActor (NSView) throws -> Void) async throws {
        try await withBaselineWallet(theme: theme, language: language, baseline: Self.lowStartingBalance,
                                     autoHide: true) { _, shown in
            let dock = shown.app.composition.dock
            dock.refreshPresence()
            XCTAssertEqual(dock.edgePresentation?.state, .sliver)
            let size = try XCTUnwrap(dock.edgePresentation?.placement).sliverFrame.size
            let strip = try dock.prepareSliver(size: size)
            XCTAssertEqual(strip.teStrip?.marks, [])
            XCTAssertEqual(strip.teStrip?.unread, 0)
            try save(strip)
        }
    }

    private static func measuredWalletTooltip(language: SettingsLanguage, basis: PercentageMode) -> String {
        if basis == .used {
            return language == .chinese ? "DeepSeek API · ¥1234.50 · 已用起始余额 ¥2000.00 的 38%"
                                        : "DeepSeek API · ¥1234.50 · 38% of the starting balance ¥2000.00 used"
        }
        return language == .chinese ? "DeepSeek API · ¥1234.50 · 剩余起始余额 ¥2000.00 的 62%"
                                    : "DeepSeek API · ¥1234.50 · 62% of the starting balance ¥2000.00 left"
    }

    func testWalletMenuAndVoiceOverWithAndWithoutStartingBalance() async throws {
        let list = try Self.list()
        let wallet = try XCTUnwrap(list.cases.first { $0.id == "wallet-cny" })
        let measured = try Self.baselineWallet(Self.startingBalance).entry
        for language in [SettingsLanguage.english, .chinese] {
            let reason = language == .english ? wallet.reason.en : wallet.reason.zh
            for (entry, basis, title, tooltip) in [
                (wallet, PercentageMode.remaining, "", "DeepSeek API · ¥1234.50 · " + reason),
                (measured, .remaining, "62%", Self.measuredWalletTooltip(language: language, basis: .remaining)),
                (measured, .used, "38%", Self.measuredWalletTooltip(language: language, basis: .used))
            ] {
                let shown = try await launch(entry, now: list.now, language: language, basis: basis, edition: .neutral)
                shown.app.installStatusItem()
                shown.app.renderMenu()
                let button = shown.app.statusButtonForTesting
                XCTAssertEqual(button?.title, title)
                XCTAssertEqual(button?.toolTip, tooltip)
                XCTAssertEqual(button?.accessibilityHelp(), tooltip)
                XCTAssertEqual(shown.app.composition.menuPresentation.detail, tooltip)
                shown.app.removeStatusItem()
                shown.app.composition.dock.close()
                await shown.app.composition.stop()
            }
        }
    }

    /// #4370: the community menu-bar item shows the measured percentage and explains its basis on hover.
    func withBaselineWalletStatusItem(language: SettingsLanguage, basis: PercentageMode,
                                      _ body: @MainActor (NSStatusBarButton) async throws -> Void) async throws {
        try await withBaselineWallet(theme: .day, language: language, baseline: Self.startingBalance,
                                     edition: .neutral, basis: basis) { _, shown in
            shown.app.installStatusItem()
            defer { shown.app.removeStatusItem() }
            shown.app.renderMenu()
            let button = try XCTUnwrap(shown.app.statusButtonForTesting)
            XCTAssertEqual(button.title, basis == .used ? "38%" : "62%")
            let tooltip = try XCTUnwrap(button.toolTip)
            XCTAssertEqual(tooltip, Self.measuredWalletTooltip(language: language, basis: basis))
            try await body(button)
        }
    }

    /// The normal entry with the wallet against this starting balance. The balance ring is on the widget's reading, red
    /// once a quarter or less is left, so each picture shows the state it is named for.
    private func withBaselineWallet(theme: SettingsTheme, language: SettingsLanguage, baseline: Double,
                                    autoHide: Bool? = nil, edition: ProductionEdition = .current,
                                    basis: PercentageMode = .remaining,
                                    _ body: @MainActor (Case, Shown) async throws -> Void) async throws {
        let (now, entry) = try Self.baselineWallet(baseline)
        let shown = try await launch(entry, now: now, language: language, basis: basis, theme: theme,
                                     autoHide: autoHide, edition: edition)
        let dock = shown.app.composition.dock
        do {
            let ring = dock.dockView.presentedReadingsForChecks[Self.ref(entry)]?.outer
            XCTAssertEqual(ring?.windowID, DockInstrumentProjection.apiBalanceWindowID)
            XCTAssertEqual(ring?.status, baseline == Self.lowStartingBalance ? DockQuotaStatus.critical : .normal)
            try await body(entry, shown)
        } catch {
            dock.close()
            await shown.app.composition.stop()
            throw error
        }
        dock.close()
        await shown.app.composition.stop()
    }

    /// #4370: a starting balance changes nothing on the card: the same lines at the same size, the balance first.
    func testAWalletCardReadsTheSameWithAStartingBalance() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            var cards: [String: String] = [:]
            let keep: @MainActor (String, NSView) throws -> Void = { name, view in
                let card = try XCTUnwrap(view as? DockCardView)
                cards[name] = "\(card.bounds.size)\n\(card.paintedLinesForChecks)"
            }
            try await drawWalletCards(theme: .day, language: language, save: keep)
            try await drawBaselineWalletCard(theme: .day, language: language, save: keep)
            XCTAssertNotNil(cards["wallet-cny"])
            XCTAssertEqual(cards["wallet-cny-baseline"], cards["wallet-cny"])
        }
    }

    /// The detail of the money row the content provider makes of the case, on the default basis (the starting balance).
    private func creditsDetail(_ entry: Case, now: Date, language: SettingsLanguage) async throws -> String {
        let rows = try Self.snapshot(entry)
        let store = EngineStore(), provider = EngineDockContentProvider(source: EngineDockMenuProvider(store: store))
        provider.language = language == .english ? "en" : "zh-CN"
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 7, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        let content = provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: now)).content
        let input = try XCTUnwrap(content.snapshot.inputs.first, entry.id)
        let shown = try XCTUnwrap(content.snapshot.presentationRows[input.id], entry.id)
        return try XCTUnwrap(shown.additionalRows.first { $0.id == "credits" }?.detail, entry.id)
    }

    // MARK: - What is drawn

    private static func percentages(_ strings: [String]) -> [String] {
        strings.flatMap { string -> [String] in
            var found: [String] = [], rest = string[...]
            while let range = rest.range(of: "[0-9]+(\\.[0-9]+)?%", options: .regularExpression) {
                found.append(String(rest[range])); rest = rest[range.upperBound...]
            }
            return found
        }
    }

    private func draw(_ face: TEGlanceFace) throws -> [String] {
        let context = try XCTUnwrap(CGContext(data: nil, width: 736, height: 848, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: 848)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        return face.draw(plate: TECompactPlate(), scale: 2).map(\.text)
    }
}
