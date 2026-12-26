// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  /// macrev2-1104-3: a secondary click on a plugin key belongs to the page (its Remove menu, plugin-host.ts); anywhere
  /// else the app's own menu shows. Asked only once the host sent plugin state; any doubt shows the app's menu.
  func pluginKeyAt(_ point: CGPoint, _ answer: @escaping @MainActor (Bool) -> Void) {
    let scale = layout?.scale ?? 0
    let x = Double(point.x / max(scale, 0.0001)), y = Double(point.y / max(scale, 0.0001))
    guard bridge.pluginsSent, !ending, let web, scale > 0, x.isFinite, y.isFinite else { answer(false); return }
    // Numbers only are interpolated; nothing from the page or the event text reaches the script.
    let script = "(()=>{const e=document.elementFromPoint(\(x),\(y));return !!(e&&e.closest('.eng-keys .pl-key'))})()"
    Task { @MainActor in
      let hit = (try? await web.evaluateJavaScript(script)) as? Bool
      answer(hit == true)
    }
  }
  /// D88: the app's own right-click menu: one item that detaches or puts back. No Reload.
  func contextMenu() -> NSMenu? {
    guard window != nil, !ending, closeTask == nil, !deckInputOwned else { return nil }
    let zh = appearance.locale == .zhCN, detached = isAwayFromMark
    // The host's menu (Settings, Reset Position, size, Help) with the detach / put-back item on top.
    let menu = contextMenuProvider?() ?? NSMenu(); menu.autoenablesItems = false
    let item = NSMenuItem(title: detached ? (zh ? "贴在菜单栏" : "Attach to menu bar") : (zh ? "独立窗口" : "Float as window"),
                          action: CockpitMenuTarget.action, keyEquivalent: "")
    item.target = menuTarget; item.identifier = NSUserInterfaceItemIdentifier("cockpit.attachment")
    if !menu.items.isEmpty { menu.insertItem(.separator(), at: 0) }
    menu.insertItem(item, at: 0)
    return menu
  }
  /// A press on the drag area, reported by it. #3302: a detached TE Deck is moved by the system and only its press and
  /// release come here; the way off the menu bar is this app's own.
  func titleDrag(_ phase: CockpitWindowDragArea.Phase, point: CGPoint) {
    guard let window else { return }
    if deckInputOwned { cancelDrag(); return }
    switch phase {
    case .began:
      // A drag during the entrance or a landing starts from the settled frame.
      finishEntrance()
      if animation.isMoving { return }
      putBackActivation.beginPutBack() // a drag may end in the catch zone
      dragStart = (point, window.frame, shellSession.detached)
      dragArmed = false; dragCatching = false
    case .moved:
      guard let start = dragStart else { return }
      let dx = point.x - start.point.x, dy = point.y - start.point.y
      guard shellSession.detached || hypot(dx, dy) * window.backingScaleFactor > 12 else { return }
      let newlyDetached = !shellSession.detached
      shellSession.detached = true
      if newlyDetached {
        // Tear-off (CKP-SHELL-33): the rack retracts straight up into the icon. The pointer moves the cockpit, so it
        // cannot be held: the clamp opens at once, before this first moved frame (D439, macrev2-1207-1).
        releaseClampNow()
        updateAppearance(appearance); retractRack()
        startLaunchBurn() // D459: tearing the cockpit off the boom is a launch
      }
      // Build 14c (G3-79): the window stays inside the display under the pointer, so it can go to any display.
      window.setFrame(dragFrame(start: start.frame, from: start.point, to: point), display: true)
      // D178/D187: no snap guide. Inside the catch zone, once the drag has been outside it, the rack extends to meet the
      // cockpit and the nozzles light; leaving the zone retracts it and puts them out.
      // The TE Deck has no rack to reach for it, and no cue before the release.
      let inZone = !usesTE && inCatchZone(window.frame)
      if !inZone { dragArmed = true }
      let catching = inZone && dragArmed
      if catching != dragCatching {
        dragCatching = catching
        if catching { extendRack(); ignite(true) } else { retractRack(); ignite(false) }
      }
      refreshRack()
    case .ended:
      guard let start = dragStart else { return }; dragStart = nil
      defer { syncPassThrough() } // D454: the drag held the pass-through off; the pointer may now be over the strip
      guard shellSession.detached else { return }
      // The system lets a window go anywhere; a drop is held to the display like every other place of the Deck (D635).
      if usesTE, start.detached, window.frame != start.frame {
        let held = dragFrame(start: window.frame, from: point, to: point)
        if window.frame != held { window.setFrame(held, display: true) }
      }
      takeDisplay(of: window.frame)
      // #2624: a click on the strip sends a press and a release too. It did not move the TE Deck, so it changes no place.
      let unmoved = usesTE && start.detached && window.frame == start.frame
      if !unmoved, inCatchZone(window.frame), let home = attachedHome() {
        // The catch zone acts on the release only: straight home along the rack, then latched.
        forgetPlace(window.frame) // P2-50 rule 7: a put back clears the record of the display it leaves
        dragCatching = false
        guard !appearance.reduceMotion else { latch(); return }
        let start = window.frame
        // G3-130: the rack (extending since the cockpit entered the zone) carries on at its pace during the ride home.
        extendRack(); ignite(true); flying = true
        // macrev2-1038-1: straight from where it was released, above or below home, with no first-frame jump.
        runMotion(CockpitLaunchRackTiming.rideHome, step: { [weak self] t in
          self?.window?.setFrameOrigin(CockpitPutBackPath.straight(from: start.origin, to: home.origin, at: t))
        }, done: { [weak self] in
          self?.window?.setFrame(home, display: true)
          self?.reportLanded()
          self?.whenRackSettled { [weak self] in self?.latch() }
        })
      } else {
        if dragCatching { dragCatching = false; retractRack(); ignite(false) }
        shellSession.glanceGrown = nil // the user's own place now
        // macrev2-845-1: a drop on a shorter display refits there; the drag kept the old size, which can overhang it.
        if !unmoved { fitToDropDisplay(window) }
        onShellChanged?()
        // Spec item 4: applied once at the drop, never mid-drag (a policy flip changes the app menu and can drop key).
        let wasActive = applicationIsActive, wasRegular = applicationIsRegular
        onPresenceChanged?(true)
        presentDetached(wasActive: wasActive, wasRegular: wasRegular)
      }
    case .cancelled: cancelDrag()
    }
  }
  /// D181: within 40 pt of the attached place (its top-left corner), measured on the release. The TE Deck: within 32 pt
  /// (#2624), of the place on the display it was let go on (`takeDisplay`).
  func inCatchZone(_ frame: CGRect) -> Bool {
    guard let home = attachedHome() else { return false }
    if usesTE { return CockpitDeckPlacement.snaps(frame, to: home) }
    return hypot(frame.minX - home.minX, frame.maxY - home.maxY) <= CockpitLaunchRackTiming.catchZone
  }
  /// G3-159: the transparent reserve under the hull for the current layout (the placement's fit before the first layout).
  var hullBottomInset: CGFloat { layout?.hullBottomInset ?? placement()?.fit.hullBottomInset ?? 0 }
  /// D635: the title strip in window points; a drag holds only this on a display, the rest of the window may hang off the edges.
  private var titleHandle: CGRect? { layout?.scaledTitleDragFrame ?? placement()?.fit.scaledTitleDragFrame }
  /// A drag's frame: on the display under the pointer (the test placement's usable frame under the SPI seam).
  func dragFrame(start: CGRect, from: CGPoint, to point: CGPoint) -> CGRect {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationPlacement {
      return CockpitScreenSelection.dragFrame(start: start, from: from, to: point, screens: [], fallback: verificationPlacement.usable,
                                                bottomOverhang: hullBottomInset, handle: titleHandle)
    }
    #endif
    return CockpitScreenSelection.dragFrame(start: start, from: from, to: point, screens: screens(), fallback: environment()?.0,
                                            bottomOverhang: hullBottomInset, handle: titleHandle)
  }
  func cancelDrag() {
    dragRegion?.stopDrag(putBack: dragStart?.frame)
    guard let start = dragStart else { return }; dragStart = nil
    defer { syncPassThrough() }
    let changed = shellSession.detached != start.detached
    shellSession.detached = start.detached; window?.setFrame(start.frame, display: true)
    dragCatching = false; if !start.detached { endLaunchBurn() }; ignite(false)
    if start.detached { retractRack() } else if rackIcon() != nil { extendRack() }
    updateAppearance(appearance)
    if changed { onShellChanged?(); onPresenceChanged?(false) }
  }
  func installOutsideMonitors() {
    removePassThroughMonitors()
    input.installPassThroughMonitors { [weak self] type, point, button in
      self?.passThroughEvent(type, at: point, button: button)
    }
    window?.acceptsMouseMovedEvents = true
    syncPassThrough()
    input.installOutsideMonitors(
      globalPress: { [weak self] type in self?.globalPress(eventType: type) },
      commandPressed: { [weak self] in self?.userSwitchesAway() },
      widgetPointer: { [weak self] type, point in self?.widgetPointer(type, at: point) },
      localPress: { [weak self] window, point, type, contextClick in
        self?.localPress(in: window, at: point, eventType: type, contextClick: contextClick)
      })
  }

  func removePassThroughMonitors() {
    input.removePassThroughMonitors()
    if let window, !warmPainting, window.ignoresMouseEvents { window.ignoresMouseEvents = false }
  }

  static func screenPoint(_ event: NSEvent) -> CGPoint { CockpitWindowInput.screenPoint(event) }
  static func releasedButton(_ event: NSEvent) -> Int { CockpitWindowInput.releasedButton(event) }

  /// D454 (macrev2-1269-1): a release no longer counts its own button as held.
  func passThroughEvent(_ type: NSEvent.EventType, at point: CGPoint, button: Int, held: Int = NSEvent.pressedMouseButtons) {
    syncPassThrough(at: point, pressedButtons: CockpitWindowInput.buttonsAfterEvent(type, button: button, held: held))
  }

  /// The pointer's screen location (a test can hold it still while the window moves under it).
  private func pointerLocation() -> CGPoint {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationPointer { return verificationPointer() }
    #endif
    return NSEvent.mouseLocation
  }
  /// D454: whether the window takes the mouse at `point` (screen coordinates; the pointer's own location by default).
  /// A pressed button keeps the current state, so a drag or a press in progress is never cut; the warm paint keeps its
  /// own setting. Invariant (macrev2-1269-1): at every press the flag matches the pointer's region, so this runs on
  /// every pointer move, release and scroll, every frame change (`windowDidMove`/`windowDidResize`, each motion tick,
  /// drag end, layout, latch) and every show and hide.
  func syncPassThrough(at given: CGPoint? = nil, pressedButtons: Int = NSEvent.pressedMouseButtons) {
    guard let window, !warmPainting, pressedButtons == 0 else { return }
    let point = given ?? pointerLocation()
    let pass = shown && !ending && dragStart == nil
      && CockpitShellLayout.passesThrough(point, frame: window.frame, height: layout?.passThroughHeight ?? 0)
    if window.ignoresMouseEvents != pass { window.ignoresMouseEvents = pass }
  }
  /// macrevd-1033-1: a press in another app or the Command key: a resign after this is the user's own switch.
  func userSwitchesAway() { putBackActivation.userSwitchesAway() }
  /// A press in another app (the global monitor). macrev2-1033-1: the switch intent is recorded synchronously, before
  /// the resign that click causes can reach the observer; the outside-press decision follows on the main actor as before.
  func globalPress(eventType: NSEvent.EventType) {
    deck?.pointerPressed()
    userSwitchesAway()
    Task { @MainActor [weak self] in self?.outsidePress(NSEvent.mouseLocation, eventType: eventType, external: true) }
  }
  var commandKeyHeld: Bool {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationCommandHeld { return verificationCommandHeld() }
    #endif
    return NSEvent.modifierFlags.contains(.command)
  }
  /// A press in one of this app's windows (the local monitor). D88: a press on a hint or help panel over the cockpit,
  /// or on the enlarged field it opened, does not close it.
  func localPress(in target: NSWindow?, at point: CGPoint, eventType: NSEvent.EventType, contextClick: Bool = false) {
    deck?.pointerPressed()
    if Self.isOwnedChild(target) { return }
    outsidePress(point, eventType: eventType, contextClick: contextClick)
  }
  /// macrevd-1114-1: `external` is a press delivered to another app (the global monitor). The widget is this app's own
  /// window, so such a press is never a widget press, wherever the cursor is sampled afterwards.
  /// S15 (#1114): `contextClick` is a left press with Control held. The widget opens its context menu for it
  /// (DockInstrumentView.mouseDown), whose tracking swallows the release, so it is a right press, never a carry.
  func outsidePress(_ point: CGPoint,eventType:NSEvent.EventType,external:Bool = false,contextClick:Bool = false) {
    // D454: a press on the flame-only strip under the bells is a press on what is beneath, so it counts as outside.
    guard !shellSession.detached, let window,
          !window.frame.contains(point) || CockpitShellLayout.passesThrough(point, frame: window.frame, height: layout?.passThroughHeight ?? 0) else { return }
    // The owned tray completes one toggle on mouse-up. Its mouse-down is not
    // a competing outside dismissal, including with Reduce Motion/long holds.
    let isTray=anchor()?.contains(point) == true
    #if MODELPLAN_TEST_ONLY_SPI
    verificationOutsidePress?(eventType,isTray)
    #endif
    // D204 (G3-94): nor is the ignition's. It closed the cockpit here and its mouse-up action opened it again.
    if eventType == .leftMouseDown, isTray || ignitionFrame?()?.contains(point) == true { return }
    // Spec item 1 (1.7 c): a right or other press on the icon opens the status menu; the cockpit stays while it is up.
    if isTray { return }
    // Spec item 1 (1.7 d): the widget press waits for its release (a ring carry starts only once the press moves).
    // S15: a Control-click is the widget's context menu (as a right press there); its release never reaches us.
    if eventType == .leftMouseDown, !external, !contextClick, dismissal.isArmed, widgetFrame?()?.contains(point) == true {
      widgetPress?.hold.release()
      widgetPress = (point, false, dismissal.hold(.drag))
      return
    }
    _ = dismissal.request(.outsidePress)
  }
  /// The rest of a widget press (local monitor): a move past the threshold makes it a carry, which never closes the
  /// cockpit; a release without one is a click on the widget, an outside press.
  func widgetPointer(_ eventType: NSEvent.EventType, at point: CGPoint) {
    guard var press = widgetPress else { return }
    if hypot(point.x - press.start.x, point.y - press.start.y) > Self.widgetCarryThreshold { press.moved = true }
    guard eventType == .leftMouseUp else { widgetPress = press; return }
    widgetPress = nil; press.hold.release()
    if !press.moved { _ = dismissal.request(.outsidePress) }
  }
  func endWidgetPress() { widgetPress?.hold.release(); widgetPress = nil }
}
