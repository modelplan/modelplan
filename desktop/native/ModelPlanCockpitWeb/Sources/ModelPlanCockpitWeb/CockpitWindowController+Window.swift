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
  var shutterPending: Bool { shutterTask != nil }
  public var hasNativeDeck: Bool { deck != nil }
  /// Spec item 4: the window counts for the Dock icon only while detached.
  public var detachedPresence: (visible: Bool, miniaturized: Bool) {
    guard let window, shellSession.detached, !ending, closeTask == nil else { return (false, false) }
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
      // G3-156: the rack follows the cockpit's level at once, so it is never above it for a frame.
      if window.level != level { window.level = level; refreshRack() }
      if window.collectionBehavior != behavior { window.collectionBehavior = behavior }
    }
    // A widget press left over from before (its release never reached us) does not decide anything after this.
    // #2624: a press elsewhere, another app or another window never closes the TE Deck.
    if detached || usesTE || !shown || ending || closeTask != nil { if dismissal.isArmed { dismissal.disarm(); endWidgetPress() } }
    else if !dismissal.isArmed { endWidgetPress(); dismissal.rearm() }
  }
  var usesTE: Bool { bundle.edition == "official" && appearance.skin.usesTE }
  func displayTheme(_ value: CockpitAppearance) -> CockpitAppearance.Theme {
    guard bundle.edition == "official", value.skin.usesTE else { return CockpitDayPolicy.resolve(value.theme) }
    return value.skin.teTheme(systemIsDark: NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
  }
  private static func animateOpacity(of window: NSWindow, to alpha: CGFloat) {
    window.animator().alphaValue = alpha
    (window as? CockpitPanel)?.deckShadow?.animator().alphaValue = alpha
  }

  public func prewarm() {
    guard web == nil, !bridge.disposed, !ending else { return }
    build()
  }
  public func open() {
    // P2-50 rule 3: an open that waits for the kept page's clear keeps Glance's frame for then.
    if freezeInProgress { reopenAfterFreeze = true; reopenGlance = shellSession.nextGlance; return }
    // G3-123: an open during a running entrance (rack-first or fade) continues that transition's clock.
    if closeTask != nil || !(entering || fadeEntranceTiming != nil) {
      transitionTiming.beginOpen(requestedAt: CockpitTimingLog.clickAt)
      timing(transitionTiming.openStage("window-start"))
    }
    let wasVisible = isVisibleToUser
    let wasClosing = closeTask != nil
    closeTask?.cancel(); closeTask = nil
    if openedAt == nil { openedAt = ProcessInfo.processInfo.systemUptime }
    if web == nil, !bridge.disposed, !ending { build() }
    guard let panel = window else { return }
    // P2-50: a closed panel's place is decided once, here (records per display, Glance's growth); an open one only comes
    // forward. One taken back from its close by Glance's expand still grows from Glance (rule 3); the place it was leaving
    // stays its record.
    let regrown = shown && wasClosing && shellSession.nextGlance != nil
    // Asked for on another display while its close still runs, it opens at that display's place: the record there, else
    // under the mark. The place it was leaving stays its record.
    let moved = shown && wasClosing && !regrown
      && windowLayout.clickDisplay().map { windowLayout.recordKey(of: $0) != windowLayout.recordKey(placed: panel.frame) } == true
    if regrown || moved { leavePlace(panel.frame) }
    if !shown || regrown || moved { prepareOpenPlacement() } else { shellSession.nextGlance = nil }
    // G3-102: a page built or warmed while the shared session had another attachment opens at the session's level.
    panel.level = Self.level(detached: shellSession.detached, te: usesTE)
    panel.collectionBehavior = Self.collectionBehavior(detached: shellSession.detached, te: usesTE)
    health.resume()
    guard shown else {
      shown = true; awaitingShown = true; rendersSinceOpen = 0
      if !bridge.ready { armBootstrapCheck() }
      let entrance = shellSession.nextEntrance; shellSession.nextEntrance = .fade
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
      let target = panel.frame
      let rackFirst = Self.opensRackFirst(entrance, reduceMotion: appearance.reduceMotion, detached: shellSession.detached, icon: rackIcon())
      openedFromIcon = entrance == .fromIcon
      occlusionReported = false
      if rackFirst {
        // CKP-SHELL-33 (D186/D188, D299): the page is prepared from the click (ordered in at alpha 0, so it loads, takes its
        // visibility and asks for data) while the rack's visible part extends; the cockpit comes out from under the menu bar
        // before the rack is out, with whatever it has (the last reply until the fresh one lands), never waiting for data.
        entering = true; rackHidesInHome = true
        panel.alphaValue = 0
        panel.setFrame(target.offsetBy(dx: 0, dy: CockpitLaunchRackTiming.openRise), display: false)
        orderFrontActivated(panel)
        rackExtension = 0; rackTarget = 0
        // D299 (amends D188; WP-17, CKP-SHELL-53): one overlapped motion. The rack leads; the cockpit starts
        // `cockpitOpenDelay` after the click, before the rack's visible part is out, and both end together.
        let total = CockpitLaunchRackTiming.overlappedOpen
        var cockpitStarted = false
        runMotion(total, step: { [weak self] t in
          guard let self else { return }
          let progress = CockpitLaunchRackTiming.openProgress(elapsed: Double(t) * total)
          self.rackExtension = progress.rack; self.rackTarget = self.rackExtension
          guard progress.cockpit > 0, let panel = self.window, let home = self.layout?.frame else { return }
          if !cockpitStarted {
            cockpitStarted = true
            // G3-123: the cockpit itself starts to show from here (window-visible is its alpha-0 order-in).
            self.timing(self.transitionTiming.openStage("cockpit-motion-start"))
          }
          let c = progress.cockpit, eased = 1 - pow(1 - c, 3)
          panel.alphaValue = min(1, c * 2.2)
          panel.setFrame(home.offsetBy(dx: 0, dy: CockpitLaunchRackTiming.openRise * (1 - eased)), display: true)
        }, done: { [weak self] in
          guard let self, let panel = self.window else { return }
          self.entering = false; self.rackHidesInHome = false
          self.timing(self.transitionTiming.openStage("animation-complete"))
          self.rackExtension = 1; self.rackTarget = 1
          panel.alphaValue = 1
          if let frame = self.layout?.frame { panel.setFrame(frame, display: true) }
          self.onShellChanged?()
        })
      } else {
        // The rack is simply there when the attached cockpit hangs under the icon.
        rackExtension = rackIcon() != nil && !shellSession.detached ? 1 : 0; rackTarget = rackExtension
        refreshRack()
        panel.alphaValue = appearance.reduceMotion ? 1 : 0
        orderFrontActivated(panel)
        if !appearance.reduceMotion {
          fadeEntranceTimingCount += 1
          let fade = fadeEntranceTimingCount
          fadeEntranceTiming = fade
          NSAnimationContext.runAnimationGroup({ context in
            context.duration = Self.openFade
            Self.animateOpacity(of: panel, to: 1)
          }, completionHandler: { [weak self] in
            Task { @MainActor in
              guard let self else { return }
              if self.fadeEntranceTiming == fade { self.fadeEntranceTiming = nil }
              guard self.closeTask == nil, !self.ending else { return }
              self.timing(self.transitionTiming.openStage("animation-complete"))
            }
          })
        } else {
          timing(transitionTiming.openStage("animation-complete"))
        }
      }
      timing(transitionTiming.openStage("window-visible"))
      #if MODELPLAN_TEST_ONLY_SPI
        verificationEntrance?(rackFirst ? "rack" : appearance.reduceMotion ? "instant" : "fade")
      #endif
      if !rackFirst { onShellChanged?() }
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
    // A second open during the rack-first entrance lets it finish.
    if entering, !wasClosing { bringToFront(panel); return }
    if wasClosing {
      // Re-opened during the close: stop the running close motion or fade (a zero-length group replaces it) and
      // present at the layout frame with the rack out, instead of leaving the window where the close had taken it.
      // An interrupted release hold leaves the clamp open (the cockpit stays home; it closes again on the lug).
      entering = false; rackHidesInHome = false; animation.cancelMotion(); releaseClampNow()
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0
        Self.animateOpacity(of: panel, to: 1)
        panel.animator().setFrame(panel.frame, display: false)
      }
      rackExtension = rackIcon() != nil && !shellSession.detached ? 1 : 0; rackTarget = rackExtension
      applyLayout()
      shellSession.openingDisplay = nil
      if regrown || moved { onShellChanged?() }
    }
    // D204: an open brings the cockpit in front (a detached one where it is); an unseen attached one is laid out again.
    if !wasVisible, !wasClosing, !shellSession.detached { applyLayout() }
    panel.alphaValue = 1
    // b9-owner-81: every open path (cold or shown, attached or detached) activates the app before ordering front.
    bringToFront(panel)
    timing(transitionTiming.openStage("window-visible"))
    // A re-open during the fade-in sets full alpha above, which ends that entrance now (its own completion is then a
    // duplicate and dropped); the stage still counts from the first click.
    fadeEntranceTiming = nil
    timing(transitionTiming.openStage("animation-complete"))
    applyPresentationTraits()
    // A panel grown from Glance may have left a detached place: the Dock presence follows it back.
    if shellSession.detached || regrown || moved { onPresenceChanged?(shellSession.detached) }
    lastVisibility = nil; visibilityChanged()
  }
  /// CKP-SHELL-33: true while the rack-first entrance of this open runs (the page is shown once the rack is out).
  public var entersWithRack: Bool { entering }
  /// D204: whether the user can see the cockpit: shown and not closing, ordered in, not minimised, on the active Space
  /// and not fully covered (a partly covered window is visible), with the app not hidden. An open of an attached
  /// cockpit the user cannot see lays it out again under the icon of the display asked on before it comes in front.
  public var isVisibleToUser: Bool {
    guard shown, !ending, closeTask == nil, let window else { return false }
    return CockpitUserVisibility(onScreen: window.isVisible, miniaturized: window.isMiniaturized, onActiveSpace: window.isOnActiveSpace,
      occluded: occlusionReported && !ignoresDesktopOcclusion && !window.occlusionState.contains(.visible), appHidden: NSApp.isHidden).visible
  }
  /// macrevb-1742-1: a close is running (or the window is being torn down): it is not "still opening" for the entry router.
  /// With Reduce Motion, or once the animation has run, the same close goes on while the kept page is cleared; until an
  /// open asks for the page again that is still a close.
  public var isClosing: Bool { ending || (closeCanBeUndone && !reopenAfterFreeze) }
  public var isClearingAfterClose: Bool { freezeInProgress && !ending }
  /// Repeated opens must still reach the kept page synchronously while its clear is outstanding.
  public var closeCanBeUndone: Bool { !ending && (closeTask != nil || freezeInProgress) }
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
    // Owner 11-19 (#1062): the first click on an inactive cockpit in the porthole band only activates it; the porthole
    // opens the enlarged field on a click, so an activation click must not reach it. The rest of the page keeps first-click.
    view.declinesActivationClick = { [weak self] point in
      guard let layout = self?.layout else { return false }
      return point.y < layout.portholeActivationBand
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
  public var isInFront: Bool { guard let window, shown, closeTask == nil, !ending else { return false }; return windowIsKey(window) }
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
    guard shown, !ending, closeTask == nil, let window, window.isVisible, window.windowNumber > 0 else { return false }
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
    guard let window, shown, closeTask == nil, !ending, shellSession.detached else { return }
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
    let presentable = window?.isVisible == true && shown && closeTask == nil && !ending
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
    guard !ending, !warmPainting, closeTask == nil, let value = hostVisibility() else { return }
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
    // the cockpit owns (Help overlay, hint, the enlarged field).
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
    guard let window, shown, shellSession.detached, dragStart == nil, !entering, !animation.isMoving, closeTask == nil, !ending else { return }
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
  /// The cockpit window's frame while it is on screen (the field opens on its display), else nil.
  public var cockpitFrame: CGRect? {
    guard let window, window.isVisible, !ending else { return nil }
    return window.frame
  }
  /// D88: the grow and shrink animate the frame; the content keeps its 636 pt bounds so it scales with it.
  public func windowDidResize(_ notification: Notification) {
    guard let layout, let window, let content = window.contentView else { return }
    // Scaled layouts (CKP-SHELL-07): the settled canvas is the scaled frame, not the 636-pt page. G3-108: while the
    // shutter moves the bottom edge the content follows the live frame, so the cockpit slides instead of stretching.
    let size = shutterMoving ? window.frame.size : layout.frame.size
    if content.bounds.size != size { content.setBoundsSize(size) }
    updateDeckShadow()
    // The attached shutter's frame and the rack cutout advance together on every resize.
    if shutterMoving && !animation.isMoving { refreshRack() }
    // D454 (macrev2-1269-1): the flame strip moved under a pointer that may not move.
    syncPassThrough()
  }
  /// D454 (macrev2-1269-1): every move of the window (a drag, a key detach or put-back flight, an animated layout, the
  /// system) can bring the flame strip under a still pointer or take it away, so the pass-through follows the frame.
  public func windowDidMove(_ notification: Notification) { syncPassThrough(); moveDeckLight() }
  public func requestClose() {
    #if MODELPLAN_TEST_ONLY_SPI
    verificationCloseOrigin?("requested")
    #endif
    closeAnimated()
  }
  public func closeAnimated() {
    guard !ending else { return }
    if freezeInProgress { reopenAfterFreeze = false; return }
    guard closeTask == nil else { return }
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
    settlePendingShutter(); shutterMoving = false
    // CKP-SHELL-33 (D186/D188): an attached cockpit opened from the icon reverses the open: it goes up under the menu
    // bar while the hidden rack shortens behind it, then the rack's visible part retracts into the icon.
    let reverse = openedFromIcon && !appearance.reduceMotion && !shellSession.detached && rackIcon() != nil && window != nil
    // D439 (macrev2-1207-1): the reverse first opens the clamp, then the cockpit goes up.
    let release = reverse ? CockpitDockingBoom.releaseHold(closure: clampClosure, reduceMotion: false) : 0
    let reverseDuration = release + CockpitLaunchRackTiming.cockpitOpen + CockpitLaunchRackTiming.rackOpen
    #if MODELPLAN_TEST_ONLY_SPI
    verificationCloseStarted?(appearance.reduceMotion ? 0 : reverse ? reverseDuration : 0.12)
    verificationEntrance?(appearance.reduceMotion ? "instant" : reverse ? "rack" : "fade")
    #endif
    guard !appearance.reduceMotion, let window else { finishUserClose(); return }
    finishEntrance(completesOpen: false)
    let duration = reverse ? reverseDuration : 0.12
    if reverse, let home = layout?.frame {
      rackHidesInHome = true
      releaseClamp { [weak self] in
        self?.runMotion(CockpitLaunchRackTiming.cockpitOpen, step: { [weak self] t in
          guard let self, let window = self.window else { return }
          window.alphaValue = 1 - min(1, t * 1.2)
          window.setFrame(home.offsetBy(dx: 0, dy: CockpitLaunchRackTiming.openRise * t * t * t), display: true)
          self.rackExtension = 1 - 2.0 / 3 * t; self.rackTarget = self.rackExtension
        }, done: { [weak self] in
          guard let self else { return }
          self.window?.alphaValue = 0
          self.runMotion(CockpitLaunchRackTiming.rackOpen, step: { [weak self] t in
            guard let self else { return }
            self.rackExtension = (1 - t) / 3; self.rackTarget = self.rackExtension
          }, done: { [weak self] in self?.rackExtension = 0; self?.rackTarget = 0; self?.refreshRack() })
        })
      }
    } else {
      NSAnimationContext.runAnimationGroup { context in
        context.duration = duration
        Self.animateOpacity(of: window, to: 0)
      }
    }
    closeTask = Task { @MainActor [weak self] in
      // The rack's last frame lands on the driver's next tick; a reversed close waits one more beat for it.
      do { try await Task.sleep(for: .milliseconds(Int(duration * 1_000) + (reverse ? 40 : 0))) } catch { return }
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
    cancelDrag(); putBackActivation.retire(); stopRack()
    leavePlace(window.frame)
    shellSession.glanceGrown = nil
    input.removeOutsideMonitors()
    removePassThroughMonitors()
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
