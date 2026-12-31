// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Issue #3020: the native widget, its hover card and the auto-hide strip, put into states of
/// desktop/tests/shared/states/widget.json through the normal entry (real store, real provider, real host). The words
/// are read from the table. A table may go ahead of the code: a row whose code_differs ends in "[differs: native]" must
/// then fail in one of its comparisons, and a test that meets such a row in full is red until the tag is deleted. The
/// table is the only place that says so (#3357). A new row without a scene here says "no scene yet" in code_differs.
/// The Glance's table, glance.json, is not judged here: TEGlanceFaceTests draws the native face over the scenes its rows
/// name (desktop/tests/shared/glance-scenes.json). Headless: no window.
/// Reference: Pulse (qunqin24/Pulse) for the ring, the hover card and the auto-hide strip.
@MainActor final class WidgetStateTableTests: XCTestCase {
    /// A Wednesday at 10:40 local time. The lost sign-in scene last succeeded three days earlier, on December 18.
    private let now: Date = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar.date(from: DateComponents(year: 2039, month: 12, day: 21, hour: 10, minute: 40))!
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
        "tile-no-consent", "tile-overage", "tile-prepaid", "tile-monthly-only", "widget-one", "widget-many",
        "widget-overflow", "widget-twins", "widget-none", "widget-reading", "card-current", "card-all-windows",
        "widget-all-hidden", "card-reserve", "card-run-out", "card-used-up", "card-used-up-unknown", "card-old",
        "card-failed-no-action-kept", "card-failed-must-act-kept", "card-failed-must-act-no-reading", "card-overage",
        "card-monthly-only", "card-prepaid", "card-suppressed", "strip-keyboard-focus", "strip-run-out",
        "strip-used-up", "strip-failed", "strip-old", "strip-unread", "strip-label", "a11y-cell", "a11y-cell-states",
    ]

    private static let leftOut: [String: String] = [
        "tile-peak": "pixels only; the table gives no words",
        "tile-announced-reset": "the row asks for no words",
        "tile-refill": "motion only",
        "tile-running": "lamp only",
        "tile-orange-line": "pixels only, with the Deck open",
        "key-unread": "lamp colour only",
        "card-peak": "peak facts come from a publication this fixture does not load",
        "card-permission-system": "the fixture has no file permission failure",
        "card-permission-keychain": "the fixture has no Keychain permission failure",
        "card-announced-reset": "needs a publication-backed reset event",
        "card-confirmed-reset": "the table gives a time placeholder",
        "card-reset-on-account": "the table gives a time placeholder; DesignCapture3051 checks the rendered words",
        "card-arrived-reset": "the shared native scenes lack both announced and confirmed account arrivals",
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
            let current = try await launch("card-current", language: language)
            let currentCard = try card(current)
            let value = try WidgetTableRow.cardRow(current.id, in: current.surface).card?.windows.first?.value.en
            XCTAssertTrue(currentCard.rows.contains { $0.value == (value ?? "") + "%" })
            check("card-current", language,
                  try contains(text(currentCard), "card-current", language))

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
            check("card-monthly-only", language,
                  try contains(text(try card(monthly)), "card-monthly-only", language))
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
            XCTAssertTrue(try contains(text(overCard), "card-overage", language))
            // The overage line stands on its own.
            let headline = overCard.rows.first?.value ?? ""
            check("card-overage", language,
                  try parts("card-overage", language).joined().contains(headline))

            let wallet = try await launch("card-prepaid", language: language)
            let walletCard = try card(wallet)
            let balance = try XCTUnwrap(wallet.surface.rows.first?.card?.balance.en)
            XCTAssertTrue(text(walletCard).contains(balance))
            check("card-prepaid", language, try contains(text(walletCard), "card-prepaid", language))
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
            for (id, sub) in [("card-current", weekly), ("card-monthly-only", monthly),
                              ("card-all-windows", several), ("card-prepaid", wallet)] {
                let scene = try await launch([sub], language: language)
                let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
                let fields = text(content).components(separatedBy: "\n").map { plain($0) }
                if id == "card-all-windows" {
                    let names = try parts(id, language)[0]
                    XCTAssertEqual(content.rows.filter { $0.id.hasPrefix("quota:") }.map(\.label), names)
                    check(id, language, try contains(text(content), id, language), card: try render(content))
                }
                for alternatives in try parts(id, language) {
                    XCTAssertTrue(alternatives.contains { word in
                        let expected = word.components(separatedBy: " · ").first ?? word
                        return fields.contains { $0.contains(plain(expected)) }
                    }, id)
                }
                if let reset = sub.windows.first?.resetIn, sub.lasting {
                    let date = now.addingTimeInterval(reset)
                    let time = TEWidgetCardWords.resetClock(date, now: now, chinese: language == .chinese)
                    XCTAssertTrue(fields.contains { $0.hasSuffix(plain(time)) })
                }
            }
        }
    }

    /// #2645: each window's row name is drawn whole at ten points in the approved 34 pt column. The window in the
    /// headline has no row, so two readings are needed to draw all three names.
    func testWindowRowNamesFitTheirColumnAtTenPoints() async throws {
        for language in languages {
            var drawn = Set<String>()
            for (fiveHour, week) in [(0.0, 40.0), (40.0, 0.0)] {
                let scene = try await launch([Sub(name: "Codex", windows: [
                    .init(.fiveHour, left: fiveHour, resetIn: 7_200), .init(.week, left: week, resetIn: 367_200),
                    .init(.month, left: 50, resetIn: 1_040_400),
                ])], language: language)
                let host = scene.app.composition.dock
                try presentSyntheticHostCard(host, id: ref(0))
                let labels = host.card.subviews.compactMap { $0 as? NSTextField }.filter {
                    $0.accessibilityIdentifier().hasPrefix("dock.card.text.row.quota:")
                        && $0.accessibilityIdentifier().hasSuffix(".label")
                }
                XCTAssertEqual(labels.count, 2)
                for label in labels {
                    XCTAssertEqual(label.font?.pointSize, 10)
                    XCTAssertLessThanOrEqual(label.attributedStringValue.size().width, 34, label.stringValue)
                    let id = String(label.accessibilityIdentifier().dropFirst("dock.card.text.".count))
                    XCTAssertEqual(host.card.teLinesForChecks(id).map(\.text), [label.stringValue])
                    drawn.insert(label.stringValue)
                }
            }
            XCTAssertEqual(drawn, Set(try parts("card-all-windows", language)[0]))
        }
    }

    /// #2645: a monthly-only card says when it resets, with the local date, on one full line under the headline.
    func testMonthlyResetOccupiesOneFullLineUnderTheHeadline() async throws {
        for language in languages {
            let english = language == .english
            for hours in [288, 407] {
                let window = Window(.month, left: 60, resetIn: TimeInterval(hours * 3600))
                let scene = try await launch([Sub(name: "Codex", windows: [window], lasting: true)], language: language)
                let host = scene.app.composition.dock
                let content = try XCTUnwrap(host.cardContent(for: ref(0), at: now))
                let quota = content.rows.filter { $0.id.hasPrefix("quota:") }
                XCTAssertEqual(quota.map(\.label), [english ? "Month" : "月额"])
                XCTAssertEqual(content.rows.first { $0.id == "te.conclusion" }?.value,
                               english ? "Monthly lasts to its reset" : "月额度够用到下次重置")
                try presentSyntheticHostCard(host, id: ref(0))
                let fields = host.card.subviews.compactMap { $0 as? NSTextField }
                func line(_ id: String) throws -> NSTextField {
                    try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id })
                }
                let headline = try line("te.conclusion"), reset = try line("te.basis")
                let duration = english ? (hours == 288 ? "12d" : "16d 23h") : (hours == 288 ? "12天" : "16天23时")
                let date = TEWidgetCardWords.resetClock(now.addingTimeInterval(TimeInterval(hours * 3600)), now: now,
                                                        chinese: !english)
                XCTAssertEqual(reset.stringValue, (english ? "resets in \(duration)" : "\(duration)后恢复") + " · " + date)
                XCTAssertEqual(host.card.teLinesForChecks("te.basis").map(\.text), [reset.stringValue])
                XCTAssertEqual(reset.frame.width - 4, 212)
                XCTAssertLessThanOrEqual(try XCTUnwrap(host.card.teLinesForChecks("te.basis").first).width, 212)
                let resetBaseline = reset.frame.minY + reset.firstBaselineOffsetFromTop
                let headlineBaseline = headline.frame.minY + headline.firstBaselineOffsetFromTop
                XCTAssertEqual(resetBaseline - headlineBaseline, 18, accuracy: 0.5)
                XCTAssertEqual(fields.filter { $0.stringValue.contains(duration) }.count, 1)
                XCTAssertNil(dockCardText("row.quota:" + windowID(.month) + ".detail", in: host.card))
            }
        }
    }

    /// #2645: a monthly window that runs out early says when it is back on one line, and the legend keeps the figures.
    func testMonthlyRunOutBasisFitsOnOneLine() async throws {
        for language in languages {
            let english = language == .english
            let window = Window(.month, left: 60, resetIn: 288 * 3600)
            let scene = try await launch([Sub(name: "Codex", windows: [window], runOutIn: 240 * 3600)], language: language)
            XCTAssertNotNil(scene.view.presentedReadingsForChecks[ref(0)]?.widgetRunOutAt)
            let host = scene.app.composition.dock
            try presentSyntheticHostCard(host, id: ref(0))
            let basis = english ? "Back in 12d" : "12天后恢复"
            XCTAssertEqual(dockCardText("te.basis", in: host.card), basis)
            XCTAssertEqual(host.card.teLinesForChecks("te.basis").map(\.text), [basis])
            XCTAssertLessThanOrEqual(try XCTUnwrap(host.card.teLinesForChecks("te.basis").first).width, 212)
            XCTAssertEqual(dockCardText("legend.quota", in: host.card), english ? "quota left 60%" : "额度剩 60%")
            XCTAssertEqual(dockCardText("legend.time", in: host.card), english ? "time left 40%" : "本周期时间剩 40%")
        }
    }

    func testOldAndRetainedWalletsKeepTheWarningAndReadingTime() async throws {
        for language in languages {
            let english = language == .english
            let cases: [(Sub, String)] = [
                (Sub(name: "Wallet", windows: [], balance: 12.5, walletAge: 600),
                 english ? "read 10 min ago" : "10 分钟前读到"),
                (Sub(name: "Wallet", windows: [], state: "stale", value: "retained", age: 1_500, balance: 12.5),
                 english ? "read 25 min ago" : "25 分钟前读到"),
                (Sub(name: "Wallet", windows: [], state: "failed", value: "retained", age: 4_800,
                     failure: "network", balance: 12.5), "09:20")
            ]
            for (sub, age) in cases {
                let scene = try await launch([sub], language: language)
                let content = try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(0), at: now))
                let heading = try XCTUnwrap(content.rows.first { $0.id == "te.conclusion" })
                XCTAssertTrue(heading.value.contains("12.50"))
                XCTAssertTrue(heading.value.hasSuffix(english ? " Wallet balance" : " 钱包余额"))
                let warning = english ? "Last known reading" : "上次读数"
                XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, warning + " · " + age)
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
                XCTAssertTrue(fields.contains { $0.stringValue == warning + " · " + age })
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
                check(id, language, try contains(text(kept), id, language, clock: (sample, expected)), card: view)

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
            check(gone.id, language, try contains(text(lost), gone.id, language), card: lostView)
        }
    }

    func testFailedCardTimesTheKeptWindowRatherThanTheAccountOrAttempt() async throws {
        let sub = Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 3600)],
                      state: "stale", value: "retained", age: 20 * 60, failure: "network", windowAge: 70 * 60)
        let scene = try await launch([sub], language: .english)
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

    func testStripSpokenLabelsAndReveal() async throws {
        for language in languages {
            for id in ["strip-keyboard-focus", "strip-run-out", "strip-used-up", "strip-failed", "strip-unread", "strip-label"] {
                let scene = try await launch(id, language: language, autoHide: true)
                let strip = try sliver(scene)
                // #2859: the strip has monochrome marks only, so the state is in the mark's kind, not in a colour.
                XCTAssertTrue(strip.quotaSegmentColorRolesForChecks.isEmpty, id)
                if id == "strip-run-out" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.runsOut]) }
                if id == "strip-used-up" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.usedUp, .usedUp, .usedUp]) }
                let label = plain(strip.accessibilityLabel() ?? "")
                XCTAssertFalse(label.isEmpty)
                let holds = try contains(label, id, language)
                // The strip is spoken as Quota Bar, the table says Widget (#3051). The unread count reaches the widget
                // through the status item, which this setup does not install.
                check(id, language, holds && (id != "strip-keyboard-focus" || strip.acceptsFirstResponder))
                XCTAssertTrue(strip.accessibilityPerformPress(), id)
                XCTAssertEqual(scene.app.composition.dock.edgePresentation?.state, .expanded, id)
            }
            let old = try await launch("strip-old", language: language, autoHide: true)
            check("strip-old", language,
                  try sliver(old).quotaSegmentColorRolesForChecks.allSatisfy { $0.quotaRole == nil })
            XCTAssertEqual(try sliver(old).teStrip?.marks, [], "an old reading has no mark")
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
                          clock: (sample: String, shifted: String)? = nil) throws -> Bool {
        let pieces = haystack.components(separatedBy: "\n").map { plain($0) }
        return try parts(id, language).allSatisfy { alternatives in
            alternatives.contains { word in
                let expected = clock.map { word.replacingOccurrences(of: $0.sample, with: $0.shifted) } ?? word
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
            addTeardownBlock { @MainActor [weak self] in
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
    private func launch(_ subs: [Sub], language: SettingsLanguage) async throws -> Scene {
        let rows = try snapshot(subs)
        return try await launch("example", rows: rows, finished: nil, language: language, autoHide: false)
    }

    /// Deliver the projection and the surface together, with the clock shifted to the test instant.
    private func launch(_ id: String, language: SettingsLanguage, autoHide: Bool = false) async throws -> Scene {
        let name = try WidgetTableRow.scene(id)
        let (rows, finished) = try WidgetTableRow.live(name, at: now)
        return try await launch(id, rows: rows, finished: finished, language: language, autoHide: autoHide)
    }

    private func launch(_ id: String, rows: WireRowsSnapshot, finished: WireSurfaces?,
                        language: SettingsLanguage, autoHide: Bool) async throws -> Scene {
        let shown = finished?.widget.rows.filter { $0.kind == .subscription }.map(\.memberId) ?? []
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("state-table-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { preferences in
            preferences.autoHide = autoHide; preferences.showDock = true; preferences.language = language
            preferences.size = .medium; preferences.motion = .on
            preferences.subscriptions = DockSubscriptionPreferences(order: shown)
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let clock = StateTableClock(wall: now), timer = StateTableTimer()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock.wall },
            deadlineElapsed: { clock.elapsed }, deadlineScheduling: timer,
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        addTeardownBlock { @MainActor in app.composition.dock.close(); await app.composition.stop() }
        if finished != nil { app.composition.dock.teStatedRowsForChecks = nil }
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
