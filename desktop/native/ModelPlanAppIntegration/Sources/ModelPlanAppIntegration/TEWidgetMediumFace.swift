// SPDX-License-Identifier: MIT
import AppKit
import CoreText
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanTEShell
import ModelPlanWire

/// Draws the finished Go projection. Interaction and placement remain with the Dock host.
@MainActor final class TEWidgetMediumFace {
    let layout: TEWidgetLayout
    let sentence: String
    let spoken: [String]
    private let rows: [WireSurfaceRow]
    private let chinese: Bool
    private let dark: Bool
    private let unread: Bool
    var open: Bool
    private let now: Date
    private let marks: (String) -> NSImage?
    private let topMark: NSImage?
    private let font: (CGFloat, NSFont.Weight) -> NSFont

    static func hasUnread(_ snapshot: EngineStoreSnapshot) -> Bool {
        // Go omits this field without the capability and removes acknowledged records.
        guard case .ready = snapshot.connection else { return false }
        return snapshot.rows?.projection.unread?.records.isEmpty == false
    }

    init(surface: WireSurface, chinese: Bool, dark: Bool, unread: Bool, open: Bool = false,
         now: Date, horizontal: Bool = false, marks: @escaping (String) -> NSImage?,
         topMark: NSImage?, font: @escaping (CGFloat, NSFont.Weight) -> NSFont) {
        rows = surface.rows
        layout = TEWidgetLayout(side: 56, count: rows.count, horizontal: horizontal)
        let heading = chinese ? surface.sentence.zh : surface.sentence.en
        let detail = chinese ? surface.note.zh : surface.note.en
        sentence = [heading, detail].filter { !$0.isEmpty }.joined(separator: "\n")
        spoken = rows.map { chinese ? $0.spoken.zh : $0.spoken.en }
        self.chinese = chinese
        self.dark = dark
        self.unread = unread
        self.open = open
        self.now = now
        self.marks = marks
        self.topMark = topMark
        self.font = font
    }

    struct ShellKey: Equatable {
        let layout: TEWidgetLayout
        let dark: Bool
        let scale: CGFloat
    }

    /// Cache the immutable shell separately from the changing LCD. Repaint requests for the same
    /// geometry and material never enqueue a Metal command buffer, even when the text changes.
    @MainActor final class ShellCache {
        private var key: ShellKey?
        private var image: NSImage?
        private var renderer: TEShellRenderer?
        let reviewInk = TEQuotaInk()
        private(set) var drawCount = 0

        func image(for requested: ShellKey) throws -> NSImage {
            if key == requested, let image { return image }
            let renderer = try renderer ?? TEShellRenderer()
            self.renderer = renderer
            let layout = requested.layout
            let base = try TEShellScene.bundled(requested.dark ? "black" : "silver")
            let scene = base.widget(size: layout.body.size, topKey: layout.topKey, tiles: layout.tiles)
            let rendered = try renderer.render(scene, dpr: requested.scale)
            guard let image = NSImage(data: try rendered.pngData()) else { throw CocoaError(.fileReadCorruptFile) }
            image.size = layout.body.size
            key = requested
            self.image = image
            drawCount += 1
            return image
        }
    }

    func draw(shell: ShellCache, scale: CGFloat) throws {
        try shell.image(for: ShellKey(layout: layout, dark: dark, scale: scale))
            .draw(in: layout.body, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        let key = layout.topKey
        let horizontal = layout.dragStrip.height > layout.dragStrip.width
        shell.reviewInk.rocket(topMark, center: CGPoint(x: key.midX, y: key.midY), dark: dark)
        let lamp = horizontal ? CGRect(x: key.minX + 7.5, y: key.maxY - 9, width: 3, height: 3)
                              : CGRect(x: key.maxX - 9, y: key.minY + 7.5, width: 3, height: 3)
        TEQuotaInk.lamp(lamp, unread: unread, open: open, dark: dark)
        for (tile, row) in zip(layout.tiles, rows) { draw(row, tile: tile, review: shell.reviewInk) }
        NSColor(white: dark ? 1 : 0, alpha: 0.24).setFill()
        let grip = layout.grip
        if horizontal {
            CGRect(x: grip.minX, y: grip.minY, width: 1, height: grip.height).fill()
            CGRect(x: grip.maxX - 1, y: grip.minY, width: 1, height: grip.height).fill()
        } else {
            CGRect(x: grip.minX, y: grip.minY, width: grip.width, height: 1).fill()
            CGRect(x: grip.minX, y: grip.maxY - 1, width: grip.width, height: 1).fill()
        }
    }

    private let light = TEQuotaInk.light
    private let grey = TEQuotaInk.muted
    private let ink = NSColor(srgbRed: 23/255, green: 23/255, blue: 24/255, alpha: 1)

    private func draw(_ row: WireSurfaceRow, tile: CGRect, review: TEQuotaInk) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(rect: tile).addClip()
        let x = tile.minX, y = tile.minY
        let mark = review.vendor(row, lookup: marks, center: CGPoint(x: x + 12.5, y: y + 12.5))
        let bar = CGRect(x: x + 6, y: y + 41, width: 44, height: 4)
        if row.mark == .question {
            light.setFill()
            CGRect(x: x + 6, y: y + 21, width: 15, height: 17).fill()
            text("?", x: x + 6, baseline: y + 36, width: 15, size: 19, color: .black, align: .center)
            TEQuotaInk.bar(nil, at: bar, lit: grey, unavailable: true)
            return
        }
        if row.kind == .rest {
            ink.setFill()
            tile.fill()
            text(local(row.label), x: x + 6, baseline: y + 16, width: 44, size: 10, color: grey)
            if row.mark == .inverted {
                light.setFill()
                CGRect(x: x, y: y + 19, width: 56, height: 20).fill()
            }
            text(local(row.value), x: x + 6, baseline: y + 36, width: 44, size: 19,
                 color: row.mark == .inverted ? ink : light)
            let detail = local(row.detail)
            if let boundary = detail.lastIndex(where: \.isWhitespace) {
                let textWidth = text(String(detail[..<boundary]), x: x + 6, baseline: y + 50,
                                     width: 28, size: 10, color: grey)
                text(String(detail[detail.index(after: boundary)...]), x: x + 7 + textWidth, baseline: y + 50,
                     width: 43 - textWidth, size: 10, color: light, align: .right)
            } else {
                text(detail, x: x + 6, baseline: y + 50, width: 44, size: 10, color: grey)
            }
            return
        }
        let inverted = row.mark == .inverted
        if inverted {
            light.setFill()
            CGRect(x: x, y: y + 19, width: 56, height: 20).fill()
        }
        let labelX: CGFloat = mark ? 22 : 6
        if chinese || row.kind != .reading {
            text(local(row.label), x: x + labelX, baseline: y + 17, width: 53 - labelX,
                 size: 10, color: inverted || row.emphasis == .plan ? light : grey)
        }
        if row.kind == .reading {
            for (index, offset) in [6, 11, 16].enumerated() {
                (index == 0 ? grey : TEQuotaInk.unlit).setFill()
                CGRect(x: x + CGFloat(offset), y: y + 32, width: 3, height: 3).fill()
            }
        } else {
            let unit = local(row.unit)
            let color = inverted ? ink : row.emphasis == .value ? light : grey
            let size: CGFloat = unit.isEmpty && row.kind != .add ? 14 : 19
            let w = text(local(row.value), x: x + 6, baseline: y + 36, width: unit.isEmpty ? 44 : 34,
                         size: size, color: color)
            text(unit, x: x + 7 + w, baseline: y + 36, width: 43 - w, size: 11,
                 color: inverted ? TEQuotaInk.invertedUnit : grey)
        }
        TEQuotaInk.bar(row.bar, at: bar, lit: row.emphasis == .none ? grey : light)
        if let runningUntil = row.runningUntil, let end = EngineResetTimestampContract.date(runningUntil), now < end {
            light.setFill()
            NSBezierPath(ovalIn: CGRect(x: x + 49, y: y + 5, width: 3, height: 3)).fill()
        }
        if row.peak {
            grey.setFill()
            CGRect(x: x + 48, y: y + 48, width: 2, height: 2).fill()
        }
    }

    private func local(_ text: RowsText) -> String { chinese ? text.zh : text.en }

    private enum Alignment { case left, center, right }

    @discardableResult
    private func text(_ value: String, x: CGFloat, baseline: CGFloat, width: CGFloat,
                      size: CGFloat, color: NSColor, align: Alignment = .left) -> CGFloat {
        guard !value.isEmpty, width > 0, let context = NSGraphicsContext.current?.cgContext else { return 0 }
        let attributes: [NSAttributedString.Key: Any] = [.font: font(size, size >= 14 ? .bold : .medium),
                                                         .foregroundColor: color]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: attributes))
        let ellipsis = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
        let fitted = CTLineCreateTruncatedLine(line, width, .end, ellipsis) ?? line
        let used = min(width, CGFloat(CTLineGetTypographicBounds(fitted, nil, nil, nil)))
        context.saveGState()
        context.clip(to: CGRect(x: x, y: baseline - size - 3, width: width, height: size + 8))
        context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        let inset: CGFloat
        switch align {
        case .left: inset = 0
        case .center: inset = (width - used) / 2
        case .right: inset = width - used
        }
        context.textPosition = CGPoint(x: x + inset, y: baseline)
        CTLineDraw(fitted, context)
        context.restoreGState()
        return used
    }
}
