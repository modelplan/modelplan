// SPDX-License-Identifier: MIT
import AppKit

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
  private(set) var deckShadow: CockpitDeckShadowPanel?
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

  func updateDeckShadow(hull: CGRect, radius: CGFloat, detached: Bool) {
    let hullOnScreen = convertToScreen(hull)
    if let deckShadow {
      deckShadow.update(hull: hullOnScreen, radius: radius, detached: detached)
      return
    }
    hasShadow = false
    let shadow = CockpitDeckShadowPanel(hull: hullOnScreen, radius: radius, detached: detached)
    shadow.alphaValue = alphaValue
    shadow.level = level
    shadow.collectionBehavior = collectionBehavior.union(.ignoresCycle)
    deckShadow = shadow
    addChildWindow(shadow, ordered: .below)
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
/// The drag area of the expanded cockpit's top strip. Hovering it shows an open hand (closed while
/// dragging). D227 (owner 2026-11-12, G3-99): it draws nothing, no grip dots, on hover or while dragging.
@MainActor final class CockpitTitleDrag: NSView {
  enum Phase { case began, moved, ended, cancelled }
  var event: ((Phase, CGPoint) -> Void)?
  var inputOwned: (() -> Bool)?
  /// Right-click on the strip reaches the web view's own context menu.
  var contextMenu: ((NSEvent) -> Void)?
  private(set) var isHovered = false
  private(set) var isDragging = false {
    didSet { if isDragging != oldValue { window?.invalidateCursorRects(for: self) } }
  }
  /// What the pointer shows over the strip: an open hand, a closed hand while dragging.
  func resetDragState() { isDragging = false }
  var currentCursor: NSCursor { isDragging ? .closedHand : .openHand }
  override var acceptsFirstResponder: Bool { true }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
  }
  override func resetCursorRects() { addCursorRect(bounds, cursor: currentCursor) }
  override func mouseEntered(with event: NSEvent) { isHovered = true }
  override func mouseExited(with event: NSEvent) { isHovered = false }
  private func point(_ event: NSEvent) -> CGPoint { window?.convertPoint(toScreen: event.locationInWindow) ?? .zero }
  override func mouseDown(with event: NSEvent) {
    guard inputOwned?() != true else { return }
    window?.makeFirstResponder(self); isDragging = true; currentCursor.set(); self.event?(.began, point(event))
  }
  override func mouseDragged(with event: NSEvent) { self.event?(.moved, point(event)) }
  override func mouseUp(with event: NSEvent) {
    isDragging = false; currentCursor.set(); self.event?(.ended, point(event))
  }
  override func rightMouseDown(with event: NSEvent) { contextMenu?(event) }
  override func cancelOperation(_ sender: Any?) { isDragging = false; event?(.cancelled, .zero) }
  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53 { isDragging = false; self.event?(.cancelled, .zero) } else { super.keyDown(with: event) }
  }
}
