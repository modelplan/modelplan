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
    let retainedFailureReadAt: [String: Date]
    let consentIDs: Set<String>
    let waitingIDs: Set<String>
    let overflowIDs: Set<String>
    let now: Date
    let showsPercentages: Bool
    let reduceMotion: Bool
    let steadyLamp: Bool
    let tapeTime: Date?
    let font: (@MainActor (CGFloat, NSFont.Weight) -> NSFont)?
    var hoveredID: String?
    var deckOpen: Bool
    /// The top lamp turns white for unread items while the Deck is closed.
    var unread: Bool

    private let light = DockInstrumentView.teWidgetLegendInk
    private let muted = NSColor(srgbRed: 149 / 255, green: 149 / 255, blue: 146 / 255, alpha: 1)
    private let accent = NSColor(srgbRed: 0.875, green: 0.376, blue: 0.298, alpha: 1)
    /// The prototype's band number is black and its percent sign is #3a3a38.
    static let bandNumberInk = NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)
    static let bandUnitInk = NSColor(srgbRed: 58 / 255, green: 58 / 255, blue: 56 / 255, alpha: 1)
    private var plate: NSColor { NSColor(white: dark ? 0.025 : 0.045, alpha: 1) }

    func draw(order: [String], readings: [String: DockInstrumentReading], activityTime: TimeInterval, aluminium: NSImage?) {
        if let aluminium {
            aluminium.draw(in: layout.body, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        } else {
            NSColor(white: dark ? 0.16 : 0.84, alpha: 1).setFill()
            NSBezierPath(roundedRect: layout.body, xRadius: 9, yRadius: 9).fill()
        }
        if aluminium == nil {
            // Metal draws the cap with the body; without it a flat one keeps the rocket at 3:1 or more.
            (dark ? NSColor(srgbRed: 74 / 255, green: 76 / 255, blue: 80 / 255, alpha: 1)
                  : NSColor(srgbRed: 96 / 255, green: 97 / 255, blue: 99 / 255, alpha: 1)).setFill()
            NSBezierPath(roundedRect: layout.topKey, xRadius: 4, yRadius: 4).fill()
        }
        if let tapeTime {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: tapeTime)
            let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
            label(time, at: layout.topKey.offsetBy(dx: 0, dy: 3), size: 9, ink: light, weight: .bold)
        } else {
            let logo = CGRect(x: layout.topKey.midX - 6.5, y: layout.topKey.midY - 6.5, width: 13, height: 13)
            topMark?.draw(in: logo, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        (deckOpen ? accent : light).setFill()
        NSGraphicsContext.saveGraphicsState()
        if deckOpen || unread {
            // Unread blooms like the web --te-white-glow; the open Deck keeps its orange bloom.
            let glow = NSShadow()
            glow.shadowColor = deckOpen ? accent.withAlphaComponent(dark ? 0.50 : 0.38) : light.withAlphaComponent(0.66)
            glow.shadowBlurRadius = deckOpen ? (dark ? 6 : 5) : (dark ? 5 : 4)
            glow.set()
        }
        let key = layout.topKey
        let horizontal = layout.dragStrip.height > layout.dragStrip.width
        let lamp = horizontal ? CGRect(x: key.minX + 7.5, y: key.maxY - 9, width: 3, height: 3)
                              : CGRect(x: key.maxX - 9, y: key.minY + 7.5, width: 3, height: 3)
        if deckOpen || unread { NSBezierPath(ovalIn: lamp).fill() } else { drawUnlitLens(lamp) }
        NSGraphicsContext.restoreGraphicsState()
        for (index, tile) in layout.tiles.enumerated() {
            let overflow = index == layout.tiles.count - 1 && layout.hidden > 0
            let reading = !overflow && order.indices.contains(index) ? readings[order[index]] : nil
            let runsOut = reading.map { state($0) == .ready && $0.widgetRunOutAt != nil } ?? false
            // The tile stays black even when the quota will not last until the reset: only the number band inverts.
            if aluminium == nil {
                plate.setFill()
                NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
            }
            if overflow {
                label("+\(layout.hidden)", at: tile.offsetBy(dx: 0, dy: 16), size: 16, ink: light, weight: .bold)
            } else if let reading {
                draw(reading, tile: tile, activityTime: activityTime, runsOut: runsOut)
                if reading.subscriptionID == hoveredID {
                    accent.setFill()
                    CGRect(x: tile.minX, y: tile.minY + 8, width: 3, height: tile.height - 16).fill()
                }
            } else {
                label("—", at: tile.offsetBy(dx: 0, dy: 16), size: 16, ink: muted, weight: .medium)
            }
        }
        // widget18's .grip is a transparent 16 × 3 strip with two 1 pt rules.
        NSColor(white: dark ? 1 : 0, alpha: dark ? 0.22 : 0.25).setFill()
        let grip = layout.grip
        if horizontal {
            CGRect(x: grip.minX, y: grip.minY, width: 1, height: grip.height).fill()
            CGRect(x: grip.maxX - 1, y: grip.minY, width: 1, height: grip.height).fill()
        } else {
            CGRect(x: grip.minX, y: grip.minY, width: grip.width, height: 1).fill()
            CGRect(x: grip.minX, y: grip.maxY - 1, width: grip.width, height: 1).fill()
        }
    }

    /// The unlit top lamp is a small lens, pale on the silver widget and smoked on the black one: a dark rim round a
    /// face that catches the light, and a lit lip under it. Only unread items and the open Deck light it.
    private func drawUnlitLens(_ lamp: CGRect) {
        func tone(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> NSColor {
            NSColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1)
        }
        let rimWidth: CGFloat = dark ? 0.45 : 0.5
        NSColor(white: 1, alpha: dark ? 0.19 : 0.35).setFill()
        NSBezierPath(ovalIn: lamp.offsetBy(dx: 0, dy: rimWidth)).fill()
        let colours = dark ? [tone(92, 94, 98), tone(92, 94, 98), tone(53, 55, 59), tone(36, 37, 41)]
                           : [tone(163, 164, 166), tone(151, 152, 154), tone(151, 152, 154)]
        let stops: [CGFloat] = dark ? [0, 0.08, 0.5, 1] : [0, 0.7, 1]
        let centre = CGPoint(x: lamp.minX + lamp.width * (dark ? 0.36 : 0.5), y: lamp.minY + lamp.height * (dark ? 0.27 : 0.6))
        let reach = hypot(max(centre.x - lamp.minX, lamp.maxX - centre.x), max(centre.y - lamp.minY, lamp.maxY - centre.y))
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(ovalIn: lamp).addClip()
        NSGradient(colors: colours, atLocations: stops, colorSpace: .sRGB)?.draw(
            fromCenter: centre, radius: 0, toCenter: centre, radius: reach, options: [.drawsAfterEndingLocation])
        NSGraphicsContext.restoreGraphicsState()
        (dark ? tone(20, 21, 24) : NSColor(white: 0, alpha: 0.55)).setStroke()
        let rim = NSBezierPath(ovalIn: lamp.insetBy(dx: rimWidth / 2, dy: rimWidth / 2))
        rim.lineWidth = rimWidth
        rim.stroke()
    }

    private enum ReadState: Equatable { case ready, consent, waiting, failed, retainedFailure, stale }

    private func state(_ row: DockInstrumentReading) -> ReadState {
        let id = row.subscriptionID
        if consentIDs.contains(id) { return .consent }
        if waitingIDs.contains(id) || row.dataState == .loading { return .waiting }
        if failedIDs.contains(id) || row.dataState == .unavailable {
            return retainedFailureReadAt[id] != nil && row.remainingPercent != nil ? .retainedFailure : .failed
        }
        if row.readoutDimmed || row.dataState == .stale { return .stale }
        return .ready
    }

    func isUnreadable(_ row: DockInstrumentReading) -> Bool { state(row) == .failed }

    /// The collapsed strip's mark for this cell, from the state the cell draws, so the two never disagree.
    /// `unreadable` is the "?" badge; the caller keeps it only where the user has to act.
    func stripMark(_ row: DockInstrumentReading) -> DockTEStrip.Kind? {
        switch state(row) {
        case .failed: return .unreadable
        case .ready:
            if row.widgetHardLimit?.isExhausted == true || DockRestoreText.isUsedUp(row) { return .usedUp }
            return row.widgetRunOutAt != nil ? .runsOut : nil
        case .consent, .waiting, .retainedFailure, .stale: return nil
        }
    }

    func stateDescription(_ row: DockInstrumentReading) -> String? {
        switch state(row) {
        case .ready:
            if let estimate = TEWidgetTime.earlyRunOut(until: row.widgetRunOutAt, now: now, chinese: chinese) {
                return estimate
            }
            if let hardLimit = row.widgetHardLimit, hardLimit.isExhausted {
                let usedUp = chinese ? "额度用完" : "Used up"
                guard let recovery = TEWidgetTime.after(until: hardLimit.restoresAt, now: now, chinese: chinese) else {
                    return usedUp
                }
                return "\(usedUp) · \(recovery)"
            }
            return row.atOverageLimit ? TEWidgetOverage.detail(until: row.selectedResetAt, now: now, chinese: chinese) : nil
        case .consent: return chinese ? "待同意" : "Waiting for consent"
        case .waiting: return chinese ? "正在读取" : "Reading"
        case .failed: return TEWidgetTime.cannotRead(lastReadAt: nil, now: now, chinese: chinese)
        case .retainedFailure:
            return TEWidgetTime.cannotRead(lastReadAt: retainedFailureReadAt[row.subscriptionID], now: now, chinese: chinese)
        case .stale: return chinese ? "旧读数" : "Stale reading"
        }
    }

    func accessibilityReadout(_ row: DockInstrumentReading) -> String {
        if state(row) == .ready && row.atOverageLimit { return "0%" }
        if row.readout.hasSuffix("%"), let remaining = row.remainingPercent {
            return "\(Int((row.clockShowsElapsed ? 100 - remaining : remaining).rounded()))%"
        }
        return row.readout
    }

    func activityLampRects(order: [String], readings: [String: DockInstrumentReading]) -> [CGRect] {
        guard !reduceMotion, !steadyLamp else { return [] }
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

    private func draw(_ row: DockInstrumentReading, tile: CGRect, activityTime: TimeInterval, runsOut: Bool) {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let type: CGFloat = side <= 48 ? 16 : side <= 56 ? 19 : 22
        let state = state(row)
        let blocked = state == .ready && row.widgetHardLimit?.isExhausted == true
        let overage = state == .ready && row.atOverageLimit && !blocked && !runsOut
        let used = state == .ready && (blocked || DockRestoreText.isUsedUp(row))
        let recoveryAt = blocked ? row.widgetHardLimit?.restoresAt : row.selectedResetAt
        let ink = state == .ready ? light : muted
        let secondaryInk = muted
        // Early run-out: the number and its percent sign sit on the light band; the window label turns light on black.
        let captionInk = runsOut ? light : muted
        let band = TEWidgetLayout.riskBand(side: side).offsetBy(dx: tile.minX, dy: tile.minY)
        if runsOut {
            light.setFill()
            band.fill()
        }
        let markBox = CGRect(x: tile.minX + 4, y: tile.minY + 3, width: markSide, height: markSide)
        if let mark = marks[row.subscriptionID] {
            mark.draw(in: markBox, from: .zero, operation: .sourceOver,
                      fraction: used || state == .failed || state == .retainedFailure ? 0.45 : 1, respectFlipped: true, hints: nil)
        } else {
            label(String((row.alias ?? row.name).prefix(2)), at: markBox.insetBy(dx: -5, dy: 0), size: markSide - 1,
                  ink: ink, weight: .semibold)
        }
        if showsActivity(row) {
            let alpha = CGFloat(reduceMotion || steadyLamp ? 1 : TEWidgetActivityLamp.opacity(at: activityTime))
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
        let restore: String?
        if !used {
            restore = nil
        } else if chinese {
            restore = TEWidgetTime.after(until: recoveryAt, now: now, chinese: true, compact: true)
        } else {
            restore = TEWidgetTime.duration(until: recoveryAt, now: now, chinese: false, compact: true)
        }
        let value = row.readout == "--" ? "—" : accessibilityReadout(row)
        let readout = readoutRect(in: tile)
        switch state {
        case .failed:
            let badgeWidth = ceil(type * 0.8) + 4
            let badgeX = floor(readout.midX - badgeWidth / 2)
            let badge = CGRect(x: badgeX, y: readout.minY + 1, width: badgeWidth, height: type + 3)
            light.setFill()
            badge.fill()
            label("?", at: CGRect(x: badgeX, y: readout.minY, width: badgeWidth, height: readout.height),
                  size: type, ink: plate, weight: .semibold)
            return
        case .waiting:
            label("—", at: readout, size: type, ink: muted, weight: .semibold)
        case .ready where runsOut:
            if showsPercentages {
                drawValue(value, at: readout, size: value == "100%" ? type - 4 : type,
                          unitSize: side > 56 ? 12 : 11, ink: Self.bandNumberInk, unitInk: Self.bandUnitInk)
            }
        case .ready where overage:
            if showsPercentages {
                let numeralSize: CGFloat = side <= 48 ? 13 : type
                let compactReadout = CGRect(x: readout.minX, y: markBox.maxY - 1, width: readout.width, height: numeralSize + 4)
                drawValue("0%", at: compactReadout, size: numeralSize, unitSize: side > 56 ? 12 : 11, ink: ink)
            }
        case .ready, .consent, .stale, .retainedFailure:
            if showsPercentages {
                let unitSize: CGFloat = side > 56 ? 12 : side > 48 ? 11 : 9
                if let restore, let unit = restore.firstIndex(where: { !$0.isNumber }) {
                    drawValue(String(restore[..<unit]), suffix: String(restore[unit...]),
                              at: readout, size: type, unitSize: unitSize, ink: ink)
                } else {
                    drawValue(value, at: readout, size: value.count > 4 ? type - 5 : type,
                              unitSize: max(unitSize, 11), ink: ink)
                }
            }
        }
        let barY = tile.maxY - (overage ? 4 : side > 56 ? 12 : 7)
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
            case .retainedFailure:
                caption = retainedFailureReadAt[row.subscriptionID].map { TEWidgetTime.lastRead($0, now: now, chinese: chinese) } ?? ""
            case .ready: caption = windowCaption(row, used: used, large: side > 56)
            }
            let x = markBox.maxX + 2
            label(caption, at: CGRect(x: x, y: markBox.minY + 4, width: tile.maxX - x - 3, height: 12),
                  size: 9, ink: captionInk, weight: .medium, alignment: .left)
        }
        let slots = 12, step = (side - 8) / 12
        let fraction = row.remainingPercent.map { max(0, min(1, $0 / 100)) } ?? 0
        let bar = CGRect(x: tile.minX + 4, y: barY, width: side - 8, height: 3)
        let track = NSColor(white: 0.16, alpha: 1)
        for i in 0..<slots {
            (CGFloat(i) < round(CGFloat(fraction) * 12) ? ink : track).setFill()
            CGRect(x: bar.minX + step * CGFloat(i), y: bar.minY, width: step - 1, height: bar.height).fill()
        }
        if !overage, side > 56, let other = [row.outer, row.inner].compactMap({ $0 }).first(where: { $0.windowID != row.selectedWindowID }),
           let rest = other.remainingFraction {
            let secondaryTrack = NSColor(white: 0.24, alpha: 1)
            for i in 0..<slots {
                (Double(i) < ceil(rest * 12) ? secondaryInk : secondaryTrack).setFill()
                CGRect(x: bar.minX + step * CGFloat(i), y: bar.maxY + 4, width: step - 1, height: 1.5).fill()
            }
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
        return CGRect(x: tile.minX + 4, y: tile.minY + markSide + 4, width: side - 7, height: type + 6)
    }

    private func windowCaption(_ row: DockInstrumentReading, used: Bool, large: Bool) -> String {
        let period: String
        switch row.selectedWindowPeriod {
        case .week: period = chinese ? "周" : "Wk"
        case .fiveHour: period = chinese ? "5时" : "5h"
        case .month: period = chinese ? "月" : "Mo"
        case .day: period = chinese ? "日" : "Day"
        default: period = row.windowTag ?? row.selectedWindowLabel ?? ""
        }
        if used {
            let reset = chinese ? "恢复" : "Reset"
            return large && !period.isEmpty ? period + " " + reset : reset
        }
        guard !period.isEmpty else { return "" }
        if large, let time = TEWidgetTime.duration(until: row.selectedResetAt, now: now, chinese: chinese, compact: true) {
            return period + " " + time
        }
        return chinese ? "\(period)余" : "\(period) left"
    }

    private func typeface(_ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
        font?(size, weight) ?? .systemFont(ofSize: size, weight: weight)
    }

    private func drawValue(_ value: String, at rect: CGRect, size: CGFloat, unitSize: CGFloat, ink: NSColor,
                           unitInk: NSColor? = nil) {
        guard value.hasSuffix("%") else {
            label(value, at: rect, size: size, ink: ink, weight: .bold, alignment: .left)
            return
        }
        drawValue(String(value.dropLast()), suffix: "%", at: rect, size: size, unitSize: unitSize, ink: ink, unitInk: unitInk)
    }

    private func drawValue(_ value: String, suffix: String, at rect: CGRect, size: CGFloat, unitSize: CGFloat, ink: NSColor,
                           unitInk: NSColor? = nil) {
        let text = NSMutableAttributedString(string: value, attributes: [.font: typeface(size, .bold), .foregroundColor: ink])
        text.append(NSAttributedString(string: " " + suffix, attributes: [.font: typeface(unitSize, .medium), .foregroundColor: unitInk ?? muted]))
        text.draw(in: rect)
    }

    private func label(_ text: String, at rect: CGRect, size: CGFloat, ink: NSColor, weight: NSFont.Weight,
                       alignment: NSTextAlignment = .center) {
        let style = NSMutableParagraphStyle()
        style.alignment = alignment
        style.lineBreakMode = .byTruncatingTail
        (text as NSString).draw(in: rect, withAttributes: [.font: typeface(size, weight),
                                                           .foregroundColor: ink, .paragraphStyle: style])
    }
}
