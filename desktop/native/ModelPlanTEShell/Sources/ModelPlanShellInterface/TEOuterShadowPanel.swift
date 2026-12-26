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
      case .window(let dark): return [(0.9, 1.2, 2.5, 0, dark ? 0.48 : 0.42), (4.5, 6, 13, -2.5, dark ? 0.35 : 0.30)]
      case .floatingWidget: return [(0.6, 0.8, 1.6, 0, 0.34), (2.4, 3.2, 7, -1.5, 0.22)]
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
  }

  /// Fades with a body that fades inside its own panel. `slide` is how far that body has moved sideways at the end;
  /// `reveal` is the part of it, in its own coordinates, that shows at the start and grows to the whole.
  public func fade(to opacity: Float, seconds: TimeInterval, timing: CAMediaTimingFunction? = nil,
                   slide: CGFloat = 0, reveal: CGRect? = nil) {
    guard let layer = contentView?.layer else { return }
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = opacity == 1 ? 0 : (layer.presentation() ?? layer).opacity
    fade.toValue = opacity
    fade.duration = seconds
    fade.timingFunction = timing
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.opacity = opacity
    layer.add(fade, forKey: "te.shadow.fade")
    composite.removeAnimation(forKey: "te.shadow.slide")
    if slide != 0 {
      let shift = CABasicAnimation(keyPath: "transform.translation.x")
      shift.fromValue = 0
      shift.toValue = slide
      shift.duration = seconds
      shift.timingFunction = timing
      composite.add(shift, forKey: "te.shadow.slide")
    }
    if opacity == 1 { layer.mask = reveal.flatMap { revealMask(from: $0, seconds: seconds, timing: timing) } }
    CATransaction.commit()
  }

  /// Keeps the shadow to the part of the body that shows. A side of `part` on the body's own edge keeps its margin.
  private func revealMask(from part: CGRect, seconds: TimeInterval, timing: CAMediaTimingFunction?) -> CALayer? {
    guard let drawn else { return nil }
    let margin = drawn.cast.margin
    let whole = CGRect(x: 0, y: 0, width: drawn.size.width + 2 * margin, height: drawn.size.height + 2 * margin)
    let left = part.minX > 0.5 ? margin + part.minX : 0
    let right = part.maxX < drawn.size.width - 0.5 ? margin + part.maxX : whole.maxX
    let mask = CAShapeLayer()
    mask.frame = whole
    mask.path = CGPath(rect: whole, transform: nil)
    let grow = CABasicAnimation(keyPath: "path")
    grow.fromValue = CGPath(rect: CGRect(x: left, y: 0, width: right - left, height: whole.height), transform: nil)
    grow.toValue = mask.path
    grow.duration = seconds
    grow.timingFunction = timing
    mask.add(grow, forKey: "te.shadow.reveal")
    return mask
  }

  private func layOut(_ body: CGRect, radius: CGFloat, cast: Cast) {
    let bounds = CGRect(x: 0, y: 0, width: body.maxX + body.minX, height: body.maxY + body.minY)
    let outside = CGMutablePath()
    outside.addRect(bounds)
    outside.addPath(CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil))
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // A reveal was cut for the earlier size.
    contentView?.layer?.mask = nil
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
