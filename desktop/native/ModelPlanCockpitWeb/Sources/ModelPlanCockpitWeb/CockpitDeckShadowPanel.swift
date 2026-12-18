// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore

/// A child panel gives the visible Deck hull room for its cast shadow without
/// changing the Deck's placement or input.
@MainActor final class CockpitDeckShadowPanel: NSPanel {
  private struct Shadow {
    let offset: CGSize
    let sigma: CGFloat
    let opacity: Float
  }

  // Both casts share the hull outline and fall away from the upper-left lamp.
  // The Gaussian sigma is half the CSS blur in the decided shadow values.
  private static let attached = [
    Shadow(offset: CGSize(width: 0.5, height: 1), sigma: 1, opacity: 0.16),
    Shadow(offset: CGSize(width: 5, height: 8), sigma: 10, opacity: 0.14),
  ]
  private static let detached = [
    Shadow(offset: CGSize(width: 1, height: 2), sigma: 1.5, opacity: 0.20),
    Shadow(offset: CGSize(width: 10, height: 16), sigma: 16, opacity: 0.22),
  ]
  private static let padding = (attached + detached).map { shadow in
    4 * shadow.sigma + max(abs(shadow.offset.width), abs(shadow.offset.height))
  }.max() ?? 0

  private let composite = CALayer()
  private let outsideHull = CAShapeLayer()
  private let casts = [CALayer(), CALayer()]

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
    for cast in casts {
      cast.shadowColor = NSColor.black.cgColor
      composite.addSublayer(cast)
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
    let shadows = detached ? Self.detached : Self.attached

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    composite.frame = bounds
    outsideHull.frame = bounds
    outsideHull.path = outside
    for (cast, shadow) in zip(casts, shadows) {
      cast.frame = bounds
      cast.shadowPath = outline
      // The design offsets use a downward-positive Y axis.
      cast.shadowOffset = CGSize(width: shadow.offset.width, height: -shadow.offset.height)
      cast.shadowRadius = shadow.sigma
      cast.shadowOpacity = shadow.opacity
    }
    CATransaction.commit()
  }
}
