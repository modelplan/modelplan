// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanWire

/// The tiles of the medium widget, drawn from the engine's finished rows (`WireSurfaces.widget`, #2971). `TEWidgetFace`
/// keeps the shell, the lit cell, the orange line, the lamp's rule and the fill of a bar.
///
/// The engine's words are drawn as they came. Two states are drawn as decided (#2088) although the row says less or else:
/// a run-out is a "!" badge and never an inverted band, and a reading kept after a failure keeps its number or its wallet
/// amount beside "old", which the engine's failed row leaves out.
@MainActor struct TEWidgetMediumFace {
    /// What the host knows of one subscription and the engine's row does not say.
    struct Local: Equatable {
        /// A wallet has an amount, no unit and no bar.
        struct Kept: Equatable { let value: String; let unit: String; let lit: Int? }
        var name = ""
        /// The number from before a failed read.
        var kept: Kept?
        /// The user has to act before this subscription can be read again.
        var asks = false
        /// Tells two subscriptions of one provider apart.
        var plan: String?
        /// Today's spend of a pay-as-you-go account.
        var paid: String?
    }

    private let rows: [TEWidgetTiles.Tile: WireSurfaceRow]
    private let locals: [String: Local]
    private let chinese: Bool
    private let zaiMarkEnabled: Bool

    /// Nil when the rows do not describe exactly the tiles of `layout`: the readings and the engine's answer arrive one
    /// after the other, and a widget never draws one tile of two states. The face then draws its own tiles.
    init?(surface: WireSurface, readings: [DockInstrumentReading], layout: TEWidgetLayout, empty: TEWidgetEmpty, now: Date,
          chinese: Bool, zaiMarkEnabled: Bool, retainedFailureReadAt: [String: Date] = [:], needsUserIDs: Set<String> = [],
          paidToday: [String: String] = [:], planWords: [String: String] = [:], walletAmounts: [String: String] = [:]) {
        let shown = readings.prefix(layout.tiles.count - (layout.hidden > 0 ? 1 : 0))
        var rows: [TEWidgetTiles.Tile: WireSurfaceRow] = [:]
        for reading in shown {
            guard let row = surface.rows.first(where: { $0.memberId == reading.subscriptionID && $0.kind == .subscription })
            else { return nil }
            rows[.subscription(reading.subscriptionID)] = row
        }
        if let rest = surface.rows.first(where: { $0.kind == .rest }) {
            guard layout.hidden > 0, rest.value.en == "+\(layout.hidden)" else { return nil }
            rows[.rest] = rest
        } else if layout.hidden > 0 {
            return nil
        }
        if shown.isEmpty {
            guard empty == .noSubscriptions, let add = surface.rows.first(where: { $0.kind == .add }) else { return nil }
            rows[.add] = add
        }
        self.rows = rows
        self.chinese = chinese
        self.zaiMarkEnabled = zaiMarkEnabled
        locals = Dictionary(uniqueKeysWithValues: shown.map { reading -> (String, Local) in
            let id = reading.subscriptionID, asks = needsUserIDs.contains(id)
            // An old reading says "old" over its grey number, not what was spent today.
            let old = reading.dataState == .stale || reading.readoutDimmed
            var local = Local(name: reading.alias ?? reading.name, asks: asks, plan: planWords[id], paid: old ? nil : paidToday[id])
            if retainedFailureReadAt[id] != nil, let left = reading.remainingPercent {
                // The number counts what the setting says; the bar shows what is left, as the engine's does.
                let percent = reading.clockShowsElapsed ? 100 - left : left
                local.kept = .init(value: "\(Int(percent.rounded()))", unit: "%",
                                   lit: min(12, max(0, Int((left / 100 * 12).rounded(.up)))))
            } else if let amount = walletAmounts[id] {
                local.kept = .init(value: amount, unit: "", lit: nil)
            }
            return (id, local)
        })
    }

    var tiles: TEWidgetTiles {
        var spoken = rows.mapValues { words($0.spoken) }
        // Today's spend is the host's own figure, so the sentence that names it is too: the engine's says "no reading yet".
        for (tile, row) in rows where row.bar == nil && row.mark != .question {
            guard case .subscription(let id) = tile, let paid = locals[id]?.paid else { continue }
            spoken[tile] = chinese ? "\(words(row.name))，按量付费，今天 \(paid)" : "\(words(row.name)), pay as you go, today \(paid)"
        }
        return TEWidgetTiles(spoken: spoken.filter { !$0.value.isEmpty }) { tile, rect, moment in
            strings(draw(tile, in: rect, moment: moment))
        }
    }

    /// What was painted, one entry for each string as read: a number and its unit are one.
    private func strings(_ lines: [TEQuotaInk.Line]) -> [String] {
        let units = Set(rows.values.map { words($0.unit) }.filter { !$0.isEmpty }).union(["%"])
        return lines.reduce(into: [String]()) { painted, line in
            if units.contains(line.text), let number = painted.popLast() { painted.append(number + line.text) }
            else { painted.append(line.text) }
        }
    }

    // MARK: What stands on a tile

    private enum Sign: Equatable {
        /// `unit` is empty for a wallet, "—" and "+2".
        case number(String, unit: String)
        case dots
    }
    private struct Content {
        /// Beside the mark: the plan word of a twin, then which number it is or what it is worth.
        var captions: [String] = []
        var sign = Sign.dots
        var white = false
        var badge: String?
        var bar: (lit: Int, needle: Double?)?
        /// Under the number, where a tile has no bar.
        var foot: String?
        /// A tile in paid use has two lines in place of its bar: the word, then when the included quota comes back.
        var word: String?
        var back: String?
    }

    private func words(_ text: RowsText) -> String { chinese ? text.zh : text.en }
    private func decided(_ state: TEWidgetCaption.State) -> String { TEWidgetCaption.text(state, period: nil, chinese: chinese) ?? "" }

    private func content(_ row: WireSurfaceRow, _ local: Local) -> Content {
        var out = Content()
        if row.kind == .reading {
            out.foot = decided(.reading)
            return out
        }
        if row.mark == .question {
            guard let kept = local.kept else {
                out.sign = .number("—", unit: "")
                out.badge = "?"
                out.foot = decided(.unreadable)
                return out
            }
            // The read time stays on the card and in the spoken sentence.
            out.captions = [local.plan ?? "", decided(.stale)]
            out.sign = .number(kept.value, unit: kept.unit)
            out.bar = kept.lit.map { (lit: $0, needle: nil) }
            out.badge = local.asks ? "?" : nil
            return out
        }
        if row.bar == nil, let paid = local.paid {
            out.captions = [local.plan ?? "", decided(.paidToday)]
            out.sign = .number(paid, unit: "")
            out.white = true
            return out
        }
        let label = words(row.label)
        out.sign = .number(words(row.value), unit: words(row.unit))
        out.white = row.emphasis == .value
        out.bar = row.bar.map { (lit: $0.lit, needle: $0.needle) }
        if row.mark == .inverted || row.mark == .warning {
            out.badge = "!"
        } else if local.asks, row.emphasis == .none, row.bar != nil {
            out.badge = "?"
        }
        if row.bar == nil, words(row.value) == "—" {
            // No reading, so no bar: the word takes the full width under the number.
            out.foot = label
            return out
        }
        let time = TEWidgetReturnTime(valueZH: row.detail.zh, unitZH: "", valueEN: row.detail.en, unitEN: "", overage: true)
        if !words(row.detail).isEmpty, let back = time.paidUseLine(chinese: chinese) {
            out.captions = [local.plan ?? ""]
            out.word = TEWidgetOverage.tileLabel(chinese: chinese)
            out.back = back
            out.bar = nil
        } else {
            out.captions = [local.plan ?? "", label]
        }
        return out
    }

    // MARK: Drawing

    /// Draws one tile over the plate, in a flipped context, and returns the text it drew.
    @discardableResult
    func draw(_ tile: TEWidgetTiles.Tile, in rect: CGRect, moment: TEWidgetTiles.Moment) -> [TEQuotaInk.Line] {
        guard let row = rows[tile] else { return [] }
        let ink = TEQuotaInk()
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(rect: rect).addClip()
        switch tile {
        case .rest: drawRest(row, in: rect, ink)
        case .add:
            ink.text(words(row.value), x: rect.minX, baseline: rect.minY + 33, width: rect.width, size: 19,
                     color: TEQuotaInk.muted, align: .center)
            foot(words(row.label), in: rect, ink)
        case .subscription(let id): draw(row, local: locals[id] ?? Local(), in: rect, moment: moment, ink)
        }
        return ink.lines
    }

    /// Under the number, over the full width, where a tile has no bar.
    private func foot(_ value: String, in rect: CGRect, _ ink: TEQuotaInk) {
        ink.fitted(value, x: rect.minX + 2, baseline: rect.minY + 51, width: rect.width - 4, sizes: [11, 10, 9],
                   color: TEQuotaInk.muted, align: .center)
    }

    /// "+N" alone; VoiceOver has the engine's whole sentence.
    private func drawRest(_ row: WireSurfaceRow, in rect: CGRect, _ ink: TEQuotaInk) {
        ink.text(words(row.value), x: rect.minX, baseline: rect.minY + 34, width: rect.width, size: 16,
                 color: TEQuotaInk.light, bold: true, align: .center)
    }

    private func draw(_ row: WireSurfaceRow, local: Local, in rect: CGRect, moment: TEWidgetTiles.Moment, _ ink: TEQuotaInk) {
        let content = content(row, local), x = rect.minX, y = rect.minY
        let color = content.white ? TEQuotaInk.light : TEQuotaInk.muted
        // Dimming is for a tile without its number: not for a used-up one, nor for one that keeps a reading (#2088).
        let dimmed = row.markDimmed && row.bar == nil && !(row.mark == .question && local.kept != nil)
        ink.vendor(row, name: local.name, zaiMarkEnabled: zaiMarkEnabled, center: CGPoint(x: x + 15, y: y + 14), side: 18,
                   byInk: true, dimmed: dimmed)
        if let lamp = moment.lamp, let context = NSGraphicsContext.current?.cgContext {
            context.saveGState()
            context.setAlpha(CGFloat(lamp))
            ink.lamp(center: CGPoint(x: x + 50, y: y + 6), lit: true, dark: true)
            context.restoreGState()
        }
        let captions = content.captions.filter { !$0.isEmpty }, stacked = captions.count > 1
        if stacked {
            // The upper line stands level with the running lamp and stops before it.
            ink.fitted(captions[0], x: x + 27, baseline: y + 12, width: moment.lamp == nil ? 27 : 21, sizes: [9, 8, 7], color: TEQuotaInk.muted)
            ink.fitted(captions[1], x: x + 27, baseline: y + 22, width: 27, sizes: [9, 8, 7], color: TEQuotaInk.muted)
        } else if let caption = captions.first {
            ink.fitted(caption, x: x + 27, baseline: y + 18, width: 27, sizes: [10, 9, 8, 7], color: TEQuotaInk.muted)
        }
        let inPaidUse = content.back != nil
        // Lines under the number leave it where it was; over a bar, or alone, it stands at the approved height.
        let baseline = y + (inPaidUse || content.foot != nil ? 36 : 41)
        switch content.sign {
        case .dots:
            for dot in 0..<3 { ink.fill(CGRect(x: x + 6 + CGFloat(dot) * 5, y: y + 32, width: 3, height: 3), TEQuotaInk.muted) }
        case .number(let value, let unit):
            let width = number(value, unit: unit, x: x + 6, baseline: baseline, room: content.badge == nil ? 48 : 36,
                               sizes: inPaidUse ? [16, 14] : [19, 17, 15, 13], color: color, ink)
            if let badge = content.badge { ink.badge(badge, x: x + 6 + width + 2, baseline: baseline) }
        }
        if let word = content.word, let back = content.back {
            ink.fitted(word, x: x + 6, baseline: y + 46, width: 48, sizes: [8, 7], color: TEQuotaInk.muted)
            ink.fitted(back, x: x + 6, baseline: y + 54, width: 48, sizes: [8, 7], color: TEQuotaInk.muted)
        }
        if let word = content.foot { foot(word, in: rect, ink) }
        if let bar = content.bar {
            ink.tileBar(lit: bar.lit, needle: bar.needle, fill: moment.fill, peak: row.peak,
                        in: CGRect(x: x + 6, y: y + 45.5, width: 44, height: 3), ink: color)
        }
    }

    /// The number and its unit on one line, never wider than `room`. Returns their width.
    private func number(_ value: String, unit: String, x: CGFloat, baseline: CGFloat, room: CGFloat, sizes: [CGFloat],
                        color: NSColor, _ ink: TEQuotaInk) -> CGFloat {
        guard !unit.isEmpty else {
            // A wallet's amount is longer than a percentage; "—" and a short count keep the full size.
            let steps = value.count > 3 ? sizes.filter { $0 <= 15 } + [12, 11] : sizes
            return ink.fitted(value, x: x, baseline: baseline, width: room, sizes: steps, color: color, bold: true)
        }
        let unitWidth = ink.width(unit, size: 11) + 1
        let used = ink.fitted(value, x: x, baseline: baseline, width: room - unitWidth, sizes: sizes, color: color, bold: true)
        return used + 1 + ink.text(unit, x: x + used + 1, baseline: baseline, width: unitWidth, size: 11, color: TEQuotaInk.muted)
    }
}
