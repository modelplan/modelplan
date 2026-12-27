// SPDX-License-Identifier: MIT
// Issue #3051: pictures of the TE widget and hover-card states that no other capture scenario shows: the engine's return
// time (with two plans of one provider), a kept reading, the empty widget and the card, in both finishes and both
// languages. The engine's rows and the finished tiles (#3272) are synthetic, built from the checked-in wire capture and the public provider list.
// states.json names the rows of desktop/tests/shared/states/widget.json that each scene is for, with their words.
// Headless: no window. The capture is skipped unless the design-captures workflow sets the output directory; a second test
// runs everywhere and checks the list of pictures and the synthetic rows. It lives with the tests so that the hosted
// compile of a pull request type-checks it.
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class DesignCapture3051: XCTestCase {
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let sizes: [(name: String, size: SettingsSize)] = [("small", .small), ("medium", .medium), ("large", .large)]
    private static let locales: [(name: String, language: SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]

    private let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))

    func testHostedDesignCapture3051WidgetStates() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else {
            throw XCTSkip("Design captures require an explicit output directory")
        }
        let out = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

        for shot in try shots() { try await shot.take(out) }
        try writeStates(to: out.appendingPathComponent("states.json"))
    }

    // MARK: - The check that runs in every test run

    /// Needs no output directory: the capture's pictures are exactly the registry's outputs, every scene states.json names
    /// is pictured, and the engine rows of every scene decode with nothing refused or dropped. It draws nothing.
    func testCaptureListMatchesTheRegistryAndEveryEngineScene() throws {
        let registry = try XCTUnwrap(json("desktop/native/tools/ci/design-capture-registry.json") as? [String: Any])
        let scenarios = try XCTUnwrap(registry["scenarios"] as? [String: Any])
        let scenario = try XCTUnwrap(scenarios["3051-te-widget-states"] as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        let pictures = try shots().map(\.file)
        let written = pictures + ["states.json"]
        XCTAssertEqual(Set(written).subtracting(outputs).sorted(), [], "written by the capture, not in the registry")
        XCTAssertEqual(Set(outputs).subtracting(written).sorted(), [], "in the registry, never written by the capture")
        XCTAssertEqual(Set(written).count, written.count, "the capture writes a file twice")
        XCTAssertEqual(Set(outputs).count, outputs.count, "the registry names a file twice")

        let states = FileManager.default.temporaryDirectory.appendingPathComponent("design-3051-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: states) }
        try writeStates(to: states)
        let named = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: states)) as? [String: Any])
        for scene in named.keys {
            XCTAssertTrue(pictures.contains { $0.hasPrefix(scene + "-silver-") }, "states.json names no picture: \(scene)")
        }

        for scene in try widgetScenes() + cardScenes() {
            switch scene.rows {
            case .subs(let subs):
                XCTAssertEqual(try snapshot(subs).projection.rows.count, subs.count, scene.name)
                _ = try tiles(subs, peak: scene.peak)
            case .unreadRow(let consent, let code):
                XCTAssertEqual(try unreadSnapshot(consent: consent, code: code).projection.rows.count, 1, scene.name)
            case .none, .silent:
                XCTAssertEqual(try snapshot([]).projection.rows.count, 0, scene.name)
            }
        }
    }

    // The wallet uses the same failed account and finished tile as the hover card.
    func drawKeptBalance(into folder: URL) async throws {
        let scene = try XCTUnwrap(cardScenes().first { $0.name == "kept-balance" })
        for (sizeName, size) in Self.sizes {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    try await withApp(scene, appearance: finish.appearance, size: size, language: language) { app in
                        let view = app.composition.dock.dockView
                        let words = try XCTUnwrap(view.teTileWordsForChecks(Self.ref(0)))
                        XCTAssertTrue(words.contains("$18.46"))
                        let file = "widget-\(sizeName)-kept-balance-\(finish.name)-\(locale.prefix(2)).png"
                        try write(try draw(view), to: folder.appendingPathComponent(file))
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

    /// Every picture of the capture, in the order it is taken: its file name and how to take it. The capture and the check
    /// above share this list.
    private func shots() throws -> [Shot] {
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

        let cards = try cardScenes()
        for scene in cards {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withApp(scene, appearance: finish.appearance, size: .medium, language: language) { app in
                            let host = app.composition.dock
                            if scene.name == "lasts" {
                                let id = Self.ref(0)
                                try host.setWorkingSignals([.init(subscriptionID: id, bindingVerified: true, fresh: true,
                                                                  observedOutput: true, expiresAt: self.wall.addingTimeInterval(240))])
                            }
                            if scene.name == "reset-on-account" {
                                let card = try XCTUnwrap(host.cardContent(for: Self.ref(0)))
                                let row = try XCTUnwrap(card.rows.first { $0.id.hasPrefix("reset-event:") })
                                let table = try XCTUnwrap(self.json("desktop/tests/shared/states/widget.json") as? [[String: Any]])
                                let state = try XCTUnwrap(table.first { $0["id"] as? String == "card-reset-on-account" })
                                let english = language == .english
                                let words = try XCTUnwrap(state[english ? "en" : "zh"] as? String)
                                let time = EngineResetEventWording(english: english).time(self.wall.addingTimeInterval(-600), now: self.wall)
                                XCTAssertEqual(row.value, words.replacingOccurrences(of: "{time}", with: time))
                            }
                            try presentSyntheticHostCard(host, id: Self.ref(0))
                            if scene.name == "lasts" {
                                let fields = host.card.subviews.compactMap { $0 as? NSTextField }
                                XCTAssertTrue(fields.contains { $0.stringValue == (language == .english ? "running" : "运行中") })
                                XCTAssertTrue(fields.contains { $0.stringValue == (language == .english ? "quota left 34%" : "额度剩 34%") })
                            }
                            try self.write(try self.draw(card: host.card), to: out.appendingPathComponent(name))
                        }
                    }))
                }
            }
        }

        // Cards no engine row reaches, and the empty widget's card: each is what the host builds, drawn by the card view.
        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                for scene in try suppliedScenes() {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withSuppliedCard(scene, appearance: finish.appearance, language: language) { card in
                            try self.write(try self.draw(card: card), to: out.appendingPathComponent(name))
                        }
                    }))
                }
                for scene in widgets where scene.emptyCard {
                    let name = "card-states-\(scene.name)-\(finish.name)-\(locale).png"
                    shots.append(Shot(file: name, take: { out in
                        try await self.withApp(scene, appearance: finish.appearance, size: .medium, language: language) { app in
                            try self.write(try self.draw(card: try self.emptyCard(app.composition.dock)),
                                           to: out.appendingPathComponent(name))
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
    }

    private enum Rows {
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
        /// The first subscription is in a confirmed peak.
        var peak = false
    }

    private func week(_ left: Int?, _ hours: Double? = 100) -> Window { Window(role: "weekly", left: left, resetHours: hours) }
    private func five(_ left: Int?, _ hours: Double? = 3.5) -> Window { Window(role: "session", left: left, resetHours: hours) }
    private func month(_ left: Int?, _ hours: Double? = 290) -> Window { Window(role: "monthly", left: left, resetHours: hours) }

    /// Paid use: the 5-hour window is full and past its quota, the week still has some.
    private func paid(_ provider: String, plan: String = "Pro", value: String, en: String, zh: String) -> Sub {
        Sub(provider: provider, plan: plan, windows: [Window(role: "session", left: 0, resetHours: 2, full: true), week(42)],
            back: (value, en, zh))
    }

    private func widgetScenes() throws -> [WidgetScene] {
        let used = { (provider: String, plan: String, hours: Double, value: String, en: String, zh: String) in
            Sub(provider: provider, plan: plan, windows: [self.week(0, hours)], back: (value, en, zh))
        }
        let old = Sub(provider: "codex", windows: [week(34)], state: "stale", value: "retained", age: 1_800)
        return [
            // #2850: the engine's return time under a used-up tile and under paid use, and a used-up tile without one.
            WidgetScene(name: "return", rows: .subs([
                used("claude", "Pro", 26, "26", "h", "时"),
                used("codex", "Pro", 140, "5.9", "d", "天"),
                Sub(provider: "zai", windows: [week(0, nil)]),
                paid("kimi", value: "2h", en: "2h", zh: "2时"),
                paid("cursor", value: "26h", en: "26h", zh: "26时"),
                paid("grok", value: "5.9d", en: "5.9d", zh: "5.9天"),
                paid("qwen", value: "29.9d", en: "29.9d", zh: "29.9天"),
            ])),
            // Two plans of one provider write their plan word: ready, used up, paid use and old.
            WidgetScene(name: "plans", rows: .subs([
                Sub(provider: "claude", plan: "Max", windows: [week(62)]),
                used("claude", "Pro", 26, "26", "h", "时"),
                paid("codex", plan: "Max", value: "2h", en: "2h", zh: "2时"),
                old,
            ])),
            // A reading that is kept: after a failed refresh, after a sign-in expired, and only old.
            WidgetScene(name: "kept", rows: .subs([
                Sub(provider: "codex", windows: [week(34)], state: "failed", value: "retained", age: 4_800, failure: "network"),
                Sub(provider: "gemini", windows: [week(34)], state: "failed", value: "retained", age: 4_800,
                    failure: "login_expired"),
                Sub(provider: "claude", windows: [week(53)], state: "stale", value: "retained", age: 1_500),
                Sub(provider: "kimi", windows: [week(71)]),
            ])),
            // #3143: a confirmed peak hatches the empty cells of the bar.
            WidgetScene(name: "peak", rows: .subs([Sub(provider: "zai", windows: [week(34)])]), peak: true),
            WidgetScene(name: "empty-none", rows: .none, empty: "empty", emptyCard: true),
            WidgetScene(name: "empty-reading", rows: .silent, empty: "", emptyCard: true),
            WidgetScene(name: "empty-permission", rows: .unreadRow(consent: "unset", code: "consent_required"),
                        empty: "waiting", emptyCard: true),
            WidgetScene(name: "empty-cannot-read", rows: .unreadRow(consent: "implicit", code: "not_signed_in"),
                        empty: "causes", emptyCard: true),
            WidgetScene(name: "empty-no-reading-yet", rows: .unreadRow(consent: "implicit", code: "no_usage_windows"),
                        empty: "nothing_to_show", emptyCard: true),
            WidgetScene(name: "empty-paused", rows: .none, empty: "", emptyCard: true, paused: true),
            WidgetScene(name: "empty-all-hidden", rows: .subs([Sub(provider: "claude", windows: [week(62)])]),
                        empty: "all_hidden", hidden: true),
        ]
    }

    // MARK: - Card scenes

    /// Each card is the first subscription of its rows.
    private func cardScenes() throws -> [WidgetScene] {
        let cards: [(String, [Sub])] = [
            ("current", [Sub(provider: "codex", windows: [week(34)])]),
            ("lasts", [Sub(provider: "codex", windows: [week(34)], lasting: true)]),
            ("all-windows", [Sub(provider: "codex", windows: [five(0, 2), week(40), month(50)])]),
            ("run-out", [Sub(provider: "codex", windows: [week(30)], runOutHours: 53)]),
            ("used-up", [Sub(provider: "codex", windows: [week(0, 26)])]),
            ("used-up-unknown", [Sub(provider: "codex", windows: [week(0, nil)])]),
            ("old", [Sub(provider: "codex", windows: [week(34)], state: "stale", value: "retained", age: 1_500)]),
            ("old-at-zero", [Sub(provider: "codex", windows: [week(0)], state: "stale", value: "retained", age: 1_800)]),
            ("old-two-plans", [Sub(provider: "codex", plan: "Max", windows: [week(34)], state: "stale", value: "retained",
                                   age: 1_500),
                               Sub(provider: "codex", windows: [week(62)])]),
            ("failed-kept", [Sub(provider: "codex", windows: [week(34)], state: "failed", value: "retained", age: 4_800,
                                 failure: "network")]),
            ("failed-must-act-kept", [Sub(provider: "gemini", windows: [week(34)], state: "failed", value: "retained",
                                          age: 4_800, failure: "login_expired")]),
            ("reserve", [Sub(provider: "codex", windows: [week(34)], reserve: true)]),
            ("overage", [paid("codex", value: "2h", en: "2h", zh: "2时")]),
            ("prepaid", [Sub(provider: "deepseek", windows: [], balance: 18.46, currency: "USD")]),
            ("kept-balance", [Sub(provider: ReaderKeyProvider.deepseek.rawValue, windows: [], state: "failed",
                                  value: "retained", age: 4_800, failure: "network", balance: 18.46, currency: "USD")]),
            ("monthly-only", [Sub(provider: "codex", windows: [month(60, 288)])]),
            ("long-names", [Sub(provider: "copilot", plan: "Enterprise Business Unlimited", windows: [week(34)],
                                state: "stale", value: "retained", age: 1_500)]),
            ("reset-on-account", [Sub(provider: "codex", windows: [week(80)], resetArrived: true)]),
        ]
        return cards.map { WidgetScene(name: $0.0, rows: .subs($0.1)) }
    }

    // MARK: - The app with a scene

    private static func ref(_ index: Int) -> String { String(format: "%016x", index + 1) }

    /// The app on the right edge with the scene's rows, through its normal entry, once the widget shows them.
    private func withApp(_ scene: WidgetScene, appearance: SettingsTheme, size: SettingsSize, language: SettingsLanguage,
                         _ body: @MainActor (EngineDockMenuApplication) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-3051-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let subs: [Sub]
        let rows: WireRowsSnapshot
        switch scene.rows {
        case .subs(let value): subs = value; rows = try snapshot(value)
        case .unreadRow(let consent, let code): subs = []; rows = try unreadSnapshot(consent: consent, code: code)
        case .none, .silent: subs = []; rows = try snapshot([])
        }
        let finished: WireSurfaces?
        switch scene.empty {
        case nil: finished = try tiles(subs, peak: scene.peak)
        case ""?: finished = nil
        case let name?: finished = try engineWidget(teWidgetScene(name).rows)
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
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        var failure: Error?
        do {
            let dock = app.composition.dock
            if scene.hidden {
                for _ in 0..<500 where dock.dockView.presentedReadingsForChecks.isEmpty {
                    try await Task.sleep(for: .milliseconds(10))
                }
                for index in subs.indices {
                    _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.visible(Self.ref(index), false))
                }
            }
            if scene.paused {
                dock.pauseForLifecycle()
                app.allowDockPresentation()
            }
            // The tiles are asked for after the rows arrive.
            let expected = (finished ?? WireOfflineSurfaces.loading).widget.rows.map { language == .chinese ? $0.spoken.zh : $0.spoken.en }
            func ready() -> Bool {
                dock.dockView.teTilesForChecks.map(\.spoken) == expected
                    && (scene.empty != nil || dock.dockView.presentedReadingsForChecks.count == subs.count)
            }
            for _ in 0..<500 where !ready() { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(ready(), "\(scene.name): \(dock.dockView.teTilesForChecks.map(\.spoken))")
            if scene.peak { try await deliverPeak(subs, to: app) }
            try await body(app)
        } catch { failure = error }
        app.composition.dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    /// The engine's cockpit reply with a confirmed peak of the first subscription, then the same rows once more: the card
    /// names a peak with the next rows. The tile's hatch is in the engine's row.
    private func deliverPeak(_ subs: [Sub], to app: EngineDockMenuApplication) async throws {
        let store = app.composition.store, stamp = ISO8601DateFormatter()
        let delivery = try XCTUnwrap(store.snapshot.delivery)
        var value = try XCTUnwrap(json("schema/app-cli/captures/WireCockpitData.json") as? [String: Any])
        var details = try XCTUnwrap(value["details"] as? [String: Any])
        details["peaks"] = [["rowId": try XCTUnwrap(subs.first).provider, "status": "confirmed",
                             "startsAt": stamp.string(from: wall.addingTimeInterval(-3600)),
                             "endsAt": stamp.string(from: wall.addingTimeInterval(3600))]]
        value["details"] = details
        let cockpit = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: value))
        await store.consume(.response(requestID: .string("synthetic-peak"), .cockpit(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: cockpit), delivery: delivery))))
        let rows = try snapshot(subs, later: true)
        await store.consume(.rowsChanged(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: rows), delivery: delivery),
            invalidRowCount: rows.projection.invalidRowCount))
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
                return try engineTile(Self.ref(index), kept ? .kept : .amount, vendor: vendor, plan: plan,
                                      label: kept ? ("旧", "old") : ("余额", "Balance"),
                                      value: (amount, amount), under: ("余额", "Balance"), spoken: (name, name))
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
    private func unreadSnapshot(consent: String, code: String) throws -> WireRowsSnapshot {
        let (root, projection, template) = try captured()
        var row = template
        row.removeValue(forKey: "quotaDisplay"); row.removeValue(forKey: "refreshNotBefore")
        row["id"] = "gemini"; row["vendorKey"] = "google"; row["name"] = ["en": "Gemini CLI", "zh": "Gemini CLI"]
        row["consent"] = consent; row["surfaces"] = ["menu", "settings"]; row["accounts"] = [[String: Any]]()
        row["state"] = consent == "unset" ? "needs_consent" : "needs_action"
        row["reason"] = ["code": code, "text": ["en": "Synthetic reason", "zh": "合成原因"]]
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        row.removeValue(forKey: "stateAfterExpiry"); row.removeValue(forKey: "nextStep")
        return try decoded(root, projection, rows: [row])
    }

    static func providerID(for code: String) throws -> String {
        switch code {
        case "schema_changed": return "kiro"
        case "unsupported_client": return "gemini"
        case "keychain_denied", "saved_key_refused": return "zai"
        case "network": return "codex"
        default: throw CocoaError(.coderInvalidValue)
        }
    }

    /// The same engine rows feed the Deck, the Settings window and the hover cards.
    func failureRows(_ code: String, kept: Bool) throws -> WireRowsSnapshot {
        let provider = try Self.providerID(for: code)
        let state = code == "keychain_denied" ? "needs_keychain" :
            ["unsupported_client", "saved_key_refused"].contains(code) ? "needs_action" : "failed"
        return try snapshot([Sub(provider: provider, windows: kept ? [week(34)] : [], state: state,
                                 value: kept ? "retained" : "none", age: 4_800, failure: code)])
    }

    /// `later`: the next delivery of the same rows.
    private func snapshot(_ subs: [Sub], later: Bool = false) throws -> WireRowsSnapshot {
        let (wire, projection, template) = try captured()
        var root = wire
        if later { root["sequence"] = try XCTUnwrap(root["sequence"] as? Int) + 1 }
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
            account["route"] = "runtime_rpc"; account["valueState"] = sub.value
            account["plan"] = ["id": sub.plan.lowercased().replacingOccurrences(of: " ", with: "-"),
                               "name": ["en": sub.plan, "zh": sub.plan]]
            account["lastFailure"] = NSNull()
            if let failure = sub.failure { account["lastFailure"] = ["code": failure, "at": stamp(-60)] }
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
            row["name"] = ["en": name, "zh": name]; row["consent"] = "allowed"
            row["surfaces"] = ["dock", "menu", "settings"]; row["state"] = sub.state
            if sub.state == "fresh" {
                let code = sub.balance == nil ? "ok" : "usage_not_reported"
                row["reason"] = ["code": code, "text": ["en": "Synthetic reading", "zh": "合成读数"]]
                row["nextStep"] = NSNull(); row["expiresAt"] = far
                row["stateAfterExpiry"] = ["state": "stale", "reason": stale, "nextStep": NSNull()]
            } else {
                // The card words a failure from the app's own cause table, so this engine text is not what it shows.
                var reason = stale
                if let code = sub.failure { reason = ["code": code, "text": ["en": "Synthetic reason", "zh": "合成原因"]] }
                row["reason"] = reason
                row["nextStep"] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"],
                                   "availableAt": NSNull(), "disabledReason": NSNull()]
                row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
            }
            if let code = sub.failure, let words = Self.causeWords[code] {
                if sub.value == "none" { row["surfaces"] = ["menu", "settings"] }
                row["reason"] = ["code": code, "text": words]
                if code == "unsupported_client" { row["nextStep"] = NSNull() }
                if code == "keychain_denied" || code == "saved_key_refused" {
                    row["nextStep"] = ["action": code == "keychain_denied" ? "open_settings_keychain" : "open_settings_consent",
                                       "text": ["en": "Review access in Subscriptions", "zh": "在订阅中检查权限"]]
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

    private static let causeWords = [
        "unsupported_client": ["en": "The provider no longer serves this tool for this account; use its replacement",
                               "zh": "服务商已停止为此账户提供这个工具，请改用替代工具"],
        "keychain_denied": ["en": "ZCode may keep its sign-in key in the Keychain. Allow ModelPlan to read it in Settings; when macOS asks, choose Always Allow.",
                            "zh": "ZCode 的登录密钥可能保存在钥匙串中。请在设置中允许 ModelPlan 读取；macOS 询问时请选择“始终允许”。"],
        "saved_key_refused": ["en": "The saved key no longer works", "zh": "保存的密钥已失效"],
        "schema_changed": ["en": "The data format has changed", "zh": "数据格式变了"],
        "network": ["en": "Can't reach the service", "zh": "连不上服务"]
    ]

    func drawCauseCards(into folder: URL, dark: Bool, locale: String) async throws {
        let finish: SettingsTheme = dark ? .night : .day
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let suffix = "\(dark ? "black" : "silver")-\(locale).png"
        for (code, name) in [("unsupported_client", "retired"), ("keychain_denied", "keychain"), ("network", "network")] {
            let provider = try Self.providerID(for: code)
            let state = code == "unsupported_client" ? "needs_action" : code == "keychain_denied" ? "needs_keychain" : "failed"
            let kept = Sub(provider: provider, windows: [week(34)], state: state, value: "retained", age: 4_800, failure: code)
            let failed = Sub(provider: provider, windows: [], state: state, value: "none", failure: code)
            let scene = WidgetScene(name: name, rows: .subs([kept]))
            try await withApp(scene, appearance: finish, size: .medium, language: language) { app in
                let host = app.composition.dock
                try presentSyntheticHostCard(host, id: Self.ref(0))
                try write(try draw(card: host.card), to: folder.appendingPathComponent("card-long-kept-\(name)-\(suffix)"))
            }
            if code == "network" { continue }
            // With no previous reading there is no account to hover. Supply the same cause to the card host.
            let row = try XCTUnwrap(snapshot([failed]).projection.rows.first)
            let title = language == .english ? row.name.en : row.name.zh
            let reason = language == .english ? row.reason.text.en : row.reason.text.zh
            var input = DockInstrumentInput(id: Self.ref(0), name: title, windows: [])
            input.dataState = .unavailable
            let card = DockContentRow(input: input, reason: reason, nextStep: "", cardReadingState: .error)
            try await withSuppliedCard(SuppliedScene(name: name, row: card), appearance: finish, language: language) { view in
                try write(try draw(card: view), to: folder.appendingPathComponent("card-long-failed-\(name)-\(suffix)"))
            }
            let empty = WidgetScene(name: name, rows: .subs([failed]), empty: "causes")
            try await withApp(empty, appearance: finish, size: .medium, language: language) { app in
                let view = try emptyCard(app.composition.dock)
                try write(try draw(card: view), to: folder.appendingPathComponent("empty-long-cause-\(name)-\(suffix)"))
            }
        }
    }

    // MARK: - Cards no engine row reaches

    private struct SuppliedScene {
        let name: String
        let row: DockContentRow
        var subscription: SettingsSubscription? = nil
    }

    /// Consent, pay as you go with today's spend, a confirmed peak and a reading in progress, built from a supplied
    /// catalogue as WP15WidgetCardStateTests builds them.
    private func suppliedScenes() throws -> [SuppliedScene] {
        let asks = DockInstrumentInput(id: "asks", name: "Codex", windows: [])
        var paidInput = DockInstrumentInput(id: "paid", name: "DeepSeek", windows: [])
        paidInput.dataState = .fresh
        var paidRow = DockContentRow(input: paidInput, reason: "", nextStep: "")
        paidRow.payAsYouGo = true
        paidRow.paidToday = "$3.40"
        paidRow.paidWeek = "$21"

        let peakWindow = DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: 34,
            resetsAt: wall.addingTimeInterval(100 * 3600), durationSeconds: 604_800)
        var peakInput = DockInstrumentInput(id: "peak", name: "ZCode", windows: [peakWindow])
        peakInput.dataState = .fresh
        var peakRow = DockContentRow(input: peakInput, reason: "", nextStep: "", plan: "Pro")
        peakRow.peaks = [DockPeakWindow(from: wall.addingTimeInterval(-3600), to: wall.addingTimeInterval(3600))]

        let loadingInput = DockInstrumentInput(id: "loading", name: "Codex", windows: [
            DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: nil, resetsAt: nil,
                                 durationSeconds: 604_800)])
        let loadingRow = DockContentRow(input: loadingInput, reason: "", nextStep: "", plan: "Pro", cardReadingState: .loading)

        return [
            SuppliedScene(name: "consent", row: DockContentRow(input: asks, reason: "Reading permission required", nextStep: ""),
                          subscription: SettingsSubscription(id: "asks", name: .init("Codex", "Codex"), source: .denied)),
            SuppliedScene(name: "pay-as-you-go", row: paidRow),
            SuppliedScene(name: "peak", row: peakRow),
            SuppliedScene(name: "reading", row: loadingRow),
        ]
    }

    private func withSuppliedCard(_ scene: SuppliedScene, appearance: SettingsTheme, language: SettingsLanguage,
                                  _ body: @MainActor (DockCardView) throws -> Void) async throws {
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
        try presentSyntheticHostCard(host, id: input.id)
        try body(host.card)
    }

    /// The card of the empty widget, in the style the host gives it.
    private func emptyCard(_ host: StaticDockPreviewHost) throws -> DockCardView {
        let content = try XCTUnwrap(host.emptyCardContent(), "The empty widget has no card")
        let card = DockCardView(frame: .zero)
        card.appearance = NSAppearance(named: .darkAqua)
        var style = StaticDockPreviewHost.prototypeCardStyle
        style.showsActions = false
        try card.apply(content, style: style)
        return card
    }

    // MARK: - Pictures

    private static func bitmap(_ size: CGSize, scale: CGFloat) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    /// The widget at 2x, as DesignCaptureWidget draws it.
    private func draw(_ view: NSView) throws -> CGImage {
        let scale: CGFloat = 2
        let context = try Self.bitmap(view.bounds.size, scale: scale)
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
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
        card.cacheDisplay(in: card.bounds, to: pixels)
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
    private func writeStates(to file: URL) throws {
        let scenes: [String: [String]] = [
            "widget-states-return": ["tile-used-up", "tile-used-up-unknown", "tile-overage"],
            "widget-states-plans": ["widget-twins", "tile-old", "tile-used-up", "tile-overage"],
            "widget-states-kept": ["tile-old", "tile-failed-must-act-kept-reading"],
            "widget-states-peak": ["tile-peak"],
            "widget-states-empty-none": ["widget-none"],
            "widget-states-empty-reading": ["widget-reading"],
            "widget-states-empty-all-hidden": ["widget-all-hidden"],
            "card-states-current": ["card-current"],
            "card-states-lasts": ["card-current"],
            "card-states-all-windows": ["card-all-windows"],
            "card-states-run-out": ["card-run-out"],
            "card-states-used-up": ["card-used-up"],
            "card-states-used-up-unknown": ["card-used-up-unknown"],
            "card-states-old": ["card-old"],
            "card-states-failed-kept": ["card-failed-no-action-kept"],
            "card-states-failed-must-act-kept": ["card-failed-must-act-kept"],
            "card-states-reserve": ["card-reserve"],
            "card-states-overage": ["card-overage"],
            "card-states-prepaid": ["card-prepaid"],
            "card-states-kept-balance": ["card-prepaid", "tile-old"],
            "card-states-monthly-only": ["card-monthly-only"],
            "card-states-long-names": ["card-long-names"],
            "card-states-pay-as-you-go": ["card-paid-api"],
            "card-states-peak": ["card-peak"],
            "card-states-reset-on-account": ["card-reset-on-account"],
        ]
        let table = try XCTUnwrap(json("desktop/tests/shared/states/widget.json") as? [[String: Any]])
        let result = try scenes.mapValues { ids -> [[String: String]] in
            try ids.map { id -> [String: String] in
                let row = try XCTUnwrap(table.first { $0["id"] as? String == id }, id)
                return ["id": id, "en": row["en"] as? String ?? "", "zh": row["zh"] as? String ?? ""]
            }
        }
        try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: file)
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
