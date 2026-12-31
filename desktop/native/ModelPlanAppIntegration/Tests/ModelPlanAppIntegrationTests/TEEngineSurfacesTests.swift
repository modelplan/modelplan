// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// The client's synchronous veto: only the delivery it still vouches for is current.
private final class FeedAuthority: @unchecked Sendable {
    private let lock = NSLock()
    private var value: EngineDeliveryContext?
    func set(_ next: EngineDeliveryContext?) { lock.lock(); value = next; lock.unlock() }
    func isCurrent(_ context: EngineDeliveryContext) -> Bool { lock.lock(); defer { lock.unlock() }; return value == context }
}

/// Answers `surfaces/query` with a page titled by its number. A held reply is delivered even after its caller was
/// cancelled, which is worse than the real client.
private actor FeedEngine: EngineClient {
    let store: EngineStore
    nonisolated let authority = FeedAuthority()
    private(set) var queries: [WireSurfacesQueryParams] = []
    private var holds = false, trailing = false
    private var failure: EngineClientError?
    private var previewFailure: EngineClientError?
    private var nextChangeAt: String?
    private var scene: String?
    private var gates: [Int: CheckedContinuation<Void, Never>] = [:]
    private var finished: Set<Int> = []
    init(store: EngineStore) { self.store = store }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { authority.isCurrent(context) }

    func hold(_ value: Bool) { holds = value }
    func failPreview(_ error: EngineClientError?) { previewFailure = error }
    func fail(_ error: EngineClientError?) { failure = error }
    /// Another accepted reply follows each page before its request completes.
    func trail(_ value: Bool) { trailing = value }
    func change(at stamp: String?) { nextChangeAt = stamp }
    /// The pages hold the rows of this engine scene.
    func show(scene name: String) { scene = name }
    func isHeld(_ number: Int) -> Bool { gates[number] != nil }
    func isFinished(_ number: Int) -> Bool { finished.contains(number) }
    func release(_ number: Int) { gates.removeValue(forKey: number)?.resume() }

    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        queries.append(query)
        let number = queries.count, stamp = nextChangeAt
        defer { finished.insert(number) }
        guard let delivery = await store.snapshot.delivery else { throw EngineClientError.notReady }
        if let failure { throw failure }
        if query.at != nil, let previewFailure { throw previewFailure }
        if holds { await withCheckedContinuation { gates[number] = $0 } }
        let id = WireRequestID.string("page-\(number)")
        let page = try TEEngineSurfacesTests.page("page \(number)", nextChangeAt: stamp, scene: scene)
        await store.consume(.response(requestID: id, .surfaces(.init(envelope: try .init(sessionId: delivery.sessionID,
            storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: page), delivery: delivery))))
        if trailing { await store.consume(.response(requestID: .string("other-\(number)"), .unreadAcknowledged)) }
        return .init(requestID: id)
    }

    func start() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func retry() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// The feed's timer under the test's control: it records each wait and ends it on `fire`.
private actor FeedTimer {
    private(set) var waits: [Duration] = []
    private var pending: [CheckedContinuation<Void, Never>] = []
    func wait(_ duration: Duration) async { waits.append(duration); await withCheckedContinuation { pending.append($0) } }
    func isArmed() -> Bool { !pending.isEmpty }
    func fire() { if !pending.isEmpty { pending.removeFirst().resume() } }
    func finish() { while !pending.isEmpty { fire() } }
}

/// #2969 (slice M1): the native Glance and widget rows are current, consented and dropped in time.
@MainActor final class TEEngineSurfacesTests: XCTestCase {
    private static let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
    private static func capture(_ name: String) throws -> [String: Any] {
        let data = try Data(contentsOf: captures.appendingPathComponent(name + ".json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    nonisolated static func page(_ title: String, nextChangeAt: String?, scene: String? = nil) throws -> WireSurfaces {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/" + (scene == nil ? "captures/WireSurfaces.json" : "surfaces/scenes.json")).standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        if let scene, scene == "glanceExpiry" || scene == "walletExpiry" {
            root = try XCTUnwrap(root[scene] as? [String: Any])
        } else if let scene {
            let scenes = try XCTUnwrap(root["scenes"] as? [[String: Any]])
            root = try XCTUnwrap(scenes.first { $0["name"] as? String == scene }?["surfaces"] as? [String: Any])
        }
        if scene == nil { root.removeValue(forKey: "glanceExpiries") }
        var glance = try XCTUnwrap(root["glance"] as? [String: Any])
        glance["title"] = ["en": title, "zh": title]
        root["glance"] = glance
        var widget = try XCTUnwrap(root["widget"] as? [String: Any])
        widget["title"] = glance["title"]
        root["widget"] = widget
        if let nextChangeAt { root["nextChangeAt"] = nextChangeAt } else { root.removeValue(forKey: "nextChangeAt") }
        return try WireDecoder.decode(WireSurfaces.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private static let clock = ISO8601DateFormatter().date(from: "2026-12-24T12:00:00Z")!
    private static let display = CGRect(x: 0, y: 0, width: 1440, height: 875)

    @MainActor private final class Fixture {
        let store: EngineStore, engine: FeedEngine, timer: FeedTimer, feed: TEEngineSurfaces
        var changes = 0
        init(now: @escaping @MainActor () -> Date = { TEEngineSurfacesTests.clock }) {
            let store = EngineStore(), engine = FeedEngine(store: store), timer = FeedTimer()
            self.store = store
            self.engine = engine
            self.timer = timer
            feed = TEEngineSurfaces(store: store, client: engine, seen: { ["seen"] }, now: now,
                                    sleep: { await timer.wait($0) })
            feed.onChange = { [weak self] in self?.changes += 1 }
        }
        /// The title of the shown page; nil while the feed shows no rows of the engine.
        var title: String? {
            let glance = feed.display.surfaces.glance
            return glance.state == .ready ? glance.title.en : nil
        }
        var state: WireSurfaceState { feed.display.surfaces.glance.state }
    }

    private func delivery(_ generation: UInt64, session: String = "one") -> EngineDeliveryContext {
        .init(sessionID: session, floor: .init(storeEpoch: "synthetic", generation: generation), revision: generation)
    }
    /// The order of the real client after a clear: the veto lifts, then the context and the ready connection arrive.
    private func open(_ f: Fixture, _ delivery: EngineDeliveryContext) async {
        f.engine.authority.set(delivery)
        await f.store.consume(.context(delivery))
        await f.store.consume(.connection(.ready(delivery)))
    }
    private func consent(_ f: Fixture, _ delivery: EngineDeliveryContext) async throws {
        try await publishLifecycleConsent(f.store, for: delivery)
    }
    private func rows(_ f: Fixture, _ delivery: EngineDeliveryContext, sequence: Int, unread: Bool = false) async throws {
        var root = try Self.capture("WireRowsSnapshot")
        root["sequence"] = sequence
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        projection["unread"] = ["records": unread ? [try Self.capture("WireUnreadRecord")] : []]
        root["projection"] = projection
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        await f.store.consume(.rowsChanged(.init(envelope: try .init(sessionId: delivery.sessionID,
            storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: snapshot),
            delivery: delivery), invalidRowCount: 0))
    }
    /// A Glance that is open on a consented delivery and shows "page 1".
    private func shown() async throws -> (Fixture, EngineDeliveryContext) {
        let f = Fixture(), first = delivery(1)
        f.feed.configure(SettingsPreferences())
        f.feed.setGlance(on: Self.display)
        await open(f, first)
        try await consent(f, first)
        try await until("the first page is shown") { f.title == "page 1" }
        return (f, first)
    }

    private func until(_ message: String, _ condition: () async -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while !(await condition()), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(2)) }
        let met = await condition()
        XCTAssertTrue(met, message)
    }
    /// Lets every task that could still ask or answer run.
    private func settle() async throws {
        for _ in 0..<100 { await Task.yield() }
        try await Task.sleep(for: .milliseconds(30))
    }
    private func count(_ f: Fixture) async -> Int { await f.engine.queries.count }

    func testSystemWidgetProjectsOnlyTheVisibleSubscriptionAndItsEngineVerdict() throws {
        let projection = try WireDecoder.decode(WireRowsProjection.self,
            from: JSONSerialization.data(withJSONObject: Self.capture("WireRowsProjection")))
        let widget = try XCTUnwrap(Self.capture("WireSurfaces")["widget"] as? [String: Any])
        var tile = try XCTUnwrap((widget["rows"] as? [[String: Any]])?.first)
        tile["name"] = ["en": "private@example.org", "zh": "private@example.org"]
        tile["value"] = ["en": "74", "zh": "74"]
        tile["unit"] = ["en": "%", "zh": "%"]
        tile["counted"] = ["en": "used", "zh": "已用"]
        tile["tileObservedAt"] = "2026-10-29T11:50:00Z"
        tile["tileValidUntil"] = "2026-10-29T11:55:00Z"
        tile["tileResetAt"] = "2026-10-29T12:50:00Z"
        let reading = try WireDecoder.decode(WireSurfaceRow.self, from: JSONSerialization.data(withJSONObject: tile))
        let items = SystemWidgetProjection.items([reading], rows: projection.rows, english: true)
        let item = try XCTUnwrap(items.first)
        XCTAssertEqual(item.memberID, reading.memberId)
        XCTAssertEqual(item.row.name, "synthetic")
        XCTAssertEqual(item.row.remaining, 26)
        let read = try XCTUnwrap(EngineResetTimestampContract.date(reading.tileObservedAt))
        XCTAssertEqual(item.row.readAt, read)
        XCTAssertEqual(item.row.reset, read.addingTimeInterval(3600))
        XCTAssertEqual(item.row.state, .risk(staleAt: read.addingTimeInterval(300)))
        let entries = SystemWidgetTimeline.entries([item.row], now: read)
        let stale = try XCTUnwrap(entries.dropFirst().first)
        XCTAssertEqual(stale.date, read.addingTimeInterval(300))
        XCTAssertEqual(stale.rows.first?.state, .stale)
        let json = String(decoding: try JSONEncoder().encode(item.row), as: UTF8.self)
        XCTAssertFalse(json.contains("@"))
        XCTAssertFalse(json.contains(reading.memberId))
        var catalogue = try XCTUnwrap(Self.capture("WireRowsProjection")["rows"] as? [[String: Any]])
        catalogue[0]["name"] = ["en": "Personal", "zh": "私人", "userAuthored": true]
        let custom = try WireDecoder.decode(RowsRow.self, from: JSONSerialization.data(withJSONObject: catalogue[0]))
        let anonymous = SystemWidgetProjection.items([reading], rows: [custom], english: true)
        XCTAssertEqual(anonymous.first?.row.name, "Subscription · 1")
        XCTAssertTrue(SystemWidgetProjection.items([], rows: projection.rows, english: true).isEmpty)
        XCTAssertTrue(SystemWidgetProjection.items([reading], rows: [], english: true).isEmpty)

        tile["tile"] = "used_up"
        tile["tileResetAt"] = "2026-10-30T13:50:00Z"
        for recovery in [read.addingTimeInterval(26 * 3600), nil] {
            let blocked = try WireDecoder.decode(WireSurfaceRow.self, from: JSONSerialization.data(withJSONObject: tile))
            let result = SystemWidgetProjection.items([blocked], rows: projection.rows, english: true)
            XCTAssertEqual(try XCTUnwrap(result.first).row.reset, recovery)
            tile.removeValue(forKey: "tileResetAt")
        }
    }

    // MARK: Who asks, and for how many rows

    func testAsksForAnOpenGlanceWhateverTheDockShows() async throws {
        let f = Fixture(), first = delivery(1)
        var preferences = SettingsPreferences()
        preferences.showDock = false
        preferences.size = .small
        f.feed.configure(preferences)
        await open(f, first)
        try await consent(f, first)
        try await rows(f, first, sequence: 1)
        try await settle()
        var asked = await count(f)
        XCTAssertEqual(asked, 0, "nobody wants rows, so nothing is asked")

        f.feed.setGlance(on: Self.display)
        try await until("the Glance gets rows with the Dock hidden and small") { f.title == "page 1" }
        f.feed.setWidget(wanted: true)
        f.feed.setGlance(on: nil)
        try await settle()
        asked = await count(f)
        XCTAssertEqual(asked, 1, "the widget takes over the same rows")
        XCTAssertEqual(f.title, "page 1")

        f.feed.setWidget(wanted: false)
        XCTAssertNil(f.title, "rows nobody wants are not kept")
        try await rows(f, first, sequence: 2)
        try await settle()
        asked = await count(f)
        XCTAssertEqual(asked, 1)
    }

    func testOpeningGlanceOverTheWidgetReportsOnlyTheOpening() async throws {
        let (f, first) = try await shown()
        f.feed.setWidget(wanted: true)
        f.feed.setGlance(on: nil)
        try await rows(f, first, sequence: 1)
        try await until("the widget updates") { f.title == "page 2" }

        f.feed.setGlance(on: Self.display)
        try await until("Glance opens with the same slots") { f.title == "page 3" }
        try await rows(f, first, sequence: 2)
        try await until("the open Glance updates") { f.title == "page 4" }
        let openings = await f.engine.queries.map(\.glanceOpened)
        XCTAssertEqual(openings, [true, nil, true, nil])
    }

    func testSlotsFollowTheDisplayOfTheGlance() async throws {
        XCTAssertEqual(TEEngineSurfaces.glanceSlots(usableHeight: 461), 5, "floor((461 - 174) / 48)")
        XCTAssertEqual(TEEngineSurfaces.glanceSlots(usableHeight: 462), 6)
        XCTAssertEqual(TEEngineSurfaces.glanceSlots(usableHeight: 0), 4)
        XCTAssertEqual(TEEngineSurfaces.glanceSlots(usableHeight: 2000), 8)
        XCTAssertEqual(TEEngineSurfaces.glanceSlots(usableHeight: .nan), 4)

        let (f, _) = try await shown()
        f.feed.setGlance(on: CGRect(x: 1440, y: -200, width: 800, height: 462))
        try await until("the other display is asked for again") { await self.count(f) == 2 }
        f.feed.setGlance(on: CGRect(x: 0, y: 0, width: 900, height: 463))
        try await settle()
        let slots = await f.engine.queries.map(\.glanceSlots)
        XCTAssertEqual(slots, [8, 6], "the same room asks nothing")
    }

    /// #3272: after a change of the subscriptions the last rows stay until the answer.
    func testPreferenceChangeKeepsTheRowsAndAsksWithTheNewOnes() async throws {
        let (f, _) = try await shown()
        var next = SettingsPreferences()
        next.theme = .night
        f.feed.configure(next)
        XCTAssertEqual(f.title, "page 1", "an unrelated preference keeps the rows")
        next.subscriptions = .init(order: ["b", "a"], hiddenIDs: ["d", "c"])
        next.subscriptionSettings = ["a": .init(alias: "Work"), "b": .init()]
        next.percentageMode = .used
        let changes = f.changes
        f.feed.configure(next)
        XCTAssertEqual(f.title, "page 1", "the last rows stay until the answer")
        XCTAssertFalse(f.feed.display.countsUsed, "the old rows still count what is left")
        XCTAssertGreaterThan(f.changes, changes)
        try await until("the new preferences are answered") { f.title == "page 2" }
        XCTAssertTrue(f.feed.display.countsUsed)
        let queries = await f.engine.queries
        let query = try XCTUnwrap(queries.last)
        XCTAssertEqual(query.order, ["b", "a"])
        XCTAssertEqual(query.hidden, ["c", "d"])
        XCTAssertEqual(query.seen, ["seen"])
        XCTAssertEqual(query.aliases.map(\.memberId), ["a"])
        XCTAssertEqual(query.aliases.map(\.alias), ["Work"])
        XCTAssertEqual(query.basis, .used)
    }

    // MARK: Stale replies

    /// A hidden subscription is gone from the widget at once, before the answer, and so is a Glance that speaks of it.
    func testAHiddenSubscriptionLeavesBeforeTheAnswer() async throws {
        let (f, _) = try await shown()
        let member = "0123456789abcdef"
        XCTAssertEqual(f.feed.widget.rows.map(\.memberId), [member])
        await f.engine.hold(true)
        var next = SettingsPreferences()
        next.subscriptions = .init(order: [], hiddenIDs: [member])
        f.feed.configure(next)
        XCTAssertFalse(f.feed.widget.rows.contains { $0.memberId == member })
        XCTAssertFalse(f.feed.display.surfaces.glance.rows.contains { $0.memberId == member })
        try await until("the answer is held") { await f.engine.isHeld(2) }
        XCTAssertFalse(f.feed.widget.rows.contains { $0.memberId == member })
        await f.engine.release(2)
        try await until("the answer is taken") { await f.engine.isFinished(2) }
    }

    /// #3331: "+2" and its sentence speak of two subscriptions that the answer does not name. One hidden since that answer
    /// may be among them, so "+2" goes until the next answer. One that was hidden before the answer takes nothing away.
    func testMoreGoesOnceASubscriptionIsHiddenAfterTheAnswer() async throws {
        let f = Fixture(), first = delivery(1)
        await f.engine.show(scene: "nine")
        var next = SettingsPreferences()
        next.subscriptions = .init(order: [], hiddenIDs: ["hidden-long-before"])
        f.feed.configure(next)
        f.feed.setWidget(wanted: true)
        await open(f, first)
        try await consent(f, first)
        try await until("nine subscriptions are answered") { f.title == "page 1" }
        func tiles() -> [String] { f.feed.widget.rows.map { $0.kind == .rest ? $0.value.en : $0.memberId } }
        let seven = (1...7).map { "000000000000000\($0)" }
        XCTAssertEqual(tiles(), seven + ["+2"])

        await f.engine.hold(true)
        next.subscriptionSettings = ["0000000000000001": .init(alias: "Work")]
        f.feed.configure(next)
        try await until("the alias is asked") { await f.engine.isHeld(2) }
        XCTAssertEqual(tiles(), seven + ["+2"], "nothing was hidden since the answer")
        XCTAssertEqual(f.title, "page 1")

        next.subscriptions = .init(order: [], hiddenIDs: ["hidden-long-before", "0000000000000009"])
        f.feed.configure(next)
        XCTAssertEqual(tiles(), seven, "the seven tiles stay and +2 goes")
        XCTAssertNil(f.title, "the Glance counts the same two in its last row, so it waits")
        try await until("the hidden one is asked") { await f.engine.isHeld(3) }
        await f.engine.release(2)
        try await until("the older answer has arrived") { await f.engine.isFinished(2) }
        XCTAssertEqual(tiles(), seven, "an answer from before the hiding brings nothing back")
        await f.engine.release(3)
        try await until("the next answer is shown") { f.title == "page 3" }
        XCTAssertEqual(tiles(), seven + ["+2"], "what the next answer says stands, also with the same one still hidden")
    }

    /// #3272: a preview asks for its instant. The present rows stay until the answer; the end of it shows them again.
    func testAPreviewAsksForItsInstantAndEndsAtOnce() async throws {
        let (f, _) = try await shown()
        f.feed.setWidget(wanted: true)
        let asked = await count(f)
        await f.engine.hold(true)
        f.feed.preview(at: Self.clock.addingTimeInterval(3600.4))
        f.feed.preview(at: Self.clock.addingTimeInterval(3600.8))
        XCTAssertEqual(f.feed.widget.title.en, "page 1", "the present picture stays")
        try await until("the preview is asked") { await f.engine.isHeld(asked + 1) }
        let query = await f.engine.queries.last
        XCTAssertEqual(query?.at?.rawValue, "2026-12-24T13:00:00Z", "a whole second")
        var questions = await count(f)
        XCTAssertEqual(questions, asked + 1, "the same second is asked once")
        let changes = f.changes
        await f.engine.release(asked + 1)
        try await until("the previewed rows are shown") { f.changes > changes && f.feed.widget.title.en == "page \(asked + 1)" }
        XCTAssertEqual(f.title, "page 1", "the Glance shows now")

        f.feed.preview(at: nil)
        XCTAssertEqual(f.feed.widget.title.en, "page 1")
        try await settle()
        questions = await count(f)
        XCTAssertEqual(questions, asked + 1, "the end of a preview asks nothing")

        // A sleep clears a preview with everything else.
        await f.engine.hold(false)
        f.feed.preview(at: Self.clock.addingTimeInterval(60))
        f.feed.setSuspended(true)
        XCTAssertFalse(f.feed.widget.rows.contains { !$0.memberId.isEmpty })
    }

    /// A full request queue is no failure: the rows stay and are asked for again.
    func testABusyClientKeepsTheRowsAndAsksAgain() async throws {
        let (f, first) = try await shown()
        await f.engine.fail(.localBusy)
        try await rows(f, first, sequence: 1)
        try await until("the feed waits") { await f.timer.isArmed() }
        XCTAssertEqual(f.title, "page 1")
        let waits = await f.timer.waits
        XCTAssertEqual(waits, [.seconds(5)])
        await f.engine.fail(nil)
        await f.timer.fire()
        try await until("the next answer is shown") { f.title == "page 3" }
    }

    func testStaleReplyIsDropped() async throws {
        let (f, first) = try await shown()
        await f.engine.hold(true)
        try await rows(f, first, sequence: 1)
        try await until("the second request is out") { await f.engine.isHeld(2) }
        try await rows(f, first, sequence: 2)
        try await until("newer rows ask again") { await f.engine.isHeld(3) }
        XCTAssertEqual(f.title, "page 1", "the shown rows stay until the next answer")
        await f.engine.release(3)
        try await until("the newer answer is shown") { f.title == "page 3" }
        await f.engine.release(2)
        try await until("the older answer has arrived") { await f.engine.isFinished(2) }
        try await settle()
        XCTAssertEqual(f.title, "page 3", "an older answer never replaces a newer one")
    }

    func testAnAnswerSurvivesAnotherReplyBeforeItsCompletion() async throws {
        let (f, first) = try await shown()
        await f.engine.trail(true)
        try await rows(f, first, sequence: 1)
        try await until("the answer is matched by its own request") { f.title == "page 2" }
    }

    func testFailureShowsUnreadableUntilTheNextAnswer() async throws {
        let (f, first) = try await shown()
        await f.engine.fail(.protocolViolation)
        try await rows(f, first, sequence: 1)
        try await until("a failed request does not keep old rows") { f.state == .unreadable }
        await f.engine.fail(nil)
        try await rows(f, first, sequence: 2)
        try await until("the next rows recover it") { f.title == "page 3" }
    }

    // MARK: Consent

    func testNothingIsAskedBeforeConsentIsAccepted() async throws {
        let f = Fixture(), first = delivery(1)
        f.feed.configure(SettingsPreferences())
        f.feed.setGlance(on: Self.display)
        await open(f, first)
        try await rows(f, first, sequence: 1)
        try await settle()
        let asked = await count(f)
        XCTAssertEqual(asked, 0, "a ready connection with rows is not consent")
        XCTAssertEqual(f.state, .loading)
        try await consent(f, first)
        try await until("accepted consent asks") { f.title == "page 1" }
    }

    func testRevocationClearsTheRowsAndAsksOnlyUnderTheNewConsent() async throws {
        let (f, first) = try await shown()
        await f.engine.hold(true)
        try await rows(f, first, sequence: 1, unread: true)
        try await until("a request is running at the revocation") { await f.engine.isHeld(2) }
        XCTAssertTrue(f.feed.display.unread)

        // The client withdraws its word before the clear reaches the store.
        f.engine.authority.set(nil)
        XCTAssertNil(f.title, "the veto hides the rows at once")
        XCTAssertFalse(f.feed.display.unread)
        let changes = f.changes, second = delivery(2)
        await f.store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: first, nextFloor: second.floor)))
        XCTAssertGreaterThan(f.changes, changes, "the face is told to drop them")

        // Facts of the revoked delivery are not consent for the next one.
        await open(f, second)
        try await consent(f, first)
        try await rows(f, second, sequence: 1)
        try await settle()
        var asked = await count(f)
        XCTAssertEqual(asked, 2, "nothing is asked without live consent")

        await f.engine.release(2)
        try await until("the late answer has arrived") { await f.engine.isFinished(2) }
        try await settle()
        XCTAssertNil(f.title, "an answer from before the revocation never returns")

        await f.engine.hold(false)
        try await consent(f, second)
        try await until("the new consent asks") { f.title == "page 3" }
        asked = await count(f)
        XCTAssertEqual(asked, 3)
    }

    func testConsentIsCheckedAgainAtDispatch() async throws {
        let (f, _) = try await shown()
        // Closing and opening decides to ask; the request itself runs in a later turn of the main actor.
        f.feed.setGlance(on: nil)
        f.feed.setGlance(on: Self.display)
        f.engine.authority.set(nil)
        try await settle()
        let asked = await count(f)
        XCTAssertEqual(asked, 1, "consent went between the decision and the dispatch")
        XCTAssertNil(f.title)
    }

    // MARK: Sleep, wake and engine loss

    func testSleepDropsTheRowsAndWakeAsksAgain() async throws {
        let (f, first) = try await shown()
        await f.engine.hold(true)
        try await rows(f, first, sequence: 1)
        try await until("a request is running when sleep begins") { await f.engine.isHeld(2) }
        let changes = f.changes
        f.feed.setSuspended(true)
        XCTAssertNil(f.title, "nothing is kept while asleep")
        XCTAssertGreaterThan(f.changes, changes)
        await f.engine.release(2)
        try await until("the late answer has arrived") { await f.engine.isFinished(2) }
        await f.engine.hold(false)
        try await rows(f, first, sequence: 2)
        try await settle()
        let asked = await count(f)
        XCTAssertEqual(asked, 2, "nothing is asked while asleep")
        XCTAssertNil(f.title)

        f.feed.setSuspended(false)
        XCTAssertNil(f.title, "wake does not bring old rows back")
        try await until("wake asks again") { f.title == "page 3" }
    }

    func testEngineLossDropsTheRowsUntilTheNextSessionAnswers() async throws {
        let (f, first) = try await shown()
        // The connection alone is enough: no clear has been delivered yet and the client still vouches.
        await f.store.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
        XCTAssertEqual(f.state, .unreadable)
        await f.store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: first, nextFloor: first.floor)))
        try await settle()
        let asked = await count(f)
        XCTAssertEqual(asked, 1, "a lost engine is not asked")
        XCTAssertEqual(f.state, .unreadable)

        let next = delivery(1, session: "two")
        await f.store.consume(.connection(.starting))
        XCTAssertEqual(f.state, .loading)
        await open(f, next)
        try await consent(f, next)
        try await until("the next session answers") { f.title == "page 2" }
    }

    // MARK: nextChangeAt

    /// #3596: the strip stays at the same instant through the current rows' clock deadline.
    private func heldPreview() async throws -> Fixture {
        let f = Fixture(), first = delivery(1)
        await f.engine.change(at: "2026-12-24T12:10:00Z")
        f.feed.configure(SettingsPreferences())
        f.feed.setWidget(wanted: true)
        await open(f, first)
        try await consent(f, first)
        try await until("the current rows have a deadline") { await f.timer.isArmed() }
        let waits = await f.timer.waits
        XCTAssertEqual(waits, [.seconds(600)])
        await f.engine.change(at: nil)
        f.feed.preview(at: Self.clock.addingTimeInterval(3600))
        try await until("the preview is shown") { f.feed.widget.title.en == "page 2" }
        return f
    }

    func testAHeldPreviewIsAskedAgainAtTheClockDeadline() async throws {
        let f = try await heldPreview()
        await f.timer.fire()
        try await until("both instants are asked again") { await self.count(f) == 4 }
        let queries = await f.engine.queries
        let previews = queries.compactMap { $0.at?.rawValue }
        XCTAssertEqual(previews, ["2026-12-24T13:00:00Z", "2026-12-24T13:00:00Z"])
        let page = "page \((queries.lastIndex { $0.at != nil } ?? 0) + 1)"
        try await until("the refreshed preview is shown") { f.feed.widget.title.en == page }
    }

    func testAHeldPreviewThatCannotBeRefreshedIsDropped() async throws {
        let f = try await heldPreview()
        let instant = Self.clock.addingTimeInterval(3600)
        var returned: [Date] = []
        f.feed.onPreviewFailure = { returned.append($0) }
        await f.engine.failPreview(.unsupportedCapability)
        await f.timer.fire()
        try await until("both instants are asked again") { await self.count(f) == 4 }
        try await until("the strip returns to now") { returned == [instant] }
        try await until("the failed preview gives way to the new current rows") {
            if let current = f.title, current != "page 1" { return f.feed.widget.title.en == current }
            return false
        }
        let queries = await f.engine.queries
        XCTAssertEqual(queries.compactMap { $0.at?.rawValue }, ["2026-12-24T13:00:00Z", "2026-12-24T13:00:00Z"])
        await f.engine.failPreview(nil)
        f.feed.preview(at: instant)
        try await until("pressing the same minute asks again") { f.feed.widget.title.en == "page 5" }
        let repeated = await f.engine.queries.last
        XCTAssertEqual(repeated?.at?.rawValue, "2026-12-24T13:00:00Z")
    }

    func testGlanceExpiresWhileBusyOrAlreadyAsking() async throws {
        for pending in [false, true] {
            var now = ISO8601DateFormatter().date(from: "2026-12-15T02:30:00Z")!
            let f = Fixture(now: { now }), first = delivery(1)
            await f.engine.show(scene: "glanceExpiry")
            await f.engine.change(at: "2026-12-15T02:31:00Z")
            f.feed.configure(SettingsPreferences())
            f.feed.setGlance(on: Self.display)
            await open(f, first)
            try await consent(f, first)
            try await until("the first answer has a deadline") { await f.timer.isArmed() }
            let before = f.feed.display.surfaces.glance
            XCTAssertEqual(before.rows[1].short?.value.en, "42")
            XCTAssertTrue(before.rows[1].spoken.en.contains("42%"))
            now.addTimeInterval(59)
            if pending {
                await f.engine.hold(true)
                try await rows(f, first, sequence: 1)
                try await until("the request is running") { await f.engine.isHeld(2) }
            } else {
                await f.engine.fail(.localBusy)
            }
            XCTAssertEqual(f.feed.display.surfaces.glance.rows[1].short?.value.en, "42")
            let changes = f.changes
            now.addTimeInterval(1)
            await f.timer.fire()
            try await until("the deadline redraws Glance") { f.changes > changes }
            if !pending {
                try await until("the busy engine will be asked again") { await f.timer.waits.contains(.seconds(5)) }
            }
            let after = f.feed.display.surfaces.glance
            XCTAssertNil(after.rows[1].short)
            XCTAssertTrue(after.rows[1].spoken.en.contains("out of date"))
            XCTAssertFalse(after.rows[1].spoken.en.contains("42%"))
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            XCTAssertEqual(try encoder.encode(after.rows[0]), try encoder.encode(before.rows[0]))
            let asked = await count(f)
            XCTAssertEqual(asked, 2)
            now.addTimeInterval(1)
            XCTAssertNil(f.feed.display.surfaces.glance.rows[1].short)
            f.feed.stop()
            await f.engine.release(2)
            await f.timer.finish()
        }
    }

    func testWalletLeavesGlanceAndVoiceOverDuringAQuery() async throws {
        var now = ISO8601DateFormatter().date(from: "2026-12-15T02:30:00Z")!
        let f = Fixture(now: { now }), first = delivery(1)
        await f.engine.show(scene: "walletExpiry")
        await f.engine.change(at: "2026-12-15T03:30:00Z")
        f.feed.configure(SettingsPreferences())
        f.feed.setGlance(on: Self.display)
        await open(f, first)
        try await consent(f, first)
        try await until("the first answer has a deadline") { await f.timer.isArmed() }
        let before = f.feed.display.surfaces.glance.rows[0]
        XCTAssertEqual(before.value.en, "$18.46")
        XCTAssertTrue(before.spoken.en.contains("$18.46"))
        await f.engine.hold(true)
        try await rows(f, first, sequence: 1)
        try await until("the request is running") { await f.engine.isHeld(2) }
        let changes = f.changes
        now.addTimeInterval(3600)
        await f.timer.fire()
        try await until("the deadline redraws Glance") { f.changes > changes }
        let after = f.feed.display.surfaces.glance.rows[0]
        XCTAssertEqual(after.value.en, "—")
        XCTAssertFalse(after.spoken.en.contains("18.46"))
        XCTAssertFalse(after.spoken.zh.contains("18.46"))
        f.feed.stop()
        await f.engine.release(2)
        await f.timer.finish()
    }

    func testNewRowsDuringTheDeadlineQueryStillDropTheFailedPreview() async throws {
        let f = try await heldPreview()
        let instant = Self.clock.addingTimeInterval(3600)
        var returned: [Date] = []
        f.feed.onPreviewFailure = { returned.append($0) }
        await f.engine.hold(true)
        await f.timer.fire()
        try await until("both deadline queries are running") {
            guard await f.engine.isHeld(3) else { return false }
            return await f.engine.isHeld(4)
        }
        let deadline = await f.engine.queries
        XCTAssertEqual(deadline.compactMap { $0.at?.rawValue }, ["2026-12-24T13:00:00Z", "2026-12-24T13:00:00Z"])
        await f.engine.hold(false)
        await f.engine.failPreview(.unsupportedCapability)
        try await rows(f, delivery(1), sequence: 1)
        try await until("the replacement failed and the new current rows arrived") {
            let finished = await f.engine.isFinished(6)
            return finished && f.title != "page 1"
        }
        let queries = await f.engine.queries
        XCTAssertEqual(queries.compactMap { $0.at?.rawValue }, Array(repeating: "2026-12-24T13:00:00Z", count: 3))
        try await until("the strip returns to now") { returned == [instant] }
        await f.engine.release(3)
        await f.engine.release(4)
        try await until("the superseded answers arrived") {
            guard await f.engine.isFinished(3) else { return false }
            return await f.engine.isFinished(4)
        }
        try await settle()
        XCTAssertEqual(returned, [instant])
        XCTAssertEqual(f.feed.widget.title.en, f.title)
    }

    func testNextChangeAtAsksAgain() async throws {
        let f = Fixture(), first = delivery(1)
        await f.engine.change(at: "2026-12-24T12:01:30Z")
        f.feed.configure(SettingsPreferences())
        f.feed.setGlance(on: Self.display)
        await open(f, first)
        try await consent(f, first)
        try await until("the timer is armed") { await f.timer.isArmed() }
        XCTAssertEqual(f.title, "page 1")
        await f.engine.change(at: "2026-12-24T11:59:00Z")
        await f.timer.fire()
        try await until("the instant asks again") { f.title == "page 2" }
        try await until("the timer is armed again") { await f.timer.isArmed() }
        var waits = await f.timer.waits
        XCTAssertEqual(waits, [.seconds(90), .seconds(1)], "an instant in the past waits, so it cannot loop")

        // A timer that ends after sleep began asks nothing.
        f.feed.setSuspended(true)
        await f.timer.fire()
        try await settle()
        var asked = await count(f)
        XCTAssertEqual(asked, 2)

        await f.engine.change(at: nil)
        f.feed.setSuspended(false)
        try await until("wake asks") { f.title == "page 3" }
        try await settle()
        waits = await f.timer.waits
        XCTAssertEqual(waits.count, 2, "rows that never change by the clock need no timer")
        asked = await count(f)
        XCTAssertEqual(asked, 3)
    }

    func testStopEndsTheFeed() async throws {
        let (f, first) = try await shown()
        f.feed.stop()
        try await rows(f, first, sequence: 1)
        f.feed.setSuspended(false)
        try await settle()
        let asked = await count(f)
        XCTAssertEqual(asked, 1)
        XCTAssertNil(f.title)
    }
}
