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

    /// Glance and tiles share the same prepared mark, including the fallback.
    func vendor(_ row: WireSurfaceRow, name: String, zaiMarkEnabled: Bool, center: CGPoint, side: CGFloat,
                dimmed: Bool? = nil) {
        guard !row.rowId.isEmpty else { return }
        let image = StaticDockPreviewHost.teOpticalMark(row.vendorKey ?? row.rowId, zaiMarkEnabled: zaiMarkEnabled)
            ?? TEProviderMark.monogram(name)
        image.draw(in: TEProviderMark.frame(image, center: center, side: side),
                   from: .zero, operation: .sourceOver, fraction: dimmed ?? row.markDimmed ? 0.45 : 1, respectFlipped: true, hints: nil)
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

/// A prepared image carries its optical size in a 12-point reference slot.
/// Each surface scales it uniformly about its own slot centre.
@MainActor enum TEProviderMark {
    static let referenceSide: CGFloat = 12

    static func frame(_ image: NSImage, center: CGPoint, side: CGFloat) -> CGRect {
        var scale = side / referenceSide
        // A fractional wordmark width can touch an extra pixel at both edges. Round
        // the limit inward and preserve the artwork's aspect ratio.
        if image.size.width > referenceSide {
            let limit = (side * CGFloat(TEDesignParams.ProviderOptics.maximumWidth)).rounded(.down)
            scale = min(scale, limit / image.size.width)
        }
        // Even a full reference square can lose thin tips to pixel averaging.
        // Measure its ink, including the transparent margin, at the actual slot size.
        if image.size.width <= referenceSide {
            scale = fittedScale(image, side: side, nominal: scale)
        }
        let width = image.size.width * scale, height = image.size.height * scale
        return CGRect(x: center.x - width / 2, y: center.y - height / 2, width: width, height: height)
    }

    private static func fittedScale(_ image: NSImage, side: CGFloat, nominal: CGFloat) -> CGFloat {
        let edge = Int(side.rounded(.up)) * 2
        guard let raw = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let bitmap = CGContext(data: nil, width: edge, height: edge, bitsPerComponent: 8, bytesPerRow: edge * 4,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let pixels = bitmap.data?.assumingMemoryBound(to: UInt8.self) else { return nominal }
        bitmap.interpolationQuality = .high
        let middle = CGFloat(edge) / 2
        func sample(_ scale: CGFloat) -> (span: CGFloat, coverage: CGFloat) {
            let w = image.size.width * scale, h = image.size.height * scale
            bitmap.clear(CGRect(x: 0, y: 0, width: edge, height: edge))
            bitmap.draw(raw, in: CGRect(x: middle - w / 2, y: middle - h / 2, width: w, height: h))
            var left = edge, right = 0, top = edge, bottom = 0
            var ink = 0
            for y in 0..<edge {
                for x in 0..<edge {
                    let alpha = pixels[(y * edge + x) * 4 + 3]
                    ink += Int(alpha)
                    guard alpha >= 64 else { continue }
                    left = min(left, x); right = max(right, x + 1)
                    top = min(top, y); bottom = max(bottom, y + 1)
                }
            }
            return (CGFloat(max(right - left, bottom - top)), CGFloat(ink) / (255 * side * side))
        }
        let minimum = side * CGFloat(TEDesignParams.ProviderOptics.minimumSpan)
        let visible = sample(nominal).span
        // Preserve a nominal fit within the one-pixel raster tolerance. Growing
        // an already legible outline can push its ink over half the slot.
        guard visible > 0, visible + 1 < minimum else { return nominal }
        // The raster grows in whole pixels. Find the smallest enlargement that
        // brings the drawing back into range without overshooting the slot.
        var low = nominal, high = nominal * side / visible, best = nominal
        for _ in 0..<6 {
            let candidate = (low + high) / 2
            let drawn = sample(candidate)
            if drawn.span < minimum {
                low = candidate
            } else {
                high = candidate
                if drawn.span <= side, drawn.coverage <= 0.5 { best = candidate }
            }
        }
        return best
    }

    static func prepare(_ image: CGImage) -> NSImage? {
        let w = image.width, h = image.height
        guard let bitmap = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let bytes = bitmap.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        var left = w, top = h, right = 0, bottom = 0
        var area: CGFloat = 0
        for y in 0..<h {
            for x in 0..<w {
                let alpha = CGFloat(bytes[(y * w + x) * 4 + 3]) / 255
                area += alpha
                guard alpha > 0.1 else { continue }
                left = min(left, x); right = max(right, x + 1)
                top = min(top, y); bottom = max(bottom, y + 1)
            }
        }
        guard right > left, bottom > top else { return nil }
        let width = CGFloat(right - left), height = CGFloat(bottom - top)
        let bounds = CGRect(x: CGFloat(left), y: CGFloat(top), width: width, height: height)
        guard let crop = image.cropping(to: bounds) else { return nil }
        typealias P = TEDesignParams.ProviderOptics
        let span = max(width, height)
        let weight = max(CGFloat(P.minimumSpan), sqrt(CGFloat(P.inkArea) * span * span / area))
        let widthLimit = CGFloat(width > height * CGFloat(P.wideAspect) ? P.maximumWidth : P.maximumSpan)
        let scale = referenceSide * min(weight / span, widthLimit / width, CGFloat(P.maximumSpan) / height)
        // At the minimum span, a tight crop puts opaque pixels right against the
        // destination edges. Core Graphics can round both edges outwards. Put the
        // transparent margin in the image instead, so the destination is the
        // integral slot and the outline is filtered together with its clear edge.
        if weight == CGFloat(P.minimumSpan) {
            let margin = ((span / weight - span) / 2).rounded()
            let edge = Int(span + 2 * margin)
            guard let slot = CGContext(data: nil, width: edge, height: edge, bitsPerComponent: 8, bytesPerRow: edge * 4,
                                       space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return nil }
            let size = CGFloat(edge)
            slot.clear(CGRect(x: 0, y: 0, width: size, height: size))
            slot.draw(crop, in: CGRect(x: ((size - width) / 2).rounded(), y: ((size - height) / 2).rounded(),
                                       width: width, height: height))
            guard let padded = slot.makeImage() else { return nil }
            return NSImage(cgImage: padded, size: CGSize(width: referenceSide, height: referenceSide))
        }
        return NSImage(cgImage: crop, size: CGSize(width: width * scale, height: height * scale))
    }

    static func monogram(_ name: String) -> NSImage {
        let source = StaticDockPreviewHost.cardMonogram(name)
        guard let bitmap = CGContext(data: nil, width: 256, height: 256, bitsPerComponent: 8, bytesPerRow: 0,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return source }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: bitmap, flipped: false)
        source.draw(in: CGRect(x: 0, y: 0, width: 256, height: 256))
        NSGraphicsContext.restoreGraphicsState()
        guard let raw = bitmap.makeImage(), let image = prepare(raw) else { return source }
        image.accessibilityDescription = source.accessibilityDescription
        return image
    }
}
