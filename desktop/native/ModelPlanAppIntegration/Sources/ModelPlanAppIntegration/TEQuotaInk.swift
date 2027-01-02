// SPDX-License-Identifier: MIT
import AppKit
import CoreText
import ModelPlanTEShell
import ModelPlanWire

/// The ink of one drawing of the native Glance or of a tile of the widget: text, marks, bars and lamps in top-left points. It decides no content.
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
    /// The black of a tile's screen, for the gap beside the pace tick.
    static let glass = rgb(9, 9, 9)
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

    /// Measure the same end-truncated line used for drawing, before a context is available.
    func fittedWidth(_ value: String, width: CGFloat, size: CGFloat, bold: Bool) -> CGFloat {
        guard width > 0, !value.isEmpty,
              let shown = fittedLine(value, width: width, size: size, color: Self.light, bold: bold, cut: .end) else { return 0 }
        return Self.width(shown.line)
    }

    private func fittedLine(_ value: String, width: CGFloat, size: CGFloat, color: NSColor, bold: Bool,
                            cut: Cut) -> (line: CTLine, fits: Bool)? {
        let full = line(value, size: size, bold: bold, color: color)
        if Self.width(full) <= width + 0.05 { return (full, true) }
        let token = line("…", size: size, bold: bold, color: color)
        guard let shown = CTLineCreateTruncatedLine(full, Double(width), cut == .end ? .end : .middle, token) else { return nil }
        return (shown, false)
    }

    /// Draws one line on `baseline` and returns the width it took. It never leaves `width`: what is too long gets an
    /// ellipsis, in the middle where both ends matter.
    @discardableResult
    func text(_ value: String, x: CGFloat, baseline: CGFloat, width: CGFloat, size: CGFloat, color: NSColor,
              bold: Bool = false, align: Align = .left, cut: Cut = .end) -> CGFloat {
        guard width > 0, !value.isEmpty, let context = NSGraphicsContext.current?.cgContext else { return 0 }
        guard let (shown, fits) = fittedLine(value, width: width, size: size, color: color, bold: bold, cut: cut) else { return 0 }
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
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
        return CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: attributes))
    }

    // MARK: Marks

    /// "!" and "?": dark on a light plate, ten wide unless told otherwise, its foot `drop` under the baseline.
    func badge(_ sign: String, x: CGFloat, baseline: CGFloat, plate: CGSize = CGSize(width: 10, height: 12), drop: CGFloat = 2,
               size: CGFloat = 11) {
        fill(CGRect(x: x, y: baseline + drop - plate.height, width: plate.width, height: plate.height), Self.light)
        text(sign, x: x, baseline: baseline, width: plate.width, size: size, color: .black, bold: true, align: .center)
    }

    /// A mark that names without a current figure, or without any.
    static let dimmedMark: CGFloat = 0.45

    /// The subscription's white mark, else the same monogram the card shows, at the size of its visible drawing.
    /// `byInk` sizes and centres what the image draws, not its box: some marks carry a margin of their own.
    func vendor(_ row: WireSurfaceRow, name: String, zaiMarkEnabled: Bool, center: CGPoint, side: CGFloat = 13,
                byInk: Bool = false, dimmed: Bool? = nil) {
        guard !row.rowId.isEmpty else { return }
        let image = StaticDockPreviewHost.teVendorMark(row.vendorKey ?? row.rowId, zaiMarkEnabled: zaiMarkEnabled)
            ?? StaticDockPreviewHost.cardMonogram(name)
        let inked = byInk ? Self.inkBounds(image, key: "\(row.vendorKey ?? row.rowId)|\(zaiMarkEnabled)|\(name)")
                          : CGRect(x: 0, y: 0, width: 1, height: 1)
        let longest = max(image.size.width * inked.width, image.size.height * inked.height)
        guard longest > 0 else { return }
        let size = CGSize(width: image.size.width * side / longest, height: image.size.height * side / longest)
        image.draw(in: CGRect(x: center.x - size.width * inked.midX, y: center.y - size.height * inked.midY,
                              width: size.width, height: size.height),
                   from: .zero, operation: .sourceOver, fraction: dimmed ?? row.markDimmed ? Self.dimmedMark : 1, respectFlipped: true, hints: nil)
    }

    private static var inks: [String: CGRect] = [:]

    /// The part of the image that has ink, as fractions of its size from the top left; the whole image if it cannot be read.
    private static func inkBounds(_ image: NSImage, key: String) -> CGRect {
        if let known = inks[key] { return known }
        let whole = CGRect(x: 0, y: 0, width: 1, height: 1), side = 72
        let longest = max(image.size.width, image.size.height)
        guard longest > 0, let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side,
                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                  bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return whole }
        let drawn = CGSize(width: image.size.width * CGFloat(side) / longest, height: image.size.height * CGFloat(side) / longest)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.cgContext.clear(CGRect(x: 0, y: 0, width: side, height: side))
        image.draw(in: CGRect(origin: .zero, size: drawn), from: .zero, operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        var left = side, right = -1, top = side, bottom = -1
        for y in 0..<side {
            for x in 0..<side where (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.1 {
                left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
            }
        }
        guard right >= left, bottom >= top else { return whole }
        // The bitmap's rows run from its top, and the image stands at its bottom.
        let above = CGFloat(side) - drawn.height
        let found = CGRect(x: CGFloat(left) / drawn.width, y: (CGFloat(top) - above) / drawn.height,
                           width: CGFloat(right - left + 1) / drawn.width, height: CGFloat(bottom - top + 1) / drawn.height)
        inks[key] = found
        return found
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

    // MARK: Bar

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
        // Leave a dark gap between the light outline and a usable lane.
        NSColor.black.setStroke()
        path.lineWidth = 3
        path.stroke()
        path.lineWidth = 1.25
        Self.light.setStroke()
        path.stroke()
    }

    // MARK: Widget tile

    /// The largest of `sizes` at which the words fit. At the smallest one a text that is still too long loses its end; no
    /// text of a tile is ever set tighter.
    @discardableResult
    func fitted(_ value: String, x: CGFloat, baseline: CGFloat, width room: CGFloat, sizes: [CGFloat], color: NSColor,
                bold: Bool = false, align: Align = .left) -> CGFloat {
        guard let smallest = sizes.last, !value.isEmpty, room > 0 else { return 0 }
        let size = sizes.first { width(value, size: $0, bold: bold) <= room } ?? smallest
        return text(value, x: x, baseline: baseline, width: room, size: size, color: color, bold: bold, align: align)
    }

    /// Twelve segments `gap` apart. The pace tick crosses them, 1.5 pt above and below, in their ink and with a dark
    /// gap on each side. `fill` is the opacity of each lit segment while the bar fills after a reset. During a peak the
    /// unlit segments are hatched.
    func tileBar(lit: Int, needle: Double?, fill levels: [Double]? = nil, peak: Bool = false, in rect: CGRect, gap: CGFloat = 1,
                 ink: NSColor) {
        let cell = (rect.width - 11 * gap) / 12
        for index in 0..<12 {
            let segment = CGRect(x: rect.minX + CGFloat(index) * (cell + gap), y: rect.minY, width: cell, height: rect.height)
            fill(segment, levels == nil && index < lit ? ink : Self.unlit)
            let level = levels.flatMap { $0.indices.contains(index) ? $0[index] : nil } ?? 0
            if level > 0 {
                ink.withAlphaComponent(CGFloat(level)).setFill()
                segment.fill(using: .sourceOver)
            }
            if peak, levels == nil ? index >= lit : level <= 0 { hatch(segment) }
        }
        guard let needle, needle.isFinite else { return }
        let x = min(max(rect.minX + rect.width * CGFloat(min(1, max(0, needle))) - 0.75, rect.minX), rect.maxX - 1.5)
        let tick = CGRect(x: x, y: rect.minY - 1.5, width: 1.5, height: rect.height + 3)
        fill(tick.insetBy(dx: -1, dy: 0), Self.glass)
        fill(tick, ink)
    }

    /// The hatching of a peak: over the unlit segments of a tile's bar, and dark over a lane of the Glance.
    func hatch(_ rect: CGRect, color: NSColor? = nil, width: CGFloat = 0.75, step: CGFloat = 2) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.saveGState()
        context.clip(to: rect)
        context.setStrokeColor((color ?? Self.light.withAlphaComponent(0.7)).cgColor)
        context.setLineWidth(width)
        for x in stride(from: rect.minX - rect.height, to: rect.maxX, by: step) {
            context.move(to: CGPoint(x: x, y: rect.maxY))
            context.addLine(to: CGPoint(x: x + rect.height, y: rect.minY))
        }
        context.strokePath()
        context.restoreGState()
    }
}
