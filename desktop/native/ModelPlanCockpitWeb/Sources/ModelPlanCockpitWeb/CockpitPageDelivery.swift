// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import WebKit

/// W1 (architecture step, D800): the page's outbound delivery, moved out of `CockpitWindowController` unchanged. It owns
/// the ordered queue (`CockpitOrderedDelivery`), the refusal bookkeeping, the backlog of skipped updates, and the pending
/// privacy clear with its 2-second deadline. The window keeps occlusion, show/hide, invalidation and teardown; it tells
/// this object when the page's current work is void (`invalidate`) and when a clear receipt arrives or the page goes
/// (`finishClear`).
///
/// Invariants kept from the controller (pinned by CockpitClearHandoffTests, CockpitOrderedDeliveryTests,
/// CockpitDeliveryBacklogTests, CockpitDeliveryFairnessTests):
/// - a call admitted for one page is dropped, never delivered or completed, once the web view, the engine context or the
///   view revision it was sent for has changed, or the window is ending;
/// - the page accepting a clear call is not a clear: only the page's `cleared` receipt (or the page's disposal) ends the
///   wait, and the waiter is resumed exactly once;
/// - a clear the page refuses, cannot reach, or does not answer within 2 seconds disposes the page (a privacy failure);
/// - each failure the delivery decides is reported through the one `report` channel; the window ends the page from there.
@MainActor final class CockpitPageDelivery {
  typealias Fake = (String, @escaping (CockpitDeliveryResult) -> Void) -> Void
  /// What the delivery reads from, and reports to, the window that hosts the page. Read at call time.
  struct Host {
    /// The page's web view now (nil before build and after teardown).
    var web: () -> WKWebView?
    /// The window is tearing down: nothing new is delivered and nothing late completes.
    var ending: () -> Bool
    /// Any call the page completed (accepted, refused, or answered without a bridge) proves it alive.
    var answered: () -> Void
    /// The queue refused an update: the page may not be answering (the probes decide).
    var late: (String) -> Void
    /// The one result channel: the page cannot go on (site and line name the deciding step in the failure log).
    var report: (CockpitWindowFailure, StaticString, UInt) -> Void
    /// The queue has room again: resend what refused plugin updates left stale (runs before `resend`).
    var resendPlugins: () -> Void
    /// The queue has room again: resend what refused updates left stale.
    var resend: (Backlog) -> Void
    /// Test SPI: a fake page that takes the calls (no window or web view).
    var fake: () -> Fake? = { nil }
    /// Test SPI: refuse the next submission as a full queue would; true consumes one refusal.
    var refuseSubmission: () -> Bool = { false }
    /// Test SPI: the page-side code of a refusal.
    var rejectCode: () -> String? = { nil }
  }
  /// G3-86: what a skipped update needs once the queue moves again. The page keeps showing its last state.
  struct Backlog { var display = false, visibility = false, appearance = false; var tick: CockpitDeadlineReason? }
  private struct OutboundMessage { let code: String, raw: String }

  private let bridge: CockpitBridgeState
  private let host: Host
  init(bridge: CockpitBridgeState, host: Host) { self.bridge = bridge; self.host = host }

  private lazy var ordered: CockpitOrderedDelivery<OutboundMessage> = CockpitOrderedDelivery<OutboundMessage>(
    answered: { [weak self] in self?.host.answered() }) { [weak self] message, complete in
    if let fake = self?.host.fake() { fake(message.raw, complete); return }
    guard let web = self?.host.web() else { complete(.missing); return }
    web.callAsyncJavaScript(message.code, arguments: ["raw": message.raw], in: nil, in: .page) { result in
      Task { @MainActor in
        switch result {
        case .success(let accepted):
          if accepted as? String == "accepted" { complete(.accepted) }
          else if accepted as? String == "missing" { complete(.missing) }
          else {
            // "rejected:<code>": the page's fixed code path for the refusal, never message content.
            let code = (accepted as? String).flatMap { $0.hasPrefix("rejected:") ? String($0.dropFirst(9)) : nil } ?? "unknown"
            self?.lastRejectCode = String(code.filter { $0.isLetter || $0.isNumber || $0 == "." }.prefix(40))
            complete(.rejected)
          }
        case .failure: complete(.failed)
        }
      }
    }
  }
  /// Page-side code path of the last rejected host message (bridge.ts `lastReject`).
  private(set) var lastRejectCode = "none"
  /// The kind of the last refusal the page survived (recovery step 2b); step 4 reads it for data retries.
  private(set) var lastRejectionKind: CockpitRecoveryPolicy.RejectionKind?
  /// Consecutive messages the ordered queue refused, reset by any accepted delivery (logged; never fatal).
  private var deliveryRefusals = 0
  /// What refused updates left stale; the window marks it when an update is dropped and clears it when the page's
  /// work is void.
  var backlog = Backlog()
  private var clearWaiter: CheckedContinuation<Void, Never>?
  private var clearDeadline: Task<Void, Never>?

  /// Calls admitted and not yet completed, the active one included.
  var outstanding: Int { ordered.outstanding }
  /// A clear is waiting for the page's receipt.
  var clearPending: Bool { clearWaiter != nil }
  /// Drops every queued call; the call in flight finishes first, and its completion changes nothing.
  func invalidate() {
    ordered.invalidate()
    if !host.ending() { hardwareLink?.queueDropped() }
  }

  private var hardwareLink: CockpitHardwareLink?
  /// P2-22: te-hardware v1 over this queue. Made on first use, so a page that draws its own machine has none.
  var hardware: CockpitHardwareLink {
    if let hardwareLink { return hardwareLink }
    let link = CockpitHardwareLink(bridge: bridge, delivery: self)
    hardwareLink = link
    return link
  }

  /// Sends the clear and waits until `finishClear` ends the wait (the page's receipt, or its disposal). The page
  /// accepting the call is not the clear: a clear that is refused, cannot reach the page, or gets no receipt within
  /// 2 seconds is reported, and the window disposes the page (which ends the wait).
  func clear(_ message: String) async {
    await withCheckedContinuation { continuation in
      clearWaiter = continuation
      clearDeadline = Task { @MainActor [weak self] in
        do { try await Task.sleep(for: .seconds(2)) } catch { return }
        self?.host.report(.clearDeadline, #function, #line)
      }
      send(message, clear: true)
    }
  }
  /// Ends the clear wait (receipt or disposal): cancels the deadline and hands the waiter over to be resumed once,
  /// after the caller's own work. Nil when no clear is waiting.
  func finishClear() -> CheckedContinuation<Void, Never>? {
    clearDeadline?.cancel()
    clearDeadline = nil
    let waiter = clearWaiter
    clearWaiter = nil
    return waiter
  }

  /// `onRejected` runs when the page refused a delivered message; returning true means the caller recovers
  /// (a retry). Otherwise `pageRejected` classifies the refusal: only a refused load or clear, or a page that unloaded
  /// itself, ends the page. `dropped` runs when the ordered queue refuses the message before delivery: the caller
  /// undoes its wait and marks what to resend. `receipt` is the diagnostics of a display: installed only when the queue
  /// admits it, and marked rejected, failed or dropped when it does not get through (#2273).
  func send(_ raw: String, clear: Bool = false, bootstrap: Bool = false, coalesce: String? = nil,
            receipt: DeliveryTrace.DisplayReceipt? = nil,
            isCurrent: (() -> Bool)? = nil, onAccepted: (() -> Void)? = nil,
            onRejected: (() -> Bool)? = nil, onFailed: (() -> Void)? = nil, dropped: (() -> Void)? = nil) {
    let web = host.web()
    let noWindowTest = web == nil && host.fake() != nil
    guard web != nil || noWindowTest else { receipt?.abandoned(.dropped); host.report(.pageAPIUnavailable, #function, #line); return }
    let context = bridge.context, revision = bridge.viewRevision
    // JSON is an argument, never interpolated into executable JavaScript.
    let body = clear
      ? "if(!window.modelPlanCockpit)return 'missing';return window.modelPlanCockpit.clear(raw)===true?'accepted':'rejected:'+String((typeof window.modelPlanCockpit.reject==='function'?window.modelPlanCockpit.reject():null)||'none')"
      : "if(!window.modelPlanCockpit)return 'missing';return window.modelPlanCockpit.receive(raw)===true?'accepted':'rejected:'+String((typeof window.modelPlanCockpit.reject==='function'?window.modelPlanCockpit.reject():null)||'none')"
    let code = (bootstrap ? "await import('modelplan-cockpit://bundle/src/main.js');" : "") + body
    let refused = host.refuseSubmission()
    var submitted = false
    if !refused { submitted = ordered.submit(OutboundMessage(code: code, raw: raw), coalesce: coalesce, isCurrent: { [weak self, weak web] in
      guard let self else { return false }
      // A late task is dropped once the web view it was sent to, the engine context or the view revision has changed.
      let targetMatches = noWindowTest ? (self.host.web() == nil && self.host.fake() != nil) : (web != nil && self.host.web() === web)
      return targetMatches && !self.host.ending() && self.bridge.context == context &&
        self.bridge.viewRevision == revision && (isCurrent?() ?? true)
    }, admitted: { receipt?.installed() }, lapsed: { result in
      if let result { receipt?.delivered(result) } else { receipt?.abandoned(.dropped) }
    }, completed: { [weak self] result in
      receipt?.delivered(result)
      guard let self else { return }
      defer { self.hardwareLink?.deliveryAdvanced() }
      switch result {
      case .accepted: self.deliveryRefusals = 0; onAccepted?(); self.resyncAfterBacklog()
      case .missing: self.host.report(clear ? .clearRejected : .pageAPIUnavailable, #function, #line) // macrevb-981-3: a clear that cannot reach the bridge is a privacy disposal
      case .rejected:
        if let code = self.host.rejectCode() { self.lastRejectCode = code }
        // macrevb-998-4: every refusal is typed, including the tick refusals that are retried below.
        self.lastRejectionKind = CockpitRecoveryPolicy.rejectionKind(code: self.lastRejectCode)
        CockpitFailureLog.record("page-reject code=\(self.lastRejectCode) kind=\(self.lastRejectionKind?.rawValue ?? "none")")
        if onRejected?() != true { self.pageRejected(clear: clear, bootstrap: bootstrap) }
      case .failed:
        // The load call failing means the page module never ran. Any other call that threw was still answered by a
        // live page (a dead process reports its termination separately), so the page keeps what it shows.
        if bootstrap { self.host.report(.javascriptFailed, #function, #line) }
        else if clear { self.host.report(.clearRejected, #function, #line) }
        else { CockpitFailureLog.record("page-call-failed type=\(Self.messageType(raw)) kept=true"); onFailed?() }
      }
    }) }
    guard !submitted else { return }
    receipt?.abandoned(.dropped)
    // G3-86 (14c C-01): a full queue used to end the cockpit as `localEncoding` after about a minute open. A refused
    // update is skipped and resent when the queue moves. Recovery contract: a queue that stays full is a page that is
    // not answering, which the probes decide; a count of refusals never ends the page.
    deliveryRefusals += 1
    CockpitFailureLog.record("delivery-skipped type=\(Self.messageType(raw)) outstanding=\(ordered.outstanding) "
      + "consecutive=\(deliveryRefusals)")
    dropped?()
    host.late("deliveryBacklog")
  }
  /// Recovery contract: a refusal proves the page answered. It ends the page only when the page cannot go on: a
  /// refused load, a refused privacy clear, or a page that unloaded itself while refusing (bridge.ts).
  private func pageRejected(clear: Bool, bootstrap: Bool) {
    switch CockpitRecoveryPolicy.rejection(code: lastRejectCode, clear: clear, bootstrap: bootstrap) {
    case .privacy: host.report(.clearRejected, #function, #line)
    case .pageGone: host.report(bootstrap ? .messageRejected : .pageAPIUnavailable, #function, #line)
    case .kept:
      lastRejectionKind = CockpitRecoveryPolicy.rejectionKind(code: lastRejectCode)
      CockpitFailureLog.record("page-reject-kept kind=\(lastRejectionKind?.rawValue ?? "none") code=\(lastRejectCode) displayPending=\(bridge.hasPendingDisplay)")
    }
  }
  /// Resends what a refused update left stale, once the queue has room again.
  private func resyncAfterBacklog() {
    guard !host.ending(), ordered.outstanding < 8 else { return }
    host.resendPlugins()
    let pending = backlog
    guard pending.display || pending.visibility || pending.appearance || pending.tick != nil else { return }
    backlog = Backlog()
    CockpitFailureLog.record("delivery-resync display=\(pending.display) visibility=\(pending.visibility) "
      + "appearance=\(pending.appearance) tick=\(pending.tick?.rawValue ?? "none")")
    host.resend(pending)
  }
  static func messageType(_ raw: String) -> String {
    guard let object = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
      let type = object["type"] as? String, type.utf8.count <= 32, type.allSatisfy({ $0.isLetter }) else { return "unknown" }
    return type
  }
}
