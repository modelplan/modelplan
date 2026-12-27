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
/// name (desktop/tests/shared/glance-scenes.json). Headless: no window.
/// Reference: Pulse (qunqin24/Pulse) for the ring, the hover card and the auto-hide strip.
@MainActor final class WidgetStateTableTests: XCTestCase {
    /// Wednesday 2037-12-23 10:40 local time, so the table's clock texts and weekdays are true.
    private let now: Date = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar.date(from: DateComponents(year: 2037, month: 12, day: 23, hour: 10, minute: 40))!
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
        "tile-paid-api", "widget-all-hidden", "card-reserve", "card-run-out", "card-used-up", "card-used-up-unknown", "card-old",
        "card-failed-no-action-kept", "card-failed-must-act-kept", "card-failed-must-act-no-reading", "card-overage",
        "card-monthly-only", "card-prepaid", "card-suppressed", "strip-keyboard-focus", "strip-run-out",
        "strip-used-up", "strip-failed", "strip-old", "strip-unread", "strip-label", "a11y-cell", "a11y-cell-states",
    ]

    private static let leftOut: [String: String] = [
        "card-paid-api": "no wire field brings today's spend to the native widget",
        "tile-peak": "pixels only; the table gives no words",
        "tile-announced-reset": "the row asks for no words",
        "tile-refill": "motion only",
        "tile-running": "lamp only",
        "tile-orange-line": "pixels only, with the Deck open",
        "key-unread": "lamp colour only",
        "card-peak": "peak facts come from a publication this fixture does not load",
        "card-permission-system": "the sentence is the engine's reason text; a fixture would feed the words it checks",
        "card-permission-keychain": "the sentence is the engine's reason text; a fixture would feed the words it checks",
        "card-announced-reset": "needs a publication-backed reset event",
        "card-confirmed-reset": "the table gives a time placeholder",
        "card-reset-on-account": "the table gives a time placeholder; DesignCapture3051 checks the rendered words",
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

    /// #3272: a tile draws the engine's row, so its words are checked on the engine's own scenes. Where the table's
    /// example has another figure than the scene, that figure alone is replaced.
    private func scene(_ name: String, _ figures: [(String, String)] = []) throws -> WireSurface {
        var json = String(decoding: try JSONEncoder().encode(teWidgetScene(name)), as: UTF8.self)
        for (old, new) in figures {
            XCTAssertTrue(json.contains(old), "\(name) has \(old)")
            json = json.replacingOccurrences(of: old, with: new)
        }
        return try JSONDecoder().decode(WireSurface.self, from: Data(json.utf8))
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
            let current = try painted(scene("normal"), language) + painted(scene("week_and_month"), language)
            check("tile-current-s-m", language, try allLines(current, "tile-current-s-m", language))
            let checks: [(String, WireSurface, CGFloat)] = try [
                ("tile-current-l", scene("eight"), 64), ("tile-run-out", scene("normal"), 56),
                ("tile-used-up", scene("used_up"), 56), ("tile-used-up-unknown", scene("used_up_unknown"), 56),
                ("tile-old", scene("old"), 56), ("tile-overage", scene("paid_use"), 56), ("tile-counted-used", scene("counted_used"), 56),
                ("tile-failed-must-act-kept-reading", scene("unreadable", [("\"64\"", "\"34\"")]), 56),
                ("tile-prepaid", scene("eight", [("$18.46", "¥12.50")]), 56),
                ("tile-monthly-only", scene("months", [("13", "12")]), 64),
                ("widget-twins", scene("twins", [("\"200\"", "\"Max\""), ("\"100\"", "\"Pro\"")]), 56),
                ("widget-all-hidden", scene("all_hidden"), 56),
            ]
            for (id, surface, side) in checks {
                let lines = try painted(surface, language, side: side)
                let holds = try id == "widget-twins" ? contains(lines.joined(separator: "\n"), id, language) : allLines(lines, id, language)
                check(id, language, holds)
            }
            let spent = try painted(scene("spent_today"), language).joined(separator: "\n")
            check("tile-paid-api", language, try contains(spent, "tile-paid-api", language))
        }
    }

    func testFailedAndUnallowedCells() async throws {
        let healthy = Sub(name: "Alpha", windows: [.init(.week, left: 62, resetIn: 367_200)])
        for language in languages {
            // The engine keeps the tile of a subscription that was read before (cli/internal/surfaces, #3272), also where
            // the native readings have nothing for it.
            let lost = try await launch([healthy, Sub(name: "Beta", windows: [.init(.week)], state: "failed",
                                                      value: "none", failure: "login_expired")], language: language,
                                        readBefore: [healthy, Sub(name: "Beta", windows: healthy.windows)],
                                        finished: try engineWidget([
                                            engineTile(ref(0), .normal, label: ("周", "wk"), value: ("62", "62"), unit: ("%", "%"),
                                                       lit: 8, spoken: ("Alpha", "Alpha")),
                                            engineTile(ref(1), .unreadable, label: ("读不到", "No data"), value: ("—", "—"),
                                                       mark: .question, needsUser: true, spoken: ("Beta，读不到", "Beta, can't read")),
                                        ]))
            for _ in 0..<500 where lost.view.teTilesForChecks.count != 2 || lost.view.teTilesForChecks.last?.strip != .unreadable {
                try await Task.sleep(for: .milliseconds(10))
            }
            check("tile-failed-must-act-no-reading", language,
                  try allLines(try painted(lost), "tile-failed-must-act-no-reading", language))

            let silent = try await launch([healthy, Sub(name: "Beta", windows: [.init(.week)], state: "failed",
                                                        value: "none", failure: "network")], language: language)
            XCTAssertNotNil(silent.view.presentedReadingsForChecks[ref(0)])
            check("tile-failed-nothing-to-show", language,
                  silent.view.presentedReadingsForChecks[ref(1)] == nil)

            let unallowed = try await launch([healthy, Sub(name: "Beta", windows: [.init(.week)], state: "needs_consent",
                                                           value: "none", consent: "unset")], language: language)
            XCTAssertNotNil(unallowed.view.presentedReadingsForChecks[ref(0)])
            // The tool has no account and so no ref of its own: the allowed tool's cell must be the only one.
            check("tile-no-consent", language, Array(unallowed.view.presentedReadingsForChecks.keys) == [ref(0)])
        }
    }

    // MARK: - Widget as a whole

    func testHowManyCellsTheWidgetShows() async throws {
        for language in languages {
            let one = try await launch([Sub(name: "Alpha", windows: [.init(.week, left: 62, resetIn: 367_200)])],
                                       language: language)
            XCTAssertEqual(one.view.presentedReadingsForChecks.count, 1)
            let oneWords = try painted(one).joined()
            check("widget-one", language, !oneWords.contains("—"))

            let many = try await launch([62.0, 41, 23].enumerated().map { index, left in
                Sub(name: "Sub\(index)", windows: [.init(.week, left: left, resetIn: 367_200)])
            }, language: language)
            check("widget-many", language, many.view.presentedReadingsForChecks.count == 3)

            let crowd = try await launch((0..<9).map { index in
                Sub(name: "Sub\(index)", windows: [.init(.week, left: 62, resetIn: 367_200)])
            }, language: language)
            let children = (crowd.view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let more = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.overflow" })
            XCTAssertEqual(more.accessibilityValue() as? String, "2")
            check("widget-overflow", language,
                  try contains(try painted(crowd).joined(separator: "\n"), "widget-overflow", language))
        }
    }

    func testNothingConnectedAndStillReading() async throws {
        for language in languages {
            let none = try await launch([], language: language)
            XCTAssertNotNil(try none.app.composition.dock.emptyCardContent(), "the widget is in its empty state")
            check("widget-none", language, try allLines(try painted(none), "widget-none", language))
            let emptyCard = try none.app.composition.dock.emptyCardContent()
            check("card-suppressed", language, emptyCard == nil)

            let busy = try await launch([], language: language, delivers: false)
            XCTAssertNotNil(try busy.app.composition.dock.emptyCardContent(), "the widget is in its empty state")
            check("widget-reading", language,
                  try allLines(try painted(busy), "widget-reading", language))
        }
    }

    // MARK: - Hover card

    func testCardsOfCurrentReadings() async throws {
        for language in languages {
            let current = try await launch([Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 367_200)])],
                                           language: language)
            let currentCard = try card(current, 0)
            XCTAssertTrue(currentCard.rows.contains { $0.value == "34%" })
            check("card-current", language,
                  try contains(text(currentCard), "card-current", language))

            let several = try await launch([Sub(name: "Codex", windows: [
                .init(.fiveHour, left: 0, resetIn: 7_200), .init(.week, left: 40, resetIn: 367_200),
                .init(.month, left: 50, resetIn: 1_040_400),
            ])], language: language)
            let severalCard = try card(several, 0)
            XCTAssertEqual(severalCard.rows.filter { $0.id.hasPrefix("quota:") }.count, 3)
            let month = try XCTUnwrap(severalCard.rows.first { $0.id == "quota:" + windowID(.month) })
            XCTAssertEqual(month.label, language == .english ? "Monthly" : "月额")
            // Every window has its name, not just one of the three.
            let fields = text(severalCard).components(separatedBy: "\n").map { plain($0) }
            let names = try parts("card-all-windows", language)[0]
            try presentSyntheticHostCard(several.app.composition.dock, id: ref(0))
            let view = several.app.composition.dock.card
            let labels = view.subviews.flatMap(\.subviews).compactMap { $0 as? NSTextField }
                .filter { $0.accessibilityIdentifier()?.hasPrefix("dock.card.text.row.quota:") == true
                    && $0.accessibilityIdentifier()?.hasSuffix(".label") == true }
            XCTAssertEqual(labels.map(\.stringValue).sorted(), names.sorted())
            for label in labels {
                XCTAssertEqual(label.font?.pointSize, 10)
                XCTAssertEqual(label.frame.width, 44)
                XCTAssertGreaterThanOrEqual(label.frame.width, label.intrinsicContentSize.width, label.stringValue)
            }
            let rest = try contains(text(severalCard), "card-all-windows", language)
            check("card-all-windows", language,
                  names.allSatisfy { fields.contains(plain($0)) } && rest)

            let held = try await launch([Sub(name: "Codex", windows: [.init(.week, left: 34, resetIn: 367_200)],
                                             reserveIn: 1_465_200)], language: language)
            let heldCard = try card(held, 0)
            let reserve = try XCTUnwrap(heldCard.rows.first { $0.id == "reserve" })
            // The card draws the count and the expiry as one line with a dot between them (#2088).
            check("card-reserve", language, try contains(
                reserve.label + "\n" + reserve.value + " · " + reserve.detail, "card-reserve", language))

            let early = try await launch([Sub(name: "Codex", windows: [.init(.week, left: 30, resetIn: 366_600)],
                                              runOutIn: 190_200)], language: language)
            XCTAssertNotNil(try reading(early, 0).widgetRunOutAt)
            check("card-run-out", language,
                  try contains(text(try card(early, 0)), "card-run-out", language))

            let monthly = try await launch([Sub(name: "Codex", windows: [.init(.month, left: 60, resetIn: 1_036_800)], lasting: true)],
                                           language: language)
            let monthlyCard = try card(monthly, 0)
            let quota = try XCTUnwrap(monthlyCard.rows.first { $0.id == "quota:" + windowID(.month) })
            XCTAssertEqual(quota.label, language == .english ? "Monthly" : "月额")
            XCTAssertEqual(quota.detail, "")
            let reset = try XCTUnwrap(monthlyCard.rows.first { $0.id == "te.monthlyReset" })
            XCTAssertTrue(reset.value.hasPrefix(language == .english ? "resets in 12d · " : "12天后恢复 · "))
            XCTAssertEqual(monthlyCard.rows.first?.value, language == .english ? "Monthly lasts to its reset" : "月额度够用到下次重置")
            XCTAssertEqual(monthlyCard.rows.filter { $0.id.hasPrefix("quota:") }.count, 1)
            check("card-monthly-only", language,
                  try contains(text(monthlyCard), "card-monthly-only", language))
        }
    }

    func testMonthlyResetOccupiesOneFullLineBetweenHeadlineAndBasis() async throws {
        for language in languages {
            for hours in [288, 407] {
                let window = Window(.month, left: 60, resetIn: TimeInterval(hours * 3600))
                let scene = try await launch([Sub(name: "Codex", windows: [window], lasting: true)], language: language)
                let host = scene.app.composition.dock
                try presentSyntheticHostCard(host, id: ref(0))
                let fields = host.card.subviews.compactMap { $0 as? NSTextField }
                func line(_ id: String) throws -> NSTextField {
                    try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id })
                }
                let headline = try line("te.conclusion"), reset = try line("te.monthlyReset"), basis = try line("te.basis")
                XCTAssertEqual(reset.frame.width, 188)
                XCTAssertEqual(reset.maximumNumberOfLines, 1)
                XCTAssertGreaterThanOrEqual(reset.frame.width, reset.intrinsicContentSize.width)
                XCTAssertGreaterThanOrEqual(reset.frame.minY, headline.frame.maxY)
                XCTAssertLessThanOrEqual(reset.frame.maxY, basis.frame.minY)
                let duration = language == .english ? (hours == 288 ? "12d" : "16d 23h") : (hours == 288 ? "12天" : "16天23时")
                XCTAssertTrue(reset.stringValue.contains(duration))
                XCTAssertEqual(fields.filter { $0.stringValue == reset.stringValue }.count, 1)
                XCTAssertEqual(dockCardText("row.quota:" + windowID(.month) + ".detail", in: host.card), "")
            }
        }
    }

    func testMonthlyRunOutBasisFitsOnOneLine() async throws {
        for language in languages {
            let window = Window(.month, left: 60, resetIn: 288 * 3600)
            let scene = try await launch([Sub(name: "Codex", windows: [window], runOutIn: 240 * 3600)], language: language)
            XCTAssertNotNil(try reading(scene, 0).widgetRunOutAt)
            let host = scene.app.composition.dock
            try presentSyntheticHostCard(host, id: ref(0))
            let fields = host.card.subviews.compactMap { $0 as? NSTextField }
            let basis = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.te.basis" })
            XCTAssertEqual(basis.stringValue, language == .english ? "Monthly: 60% left, 40% time left" : "月额度剩 60%，本周期时间还剩 40%")
            XCTAssertEqual(basis.maximumNumberOfLines, 1)
            XCTAssertGreaterThanOrEqual(basis.frame.width, basis.intrinsicContentSize.width)
        }
    }

    func testCardsOfUsedUpPaidAndWalletReadings() async throws {
        for language in languages {
            let used = try await launch([Sub(name: "Codex", windows: [.init(.week, left: 0, resetIn: 93_720)])],
                                        language: language)
            let usedCard = try card(used, 0)
            // #2088: a window with nothing left says so in a word on its row.
            XCTAssertTrue(usedCard.rows.contains { $0.value == (language == .english ? "used" : "用完") })
            check("card-used-up", language, try contains(text(usedCard), "card-used-up", language))

            let unknown = try await launch([Sub(name: "Codex", windows: [.init(.week, left: 0, resetIn: nil)])],
                                           language: language)
            check("card-used-up-unknown", language,
                  try contains(text(try card(unknown, 0)), "card-used-up-unknown", language))

            let over = try await launch([Sub(name: "Codex", windows: [
                .init(.fiveHour, left: 0, resetIn: 7_200, full: true), .init(.week, left: 42, resetIn: 367_200),
            ])], language: language)
            let overCard = try card(over, 0)
            XCTAssertTrue(try contains(text(overCard), "card-overage", language))
            // The design has no advice line; main's first line says what is available now.
            let headline = overCard.rows.first?.value ?? ""
            check("card-overage", language,
                  try parts("card-overage", language).joined().contains(headline))

            let wallet = try await launch([Sub(name: "Wallet", windows: [], balance: 12.5)], language: language)
            let walletCard = try card(wallet, 0)
            XCTAssertTrue(text(walletCard).contains("12.50"))
            check("card-prepaid", language, try contains(text(walletCard), "card-prepaid", language))
        }
    }

    func testCardsOfOldAndFailedReadings() async throws {
        let healthy = Sub(name: "Alpha", windows: [.init(.week, left: 62, resetIn: 367_200)])
        for language in languages {
            let week = Window(.week, left: 34, resetIn: 367_200)
            let old = try await launch([Sub(name: "Codex", windows: [week], state: "stale", value: "retained",
                                            age: 1_500)], language: language)
            let oldCard = try card(old, 0)
            XCTAssertTrue(oldCard.rows.contains { $0.value == "34%" })
            check("card-old", language, try contains(text(oldCard), "card-old", language))

            let network = try await launch([Sub(name: "Codex", windows: [week], state: "failed", value: "retained",
                                                age: 4_800, failure: "network")], language: language)
            check("card-failed-no-action-kept", language,
                  try contains(text(try card(network, 0)), "card-failed-no-action-kept", language))

            let expired = try await launch([Sub(name: "Gemini", windows: [week], state: "failed", value: "retained",
                                                age: 4_800, failure: "login_expired")], language: language)
            check("card-failed-must-act-kept", language,
                  try contains(text(try card(expired, 0)), "card-failed-must-act-kept", language))

            let gone = try await launch([healthy, Sub(name: "Gemini", windows: [.init(.week)], state: "failed",
                                                      value: "none", failure: "login_expired")], language: language,
                                        readBefore: [healthy, Sub(name: "Gemini", windows: healthy.windows)])
            XCTAssertNotNil(try gone.app.composition.dock.cardContent(for: ref(0), at: now))
            let missing = try gone.app.composition.dock.cardContent(for: ref(1), at: now)
            check("card-failed-must-act-no-reading", language, missing != nil)
        }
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
            let running = try spoken(scene("normal", [("64%", "34%"), ("4d 3h", "4d 14h"), ("4天3时", "4天14时")]))
            check("a11y-cell", language, try contains(running, "a11y-cell", language))

            let both = plain(try spoken(scene("normal", [("2d 5h", "1d 2h"), ("2天5时", "1天2时")])) + spoken(scene("used_up")))
            // The table lists five examples; these two tiles show the run-out and the used-up one.
            let expected = try parts("a11y-cell-states", language).prefix(2).flatMap { $0 }
            check("a11y-cell-states", language, expected.allSatisfy { both.contains(plain($0)) })
        }
    }

    // MARK: - Auto-hide strip

    func testStripSpokenLabelsAndReveal() async throws {
        let calm = Sub(name: "Alpha", windows: [.init(.week, left: 62, resetIn: 367_200)])
        let early = Sub(name: "Codex", windows: [.init(.week, left: 30, resetIn: 259_200)], runOutIn: 86_400)
        let used = Sub(name: "Claude", windows: [.init(.week, left: 0, resetIn: 93_600)])
        let lost = Sub(name: "Gemini", windows: [.init(.week, left: 34, resetIn: 367_200)], state: "failed",
                       value: "retained", age: 4_800, failure: "login_expired")
        for language in languages {
            let states: [(id: String, subs: [Sub], unread: Int)] = [
                ("strip-keyboard-focus", [calm], 0), ("strip-run-out", [early], 0), ("strip-used-up", [used], 0),
                ("strip-failed", [calm, lost], 0), ("strip-unread", [calm], 2), ("strip-label", [early, used], 2),
            ]
            for state in states {
                let scene = try await launch(state.subs, language: language, autoHide: true, unread: state.unread,
                                             needsUser: state.id == "strip-failed" ? [ref(1)] : [])
                let strip = try sliver(scene)
                // #2859: the strip has monochrome marks only, so the state is in the mark's kind, not in a colour.
                XCTAssertTrue(strip.quotaSegmentColorRolesForChecks.isEmpty, state.id)
                if state.id == "strip-run-out" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.runsOut]) }
                if state.id == "strip-used-up" { XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.usedUp]) }
                let label = plain(strip.accessibilityLabel() ?? "")
                XCTAssertFalse(label.isEmpty)
                let holds = try contains(label, state.id, language)
                // The strip is spoken as Quota Bar, the table says Widget (#3051). The unread count reaches the widget
                // through the status item, which this setup does not install.
                check(state.id, language, holds && (state.id != "strip-keyboard-focus" || strip.acceptsFirstResponder))
                XCTAssertTrue(strip.accessibilityPerformPress(), state.id)
                XCTAssertEqual(scene.app.composition.dock.edgePresentation?.state, .expanded, state.id)
            }
            let old = try await launch([Sub(name: "Alpha", windows: [.init(.week, left: 34, resetIn: 367_200)],
                                            state: "stale", value: "retained", age: 1_800)],
                                       language: language, autoHide: true)
            check("strip-old", language,
                  try sliver(old).quotaSegmentColorRolesForChecks.allSatisfy { $0.quotaRole == nil })
            XCTAssertEqual(try sliver(old).teStrip?.marks, [], "an old reading has no mark")
        }
    }

    // MARK: - Table

    private struct TableRow: Decodable { let id: String, zh: String, en: String, code_differs: String? }

    private func table() throws -> [TableRow] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/states/widget.json").standardizedFileURL
        return try JSONDecoder().decode([TableRow].self, from: Data(contentsOf: url))
    }

    /// The row's words: parts split at ";", each part's alternatives at " / ". The size note "(L) " is not a word, and a
    /// leading "! " is the badge, painted apart from the word beside it.
    private func parts(_ id: String, _ language: SettingsLanguage) throws -> [[String]] {
        let rows = try table()
        let row = try XCTUnwrap(rows.first { $0.id == id }, id)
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
    private func contains(_ haystack: String, _ id: String, _ language: SettingsLanguage) throws -> Bool {
        let pieces = haystack.components(separatedBy: "\n").map { plain($0) }
        return try parts(id, language).allSatisfy { alternatives in
            alternatives.contains { word in pieces.contains { $0.contains(plain(word)) } }
        }
    }

    /// The one place that reads a row's mark. A tagged row is judged at the end of the test, over everything that was
    /// compared with it: at least one comparison, in either language, has to fail.
    private func check(_ id: String, _ language: SettingsLanguage, _ holds: Bool) {
        let name = "\(id) [\(language.rawValue)]"
        let mark = (try? table())?.first { $0.id == id }?.code_differs ?? ""
        guard mark.range(of: #"\[differs: [a-z, ]*native[a-z, ]*\]$"#, options: .regularExpression) != nil else {
            XCTAssertTrue(holds, "\(name); widget painted \(lastPainted)")
            return
        }
        if unmet[id] == nil {
            addTeardownBlock { @MainActor [weak self] in
                XCTAssertTrue(self?.unmet[id] == true,
                              "\(id): main meets the row: delete the mark ([differs: native] in its code_differs)")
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

    private func reading(_ scene: Scene, _ index: Int) throws -> DockInstrumentReading {
        try XCTUnwrap(scene.view.presentedReadingsForChecks[ref(index)], "subscription \(index) has a cell")
    }

    private func card(_ scene: Scene, _ index: Int) throws -> DockCardContent {
        try XCTUnwrap(scene.app.composition.dock.cardContent(for: ref(index), at: now), "subscription \(index) has a card")
    }

    private func text(_ card: DockCardContent) -> String {
        ([card.name, card.plan, card.sourceAndAge, card.stateLabel, card.actionLabel]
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
        /// A second account of the row above.
        var sameRow = false
    }

    @MainActor private struct Scene {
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
                    window["observedAt"] = stamp(observed)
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
                account["credits"] = ["balance": balance, "unit": "money", "currency": "CNY"]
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
            if sub.lasting, let first = sub.windows.first {
                forecasts.append(["source": rowID, "subscriptionRef": ref(index), "windowId": windowID(first.period),
                                  "runsOutAt": NSNull(), "pace": "on_track", "basis": "none", "observedAt": stamp(observed)])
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

    /// `readBefore` is delivered first, then `subs`: the states of a subscription that has been read on this Mac.
    /// `finished` is the engine's answer; without one plain rows stand for the readings. `needsUser` are the ones whose
    /// failure the user has to act on, which the engine says.
    private func launch(_ subs: [Sub], language: SettingsLanguage, size: SettingsSize = .medium,
                        autoHide: Bool = false, unread: Int = 0, delivers: Bool = true,
                        readBefore: [Sub]? = nil, finished: WireSurfaces? = nil,
                        needsUser: Set<String> = []) async throws -> Scene {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("state-table-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { preferences in
            preferences.autoHide = autoHide; preferences.showDock = true; preferences.language = language
            preferences.size = size; preferences.motion = .on
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let rows = try snapshot(readBefore ?? subs, unread: unread)
        var engine: WP15Engine?, engineStore: EngineStore?
        let clock = StateTableClock(wall: now), timer = StateTableTimer()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock.wall },
            deadlineElapsed: { clock.elapsed }, deadlineScheduling: timer,
            makeClient: { _, store -> any EngineClient in
                if !delivers { return SilentEngine(store: store) }
                let made = WP15Engine(store: store, rows: rows, finished: finished)
                engine = made; engineStore = store
                return made
            }, activateSettings: {})
        addTeardownBlock { @MainActor in app.composition.dock.close(); await app.composition.stop() }
        if !needsUser.isEmpty {
            app.composition.dock.teStatedRowsForChecks = { surface, readings, model in
                TEWidgetRowsForChecks.standIn(surface, readings, model).flatMap { stated in
                    try? editedTEWidget(stated) { rows in
                        for index in rows.indices where needsUser.contains(rows[index]["memberId"] as? String ?? "") {
                            rows[index]["needsUser"] = true
                        }
                    }
                }
            }
        }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        if readBefore != nil {
            let context = try XCTUnwrap(engine).context
            let next = try snapshot(subs, unread: unread, later: 1)
            let store = try XCTUnwrap(engineStore)
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID,
                storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: next), delivery: context), invalidRowCount: 0))
        }
        clock.elapsed += 0.5; clock.wall.addTimeInterval(0.5); timer.fireIfDue(clock.elapsed)
        app.composition.dock.refreshPresence()
        app.composition.dock.interactionControllerForChecks?.refresh()
        return Scene(app: app)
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

/// An engine that is connected and has not delivered any rows yet.
private actor SilentEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "silent", floor: .init(storeEpoch: "silent", generation: 1), revision: 1)
    init(store: EngineStore) { self.store = store }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("silent-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
