// SPDX-License-Identifier: MIT
import ModelPlanEngineClient
import ModelPlanWire
import XCTest

@testable import ModelPlanCockpitWeb

/// Holds each cockpit query until complete(); the test delivers the reply event while it is held,
/// as the process client does before the call returns.
private actor CountingClient: EngineClient {
  nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { false }
  var requests = 0
  private var waiters: [CheckedContinuation<EngineRequestCompletion, Error>] = []
  func start() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
  func retry() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
  func stop() { complete() }
  /// Recovery step 4: the held cockpit reads fail, as a timed-out query does.
  func failAll() {
    let held = waiters; waiters = []
    for waiter in held { waiter.resume(throwing: EngineClientError.deadlineExceeded(.cancelled)) }
  }
  func complete() {
    let held = waiters; waiters = []
    for waiter in held { waiter.resume(returning: .init(requestID: .string("synthetic-cockpit"))) }
  }
  func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion {
    requests += 1
    return try await withCheckedThrowingContinuation { waiters.append($0) }
  }
  func subscribeRows(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
  func consent(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
  func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) throws
    -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
  func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func history(_ query: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
  func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// A page that loads when prewarmed and is confirmed visible only when opened, like the real one.
@MainActor private final class WarmProbe: CockpitPageSurface {
  let state: CockpitBridgeState
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?, onShown: (() -> Void)?
  var onDataRendered: (() -> Void)?
  var onFrozenClose: (() -> Void)?
  var freezesOnClose = false
  /// Like the real page, reports each display it renders; off for the probes that predate G3-42.
  let reportsDataRendered: Bool
  var onRenderVerified: (() -> Void)?, onDisplayAbandoned: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { state.queryTicket }
  private(set) var prewarmed = false, opened = 0, discarded = false
  /// b8-owner-63: each busy state the coordinator sent.
  private(set) var busy: [Bool] = []
  func setEngineBusy(_ value: Bool) { if (busy.last ?? false) != value { busy.append(value) } }
  /// The test controls when the page confirms visibility.
  var holdShown = false
  private(set) var displays = 0, displayedWhileHidden = 0
  private var visible = false
  private(set) var displayedNames: [String] = []
  private var tracedDisplay: (raw: String, trace: DeliveryTrace.DisplayReceipt)?
  private var sequence = 0
  init(_ context: CockpitEngineContext, reportsRenders: Bool = false) {
    state = CockpitBridgeState(context: context); reportsDataRendered = reportsRenders
  }
  /// The page's rendered receipt for the display it was sent last.
  func rendered() { onDataRendered?() }
  private func ack(_ raw: String, _ type: String) {
    var value = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
    value["shell"] = nil; value["appearance"] = nil; value["redBelow"] = nil; value["yellowBelow"] = nil; value["showUsedPercent"] = nil; value["showAllModels"] = nil
    if type == "ready" {
      value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
    }
    value["type"] = type
    sequence += 1
    value["sequence"] = String(sequence)
    _ = try! state.accept(
      String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self),
      source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  private func load() {
    guard !state.ready else { return }
    ack(try! state.load(.init(theme: .night, locale: .en, profile: .full),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)), "ready")
    onReady?()
  }
  func prewarm() { prewarmed = true; load() }
  func open() {
    opened += 1
    load()
    // Like CockpitWindowController, `onShown` fires once per open: the first open and each open after a frozen close.
    guard !visible else { return }
    visible = true
    if !holdShown { onShown?(); if displays > 0 { onRenderVerified?() } }
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    guard ticket == queryTicket else { return }
    if !visible { displayedWhileHidden += 1 } else { displays += 1; displayedNames.append(data.projection.rows.first?.name.en ?? "") }
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?) {
    display(data, ticket: ticket)
    guard let trace, let raw = try? state.display(data, ticket: ticket) else { return }
    tracedDisplay = (raw, trace)
    trace.installed()
  }
  func acknowledgeTracedDisplay() throws {
    let display = try XCTUnwrap(tracedDisplay)
    tracedDisplay = nil
    var receipt = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(display.raw.utf8)) as? [String: Any])
    receipt.removeValue(forKey: "data")
    receipt["type"] = "rendered"
    sequence += 1
    receipt["sequence"] = String(sequence)
    let raw = String(decoding: try JSONSerialization.data(withJSONObject: receipt), as: UTF8.self)
    guard case .rendered = try state.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
    else { return XCTFail("expected the verified WebKit receipt") }
    display.trace.rendered()
  }
  func clearPrivateViews(adopting: CockpitEngineContext?) async {
    let raw = try! state.clear(adopting: adopting)
    ack(raw, "cleared")
  }
  func requestClose() {
    guard freezesOnClose else { discard(); return }
    // The real page orders out, clears its private view and keeps the same frozen page and query ticket.
    visible = false
    onFrozenClose?()
  }
  func discard() {
    guard !discarded else { return }
    discarded = true
    state.dispose()
    onClosed?()
  }
  /// A page that fails before it is shown, for instance a terminated web content process.
  func failWhileHidden() { discard() }
}

/// Recovery contract: a page whose only job is to report verified renders.
@MainActor private final class RenderProbe: CockpitPageSurface {
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?, onRenderVerified: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { nil }
  func open() {}
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
  func clearPrivateViews(adopting: CockpitEngineContext?) async {}
  func discard() { onClosed?() }
}

final class CoordinatorPrewarmTests: XCTestCase {
  /// macrevb-981-2: the console's rebuild budget counts health from verified renders; the coordinator forwards them only
  /// from the page it presents, and a closed page's late receipt counts for nothing.
  /// Recovery step 4: a presented page with verified data keeps it when a read fails or the engine reports a cockpit
  /// feature failure; the read is retried after 1 s, then 2 s, and nothing is announced. A page with nothing to show
  /// still reports the failure (the console decides from there); b8-owner-63: a timed-out read is retried there too, and
  /// the page is told the engine is busy.
  @MainActor func testAFailedReadOnARenderedPageKeepsThePageAndRetries() async {
    for rendered in [true, false] {
      var pages: [WarmProbe] = [], unavailable: [CockpitUnavailableReason] = []
      var timers: [(UInt64, @MainActor () -> Void)] = []
      let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
      let client = CountingClient(); coordinator.bind(client: client)
      coordinator.schedule = { delay, fire in timers.append((delay, fire)); return {} }
      coordinator.onUnavailable = { unavailable.append($0) }
      await coordinator.consume(.context(delivery()))
      coordinator.open()
      for _ in 0..<1_000 { if await client.requests >= 1 { break }; await Task.yield() }
      if rendered { pages[0].onRenderVerified?() }
      await client.failAll()
      for _ in 0..<1_000 where timers.isEmpty && unavailable.isEmpty { await Task.yield() }
      if rendered {
        XCTAssertEqual(unavailable, [], "a page with verified data announces nothing")
        XCTAssertEqual(timers.map { $0.0 }, [1_000], "the read is retried after 1 s")
        timers[0].1()
        for _ in 0..<1_000 { if await client.requests >= 2 { break }; await Task.yield() }
        let requests = await client.requests; XCTAssertEqual(requests, 2, "the retry asks again")
        await coordinator.consume(.featureFailure(.cockpit, .featureDecode(.cockpit)))
        XCTAssertFalse(pages[0].discarded, "a feature failure keeps a page that shows verified data")
        XCTAssertTrue(coordinator.presented)
        XCTAssertEqual(timers.map { $0.0 }, [1_000, 2_000], "and retries after 2 s")
        XCTAssertEqual(unavailable, [])
      } else {
        XCTAssertEqual(unavailable, [.query("deadlineExceeded")], "a page with nothing to show still reports it")
        XCTAssertEqual(timers.map { $0.0 }, [1_000], "b8-owner-63: a timed-out read on an empty page is retried after 1 s")
        XCTAssertEqual(pages[0].busy, [true], "b8-owner-63: and the page says the engine is busy")
        await coordinator.consume(.featureFailure(.cockpit, .featureDecode(.cockpit)))
        XCTAssertTrue(pages[0].discarded, "unchanged: an empty page is closed on a feature failure")
      }
      await coordinator.shutdown(); await client.complete()
    }
  }
  /// #2157 L4: a read that ended with no reply is not repeated by unchanged rows. The app's recovery asks again, and a
  /// recovery that lands while a read is running asks once more after it.
  @MainActor func testRecoveryAsksTheOpenPageAgainWithoutARowChange() async {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    await coordinator.consume(.context(delivery()))
    coordinator.open()
    for _ in 0..<1_000 { if await client.requests >= 1 { break }; await Task.yield() }
    coordinator.recover()
    await client.complete()
    for _ in 0..<1_000 { if await client.requests >= 2 { break }; await Task.yield() }
    var requests = await client.requests; XCTAssertEqual(requests, 2, "a running read is followed by one more")
    await client.complete()
    for _ in 0..<1_000 { await Task.yield() }
    coordinator.recover()
    for _ in 0..<1_000 { if await client.requests >= 3 { break }; await Task.yield() }
    requests = await client.requests; XCTAssertEqual(requests, 3, "an idle page is asked for again")
    await coordinator.shutdown(); await client.complete()
  }
  /// b8-owner-63: a read that has not answered after `busyAfter` marks the presented page busy (its waiting line says the
  /// Mac is busy); slowness alone reports no failure, and a close ends the busy state.
  @MainActor func testASlowReadMarksThePageBusyWithoutReportingAFailure() async {
    var pages: [WarmProbe] = [], unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.busyAfter = .milliseconds(20)
    coordinator.onUnavailable = { unavailable.append($0) }
    await coordinator.consume(.context(delivery()))
    coordinator.open()
    for _ in 0..<1_000 { if await client.requests >= 1 { break }; await Task.yield() }
    for _ in 0..<300 where pages.first?.busy.isEmpty ?? true { try? await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(pages.first?.busy, [true], "the page is told the engine is busy")
    XCTAssertEqual(unavailable, [], "slowness alone is never reported as a failure")
    coordinator.close()
    XCTAssertEqual(pages.first?.busy, [true, false], "a close ends it")
    await coordinator.shutdown(); await client.complete()
  }
  @MainActor func testOnlyThePresentedPagesVerifiedRenderReachesTheCoordinator() async {
    var pages: [RenderProbe] = [], verified = 0
    let coordinator = EngineCockpitCoordinator { _ in let page = RenderProbe(); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onRenderVerified = { verified += 1 }
    await coordinator.consume(.context(delivery()))
    coordinator.open()
    XCTAssertEqual(pages.count, 1)
    pages[0].onRenderVerified?()
    XCTAssertEqual(verified, 1)
    coordinator.close()
    pages[0].onRenderVerified?()
    XCTAssertEqual(verified, 1, "A page that is no longer presented reports nothing")
    await coordinator.shutdown(); await client.complete()
  }
  @MainActor func testDeliveryTraceCorrelatesRowsAndRenderedReceipt() async throws {
    var events: [DeliveryTraceEvent] = []
    let trace = DeliveryTrace(log: nil, sink: { events.append($0) })
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    coordinator.deliveryTrace = trace
    let client = CountingClient()
    coordinator.bind(client: client)
    let context = delivery()
    let cockpitReply = try reply(context)
    guard case .response(_, .cockpit(let reading)) = cockpitReply else { return XCTFail("expected cockpit fixture") }
    func rows(_ sequence: UInt64) throws -> EngineClientEvent {
      let data = try WireRowsSnapshot(sequence: sequence, projection: reading.envelope.data.projection)
      let envelope = try WireEnvelope(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
        consentGeneration: context.floor.generation, data: data)
      return .rowsChanged(.init(envelope: envelope, delivery: context), invalidRowCount: 0)
    }
    trace.intent(.running)
    trace.observe(.connection(.ready(context)))
    trace.observe(try rows(17))
    await coordinator.consume(.context(context))
    coordinator.open()
    let page = try XCTUnwrap(pages.last)
    await settle { await client.requests >= 1 }
    // Rows admitted while the query is outstanding must not retag the display.
    trace.observe(try rows(18))
    await coordinator.consume(cockpitReply)
    XCTAssertFalse(events.contains { $0.stage == .pageRendered })
    try page.acknowledgeTracedDisplay()
    await client.complete(); await coordinator.shutdown()

    let stages = events.filter { [.queryStarted, .queryAccepted, .projectionInstalled, .pageRendered].contains($0.stage) }
    XCTAssertEqual(stages.map(\.stage), [.queryStarted, .queryAccepted, .projectionInstalled, .pageRendered])
    XCTAssertEqual(stages.map(\.rowsSequence), [17, 17, 17, 17])
    XCTAssertTrue(stages.allSatisfy { $0.sessionOrdinal == 1 && $0.intentRevision == 1 && $0.deliveryRevision == context.revision && $0.surface == .deck })
    XCTAssertEqual(events.map(\.elapsedMilliseconds), events.map(\.elapsedMilliseconds).sorted())
  }
  private func delivery(generation: UInt64 = 3) -> EngineDeliveryContext {
    EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: generation), revision: 2)
  }
  private func reply(_ delivery: EngineDeliveryContext, name: String? = nil, history: Bool = false) throws -> EngineClientEvent {
    let bytes = try Data(contentsOf: XCTUnwrap(
      Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures")))
    var root = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    if let name {
      var projection = try XCTUnwrap(root["projection"] as? [String: Any])
      var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
      rows[0]["name"] = ["en": name, "zh": name]
      projection["rows"] = rows; root["projection"] = projection
    }
    if history {
      // The shared history sample; its 30-day bindings count 1 and 3 sessions.
      let shared = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../../testdata/client-v1.6/cockpit-history.json").standardizedFileURL
      root["history"] = try JSONSerialization.jsonObject(with: Data(contentsOf: shared))
    }
    let data = try JSONDecoder().decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: root))
    let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
      consentGeneration: delivery.floor.generation, data: data)
    return .response(requestID: .string("synthetic-reply"), .cockpit(.init(envelope: envelope, delivery: delivery)))
  }
  @MainActor private func settle(_ condition: () async -> Bool) async {
    for _ in 0..<200 {
      if await condition() { return }
      try? await Task.sleep(for: .milliseconds(5))
    }
  }

  /// WP-17: the first page starts immediately and an ordinary close keeps that page.
  @MainActor func testPrewarmStartsAtOnceAndDoesNotRepeatAfterClose() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    XCTAssertEqual(coordinator.prewarmDelay, .zero)
    XCTAssertEqual(coordinator.replacementPrewarmDelay, .seconds(5))
    coordinator.prewarmEnabled = true
    let start = ContinuousClock.now
    await coordinator.consume(.context(delivery()))
    await settle { pages.count == 1 }
    XCTAssertEqual(pages.count, 1)
    XCTAssertLessThan(ContinuousClock.now - start, .milliseconds(400), "no half-second wait before the hidden page")
    let first = try XCTUnwrap(pages.first)
    coordinator.replacementPrewarmDelay = .zero
    first.freezesOnClose = true
    coordinator.open()
    coordinator.requestClose()
    coordinator.memoryPressureChanged(.normal)
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertFalse(first.discarded)
    XCTAssertFalse(coordinator.presented)
    coordinator.open()
    XCTAssertEqual(pages.count, 1)
    XCTAssertEqual(first.opened, 2, "the next click reuses the frozen page")
    await coordinator.shutdown(); await client.complete()
  }

  /// CKP-SHELL-20: the app's coordinator builds one hidden page after the session is known, without
  /// telling the console a page opened, fills the last reply once, and the click shows that page.
  @MainActor func testPrewarmBuildsOneHiddenPageThatTheClickShowsWithTheLastReplyFirst() async throws {
    var pages: [WarmProbe] = [], opened = 0, closed = 0
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onOpened = { opened += 1 }; coordinator.onClosed = { closed += 1 }
    coordinator.prewarmDelay = .zero
    coordinator.prewarmEnabled = true
    let session = delivery()
    await coordinator.consume(.context(session))
    await settle { pages.count == 1 }
    let warm = try XCTUnwrap(pages.first)
    XCTAssertTrue(warm.prewarmed); XCTAssertEqual(warm.opened, 0); XCTAssertFalse(coordinator.presented)
    XCTAssertEqual(opened, 0, "a hidden page is not an open")
    await settle { await client.requests == 1 }
    var requests = await client.requests
    XCTAssertEqual(requests, 1, "the hidden page fills an empty last reply once")
    await coordinator.consume(try reply(session))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    XCTAssertEqual(warm.displayedWhileHidden, 0, "nothing is displayed on a hidden page")
    coordinator.refresh() // what a row change asks for
    requests = await client.requests
    XCTAssertEqual(requests, 1, "row changes while hidden wait for the open")

    coordinator.open()
    XCTAssertEqual(pages.count, 1, "the click shows the prewarmed page; it does not build one")
    XCTAssertEqual(warm.opened, 1); XCTAssertEqual(opened, 1); XCTAssertTrue(coordinator.presented)
    XCTAssertEqual(warm.displays, 1, "the last reply is on screen before any new query returns")
    await settle { await client.requests == 2 }
    requests = await client.requests
    XCTAssertEqual(requests, 2, "and a fresh query replaces it")
    await coordinator.consume(try reply(session))
    XCTAssertEqual(warm.displays, 2)
    await client.complete(); await coordinator.joinCurrentQueryForVerification()

    coordinator.requestClose()
    XCTAssertTrue(warm.discarded); XCTAssertEqual(closed, 1)
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(pages.count, 1, "the closed page is discarded")
    requests = await client.requests
    XCTAssertEqual(requests, 2, "no replacement query runs while closed")
    await coordinator.shutdown(); await client.complete()
  }

  /// G3-42: the first open after prewarm draws the last reply before the fresh query is even asked, and the
  /// query, held by a stalled engine, cannot delay it. The page's render of the last reply starts the query.
  @MainActor func testFirstOpenAfterPrewarmShowsTheLastReplyBeforeTheFreshQueryCompletes() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0, reportsRenders: true); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmDelay = .zero
    coordinator.lastRenderGrace = .seconds(3600)
    coordinator.prewarmEnabled = true
    let session = delivery()
    await coordinator.consume(.context(session))
    await settle { pages.count == 1 }
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(session))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    let warm = try XCTUnwrap(pages.first)
    XCTAssertEqual(warm.displayedWhileHidden, 0, "nothing is displayed on the hidden page")

    coordinator.open()
    XCTAssertEqual(warm.displays, 1, "the first open draws the last reply at once")
    try await Task.sleep(for: .milliseconds(50))
    var requests = await client.requests
    XCTAssertEqual(requests, 1, "the fresh query waits for that render, so it cannot compete with it")
    warm.rendered()
    await settle { await client.requests == 2 }
    requests = await client.requests
    XCTAssertEqual(requests, 2, "the render of the last reply starts the fresh query")
    // The engine stalls: the query is outstanding and the last reply is what the open shows.
    try await Task.sleep(for: .milliseconds(50))
    XCTAssertEqual(warm.displays, 1, "the cached data is on screen while the fresh query has not completed")
    warm.rendered()
    requests = await client.requests
    XCTAssertEqual(requests, 2, "a later render does not ask again")
    await coordinator.consume(try reply(session))
    XCTAssertEqual(warm.displays, 2, "the fresh reply replaces it")
    await client.complete(); await coordinator.joinCurrentQueryForVerification()

    warm.freezesOnClose = true
    coordinator.requestClose()
    XCTAssertFalse(coordinator.presented)
    XCTAssertFalse(warm.discarded)
    coordinator.lastRenderGrace = .milliseconds(20)
    coordinator.open()
    XCTAssertEqual(pages.count, 1, "the same page opens again")
    XCTAssertEqual(warm.displays, 3, "the next open draws the last reply at once too")
    await settle { await client.requests == 3 }
    requests = await client.requests
    XCTAssertEqual(requests, 3, "the grace bounds the hold without a render receipt")
    await coordinator.consume(try reply(session))
    XCTAssertEqual(warm.displays, 4)
    await client.complete(); await coordinator.joinCurrentQueryForVerification()

    // D397: every later open reuses the one frozen page and draws the last reply at once; nothing reaches it while hidden.
    coordinator.requestClose()
    XCTAssertFalse(coordinator.presented)
    coordinator.open()
    XCTAssertEqual(pages.count, 1, "still one page")
    XCTAssertEqual(warm.displays, 5, "a later open draws the last reply at once")
    XCTAssertEqual(warm.displayedWhileHidden, 0, "nothing is displayed on the frozen page")
    await coordinator.shutdown(); await client.complete()
  }

  /// The last reply never crosses a private-view clear or a delivery change, so a reply is never retagged.
  @MainActor func testTheLastReplyIsDroppedWithAClearOrANewDelivery() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmDelay = .zero
    coordinator.prewarmEnabled = true
    let first = delivery()
    await coordinator.consume(.context(first))
    await settle { pages.count == 1 }
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(first))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .connectionLost, previous: first, nextFloor: nil)))
    let second = delivery(generation: 4)
    await coordinator.consume(.context(second))
    await settle { pages.last?.queryTicket != nil }
    coordinator.open()
    let shown = try XCTUnwrap(pages.last)
    XCTAssertEqual(shown.opened, 1)
    XCTAssertEqual(shown.displays, 0, "a reply for an earlier delivery is not shown")
    await coordinator.consume(try reply(first))
    XCTAssertEqual(shown.displays, 0, "nor accepted late")
    await coordinator.consume(try reply(second))
    XCTAssertEqual(shown.displays, 1)
    await coordinator.shutdown(); await client.complete()
  }

  /// b15: the engine crashed while the cockpit was shown. The old session's data is cleared and never comes back, and the
  /// cleared page says the engine is busy (not blank and silent) until the replacement session's first reply; past the
  /// crash limit the console is told, so its slow notice can say the engine keeps trying.
  @MainActor func testB15EngineCrashKeepsTheShownPageBusyUntilTheNewSessionAnswers() async throws {
    var pages: [WarmProbe] = [], unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onUnavailable = { unavailable.append($0) }
    let first = delivery()
    await coordinator.consume(.context(first))
    coordinator.open()
    let page = try XCTUnwrap(pages.last)
    await settle { await client.requests >= 1 }
    await coordinator.consume(try reply(first, name: "old"))
    XCTAssertEqual(page.displayedNames, ["old"])
    XCTAssertEqual(page.busy, [])
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .connectionLost, previous: first, nextFloor: nil)))
    XCTAssertTrue(coordinator.engineRestarting)
    XCTAssertEqual(page.busy, [true], "the cleared page says the engine is busy instead of staying blank")
    await coordinator.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
    XCTAssertEqual(unavailable, [], "a restart in progress is not announced")
    await coordinator.consume(.connection(.stopped(.crashLimit)))
    XCTAssertEqual(unavailable, [.engineStopped], "past the crash limit the console is told")
    XCTAssertTrue(CockpitUnavailableReason.engineStopped.path == "engine.stopped")
    await coordinator.consume(try reply(first, name: "old"))
    XCTAssertEqual(page.displayedNames, ["old"], "a late reply of the dead session is never drawn again")
    let second = delivery(generation: 4)
    await coordinator.consume(.context(second))
    XCTAssertEqual(page.busy, [true], "still busy while the new session has not answered")
    await settle { await client.requests >= 2 }
    await coordinator.consume(try reply(second, name: "new"))
    XCTAssertEqual(page.displayedNames, ["old", "new"])
    XCTAssertEqual(page.busy, [true, false], "the new session's first reply ends the busy state")
    XCTAssertFalse(coordinator.engineRestarting)
    await coordinator.shutdown(); await client.complete()
  }

  /// macrevb-1785-2: the production restart sequence. The replacement child handshakes with the same consent floor; its
  /// launch closed the delivery gate, so initialize adoption emits a generationAdvanced clear with no previous session.
  /// That clear must not end the waiting state: busy holds through it, the replacement context and a rejected reply of
  /// the dead session, and ends only with the first accepted reply of the new session.
  @MainActor func testB15ASameFloorReplacementHandshakeKeepsBusyUntilAnAcceptedReply() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    let first = delivery()
    await coordinator.consume(.context(first))
    coordinator.open()
    let page = try XCTUnwrap(pages.last)
    await settle { await client.requests >= 1 }
    await coordinator.consume(try reply(first, name: "old"))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .connectionLost, previous: first, nextFloor: nil)))
    await coordinator.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
    // The replacement's initialize: same floor, gate closed, so a generationAdvanced clear without a previous session.
    await coordinator.consume(.clearPrivateViews(.init(revision: 4, reason: .generationAdvanced, previous: nil, nextFloor: first.floor)))
    XCTAssertTrue(coordinator.engineRestarting, "the replacement's first floor does not end the restart")
    XCTAssertEqual(page.busy, [true])
    let second = delivery() // same floor, new session
    XCTAssertEqual(second.floor, first.floor)
    await coordinator.consume(.connection(.ready(second)))
    XCTAssertEqual(page.busy, [true], "the replacement context alone does not end it")
    await coordinator.consume(try reply(first, name: "old"))
    XCTAssertEqual(page.busy, [true], "a rejected reply of the dead session does not end it")
    XCTAssertEqual(page.displayedNames, ["old"])
    XCTAssertTrue(coordinator.engineRestarting)
    await coordinator.consume(try reply(second, name: "new"))
    XCTAssertEqual(page.busy, [true, false], "only the accepted reply of the new session ends it")
    XCTAssertEqual(page.displayedNames, ["old", "new"])
    XCTAssertFalse(coordinator.engineRestarting)
    await coordinator.shutdown(); await client.complete()
  }

  /// b15: a page built while the engine is still restarting (a WebContent rebuild, a reopen) starts busy; a clear for a
  /// consent or store change, or a requested stop, is not an engine restart and announces nothing.
  @MainActor func testB15APageBuiltDuringAnEngineRestartStartsBusy() async throws {
    var pages: [WarmProbe] = [], unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onUnavailable = { unavailable.append($0) }
    let first = delivery()
    await coordinator.consume(.context(first))
    coordinator.open()
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .protocolFault, previous: first, nextFloor: nil)))
    pages[0].discard() // the page's WebContent died too; the console rebuilds it
    let second = delivery(generation: 4)
    await coordinator.consume(.context(second))
    coordinator.open()
    XCTAssertEqual(pages.count, 2)
    XCTAssertEqual(pages[1].busy, [true], "the rebuilt page starts busy while the new session has not answered")
    await settle { await client.requests >= 1 }
    await coordinator.consume(try reply(second))
    XCTAssertEqual(pages[1].busy, [true, false])
    await coordinator.consume(.clearPrivateViews(.init(revision: 5, reason: .generationAdvanced, previous: second, nextFloor: nil)))
    XCTAssertFalse(coordinator.engineRestarting, "a consent change is not an engine restart")
    XCTAssertEqual(pages[1].busy, [true, false])
    await coordinator.consume(.connection(.stopped(.requested)))
    XCTAssertEqual(unavailable, [], "a requested stop is not a failure")
    await coordinator.shutdown(); await client.complete()
  }

  /// b9-owner-97 (owner 12-04): open, read, close, reopen. Returns the frozen page after the reopen.
  @MainActor private func openReadClose(_ coordinator: EngineCockpitCoordinator, _ client: CountingClient,
    _ pages: () -> [WarmProbe], _ session: EngineDeliveryContext, name: String = "cached") async throws -> WarmProbe {
    coordinator.open()
    let page = try XCTUnwrap(pages().last)
    page.freezesOnClose = true
    await settle { await client.requests >= 1 }
    await coordinator.consume(try reply(session, name: name))
    XCTAssertEqual(page.displayedNames.last, name, "the fresh reply is shown while open")
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    coordinator.requestClose()
    XCTAssertFalse(coordinator.presented)
    return page
  }

  /// b9-owner-97: one reply is kept in memory across a close and drawn at the reopen, before the fresh query answers;
  /// the fresh reply then replaces it. Its size is measured against the 1 MB cap.
  @MainActor func testB9Owner97ReopenShowsTheCachedReadingsUntilTheFreshReply() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    let session = delivery()
    await coordinator.consume(.context(session))
    let page = try await openReadClose(coordinator, client, { pages }, session)
    let bytes = try XCTUnwrap(coordinator.cachedReplyBytes, "the kept reply is measured at the close")
    print("debug b9-owner-97 cached reply bytes=\(bytes) limit=\(coordinator.replyCacheLimit)")
    XCTAssertGreaterThan(bytes, 0); XCTAssertLessThanOrEqual(bytes, coordinator.replyCacheLimit)
    coordinator.open()
    XCTAssertEqual(pages.count, 1, "the same frozen page opens again")
    XCTAssertEqual(page.displayedNames, ["cached", "cached"], "the reopen draws the cached readings at once")
    await settle { await client.requests >= 2 }
    await coordinator.consume(try reply(session, name: "fresh"))
    XCTAssertEqual(page.displayedNames.last, "fresh", "the first live reply replaces the cached one")
    await coordinator.shutdown(); await client.complete()
    XCTAssertNil(coordinator.cachedReplyBytes, "nothing is kept after shutdown (app quit)")
  }

  /// b9-owner-97: a consent generation change between the close and the reopen discards the cache; the reopen waits.
  @MainActor func testB9Owner97AGenerationChangeBetweenCloseAndReopenShowsNoCachedReadings() async throws {
    for reason in [EngineInvalidationReason.generationAdvanced, .epochChanged, .connectionLost] {
      var pages: [WarmProbe] = []
      let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
      let client = CountingClient(); coordinator.bind(client: client)
      let first = delivery()
      await coordinator.consume(.context(first))
      _ = try await openReadClose(coordinator, client, { pages }, first)
      XCTAssertNotNil(coordinator.cachedReplyBytes)
      await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: reason, previous: first, nextFloor: nil)))
      XCTAssertNil(coordinator.cachedReplyBytes, "\(reason): the clear drops the cache")
      let second = reason == .connectionLost ? delivery() : delivery(generation: 4)
      await coordinator.consume(.context(second))
      coordinator.open()
      let shown = try XCTUnwrap(pages.last)
      XCTAssertEqual(shown.displayedNames.filter { $0 == "cached" }.count, pages.count == 1 ? 1 : 0,
        "\(reason): the reopen draws no cached readings (only the display made before the close)")
      await coordinator.consume(try reply(first, name: "late"))
      XCTAssertFalse(shown.displayedNames.contains("late"), "\(reason): a late reply for the old delivery is dropped")
      await settle { await client.requests >= 2 }
      await coordinator.consume(try reply(second, name: "fresh"))
      XCTAssertEqual(shown.displayedNames.last, "fresh")
      await coordinator.shutdown(); await client.complete()
    }
  }

  /// b9-owner-97: a reply admitted under the old generation that lands after a revoke is neither shown nor cached.
  @MainActor func testB9Owner97ALateOldGenerationReplyIsNotCached() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    let first = delivery()
    await coordinator.consume(.context(first))
    coordinator.open()
    let page = try XCTUnwrap(pages.last); page.freezesOnClose = true
    await settle { await client.requests >= 1 }
    // The revoke lands while the query is out; then its old-generation answer arrives.
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .generationAdvanced, previous: first, nextFloor: nil)))
    let second = delivery(generation: 4)
    await coordinator.consume(.context(second))
    await coordinator.consume(try reply(first, name: "late"))
    XCTAssertFalse(page.displayedNames.contains("late"), "the late reply is not shown")
    coordinator.requestClose()
    XCTAssertNil(coordinator.cachedReplyBytes, "nor kept")
    coordinator.open()
    XCTAssertFalse(page.displayedNames.contains("late"), "nor drawn at the reopen")
    await coordinator.shutdown(); await client.complete()
  }

  /// b9-owner-97 (owner memory addendum): a reply over the cap is not kept across a close; the reopen waits for fresh data.
  @MainActor func testB9Owner97AnOversizedReplyIsNotKeptAcrossAClose() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.replyCacheLimit = 16
    let session = delivery()
    await coordinator.consume(.context(session))
    let page = try await openReadClose(coordinator, client, { pages }, session)
    XCTAssertNil(coordinator.cachedReplyBytes, "over the cap: dropped at the close")
    let before = await client.requests
    coordinator.refresh()  // what a row change does
    let after = await client.requests
    XCTAssertEqual(after, before, "the hidden page does not ask again for a reply it cannot keep")
    coordinator.open()
    XCTAssertEqual(page.displayedNames, ["cached"], "the reopen draws nothing cached")
    await coordinator.shutdown(); await client.complete()
  }

  /// #3293: a closed Deck asks no more, so Settings › Diagnostics takes the session counts it left down and asks again.
  /// The counts also outlive a reply too large to keep, or a large history would never show any.
  @MainActor func testDiagnosticsAsksAgainForTheSessionCountsOfAClosedDeck() async throws {
    for limit in [1 << 20, 16] {
      var pages: [WarmProbe] = [], counts: [[Int]] = []
      let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
      let client = CountingClient(); coordinator.bind(client: client)
      coordinator.replyCacheLimit = limit
      coordinator.onHistoryBindings = { counts.append($0.map(\.sessions)) }
      let session = delivery()
      await coordinator.consume(.context(session))
      coordinator.open()
      let page = try XCTUnwrap(pages.last)
      page.freezesOnClose = true
      await settle { await client.requests >= 1 }
      await coordinator.consume(try reply(session, history: true))
      await client.complete(); await coordinator.joinCurrentQueryForVerification()
      coordinator.requestClose()
      XCTAssertEqual(counts.last, [1, 3], "limit \(limit): the close leaves the counts")
      let before = await client.requests
      coordinator.refresh()  // what a row change does
      let unasked = await client.requests
      XCTAssertEqual(unasked, before, "limit \(limit): a hidden page does not ask again by itself")
      coordinator.refreshHistoryDiagnostics()
      XCTAssertEqual(counts.last, [], "limit \(limit): the old counts are not shown as current")
      await settle { await client.requests > before }
      let asked = await client.requests
      XCTAssertEqual(asked, before + 1, "limit \(limit): Diagnostics asks")
      await coordinator.consume(try reply(session, history: true))
      XCTAssertEqual(counts.last, [1, 3], "limit \(limit): the fresh counts are shown")
      await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .generationAdvanced, previous: session, nextFloor: nil)))
      XCTAssertEqual(counts.last, [], "limit \(limit): a consent change still takes them down")
      await coordinator.shutdown(); await client.complete()
    }
  }

  @MainActor func testNormalPressureReplacesTheReleasedPageAndKeepsTheReading() async throws {
    var pages: [WarmProbe] = [], closed = 0
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onClosed = { closed += 1 }
    coordinator.replacementPrewarmDelay = .zero
    let now = ContinuousClock.now; coordinator.pressureNow = { now }
    coordinator.prewarmEnabled = true
    let session = delivery()
    await coordinator.consume(.context(session))
    await coordinator.prewarmTask?.value
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(session, name: "cached"))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    let warm = try XCTUnwrap(pages.first)
    coordinator.requestClose()
    XCTAssertFalse(warm.discarded, "a close request is for a shown page only")
    coordinator.memoryPressureChanged(.critical)
    XCTAssertTrue(warm.discarded)
    XCTAssertEqual(closed, 0)
    XCTAssertEqual(coordinator.prewarmWait, .seconds(60), "without a report of normal the page waits for a quiet minute")
    coordinator.memoryPressureChanged(.normal)
    await coordinator.prewarmTask?.value
    XCTAssertEqual(pages.count, 2)
    let replacement = try XCTUnwrap(pages.last)
    XCTAssertTrue(replacement.prewarmed)
    XCTAssertEqual(replacement.opened, 0)
    XCTAssertEqual(replacement.displayedWhileHidden, 0)
    let requests = await client.requests
    XCTAssertEqual(requests, 1, "the retained reading already fills the cache")
    coordinator.open()
    XCTAssertEqual(pages.count, 2)
    XCTAssertEqual(replacement.displayedNames, ["cached"])
    await coordinator.shutdown(); await client.complete()
  }

  @MainActor func testSystemClosePrewarmsOnlyTheNewContext() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.replacementPrewarmDelay = .zero
    coordinator.prewarmEnabled = true
    let first = delivery()
    await coordinator.consume(.context(first))
    await coordinator.prewarmTask?.value
    coordinator.open()
    let old = try XCTUnwrap(pages.first)
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(first, name: "old"))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    XCTAssertEqual(old.displayedNames, ["old"])

    coordinator.close()
    XCTAssertTrue(old.discarded)
    XCTAssertNil(old.queryTicket)
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .stopped, previous: first, nextFloor: nil)))
    XCTAssertNil(coordinator.cachedReplyBytes)
    XCTAssertNil(coordinator.prewarmTask)
    let second = delivery()
    await coordinator.consume(.context(second))
    XCTAssertNil(coordinator.prewarmTask, "a session that arrives before the app recovered builds nothing")
    coordinator.recover()
    await coordinator.prewarmTask?.value
    XCTAssertEqual(pages.count, 2)
    let replacement = try XCTUnwrap(pages.last)
    XCTAssertTrue(replacement.prewarmed)
    XCTAssertEqual(replacement.queryTicket?.context, try EngineCockpitCoordinator.bridgeContext(second))
    await settle { await client.requests == 2 }
    let requests = await client.requests
    XCTAssertEqual(requests, 2)
    await coordinator.consume(try reply(first, name: "late"))
    XCTAssertNil(coordinator.cachedReplyBytes)
    await coordinator.consume(try reply(second, name: "new"))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    XCTAssertEqual(replacement.displayedWhileHidden, 0)
    coordinator.open()
    XCTAssertEqual(pages.count, 2)
    XCTAssertEqual(replacement.displayedNames, ["new"])
    await coordinator.shutdown(); await client.complete()
  }

  @MainActor func testRepeatedPressureCancelsAndCoalescesReplacement() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    let now = ContinuousClock.now; coordinator.pressureNow = { now }
    coordinator.prewarmEnabled = true
    await coordinator.consume(.context(delivery()))
    await coordinator.prewarmTask?.value
    coordinator.memoryPressureChanged(.critical)
    coordinator.memoryPressureChanged(.normal)
    let waiting = try XCTUnwrap(coordinator.prewarmTask)
    coordinator.memoryPressureChanged(.normal)
    XCTAssertEqual(coordinator.prewarmTask, waiting)
    coordinator.memoryPressureChanged(.critical)
    XCTAssertTrue(waiting.isCancelled)
    XCTAssertEqual(coordinator.prewarmWait, .seconds(60))

    coordinator.replacementPrewarmDelay = .zero
    coordinator.memoryPressureChanged(.normal)
    let next = try XCTUnwrap(coordinator.prewarmTask)
    await waiting.value
    await next.value
    coordinator.memoryPressureChanged(.normal)
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertEqual(pages.count, 2)
    XCTAssertEqual(pages.filter { !$0.discarded }.count, 1)
    await coordinator.shutdown(); await client.complete()
  }

  @MainActor func testOpenDuringReplacementWaitBuildsImmediately() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmEnabled = true
    await coordinator.consume(.context(delivery()))
    await coordinator.prewarmTask?.value
    coordinator.memoryPressureChanged(.critical)
    coordinator.memoryPressureChanged(.normal)
    let waiting = try XCTUnwrap(coordinator.prewarmTask)
    coordinator.open()
    XCTAssertTrue(waiting.isCancelled)
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertEqual(pages.count, 2)
    XCTAssertEqual(pages.last?.opened, 1)
    XCTAssertFalse(try XCTUnwrap(pages.last).prewarmed)
    await waiting.value
    XCTAssertEqual(pages.count, 2)
    await coordinator.shutdown(); await client.complete()
  }

  /// A coordinator whose hidden page is built, with a clock for the pressure events that only the test moves.
  @MainActor private final class PressureRig {
    var pages: [WarmProbe] = [], now = ContinuousClock.now
    let client = CountingClient()
    let session: EngineDeliveryContext
    private(set) var coordinator: EngineCockpitCoordinator!
    var live: Int { pages.filter { !$0.discarded }.count }
    init(_ session: EngineDeliveryContext) async {
      self.session = session
      coordinator = EngineCockpitCoordinator { [unowned self] in
        let page = WarmProbe($0); self.pages.append(page); return page
      }
      coordinator.bind(client: client)
      coordinator.pressureNow = { [unowned self] in self.now }
      coordinator.prewarmEnabled = true
      await coordinator.consume(.context(session))
      await coordinator.prewarmTask?.value
    }
    /// The lock: the app closes the Deck, then the engine stops.
    func lock() async {
      coordinator.close()
      await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .stopped, previous: session, nextFloor: nil)))
    }
    func finish() async { await coordinator.shutdown(); await client.complete() }
  }

  /// #4131: the system never reports normal again. The unlock brings the page back all the same, once.
  @MainActor func testPressureWithoutNormalThenUnlockBuildsOnePage() async throws {
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    coordinator.memoryPressureChanged(.critical)
    XCTAssertEqual(rig.live, 0)
    await rig.lock()
    XCTAssertNil(coordinator.prewarmTask)
    rig.now += .seconds(20)
    await coordinator.consume(.context(delivery()))
    XCTAssertNil(coordinator.prewarmTask, "nothing is built before the app has recovered")
    coordinator.recover()
    XCTAssertEqual(coordinator.prewarmWait, .seconds(40), "the quiet minute ends later than the 5 s after the unlock")

    await rig.lock()
    rig.now += .seconds(38)
    await coordinator.consume(.context(delivery()))
    coordinator.recover()
    XCTAssertEqual(coordinator.prewarmWait, .seconds(5), "the 5 s after the unlock end later than the quiet minute")

    await rig.lock()
    coordinator.replacementPrewarmDelay = .zero
    rig.now += .seconds(10)
    await coordinator.consume(.context(delivery()))
    coordinator.recover()
    await coordinator.prewarmTask?.value
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertTrue(try XCTUnwrap(rig.pages.last).prewarmed)
    coordinator.recover()
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertEqual(rig.live, 1)
    await rig.finish()
  }

  /// #4131: one attempt when the quiet minute has passed, although the level never changed back.
  @MainActor func testPressureWithoutNormalBuildsOnePageAfterTheQuietPeriod() async throws {
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    coordinator.replacementPrewarmDelay = .zero
    coordinator.pressureQuietDelay = .milliseconds(20)
    coordinator.memoryPressureChanged(.warning)
    XCTAssertEqual(rig.live, 0)
    XCTAssertEqual(coordinator.prewarmWait, .milliseconds(20))
    await coordinator.prewarmTask?.value
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertEqual(rig.live, 1)
    XCTAssertNil(coordinator.prewarmTask, "one attempt for the quiet period")
    await rig.finish()
  }

  /// #4131: a recovery that finds the same delivery schedules the rebuild that the close cancelled, and only one.
  @MainActor func testRecoveryWithTheSameDeliveryBuildsOnePage() async throws {
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    coordinator.memoryPressureChanged(.critical)
    coordinator.memoryPressureChanged(.normal)
    let waiting = try XCTUnwrap(coordinator.prewarmTask)
    coordinator.close() // no page is there, only the pending rebuild
    XCTAssertTrue(waiting.isCancelled)
    coordinator.memoryPressureChanged(.normal)
    await coordinator.consume(.context(rig.session))
    XCTAssertNil(coordinator.prewarmTask, "closed by the system: neither pressure nor a context builds")
    coordinator.recover()
    let next = try XCTUnwrap(coordinator.prewarmTask)
    XCTAssertEqual(coordinator.prewarmWait, .seconds(5))
    coordinator.recover()
    XCTAssertEqual(coordinator.prewarmTask, next, "a second recovery keeps the pending rebuild")

    coordinator.close()
    coordinator.replacementPrewarmDelay = .zero
    coordinator.recover()
    await coordinator.prewarmTask?.value
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertEqual(rig.live, 1)
    await rig.finish()
  }

  /// #4131: continued critical pressure moves the one attempt; it never builds in between.
  @MainActor func testRepeatedCriticalPressureMovesTheOneAttempt() async throws {
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    var tasks: [Task<Void, Never>] = []
    for _ in 0..<4 {
      coordinator.memoryPressureChanged(.critical)
      XCTAssertEqual(coordinator.prewarmWait, .seconds(60), "each event starts the quiet minute again")
      tasks.append(try XCTUnwrap(coordinator.prewarmTask))
      rig.now += .seconds(59)
    }
    XCTAssertEqual(tasks.map(\.isCancelled), [true, true, true, false])
    XCTAssertEqual(rig.pages.count, 1)
    coordinator.replacementPrewarmDelay = .zero
    coordinator.pressureQuietDelay = .zero
    coordinator.memoryPressureChanged(.critical)
    await coordinator.prewarmTask?.value
    for task in tasks { await task.value }
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertEqual(rig.live, 1)
    await rig.finish()
  }

  /// #4131: a click does not wait for the quiet minute, and the cancelled rebuild adds no second page.
  @MainActor func testOpenDuringThePressureWaitBuildsAtOnceAndNothingAfterwards() async throws {
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    coordinator.pressureQuietDelay = .milliseconds(20)
    coordinator.replacementPrewarmDelay = .zero
    coordinator.memoryPressureChanged(.critical)
    let waiting = try XCTUnwrap(coordinator.prewarmTask)
    coordinator.open()
    XCTAssertTrue(waiting.isCancelled)
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertEqual(rig.pages.last?.opened, 1)
    await waiting.value
    coordinator.recover()
    coordinator.memoryPressureChanged(.normal)
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertEqual(rig.pages.count, 2)
    XCTAssertFalse(try XCTUnwrap(rig.pages.last).discarded, "pressure never takes a shown page")
    await rig.finish()
  }

  @MainActor func testThreeHiddenFailuresStopPrewarmingUntilAnOpen() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmEnabled = true
    await coordinator.consume(.context(delivery()))
    for attempt in 1...3 {
      await coordinator.prewarmTask?.value
      XCTAssertEqual(pages.count, attempt)
      let page = try XCTUnwrap(pages.last)
      XCTAssertTrue(page.prewarmed)
      await settle { await client.requests == attempt }
      page.failWhileHidden()
      await client.complete()
      coordinator.memoryPressureChanged(.normal)
    }
    XCTAssertNil(coordinator.prewarmTask)
    XCTAssertEqual(pages.count, 3)
    coordinator.open()
    XCTAssertEqual(pages.count, 4)
    XCTAssertEqual(pages.last?.opened, 1)
    await coordinator.shutdown(); await client.complete()
  }

  /// A refused cached display has no render receipt; fresh data must recover whether it arrived before or after refusal.
  @MainActor func testRefusedCachedDisplayReleasesFreshReply() async throws {
    for freshFirst in [true, false] {
      var pages: [WarmProbe] = []
      let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); page.holdShown = true; pages.append(page); return page }
      let client = CountingClient(); coordinator.bind(client: client)
      coordinator.prewarmDelay = .zero; coordinator.prewarmEnabled = true
      let session = delivery()
      await coordinator.consume(.context(session))
      await settle { pages.count == 1 }; await settle { await client.requests == 1 }
      await coordinator.consume(try reply(session, name: "cached"))
      await client.complete(); await coordinator.joinCurrentQueryForVerification()
      let warm = try XCTUnwrap(pages.first)
      coordinator.open(); warm.onShown?()
      await settle { await client.requests == 2 }
      if freshFirst { await coordinator.consume(try reply(session, name: "fresh")) }
      XCTAssertEqual(warm.displayedNames, ["cached"])
      warm.onDisplayAbandoned?() // no onRenderVerified: the cached display was refused
      if !freshFirst { await coordinator.consume(try reply(session, name: "fresh")) }
      XCTAssertEqual(warm.displayedNames, ["cached", "fresh"], "fresh data reaches the same page after refusal")
      await client.complete(); await coordinator.shutdown(); await client.complete()
    }
  }

  /// A delivery change during entrance invalidates the held reply before the page is shown.
  @MainActor func testDeliveryChangeBeforeShownDiscardsHeldReply() async throws {
    var pages: [WarmProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); page.holdShown = true; pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmDelay = .zero; coordinator.prewarmEnabled = true
    let old = delivery()
    await coordinator.consume(.context(old))
    await settle { pages.count == 1 }; await settle { await client.requests == 1 }
    await coordinator.consume(try reply(old, name: "old"))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    let warm = try XCTUnwrap(pages.first)
    coordinator.open()
    await coordinator.consume(.context(delivery(generation: 4)))
    warm.onShown?()
    XCTAssertTrue(warm.displayedNames.isEmpty, "the old delivery is never shown after a context change")
    await client.complete(); await coordinator.shutdown(); await client.complete()
  }

  /// G3-42: a plain fade open does not query at the click; the query follows the shown page's last reply, so a fresh
  /// reply cannot land before the page is confirmed visible and hold back its first show.
  @MainActor func testAFadeOpenQueriesAfterTheLastReplyIsShown() async throws {
    var pages: [WarmProbe] = [], steps: [String] = []
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    #if MODELPLAN_TEST_ONLY_SPI
    coordinator.verificationTrace = { steps.append($0) }
    #endif
    coordinator.prewarmDelay = .zero
    coordinator.prewarmEnabled = true
    let session = delivery()
    await coordinator.consume(.context(session))
    await settle { pages.count == 1 }
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(session))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    let warm = try XCTUnwrap(pages.first)

    coordinator.open()
    XCTAssertEqual(warm.displays, 1, "the last reply shows as the page is confirmed visible")
    await settle { await client.requests == 2 }
    let requests = await client.requests
    XCTAssertEqual(requests, 2, "the shown page asks for fresh data once")
    #if MODELPLAN_TEST_ONLY_SPI
    XCTAssertFalse(steps.contains("open.refresh"), "\(steps)")
    let shown = try XCTUnwrap(steps.firstIndex(of: "display.last"), "\(steps)")
    XCTAssertLessThan(shown, try XCTUnwrap(steps.lastIndex(of: "query.start"), "\(steps)"), "\(steps)")
    #endif
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    await coordinator.shutdown(); await client.complete()
  }

  /// G3-116: the console rebuilds a failed page (close, then open) up to three times while the window stays up. A
  /// rebuild replaces the page only: the engine client and its delivery stay, so the next open is never
  /// `open.noDelivery`. (On build 14f the delivery was lost about 40 s after the rebuilds, through the engine's own
  /// clear event, not through them.)
  @MainActor func testPageRebuildsKeepTheEngineDelivery() async throws {
    var pages: [WarmProbe] = [], unavailable: [CockpitUnavailableReason] = [], opened = 0
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.onUnavailable = { unavailable.append($0) }
    coordinator.onOpened = { opened += 1 }
    await coordinator.consume(.context(delivery()))
    XCTAssertTrue(coordinator.diagnosticState.contains("delivery=true"))
    for round in 1...4 {
      coordinator.open()
      XCTAssertEqual(pages.count, round, "each rebuild opens a new page")
      XCTAssertEqual(opened, round)
      pages[round - 1].discard() // what a page failure does (a dead page: contentTerminated, unresponsive and the like)
      XCTAssertFalse(coordinator.presented)
      XCTAssertTrue(coordinator.diagnosticState.contains("client=true delivery=true"),
        "a rebuild keeps the engine client and delivery: \(coordinator.diagnosticState)")
    }
    coordinator.open()
    XCTAssertEqual(pages.count, 5); XCTAssertTrue(coordinator.presented)
    XCTAssertEqual(unavailable.count, 0, "no open after the rebuilds reports a missing delivery")
    await coordinator.shutdown(); await client.complete()
  }

  /// Off unless the app turns it on: no page exists before a click.
  @MainActor func testNoPrewarmByDefault() async throws {
    var pages = 0
    let coordinator = EngineCockpitCoordinator { pages += 1; return WarmProbe($0) }
    let client = CountingClient(); coordinator.bind(client: client)
    await coordinator.consume(.context(delivery()))
    try await Task.sleep(for: .milliseconds(50))
    XCTAssertEqual(pages, 0)
    await coordinator.shutdown()
  }

  #if MODELPLAN_TEST_ONLY_SPI
  /// G3-42: the timing log shows, in a packaged build, that the hidden page was made and how long the click
  /// took to show data. Each line is a stage name with counts and milliseconds, never data.
  @MainActor func testTimingLogShowsThePrewarmAndTheOpenStagesWithoutData() async throws {
    var pages: [WarmProbe] = [], lines: [String] = []
    let saved = CockpitTimingLog.verificationLine
    CockpitTimingLog.verificationLine = { lines.append($0) }
    defer { CockpitTimingLog.verificationLine = saved }
    let coordinator = EngineCockpitCoordinator { let page = WarmProbe($0); pages.append(page); return page }
    let client = CountingClient(); coordinator.bind(client: client)
    coordinator.prewarmDelay = .zero
    coordinator.prewarmEnabled = true
    let session = delivery()
    await coordinator.consume(.context(session))
    await settle { await client.requests == 1 }
    await coordinator.consume(try reply(session))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    CockpitTimingLog.markClick()
    coordinator.open()
    await settle { await client.requests == 2 }
    await coordinator.consume(try reply(session))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    func stage(_ prefix: String) -> String? { lines.first { $0.hasPrefix(prefix) } }
    XCTAssertNotNil(stage("prewarm build n=1"), "\(lines)")
    XCTAssertNotNil(stage("prewarm ready buildMs="), "\(lines)")
    XCTAssertNotNil(stage("prewarm last-reply buildMs="), "\(lines)")
    XCTAssertNotNil(stage("open page=warm-ready clickMs="), "the click found the hidden page loaded: \(lines)")
    XCTAssertNotNil(stage("open shown clickMs="), "\(lines)")
    XCTAssertNotNil(stage("open display=last clickMs="), "\(lines)")
    XCTAssertNotNil(stage("open display=fresh clickMs="), "\(lines)")
    XCTAssertEqual(lines.filter { $0.hasPrefix("open display=fresh") }.count, 1, "one fresh line per open")
    let order = ["prewarm build", "prewarm ready", "prewarm last-reply", "open page=", "open shown", "open display=last", "open display=fresh"]
      .map { prefix in lines.firstIndex { $0.hasPrefix(prefix) } ?? -1 }
    XCTAssertEqual(order, order.sorted(), "stages in order: \(lines)")
    let shape = try NSRegularExpression(pattern: "^(prewarm|open) [a-z-]+(=[a-z-]+)?( [a-zA-Z]+=-?[0-9a-z-]+)*$")
    for line in lines {
      XCTAssertNotNil(shape.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), "names and numbers only: \(line)")
      XCTAssertFalse(line.contains(session.sessionID), line)
    }
    await coordinator.shutdown(); await client.complete()
  }
  /// #4131: each pressure event leaves its level, and a cold open says why no hidden page was there, before it resets it.
  @MainActor func testTimingLogNamesThePressureLevelAndTheCauseOfAColdOpen() async throws {
    var lines: [String] = []
    let saved = CockpitTimingLog.verificationLine
    CockpitTimingLog.verificationLine = { lines.append($0) }
    defer { CockpitTimingLog.verificationLine = saved }
    let rig = await PressureRig(delivery()), coordinator = rig.coordinator!
    try XCTUnwrap(rig.pages.last).failWhileHidden()
    coordinator.memoryPressureChanged(.warning)
    coordinator.memoryPressureChanged(.critical)
    rig.now += .seconds(7)
    coordinator.open()
    coordinator.close()
    coordinator.memoryPressureChanged(.normal)
    coordinator.open()
    XCTAssertEqual(lines.filter { $0.hasPrefix("prewarm pressure") },
      ["prewarm pressure level=warning", "prewarm pressure level=critical", "prewarm pressure level=normal"])
    XCTAssertEqual(lines.filter { $0.hasPrefix("open cold-cause") }, [
      "open cold-cause level=critical eventAgeMs=7000 pending=true failures=1 refused=none cancelledBy=pressure",
      "open cold-cause level=normal eventAgeMs=0 pending=false failures=0 refused=closed cancelledBy=none",
    ])
    let cause = try XCTUnwrap(lines.firstIndex { $0.hasPrefix("open cold-cause") })
    XCTAssertLessThan(cause, try XCTUnwrap(lines.firstIndex { $0.hasPrefix("open page=cold") }))
    await rig.finish()
  }
  #endif
}
