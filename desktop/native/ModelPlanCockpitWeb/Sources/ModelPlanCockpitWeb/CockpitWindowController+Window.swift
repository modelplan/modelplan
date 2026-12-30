// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  /// G3-102 (build 14e): a detached cockpit is an ordinary window, so other apps can cover it; only the attached
  /// one (under the menu-bar icon, under the widget, D49) floats. #2624: the TE Deck stays open when another window is
  /// used, so it is an ordinary window at every place; floating, it would lie over the user's work.
  public static func level(detached: Bool, te: Bool = false) -> NSWindow.Level { detached || te ? .normal : panelLevel }
  /// Native-shell spec item 3 (Maccy `FloatingPanel`, CodexBar `SettingsWindowStageBehavior`, Pulse panel): the attached
  /// cockpit opens on the active Space, over another app's full-screen Space, and stays out of Cmd-` and the window
  /// cycle. A detached one is an ordinary window (#908): the default behaviour. Never `.canJoinAllSpaces`, which
  /// excludes `.moveToActiveSpace`; always assigned whole, so a stale mask cannot survive. #2624: a dragged TE Deck too
  /// opens above another app's full screen instead of switching away from it.
  public static func collectionBehavior(detached: Bool, te: Bool = false) -> NSWindow.CollectionBehavior {
    detached ? (te ? [.moveToActiveSpace, .fullScreenAuxiliary] : []) : [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
  }
  public var hasNativeDeck: Bool { deck != nil }
  /// Spec item 4: the window counts for the Dock icon only while detached.
  public var detachedPresence: (visible: Bool, miniaturized: Bool) {
    guard let window, shellSession.detached, !ending, !closing else { return (false, false) }
    return (window.isVisible && !window.isMiniaturized, window.isMiniaturized)
  }
  /// Spec item 1: a suppression the host holds (a widget carry, an activation-policy flip).
  public func holdDismissal(_ suppression: DismissalSuppression) -> DismissalHold { dismissal.hold(suppression) }
  public func suppressDismissal(_ suppression: DismissalSuppression, forMilliseconds duration: UInt64) {
    dismissal.hold(suppression, forMilliseconds: duration)
  }
  func dismissalNow() -> UInt64 {
    if let dismissalClock { return dismissalClock() }
    #if MODELPLAN_TEST_ONLY_SPI
    if let clock = verificationNoWindowClock { return clock() }
    #endif
    return DismissalFunnel.uptimeMilliseconds()
  }
  /// Spec items 1 and 3: level, collection behaviour and the dismissal arming follow the attachment together, so
  /// they never diverge (the #908 class of bug: one state split over several writes).
  func applyPresentationTraits() {
    let detached = shellSession.detached
    if let window {
      let level = Self.level(detached: detached, te: usesTE), behavior = Self.collectionBehavior(detached: detached, te: usesTE)
      if window.level != level { window.level = level }
      if window.collectionBehavior != behavior { window.collectionBehavior = behavior }
    }
    // A widget press left over from before (its release never reached us) does not decide anything after this.
    // #2624: a press elsewhere, another app or another window never closes the TE Deck.
    if detached || usesTE || !shown || ending || closing { if dismissal.isArmed { dismissal.disarm(); endWidgetPress() } }
    else if !dismissal.isArmed { endWidgetPress(); dismissal.rearm() }
  }
  var usesTE: Bool { bundle.edition == "official" && appearance.skin.usesTE }
  func displayTheme(_ value: CockpitAppearance) -> CockpitAppearance.Theme {
    Self.displayTheme(value, bundle: bundle)
  }
  static func displayTheme(_ value: CockpitAppearance, bundle: VerifiedCockpitBundle) -> CockpitAppearance.Theme {
    guard bundle.edition == "official", value.skin.usesTE else { return CockpitDayPolicy.resolve(value.theme) }
    return value.skin.teTheme(systemIsDark: NSApplication.shared.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
  }
  private static func animateOpacity(of window: NSWindow, to alpha: CGFloat) {
    window.animator().alphaValue = alpha
    (window as? CockpitPanel)?.deckShadow?.animator().alphaValue = alpha
  }

  func beginArrival(_ arrival: TEDeckArrival, in panel: NSWindow) -> CGRect {
    let destination = panel.frame
    if arrival.offset != .zero {
      panel.setFrame(destination.offsetBy(dx: arrival.offset.x, dy: arrival.offset.y), display: false)
    }
    return destination
  }

  /// Drive the visible panel and its shadow together. An animator proxy exposes the end value,
  /// and starting the animation on an ordered-out panel can spend the entrance before it is visible.
  private func animateArrival(_ arrival: TEDeckArrival, in panel: NSWindow, to destination: CGRect,
                              closing: Bool = false, duration: TimeInterval? = nil, done: @escaping @MainActor () -> Void) {
    let reversing = arriving
    let start = (frame: panel.frame, opacity: panel.alphaValue)
    let end = closing ? Self.arrivalFrame(arrival, destination: destination, time: 0) : (frame: destination, opacity: CGFloat(1))
    activeArrival = (arrival, destination, closing)
    runMotion(duration ?? arrival.duration, step: { [weak self, weak panel] time in
      guard let panel else { return }
      let state = reversing
        ? Self.reversalFrame(from: start, to: end, time: time, closing: closing, reduced: arrival.reduced)
        : Self.arrivalFrame(arrival, destination: destination, time: time)
      if state.frame.origin != panel.frame.origin {
        panel.setFrameOrigin(state.frame.origin)
      }
      panel.alphaValue = state.opacity
      #if MODELPLAN_TEST_ONLY_SPI
      self?.verificationArrivalFrame?(panel)
      #endif
    }, done: { [weak self] in
      self?.activeArrival = nil
      arrival.finished?()
      done()
    })
  }

  static func arrivalFrame(_ arrival: TEDeckArrival, destination: CGRect, time: CGFloat) -> (frame: CGRect, opacity: CGFloat) {
    let progress = arrival.reduced ? time : arrivalProgress(time)
    let frame = destination.offsetBy(dx: arrival.offset.x * (1 - progress), dy: arrival.offset.y * (1 - progress))
    return (frame, progress)
  }

  /// The first write of a reversal uses the actual window, including any rounding by AppKit.
  private static func reversalFrame(from start: (frame: CGRect, opacity: CGFloat), to end: (frame: CGRect, opacity: CGFloat),
                                    time: CGFloat, closing: Bool, reduced: Bool) -> (frame: CGRect, opacity: CGFloat) {
    if time == 0 { return start }
    if time == 1 { return end }
    let progress = reduced ? time : closing ? curve(time, 0.4, 0, 1) : arrivalProgress(time)
    let frame = start.frame.offsetBy(dx: (end.frame.minX - start.frame.minX) * progress,
                                     dy: (end.frame.minY - start.frame.minY) * progress)
    return (frame, start.opacity + (end.opacity - start.opacity) * progress)
  }

  /// The approved open curve (.3, .4, .15, 1). Solve the time axis before reading the opacity axis.
  static func arrivalProgress(_ time: CGFloat) -> CGFloat {
    curve(time, 0.3, 0.4, 0.15)
  }

  private static func curve(_ time: CGFloat, _ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat) -> CGFloat {
    guard time > 0, time < 1 else { return time }
    func axis(_ first: CGFloat, _ second: CGFloat, _ t: CGFloat) -> CGFloat {
      let u = 1 - t
      return 3 * first * t * u * u + 3 * second * t * t * u + t * t * t
    }
    var low: CGFloat = 0, high: CGFloat = 1
    for _ in 0..<24 {
      let mid = (low + high) / 2
      if axis(x1, x2, mid) < time { low = mid } else { high = mid }
    }
    return axis(y1, 1, (low + high) / 2)
  }

  public func prewarm() {
    guard web == nil, !bridge.disposed, !ending else { return }
    build()
  }
  public func open() {
    // P2-50 rule 3: an open that waits for the kept page's clear keeps Glance's frame for then.
    if freezeInProgress { reopenAfterFreeze = true; reopenGlance = shellSession.nextGlance; return }
    let arrival = usesTE ? shellSession.nextArrival : nil
    shellSession.nextArrival = nil
    if pendingEntrance != nil, let panel = window {
      // Keep the original deadline. A second entry can bring the window forward or
      // supply a new arrival, but cannot make a transparent panel visible.
      shellSession.nextGlance = nil
      if let arrival, let pending = pendingEntrance {
        panel.setFrame(pending.destination, display: false)
        let destination = beginArrival(arrival, in: panel)
        pendingEntrance?.arrival = arrival
        pendingEntrance?.destination = destination
        pending.arrival?.finished?()
      }
      bringToFront(panel)
      lastVisibility = nil; visibilityChanged()
      return
    }
    // G3-123: an open during a running entrance (fade) continues that transition's clock.
    if closing || fadeEntranceTiming == nil {
      transitionTiming.beginOpen(requestedAt: CockpitTimingLog.clickAt)
      timing(transitionTiming.openStage("window-start"))
    }
    let wasVisible = isVisibleToUser
    let wasClosing = closing
    closeTask?.cancel(); closeTask = nil
    if openedAt == nil { openedAt = ProcessInfo.processInfo.systemUptime }
    if web == nil, !bridge.disposed, !ending { build() }
    guard let panel = window else { return }
    // P2-50: a closed panel's place is decided once, here (records per display, Glance's growth); an open one only comes
    // forward. One taken back from its close by Glance's expand still grows from Glance (rule 3); the place it was leaving
    // stays its record.
    let samePlace = activeArrival?.closing == true && arrival?.target == activeArrival?.plan.target
    let regrown = shown && wasClosing && shellSession.nextGlance != nil && !samePlace
    // Asked for on another display while its close still runs, it opens at that display's place: the record there, else
    // under the mark. The place it was leaving stays its record.
    let moved = shown && wasClosing && !regrown
      && windowLayout.clickDisplay().map { windowLayout.recordKey(of: $0) != windowLayout.recordKey(placed: panel.frame) } == true
    // A press on the same place takes the closing Deck back from its last visible frame.
    let resume = activeArrival?.closing == true && !regrown && !moved
    if wasClosing && !resume && arriving { stopMotion() }
    if regrown || moved { leavePlace(panel.frame) }
    if !shown || regrown || moved { prepareOpenPlacement() } else { shellSession.nextGlance = nil }
    // G3-102: a page built or warmed while the shared session had another attachment opens at the session's level.
    panel.level = Self.level(detached: shellSession.detached, te: usesTE)
    panel.collectionBehavior = Self.collectionBehavior(detached: shellSession.detached, te: usesTE)
    health.resume()
    guard shown else {
      shown = true; awaitingShown = true; rendersSinceOpen = 0
      if !bridge.ready { armBootstrapCheck() }
      endWarmPaint(painted: false)
      if let web, web.superview == nil, let root = panel.contentView, let dragRegion {
        if let deck {
          deck.install(web, in: root)
          // The page does not repeat a frame that did not change, so a deck blanked while hidden gets its last one here.
          delivery.hardware.connect(deck)
        }
        else { root.addSubview(web, positioned: .below, relativeTo: dragRegion) }
      }
      applyLayout()
      shellSession.openingDisplay = nil
      // The catalogue may have arrived between a hidden load and the first open.
      if deck != nil && !freshnessHasRendered { publishShellStatus() }
      publishPluginState()
      installOutsideMonitors()
      occlusionReported = false
      beginEntrance(in: panel, arrival: arrival, firstOpen: true)
      guard shown, !ending, !closing else { return }
      onShellChanged?()
      applyPresentationTraits()
      // B6 (owner 11-21): every open re-reads the one Dock presence. An attached open used to leave it alone, so a
      // stale regular policy (a window that left the screen without telling the presence) kept the Dock icon beside
      // the attached cockpit. Only a detached open may bring the app forward.
      onPresenceChanged?(shellSession.detached)
      lastVisibility = nil; visibilityChanged()
      #if MODELPLAN_TEST_ONLY_SPI
        if let web { verificationDidOpen?(web, panel) }
      #endif
      return
    }
    if wasClosing && !resume {
      // Reopening cancels the fade and restores the layout frame.
      NSAnimationContext.runAnimationGroup { context in
        context.duration = arrival.map { max(0.4 * $0.duration, $0.duration * Double(1 - panel.alphaValue)) } ?? 0
        Self.animateOpacity(of: panel, to: 1)
        panel.animator().setFrame(panel.frame, display: false)
      }
      applyLayout()
      shellSession.openingDisplay = nil
      if regrown || moved { onShellChanged?() }
    }
    // D204: an open brings the cockpit in front (a detached one where it is); an unseen attached one is laid out again.
    if !wasVisible, !wasClosing, !shellSession.detached, !arriving { applyLayout() }
    if !wasClosing, !wasVisible, deck != nil {
      finishMotion()
      fadeEntranceTiming = nil
      beginEntrance(in: panel, arrival: arrival, firstOpen: false)
      lastVisibility = nil; visibilityChanged()
      return
    }
    if let plan = arrival ?? activeArrival?.plan, resume || (arrival != nil && !wasClosing) {
      let destination: CGRect
      let duration: TimeInterval
      if let motion = activeArrival {
        if arrival != nil { motion.plan.finished?() }
        destination = motion.destination
        duration = plan.duration * max(0.4, Double(1 - panel.alphaValue))
      } else {
        finishMotion()
        destination = beginArrival(plan, in: panel)
        panel.alphaValue = 0
        duration = plan.duration
      }
      bringToFront(panel)
      animateArrival(plan, in: panel, to: destination, duration: duration) { [weak self] in
        guard let self, !self.ending else { return }
        self.timing(self.transitionTiming.openStage("animation-complete"))
      }
    } else {
      if let arrival { arrival.finished?() }
      else if !arriving { panel.alphaValue = 1 }
      bringToFront(panel)
    }
    timing(transitionTiming.openStage("window-visible"))
    // A new arrival reports completion from the last tick, after the panel has reached its place.
    fadeEntranceTiming = nil
    if !arriving { timing(transitionTiming.openStage("animation-complete")) }
    applyPresentationTraits()
    // A panel grown from Glance may have left a detached place: the Dock presence follows it back.
    if shellSession.detached || regrown || moved { onPresenceChanged?(shellSession.detached) }
    lastVisibility = nil; visibilityChanged()
  }
  private func beginEntrance(in panel: NSWindow, arrival: TEDeckArrival?, firstOpen: Bool) {
    let destination = arrival.map { beginArrival($0, in: panel) } ?? panel.frame
    guard let deck else {
      panel.alphaValue = arrival == nil && appearance.reduceMotion ? 1 : 0
      orderFrontActivated(panel)
      show(panel, arrival: arrival, destination: destination)
      return
    }
    panel.alphaValue = 0
    let id = UUID()
    let deadline = ContinuousClock.now + .milliseconds(150)
    let timeout = Task { @MainActor [weak self] in
      do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
      self?.releaseEntrance(id, timedOut: true)
    }
    pendingEntrance = (id, arrival, destination, timeout)
    if firstOpen { orderFrontActivated(panel) } else { bringToFront(panel) }
    guard pendingEntrance?.id == id else { return }
    deck.requestFirstFrame { [weak self] in self?.releaseEntrance(id, timedOut: false) }
  }

  private func releaseEntrance(_ id: UUID, timedOut: Bool) {
    guard let pending = pendingEntrance, pending.id == id, shown, !ending, !closing, let panel = window else { return }
    pendingEntrance = nil
    pending.timeout.cancel()
    deck?.cancelFirstFrame()
    if timedOut { timing(transitionTiming.openStage("first-frame-timeout")) }
    show(panel, arrival: pending.arrival, destination: pending.destination)
  }

  func cancelPendingEntrance() {
    guard let pending = pendingEntrance else { return }
    pendingEntrance = nil
    pending.timeout.cancel()
    deck?.cancelFirstFrame()
    pending.arrival?.finished?()
  }

  private func show(_ panel: NSWindow, arrival: TEDeckArrival?, destination: CGRect) {
    let fadeIn = arrival != nil || !appearance.reduceMotion
    if !fadeIn && panel.alphaValue != 1 { panel.alphaValue = 1 }
    timing(transitionTiming.openStage("window-visible"))
    if fadeIn {
      fadeEntranceTimingCount += 1
      let fade = fadeEntranceTimingCount
      fadeEntranceTiming = fade
      let complete: @MainActor () -> Void = { [weak self] in
        guard let self, self.fadeEntranceTiming == fade else { return }
        self.fadeEntranceTiming = nil
        guard !self.closing, !self.ending else { return }
        self.timing(self.transitionTiming.openStage("animation-complete"))
      }
      if let arrival {
        animateArrival(arrival, in: panel, to: destination, done: complete)
      } else {
        NSAnimationContext.runAnimationGroup({ context in
          context.duration = Self.openFade
          Self.animateOpacity(of: panel, to: 1)
        }, completionHandler: { Task { @MainActor in complete() } })
      }
    } else {
      timing(transitionTiming.openStage("animation-complete"))
    }
    #if MODELPLAN_TEST_ONLY_SPI
      verificationEntrance?(fadeIn ? "fade" : "instant")
    #endif
  }

  /// D204: whether the user can see the cockpit: shown and not closing, ordered in, not minimised, on the active Space
  /// and not fully covered (a partly covered window is visible), with the app not hidden. An open of an attached
  /// cockpit the user cannot see lays it out again under the icon of the display asked on before it comes in front.
  public var isVisibleToUser: Bool {
    guard shown, !ending, !closing, pendingEntrance == nil, let window else { return false }
    return CockpitUserVisibility(onScreen: window.isVisible, miniaturized: window.isMiniaturized, onActiveSpace: window.isOnActiveSpace,
      occluded: occlusionReported && !ignoresDesktopOcclusion && !window.occlusionState.contains(.visible), appHidden: NSApp.isHidden).visible
  }
  /// macrevb-1742-1: a close is running (or the window is being torn down): it is not "still opening" for the entry router.
  /// With Reduce Motion, or once the animation has run, the same close goes on while the kept page is cleared; until an
  /// open asks for the page again that is still a close.
  public var isClosing: Bool { ending || (closeCanBeUndone && !reopenAfterFreeze) }
  public var isClearingAfterClose: Bool { freezeInProgress && !ending }
  /// Repeated opens must still reach the kept page synchronously while its clear is outstanding.
  public var closeCanBeUndone: Bool { !ending && (closing || freezeInProgress) }
  /// D204: off the Dock if minimised, and onto the current Space without switching the user to the window's own Space.
  func bringToFront(_ panel: NSWindow) {
    activateForFront()
    if panel.isMiniaturized { panel.deminiaturize(nil) }
    occlusionReported = false
    let behavior = panel.collectionBehavior
    if !panel.isOnActiveSpace, !behavior.contains(.canJoinAllSpaces) {
      // Ordered in with this behaviour the window moves to the active Space; the old behaviour is restored after.
      panel.collectionBehavior = behavior.union(.moveToActiveSpace)
      panel.makeKeyAndOrderFront(nil)
      panel.collectionBehavior = behavior
    } else { panel.makeKeyAndOrderFront(nil) }
  }
  private func build() {
    // A TE request must never fall back to the retired renderer when the bundle lacks the Deck assets.
    guard !appearance.skin.usesTE || bundle.edition == "official" else {
      fail(.unsupportedPageContract)
      return
    }
    if openedAt == nil { openedAt = ProcessInfo.processInfo.systemUptime }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    #if MODELPLAN_TEST_ONLY_SPI
    let scheme = BundleScheme(bundle, observed: verificationResource)
    #else
    let scheme = BundleScheme(bundle)
    #endif
    // WebKit calls the handler on the main thread, and before the navigation failure that follows it, so the cause is
    // the bundle's, not a generic navigation failure (G3-95).
    scheme.failed = { [weak self] in MainActor.assumeIsolated { self?.fail(.bundleResource) } }
    config.setURLSchemeHandler(scheme, forURLScheme: "modelplan-cockpit")
    proxy.owner = self
    config.userContentController.add(proxy, name: "cockpit")
    // D644: the porthole's own channel carries only public scene data (porthole-live.ts); it never reaches the bridge.
    if !usesTE {
      let bundle = self.bundle
      let portholeHost = PortholeLiveHost(
        fleet: { try? bundle.resource(path: "runtime/porthole-3d/porthole-fleet.bin") },
        atlas: { try? bundle.resource(path: "assets/art/rockets/\($0.atlas)-256.webp") },
        backplate: { try? bundle.resource(path: $0) })
      porthole?.discard(); porthole = portholeHost
      portholeProxy.owner = self
      config.userContentController.add(portholeProxy, name: "porthole")
    }
    #if MODELPLAN_TEST_ONLY_SPI
      configureVerification?(config)
    #endif
    let view = CockpitWebView(frame: .zero, configuration: config)
    view.menuProvider = { [weak self] in self?.contextMenu() }
    view.pageOwnsContextClick = { [weak self] point, answer in
      guard let self else { answer(false); return }
      self.pluginKeyAt(point, answer)
    }
    menuTarget.fire = { [weak self] in self?.toggleAttachment() }
    // Owner review 11-08 / CKP-SHELL-25: only the hull and canopy are drawn; the web view paints no backing of its
    // own, so the clear panel shows the desktop around the transparent page. `CockpitWebView.isOpaque` being false is
    // not enough: WKWebView on macOS still paints its opaque backing unless `drawsBackground` is false (hosted
    // macos-15 U11 showed opaque corners without it), and AppKit has no public equivalent.
    view.setValue(false, forKey: "drawsBackground")
    view.underPageBackgroundColor = .clear
    pageLoadStarted = false
    // The initial v2 load applies appearance and shell before a page can paint.
    view.isHidden = true
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsBackForwardNavigationGestures = false
    let panel = CockpitPanel(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
    panel.isOpaque = false; panel.backgroundColor = .clear
    panel.hasShadow = false; panel.level = Self.level(detached: shellSession.detached, te: usesTE); panel.hidesOnDeactivate = false
    panel.alphaValue = 0
    panel.collectionBehavior = Self.collectionBehavior(detached: shellSession.detached, te: usesTE)
    panel.appearance = NSAppearance(named: .darkAqua)
    panel.title = "ModelPlan"
    panel.isReleasedWhenClosed = false
    panel.delegate = self
    // D510: Minimize / Command-M is the close control's gesture, never a miniaturize.
    panel.onHideRequest = { [weak self] in
      guard let self, !self.deckInputOwned else { return }
      if !self.closedThroughEntry() { self.requestClose() }
    }
    // F05: Command-W is the page's close gesture; a page that cannot take keys (loading, or blocked by a clear while the
    // engine restarts) never sees it, so the window closes it then.
    panel.onCloseKey = { [weak self] in
      guard let self, self.shown || self.reopenAfterFreeze, !self.ending, self.bridge.blocked else { return false }
      self.requestClose(); return true
    }
    panel.reachApplies = { [weak self] in self?.shellSession.detached == true } // D635: the attached cockpit keeps its constraint
    let root = NSView(frame: .zero)
    if usesTE, let mount = makeNativeDeck?(appearance) {
      deck = mount
      mount.install(view, in: root)
      mount.nextPointer = { [weak self] in self?.delivery.hardware.nextPointerGen() ?? 0 }
      panel.routeHardwareScroll = { [weak mount] in mount?.routeScroll($0) }
      panel.routeHardwareKey = { [weak mount] in mount?.routeKey($0) ?? false }
      panel.deckInputOwned = { [weak self] in self?.deckInputOwned == true }
      panel.onOwnedClose = { [weak self] in self?.closeThroughInputOwner() }
      delivery.hardware.connect(mount)
    } else {
      root.addSubview(view)
    }
    let drag = CockpitWindowDragArea(frame: .zero)
    drag.deck = deck as? NSView
    drag.systemMoves = { [weak self] in self?.usesTE == true && self?.dragStart?.detached == true }
    panel.onDragEscape = { [weak drag] in drag?.escape() ?? false }
    drag.inputOwned = { [weak self] in self?.deckInputOwned == true }
    drag.event = { [weak self] phase, point in
      self?.titleDrag(phase, point: point)
      self?.moveDeckLight(phase == .began ? .settle : nil)
    }
    drag.systemMoved = { [weak self] in self?.moveDeckLight() }
    drag.contextMenu = { [weak view] event in view?.rightMouseDown(with: event) }
    root.addSubview(drag); dragRegion = drag
    porthole?.attach(web: view, root: root)
    panel.contentView = root
    self.window = panel
    web = view
    let center = NotificationCenter.default
    for name in [
      NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification,
      NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification,
      NSWindow.didDeminiaturizeNotification,
    ] {
      observers.append(
        center.addObserver(forName: name, object: panel, queue: .main) { [weak self] _ in
          Task { @MainActor in
            if name == NSWindow.didResignKeyNotification { self?.cancelDrag() }
            self?.visibilityChanged()
            if name == NSWindow.didMiniaturizeNotification || name == NSWindow.didDeminiaturizeNotification { self?.onPresenceChanged?(false) }
          }
        })
    }
    for name in [
      NSApplication.didHideNotification, NSApplication.didUnhideNotification,
      NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification,
    ] {
      observers.append(
        center.addObserver(forName: name, object: NSApplication.shared, queue: .main) {
          [weak self] _ in Task { @MainActor in self?.visibilityChanged() }
        })
    }
    observers.append(center.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: panel, queue: .main) { [weak self] _ in
      Task { @MainActor in self?.occlusionReported = true }
    })
    // Spec item 1: Cmd-Tab away (or any app switch) closes the attached cockpit, as a menu-bar popover does.
    observers.append(center.addObserver(forName: NSApplication.didResignActiveNotification, object: NSApplication.shared, queue: .main) {
      [weak self] _ in MainActor.assumeIsolated {
        guard let self else { return }
        // Walkthrough 11-17: the resign the put back's own policy flip posts is answered by activating again, not a close.
        if self.reactivateAfterPutBack() { return }
        _ = self.dismissal.request(.appResigned)
      }
    })
    // Spec item 1: while one of our menus is tracked (the status menu, this context menu) nothing closes the cockpit.
    observers.append(center.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.menuTracking(began: true) }
    })
    observers.append(center.addObserver(forName: NSMenu.didEndTrackingNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.menuTracking(began: false) }
    })
    if usesTE {
      systemAppearanceObservation = NSApplication.shared.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
        Task { @MainActor in
          guard let self, self.appearance.skin == .teSystem, self.displayTheme(self.appearance) != self.appearance.theme else { return }
          self.updateAppearance(self.appearance)
        }
      }
    }
    if let systemSignals {
      cancelSystemSignals = systemSignals { [weak self] signal in self?.systemSignal(signal) }
      applyLayout()
    } else {
      installOwnSystemObservers(center: center)
    }
    pageLoadTiming = (CockpitTimingLog.now, bundle.servedStats)
    LaunchTimingLog.shared.mark("page-load-start")
    view.load(URLRequest(url: pageURL))
  }
  /// Spec item 2: one signal per OS edge from the app's source. The immediate display pass keeps the cockpit from
  /// hanging in the wrong place; the settled pass reads the final visible frame and icon position.
  func systemSignal(_ signal: CockpitSystemSignal) {
    guard !ending else { return }
    switch signal {
    // Recovery contract: a wait that spanned the sleep or the lock starts over.
    case .wake: grantHealthGrace(); freshnessDriver.notify(.wake)
    case .unlock: grantHealthGrace(); freshnessDriver.notify(.unlock)
    case .clockChanged: freshnessDriver.notify(.clockChange)
    // #2624: a removed display first, as in `installOwnSystemObservers`; a plain layout would forget where the Deck stood.
    case .displaysChanged: cancelDrag(); if !leaveRemovedDisplay() { applyLayout() }
    case .displaysSettled: if dragStart == nil, !leaveRemovedDisplay() { applyLayout() }
    }
  }
  private func menuTracking(began: Bool) {
    if began {
      menuTrackingDepth += 1
      if menuTrackingHold == nil || menuTrackingHold?.isReleased == true { menuTrackingHold = dismissal.hold(.menuTracking) }
    } else {
      menuTrackingDepth = max(0, menuTrackingDepth - 1)
      if menuTrackingDepth == 0 { menuTrackingHold?.release(); menuTrackingHold = nil }
    }
  }
  /// Without the app's source (prewarmed before the lifecycle started, tests): the page's own observers, as before.
  private func installOwnSystemObservers(center: NotificationCenter) {
    let workspaceCenter = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification] {
      let observer = workspaceCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.grantHealthGrace(); self?.freshnessDriver.notify(.wake) }
      }
      freshnessObservers.append((workspaceCenter, observer))
    }
    let distributed = DistributedNotificationCenter.default()
    let unlock = distributed.addObserver(forName: Notification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in
      Task { @MainActor in self?.grantHealthGrace(); self?.freshnessDriver.notify(.unlock) }
    }
    freshnessObservers.append((distributed, unlock))
    let clock = center.addObserver(forName: Notification.Name.NSSystemClockDidChange, object: nil, queue: .main) { [weak self] _ in
      Task { @MainActor in self?.freshnessDriver.notify(.clockChange) }
    }
    freshnessObservers.append((center, clock))
    applyLayout()
    observers.append(center.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
      Task { @MainActor in
        self?.cancelDrag()
        if self?.leaveRemovedDisplay() != true { self?.applyLayout() }
      }
    })
  }
  func suspendDeckInput() {
    if let deck {
      delivery.hardware.pauseInput()
      deck.setInputSuspended(true)
    }
    cancelDrag()
  }

  func suspendForHiddenPage() {
    refreshAfterHiddenDisplay = refreshAfterHiddenDisplay || bridge.hasPendingDisplay || delivery.backlog.display
    delivery.backlog = .init()
    appearanceGate.deferUntilVisible(); cancelAppearanceWait(); delivery.invalidate(); forgetPluginDelivery()
    freshnessDriver.hide(); bridge.cancelDeadlineReports(); pendingFreshnessReason = nil
    receiptWatchdog.cancel(); renderWatchdog.cancel()
    pauseHealth()
  }
  private func hostVisibility() -> CockpitVisibility? {
    #if MODELPLAN_TEST_ONLY_SPI
    if let value = verificationNoWindowVisibility { return value }
    #endif
    guard let window else { return nil }
    var occluded = !window.occlusionState.contains(.visible)
    #if MODELPLAN_TEST_ONLY_SPI
    if verificationIgnoreDesktopOcclusion { occluded = false }
    #endif
    return CockpitVisibility(
      visible: window.isVisible && !window.isMiniaturized && !NSApp.isHidden,
      occluded: occluded, key: windowIsKey(window)
    )
  }
  /// The page's key fact: the panel is the key window of the active app.
  private func windowIsKey(_ window: NSWindow) -> Bool {
    #if MODELPLAN_TEST_ONLY_SPI
    // The test process is never the active app, so the window server never gives the panel key; the seam stands in for
    // both (the attached cockpit is the app's only window and is made key whenever it is ordered front).
    if let verificationApplicationActive { return window.isVisible && verificationApplicationActive() }
    #endif
    return window.isKeyWindow && NSApp.isActive
  }
  /// b9-owner-81: the panel is the key window of the active app (a covered or background detached cockpit is not).
  public var isInFront: Bool { guard let window, shown, !closing, !ending else { return false }; return windowIsKey(window) }
  /// The windows of the CI desktop say nothing about the Deck under test.
  private var ignoresDesktopOcclusion: Bool {
    #if MODELPLAN_TEST_ONLY_SPI
    return verificationIgnoreDesktopOcclusion
    #else
    return false
    #endif
  }
  /// #2624: another window lies over a part of this one. Partly covered is still `isVisibleToUser`, but a press then
  /// brings the Deck to the front instead of closing it.
  public var isOverlapped: Bool {
    guard shown, !ending, !closing, let window, window.isVisible, window.windowNumber > 0 else { return false }
    if ignoresDesktopOcclusion { return false }
    let number = window.windowNumber
    let list = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .optionIncludingWindow, .excludeDesktopElements], CGWindowID(number))
    return Self.overlapped(number, windows: list as? [[String: Any]] ?? [])
  }
  /// `windows` is this window and the ones above it, as the window server lists them. Only ordinary windows count: one on
  /// a higher level (the widget, the Dock, an always-on-top window) stays above the Deck whatever is raised.
  static func overlapped(_ number: Int, windows: [[String: Any]]) -> Bool {
    func bounds(_ info: [String: Any]) -> CGRect? {
      (info[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
    }
    func identity(_ info: [String: Any]) -> Int? { (info[kCGWindowNumber as String] as? NSNumber)?.intValue }
    guard let own = windows.first(where: { identity($0) == number }).flatMap(bounds) else { return false }
    return windows.contains { info in
      guard identity(info) != number, (info[kCGWindowLayer as String] as? NSNumber)?.intValue == NSWindow.Level.normal.rawValue,
            (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0, let other = bounds(info) else { return false }
      // Windows that only touch do not cover each other.
      return other.intersects(own.insetBy(dx: 1, dy: 1))
    }
  }
  var applicationIsActive: Bool {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationApplicationActive { return verificationApplicationActive() }
    #endif
    return NSApp.isActive
  }
  var applicationIsRegular: Bool {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationApplicationRegular { return verificationApplicationRegular() }
    #endif
    return NSApp.activationPolicy() == .regular
  }
  private func activateApplication() {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationActivateApplication { verificationActivateApplication(); return }
    #endif
    // b9-owner-81 (Pulse/CodexBar menu-bar "show window": NSApp.activate(ignoringOtherApps: true) before ordering front):
    // the cooperative `activate()` is refused while another app is frontmost, so a click on the menu bar icon left the
    // cockpit under that app's windows.
    NSApp.activate(ignoringOtherApps: true)
  }
  /// b9-owner-81: the one "show cockpit frontmost" step every open path ends in (the ignition, status icon, card rocket,
  /// menu item and shortcut all reach `open()`): bring the app forward unless the user is switching away.
  private func activateForFront() {
    if !applicationIsActive, !commandKeyHeld, !putBackActivation.userSwitching { activateApplication() }
  }
  private func orderFrontActivated(_ panel: NSWindow) {
    activateForFront()
    panel.makeKeyAndOrderFront(nil)
  }
  /// G3-129 (owner, 11-18): a detached cockpit is a normal window (normal level, not always on top), but the one the
  /// user has just detached comes to the front and is key. Root cause of it dropping behind: the detach lowers the
  /// window from the panel level to `.normal` and flips the app from accessory to regular (spec item 4), and nothing
  /// then ordered it front or made it key. The flip's activation (PulseDockPresence) runs inside the flip, before the
  /// level change, and not at all when the app was already regular; macOS can also deactivate the app for the flip, as
  /// #1033 found for the reverse flip. A normal-level window of an inactive app sits under the front app's windows.
  /// Now the detach (key, menu, or a drag's drop) activates the app unless the user is switching away, orders the window
  /// front and makes it key, and answers a flip's later resign once, as a put back does (`CockpitPutBackActivation`).
  func presentDetached(wasActive: Bool, wasRegular: Bool) {
    guard let window, shown, !closing, !ending, shellSession.detached else { return }
    putBackActivation.arm(wasActive: wasActive, leftRegular: wasRegular != applicationIsRegular, commandHeld: commandKeyHeld,
                          now: dismissalNow(), detached: true)
    if !applicationIsActive, !commandKeyHeld, !putBackActivation.userSwitching { activateApplication() }
    bringToFront(window)
    lastVisibility = nil; visibilityChanged()
  }
  /// Walkthrough 11-17: after a user put back, the presence flip to accessory deactivated the app and the first press
  /// on the page (its Close) was dropped. The app is activated again and the cockpit made key, once for that flip
  /// (macrevd-1033-1: armed only by a real flip, retired when the user switches away). G3-129: the same for a detach's
  /// flip to regular; the recovery acts only while the cockpit keeps the attachment it was armed for.
  @discardableResult func reactivateAfterPutBack() -> Bool {
    let presentable = window?.isVisible == true && shown && !closing && !ending
      && shellSession.detached == putBackActivation.armedDetached
    guard putBackActivation.reactivates(isActive: applicationIsActive, presentable: presentable,
                                        now: dismissalNow()) else { return false }
    activateApplication()
    window?.makeKeyAndOrderFront(nil)
    visibilityChanged()
    return true
  }
  func visibilityChanged() {
    // The alpha-0 warm paint is not a visible cockpit; the page keeps the hidden state it was given.
    guard !ending, !warmPainting, !closing, let value = hostVisibility() else { return }
    // #981 sampling P2: liveness follows the host's window facts before the page is ready too. A hidden unready page
    // accrues nothing; shown again, it gets a fresh grace period and its bootstrap is monitored again. Everything
    // that delivers to the page stays behind the query-ticket guard below.
    let visible = value.visible && !value.occluded
    porthole?.setVisible(visible && shown)
    // Withdraw the actual surface at once, even if WebKit has yet to
    // acknowledge the message that stops its page's motion.
    // b15: a page cleared to an unknown floor while the engine restarts shows its waiting state (no private view is left
    // after the clear receipt) instead of a blank window; any other page without a query ticket stays withdrawn.
    if shown { web?.isHidden = !visible || (bridge.queryTicket == nil && !restartWaitShown) }
    if !visible {
      if shown { suspendDeckInput() }
      if !health.paused { pauseHealth() }
      stopPluginSampling()
    }
    else {
      health.resume()
      if shown, let deck {
        delivery.hardware.resumeAfterTerminations { [weak deck] in deck?.setInputSuspended(false) }
      }
      if shown, !bridge.ready, bootstrapCheck == nil, !health.isWaiting { armBootstrapCheck() }
    }
    guard bridge.queryTicket != nil else { publishWaitingVisibility(value); return }
    guard value != lastVisibility else { return }
    lastVisibility = value
    let retainVisibleSchedule = visible && freshnessDriver.isVisible
    let token = visibilityFence.begin(visible: visible)
    // macrev2-981-4: the host's own facts resume liveness accounting with a fresh grace period. Waiting for the page to
    // accept the visibility would leave a page that stopped answering while covered paused, and never probed.
    if visible { health.resume() }
    if !visible { suspendForHiddenPage() }
    else if !retainVisibleSchedule {
      freshnessDriver.hide(); bridge.cancelDeadlineReports(); pendingFreshnessReason = nil
      receiptWatchdog.cancel(); renderWatchdog.cancel()
    }
    visibilityTimeout?.cancel()
    visibilityTimeout = CockpitTimerHandle(cancel: armHealth(CockpitPageHealth.delayedAfterMs) { [weak self] in
      guard let self, !self.ending, self.visibilityFence.isPending(token) else { return }
      // G3-42: a page that has not been shown shows nothing, so a late hidden-state receipt is not a failure.
      // At launch the WebKit process can be busy past this deadline; failing here threw the prewarmed page
      // away and built another. The fence stays pending, and the open sends a new state with its own deadline.
      guard self.shown else { CockpitTimingLog.record("prewarm hidden-visibility-late"); return }
      // Recovery contract: a shown page that has not taken its visibility yet is slow; the probes decide the rest.
      self.pageLate("visibilityReceipt")
    })
    do {
      // Recovery step 3: the latest visibility replaces a queued older one (only the current fence token counts).
      delivery.send(try bridge.setVisibility(value), coalesce: "visibility", isCurrent: { [weak self] in self?.visibilityFence.isCurrent(token) == true }, onAccepted: { [weak self] in
        guard let self else { return }
        #if MODELPLAN_TEST_ONLY_SPI
        if self.verificationHoldHiddenVisibilityReceipt, !visible { return }
        #endif
        self.visibilityTimeout?.cancel(); self.visibilityTimeout = nil
        if self.visibilityFence.confirm(token) {
          self.health.resume()
          if self.appearanceGate.retry(visible: true, displayPending: self.bridge.hasPendingDisplay) { self.publishAppearance() }
          else { self.watchDeferredAppearance() }
          if let id = self.bridge.currentDisplayRequest, self.bridge.awaitsDisplayReceipt(id) { self.renderWatchdog.wait(for: id) }
          self.publishPluginState()
          if visible { self.resumePluginSampling() }
          self.freshnessDriver.show()
          if self.awaitingShown, let onShown = self.onShown {
            self.awaitingShown = false; self.refreshAfterHiddenDisplay = false; onShown()
          } else if self.refreshAfterHiddenDisplay { self.refreshAfterHiddenDisplay = false; self.onReady?() }
          self.awaitingShown = false
        }
      }, dropped: { [weak self] in
        guard let self else { return }
        self.visibilityTimeout?.cancel(); self.visibilityTimeout = nil
        self.delivery.backlog.visibility = true
      })
    } catch { degrade("visibility", error: error) }
  }
  public func windowWillClose(_ notification: Notification) { discard() }
  public func windowDidResignKey(_ notification: Notification) {
    // Spec item 1: key moving to another of our windows closes the attached cockpit, as Maccy's panel does. Not when
    // the app is not active (an accessory app that was never activated: our own helper took key) and not for a panel
    // the cockpit owns (Help overlay or hint).
    if NSApp.isActive, let window, window.isVisible, let key = NSApp.keyWindow, key !== window, !Self.isOwnedChild(key) {
      _ = dismissal.request(.keyResigned)
    }
    cancelDrag()
  }
  static func isOwnedChild(_ window: NSWindow?) -> Bool {
    guard let id = window?.identifier else { return false }
    #if DEBUG && !MODELPLAN_E2E_JOURNEY
    if id == debugFeelTuningIdentifier, window?.parent is CockpitPanel { return true }
    #endif
    return id == helpOverlayIdentifier || id == fieldWindowIdentifier
  }
  /// macrev2-845-1: a detached cockpit that lands on another display without a drag (the system moved it) is fitted
  /// to that display, as a drop is.
  public func windowDidChangeScreen(_ notification: Notification) {
    // #2624: only the user's drag changes a place; the TE Deck moves by itself only off a display that is gone.
    if usesTE { leaveRemovedDisplay(); return }
    guard let window, shown, shellSession.detached, dragStart == nil, !animation.isMoving, !closing, !ending else { return }
    fitToDropDisplay(window)
  }
  /// The detached cockpit's current place becomes its remembered origin and the layout is applied there. G3-132: the
  /// size is the same on every display (`sizeBasis`), so this only clamps the place inside the drop display's visible
  /// frame; it never shrinks or grows the cockpit.
  func fitToDropDisplay(_ window: NSWindow) {
    shellSession.placed = nil
    rememberPlace(window.frame)
    applyLayout()
    rememberPlace(window.frame)
  }
  /// The cockpit window's frame while it is on screen, else nil.
  public var cockpitFrame: CGRect? {
    guard let window, window.isVisible, !ending else { return nil }
    return window.frame
  }
  /// Keep the content bounds at the scaled Deck size.
  public func windowDidResize(_ notification: Notification) {
    guard let layout, let window, let content = window.contentView else { return }
    let size = layout.frame.size
    if content.bounds.size != size { content.setBoundsSize(size) }
    updateDeckShadow()
  }
  public func windowDidMove(_ notification: Notification) { moveDeckLight() }
  public func requestClose() {
    #if MODELPLAN_TEST_ONLY_SPI
    verificationCloseOrigin?("requested")
    #endif
    closeAnimated()
  }
  public func closeAnimated() {
    guard !ending else { return }
    if freezeInProgress { reopenAfterFreeze = false; return }
    guard !closing else { return }
    suspendDeckInput()
    timing(transitionTiming.beginClose())
    fadeEntranceTiming = nil
    freshnessDriver.hide(); bridge.cancelDeadlineReports(); pendingFreshnessReason = nil
    // Audit A-2: the invalidation drops a display still queued behind an in-flight call. A re-open during the fade
    // confirms visibility on the same page, so it must ask for fresh data then, as a hidden page does.
    refreshAfterHiddenDisplay = refreshAfterHiddenDisplay || bridge.hasPendingDisplay
    delivery.invalidate(); appearanceGate.deferUntilVisible(); cancelAppearanceWait()
    forgetPluginDelivery(); stopPluginSampling()
    visibilityFence.invalidate(); visibilityTimeout?.cancel(); visibilityTimeout = nil
    receiptWatchdog.cancel(); renderWatchdog.cancel(); pauseHealth()
    if pendingEntrance != nil {
      cancelPendingEntrance()
      finishUserClose()
      return
    }
    let duration: TimeInterval
    if let motion = activeArrival, let window {
      let full = motion.plan.reduced ? motion.plan.duration : 0.14
      duration = full * max(0.4, Double(window.alphaValue))
    } else {
      duration = appearance.reduceMotion ? 0 : 0.12
    }
    #if MODELPLAN_TEST_ONLY_SPI
    verificationCloseStarted?(duration)
    verificationEntrance?(duration == 0 ? "instant" : "fade")
    #endif
    guard duration > 0, let window else { finishUserClose(); return }
    if let motion = activeArrival {
      animateArrival(motion.plan, in: window, to: motion.destination, closing: true, duration: duration) { [weak self] in
        self?.finishUserClose()
      }
      return
    }
    finishMotion()
    NSAnimationContext.runAnimationGroup { context in
      context.duration = duration
      Self.animateOpacity(of: window, to: 0)
    }
    closeTask = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: .milliseconds(Int(duration * 1_000))) } catch { return }
      // The wait can end just before an open cancels this task: that open owns the window now.
      guard !Task.isCancelled else { return }
      self?.finishUserClose()
    }
  }

  private func finishUserClose() {
    guard keepClearedPageAfterClose, shown, let window, bridge.queryTicket != nil else {
      discard()
      return
    }
    freezeInProgress = true
    closeTask = nil
    shown = false; awaitingShown = false; openedAt = nil
    lastVisibility = nil; occlusionReported = false
    dismissal.disarm(); menuTrackingHold = nil; menuTrackingDepth = 0; endWidgetPress()
    cancelDrag(); putBackActivation.retire(); stopMotion()
    leavePlace(window.frame)
    shellSession.glanceGrown = nil
    input.removeOutsideMonitors()
    window.orderOut(nil)
    web?.isHidden = true
    timing(transitionTiming.gone())
    onPresenceChanged?(false)
    let context = bridge.context
    Task { @MainActor [weak self] in
      guard let self, !self.ending else { return }
      await self.clearPrivateViews(adopting: context)
      guard !self.ending, self.bridge.queryTicket != nil else { self.discard(); return }
      self.detachHiddenPage()
      self.freezeInProgress = false
      if self.reopenAfterFreeze {
        self.reopenAfterFreeze = false
        self.shellSession.nextGlance = self.reopenGlance; self.reopenGlance = nil
        self.open()
        self.shellSession.nextGlance = nil
      } else {
        self.onFrozenClose?()
      }
    }
  }
}
