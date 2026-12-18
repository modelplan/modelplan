// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore

/// The native Deck fills its content rect. A child panel supplies room outside
/// that rect for the cast shadow without changing the Deck's placement or input.
@MainActor final class CockpitDeckShadowPanel: NSPanel {
  private struct Component {
    let blur: CGFloat
    let opacity: Float
  }

  // The frozen prototype defines one cast direction for both components.
  private static let attachedOffset = CGSize(width: 9, height: 6.53)
  private static let detachedOffset = CGSize(width: 13, height: 9.44)
  private static let attachedContact = Component(blur: 2, opacity: 0.16)
  private static let attachedAmbient = Component(blur: 20, opacity: 0.14)
  private static let detachedContact = Component(blur: 3, opacity: 0.20)
  private static let detachedAmbient = Component(blur: 32, opacity: 0.22)
  private static let attached = [attachedContact, attachedAmbient]
  private static let detached = [detachedContact, detachedAmbient]
  private static let padding: CGFloat = 3 * ((attached + detached).map(\.blur).max() ?? 0)
    + max(abs(attachedOffset.width), abs(attachedOffset.height), abs(detachedOffset.width), abs(detachedOffset.height))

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
    let offset = detached ? Self.detachedOffset : Self.attachedOffset

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    composite.frame = bounds
    outsideHull.frame = bounds
    outsideHull.path = outside
    for (lobe, component) in zip(lobes, detached ? Self.detached : Self.attached) {
      lobe.frame = bounds
      lobe.shadowPath = outline
      // The design offsets use a downward-positive Y axis.
      lobe.shadowOffset = CGSize(width: offset.width, height: -offset.height)
      lobe.shadowRadius = component.blur
      lobe.shadowOpacity = component.opacity
    }
    CATransaction.commit()
  }
}
