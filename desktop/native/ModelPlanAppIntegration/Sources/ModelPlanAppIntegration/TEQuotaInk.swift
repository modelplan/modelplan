// SPDX-License-Identifier: MIT
import AppKit
import CoreText
import ModelPlanTEShell
import ModelPlanWire

/// The ink of one drawing of the native Glance: text, marks, bars and lamps in top-left points. It decides no content.
/// Use it with a flipped graphics context, and once per drawing: `lines` lists the text it drew.
@MainActor final class TEQuotaInk {
    /// One piece of text as drawn. `cut` means that an ellipsis stands for a part of it.
    struct Line: Equatable {
        let text: String
        let frame: CGRect
        let size: CGFloat
        let white: Bool
        let cut: Bool
    }
    enum Align { case left, center, right }
    enum Cut { case end, middle }

    static let light = rgb(240, 240, 236)
    static let muted = rgb(149, 149, 146)
    static let unlit = rgb(60, 60, 58)
    static let rule = rgb(34, 34, 33)
    static let usable = rgb(233, 233, 229)
    static let retained = rgb(106, 106, 102)
    static let accent = color(TEDesignParams.DeckPrint.orange)

    private(set) var lines: [Line] = []

    static func color(_ value: [Double]) -> NSColor { rgb(CGFloat(value[0]), CGFloat(value[1]), CGFloat(value[2])) }
    private static func rgb(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> NSColor {
        NSColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1)
    }

    func fill(_ rect: CGRect, _ color: NSColor) {
        color.setFill()
        rect.fill()
    }

    // MARK: Text

    func width(_ value: String, size: CGFloat, bold: Bool = false) -> CGFloat {
        value.isEmpty ? 0 : Self.width(line(value, size: size, bold: bold, color: Self.light))
    }

    /// Draws one line on `baseline` and returns the width it took. It never leaves `width`: what is too long gets an
    /// ellipsis, in the middle where both ends matter.
    @discardableResult
    func text(_ value: String, x: CGFloat, baseline: CGFloat, width: CGFloat, size: CGFloat, color: NSColor,
              bold: Bool = false, align: Align = .left, cut: Cut = .end) -> CGFloat {
        guard width > 0, !value.isEmpty, let context = NSGraphicsContext.current?.cgContext else { return 0 }
        let full = line(value, size: size, bold: bold, color: color)
        let fits = Self.width(full) <= width + 0.05
        let token = line("…", size: size, bold: bold, color: color)
        guard let shown = fits ? full : CTLineCreateTruncatedLine(full, Double(width), cut == .end ? .end : .middle, token) else { return 0 }
        let used = Self.width(shown)
        let left: CGFloat
        switch align {
        case .left: left = x
        case .center: left = x + (width - used) / 2
        case .right: left = x + width - used
        }
        context.saveGState()
        context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        context.textPosition = CGPoint(x: left, y: baseline)
        CTLineDraw(shown, context)
        context.restoreGState()
        lines.append(Line(text: value, frame: CGRect(x: left, y: baseline - 0.8 * size, width: used, height: size),
                          size: size, white: color == Self.light, cut: !fits))
        return used
    }

    private static func width(_ line: CTLine) -> CGFloat { CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) }

    private func line(_ value: String, size: CGFloat, bold: Bool, color: NSColor) -> CTLine {
        let face = StaticDockPreviewHost.teWidgetFont(size, bold ? .bold : .medium)
        // The same Chinese faces as the Deck.
        let chinese = NSFontDescriptor(name: bold ? TEDesignParams.DeckPrint.semiboldFallback
                                                  : TEDesignParams.DeckPrint.mediumFallback, size: size)
        let font = NSFont(descriptor: face.fontDescriptor.addingAttributes([.cascadeList: [chinese]]), size: size) ?? face
        return CTLineCreateWithAttributedString(NSAttributedString(string: value,
            attributes: [.font: font, .foregroundColor: color]))
    }

    // MARK: Marks

    /// "!" and "?": dark on a light plate, ten wide, its foot two under the baseline.
    func badge(_ sign: String, x: CGFloat, baseline: CGFloat) {
        fill(CGRect(x: x, y: baseline - 10, width: 10, height: 12), Self.light)
        text(sign, x: x, baseline: baseline, width: 10, size: 11, color: .black, bold: true, align: .center)
    }

    /// The subscription's white mark, else the same monogram the card shows, at the size of its visible drawing.
    func vendor(_ row: WireSurfaceRow, name: String, zaiMarkEnabled: Bool, center: CGPoint) {
        let side: CGFloat = 13
        guard !row.rowId.isEmpty else { return }
        let image = StaticDockPreviewHost.teVendorMark(row.vendorKey ?? row.rowId, zaiMarkEnabled: zaiMarkEnabled)
            ?? StaticDockPreviewHost.cardMonogram(name)
        let longest = max(image.size.width, image.size.height)
        guard longest > 0 else { return }
        let size = CGSize(width: image.size.width * side / longest, height: image.size.height * side / longest)
        image.draw(in: CGRect(x: center.x - size.width / 2, y: center.y - size.height / 2, width: size.width, height: size.height),
                   from: .zero, operation: .sourceOver, fraction: row.markDimmed ? 0.45 : 1, respectFlipped: true, hints: nil)
    }

    /// Opens the Deck.
    func chevron(x: CGFloat, baseline: CGFloat, lit: Bool = false) {
        let path = NSBezierPath()
        path.move(to: CGPoint(x: x, y: baseline - 8))
        path.line(to: CGPoint(x: x + 3.2, y: baseline - 4.8))
        path.line(to: CGPoint(x: x, y: baseline - 1.6))
        path.lineWidth = 1.4
        (lit ? Self.light : Self.muted).setStroke()
        path.stroke()
    }

    // MARK: Bar and lamp

    /// Twelve segments; the needle stands in the segment of the time still ahead and is always white.
    /// `reach` is how far it stands out above and below.
    func bar(_ bar: WireSurfaceBar, in rect: CGRect, lit: NSColor, reach: CGFloat = 2) {
        let gap: CGFloat = 1.8
        let cell = (rect.width - 11 * gap) / 12
        for index in 0..<12 {
            fill(CGRect(x: rect.minX + CGFloat(index) * (cell + gap), y: rect.minY, width: cell, height: rect.height),
                 index < bar.lit ? lit : Self.unlit)
        }
        guard let needle = bar.needle, needle.isFinite else { return }
        let index = CGFloat((min(1, max(0, needle)) * 11).rounded())
        fill(CGRect(x: rect.minX + index * (cell + gap) + cell / 2 - 0.75, y: rect.minY - reach, width: 1.5, height: rect.height + 2 * reach),
             Self.light)
    }

    /// An announced reset that is not confirmed yet: a hollow diamond.
    func diamond(center: CGPoint) {
        let path = NSBezierPath()
        path.move(to: CGPoint(x: center.x, y: center.y - 3.5))
        path.line(to: CGPoint(x: center.x + 3.5, y: center.y))
        path.line(to: CGPoint(x: center.x, y: center.y + 3.5))
        path.line(to: CGPoint(x: center.x - 3.5, y: center.y))
        path.close()
        NSColor.black.setFill()
        path.fill()
        path.lineWidth = 1
        Self.light.setStroke()
        path.stroke()
    }

    func lamp(center: CGPoint, lit: Bool, dark: Bool, color: NSColor? = nil) {
        let color = color ?? Self.light
        let rect = CGRect(x: center.x - 1.5, y: center.y - 1.5, width: 3, height: 3)
        if lit {
            NSGradient(starting: color.withAlphaComponent(0.5), ending: color.withAlphaComponent(0))?
                .draw(in: NSBezierPath(ovalIn: rect.insetBy(dx: -4, dy: -4)), relativeCenterPosition: .zero)
        }
        (lit ? color : dark ? Self.rgb(52, 54, 58) : NSColor(white: 0, alpha: 0.1)).setFill()
        NSBezierPath(ovalIn: rect).fill()
    }
}
