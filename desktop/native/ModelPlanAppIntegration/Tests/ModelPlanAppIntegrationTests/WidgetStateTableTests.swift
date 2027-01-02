// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Issue #3020: the native widget, its hover card and the auto-hide strip, put into states of
/// desktop/tests/shared/states/widget.json through the normal entry (real store, real provider, real host). The words
/// are read from the table. A table may go ahead of the code: a row whose code_differs ends in "[differs: native]" must
/// then fail in one of its comparisons, and a test that meets such a row in full is red until the tag is deleted. The
/// table is the only place that says so (#3357). A new row without a scene here says "no scene yet" in code_differs.
/// The Glance's table, glance.json, is not judged here: TEGlanceFaceTests draws the native face over the scenes its rows
/// name (desktop/tests/shared/glance-scenes.json). The strip focus and pointer tests need a native panel.
/// Reference: Pulse (qunqin24/Pulse) for the ring, the hover card and the auto-hide strip.
@MainActor final class WidgetStateTableTests: XCTestCase {
    /// The engine scene clock, expressed in the test machine’s local time.
    private let now: Date = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 10, minute: 30))!
    }()
    private let languages: [SettingsLanguage] = [.english, .chinese]
    /// The widget strings read last, shown when a check fails.
    private var lastPainted: [String] = []
    /// The rows tagged for the native side that this test checked, each with whether a comparison has failed.
    private var unmet: [String: Bool] = [:]

    // MARK: - Rows covered and rows left out

    private static let covered: Set<String> = [
        "tile-current-s-m", "tile-current-l", "tile-counted-used", "tile-run-out", "tile-used-up", "tile-used-up-unknown", "tile-old",
        "tile-failed-must-act-no-reading", "tile-failed-must-act-kept-reading", "tile-failed-nothing-to-show",
        "tile-no-consent", "tile-overage", "tile-prepaid", "tile-prepaid-old", "tile-monthly-only", "widget-one", "widget-many",
        "widget-overflow", "widget-twins", "widget-none", "widget-reading", "card-current", "card-all-windows",
        "widget-all-hidden", "card-reserve", "card-run-out", "card-used-up", "card-used-up-unknown", "card-old",
        "card-failed-no-action-kept", "card-failed-must-act-kept", "card-failed-must-act-no-reading", "card-overage",
        "card-monthly-only", "card-prepaid", "card-spend-no-balance", "card-suppressed", "strip-keyboard-focus", "strip-run-out",
        "strip-used-up", "strip-failed", "strip-old", "strip-unread", "strip-label", "a11y-cell", "a11y-cell-states",
        "card-reset-within-a-day", "card-cannot-tell", "card-model-used-up", "card-speed",
        "card-monthly-amount-old",
    ]

    private static let leftOut: [String: String] = [
        "tile-peak": "pixels only; the table gives no words",
        "tile-announced-reset": "the row asks for no words",
        "tile-refill": "motion only",
        "tile-running": "lamp only",
        "tile-orange-line": "pixels only, with the Deck open",
        "key-unread": "lamp colour only",
        "key-held-preview": "the time varies with the local clock; testD678TapePreviewChangesTilesAndRestoresLiveReadings checks the held instant and both readings",
        "card-peak": "peak facts come from a publication this fixture does not load",
        "card-permission-system": "the fixture has no file permission failure",
        "card-permission-keychain": "the fixture has no Keychain permission failure",
        "card-announced-reset": "needs a publication-backed reset event",
        "card-confirmed-reset": "the table gives a time placeholder",
        "card-arrived-reset": "DesignCapture3051 checks the arrival template; the card still shows the public status and period line",
        "card-long-names": "truncation is pixels; the table gives a name placeholder",
        "strip-rest": "width and motion need a window",
        "strip-hover": "pointer dwell needs a window",
        "strip-refill": "motion only",
        "a11y-key-and-add": "not covered: the key and add-cell elements need a window",
    ]

    func testEveryWidgetRowIsCoveredOrLeftOutWithAReason() throws {
        let ids = try table().map(\.id)
        let listed = Self.covered.union(Self.leftOut.keys)
        let sceneless = try table().filter { $0.code_differs?.contains("no scene yet") == true }.map(\.id)
        XCTAssertEqual(Set(ids), listed.union(sceneless))
        XCTAssertTrue(Self.covered.isDisjoint(with: Self.leftOut.keys))
    }

    /// The host withholds a whole card, with its menu line, when it cannot prove one window of it. So the engine may list
    /// only windows that the provider's own admission (a current proof, or a retained window) accepts, in every scene.
    func testTheHostProvesEveryWindowTheEngineListsInEveryScene() async throws {
        struct Scenes: Decodable {
            struct Scene: Decodable { let name: String }
            let scenes: [Scene]
        }
        let names = try JSONDecoder().decode(Scenes.self, from: SurfaceScenes.data()).scenes.map(\.name)
        let read = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        var checked = 0
        for name in names {
            let (rows, finished) = try WidgetTableRow.live(name, at: read)
            XCTAssertEqual(rows.projection.invalidRowCount, 0, name)
            let store = EngineStore(), provider = EngineDockContentProvider(source: EngineDockMenuProvider(store: store))
            let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
            await store.consume(.connection(.ready(context))); await store.consume(.context(context))
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
            let pair = provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: read))
            for tile in finished.widget.rows + finished.widget.restRows {
                guard let card = tile.card else { continue }
                let proved = Set(pair.verifiedWindows.filter { $0.memberID == tile.memberId }.map(\.windowID)
                    + pair.retainedWindows.filter { $0.memberID == tile.memberId }.map(\.windowID))
                let listed = card.windows.compactMap(\.windowId)
                XCTAssertEqual(listed.count, card.windows.count, name)
                XCTAssertEqual(Set(listed).subtracting(proved), [], "\(name) \(tile.memberId)")
                if let main = card.mainWindowId { XCTAssertTrue(listed.contains(main), "\(name) \(tile.memberId)") }
                checked += listed.count
            }
        }
        XCTAssertGreaterThan(checked, 100)
    }

    // MARK: - Widget cells

    private func scene(_ row: String) throws -> WireSurface {
        try teWidgetScene(WidgetTableRow.scene(row))
    }

    private func painted(_ surface: WireSurface, _ language: SettingsLanguage, side: CGFloat = 56) throws -> [String] {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let chinese = language == .chinese
        try view.applyTEWidget(TEWidgetTileFace(surface, chinese: chinese, zaiMarkEnabled: true).tiles, rows: [],
                               layout: TEWidgetLayout(side: side, count: surface.rows.count), dark: true, locale: chinese ? "zh-Hans" : "en",
                               topMark: nil, now: now, deckOpen: false, font: StaticDockPreviewHost.teWidgetFont)
        return try painted(view)
    }

    func testKeptWalletTile() throws {
        let id = "tile-prepaid-old"
        XCTAssertEqual(try WidgetTableRow.scene(id), "wallet_kept")
        let wallet = try editedTEWidget(scene("tile-prepaid")) { rows in
            let current = try XCTUnwrap(rows.first { $0["tile"] as? String == "amount" })
            rows = [current.merging(["tile": "kept", "emphasis": "none", "value": ["en": "¥12.50", "zh": "¥12.50"],
                                     "label": ["en": "old", "zh": "旧"], "detail": ["en": "", "zh": ""]]) { _, new in new }]
        }
        for language in languages {
            let lines = try painted(wallet, language)
            XCTAssertTrue(lines.contains(plain("¥12.50")))
            XCTAssertTrue(lines.contains(language == .english ? "old" : "旧"))
            check(id, language, try allLines(lines, id, language))
        }
    }

    func testTheTilesOfTheEnginesScenes() throws {
        for language in languages {
            let current = try painted(scene("tile-current-s-m"), language) + painted(scene("tile-monthly-only"), language)
            check("tile-current-s-m", language, try allLines(current, "tile-current-s-m", language))
            let checks: [(String, CGFloat)] = [
                ("tile-current-l", 64), ("tile-run-out", 56), ("tile-used-up", 56), ("tile-used-up-unknown", 56),
                ("tile-old", 56), ("tile-overage", 56), ("tile-counted-used", 56),
                ("tile-failed-must-act-kept-reading", 56), ("tile-prepaid", 56), ("tile-monthly-only", 64),
                ("widget-twins", 56), ("widget-all-hidden", 56),
            ]
            for (id, side) in checks {
                let surface = try scene(id)
                let lines = try painted(surface, language, side: side)
                let holds: Bool
                switch id {
                case "widget-twins":
                    let tags = surface.rows.map(\.plan.en).filter { !$0.isEmpty }
                    XCTAssertEqual(Set(tags).count, 2)
                    holds = tags.allSatisfy { lines.contains(plain($0)) }
                case "tile-failed-must-act-kept-reading", "tile-prepaid":
                    let row = try XCTUnwrap(surface.rows.first { id == "tile-prepaid" ? $0.tile == .amount : $0.mark == .question })
                    let amount = plain(row.value.en + row.unit.en)
                    let label = id == "tile-prepaid" ? (language == .english ? row.detail.en : row.detail.zh) : "?"
                    holds = lines.contains(amount) && lines.contains(plain(label))
                case "tile-monthly-only":
                    let row = try XCTUnwrap(surface.rows.first { $0.reset != nil })
                    let reset = try XCTUnwrap(row.reset)
                    holds = lines.contains(plain(language == .english ? row.label.en : row.label.zh))
                        && lines.contains(plain(language == .english ? reset.en : reset.zh))
                default:
                    holds = try allLines(lines, id, language)
                }
                check(id, language, holds)
            }
            // #3744: the engine's kept wallet paints its amount, "old" and the balance word at every size.
            let kept = try teWidgetScene("wallet_kept")
            let wallet = try XCTUnwrap(kept.rows.first)
            XCTAssertEqual(wallet.tile, .kept)
            let words = language == .english ? ["old", "Balance"] : ["旧", "余额"]
            for side in [48, 56, 64] as [CGFloat] {
                let lines = try painted(kept, language, side: side)
                for word in [wallet.value.en] + words {
                    XCTAssertTrue(lines.contains(plain(word)), "\(word) \(side) \(language): \(lines)")
                }
            }
            let spent = try painted(teWidgetScene("spent_today"), language)
            XCTAssertTrue(spent.contains("—"))
            XCTAssertFalse(spent.contains(language == .chinese ? "今天" : "today"))
        }
    }

    func testFailedAndUnallowedCells() async throws {
        for language in languages {
            let lost = try await launch("tile-failed-must-act-no-reading", language: language)
            XCTAssertTrue(lost.view.teTilesForChecks.contains { $0.strip == .unreadable })
            check("tile-failed-must-act-no-reading", language,
                  try allLines(try painted(lost), "tile-failed-must-act-no-reading", language))

            let silent = try await launch("tile-failed-nothing-to-show", language: language)
            let shown = try XCTUnwrap(silent.surface.rows.first)
            XCTAssertNotNil(silent.view.presentedReadingsForChecks[shown.memberId])
            check("tile-failed-nothing-to-show", language, silent.view.presentedReadingsForChecks.count == 1)

            let unallowed = try await launch("tile-no-consent", language: language)
            check("tile-no-consent", language, unallowed.view.presentedReadingsForChecks.isEmpty
                  && unallowed.surface.rows.map(\.kind) == [.add])
        }
    }

    // MARK: - Widget as a whole

    func testHowManyCellsTheWidgetShows() async throws {
        for language in languages {
            let one = try await launch("widget-one", language: language)
            XCTAssertEqual(one.view.presentedReadingsForChecks.count, 1)
            let oneWords = try painted(one).joined()
            check("widget-one", language, !oneWords.contains("—"))

            let many = try await launch("widget-many", language: language)
            check("widget-many", language, many.view.presentedReadingsForChecks.count == 8)

            let crowd = try await launch("widget-overflow", language: language)
            let children = (crowd.view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let more = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.overflow" })
            XCTAssertEqual(more.accessibilityLabel(), language == .english ? crowd.surface.rows.last?.spoken.en : crowd.surface.rows.last?.spoken.zh)
            check("widget-overflow", language,
                  try contains(try painted(crowd).joined(separator: "\n"), "widget-overflow", language))
        }
    }

    func testNothingConnectedAndStillReading() async throws {
        for language in languages {
            let none = try await launch("widget-none", language: language)
            XCTAssertNotNil(try none.app.composition.dock.emptyCardContent(), "the widget is in its empty state")
            check("widget-none", language, try allLines(try painted(none), "widget-none", language))
            let suppressed = try await launch("card-suppressed", language: language)
            let emptyCard = try suppressed.app.composition.dock.emptyCardContent()
            check("card-suppressed", language, emptyCard == nil)

            let busy = try await launch("widget-reading", language: language)
            XCTAssertNotNil(try busy.app.composition.dock.emptyCardContent(), "the widget is in its empty state")
            check("widget-reading", language,
                  try allLines(try painted(busy), "widget-reading", language))
        }
    }

    // MARK: - Hover card

    func testCardsOfCurrentReadings() async throws {
        for language in languages {
            let current = try await launch("card-cannot-tell", language: language)
            let currentCard = try card(current)
            let value = try WidgetTableRow.cardRow(current.id, in: current.surface).card?.windows.first?.value.en
            XCTAssertTrue(currentCard.rows.contains { $0.value == (value ?? "") + "%" })
            check(current.id, language, try contains(text(currentCard), current.id, language), card: try render(currentCard))

            let several = try await launch("card-all-windows", language: language)
            let severalCard = try card(several)
            // The engine's "one" scene has three positive readings. The table's exhausted
            // five-hour example is checked separately in testCardExamplesWithTheTableReadings.
            let windows = severalCard.rows.filter { $0.id.hasPrefix("quota:") }
            let names = try parts("card-all-windows", language)[0]
            XCTAssertEqual(windows.map(\.label), names)
            let engine = try XCTUnwrap(WidgetTableRow.cardRow(several.id, in: several.surface).card)
            XCTAssertEqual(windows.map(\.value), engine.windows.map { $0.value.en + "%" })
            XCTAssertTrue(windows.allSatisfy { !$0.detail.isEmpty })

            let held = try await launch("card-reserve", language: language)
            let heldCard = try card(held)
            let reserve = try XCTUnwrap(heldCard.rows.first { $0.id == "reserve" })
            // The card draws the count and the expiry as one line with a dot between them (#2088).
            let expected = try XCTUnwrap(held.surface.rows.first?.card?.reserve)
            let expires = try XCTUnwrap(held.rows.projection.rows.first?.accounts.first?.resetCards?.earliestExpiresAt)
            let duration = try XCTUnwrap(TEWidgetTime.duration(until: EngineResetTimestampContract.date(expires),
                                                               now: now, chinese: language == .chinese))
            let count = String(expected.value.en.prefix { $0.isNumber })
            let words = try parts("card-reserve", language)
            let line = language == .english ? "\(count) · expires in \(duration)" : "\(count) 次 · \(duration)后到期"
            check("card-reserve", language, words[0].contains(reserve.label) && reserve.value + " · " + reserve.detail == line)

            let early = try await launch("card-run-out", language: language)
            let warning = try WidgetTableRow.cardRow(early.id, in: early.surface)
            XCTAssertNotNil(early.view.presentedReadingsForChecks[warning.memberId]?.widgetRunOutAt)
            XCTAssertTrue(warning.card?.windows.contains { $0.mark == .warning && !$0.pace.en.isEmpty } == true)
            XCTAssertEqual(early.view.teStripMarks().filter { $0.kind == .runsOut }.map(\.subscriptionID), [warning.memberId])
            check("card-run-out", language,
                  try contains(text(try card(early)), "card-run-out", language))

            let monthly = try await launch("card-monthly-only", language: language)
            let monthlyCard = try card(monthly)
            // The engine's scene judges the month; the headline without a forecast is the engine's Go test's.
            let judged = try XCTUnwrap(WidgetTableRow.cardRow(monthly.id, in: monthly.surface).card)
            XCTAssertEqual(monthlyCard.rows.first?.value, language == .english ? judged.conclusion.en : judged.conclusion.zh)
            check("card-monthly-only", language,
                  try contains(text(monthlyCard), "card-monthly-only", language))
        }
    }

    func testCardsOfUsedUpPaidAndWalletReadings() async throws {
        for language in languages {
            let used = try await launch("card-used-up", language: language)
            let usedCard = try card(used)
            // #2088: a window with nothing left says so in a word on its row.
            XCTAssertTrue(usedCard.rows.contains { $0.value == (language == .english ? "used" : "用完") })
            check("card-used-up", language, try contains(text(usedCard), "card-used-up", language))

            let unknown = try await launch("card-used-up-unknown", language: language)
            check("card-used-up-unknown", language,
                  try contains(text(try card(unknown)), "card-used-up-unknown", language))

            let over = try await launch("card-overage", language: language)
            let overCard = try card(over)
            check("card-overage", language, try contains(text(overCard), "card-overage", language))
            // The overage line stands on its own.
            let headline = overCard.rows.first?.value ?? ""
            check("card-overage", language,
                  try parts("card-overage", language).joined().contains(headline))

            let wallet = try await launch("card-prepaid", language: language)
            let walletCard = try card(wallet)
            let balance = try XCTUnwrap(wallet.surface.rows.first?.card?.balance.en)
            XCTAssertTrue(text(walletCard).contains(balance))
            // The table's amount is an example. The engine's scene has another one, painted as the engine wrote it.
            check("card-prepaid", language,
                  try contains(text(walletCard), "card-prepaid", language, instead: ("¥12.50", balance)))
        }
    }

    func testSpendWithoutABalanceUsesOnlyThatAccountsHistory() async throws {
        let name = try WidgetTableRow.scene("card-spend-no-balance")
        let (rows, finished) = try WidgetTableRow.live(name, at: now)
        let account = try XCTUnwrap(finished.widget.rows.first { $0.tile == .nothing })
        let wallet = try XCTUnwrap(finished.widget.rows.first { $0.tile == .amount })
        for language in languages {
            let seen = DockSeenSubscriptionsStore()
            seen.adopt(.init(storeEpoch: "wp15", generation: 1))
            seen.record([(key: account.memberId, durable: true)])
            let scene = try await launch(name, rows: rows, finished: finished, language: language, autoHide: false, seen: seen)
            let composition = scene.app.composition
            let until = now.addingTimeInterval(3600)
            // The engine's scene prices each account; the separately delivered cockpit reply brings the peak.
            try await DesignCapture3051.deliverSpend(to: scene.app, at: now, peakUntil: until)
            let card = try XCTUnwrap(composition.dock.cardContent(for: account.memberId, at: now))
            let english = language == .english
            XCTAssertEqual(card.rows.first?.value, english ? "Today ≈$3.40" : "今天 ≈$3.40")
            XCTAssertTrue(card.rows.allSatisfy { $0.remainingFraction == nil })
            XCTAssertFalse(text(card).contains("$18.46"))
            XCTAssertEqual(card.rows.first { $0.id == "te.basis" }?.value,
                           english ? "7 days ≈$21 · pay as you go" : "7天 ≈$21 · 按量付费，没有额度")
            let peak = try XCTUnwrap(card.rows.first { $0.id == "te.peak" })
            XCTAssertEqual(peak.label, english ? "Peak" : "高峰")
            XCTAssertEqual(peak.value, TEWidgetCardWords.peakNow(until: until, chinese: !english))
            XCTAssertFalse(card.teDimmed)
            XCTAssertEqual(composition.presentedContent.snapshot.presentationRows[account.memberId]?.input.dataState, .unavailable)
            let balance = try XCTUnwrap(composition.dock.cardContent(for: wallet.memberId, at: now))
            XCTAssertTrue(text(balance).contains("$18.46"))
            XCTAssertFalse(text(balance).contains("≈$"))
            let proof = try XCTUnwrap(composition.presentedContent.snapshot.presentationRows[account.memberId])
            XCTAssertTrue(proof.surfaceCard?.balance.en.isEmpty == true)
            XCTAssertEqual(proof.surfaceCard?.today.en, "≈$3.40")
            XCTAssertEqual(proof.surfaceCard?.sevenDays.en, "≈$21")
        }
    }

    // The shared engine scenes have different readings. Keep the table examples as separate checks.
    func testCardExamplesWithTheTableReadings() async throws {
        for language in languages {
            let weekly = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 367_200)], lasting: true)
            let monthly = Sub(name: "Codex", windows: [.init(.month, left: 60, resetIn: 1_036_800)], lasting: true)
            let several = Sub(name: "Codex", windows: [
                .init(.fiveHour, left: 0, resetIn: 7_200), .init(.week, left: 40, resetIn: 367_200),
                .init(.month, left: 50, resetIn: 1_040_400),
            ])
            let wallet = Sub(name: "Wallet", windows: [], balance: 12.5)
            for (id, sub, key) in [("card-current", weekly, "tableWeekly"), ("card-monthly-only", monthly, "tableMonthly"),
                                   ("card-all-windows", several, "tableSeveral"), ("card-prepaid", wallet, "tableWallet")] {
                let scene = try await launch([sub], language: language, card: key)
                let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
                let fields = text(content).components(separatedBy: "\n").map { plain($0) }
                if id == "card-all-windows" {
                    let names = try parts(id, language)[0]
                    XCTAssertEqual(content.rows.filter { $0.id.hasPrefix("quota:") }.map(\.label), names)
                    check(id, language, try contains(text(content), id, language), card: try render(content))
                }
                check(id, language, try parts(id, language).allSatisfy { alternatives in
                    alternatives.contains { word in
                        let expected = word.components(separatedBy: " · ").first ?? word
                        return fields.contains { $0.contains(plain(expected)) }
                    }
                }, card: try render(content))
                if let reset = sub.windows.first?.resetIn, sub.lasting {
                    let date = now.addingTimeInterval(reset)
                    let time = TEWidgetCardWords.resetClock(date, now: now, chinese: language == .chinese)
                    XCTAssertTrue(fields.contains { $0.hasSuffix(plain(time)) })
                }
            }
        }
    }

    // The synthetic examples isolate the forecast states. The model quota and speed examples
    // still lack a window of one model and a speed figure respectively.
    func testCardExamplesForForecastsModelQuotaAndSpeed() async throws {
        for language in languages {
            let soon = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 7_800)], lasting: true)
            let unsure = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 367_200)])
            let spent = Sub(name: "Claude Code", windows: [.init(.week, left: 0, resetIn: 7_200)])
            let running = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 367_200)], lasting: true,
                              running: 1)
            let lasts = try teHoverCard("tableWeekly")
            for (id, sub, answer) in [("card-reset-within-a-day", soon, lasts),
                                      ("card-cannot-tell", unsure, try teCannotTell(lasts)),
                                      ("card-model-used-up", spent, try teHoverCard("weeklySpent")),
                                      ("card-speed", running, lasts)] {
                let scene = try await launch([sub], language: language, answering: answer)
                let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
                let view = try render(content)
                check(id, language, try contains(text(content), id, language), card: view)
                if id == "card-cannot-tell" {
                    let row = try WidgetTableRow.row(id)
                    let headline = view.teLinesForChecks("te.conclusion")
                    XCTAssertEqual(headline.map(\.text).joined(), language == .english ? row.en : row.zh)
                    XCTAssertTrue(headline.allSatisfy { $0.width <= 212 })
                }
            }
        }
    }

    /// Yesterday and dated readings are words alone: TestTheHoverCardGivesAKeptBalanceOneReadingTime in the engine.
    func testOldAndRetainedWalletsShowOneReadingTime() async throws {
        for language in languages {
            let english = language == .english
            let cases: [(Sub, String)] = [
                (Sub(name: "Wallet", windows: [], balance: 12.5, walletAge: 600),
                 english ? "read 10 min ago" : "10 分钟前读到"),
                (Sub(name: "Wallet", windows: [], state: "stale", value: "retained", age: 1_500, balance: 12.5),
                 english ? "read 25 min ago" : "25 分钟前读到"),
                (Sub(name: "Wallet", windows: [], state: "failed", value: "retained", age: 4_800,
                     failure: "network", balance: 12.5), english ? "Last read 09:10" : "上次读数 09:10")
            ]
            for ((sub, age), key) in zip(cases, ["walletTen", "walletOld", "walletFailed"]) {
                let scene = try await launch([sub], language: language, card: key)
                let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
                let heading = try XCTUnwrap(content.rows.first { $0.id == "te.conclusion" })
                XCTAssertTrue(heading.value.contains("12.50"))
                XCTAssertTrue(heading.value.hasSuffix(english ? " Wallet balance" : " 钱包余额"))
                XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, age)
                XCTAssertTrue(content.teDimmedHeadline)
                XCTAssertTrue(content.stateLabel.isEmpty)
                XCTAssertNil(content.teLegend)
                XCTAssertFalse(content.rows.contains { $0.kind == .reserve || $0.kind == .quota || $0.kind == .extraQuota })
                let view = DockCardView(frame: .zero)
                var style = DockCardStyle()
                style.width = 240
                style.teFont = StaticDockPreviewHost.teWidgetFont
                try view.apply(content, style: style)
                let fields = view.subviews.compactMap { $0 as? NSTextField }
                let title = try XCTUnwrap(fields.first { $0.stringValue == heading.value })
                XCTAssertEqual(title.textColor, style.muted)
                XCTAssertTrue(fields.contains { $0.stringValue == age })
            }
        }
    }

    func testCardsOfOldAndFailedReadings() async throws {
        for language in languages {
            let old = try await launch("card-old", language: language)
            let oldCard = try card(old)
            let oldView = try render(oldCard)
            XCTAssertTrue(oldCard.rows.contains { $0.value == "34%" }, oldView.paintedLinesForChecks)
            check(old.id, language, try contains(text(oldCard), old.id, language), card: oldView)

            for id in ["card-failed-no-action-kept", "card-failed-must-act-kept"] {
                let scene = try await launch(id, language: language)
                let kept = try card(scene)
                let view = try render(kept)
                let fields = view.subviews.compactMap { $0 as? NSTextField }
                let message = "\(id) [\(language.rawValue)]\n\(view.paintedLinesForChecks)"
                if !kept.actionLabel.isEmpty {
                    XCTAssertFalse(view.subviews.contains { $0.accessibilityIdentifier() == "dock.card.action" }, message)
                    XCTAssertFalse(view.paintedLinesForChecks.contains(kept.actionLabel), message)
                }
                let account = try XCTUnwrap(scene.rows.projection.rows.first?.accounts.first, message)
                let window = try XCTUnwrap(account.windows.first, message)
                let success = try XCTUnwrap(EngineResetTimestampContract.date(window.observedAt), message)
                let attempt = try XCTUnwrap(EngineResetTimestampContract.date(account.lastFailure?.at), message)
                XCTAssertEqual(success, EngineResetTimestampContract.date(account.observedAt), message)
                XCTAssertGreaterThan(attempt, success, message)

                // live() shifts the wire dates to the test clock. The engine's finished strings
                // still use the original clock, so shift just that sample in the table comparison.
                let engine = try XCTUnwrap(WidgetTableRow.cardRow(id, in: scene.surface).card, message)
                let english = language == .english
                let sample = english ? engine.lastOk.en : engine.lastOk.zh
                let clock = TEWidgetTime.lastRead(success, now: now, chinese: !english)
                let expected = (english ? "last ok " : "上次成功 ") + clock
                XCTAssertFalse(sample.isEmpty, message)
                XCTAssertNotEqual(clock, TEWidgetTime.lastRead(attempt, now: now, chinese: !english), message)
                XCTAssertEqual(kept.teLastOK, expected, message)
                check(id, language, try contains(text(kept), id, language, instead: (sample, expected)), card: view)

                XCTAssertTrue(kept.teDimmed, message)
                XCTAssertEqual(kept.teLegend?.quota, english ? "quota left 34%" : "额度剩 34%", message)
                let quota = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.legend.quota" }, message)
                XCTAssertEqual(quota.textColor, DockCardStyle().muted, message)
                XCTAssertEqual(quota.stringValue, kept.teLegend?.quota, message)
                let time = try XCTUnwrap(fields.first { $0.stringValue.hasSuffix(expected) }, message)
                XCTAssertFalse(time.isHidden, message)
                XCTAssertLessThanOrEqual(time.attributedStringValue.size().width, time.bounds.width - 4, message)
                XCTAssertTrue(view.bounds.contains(time.frame), message)
                let cause = english ? engine.cause.en : engine.cause.zh
                XCTAssertFalse(cause.isEmpty, message)
                let causeField = try XCTUnwrap(fields.first { $0.stringValue.hasPrefix(cause) }, message)
                XCTAssertFalse(causeField.isHidden, message)
                XCTAssertLessThanOrEqual(causeField.attributedStringValue.size().width, causeField.bounds.width - 4, message)
                if id == "card-failed-must-act-kept" {
                    XCTAssertTrue(fields.contains { $0.stringValue == "?" && !$0.isHidden }, message)
                    let action = english ? engine.nextStep.en : engine.nextStep.zh
                    XCTAssertFalse(action.isEmpty, message)
                    let step = try XCTUnwrap(fields.first { $0.stringValue == action }, message)
                    XCTAssertFalse(step.isHidden, message)
                    XCTAssertLessThanOrEqual(step.attributedStringValue.size().width, step.bounds.width - 4, message)
                } else {
                    XCTAssertFalse(fields.contains { $0.stringValue == "?" || $0.stringValue == "!" }, message)
                }
            }

            let gone = try await launch("card-failed-must-act-no-reading", language: language)
            let lost = try card(gone)
            let lostView = try render(lost)
            XCTAssertTrue(lost.rows.first?.value.hasPrefix("? ") == true, lostView.paintedLinesForChecks)
            XCTAssertFalse(lost.rows.contains { $0.kind == .quota || $0.kind == .extraQuota }, lostView.paintedLinesForChecks)
            // The date is the last good read, not the failed attempt after it. The test's clock gives the table's own day.
            let account = try XCTUnwrap(gone.rows.projection.rows.first?.accounts.first, lostView.paintedLinesForChecks)
            let read = try XCTUnwrap(EngineResetTimestampContract.date(account.observedAt), lostView.paintedLinesForChecks)
            let english = language == .english
            XCTAssertEqual(lost.teLastOK, (english ? "last ok " : "上次成功 ") + TEWidgetTime.lastRead(read, now: now, chinese: !english),
                           lostView.paintedLinesForChecks)
            let sceneDate = (sample: "12/18", shown: "12/12")
            check(gone.id, language, try contains(text(lost), gone.id, language, instead: sceneDate), card: lostView)

            // The engine can drop the last observation on a subsequent failure of the same account.
            let missing = try withoutObservation(gone.rows)
            let dated = try XCTUnwrap(gone.app.composition.contentProvider.surfaceRows().first {
                $0.memberId == lost.subscriptionID })
            let undated = try teUndated(dated)
            gone.app.composition.contentProvider.surfaceRows = { [undated] }
            try await deliver(missing, to: gone.app)
            let provider = gone.app.composition.contentProvider
            XCTAssertNotNil(provider.savedReadsForSurface(now: now)[lost.subscriptionID])
            XCTAssertNil(try card(gone).teLastOK, "Only the engine can date the card")
            answer(gone, with: dated)
            let dropped = try card(gone)
            check(gone.id, language, try contains(text(dropped), gone.id, language, instead: sceneDate), card: try render(dropped))
            let row = try XCTUnwrap(gone.app.composition.presentedContent.snapshot.presentationRows[dropped.subscriptionID])
            XCTAssertNil(row.originalObservedAt)
            XCTAssertNil(try DockInstrumentProjection.evaluate(row.input, now: now).remainingPercent)

            let first = try await launch(gone.id, language: language, initialRows: missing)
            let firstCard = try card(first)
            XCTAssertNil(first.app.composition.presentedContent.snapshot.presentationRows[firstCard.subscriptionID]?.cardFailure?.lastSuccessfulReadAt)
            XCTAssertFalse(text(firstCard).contains(language == .english ? "last ok" : "上次成功"))
            XCTAssertEqual(firstCard.rows.first?.value, language == .english ? "? Sign-in expired" : "? 登录过期")
        }
    }

    /// #3820: the card of a lost sign-in keeps the date of its last successful read while the subscription stays: through a
    /// restart of the reading service, reads that are waiting or that take it off the widget, and a quit and reopen of the
    /// app. A removed subscription, withdrawn consent and cleared data drop it. The app has the record of subscriptions read on this Mac, as the live one does.
    func testTheLastReadDateOutlivesRestartsAndWaitingReads() async throws {
        let id = "card-failed-must-act-no-reading"
        let unchanged: (inout [String: Any], inout [String: Any]) -> Void = { _, _ in }
        let unobserved: (inout [String: Any], inout [String: Any]) -> Void = { _, account in
            account.removeValue(forKey: "observedAt")
        }
        let waiting: (inout [String: Any], inout [String: Any]) -> Void = { row, account in
            row["state"] = "pending"
            row["reason"] = ["code": "not_read_yet", "class": "nothing_to_do",
                             "text": ["en": "Waiting for the first reading", "zh": "还没读过"]] as [String: Any]
            row["nextStep"] = ["action": "none",
                               "text": ["en": "Wait for the next reading", "zh": "等下一次读取"]] as [String: Any]
            for key in ["observedAt", "lastFailure", "quotaDisplay"] { account.removeValue(forKey: key) }
        }
        for language in languages {
            let file = savedRecord()
            let first = try await launch(id, language: language, seen: DockSeenSubscriptionsStore(url: file))
            let store = first.app.composition.store
            let context = try XCTUnwrap(store.snapshot.delivery)
            let account = try XCTUnwrap(first.rows.projection.rows.first?.accounts.first)
            let read = try XCTUnwrap(EngineResetTimestampContract.date(account.observedAt))
            let missing = try withoutObservation(first.rows)
            var sequence = missing.sequence
            XCTAssertEqual(cardDate(first.app), read)

            // One pass while the service restarts, then a failed read that brought no observation.
            await store.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
            XCTAssertNotEqual(first.app.composition.provider.dockContent.status, .ready)
            _ = cardDate(first.app)
            await store.consume(.connection(.ready(context)))
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unobserved), to: first.app)
            XCTAssertEqual(cardDate(first.app), read, "kept while the reading service restarts")

            // A good read, a waiting row with no observation, then the failed read.
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unchanged), to: first.app)
            XCTAssertEqual(cardDate(first.app), read)
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, waiting), to: first.app)
            _ = cardDate(first.app)
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unobserved), to: first.app)
            XCTAssertEqual(cardDate(first.app), read, "kept across a waiting read")

            // The engine takes a subscription it cannot read off the widget (G3-38): a waiting read, a failed one, a
            // profile without a reading, which names no subscription, and a tool that lists no account at all.
            let offWidget: (inout [String: Any], inout [String: Any]) -> Void = { row, account in
                waiting(&row, &account)
                row["surfaces"] = ["menu", "settings"]
            }
            let failedOffWidget: (inout [String: Any], inout [String: Any]) -> Void = { row, account in
                offWidget(&row, &account)
                row["state"] = "failed"
                row["reason"] = ["code": "network", "text": ["en": "Network error", "zh": "网络错误"]] as [String: Any]
            }
            let unnamedOffWidget: (inout [String: Any], inout [String: Any]) -> Void = { row, account in
                offWidget(&row, &account)
                account.removeValue(forKey: "subscriptionRef")
            }
            let noAccount: ([[String: Any]]) -> [[String: Any]] = { _ in [] }
            let gaps: [(String, (inout [String: Any], inout [String: Any]) -> Void, (([[String: Any]]) -> [[String: Any]])?)] = [
                ("a waiting read", offWidget, nil), ("a failed read", failedOffWidget, nil),
                ("a profile without a reading", unnamedOffWidget, nil), ("a tool without accounts", offWidget, noAccount),
            ]
            for (what, gap, listing) in gaps {
                sequence += 1
                try await deliver(edited(first.rows, sequence: sequence, gap, listing: listing), to: first.app)
                _ = cardDate(first.app)
                sequence += 1
                try await deliver(edited(first.rows, sequence: sequence, unobserved), to: first.app)
                XCTAssertEqual(cardDate(first.app), read, "kept across \(what) off the widget")
            }

            // Another subscription beside one the tool cannot name: the dated one may be that one.
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unchanged, listing: { accounts in
                var other = accounts[0], unnamed = accounts[0]
                other["subscriptionRef"] = "0000000000000002"
                unnamed.removeValue(forKey: "subscriptionRef")
                return [other, unnamed]
            }), to: first.app)
            _ = cardDate(first.app)
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unobserved), to: first.app)
            XCTAssertEqual(cardDate(first.app), read, "kept beside an account without a name")

            // The quit: the engine stops and the views are cleared. The saved date stays.
            await store.consume(.clearPrivateViews(.init(revision: 2, reason: .stopped, previous: context,
                                                         nextFloor: context.floor)))
            _ = cardDate(first.app)

            let reopened = try await launch(id, language: language, initialRows: missing,
                                            seen: DockSeenSubscriptionsStore(url: file))
            let shown = try card(reopened)
            XCTAssertEqual(reopened.app.composition.contentProvider.savedReadsForSurface(now: now)[shown.subscriptionID], read)
            check(id, language, try contains(text(shown), id, language, instead: ("12/18", "12/12")), card: try render(shown))
            XCTAssertEqual(cardDate(reopened.app), read, "kept across a quit and reopen")

            let never = try await launch(id, language: language, initialRows: missing,
                                         seen: DockSeenSubscriptionsStore(url: savedRecord()))
            XCTAssertNil(cardDate(never.app), "a subscription never read on this Mac has no date")
            XCTAssertFalse(text(try card(never)).contains(language == .english ? "last ok" : "上次成功"))

            // A removed subscription: another one stands in its place for a pass.
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence) { _, account in
                account["subscriptionRef"] = "0000000000000002"
            }, to: reopened.app)
            _ = cardDate(reopened.app)
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unobserved), to: reopened.app)
            XCTAssertNil(cardDate(reopened.app), "a removed subscription loses its date")

            // Withdrawn consent.
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unchanged), to: reopened.app)
            XCTAssertEqual(cardDate(reopened.app), read)
            sequence += 1
            // The engine lists no account for a tool without consent.
            try await deliver(edited(first.rows, sequence: sequence, { row, _ in row["consent"] = "denied" },
                                     listing: { _ in [] }), to: reopened.app)
            _ = cardDate(reopened.app)
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unobserved), to: reopened.app)
            XCTAssertNil(cardDate(reopened.app), "withdrawn consent drops the date")

            // Cleared data: the record goes, and the date with it.
            sequence += 1
            try await deliver(edited(first.rows, sequence: sequence, unchanged), to: reopened.app)
            XCTAssertEqual(cardDate(reopened.app), read)
            XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
            let current = try XCTUnwrap(reopened.app.composition.store.snapshot.delivery)
            await reopened.app.composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced,
                previous: current, nextFloor: nil)))
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), "cleared data drops the saved date")
        }
    }

    /// #3820: the saved record keeps the tool that listed each subscription, so a list without one removes its date right
    /// after a reopen too: a saved date, a reopen, a list without the subscription, then the subscription back and failed.
    /// A list that only leaves it unnamed keeps the date.
    func testASubscriptionRemovedWhileTheAppWasClosedComesBackWithoutItsDate() async throws {
        let id = "card-failed-must-act-no-reading"
        for language in languages {
            for removed in [false, true] {
                let file = savedRecord()
                let first = try await launch(id, language: language, seen: DockSeenSubscriptionsStore(url: file))
                let read = try XCTUnwrap(cardDate(first.app))
                let context = try XCTUnwrap(first.app.composition.store.snapshot.delivery)
                await first.app.composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .stopped,
                    previous: context, nextFloor: context.floor)))

                let listed = try edited(first.rows, sequence: first.rows.sequence + 1) { _, account in
                    if removed { account["subscriptionRef"] = "0000000000000002" }
                    else { account.removeValue(forKey: "subscriptionRef") }
                }
                let reopened = try await launch(id, rows: listed, finished: nil, language: language, autoHide: false,
                                                seen: DockSeenSubscriptionsStore(url: file))
                _ = cardDate(reopened.app)
                try await deliver(edited(first.rows, sequence: first.rows.sequence + 2) { _, account in
                    account.removeValue(forKey: "observedAt")
                }, to: reopened.app)
                XCTAssertEqual(cardDate(reopened.app), removed ? nil : read,
                               removed ? "removed while the app was closed" : "an unnamed account proves nothing")
            }
        }
    }

    private func savedRecord() -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("last-read-" + UUID().uuidString + ".json")
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        return file
    }

    /// One projection pass of the app's content provider, and the date it gives the lost card.
    private func cardDate(_ app: EngineDockMenuApplication) -> Date? {
        let content = app.composition.contentProvider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: now))
        return content.snapshot.presentationRows[ref(0)]?.cardFailure?.lastSuccessfulReadAt
    }

    /// The rows delivered again in the same consent scope.
    private func deliver(_ rows: WireRowsSnapshot, to app: EngineDockMenuApplication) async throws {
        XCTAssertEqual(rows.projection.invalidRowCount, 0)
        let store = app.composition.store
        let context = try XCTUnwrap(store.snapshot.delivery)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID,
            storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
    }

    func testFailedCardTimesTheKeptWindowRatherThanTheAccountOrAttempt() async throws {
        let sub = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 3600)],
                      state: "stale", value: "retained", age: 20 * 60, failure: "network", windowAge: 70 * 60)
        let scene = try await launch([sub], language: .english, card: "keptWindowClock")
        let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
        let view = try render(content)
        let message = view.paintedLinesForChecks
        let account = try XCTUnwrap(scene.rows.projection.rows.first?.accounts.first, message)
        let read = try XCTUnwrap(EngineResetTimestampContract.date(account.windows.first?.observedAt), message)
        let updated = try XCTUnwrap(EngineResetTimestampContract.date(account.observedAt), message)
        let failed = try XCTUnwrap(EngineResetTimestampContract.date(account.lastFailure?.at), message)
        XCTAssertLessThan(read, updated, message)
        XCTAssertLessThan(updated, failed, message)
        let time = "last ok " + TEWidgetTime.lastRead(read, now: now, chinese: false)
        XCTAssertEqual(content.teLastOK, time, message)
        XCTAssertTrue(view.subviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue.hasSuffix(time) }, message)
    }

    /// #4697: a week read now beside a month's credit use that is past its own deadline and not yet reset.
    func testCardOfAnOldMonthlyAmountBesideAFreshWeek() async throws {
        let id = "card-monthly-amount-old"
        for language in languages {
            let scene = try await launch(id, language: language)
            let content = try card(scene)
            let view = try render(content)
            let message = view.paintedLinesForChecks
            // The month's line is the engine's, below the week that is read now.
            let month = try XCTUnwrap(content.rows.first { $0.id == "monthly-credits" }, message)
            let words = try WidgetTableRow.row(id)
            XCTAssertEqual(month.value, language == .english ? words.en : words.zh, message)
            XCTAssertEqual(content.rows.first { $0.id == content.teMainRowID }?.value, "70%", message)
            XCTAssertFalse(content.teDimmed, message)
            XCTAssertFalse(content.teDimmedHeadline, message)
            XCTAssertNil(content.teLastOK, message)
            XCTAssertFalse(text(content).contains(language == .english ? "this month" : "本月已用"), message)
            let drawn = view.teLinesForChecks("row.monthly-credits.value")
            XCTAssertTrue((1...2).contains(drawn.count), message)
            XCTAssertTrue(drawn.allSatisfy { $0.width <= 212 }, message)
            check(id, language, try contains(text(content), id, language), card: view)

            // With no quota above it the amount stays a line below: it is never the headline.
            let (aloneRows, answered) = try WidgetTableRow.live("monthly_credits_old_alone", at: now)
            let aloneScene = try await launch("example", rows: aloneRows, finished: answered, language: language,
                                              autoHide: false)
            let alone = try card(aloneScene)
            XCTAssertEqual(alone.rows.first { $0.id == "monthly-credits" }?.value, month.value, text(alone))
            XCTAssertNotEqual(alone.rows.first { $0.id == "te.conclusion" }?.value, month.value, text(alone))
            XCTAssertFalse(alone.rows.contains { $0.id.hasPrefix("quota:") }, text(alone))

            // A line too long for the card keeps its amount and its read time whole, the time on the next line.
            let read = language == .english ? "Last read yesterday" : "上次读数 昨天"
            var long = DockCardRow(id: "monthly-credits", kind: .reserve, label: "", value: language == .english
                ? "Monthly use was 1,234,567,890 credits; " + read : "本月上次已用 1,234,567,890 点数；" + read, hint: "credits")
            long.teReadTime = read
            let wrapped = try render(DockCardContent(subscriptionID: content.subscriptionID, name: content.name,
                                                     rows: content.rows.map { $0.id == long.id ? long : $0 }))
            let lines = wrapped.teLinesForChecks("row.monthly-credits.value")
            XCTAssertEqual(lines.count, 2, wrapped.paintedLinesForChecks)
            XCTAssertTrue(lines.allSatisfy { $0.width <= 212 }, wrapped.paintedLinesForChecks)
            XCTAssertEqual(lines.last?.text, read, wrapped.paintedLinesForChecks)
        }
    }

    private func render(_ content: DockCardContent) throws -> DockCardView {
        let view = DockCardView(frame: .zero)
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        try view.apply(content, style: style)
        return view
    }

    // MARK: - Spoken labels

    /// VoiceOver says the engine's sentence of a tile as it is.
    func testSpokenCellLabels() throws {
        for language in languages {
            func spoken(_ surface: WireSurface) throws -> String {
                let view = DockInstrumentView(frame: .zero)
                defer { view.dispose() }
                let chinese = language == .chinese
                try view.applyTEWidget(TEWidgetTileFace(surface, chinese: chinese, zaiMarkEnabled: true).tiles, rows: [],
                                       layout: TEWidgetLayout(side: 56, count: surface.rows.count), dark: true,
                                       locale: chinese ? "zh-Hans" : "en", topMark: nil, now: now, deckOpen: false,
                                       font: StaticDockPreviewHost.teWidgetFont)
                return (view.accessibilityChildren() ?? []).compactMap { ($0 as? NSAccessibilityElement)?.accessibilityLabel() }
                    .joined(separator: "\n")
            }
            let running = try spoken(scene("a11y-cell"))
            check("a11y-cell", language, try contains(running, "a11y-cell", language))

            let names = try WidgetTableRow.row("a11y-cell-states").scenes
            let labels = try names.map { try spoken(teWidgetScene($0)) }.joined(separator: "\n")
            check("a11y-cell-states", language, try contains(labels, "a11y-cell-states", language))
        }
    }

    // MARK: - Auto-hide strip

    func testStripKeyboardFocus() async throws {
        _ = NSApplication.shared
        let id = "strip-keyboard-focus"
        let row = try WidgetTableRow.row(id)
        for language in languages {
            for code: UInt16 in [36, 49] {
                let scene = try await launch(id, language: language, autoHide: true, nativePanel: true)
                let host = scene.app.composition.dock
                defer { host.close() }
                let panel = try XCTUnwrap(host.nativePanel)
                let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
                XCTAssertFalse(panel.canBecomeKey)
                XCTAssertTrue(strip.canBecomeKeyView)
                XCTAssertEqual(strip.teStrip?.unread, 0)
                XCTAssertEqual(strip.teStrip?.marks, [])
                let resting = try stripEdgePixels(strip)
                strip.setAccessibilityFocused(true)
                XCTAssertTrue(strip.hasKeyboardFocus)
                XCTAssertEqual(host.edgePresentation?.state, .sliver)
                XCTAssertEqual(strip.accessibilityLabel(), language == .english ? row.en : row.zh)
                let focused = try stripEdgePixels(strip)
                // Four pixels per point. The inner edge changes for exactly one point on both sides.
                XCTAssertEqual(focused.prefix(4), focused.suffix(4))
                XCTAssertTrue(focused.prefix(4).allSatisfy { $0 == focused[0] && $0.last == 255 })
                XCTAssertNotEqual(focused.prefix(4), resting.prefix(4))
                XCTAssertEqual(focused.dropFirst(4).dropLast(4), resting.dropFirst(4).dropLast(4))

                let text = code == 36 ? "\r" : " "
                let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                    timestamp: 0, windowNumber: panel.windowNumber, context: nil, characters: text,
                    charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
                strip.keyDown(with: event)
                let key = panel.firstResponder as? NSButton
                check(id, language, host.edgePresentation?.state == .expanded && panel.isKeyWindow
                      && key?.accessibilityIdentifier() == "dock.ignition")
            }
        }
    }

    func testFocusedStripAnnouncesUnreadAndMarksInCellOrder() async throws {
        _ = NSApplication.shared
        let id = "strip-label"
        let row = try WidgetTableRow.row(id)
        for language in languages {
            let scene = try await launch(id, language: language, autoHide: true, nativePanel: true)
            let host = scene.app.composition.dock
            defer { host.close() }
            let panel = try XCTUnwrap(host.nativePanel)
            let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
            // The widget response supplies the count through the normal entry.
            XCTAssertEqual(scene.surface.unread, 2)
            XCTAssertEqual(strip.teStrip?.unread, 2)
            XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.runsOut, .usedUp])
            strip.setAccessibilityFocused(true)
            XCTAssertTrue(strip.hasKeyboardFocus)
            XCTAssertEqual(strip.accessibilityLabel(), language == .english ? row.en : row.zh)
        }
    }

    private func stripEdgePixels(_ strip: DockSliverView) throws -> [[Int]] {
        let horizontal = try XCTUnwrap(strip.teStrip).edge.isHorizontal
        let length = horizontal ? strip.bounds.midX : strip.bounds.midY
        let width = horizontal ? strip.bounds.height : strip.bounds.width
        return try (0..<Int(width * 4)).map { index in
            let across = CGFloat(index) / 4
            return try DockTEStripTests.pixel(strip, horizontal ? length : across, horizontal ? across : length)
        }
    }

    func testStripPointerRevealLeavesPanelNonKey() async throws {
        _ = NSApplication.shared
        let scene = try await launch("strip-keyboard-focus", language: .english, autoHide: true, nativePanel: true)
        let host = scene.app.composition.dock
        defer { host.close() }
        let panel = try XCTUnwrap(host.nativePanel)
        let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
        let click = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .init(x: strip.bounds.midX, y: strip.bounds.midY),
            modifierFlags: [], timestamp: 0, windowNumber: panel.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
        panel.sendEvent(click)
        XCTAssertFalse(strip.hasKeyboardFocus)
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        XCTAssertFalse(panel.canBecomeKey)
        XCTAssertFalse(panel.isKeyWindow)
    }

    func testStripSpokenLabelsAndReveal() async throws {
        for language in languages {
            for id in ["strip-run-out", "strip-used-up", "strip-failed", "strip-unread", "strip-label"] {
                let scene = try await launch(id, language: language, autoHide: true)
                let strip = try sliver(scene)
                // #2859: the strip has monochrome marks only, so the state is in the mark's kind, not in a colour.
                XCTAssertTrue(strip.quotaSegmentColorRolesForChecks.isEmpty, id)
                if id == "strip-run-out" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.runsOut]) }
                if id == "strip-used-up" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.usedUp, .usedUp, .usedUp]) }
                let label = try XCTUnwrap(strip.accessibilityLabel())
                XCTAssertFalse(label.isEmpty)
                var holds: Bool
                if id == "strip-label" {
                    let row = try WidgetTableRow.row(id)
                    holds = label == (language == .english ? row.en : row.zh)
                } else {
                    holds = try contains(label, id, language)
                }
                if id == "strip-unread" {
                    let face = try XCTUnwrap(strip.teStrip)
                    let mark = face.unreadRect(in: strip.bounds)
                    let above = try DockTEStripTests.pixel(strip, mark.midX, 5.5)
                    let top = try DockTEStripTests.pixel(strip, mark.midX, 6.5)
                    let bottom = try DockTEStripTests.pixel(strip, mark.midX, 8.5)
                    let below = try DockTEStripTests.pixel(strip, mark.midX, 9.5)
                    let white = [240, 240, 236, 255]
                    let painted = [top, bottom].allSatisfy { pixel in
                        zip(pixel, white).allSatisfy { abs($0 - $1) <= 4 }
                    }
                    holds = holds && mark == CGRect(x: 2, y: 6, width: 2, height: 3) && painted
                        && above[0] < 30 && below[0] < 30
                }
                check(id, language, holds)
                XCTAssertTrue(strip.accessibilityPerformPress(), id)
                XCTAssertEqual(scene.app.composition.dock.edgePresentation?.state, .expanded, id)
            }
            let old = try await launch("strip-old", language: language, autoHide: true)
            let strip = try sliver(old)
            let state = language == .english ? "Widget (tucked away)" : "挂件（已收起）"
            check("strip-old", language, strip.quotaSegmentColorRolesForChecks.allSatisfy { $0.quotaRole == nil }
                  && strip.accessibilityLabel() == state)
            XCTAssertEqual(strip.teStrip?.marks, [], "an old reading has no mark")
            XCTAssertEqual(strip.teStrip?.unread, 0)
        }
    }

    // MARK: - Table

    private func table() throws -> [WidgetTableRow] {
        try WidgetTableRow.table()
    }

    /// The row's words: parts split at ";", each part's alternatives at " / ". The size note "(L) " is not a word, and a
    /// leading "! " is the badge, painted apart from the word beside it.
    private func parts(_ id: String, _ language: SettingsLanguage) throws -> [[String]] {
        let row = try WidgetTableRow.row(id)
        let words = language == .english ? row.en : row.zh
        var result: [[String]] = []
        for raw in words.components(separatedBy: CharacterSet(charactersIn: ";；")) {
            var part = raw.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "(L) ", with: "")
            if part.hasPrefix("! ") {
                result.append(["!"])
                part = String(part.dropFirst(2))
            }
            if !part.isEmpty { result.append(part.components(separatedBy: " / ")) }
        }
        XCTAssertFalse(result.isEmpty, id)
        return result
    }

    private func plain(_ value: String) -> String {
        String(value.precomposedStringWithCompatibilityMapping.lowercased().filter { !$0.isWhitespace })
    }

    /// Every alternative of every part is painted as one whole line.
    private func allLines(_ lines: [String], _ id: String, _ language: SettingsLanguage) throws -> Bool {
        try parts(id, language).joined().allSatisfy { lines.contains(plain($0)) }
    }

    /// Every part is in one line or field of the text, by one of its alternatives.
    private func contains(_ haystack: String, _ id: String, _ language: SettingsLanguage,
                          instead: (sample: String, shown: String)? = nil) throws -> Bool {
        let pieces = haystack.components(separatedBy: "\n").map { plain($0) }
        return try parts(id, language).allSatisfy { alternatives in
            alternatives.contains { word in
                let expected = instead.map { word.replacingOccurrences(of: $0.sample, with: $0.shown) } ?? word
                return pieces.contains { $0.contains(plain(expected)) }
            }
        }
    }

    /// The one place that reads a row's mark. A tagged row is judged at the end of the test, over everything that was
    /// compared with it: at least one comparison, in either language, has to fail.
    private func check(_ id: String, _ language: SettingsLanguage, _ holds: Bool, card: DockCardView? = nil) {
        let name = "\(id) [\(language.rawValue)]"
        let painted = card?.paintedLinesForChecks ?? String(describing: lastPainted)
        let mark = (try? table())?.first { $0.id == id }?.code_differs ?? ""
        guard mark.range(of: #"\[differs: [a-z, ]*native[a-z, ]*\]$"#, options: .regularExpression) != nil else {
            XCTAssertTrue(holds, "\(name); painted\n\(painted)")
            return
        }
        if unmet[id] == nil {
            tearDownOnMain { [weak self] in
                XCTAssertTrue(self?.unmet[id] == true,
                              "\(id): main meets the row: delete the mark ([differs: native] in its code_differs)\n\(painted)")
            }
        }
        unmet[id] = unmet[id] == true || !holds
    }

    // MARK: - Reading the faces

    /// The strings the widget paints, one entry each, recorded while the view draws. Text read back from a PDF joins
    /// a caption and the number beside it into one line.
    private func painted(_ scene: Scene) throws -> [String] { try painted(scene.view) }

    private func painted(_ view: DockInstrumentView) throws -> [String] {
        let image = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        let strings = view.teStringsPaintedForChecks { view.cacheDisplay(in: view.bounds, to: image) }
        XCTAssertFalse(strings.isEmpty, "the widget painted text")
        lastPainted = strings.map { plain($0) }.filter { !$0.isEmpty }
        return lastPainted
    }

    private func card(_ scene: Scene) throws -> DockCardContent {
        let row = try WidgetTableRow.cardRow(scene.id, in: scene.surface)
        return try XCTUnwrap(scene.app.composition.dock.cardContent(for: row.memberId, at: now), scene.id)
    }

    private func text(_ card: DockCardContent) -> String {
        ([card.name, card.plan, card.sourceAndAge, card.stateLabel, card.actionLabel, card.teLegend?.quota ?? "", card.teLegend?.time ?? ""]
            + card.rows.flatMap { [$0.label, $0.value, $0.detail] }).joined(separator: "\n")
    }

    private func sliver(_ scene: Scene) throws -> DockSliverView {
        let host = scene.app.composition.dock
        XCTAssertEqual(host.edgePresentation?.state, .sliver)
        let size = try XCTUnwrap(host.edgePresentation?.placement).sliverFrame.size
        return try host.prepareSliver(size: size)
    }

    // MARK: - Scenes

    private enum Period { case fiveHour, week, month }

    private struct Window {
        let period: Period
        let left: Double?
        let resetIn: TimeInterval?
        let full: Bool
        init(_ period: Period, left: Double? = nil, resetIn: TimeInterval? = nil, full: Bool = false) {
            self.period = period; self.left = left; self.resetIn = resetIn; self.full = full
        }
    }

    private struct Sub {
        var name: String
        var plan = "Pro"
        var windows: [Window]
        var state = "fresh"
        var value = "current"
        var age: TimeInterval = 120
        var failure: String? = nil
        var consent = "allowed"
        /// The estimate for the first window.
        var runOutIn: TimeInterval? = nil
        var lasting = false
        var running = 0
        var reserveIn: TimeInterval? = nil
        /// A prepaid API account's wallet, in yuan.
        var balance: Double? = nil
        var walletAge: TimeInterval? = nil
        /// A retained window can predate the account's latest update.
        var windowAge: TimeInterval? = nil
        /// A second account of the row above.
        var sameRow = false
    }

    @MainActor private struct Scene {
        let id: String
        let rows: WireRowsSnapshot
        let surface: WireSurface
        let app: EngineDockMenuApplication
        var view: DockInstrumentView { app.composition.dock.dockView }
    }

    private func withoutObservation(_ rows: WireRowsSnapshot) throws -> WireRowsSnapshot {
        try edited(rows, sequence: rows.sequence + 1) { _, account in account.removeValue(forKey: "observedAt") }
    }

    /// The rows with the first tool row and its first account edited; `listing` then replaces the accounts it lists.
    private func edited(_ rows: WireRowsSnapshot, sequence: UInt64,
                        _ edit: (inout [String: Any], inout [String: Any]) -> Void,
                        listing: (([[String: Any]]) -> [[String: Any]])? = nil) throws -> WireRowsSnapshot {
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var tools = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(tools[0]["accounts"] as? [[String: Any]])
        edit(&tools[0], &accounts[0])
        tools[0]["accounts"] = listing?(accounts) ?? accounts
        projection["rows"] = tools
        root["projection"] = projection
        root["sequence"] = sequence
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func ref(_ index: Int) -> String { String(format: "%016x", index + 1) }

    private func windowID(_ period: Period) -> String {
        switch period {
        case .fiveHour: return "session:18000:main:main"
        case .week: return "weekly:604800:main:main"
        case .month: return "monthly:2592000:main:main"
        }
    }

    private func snapshot(_ subs: [Sub], unread: Int = 0, later: Int = 0) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let rowTemplate = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let accountTemplate = try XCTUnwrap((rowTemplate["accounts"] as? [[String: Any]])?.first)
        let windowTemplate = try XCTUnwrap((accountTemplate["windows"] as? [[String: Any]])?.first)
        let formatter = ISO8601DateFormatter()
        func stamp(_ offset: TimeInterval) -> String { formatter.string(from: now.addingTimeInterval(offset)) }
        let refresh: [String: Any] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"],
                                      "availableAt": NSNull(), "disabledReason": NSNull()]
        let stale: [String: Any] = ["code": "stale_reading",
                                    "text": ["en": "A retained reading is shown", "zh": "正在显示保留的旧读数"]]
        var rows: [[String: Any]] = [], forecasts: [[String: Any]] = [], records: [[String: Any]] = []
        for (index, sub) in subs.enumerated() {
            let observed = -sub.age
            var account = accountTemplate
            for key in ["quotaDisplay", "nextChangeAt", "activity", "resetCards", "today",
                        "refreshNotBefore", "sourceDetail", "widgetRefill"] {
                account.removeValue(forKey: key)
            }
            account["credits"] = NSNull()
            account["subscriptionRef"] = ref(index); account["accountLocator"] = ref(index)
            account["route"] = "runtime_rpc"; account["valueState"] = sub.value
            account["plan"] = ["id": sub.plan.lowercased(), "name": ["en": sub.plan, "zh": sub.plan]]
            account["lastFailure"] = NSNull()
            if let failure = sub.failure { account["lastFailure"] = ["code": failure, "at": stamp(-60)] }
            account["observedAt"] = NSNull()
            if sub.value != "none" { account["observedAt"] = stamp(observed) }
            let firstReset = sub.windows.first?.resetIn
            switch sub.value {
            case "current": account["freshUntil"] = "2099-01-01T00:00:00Z"
            case "retained": account["freshUntil"] = stamp(firstReset ?? 3_600)
            default: account["freshUntil"] = NSNull()
            }
            account["windows"] = sub.windows.map { spec -> [String: Any] in
                var window = windowTemplate
                for key in ["modelScope", "displayUntil", "displayEnds", "nextChangeAt", "expiresAt", "source"] {
                    window.removeValue(forKey: key)
                }
                for key in ["remainingPercent", "resetsAt", "observedAt", "validUntil"] { window[key] = NSNull() }
                window["id"] = windowID(spec.period); window["poolKey"] = "main"
                switch spec.period {
                case .fiveHour:
                    window["role"] = "session"; window["durationSeconds"] = 18_000; window["limitKey"] = "five_hour"
                    window["label"] = ["en": "5 hours", "zh": "5 小时"]
                case .week:
                    window["role"] = "weekly"; window["durationSeconds"] = 604_800; window["limitKey"] = "weekly"
                    window["label"] = ["en": "Weekly", "zh": "每周"]
                case .month:
                    window["role"] = "monthly"; window["durationSeconds"] = 2_592_000; window["limitKey"] = "monthly"
                    window["label"] = ["en": "Monthly", "zh": "每月"]
                }
                window["current"] = sub.value == "current"
                if let left = spec.left {
                    window["remainingPercent"] = left
                    window["observedAt"] = stamp(-(sub.windowAge ?? sub.age))
                    // Without a stated reset the reading is good while the account is fresh.
                    window["validUntil"] = spec.resetIn.map { stamp($0) } ?? "2099-01-01T00:00:00Z"
                }
                if let resetIn = spec.resetIn { window["resetsAt"] = stamp(resetIn) }
                if spec.full { window["full"] = true }
                return window
            }
            if sub.running > 0 {
                account["today"] = ["observedOutputTokens": 6_800_000, "runningSessions": sub.running,
                                    "bindingBasis": "source-wide-current-binding"]
            }
            if let reserveIn = sub.reserveIn {
                let expiry = stamp(reserveIn)
                account["resetCards"] = ["state": "complete", "count": 1, "earliestExpiresAt": expiry,
                                         "items": [["id": String(repeating: "a", count: 64), "expiresAt": expiry]],
                                         "truncated": false,
                                         "sources": [["source": "codex-account", "observedAt": stamp(observed)]]]
            }
            if let balance = sub.balance {
                account["kind"] = "api"; account["route"] = "api_key_api"
                account["credits"] = ["balance": balance, "unit": "money", "currency": "CNY",
                                      "observedAt": stamp(-(sub.walletAge ?? sub.age))]
            }
            if sub.sameRow, var previous = rows.popLast() {
                var accounts = previous["accounts"] as? [[String: Any]] ?? []
                accounts.append(account)
                previous["accounts"] = accounts
                rows.append(previous)
                continue
            }
            let rowID = "row\(index)"
            var row = rowTemplate
            row.removeValue(forKey: "quotaDisplay"); row.removeValue(forKey: "refreshNotBefore")
            row["id"] = rowID; row["order"] = index + 1; row["vendorKey"] = "openai"
            row["name"] = ["en": sub.name, "zh": sub.name]; row["consent"] = sub.consent
            row["surfaces"] = ["dock", "menu", "settings"]; row["state"] = sub.state
            if sub.state == "fresh" {
                let code = sub.balance == nil ? "ok" : "usage_not_reported"
                row["reason"] = ["code": code, "text": ["en": "Synthetic reading", "zh": "合成读数"]]
                row["nextStep"] = NSNull(); row["expiresAt"] = "2099-01-01T00:00:00Z"
                row["stateAfterExpiry"] = ["state": "stale", "reason": stale, "nextStep": NSNull()]
            } else {
                let code = sub.failure ?? (sub.state == "stale" ? "stale_reading" : "consent_required")
                row["reason"] = ["code": code, "text": ["en": "Synthetic reason", "zh": "合成原因"]]
                row["nextStep"] = refresh; row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
            }
            // A denied or unset tool carries no account (the producer's and the decoder's rule). With one, the row is
            // invalid and the host draws no cell at all.
            row["accounts"] = sub.consent == "allowed" ? [account] : []
            rows.append(row)
            if let runOutIn = sub.runOutIn, let first = sub.windows.first {
                forecasts.append(["source": rowID, "subscriptionRef": ref(index), "windowId": windowID(first.period),
                                  "runsOutAt": stamp(runOutIn), "pace": "tight", "basis": "recent-rate",
                                  "observedAt": stamp(observed)])
            }
            if sub.lasting {
                for window in sub.windows {
                    forecasts.append(["source": rowID, "subscriptionRef": ref(index), "windowId": windowID(window.period),
                                      "runsOutAt": NSNull(), "pace": "on_track", "basis": "none", "observedAt": stamp(observed)])
                }
            }
        }
        if unread > 0, let row = rows.first, let first = subs.first?.windows.first {
            records = (0..<unread).map { number -> [String: Any] in
                ["id": String(repeating: number == 0 ? "a" : "b", count: 32), "source": row["id"] ?? "row0",
                 "subscriptionRef": ref(0), "windowId": windowID(first.period), "severity": "critical",
                 "expiresAt": "2099-01-01T00:00:00Z"]
            }
        }
        projection["rows"] = rows; projection["forecasts"] = forecasts; projection["resetEvents"] = []
        projection["unread"] = ["records": records]
        root["projection"] = projection
        root["sequence"] = ((root["sequence"] as? Int) ?? 1) + later
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    /// The table examples and wallet regression vary the readings independently of the shared engine scenes.
    private func launch(_ subs: [Sub], language: SettingsLanguage, card: String) async throws -> Scene {
        try await launch(subs, language: language, answering: try teHoverCard(card))
    }

    private func launch(_ subs: [Sub], language: SettingsLanguage, answering card: WireSurfaceCard) async throws -> Scene {
        let rows = try snapshot(subs)
        let row = try XCTUnwrap(rows.projection.rows.first)
        let answer = try teCardRow(card, id: ref(0), tool: row.id)
        return try await launch("example", rows: rows, finished: nil, language: language, autoHide: false, supplied: answer)
    }

    /// Install the engine's answer for the same rows, as a language change also does.
    private func answer(_ scene: Scene, with row: WireSurfaceRow) {
        let composition = scene.app.composition
        composition.contentProvider.surfaceRows = { [row] }
        let language = composition.language
        composition.setLanguage(language == "en" ? "zh" : "en")
        composition.setLanguage(language)
    }

    /// Deliver the projection and the surface together, with the clock shifted to the test instant.
    private func launch(_ id: String, language: SettingsLanguage, autoHide: Bool = false,
                        nativePanel: Bool = false,
                        initialRows: WireRowsSnapshot? = nil, seen: DockSeenSubscriptionsStore? = nil) async throws -> Scene {
        let name = try WidgetTableRow.scene(id)
        let (rows, finished) = try WidgetTableRow.live(name, at: now)
        let supplied = try initialRows.map { _ in
            try teUndated(try XCTUnwrap(finished.widget.rows.first { $0.kind == .subscription }))
        }
        let scene = try await launch(id, rows: initialRows ?? rows, finished: finished, language: language, autoHide: autoHide,
                                     nativePanel: nativePanel, supplied: supplied, seen: seen)
        // The saved dates become available only after the engine has named its consent scope.
        if let supplied, seen?.savedReads[supplied.memberId] != nil {
            let row = try XCTUnwrap(finished.widget.rows.first { $0.memberId == supplied.memberId })
            answer(scene, with: row)
        }
        return scene
    }

    private func launch(_ id: String, rows: WireRowsSnapshot, finished: WireSurfaces?,
                        language: SettingsLanguage, autoHide: Bool, nativePanel: Bool = false,
                        supplied: WireSurfaceRow? = nil,
                        seen: DockSeenSubscriptionsStore? = nil) async throws -> Scene {
        let shown = finished?.widget.rows.filter { $0.kind == .subscription }.map(\.memberId) ?? []
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("state-table-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { preferences in
            preferences.autoHide = autoHide; preferences.showDock = true; preferences.language = language
            preferences.size = .medium; preferences.motion = .on
            preferences.subscriptions = DockSubscriptionPreferences(order: shown)
            // The normal scene has a run-out mark. Exercise the bare state with strip alerts off.
            if id == "strip-keyboard-focus" { preferences.sliverAlert = false }
            // The strip-label row uses the short name for the scene's Claude Code subscription.
            if id == "strip-label", nativePanel, let claude = finished?.widget.rows.first(where: { $0.name.en == "Claude Code" }) {
                preferences.subscriptionSettings[claude.memberId] = SubscriptionSetting(alias: "Claude")
            }
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let clock = StateTableClock(wall: now), timer = StateTableTimer()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: nativePanel, cockpitEntryEnabled: nativePanel,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock.wall },
            deadlineElapsed: { clock.elapsed }, deadlineScheduling: timer,
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        tearDownOnMain { app.composition.dock.close(); await app.composition.stop() }
        if let seen {
            // As the live app installs the record of subscriptions read on this Mac.
            app.composition.contentProvider.seenSubscriptions = seen
            let binding = SeenSubscriptionsBinding(store: app.composition.store, seen: seen)
            tearDownOnMain { binding.stop() }
        }
        if finished != nil { app.composition.dock.teStatedRowsForChecks = nil }
        if let supplied { app.composition.contentProvider.surfaceRows = { [supplied] } }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        if let finished {
            let expected = finished.widget.rows.map { language == .english ? $0.spoken.en : $0.spoken.zh }
            for _ in 0..<500 where dock.dockView.teTilesForChecks.map(\.spoken) != expected {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(dock.dockView.teTilesForChecks.map(\.spoken), expected, id)
        }
        clock.elapsed += 0.5; clock.wall.addTimeInterval(0.5); timer.fireIfDue(clock.elapsed)
        app.composition.dock.refreshPresence()
        app.composition.dock.interactionControllerForChecks?.refresh()
        return Scene(id: id, rows: rows, surface: finished?.widget ?? WireOfflineSurfaces.loading.widget, app: app)
    }
}

extension DockCardView {
    /// The actual fields, including a separate badge or last-success line and grouped reserve rows.
    var paintedLinesForChecks: String {
        let fields = subviews.flatMap { [$0] + $0.subviews }.compactMap { $0 as? NSTextField }
        return fields.filter { !$0.isHidden && !$0.stringValue.isEmpty }
            .map { $0.stringValue }.joined(separator: "\n")
    }
}

@MainActor private final class StateTableClock {
    var wall: Date
    var elapsed = 10.0
    init(wall: Date) { self.wall = wall }
}

@MainActor private final class StateTableTimer: DockEdgeScheduling {
    var deadline: Double?, action: (@MainActor () -> Void)?
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {
        self.deadline = deadline; self.action = action
    }
    func cancel() { deadline = nil; action = nil }
    func fireIfDue(_ now: Double) {
        if let deadline, now >= deadline { let saved = action; cancel(); saved?() }
    }
}
