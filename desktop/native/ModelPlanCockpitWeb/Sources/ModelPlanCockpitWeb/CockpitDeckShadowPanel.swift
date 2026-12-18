// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore

/// The native Deck fills its content rect. A child panel supplies room outside
/// that rect for the cast shadow without changing the Deck's placement or input.
@MainActor final class CockpitDeckShadowPanel: NSPanel {
  private struct Component {
    let x: CGFloat
    let y: CGFloat
    let blur: CGFloat
    let opacity: Float
  }

  private static let attachedContact = Component(x: 0.5, y: 1, blur: 2, opacity: 0.16)
  private static let attachedAmbient = Component(x: 5, y: 8, blur: 20, opacity: 0.14)
  private static let detachedContact = Component(x: 1, y: 2, blur: 3, opacity: 0.20)
  private static let detachedAmbient = Component(x: 10, y: 16, blur: 32, opacity: 0.22)
  private static let attached = [attachedContact, attachedAmbient]
  private static let detached = [detachedContact, detachedAmbient]
  private static let padding: CGFloat = (attached + detached).map { 3 * $0.blur + max(abs($0.x), abs($0.y)) }.max() ?? 0

  private let composite = CALayer()
  private let outsideHull = CAShapeLayer()
  private let lobes = [CALayer(), CALayer()]

  init(hull: CGRect, radius: CGFloat, detached: Bool) {
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isReleasedWhenClosed = false
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    ignoresMouseEvents = true
    hidesOnDeactivate = false
    isExcludedFromWindowsMenu = true
    let view = NSView(frame: .zero)
    view.layer = composite
    view.wantsLayer = true
    contentView = view
    outsideHull.fillRule = .evenOdd
    outsideHull.fillColor = NSColor.black.cgColor
    composite.mask = outsideHull
    for lobe in lobes {
      lobe.shadowColor = NSColor.black.cgColor
      composite.addSublayer(lobe)
    }
    update(hull: hull, radius: radius, detached: detached)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

  func update(hull: CGRect, radius: CGFloat, detached: Bool) {
    let padding = Self.padding
    let frame = hull.insetBy(dx: -padding, dy: -padding)
    if self.frame != frame { setFrame(frame, display: false) }
    let bounds = CGRect(origin: .zero, size: frame.size)
    let outline = CGPath(roundedRect: bounds.insetBy(dx: padding, dy: padding),
                         cornerWidth: radius, cornerHeight: radius, transform: nil)
    let outside = CGMutablePath()
    outside.addRect(bounds)
    outside.addPath(outline)

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    composite.frame = bounds
    outsideHull.frame = bounds
    outsideHull.path = outside
    for (lobe, component) in zip(lobes, detached ? Self.detached : Self.attached) {
      lobe.frame = bounds
      lobe.shadowPath = outline
      // The design offsets use a downward-positive Y axis.
      lobe.shadowOffset = CGSize(width: component.x, height: -component.y)
      lobe.shadowRadius = component.blur
      lobe.shadowOpacity = component.opacity
    }
    CATransaction.commit()
  }
}
