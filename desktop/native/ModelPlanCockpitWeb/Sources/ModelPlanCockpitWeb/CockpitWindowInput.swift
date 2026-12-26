// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell

/// W3: AppKit input and monitor lifetime. The host still decides dismissal, focus and navigation.
@MainActor final class CockpitWindowInput {
  private var outsideMonitor: Any?, localMonitor: Any?, switchMonitor: Any?
  private var passThroughMonitors: [Any] = []

  func installOutsideMonitors(
    globalPress: @escaping @MainActor @Sendable (NSEvent.EventType) -> Void,
    commandPressed: @escaping @MainActor @Sendable () -> Void,
    widgetPointer: @escaping @MainActor @Sendable (NSEvent.EventType, CGPoint) -> Void,
    localPress: @escaping @MainActor @Sendable (NSWindow?, CGPoint, NSEvent.EventType, Bool) -> Void
  ) {
    let events: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    // Record the app-switch intent before the resign notification that this click causes.
    outsideMonitor = NSEvent.addGlobalMonitorForEvents(matching: events) { event in
      let type = event.type
      MainActor.assumeIsolated { globalPress(type) }
    }
    switchMonitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { event in
      if event.modifierFlags.contains(.command) { MainActor.assumeIsolated { commandPressed() } }
      return event
    }
    localMonitor = NSEvent.addLocalMonitorForEvents(matching: events.union([.leftMouseDragged, .leftMouseUp])) { event in
      MainActor.assumeIsolated {
        let point = event.window?.convertPoint(toScreen: event.locationInWindow) ?? NSEvent.mouseLocation
        switch event.type {
        case .leftMouseDragged, .leftMouseUp: widgetPointer(event.type, point)
        default: localPress(event.window, point, event.type, event.modifierFlags.contains(.control))
        }
      }
      return event
    }
  }

  /// D454: the reserve under the hull holds the whole flame, a transparent strip the full width of the window. AppKit
  /// gives a window every click in its rectangle and has no per-region pass-through, so while the pointer is over the
  /// flame-only part (below the bell row, `CockpitShellLayout.passThroughHeight`) the window ignores the mouse and the
  /// click reaches whatever is beneath; it takes the mouse again as soon as the pointer leaves that strip. The global
  /// monitor sees the moves while the window ignores the mouse, the local one while it does not.
  func installPassThroughMonitors(deliver: @escaping @MainActor @Sendable (NSEvent.EventType, CGPoint, Int) -> Void) {
    // A release ends a held press, and a scroll can follow a move the window did not see (macrev2-1269-1).
    let events: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseUp, .rightMouseUp, .otherMouseUp,
                                         .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
    if let global = NSEvent.addGlobalMonitorForEvents(matching: events, handler: { event in
      MainActor.assumeIsolated { deliver(event.type, Self.screenPoint(event), Self.releasedButton(event)) }
    }) { passThroughMonitors.append(global) }
    if let local = NSEvent.addLocalMonitorForEvents(matching: events, handler: { event in
      MainActor.assumeIsolated { deliver(event.type, Self.screenPoint(event), Self.releasedButton(event)) }
      return event
    }) { passThroughMonitors.append(local) }
  }

  func removeOutsideMonitors() {
    for monitor in [outsideMonitor, localMonitor, switchMonitor].compactMap({ $0 }) { NSEvent.removeMonitor(monitor) }
    outsideMonitor = nil; localMonitor = nil; switchMonitor = nil
  }

  func removePassThroughMonitors() {
    for monitor in passThroughMonitors { NSEvent.removeMonitor(monitor) }
    passThroughMonitors.removeAll()
  }

  /// An event's screen point: in its window's coordinates when it has one; a global event of another app's window
  /// carries that window's coordinates, so the pointer's own location stands in for it.
  static func screenPoint(_ event: NSEvent) -> CGPoint {
    if let window = event.window { return window.convertPoint(toScreen: event.locationInWindow) }
    return event.windowNumber == 0 ? event.locationInWindow : NSEvent.mouseLocation
  }
  /// The button a release lets go of (-1 for any other event: `buttonNumber` is read only where it is defined).
  static let releases: [NSEvent.EventType] = [.leftMouseUp, .rightMouseUp, .otherMouseUp]
  static func releasedButton(_ event: NSEvent) -> Int { releases.contains(event.type) ? event.buttonNumber : -1 }

  static func buttonsAfterEvent(_ type: NSEvent.EventType, button: Int, held: Int) -> Int {
    guard releases.contains(type), (0..<63).contains(button) else { return held }
    return held & ~(1 << button)
  }
}

/// D88: the cockpit's own right-click menu target. WebKit's menu (Reload and the rest) is never shown.
@MainActor final class CockpitMenuTarget: NSObject {
  var fire: (() -> Void)?
  /// Never named `perform(_:)`: NSObject's `performSelector:` is also `perform(_:)` in Swift, `#selector` resolved to
  /// it, and AppKit then sent the menu item itself as the selector (unrecognized-selector crash on Detach / Put back).
  @objc(cockpitAttachmentItemChosen:) func attachmentItemChosen(_ sender: Any?) { fire?() }
  static let action = #selector(CockpitMenuTarget.attachmentItemChosen(_:))
}

@MainActor final class CockpitPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
  private(set) var deckShadow: TEOuterShadowPanel?
  override var hasShadow: Bool {
    get { super.hasShadow }
    set { super.hasShadow = deckShadow == nil && newValue }
  }
  override var alphaValue: CGFloat {
    didSet { deckShadow?.alphaValue = alphaValue }
  }
  override var level: NSWindow.Level {
    didSet { deckShadow?.level = level }
  }
  override var collectionBehavior: NSWindow.CollectionBehavior {
    didSet { deckShadow?.collectionBehavior = collectionBehavior.union(.ignoresCycle) }
  }

  /// The same shadow whether the Deck hangs from the menu bar or floats: only the finish changes it.
  func updateDeckShadow(hull: CGRect, radius: CGFloat, dark: Bool) {
    let shadow = deckShadow ?? TEOuterShadowPanel()
    deckShadow = shadow
    hasShadow = false
    shadow.place(under: self, body: convertToScreen(hull), radius: radius, cast: .window(dark: dark))
  }

  override func close() {
    if let deckShadow {
      removeChildWindow(deckShadow)
      deckShadow.close()
      self.deckShadow = nil
    }
    super.close()
  }
  /// G3-108: while a detached close waits for the page's porthole, the window is still open-sized but its top edge is
  /// about to come down by this much. A move in that wait (a drag, a programmatic origin) is judged as the closed
  /// cockpit: AppKit's constraint otherwise pulled the open-sized window down under the menu bar, so the body moved by
  /// up to the porthole band and the remembered origin (and the reopen) came back lower than where it was put.
  var pendingTopDrop: CGFloat = 0
  /// D510 (2026-11-30): the window has no minimize button (borderless, never .miniaturizable). Command-M and
  /// performMiniaturize hide it through the controller's close path, exactly like the close control; it is never
  /// miniaturized and never goes to the Dock.
  var onHideRequest: (() -> Void)?
  override func performMiniaturize(_ sender: Any?) { onHideRequest?() }
  override func miniaturize(_ sender: Any?) { onHideRequest?() }
  override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
    item.action == #selector(NSWindow.performMiniaturize(_:)) ? onHideRequest != nil : super.validateUserInterfaceItem(item)
  }
  /// F05: Command-W while the page cannot take it; returns whether the window closed for it.
  var onCloseKey: (() -> Bool)?
  /// #3302: Esc while the window is dragged puts it back; asked before the Deck routes the key to the page.
  var onDragEscape: (() -> Bool)?
  var routeHardwareScroll: ((NSEvent) -> Void)?
  var routeHardwareKey: ((NSEvent) -> Bool)?
  var deckInputOwned: (() -> Bool)?
  var onOwnedClose: (() -> Void)?
  override func performClose(_ sender: Any?) {
    if deckInputOwned?() == true { onOwnedClose?() }
    else { super.performClose(sender) }
  }
  override func sendEvent(_ event: NSEvent) {
    if event.type == .scrollWheel { routeHardwareScroll?(event) }
    if event.type == .keyDown, event.keyCode == 53, onDragEscape?() == true { return }
    if event.type == .keyDown || event.type == .keyUp, routeHardwareKey?(event) == true { return }
    super.sendEvent(event)
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if deckInputOwned?() == true, event.modifierFlags.contains(.command),
       let key = event.charactersIgnoringModifiers?.lowercased(), ["m", "w", "1", "2", "3", "4", "\r", ","].contains(key) {
      _ = routeHardwareKey?(event)
      return true
    }
    if event.type == .keyDown, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
       event.charactersIgnoringModifiers?.lowercased() == "m", onHideRequest != nil {
      onHideRequest?(); return true
    }
    if event.type == .keyDown, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
       event.charactersIgnoringModifiers?.lowercased() == "w", onCloseKey?() == true { return true }
    return super.performKeyEquivalent(with: event)
  }
  /// G3-159: the transparent reserve under the hull; AppKit's constraint judges the window without it, so the hull
  /// (not the flame margin) is what reaches the screen's bottom edge.
  var bottomOverhang: CGFloat = 0
  /// D635: the title strip in window points. While it is reachable on some display the panel keeps its frame as it is, so
  /// a detached cockpit can hang partly off an edge like a normal window; otherwise the constraint below applies.
  var reachHandle: CGRect?
  /// D635: true only while the cockpit is detached; the attached cockpit keeps the constraint it always had.
  var reachApplies: () -> Bool = { false }
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    if reachApplies(), let reachHandle, CockpitScreenSelection.reachable(frameRect, handle: reachHandle, in: NSScreen.screens.map(\.visibleFrame)) { return frameRect }
    var judged = frameRect
    if pendingTopDrop > 0, frameRect.height > pendingTopDrop { judged.size.height -= pendingTopDrop }
    let drop = max(0, bottomOverhang)
    guard judged.height > drop, drop > 0 || judged.height != frameRect.height else { return super.constrainFrameRect(frameRect, to: screen) }
    judged.origin.y += drop; judged.size.height -= drop
    var out = super.constrainFrameRect(judged, to: screen)
    out.origin.y -= drop
    return CGRect(origin: out.origin, size: frameRect.size)
  }
}
/// #3302: the part of the window that moves it, as the background of a standard window without a title bar does: every
/// place of the native Deck's metal that no key, knob, lever or screen takes. Over a page that draws its own shell it is
/// the strip that `CockpitShellLayout` leaves free. It draws nothing and leaves the pointer an arrow.
@MainActor final class CockpitWindowDragArea: NSView {
  enum Phase { case began, moved, ended, cancelled }
  var event: ((Phase, CGPoint) -> Void)?
  var inputOwned: (() -> Bool)?
  /// A right-click or Control-click on the area reaches the web view's own context menu.
  var contextMenu: ((NSEvent) -> Void)?
  /// The native Deck under this view (a sibling), asked at each press what lies there. Nil: the whole frame is free.
  weak var deck: NSView?
  /// #2083: called while the system moves the window, at the pace of the watch for the release, and never after it.
  var systemMoved: (() -> Void)?
  /// Asked after `.began`: the system moves the window, and only the press and the release are reported.
  var systemMoves: (() -> Bool)?
  /// Seams for a test, which has no real press to give to the window server.
  var systemDrag: @MainActor (NSWindow, NSEvent) -> Void = { $0.performDrag(with: $1) }
  var buttonHeld: () -> Bool = { NSEvent.pressedMouseButtons & 1 != 0 }
  private(set) var isDragging = false
  private var bySystem = false
  /// Where a system drag that was taken back started: the window server follows the pointer until the button is up.
  private(set) var putBack: CGRect?
  private var release: Task<Void, Never>?

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    guard let deck, let under = deck.hitTest(point) else { return hit }
    if under === deck { return hit }
    // The shell takes no press itself; the ring mark beside the wordmark is a picture inside it.
    return deck.subviews.contains { $0 is TEShellView && under.isDescendant(of: $0) } ? hit : nil
  }
  /// The press that brings the window forward moves it too, as on a title bar.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  private func point(_ event: NSEvent) -> CGPoint { window?.convertPoint(toScreen: event.locationInWindow) ?? .zero }

  override func mouseDown(with event: NSEvent) {
    if event.modifierFlags.contains(.control) { contextMenu?(event); return }
    guard inputOwned?() != true else { return }
    stopFollowing()
    isDragging = true
    self.event?(.began, point(event))
    guard isDragging, let window, systemMoves?() == true else { return }
    bySystem = true
    systemDrag(window, event)
    followSystemDrag()
  }
  override func mouseDragged(with event: NSEvent) {
    if isDragging, !bySystem { self.event?(.moved, point(event)) }
  }
  override func mouseUp(with event: NSEvent) { finish(at: point(event)) }
  override func rightMouseDown(with event: NSEvent) { contextMenu?(event) }

  /// Esc while the button is held. False: no drag, so the key is not this view's.
  func escape() -> Bool {
    guard isDragging else { return false }
    event?(.cancelled, .zero)
    return true
  }
  /// The controller took the drag back to `frame`, or has none.
  func stopDrag(putBack frame: CGRect?) {
    isDragging = false
    if bySystem { putBack = frame }
  }

  /// A new placement supersedes the cancelled drag's starting frame, even while the button is still down.
  func clearPutBack() { putBack = nil }

  /// The window server need not send the release of its own drag, so the button is watched until it is up.
  private func followSystemDrag() {
    release?.cancel()
    release = Task { @MainActor [weak self] in
      while true {
        try? await Task.sleep(for: .milliseconds(16))
        guard !Task.isCancelled, let self else { return }
        guard self.buttonHeld() else { self.finish(at: NSEvent.mouseLocation); return }
        self.holdPutBack()
        if self.isDragging { self.systemMoved?() }
      }
    }
  }
  private func holdPutBack() {
    if let putBack, let window, window.frame != putBack { window.setFrame(putBack, display: true) }
  }
  private func finish(at point: CGPoint) {
    holdPutBack()
    let dragging = isDragging
    stopFollowing()
    if dragging { event?(.ended, point) }
  }
  private func stopFollowing() {
    release?.cancel(); release = nil
    isDragging = false; bySystem = false; putBack = nil
  }
}
