// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor
extension CockpitWindowController {
  /// CKP-SHELL-33 (D186): only an attached rack entrance, with motion and an anchor to hang the rack from,
  /// extends the rack first.
  nonisolated static func opensRackFirst(_ entrance: CockpitEntrance, reduceMotion: Bool, detached: Bool, icon: CGRect?) -> Bool {
    entrance == .fromIcon && !reduceMotion && !detached && icon != nil
  }
  // MARK: Launch rack (CKP-SHELL-33)

  /// One 60 Hz driver moves the rack toward its target at the full-travel pace and runs the current motion (open, close,
  /// landing, flight); it stops itself when both are done.
  func runMotion(_ duration: TimeInterval, step: @escaping @MainActor (CGFloat) -> Void, done: @escaping @MainActor () -> Void) {
    animation.beginMotion(at: rackNow(), duration: duration, step: step, done: done)
    startRackTimer()
  }
  /// The driver's clock: the media clock, or the test-only manual clock while one is set.
  private func rackNow() -> TimeInterval {
    #if MODELPLAN_TEST_ONLY_SPI
    if let verificationManualRackClock { return verificationManualRackClock }
    #endif
    return CACurrentMediaTime()
  }
  private func startRackTimer() {
    refreshRack()
    ensureRackTimer()
  }
  /// The 60 Hz driver runs only while the boom slides, its clamp moves or a motion runs; nothing animates at rest.
  func ensureRackTimer() {
    #if MODELPLAN_TEST_ONLY_SPI
    let manual = verificationManualRackClock != nil
    #else
    let manual = false
    #endif
    animation.ensureTimer(manual: manual) { [weak self] in self?.rackTick() }
  }
  func rackTick() {
    let now = rackNow(), dt = animation.elapsed(at: now)
    if rackExtension != rackTarget {
      let step = CGFloat(dt / rackPace)
      rackExtension = rackExtension < rackTarget ? min(rackTarget, rackExtension + step) : max(rackTarget, rackExtension - step)
    }
    clampClosure = Self.advanceClamp(clampClosure, toward: clampTarget(), by: dt, reduceMotion: appearance.reduceMotion)
    openClampIfDeparted()
    if animation.stepMotion(at: now) {
      syncPassThrough() // D454 (macrev2-1269-1): the window moved under the pointer this tick
      if !animation.isMoving { moveDeckLight() } // #2083: the last step can be too short for a draw of its own
    }
    refreshRack()
    if rackExtension == rackTarget, !rackSettledWaiters.isEmpty {
      let waiters = rackSettledWaiters; rackSettledWaiters = []
      waiters.forEach { $0() }
    }
    if !animation.isMoving, rackExtension == rackTarget, rackSettledWaiters.isEmpty, clampClosure == clampTarget() {
      animation.stopTimer()
    }
  }
  /// The clamp moves at its own pace (`CockpitDockingBoom.clampTravel`), at once under Reduce Motion.
  nonisolated static func advanceClamp(_ closure: CGFloat, toward target: CGFloat, by dt: TimeInterval, reduceMotion: Bool) -> CGFloat {
    if reduceMotion { return target }
    let step = CGFloat(max(0, dt) / CockpitDockingBoom.clampTravel)
    return closure < target ? min(target, closure + step) : max(target, closure - step)
  }
  /// The attached cockpit is at rest in its home place (not detached, not entering, flying or moving).
  private var cockpitHome: Bool { window != nil && shown && !shellSession.detached && !entering && !flying && !animation.isMoving }
  /// A releasing clamp opens while the cockpit is held at home (D439).
  func clampTarget() -> CGFloat {
    CockpitDockingBoom.clampTarget(slide: rackExtension, cockpitHome: cockpitHome && !clampReleasing)
  }
  func extendRack() {
    guard rackIcon() != nil else { rackTarget = 0; return }
    rackPace = CockpitLaunchRackTiming.fullTravel; rackTarget = 1
    if appearance.reduceMotion { rackExtension = 1 }
    startRackTimer()
  }
  func retractRack() {
    rackPace = CockpitLaunchRackTiming.fullTravel; rackTarget = 0
    if appearance.reduceMotion { rackExtension = 0 }
    startRackTimer()
  }
  func reportLanded() {
    #if MODELPLAN_TEST_ONLY_SPI
    verificationLanded?(rackExtension)
    #endif
  }
  func whenRackSettled(_ body: @escaping @MainActor () -> Void) {
    if rackExtension == rackTarget { body(); return }
    rackSettledWaiters.append(body); startRackTimer()
  }
  /// Ends a running entrance, landing or flight at once, in its final state (a drag, a close or another key press).
  func finishEntrance(completesOpen: Bool = true) {
    guard entering || animation.isMoving || flying || !rackSettledWaiters.isEmpty else { return }
    // D439 (macrev2-1207-1, round 3): an interrupted release hold (a drag, a key or a close during it) ends with the clamp open,
    // in the same step and before anything below moves the boom or the cockpit.
    if clampReleasing { releaseClampNow() }
    animation.cancelMotion(); rackSettledWaiters = []
    defer { moveDeckLight() } // #2083: the motion ends here, short of its last step
    if flying { flying = false; latch(); return }
    if entering {
      entering = false; rackHidesInHome = false
      // The ended motion's own completion no longer runs, so its receipt is given here (a drag or a key press, not a close).
      if completesOpen { timing(transitionTiming.openStage("animation-complete")) }
      window?.alphaValue = 1
      rackExtension = rackIcon() != nil && !shellSession.detached ? 1 : 0; rackTarget = rackExtension
      if !shellSession.detached, let frame = layout?.frame { window?.setFrame(frame, display: true) }
      refreshRack(); return
    }
    // A key detach's landing: it stays where it is now (a drag or the user may have moved it), rack in, nozzles out.
    // The boom leaves, so the clamp is open first (D439).
    releaseClampNow()
    rackExtension = 0; rackTarget = 0; ignite(false)
    // P2-50: only a detached cockpit has a place of its own to keep.
    if shellSession.detached, let window { stand(at: window.frame) }
    refreshRack()
  }
  /// D439: opens the clamp at once (no hold), for a path that cannot wait for it: a pointer-driven tear-off, an
  /// interrupted hold, Reduce Motion. Callers run it before they change the boom's extension or the cockpit's frame.
  func releaseClampNow() { clampReleasing = false; clampClosure = 0 }
  /// D439 (macrev2-1207-1, round 3) backstop: the clamp is never closed on a boom that is not fully down or a cockpit that is
  /// not held at home. Any path that leaves without the hold (one this file does not know of yet) opens it at once
  /// instead of carrying a closed clamp away.
  private func openClampIfDeparted() {
    if clampClosure > 0, !clampReleasing, rackExtension < 1 || !cockpitHome { clampClosure = 0 }
  }
  func stopRack() {
    animation.cancelMotion(); rackSettledWaiters = []; flying = false; clampClosure = 0; clampReleasing = false
    animation.stopTimer()
    endLaunchBurn(); ignite(false)
    rack.close()
  }
  /// Places and draws the rack for the current state: hidden inside the cockpit below its shoulder line (the attached
  /// frame while the open or close runs), so nothing of it shows through the window (D175).
  func refreshRack() {
    guard !usesTE, let window, !ending else { return }
    var hidden: CGRect?, outline: [CGPoint]?
    if let layout {
      let frame = rackHidesInHome ? layout.frame : window.frame
      let drop = layout.rackMaskDrop(windowHeight: frame.height)
      hidden = CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: max(0, frame.height - drop))
      // b7-owner-15: the boom is hidden only where the cockpit is drawn; left of the shoulder the canopy frame falls away
      // and the clamp hangs over empty space, whole.
      outline = layout.rackHiddenOutline(frame: frame)
    }
    // The canopy line the clamp meets: the attached frame's shoulder, known while the cockpit is home or the rack hides
    // in it (an open or close); otherwise the rack keeps the last one.
    var line: (y: CGFloat, closed: CGFloat)?
    if cockpitHome || rackHidesInHome || clampReleasing, let hidden, let layout {
      // How closed the shutter is (0 open ... 1 closed), from the mask line's depth, which follows the slab.
      let frame = rackHidesInHome ? layout.frame : window.frame
      line = (hidden.maxY, layout.shutterClosure(windowHeight: frame.height))
    }
    let home = cockpitHome || clampReleasing
    if appearance.reduceMotion { clampClosure = clampTarget() }
    openClampIfDeparted()
    // The clamp closes once the cockpit is home and opens as soon as it leaves; the driver runs only for that travel.
    if clampClosure != clampTarget() { ensureRackTimer() }
    // The lug is part of the canopy frame: drawn at the attach point only while the cockpit is attached at home (or held
    // there while the clamp releases it). A prewarmed (never shown) page has no rack on screen.
    // D378: under a hidden status item the boom hangs from the menu-bar edge anchor at that anchor's own width, so its
    // left side stays on the notch's right edge. D538 sets a fixed width for a visible item.
    let icon = (rackExtension > 0 || clampClosure > 0) && shown ? rackIcon() : nil
    rack.update(icon: icon, width: icon != nil && anchor() == nil ? icon?.width : nil, cockpit: window, hidden: hidden, outline: outline, line: line,
                slide: rackExtension, closure: clampClosure, lugShown: home)
    #if MODELPLAN_TEST_ONLY_SPI
    verificationRackDrawn?()
    #endif
  }
  /// The nozzles: the page's amber glow on every base bell (D178/D186). Not under Reduce Motion.
  func ignite(_ on: Bool) {
    ignitionRequested = on
    applyIgnition()
  }
  /// D459 (owner, 2026-11-26): the engine flames are the cockpit's own thrust. The page draws full thrust while the host
  /// ignites, out while detached and parked (D468: it fades away after the burn; thrust.ts) and ember while docked (view.ts). A detach, by key or by tearing the cockpit off the
  /// boom with a drag, is a launch: full thrust for `CockpitLaunchRackTiming.launchBurn` from the moment it leaves, on
  /// top of whatever the motion itself asks for. None under Reduce Motion (no ignition at all then).
  func startLaunchBurn() {
    endLaunchBurn()
    guard !appearance.reduceMotion else { return }
    launchBurning = true; applyIgnition()
    launchBurnTask = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: .milliseconds(Int(CockpitLaunchRackTiming.launchBurn * 1_000))) } catch { return }
      guard let self else { return }
      self.launchBurnTask = nil; self.launchBurning = false; self.applyIgnition()
    }
  }
  /// The launch burn ends early once the cockpit is home again or the page goes away.
  func endLaunchBurn() {
    launchBurnTask?.cancel(); launchBurnTask = nil
    guard launchBurning else { return }
    launchBurning = false; applyIgnition()
  }
  private func applyIgnition() {
    let value = (ignitionRequested || launchBurning) && !appearance.reduceMotion
    guard value != ignited else { return }
    ignited = value
    #if MODELPLAN_TEST_ONLY_SPI
    verificationIgnition?(value)
    #endif
    guard bridge.ready, !bridge.blocked, !ending, let raw = try? bridge.setIgnition(value) else { return }
    // A page that cannot paint the glow keeps working; the glow is decoration.
    delivery.send(raw, onRejected: { true })
  }
  static func lerp(_ a: CGRect, _ b: CGRect, _ t: CGFloat) -> CGRect {
    CGRect(x: a.minX + (b.minX - a.minX) * t, y: a.minY + (b.minY - a.minY) * t,
           width: a.width + (b.width - a.width) * t, height: a.height + (b.height - a.height) * t)
  }

}
