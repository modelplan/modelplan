// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell

/// Drawn across the native hull and the LCD in the page's top-left deck coordinates.
@MainActor final class DeckTourOverlay: NSView {
    private let hullRadius: CGFloat
    private let mainGlass: CGRect?
    private let frameRadius: CGFloat = 6
    var tour: HardwareTour? { didSet { if oldValue != tour { needsDisplay = true } } }
    override var isFlipped: Bool { true }

    init(surface: ShellLayout.Surface, hullRadius: CGFloat) {
        self.hullRadius = hullRadius
        mainGlass = surface.parts.first { $0.id == "lcd-main" }.map { part in
            let r = part.bezel ?? part.rect
            return CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
        }
        super.init(frame: .zero)
        setAccessibilityElement(false)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    var highlight: CGRect? {
        tour.map { CGRect(x: $0.rect.x, y: $0.rect.y, width: $0.rect.width, height: $0.rect.height) }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard tour != nil, let ctx = NSGraphicsContext.current?.cgContext else { return }
        let hull = CGPath(roundedRect: bounds, cornerWidth: hullRadius, cornerHeight: hullRadius, transform: nil)
        let spot = highlight
        ctx.saveGState()
        // Clip each hole in turn so the shared area of the LCD and highlight stays clear too.
        if let mainGlass { exclude(mainGlass, radius: 7, from: ctx) }
        if let spot { exclude(spot, radius: frameRadius, from: ctx) }
        let dim = TEDesignParams.Tok26.Tour.dim
        ctx.setFillColor(NSColor(srgbRed: 4.0 / 255, green: 7.0 / 255, blue: 8.0 / 255, alpha: dim).cgColor)
        ctx.addPath(hull)
        ctx.fillPath()
        ctx.restoreGState()

        if let spot {
            let ink = TEDesignParams.DeckPrint.orange
            ctx.setStrokeColor(NSColor(srgbRed: ink[0] / 255, green: ink[1] / 255, blue: ink[2] / 255, alpha: 1).cgColor)
            ctx.setLineWidth(1)
            ctx.addPath(CGPath(roundedRect: spot.insetBy(dx: 0.5, dy: 0.5),
                               cornerWidth: frameRadius - 0.5, cornerHeight: frameRadius - 0.5, transform: nil))
            ctx.strokePath()
        }
    }

    private func exclude(_ rect: CGRect, radius: CGFloat, from ctx: CGContext) {
        ctx.addRect(bounds)
        ctx.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
        ctx.clip(using: .evenOdd)
    }
}
