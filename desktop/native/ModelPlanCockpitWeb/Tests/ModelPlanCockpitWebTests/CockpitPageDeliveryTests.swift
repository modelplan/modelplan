// SPDX-License-Identifier: MIT
#if MODELPLAN_TEST_ONLY_SPI
import Foundation
import XCTest
@testable import ModelPlanCockpitWeb

/// W1 (D800): the page delivery on its own, with a fake page and host (no window, web view or sleep). The controller-level
/// behaviour stays pinned by CockpitClearHandoffTests and the delivery backlog and fairness tests.
@MainActor final class CockpitPageDeliveryTests: XCTestCase {
  private final class Rig {
    var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var reports: [CockpitWindowFailure] = []
    var late: [String] = []
    var resent: [CockpitPageDelivery.Backlog] = []
    var order: [String] = []
    var ending = false, refuse = 0
    var rejectCode: String?
  }
  private final class Flag { var done = false }
  private func makeDelivery(_ rig: Rig) throws -> CockpitPageDelivery {
    let bridge = CockpitBridgeState(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
    var host = CockpitPageDelivery.Host(
      web: { nil }, ending: { rig.ending }, answered: {},
      late: { rig.late.append($0) },
      report: { failure, _, _ in rig.reports.append(failure) },
      resendPlugins: { rig.order.append("plugins") },
      resend: { rig.order.append("resend"); rig.resent.append($0) })
    host.fake = { { raw, complete in rig.sent.append((raw, complete)) } }
    host.refuseSubmission = { guard rig.refuse > 0 else { return false }; rig.refuse -= 1; return true }
    host.rejectCode = { rig.rejectCode }
    return CockpitPageDelivery(bridge: bridge, host: host)
  }
  private func startClear(_ delivery: CockpitPageDelivery, _ rig: Rig, flag: Flag) async -> Task<Void, Never> {
    let task = Task { @MainActor in await delivery.clear("{\"type\":\"clear\"}"); flag.done = true }
    for _ in 0..<1_000 where rig.sent.isEmpty { await Task.yield() }
    return task
  }

  /// The page taking the clear call is not a clear: only finishClear (the receipt or the disposal) ends the wait, once.
  func testD800AcceptedClearCallDoesNotEndTheWaitAndTheWaiterEndsOnce() async throws {
    let rig = Rig(), flag = Flag(), delivery = try makeDelivery(rig)
    let task = await startClear(delivery, rig, flag: flag)
    XCTAssertEqual(rig.sent.count, 1)
    XCTAssertTrue(delivery.clearPending)
    rig.sent[0].1(.accepted)
    for _ in 0..<50 { await Task.yield() }
    XCTAssertFalse(flag.done, "the JS call returning is not the page's cleared receipt")
    XCTAssertTrue(delivery.clearPending)
    let waiter = delivery.finishClear()
    XCTAssertNotNil(waiter)
    XCTAssertNil(delivery.finishClear(), "the waiter is handed over once")
    XCTAssertFalse(delivery.clearPending)
    waiter?.resume()
    await task.value
    XCTAssertTrue(flag.done)
    XCTAssertEqual(rig.reports, [])
  }

  /// A clear the page refuses, or that cannot reach its bridge, is a privacy failure reported once (the window then
  /// disposes the old page).
  func testRefusedOrUnreachableClearIsReportedOnce() async throws {
    for result in [CockpitDeliveryResult.rejected, .missing, .failed] {
      let rig = Rig(), flag = Flag(), delivery = try makeDelivery(rig)
      rig.rejectCode = "clear.state"
      let task = await startClear(delivery, rig, flag: flag)
      rig.sent[0].1(result)
      XCTAssertEqual(rig.reports, [.clearRejected], "\(result)")
      rig.sent[0].1(result)
      XCTAssertEqual(rig.reports, [.clearRejected], "a duplicate completion reports nothing more")
      delivery.finishClear()?.resume()
      await task.value
    }
  }

  /// A full queue skips the update: the caller marks what to resend, the page is noted late, nothing ends the page.
  func testFullQueueDropsTheUpdateAndNotesTheBacklog() throws {
    let rig = Rig(), delivery = try makeDelivery(rig)
    rig.refuse = 1
    var dropped = 0
    delivery.send("{\"type\":\"display\"}", coalesce: "display", dropped: { dropped += 1; delivery.backlog.display = true })
    XCTAssertEqual(dropped, 1)
    XCTAssertEqual(rig.late, ["deliveryBacklog"])
    XCTAssertTrue(rig.sent.isEmpty)
    XCTAssertEqual(rig.reports, [])
    // The next accepted call resends what was skipped, plugins first, and clears the backlog.
    delivery.send("{\"type\":\"shell\"}")
    rig.sent[0].1(.accepted)
    XCTAssertEqual(rig.order, ["plugins", "resend"])
    XCTAssertEqual(rig.resent.count, 1)
    XCTAssertEqual(rig.resent.first?.display, true)
    XCTAssertFalse(delivery.backlog.display)
  }

  /// A late completion for a page that is going away, or a queued call behind it, does nothing.
  func testLateTaskIsDroppedOnceTheWindowEnds() throws {
    let rig = Rig(), delivery = try makeDelivery(rig)
    var accepted: [String] = []
    delivery.send("{\"type\":\"a\"}", onAccepted: { accepted.append("a") })
    delivery.send("{\"type\":\"b\"}", onAccepted: { accepted.append("b") })
    XCTAssertEqual(rig.sent.count, 1, "one call in flight at a time")
    rig.ending = true
    rig.sent[0].1(.accepted)
    XCTAssertEqual(accepted, [], "the late completion does not reach its caller")
    XCTAssertEqual(rig.sent.count, 1, "the queued call is not delivered")
    XCTAssertEqual(rig.reports, [])
  }

  /// A refused update the page survives is typed and kept; a refused load ends the page.
  func testRefusalsAreTypedAndOnlyALoadRefusalEndsThePage() throws {
    let rig = Rig(), delivery = try makeDelivery(rig)
    rig.rejectCode = "display.render"
    delivery.send("{\"type\":\"display\"}")
    rig.sent[0].1(.rejected)
    XCTAssertEqual(rig.reports, [])
    XCTAssertEqual(delivery.lastRejectCode, "display.render")
    XCTAssertEqual(delivery.lastRejectionKind, .view)
    delivery.send("{\"type\":\"load\"}", bootstrap: true)
    rig.sent[1].1(.failed)
    XCTAssertEqual(rig.reports, [.javascriptFailed])
  }
}
#endif
