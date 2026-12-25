// SPDX-License-Identifier: MIT
import AppKit

/// One display as the cockpit and the launch field see it, in global screen coordinates (bottom-left origin).
/// A plain value so placement can be tested with any arrangement of displays.
public struct CockpitScreen: Equatable, Sendable {
  public let frame: CGRect
  public let visibleFrame: CGRect
  /// D378: the x (global) of the camera housing's right edge on a display with a notch, nil without one.
  public let notchRightEdge: CGFloat?
  /// #2634: the display itself, wherever it stands and whatever its resolution; nil when the system names none.
  public let identity: String?
  public init(frame: CGRect, visibleFrame: CGRect, notchRightEdge: CGFloat? = nil, identity: String? = nil) {
    self.frame = frame; self.visibleFrame = visibleFrame; self.notchRightEdge = notchRightEdge; self.identity = identity
  }
  /// The display's UUID: unlike its number it survives unplugging and restarting.
  @MainActor public static func identity(_ screen: NSScreen) -> String? {
    guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
          let uuid = CGDisplayCreateUUIDFromDisplayID(CGDirectDisplayID(number.uint32Value)) else { return nil }
    return CFUUIDCreateString(nil, uuid.takeRetainedValue()) as String
  }
  /// D378: the notch's right edge from the system: the unobscured top-right area ends there. Measured from the screen's
  /// right edge by that area's width, so it does not depend on which coordinate space AppKit reports the area in.
  @MainActor public static func notchRightEdge(_ screen: NSScreen) -> CGFloat? {
    guard screen.safeAreaInsets.top > 0, let right = screen.auxiliaryTopRightArea, right.width > 0, right.width < screen.frame.width else { return nil }
    return screen.frame.maxX - right.width
  }
}

/// Build 14c (G3-79, G3-80) and D627 (owner 12-08, supersedes build 15's G3-128): which display the cockpit and the
/// launch field use. Attached, it is the display of what was clicked (the app's target: the clicked menu bar icon's
/// display, else the widget's); a detached open goes to the screen the user clicked on, a drag follows the pointer to
/// any display, and a remembered position is replayed only while it is still on some display.
public enum CockpitScreenSelection {
  /// The system's displays, the main one (the key window's) first so it is the fallback.
  @MainActor public static func system() -> [CockpitScreen] {
    let main = NSScreen.main
    let ordered = (main.map { [$0] } ?? []) + NSScreen.screens.filter { $0 != main }
    return ordered.map { CockpitScreen(frame: $0.frame, visibleFrame: $0.visibleFrame, notchRightEdge: CockpitScreen.notchRightEdge($0),
                                       identity: CockpitScreen.identity($0)) }
  }
  /// The display under `point`. Edges count (the pointer can rest on a display's top or right edge), and the first
  /// display listed wins where two touch.
  public static func containing(_ point: CGPoint, in screens: [CockpitScreen]) -> CockpitScreen? {
    guard point.x.isFinite, point.y.isFinite else { return nil }
    return screens.first { $0.frame.minX <= point.x && point.x <= $0.frame.maxX && $0.frame.minY <= point.y && point.y <= $0.frame.maxY }
  }
  /// The display that shows most of `rect`, or nil when it is on none.
  public static func overlapping(_ rect: CGRect, in screens: [CockpitScreen]) -> CockpitScreen? {
    guard !rect.isNull, !rect.isInfinite else { return nil }
    let probe = rect.isEmpty ? CGRect(origin: rect.origin, size: CGSize(width: 1, height: 1)) : rect
    var best: (CockpitScreen, CGFloat)?
    for screen in screens {
      let shared = screen.frame.intersection(probe)
      guard !shared.isNull, !shared.isEmpty else { continue }
      let area = shared.width * shared.height
      if area > (best?.1 ?? 0) { best = (screen, area) }
    }
    return best?.0
  }
  /// Where a detached open goes: the display the user clicked on (`point`), else the menu bar icon's display, else the first.
  public static func openScreen(point: CGPoint?, anchor: CGRect?, screens: [CockpitScreen]) -> CockpitScreen? {
    if let point, let screen = containing(point, in: screens) { return screen }
    if let anchor, let screen = overlapping(anchor, in: screens) { return screen }
    return screens.first
  }
  /// D627 (owner 12-08, supersedes G3-128's "always the status item's display"): where an attached cockpit, its launch
  /// rack and a put back go. `target` is the app's choice, the display of what was clicked: a click on the menu bar icon
  /// -> that copy's display; the widget's red button and every other open (shortcut, auto open, reopen, put back) -> the
  /// widget's display. It wins over an icon reported on another display. Without a target (no app), the icon's display.
  /// The status item window's display and the display at the global origin are never used: AppKit moves that window
  /// to the last active menu bar, which made the open alternate between displays (owner report b10-owner-124).
  /// Reference: CodexBar and Pulse hang their status item's menu from the button that was clicked (AppKit drops
  /// `NSStatusItem.menu` from the pressed copy, on its display); the widget's display has no reference (our own widget).
  public static func attachedScreen(target: CGRect?, anchor: CGRect?, screens: [CockpitScreen]) -> CockpitScreen? {
    if let target, let screen = screens.first(where: { $0.frame == target }) { return screen }
    if let anchor, let screen = overlapping(anchor, in: screens) { return screen }
    return screens.first
  }
  /// `rect` moved just enough to lie inside `usable` (its left and bottom edges win when it is larger).
  /// `bottomOverhang` lets the bottom edge go that far below `usable` (the top edge rule is unchanged).
  public static func clamp(_ rect: CGRect, into usable: CGRect, bottomOverhang: CGFloat = 0) -> CGRect {
    let floor = usable.minY - max(0, bottomOverhang)
    return CGRect(x: max(usable.minX, min(rect.minX, usable.maxX - rect.width)),
           y: max(floor, min(rect.minY, usable.maxY - rect.height)),
           width: rect.width, height: rect.height)
  }
  /// D635 (owner 12-08 and 12-09, b10-owner-154 / b11-owner-3): the detached cockpit moves like a normal macOS window. It
  /// may hang partly off the left, right and bottom edges of a display; about 40 pt of its title strip always stay on
  /// screen so it can be grabbed back. The strip is `handle` (in window points from the window's origin): at least
  /// `reachMinWidth` of its width (all of it when it is narrower) and its whole height must lie inside the visible frame
  /// of some display. The top edge still stops at the visible
  /// frame's top, below the menu bar, so the strip is never under it.
  public static let reachMinWidth: CGFloat = 40
  /// True when the title strip of a window at `rect` is reachable on one of `usables` (see `reachMinWidth`) and the window's
  /// top edge is not above that display's visible frame (it never goes under the menu bar).
  public static func reachable(_ rect: CGRect, handle: CGRect, in usables: [CGRect]) -> Bool {
    let strip = handle.offsetBy(dx: rect.minX, dy: rect.minY)
    let reach = min(handle.width, reachMinWidth)
    let eps: CGFloat = 1e-6
    return usables.contains { usable in
      min(strip.maxX, usable.maxX) - max(strip.minX, usable.minX) >= reach - eps
        && strip.minY >= usable.minY - eps && rect.maxY <= usable.maxY + eps
    }
  }
  /// D635: `rect` moved just enough to keep its title strip reachable on `usable` (and its top edge at or below the top
  /// of `usable`); the rest of the window may hang off the left, right and bottom edges. A `usable` too small for the
  /// strip falls back to the whole-window clamp.
  public static func clamp(_ rect: CGRect, handle: CGRect, into usable: CGRect) -> CGRect {
    let reach = min(handle.width, reachMinWidth)
    let lowX = usable.minX + reach - handle.maxX, highX = usable.maxX - reach - handle.minX
    let lowY = usable.minY - handle.minY
    guard lowX <= highX, handle.height <= usable.height else { return clamp(rect, into: usable) }
    return CGRect(x: min(max(rect.minX, lowX), highX),
                  y: min(max(rect.minY, lowY), usable.maxY - rect.height),
                  width: rect.width, height: rect.height)
  }
  /// D635: the share (0...1) of `rect`'s area that lies on the visible frames `usables` (displays do not overlap).
  public static func visibleFraction(_ rect: CGRect, in usables: [CGRect]) -> CGFloat {
    let area = rect.width * rect.height
    guard area > 0 else { return 0 }
    let seen = usables.reduce(CGFloat(0)) { sum, usable in
      let part = usable.intersection(rect)
      return part.isNull ? sum : sum + part.width * part.height
    }
    return min(1, seen / area)
  }
  /// D635: a window with less than this share on screen is "mostly off-screen"; a reopen pulls it back.
  public static let mostlyOffScreenBelow: CGFloat = 0.5
  /// D635: a window of `size` centred in `usable` (Window > Center, Move to display, Bring Cockpit Back), its top edge at
  /// or below the top of `usable` and its strip reachable.
  public static func centered(_ size: CGSize, in usable: CGRect, handle: CGRect) -> CGRect {
    let rect = CGRect(x: (usable.midX - size.width / 2).rounded(), y: (usable.midY - size.height / 2).rounded(), width: size.width, height: size.height)
    return clamp(rect, handle: handle, into: usable)
  }
  /// D635: on a reopen, the origin a mostly off-screen window is pulled back to (centred on the display that holds most of
  /// it); nil when it is not mostly off-screen or no display holds any of it. Dragging may leave a window half out; only
  /// a reopen pulls it back.
  public static func reopenOrigin(origin: CGPoint, size: CGSize, screens: [CockpitScreen], handle: CGRect) -> CGPoint? {
    guard origin.x.isFinite, origin.y.isFinite, size.width > 0, size.height > 0 else { return nil }
    let rect = CGRect(origin: origin, size: size)
    guard visibleFraction(rect, in: screens.map(\.visibleFrame)) < mostlyOffScreenBelow,
          let screen = overlapping(rect, in: screens.filter { !$0.visibleFrame.intersection(rect).isEmpty }) else { return nil }
    return centered(size, in: screen.visibleFrame, handle: handle).origin
  }
  /// A remembered window origin replayed: kept (clamped into its display's visible frame) only while a window of
  /// `size` there still overlaps some display's visible frame; nil when that display is gone or has moved away.
  /// D635: with a title `handle` the frame is kept as it was while the strip is still reachable on some display (a
  /// window that hangs partly off an edge stays there), and is otherwise moved just enough to make it reachable.
  public static func replayFrame(origin: CGPoint, size: CGSize, screens: [CockpitScreen], bottomOverhang: CGFloat = 0,
                                 handle: CGRect? = nil) -> CGRect? {
    guard origin.x.isFinite, origin.y.isFinite, size.width > 0, size.height > 0 else { return nil }
    let rect = CGRect(origin: origin, size: size)
    let visible = screens.filter { !$0.visibleFrame.intersection(rect).isEmpty }
    guard let screen = overlapping(rect, in: visible) ?? visible.first else { return nil }
    if let handle {
      if reachable(rect, handle: handle, in: visible.map(\.visibleFrame)) { return rect }
      return clamp(rect, handle: handle, into: screen.visibleFrame)
    }
    return clamp(rect, into: screen.visibleFrame, bottomOverhang: bottomOverhang)
  }
  /// A drag of a window that started at `start`: it moves with the pointer and stays inside the visible frame of the
  /// display under the pointer, so it can be taken to any display. `inset` keeps a margin from that frame's edges.
  /// `bottomOverhang` (G3-159): the transparent strip under the visible body (the base bells' flame reserve) may hang
  /// below the display's bottom edge, so the body itself, not the window, reaches it.
  /// D635: with a title `handle` only the strip is held on the display (see `clamp(_:handle:into:)`); `bottomOverhang` is unused.
  public static func dragFrame(start: CGRect, from: CGPoint, to pointer: CGPoint, screens: [CockpitScreen],
                               fallback: CGRect?, inset: CGFloat = 0, bottomOverhang: CGFloat = 0, handle: CGRect? = nil) -> CGRect {
    let moved = start.offsetBy(dx: pointer.x - from.x, dy: pointer.y - from.y)
    guard let usable = containing(pointer, in: screens)?.visibleFrame ?? overlapping(moved, in: screens)?.visibleFrame ?? fallback
    else { return moved }
    let inner = usable.insetBy(dx: inset, dy: inset)
    if let handle { return clamp(moved, handle: handle, into: inner.isEmpty ? usable : inner) }
    return clamp(moved, into: inner.isEmpty ? usable : inner, bottomOverhang: bottomOverhang)
  }
}
