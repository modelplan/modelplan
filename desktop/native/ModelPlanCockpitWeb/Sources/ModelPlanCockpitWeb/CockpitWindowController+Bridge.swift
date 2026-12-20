// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  public var reportsDataRendered: Bool { true }
  public var queryTicket: CockpitQueryTicket? { bridge.queryTicket }
  public func stillDisclosesDeckQuota(forTool tool: String, sources: Set<String>) -> Bool {
    usesTE && web?.url == pageURL && bridge.stillDisclosesDeckQuota(forTool: tool, sources: sources)
  }
  func receivePorthole(_ message: WKScriptMessage) {
    guard message.webView === web, message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.protocol == "modelplan-cockpit",
      message.frameInfo.securityOrigin.host == "bundle", message.frameInfo.securityOrigin.port == 0,
      message.frameInfo.request.url == pageURL, web?.url == pageURL, let raw = message.body as? String else { return }
    porthole?.receive(raw)
  }
  #if MODELPLAN_TEST_ONLY_SPI
  /// Design 5.2 test hooks: the porthole's policy and GPU state.
  var verificationPorthole: PortholeLiveHost? { porthole }
  #endif
  func receive(_ message: WKScriptMessage) {
    guard message.webView === web, message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.protocol == "modelplan-cockpit",
      message.frameInfo.securityOrigin.host == "bundle", message.frameInfo.securityOrigin.port == 0,
      message.frameInfo.request.url == pageURL, web?.url == pageURL,
      let raw = message.body as? String
    else { recordRejectedBridgeMessage(); return }
    receiveRaw(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  func receiveRaw(_ raw: String, source: CockpitMessageSource) {
    // Recovery contract: any message from this page, even one the bridge refuses, proves it alive.
    pageAnswered()
    if deck != nil, delivery.hardware.receive(raw, source: source) { return }
    guard let receipt = acceptBridgeReply(raw, source: source) else { return }
      switch receipt {
      case .ready:
        LaunchTimingLog.shared.mark("page-bridge-ready")
        bootstrapCheck?(); bootstrapCheck = nil
        if !shown { web?.isHidden = false }
        publishAppearance()
        visibilityChanged()
        publishPluginState(force: true)
        onReady?()
        if !shown { warmPaint() }
      case .cleared:
        waitingVisibility = nil
        let waiter = delivery.finishClear()
        if shown, bridge.queryTicket != nil {
          publishAppearance()
          lastVisibility = nil
          visibilityChanged()
          publishPluginState(force: true)
        } else {
          // D397: a hidden (frozen or prewarmed) page is not woken, but the clear emptied its plugin state. Forget what it
          // had taken so the next shown visibility receipt (or the open) sends the state again before any screen request.
          pluginsAccepted = nil; pluginsConfirmedOnPage = false
          // b15: cleared to an unknown floor while the engine restarts: the busy line, then the waiting state on screen.
          if shown, restartWaitShown { publishShellStatus(); visibilityChanged() }
        }
        waiter?.resume()
      case .action(let intent):
        // D644 / design 3.7: the porthole pauses while the Model Map is open; fieldClosed() resumes it.
        if case .openField = intent { porthole?.setFieldOpen(true) } else if case .openFieldAt = intent { porthole?.setFieldOpen(true) }
        switch intent {
        case .detach: setAttached(false)
        case .putBack: setAttached(true)
        case .shutterToggle:
          toggleShutter()
        // F05: a dismissal from the blocked page can close a shown window or cancel its queued reopen.
        case .close: if shown || reopenAfterFreeze || !bridge.blocked { closeAnimated() }
        case .pluginsEdit(let state):
          // The page already shows this state; the host's echo of it is not sent back. A save that fails sends the
          // committed state again (CockpitPluginBridge), which differs from this one and so reaches the page.
          // macrevb-1104-6: while the save runs, the edit is the state the page should keep, so a delivery that
          // completes meanwhile (or a show) does not send the older committed state back over it.
          pluginsAccepted = state; pluginsWanted = state; pluginsConfirmedOnPage = true
          onIntent?(intent); publishPluginScreen()
        case .pluginsRunning(let ids):
          pageRunning = ids; onIntent?(intent)
        default: onIntent?(intent)
        }
      case .rendered:
        let trace = deliveryDisplayTrace
        deliveryDisplayTrace = nil
        trace?.rendered()
        if shown { timing(transitionTiming.openStage("page-rendered")) }
        // WP-17: a rendered receipt answers a display, so the first one is the first paint with data.
        LaunchTimingLog.shared.mark("first-rendered-with-data", detail: "shown=\(shown)")
        setReadingDelayed(false, cause: "rendered")
        if !bridge.hasPendingDisplay { renderWatchdog.cancel() }
        if let id = receiptWatchdog.currentID, !bridge.awaitsDeadlineReceipt(id) {
          receiptWatchdog.cancel()
        }
        let wasWaiting = awaitingFirstReading
        freshnessHasRendered = true
        if wasWaiting { publishShellStatus() }
        if shown, rendersSinceOpen < 2 {
          rendersSinceOpen += 1
          CockpitTimingLog.record("open rendered n=\(rendersSinceOpen) clickMs=\(CockpitTimingLog.sinceClick())")
        }
        if let buffered = bridge.takeBufferedDeadline() { freshnessDriver.accept(deadline: buffered.value) }
        else if let id = bridge.currentDeadlineTrigger, bridge.isCurrentDisplay(id) { receiptWatchdog.wait(for: id) }
        if let reason = pendingFreshnessReason { sendFreshnessTick(reason) }
        if appearanceGate.retry(visible: visibilityFence.isConfirmedVisible, displayPending: bridge.hasPendingDisplay) { publishAppearance() }
        onRendered?()
        onDataRendered?()
        onRenderVerified?()
      case .deadlinePending(let id):
        if receiptWatchdog.currentID != id { receiptWatchdog.wait(for: id) }
      case .unsolicitedDeadline(let value):
        // D466: re-arm the refresh timing from it and re-answer the page's news only if the clock's answers changed (the
        // look reaches the clock as a `newsLook` action, and `setNews` follows). Never forced: a forced resend is answered
        // by another report, which would start a message ping-pong that starves the main thread (#1289 GUI, G3-108).
        // A display receipt wait in progress is left alone.
        freshnessDriver.accept(deadline: value)
        publishNews()
      case .answerDeadline(let value):
        // D466: the page's report in answer to `news` / `seen`: timing only, nothing is sent back.
        freshnessDriver.accept(deadline: value)
      case .nextDeadline(let value):
        if !bridge.hasPendingDisplay { setReadingDelayed(false, cause: "deadline") }
        receiptWatchdog.cancel(); freshnessDriver.accept(deadline: value)
        if appearanceGate.retry(visible: visibilityFence.isConfirmedVisible, displayPending: bridge.hasPendingDisplay) { publishAppearance() }
      }
  }
  private func recordRejectedBridgeMessage() {
    if rejectedBridgeMessageCount < UInt64.max { rejectedBridgeMessageCount += 1 }
    onBridgeDiagnostic?(.rejectedMessage)
  }
  func acceptBridgeReply(_ raw: String, source: CockpitMessageSource) -> CockpitReceipt? {
    do { return try bridge.accept(raw, source: source, admitsDeckConsent: usesTE) }
    catch CockpitBridgeError.unsupportedPageContract { recordRejectedBridgeMessage(); fail(.unsupportedPageContract); return nil }
    catch { recordRejectedBridgeMessage(); return nil }
  }
  public func setAckedCautions(_ ids:[String]) { bridge.ackedCautions = ids }
  public func setPinnedModels(_ ids:[String]) { bridge.pinnedModels = ids }
  public func setPlugins(_ json: Data) {
    guard let canonical = CockpitPluginWire.canonical(json: json) else { return }
    pluginsWanted = canonical; publishPluginState()
  }
  /// The plugin state, then any held screen request (which needs that state on the page first).
  func publishPluginState(force: Bool = false) { publishPlugins(force: force); publishPluginScreen(); publishNews(force: force); publishSeen(force: force); publishDetected(force: force) }
  public func setNews(_ items: [CockpitNewsItem]) {
    newsWanted = Array(items.prefix(64)); publishNews()
  }
  func publishNews(force: Bool = false) {
    guard (web == nil || web?.superview != nil), bridge.ready, !bridge.blocked, !ending,
      let wanted = newsWanted, force || wanted != newsSentValue,
      let raw = try? bridge.news(wanted) else { return }
    newsSentValue = wanted
    delivery.send(raw, coalesce: "news", onRejected: { [weak self] in self?.newsSentValue = nil; return true },
         onFailed: { [weak self] in self?.newsSentValue = nil }, dropped: { [weak self] in self?.newsSentValue = nil })
  }
  public func setSeen(_ ids: [String]) {
    seenWanted = Array(ids.prefix(64)); publishSeen()
  }
  func publishSeen(force: Bool = false) {
    guard let wanted = seenWanted, (web == nil || web?.superview != nil), bridge.ready, !bridge.blocked, !ending,
      force || wanted != seenSentValue,
      let raw = try? bridge.seen(wanted) else { return }
    seenSentValue = wanted
    delivery.send(raw, coalesce: "seen", onRejected: { [weak self] in self?.seenSentValue = nil; return true },
         onFailed: { [weak self] in self?.seenSentValue = nil }, dropped: { [weak self] in self?.seenSentValue = nil })
  }
  public func setDetectedIdle(_ idle: Bool) { detectedIdleWanted = idle; publishDetected() }
  public func setDetected(_ tools: [CockpitDetectedTool]) {
    detectedWanted = Array(tools.prefix(32)); publishDetected()
  }
  private func publishDetected(force: Bool = false) {
    guard let wanted = detectedWanted, (web == nil || web?.superview != nil), bridge.ready, !bridge.blocked, !ending,
      force || wanted != detectedSentValue || detectedIdleWanted != detectedIdleSent,
      let raw = try? bridge.detected(wanted, idle: detectedIdleWanted) else { return }
    detectedSentValue = wanted; detectedIdleSent = detectedIdleWanted
    delivery.send(raw, coalesce: "detected", onRejected: { [weak self] in self?.detectedSentValue = nil; return true },
         onFailed: { [weak self] in self?.detectedSentValue = nil }, dropped: { [weak self] in self?.detectedSentValue = nil })
  }
  private func publishPlugins(force: Bool = false) {
    guard (web == nil || web?.superview != nil), let wanted = pluginsWanted, bridge.ready, !bridge.blocked, !ending,
      force || (wanted != pluginsAccepted && wanted != pluginsInFlight),
      let raw = try? bridge.setPlugins(wanted) else { return }
    pluginsInFlight = wanted
    let settle: (Bool) -> Void = { [weak self] resend in
      guard let self, self.pluginsInFlight == wanted else { return }
      self.pluginsInFlight = nil
      if resend { self.pluginsResend = true }
    }
    delivery.send(raw, coalesce: "plugins",
         onAccepted: { [weak self] in
           settle(false)
           guard let self else { return }
           self.pluginsAccepted = wanted; self.pluginsConfirmedOnPage = true
           // macrevb-1104-6 / -8: a newer committed state skipped meanwhile goes now; a held screen can open now.
           self.publishPluginState()
         },
         onRejected: { [weak self] in settle(false); if self?.pluginsAccepted == wanted { self?.pluginsAccepted = nil }; return true },
         onFailed: { [weak self] in settle(true); self?.pluginsAccepted = nil },
         dropped: { settle(true) })
  }
  /// The ordered queue was invalidated: a queued or active plugin delivery never completes, so it is not in flight. An
  /// active call may still have run on the page, so what the page shows is unknown (macrevb-1104-6) and a screen request
  /// that was on its way is held again (macrevb-1104-8; opening with `keep` is idempotent).
  func forgetPluginDelivery() {
    if pluginsInFlight != nil { pluginsInFlight = nil; pluginsAccepted = nil }
    newsSentValue = nil; seenSentValue = nil; detectedSentValue = nil
    if let id = pluginScreenInFlight { pluginScreenInFlight = nil; if pluginScreenWanted == nil { pluginScreenWanted = id } }
  }
  /// D124 (macrevb-1104-4, macrev2-1104-6): the host stops sampling the moment the page stops being shown (hidden,
  /// occluded, closing, clearing); the page's own `[]` report may come late or under an old view revision.
  func stopPluginSampling() { if bridge.pluginsSent { onIntent?(.pluginsRunning([])) } }
  func resumePluginSampling() {
    guard bridge.pluginsSent, !pageRunning.isEmpty else { return }
    onIntent?(.pluginsRunning(pageRunning))
  }
  /// A screen request this page holds and has not delivered (the coordinator carries it to a replacement page).
  public var heldPluginScreen: String? { pluginScreenWanted ?? pluginScreenInFlight }
  public func openPluginScreen(_ id: String) {
    guard CockpitPluginWire.validID(id) else { return }
    pluginScreenWanted = id; publishPluginScreen()
  }
  private func publishPluginScreen() {
    guard (web == nil || web?.superview != nil), let id = pluginScreenWanted, pluginScreenInFlight == nil, bridge.ready, !bridge.blocked, bridge.pluginsSent,
      pluginsConfirmedOnPage, pluginsWanted != nil, pluginsInFlight == nil, pluginsAccepted == pluginsWanted, !ending,
      let raw = try? bridge.openPluginScreen(id: id) else { return }
    pluginScreenWanted = nil; pluginScreenInFlight = id
    let retry: () -> Void = { [weak self] in
      guard let self, self.pluginScreenInFlight == id else { return }
      self.pluginScreenInFlight = nil
      if self.pluginScreenWanted == nil { self.pluginScreenWanted = id }
      self.pluginsResend = true
    }
    delivery.send(raw, coalesce: "pluginScreen",
         onAccepted: { [weak self] in
           guard let self, self.pluginScreenInFlight == id else { return }
           self.pluginScreenInFlight = nil; self.publishPluginScreen()
         },
         onRejected: { [weak self] in
           guard let self else { return true }
           if self.pluginScreenInFlight == id { self.pluginScreenInFlight = nil }
           self.publishPluginScreen(); return true
         },
         onFailed: retry, dropped: retry)
  }
  /// Plugin columns: one reading for a running plugin. Dropped while the page is hidden or has no plugin state.
  public func sendPluginData(id: String, data: [String: Any]) {
    guard bridge.ready, !bridge.blocked, !ending, let raw = try? bridge.pluginData(id: id, data: data) else { return }
    delivery.send(raw, onRejected: { true })
  }
  /// WP-22 (macrevb-1062-3): the enlarged field's selection (a public model id, nil for a clear) selects the same model on
  /// the page's HUD, faders and porthole. Presentation only: a page that cannot show it keeps working.
  /// Owner 11-19 (#1062): tells the page the enlarged field closed, so a click bouncing off the close does not reopen it.
  public func fieldClosed() {
    porthole?.setFieldOpen(false)
    guard bridge.ready, !bridge.blocked, !ending, let raw = try? bridge.fieldClosed() else { return }
    delivery.send(raw, onRejected: { true })
  }
  public func selectModel(_ id: String?) {
    guard bridge.ready, !bridge.blocked, !ending, let raw = try? bridge.setSelection(id) else { return }
    delivery.send(raw, onRejected: { true })
  }
  public func updateScope(_ key:String) {
    guard key != scope, CockpitMemberScopes.isValidKey(key) else { return }
    scope=key; publishAppearance()
  }
  public func selectScopeFromApp(_ key: String) {
    guard usesTE else { updateScope(key); return }
    guard CockpitMemberScopes.isValidKey(key) else { return }
    scope = key
    scopeRevision = (scopeRevision ?? 0) + 1
    publishAppearance()
  }
  /// CKP-SHELL-50: before the load this only sets what the load's shell carries, so the first render has it.
  public func updateRange(_ value: CockpitRange) {
    guard value != range else { return }
    range = value; publishAppearance()
  }
  public func updateAppearance(_ value: CockpitAppearance) {
    let resized = value.size != appearance.size
    if value.hiddenMembers.contains(scope) { scope = "all" }
    appearance = CockpitAppearance(theme: displayTheme(value), locale: value.locale, profile: appearance.profile,
      reduceMotion: value.reduceMotion, reduceTransparency: value.reduceTransparency, shutterClosed: appearance.shutterClosed, detached: shellSession.detached, redBelow: value.redBelow, yellowBelow: value.yellowBelow, showProjectNames: value.showProjectNames, showUsedPercent: value.showUsedPercent, showAllModels: value.showAllModels, size: value.size, memberOrder: value.memberOrder, hiddenMembers: value.hiddenMembers, skin: value.skin, teContrast: value.teContrast, teKeySounds: value.teKeySounds, teSelfTest: value.teSelfTest, teMotionOff: value.teMotionOff, teTour: value.teTour, teCanUpdate: value.teCanUpdate)
    deck?.update(appearance)
    applyPresentationTraits()
    updateDeckShadow()
    if value.reduceMotion {
      if closeTask != nil { discard(); return }
      // Audit A-6: only a shown cockpit goes to full opacity; a prewarmed page (warm-painting at alpha 0) stays hidden.
      if shown { window?.alphaValue = 1 }
    }
    // Settings "Cockpit size" applies live to an open cockpit; the relayout publishes the appearance.
    if resized, window != nil { applyLayout() } else { publishAppearance() }
  }
  /// D532 option B: the update service reports a waiting version; the cockpit lights the gear's blue lamp.
  public func setUpdateAvailable(_ value: Bool) {
    guard value != updateAvailable else { return }
    updateAvailable = value
    guard bridge.ready, !bridge.blocked, !ending, let shell = currentShell else { return }
    do {
      delivery.send(try bridge.setShell(shell), coalesce: "shell", dropped: { [weak self] in self?.delivery.backlog.appearance = true })
    } catch { degrade("shell", error: error) }
  }
  public func setReadersOffText(_ text: [String: String]?) {
    guard text != readersOffText else { return }
    readersOffText = text
    if usesTE { publishShellStatus() }
  }

  public func setEngineBusy(_ value: Bool) {
    guard value != engineBusy else { return }
    engineBusy = value
    CockpitFailureLog.record("engine-busy=\(value)")
    publishShellStatus()
    // b15: on a page cleared to an unknown floor, busy decides whether its waiting state is shown or withdrawn.
    if shown, bridge.clearedAwaitingFloor { visibilityChanged() }
  }
  /// F05: the restart waiting state holds no private view, so it is told the window's visibility and key state as it
  /// changes. A window that lost key during the clear gets its keys (Close among them) back when it is key again, instead
  /// of an inert page until the engine returns. Nothing else (appearance, freshness, data) follows from this receipt.
  func publishWaitingVisibility(_ value: CockpitVisibility) {
    guard shown, restartWaitShown, value != waitingVisibility, let raw = try? bridge.setVisibility(value) else { return }
    waitingVisibility = value
    delivery.send(raw, coalesce: "visibility")
  }
  /// b15: the engine restarts and this shown page was cleared to an unknown floor: it shows its waiting state.
  var restartWaitShown: Bool { engineBusy && bridge.ready && !bridge.disposed && bridge.clearedAwaitingFloor }
  func publishShellStatus() {
    guard bridge.ready, !bridge.blocked || bridge.clearedAwaitingFloor, !ending, let shell = currentShell else { return }
    do {
      delivery.send(try bridge.setShell(shell), coalesce: "shell", dropped: { [weak self] in self?.delivery.backlog.appearance = true })
    } catch { degrade("shell", error: error) }
  }
  public func updateMemberRefreshInFlight(_ value: Bool) {
    guard value != memberRefreshActive else { return }
    memberRefreshActive = value
    guard bridge.ready, !bridge.blocked, !ending, let shell = currentShell else { return }
    do {
      delivery.send(try bridge.setShell(shell), coalesce: "shell", dropped: { [weak self] in self?.delivery.backlog.appearance = true })
    } catch { degrade("shell", error: error) }
  }
  var currentShell: CockpitShellState? {
    let readersOffText = usesTE ? self.readersOffText : nil
    #if MODELPLAN_TEST_ONLY_SPI
    if let shell = verificationNoWindowShell {
      return CockpitShellState(closed: shell.profile == .closed, attached: shell.attached, forcedClosed: shell.forcedClosed, tier: shell.tier, scope: shell.scope, range: shell.range, refreshing: memberRefreshActive, busy: engineBusy || awaitingFirstReading, updateAvailable: updateAvailable, readersOffText: readersOffText)
    }
    #endif
    return layout?.shellState(attached: !shellSession.detached, scope: scope, range: range, refreshing: memberRefreshActive,
                              busy: engineBusy || awaitingFirstReading, updateAvailable: updateAvailable, scopeRevision: scopeRevision, readersOffText: readersOffText)
  }
  /// `behindPendingDisplay` (glm-959-1): send while a display receipt is still pending, as an uncorrelated change
  /// that derives no deadline, so the pending display's own deadline correlation is untouched.
  func publishAppearance(behindPendingDisplay: Bool = false) {
    guard bridge.ready, !bridge.blocked, !ending else { return }
    let requested = appearanceGate.request(visible: visibilityFence.isConfirmedVisible, displayPending: bridge.hasPendingDisplay)
    let canSend = requested || (behindPendingDisplay && visibilityFence.isConfirmedVisible)
    let appearanceVersion = appearanceGate.version
    watchDeferredAppearance()
    guard canSend else { return }
    do {
      let eligible = !behindPendingDisplay && visibilityFence.isConfirmedVisible && freshnessHasRendered
      let raw = try bridge.setAppearance(appearance, deadlineEligible: eligible)
      if !behindPendingDisplay, let id = bridge.currentAppearanceTrigger {
        // Keep the previously admitted deadline until this repaint reports a replacement.
        receiptWatchdog.wait(for: id)
        delivery.send(raw, isCurrent: { [weak self] in self?.bridge.isCurrentAppearance(id) == true }, onAccepted: { [weak self] in
          guard let self else { return }
          // The page took it, but visibility or the deadline basis moved meanwhile: the gate stays deferred and the
          // next rendered, deadline or visibility receipt sends the appearance again. Never a page failure.
          guard self.bridge.acknowledgeAppearance(id) else {
            CockpitFailureLog.record("page-resync appearance acknowledgement superseded"); return
          }
          if self.appearanceGate.acknowledge(appearanceVersion) { self.cancelAppearanceWait() }
          if let buffered = self.bridge.takeBufferedDeadline() {
            self.receiptWatchdog.cancel(); self.freshnessDriver.accept(deadline: buffered.value)
          } else if self.receiptWatchdog.currentID != id { self.receiptWatchdog.wait(for: id) }
        }, dropped: { [weak self] in
          guard let self else { return }
          if self.receiptWatchdog.currentID == id { self.receiptWatchdog.cancel() }
          self.delivery.backlog.appearance = true
        })
      } else {
        // A newer untriggered appearance or shell carries the whole state, so it replaces a queued older one.
        delivery.send(raw, coalesce: "appearance", onAccepted: { [weak self] in
          guard let self else { return }
          if self.appearanceGate.acknowledge(appearanceVersion) { self.cancelAppearanceWait() }
        }, dropped: { [weak self] in self?.delivery.backlog.appearance = true })
      }
      guard let shell = currentShell else { CockpitFailureLog.record("page-degraded at=shell layout=none"); return }
      delivery.send(try bridge.setShell(shell), coalesce: "shell", dropped: { [weak self] in self?.delivery.backlog.appearance = true })
      visibilityChanged()
    } catch { degrade("appearance", error: error) }
  }
  /// D695: a TE entry found the Deck already visible on its display: an orange edge (#df604c, 2 pt) fades out over
  /// 300 ms (Reduce Motion 150 ms). Nothing moves and focus is not taken (prototype flash19).
  /// #1756: open this tool's consent disclosure on the TE Deck (Glance's "Allow in the Deck").
  public func reviewConsent(_ tool: String) -> Bool {
    guard usesTE, web != nil, !ending, bridge.ready, !bridge.blocked, let raw = try? bridge.consentReview(tool: tool) else { return false }
    delivery.send(raw)
    return true
  }
  public func flashEdge() {
    guard shown, !ending, closeTask == nil, let view = window?.contentView else { return }
    view.wantsLayer = true
    guard let host = view.layer else { return }
    let ring = CALayer()
    ring.frame = host.bounds
    ring.cornerRadius = 15
    ring.borderWidth = 2
    ring.borderColor = CGColor(srgbRed: 223 / 255, green: 96 / 255, blue: 76 / 255, alpha: 0.95)
    ring.zPosition = 10_000
    ring.name = "te.deck.flash"
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 1; fade.toValue = 0
    fade.duration = appearance.reduceMotion ? 0.15 : 0.3
    fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { ring.removeFromSuperlayer() }
    for old in host.sublayers ?? [] where old.name == "te.deck.flash" { old.removeFromSuperlayer() }
    host.addSublayer(ring)
    ring.opacity = 0
    ring.add(fade, forKey: "flash")
    CATransaction.commit()
  }
}
