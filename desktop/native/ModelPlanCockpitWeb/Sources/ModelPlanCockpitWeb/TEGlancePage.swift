// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import ModelPlanEngineClient
import ModelPlanWire

/// D695 / spec 1.3 (F01): what the coordinator needs from the TE Glance page. The native Glance panel (#1704) installs
/// `view` in its content host; the coordinator feeds it the same engine replies as the Deck.
@MainActor public protocol CockpitGlancePage: AnyObject {
  /// The page's web view, for the Glance panel's content host.
  var view: NSView { get }
  /// The page is loaded and may be sent a display (nil while loading, blocked by a clear, or gone).
  var queryTicket: CockpitQueryTicket? { get }
  var onReady: (() -> Void)? { get set }
  /// The page admitted the rendered receipt of a display it was sent (the data is on screen).
  var onRendered: (() -> Void)? { get set }
  var onIntent: ((CockpitIntent) -> Void)? { get set }
  var onClosed: (() -> Void)? { get set }
  /// The page takes Esc first: it closes its own layers and only then asks for `glanceEscape`.
  var takesEscape: Bool { get }
  /// Build and load the page without showing it (the next Glance open then waits for one display only).
  func load()
  /// Glance shows (visible, key) or went away. On going away the page forgets what it showed (privacy): nothing is
  /// kept in a hidden Glance; the next open is fed again.
  func present(_ shown: Bool, offersDeck: Bool)
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket)
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?)
  func updateAppearance(_ appearance: CockpitAppearance)
  func updateScope(_ key: String)
  func updateRange(_ value: CockpitRange)
  func setNews(_ items: [CockpitNewsItem])
  func setSeen(_ ids: [String])
  func setDetected(_ tools: [CockpitDetectedTool], idle: Bool)
  func clearPrivateViews(adopting: CockpitEngineContext?) async
  func discard()
}

public extension CockpitGlancePage {
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?) {
    display(data, ticket: ticket)
  }
}

/// #1756: the page's freshness clock while Glance stays open. The TE renderer ages its readings only on a host `tick`,
/// so each deadline the page reports (after a display, a tick, an appearance or a news/seen answer) is armed here and
/// answered with a tick at that time; a hidden Glance arms nothing.
@MainActor final class TEGlanceFreshness {
  typealias Arm = (TimeInterval, @escaping @MainActor () -> Void) -> () -> Void
  var now: () -> UInt64 = { UInt64(max(0, Date().timeIntervalSince1970 * 1000)) }
  var arm: Arm = { delay, fire in
    let timer = Timer(timeInterval: delay, repeats: false) { _ in MainActor.assumeIsolated { fire() } }
    RunLoop.main.add(timer, forMode: .common)
    return { timer.invalidate() }
  }
  /// Sends one `tick` to the page.
  var tick: () -> Void = {}
  /// True while Glance shows the page; false cancels the armed deadline.
  var active = false { didSet { if !active { stop() } } }
  private var cancel: (() -> Void)?
  private(set) var armedFor: UInt64?
  /// The page's next deadline (Unix ms; nil: nothing changes on its own).
  func accept(_ deadline: UInt64?) {
    stop()
    guard active, let deadline else { return }
    armedFor = deadline
    let current = now()
    let delay = deadline > current ? Double(deadline - current) / 1000 : 0
    // A deadline already past is answered after a short pause, so a page reporting it again never spins.
    cancel = arm(max(delay, 0.25)) { [weak self] in
      guard let self, self.active, self.armedFor == deadline else { return }
      self.cancel = nil; self.armedFor = nil
      self.tick()
    }
  }
  func stop() { cancel?(); cancel = nil; armedFor = nil }
}

@MainActor private final class TEGlanceMessageProxy: NSObject, WKScriptMessageHandler {
  weak var owner: TEGlancePage?
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    owner?.receive(message)
  }
}

/// D695 / spec 1.3: the Glance form of the TE page (`?skin=te&form=glance`, #1716) in the native Glance panel. The same
/// verified bundle, bridge contract (v2) and engine replies as the Deck page (`CockpitWindowController`), without the
/// Deck's window, shell motion, plugins or freshness ticks: Glance is brief, and it is fed again at every open.
@MainActor public final class TEGlancePage: NSObject, CockpitGlancePage, WKNavigationDelegate, WKUIDelegate {
  public static let size = CGSize(width: 352, height: 396)
  public let bridge: CockpitBridgeState
  private let bundle: VerifiedCockpitBundle
  private var appearance: CockpitAppearance
  private var scope = "all", range: CockpitRange = .initial
  private var offersDeck = false
  public private(set) var shown = false
  private var news: [CockpitNewsItem] = []
  private var seen: [String]?
  private var detected: (tools: [CockpitDetectedTool], idle: Bool)?
  private let web: CockpitWebView
  private let proxy: TEGlanceMessageProxy
  private var loadStarted = false, pageLoadStarted = false, ending = false
  private struct Outbound { let code: String, raw: String, receipt: DeliveryTrace.DisplayReceipt?, done: (@MainActor (Bool) -> Void)? }
  private var outbox: [Outbound] = []
  private var sending = false
  private var clearWaiters: [CheckedContinuation<Void, Never>] = []
  private var clearDeadline: Task<Void, Never>?
  let freshness: TEGlanceFreshness
  public var onReady: (() -> Void)?
  public var onRendered: (() -> Void)?
  private var deliveryDisplayTrace: DeliveryTrace.DisplayReceipt?
  public var onIntent: ((CockpitIntent) -> Void)?
  public var onClosed: (() -> Void)?
  public var view: NSView { web }
  public var queryTicket: CockpitQueryTicket? { ending ? nil : bridge.queryTicket }
  public var takesEscape: Bool { shown && !ending && bridge.ready && !bridge.blocked }
  #if MODELPLAN_TEST_ONLY_SPI
  public var verificationWebView: WKWebView { web }
  #endif

  var pageURL: URL {
    URL(string: "modelplan-cockpit://bundle/index.html?pageId=\(bridge.pageID.uuidString)&skin=te&form=glance")!
  }

  public init(bundle: VerifiedCockpitBundle, context: CockpitEngineContext, appearance: CockpitAppearance) {
    self.bundle = bundle
    self.appearance = appearance
    let state = CockpitBridgeState(context: context)
    state.admitsGlanceActions = true
    bridge = state
    let messages = TEGlanceMessageProxy()
    proxy = messages
    freshness = TEGlanceFreshness()
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
    config.userContentController.add(messages, name: "cockpit")
    // Keep the browser's Glance styling available to browser previews. In the native page the hull
    // and key cast shadows come from the Deck shader below WebKit, including the softened hull edge.
    config.userContentController.addUserScript(WKUserScript(source: """
      const nativePlate = new CSSStyleSheet();
      nativePlate.replaceSync(`
        #cockpit.te-deck[data-form=glance] { background:none; box-shadow:none }
        #cockpit.te-deck[data-form=glance] > :is(.te-chassis,.te-face) { display:none }
        #cockpit.te-deck[data-form=glance] > .te-key {
          box-shadow:inset 0 calc(-1 * var(--te-key-lip-depth)) 0 var(--te-key-lip),
            inset 0 var(--te-key-highlight-depth) 0 var(--te-key-highlight)
        }
        #cockpit.te-deck[data-form=glance] > .te-key[data-down=true] {
          box-shadow:inset 0 -1px 0 var(--te-key-lip), inset 0 1px 1px rgba(0,0,0,.12)
        }
      `);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, nativePlate];
      """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    web = CockpitWebView(frame: CGRect(origin: .zero, size: Self.size), configuration: config)
    super.init()
    proxy.owner = self
    // The native plate (spec 5) is drawn under the page; the page paints no backing of its own (CKP-SHELL-25).
    web.setValue(false, forKey: "drawsBackground")
    web.underPageBackgroundColor = .clear
    web.autoresizingMask = [.width, .height]
    web.allowsBackForwardNavigationGestures = false
    web.navigationDelegate = self
    web.uiDelegate = self
    web.setAccessibilityIdentifier("te.glance.page")
    freshness.tick = { [weak self] in self?.sendTick() }
  }
  private func sendTick() {
    guard shown, !ending, let raw = try? bridge.tick(nowUnixMs: freshness.now(), reason: .deadline) else { return }
    send(raw)
  }

  private var shell: CockpitShellState {
    CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall, scope: scope, range: range)
  }

  public func load() {
    guard !loadStarted, !ending else { return }
    loadStarted = true
    web.load(URLRequest(url: pageURL))
  }

  public func present(_ shown: Bool, offersDeck: Bool) {
    guard !ending else { return }
    let wasShown = self.shown
    self.shown = shown
    freshness.active = shown
    if shown { self.offersDeck = offersDeck; load() }
    guard bridge.ready, !bridge.blocked else { return }
    if shown {
      sendPresentation()
    } else if wasShown {
      sendVisibility()
      // Block the old ticket immediately, even if another open or a new engine context arrives before the receipt.
      enqueueClear(adopting: bridge.context)
    }
  }

  private func sendPresentation() {
    if let raw = try? bridge.setAppearance(appearance) { send(raw) }
    if let raw = try? bridge.news(news) { send(raw) }
    if let seen, let raw = try? bridge.seen(seen) { send(raw) }
    sendDetected()
    sendVisibility()
    if let raw = try? bridge.glance(offersDeck: offersDeck) { send(raw) }
  }

  private func sendVisibility() {
    let value = CockpitVisibility(visible: shown, occluded: !shown, key: shown)
    if let raw = try? bridge.setVisibility(value) { send(raw) }
  }

  public func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    display(data, ticket: ticket, trace: nil)
  }
  public func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?) {
    guard shown, !ending, ticket == bridge.queryTicket, let raw = try? bridge.display(data, ticket: ticket) else { return }
    deliveryDisplayTrace = trace
    send(raw, receipt: trace)
  }

  public func updateAppearance(_ appearance: CockpitAppearance) {
    self.appearance = appearance
    guard bridge.ready, !bridge.blocked, let raw = try? bridge.setAppearance(appearance) else { return }
    send(raw)
  }
  public func updateScope(_ key: String) {
    guard CockpitMemberScopes.isValidKey(key), key != scope else { return }
    scope = key
    guard bridge.ready, !bridge.blocked, let raw = try? bridge.setShell(shell) else { return }
    send(raw)
  }
  public func updateRange(_ value: CockpitRange) {
    guard value != range else { return }
    range = value
    guard bridge.ready, !bridge.blocked, let raw = try? bridge.setShell(shell) else { return }
    send(raw)
  }
  public func setNews(_ items: [CockpitNewsItem]) {
    news = items
    guard shown, !ending, let raw = try? bridge.news(items) else { return }
    send(raw)
  }
  public func setSeen(_ ids: [String]) {
    seen = ids
    guard shown, !ending, let raw = try? bridge.seen(ids) else { return }
    send(raw)
  }
  public func setDetected(_ tools: [CockpitDetectedTool], idle: Bool) {
    detected = (tools.filter(\.isValidForPage), idle)
    sendDetected()
  }
  private func sendDetected() {
    guard shown, !ending, let detected, let raw = try? bridge.detected(detected.tools, idle: detected.idle) else { return }
    send(raw)
  }

  /// Hides synchronously; returns after the page's cleared receipt, or after the page is gone (a refused clear, a page
  /// that never loaded, or no receipt within 2 s disposes it).
  public func clearPrivateViews(adopting context: CockpitEngineContext?) async {
    guard !ending else { return }
    await withCheckedContinuation { continuation in
      clearWaiters.append(continuation)
      enqueueClear(adopting: context)
    }
  }
  private func enqueueClear(adopting context: CockpitEngineContext?) {
    guard bridge.ready, let raw = try? bridge.clear(adopting: context) else { discard(); return }
    clearDeadline?.cancel()
    clearDeadline = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: .seconds(2)) } catch { return }
      self?.discard()
    }
    send(raw, clear: true) { [weak self] accepted in if !accepted { self?.discard() } }
  }

  public func discard() {
    guard !ending else { return }
    ending = true
    shown = false
    freshness.active = false
    clearDeadline?.cancel(); clearDeadline = nil
    let undelivered = outbox; outbox.removeAll()
    for message in undelivered { message.receipt?.abandoned(.dropped) }
    if let raw = bridge.unload() {
      web.callAsyncJavaScript("if(window.modelPlanCockpit)window.modelPlanCockpit.receive(raw)", arguments: ["raw": raw],
                              in: nil, in: .page, completionHandler: nil)
    }
    web.configuration.userContentController.removeScriptMessageHandler(forName: "cockpit")
    web.stopLoading()
    web.navigationDelegate = nil; web.uiDelegate = nil
    web.removeFromSuperview()
    let waiters = clearWaiters; clearWaiters.removeAll()
    for waiter in waiters { waiter.resume() }
    onClosed?()
  }

  // MARK: delivery

  /// One message at a time, in host sequence order (the page refuses an older sequence).
  private func send(_ raw: String, clear: Bool = false, bootstrap: Bool = false, receipt: DeliveryTrace.DisplayReceipt? = nil,
                    done: (@MainActor (Bool) -> Void)? = nil) {
    guard !ending else { receipt?.abandoned(.dropped); done?(false); return }
    let call = clear ? "clear" : "receive"
    let code = (bootstrap ? "await import('modelplan-cockpit://bundle/src/main.js');" : "")
      + "if(!window.modelPlanCockpit)return 'missing';return window.modelPlanCockpit.\(call)(raw)===true?'accepted':'rejected'"
    outbox.append(Outbound(code: code, raw: raw, receipt: receipt, done: done))
    receipt?.installed()
    pump()
  }
  private func pump() {
    guard !sending, !ending, !outbox.isEmpty else { return }
    let next = outbox.removeFirst()
    sending = true
    web.callAsyncJavaScript(next.code, arguments: ["raw": next.raw], in: nil, in: .page) { [weak self] result in
      Task { @MainActor in
        let outcome: CockpitDeliveryResult
        switch result {
        case .success(let value):
          switch value as? String {
          case "accepted": outcome = .accepted
          case "missing": outcome = .missing
          default: outcome = .rejected
          }
        case .failure: outcome = .failed
        }
        next.receipt?.delivered(outcome)
        guard let self else { return }
        self.sending = false
        next.done?(outcome == .accepted)
        self.pump()
      }
    }
  }

  fileprivate func receive(_ message: WKScriptMessage) {
    guard !ending, message.webView === web, message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.protocol == "modelplan-cockpit",
      message.frameInfo.securityOrigin.host == "bundle", message.frameInfo.securityOrigin.port == 0,
      message.frameInfo.request.url == pageURL, web.url == pageURL, let raw = message.body as? String,
      let receipt = try? bridge.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
    else { return }
    switch receipt {
    case .ready:
      if shown { sendPresentation() }
      onReady?()
    case .cleared:
      clearDeadline?.cancel(); clearDeadline = nil
      let waiters = clearWaiters; clearWaiters.removeAll()
      for waiter in waiters { waiter.resume() }
      // A Glance shown again while its hide clear was in flight is fed now (the clear kept the same context).
      if shown, bridge.queryTicket != nil {
        sendPresentation()
        onReady?()
      }
    case .rendered:
      let trace = deliveryDisplayTrace
      deliveryDisplayTrace = nil
      trace?.rendered()
      if let buffered = bridge.takeBufferedDeadline() { freshness.accept(buffered.value) }
      onRendered?()
    case .action(let intent):
      onIntent?(intent)
    case .nextDeadline(let value), .answerDeadline(let value), .unsolicitedDeadline(let value):
      // #1756: readings age on their own deadlines while Glance stays open (the renderer moves only on a tick).
      freshness.accept(value)
    case .deadlinePending:
      // An early report for a display not yet rendered; the bridge hands it over with the rendered receipt.
      break
    }
  }

  // MARK: navigation

  public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let allowed = CockpitNavigationPolicy.allows(
      isMainFrame: navigationAction.targetFrame?.isMainFrame == true, url: navigationAction.request.url,
      pageURL: pageURL, type: navigationAction.navigationType, alreadyLoaded: pageLoadStarted)
    if allowed { pageLoadStarted = true }
    decisionHandler(allowed ? .allow : .cancel)
  }
  public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                      for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView.url == pageURL, let raw = try? bridge.load(appearance, shell: shell) else { discard(); return }
    send(raw, bootstrap: true) { [weak self] accepted in if !accepted { self?.discard() } }
  }
  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { discard() }
  public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { discard() }
  public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    discard()
  }
}
