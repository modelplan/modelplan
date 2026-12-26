// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  /// P2-50: the key of the record the panel's place is read from (its display's), "" with no display.
  var recordKey: String { windowLayout.recordKey() ?? "" }
  /// Tells the app which display the panel is on now (`onDisplayTaken`).
  func takeDisplay(of frame: CGRect) {
    guard usesTE, let screen = windowLayout.display(holding: frame) else { return }
    onDisplayTaken?(screen.frame)
  }
  /// P2-50: a drag leaves the panel at `frame`: that becomes the record of the display that holds most of it. The Glance
  /// place is never passed here (rule 3).
  func rememberPlace(_ frame: CGRect) {
    guard let screen = windowLayout.display(holding: frame) else { return }
    shellSession.remember(frame.origin, arrangement: windowLayout.recordKey(of: screen), on: screen.frame)
  }
  /// Center, Move to display, the detach key or a landing put the detached panel at `frame`. #2624: for the TE Deck that
  /// lasts until it closes; only the user's drag changes its place.
  func stand(at frame: CGRect) {
    guard usesTE else { rememberPlace(frame); return }
    let screen = windowLayout.display(holding: frame)
    shellSession.placed = .init(origin: frame.origin, key: screen.map { windowLayout.recordKey(of: $0) }, display: screen?.frame)
  }
  /// The panel leaves `frame` (a close, or an open on another display). The TE Deck's place was written by the drag.
  func leavePlace(_ frame: CGRect) {
    if usesTE { shellSession.placed = nil } else if shellSession.detached { rememberPlace(frame) }
  }
  /// #2624: the display the open TE Deck stood on was unplugged: it takes its own place on the app's target display. The
  /// place on the lost display stays and is used there again. False when that display is still connected.
  @discardableResult func leaveRemovedDisplay() -> Bool {
    guard usesTE, shown, !ending, closeTask == nil, let lost = standsOn?.identity,
          !screens().contains(where: { $0.identity == lost }) else { return false }
    cancelDrag(); finishEntrance()
    takePlace(userInitiated: false)
    return true
  }
  /// The open TE Deck goes to its place on the app's target display, at once: attached until a record or a pulled Glance
  /// says otherwise.
  private func takePlace(userInitiated: Bool) {
    shellSession.detached = false
    prepareOpenPlacement()
    applyLayout()
    shellSession.openingDisplay = nil
    updateAppearance(appearance)
    syncPassThrough()
    onShellChanged?()
    onPresenceChanged?(userInitiated)
    if let window { dragRegion?.movePutBack(to: window.frame) }
  }
  /// P2-50 rule 7: Put back clears the record of the display the panel is on.
  func forgetPlace(_ frame: CGRect) {
    shellSession.glanceGrown = nil; shellSession.placed = nil
    guard let key = windowLayout.recordKey(placed: frame) else { return }
    shellSession.forget(key)
  }
  /// P2-50: decides where a closed panel opens, or an open one goes on another display (CockpitDeckPlacement), and sets the
  /// session to match: a record on the display of the press puts it there detached, a pulled Glance where it was let go,
  /// no record attached under the mark or grown from Glance. Runs once, before the layout.
  func prepareOpenPlacement() {
    let glance = shellSession.nextGlance
    shellSession.nextGlance = nil; shellSession.glanceGrown = nil; shellSession.openingDisplay = nil; shellSession.placed = nil
    let displays = screens(), entry = glance ?? .open
    guard windowLayout.placementOverride() == nil, let home = attachedFit(),
          let click = CockpitDeckPlacement.display(of: entry, displays: displays, clickDisplay: windowLayout.clickDisplay()?.frame) else { return }
    let records = shellSession.records(on: displays)
    guard let decided = CockpitDeckPlacement.resolve(
      entry: entry, displays: displays, clickDisplay: click.frame, mark: anchor(), records: records,
      size: home.fit.frame.size, handle: home.fit.scaledTitleDragFrame, underMark: { _, _ in home.fit.frame }) else { return }
    switch decided.source {
    case .record, .pulledBack:
      shellSession.detached = true; shellSession.openingDisplay = click.frame
      // D635: a pulled-back place replaces the record it came from; the TE Deck's record waits for the user's drag (#2624).
      if decided.source == .pulledBack {
        if usesTE { stand(at: decided.frame) }
        else { shellSession.remember(decided.frame.origin, arrangement: windowLayout.recordKey(of: click), on: click.frame) }
      }
    case .released:
      // The pull is the user's own drag, so it is remembered.
      shellSession.detached = true; shellSession.openingDisplay = click.frame
      shellSession.remember(decided.frame.origin, arrangement: windowLayout.recordKey(of: click), on: click.frame)
    case .glance:
      shellSession.detached = false
      if case .glanceExpand(let frame)? = glance { shellSession.glanceGrown = frame }
    case .underMark:
      // Places exist, but not on this display: it is attached here. (No places at all: the web cockpit's session decides,
      // as before.) A pull that ended at the mark counts as never dragged.
      if usesTE || shellSession.hasRecords { shellSession.detached = false }
      if case .glanceReleased? = glance { shellSession.forget(windowLayout.recordKey(of: click)) }
    case .unchanged: break
    }
  }
  func environment() -> (CGRect, CGRect)? { windowLayout.environment() }
  func attachedHome() -> CGRect? { windowLayout.attachedHome() }
  func attachedFit() -> (fit: CockpitShellLayout, usable: CGRect, icon: CGRect)? { windowLayout.attachedFit() }
  func rackIcon() -> CGRect? { windowLayout.rackIcon() }
  func sizeBasis() -> CockpitSizeBasis? { windowLayout.sizeBasis() }
  func placement(keepingScale: CGFloat? = nil) -> (fit: CockpitShellLayout, frame: CGRect)? {
    windowLayout.placement(keepingScale: keepingScale)
  }

  func updateDeckShadow() {
    guard let panel = window as? CockpitPanel, let hull = deck?.shadowHull else { return }
    panel.updateDeckShadow(hull: hull.frame, radius: hull.radius, dark: appearance.theme == .night)
  }

  func applyLayout(animated: Bool = false, shutter: Bool = false) {
    // D88: a closing cockpit keeps its close animation. A relayout then (a screen-parameter change, a resize from
    // Settings) set the frame back to the layout frame and cut the shrink into the icon; a re-open cancels the close
    // first and lays out again.
    // b7-owner-11h: a shutter toggle keeps the scale the page is drawn at; the room under a visible Dock can have
    // moved since the open, and a refit here redrew the deck 0.6 % off while the shutter closed. Every other relayout
    // fits afresh.
    guard closeTask == nil, let window, let (fit, frame) = placement(keepingScale: shutter ? layout?.scale : nil) else { return }
    shutterTask?.cancel(); shutterTask = nil
    layout = fit
    standsOn = windowLayout.display(holding: frame)
    shutterScale = shutter ? fit.scale : nil
    (window as? CockpitPanel)?.bottomOverhang = fit.hullBottomInset
    (window as? CockpitPanel)?.reachHandle = fit.scaledTitleDragFrame
    appearance = .init(theme: displayTheme(appearance), locale: appearance.locale, profile: fit.profile,
      reduceMotion: appearance.reduceMotion, reduceTransparency: appearance.reduceTransparency, shutterClosed: fit.shutterClosed, detached: shellSession.detached, redBelow: appearance.redBelow, yellowBelow: appearance.yellowBelow, showProjectNames: appearance.showProjectNames, showUsedPercent: appearance.showUsedPercent, showAllModels: appearance.showAllModels, size: appearance.size, memberOrder: appearance.memberOrder, hiddenMembers: appearance.hiddenMembers, skin: appearance.skin, teContrast: appearance.teContrast, teKeySounds: appearance.teKeySounds, teSelfTest: appearance.teSelfTest, teMotionOff: appearance.teMotionOff, teTour: appearance.teTour, teCanUpdate: appearance.teCanUpdate, teSteadyLamp: appearance.teSteadyLamp)
    // G3-108: the web view keeps the open canvas on the window's bottom edge and the page keeps the body at one place on
    // it, open or closed. So the page's own relayout, whenever its message lands, never moves the body; only the window
    // frame does, and only where the owner wants it to (attached: the bottom edge, top pinned under the icon;
    // detached: the top edge, the body stays; with too little room above an open, the body comes down by the shortfall).
    let current = window.frame
    let transition = CockpitWindowAnimation.LayoutTransition.choose(
      current: current, destination: frame, shutter: shutter, animated: animated,
      reduceMotion: appearance.reduceMotion, visible: window.isVisible,
      entering: entering)
    switch transition {
    case .shutter:
      shutterMoving = true; shutterGeneration += 1
      let generation = shutterGeneration
      NSAnimationContext.runAnimationGroup({ context in
        context.duration = Self.shutterDuration; context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        window.animator().setFrame(frame, display: true)
      }, completionHandler: { [weak self] in
        Task { @MainActor in
          guard let self, self.shutterMoving, self.shutterGeneration == generation else { return }
          self.shutterMoving = false
          if let size = self.layout?.frame.size { self.window?.contentView?.setBoundsSize(size) }
          if !self.animation.isMoving { self.refreshRack() }
        }
      })
    case .deferredTopDrop:
      // Detached close: the page closes its porthole first (same duration), then the top edge comes down over the band
      // that is empty by then. Nothing below the band moves.
      shutterTask = Task { @MainActor [weak self] in
        do { try await Task.sleep(for: .milliseconds(Int(Self.shutterDuration * 1_000))) } catch { return }
        guard let self, self.closeTask == nil, !self.ending, let window = self.window else { return }
        self.shutterTask = nil
        // The bottom edge where it is now (a drag in the meantime keeps its place); only the top edge comes down.
        let settled = CGRect(origin: window.frame.origin, size: frame.size)
        window.setFrame(settled, display: true)
        window.contentView?.setBoundsSize(settled.size)
      }
      (window as? CockpitPanel)?.pendingTopDrop = current.height - frame.height
    case .relayout:
      shutterMoving = false
      NSAnimationContext.runAnimationGroup({ context in
        context.duration = 0.25; context.timingFunction = CAMediaTimingFunction(name: .easeOut)
        window.animator().setFrame(frame, display: true)
      }, completionHandler: {
        #if MODELPLAN_TEST_ONLY_SPI
        Task { @MainActor [weak self] in self?.verificationLayoutAnimationCompleted?() }
        #endif
      })
    case .immediate:
      shutterMoving = false; window.setFrame(frame, display: true)
    }
    // CKP-SHELL-07 (owner D51): a scaled cockpit is the same page at a uniform WebKit page zoom, not a
    // scaled bitmap, so text is drawn at its final size and the page hit-tests its own controls.
    CockpitWindowLayout.applyLayout(
      fit, to: window, contentSize: shutterMoving || transition == .deferredTopDrop ? window.frame.size : frame.size,
      mount: deck.map { deck in
        .shell(deck) { fit, _ in deck.place(in: fit.webFrame, scale: fit.scale) }
      } ?? .web { [self] frame, scale in
        web?.frame = frame
        web?.pageZoom = scale
      },
      layoutPorthole: { porthole?.layoutChanged() },
      titleDrag: { dragRegion })
    if let dragRegion, dragRegion.deck != nil { dragRegion.frame = fit.webFrame } // #3302: all of the native Deck
    updateDeckShadow()
    moveDeckLight()
    publishAppearance()
    if !self.animation.isMoving { refreshRack() }
    syncPassThrough()
  }
  /// Context menu "Reset position": a dragged-out cockpit goes back under the menu bar icon.
  public func resetPosition() {
    guard !deckInputOwned else { return }
    setAttached(true)
  }
  public var deckInputOwned: Bool { window?.hasDeckInputSheet == true || deck?.ownsDeckInput == true }
  public func closeThroughInputOwner() {
    guard window?.hasDeckInputSheet != true, closeTask == nil, !freezeInProgress, deck != nil else { return }
    delivery.hardware.menuClose()
  }
  /// D635 (Window menu and the menu bar icon menu): true for the cockpit's own panel, so a Window-menu command knows
  /// whether the key window is the cockpit.
  public static func owns(_ window: NSWindow?) -> Bool { window is CockpitPanel }
  /// D635: centres the cockpit on `displayFrame`'s display (the display it is on when nil, else the first). Detached it
  /// moves in place; attached it is detached to that spot. The frame never changes size and keeps its strip reachable.
  public func centerCockpit(onDisplay displayFrame: CGRect? = nil) {
    guard !deckInputOwned, let window, shown || shellSession.detached, closeTask == nil else { return }
    finishEntrance()
    let displays = screens()
    guard let display = displayFrame.flatMap({ frame in displays.first { $0.frame == frame } })
            ?? CockpitScreenSelection.overlapping(window.frame, in: displays) ?? displays.first,
          let handle = layout?.scaledTitleDragFrame ?? placement()?.fit.scaledTitleDragFrame else { return }
    let frame = CockpitScreenSelection.centered(window.frame.size, in: display.visibleFrame, handle: handle)
    if shellSession.detached {
      window.setFrame(frame, display: true)
      stand(at: frame)
      standsOn = display
      syncPassThrough(); onShellChanged?()
    } else {
      keyDetach(window, to: frame)
    }
  }
  /// D635 (找回驾驶舱 / Bring Cockpit Back): the cockpit comes to the front; a detached one that is mostly off-screen is
  /// centred on the display that holds most of it, and one on no display at all on the first display.
  public func bringCockpitBack() {
    if isClearingAfterClose { open(); return }
    guard !deckInputOwned, let window, shown || shellSession.detached, closeTask == nil else { return }
    if shellSession.detached {
      let displays = screens()
      let seen = CockpitScreenSelection.visibleFraction(window.frame, in: displays.map(\.visibleFrame))
      if seen < CockpitScreenSelection.mostlyOffScreenBelow { centerCockpit(onDisplay: CockpitScreenSelection.overlapping(window.frame, in: displays)?.frame) }
    }
    // ghglm-1636-1: the menu is used while another app is frontmost, so the app is activated first (and a minimised or
    // other-Space window comes in), the one front path every open ends in; ordering the window front alone left it covered.
    bringToFront(window)
    lastVisibility = nil; visibilityChanged()
  }
  /// Context menu "Help…": shows the page's Option help map (Esc or a click dismisses it). The page shows
  /// it only while it is the key window, so a cockpit that is not key is made key first and the page is
  /// given a moment to learn it.
  public func showHelpMap() {
    guard !deckInputOwned, bridge.ready, web != nil, let window else { return }
    if window.isKeyWindow { dispatchHelpMap(); return }
    window.makeKeyAndOrderFront(nil)
    Task { @MainActor [weak self] in
      for _ in 0..<10 where self?.window?.isKeyWindow != true { try? await Task.sleep(for: .milliseconds(30)) }
      try? await Task.sleep(for: .milliseconds(150)) // visibility reaches the page by message
      self?.dispatchHelpMap()
    }
  }
  private func dispatchHelpMap() {
    guard !ending, !deckInputOwned, bridge.ready, let web else { return }
    web.callAsyncJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt'}))", arguments: [:], in: nil, in: .page, completionHandler: nil)
  }
  /// G3-108: a close or discard while a detached close still waits for the page's porthole finishes it at once: the
  /// top edge comes down, the body stays. Cancelling it left an open-sized window at the body's place, so the remembered
  /// origin described a window that did not fit there and the reopen was clamped down by the porthole band.
  func settlePendingShutter() {
    guard let task = shutterTask else { return }
    task.cancel(); shutterTask = nil
    guard let window, let size = layout?.frame.size, window.frame.size != size else { return }
    window.setFrame(CGRect(origin: window.frame.origin, size: size), display: true)
    window.contentView?.setBoundsSize(size)
  }
  func toggleShutter() {
    guard layout?.forcedClosed != true else { return }
    // CKP-SHELL-33: a key detach's landing or a put back's flight ends first, in its final state (as another key press
    // ends it), so its 60 Hz driver never moves the window under the shutter's own motion.
    if !entering { finishEntrance() }
    // G3-108: detached, the body stays where it is now (a close after an open that had to come down keeps that place).
    if shellSession.detached, let window, !entering, dragStart == nil { stand(at: window.frame) }
    shellSession.shutterClosed.toggle(); applyLayout(shutter: true)
  }
  public var isAttached: Bool { !shellSession.detached }
  /// P2-50 rule 7: the panel is not under the mark (dragged out, or grown from Glance), so Put back applies to it.
  public var isAwayFromMark: Bool { shellSession.detached || shellSession.glanceGrown != nil }
  /// The detach key (attached) or the put-back key (detached) in the same strip slot, and the right-click item.
  /// CKP-SHELL-33 (D181/D187): a detach burns the nozzles briefly and moves the cockpit out of the catch zone to the
  /// first spot fully on screen while the rack retracts into the icon; a put back lights the nozzles at the press, the
  /// rack extends from the press while the cockpit flies home (G3-130), catches it, and the nozzles go out once it is
  /// latched.
  public func setAttached(_ attached: Bool) {
    guard !deckInputOwned else { return }
    guard let window, shellSession.detached == attached || (attached && shellSession.glanceGrown != nil) else { return }
    finishEntrance()
    if !attached { keyDetach(window) } else { takeDisplay(of: window.frame); keyPutBack(window) }
  }
  /// D635: `target` (Center, Move to display from the attached cockpit) detaches straight to that frame, without the flight.
  private func keyDetach(_ window: NSWindow, to target: CGRect? = nil) {
    let home = window.frame
    let visible = attachedFit()?.usable ?? window.screen?.visibleFrame ?? home
    // D444: the detached cockpit keeps the attached layout; only its place changes.
    let plan = CockpitDetachLanding.plan(home: home, visible: visible, bottomOverhang: layout?.flameOnlyInset ?? 0)
    let landing = target ?? plan.frame
    #if MODELPLAN_TEST_ONLY_SPI
    verificationLanding?(plan)
    #endif
    putBackActivation.beginPutBack() // G3-129: switch intent from before this detach does not count
    // D439 (macrev2-1207-1): the release starts at the press, before the session says detached, so no redraw in between
    // (the appearance and presence updates below) sees a closed clamp on a cockpit that is no longer home.
    if clampClosure > 0, !appearance.reduceMotion { clampReleasing = true }
    let wasActive = applicationIsActive, wasRegular = applicationIsRegular
    shellSession.detached = true
    onPresenceChanged?(true)
    shellSession.glanceGrown = nil
    stand(at: landing)
    standsOn = windowLayout.display(holding: landing)
    updateAppearance(appearance)
    presentDetached(wasActive: wasActive, wasRegular: wasRegular)
    guard !appearance.reduceMotion || target != nil else {
      releaseClampNow()
      window.setFrame(landing, display: true)
      rackExtension = 0; rackTarget = 0; refreshRack()
      syncPassThrough()
      onShellChanged?(); return
    }
    ignite(true)
    // D439 (macrev2-1207-1): the clamp opens first; only then do the boom and the cockpit leave.
    releaseClamp { [weak self] in
      guard let self, let window = self.window else { return }
      let start = window.frame
      self.startLaunchBurn() // D459: the cockpit leaves the boom
      self.retractRack()
      self.runMotion(CockpitLaunchRackTiming.keyDetachBurn, step: { [weak self] t in
        let e = CockpitDockingBoom.easeInOut(t)
        self?.window?.setFrame(Self.lerp(start, landing, e), display: true)
      }, done: { [weak self] in
        guard let self else { return }
        self.window?.setFrame(landing, display: true)
        self.ignite(false)
        self.onShellChanged?()
      })
    }
  }
  /// D439 (macrev2-1207-1): holds the cockpit and the boom still (a motion that moves nothing) while the clamp opens,
  /// then runs `departure`. With the clamp already open, or under Reduce Motion, `departure` runs at once.
  func releaseClamp(_ departure: @escaping @MainActor () -> Void) {
    let hold = CockpitDockingBoom.releaseHold(closure: clampClosure, reduceMotion: appearance.reduceMotion)
    guard hold > 0 else { releaseClampNow(); refreshRack(); departure(); return }
    clampReleasing = true
    runMotion(hold, step: { _ in }, done: { [weak self] in
      guard let self else { return }
      self.releaseClampNow()
      departure()
    })
  }
  private func keyPutBack(_ window: NSWindow) {
    putBackActivation.beginPutBack()
    forgetPlace(window.frame) // P2-50 rule 7: the record of the display it leaves goes; a relayout during the flight follows the window
    // A panel grown from Glance is not detached: it only goes back under the mark.
    guard shellSession.detached else { latch(); return }
    // G3-102: with no fitting display the frame stays, but the level and the page's shell state still follow the session.
    guard let home = attachedHome() else { latch(); return }
    if window.frame.size != home.size || layout?.frame.size != home.size {
      // Audit A-3: the put back commits the attached layout (profile, zoom, drag strip) at once, at the attached size
      // where the cockpit is now (top edge kept); only the window frame then flies home.
      let start = CGRect(x: window.frame.minX, y: window.frame.maxY - home.height, width: home.width, height: home.height)
      shellSession.detached = false; applyLayout(); shellSession.detached = true
      window.setFrame(start, display: true)
      updateAppearance(appearance)
    }
    guard !appearance.reduceMotion else { latch(); return }
    ignite(true); flying = true
    // G3-130 (owner, 11-18): the rack starts unfolding at the press, together with the flight, both at their normal
    // speeds. A long flight lands on a full rack; a short move lands while it is still coming down, and the rack carries
    // on from there to its attached end state (`whenRackSettled`, as the open does).
    let p0 = window.frame.origin, d = home.origin, zone = CockpitLaunchRackTiming.catchZone
    let distance = hypot(p0.x - d.x, p0.y - d.y)
    if distance < zone {
      let duration = max(0.01, 0.36 * Double(distance / zone))
      extendRack()
      runMotion(duration, step: { [weak self] t in
        self?.window?.setFrameOrigin(CockpitPutBackPath.straight(from: p0, to: d, at: t))
      }, done: { [weak self] in self?.window?.setFrame(home, display: true); self?.reportLanded(); self?.whenRackSettled { self?.latch() } })
      return
    }
    // One continuous flight whose last part runs straight up the rack: the control point sits under home. The rack
    // unfolds alongside it.
    let c = CockpitPutBackPath.control(from: p0, to: d, zone: zone)
    let length = hypot(c.x - p0.x, c.y - p0.y) + hypot(d.x - c.x, d.y - c.y)
    let duration = CockpitLaunchRackTiming.flight(length: length)
    extendRack()
    // macrev2-1038-1: no clamp to home's height; from below the curve never rises above home, and from above (a display
    // stacked above) it comes down past the control point and up the rack, starting exactly where the cockpit is.
    runMotion(duration, step: { [weak self] t in
      self?.window?.setFrameOrigin(CockpitPutBackPath.flight(from: p0, to: d, zone: zone, at: t))
    }, done: { [weak self] in
      guard let self else { return }
      self.window?.setFrame(home, display: true)
      self.reportLanded()
      self.whenRackSettled { [weak self] in self?.latch() }
    })
  }
  /// #2624: the open Deck, pressed for on another display, stands at its place there at once: the record of the app's
  /// target display (or where Glance was let go), else under the mark. No flight crosses the displays.
  public func goHome() {
    guard shown, !ending, closeTask == nil, !deckInputOwned else { return }
    cancelDrag(); finishEntrance()
    takePlace(userInitiated: true)
  }
  /// The cockpit is caught: attached again under the icon, nozzles out.
  func latch() {
    flying = false
    shellSession.detached = false; shellSession.glanceGrown = nil
    rackExtension = rackIcon() != nil ? 1 : 0; rackTarget = rackExtension
    endLaunchBurn(); ignite(false)
    if placement() != nil { applyLayout() }
    updateAppearance(appearance)
    syncPassThrough()
    onShellChanged?()
    // Spec item 4: the Dock icon follows the detached window; a put back can drop the app to accessory, which can
    // take key from the cockpit, so it is made key again (the funnel's policy hold keeps it from closing).
    // Walkthrough 11-17 (#977 regression): the flip also deactivates the app, at once or with a resign a moment later.
    // Every latch is a user put back (key, menu, drag release, or a press that ends the flight), so an app that was
    // active is activated again; making the window key alone left the page `key: false` and its first press dropped.
    // macrevd-1033-1: only a presence change that really left the regular policy arms it (Settings still open keeps
    // the app regular, and then a resign is the user's own switch). macrev2-1033-1: nor when Command is held now or the
    // user started a switch since the put back began (CockpitPutBackActivation's state machine).
    let wasActive = applicationIsActive, wasRegular = applicationIsRegular
    onPresenceChanged?(true)
    putBackActivation.arm(wasActive: wasActive, leftRegular: wasRegular && !applicationIsRegular, commandHeld: commandKeyHeld,
                          now: dismissalNow())
    if let window, window.isVisible, shown, closeTask == nil, !ending {
      if !reactivateAfterPutBack() { window.makeKeyAndOrderFront(nil) }
    }
    #if MODELPLAN_TEST_ONLY_SPI
    verificationLayoutAnimationCompleted?()
    #endif
  }
  func toggleAttachment() { if !deckInputOwned { setAttached(isAwayFromMark) } }
  public func refreshTourAnchors() {
    guard let web, shown, !ending, window?.isVisible == true else { tourAnchorFrames = [:]; return }
    let script = "(()=>{const q=s=>{const e=[...document.querySelectorAll(s)].find(x=>x.isConnected&&x.getClientRects().length);"
      + "if(!e)return null;const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};const o={};"
      + "const a=q('[data-shutter]');if(a)o.shutter=a;const b=q('[data-bigfield]');if(b)o.expand=b;"
      + "const c=q('.fd-chs .fd-cap:not([hidden])')||q('.fd-chs .fd-travel');if(c)o.cap=c;return JSON.stringify(o)})()"
    Task { @MainActor [weak self] in
      let text = (try? await web.evaluateJavaScript(script)) as? String
      guard let self else { return }
      guard let text, self.shown, !self.ending, let window = self.window, window.isVisible, let layout = self.layout,
            let content = window.contentView,
            let raw = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: [Double]] else {
        self.tourAnchorFrames = [:]; return
      }
      var frames: [String: CGRect] = [:]
      for (key, a) in raw where a.count == 4 && a.allSatisfy(\.isFinite) && a[2] > 0 && a[3] > 0 {
        // Page units, bottom-origin; the web view stands on the window's bottom edge, so windowRect is already the window's
        // local rect. The detach key's lift by the cropped porthole band keeps that one key at the top edge; applying it to
        // a measured element put every ring that band too low (b11-owner-1).
        let page = CGRect(x: a[0], y: layout.pageSize.height - a[1] - a[3], width: a[2], height: a[3])
        let local = layout.windowRect(page: page)
        let frame = window.convertToScreen(content.convert(local, to: nil))
        if !frame.isNull, !frame.isInfinite, frame.width > 0, frame.height > 0 { frames[key] = frame }
      }
      frames["window"] = window.frame   // the tour's fallback when a ring's own control is not on screen
      self.tourAnchorFrames = frames
    }
  }
  /// D88: the detach / put-back key on screen, once the open has settled and no drag is moving the window.
  public var attachmentHintAnchor: CockpitAttachmentHintAnchor? {
    guard let window, shown, !ending, !entering, !animation.isMoving, closeTask == nil, dragStart == nil, window.isVisible,
          window.alphaValue > 0, let layout, let content = window.contentView else { return nil }
    let height = layout.pageSize.height, size = Self.attachmentKeySize
    // The page lays out in CSS px and renders at `layout.scale`, top-anchored in the whole-point window.
    // G3-108: closed, the window leaves out the porthole band of the canvas; the anchor keeps to the window's top edge.
    let local = layout.windowRect(page: CGRect(x: Self.attachmentKeyX, y: height - size - 2, width: size, height: size))
      .offsetBy(dx: 0, dy: -layout.portholeHeight)
    let frame = window.convertToScreen(content.convert(local, to: nil))
    guard !frame.isNull, !frame.isInfinite, frame.width > 0, frame.height > 0,
          [frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite) else { return nil }
    return .init(attached: !shellSession.detached, frame: frame, sharing: window.sharingType, collection: window.collectionBehavior)
  }
}
