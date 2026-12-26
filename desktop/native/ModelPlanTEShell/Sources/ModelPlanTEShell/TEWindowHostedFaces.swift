// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// The window's faces for views it hosts but does not build (#3151): the fonts and colours of its rows and the drawing of
/// its own keys, switches and menu control, so a hosted part reads as the same window.
extension TEWindowFrame {
  public enum HostedText: Sendable { case name, note, muted, heading }

  public static func hostedFont(_ role: HostedText) -> NSFont {
    typealias P = WindowDesign.Page
    guard TEWindowLook.isDrawn else {
      switch role {
      case .name: return .systemFont(ofSize: NSFont.systemFontSize)
      case .note, .muted: return .systemFont(ofSize: NSFont.smallSystemFontSize)
      case .heading: return .systemFont(ofSize: NSFont.smallSystemFontSize, weight: .semibold)
      }
    }
    switch role {
    case .name: return latinFont(P.nameSize, .medium)
    case .note, .muted: return latinFont(P.noteSize, .medium)
    case .heading: return latinFont(P.groupSize, .semibold)
    }
  }

  public static func hostedColor(_ role: HostedText, finish: Finish) -> NSColor {
    let palette = TEWindowPalette(finish: finish)
    switch role {
    case .name: return palette.ink
    case .note, .heading: return palette.ink2
    case .muted: return palette.ink3
    }
  }

  private static func keyInk(_ title: String, finish: Finish) -> NSAttributedString {
    TEWindowDrawing.text(title, color: TEWindowPalette(finish: finish).ink(.grey), tracking: WindowDesign.Typography.keyTracking)
  }

  /// `narrow` is a key that carries one arrow.
  public static func hostedKeySize(_ title: String, narrow: Bool, finish: Finish) -> NSSize {
    let k = WindowDesign.Key.self
    let width = narrow ? k.height : max(k.minimumWidth, ceil(keyInk(title, finish: finish).size().width + 2 * k.pad))
    return NSSize(width: width, height: k.height)
  }

  public static func drawHostedKey(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool, finish: Finish) {
    let ink = keyInk(title, finish: finish)
    TEWindowDrawing.drawKey(bounds, radius: WindowDesign.Key.radius, palette: TEWindowPalette(finish: finish), style: .grey,
                            pressed: pressed, enabled: enabled) { color in
      TEWindowDrawing.text(ink, in: bounds)
      if focused { TEWindowDrawing.focus(bounds, ink: color) }
    }
  }

  public static func hostedSwitchSize(_ labels: [String]) -> NSSize {
    let r = WindowDesign.Rocker.self
    return NSSize(width: TEWindowDrawing.rockerWidths(labels).reduce(2 * r.inset, +), height: r.height)
  }

  public static func drawHostedSwitch(_ labels: [String], selected: Int, in bounds: NSRect, enabled: Bool, focused: Bool,
                                      finish: Finish) {
    let context = NSGraphicsContext.current?.cgContext
    context?.saveGState()
    if !enabled {
      context?.setAlpha(WindowDesign.Page.disabledControlOpacity)
      context?.beginTransparencyLayer(auxiliaryInfo: nil)
    }
    TEWindowDrawing.drawRocker(labels, widths: TEWindowDrawing.rockerWidths(labels), selected: selected, in: bounds,
                               palette: TEWindowPalette(finish: finish), focused: focused)
    if !enabled { context?.endTransparencyLayer() }
    context?.restoreGState()
  }

  private static func popupInk(_ title: String, finish: Finish) -> NSAttributedString {
    TEWindowDrawing.text(title, color: TEWindowPalette(finish: finish).lightInk)
  }

  public static func hostedPopupSize(_ title: String, finish: Finish) -> NSSize {
    let p = WindowDesign.Popup.self
    return NSSize(width: ceil(p.leftPad + popupInk(title, finish: finish).size().width + p.gap + p.arrowWidth + p.rightPad),
                  height: WindowDesign.Key.height)
  }

  public static func drawHostedPopup(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool,
                                     finish: Finish) {
    TEWindowDrawing.drawPopup(popupInk(title, finish: finish), in: bounds, palette: TEWindowPalette(finish: finish),
                              pressed: pressed, enabled: enabled, focused: focused)
  }

  /// A sunk field, like the empty part of a switch.
  public static func drawHostedField(in bounds: NSRect, finish: Finish) {
    guard TEWindowLook.isDrawn else { return } // A standard field draws itself.
    let palette = TEWindowPalette(finish: finish)
    let r = WindowDesign.Rocker.self
    TEWindowDrawing.fill(bounds, radius: r.radius, color: .black.withAlphaComponent(r.outsideDark))
    TEWindowDrawing.fill(bounds.insetBy(dx: r.outsideEdge, dy: r.outsideEdge), radius: r.segmentRadius, color: palette.well)
  }

  /// The line between two groups: a dark hairline over a light one. `bounds` is two points high.
  public static func drawHostedGroupLine(in bounds: NSRect, finish: Finish) {
    let palette = TEWindowPalette(finish: finish)
    palette.groupLine.setFill()
    NSRect(x: bounds.minX, y: bounds.minY + 1, width: bounds.width, height: 1).fill()
    palette.groupLight.setFill()
    NSRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: 1).fill()
  }
}
#endif
