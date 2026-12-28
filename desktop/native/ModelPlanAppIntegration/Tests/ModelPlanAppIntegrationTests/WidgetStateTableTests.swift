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
            let spent = try painted(scene("tile-paid-api"), language).joined(separator: "\n")
            check("tile-paid-api", language, try contains(spent, "tile-paid-api", language))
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
            XCTAssertEqual(severalCard.rows.filter { $0.id.hasPrefix("quota:") }.count, 3)
            // Every window has its name, not just one of the three.
            let fields = text(severalCard).components(separatedBy: "\n").map { plain($0) }
            let names = try parts("card-all-windows", language)[0]
            let rest = try contains(text(severalCard), "card-all-windows", language)
            check("card-all-windows", language,
                  names.allSatisfy { fields.contains(plain($0)) } && rest)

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
            // The design has no advice line; main's first line says what is available now.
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

    func testCardsOfOldAndFailedReadings() async throws {
        for language in languages {
            let old = try await launch("card-old", language: language)
            let oldCard = try card(old)
            XCTAssertTrue(oldCard.rows.contains { $0.value == "34%" })
            check("card-old", language, try contains(text(oldCard), "card-old", language))

            let network = try await launch("card-failed-no-action-kept", language: language)
            check("card-failed-no-action-kept", language,
                  try contains(text(try card(network)), "card-failed-no-action-kept", language))

            let expired = try await launch("card-failed-must-act-kept", language: language)
            check("card-failed-must-act-kept", language,
                  try contains(text(try card(expired)), "card-failed-must-act-kept", language))

            let gone = try await launch("card-failed-must-act-no-reading", language: language)
            check(gone.id, language, try contains(text(try card(gone)), gone.id, language))

            // The engine can drop the last observation on a subsequent failure of the same account.
            let missing = try withoutObservation(gone.rows)
            let store = gone.app.composition.store
            let context = try XCTUnwrap(store.snapshot.delivery)
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID,
                storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: missing), delivery: context), invalidRowCount: 0))
            let lost = try card(gone)
            check(gone.id, language, try contains(text(lost), gone.id, language))
            let row = try XCTUnwrap(gone.app.composition.presentedContent.snapshot.presentationRows[lost.subscriptionID])
            XCTAssertNil(row.originalObservedAt)
            XCTAssertNil(try DockInstrumentProjection.evaluate(row.input, now: now).remainingPercent)

            let first = try await launch(gone.id, language: language, initialRows: missing)
            let firstCard = try card(first)
            XCTAssertNil(first.app.composition.presentedContent.snapshot.presentationRows[firstCard.subscriptionID]?.cardFailure?.lastSuccessfulReadAt)
            XCTAssertFalse(text(firstCard).contains(language == .english ? "last ok" : "上次成功"))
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

    private func card(_ scene: Scene) throws -> DockCardContent {
        let row = try WidgetTableRow.cardRow(scene.id, in: scene.surface)
        return try XCTUnwrap(scene.app.composition.dock.cardContent(for: row.memberId, at: now), scene.id)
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

    @MainActor private struct Scene {
        let id: String
        let rows: WireRowsSnapshot
        let surface: WireSurface
        let app: EngineDockMenuApplication
        var view: DockInstrumentView { app.composition.dock.dockView }
    }

    private func withoutObservation(_ rows: WireRowsSnapshot) throws -> WireRowsSnapshot {
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var tools = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(tools[0]["accounts"] as? [[String: Any]])
        accounts[0].removeValue(forKey: "observedAt")
        tools[0]["accounts"] = accounts
        projection["rows"] = tools
        root["projection"] = projection
        root["sequence"] = rows.sequence + 1
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    /// Deliver the projection and the surface together, with the clock shifted to the test instant.
    private func launch(_ id: String, language: SettingsLanguage, autoHide: Bool = false,
                        initialRows: WireRowsSnapshot? = nil) async throws -> Scene {
        let name = try WidgetTableRow.scene(id)
        let (sceneRows, finished) = try WidgetTableRow.live(name, at: now)
        let rows = initialRows ?? sceneRows
        let shown = finished.widget.rows.filter { $0.kind == .subscription }.map(\.memberId)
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
        app.composition.dock.teStatedRowsForChecks = nil
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        let expected = finished.widget.rows.map { language == .english ? $0.spoken.en : $0.spoken.zh }
        for _ in 0..<500 where dock.dockView.teTilesForChecks.map(\.spoken) != expected {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(dock.dockView.teTilesForChecks.map(\.spoken), expected, id)
        clock.elapsed += 0.5; clock.wall.addTimeInterval(0.5); timer.fireIfDue(clock.elapsed)
        app.composition.dock.refreshPresence()
        app.composition.dock.interactionControllerForChecks?.refresh()
        return Scene(id: id, rows: rows, surface: finished.widget, app: app)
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
