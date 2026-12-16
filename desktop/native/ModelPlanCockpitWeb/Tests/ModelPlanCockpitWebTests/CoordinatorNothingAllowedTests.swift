// SPDX-License-Identifier: MIT
import ModelPlanEngineClient
import ModelPlanWire
import XCTest

@testable import ModelPlanCockpitWeb

/// The cockpit query's failure as the process client throws it, for the request that is held now.
extension HeldClient {
  func fail(code: Int, _ delivery: EngineDeliveryContext) throws {
    let context = try WireErrorContext(
      sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation)
    waiter?.resume(throwing: EngineClientError.rpc(code: code, context: context))
    waiter = nil
  }
  var holdsQuery: Bool { waiter != nil }
}

/// A Deck page that records what it holds, how often it was cleared and each busy state it was told.
@MainActor private final class EmptyDeckProbe: CockpitPageSurface {
  let state: CockpitBridgeState
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?, onRenderVerified: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { state.queryTicket }
  private(set) var privateVisible = false, displays = 0, clears = 0, overlappedClears = 0, discarded = false
  private(set) var busy: [Bool] = []
  var holdsClear = false
  private(set) var heldClear: CheckedContinuation<Void, Never>?
  private var clearing = false, sequence = 0
  init(_ context: CockpitEngineContext) { state = CockpitBridgeState(context: context) }
  private func ack(_ raw: String, _ type: String) {
    var value = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
    for key in ["shell", "appearance", "redBelow", "yellowBelow", "showUsedPercent", "showAllModels"] { value[key] = nil }
    if type == "ready" { value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"] }
    value["type"] = type
    sequence += 1
    value["sequence"] = String(sequence)
    _ = try! state.accept(String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self),
                          source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  func open() {
    guard !state.ready else { return }
    ack(try! state.load(.init(theme: .night, locale: .en, profile: .full),
                        shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)), "ready")
    onReady?()
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    guard ticket == queryTicket else { return }
    displays += 1; privateVisible = true
    onRenderVerified?()
  }
  func clearPrivateViews(adopting: CockpitEngineContext?) async {
    privateVisible = false; clears += 1
    // The real window disposes a page that is asked to clear while a clear is still waiting for its receipt.
    if clearing { overlappedClears += 1 }
    clearing = true
    let raw = try! state.clear(adopting: adopting)
    if holdsClear { await withCheckedContinuation { heldClear = $0 } }
    ack(raw, "cleared")
    clearing = false
  }
  func releaseClear() { holdsClear = false; heldClear?.resume(); heldClear = nil }
  func setEngineBusy(_ value: Bool) { if (busy.last ?? false) != value { busy.append(value) } }
  func discard() { privateVisible = false; discarded = true; state.dispose(); onClosed?() }
}

/// Readers off, or no tool allowed yet, is a normal state: Go answers `cockpit/query` with `consent_rejected`, the Deck
/// stays open and empty, nothing is announced, and the first allowed generation fills the same page.
final class CoordinatorNothingAllowedTests: XCTestCase {
  @MainActor private final class Rig {
    var pages: [EmptyDeckProbe] = [], unavailable: [CockpitUnavailableReason] = [], nothingAllowed = 0, retries: [UInt64] = []
    let client = HeldClient()
    private(set) var coordinator: EngineCockpitCoordinator!
    init() {
      coordinator = EngineCockpitCoordinator { [unowned self] in let page = EmptyDeckProbe($0); self.pages.append(page); return page }
      coordinator.bind(client: client)
      coordinator.schedule = { [unowned self] delay, _ in self.retries.append(delay); return {} }
      coordinator.onUnavailable = { [unowned self] in self.unavailable.append($0) }
      coordinator.onNothingAllowed = { [unowned self] in self.nothingAllowed += 1 }
    }
    func requests(_ count: Int, file: StaticString = #filePath, line: UInt = #line) async {
      for _ in 0..<400 {
        if await client.requests >= count, await client.holdsQuery { return }
        try? await Task.sleep(for: .milliseconds(5))
      }
      let seen = await client.requests
      XCTFail("expected cockpit query \(count), saw \(seen)", file: file, line: line)
    }
    func refuse(_ delivery: EngineDeliveryContext, code: Int = WireErrorCode.consentRejected) async throws {
      try await client.fail(code: code, delivery)
      await coordinator.joinCurrentQueryForVerification()
    }
    func answer(_ event: EngineClientEvent) async {
      await coordinator.consume(event)
      await client.complete()
      await coordinator.joinCurrentQueryForVerification()
    }
    func finish() async { await coordinator.shutdown(); await client.stop() }
  }
  private func delivery(_ generation: UInt64, session: String = "s-" + UUID().uuidString.lowercased()) -> EngineDeliveryContext {
    EngineDeliveryContext(sessionID: session, floor: .init(storeEpoch: "synthetic", generation: generation), revision: generation)
  }
  private func reply(_ delivery: EngineDeliveryContext) throws -> EngineClientEvent {
    let data = try JSONDecoder().decode(WireCockpitData.self, from: Data(contentsOf: XCTUnwrap(
      Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures"))))
    return .response(requestID: .string("synthetic-reply"), .cockpit(.init(envelope: try WireEnvelope(
      sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: data),
      delivery: delivery)))
  }

  @MainActor func testReadersOffKeepsTheEmptyPageOpenAndTheFirstGrantFillsIt() async throws {
    let rig = Rig(), off = delivery(1)
    await rig.coordinator.consume(.context(off))
    rig.coordinator.open()
    let page = try XCTUnwrap(rig.pages.first)
    await rig.requests(1)
    try await rig.refuse(off)
    XCTAssertEqual(rig.unavailable, [], "no tool allowed is not an unavailable cockpit")
    XCTAssertEqual(rig.nothingAllowed, 1)
    XCTAssertEqual(rig.retries, [], "a decided answer is not asked again on a timer")
    XCTAssertTrue(rig.coordinator.presented); XCTAssertFalse(page.discarded)
    XCTAssertEqual(page.clears, 0, "an empty page has nothing to clear")
    XCTAssertEqual(page.displays, 0, "no reading is drawn while no tool is allowed")

    let on = delivery(2, session: off.sessionID)
    await rig.coordinator.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: off, nextFloor: on.floor)))
    await rig.coordinator.consume(.context(on))
    await rig.requests(2)
    await rig.answer(try reply(on))
    XCTAssertEqual(rig.pages.count, 1, "the same window fills; nobody reopens it")
    XCTAssertTrue(page.privateVisible); XCTAssertEqual(page.displays, 1)
    XCTAssertEqual(rig.unavailable, [])
    await rig.finish()
  }

  /// A click before the engine is ready, and the refusal as the very first answer.
  @MainActor func testAColdStartWhoseFirstAnswerIsTheRefusalStaysOpen() async throws {
    let rig = Rig(), off = delivery(1)
    rig.coordinator.open()
    XCTAssertEqual(rig.unavailable, [.noDelivery])
    await rig.coordinator.consume(.context(off))
    await rig.requests(1)
    try await rig.refuse(off)
    XCTAssertEqual(rig.unavailable, [.noDelivery], "nothing beyond the engine start itself")
    XCTAssertEqual(rig.nothingAllowed, 1, "the console hears that the wait is over")
    XCTAssertTrue(rig.coordinator.presented); XCTAssertFalse(try XCTUnwrap(rig.pages.first).discarded)
    await rig.finish()
  }

  @MainActor func testReadersSwitchedOffWhileOpenDropsTheNumbersAndALateOldReplyCannotBringThemBack() async throws {
    let rig = Rig(), on = delivery(3)
    await rig.coordinator.consume(.context(on))
    rig.coordinator.open()
    let page = try XCTUnwrap(rig.pages.first)
    await rig.requests(1)
    await rig.answer(try reply(on))
    XCTAssertTrue(page.privateVisible)
    rig.coordinator.refresh()
    await rig.requests(2) // still out when the readers go off

    let off = delivery(4, session: on.sessionID), late = try reply(on)
    await rig.coordinator.consume(.clearPrivateViews(.init(revision: 4, reason: .generationAdvanced, previous: on, nextFloor: off.floor)))
    XCTAssertFalse(page.privateVisible, "the numbers go with the generation")
    await rig.coordinator.consume(late)
    await rig.client.complete()
    await rig.coordinator.consume(.context(off))
    await rig.requests(3)
    await rig.coordinator.consume(late) // while the query of the new generation is out
    XCTAssertFalse(page.privateVisible)
    try await rig.refuse(off)
    await rig.coordinator.consume(late) // and after its refusal
    XCTAssertFalse(page.privateVisible, "a reply of generation 3 is never drawn at generation 4")
    XCTAssertEqual(page.displays, 1)
    rig.coordinator.requestClose(); rig.coordinator.open()
    XCTAssertFalse(try XCTUnwrap(rig.pages.last).privateVisible, "nor kept for the next open")
    XCTAssertEqual(rig.unavailable, [])
    await rig.finish()
  }

  /// The allowed set can also become empty at one generation (a tool is no longer readable): no clear event comes then.
  @MainActor func testARefusalAtTheSameGenerationClearsWhatThePageShows() async throws {
    let rig = Rig(), on = delivery(3)
    await rig.coordinator.consume(.context(on))
    rig.coordinator.open()
    let page = try XCTUnwrap(rig.pages.first)
    await rig.requests(1)
    await rig.answer(try reply(on))
    XCTAssertTrue(page.privateVisible)
    rig.coordinator.refresh() // what a row change does
    await rig.requests(2)
    try await rig.refuse(on)
    XCTAssertFalse(page.privateVisible, "no number outlives the refusal")
    XCTAssertEqual(page.clears, 1); XCTAssertFalse(page.discarded)
    XCTAssertNil(rig.coordinator.cachedReplyBytes)
    XCTAssertFalse(rig.coordinator.presentedPageRendered)
    XCTAssertEqual(rig.unavailable, []); XCTAssertEqual(rig.retries, [])
    rig.coordinator.refresh() // a row change: readable again, same generation
    await rig.requests(3)
    await rig.answer(try reply(on))
    XCTAssertTrue(page.privateVisible, "and the same page fills again")
    await rig.finish()
  }

  /// A consent change that arrives while the refusal's own clear waits for its receipt must not overlap it.
  @MainActor func testAConsentClearWaitsForTheRefusalsClear() async throws {
    let rig = Rig(), on = delivery(3)
    await rig.coordinator.consume(.context(on))
    rig.coordinator.open()
    let page = try XCTUnwrap(rig.pages.first)
    await rig.requests(1)
    await rig.answer(try reply(on))
    rig.coordinator.refresh()
    await rig.requests(2)
    page.holdsClear = true
    try await rig.client.fail(code: WireErrorCode.consentRejected, on)
    for _ in 0..<400 where page.heldClear == nil { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertFalse(page.privateVisible, "hidden before the receipt")
    let next = delivery(4, session: on.sessionID), coordinator = rig.coordinator!
    let clear = Task { @MainActor in
      await coordinator.consume(.clearPrivateViews(.init(revision: 4, reason: .generationAdvanced, previous: on, nextFloor: next.floor)))
      await coordinator.consume(.context(next))
    }
    for _ in 0..<50 { await Task.yield() }
    page.releaseClear()
    await clear.value
    XCTAssertEqual(page.overlappedClears, 0); XCTAssertFalse(page.discarded)
    await rig.requests(3)
    await rig.answer(try reply(next))
    XCTAssertTrue(page.privateVisible)
    await rig.finish()
  }

  @MainActor func testAnEngineRestartWithReadersOffEndsItsWaitingState() async throws {
    let rig = Rig(), first = delivery(1)
    await rig.coordinator.consume(.context(first))
    rig.coordinator.open()
    let page = try XCTUnwrap(rig.pages.first)
    await rig.requests(1)
    try await rig.refuse(first)
    await rig.coordinator.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: first, nextFloor: nil)))
    XCTAssertEqual(page.busy, [true])
    let second = delivery(1)
    await rig.coordinator.consume(.context(second))
    await rig.requests(2)
    try await rig.refuse(second)
    XCTAssertEqual(page.busy, [true, false], "the new session answered, so the page stops waiting")
    XCTAssertFalse(rig.coordinator.engineRestarting)
    XCTAssertEqual(rig.unavailable, [])
    await rig.finish()
  }

  /// The one code is an answer; every other refusal keeps its failure path.
  @MainActor func testEveryOtherRefusalStillReachesTheConsole() async throws {
    for code in [-32099, -32023, -32020, -32050] {
      let rig = Rig(), context = delivery(1)
      await rig.coordinator.consume(.context(context))
      rig.coordinator.open()
      await rig.requests(1)
      try await rig.refuse(context, code: code)
      XCTAssertEqual(rig.unavailable.map(\.path), ["query.rpc.\(code)"], "only consent_rejected is the empty state")
      XCTAssertEqual(rig.nothingAllowed, 0)
      await rig.finish()
    }
  }
}
