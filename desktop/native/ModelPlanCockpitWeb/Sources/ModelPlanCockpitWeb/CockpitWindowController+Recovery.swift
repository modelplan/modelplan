// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  // MARK: Recovery contract: page responsiveness (CockpitPageHealth)
  /// The correlated probe (#990): reads this page's bridge state in the page's own world; a replaced page answers
  /// "mismatch" and a page whose JavaScript thread is stuck never answers.
  var probeScript: String { bridge.probeScript }
  private func monotonicNow() -> UInt64 {
    #if MODELPLAN_TEST_ONLY_SPI
    if let clock = verificationMonotonicClock { return clock() }
    #endif
    return CockpitMonotonicClock.nowMs()
  }
  /// Probe and bootstrap timers. A no-window test that injects no health arm runs without them.
  func armHealth(_ delay: UInt64, _ fire: @escaping @MainActor () -> Void) -> () -> Void {
    #if MODELPLAN_TEST_ONLY_SPI
    if let arm = verificationHealthArm { return arm(delay, fire) }
    if verificationNoWindowDelivery != nil { return {} }
    #endif
    return Self.armTimer(delay, fire)
  }
  /// Something waited past its receipt window: the reading is delayed (the last rendered data stays) and the page is
  /// probed until it answers or proves unresponsive. Every late path comes here (macrev2-981-6).
  func pageLate(_ cause: String) {
    guard !ending else { return }
    setReadingDelayed(true, cause: cause)
    let now = monotonicNow()
    if health.expect(at: now) {
      CockpitFailureLog.record("page-late cause=\(cause) ready=\(bridge.ready) displayPending=\(bridge.hasPendingDisplay) "
        + "outstanding=\(delivery.outstanding) reject=\(delivery.lastRejectCode)")
    }
    startProbing()
  }
  /// Any answer from this page: a receipt, a completed call or a probe reply.
  func pageAnswered() {
    guard !ending else { return }
    if health.isWaiting {
      CockpitFailureLog.record("page-answered waitedMs=\(health.waited(at: monotonicNow())) unanswered=\(health.unansweredProbes)")
    }
    health.answered(); stopProbing()
    // macrevb-998-2: an answer proves the page alive, but a shown page that is still not ready stays watched; nothing
    // else would notice if it stopped answering before its ready receipt (no query ticket, no receipt watchdogs).
    if shown, !bridge.ready, !health.paused, bootstrapCheck == nil { armBootstrapCheck() }
  }
  private func startProbing() {
    guard !ending, probeTimer == nil, health.isWaiting else { return }
    sendProbe()
  }
  private func sendProbe() {
    probeSerial &+= 1
    let token = probeSerial
    // The timeout is armed first: a probe that answers at once cancels it through `pageAnswered`.
    probeTimer = armHealth(CockpitPageHealth.probeTimeoutMs) { [weak self] in
      guard let self, !self.ending, self.probeSerial == token else { return }
      self.probeTimer = nil
      let now = self.monotonicNow()
      self.health.probeUnanswered()
      if self.health.verdict(at: now) == .unresponsive {
        CockpitFailureLog.record("page-unresponsive waitedMs=\(self.health.waited(at: now)) unanswered=\(self.health.unansweredProbes)")
        self.fail(.unresponsive)
        return
      }
      if self.health.isWaiting { self.sendProbe() }
    }
    probePage { [weak self] reply in
      guard let self, !self.ending, self.probeSerial == token else { return }
      switch CockpitRecoveryPolicy.probeOutcome(reply, pageReady: self.bridge.ready) {
      case .answered: self.pageAnswered()
      case .pageGone: self.fail(.pageAPIUnavailable)
      case .unanswered: break // counted when its timeout passes
      }
    }
  }
  func stopProbing() { probeSerial &+= 1; probeTimer?(); probeTimer = nil }
  func pauseHealth() { health.pause(); stopProbing(); bootstrapCheck?(); bootstrapCheck = nil }
  private func probePage(_ reply: @escaping @MainActor (String?) -> Void) {
    #if MODELPLAN_TEST_ONLY_SPI
    if let probe = verificationProbe { probe(reply); return }
    #endif
    guard let web else { return }
    web.callAsyncJavaScript(probeScript, arguments: [:], in: nil, in: .page) { result in
      Task { @MainActor in
        if case .success(let value) = result { reply(value as? String) } else { reply(nil) }
      }
    }
  }
  /// A shown page that has not reported ready after the receipt window is probed like any late page.
  func armBootstrapCheck() {
    bootstrapCheck?()
    bootstrapCheck = armHealth(CockpitPageHealth.delayedAfterMs) { [weak self] in
      guard let self, !self.ending else { return }
      self.bootstrapCheck = nil
      if !self.bridge.ready { self.pageLate("bootstrap") }
    }
  }
  func setReadingDelayed(_ value: Bool, cause: String) {
    guard readingDelayed != value else { return }
    readingDelayed = value
    CockpitFailureLog.record("reading-delayed=\(value) cause=\(cause)")
    onReadingDelayed?(value)
  }
  /// The kind of the last refusal the page survived (recovery step 2b); step 4 reads it for data retries.
  public var lastRejectionKind: CockpitRecoveryPolicy.RejectionKind? { delivery.lastRejectionKind }
  /// A tick the page refuses only because its own visibility has not caught up (document still hidden, no
  /// display yet) carries no state: the page learns the real state from the visibility message and its own
  /// events. Retry it shortly. Any other refusal leaves the page as it was (recovery contract): the next display,
  /// visibility or show tick brings it up to date.
  private func retryRejectedTick(_ reason: CockpitDeadlineReason) -> Bool {
    guard delivery.lastRejectCode.hasPrefix("tick."), delivery.lastRejectCode != "tick.view", tickRetries < Self.maxTickRetries else { return false }
    tickRetries += 1
    receiptWatchdog.cancel()
    CockpitFailureLog.record("page-resync tick retry=\(tickRetries) code=\(delivery.lastRejectCode)")
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(120))
      guard let self, !self.ending else { return }
      self.sendFreshnessTick(reason)
    }
    return true
  }
  func sendFreshnessTick(_ reason: CockpitDeadlineReason) {
    guard !ending, closeTask == nil else { return }
    // A newly opened page has no admitted data to re-evaluate yet. Do not send
    // a tick the page cannot consume; deliver the latest prompt after rendering.
    guard freshnessHasRendered else { pendingFreshnessReason = reason; return }
    pendingFreshnessReason = nil
    receiptWatchdog.cancel()
    do {
      let raw = try bridge.tick(nowUnixMs: deadlineNow(), reason: reason)
      guard let id = bridge.currentDeadlineTrigger else { throw CockpitBridgeError.unavailable }
      receiptWatchdog.wait(for: id)
      // Recovery step 3: a newer tick replaces a queued older one (only the latest trigger is current anyway).
      delivery.send(raw, coalesce: "tick", isCurrent: { [weak self] in self?.bridge.isCurrentDeadlineTrigger(id) == true },
           onAccepted: { [weak self] in self?.tickRetries = 0 },
           onRejected: { [weak self] in self?.retryRejectedTick(reason) ?? false },
           dropped: { [weak self] in
        guard let self else { return }
        if self.receiptWatchdog.currentID == id { self.receiptWatchdog.cancel() }
        self.delivery.backlog.tick = reason
      })
    } catch { degrade("tick", error: error) }
  }
}
