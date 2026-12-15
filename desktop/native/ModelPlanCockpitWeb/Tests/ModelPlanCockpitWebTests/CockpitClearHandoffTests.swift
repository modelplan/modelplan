// SPDX-License-Identifier: MIT
#if MODELPLAN_TEST_ONLY_SPI
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanCockpitWeb

/// W0 (architecture step, D800): regression tests for the window controller's clear handoff, written before the delivery
/// code moves out of the controller (W1). They span "clear interrupted, page change, late receipt" on the real controller
/// and bridge with fake delivery: no window, web view or sleep. They pin behaviour that main has today; the restart-busy
/// behaviour of #1785 (engineRestarting, clearedAwaitingFloor) is not here and is replayed on top of it once it lands.
///
/// Invariants: (1) a page is withdrawn and takes no data from the moment a clear starts, until a receipt of that clear;
/// (2) a clear waits behind the call in flight, and that call's stale completion changes nothing; (3) a clear interrupted
/// by a second clear disposes the page and releases the first waiter exactly once; (4) a receipt of a clear that is no
/// longer pending (an earlier clear, a disposed page, a replaced page) is refused and ends nobody's wait.
@MainActor final class CockpitClearHandoffTests: XCTestCase {
  private let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")
  private final class Rig {
    var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var failures: [CockpitWindowFailure] = []
    var sequence = 1
    func next() -> Int { sequence += 1; return sequence }
    var completed = 0
    /// Completes every call handed over so far, and the ones those completions hand over.
    func drain() { while completed < sent.count { completed += 1; sent[completed - 1].1(.accepted) } }
  }
  private final class Flag { var done = false }

  private func reply(_ raw: String, type: String, sequence: Int) throws -> String {
    var value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    for key in ["data", "appearance", "shell", "theme", "locale", "reduceMotion", "reduceTransparency", "showProjectNames", "redBelow", "yellowBelow", "showUsedPercent", "showAllModels", "ackedCautions", "pinnedModels", "nowUnixMs", "reason"] { value[key] = nil }
    value["type"] = type; value["sequence"] = String(sequence)
    if type == "ready" { value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"] }
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  private func fixture() throws -> WireCockpitData {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures"))
    return try JSONDecoder().decode(WireCockpitData.self, from: Data(contentsOf: url))
  }
  private func type(_ raw: String) -> String? {
    (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])?["type"] as? String
  }
  /// A ready, confirmed-visible page whose outbound calls land in `rig.sent` and complete when the test says so.
  private func page(_ rig: Rig) throws -> CockpitWindowController {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-clear-handoff-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("synthetic".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let page = CockpitWindowController(bundle: bundle, context: context, appearance: .init(theme: .night, locale: .en, profile: .full))
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { _, _ in {} }
    page.verificationNoWindowDelivery = { raw, complete in rig.sent.append((raw, complete)) }
    page.onFailure = { rig.failures.append($0) }
    let shell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
    page.verificationNoWindowShell = shell
    let load = try page.bridge.load(.init(theme: .night, locale: .en, profile: .full), shell: shell)
    _ = try page.bridge.accept(reply(load, type: "ready", sequence: 1), source: source)
    try page.verificationConfirmVisible()
    return page
  }
  /// A message the page posts on the context of the host message `raw` (only the envelope keys are kept; a page action
  /// carries its own request id).
  private func pageMessage(_ raw: String, type: String, sequence: Int, extra: [String: Any] = [:]) throws -> String {
    let host = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    var value = host.filter { ["version", "pageId", "sessionId", "storeEpoch", "generation", "viewRevision"].contains($0.key) }
    value["requestId"] = UUID().uuidString; value["type"] = type; value["sequence"] = String(sequence)
    for (key, item) in extra { value[key] = item }
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  /// A page the host has shown (key, visible) with every call so far completed.
  private func shownPage(_ rig: Rig) throws -> CockpitWindowController {
    let page = try page(rig)
    page.verificationSetHostVisibility(.init(visible: true, occluded: false, key: true))
    rig.drain()
    return page
  }
  private func visibilityKeys(_ rig: Rig, from index: Int) -> [Bool] {
    rig.sent.dropFirst(index).compactMap { entry -> Bool? in
      guard let value = try? JSONSerialization.jsonObject(with: Data(entry.0.utf8)) as? [String: Any],
        value["type"] as? String == "visibility" else { return nil }
      return value["key"] as? Bool
    }
  }
  /// Starts a clear and waits until the bridge has withdrawn the page (the clear is under way).
  private func startClear(_ page: CockpitWindowController, adopting context: CockpitEngineContext? = nil, flag: Flag = Flag()) async -> Task<Void, Never> {
    let task = Task { @MainActor in await page.clearPrivateViews(adopting: context); flag.done = true }
    for _ in 0..<1_000 where page.queryTicket != nil { await Task.yield() }
    return task
  }
  private func waitForClear(_ rig: Rig, from index: Int = 0) async throws -> (String, (CockpitDeliveryResult) -> Void) {
    for _ in 0..<1_000 where !rig.sent.dropFirst(index).contains(where: { type($0.0) == "clear" }) { await Task.yield() }
    return try XCTUnwrap(rig.sent.dropFirst(index).first(where: { type($0.0) == "clear" }), "the clear reaches the page")
  }

  /// Invariant 1: from the moment a clear starts, the page takes no data and no display is sent for the old ticket, even
  /// before the page has answered; an unknown floor keeps it blocked after the receipt.
  func testAPageUnderClearTakesNoDataBeforeOrAfterTheReceipt() async throws {
    let rig = Rig(); let page = try page(rig)
    defer { page.discard() }
    let old = try XCTUnwrap(page.queryTicket)
    let clearing = await startClear(page)
    XCTAssertNil(page.queryTicket, "withdrawn the moment the clear starts")
    let clear = try await waitForClear(rig)
    let before = rig.sent.count
    page.display(try fixture(), ticket: old)
    XCTAssertEqual(rig.sent.count, before, "no display is sent for the old view while the clear is unanswered")
    clear.1(.accepted)
    page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    await clearing.value
    XCTAssertNil(page.queryTicket, "an unknown floor stays blocked after the receipt")
    XCTAssertTrue(page.bridge.blocked)
    XCTAssertEqual(rig.failures, [])
  }

  /// Invariant 2: the ordered queue lets the call in flight finish first. A display handed to the page before the clear
  /// completes late (stale by then): the clear is delivered only after it, and the stale completion changes nothing.
  func testAClearWaitsBehindTheDisplayInFlightAndItsStaleCompletionChangesNothing() async throws {
    let rig = Rig(); let page = try page(rig)
    defer { page.discard() }
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertEqual(rig.sent.count, 1); XCTAssertEqual(type(rig.sent[0].0), "display")
    let clearing = await startClear(page)
    for _ in 0..<200 { await Task.yield() }
    XCTAssertEqual(rig.sent.count, 1, "the clear is not delivered while the display call is in flight")
    XCTAssertNil(page.queryTicket)
    rig.sent[0].1(.accepted)
    let clear = try await waitForClear(rig, from: 1)
    XCTAssertEqual(rig.sent.count, 2, "the clear follows the display, with nothing else in between")
    clear.1(.accepted)
    page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    await clearing.value
    XCTAssertNil(page.queryTicket)
    XCTAssertEqual(rig.sent.count, 2, "the stale display completion resent nothing")
    XCTAssertEqual(rig.failures, [])
  }

  /// Invariant 3 (clear interrupted): a second clear arrives while the first still waits for its receipt. The page is
  /// disposed (a privacy barrier, not a failure), both waiters return, and the receipt and delivery completion that
  /// arrive afterwards are ignored: nothing more is sent and the page stays disposed.
  func testASecondClearDuringAnOpenClearDisposesThePageAndLateReceiptsAreIgnored() async throws {
    let rig = Rig(); let page = try page(rig)
    defer { page.discard() }
    let first = Flag(), second = Flag()
    let firstClearing = await startClear(page, flag: first)
    let clear = try await waitForClear(rig)
    XCTAssertFalse(first.done, "the first clear waits for its receipt")
    let secondClearing = Task { @MainActor in await page.clearPrivateViews(adopting: nil); second.done = true }
    await firstClearing.value; await secondClearing.value
    XCTAssertTrue(first.done); XCTAssertTrue(second.done)
    XCTAssertTrue(page.bridge.disposed, "an interrupted clear disposes the page")
    XCTAssertNil(page.queryTicket)
    let before = rig.sent.count
    clear.1(.accepted)
    page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    XCTAssertEqual(rig.sent.count, before, "a receipt after disposal sends nothing")
    XCTAssertTrue(page.bridge.disposed)
    XCTAssertNil(page.queryTicket)
    XCTAssertEqual(rig.failures, [], "a privacy disposal is not a page failure")
  }

  /// Invariant 4 (page change): the clear is still open when the page is replaced. The old page's late receipt reaches
  /// the replacement, which has no such clear pending: it is refused and the replacement keeps its view and sends nothing.
  func testTheClearReceiptOfAReplacedPageIsRefusedByItsReplacement() async throws {
    let oldRig = Rig(), newRig = Rig()
    let old = try page(oldRig)
    let flag = Flag()
    let clearing = await startClear(old, flag: flag)
    let clear = try await waitForClear(oldRig)
    old.discard()
    await clearing.value
    XCTAssertTrue(flag.done, "replacing the page releases the clear's waiter")
    let replacement = try page(newRig)
    defer { replacement.discard() }
    let ticket = try XCTUnwrap(replacement.queryTicket)
    clear.1(.accepted)
    replacement.verificationReceive(try reply(clear.0, type: "cleared", sequence: newRig.next()), source: source)
    old.verificationReceive(try reply(clear.0, type: "cleared", sequence: oldRig.next()), source: source)
    XCTAssertEqual(replacement.queryTicket, ticket, "a foreign clear receipt does not withdraw the replacement")
    XCTAssertEqual(newRig.sent.count, 0, "the replacement sends nothing for it")
    XCTAssertEqual(newRig.failures, [])
    XCTAssertEqual(oldRig.failures, [])
  }

  /// Invariant 4 (late receipt of an earlier clear): a later clear is open when the receipt of the earlier one is
  /// replayed. It is refused, does not release the later waiter and does not unblock the page; only the later clear's own
  /// receipt does, and an unknown floor still takes no data.
  func testAReplayedReceiptOfAnEarlierClearDoesNotEndALaterClearsWait() async throws {
    let rig = Rig(); let page = try page(rig)
    defer { page.discard() }
    let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 2)
    let firstClearing = await startClear(page, adopting: next)
    let first = try await waitForClear(rig)
    first.1(.accepted)
    page.verificationReceive(try reply(first.0, type: "cleared", sequence: rig.next()), source: source)
    await firstClearing.value
    XCTAssertNotNil(page.queryTicket, "a known floor is adopted at its receipt")
    let flag = Flag(), mark = rig.sent.count
    let laterClearing = await startClear(page, flag: flag)
    let later = try await waitForClear(rig, from: mark)
    XCTAssertNotEqual(later.0, first.0)
    page.verificationReceive(try reply(first.0, type: "cleared", sequence: rig.next()), source: source)
    for _ in 0..<200 { await Task.yield() }
    XCTAssertFalse(flag.done, "the replayed receipt does not end the later clear's wait")
    XCTAssertNil(page.queryTicket, "nor does it unblock the page")
    later.1(.accepted)
    page.verificationReceive(try reply(later.0, type: "cleared", sequence: rig.next()), source: source)
    await laterClearing.value
    XCTAssertTrue(flag.done)
    XCTAssertNil(page.queryTicket, "an unknown floor still takes no data after its own receipt")
    XCTAssertEqual(rig.failures, [])
  }

  /// F05, invariant 5: a user's close closes within one cycle in any engine state. Close pressed while a clear is still
  /// pending: the page posted it on the context it had before it saw the clear. A close carries nothing and reveals
  /// nothing, so it is taken although the page is blocked and its view revision is behind; closing releases the waiter.
  func testACloseSentWhileAClearIsPendingStillClosesThePage() async throws {
    let rig = Rig(); let page = try shownPage(rig)
    defer { page.discard() }
    let preClear = try XCTUnwrap(rig.sent.last).0
    var closed = 0; page.verificationDidDiscard = { closed += 1 }
    let flag = Flag(), mark = rig.sent.count
    let clearing = await startClear(page, flag: flag)
    let clear = try await waitForClear(rig, from: mark)
    XCTAssertTrue(page.bridge.blocked)
    page.verificationReceive(try pageMessage(preClear, type: "action", sequence: rig.next(), extra: ["action": "close"]), source: source)
    XCTAssertEqual(closed, 1, "the close is taken while the clear is pending")
    if closed == 0 {
      // A refused close leaves the clear waiting (no timers run here): end it, so the test fails instead of hanging.
      clear.1(.accepted)
      page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    }
    await clearing.value
    XCTAssertTrue(flag.done, "closing releases the clear's waiter")
    XCTAssertEqual(rig.failures, [])
  }

  /// F05, invariant 5 (engine restart): the page was cleared to an unknown floor while the engine restarts and shows its
  /// waiting state. Its Close key closes the window; any other action stays refused, so the data barrier is unchanged.
  func testCloseOnTheRestartWaitingStateClosesWhileOtherActionsStayRefused() async throws {
    let rig = Rig(); let page = try shownPage(rig)
    defer { page.discard() }
    var closed = 0, intents: [CockpitIntent] = []
    page.verificationDidDiscard = { closed += 1 }
    page.onIntent = { intents.append($0) }
    page.setEngineBusy(true); rig.drain()
    let mark = rig.sent.count
    let clearing = await startClear(page)
    let clear = try await waitForClear(rig, from: mark)
    rig.drain()
    page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    await clearing.value
    XCTAssertTrue(page.bridge.clearedAwaitingFloor)
    XCTAssertNil(page.queryTicket)
    page.verificationReceive(try pageMessage(clear.0, type: "action", sequence: rig.next(), extra: ["action": "openSettings"]), source: source)
    XCTAssertTrue(intents.isEmpty, "a non-close action stays refused while the page is blocked")
    XCTAssertEqual(closed, 0)
    page.verificationReceive(try pageMessage(clear.0, type: "action", sequence: rig.next(), extra: ["action": "close"]), source: source)
    XCTAssertEqual(closed, 1, "the waiting state's Close key closes the window")
    XCTAssertFalse(rig.sent.contains { type($0.0) == "display" }, "no data reached the cleared page")
    XCTAssertEqual(rig.failures, [])
  }

  /// F05, invariant 5 (focus during the restart): the window lost key while the page was being cleared and gets it back
  /// on the waiting state. The page hears the key change (a visibility message carries no data), so its keys are live
  /// again instead of inert until the engine returns.
  func testTheRestartWaitingStateIsToldWhenItsWindowBecomesKeyAgain() async throws {
    let rig = Rig(); let page = try shownPage(rig)
    defer { page.discard() }
    page.setEngineBusy(true); rig.drain()
    let mark = rig.sent.count
    let clearing = await startClear(page)
    let clear = try await waitForClear(rig, from: mark)
    page.verificationSetHostVisibility(.init(visible: true, occluded: false, key: false))
    rig.drain()
    page.verificationReceive(try reply(clear.0, type: "cleared", sequence: rig.next()), source: source)
    await clearing.value
    rig.drain()
    XCTAssertTrue(page.bridge.clearedAwaitingFloor)
    let afterReceipt = rig.sent.count
    page.verificationSetHostVisibility(.init(visible: true, occluded: false, key: true))
    rig.drain()
    XCTAssertEqual(visibilityKeys(rig, from: afterReceipt), [true], "the waiting page is told it is key again")
    XCTAssertNil(page.queryTicket, "and still takes no data")
    XCTAssertFalse(rig.sent.dropFirst(mark).contains { type($0.0) == "display" })
    XCTAssertEqual(rig.failures, [])
  }
}
#endif
