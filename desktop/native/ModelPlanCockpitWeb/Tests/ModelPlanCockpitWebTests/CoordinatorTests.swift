import ModelPlanEngineClient
import ModelPlanWire
// SPDX-License-Identifier: MIT
import XCTest

@testable import ModelPlanCockpitWeb

actor HeldClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { false }
  var requests = 0
  var hiddenSubscriptions: [[String]] = []
  var waiter: CheckedContinuation<EngineRequestCompletion, Error>?
  func cockpit(hiddenSubscriptions: [String], timeout: Duration?) async throws -> EngineRequestCompletion {
    self.hiddenSubscriptions.append(hiddenSubscriptions)
    return try await cockpit(timeout: timeout)
  }
  func start() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
  func retry() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
  func complete() {
    waiter?.resume(returning:.init(requestID:.string("synthetic-cockpit")));waiter=nil
  }
  func stop() {
    waiter?.resume(throwing: EngineClientError.interrupted(.cancelled))
    waiter = nil
  }
  func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion {
    requests += 1
    return try await withCheckedThrowingContinuation { waiter = $0 }
  }
  func subscribeRows(timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func consent(timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?)
    throws -> EngineRequestCompletion
  { throw EngineClientError.unsupportedCapability }
  func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws
    -> EngineRequestCompletion
  { throw EngineClientError.unsupportedCapability }
  func history(_ query: WireHistoryQueryParams, timeout: Duration?) throws
    -> EngineRequestCompletion
  { throw EngineClientError.unsupportedCapability }
  func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws
    -> EngineRequestCompletion
  { throw EngineClientError.unsupportedCapability }
  func publication(timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
  func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion {
    throw EngineClientError.unsupportedCapability
  }
}
@MainActor final class PageProbe: CockpitPageSurface {
  let state: CockpitBridgeState
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { state.queryTicket }
  var displays = 0, privateVisible = false, pauseClear = false
  var scopeUpdates:[(String,Bool)]=[]
  func updateScope(_ key:String) { scopeUpdates.append((key,privateVisible)) }
  var rangeUpdates:[CockpitRange]=[]
  /// Recorded with whether the page had loaded yet (CKP-SHELL-50: the range must be there before the load).
  var rangeBeforeLoad:[Bool]=[]
  func updateRange(_ value:CockpitRange) { rangeUpdates.append(value); rangeBeforeLoad.append(state.queryTicket == nil) }
  var restoredCautions:[[String]]=[]
  var restoredPins:[[String]]=[]
  func setPinnedModels(_ ids:[String]) { restoredPins.append(ids) }
  func setAckedCautions(_ ids:[String]) { restoredCautions.append(ids) }
  var readersOffUpdates:[Bool]=[]
  func setReadersOff(_ value:Bool) { readersOffUpdates.append(value) }
  var clearWaiter: CheckedContinuation<Void, Never>?
  var sequence = 0
  init(_ context: CockpitEngineContext) { state = CockpitBridgeState(context: context) }
  func ack(_ raw: String, _ type: String) {
    var value = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
    value["shell"] = nil; value["appearance"] = nil; value["redBelow"] = nil; value["yellowBelow"] = nil; value["showUsedPercent"] = nil; value["showAllModels"] = nil
    if type == "ready" {
      value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
    }
    value["type"] = type
    sequence += 1
    value["sequence"] = String(sequence)
    let receipt = String(
      decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    _ = try! state.accept(
      receipt, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  func open() {
    ack(try! state.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)), "ready")
    onReady?()
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    if ticket == queryTicket {
      displays += 1
      privateVisible = true
    }
  }
  func clearPrivateViews(adopting: CockpitEngineContext?) async {
    privateVisible = false
    let raw = try! state.clear(adopting: adopting)
    if pauseClear { await withCheckedContinuation { clearWaiter = $0 } }
    ack(raw, "cleared")
  }
  func discard() {
    privateVisible = false
    state.dispose()
    onClosed?()
  }
}
@MainActor private final class DownstreamProbe: EngineClientEventConsumer {
  var clears = 0
  func consume(_ event: EngineClientEvent) { if case .clearPrivateViews = event { clears += 1 } }
}
final class CoordinatorTests: XCTestCase {
  @MainActor func testFirstOpenWithoutContextHasUnavailableActionAndNoPage() async {
    var pages = 0, unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { pages += 1; return PageProbe($0) }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.onUnavailable = { unavailable.append($0) }
    coordinator.open()
    XCTAssertEqual(pages, 0); XCTAssertEqual(unavailable, [.noDelivery])
    let requests = await client.requests
    XCTAssertEqual(requests, 0)
    await coordinator.shutdown(); await client.stop()
  }

  /// G3-66, startup order: a click before the engine has its first context is not lost. The first context opens the
  /// page at once (well inside 300 ms), the content follows its reply, and nothing further is reported unavailable.
  @MainActor func testClickDuringEngineStartOpensWhenTheFirstContextArrives() async {
    var pages: [PageProbe] = [], unavailable: [CockpitUnavailableReason] = [], opened = 0
    let coordinator = EngineCockpitCoordinator { let page = PageProbe($0); pages.append(page); return page }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.onUnavailable = { unavailable.append($0) }
    coordinator.onOpened = { opened += 1 }
    coordinator.open()
    XCTAssertEqual(pages.count, 0); XCTAssertFalse(coordinator.presented)
    XCTAssertTrue(coordinator.diagnosticState.contains("delivery=false"))
    XCTAssertTrue(coordinator.diagnosticState.contains("pendingOpen=true"))
    let start = ContinuousClock.now
    await coordinator.consume(.context(EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
    HostedRunnerTiming.enforce("pending open builds the page within 300 ms of the context", measured: Double((ContinuousClock.now - start) / .milliseconds(1)), atMost: 300)
    XCTAssertEqual(pages.count, 1, "The pending open builds the page as soon as the context exists")
    XCTAssertTrue(coordinator.presented)
    XCTAssertEqual(opened, 1)
    XCTAssertEqual(unavailable, [.noDelivery], "Only the open before the engine was ready; no second failure")
    XCTAssertTrue(coordinator.diagnosticState.contains("pendingOpen=false"))
    await coordinator.shutdown(); await client.stop()
  }

  /// #4248: a new page starts with the current state, and only a change is sent after that.
  @MainActor func testReadersOffReachesTheNewPageAndEachChangeReachesTheOpenOne() async {
    var pages: [PageProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = PageProbe($0); pages.append(page); return page }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.readersOff = true
    coordinator.open()
    await coordinator.consume(.context(EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
    XCTAssertEqual(pages.map(\.readersOffUpdates), [[true]])
    coordinator.readersOff = true
    coordinator.readersOff = false
    XCTAssertEqual(pages.map(\.readersOffUpdates), [[true, false]])
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testClosingBeforeTheEngineIsReadyCancelsThePendingOpen() async {
    var pages = 0
    let coordinator = EngineCockpitCoordinator { pages += 1; return PageProbe($0) }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.open(); coordinator.close()
    await coordinator.consume(.context(EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
    XCTAssertFalse(coordinator.presented)
    XCTAssertTrue(pages <= 1, "At most a prewarmed page, never a presented one")
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testRequestCloseBeforeTheEngineIsReadyCancelsThePendingOpen() async {
    var pages = 0
    let coordinator = EngineCockpitCoordinator { pages += 1; return PageProbe($0) }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.open(); coordinator.requestClose()
    await coordinator.consume(.context(EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
    XCTAssertFalse(coordinator.presented)
    XCTAssertTrue(pages <= 1, "At most a prewarmed page, never a presented one")
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testUnavailableNamesThePathThatFailed() async {
    var unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { _ in throw CockpitBridgeError.unavailable }
    coordinator.onUnavailable = { unavailable.append($0) }
    coordinator.open()
    let client = HeldClient(); coordinator.bind(client: client)
    await coordinator.consume(.context(EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 3), revision: 2)))
    coordinator.open()
    XCTAssertEqual(unavailable.map(\.path), ["open.noClient", "open.pageCreation.unavailable"])
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testFailureLogSurvivesAClosedStderr() {
    let saved = dup(STDERR_FILENO)
    XCTAssertGreaterThanOrEqual(saved, 0)
    close(STDERR_FILENO)
    CockpitFailureLog.record("synthetic line with stderr closed")
    dup2(saved, STDERR_FILENO); close(saved)
  }

  func testFailureLogKeepsErrorCaseNamesAndDropsTheirValues() {
    enum Synthetic: Error { case account(String), plain }
    struct Detailed: Error { let text = "synthetic-account" }
    XCTAssertEqual(CockpitFailureLog.errorName(Synthetic.account("synthetic-account")), "account")
    XCTAssertEqual(CockpitFailureLog.errorName(Synthetic.plain), "plain")
    XCTAssertEqual(CockpitFailureLog.errorName(Detailed()), "Detailed")
    XCTAssertEqual(CockpitFailureLog.errorName(EngineClientError.mutationOutcomeUnknown(
      requestID: "synthetic-account", expected: .init(storeEpoch: "synthetic", generation: 1))), "mutationOutcomeUnknown")
  }

  @MainActor func testOrderedEngineDeliveryClearAckAndStaleReplyRejection() async throws {
    let downstream = DownstreamProbe()
    var page: PageProbe?
    let coordinator = EngineCockpitCoordinator(downstream: downstream) {
      let p = PageProbe($0)
      page = p
      return p
    }
    let client = HeldClient()
    coordinator.bind(client: client)
    let delivery = EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 3), revision: 2)
    await coordinator.consume(.context(delivery))
    coordinator.open()
    for _ in 0..<100 {
      if await client.requests == 1 { break }
      await Task.yield()
    }
    let p = try XCTUnwrap(page)
    let data = try JSONDecoder().decode(
      WireCockpitData.self,
      from: Data(
        contentsOf: XCTUnwrap(
          Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures")
        )))
    let envelope = try WireEnvelope(
      sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
      consentGeneration: delivery.floor.generation, data: data)
    let event = EngineClientEvent.response(
      requestID: .string("query-1"), .cockpit(.init(envelope: envelope, delivery: delivery)))
    await coordinator.consume(event)
    XCTAssertEqual(p.displays, 1)
    XCTAssertTrue(p.privateVisible)
    p.pauseClear = true
    let clear = Task { @MainActor in
      await coordinator.consume(
        .clearPrivateViews(
          .init(revision: 3, reason: .connectionLost, previous: delivery, nextFloor: nil)))
    }
    for _ in 0..<100 {
      if p.clearWaiter != nil { break }
      await Task.yield()
    }
    XCTAssertFalse(p.privateVisible)
    XCTAssertEqual(downstream.clears, 0, "Consumer cannot acknowledge before the page clears")
    p.clearWaiter?.resume()
    p.clearWaiter = nil
    await clear.value
    XCTAssertEqual(downstream.clears, 1)
    XCTAssertNil(p.queryTicket)
    await coordinator.consume(event)
    XCTAssertEqual(p.displays, 1, "Old query response cannot regain private DOM after clear")
    await coordinator.shutdown(); await client.stop()
  }

  /// Audit B finding 4 (HIST-IMP-05): an import finishing or being removed in Settings asks an open cockpit
  /// again, although the engine's rows did not change; running progress and repeated statuses do not.
  @MainActor func testHistoryImportCompletionAndRemovalRequeryAnOpenCockpit() async throws {
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    let client = HeldClient()
    coordinator.bind(client: client)
    let delivery = EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 3), revision: 2)
    await coordinator.consume(.context(delivery))
    coordinator.open()
    func requests(_ n: Int) async throws {
      for _ in 0..<200 {
        if await client.requests == n { return }
        try await Task.sleep(for: .milliseconds(5))
      }
      let seen = await client.requests
      XCTFail("expected \(n) cockpit queries, saw \(seen)")
    }
    func settle() async { for _ in 0..<50 { await Task.yield() } }
    func status(_ phase: String, rows: Int, revision: Int) throws -> EngineClientEvent {
      let coverage = rows > 0 ? #"[{"source":"codex","from":"2026-10-10","through":"2026-11-08","rows":\#(rows)}]"# : "[]"
      let json = #"{"schemaVersion":1,"phase":"\#(phase)","days":30,"filesDone":0,"filesTotal":0,"firstRunDone":true,"importedRows":\#(rows),"coverage":\#(coverage),"sources":[],"revision":\#(revision)}"#
      let data = try WireDecoder.decode(WireHistoryImportStatus.self, from: Data(json.utf8))
      let envelope = try WireEnvelope(
        sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
        consentGeneration: delivery.floor.generation, data: data)
      return .response(requestID: .string("import"), .historyImport(.init(envelope: envelope, delivery: delivery)))
    }
    try await requests(1)
    await client.complete(); await settle()
    await coordinator.consume(try status("running", rows: 0, revision: 0)); await settle()
    try await requests(1)
    await coordinator.consume(try status("done", rows: 12, revision: 1))
    try await requests(2)
    await client.complete(); await settle()
    await coordinator.consume(try status("done", rows: 12, revision: 1)); await settle()
    try await requests(2)
    await coordinator.consume(try status("idle", rows: 0, revision: 2))
    try await requests(3)
    await client.complete(); await settle()
    await coordinator.shutdown(); await client.stop()
  }

  /// macrev2-856-1 (HIST-IMP-07, C-13): a fast import's start reply can already be done, so running is never seen,
  /// and a repeat import can change values under the same rows and coverage. The engine's revision identifies each
  /// completion: done(S, r1) -> done(S, r1) asks once; done(S, r2) with no running between asks again.
  @MainActor func testEachImportRevisionRequeriesOnceWithoutObservedRunning() async throws {
    let (coordinator, client, status) = try await importHarness()
    func requests(_ n: Int) async throws { try await waitRequests(client, n) }
    func settle() async { for _ in 0..<50 { await Task.yield() } }
    try await requests(1)
    await client.complete(); await settle()
    await coordinator.consume(try status("done", 1))
    try await requests(2)
    await client.complete(); await settle()
    // A repeated poll of the same completion does not ask again.
    await coordinator.consume(try status("done", 1)); await settle()
    try await requests(2)
    // The next fast import: same summary, no running status between, new revision.
    await coordinator.consume(try status("done", 2))
    try await requests(3)
    await client.complete(); await settle()
    await coordinator.shutdown(); await client.stop()
  }

  /// An older engine sends no revision; every settled status may then be a new completion and asks again.
  @MainActor func testImportStatusWithoutRevisionRequeriesOnEverySettledStatus() async throws {
    let (coordinator, client, status) = try await importHarness()
    func requests(_ n: Int) async throws { try await waitRequests(client, n) }
    func settle() async { for _ in 0..<50 { await Task.yield() } }
    try await requests(1)
    await client.complete(); await settle()
    await coordinator.consume(try status("done", nil))
    try await requests(2)
    await client.complete(); await settle()
    await coordinator.consume(try status("done", nil))
    try await requests(3)
    await client.complete(); await settle()
    await coordinator.consume(try status("running", nil)); await settle()
    try await requests(3)
    await coordinator.shutdown(); await client.stop()
  }

  /// An open cockpit bound to a held client, and a builder of one fixed import summary (same rows and coverage)
  /// with the given phase and optional revision.
  @MainActor private func importHarness() async throws -> (EngineCockpitCoordinator, HeldClient, (String, Int?) throws -> EngineClientEvent) {
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    let client = HeldClient()
    coordinator.bind(client: client)
    let delivery = EngineDeliveryContext(
      sessionID: "s-" + UUID().uuidString.lowercased(),
      floor: .init(storeEpoch: "synthetic", generation: 3), revision: 2)
    await coordinator.consume(.context(delivery))
    coordinator.open()
    let status: (String, Int?) throws -> EngineClientEvent = { phase, revision in
      let coverage = #"[{"source":"codex","from":"2026-11-08","through":"2026-11-08","rows":1}]"#
      let rev = revision.map { #","revision":\#($0)"# } ?? ""
      let json = #"{"schemaVersion":1,"phase":"\#(phase)","days":30,"filesDone":0,"filesTotal":0,"firstRunDone":true,"importedRows":1,"coverage":\#(coverage),"sources":[]\#(rev)}"#
      let data = try WireDecoder.decode(WireHistoryImportStatus.self, from: Data(json.utf8))
      let envelope = try WireEnvelope(
        sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
        consentGeneration: delivery.floor.generation, data: data)
      return .response(requestID: .string("import"), .historyImport(.init(envelope: envelope, delivery: delivery)))
    }
    return (coordinator, client, status)
  }

  private func waitRequests(_ client: HeldClient, _ n: Int) async throws {
    for _ in 0..<200 {
      if await client.requests == n { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    let seen = await client.requests
    XCTFail("expected \(n) cockpit queries, saw \(seen)")
  }
}

@MainActor private final class ShellLifecyclePage: CockpitPageSurface {
  var queryTicket: CockpitQueryTicket? { nil }
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?
  var closeOnOpen = false, discarded = false, requestedClose = false
  func requestClose() { requestedClose=true }
  func open() { if closeOnOpen { discard() } }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
  func clearPrivateViews(adopting: CockpitEngineContext?) async {}
  func discard() { discarded = true; onClosed?() }
}
extension CoordinatorTests {
  @MainActor func testRetiredPageCannotCloseAReplacementThroughALateCallback() async throws {
    var pages: [ShellLifecyclePage] = []
    let coordinator = EngineCockpitCoordinator { _ in let page = ShellLifecyclePage(); pages.append(page); return page }
    let client = HeldClient(); coordinator.bind(client: client)
    let context = EngineDeliveryContext(sessionID: "s-00000000-0000-0000-0000-000000000001", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
    await coordinator.consume(.context(context))
    coordinator.open()
    let lateClose = pages[0].onClosed
    coordinator.close(); coordinator.open()
    lateClose?()
    coordinator.close()
    XCTAssertEqual(pages.count, 2)
    XCTAssertTrue(pages[1].discarded, "A retired close callback must not orphan the replacement page")
    await coordinator.shutdown()
  }
  @MainActor func testSynchronousOpenFailureCannotSuppressDockAsAnOpenedPage() async throws {
    let coordinator = EngineCockpitCoordinator { _ in let page = ShellLifecyclePage(); page.closeOnOpen = true; return page }
    let client = HeldClient(); coordinator.bind(client: client)
    let context = EngineDeliveryContext(sessionID: "s-00000000-0000-0000-0000-000000000001", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
    await coordinator.consume(.context(context))
    var opened = 0, closed = 0
    coordinator.onOpened = { opened += 1 }; coordinator.onClosed = { closed += 1 }
    coordinator.open()
    XCTAssertEqual(opened, 0); XCTAssertEqual(closed, 1)
    await coordinator.shutdown()
  }
}

extension CoordinatorTests {
  @MainActor func testUserCloseTransitionsButPrivacyCloseDisposesImmediately() async throws {
    let page=ShellLifecyclePage(),coordinator=EngineCockpitCoordinator { _ in page }
    let client=HeldClient();coordinator.bind(client:client)
    await coordinator.consume(.context(.init(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)))
    coordinator.open();coordinator.requestClose()
    XCTAssertTrue(page.requestedClose);XCTAssertFalse(page.discarded)
    coordinator.close();XCTAssertTrue(page.discarded)
    await coordinator.shutdown()
  }
  /// CKP-SHELL-50 (supersedes CKP-ENTRY-04): the scope is kept when the cockpit is opened again, the same day or any
  /// later day, and a new coordinator (an app restart) restores it from the app's memory.
  @MainActor final class ScopeMemoryProbe: CockpitScopeMemory {
    var saved:String?
    init(_ saved:String?) { self.saved=saved }
    func load()->String? { saved }
    func save(_ key:String?) { saved=key }
  }
  @MainActor func testScopeIsKeptOnLaterDaysAndAcrossARestart() async throws {
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    let noon=try XCTUnwrap(Calendar.current.date(from:DateComponents(year:2026,month:11,day:6,hour:12)))
    var now=noon
    coordinator.currentDate = { now }
    let memory=ScopeMemoryProbe(nil);coordinator.scopeMemory=memory
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    await coordinator.consume(.response(requestID:.string("scope-day"),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery))))
    let first=try XCTUnwrap(pages.last)
    first.onIntent?(.scopeSelect("0123456789abcdef"));XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef")
    XCTAssertEqual(memory.saved,"0123456789abcdef","the scope is saved without a day")
    await client.complete();await coordinator.joinCurrentQueryForVerification()
    coordinator.close()
    now=noon.addingTimeInterval(24*3600);coordinator.open()
    XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef","The next day keeps the scope")
    XCTAssertEqual(pages.last?.scopeUpdates.first?.0,"0123456789abcdef")
    for _ in 0..<100 { if await client.requests==2 { break };await Task.yield() }
    await client.complete();await coordinator.joinCurrentQueryForVerification()
    await coordinator.shutdown();await client.stop()
    let restarted=EngineCockpitCoordinator { context in PageProbe(context) }
    now=noon.addingTimeInterval(72*3600);restarted.currentDate = { now }
    restarted.scopeMemory=memory
    XCTAssertEqual(restarted.selectedScope,"0123456789abcdef","A restart on a later day restores the scope")
  }
  /// CKP-SHELL-50 / MENU-52: the range is the app's. Every page gets it before it loads (no first render in another
  /// range), a page's request goes through the app's state, a change from elsewhere (the menu bar) reaches the open
  /// page, and the app's memory restores it in a new state object (an app restart).
  @MainActor final class RangeMemoryProbe: CockpitRangeMemory {
    var saved:CockpitRange?
    init(_ saved:CockpitRange?) { self.saved=saved }
    func load()->CockpitRange? { saved }
    func save(_ value:CockpitRange) { saved=value }
  }
  @MainActor func testRangeIsTheAppsStateBeforeLoadAndAcrossARestart() async throws {
    var pages:[PageProbe]=[]
    let memory=RangeMemoryProbe(.sevenDays),range=CockpitRangeState(memory:memory)
    XCTAssertEqual(range.value,.sevenDays,"restored at creation, before any menu or page")
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    coordinator.rangeState=range
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    let page=try XCTUnwrap(pages.last)
    XCTAssertEqual(page.rangeUpdates.first,.sevenDays)
    XCTAssertEqual(page.rangeBeforeLoad.first,true,"the range is set before the page loads")
    page.onIntent?(.rangeSelect(.thirtyDays))
    XCTAssertEqual(range.value,.thirtyDays);XCTAssertEqual(memory.saved,.thirtyDays)
    XCTAssertEqual(page.rangeUpdates.last,.thirtyDays,"the app echoes the page's request")
    range.select(.today)
    XCTAssertEqual(page.rangeUpdates.last,.today,"a menu-bar change reaches the open page")
    range.cycle();XCTAssertEqual(range.value,.sevenDays,"T: Today → 7d")
    range.cycle();range.cycle();XCTAssertEqual(range.value,.today,"→ 30d → Today")
    let count=page.rangeUpdates.count;range.select(.today)
    XCTAssertEqual(page.rangeUpdates.count,count,"the same range is not sent again")
    XCTAssertEqual(CockpitRangeState(memory:memory).value,.today,"a restart restores the last range")
    XCTAssertEqual(CockpitRangeState().value,.sevenDays,"no memory starts at 7d")
    await coordinator.shutdown();await client.stop()
  }
  /// MENU-50: the menu's total for each range comes from the reply; a range the reply has no figure for has none.
  func testRangeTotalsSumEverySubscriptionAndOmitAMissingRange() throws {
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    XCTAssertNil(CockpitRangeTotals.outputTokens(nil,range:.today))
    for range in CockpitRange.allCases {
      let expected:[Int64]
      switch range {
      case .today: expected=(data.details?.subscriptions ?? []).flatMap { $0.today.map(\.observedOutputTokens) }
      case .sevenDays: expected=(data.history?.subscriptions ?? []).flatMap { $0.sources.map(\.recent7d.outputTokens) }
      case .thirtyDays: expected=(data.history?.subscriptions ?? []).flatMap { $0.sources.map(\.recent30d.outputTokens) }
      }
      XCTAssertEqual(CockpitRangeTotals.outputTokens(data,range:range),expected.isEmpty ? nil : expected.reduce(0,+),range.rawValue)
    }
  }
  /// Audit A-5: a reply handed to the presented page reports that the cockpit is showing data again (the console drops a
  /// query failure's pending notice on it); a page that is not presented reports nothing.
  @MainActor func testAReplyShownOnThePresentedPageReportsTheDisplay() async throws {
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    var displayed=0
    coordinator.onDisplayed={ displayed+=1 }
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    await coordinator.consume(.response(requestID:.string("audit-a5"),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery))))
    XCTAssertEqual(pages.last?.displays,1)
    XCTAssertEqual(displayed,1,"the presented page's display is reported once")
    await client.complete();await coordinator.joinCurrentQueryForVerification()
    coordinator.close()
    await coordinator.consume(.response(requestID:.string("audit-a5-closed"),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery))))
    XCTAssertEqual(displayed,1,"nothing is reported without a presented page")
    await coordinator.shutdown();await client.stop()
  }
  /// G3-56: the caution identities the page reports are kept by the app's memory and handed to the next page, including
  /// one made by a new coordinator (an app restart); a store change forgets them.
  @MainActor final class CautionMemoryProbe: CockpitCautionMemory {
    var saved:[String]
    init(_ saved:[String]) { self.saved=saved }
    func load()->[String] { saved }
    func save(_ ids:[String]) { saved=ids }
  }
  @MainActor func testAcknowledgedCautionsRoundTripThroughTheAppsMemoryAcrossARestart() async throws {
    let first=#"["0000000000000001","session:18000:main:main","red"]"#,second=#"["0000000000000001","session:604800:main:main","amber"]"#
    let memory=CautionMemoryProbe([first])
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    coordinator.cautionMemory=memory
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    XCTAssertEqual(pages.last?.restoredCautions,[[first]],"The page is given what the app remembered before it loads")
    pages.last?.onIntent?(.cautionAck([first,second]))
    XCTAssertEqual(memory.saved,[first,second],"A press the page reports is saved by the app")
    XCTAssertEqual(coordinator.ackedCautions,[first,second])
    pages.last?.onIntent?(.cautionAck(["bad\u{7}id"]))
    XCTAssertEqual(memory.saved,[first,second],"An id with a control character is not kept")
    await coordinator.shutdown()
    // A new coordinator over the same memory is an app restart.
    var again:[PageProbe]=[]
    let restarted=EngineCockpitCoordinator { context in let page=PageProbe(context);again.append(page);return page }
    restarted.cautionMemory=memory
    let client2=HeldClient();restarted.bind(client:client2)
    await restarted.consume(.context(delivery));restarted.open()
    XCTAssertEqual(again.last?.restoredCautions,[[first,second]])
    await restarted.shutdown()
  }
  /// D136: the favourite (pinned) model ids the page reports are kept by the app's memory and handed to the next page,
  /// including one made by a new coordinator (an app restart).
  @MainActor final class PinMemoryProbe: CockpitPinMemory {
    var saved:[String]
    init(_ saved:[String]) { self.saved=saved }
    func load()->[String] { saved }
    func save(_ ids:[String]) { saved=ids }
  }
  @MainActor func testPinnedModelsRoundTripThroughTheAppsMemoryAcrossARestart() async throws {
    let memory=PinMemoryProbe(["model-a"])
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    coordinator.pinMemory=memory
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    XCTAssertEqual(pages.last?.restoredPins,[["model-a"]],"The page is given what the app remembered before it loads")
    pages.last?.onIntent?(.pinnedModels(["model-b","model-a"]))
    XCTAssertEqual(memory.saved,["model-b","model-a"])
    pages.last?.onIntent?(.pinnedModels(["dup","dup"]))
    pages.last?.onIntent?(.pinnedModels(["bad\u{7}id"]))
    XCTAssertEqual(memory.saved,["model-b","model-a"],"A duplicate or an id with a control character is not kept")
    await coordinator.shutdown()
    var again:[PageProbe]=[]
    let restarted=EngineCockpitCoordinator { context in let page=PageProbe(context);again.append(page);return page }
    restarted.pinMemory=memory
    let client2=HeldClient();restarted.bind(client:client2)
    await restarted.consume(.context(delivery));restarted.open()
    XCTAssertEqual(again.last?.restoredPins,[["model-b","model-a"]])
    await restarted.shutdown()
  }
  @MainActor func testScopeIsValidatedRetainedOnReopenAndClearedAtPrivacyBarrier() async throws {
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    await coordinator.consume(.response(requestID:.string("scope-1"),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery))))
    let page=try XCTUnwrap(pages.last)
    page.onIntent?(.scopeSelect("not-a-current-member"));XCTAssertEqual(coordinator.selectedScope,"all")
    page.onIntent?(.scopeSelect("0123456789abcdef"));XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef")
    XCTAssertEqual(page.scopeUpdates.last?.0,"0123456789abcdef")
    await client.complete();await coordinator.joinCurrentQueryForVerification()
    coordinator.close();coordinator.open()
    let replacement=try XCTUnwrap(pages.last)
    XCTAssertEqual(replacement.scopeUpdates.first?.0,"0123456789abcdef","The real PageSurface load port receives the retained session choice")
    for _ in 0..<100 { if await client.requests==2 { break };await Task.yield() }
    await coordinator.consume(.clearPrivateViews(.init(revision:2,reason:.connectionLost,previous:delivery,nextFloor:nil)))
    XCTAssertEqual(coordinator.selectedScope,"all")
    XCTAssertEqual(replacement.scopeUpdates.last?.0,"all")
    XCTAssertEqual(replacement.scopeUpdates.last?.1,false,"Scope reset publication follows synchronous private hiding")
    replacement.onIntent?(.scopeSelect("0123456789abcdef"));XCTAssertEqual(coordinator.selectedScope,"all")
    await coordinator.shutdown();await client.stop()
  }
  @MainActor func testHidingSelectedMemberResetsAndRejectsItsScope() async {
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    let ref = "0123456789abcdef"
    coordinator.selectScope(ref)
    XCTAssertEqual(coordinator.selectedScope, ref)
    coordinator.updateAppearance(.init(theme: .night, locale: .en, profile: .full, hiddenMembers: [ref]))
    XCTAssertEqual(coordinator.selectedScope, "all")
    coordinator.selectScope(ref)
    XCTAssertEqual(coordinator.selectedScope, "all")
    coordinator.updateAppearance(.init(theme: .night, locale: .en, profile: .full))
    coordinator.selectScope(ref)
    XCTAssertEqual(coordinator.selectedScope, ref)
    await coordinator.shutdown()
  }
  /// AUD-05: the query carries the hidden subscriptions by reference (a numbered fallback has none), and a change asks again.
  @MainActor func testQueryCarriesTheHiddenSubscriptionsAndAChangeAsksAgain() async throws {
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    let client = HeldClient(); coordinator.bind(client: client)
    let delivery = EngineDeliveryContext(sessionID: "s-00000000-0000-0000-0000-000000000001", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
    func appearance(_ hidden: [String]) -> CockpitAppearance { .init(theme: .night, locale: .en, profile: .full, hiddenMembers: hidden) }
    coordinator.updateAppearance(appearance(["fedcba9876543210", "codex#saved_login_api#2", "0123456789abcdef"]))
    await coordinator.consume(.context(delivery)); coordinator.open()
    try await waitRequests(client, 1)
    // Changed while the first query runs: one more follows it.
    coordinator.updateAppearance(appearance(["0123456789abcdef"]))
    await client.complete()
    try await waitRequests(client, 2)
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    // The same references again (only a fallback key is added) ask nothing.
    coordinator.updateAppearance(appearance(["0123456789abcdef", "codex#saved_login_api#2"]))
    for _ in 0..<20 { await Task.yield() }
    let sent = await client.hiddenSubscriptions
    XCTAssertEqual(sent, [["0123456789abcdef", "fedcba9876543210"], ["0123456789abcdef"]])
    await coordinator.shutdown(); await client.stop()
  }
  /// D371 B4e: a subscription card's footer row selects that subscription's scope (tab lit, engine table turned to it)
  /// through the coordinator, the same state as a tab click; an unknown key and a numbered fallback do nothing.
  @MainActor func testSelectScopeFromACardFooterSwitchesTheOpenPage() async throws {
    var pages:[PageProbe]=[]
    let coordinator=EngineCockpitCoordinator { context in let page=PageProbe(context);pages.append(page);return page }
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    await coordinator.consume(.response(requestID:.string("scope-card"),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery))))
    let page=try XCTUnwrap(pages.last)
    coordinator.selectScope("not-a-current-member");XCTAssertEqual(coordinator.selectedScope,"all","an unknown member is ignored")
    coordinator.selectScope("codex#saved_login_api#2");XCTAssertEqual(coordinator.selectedScope,"all","a numbered fallback is never selected")
    coordinator.selectScope("0123456789abcdef")
    XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef")
    XCTAssertEqual(page.scopeUpdates.last?.0,"0123456789abcdef","the already open page only switches")
    coordinator.selectScope("all");XCTAssertEqual(coordinator.selectedScope,"all")
    await client.complete();await coordinator.shutdown();await client.stop()
  }
  @MainActor func testUnverifiedIndexedSelectionResetsAfterMemberReorder() async throws {
    var page:PageProbe?
    let coordinator=EngineCockpitCoordinator { context in let value=PageProbe(context);page=value;return value }
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let url=try XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))
    var root=try XCTUnwrap(JSONSerialization.jsonObject(with:Data(contentsOf:url)) as? [String:Any])
    var projection=try XCTUnwrap(root["projection"] as? [String:Any])
    var rows=try XCTUnwrap(projection["rows"] as? [[String:Any]])
    var first=try XCTUnwrap((rows[0]["accounts"] as? [[String:Any]])?.first),second=first
    first.removeValue(forKey:"subscriptionRef");second.removeValue(forKey:"subscriptionRef")
    first["accountLocator"]="1111111111111111";second["accountLocator"]="2222222222222222"
    func data(_ accounts:[[String:Any]]) throws -> WireCockpitData {
      rows[0]["accounts"]=accounts;projection["rows"]=rows;root["projection"]=projection;root["subscriptions"]=[]
      return try JSONDecoder().decode(WireCockpitData.self,from:JSONSerialization.data(withJSONObject:root))
    }
    func response(_ data:WireCockpitData) throws -> EngineClientEvent {
      .response(requestID:.string(UUID().uuidString),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery)))
    }
    await coordinator.consume(try response(data([first,second])))
    let current=try XCTUnwrap(page);current.onIntent?(.scopeSelect("codex#saved_login_api#2"))
    XCTAssertEqual(coordinator.selectedScope,"codex#saved_login_api#2")
    await client.complete();await coordinator.joinCurrentQueryForVerification();coordinator.refresh()
    for _ in 0..<100 { if await client.requests==2 { break };await Task.yield() }
    await coordinator.consume(try response(data([second,first])))
    XCTAssertEqual(coordinator.selectedScope,"all","An ordinal cannot follow a different account across refresh")
    XCTAssertEqual(current.scopeUpdates.last?.0,"all")
    await coordinator.shutdown();await client.stop()
  }
  @MainActor func testRemovedAuthoritativeMemberResetsScopeWithoutRetagging() async throws {
    var page:PageProbe?
    let coordinator=EngineCockpitCoordinator { context in let value=PageProbe(context);page=value;return value }
    let client=HeldClient();coordinator.bind(client:client)
    let delivery=EngineDeliveryContext(sessionID:"s-00000000-0000-0000-0000-000000000001",floor:.init(storeEpoch:"synthetic",generation:1),revision:1)
    await coordinator.consume(.context(delivery));coordinator.open()
    for _ in 0..<100 { if await client.requests==1 { break };await Task.yield() }
    let data=try JSONDecoder().decode(WireCockpitData.self,from:Data(contentsOf:XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))))
    func response(_ data:WireCockpitData) throws -> EngineClientEvent {
      .response(requestID:.string(UUID().uuidString),.cockpit(.init(envelope:try .init(sessionId:delivery.sessionID,storeEpoch:delivery.floor.storeEpoch,consentGeneration:1,data:data),delivery:delivery)))
    }
    await coordinator.consume(try response(data));let current=try XCTUnwrap(page),ticket=current.queryTicket
    current.onIntent?(.scopeSelect("0123456789abcdef"));XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef")
    await client.complete();await coordinator.joinCurrentQueryForVerification();coordinator.refresh()
    for _ in 0..<100 { if await client.requests==2 { break };await Task.yield() }
    await coordinator.consume(try response(data))
    XCTAssertEqual(coordinator.selectedScope,"0123456789abcdef","A verified reference remains selected across refresh")
    await client.complete();await coordinator.joinCurrentQueryForVerification();coordinator.refresh()
    for _ in 0..<100 { if await client.requests==3 { break };await Task.yield() }
    let empty=try WireCockpitData(projection:.init(rowsVersion:1,rows:[],rowsSummary:data.projection.rowsSummary),subscriptions:[])
    await coordinator.consume(try response(empty))
    XCTAssertEqual(coordinator.selectedScope,"all");XCTAssertEqual(current.queryTicket,ticket)
    current.onIntent?(.scopeSelect("0123456789abcdef"));XCTAssertEqual(coordinator.selectedScope,"all")
    await coordinator.shutdown();await client.stop()
  }
}
