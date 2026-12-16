// SPDX-License-Identifier: MIT
import AppKit
import CoreText
import ModelPlanTEShell
import ModelPlanWire

/// The drawing side of P2-31. Opening, the pull-down gesture and focus routing stay with TEGlanceWindow.
@MainActor struct TEGlanceFace {
    let surface: WireSurface
    let now: Date
    let chinese: Bool
    let dark: Bool
    let marks: (String) -> NSImage?
    let wordmark: NSImage?
    let font: (CGFloat, NSFont.Weight) -> NSFont

    var size: CGSize { CGSize(width: 352, height: 160 + 48 * max(1, surface.rows.count)) }
    var spoken: [String] { surface.rows.map { local($0.spoken) } }
    private let keys = [CGRect(x: 180, y: 12, width: 76, height: 24),
                        CGRect(x: 264, y: 12, width: 76, height: 24)]
    private let light = TEQuotaInk.light
    private let grey = TEQuotaInk.muted
    private let review = TEQuotaInk()
    private var glass: CGRect { CGRect(x: 10, y: 42, width: 332, height: 108 + 48 * max(1, surface.rows.count)) }

    func renderShell(using renderer: TEShellRenderer, scale: CGFloat) throws -> NSImage {
        let template = try TEShellScene.bundled(dark ? "black" : "silver")
        let scene = template.glance(size: size, keys: keys, lcd: glass)
        let image = try renderer.render(scene, dpr: scale)
        guard let result = NSImage(data: try image.pngData()) else { throw CocoaError(.fileReadCorruptFile) }
        result.size = size
        return result
    }

    func draw(shell: NSImage) {
        shell.draw(in: CGRect(origin: .zero, size: size), from: .zero, operation: .sourceOver,
                   fraction: 1, respectFlipped: true, hints: nil)
        wordmark?.draw(in: CGRect(x: 12, y: 12, width: 24, height: 24), from: .zero,
                       operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        text("ModelPlan", x: 44, y: 30, width: 120, size: 13, ink: dark ? light : .darkGray)
        text(chinese ? "提醒" : "Alerts", x: 196, y: 28, width: 52, size: 11, ink: light, bold: true)
        text(chinese ? "展开" : "Expand", x: 280, y: 28, width: 52, size: 11, ink: light, bold: true)
        TEQuotaInk.lamp(CGRect(x: 247, y: 18, width: 3, height: 3), unread: false, open: false, dark: dark)

        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(roundedRect: glass.insetBy(dx: 6, dy: 6), xRadius: 5, yRadius: 5).addClip()
        NSGraphicsContext.current?.cgContext.translateBy(x: 16, y: 48)
        light.setFill()
        CGRect(x: 0, y: 8, width: 3, height: 16).fill()
        text(local(surface.title), x: 12, y: 21, width: 270, size: 14, ink: light, bold: true)
        text(local(surface.range), x: 282, y: 21, width: 28, size: 10, ink: grey)
        line(y: 30.5)
        for (index, row) in surface.rows.enumerated() {
            draw(row, at: 34 + 40 * CGFloat(index))
        }
        let bottom = 34 + 40 * CGFloat(max(1, surface.rows.count))
        line(y: bottom + 2.5)
        text(local(surface.sentence), x: 12, y: bottom + 20, width: 298, size: 14, ink: light, bold: true)
        text(local(surface.note), x: 12, y: bottom + 36, width: 298, size: 10, ink: grey)
        drawStrip(bottom)
    }

    private func draw(_ row: WireSurfaceRow, at y: CGFloat) {
        mark(row, at: CGRect(x: 8, y: y + 6, width: 14, height: 14))
        let nameX: CGFloat = row.kind == .rest || row.kind == .front || row.kind == .add ? 12 : 30
        text(local(row.name), x: nameX, y: y + 18, width: 134 - nameX, size: 14, ink: light, bold: true)
        text(local(row.plan), x: nameX, y: y + 34, width: 138 - nameX, size: 10,
             ink: row.emphasis == .plan ? light : grey)
        text(local(row.label), x: 146, y: y + 18, width: 28, size: 10, ink: row.mark == .warning ? light : grey)
        if row.mark == .question {
            light.setFill()
            CGRect(x: 174, y: y + 3, width: 15, height: 17).fill()
            text("?", x: 177, y: y + 18, width: 12, size: 19, ink: .black, bold: true)
        } else if row.kind == .reading {
            for (index, offset) in [174, 179, 184].enumerated() {
                (index == 0 ? grey : TEQuotaInk.unlit).setFill()
                CGRect(x: CGFloat(offset), y: y + 14, width: 3, height: 3).fill()
            }
        } else {
            let unit = local(row.unit)
            let valueColor = row.emphasis == .value ? light : grey
            let valueWidth = text(local(row.value), x: 174, y: y + 18, width: unit.isEmpty ? 58 : 35,
                                  size: unit.isEmpty && row.kind != .add ? 14 : 19, ink: valueColor, bold: true)
            text(unit, x: 175 + valueWidth, y: y + 18, width: 38 - valueWidth, size: 11, ink: grey)
        }
        if row.mark == .warning {
            light.setFill()
            CGRect(x: 214, y: y + 6, width: 10, height: 12).fill()
            text("!", x: 217, y: y + 16, width: 8, size: 10, ink: .black, bold: true)
        }
        TEQuotaInk.bar(row.bar, at: CGRect(x: 234, y: y + 12, width: 76, height: 4),
                       lit: row.emphasis == .none ? grey : light, unavailable: row.mark == .question)
        if let end = EngineResetTimestampContract.date(row.runningUntil), now < end {
            light.setFill()
            NSBezierPath(ovalIn: CGRect(x: 137, y: y + 10, width: 3, height: 3)).fill()
        }
        if row.peak {
            grey.setFill()
            CGRect(x: 224, y: y + 14, width: 3, height: 3).fill()
        }
        text(local(row.detail), x: 234, y: y + 34, width: 76, size: 10, ink: row.emphasis == .detail ? light : grey)
    }

    private func drawStrip(_ y: CGFloat) {
        for day in surface.days {
            let x = EngineResetTimestampContract.date(day.at).map(position) ?? 26
            text(local(day.label), x: x - (day.at == nil ? 0 : 4), y: y + 52, width: 20, size: 10, ink: grey)
        }
        let lanes = surface.rows.compactMap { row in row.lane.map { (row, $0) } }
        for (index, entry) in lanes.enumerated() {
            let (row, lane) = entry
            let center = y + 60 + CGFloat(index) * 8
            mark(row, at: CGRect(x: 13, y: center - 3.5, width: 7, height: 7))
            var start: CGFloat = 26
            for band in lane.bands {
                let end = EngineResetTimestampContract.date(band.until).map(position) ?? 310
                defer { start = end }
                guard end > start else { continue }
                if band.usable {
                    NSColor(srgbRed: 233/255, green: 233/255, blue: 229/255, alpha: 1).setFill()
                    CGRect(x: start, y: center - 2, width: end - start, height: 4).fill()
                } else if end - start > 1 {
                    NSColor(srgbRed: 106/255, green: 106/255, blue: 102/255, alpha: 1).setStroke()
                    let path = NSBezierPath(rect: CGRect(x: start + 0.5, y: center - 1.5,
                                                        width: end - start - 1, height: 3))
                    path.setLineDash([2, 2], count: 2, phase: 0)
                    path.lineWidth = 1
                    path.stroke()
                }
            }
            light.setFill()
            for at in lane.resets.compactMap({ EngineResetTimestampContract.date($0) }) {
                CGRect(x: position(at) - 0.6, y: center + 2, width: 1.2, height: 2.5).fill()
            }
        }
        NSColor(srgbRed: 1, green: 91/255, blue: 26/255, alpha: 1).setFill()
        CGRect(x: 25.4, y: y + 55, width: 1.2, height: CGFloat(max(1, lanes.count)) * 8 + 1).fill()
    }

    private func position(_ date: Date) -> CGFloat {
        26 + CGFloat(min(1, max(0, date.timeIntervalSince(now) / (7 * 86_400)))) * 284
    }

    private func mark(_ row: WireSurfaceRow, at rect: CGRect) {
        review.vendor(row, lookup: marks, center: CGPoint(x: rect.midX, y: rect.midY), scale: rect.width / 13)
    }

    private func line(y: CGFloat) {
        NSColor(srgbRed: 34/255, green: 34/255, blue: 33/255, alpha: 1).setFill()
        CGRect(x: 0, y: y, width: 320, height: 1).fill()
    }

    private func local(_ value: RowsText) -> String { chinese ? value.zh : value.en }

    @discardableResult
    private func text(_ value: String, x: CGFloat, y: CGFloat, width: CGFloat, size: CGFloat,
                      ink: NSColor, bold: Bool = false) -> CGFloat {
        guard width > 0, !value.isEmpty, let cg = NSGraphicsContext.current?.cgContext else { return 0 }
        let attributes: [NSAttributedString.Key: Any] = [.font: font(size, bold ? .bold : .medium), .foregroundColor: ink]
        let full = CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: attributes))
        let ellipsis = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
        let line = CTLineCreateTruncatedLine(full, width, .end, ellipsis) ?? full
        cg.saveGState()
        cg.clip(to: CGRect(x: x, y: y - size - 3, width: width, height: size + 8))
        cg.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        cg.textPosition = CGPoint(x: x, y: y)
        CTLineDraw(line, cg)
        cg.restoreGState()
        return min(width, CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
    }
}
