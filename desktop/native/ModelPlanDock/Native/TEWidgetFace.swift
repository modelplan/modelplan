// SPDX-License-Identifier: MIT
import AppKit

@MainActor struct TEWidgetFace {
    let layout: TEWidgetLayout
    let dark: Bool
    let chinese: Bool
    let marks: [String: NSImage]
    let topMark: NSImage?
    let peakIDs: Set<String>
    let failedIDs: Set<String>
    let consentIDs: Set<String>
    let waitingIDs: Set<String>
    let overflowIDs: Set<String>
    let now: Date
    let showsPercentages: Bool
    let reduceMotion: Bool
    var deckOpen: Bool

    private let light = NSColor(white: 0.94, alpha: 1)
    private let muted = NSColor(white: 0.60, alpha: 1)
    private let accent = NSColor(srgbRed: 0.875, green: 0.376, blue: 0.298, alpha: 1)

    func draw(order: [String], readings: [String: DockInstrumentReading], activityTime: TimeInterval) {
        NSColor(white: dark ? 0.16 : 0.84, alpha: 1).setFill()
        NSBezierPath(roundedRect: layout.body, xRadius: 9, yRadius: 9).fill()
        NSColor(white: dark ? 0.26 : 0.40, alpha: 1).setFill()
        NSBezierPath(roundedRect: layout.topKey, xRadius: 4, yRadius: 4).fill()
        let logo = CGRect(x: layout.topKey.midX - 6.5, y: layout.topKey.midY - 6.5, width: 13, height: 13)
        topMark?.draw(in: logo, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        (deckOpen ? accent : muted).setFill()
        NSBezierPath(ovalIn: CGRect(x: layout.topKey.maxX - 7, y: layout.topKey.minY + 3, width: 3, height: 3)).fill()
        for (index, tile) in layout.tiles.enumerated() {
            NSColor(white: dark ? 0.025 : 0.045, alpha: 1).setFill()
            NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
            if index == layout.tiles.count - 1, layout.hidden > 0 {
                label("+\(layout.hidden)", at: tile.offsetBy(dx: 0, dy: 16), size: 16, ink: light, weight: .bold)
            } else if order.indices.contains(index), let reading = readings[order[index]] {
                draw(reading, tile: tile, activityTime: activityTime)
            } else {
                label("—", at: tile.offsetBy(dx: 0, dy: 16), size: 16, ink: muted, weight: .medium)
            }
        }
    }

    private enum ReadState: Equatable { case ready, consent, waiting, failed, stale }

    private func state(_ row: DockInstrumentReading) -> ReadState {
        let id = row.subscriptionID
        if consentIDs.contains(id) { return .consent }
        if waitingIDs.contains(id) || row.dataState == .loading { return .waiting }
        if failedIDs.contains(id) || row.dataState == .unavailable { return .failed }
        if row.readoutDimmed || row.dataState == .stale { return .stale }
        return .ready
    }

    func stateDescription(_ row: DockInstrumentReading) -> String? {
        switch state(row) {
        case .ready:
            return row.atOverageLimit ? TEWidgetOverage.detail(until: row.selectedResetAt, now: now, chinese: chinese) : nil
        case .consent: return chinese ? "待同意" : "Waiting for consent"
        case .waiting: return chinese ? "正在读取" : "Reading"
        case .failed: return chinese ? "读不到" : "Could not read"
        case .stale: return chinese ? "旧读数" : "Stale reading"
        }
    }

    func accessibilityReadout(_ row: DockInstrumentReading) -> String {
        state(row) == .ready && row.atOverageLimit ? "0%" : row.readout
    }

    func activityLampRects(order: [String], readings: [String: DockInstrumentReading]) -> [CGRect] {
        guard !reduceMotion else { return [] }
        return zip(order, layout.tiles).compactMap { id, tile in
            guard let row = readings[id], showsActivity(row) else { return nil }
            return lampRect(in: tile).insetBy(dx: -5, dy: -5).intersection(tile)
        }
    }

    private func showsActivity(_ row: DockInstrumentReading) -> Bool {
        row.isWorking && state(row) == .ready
    }

    private func lampRect(in tile: CGRect) -> CGRect {
        CGRect(x: tile.maxX - 7.5, y: tile.minY + 4.5, width: 3, height: 3)
    }

    private func draw(_ row: DockInstrumentReading, tile: CGRect, activityTime: TimeInterval) {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let type: CGFloat = side <= 48 ? 16 : side <= 56 ? 19 : 22
        let plate = NSColor(white: dark ? 0.025 : 0.045, alpha: 1)
        let state = state(row)
        let overage = state == .ready && row.atOverageLimit
        let used = DockRestoreText.isUsedUp(row)
        let ink = state == .ready ? light : muted
        let markBox = CGRect(x: tile.midX - markSide / 2, y: tile.minY + 3, width: markSide, height: markSide)
        if let mark = marks[row.subscriptionID] {
            mark.draw(in: markBox, from: .zero, operation: .sourceOver,
                      fraction: used || state == .failed ? 0.45 : 1, respectFlipped: true, hints: nil)
        } else {
            label(String((row.alias ?? row.name).prefix(2)), at: markBox.insetBy(dx: -5, dy: 0), size: markSide - 1,
                  ink: ink, weight: .semibold)
        }
        if showsActivity(row) {
            let alpha = CGFloat(reduceMotion ? 1 : 0.675 + 0.325 * cos(activityTime * 2 * .pi / 2.8))
            let lamp = lampRect(in: tile)
            NSGraphicsContext.saveGraphicsState()
            let shadow = NSShadow()
            shadow.shadowColor = light.withAlphaComponent(0.55 * alpha)
            shadow.shadowBlurRadius = dark ? 5 : 4
            shadow.set()
            light.withAlphaComponent(alpha).setFill()
            NSBezierPath(ovalIn: lamp).fill()
            NSGraphicsContext.restoreGraphicsState()
        }
        let value: String
        if used, let reset = row.selectedResetAt, let restore = DockRestoreText.text(until: reset, now: now, chinese: chinese) { value = restore }
        else { value = row.readout == "--" ? "—" : row.readout }
        let readout = readoutRect(in: tile)
        switch state {
        case .failed:
            let showsLastReading = showsPercentages && row.remainingPercent != nil
            let badgeWidth = ceil(type * 0.8) + 4
            let badgeX = showsLastReading ? readout.minX : floor(readout.midX - badgeWidth / 2)
            let badge = CGRect(x: badgeX, y: readout.minY + 1, width: badgeWidth, height: type + 3)
            light.setFill()
            badge.fill()
            label("?", at: CGRect(x: badgeX, y: readout.minY, width: badgeWidth, height: readout.height),
                  size: type, ink: plate, weight: .semibold)
            if showsLastReading {
                let valueX = badge.maxX + 2
                label(row.readout, at: CGRect(x: valueX, y: readout.minY + 4, width: readout.maxX - valueX,
                                              height: readout.height - 4),
                      size: side <= 48 ? 10 : 12, ink: muted, weight: .semibold)
            }
        case .waiting:
            label("—", at: readout, size: type, ink: muted, weight: .semibold)
        case .ready where overage:
            if showsPercentages {
                let numeralSize: CGFloat = side <= 48 ? 13 : type
                let compactReadout = CGRect(x: readout.minX, y: markBox.maxY - 1, width: readout.width, height: numeralSize + 4)
                label("0%", at: compactReadout, size: numeralSize, ink: ink, weight: .semibold)
            }
        case .ready, .consent, .stale:
            if showsPercentages {
                label(value, at: readout, size: value.count > 4 ? type - 5 : type, ink: ink, weight: .semibold)
            }
        }
        let barY = tile.maxY - (overage ? 4 : side > 48 ? 15 : 7)
        if overage {
            let caption = CGRect(x: readout.minX, y: tile.maxY - 22, width: readout.width, height: 10)
            label(TEWidgetOverage.label(chinese: chinese), at: caption, size: 8, ink: muted, weight: .medium)
            if let reset = TEWidgetOverage.resetText(until: row.selectedResetAt, now: now, chinese: chinese, compact: true) {
                label(reset, at: caption.offsetBy(dx: 0, dy: 9), size: 8, ink: muted, weight: .medium)
            }
        } else if side > 48 {
            let caption: String
            switch state {
            case .consent: caption = chinese ? "待同意" : "Consent"
            case .waiting, .failed: caption = ""
            case .stale: caption = chinese ? "旧" : "Stale"
            case .ready: caption = used ? (chinese ? "恢复" : "Reset") : row.windowTag ?? row.selectedWindowLabel ?? ""
            }
            let reset = side > 56 && !used ? row.selectedResetAt.flatMap { DockRestoreText.text(until: $0, now: now, chinese: chinese) } : nil
            label([caption, reset].compactMap { $0 }.joined(separator: " "),
                  at: CGRect(x: tile.minX + 2, y: barY + 3, width: side - 4, height: 12),
                  size: 10, ink: muted, weight: .medium)
        }
        let slots = 12, step = (side - 8) / 12
        let fraction = row.remainingPercent.map { max(0, min(1, $0 / 100)) } ?? 0
        let bar = CGRect(x: tile.minX + 4, y: barY, width: side - 8, height: 3)
        for i in 0..<slots {
            (CGFloat(i) < round(CGFloat(fraction) * 12) ? ink : NSColor(white: 0.16, alpha: 1)).setFill()
            CGRect(x: bar.minX + step * CGFloat(i), y: bar.minY, width: step - 1, height: bar.height).fill()
        }
        if !overage, side > 56, let other = [row.outer, row.inner].compactMap({ $0 }).first(where: { $0.windowID != row.selectedWindowID }),
           let rest = other.remainingFraction {
            muted.setFill()
            CGRect(x: bar.minX, y: bar.maxY + 1, width: bar.width * CGFloat(max(0, min(1, rest))), height: 1.5).fill()
        }
        if peakIDs.contains(row.subscriptionID), let context = NSGraphicsContext.current?.cgContext {
            context.saveGState(); context.clip(to: bar)
            context.setStrokeColor(light.withAlphaComponent(0.7).cgColor); context.setLineWidth(0.5)
            for x in stride(from: bar.minX - 3, to: bar.maxX, by: 3) {
                context.move(to: CGPoint(x: x, y: bar.maxY))
                context.addLine(to: CGPoint(x: x + 3, y: bar.minY))
            }
            context.strokePath(); context.restoreGState()
        }
        if state == .ready, let timeLeft = row.timeLeftFraction {
            let x = bar.minX + bar.width * CGFloat(timeLeft)
            light.setFill()
            CGRect(x: x - 0.75, y: bar.minY - 1, width: 1.5, height: bar.height + 2).fill()
        }
    }

    func readoutRect(in tile: CGRect) -> CGRect {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let type: CGFloat = side <= 48 ? 16 : side <= 56 ? 19 : 22
        return CGRect(x: tile.minX + 2, y: tile.minY + markSide + 4, width: side - 4, height: type + 6)
    }

    private func label(_ text: String, at rect: CGRect, size: CGFloat, ink: NSColor, weight: NSFont.Weight) {
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.lineBreakMode = .byTruncatingTail
        (text as NSString).draw(in: rect, withAttributes: [.font: NSFont.monospacedSystemFont(ofSize: size, weight: weight),
                                                           .foregroundColor: ink, .paragraphStyle: style])
    }
}
