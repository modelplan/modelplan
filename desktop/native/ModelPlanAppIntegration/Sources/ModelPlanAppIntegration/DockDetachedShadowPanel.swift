// SPDX-License-Identifier: MIT
import AppKit

/// The small shadow pair of a detached TE widget, carried or resting (D907: a docked widget has none). The widget
/// panel is exactly the body, so the pair is drawn by this second panel under it, which takes no clicks.
@MainActor final class DockDetachedShadowPanel: NSPanel {
    /// CSS `0.5px 0.75px 1.5px rgba(0,0,0,.14), 2px 3px 8px -2px rgba(0,0,0,.13)`; a Gaussian's sigma is half
    /// its CSS blur, and the offsets grow downwards.
    private static let pair: [(x: CGFloat, y: CGFloat, sigma: CGFloat, spread: CGFloat, opacity: Float)] =
        [(0.5, 0.75, 0.75, 0, 0.14), (2, 3, 4, -2, 0.13)]
    /// Transparent room around the body for the wider shadow's tail.
    static let margin: CGFloat = 16

    private let radius: CGFloat
    private let composite = CALayer()
    private let outsideBody = CAShapeLayer()
    private let casts = [CALayer(), CALayer()]

    /// `radius` is the body's corner radius.
    init(radius: CGFloat) {
        self.radius = radius
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false; isOpaque = false; backgroundColor = .clear; hasShadow = false
        ignoresMouseEvents = true; hidesOnDeactivate = false; isExcludedFromWindowsMenu = true
        let view = NSView(frame: .zero)
        view.layer = composite
        view.wantsLayer = true
        contentView = view
        outsideBody.fillRule = .evenOdd
        outsideBody.fillColor = NSColor.black.cgColor
        composite.mask = outsideBody
        casts.forEach { $0.shadowColor = NSColor.black.cgColor; composite.addSublayer($0) }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    /// Lies under `owner`, whose frame is the widget's body, and moves with it. The owner must be on screen.
    func attach(under owner: NSWindow) {
        let frame = owner.frame.insetBy(dx: -Self.margin, dy: -Self.margin)
        if self.frame != frame { setFrame(frame, display: false); layOut(size: frame.size) }
        collectionBehavior = owner.collectionBehavior.union(.ignoresCycle)
        sharingType = owner.sharingType
        guard parent !== owner || level != owner.level else { return }
        parent?.removeChildWindow(self)
        level = owner.level
        owner.addChildWindow(self, ordered: .below)
    }

    func detach() {
        parent?.removeChildWindow(self)
        orderOut(nil)
    }

    private func layOut(size: CGSize) {
        let bounds = CGRect(origin: .zero, size: size)
        let body = bounds.insetBy(dx: Self.margin, dy: Self.margin)
        let outside = CGMutablePath()
        outside.addRect(bounds)
        outside.addPath(CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        composite.frame = bounds
        outsideBody.frame = bounds
        outsideBody.path = outside
        for (cast, shadow) in zip(casts, Self.pair) {
            let corner = radius + shadow.spread
            cast.frame = bounds
            cast.shadowPath = CGPath(roundedRect: body.insetBy(dx: -shadow.spread, dy: -shadow.spread),
                                     cornerWidth: corner, cornerHeight: corner, transform: nil)
            cast.shadowOffset = CGSize(width: shadow.x, height: -shadow.y)
            cast.shadowRadius = shadow.sigma
            cast.shadowOpacity = shadow.opacity
        }
        CATransaction.commit()
    }
}
