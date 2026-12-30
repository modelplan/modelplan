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
    guard window != nil, !ending, !closing, !deckInputOwned else { return nil }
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
    guard let window, !closing else { return }
    if deckInputOwned { cancelDrag(); return }
    switch phase {
    case .began:
      finishMotion()
      putBackActivation.beginPutBack() // a drag may end in the catch zone
      dragStart = (point, window.frame, shellSession.detached)
    case .moved:
      guard let start = dragStart else { return }
      let dx = point.x - start.point.x, dy = point.y - start.point.y
      guard shellSession.detached || hypot(dx, dy) * window.backingScaleFactor > 12 else { return }
      let newlyDetached = !shellSession.detached
      shellSession.detached = true
      if newlyDetached {
        updateAppearance(appearance)
      }
      // Build 14c (G3-79): the window stays inside the display under the pointer, so it can go to any display.
      window.setFrame(dragFrame(start: start.frame, from: start.point, to: point), display: true)
    case .ended:
      guard let start = dragStart else { return }; dragStart = nil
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
        forgetPlace(window.frame) // P2-50 rule 7: a put back clears the record of the display it leaves
        guard !appearance.reduceMotion else { latch(); return }
        returnHome(from: window.frame, to: home, duration: 0.3)
      } else {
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
  /// The catch zone is checked on release, on the display that received the drop.
  func inCatchZone(_ frame: CGRect) -> Bool {
    guard let home = attachedHome() else { return false }
    return CockpitDeckPlacement.snaps(frame, to: home)
  }
  /// D635: the title strip in window points; a drag holds only this on a display, the rest of the window may hang off the edges.
  private var titleHandle: CGRect? { layout?.scaledTitleDragFrame ?? placement()?.fit.scaledTitleDragFrame }
  /// A drag's frame: on the display under the pointer (the test placement's usable frame under the SPI seam).
  func dragFrame(start: CGRect, from: CGPoint, to point: CGPoint) -> CGRect {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationPlacement {
      return CockpitScreenSelection.dragFrame(start: start, from: from, to: point, screens: [], fallback: verificationPlacement.usable,
                                                handle: titleHandle)
    }
    #endif
    return CockpitScreenSelection.dragFrame(start: start, from: from, to: point, screens: screens(), fallback: environment()?.0,
                                            handle: titleHandle)
  }
  func cancelDrag() {
    dragRegion?.stopDrag(putBack: dragStart?.frame)
    guard let start = dragStart else { return }; dragStart = nil
    let changed = shellSession.detached != start.detached
    shellSession.detached = start.detached; window?.setFrame(start.frame, display: true)
    updateAppearance(appearance)
    if changed { onShellChanged?(); onPresenceChanged?(false) }
  }
  func installOutsideMonitors() {
    window?.acceptsMouseMovedEvents = true
    input.installOutsideMonitors(
      globalPress: { [weak self] type in self?.globalPress(eventType: type) },
      commandPressed: { [weak self] in self?.userSwitchesAway() },
      widgetPointer: { [weak self] type, point in self?.widgetPointer(type, at: point) },
      localPress: { [weak self] window, point, type, contextClick in
        self?.localPress(in: window, at: point, eventType: type, contextClick: contextClick)
      })
  }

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
          !window.frame.contains(point) else { return }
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
