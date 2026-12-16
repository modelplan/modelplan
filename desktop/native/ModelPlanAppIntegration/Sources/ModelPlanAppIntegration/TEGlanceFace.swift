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
    let font: (CGFloat, NSFont.Weight) -> NSFont
    var unread = false
    var showsRest = false

    private var rows: [WireSurfaceRow] { showsRest ? surface.restRows : surface.rows }
    private var empty: Bool { surface.state == .empty }
    private var rowCount: Int { max(1, rows.count) }
    var size: CGSize { CGSize(width: 352, height: empty ? 304 : 160 + 48 * rowCount) }
    var spoken: [String] { rows.map { local($0.spoken) } }
    private let keys = [CGRect(x: 180, y: 12, width: 76, height: 24),
                        CGRect(x: 264, y: 12, width: 76, height: 24)]
    private let light = TEQuotaInk.light
    private let grey = TEQuotaInk.muted
    private let review = TEQuotaInk()
    private var glass: CGRect { CGRect(x: 10, y: 42, width: 332, height: empty ? 240 : 108 + 48 * rowCount) }
    private var theme: String { dark ? "black" : "silver" }

    func renderShell(using renderer: TEShellRenderer, scale: CGFloat) throws -> NSImage {
        let template = try TEShellScene.bundled(theme)
        let scene = template.glance(size: size, keys: keys, lcd: glass)
        let image = try renderer.render(scene, dpr: scale)
        guard let result = NSImage(data: try image.pngData()) else { throw CocoaError(.fileReadCorruptFile) }
        result.size = size
        return result
    }

    func draw(shell: NSImage) {
        shell.draw(in: CGRect(origin: .zero, size: size), from: .zero, operation: .sourceOver,
                   fraction: 1, respectFlipped: true, hints: nil)
        drawHeader()
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(roundedRect: glass.insetBy(dx: 6, dy: 6), xRadius: 5, yRadius: 5).addClip()
        NSGraphicsContext.current?.cgContext.translateBy(x: 16, y: 48)
        drawGlassLight()
        light.setFill()
        CGRect(x: 0, y: 8, width: 3, height: 16).fill()
        text(empty ? (chinese ? "额度" : "Quota") : local(surface.title),
             x: 12, y: 21, width: 270, size: 14, ink: light, bold: true)
        line(y: 30.5)
        if empty {
            drawEmpty()
            return
        }
        text(local(surface.range), x: 270, y: 21, width: 40, size: 10, ink: grey, alignment: .right)
        for (index, row) in rows.enumerated() {
            draw(row, at: 34 + 40 * CGFloat(index))
        }
        let bottom = 34 + 40 * CGFloat(rowCount)
        line(y: bottom + 2.5)
        text(local(surface.sentence), x: 12, y: bottom + 20, width: 298, size: 14, ink: light, bold: true)
        text(local(surface.note), x: 12, y: bottom + 36, width: 298, size: 10, ink: grey)
        if surface.state != .loading { drawStrip(bottom) }
    }

    private func drawHeader() {
        let brand = dark ? NSColor(srgbRed: 185/255, green: 187/255, blue: 190/255, alpha: 1)
                         : NSColor(srgbRed: 65/255, green: 66/255, blue: 68/255, alpha: 1)
        if let url = TEShellScene.glanceRingMarkURL(theme: theme), let ring = NSImage(contentsOf: url) {
            ring.draw(in: CGRect(x: 12, y: 12, width: 24, height: 24), from: .zero, operation: .sourceOver,
                      fraction: 1, respectFlipped: true, hints: nil)
        }
        text("ModelPlan", x: 44, y: 32.4, width: 120, size: 13, ink: brand)
        text(chinese ? "提醒" : "Alerts", x: 180, y: 28, width: 76, size: 11, ink: light, bold: true,
             alignment: .center)
        let expand = chinese ? "展开" : "Expand"
        let width = inkBounds(makeLine(expand, size: 11, ink: light, bold: true)).width
        let iconX: CGFloat = chinese ? 279 : 302 - (24 + width) / 2
        let labelX = iconX + 24
        let frame = NSBezierPath(roundedRect: CGRect(x: iconX + 0.6, y: 19.6, width: 10.8, height: 8.8),
                                 xRadius: 1, yRadius: 1)
        light.setStroke()
        frame.lineWidth = 1.2
        frame.stroke()
        light.setFill()
        CGRect(x: iconX + 1.2, y: 20.2, width: 5, height: 4).fill()
        text(expand, x: labelX, y: 28, width: 339 - labelX, size: 11, ink: light, bold: true)
        TEQuotaInk.lamp(CGRect(x: 247, y: 18, width: 3, height: 3), unread: unread, open: false,
                       dark: dark, surface: .glance)
    }

    private func drawGlassLight() {
        let level: CGFloat = (dark ? 17 : 21) / 255
        let blue: CGFloat = (dark ? 18 : 22) / 255
        let top = NSColor(srgbRed: level, green: level, blue: blue, alpha: 1)
        guard let cg = NSGraphicsContext.current?.cgContext,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let gradient = CGGradient(colorsSpace: space, colors: [top.cgColor, top.withAlphaComponent(0).cgColor] as CFArray,
                                        locations: [0, 1]) else { return }
        cg.saveGState()
        cg.clip(to: CGRect(x: 0, y: 0, width: 320, height: 96))
        cg.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 0, y: 96), options: [])
        cg.restoreGState()
    }

    /// E2 in the frozen empty-state drawing. The empty fixture contains no detected tools.
    private func drawEmpty() {
        text(local(surface.sentence), x: 14, y: 52, width: 292, size: 14, ink: light, bold: true)
        text(chinese ? "本机没找到支持的工具" : "No supported tools found on this Mac", x: 14, y: 68,
             width: 292, size: 10, ink: grey)
        text(chinese ? "本机登录" : "Local sign-in", x: 14, y: 96, width: 64, size: 10, ink: grey)
        text(chinese ? "Codex、Claude Code、ZCode、Antigravity" : "Codex, Claude Code, ZCode, Antigravity",
             x: 74, y: 96, width: 232, size: 10, ink: light)
        text("Gemini CLI", x: 74, y: 110, width: 232, size: 10, ink: light)
        text(chinese ? "API 密钥" : "API key", x: 14, y: 128, width: 64, size: 10, ink: grey)
        text(chinese ? "Kimi、DeepSeek" : "Kimi, DeepSeek", x: 74, y: 128, width: 232, size: 10, ink: light)
        let button = CGRect(x: 14, y: 139, width: 76, height: 18)
        light.setFill()
        NSBezierPath(roundedRect: button, xRadius: 3, yRadius: 3).fill()
        text(chinese ? "接入… ⏎" : "Connect… ⏎", x: button.minX, y: 152,
             width: button.width, size: 10, ink: .black, bold: true, alignment: .center)
        line(y: 171.5)
        text(chinese ? "装了却没找到？在终端里运行" : "Installed but missing? Run in Terminal",
             x: 14, y: 195, width: 292, size: 10, ink: grey)
        text("modelplan doctor", x: 14, y: 217, width: 292, size: 11, ink: light, monospaced: true)
    }

    private func draw(_ row: WireSurfaceRow, at y: CGFloat) {
        let overflow = row.kind == .rest || row.kind == .front
        let detail = local(row.detail)
        if overflow {
            NSColor(srgbRed: 23/255, green: 23/255, blue: 24/255, alpha: 1).setFill()
            CGRect(x: 0, y: y + 1, width: 320, height: 38).fill()
        } else {
            review.vendor(row, lookup: marks, center: CGPoint(x: 15, y: y + 13), surface: .glance)
        }
        let nameWidth = text(local(row.name), x: 30, y: y + 18, width: overflow ? 56 : 102,
                             size: 14, ink: light, bold: true)
        if overflow {
            text(local(row.labelLong), x: 35 + nameWidth, y: y + 18, width: 103 - nameWidth, size: 10, ink: grey)
            text(row.kind == .front ? "‹" : "›", x: 300, y: y + 19, width: 10, size: 14,
                 ink: light, bold: true, alignment: .right)
        } else if let end = EngineResetTimestampContract.date(row.runningUntil), now < end {
            light.setFill()
            let center = min(138, 36 + nameWidth)
            NSBezierPath(ovalIn: CGRect(x: center - 1.5, y: y + 11.5, width: 3, height: 3)).fill()
        }
        let planEnd: CGFloat = detail.isEmpty && row.bar == nil ? 310 : 226
        text(local(row.plan), x: 30, y: y + 34, width: planEnd - 30, size: 10,
             ink: row.emphasis == .plan ? light : grey)
        text(local(row.label), x: 146, y: y + 18, width: 28, size: 10, ink: grey)
        if row.mark == .question {
            light.setFill()
            CGRect(x: 174, y: y + 6, width: 12, height: 13).fill()
            text("?", x: 174, y: y + 17, width: 12, size: 12, ink: .black, bold: true, alignment: .center)
            text(local(row.value), x: 190, y: y + 18, width: 120, size: 10, ink: light)
        } else if row.kind == .reading {
            for (index, offset) in [174, 179, 184].enumerated() {
                (index == 0 ? grey : TEQuotaInk.unlit).setFill()
                CGRect(x: CGFloat(offset), y: y + 14, width: 3, height: 3).fill()
            }
        } else {
            let unit = local(row.unit)
            let consent = row.emphasis == .plan
            let numeric = !unit.isEmpty
            let wideValue = !numeric && row.bar == nil && !overflow
            let width: CGFloat = numeric ? 35 : wideValue ? 60 : 38
            let valueWidth = text(local(row.value), x: 174, y: y + (numeric ? 19 : 18), width: width,
                                  size: consent ? 10 : numeric ? 19 : 14,
                                  ink: row.emphasis == .value ? light : grey, bold: !consent)
            text(unit, x: 175 + valueWidth, y: y + 19, width: 38 - valueWidth, size: 10, ink: grey)
        }
        if row.mark == .warning {
            light.setFill()
            CGRect(x: 214, y: y + 6, width: 10, height: 12).fill()
            text("!", x: 214, y: y + 16, width: 10, size: 10, ink: .black, bold: true, alignment: .center)
        }
        TEQuotaInk.bar(row.bar, at: CGRect(x: 234, y: y + 11, width: 76, height: 4),
                       lit: row.emphasis == .none ? grey : light, surface: .glance)
        if row.peak {
            grey.setFill()
            CGRect(x: 224, y: y + 14, width: 3, height: 3).fill()
        }
        let oneLineDetail = overflow || row.bar == nil
        text(detail, x: 234, y: y + (oneLineDetail ? 18 : 34), width: overflow ? 63 : 76, size: 10,
             ink: overflow || row.emphasis == .detail ? light : grey)
    }

    private func drawStrip(_ y: CGFloat) {
        let lanes = rows.compactMap { row in row.lane.map { (row, $0) } }
        guard !lanes.isEmpty else { return }
        for day in surface.days {
            let x = EngineResetTimestampContract.date(day.at).map(position) ?? 26
            text(local(day.label), x: x - (day.at == nil ? 0 : 16), y: y + 52, width: 32, size: 10,
                 ink: grey, alignment: day.at == nil ? .left : .center)
        }
        for (index, entry) in lanes.enumerated() {
            let (row, lane) = entry
            let center = y + 60 + CGFloat(index) * 8
            review.vendor(row, lookup: marks, center: CGPoint(x: 16.5, y: center), scale: 0.5, surface: .glance)
            let old = row.emphasis == .none && row.bar != nil
            var start: CGFloat = 26
            for band in lane.bands {
                let end = EngineResetTimestampContract.date(band.until).map(position) ?? 310
                defer { start = end }
                guard end > start else { continue }
                if band.usable {
                    (old ? grey : NSColor(srgbRed: 233/255, green: 233/255, blue: 229/255, alpha: 1)).setFill()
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
            (old ? grey : light).setFill()
            for at in lane.resets.compactMap({ EngineResetTimestampContract.date($0) }) {
                CGRect(x: position(at) - 0.6, y: center + 2, width: 1.2, height: 2.5).fill()
            }
        }
        TEQuotaInk.accent.setFill()
        CGRect(x: 25.4, y: y + 55, width: 1.2, height: CGFloat(lanes.count) * 8 + 1).fill()
    }

    private func position(_ date: Date) -> CGFloat {
        26 + CGFloat(min(1, max(0, date.timeIntervalSince(now) / (7 * 86_400)))) * 284
    }

    private func line(y: CGFloat) {
        NSColor(srgbRed: 34/255, green: 34/255, blue: 33/255, alpha: 1).setFill()
        CGRect(x: 0, y: y, width: 320, height: 1).fill()
    }

    private func local(_ value: RowsText) -> String { chinese ? value.zh : value.en }

    private enum Alignment { case left, center, right }

    private func makeLine(_ value: String, size: CGFloat, ink: NSColor, bold: Bool = false,
                          monospaced: Bool = false) -> CTLine {
        let face = monospaced ? NSFont.monospacedSystemFont(ofSize: size, weight: .medium)
                             : font(size, bold ? .bold : .medium)
        return CTLineCreateWithAttributedString(NSAttributedString(string: value,
            attributes: [.font: face, .foregroundColor: ink]))
    }

    private func inkBounds(_ line: CTLine) -> CGRect {
        let ink = CTLineGetBoundsWithOptions(line, [.useGlyphPathBounds])
        return ink.isEmpty ? CGRect(x: 0, y: 0, width: CTLineGetTypographicBounds(line, nil, nil, nil), height: 1) : ink
    }

    @discardableResult
    private func text(_ value: String, x: CGFloat, y: CGFloat, width: CGFloat, size: CGFloat,
                      ink: NSColor, bold: Bool = false, monospaced: Bool = false,
                      alignment: Alignment = .left) -> CGFloat {
        guard width > 0, !value.isEmpty, let cg = NSGraphicsContext.current?.cgContext else { return 0 }
        let full = makeLine(value, size: size, ink: ink, bold: bold, monospaced: monospaced)
        let ellipsis = makeLine("…", size: size, ink: ink, bold: bold, monospaced: monospaced)
        let line = CTLineCreateTruncatedLine(full, width, .end, ellipsis) ?? full
        let visible = inkBounds(line)
        let used = min(width, visible.width)
        let inset: CGFloat
        switch alignment {
        case .left: inset = 0
        case .center: inset = (width - used) / 2
        case .right: inset = width - used
        }
        cg.saveGState()
        cg.clip(to: CGRect(x: x, y: y - size - 3, width: width, height: size + 8))
        cg.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        cg.textPosition = CGPoint(x: x + inset - visible.minX, y: y)
        CTLineDraw(line, cg)
        cg.restoreGState()
        return used
    }
}
