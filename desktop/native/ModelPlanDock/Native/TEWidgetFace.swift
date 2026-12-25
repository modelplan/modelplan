// SPDX-License-Identifier: MIT
import AppKit

/// Tiles another module draws from finished rows (the engine's, at M). The face keeps the shell, the lit cell, the orange
/// line, the lamp's rule and the fill of a bar; these tiles bring what stands on the glass and what VoiceOver says.
@MainActor public struct TEWidgetTiles {
    public enum Tile: Hashable, Sendable { case subscription(String), rest, add }
    /// What the face adds to one drawing of a tile: the running lamp's opacity (nil: no lamp) and the bar while it fills.
    public struct Moment: Equatable, Sendable {
        public let lamp: Double?
        public let fill: [Double]?
        public init(lamp: Double? = nil, fill: [Double]? = nil) { self.lamp = lamp; self.fill = fill }
    }
    public let spoken: [Tile: String]
    /// Draws one tile and returns each string it painted, for the checks.
    public let draw: @MainActor (Tile, CGRect, Moment) -> [String]
    public init(spoken: [Tile: String], draw: @escaping @MainActor (Tile, CGRect, Moment) -> [String]) {
        self.spoken = spoken; self.draw = draw
    }
}

@MainActor struct TEWidgetFace {
    let layout: TEWidgetLayout
    let dark: Bool
    let chinese: Bool
    let marks: [String: NSImage]
    let topMark: NSImage?
    let peakIDs: Set<String>
    let failedIDs: Set<String>
    let retainedFailureReadAt: [String: Date]
    /// Members whose failure the user has to act on: a kept reading of one says "old" and carries the "?" (D943).
    var needsUserIDs: Set<String> = []
    let returnTimes: [String: TEWidgetReturnTime]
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
    /// #2645: the Deck window itself is showing (`deckOpen` also lights the key for the Glance), and the one
    /// subscription it shows.
    var deckShowing = false
    var deckSubscriptionID: String?
    /// #2645: the cell under the pointer.
    var pointedID: String?
    /// #2088: today's spend of a pay-as-you-go account, and the plan word of one of two subscriptions of a provider.
    var paidToday: [String: String] = [:]
    var planWords: [String: String] = [:]
    /// #2392: the bar that fills after a confirmed reset, as drawn in this one frame; nil draws every bar as it stands.
    var refill: (id: String, cells: [Double])?
    /// #2088: why the widget has no subscription to draw.
    var empty = TEWidgetEmpty.noSubscriptions
    /// The tiles drawn in place of this face's own; nil draws its own.
    var tiles: TEWidgetTiles?
    /// Checks only: receives each string as the face paints it.
    var onPaint: ((String) -> Void)?

    private let light = DockInstrumentView.teWidgetLegendInk
    private let muted = NSColor(srgbRed: 149 / 255, green: 149 / 255, blue: 146 / 255, alpha: 1)
    private let accent = NSColor(srgbRed: 0.875, green: 0.376, blue: 0.298, alpha: 1)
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
            // The tile stays black even when the quota will not last until the reset: a "!" marks the number.
            if aluminium == nil {
                plate.setFill()
                NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
            }
            if let reading, reading.subscriptionID == pointedID {
                NSColor(white: 1, alpha: 0.09).setFill()
                NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
            }
            if overflow, let tiles {
                finished(tiles, .rest, tile)
            } else if overflow {
                label("+\(layout.hidden)", at: tile.offsetBy(dx: 0, dy: 16), size: 16, ink: light, weight: .bold)
            } else if let reading {
                if let tiles {
                    let steady = reduceMotion || steadyLamp
                    let lamp: Double? = showsActivity(reading) ? (steady ? 1 : TEWidgetActivityLamp.opacity(at: activityTime)) : nil
                    finished(tiles, .subscription(reading.subscriptionID), tile, .init(lamp: lamp,
                        fill: refill?.id == reading.subscriptionID ? refill?.cells : nil))
                } else {
                    draw(reading, tile: tile, activityTime: activityTime, runsOut: runsOut)
                }
                if reading.subscriptionID == markedSubscriptionID {
                    accent.setFill()
                    CGRect(x: tile.minX, y: tile.minY + 8, width: 3, height: tile.height - 16).fill()
                }
            } else if let tiles, empty == .noSubscriptions {
                finished(tiles, .add, tile)
            } else {
                let place = CGRect(x: tile.minX, y: tile.midY - 18, width: tile.width, height: 24)
                if let sign = empty.sign {
                    label(sign, at: place, size: 19, ink: muted, weight: .medium)
                } else {
                    drawReadingDots(at: CGPoint(x: tile.midX, y: place.midY))
                }
                if let state = empty.caption, let word = TEWidgetCaption.text(state, period: nil, chinese: chinese) {
                    bottomWord(word, in: tile)
                }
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

    private func finished(_ tiles: TEWidgetTiles, _ tile: TEWidgetTiles.Tile, _ rect: CGRect, _ moment: TEWidgetTiles.Moment = .init()) {
        for string in tiles.draw(tile, rect, moment) { onPaint?(string) }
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

    var markedSubscriptionID: String? {
        TEWidgetLayout.markedSubscriptionID(deckShowing: deckShowing, deckSubscriptionID: deckSubscriptionID, cardID: hoveredID)
    }

    /// The window word, or the state's word. The state words under the number are drawn by `bottomWord`.
    func word(_ row: DockInstrumentReading) -> String? {
        switch state(row) {
        case .consent: return TEWidgetCaption.text(.consent, period: nil, chinese: chinese)
        case .waiting: return TEWidgetCaption.text(.reading, period: nil, chinese: chinese)
        case .failed: return TEWidgetCaption.text(.unreadable, period: nil, chinese: chinese)
        case .stale: return TEWidgetCaption.text(.stale, period: nil, chinese: chinese)
        case .retainedFailure: return mustActOnKept(row) ? TEWidgetCaption.text(.stale, period: nil, chinese: chinese) : nil
        case .ready:
            if isUsedUp(row) { return TEWidgetCaption.text(.usedUp, period: nil, chinese: chinese) }
            if paidToday[row.subscriptionID] != nil { return TEWidgetCaption.text(.paidToday, period: nil, chinese: chinese) }
            return TEWidgetCaption.text(.ready, period: row.selectedWindowPeriod, chinese: chinese)
        }
    }

    private func mustActOnKept(_ row: DockInstrumentReading) -> Bool {
        state(row) == .retainedFailure && needsUserIDs.contains(row.subscriptionID)
    }

    private func isUsedUp(_ row: DockInstrumentReading) -> Bool {
        state(row) == .ready && (row.widgetHardLimit?.isExhausted == true || DockRestoreText.isUsedUp(row))
    }

    /// The large tile's second line: when the shown window resets, in one unit.
    func resetLine(_ row: DockInstrumentReading) -> String? {
        guard state(row) == .ready, !isUsedUp(row), !row.atOverageLimit, paidToday[row.subscriptionID] == nil,
              let reset = row.selectedResetAt else { return nil }
        return DockRestoreText.text(until: reset, now: now, chinese: chinese)
    }

    /// The words beside the mark: one line, or two at M and L. Beside a plan word, S drops the window word.
    func captionLines(_ row: DockInstrumentReading, side: CGFloat) -> [String] {
        let state = state(row)
        let underNumber = state == .consent || state == .waiting || state == .failed
        var words = underNumber ? nil : word(row)
        if words == nil, state == .retainedFailure, side <= 48 {
            words = TEWidgetCaption.text(.stale, period: nil, chinese: chinese)
        }
        if words == nil, side > 48 {
            // A kept reading with nothing to do names when it was read; another window keeps its own label.
            if state == .retainedFailure {
                words = retainedFailureReadAt[row.subscriptionID].map { TEWidgetTime.lastRead($0, now: now, chinese: chinese) }
            } else if state == .ready {
                words = otherWindowCaption(row)
            }
        }
        let second = side > 56 ? resetLine(row) : nil
        if let plan = planWords[row.subscriptionID] {
            guard side > 48 else { return [plan] }
            let rest = [words, second].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
            return rest.isEmpty ? [plan] : [plan, rest]
        }
        return [words, second].compactMap { $0 }.filter { !$0.isEmpty }
    }

    /// Every word of one tile: beside the mark, then under the number.
    func tileWords(_ row: DockInstrumentReading, side: CGFloat) -> [String] {
        let state = state(row)
        let under = state == .consent || state == .waiting || state == .failed
        return captionLines(row, side: side) + (under ? [word(row)].compactMap { $0 } : [])
    }

    /// A current number is on the tile. After a window's reset time the old number is gone and the tile waits for the next.
    func hasCurrentNumber(_ row: DockInstrumentReading) -> Bool { state(row) == .ready && row.remainingPercent != nil }

    /// Lit cells of the 12-cell bar at rest. A fill ends on exactly this count.
    static func barCells(_ row: DockInstrumentReading) -> Int {
        Int(round((row.remainingPercent.map { max(0, min(1, $0 / 100)) } ?? 0) * 12))
    }

    /// The collapsed strip's mark for this cell, from the state the cell draws, so the two never disagree.
    /// `unreadable` is the "?" badge, on a tile without a reading or with a kept one; the caller keeps it only where
    /// the user has to act.
    func stripMark(_ row: DockInstrumentReading) -> DockTEStrip.Kind? {
        switch state(row) {
        case .failed, .retainedFailure: return .unreadable
        case .ready:
            if row.widgetHardLimit?.isExhausted == true || DockRestoreText.isUsedUp(row) { return .usedUp }
            return row.widgetRunOutAt != nil ? .runsOut : nil
        case .consent, .waiting, .stale: return nil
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
                guard let time = returnTimes[row.subscriptionID], !time.overage,
                      let recovery = time.spoken(chinese: chinese) else {
                    return usedUp
                }
                return chinese ? "\(usedUp) · \(recovery)恢复" : "\(usedUp) · back \(recovery)"
            }
            guard row.atOverageLimit else { return nil }
            let title = TEWidgetOverage.label(chinese: chinese)
            guard let time = overageReturnTime(row)?.spoken(chinese: chinese) else { return title }
            return title + " · " + (chinese ? time + "恢复" : "resets " + time)
        case .consent: return chinese ? "待同意" : "Waiting for consent"
        case .waiting: return chinese ? "正在读取" : "Reading"
        case .failed: return TEWidgetTime.cannotRead(lastReadAt: nil, now: now, chinese: chinese)
        case .retainedFailure:
            return TEWidgetTime.cannotRead(lastReadAt: retainedFailureReadAt[row.subscriptionID], now: now, chinese: chinese)
        case .stale: return chinese ? "旧读数" : "Old reading"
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

    /// The time a used-up tile writes in place of its number: the engine's, never one formatted here (#2850).
    func returnTime(_ row: DockInstrumentReading) -> TEWidgetReturnTime? {
        guard isUsedUp(row), let time = returnTimes[row.subscriptionID], !time.overage else { return nil }
        return time
    }

    /// The number a tile draws when it has no return time to write. A used-up tile then writes "—", never a
    /// percentage (#2850): before the engine's reply and after a failed query.
    func numberText(_ row: DockInstrumentReading) -> String {
        isUsedUp(row) || row.readout == "--" ? "—" : accessibilityReadout(row)
    }

    /// The line a tile in paid use draws under its number: the engine's time until the included quota comes back.
    func paidUseLine(_ row: DockInstrumentReading) -> String? { overageReturnTime(row)?.paidUseLine(chinese: chinese) }

    /// That line's room: from the caption's left edge to the tile's right edge, wider than the number's.
    func paidUseLineRect(in tile: CGRect) -> CGRect {
        let x = readoutRect(in: tile).minX
        return CGRect(x: x, y: tile.maxY - 13, width: tile.maxX - x - 0.5, height: 10)
    }

    /// The line's size and tracking: 8 pt, set tighter or smaller where the words need it, so they are never cut.
    func paidUseFit(_ words: String, in tile: CGRect) -> (size: CGFloat, needed: CGFloat) {
        let room = paidUseLineRect(in: tile).width
        let fit = fitting(words, sizes: Self.paidUseSizes, room: room)
        return (fit.size, (words as NSString).size(withAttributes: [.font: typeface(fit.size, .medium), .kern: fit.kern]).width)
    }

    private static let paidUseSizes: [CGFloat] = [8, 7]

    /// The engine's time under a tile in paid use: when the included quota comes back.
    private func overageReturnTime(_ row: DockInstrumentReading) -> TEWidgetReturnTime? {
        guard let time = returnTimes[row.subscriptionID], time.overage else { return nil }
        return time
    }

    private func draw(_ row: DockInstrumentReading, tile: CGRect, activityTime: TimeInterval, runsOut: Bool) {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let type: CGFloat = side <= 48 ? 16 : side <= 56 ? 19 : 22
        let state = state(row)
        let blocked = state == .ready && row.widgetHardLimit?.isExhausted == true
        let overage = state == .ready && row.atOverageLimit && !blocked && !runsOut
        let used = isUsedUp(row)
        let paid = state == .ready && !used ? paidToday[row.subscriptionID] : nil
        let underNumber = state == .consent || state == .waiting || state == .failed
        let ink = state == .ready ? light : muted
        let secondaryInk = muted
        let captionInk = muted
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
        let restore = returnTime(row)
        let value = paid ?? numberText(row)
        // Two caption lines need room: M and L part the lines and move the number down, M by 4 pt and L by 3 pt.
        let lines = overage ? [] : captionLines(row, side: side)
        let stacked = lines.count > 1
        let drop: CGFloat = !stacked ? 0 : side > 56 ? 3 : 4
        let readout = readoutRect(in: tile).offsetBy(dx: 0, dy: drop)
        switch state {
        case .failed:
            label("—", at: readout, size: type, ink: muted, weight: .semibold)
            drawBadge("?", at: CGRect(x: readout.midX + type * 0.6, y: readout.minY + 4, width: 10, height: 13))
        case .consent:
            label("—", at: readout, size: type, ink: muted, weight: .semibold)
        case .waiting:
            drawReadingDots(at: CGPoint(x: readout.midX, y: readout.midY))
        case .ready where overage:
            if showsPercentages {
                let numeralSize: CGFloat = side <= 48 ? 13 : type
                let compactReadout = CGRect(x: readout.minX, y: markBox.maxY - 1, width: readout.width, height: numeralSize + 4)
                drawValue("0%", at: compactReadout, size: numeralSize, unitSize: side > 56 ? 12 : 11, ink: ink)
            }
        case .ready, .stale, .retainedFailure:
            var numberWidth: CGFloat = 0
            if showsPercentages {
                let unitSize: CGFloat = side > 56 ? 12 : side > 48 ? 11 : 9
                if let restore {
                    let value = restore.value(chinese: chinese)
                    // Three digits and a unit ("100时") need the smaller numeral to stay on one line.
                    numberWidth = drawValue(value, suffix: restore.unit(chinese: chinese), at: readout,
                                            size: value.filter(\.isNumber).count > 2 ? type - 3 : type, unitSize: unitSize, ink: ink)
                } else {
                    numberWidth = drawValue(value, at: readout, size: value.count > 4 ? type - (side <= 48 ? 4 : 5) : type,
                                            unitSize: max(unitSize, 11), ink: ink)
                }
            }
            if runsOut || mustActOnKept(row) {
                drawBadge(runsOut ? "!" : "?", at: TEWidgetLayout.warningBadge(side: side, numberWidth: numberWidth)
                    .offsetBy(dx: tile.minX, dy: tile.minY + drop))
            }
        }
        let barY = tile.maxY - (overage ? 4 : side > 56 ? 12 : 7)
        if overage {
            let caption = CGRect(x: readout.minX, y: tile.maxY - 22, width: readout.width, height: 10)
            label(TEWidgetOverage.tileLabel(chinese: chinese), at: caption, size: 8, ink: muted, weight: .medium)
            if let time = paidUseLine(row) {
                let line = paidUseLineRect(in: tile)
                fittedLabel(time, at: line, sizes: Self.paidUseSizes, room: line.width, ink: muted, alignment: .left)
            }
        } else {
            var rect = Self.captionRect(in: tile)
            if stacked, side > 56 { rect.origin.y -= 1 }
            for (index, words) in lines.prefix(2).enumerated() {
                // On the small tile a working lamp sits in the caption's corner; the words stop before it.
                let room = side <= 48 && showsActivity(row) ? lampRect(in: tile).minX - rect.minX + 0.5 : rect.width
                if index == 1 {
                    rect = CGRect(x: rect.minX, y: tile.minY + (side > 56 ? 15 : 14), width: rect.width, height: 11)
                }
                fittedLabel(words, at: rect, sizes: index == 0 ? [Self.captionSize, 9, 8] : [9, 8], room: room,
                            ink: captionInk, alignment: .left)
            }
        }
        if underNumber {
            // No reading, so no bar: the word takes the full width under the number.
            if let words = word(row) { bottomWord(words, in: tile) }
            return
        }
        // Pay as you go has no quota, so no bar either.
        if paid != nil { return }
        let slots = 12, step = (side - 8) / 12
        let lit = Self.barCells(row), filling = refill?.id == row.subscriptionID ? refill?.cells : nil
        let bar = CGRect(x: tile.minX + 4, y: barY, width: side - 8, height: 3)
        let track = NSColor(white: 0.16, alpha: 1)
        var unlit: [CGRect] = []
        for i in 0..<slots {
            let cell = CGRect(x: bar.minX + step * CGFloat(i), y: bar.minY, width: step - 1, height: bar.height)
            if filling.map({ $0[i] <= 0 }) ?? (i >= lit) { unlit.append(cell) }
            (i < lit && filling == nil ? ink : track).setFill()
            cell.fill()
            if let level = filling?[i], level > 0 {
                ink.withAlphaComponent(CGFloat(level)).setFill()
                cell.fill(using: .sourceOver)
            }
        }
        if !overage, side > 56, let other = [row.outer, row.inner].compactMap({ $0 }).first(where: { $0.windowID != row.selectedWindowID }),
           let rest = other.remainingFraction {
            let secondaryTrack = NSColor(white: 0.24, alpha: 1)
            for i in 0..<slots {
                (Double(i) < ceil(rest * 12) ? secondaryInk : secondaryTrack).setFill()
                CGRect(x: bar.minX + step * CGFloat(i), y: bar.maxY + 4, width: step - 1, height: 1.5).fill()
            }
        }
        // A peak hatches the empty cells only (state table, `tile-peak`).
        if peakIDs.contains(row.subscriptionID), !unlit.isEmpty, let context = NSGraphicsContext.current?.cgContext {
            context.saveGState(); context.clip(to: unlit)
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

    /// Under the number, over the full width, where a tile has no bar.
    static func bottomWordRect(in tile: CGRect) -> CGRect {
        CGRect(x: tile.minX + 1, y: tile.maxY - 15, width: tile.width - 2, height: 14)
    }

    private func bottomWord(_ words: String, in tile: CGRect) {
        fittedLabel(words, at: Self.bottomWordRect(in: tile), sizes: [Self.captionSize, 9], room: tile.width - 2,
                    ink: muted, alignment: .center)
    }

    /// The largest of `sizes` at which the words fit, set tighter at the smallest one: a word is never cut.
    private func fittedLabel(_ words: String, at rect: CGRect, sizes: [CGFloat], room: CGFloat, ink: NSColor,
                             alignment: NSTextAlignment) {
        let fit = fitting(words, sizes: sizes, room: room)
        label(words, at: rect, size: fit.size, ink: ink, weight: .medium, alignment: alignment, kern: fit.kern)
    }

    private func fitting(_ words: String, sizes: [CGFloat], room: CGFloat) -> (size: CGFloat, kern: CGFloat) {
        let size = sizes.first {
            Self.captionKern(words, font: typeface($0, .medium), width: room) > -1
        } ?? sizes.last ?? Self.captionSize
        return (size, Self.captionKern(words, font: typeface(size, .medium), width: room))
    }

    private func drawReadingDots(at centre: CGPoint) {
        muted.setFill()
        for dot in -1...1 {
            NSBezierPath(ovalIn: CGRect(x: centre.x + CGFloat(dot) * 7 - 2, y: centre.y - 2, width: 4, height: 4)).fill()
        }
    }

    private func drawBadge(_ sign: String, at rect: CGRect) {
        light.setFill()
        NSBezierPath(roundedRect: rect, xRadius: 2, yRadius: 2).fill()
        label(sign, at: rect.offsetBy(dx: 0, dy: -1), size: rect.height - 3, ink: plate, weight: .bold)
    }

    func readoutRect(in tile: CGRect) -> CGRect {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let type: CGFloat = side <= 48 ? 16 : side <= 56 ? 19 : 22
        return CGRect(x: tile.minX + 4, y: tile.minY + markSide + 4, width: side - 7, height: type + 6)
    }

    static let captionSize: CGFloat = 11

    /// Beside the mark, 2 pt after it at every size.
    static func captionRect(in tile: CGRect) -> CGRect {
        let side = tile.width
        let markSide: CGFloat = side <= 48 ? 11 : side <= 56 ? 13 : 15
        let x = tile.minX + 4 + markSide + 2
        return CGRect(x: x, y: tile.minY + 3, width: tile.maxX - x - 1, height: 14)
    }

    /// A caption stays at 11 pt and is never cut: one wider than its space is set tighter.
    static func captionKern(_ text: String, font: NSFont, width: CGFloat) -> CGFloat {
        let natural = (text as NSString).size(withAttributes: [.font: font]).width
        guard !text.isEmpty, natural > width - 0.5 else { return 0 }
        return (width - 0.5 - natural) / CGFloat(text.count)
    }

    private func otherWindowCaption(_ row: DockInstrumentReading) -> String {
        let period = row.windowTag ?? row.selectedWindowLabel ?? ""
        guard !period.isEmpty else { return "" }
        return period
    }

    private func typeface(_ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
        font?(size, weight) ?? .systemFont(ofSize: size, weight: weight)
    }

    /// Draws the number and its unit and returns their width.
    @discardableResult
    private func drawValue(_ value: String, at rect: CGRect, size: CGFloat, unitSize: CGFloat, ink: NSColor) -> CGFloat {
        guard value.hasSuffix("%") else {
            label(value, at: rect, size: size, ink: ink, weight: .bold, alignment: .left)
            return (value as NSString).size(withAttributes: [.font: typeface(size, .bold)]).width
        }
        return drawValue(String(value.dropLast()), suffix: "%", at: rect, size: size, unitSize: unitSize, ink: ink)
    }

    @discardableResult
    private func drawValue(_ value: String, suffix: String, at rect: CGRect, size: CGFloat, unitSize: CGFloat,
                           ink: NSColor) -> CGFloat {
        let text = NSMutableAttributedString(string: value, attributes: [.font: typeface(size, .bold), .foregroundColor: ink])
        text.append(NSAttributedString(string: " " + suffix, attributes: [.font: typeface(unitSize, .medium), .foregroundColor: muted]))
        onPaint?(text.string)
        text.draw(in: rect)
        return text.size().width
    }

    private func label(_ text: String, at rect: CGRect, size: CGFloat, ink: NSColor, weight: NSFont.Weight,
                       alignment: NSTextAlignment = .center, kern: CGFloat = 0) {
        onPaint?(text)
        let style = NSMutableParagraphStyle()
        style.alignment = alignment
        style.lineBreakMode = .byTruncatingTail
        (text as NSString).draw(in: rect, withAttributes: [.font: typeface(size, weight), .kern: kern,
                                                           .foregroundColor: ink, .paragraphStyle: style])
    }
}
