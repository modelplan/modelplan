// SPDX-License-Identifier: MIT
// Issue #3051: pictures of the TE widget and hover-card states that no other capture scenario shows: the engine's return
// time (with two plans of one provider), a kept reading, the empty widget and the card, in both finishes and both
// languages. Table pictures use the engine's projection and finished tiles from the same scene.
// states.json names the rows of desktop/tests/shared/states/widget.json that each scene is for, with their words.
// Headless: no window. The captures need the design-captures output directory; a separate test
// runs everywhere and checks both picture lists and the synthetic rows. It lives with the tests so that the hosted
// compile of a pull request type-checks it.
import AppKit
import ModelPlanTEShell
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

/// The same table lookup for the tile, card, strip and VoiceOver tests and their captures.
/// Read the Go answer even for a synthetic subscription without a live query.
func teHoverCard(_ name: String) throws -> WireSurfaceCard {
    struct Cards: Decodable { let hoverCards: [String: WireSurfaceCard] }
    let cards = try JSONDecoder().decode(Cards.self, from: SurfaceScenes.data())
    return try XCTUnwrap(cards.hoverCards[name], name)
}

/// The same cause can have different instructions for another tool or sign-in route.
func causeCardKey(_ code: String, _ words: String, _ step: String) -> String {
    "cause:" + code + ":" + words + ":" + step
}

/// A shared card with some of its fields replaced.
func teEdited(_ card: WireSurfaceCard, _ edit: (inout [String: Any]) throws -> Void) throws -> WireSurfaceCard {
    var value = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(card)) as? [String: Any])
    try edit(&value)
    return try JSONDecoder().decode(WireSurfaceCard.self, from: JSONSerialization.data(withJSONObject: value))
}

/// A shared card's own figures under the engine's words for a quota without a forecast (card-cannot-tell).
func teCannotTell(_ card: WireSurfaceCard) throws -> WireSurfaceCard {
    let words = try teHoverCard("reset-on-account").conclusion
    return try teEdited(card) {
        $0["conclusion"] = ["en": words.en, "zh": words.zh]
        $0["wrapBasis"] = true
    }
}

/// An engine card for figures a test states itself: one window at `left` percent with the engine's menu words. A balance
/// has no window, so its line has no share.
func teMenuCard(window: String?, left: Int = 0, line: (en: String, zh: String),
                held: (en: String, zh: String) = ("", "")) throws -> WireSurfaceCard {
    try teEdited(teHoverCard("tableWeekly")) { card in
        for (key, value) in [("menuLine", line), ("heldMenuLine", held)] {
            let share = "\(left)%"
            card[key] = ["en": value.en.replacingOccurrences(of: share, with: "Remaining " + share),
                         "zh": value.zh.replacingOccurrences(of: share, with: "剩余 " + share)]
            let used = "\(100 - left)%"
            card[key == "menuLine" ? "usedMenuLine" : "heldUsedMenuLine"] = [
                "en": value.en.replacingOccurrences(of: share, with: "Used " + used),
                "zh": value.zh.replacingOccurrences(of: share, with: "已用 " + used)]
        }
        var only = try XCTUnwrap((card["windows"] as? [[String: Any]])?.first)
        if let window {
            only["windowId"] = window; only["remainingFraction"] = Double(left) / 100
            card["windows"] = [only]; card["mainWindowId"] = window
        } else {
            card["windows"] = [[String: Any]](); card["mainWindowId"] = nil
            card["balance"] = ["en": "$18.46", "zh": "$18.46"]
        }
    }
}

/// Answer each member with its card, found by the member's own id or else by its tool's.
@MainActor func teAnswerMenus(_ composition: EngineDockMenuComposition, _ cards: [String: WireSurfaceCard]) {
    composition.contentProvider.surfaceRows = { [weak composition] in
        (composition?.accountMembers.members ?? []).compactMap { member in
            (cards[member.id] ?? cards[member.rowID]).flatMap { try? teCardRow($0, id: member.id, tool: member.rowID) }
        }
    }
}

/// The engine's row once the account's observation is gone: its card dates no reading.
func teUndated(_ row: WireSurfaceRow) throws -> WireSurfaceRow {
    var root = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(row)) as? [String: Any])
    var card = try XCTUnwrap(root["card"] as? [String: Any])
    let dated = try XCTUnwrap(card["lastOk"] as? [String: String])
    for key in ["conclusion", "basis"] {
        var words = try XCTUnwrap(card[key] as? [String: String])
        for (language, date) in dated where !date.isEmpty {
            words[language] = words[language]?.replacingOccurrences(of: " · " + date, with: "")
        }
        card[key] = words
    }
    card["lastOk"] = ["en": "", "zh": ""]
    root["card"] = card
    return try JSONDecoder().decode(WireSurfaceRow.self, from: JSONSerialization.data(withJSONObject: root))
}

func teCardRow(_ card: WireSurfaceCard, id: String, tool: String) throws -> WireSurfaceRow {
    let empty = try RowsText(en: "", zh: "")
    return try WireSurfaceRow(reason: card.reason, card: card, kind: .subscription, memberId: id, rowId: tool,
        markDimmed: false, name: card.name, plan: card.plan, label: empty, labelLong: empty,
        value: empty, unit: empty, detail: empty, mark: .none, emphasis: .value, peak: false, spoken: empty)
}

/// An engine card for every subscription of a synthetic client that answers no `surfaces/query`, for tests of the card's
/// window, notices and actions. A card with quota lines stands only while the host proves or keeps those windows.
@MainActor func teAnswerCards(_ composition: EngineDockMenuComposition, _ names: [String] = ["spent_today"]) throws {
    let cards = try names.map { try teHoverCard($0) }
    composition.contentProvider.surfaceRows = { [weak composition] in
        let members = composition?.accountMembers.members ?? []
        return members.enumerated().compactMap { index, member in
            try? teCardRow(cards[index % cards.count], id: member.id, tool: member.rowID)
        }
    }
}

/// The engine's next answer for the same rows, at a later or a previewed instant. The app reads an answer again without new
/// rows through the pass that a language change also takes, so this takes that pass and ends in the language it began with.
@MainActor func teAnswerAgain(_ composition: EngineDockMenuComposition, _ names: [String], previews: [String] = []) throws {
    try teAnswerCards(composition, names)
    let cards = try previews.map { try teHoverCard($0) }
    composition.contentProvider.previewRows = { [weak composition] in
        zip(composition?.accountMembers.members ?? [], cards).compactMap { member, card in
            try? teCardRow(card, id: member.id, tool: member.rowID)
        }
    }
    let language = composition.language
    composition.setLanguage(language == "en" ? "zh" : "en")
    composition.setLanguage(language)
}

struct WidgetTableRow: Decodable {
    let id: String, zh: String, en: String, code_differs: String?
    let scenes: [String]

    private enum CodingKeys: String, CodingKey { case id, zh, en, code_differs, scene }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        id = try fields.decode(String.self, forKey: .id)
        zh = try fields.decode(String.self, forKey: .zh)
        en = try fields.decode(String.self, forKey: .en)
        code_differs = try fields.decodeIfPresent(String.self, forKey: .code_differs)
        if let name = try? fields.decode(String.self, forKey: .scene) {
            scenes = [name]
        } else {
            scenes = try fields.decode([String].self, forKey: .scene)
        }
    }

    static func table() throws -> [Self] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/states/widget.json").standardizedFileURL
        return try JSONDecoder().decode([Self].self, from: Data(contentsOf: url))
    }

    static func row(_ id: String) throws -> Self {
        try XCTUnwrap(table().first { $0.id == id }, id)
    }

    static func scene(_ id: String) throws -> String {
        let names = try row(id).scenes
        XCTAssertEqual(names.count, 1, id)
        return try XCTUnwrap(names.first, id)
    }

    /// Several scenes contain more than one subscription. Select the card with the fact the row describes.
    static func cardRow(_ id: String, in surface: WireSurface) throws -> WireSurfaceRow {
        let matches = surface.rows.filter { row in
            guard let card = row.card else { return false }
            switch id {
            case "card-run-out": return row.mark == .inverted
            case "card-used-up": return row.tile == .usedUp && row.unit.en == "h"
            case "card-used-up-unknown": return row.tile == .usedUp
            case "card-overage": return row.tile == .paidUse
            case "card-peak": return card.peakUntil != nil
            case "card-permission-keychain": return card.cause.en.contains("Keychain")
            case "card-announced-reset", "card-confirmed-reset": return !card.resetEvent.en.isEmpty
            case "card-long-names": return row.name.en.count > 24
            default: return true
            }
        }
        return try XCTUnwrap(matches.first, id)
    }

    static let captureRows = [
        "tile-current-s-m", "tile-used-up", "tile-used-up-unknown", "tile-overage", "tile-failed-must-act-kept-reading",
        "tile-old", "tile-monthly-only", "widget-twins", "widget-many", "widget-overflow", "widget-none", "",
        "tile-counted-used", "tile-peak", "", "widget-all-hidden", "widget-reading",
        "tile-failed-must-act-no-reading", "",
    ]

    // Each size, finish and language starts a fresh app. Parse the immutable catalog once per test process.
    private static let catalog = Result<[String: Any], Error> {
        let data = try SurfaceScenes.data()
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    /// Move the scene's readings and finished rows by the same interval. The capture supplies the envelope only.
    /// `later`: the next delivery of the same rows.
    static func live(_ name: String, at now: Date = Date(), later: Bool = false,
                     cardFixture: String? = nil) throws -> (WireRowsSnapshot, WireSurfaces) {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        func object(_ path: String) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent(path))) as? [String: Any])
        }
        let whole = ISO8601DateFormatter(), fraction = ISO8601DateFormatter()
        fraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let all = try catalog.get()
        let then = try XCTUnwrap((all["now"] as? String).flatMap { whole.date(from: $0) })
        let seconds = floor(now.timeIntervalSince(then))
        func moved(_ value: Any) -> Any {
            if let list = value as? [Any] { return list.map(moved) }
            if let object = value as? [String: Any] { return object.mapValues(moved) }
            guard let text = value as? String else { return value }
            for format in [whole, fraction] {
                if let date = format.date(from: text) { return format.string(from: date.addingTimeInterval(seconds)) }
            }
            return value
        }
        let scenes = try XCTUnwrap(all["scenes"] as? [[String: Any]])
        let source = try XCTUnwrap(scenes.first { $0["name"] as? String == name }, name)
        let scene = try XCTUnwrap(moved(source) as? [String: Any])
        var snapshot = try object("schema/app-cli/captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(scene["projection"] as? [String: Any])
        projection["resetEvents"] = scene["resetEvents"] ?? [Any]()
        projection["forecasts"] = scene["forecasts"] ?? [Any]()
        // The finished tiles stay as supplied. Give the pictured account the same
        // window forecasts the provider uses for a "lasts" headline.
        if cardFixture == "lasts" || cardFixture == "monthly-lasts" {
            let rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
            let source = cardFixture == "lasts" ? "codex" : "grok"
            let row = try XCTUnwrap(rows.first { $0["id"] as? String == source })
            let account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            let ref = try XCTUnwrap(account["subscriptionRef"] as? String)
            let windows = try XCTUnwrap(account["windows"] as? [[String: Any]])
            projection["forecasts"] = try windows.map { window -> [String: Any] in
                ["source": source, "subscriptionRef": ref, "windowId": try XCTUnwrap(window["id"]),
                 "runsOutAt": NSNull(), "pace": "on_track", "basis": "none", "observedAt": try XCTUnwrap(window["observedAt"])]
            }
        } else if cardFixture == "long-names" {
            var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
            let index = try XCTUnwrap(rows.firstIndex { $0["id"] as? String == "claude" })
            var accounts = try XCTUnwrap(rows[index]["accounts"] as? [[String: Any]])
            _ = try XCTUnwrap(accounts.first)
            rows[index]["name"] = ["en": "Claude Code of the research group", "zh": "研究小组的 Claude Code 工具"]
            accounts[0]["plan"] = ["id": "max", "name": ["en": "Enterprise Business Unlimited", "zh": "企业无限订阅计划"]]
            rows[index]["accounts"] = accounts
            projection["rows"] = rows
        }
        snapshot["projection"] = projection
        if later { snapshot["sequence"] = try XCTUnwrap(snapshot["sequence"] as? Int) + 1 }
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        XCTAssertEqual(rows.projection.forecasts?.count, (projection["forecasts"] as? [Any])?.count, name)
        XCTAssertEqual(rows.projection.resetEvents?.count, (projection["resetEvents"] as? [Any])?.count, name)
        return (rows,
                try WireDecoder.decode(WireSurfaces.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(scene["surfaces"]))))
    }
}

@MainActor final class DesignCapture3051: XCTestCase {
    /// The kept balance at the other ages. TestTheHoverCardGivesAKeptBalanceOneReadingTime holds the engine to these words.
    private static let keptBalanceAges = [
        "kept-balance-recent": ["en": "read 25 min ago", "zh": "25 分钟前读到"],
        "kept-balance-yesterday": ["en": "Last read yesterday", "zh": "上次读数 昨天"],
        "kept-balance-dated": ["en": "Last read 12/18", "zh": "上次读数 12/18"],
    ]
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let sizes: [(name: String, size: SettingsSize)] = [("small", .small), ("medium", .medium), ("large", .large)]
    private static let locales: [(name: String, language: SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]

    private let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))

    func testHostedDesignCapture3051WidgetStates() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else {
            throw XCTSkip("Design captures require an explicit output directory")
        }
        try await capture(try widgetShots(), at: path)
    }

    func testHostedDesignCapture3051CardStates() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else { return }
        try await capture(try cardStateShots(), at: path)
    }

    private func capture(_ shots: [Shot], at path: String) async throws {
        let out = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for shot in shots { try await shot.take(out) }
        try writeStates(for: shots, to: out.appendingPathComponent("states.json"))
    }

    /// The five cards of an MCP count have their own scene. Without an output directory it checks the list
    /// and does not skip, because the Mac job takes its allowed skips from main.
    func testHostedDesignCapture4164CountCards() async throws {
        let shots = try cardShots(countCardScenes())
        let scenario = try XCTUnwrap(json("desktop/native/tools/ci/design-captures.d/4164-te-count-cards.json") as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        XCTAssertEqual(shots.map(\.file).sorted(), outputs.sorted())
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else { return }
        let out = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

        for shot in shots { try await shot.take(out) }
    }

    func testHostedDesignCaptureSpendWithoutBalance() async throws {
        // Exercise the same rendering and line checks in the headless suite.
        let out = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"].map {
            URL(fileURLWithPath: $0, isDirectory: true)
        }
        if let out {
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        }
        let name = "spend-no-balance"
        let engineScene = try WidgetTableRow.scene("card-spend-no-balance")
        let scene = WidgetScene(name: name, rows: .engine(engineScene))
        let member = try XCTUnwrap(teWidgetScene(engineScene).rows.first { $0.tile == .nothing }).memberId
        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                for peak in [false, true] {
                    let suffix = peak ? "-peak" : ""
                    let file = "card-\(name)\(suffix)-\(finish.name)-\(locale).png"
                    try await withApp(scene, appearance: finish.appearance, size: .medium, language: language) { app in
                        let until = peak ? self.wall.addingTimeInterval(3600) : nil
                        try await Self.deliverSpend(to: app, at: self.wall, peakUntil: until)
                        let host = app.composition.dock
                        try presentSyntheticHostCard(host, id: member)
                        let content = try XCTUnwrap(host.cardContent(for: member))
                        XCTAssertEqual(content.plan, "API")
                        XCTAssertTrue(content.sourceAndAge.isEmpty)
                        XCTAssertTrue(content.actionLabel.isEmpty)
                        XCTAssertFalse(content.teDimmed)
                        XCTAssertEqual(content.rows.contains { $0.id == "te.peak" }, peak)
                        try self.assertPaidSpend(host.card, language: language)
                        let image = try self.draw(card: host.card)
                        if let out { try self.write(image, to: out.appendingPathComponent(file)) }
                    }
                }
            }
        }
    }

    /// #4698: two model quotas that reset at different times, on the card while the time strip is held between the two
    /// resets and after both. The app holds the engine's reading of now, and the card is the engine's for the held time.
    /// The lines are checked in every run; the pictures need an output directory. No menu picture: every menu line is
    /// that of the reading now.
    func testHostedDesignCapture4706PreviewModelReset() async throws {
        let scenario = try XCTUnwrap(json("desktop/native/tools/ci/design-captures.d/4706-te-preview-model-reset.json") as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        let out = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"].map {
            URL(fileURLWithPath: $0, isDirectory: true)
        }
        if let out {
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        }
        let reading = try teHoverCard("modelsApart")
        var windows: [DockQuotaWindowInput] = [], ids: [String: String] = [:]
        for window in reading.windows {
            let id = try XCTUnwrap(window.windowId), name = try XCTUnwrap(window.hover).name.en
            let left = try XCTUnwrap(window.remainingFraction) * 100
            var fact = DockQuotaWindowInput(id: id, period: .week, label: name, remainingPercent: left,
                resetsAt: wall.addingTimeInterval(name == "Pro" ? 2 * 3600 : 4 * 3600), durationSeconds: 604_800)
            fact.isGeneral = false
            windows.append(fact)
            ids[name] = id
        }
        var input = DockInstrumentInput(id: Self.ref(0), name: reading.name.en, windows: windows)
        input.dataState = .fresh
        let flashID = try XCTUnwrap(ids["Flash"]), proID = try XCTUnwrap(ids["Pro"])
        let flash = "dock.card.quota.quota:" + flashID, pro = "dock.card.quota.quota:" + proID

        var written: [String] = []
        for (suffix, card, hours) in [("", "modelsBetweenResets", 3.0), ("-after-both", "modelsAfterResets", 5.0)] {
            var row = DockContentRow(input: input, reason: "", nextStep: "", originalObservedAt: wall, plan: "")
            row.surfaceCard = reading
            row.previewCard = try teHoverCard(card)
            let scene = SuppliedScene(name: card, row: row)
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    let file = "preview-model-reset-card\(suffix)-\(finish.name)-\(locale).png"
                    written.append(file)
                    try await withSuppliedCard(scene, appearance: finish.appearance, language: language,
                                               preview: wall.addingTimeInterval(hours * 3600)) { view in
                        let english = language == .english
                        func line(_ name: String) -> String? {
                            view.subviews.compactMap { $0 as? NSTextField }
                                .first { $0.accessibilityIdentifier() == "dock.card.text." + name }?.stringValue
                        }
                        func quota(_ id: String) -> String? {
                            view.subviews.first { $0.accessibilityIdentifier() == id }?.accessibilityHelp()
                        }
                        if suffix.isEmpty {
                            XCTAssertEqual(line("te.conclusion"), english ? "Flash 20% left" : "Flash剩 20%", file)
                            XCTAssertEqual(line("te.basis"), english ? "resets in 1h · 14:30" : "1时后恢复 · 14:30", file)
                            XCTAssertEqual(line("legend.quota"), english ? "quota left 20%" : "额度剩 20%", file)
                            XCTAssertEqual(line("legend.time"), english ? "time left 1%" : "本周期时间剩 1%", file)
                            XCTAssertEqual(quota(flash), english ? "20% · in 1h" : "20% · 1时后", file)
                        } else {
                            XCTAssertEqual(line("te.conclusion"), english ? "Pro 100% left" : "Pro剩 100%", file)
                            XCTAssertNil(line("te.basis"), file)
                            XCTAssertEqual(line("legend.quota"), english ? "quota left 100%" : "额度剩 100%", file)
                            XCTAssertNil(line("legend.time"), file)
                            XCTAssertEqual(quota(flash), "100%", file)
                        }
                        XCTAssertEqual(quota(pro), "100%", file)
                        let image = try self.draw(card: view)
                        if let out { try self.write(image, to: out.appendingPathComponent(file)) }
                    }
                }
            }
        }
        XCTAssertEqual(written.sorted(), outputs.sorted(), "the capture writes the registry's pictures")
    }

    // MARK: - The checks that run in every test run

    /// The peak card's row comes from the cockpit's reply, which only the app can be given; no output directory is needed.
    func testThePeakCardSceneShowsItsPeakRow() async throws {
        let scene = try XCTUnwrap(cardScenes().first { $0.name == "peak" })
        for (_, language) in Self.locales {
            try await withApp(scene, appearance: .day, size: .medium, language: language) { app in
                try self.assertPeakRow(app.composition.dock, language: language)
            }
        }
    }

    /// A call count alone: the card says when it was read, under "No quota reading" and, two hours old, under
    /// "Last reading". No output directory is needed.
    func testTheCountOnlyCardSaysWhenItWasRead() async throws {
        try await assertCountCard("count-only") { english in
            (english ? "No quota reading" : "还没有额度读数", english ? "read 1 min ago" : "1 分钟前读到")
        }
    }

    func testTheOldCountOnlyCardIsDatedAsTheLastReading() async throws {
        try await assertCountCard("count-only-old") { english in
            // The engine's finished words keep the scene's 10:30 Shanghai clock.
            return (english ? "Last reading" : "上次读数", english ? "last 08:30" : "上次 08:30")
        }
    }

    private func assertCountCard(_ name: String, _ lines: (Bool) -> (String, String)) async throws {
        let scene = try XCTUnwrap(countCardScenes().first { $0.name == name })
        let member = try scene.cardMember()
        for (_, language) in Self.locales {
            let (title, basis) = lines(language == .english)
            try await withApp(scene, appearance: .day, size: .medium, language: language) { app in
                let card = try XCTUnwrap(app.composition.dock.cardContent(for: member, at: self.wall))
                XCTAssertEqual(card.rows.first { $0.id == "te.conclusion" }?.value, title)
                XCTAssertEqual(card.rows.first { $0.id == "te.basis" }?.value, basis)
                XCTAssertEqual(card.rows.first { $0.label == "MCP" }?.value, "3")
            }
        }
    }

    /// The card with spend amounts says them as estimates and draws each line whole.
    func testThePaidSpendCardSaysItsEstimatesOnOneLineEach() async throws {
        let scene = try XCTUnwrap(suppliedScenes().first { $0.name == "paid-spend" })
        for (_, language) in Self.locales {
            try await withSuppliedCard(scene, appearance: .day, language: language) { card in
                try self.assertPaidSpend(card, language: language)
            }
        }
    }

    /// Needs no output directory: the capture's pictures are exactly the registry's outputs, every scene states.json names
    /// is pictured, and the engine rows of every scene decode with nothing refused or dropped. It draws nothing.
    func testCaptureListMatchesTheRegistryAndEveryEngineScene() throws {
        let widgets = try widgetShots()
        let cards = try cardStateShots()
        try checkInventory("3051-te-widget-states", shots: widgets)
        try checkInventory("3051-te-card-states", shots: cards)
        XCTAssertTrue(Set(widgets.map(\.file)).isDisjoint(with: cards.map(\.file)))
        let captures = try widgetScenes() + cardScenes() + countCardScenes()
        var pictured = Set(WidgetTableRow.captureRows.filter { !$0.isEmpty })
        for scene in captures {
            switch scene.rows {
            case .engine(let name):
                let (rows, finished) = try WidgetTableRow.live(name, at: wall)
                XCTAssertEqual(rows.projection.invalidRowCount, 0, name)
                XCTAssertFalse(finished.widget.rows.isEmpty, name)
                XCTAssertTrue(finished.widget.rows.contains { $0.rowId == scene.engineCardTool }, name)
            case .table(let id):
                pictured.insert(id)
                let (rows, finished) = try WidgetTableRow.live(WidgetTableRow.scene(id), at: wall, cardFixture: scene.name)
                XCTAssertEqual(rows.projection.invalidRowCount, 0, id)
                XCTAssertFalse(finished.widget.rows.isEmpty, id)
                if id.hasPrefix("card-") { _ = try WidgetTableRow.cardRow(id, in: finished.widget) }
            case .subs(let subs):
                if scene.name == "reset-on-account" {
                    let id = "card-arrived-reset"
                    XCTAssertTrue(try WidgetTableRow.row(id).scenes.contains(scene.name))
                    pictured.insert(id)
                }
                XCTAssertEqual(try snapshot(subs).projection.rows.count, subs.count, scene.name)
                _ = try tiles(subs, peak: false)
            case .unreadRow(let consent, let code):
                XCTAssertEqual(try unreadSnapshot(consent: consent, code: code).projection.rows.count, 1, scene.name)
            case .none, .silent:
                XCTAssertEqual(try snapshot([]).projection.rows.count, 0, scene.name)
            }
        }
        // The lamp, the strip and the held time (te-widget-held-preview) have their own capture runs. A picture of a tile is
        // not a picture of its spoken label.
        pictured.formUnion(["widget-one", "key-unread", "key-held-preview", "strip-rest", "strip-hover", "strip-keyboard-focus",
                            "strip-unread", "strip-label"])
        let withoutPicture: Set<String> = [
            "tile-current-l", "tile-run-out", "tile-failed-nothing-to-show", "tile-prepaid",
            // wallet_kept is test-only. The separate kept-balance capture uses a synthetic USD wallet.
            "tile-prepaid-old",
            "tile-announced-reset", "tile-refill", "tile-running", "tile-orange-line",
            "card-permission-system", "card-permission-keychain",
            "card-announced-reset", "card-confirmed-reset", "card-suppressed",
            // The shared engine scenes lack both account arrivals. Capture #3515 pictures them with synthetic events.
            "card-announced-due", "card-confirmed-reset-no-time", "card-saved-key-waits",
            // No scene shows the run-out beside an announced reset yet (#4668).
            "card-run-out-announced-reset",
            "strip-run-out", "strip-used-up", "strip-failed", "strip-old",
            "a11y-cell", "a11y-cell-states", "a11y-key-and-add",
            // No scene shows these states yet (#4257).
            "card-reset-within-a-day", "card-model-used-up", "card-speed", "card-just-reset",
            // The monthly amount and unfinished removal have no shared scenes yet.
            "tile-monthly-amount-no-limit", "card-monthly-amount-no-limit",
            "tile-key-removal-unfinished", "card-key-removal-unfinished",
            // A line of the menu bar icon's menu is not a picture of a tile or a card.
            "menu-find-quota-bar",
        ]
        pictured.insert("card-spend-no-balance")
        pictured.insert("strip-refill")
        XCTAssertEqual(Set(try WidgetTableRow.table().map(\.id)).subtracting(pictured), withoutPicture)
    }

    private func checkInventory(_ id: String, shots: [Shot]) throws {
        let scenario = try XCTUnwrap(json("desktop/native/tools/ci/design-captures.d/\(id).json") as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        let pictures = shots.map(\.file)
        let written = pictures + ["states.json"]
        XCTAssertEqual(Set(written).subtracting(outputs).sorted(), [], "written by the capture, not in the registry")
        XCTAssertEqual(Set(outputs).subtracting(written).sorted(), [], "in the registry, never written by the capture")
        XCTAssertEqual(Set(written).count, written.count, "the capture writes a file twice")
        XCTAssertEqual(Set(outputs).count, outputs.count, "the registry names a file twice")

        let states = FileManager.default.temporaryDirectory.appendingPathComponent("design-3051-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: states) }
        try writeStates(for: shots, to: states)
        let named = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: states)) as? [String: Any])
        for scene in named.keys {
            XCTAssertTrue(pictures.contains { $0.hasPrefix(scene + "-silver-") }, "states.json names no picture: \(scene)")
        }
    }

    // The wallet uses the same failed account and finished tile as the hover card.
    func drawKeptBalance(into folder: URL) async throws {
        let scene = try XCTUnwrap(cardScenes().first { $0.name == "kept-balance" })
        guard case .subs(let subs) = scene.rows else { throw CocoaError(.coderInvalidValue) }
        var rejected = try XCTUnwrap(subs.first)
        rejected.failure = "http_401"
        rejected.staleRow = true
        let mustAct = WidgetScene(name: scene.name, rows: .subs([rejected]))
        let second = Sub(provider: rejected.provider, plan: "Max", windows: [], balance: 27.50, currency: "USD")
        let twins = WidgetScene(name: scene.name, rows: .subs(subs + [second]))
        let variants = [
            ("kept-balance", scene, true),
            ("kept-balance-hidden", scene, false),
            ("kept-balance-must-act", mustAct, true),
            ("kept-balance-must-act-hidden", mustAct, false),
            ("kept-balance-twins", twins, true),
        ]
        for (sizeName, size) in Self.sizes {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    for (name, variant, showPercentages) in variants {
                        let file = "widget-\(sizeName)-\(name)-\(finish.name)-\(locale.prefix(2)).png"
                        try await withApp(variant, appearance: finish.appearance, size: size, language: language,
                                          showPercentages: showPercentages) { app in
                            let view = app.composition.dock.dockView
                            let words = try XCTUnwrap(view.teTileWordsForChecks(Self.ref(0)))
                            let twin = name == "kept-balance-twins"
                            XCTAssertEqual(words.contains("$18.46"), showPercentages, file)
                            XCTAssertEqual(words.contains("?"), name.hasPrefix("kept-balance-must-act"), file)
                            XCTAssertEqual(words.contains("Pro"), twin, file)
                            XCTAssertEqual(words.contains(language == .english ? "old" : "旧"), !twin || size != .small, file)
                            XCTAssertTrue(words.contains(language == .english ? "Balance" : "余额"), file)
                            try write(try draw(view), to: folder.appendingPathComponent(file))
                        }
                    }
                }
            }
        }
    }

    // MARK: - The pictures

    private struct Shot {
        let file: String
        let take: @MainActor (URL) async throws -> Void
    }

    /// Each capture and the inventory check share the same ordered picture list.
    private func widgetShots() throws -> [Shot] {
        var shots: [Shot] = []
        let widgets = try widgetScenes()
        for scene in widgets {
            for finish in Self.finishes {
                for (sizeName, size) in Self.sizes {
                    for (locale, language) in Self.locales {
                        let name = "widget-states-\(scene.name)-\(finish.name)-\(sizeName)-\(locale).png"
                        shots.append(Shot(file: name, take: { out in
                            try await self.withApp(scene, appearance: finish.appearance, size: size, language: language) { app in
                                try self.write(try self.draw(app.composition.dock.dockView), to: out.appendingPathComponent(name))
                            }
                        }))
                    }
                }
            }
        }

        return shots
    }

    private func cardStateShots() throws -> [Shot] {
        let widgets = try widgetScenes()
        var shots = try cardShots(cardScenes())

        // The saved date after a longer cause than a lost sign-in (#3820).
        for lost in Self.lostCards {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    let name = "card-states-\(lost.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withLostCard(lost, appearance: finish.appearance, language: language) { card, _ in
                            let image = try self.draw(card: card)
                            try Self.checkGlass(image, dark: finish.appearance == .night)
                            try self.write(image, to: out.appendingPathComponent(name))
                        }
                    }))
                }
            }
        }

        // Supplied rows and the empty widget's card: each is what the host builds, drawn by the card view.
        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                for scene in try suppliedScenes(language: language) {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withSuppliedCard(scene, appearance: finish.appearance, language: language) { card in
                            if scene.name == "reading" { XCTAssertEqual(card.bounds.height, 60) }
                            if scene.name == "paid-spend" { try self.assertPaidSpend(card, language: language) }
                            if scene.name.hasPrefix("date-reset-today") {
                                let badge = scene.name.hasSuffix("-badge")
                                XCTAssertEqual(card.teLinesForChecks("sign").map(\.text), badge ? ["?"] : [])
                                let id = "row.reset-event:announced-codex:announced.value"
                                let line = language == .english ? "announced reset today (unconfirmed)" : "官宣 今天 重置（待确认）"
                                try self.assertOneLineEach(card, [(id, line)])
                                XCTAssertLessThanOrEqual(try XCTUnwrap(card.teLinesForChecks(id).first).width, 197)
                            }
                            if scene.name.hasPrefix("fallback-") {
                                try self.assertCannotTell(card, language: language)
                            }
                            if scene.name == "fallback-named" {
                                try self.assertOneLineEach(card, [("running", language == .english ? "running" : "运行中")])
                            }
                            if scene.name == "daily-only" || scene.name == "named-window" {
                                let english = language == .english
                                try self.assertCannotTell(card, language: language)
                                try self.assertOneLineEach(card, [
                                    ("legend.quota", english ? "quota left 34%" : "额度剩 34%"),
                                ])
                            }
                            try self.write(try self.draw(card: card), to: out.appendingPathComponent(name))
                        }
                    }))
                }
                for scene in widgets where scene.emptyCard {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withApp(scene, appearance: finish.appearance, size: .medium, language: language) { app in
                            let card = try self.emptyCard(app.composition.dock)
                            let image = try self.draw(card: card)
                            try Self.checkGlass(image, dark: finish.appearance == .night)
                            try self.write(image, to: out.appendingPathComponent(name))
                        }
                    }))
                }
            }
        }
        return shots
    }

    /// The pictures of cards that an engine row reaches.
    private func cardShots(_ scenes: [WidgetScene]) throws -> [Shot] {
        var shots: [Shot] = []
        for scene in scenes {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withApp(scene, appearance: finish.appearance, size: .medium, language: language) { app in
                            let host = app.composition.dock
                            let member = try scene.cardMember()
                            if scene.name == "lasts" {
                                try host.setWorkingSignals([.init(subscriptionID: member, bindingVerified: true, fresh: true,
                                                                  observedOutput: true, expiresAt: self.wall.addingTimeInterval(240))])
                            }
                            if scene.name == "reset-on-account" {
                                let card = try XCTUnwrap(host.cardContent(for: member))
                                let row = try XCTUnwrap(card.rows.first { $0.id.hasPrefix("reset-event:") })
                                let state = try WidgetTableRow.row("card-arrived-reset")
                                let english = language == .english
                                let words = english ? state.en : state.zh
                                let time = EngineResetEventWording(english: english).time(self.wall.addingTimeInterval(-600), now: self.wall)
                                let cardTime = english ? time.replacingOccurrences(of: " ", with: "\u{00A0}") : time
                                XCTAssertEqual(row.value, words.replacingOccurrences(of: "{time}", with: cardTime))
                            }
                            if scene.name == "counted-used-up" {
                                let card = try XCTUnwrap(host.cardContent(for: member, at: self.wall))
                                let english = language == .english
                                let main = try XCTUnwrap(card.rows.first { $0.id == card.teMainRowID })
                                XCTAssertEqual(main.label, english ? "Week" : "周额")
                                XCTAssertEqual(main.remainingFraction, 0)
                                let title = try XCTUnwrap(card.rows.first { $0.id == "te.conclusion" }?.value)
                                XCTAssertEqual(title, english ? "Weekly used up, back in 1d 2h" : "周额度已用完，1天2时后恢复")
                                let five = try XCTUnwrap(card.rows.first { $0.label == (english ? "5h" : "5时额") })
                                XCTAssertEqual(five.value, english ? "used" : "用完")
                                XCTAssertEqual(five.detail, english ? "in 2h" : "2时后")
                            } else if case .engine = scene.rows, !scene.name.hasPrefix("monthly-old-") {
                                let card = try XCTUnwrap(host.cardContent(for: member, at: self.wall))
                                let count = try XCTUnwrap(card.rows.first { $0.label == "MCP" })
                                XCTAssertEqual(card.rows.filter { $0.label == "MCP" }.count, 1)
                                XCTAssertFalse(count.detail.isEmpty)
                                XCTAssertNotEqual(card.teMainRowID, count.id)
                                if scene.name.hasPrefix("count-only") {
                                    XCTAssertNil(card.teMainRowID)
                                    XCTAssertNil(card.teLegend)
                                    if scene.name == "count-only" {
                                        let title = card.rows.first { $0.id == "te.conclusion" }?.value
                                        XCTAssertEqual(title, language == .english ? "No quota reading" : "还没有额度读数")
                                    } else if scene.name == "count-only-old" {
                                        let title = card.rows.first { $0.id == "te.conclusion" }?.value
                                        XCTAssertEqual(title, language == .english ? "Last reading" : "上次读数")
                                        XCTAssertEqual(count.value, "3")
                                    } else {
                                        let english = language == .english
                                        // live() shifts timestamps, but the engine's finished words keep the scene's 10:30 Shanghai clock.
                                        let lastOK = english ? "last ok 10:15" : "上次成功 10:15"
                                        XCTAssertEqual(count.value, "3")
                                        XCTAssertTrue(card.teDimmed)
                                        XCTAssertEqual(card.teLastOK, lastOK)
                                        let title = try XCTUnwrap(card.rows.first { $0.id == "te.conclusion" }?.value)
                                        XCTAssertTrue(title.contains(english ? "Sign-in expired" : "登录过期"))
                                        XCTAssertTrue(title.hasSuffix(lastOK))
                                    }
                                } else {
                                    let main = try XCTUnwrap(card.rows.first { $0.id == card.teMainRowID })
                                    XCTAssertEqual(main.remainingFraction, 0.4)
                                    XCTAssertEqual(main.label, language == .english ? "Week" : "周额")
                                    XCTAssertNotNil(card.teLegend)
                                }
                            }
                            if scene.name == "peak" { try self.assertPeakRow(host, language: language) }
                            try presentSyntheticHostCard(host, id: member)
                            let fields = host.card.subviews.compactMap { $0 as? NSTextField }
                            if scene.name == "lasts" {
                                XCTAssertTrue(fields.contains { $0.stringValue == (language == .english ? "running" : "运行中") })
                                let surface = try teWidgetScene(WidgetTableRow.scene("card-current"))
                                let row = try XCTUnwrap(surface.rows.first { $0.memberId == member })
                                let window = try XCTUnwrap(row.card?.windows.first { $0.emphasis == .value })
                                let quota = window.value.en
                                XCTAssertTrue(fields.contains { $0.stringValue == (language == .english ? "quota left \(quota)%" : "额度剩 \(quota)%") })
                            }
                            let english = language == .english
                            if scene.name == "count-only-failed" {
                                XCTAssertTrue(fields.contains { $0.stringValue == "3" })
                                let prefix = english ? "last ok " : "上次成功 "
                                XCTAssertTrue(fields.contains { $0.stringValue.contains(prefix) })
                            }
                            if ["current", "deck-overlap", "monthly-only", "all-windows", "reserve",
                                "reset-on-account"].contains(scene.name) {
                                try self.assertCannotTell(host.card, language: language)
                            }
                            if scene.name == "failed-must-act-no-reading" {
                                let painted = host.card.subviews.flatMap { [$0] + $0.subviews }
                                    .compactMap { $0 as? NSTextField }.filter { !$0.isHidden }
                                    .map(\.stringValue).joined(separator: "\n")
                                // The engine dates the scene's own last read, 12/12. 12/18 in the state row is an example.
                                let words = english ? ["?", "Sign-in expired", "last ok 12/12", "Sign in to Gemini again"]
                                    : ["?", "登录过期", "上次成功 12/12", "重新登录 Gemini 后再读"]
                                for word in words { XCTAssertTrue(painted.contains(word), word + "\n" + painted) }
                                XCTAssertFalse(painted.contains("%"), "no quota value without a reading\n" + painted)
                            }
                            if scene.name == "current" || scene.name == "monthly-only" {
                                let monthly = scene.name == "monthly-only"
                                let reading = try XCTUnwrap(host.dockView.presentedReadingsForChecks[member])
                                let window = monthly ? "monthly:2592000:main:main" : "weekly:604800:main:main"
                                XCTAssertEqual(reading.selectedWindowID, window)
                                XCTAssertNotNil(reading.selectedResetAt)
                                // The engine's finished words keep the scene's clock, not this run's.
                                let answer = try XCTUnwrap(app.composition.contentProvider.surfaceRows()
                                    .first { $0.memberId == member }?.card)
                                let basis = english ? answer.basis.en : answer.basis.zh
                                try self.assertOneLineEach(host.card, [("te.basis", basis)])
                                let bar = try XCTUnwrap(host.card.subviews.first {
                                    $0.accessibilityIdentifier() == "dock.card.quota.quota:" + window
                                })
                                XCTAssertEqual(bar.bounds.width, 212)
                                XCTAssertTrue(host.card.subviews.contains {
                                    $0.accessibilityIdentifier() == "dock.card.reset.quota:" + window
                                })
                            } else if scene.name == "lasts" || scene.name == "monthly-lasts" {
                                let monthly = scene.name == "monthly-lasts"
                                let expected = english ? (monthly ? "Monthly" : "Weekly") + " lasts to its reset"
                                    : (monthly ? "月额度" : "周额度") + "够用到下次重置"
                                XCTAssertTrue(fields.contains { $0.stringValue == expected }, fields.map(\.stringValue).joined(separator: "\n"))
                                let headline = host.card.teLinesForChecks("te.conclusion")
                                XCTAssertEqual(headline.map(\.text), [expected])
                                XCTAssertLessThanOrEqual(try XCTUnwrap(headline.first).width, 212)
                            } else if scene.name.hasPrefix("monthly-old") {
                                let answer = try XCTUnwrap(app.composition.contentProvider.surfaceRows()
                                    .first { $0.memberId == member }?.card)
                                let old = try XCTUnwrap(answer.oldMonthly)
                                var words = english ? old.text.en : old.text.zh
                                if scene.name == "monthly-old" {
                                    let row = try WidgetTableRow.row("card-monthly-amount-old")
                                    words = english ? row.en : row.zh
                                } else if scene.name == "monthly-old-yesterday" || scene.name == "monthly-old-hours" {
                                    // The week is read now: only the month's line is old.
                                    XCTAssertFalse(answer.windows.isEmpty)
                                    XCTAssertFalse(answer.dimmed)
                                } else {
                                    // The headline and the line under it are the engine's, never the month's amount.
                                    let title = english ? answer.conclusion.en : answer.conclusion.zh
                                    let basis = english ? answer.basis.en : answer.basis.zh
                                    try self.assertOneLineEach(host.card, [("te.conclusion", title), ("te.basis", basis)])
                                    // A week that is old too greys the card and keeps its own, later reading time. So does
                                    // an old card with no quota left, whose account was read after the month.
                                    XCTAssertEqual(answer.windows.isEmpty, scene.name != "monthly-old-week-old")
                                    XCTAssertEqual(answer.dimmed, scene.name != "monthly-old-alone")
                                    XCTAssertNotEqual(answer.basis.en, old.read.en)
                                }
                                // The month's line is a row of its own, under the card's rows.
                                let grouped = host.card.subviews.flatMap(\.subviews).compactMap { ($0 as? NSTextField)?.stringValue }
                                XCTAssertTrue(grouped.contains(words), grouped.joined(separator: "\n"))
                                // Neither the amount nor its time is cut: the time ends the last line drawn.
                                let drawn = host.card.teLinesForChecks("row.monthly-credits.value")
                                XCTAssertTrue(drawn.allSatisfy { $0.width <= 212 })
                                let last = try XCTUnwrap(drawn.last).text
                                XCTAssertTrue(last.hasSuffix(english ? old.read.en : old.read.zh), last)
                            } else if scene.name == "long-names" {
                                let name = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.name" })
                                let plan = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.plan" })
                                XCTAssertEqual(name.bounds.width - 4, 120)
                                XCTAssertGreaterThan(name.attributedStringValue.size().width, 120)
                                XCTAssertGreaterThan(plan.attributedStringValue.size().width, plan.bounds.width - 4)
                            } else if scene.name == "prepaid" || scene.name.hasPrefix("kept-balance") {
                                let title = english ? "$18.46 Wallet balance" : "$18.46 钱包余额"
                                let basis: String
                                switch scene.name {
                                case "kept-balance": basis = english ? "Last read 01:17" : "上次读数 01:17"
                                case "kept-balance-recent": basis = english ? "read 25 min ago" : "25 分钟前读到"
                                case "kept-balance-yesterday": basis = english ? "Last read yesterday" : "上次读数 昨天"
                                case "kept-balance-dated": basis = english ? "Last read 12/18" : "上次读数 12/18"
                                default: basis = english ? "Pay as you go · No reset" : "按量付费 · 没有重置"
                                }
                                try self.assertOneLineEach(host.card, [("te.conclusion", title), ("te.basis", basis)])
                            } else if scene.name == "overage" {
                                XCTAssertEqual(host.card.bounds.height, 60)
                            } else if scene.name == "reset-on-account" {
                                let parts = fields.compactMap { $0.accessibilityIdentifier() }
                                    .filter { $0.hasPrefix("dock.card.text.row.reset-event:") }
                                XCTAssertEqual(parts.compactMap { $0.components(separatedBy: ".").last }, ["label", "pill", "value", "detail"])
                            }
                            let overlaps = scene.name == "deck-overlap"
                            if overlaps { host.card.setTEDeckOverlap(true) }
                            let image = try self.draw(card: host.card)
                            try Self.checkGlass(image, dark: finish.appearance == .night, overlaps: overlaps)
                            try self.write(image, to: out.appendingPathComponent(name))
                        }
                    }))
                }
            }
        }
        return shots
    }

    // MARK: - Widget scenes

    private struct Window {
        /// "session", "weekly" or "monthly".
        let role: String
        let left: Int?
        let resetHours: Double?
        var full = false
    }

    private struct Sub {
        /// An id of desktop/tests/cockpit/fidelity/provider-surfaces.json.
        let provider: String
        var plan = "Pro"
        var windows: [Window]
        var state = "fresh"
        var value = "current"
        var age: TimeInterval = 120
        var failure: String? = nil
        var runOutHours: Double? = nil
        /// The engine says of every window that it lasts to its reset.
        var lasting = false
        var reserve = false
        var resetArrived = false
        /// A prepaid API account’s wallet.
        var balance: Double? = nil
        var currency = "CNY"
        /// The engine's return time of a used-up quota or of paid use, already rounded: value, unit (English, Chinese).
        var back: (value: String, en: String, zh: String)? = nil
        /// The failure came from a read with a key, for a tool that also has a sign-in (#4290).
        var keyRoute = false
        /// Never read once, and automatic reading is paused after `failure` (#3001).
        var paused = false
        /// A kept reading as the engine sends it: a stale row, with `failure` on its account.
        var staleRow = false
        var displayName: [String: String]? = nil
    }

    private enum Rows {
        case table(String)
        // A finished engine scene outside the shared widget state table.
        case engine(String)
        /// Subscriptions with a reading.
        case subs([Sub])
        /// One row without an account, as the engine sends it for a tool it did not read.
        case unreadRow(consent: String, code: String)
        /// No rows at all.
        case none
        /// The engine has not delivered any rows yet.
        case silent
    }

    private struct WidgetScene {
        let name: String
        var rows: Rows
        /// The engine scene whose one tile a widget without subscriptions draws; "" is the shipped tile without an answer.
        var empty: String? = nil
        /// The widget has a card that says why it is empty.
        var emptyCard = false
        var paused = false
        var hidden = false
        // The counted quota and the old month belong to Codex. The separate MCP count captures use Zai.
        var engineCardTool: String {
            name == "counted-used-up" || name.hasPrefix("monthly-old-") ? "codex" : ReaderKeyProvider.zai.rawValue
        }

        @MainActor func cardMember() throws -> String {
            if case .engine(let scene) = rows {
                let surface = try teWidgetScene(scene)
                return try XCTUnwrap(surface.rows.first { $0.rowId == engineCardTool }).memberId
            }
            guard case .table(let id) = rows else { return DesignCapture3051.ref(0) }
            let surface = try teWidgetScene(WidgetTableRow.scene(id))
            if name == "current" || name == "lasts" {
                return try XCTUnwrap(surface.rows.first { $0.rowId == "codex" }).memberId
            }
            return try WidgetTableRow.cardRow(id, in: surface).memberId
        }
    }

    private func week(_ left: Int?, _ hours: Double? = 100) -> Window { Window(role: "weekly", left: left, resetHours: hours) }
    private func widgetScenes() throws -> [WidgetScene] {
        [
            WidgetScene(name: "return", rows: .table("tile-used-up")),
            WidgetScene(name: "plans", rows: .table("widget-twins")),
            WidgetScene(name: "kept", rows: .table("tile-failed-must-act-kept-reading")),
            WidgetScene(name: "peak", rows: .table("tile-peak")),
            WidgetScene(name: "empty-none", rows: .table("widget-none"), emptyCard: true),
            WidgetScene(name: "empty-reading", rows: .table("widget-reading"), emptyCard: true),
            WidgetScene(name: "empty-permission", rows: .table("tile-no-consent"), emptyCard: true),
            WidgetScene(name: "empty-cannot-read", rows: .unreadRow(consent: "implicit", code: "not_signed_in"),
                        empty: "causes", emptyCard: true),
            WidgetScene(name: "empty-no-reading-yet", rows: .unreadRow(consent: "implicit", code: "no_usage_windows"),
                        empty: "nothing_to_show", emptyCard: true),
            WidgetScene(name: "empty-paused", rows: .none, empty: "", emptyCard: true, paused: true),
            WidgetScene(name: "empty-all-hidden", rows: .table("widget-all-hidden"), hidden: true),
        ]
    }

    // MARK: - Card scenes

    private func countCardScenes() -> [WidgetScene] {
        let cards: [(String, Rows)] = [
            ("count-only", .engine("count-only")),
            ("count-only-old", .engine("count-only-old")),
            ("count-only-failed", .engine("count-only-failed")),
            ("count-tightest", .engine("mcp")),
            ("count-used-up", .engine("count-used-up")),
        ]
        return cards.map { WidgetScene(name: $0.0, rows: $0.1) }
    }

    /// Each card is the first subscription of its rows.
    private func cardScenes() throws -> [WidgetScene] {
        func keptBalance(age: TimeInterval) -> Sub {
            Sub(provider: ReaderKeyProvider.deepseek.rawValue, windows: [], state: "stale",
                value: "retained", age: age, failure: "network", balance: 18.46, currency: "USD")
        }
        let cards: [(String, Rows)] = [
            ("current", .table("card-cannot-tell")),
            ("deck-overlap", .table("card-cannot-tell")),
            ("lasts", .table("card-current")),
            ("all-windows", .table("card-all-windows")),
            ("run-out", .table("card-run-out")),
            ("used-up", .table("card-used-up")),
            ("counted-used-up", .engine("card_counted_used_up")),
            ("used-up-unknown", .table("card-used-up-unknown")),
            ("old", .table("card-old")),
            // These three combinations have no state row of their own.
            ("old-at-zero", .subs([Sub(provider: "codex", windows: [week(0)], state: "stale", value: "retained", age: 1_800)])),
            ("old-two-plans", .subs([Sub(provider: "codex", plan: "Max", windows: [week(34)], state: "stale", value: "retained",
                                         age: 1_500), Sub(provider: "codex", windows: [week(62)])])),
            ("failed-kept", .table("card-failed-no-action-kept")),
            ("failed-must-act-kept", .table("card-failed-must-act-kept")),
            ("failed-must-act-no-reading", .table("card-failed-must-act-no-reading")),
            ("reserve", .table("card-reserve")),
            ("overage", .table("card-overage")),
            ("prepaid", .table("card-prepaid")),
            ("kept-balance", .subs([keptBalance(age: 4_800)])),
            ("kept-balance-recent", .subs([keptBalance(age: 1_500)])),
            ("kept-balance-yesterday", .subs([keptBalance(age: 86_400)])),
            ("kept-balance-dated", .subs([keptBalance(age: 3 * 86_400)])),
            ("monthly-only", .table("card-monthly-only")),
            ("monthly-lasts", .table("card-monthly-only")),
            ("monthly-old", .table("card-monthly-amount-old")),
            // No state row holds these: the old month with no quota above it, under a week that is old too, on an old card
            // with no quota left, and read yesterday or hours ago (#4697).
            ("monthly-old-alone", .engine("monthly_credits_old_alone")),
            ("monthly-old-week-old", .engine("monthly_credits_old_week_old")),
            ("monthly-old-no-window", .engine("monthly_credits_old_no_window")),
            ("monthly-old-yesterday", .engine("monthly_credits_old_yesterday")),
            ("monthly-old-hours", .engine("monthly_credits_old_hours")),
            ("long-names", .table("card-long-names")),
            ("peak", .table("card-peak")),
            ("reset-on-account", .subs([Sub(provider: "codex", windows: [week(80)], resetArrived: true)])),
        ]
        return cards.map { WidgetScene(name: $0.0, rows: $0.1) }
    }

    // MARK: - The app with a scene

    private static func ref(_ index: Int) -> String { String(format: "%016x", index + 1) }

    /// The app on the right edge with the scene's rows, through its normal entry, once the widget shows them.
    private func withApp(_ scene: WidgetScene, appearance: SettingsTheme, size: SettingsSize, language: SettingsLanguage,
                         showPercentages: Bool = true,
                         autoHide: Bool = false,
                         _ body: @MainActor (EngineDockMenuApplication) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-3051-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language
            p.te.appearance = appearance; p.showPercentages = showPercentages; p.autoHide = autoHide
            if scene.name == "counted-used-up" { p.percentageMode = .used }
            for _ in 0..<16 { p.onboarding.next() }
        }
        // On December 21 at 02:37 local time, the 80-minute-old balance was read at 01:17
        // and the three-day-old balance on December 18. The lost sign-in uses the same day.
        let wall: Date
        switch scene.name {
        case "kept-balance", "kept-balance-recent", "kept-balance-yesterday", "kept-balance-dated":
            wall = try XCTUnwrap(Calendar(identifier: .gregorian).date(from: DateComponents(
                year: 2039, month: 12, day: 21, hour: 2, minute: 37)))
        case "failed-must-act-no-reading":
            wall = try XCTUnwrap(Calendar(identifier: .gregorian).date(from: DateComponents(
                year: 2039, month: 12, day: 21, hour: 10, minute: 40)))
        default:
            wall = self.wall
        }
        var subs: [Sub] = []
        let rows: WireRowsSnapshot
        let finished: WireSurfaces?
        switch scene.rows {
        case .engine(let name):
            (rows, finished) = try WidgetTableRow.live(name, at: wall)
        case .table(let id):
            let live = try WidgetTableRow.live(WidgetTableRow.scene(id), at: wall, cardFixture: scene.name)
            rows = live.0
            finished = live.1
        case .subs(let value):
            subs = value
            rows = try snapshot(value, at: wall)
            if let name = scene.empty {
                finished = try engineWidget(teWidgetScene(name).rows)
            } else {
                finished = try tiles(subs, peak: false)
            }
        case .unreadRow(let consent, let code):
            rows = try unreadSnapshot(consent: consent, code: code)
            finished = try engineWidget(teWidgetScene(XCTUnwrap(scene.empty)).rows)
        case .none, .silent:
            rows = try snapshot([])
            finished = nil
        }
        let silent: Bool
        if case .silent = scene.rows { silent = true } else { silent = false }
        let now = wall
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, store -> any EngineClient in
                if silent { return QuietEngine(store: store) }
                return WP15Engine(store: store, rows: rows, finished: finished)
            }, activateSettings: {})
        app.composition.dock.teStatedRowsForChecks = nil
        if case .table(let id) = scene.rows, let surface = finished?.widget,
           ["lasts", "long-names"].contains(scene.name) {
            let member = try scene.cardMember()
            let source = try XCTUnwrap(surface.rows.first { $0.memberId == member }, id)
            let fixture = scene.name == "lasts" ? "lastsCapture" : scene.name
            let card = try teCardRow(teHoverCard(fixture), id: member, tool: source.rowId)
            app.composition.contentProvider.surfaceRows = { [card] }
        } else if scene.name == "monthly-only", let surface = finished?.widget {
            let member = try scene.cardMember()
            let source = try XCTUnwrap(surface.rows.first { $0.memberId == member })
            let card = try teCardRow(teCannotTell(XCTUnwrap(source.card)), id: member, tool: source.rowId)
            app.composition.contentProvider.surfaceRows = { [card] }
        } else if scene.name == "spend-no-balance", let surface = finished?.widget {
            let source = try XCTUnwrap(surface.rows.first { $0.tile == .nothing })
            let card = try teCardRow(teHoverCard("spent_capture"), id: source.memberId, tool: source.rowId)
            app.composition.contentProvider.surfaceRows = { [card] }
        } else if case .subs = scene.rows, scene.empty == nil, let first = subs.first {
            let key: String
            if let failure = first.failure, !scene.name.hasPrefix("kept-balance") {
                let words = try engineWords(failure, tool: first.provider, keyRoute: first.keyRoute)
                let cause = try XCTUnwrap(words["text"] as? [String: String])
                let step = try XCTUnwrap(words["nextStep"] as? [String: String])
                key = try causeCardKey(failure, XCTUnwrap(cause["en"]), XCTUnwrap(step["en"]))
            } else {
                key = scene.name.hasPrefix("kept-balance") ? "kept-balance" : scene.name
            }
            var answer = try teHoverCard(key)
            if let basis = Self.keptBalanceAges[scene.name] { answer = try teEdited(answer) { $0["basis"] = basis } }
            let card = try teCardRow(answer, id: Self.ref(0), tool: first.provider)
            app.composition.contentProvider.surfaceRows = { [card] }
        }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        var failure: Error?
        do {
            let dock = app.composition.dock
            if scene.hidden {
                for _ in 0..<500 where dock.dockView.presentedReadingsForChecks.isEmpty {
                    try await Task.sleep(for: .milliseconds(10))
                }
                for id in rows.projection.rows.flatMap(\.accounts).compactMap(\.subscriptionRef) {
                    _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.visible(id, false))
                }
            }
            if scene.paused {
                dock.pauseForLifecycle()
                app.allowDockPresentation()
            }
            // The tiles are asked for after the rows arrive.
            let expected = (finished ?? WireOfflineSurfaces.loading).widget.rows.map { language == .chinese ? $0.spoken.zh : $0.spoken.en }
            func ready() -> Bool {
                guard dock.dockView.teTilesForChecks.map(\.spoken) == expected else { return false }
                if case .subs = scene.rows, scene.empty == nil { return dock.dockView.presentedReadingsForChecks.count == subs.count }
                return true
            }
            for _ in 0..<500 where !ready() { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(ready(), "\(scene.name): \(dock.dockView.teTilesForChecks.map(\.spoken))")
            if case .table("card-peak") = scene.rows { try await deliverPeak(to: app) }
            try await body(app)
        } catch { failure = error }
        app.composition.dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    /// The row of `card-peak` that states the peak, with the times moved to this run.
    private func peakCardRow() throws -> WireSurfaceRow {
        let id = "card-peak"
        return try WidgetTableRow.cardRow(id, in: WidgetTableRow.live(WidgetTableRow.scene(id), at: wall).1.widget)
    }

    /// The hover card takes a peak from the cockpit's reply, not from the engine's finished card (#3141): send a confirmed
    /// peak that ends when the finished card says, then the same rows once more, and wait for the card's row.
    private func deliverPeak(to app: EngineDockMenuApplication) async throws {
        let row = try peakCardRow()
        // Establish the first answer before the cockpit and the next sequence
        // arrive. The synthetic engine returns the same card for both queries.
        let host = app.composition.dock
        for _ in 0..<500 {
            if try host.cardContent(for: row.memberId, at: wall) != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let first = try XCTUnwrap(host.cardContent(for: row.memberId, at: wall))
        XCTAssertFalse(first.rows.contains { $0.id == "te.peak" })
        let stamp = ISO8601DateFormatter()
        var value = try XCTUnwrap(json("schema/app-cli/captures/WireCockpitData.json") as? [String: Any])
        var details = try XCTUnwrap(value["details"] as? [String: Any])
        for key in ["subscriptions", "sessions", "alerts", "forecasts", "recentSessions"] { details[key] = [Any]() }
        details["peaks"] = [["rowId": row.rowId, "status": "confirmed",
                             "startsAt": stamp.string(from: wall.addingTimeInterval(-3600)),
                             "endsAt": try XCTUnwrap(row.card?.peakUntil?.rawValue)]]
        value["details"] = details
        let cockpit = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: value))
        let rows = try WidgetTableRow.live(WidgetTableRow.scene("card-peak"), at: wall, later: true).0
        try await Self.deliver(cockpit, rows: rows, to: app)
        for _ in 0..<500 {
            let card = try app.composition.dock.cardContent(for: row.memberId, at: wall)
            if let card, card.rows.contains(where: { $0.id == "te.peak" }) {
                XCTAssertEqual(card.rows.filter { $0.id != "te.peak" }, first.rows)
                return
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The next rows delivery did not rebind the card with its confirmed peak")
    }

    private static func deliver(_ cockpit: WireCockpitData, rows: WireRowsSnapshot, to app: EngineDockMenuApplication) async throws {
        let store = app.composition.store
        let delivery = try XCTUnwrap(store.snapshot.delivery)
        await store.consume(.response(requestID: .string("synthetic-peak"), .cockpit(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: cockpit), delivery: delivery))))
        await store.consume(.rowsChanged(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: rows), delivery: delivery),
            invalidRowCount: rows.projection.invalidRowCount))
    }

    private func assertPeakRow(_ host: StaticDockPreviewHost, language: SettingsLanguage) throws {
        let row = try peakCardRow(), english = language == .english
        let until = try XCTUnwrap(EngineResetTimestampContract.date(row.card?.peakUntil))
        let card = try XCTUnwrap(host.cardContent(for: row.memberId, at: wall))
        let peak = try XCTUnwrap(card.rows.first { $0.id == "te.peak" }, "The peak card has no peak row")
        XCTAssertEqual(peak.label, english ? "Peak" : "高峰")
        XCTAssertEqual(peak.value, TEWidgetCardWords.peakNow(until: until, chinese: !english))
    }

    /// The engine's finished tiles for these subscriptions, one each (`cli/internal/surfaces` states them in the app).
    private func tiles(_ subs: [Sub], peak: Bool) throws -> WireSurfaces {
        let providers = try XCTUnwrap(json("desktop/tests/cockpit/fidelity/provider-surfaces.json") as? [[String: Any]])
        return try engineWidget(subs.enumerated().map { index, sub in
            let provider = try XCTUnwrap(providers.first { $0["id"] as? String == sub.provider }, sub.provider)
            let vendor = provider["vendorKey"] as? String, name = "\(sub.provider) \(index + 1)"
            let twin = subs.filter { $0.provider == sub.provider }.count > 1, plan = twin ? (sub.plan, sub.plan) : ("", "")
            let window = sub.windows.first, left = window?.left ?? 0
            let word = window?.role == "session" ? ("5时", "5h") : window?.role == "monthly" ? ("月", "mo") : ("周", "wk")
            if let balance = sub.balance {
                let amount = String(format: "$%.2f", balance)
                let kept = sub.value == "retained"
                let act = kept && sub.failure == "http_401"
                return try engineTile(Self.ref(index), kept ? .kept : .amount, vendor: vendor, plan: plan,
                                      label: kept ? ("旧", "old") : ("余额", "Balance"),
                                      value: (amount, amount), under: ("余额", "Balance"),
                                      mark: act ? .question : .none, needsUser: act ? true : nil, spoken: (name, name))
            }
            if window?.full == true, let back = sub.back {
                return try engineTile(Self.ref(index), .paidUse, vendor: vendor, plan: plan, label: ("恢复", "back"),
                                      value: (String(back.zh.dropLast()), String(back.en.dropLast())),
                                      unit: (String(back.zh.suffix(1)), String(back.en.suffix(1))), under: ("超额", "Overage"), spoken: (name, name))
            }
            let kept = sub.value == "retained"
            if left == 0, !kept {
                return try engineTile(Self.ref(index), .usedUp, vendor: vendor, plan: plan, label: ("恢复", "back"),
                                      value: (sub.back?.value ?? "—", sub.back?.value ?? "—"), unit: (sub.back?.zh ?? "", sub.back?.en ?? ""),
                                      lit: 0, spoken: (name, name))
            }
            let act = sub.failure == "login_expired", hours = window?.resetHours
            let days = hours.map { $0 < 24 ? ("\(Int($0.rounded(.up)))时后", "in \(Int($0.rounded(.up)))h")
                : ("\(Int(($0 / 24).rounded(.up)))天后", "in \(Int(($0 / 24).rounded(.up)))d") }
            return try engineTile(Self.ref(index), kept ? .kept : .normal, vendor: vendor, plan: plan, label: kept ? ("旧", "old") : word,
                                  value: (String(left), String(left)), unit: ("%", "%"), reset: kept ? nil : days,
                                  mark: act ? .question : sub.runOutHours != nil ? .inverted : .none,
                                  lit: Int((Double(left) / 100 * 12).rounded(.up)), needsUser: act ? true : nil,
                                  peak: peak && index == 0, spoken: (name, name))
        })
    }

    // MARK: - Synthetic rows

    /// A checked-in JSON file, by its path from the repository root.
    private func json(_ path: String) throws -> Any {
        try Self.fixture(path)
    }

    private static func fixture(_ path: String) throws -> Any {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../" + path).standardizedFileURL
        return try JSONSerialization.jsonObject(with: Data(contentsOf: file))
    }

    private func captured() throws -> (root: [String: Any], projection: [String: Any], row: [String: Any]) {
        let root = try XCTUnwrap(json("schema/app-cli/captures/WireRowsSnapshot.json") as? [String: Any])
        let projection = try XCTUnwrap(root["projection"] as? [String: Any])
        return (root, projection, try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first))
    }

    private func decoded(_ root: [String: Any], _ projection: [String: Any], rows: [[String: Any]],
                         forecasts: [[String: Any]] = [], resetEvents: [[String: Any]] = []) throws -> WireRowsSnapshot {
        var root = root, projection = projection
        projection["rows"] = rows; projection["forecasts"] = forecasts
        projection["resetEvents"] = resetEvents; projection["unread"] = ["records": [[String: Any]]()]
        root["projection"] = projection
        let result = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        // The decoder puts a placeholder for a row it refuses and drops forecasts it cannot read; neither may pass.
        XCTAssertEqual(result.projection.invalidRowCount, 0, "a synthetic row was refused")
        XCTAssertEqual(result.projection.forecasts?.count, forecasts.count, "the synthetic forecasts were dropped")
        return result
    }

    /// A row that cannot be read or may not be read yet: it has no account, so the widget has nothing to draw for it.
    func unreadSnapshot(consent: String, code: String, provider: ReaderKeyProvider? = nil) throws -> WireRowsSnapshot {
        let (root, projection, template) = try captured()
        var row = template
        row.removeValue(forKey: "quotaDisplay"); row.removeValue(forKey: "refreshNotBefore")
        let tool = provider?.rawValue ?? "gemini"
        row["id"] = tool
        row["vendorKey"] = provider?.rawValue ?? "google"
        let name = provider?.title ?? SettingsText("Gemini CLI", "Gemini CLI")
        row["name"] = ["en": name.english, "zh": name.chinese]
        row["consent"] = consent; row["surfaces"] = ["menu", "settings"]; row["accounts"] = [[String: Any]]()
        row["state"] = consent == "unset" ? "needs_consent" : code == "no_usage_windows" ? "empty" : "needs_action"
        let words = try engineWords(code, tool: tool)
        row["reason"] = ["code": code, "class": try XCTUnwrap(words["class"]), "text": try XCTUnwrap(words["text"])]
        let action = provider == nil ? "none" : try XCTUnwrap(words["action"] as? String)
        row["nextStep"] = ["action": action, "text": try XCTUnwrap(words["nextStep"])]
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        row.removeValue(forKey: "stateAfterExpiry")
        return try decoded(root, projection, rows: [row])
    }

    static func providerID(for code: String) throws -> String {
        switch code {
        case "schema_changed", "option_rejected": return "kiro"
        case "unsupported_client": return "gemini"
        case "keychain_denied", "keychain_not_found", "saved_key_refused", "key_save_unconfirmed": return "zai"
        case "network", "file_unreadable", "parse_error": return "codex"
        case "login_expired": return "gemini"
        default: throw CocoaError(.coderInvalidValue)
        }
    }

    /// The same engine rows feed the Deck, the Settings window and the hover cards.
    func failureRows(_ code: String, kept: Bool) throws -> WireRowsSnapshot {
        let provider = try Self.providerID(for: code)
        let state = ["keychain_denied", "keychain_not_found"].contains(code) ? "needs_keychain" :
            ["unsupported_client", "saved_key_refused", "key_save_unconfirmed"].contains(code) ? "needs_action" : "failed"
        return try snapshot([Sub(provider: provider, windows: kept ? [week(34)] : [], state: state,
                                 value: kept ? "retained" : "none", age: 4_800, failure: code)])
    }

    func testStatusTooltipAndSpokenHelpFollowCountingInBothLanguages() async throws {
        let now = wall
        let rows = try snapshot([
            Sub(provider: "cursor", windows: [week(43)]),
            Sub(provider: "codex", windows: [week(72)], displayName: [
                "en": "North Atlantic Research and Engineering Team",
                "zh": "北大西洋研究与工程团队的共享订阅"
            ]),
            Sub(provider: "claude", windows: [week(64)], state: "stale", value: "retained",
                age: 4_800, failure: "timeout", staleRow: true),
            Sub(provider: ReaderKeyProvider.deepseek.rawValue, windows: [], balance: 18.46, currency: "USD")
        ])
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { preferences in
            preferences.menuDisplay = .tightest
            preferences.showDock = false
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, engine in WP15Engine(store: engine, rows: rows) }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        let weekly = "weekly:604800:main:main"
        let step = (en: "Check the connection; it retries on its own", zh: "请检查网络，会自动重试")
        teAnswerMenus(app.composition, [
            "cursor": try teMenuCard(window: weekly, left: 43,
                line: ("Cursor · 43% · Reading available", "Cursor · 43% · 已读到用量")),
            "codex": try teMenuCard(window: weekly, left: 72, line: (
                "North Atlantic Research and Engineering Team · 72% · Reading available",
                "北大西洋研究与工程团队的共享订阅 · 72% · 已读到用量")),
            "claude": try teMenuCard(window: weekly, left: 64, line: (
                "Claude Code · 64% · Can't reach the service · " + step.en,
                "Claude Code · 64% · 连不上服务 · " + step.zh)),
            ReaderKeyProvider.deepseek.rawValue: try teMenuCard(window: nil, line: (
                "DeepSeek API · This plan reports no usage percentage; only the balance is shown",
                "DeepSeek API · 该订阅不提供用量百分比，只显示余额")),
        ])
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        let button = NSButton()
        let editor = app.settingsHost.application.editor
        for language in [SettingsLanguage.english, .chinese] {
            _ = try await editor.commit(SettingsB21Edit.language(language))
            for mode in [PercentageMode.used, .remaining] {
                _ = try await editor.commit(SettingsB20Edit.percentageMode(mode))
                let presentation = app.composition.menuPresentation
                app.applyStatusContent(to: button, detail: presentation.detail)
                let title = mode == .used ? "57%" : "43%"
                let basis = language == .english
                    ? (mode == .used ? "Used" : "Remaining")
                    : (mode == .used ? "已用" : "剩余")
                let lines = try XCTUnwrap(app.composition.presentedContent.menuStatusLines)
                XCTAssertEqual(lines.count, 4)
                XCTAssertEqual(button.title, title)
                XCTAssertEqual(button.toolTip, lines.joined(separator: " · "))
                XCTAssertEqual(button.accessibilityHelp(), button.toolTip)
                XCTAssertTrue(lines.contains { $0.contains(basis + " " + title) })
                XCTAssertTrue(lines.contains { $0.contains(language == .english ? "North Atlantic" : "北大西洋") })
                // The engine's line for a current balance states no amount.
                let balance = try XCTUnwrap(lines.first { $0.contains("DeepSeek API") })
                XCTAssertFalse(balance.contains("%"))
                for label in ["Used", "Remaining", "已用", "剩余"] {
                    XCTAssertFalse(balance.contains(label), balance)
                }
                let kept = try XCTUnwrap(lines.first { $0.contains(language == .english ? "Can't reach the service" : "连不上服务") })
                XCTAssertTrue(kept.contains(basis + (mode == .used ? " 36%" : " 64%")))
                XCTAssertTrue(kept.contains(language == .english ? "retries on its own" : "会自动重试"))
            }
        }
    }

    private func snapshot(_ subs: [Sub], at date: Date? = nil) throws -> WireRowsSnapshot {
        let wall = date ?? self.wall
        let (root, projection, template) = try captured()
        let accountTemplate = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let windowTemplate = try XCTUnwrap((accountTemplate["windows"] as? [[String: Any]])?.first)
        let providers = try XCTUnwrap(json("desktop/tests/cockpit/fidelity/provider-surfaces.json") as? [[String: Any]])
        let formatter = ISO8601DateFormatter()
        func stamp(_ offset: TimeInterval) -> String { formatter.string(from: wall.addingTimeInterval(offset)) }
        let far = "2099-01-01T00:00:00Z"
        let stale: [String: Any] = ["code": "stale_reading",
                                    "text": ["en": "A retained reading is shown", "zh": "正在显示保留的旧读数"]]
        var rows: [[String: Any]] = [], forecasts: [[String: Any]] = [], used: [String: Int] = [:]
        for (index, sub) in subs.enumerated() {
            let provider = try XCTUnwrap(providers.first { $0["id"] as? String == sub.provider }, sub.provider)
            let name = try XCTUnwrap(provider["name"] as? String)
            used[sub.provider, default: 0] += 1
            let rowID = used[sub.provider] == 1 ? sub.provider : "\(sub.provider)-\(used[sub.provider] ?? 0)"
            var account = accountTemplate
            for key in ["quotaDisplay", "nextChangeAt", "activity", "resetCards", "today",
                        "refreshNotBefore", "sourceDetail", "widgetRefill"] {
                account.removeValue(forKey: key)
            }
            account["credits"] = NSNull()
            account["subscriptionRef"] = Self.ref(index); account["accountLocator"] = Self.ref(index)
            account["route"] = sub.staleRow ? "api_key_api" : "runtime_rpc"; account["valueState"] = sub.value
            account["plan"] = ["id": sub.plan.lowercased().replacingOccurrences(of: " ", with: "-"),
                               "name": ["en": sub.plan, "zh": sub.plan]]
            account["lastFailure"] = NSNull()
            account["observedAt"] = stamp(-sub.age)
            let firstReset = sub.windows.first?.resetHours.map { $0 * 3600 }
            account["freshUntil"] = sub.value == "current" ? far : stamp(firstReset ?? 3_600)
            account["windows"] = sub.windows.map { spec -> [String: Any] in
                var window = windowTemplate
                for key in ["modelScope", "displayUntil", "displayEnds", "nextChangeAt", "expiresAt", "source", "full"] {
                    window.removeValue(forKey: key)
                }
                for key in ["remainingPercent", "resetsAt", "observedAt", "validUntil"] { window[key] = NSNull() }
                let seconds = spec.role == "session" ? 18_000 : spec.role == "weekly" ? 604_800 : 2_592_000
                let label: [String: String] = spec.role == "session" ? ["en": "5 hours", "zh": "5 小时"]
                    : spec.role == "weekly" ? ["en": "Weekly", "zh": "每周"] : ["en": "Monthly", "zh": "每月"]
                window["id"] = "\(spec.role):\(seconds):main:main"; window["role"] = spec.role
                window["durationSeconds"] = seconds; window["label"] = label
                window["limitKey"] = spec.role == "session" ? "five_hour" : spec.role
                window["poolKey"] = "main"; window["current"] = sub.value == "current"
                let reset = spec.resetHours.map { stamp($0 * 3600) }
                if let left = spec.left {
                    window["remainingPercent"] = left
                    window["observedAt"] = stamp(-sub.age)
                    window["validUntil"] = reset ?? far
                }
                if let reset { window["resetsAt"] = reset }
                if spec.full { window["full"] = true }
                return window
            }
            if sub.reserve {
                let expiry = stamp(1_465_200)
                account["resetCards"] = ["state": "complete", "count": 1, "earliestExpiresAt": expiry,
                                         "items": [["id": String(repeating: "a", count: 64), "expiresAt": expiry]],
                                         "truncated": false,
                                         "sources": [["source": "codex-account", "observedAt": stamp(-sub.age)]]]
            }
            if let balance = sub.balance {
                account["kind"] = "api"; account["route"] = "api_key_api"
                account["credits"] = ["balance": balance, "unit": "money", "currency": sub.currency, "observedAt": stamp(-sub.age)]
            }
            var row = template
            row.removeValue(forKey: "quotaDisplay"); row.removeValue(forKey: "refreshNotBefore")
            row["id"] = rowID; row["order"] = index + 1
            row["vendorKey"] = try XCTUnwrap(provider["vendorKey"] as? String)
            row["name"] = sub.displayName ?? ["en": name, "zh": name]; row["consent"] = "allowed"
            row["surfaces"] = ["dock", "menu", "settings"]; row["state"] = sub.state
            if sub.state == "fresh" {
                let code = sub.balance == nil ? "ok" : "usage_not_reported"
                row["reason"] = ["code": code, "text": ["en": "Synthetic reading", "zh": "合成读数"]]
                row["nextStep"] = NSNull(); row["expiresAt"] = far
                row["stateAfterExpiry"] = ["state": "stale", "reason": stale, "nextStep": NSNull()]
            } else {
                row["reason"] = stale
                row["nextStep"] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"],
                                   "availableAt": NSNull(), "disabledReason": NSNull()]
                row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
            }
            if let code = sub.failure {
                let words = try engineWords(code, tool: sub.provider, keyRoute: sub.keyRoute)
                if sub.value == "none" { row["surfaces"] = ["menu", "settings"] }
                let kind = try XCTUnwrap(words["class"]), said = try XCTUnwrap(words["text"]), step = try XCTUnwrap(words["nextStep"])
                let action = try XCTUnwrap(words["action"] as? String)
                if sub.staleRow {
                    row["reason"] = ["code": "stale_reading", "class": "reading",
                                     "text": ["en": "Showing the last reading", "zh": "显示的是上次读到的数"]]
                    row["nextStep"] = ["action": "refresh", "text": ["en": "Refresh later", "zh": "稍后再刷新"],
                                       "availableAt": NSNull(), "disabledReason": NSNull()]
                } else {
                    row["reason"] = ["code": code, "class": kind, "text": said]
                    row["nextStep"] = ["action": action, "text": step, "availableAt": NSNull(), "disabledReason": NSNull()]
                }
                account["lastFailure"] = ["code": code, "at": stamp(-60), "class": kind, "text": said, "action": action, "nextStep": step]
                if sub.paused {
                    row["state"] = "off"
                    row["reason"] = ["code": "never_read", "class": "not_applicable", "text": try XCTUnwrap(words["paused"]), "lastCause": code]
                    row["nextStep"] = ["action": "refresh", "text": ["en": "Try again, or switch it off", "zh": "再试一次，或关掉"],
                                       "availableAt": NSNull(), "disabledReason": NSNull()]
                }
            }
            row["accounts"] = sub.value == "none" ? [[String: Any]]() : [account]
            rows.append(row)
            // A run-out estimate is for the first window; "lasts" is said of every window.
            func forecast(_ window: Window, runsOutAt: Any, pace: String, basis: String) {
                let seconds = window.role == "session" ? 18_000 : window.role == "weekly" ? 604_800 : 2_592_000
                forecasts.append(["source": rowID, "subscriptionRef": Self.ref(index),
                                  "windowId": "\(window.role):\(seconds):main:main", "runsOutAt": runsOutAt, "pace": pace,
                                  "basis": basis, "observedAt": stamp(-sub.age)])
            }
            if let hours = sub.runOutHours, let first = sub.windows.first {
                forecast(first, runsOutAt: stamp(hours * 3600), pace: "tight", basis: "recent-rate")
            }
            if sub.lasting {
                for window in sub.windows { forecast(window, runsOutAt: NSNull(), pace: "on_track", basis: "none") }
            }
        }
        // The reset reached this account ten minutes ago, within the announced window.
        let events: [[String: Any]] = subs.indices.filter { subs[$0].resetArrived }.map { index in
            ["version": 1, "id": "synthetic-reset-1", "provider": "openai", "rowId": "codex", "planIds": ["pro"],
             "status": "announced", "publishedAt": stamp(-3_600), "expiresAt": stamp(86_400),
             "source": ["kind": "publication", "publicationId": "0123456789abcdef01234567", "url": "https://example.test/reset"],
             "schedule": ["precision": "window", "from": stamp(-3_600), "through": stamp(3_600)],
             "arrivals": [["subscriptionRef": Self.ref(index), "state": "arrived", "arrivedAt": stamp(-600)]]]
        }
        let result = try decoded(root, projection, rows: rows, forecasts: forecasts, resetEvents: events)
        XCTAssertEqual(result.projection.resetEvents?.count, events.count, "the synthetic reset was dropped")
        // The decoder also drops a wallet or a failure it cannot read, which would picture another state.
        for (sub, row) in zip(subs, result.projection.rows) {
            let account = row.accounts.first
            if sub.value == "none" {
                XCTAssertTrue(row.accounts.isEmpty)
                continue
            }
            XCTAssertEqual(account?.windows.count, sub.windows.count, sub.provider)
            XCTAssertEqual(account?.credits != nil, sub.balance != nil, sub.provider)
            XCTAssertEqual(account?.lastFailure != nil, sub.failure != nil, sub.provider)
        }
        return result
    }

    /// The engine's own class, sentence and step of a cause, from the list Go writes
    /// (cli/internal/surfaces/cause_words_test.go). A missing entry would picture a different cause.
    private func engineWords(_ code: String, tool: String, keyRoute: Bool = false) throws -> [String: Any] {
        let file = try XCTUnwrap(json("desktop/tests/shared/cause-words.json") as? [String: Any])
        let entries = try XCTUnwrap(file[keyRoute ? "keyRouteCauses" : "causes"] as? [[String: Any]])
        return try XCTUnwrap(entries.first {
            $0["code"] as? String == code && ($0["tools"] as? [String])?.contains(tool) == true
        }, "\(tool) \(code)")
    }

    /// #2883: Kiro's card over a kept reading, with the longer cause and the time of the last good read.
    func drawKiroKeptCard(into folder: URL, dark: Bool, locale: String) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let kept = Sub(provider: try Self.providerID(for: "schema_changed"), windows: [week(34)], state: "failed",
                       value: "retained", age: 4_800, failure: "schema_changed")
        let scene = WidgetScene(name: kept.provider, rows: .subs([kept]))
        try await withApp(scene, appearance: finish, size: .medium, language: language) { app in
            let host = app.composition.dock
            try presentSyntheticHostCard(host, id: Self.ref(0))
            try write(try draw(card: host.card),
                      to: folder.appendingPathComponent("card-kiro-kept-\(dark ? "black" : "silver")-\(locale).png"))
        }
    }

    func drawRemovalWidget(_ scene: String, name: String, into folder: URL, dark: Bool, locale: String) async throws {
        let theme: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let suffix = "\(name)-\(dark ? "black" : "silver")-\(locale).png"
        let widget = WidgetScene(name: name, rows: .engine(scene))
        try await withApp(widget, appearance: theme, size: .medium, language: language) { app in
            let host = app.composition.dock
            try write(try draw(host.dockView), to: folder.appendingPathComponent("tile-" + suffix))
            try presentSyntheticHostCard(host, id: widget.cardMember())
            try write(try draw(card: host.card), to: folder.appendingPathComponent("card-" + suffix))
        }
    }

    func drawCauseCards(into folder: URL, dark: Bool, locale: String) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let suffix = "\(dark ? "black" : "silver")-\(locale).png"
        for (code, name) in [("file_unreadable", "card-permission-system"), ("login_expired", "card-failed-signed-out")] {
            try await drawFailedCard(failureRows(code, kept: false), named: name, into: folder, dark: dark, locale: locale)
        }
        for (code, name) in [("unsupported_client", "retired"), ("keychain_denied", "keychain"), ("network", "network")] {
            let provider = try Self.providerID(for: code)
            let state = code == "unsupported_client" ? "needs_action" : code == "keychain_denied" ? "needs_keychain" : "failed"
            let kept = Sub(provider: provider, windows: [week(34)], state: state, value: "retained", age: 4_800, failure: code)
            let failed = Sub(provider: provider, windows: [], state: state, value: "none", failure: code)
            let scene = WidgetScene(name: name, rows: .subs([kept]))
            try await withApp(scene, appearance: finish, size: .medium, language: language) { app in
                let host = app.composition.dock
                try presentSyntheticHostCard(host, id: Self.ref(0))
                if code == "unsupported_client" {
                    let words = try engineWords(code, tool: provider)
                    let cause = try XCTUnwrap(words["text"] as? [String: String])
                    let lines = host.card.teLinesForChecks("te.conclusion").map { $0.text }
                    XCTAssertEqual(lines.joined(), cause[language == .english ? "en" : "zh"], lines.joined(separator: "\n"))
                }
                try write(try draw(card: host.card), to: folder.appendingPathComponent("card-long-kept-\(name)-\(suffix)"))
            }
            if code == "network" { continue }
            try await drawFailedCard(snapshot([failed]), named: "card-long-failed-\(name)", into: folder, dark: dark, locale: locale)
            let empty = WidgetScene(name: name, rows: .subs([failed]), empty: "causes")
            try await withApp(empty, appearance: finish, size: .medium, language: language) { app in
                let view = try emptyCard(app.composition.dock)
                try write(try draw(card: view), to: folder.appendingPathComponent("empty-long-cause-\(name)-\(suffix)"))
            }
        }
    }

    /// #4291: OpenCode Go was read before and its older saved key waits for permission: the widget, the card of its tile
    /// and the tucked strip. The strip is five points wide, so its picture is eight times as large.
    func drawSavedKeyWaits(into folder: URL, dark: Bool, locale: String) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let english = locale == "en-US"
        let language: SettingsLanguage = english ? .english : .chinese
        let suffix = "\(dark ? "black" : "silver")-\(locale).png"
        let scene = WidgetScene(name: "saved-key-waits", rows: .engine("saved_key_waits"))
        let row = try XCTUnwrap(teWidgetScene("saved_key_waits").rows.first { $0.needsUser == true })
        let words = try XCTUnwrap(row.card)
        let cause = english ? words.cause.en : words.cause.zh, step = english ? words.nextStep.en : words.nextStep.zh
        try await withApp(scene, appearance: finish, size: .medium, language: language) { app in
            let host = app.composition.dock
            let tile = try XCTUnwrap(host.dockView.teTilesForChecks.first { $0.strip == .unreadable })
            XCTAssertTrue(tile.spoken.contains(cause), tile.spoken)
            try write(try draw(host.dockView), to: folder.appendingPathComponent("widget-tile-\(suffix)"))
            let content = try XCTUnwrap(host.cardContent(for: row.memberId))
            XCTAssertFalse(content.rows.contains { $0.kind == .quota || $0.kind == .extraQuota })
            try presentSyntheticHostCard(host, id: row.memberId)
            let fields = host.card.subviews.compactMap { $0 as? NSTextField }.filter { !$0.isHidden }
            let painted = fields.map(\.stringValue).joined(separator: "\n")
            XCTAssertTrue(fields.contains { $0.stringValue == "?" }, painted)
            XCTAssertTrue(fields.contains { $0.stringValue.hasPrefix(cause) }, painted)
            let read = try XCTUnwrap(content.teLastOK, painted)
            XCTAssertTrue(fields.contains { $0.stringValue.hasSuffix(read) }, painted)
            // What the lines say after wrapping: the whole cause and the whole step.
            XCTAssertTrue(host.card.teLinesForChecks("te.conclusion").map { $0.text }.joined().hasPrefix(cause), painted)
            XCTAssertEqual(host.card.teLinesForChecks("te.basis").map { $0.text }.joined(), step, painted)
            try write(try draw(card: host.card), to: folder.appendingPathComponent("widget-card-\(suffix)"))
        }
        try await withApp(scene, appearance: finish, size: .medium, language: language, autoHide: true) { app in
            let host = app.composition.dock
            for _ in 0..<500 where host.edgePresentation?.state != .sliver {
                host.refreshPresence()
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(host.edgePresentation?.state, .sliver)
            let strip = try host.prepareSliver(size: XCTUnwrap(host.edgePresentation?.placement).sliverFrame.size)
            XCTAssertEqual(strip.teStrip?.marks.map(\.kind), [.unreadable])
            try write(try draw(strip, scale: 8), to: folder.appendingPathComponent("widget-strip-\(suffix)"))
        }
    }

    /// With no previous reading there is no account to hover. Supply the engine's cause and step to the card host.
    func drawFailedCard(_ failed: WireRowsSnapshot, named name: String, into folder: URL, dark: Bool, locale: String,
                                check: (@MainActor (DockCardView) -> Void)? = nil) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let row = try XCTUnwrap(failed.projection.rows.first)
        let cause = ReaderCause(row.reason, nextStep: row.nextStep)
        var input = DockInstrumentInput(id: Self.ref(0), name: language == .english ? row.name.en : row.name.zh, windows: [])
        input.dataState = .unavailable
        var card = DockContentRow(input: input, reason: cause.reason.value(language),
                                  nextStep: cause.stepBesideReason?.value(language) ?? "", cardReadingState: .error)
        let step = try XCTUnwrap(row.nextStep?.text)
        let key = "bare:" + causeCardKey(row.reason.code.rawValue, row.reason.text.en, step.en)
        card.surfaceCard = try teHoverCard(key)
        try await withSuppliedCard(SuppliedScene(name: name, row: card), appearance: finish, language: language) { view in
            check?(view)
            try write(try draw(card: view), to: folder.appendingPathComponent("\(name)-\(dark ? "black" : "silver")-\(locale).png"))
        }
    }

    // MARK: - A rejected key (#4290)

    /// One refused key, named as its pictures are: a saved GLM key, or a 401 of one provider; "-kept" keeps the last
    /// reading, and "paused-" is a tool that was never read once and waits for "Try again".
    private func rejectedKey(_ name: String) -> Sub {
        let saved = name.hasPrefix("saved-key-")
        let provider = saved || name.contains("-glm") ? ReaderKeyProvider.zai.rawValue
            : name.contains("-kimi") ? "kimi" : name.contains("-minimax") ? "minimax" : ReaderKeyProvider.deepseek.rawValue
        let kept = name.hasSuffix("-kept")
        return Sub(provider: provider, windows: kept ? [week(34)] : [], state: kept ? "stale" : "needs_action",
                   value: kept ? "retained" : "none", age: 4_800, failure: saved ? "saved_key_refused" : "http_401",
                   keyRoute: provider == "kimi", paused: name.hasPrefix("paused-"), staleRow: kept)
    }

    /// The cause of the first row, as the app reads it: the account's failure on a kept row, else the row's own.
    func rejectedKeyCause(_ rows: WireRowsSnapshot) throws -> ReaderCause {
        let row = try XCTUnwrap(rows.projection.rows.first)
        let stated = ReaderCause(row.reason, nextStep: row.nextStep)
        return ReaderCause(row.accounts.first?.lastFailure, row: stated) ?? stated
    }

    /// The engine rows of the named refused keys, for the Deck, the first run and the Settings window.
    func rejectedKeyRows(_ names: [String]) throws -> WireRowsSnapshot { try snapshot(names.map(rejectedKey)) }

    /// The hover cards. The step of a refused key stands on one card line, so no word of it is cut or wrapped away.
    func drawRejectedKeyCards(into folder: URL, dark: Bool, locale: String) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        for name in ["saved-key-kept", "saved-key-no-reading", "key-rejected-glm-kept", "key-rejected-glm-no-reading",
                     "key-rejected-kimi-kept", "key-rejected-kimi-no-reading"] {
            let rows = try rejectedKeyRows([name])
            let step = try XCTUnwrap(rejectedKeyCause(rows).stepBesideReason?.value(language), name)
            let oneLine: @MainActor (DockCardView) -> Void = { card in
                let shown = ["te.basis", "te.step"].map { card.teLinesForChecks($0).map { $0.text } }
                XCTAssertTrue(shown.contains([step]), "\(name) \(locale): \(shown)")
            }
            let sub = rejectedKey(name)
            if sub.value == "none" {
                try await drawFailedCard(rows, named: "card-\(name)", into: folder, dark: dark, locale: locale, check: oneLine)
                continue
            }
            try await withApp(WidgetScene(name: name, rows: .subs([sub])), appearance: finish, size: .medium, language: language) { app in
                let host = app.composition.dock
                try presentSyntheticHostCard(host, id: Self.ref(0))
                oneLine(host.card)
                try write(try draw(card: host.card),
                          to: folder.appendingPathComponent("card-\(name)-\(dark ? "black" : "silver")-\(locale).png"))
            }
        }
    }

    private func assertCannotTell(_ card: DockCardView, language: SettingsLanguage) throws {
        let row = try WidgetTableRow.row("card-cannot-tell")
        let expected = language == .english ? row.en : row.zh
        try assertOneLineEach(card, [("te.conclusion", expected)])
        let lines = card.teLinesForChecks("te.conclusion")
        XCTAssertEqual(lines.map(\.text).joined(), expected)
        for line in lines {
            XCTAssertLessThanOrEqual(line.width, 212, line.text)
        }
        let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }
            .first { $0.accessibilityIdentifier() == "dock.card.text.te.conclusion" })
        XCTAssertFalse(field.usesSingleLineMode)
        XCTAssertTrue(card.bounds.contains(field.frame))
    }

    /// Each of these texts is one field of the card, on one line that fits it.
    private func assertOneLineEach(_ card: DockCardView, _ expected: [(id: String, text: String)]) throws {
        let fields = card.subviews.compactMap { $0 as? NSTextField }
        for (id, text) in expected {
            let field = try XCTUnwrap(fields.first { $0.stringValue == text }, text)
            let lines = card.teLinesForChecks(id)
            XCTAssertEqual(lines.map(\.text), [text])
            XCTAssertLessThanOrEqual(try XCTUnwrap(lines.first).width, field.bounds.width - 4, text)
            XCTAssertTrue(card.bounds.contains(field.frame), text)
        }
    }

    private func assertPaidSpend(_ card: DockCardView, language: SettingsLanguage) throws {
        let row = try WidgetTableRow.row("card-spend-no-balance")
        let words = language == .english ? row.en : row.zh
        let lines = words.components(separatedBy: CharacterSet(charactersIn: ";；"))
        guard lines.count == 2 else { return XCTFail("Expected two spend lines") }
        try assertOneLineEach(card, [
            ("te.conclusion", lines[0]),
            ("te.basis", lines[1].trimmingCharacters(in: .whitespaces)),
        ])
    }

    // MARK: - Cards supplied by synthetic scenes

    private struct SuppliedScene {
        let name: String
        let row: DockContentRow
        var subscription: SettingsSubscription? = nil
    }

    /// The engine's one-window card without a forecast, under the name, window and times of a supplied row.
    private func singleWindowRow(id: String, period: DockQuotaPeriod, label: String, chinese: String? = nil,
                                 duration: TimeInterval, name: String = "Codex",
                                 running: Bool = false) throws -> DockContentRow {
        let reset = wall.addingTimeInterval(duration / 2)
        let window = DockQuotaWindowInput(id: id, period: period, label: label, remainingPercent: 34,
                                          resetsAt: reset, durationSeconds: duration)
        var input = DockInstrumentInput(id: id, name: name, windows: [window])
        input.dataState = .fresh
        if running {
            input.working = .init(subscriptionID: input.id, bindingVerified: true, fresh: true,
                                  observedOutput: true, expiresAt: wall.addingTimeInterval(240))
        }
        var row = DockContentRow(input: input, reason: "", nextStep: "", originalObservedAt: wall, plan: "Pro")
        row.surfaceCard = try teEdited(teCannotTell(teHoverCard("tableWeekly"))) { card in
            card["name"] = ["en": name, "zh": name]
            card["plan"] = ["en": "Pro", "zh": "Pro"]
            card["mainWindowId"] = id
            card["stateLabel"] = running ? ["en": "running", "zh": "运行中"] : ["en": "", "zh": ""]
            card["basis"] = ["en": TEWidgetCardWords.reset(reset, now: wall, chinese: false),
                             "zh": TEWidgetCardWords.reset(reset, now: wall, chinese: true)]
            card["legendTime"] = ["en": "time left 50%", "zh": "本周期时间剩 50%"]
            var line = try XCTUnwrap((card["windows"] as? [[String: Any]])?.first)
            var hover = try XCTUnwrap(line["hover"] as? [String: Any])
            hover["name"] = ["en": label, "zh": chinese ?? label]
            hover["detail"] = ["en": TEWidgetTime.after(until: reset, now: wall, chinese: false) ?? "",
                               "zh": TEWidgetTime.after(until: reset, now: wall, chinese: true) ?? ""]
            line["hover"] = hover
            line["windowId"] = id
            line["bar"] = ["lit": 4, "needle": 0.5]
            card["windows"] = [line]
        }
        return row
    }

    /// Consent and reading in progress have no subscription to hover.
    private func suppliedScenes(language: SettingsLanguage = .english) throws -> [SuppliedScene] {
        let asks = DockInstrumentInput(id: "asks", name: "Codex", windows: [])
        let loadingInput = DockInstrumentInput(id: "loading", name: "Codex", windows: [
            DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: nil, resetsAt: nil,
                                 durationSeconds: 604_800)])
        var loadingRow = DockContentRow(input: loadingInput, reason: "", nextStep: "", plan: "Pro", cardReadingState: .loading)
        loadingRow.surfaceCard = try teHoverCard("loading")
        var consent = DockContentRow(input: asks, reason: "Reading permission required", nextStep: "")
        consent.surfaceCard = try teHoverCard("waiting")
        var paid = DockInstrumentInput(id: Self.ref(0), name: "DeepSeek API", windows: [])
        paid.vendorResourceKey = "deepseek"
        paid.dataState = .fresh
        var spend = DockContentRow(input: paid, reason: "", nextStep: "", originalObservedAt: wall.addingTimeInterval(-120))
        spend.surfaceCard = try teHoverCard("spent_capture")

        return [
            SuppliedScene(name: "consent", row: consent,
                          subscription: SettingsSubscription(id: "asks", name: .init("Codex", "Codex"), source: .denied)),
            SuppliedScene(name: "reading", row: loadingRow),
            SuppliedScene(name: "paid-spend", row: spend),
            SuppliedScene(name: "date-reset-today", row: try dateResetRow(language, badge: false)),
            SuppliedScene(name: "date-reset-today-badge", row: try dateResetRow(language, badge: true)),
            SuppliedScene(name: "fallback-five-hour", row: try singleWindowRow(id: "fallback", period: .fiveHour,
                label: "5h", chinese: "5时额", duration: 18_000, name: "Pro")),
            SuppliedScene(name: "fallback-daily", row: try singleWindowRow(id: "fallback", period: .day,
                label: "Daily", chinese: "日额", duration: 86_400, name: "Pro")),
            // The Claude pool fills the six-character window name budget in both languages.
            SuppliedScene(name: "fallback-named", row: try singleWindowRow(id: "fallback", period: .other,
                label: "Claude", duration: 43_200, name: "Pro", running: true)),
            SuppliedScene(name: "daily-only", row: try singleWindowRow(id: "day", period: .day,
                label: "Day", chinese: "日额", duration: 86_400)),
            SuppliedScene(name: "named-window", row: try singleWindowRow(id: "mcp", period: .other,
                label: "MCP", duration: 259_200)),
        ]
    }

    /// Use the engine's finished date-only notice with a reading and with a failed sign-in.
    private func dateResetRow(_ language: SettingsLanguage, badge: Bool) throws -> DockContentRow {
        let (snapshot, _) = try WidgetTableRow.live("glance_date_reset_today", at: wall)
        let event = try XCTUnwrap(snapshot.projection.resetEvents?.first)
        let card = try teHoverCard(badge ? "date-reset-today-badge" : "date-reset-today")
        var notice = DockCardRow(id: "reset-event:" + event.id + ":" + event.status.rawValue,
                                 kind: .notice, label: "", value: "")
        notice.teNotice = language == .english ? card.resetEvent.en : card.resetEvent.zh
        var input = DockInstrumentInput(id: Self.ref(0), name: card.name.en, windows: [])
        input.dataState = badge ? .unavailable : .fresh
        if !badge {
            let id = try XCTUnwrap(card.mainWindowId)
            input.windows = [DockQuotaWindowInput(id: id, period: .week, label: "Week", remainingPercent: 80,
                resetsAt: wall.addingTimeInterval(360_000), durationSeconds: 604_800)]
        }
        var row = DockContentRow(input: input, reason: "", nextStep: "", originalObservedAt: badge ? nil : wall,
                                 plan: language == .english ? card.plan.en : card.plan.zh, additionalRows: [notice])
        row.surfaceCard = card
        row.resetNoticeUntil = try XCTUnwrap(EngineResetTimestampContract.date(event.schedule?.through))
        return row
    }

    /// Deliver the priced history and any confirmed peak before the next rows, as for the peak card.
    static func deliverSpend(to app: EngineDockMenuApplication, at wall: Date, peakUntil: Date?) async throws {
        let data = try spendData(at: wall, peakUntil: peakUntil, week: 21)
        let rows = try WidgetTableRow.live("spent_today", at: wall, later: true).0
        try await deliver(data, rows: rows, to: app)
        for _ in 0..<500 {
            let card = try app.composition.dock.cardContent(for: Self.ref(0), at: wall)
            if card?.rows.first?.value.contains("≈$3.4") == true,
               card?.rows.contains(where: { $0.id == "te.peak" }) == (peakUntil != nil) { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The hover card did not receive the spend and peak facts")
    }

    /// The same cost days for both the engine scene and the supplied row.
    private static func spendData(at wall: Date, peakUntil: Date? = nil, week: Double = 1200) throws -> WireCockpitData {
        let ref = Self.ref(0)
        var root = try XCTUnwrap(fixture("schema/app-cli/captures/WireCockpitData.json") as? [String: Any])
        var details = try XCTUnwrap(root["details"] as? [String: Any])
        for key in ["subscriptions", "sessions", "alerts", "forecasts", "recentSessions", "peaks"] { details[key] = [Any]() }
        if let peakUntil {
            let stamp = ISO8601DateFormatter()
            details["peaks"] = [["rowId": "deepseek", "status": "confirmed",
                                 "startsAt": stamp.string(from: wall.addingTimeInterval(-3600)),
                                 "endsAt": stamp.string(from: peakUntil)]]
        }
        root["details"] = details
        var history = try XCTUnwrap(root["history"] as? [String: Any])
        var cost = try XCTUnwrap(history["cost"] as? [String: Any])
        var subscriptions = try XCTUnwrap(history["subscriptions"] as? [[String: Any]])
        var sources = try XCTUnwrap(subscriptions.first?["sources"] as? [[String: Any]])
        sources[0]["source"] = "deepseek"
        subscriptions[0]["sources"] = sources
        subscriptions[0]["subscriptionRef"] = ref
        let day = ISO8601DateFormatter()
        day.formatOptions = [.withFullDate]
        day.timeZone = .current
        func bucket(_ at: Date, _ usd: Double) -> [String: Any] {
            ["at": day.string(from: at), "source": "deepseek", "estimatedUsd": usd, "pricedTokens": 1_000, "unpricedTokens": 0]
        }
        cost["basis"] = "api-list-price"
        cost["currency"] = "USD"
        cost["daily"] = [bucket(wall, 3.4), bucket(wall.addingTimeInterval(-2 * 86_400), week - 3.4)]
        history["coverage"] = "local-history"
        history["cost"] = cost
        history["subscriptions"] = subscriptions
        root["history"] = history
        return try JSONDecoder().decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func withSuppliedCard(_ scene: SuppliedScene, appearance: SettingsTheme, language: SettingsLanguage,
                                  preview: Date? = nil, _ body: @MainActor (DockCardView) throws -> Void) async throws {
        let input = scene.row.input
        let subscription = scene.subscription ?? SettingsSubscription(id: input.id, name: .init(input.name, input.name))
        let content = SuppliedContent(.init(snapshot: .init(inputs: [input], subscriptions: [subscription],
                                                            presentationRows: [input.id: scene.row])))
        let now = wall
        let host = StaticDockPreviewHost(currentDate: { now }, createsNativePanels: false, contentProvider: content,
                                         usesTEWidget: true)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("design-3051-card-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        _ = try await store.update { p in p.language = language; p.te.appearance = appearance }
        let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
        host.setTETapePreview(preview)
        try presentSyntheticHostCard(host, id: input.id)
        try body(host.card)
    }

    /// The card of the empty widget, in the style the host gives it.
    private func emptyCard(_ host: StaticDockPreviewHost) throws -> DockCardView {
        let content = try XCTUnwrap(host.emptyCardContent(), "The empty widget has no card")
        let card = DockCardView(frame: .zero)
        card.appearance = NSAppearance(named: .darkAqua)
        try card.apply(content, style: host.teGlassCardStyle)
        return card
    }

    // MARK: - Pictures

    private static func bitmap(_ size: CGSize, scale: CGFloat) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    /// The widget at 2x, as DesignCaptureWidget draws it.
    func draw(_ view: NSView, scale: CGFloat = 2) throws -> CGImage {
        let context = try Self.bitmap(view.bounds.size, scale: scale)
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
        return try XCTUnwrap(context.makeImage())
    }

    /// The card with its subviews at 2x. Its rules and time-left markers are plain views whose colour sits on a layer,
    /// which caching a view outside a window leaves out, so those are filled in on top.
    private func draw(card: NSView) throws -> CGImage {
        try Self.cardImage(card)
    }

    static func cardImage(_ card: NSView) throws -> CGImage {
        card.layoutSubtreeIfNeeded()
        let size = card.bounds.size
        if card.subviews.contains(where: { $0.accessibilityIdentifier() == "dock.card.text.te.conclusion" }) {
            // #3364: measure the actual text, including fallback runs, at each backing scale.
            for field in card.subviews.flatMap({ [$0] + $0.subviews }).compactMap({ $0 as? NSTextField }) where !field.stringValue.isEmpty {
                let rect = field.attributedStringValue.boundingRect(
                    with: CGSize(width: field.usesSingleLineMode ? 10000 : field.bounds.width - 4, height: 10000),
                    options: [.usesLineFragmentOrigin, .usesFontLeading])
                let visible = card.bounds.intersection(card.convert(field.bounds, from: field))
                for scale: CGFloat in [1, 2] {
                    XCTAssertGreaterThanOrEqual(floor(visible.height * scale), ceil(rect.height * scale),
                                                "\(field.stringValue) at \(scale)x")
                }
            }
        }
        XCTAssertGreaterThan(size.height, 1, "The card was not laid out")
        let pixels = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        pixels.size = size
        TECompactPlate.withFinishedPictures { card.cacheDisplay(in: card.bounds, to: pixels) }
        let context = try bitmap(size, scale: 2)
        context.draw(try XCTUnwrap(pixels.cgImage), in: CGRect(x: 0, y: 0, width: size.width * 2, height: size.height * 2))
        context.scaleBy(x: 2, y: 2)
        func fill(_ view: NSView) {
            for child in view.subviews where !child.isHidden {
                if type(of: child) == NSView.self, let color = child.layer?.backgroundColor {
                    var rect = child.convert(child.bounds, to: card)
                    if card.isFlipped { rect.origin.y = size.height - rect.maxY }
                    context.setFillColor(color)
                    context.fill(rect)
                }
                fill(child)
            }
        }
        fill(card)
        return try XCTUnwrap(context.makeImage())
    }

    /// The content card alone, at 2x. The shadow is a separate window.
    static func checkGlass(_ image: CGImage, dark: Bool, overlaps: Bool = false) throws {
        let pixels = NSBitmapImageRep(cgImage: image)
        let lastX = pixels.pixelsWide - 1, lastY = pixels.pixelsHigh - 1
        let glass: [CGFloat] = dark ? [6, 6, 7] : [10, 10, 11]
        let edge: [CGFloat] = overlaps ? [106, 106, 102] : glass

        func check(_ x: Int, _ y: Int, _ expected: [CGFloat]) throws {
            let message = "pixel (\(x), \(y)), dark \(dark), overlaps \(overlaps)"
            let color = try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB), message)
            XCTAssertEqual(color.alphaComponent, 1, accuracy: 1 / 255, message)
            for (component, byte) in zip([color.redComponent, color.greenComponent, color.blueComponent], expected) {
                XCTAssertEqual(component * 255, byte, accuracy: 1, message)
            }
        }

        // The two outer pixels make up the one-point edge. The next pixel is glass.
        for inset in 0...2 {
            let expected = inset < 2 ? edge : glass
            for x in [inset, lastX - inset] { try check(x, lastY / 2, expected) }
            for y in [inset, lastY - inset] { try check(lastX / 2, y, expected) }
        }
        for x in [0, lastX] {
            for y in [0, lastY] {
                let dx = x == 0 ? 1 : -1, dy = y == 0 ? 1 : -1
                let outside = try XCTUnwrap(pixels.colorAt(x: x, y: y))
                XCTAssertEqual(outside.alphaComponent, 0, "The six-point corner is rounded")
                // The diagonal at 2.25 pt was inside the old rim. At 3.25 pt it
                // is inside the glass even when the Deck edge is present.
                if !overlaps { try check(x + 4 * dx, y + 4 * dy, glass) }
                try check(x + 6 * dx, y + 6 * dy, glass)
            }
        }
    }

    private func write(_ image: CGImage, to file: URL) throws {
        try Self.writePNG(image, to: file)
    }

    static func writePNG(_ image: CGImage, to file: URL) throws {
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }

    // MARK: - states.json

    /// Which rows of the shared state table each scene is for, with the table's own words to read the picture against.
    private func writeStates(for shots: [Shot], to file: URL) throws {
        var result: [String: [[String: String]]] = [:]
        for scene in try widgetScenes() + cardScenes() {
            let id: String
            if case .table(let row) = scene.rows {
                id = row
            } else if scene.name == "counted-used-up" {
                id = "card-used-up"
            } else if scene.name == "reset-on-account" {
                id = "card-arrived-reset"
            } else {
                continue
            }
            let prefix = id.hasPrefix("card-") ? "card-states" : "widget-states"
            guard shots.contains(where: { $0.file.hasPrefix("\(prefix)-\(scene.name)-silver-") }) else { continue }
            let row = try WidgetTableRow.row(id)
            result["\(prefix)-\(scene.name)"] = [["id": row.id, "en": row.en, "zh": row.zh]]
        }
        try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: file)
    }
}

// MARK: - A saved date after a longer cause (#3820)

/// The hover card of a lost subscription says its saved date after a cause longer than "Sign-in expired" too: lost file
/// permission and missing Keychain access, on the engine's own scenes with the lost account's observation taken away.
extension DesignCapture3051 {
    struct LostCard {
        let name: String
        /// The engine scene, and its row whose account is read no more.
        let scene: String
        let tool: String
        let cause: (en: String, zh: String)
    }

    static let lostCards = [
        LostCard(name: "failed-permission-no-reading", scene: "system_permission", tool: "codex",
                 cause: ("No permission to read", "没有读取权限")),
        LostCard(name: "failed-keychain-no-reading", scene: "causes", tool: "cursor",
                 cause: ("Keychain access needed", "需要钥匙串访问权限")),
    ]

    /// The cause and the date stand whole, on one line or the date under the cause, with the step under them.
    func testACardWithALongerCauseSaysItsSavedDateWhole() async throws {
        for lost in Self.lostCards {
            for language in [SettingsLanguage.english, .chinese] {
                let english = language == .english
                let cause = english ? lost.cause.en : lost.cause.zh
                let date = english ? "last ok 12/18" : "上次成功 12/18"
                try await withLostCard(lost, appearance: .day, language: language) { card, step in
                    @MainActor func drawn(_ id: String) -> String {
                        card.teLinesForChecks(id).map(\.text).joined().trimmingCharacters(in: .whitespaces)
                    }
                    let message = "\(lost.name) [\(language.rawValue)]\n\(drawn("te.conclusion"))\n\(drawn("lastOK"))\n\(drawn("te.basis"))"
                    XCTAssertEqual(drawn("sign"), "?", message)
                    let apart = drawn("lastOK")
                    XCTAssertEqual(apart.isEmpty ? drawn("te.conclusion") : drawn("te.conclusion") + " · " + apart,
                                   cause + " · " + date, message)
                    XCTAssertEqual(drawn("te.basis"), english ? step.en : step.zh, message)
                    XCTAssertFalse(message.contains("…"), message)
                    XCTAssertFalse(message.contains("%"), "no quota value without a reading\n" + message)
                    // Nothing overlaps: each field starts under the last line of the one above, inside the card.
                    var above: (baseline: CGFloat, lines: Int)?
                    for id in ["te.conclusion", "lastOK", "te.basis"] where !card.teLinesForChecks(id).isEmpty {
                        let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first {
                            $0.accessibilityIdentifier() == "dock.card.text." + id
                        }, message)
                        let baseline = field.frame.minY + field.firstBaselineOffsetFromTop
                        if let above { XCTAssertGreaterThanOrEqual(baseline - above.baseline, CGFloat(above.lines) * 12, message) }
                        above = (baseline, card.teLinesForChecks(id).count)
                        XCTAssertLessThanOrEqual(field.frame.maxY, card.bounds.height, message)
                    }
                }
            }
        }
    }

    /// The app with the engine's scene, the lost account without an observation and its last read, three days before,
    /// saved on this Mac; `body` gets the hovered card and the engine's step. A fixed day makes the card say 12/18.
    func withLostCard(_ lost: LostCard, appearance: SettingsTheme, language: SettingsLanguage,
                      _ body: @MainActor (DockCardView, RowsText) throws -> Void) async throws {
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2039-12-21T10:40:00Z"))
        let (delivered, finished) = try WidgetTableRow.live(lost.scene, at: wall)
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(delivered)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var tools = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        let index = try XCTUnwrap(tools.firstIndex { $0["id"] as? String == lost.tool }, lost.name)
        var accounts = try XCTUnwrap(tools[index]["accounts"] as? [[String: Any]])
        let ref = try XCTUnwrap(accounts.first?["subscriptionRef"] as? String, lost.name)
        accounts[0].removeValue(forKey: "observedAt")
        tools[index]["accounts"] = accounts
        projection["rows"] = tools
        root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(rows.projection.invalidRowCount, 0, lost.name)
        let step = try XCTUnwrap(rows.projection.rows.first { $0.id == lost.tool }?.nextStep?.text, lost.name)
        let saved = DockSeenSubscriptionsStore()
        let lastRead = wall.addingTimeInterval(-3 * 86_400)
        saved.adopt(.init(storeEpoch: "wp15", generation: 1))
        saved.record([(key: ref, durable: true)])
        saved.keepLastReads([ref: lastRead], tools: [ref: lost.tool])
        let tile = try XCTUnwrap((finished.widget.rows + finished.widget.restRows).first { $0.memberId == ref })
        let undated = try teUndated(tile)
        var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(undated)) as? [String: Any])
        let card = try teHoverCard("saved:" + lost.tool)
        fields["card"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(card))
        let dated = try WireDecoder.decode(WireSurfaceRow.self, from: JSONSerialization.data(withJSONObject: fields))
        let withDate = try engineWidget([dated]), withoutDate = try engineWidget([undated])

        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-3820-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store -> any EngineClient in
                WP15Engine(store: store, rows: rows, answer: { query in
                    let read = query.lastReads?.first { $0.memberId == ref }
                    return EngineResetTimestampContract.date(read?.at) == lastRead ? withDate : withoutDate
                })
            }, activateSettings: {})
        app.composition.contentProvider.seenSubscriptions = saved
        app.composition.dock.teStatedRowsForChecks = nil
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        var failure: Error?
        do {
            let dock = app.composition.dock
            for _ in 0..<500 {
                if try dock.cardContent(for: ref)?.teLastOK != nil { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            try presentSyntheticHostCard(dock, id: ref)
            try body(dock.card, step)
        } catch { failure = error }
        app.composition.dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }
}

@MainActor private final class SuppliedContent: DockContentProvider {
    private let value: DockContent
    init(_ value: DockContent) { self.value = value }
    func makeContent(_ context: DockContentContext) -> DockContent { value }
}

/// An engine that is connected and has not delivered any rows yet.
private actor QuietEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "quiet", floor: .init(storeEpoch: "quiet", generation: 1), revision: 1)
    init(store: EngineStore) { self.store = store }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("quiet-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
