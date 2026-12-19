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

  // The frozen prototype uses one Gaussian with sigma equal to half its CSS blur.
  private static let attached = Shadow(offset: CGSize(width: 9, height: 6.53), sigma: 11, opacity: 0.18)
  private static let detached = Shadow(offset: CGSize(width: 13, height: 9.44), sigma: 15, opacity: 0.26)
  private static let padding = 4 * max(attached.sigma, detached.sigma)
    + max(abs(attached.offset.width), abs(attached.offset.height), abs(detached.offset.width), abs(detached.offset.height))

  private let composite = CALayer()
  private let outsideHull = CAShapeLayer()
  private let cast = CALayer()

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
    cast.shadowColor = NSColor.black.cgColor
    composite.addSublayer(cast)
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
    let shadow = detached ? Self.detached : Self.attached

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    composite.frame = bounds
    outsideHull.frame = bounds
    outsideHull.path = outside
    cast.frame = bounds
    cast.shadowPath = outline
    // The design offsets use a downward-positive Y axis.
    cast.shadowOffset = CGSize(width: shadow.offset.width, height: -shadow.offset.height)
    cast.shadowRadius = shadow.sigma
    cast.shadowOpacity = shadow.opacity
    CATransaction.commit()
  }
}
