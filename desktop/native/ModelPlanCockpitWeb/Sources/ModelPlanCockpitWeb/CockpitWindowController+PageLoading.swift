// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  var awaitingFirstReading: Bool {
    deck != nil && !freshnessHasRendered && !detectedIdleWanted && hasSubscriptions()
  }
  func deliveryHost() -> CockpitPageDelivery.Host {
    let host = CockpitPageDelivery.Host(
      web: { [weak self] in self?.web },
      ending: { [weak self] in self?.ending ?? true },
      answered: { [weak self] in self?.pageAnswered() },
      late: { [weak self] cause in self?.pageLate(cause) },
      report: { [weak self] failure, site, line in self?.fail(failure, at: site, line: line) },
      resendPlugins: { [weak self] in
        guard let self, self.pluginsResend else { return }
        self.pluginsResend = false; self.publishPluginState()
      },
      resend: { [weak self] pending in
        guard let self else { return }
        if pending.visibility { self.lastVisibility = nil; self.visibilityChanged() }
        if pending.appearance, !self.ending { self.publishAppearance() }
        if let reason = pending.tick, !self.ending { self.sendFreshnessTick(reason) }
        if pending.display, !self.ending { self.onReady?() }
      })
    #if MODELPLAN_TEST_ONLY_SPI
    var spi = host
    spi.fake = { [weak self] in self?.verificationNoWindowDelivery }
    spi.refuseSubmission = { [weak self] in
      guard let self, self.verificationRefuseSubmissions > 0 else { return false }
      self.verificationRefuseSubmissions -= 1; return true
    }
    spi.rejectCode = { [weak self] in self?.verificationRejectCode }
    return spi
    #else
    return host
    #endif
  }
  private static func wallClockMilliseconds() -> UInt64 {
    let value = Date().timeIntervalSince1970 * 1_000
    guard value.isFinite, value > 0 else { return 0 }
    return UInt64(min(value.rounded(.down), 8_640_000_000_000_000))
  }
  /// A local step could not build an update (a stale ticket, a limit, an encoding error). The page keeps what it shows
  /// and the next update tries again; nothing here can prove the page dead (recovery contract).
  func degrade(_ site: String, error: Error) {
    CockpitFailureLog.record("page-degraded at=\(site) error=\(Self.errorDetail(error)) ready=\(bridge.ready) "
      + "visible=\(visibilityFence.isConfirmedVisible) rendered=\(freshnessHasRendered) displayPending=\(bridge.hasPendingDisplay)")
  }
  static func armTimer(_ delay: UInt64, _ fire: @escaping @MainActor () -> Void) -> () -> Void {
    let task = Task { @MainActor in
      do { try await Task.sleep(for: .milliseconds(Int64(delay))) } catch { return }
      guard !Task.isCancelled else { return }; fire()
    }
    return { task.cancel() }
  }
  func deadlineNow() -> UInt64 {
    #if MODELPLAN_TEST_ONLY_SPI
    if let clock = verificationNoWindowClock { return clock() }
    #endif
    return Self.wallClockMilliseconds()
  }
  func armDeadline(_ delay: UInt64, _ fire: @escaping @MainActor () -> Void) -> () -> Void {
    #if MODELPLAN_TEST_ONLY_SPI
    if let arm = verificationNoWindowArm { return arm(delay, fire) }
    #endif
    return Self.armTimer(delay, fire)
  }
  func cancelAppearanceWait() { appearanceWatchdog.cancel() }
  func watchDeferredAppearance() {
    guard visibilityFence.isConfirmedVisible, appearanceGate.isDeferred, appearanceWatchdog.currentID == nil else { return }
    appearanceWatchdog.wait(for: UUID())
  }
  var pageURL: URL {
    let skin = usesTE ? "&skin=te" + (deck == nil ? "" : "&hardware=native") : ""
    return URL(string: "modelplan-cockpit://bundle/index.html?pageId=\(bridge.pageID.uuidString)\(skin)")!
  }

  func timing(_ line: String?) { if let line { CockpitTimingLog.record(line) } }
  public func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    display(data, ticket: ticket, trace: nil)
  }
  public func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?) {
    guard visibilityFence.isConfirmedVisible else {
      // Do not retain hidden snapshots; request fresh data after show is accepted.
      refreshAfterHiddenDisplay = true; return
    }
    // A pending replacement does not prove the displayed deadline is obsolete.
    // Keep its timer until a validated newer report actually replaces it.
    receiptWatchdog.cancel()
    // The render wait keeps running across replacements (macrevb-981-1).
    if !bridge.hasPendingDisplay { renderWatchdog.cancel() }
    // D466: the shared news clock is current with every display (a page that did not negotiate ignores nothing: the
    // message is only sent to a host-side bridge that is ready).
    publishNews(force: true)
    publishSeen(force: true)
    do {
      let raw = try bridge.display(data, ticket: ticket)
      let dropped = bridge.lastNonFinitePaths
      for path in dropped.prefix(8) { CockpitFailureLog.record("display-non-finite path=\(path) count=\(dropped.count)") }
      guard let id = bridge.currentDisplayRequest else { throw CockpitBridgeError.unavailable }
      deliveryDisplayTrace = trace
      if bridge.awaitsDisplayReceipt(id), renderWatchdog.currentID == nil { renderWatchdog.wait(for: id) }
      // Recovery step 3: one active display plus the latest replacement. A newer display replaces a queued older one
      // at the back of the queue, so a reply stream never fills it; host sequence order is kept (the newest message
      // carries the highest sequence).
      delivery.send(raw, coalesce: "display", receipt: trace, isCurrent: { [weak self] in self?.bridge.isCurrentDisplay(id) == true }, onRejected: { [weak self] in
        // Recovery contract: a refused display leaves the last rendered data in place; no receipt is awaited for it.
        guard let self else { return false }
        if self.receiptWatchdog.currentID == id { self.receiptWatchdog.cancel() }
        let wasCurrent = self.bridge.isCurrentDisplay(id)
        self.bridge.abandonDisplay(id)
        if !self.bridge.hasPendingDisplay { self.renderWatchdog.cancel() }
        if wasCurrent { self.onDisplayAbandoned?() }
        if self.appearanceGate.retry(visible: self.visibilityFence.isConfirmedVisible, displayPending: self.bridge.hasPendingDisplay) { self.publishAppearance() }
        return false
      }, onFailed: { [weak self] in
        guard let self else { return }
        let wasCurrent = self.bridge.isCurrentDisplay(id)
        if self.receiptWatchdog.currentID == id { self.receiptWatchdog.cancel() }
        self.bridge.abandonDisplay(id)
        if !self.bridge.hasPendingDisplay { self.renderWatchdog.cancel() }
        if wasCurrent { self.onDisplayAbandoned?() }
      }, dropped: { [weak self] in
        guard let self else { return }
        let wasCurrent = self.bridge.isCurrentDisplay(id)
        if self.receiptWatchdog.currentID == id { self.receiptWatchdog.cancel() }
        self.bridge.abandonDisplay(id)
        if !self.bridge.hasPendingDisplay { self.renderWatchdog.cancel() }
        self.delivery.backlog.display = true
        if wasCurrent { self.onDisplayAbandoned?() }
      })
    } catch { degrade("display", error: error); onDisplayAbandoned?() }
  }
  /// Hide synchronously before yielding; acknowledge only after clear receipt
  /// or complete view disposal. An unknown floor remains blocked after receipt.
  public func clearPrivateViews(adopting context: CockpitEngineContext? = nil) async {
    freshnessDriver.hide(); freshnessDriver.invalidate(); bridge.cancelDeadlineReports(); visibilityFence.invalidate()
    delivery.invalidate(); refreshAfterHiddenDisplay = false; appearanceGate.invalidate(); cancelAppearanceWait()
    // After the queue is dropped: an input lost with it puts the last frame back on the deck.
    deck?.clear()
    // A clear empties the page's placement: nothing it ran before is restored by a later visible update (S3).
    forgetPluginDelivery(); stopPluginSampling(); pageRunning = []
    receiptWatchdog.cancel(); renderWatchdog.cancel(); delivery.backlog = .init()
    visibilityTimeout?.cancel(); visibilityTimeout = nil
    freshnessHasRendered = false; pendingFreshnessReason = nil
    pauseHealth(); setReadingDelayed(false, cause: "clear")
    web?.isHidden = true
    scope = "all"
    #if MODELPLAN_TEST_ONLY_SPI
    let hasPage = web != nil || verificationNoWindowDelivery != nil
    #else
    let hasPage = web != nil
    #endif
    guard hasPage, bridge.ready, !delivery.clearPending else {
      discard()
      return
    }
    do {
      let message = try bridge.clear(adopting: context)
      await delivery.clear(message)
    } catch { fail(.clearRejected, error: error) }
  }
  private static func errorDetail(_ error: Error) -> String {
    let name = CockpitFailureLog.errorName(error)
    guard let encoding = error as? EncodingError, case .invalidValue(_, let context) = encoding else { return name }
    return name + ".path=" + context.codingPath.map(\.stringValue).joined(separator: ".")
  }
  func warmPaint() {
    guard !Self.warmPaintUnavailable, let panel = window, let web, !shown, !ending, !warmPainting else { return }
    warmPainting = true
    warmPaintStarted = CockpitTimingLog.now
    panel.ignoresMouseEvents = true
    panel.alphaValue = 0
    panel.orderFrontRegardless()
    deck?.prepareFirstFrame()
    warmPaintEnd = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: .seconds(6)) } catch { return }
      self?.endWarmPaint(painted: false)
    }
    // Resolves after the page has painted twice; a page WebKit still treats as hidden never resolves.
    web.callAsyncJavaScript(
      "await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))));return true",
      arguments: [:], in: nil, in: .defaultClient
    ) { [weak self] result in
      Task { @MainActor in
        guard let self, self.warmPainting else { return }
        if case .success = result { self.endWarmPaint(painted: true) } else { self.endWarmPaint(painted: false) }
      }
    }
  }
  func endWarmPaint(painted: Bool) {
    warmPaintEnd?.cancel(); warmPaintEnd = nil
    guard warmPainting else { return }
    warmPainting = false
    // Capped while still hidden: this process does not paint at alpha 0 (see warmPaintUnavailable). A click
    // during the warm paint (painted false, shown) is not a cap.
    if !painted, !shown { Self.warmPaintUnavailable = true }
    CockpitTimingLog.record("prewarm warm-paint painted=\(painted) clicked=\(shown) ms=\(warmPaintStarted.map { CockpitTimingLog.ms(since: $0) } ?? -1)")
    #if MODELPLAN_TEST_ONLY_SPI
    verificationWarmPainted?(painted)
    #endif
    window?.ignoresMouseEvents = false
    guard !shown, !ending else { return }
    detachHiddenPage()
    // The warm page may have supplied hardware state. Prepare the blanked plate before ordering out.
    deck?.prepareFirstFrame()
    window?.orderOut(nil)
  }
  func detachHiddenPage() {
    web?.isHidden = true
    deck?.clear()
    web?.removeFromSuperview()
  }
  /// The Mac woke or the screen unlocked: a wait that spanned the sleep starts over.
  /// #981 sampling P2: a shown page that never reported ready is monitored again after the grace; nothing else would
  /// re-arm it (the receipt and visibility watchdogs need a ready page), so it would stay blank.
  func grantHealthGrace() {
    health.grantGrace(); stopProbing()
    if shown, !ending, !bridge.ready, !health.paused { armBootstrapCheck() }
  }
  public func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let allowed = CockpitNavigationPolicy.allows(
      isMainFrame: navigationAction.targetFrame?.isMainFrame == true, url: navigationAction.request.url,
      pageURL: pageURL, type: navigationAction.navigationType, alreadyLoaded: pageLoadStarted)
    if allowed { pageLoadStarted = true }
    decisionHandler(allowed ? .allow : .cancel)
  }
  public func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? { nil }
  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView.url == pageURL else {
      fail(.navigationFailed)
      return
    }
    if let started = pageLoadTiming {
      pageLoadTiming = nil
      let served: VerifiedCockpitBundle.ServedStats = bundle.servedStats
      let files: Int = served.files - started.served.files
      let nanoseconds: UInt64 = served.nanoseconds &- started.served.nanoseconds
      let verifyMs: Int = Int((Double(nanoseconds) / 1_000_000).rounded())
      let loadMs: Int = CockpitTimingLog.ms(since: started.at)
      let detail: String = "files=\(files) verifyMs=\(verifyMs)"
      CockpitTimingLog.record("page stage=navigation-finish loadMs=\(loadMs) " + detail)
      LaunchTimingLog.shared.mark("page-navigation-finish", detail: detail)
    }
    guard let shell = currentShell else { fail(.localEncoding); return }
    do { delivery.send(try bridge.load(appearance, shell: shell), bootstrap: true) } catch { fail(.localEncoding, error: error) }
  }
  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail(.contentTerminated) }
  public func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error
  ) { fail(.navigationFailed) }
  public func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { fail(.provisionalNavigationFailed) }
  /// `error` names what a local step threw (its case and, for encoding, the field path), never its text.
  func fail(_ failure: CockpitWindowFailure, error: Error? = nil,
                    at site: StaticString = #function, line: UInt = #line) {
    guard !ending else { return }
    let age = openedAt.map { Int((ProcessInfo.processInfo.systemUptime - $0) * 1_000) }
    let detail: String = error.map { "error=\(Self.errorDetail($0)) " } ?? ""
    CockpitFailureLog.record("page-failure failure=\(failure.rawValue) at=\(site):\(line) ageMs=\(age.map(String.init) ?? "none") "
      + detail + "ready=\(bridge.ready) visible=\(visibilityFence.isConfirmedVisible) rendered=\(freshnessHasRendered) "
      + "displayPending=\(bridge.hasPendingDisplay) occluded=\(lastVisibility?.occluded.description ?? "unknown") reject=\(delivery.lastRejectCode) "
      + "recovery=\(failure.recovery.rawValue)")
    onFailure?(failure)
    discard()
  }
  public func discard() {
    guard !ending else { return }
    suspendDeckInput()
    porthole?.discard(); porthole = nil
    // Spec item 1: a late monitor or observer event cannot start a close during teardown.
    dismissal.disarm(); menuTrackingHold = nil; menuTrackingDepth = 0; endWidgetPress()
    cancelSystemSignals?(); cancelSystemSignals = nil
    systemAppearanceObservation?.invalidate(); systemAppearanceObservation = nil
    ending = true
    cancelPendingEntrance()
    warmPaintEnd?.cancel(); warmPaintEnd = nil; warmPainting = false
    freshnessDriver.retire(); bridge.cancelDeadlineReports(); pendingFreshnessReason = nil
    delivery.invalidate(); refreshAfterHiddenDisplay = false; appearanceGate.invalidate(); cancelAppearanceWait()
    visibilityFence.invalidate(); visibilityTimeout?.cancel(); visibilityTimeout = nil
    receiptWatchdog.cancel(); renderWatchdog.cancel(); pauseHealth()
    freshnessObservers.forEach { center, token in center.removeObserver(token) }
    freshnessObservers.removeAll()
    #if MODELPLAN_TEST_ONLY_SPI
    verificationDidDiscard?()
    #endif
    closeTask?.cancel(); closeTask = nil; cancelDrag(); putBackActivation.retire()
    stopMotion()
    if let window { leavePlace(window.frame) }
    shellSession.glanceGrown = nil
    input.removeOutsideMonitors()
    dragRegion?.event = nil; dragRegion = nil
    if let raw = bridge.unload(), let web {
      web.callAsyncJavaScript(
        "window.modelPlanCockpit?.receive(raw)", arguments: ["raw": raw], in: nil, in: .page,
        completionHandler: nil)
    }
    let waiter = delivery.finishClear()
    observers.forEach(NotificationCenter.default.removeObserver)
    observers.removeAll()
    web?.configuration.userContentController.removeScriptMessageHandler(forName: "cockpit")
    web?.navigationDelegate = nil
    web?.uiDelegate = nil
    web?.stopLoading()
    window?.delegate = nil
    window?.contentView = nil
    window?.close()
    timing(transitionTiming.gone())
    fadeEntranceTiming = nil
    window = nil
    deck = nil
    web = nil
    proxy.owner = nil
    waiter?.resume()
    onPresenceChanged?(false)
    onClosed?()
  }
}
