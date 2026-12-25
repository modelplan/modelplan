// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore

/// The one shadow around a TE body: a close contact line and a wide soft one, both away from the lamp that lights the
/// metal. The owner's panel ends at its body, so this second panel under it draws the pair. It takes no clicks and draws
/// nothing under the body. A docked widget has no shadow.
@MainActor public final class TEOuterShadowPanel: NSPanel {
  public enum Cast: Equatable, Sendable {
    /// The Deck, Glance and the hover card.
    case window(dark: Bool)
    /// The widget off every edge: smaller, so a smaller shadow.
    case floatingWidget

    /// CSS box shadows: x, y (down), blur, spread and the opacity of black.
    var pair: [(x: CGFloat, y: CGFloat, blur: CGFloat, spread: CGFloat, opacity: Float)] {
      switch self {
      case .window(let dark): return [(0.72, 0.96, 2, 0, dark ? 0.34 : 0.26), (4.9, 6.6, 18, -4, dark ? 0.26 : 0.22)]
      case .floatingWidget: return [(0.5, 0.75, 1.5, 0, 0.14), (2, 3, 8, -2, 0.13)]
      }
    }
    /// Transparent room around the body for the tail of the wide shadow.
    public var margin: CGFloat { self == .floatingWidget ? 16 : 36 }
  }

  public let casts = [CALayer(), CALayer()]
  /// Everything but the body: a body with clear parts never shows its own shadow through them.
  public let outsideBody = CAShapeLayer()
  private let composite = CALayer()
  private var drawn: (size: CGSize, radius: CGFloat, cast: Cast)?

  public init() {
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isReleasedWhenClosed = false; isOpaque = false; backgroundColor = .clear; hasShadow = false
    ignoresMouseEvents = true; hidesOnDeactivate = false; isExcludedFromWindowsMenu = true; animationBehavior = .none
    let view = NSView(frame: .zero)
    view.layer = CALayer()
    view.wantsLayer = true
    contentView = view
    outsideBody.fillRule = .evenOdd
    outsideBody.fillColor = NSColor.black.cgColor
    composite.mask = outsideBody
    view.layer?.addSublayer(composite)
    casts.forEach { $0.shadowColor = NSColor.black.cgColor; composite.addSublayer($0) }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }
  public override var canBecomeKey: Bool { false }
  public override var canBecomeMain: Bool { false }
  public override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

  /// Lies under `owner` around `body` (screen points; the owner's frame when nil) and moves with the owner.
  public func place(under owner: NSWindow, body: CGRect? = nil, radius: CGFloat, cast: Cast) {
    let body = body ?? owner.frame
    let frame = body.insetBy(dx: -cast.margin, dy: -cast.margin)
    if self.frame != frame { setFrame(frame, display: false) }
    if drawn?.size != body.size || drawn?.radius != radius || drawn?.cast != cast {
      drawn = (body.size, radius, cast)
      layOut(CGRect(origin: CGPoint(x: cast.margin, y: cast.margin), size: body.size), radius: radius, cast: cast)
    }
    collectionBehavior = owner.collectionBehavior.union(.ignoresCycle)
    sharingType = owner.sharingType
    guard parent !== owner || level != owner.level else { return }
    parent?.removeChildWindow(self)
    level = owner.level
    alphaValue = owner.alphaValue
    owner.addChildWindow(self, ordered: .below)
  }

  public func detach() {
    parent?.removeChildWindow(self)
    orderOut(nil)
    // A body that closed with a fade leaves the shadow at nothing; the next body placed here starts with all of it.
    contentView?.layer?.opacity = 1
  }

  /// Fades with a body that fades inside its own panel.
  public func fade(to opacity: Float, seconds: TimeInterval) {
    guard let layer = contentView?.layer else { return }
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = opacity == 1 ? 0 : (layer.presentation() ?? layer).opacity
    fade.toValue = opacity
    fade.duration = seconds
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.opacity = opacity
    layer.add(fade, forKey: "te.shadow.fade")
    CATransaction.commit()
  }

  private func layOut(_ body: CGRect, radius: CGFloat, cast: Cast) {
    let bounds = CGRect(x: 0, y: 0, width: body.maxX + body.minX, height: body.maxY + body.minY)
    let outside = CGMutablePath()
    outside.addRect(bounds)
    outside.addPath(CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil))
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    composite.frame = bounds
    outsideBody.frame = bounds
    outsideBody.path = outside
    for (layer, shadow) in zip(casts, cast.pair) {
      let corner = max(0, radius + shadow.spread)
      layer.frame = bounds
      layer.shadowPath = CGPath(roundedRect: body.insetBy(dx: -shadow.spread, dy: -shadow.spread),
                                cornerWidth: corner, cornerHeight: corner, transform: nil)
      layer.shadowOffset = CGSize(width: shadow.x, height: -shadow.y)
      // A Gaussian's sigma is half its CSS blur.
      layer.shadowRadius = shadow.blur / 2
      layer.shadowOpacity = shadow.opacity
    }
    CATransaction.commit()
  }
}
