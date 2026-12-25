// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ModelPlanWire

/// The native Glance, drawn from the engine's finished rows (`WireSurfaces.glance`) at 368 x 424 (#2607, D925): two quota
/// columns, no page turning, up to eight rows. Not mounted: `TEGlanceWindow` still shows the cockpit page.
///
/// It writes no quota text of its own, only the product name and the word of the Alerts key. Opening, focus and pointer
/// handling stay with `TEGlanceWindow`.
@MainActor struct TEGlanceFace {
    let surface: WireSurface
    let now: Date
    let chinese: Bool
    let dark: Bool
    let zaiMarkEnabled: Bool
    /// The word on the second key, from the window that mounts the face. The approved one is `top-key-full-panel` in
    /// desktop/tests/shared/states/glance.json (D935); the copy rule LBL-2.2-10 still refuses its English form in a source
    /// file, so that has to be settled before the face is mounted.
    let panelWord: String
    var unread = false

    static let size = TEGlanceGeometry.size
    // The same boxes as the plate of `TEGlanceBodyView`.
    static let keys = TEGlanceGeometry.keys
    static let glass = CGRect(x: 10, y: 50, width: size.width - 20, height: size.height - 60)
    /// The approved screen inside the glass. Everything on it is placed in its own points.
    static let screen = CGRect(x: 12, y: 52, width: 344, height: 360)

    private static let left: CGFloat = 30
    private static let right: CGFloat = 338
    private static let short: CGFloat = 150
    private static let long: CGFloat = 246
    private static let laneLeft: CGFloat = 104
    /// The line between the rows and the conclusion.
    private static let lower: CGFloat = 232

    /// What VoiceOver reads, row by row.
    var spoken: [String] { surface.rows.map { local($0.spoken) } }

    private var rows: ArraySlice<WireSurfaceRow> { surface.rows.prefix(8) }
    private var dense: Bool { rows.count > 4 }
    private var pitch: CGFloat { rows.count > 6 ? 24 : dense ? 32 : 48 }
    private var firstLine: CGFloat { rows.count > 6 ? 14 : 20 }
    private var barTop: CGFloat { rows.count > 6 ? 17 : dense ? 24 : 25 }

    /// Draws into the current flipped context, in top-left points, and returns the text it drew (for the scene tests).
    @discardableResult
    func draw(plate: TECompactPlate, scale: CGFloat) -> [TEQuotaInk.Line] {
        guard let context = NSGraphicsContext.current?.cgContext else { return [] }
        let ink = TEQuotaInk()
        drawPlate(plate, scale: scale, in: context, ink)
        drawHeader(ink)
        context.saveGState()
        defer { context.restoreGState() }
        context.clip(to: Self.screen)
        context.translateBy(x: Self.screen.minX, y: Self.screen.minY)
        drawTitle(ink)
        for (index, row) in rows.enumerated() { draw(row, at: 40 + CGFloat(index) * pitch, ink) }
        drawConclusion(ink)
        return ink.lines
    }

    private func local(_ value: RowsText) -> String { chinese ? value.zh : value.en }

    // MARK: Body

    private func drawPlate(_ plate: TECompactPlate, scale: CGFloat, in context: CGContext, _ ink: TEQuotaInk) {
        let bounds = CGRect(origin: .zero, size: Self.size)
        if let image = plate.image(size: Self.size, radius: TEGlanceGeometry.cornerRadius, dark: dark, scale: scale,
                                   keys: Self.keys, glass: Self.glass, reflectionHeight: 352) {
            image.draw(in: bounds, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            return
        }
        // Without the Deck material (no Metal) the text still needs its dark glass and keys.
        context.saveGState()
        context.translateBy(x: 0, y: bounds.height)
        context.scaleBy(x: 1, y: -1)
        TEGlancePlate.draw(in: context, size: Self.size, finish: dark ? .black : .silver, keys: Self.keys)
        context.restoreGState()
        NSColor(srgbRed: 10 / 255, green: 10 / 255, blue: 11 / 255, alpha: 1).setFill()
        NSBezierPath(roundedRect: Self.glass, xRadius: 7, yRadius: 7).fill()
        (dark ? NSColor(srgbRed: 74 / 255, green: 76 / 255, blue: 80 / 255, alpha: 1)
              : NSColor(srgbRed: 106 / 255, green: 107 / 255, blue: 109 / 255, alpha: 1)).setFill()
        for key in Self.keys { NSBezierPath(roundedRect: key, xRadius: 4, yRadius: 4).fill() }
    }

    private func drawHeader(_ ink: TEQuotaInk) {
        typealias Print = TEDesignParams.DeckPrint
        TEShellView.brandMark(dark ? "black" : "silver", points: 32)?
            .draw(in: CGRect(x: 12, y: 16, width: 32, height: 32), from: .zero, operation: .sourceOver, fraction: 1,
                  respectFlipped: true, hints: nil)
        ink.text("ModelPlan", x: 52, baseline: 36.5, width: 136, size: 13,
                 color: TEQuotaInk.color(dark ? Print.Black.brand : Print.Silver.brand))
        let legend = TEQuotaInk.color(dark ? Print.Black.grey : Print.Silver.grey)
        let alerts = Self.keys[0], panel = Self.keys[1]
        ink.text(chinese ? "提醒" : "Alerts", x: alerts.minX, baseline: alerts.midY + 3.75, width: alerts.width, size: 11,
                 color: legend, align: .center)
        ink.lamp(center: CGPoint(x: alerts.maxX - 7.5, y: alerts.minY + 7.5), lit: unread, dark: dark)
        // D935: one word whether the Deck is open or not. The mark, a window in a small screen, is never dropped.
        let gap: CGFloat = 4, mark: CGFloat = 12
        let width = min(ink.width(panelWord, size: 11), panel.width - mark - gap - 4)
        let x = panel.midX - (mark + gap + width) / 2
        legend.setStroke()
        let frame = NSBezierPath(roundedRect: CGRect(x: x + 0.6, y: panel.midY - 4.4, width: 10.8, height: 8.8), xRadius: 1, yRadius: 1)
        frame.lineWidth = 1.2
        frame.stroke()
        ink.fill(CGRect(x: x + 1.8, y: panel.midY - 3.2, width: 5, height: 4), legend)
        ink.text(panelWord, x: x + mark + gap, baseline: panel.midY + 3.75, width: width + 0.1, size: 11, color: legend)
    }

    // MARK: Rows

    private func rule(_ y: CGFloat, _ ink: TEQuotaInk) {
        ink.fill(CGRect(x: Self.left, y: y, width: Self.right - Self.left, height: 1), TEQuotaInk.rule)
    }

    private func drawTitle(_ ink: TEQuotaInk) {
        ink.fill(CGRect(x: 0, y: 10, width: 3, height: 20), TEQuotaInk.light)
        let short = surface.columns.map { local($0.short) } ?? "", long = surface.columns.map { local($0.long) } ?? ""
        let titled = !(short + long).isEmpty
        var end = Self.left + ink.text(local(surface.title), x: Self.left, baseline: 24.25,
                                       width: titled ? Self.short - Self.left - 8 : 200, size: 11, color: TEQuotaInk.light, bold: true)
        for (word, x, limit) in [(short, Self.short, CGFloat(80)), (long, Self.long, Self.right - Self.long)] where !word.isEmpty {
            end = x + ink.text(word, x: x, baseline: 24.25, width: limit, size: 11, color: TEQuotaInk.muted)
        }
        // The range gives way to the column words.
        let range = local(surface.range), width = ink.width(range, size: 11)
        if end + 8 + width <= Self.right {
            ink.text(range, x: Self.right - width - 1, baseline: 24.25, width: width + 1, size: 11, color: TEQuotaInk.muted, align: .right)
        }
        rule(40, ink)
    }

    private func draw(_ row: WireSurfaceRow, at y: CGFloat, _ ink: TEQuotaInk) {
        let base = y + firstLine
        if row.kind == .rest || row.kind == .front {
            let used = ink.text(local(row.name), x: Self.left, baseline: y + 16.25, width: 90, size: 11, color: TEQuotaInk.light)
            ink.chevron(x: Self.left + used + 4, baseline: y + 16.25)
            let x = Self.left + used + 15
            ink.text(local(row.plan), x: x, baseline: y + 16.25, width: Self.right - x, size: 11, color: TEQuotaInk.muted)
            return
        }
        rule(y + pitch, ink)
        if let end = EngineResetTimestampContract.date(row.runningUntil), now < end {
            TEQuotaInk.light.setFill()
            NSBezierPath(ovalIn: CGRect(x: 3, y: base - 6, width: 3, height: 3)).fill()
        }
        let name = local(row.name), plan = local(row.plan)
        // A row with nothing in the columns, such as "add" or a tool the engine cannot name, has the whole line.
        let alone = row.kind == .add || row.rowId.isEmpty
        if row.kind == .add {
            ink.text(local(row.value), x: 4, baseline: base, width: 22, size: 14, color: TEQuotaInk.light, bold: true, align: .center)
        } else {
            ink.vendor(row, name: name, zaiMarkEnabled: zaiMarkEnabled, center: CGPoint(x: 15, y: base - 5))
        }
        let room: CGFloat = alone ? 280 : 118
        // From five rows there is no second line: the age of an old value, or the plan that tells twins apart, stands
        // behind the name. The name gives way first, and the time at the end of the age is never cut.
        let old = row.kind == .subscription && row.emphasis == .none
        // The user must act, but the old numbers stay in the columns: "?" stands before the cause.
        let asks = row.mark == .question && hasNumbers(row)
        let badge: CGFloat = asks ? 15 : 0
        let tag = dense && (old || asks || isTwin(row)) ? plan : ""
        let tagRoom = min(ink.width(tag, size: 11), 76 - badge)
        let besideName = dense && asks || !tag.isEmpty
        let nameRoom = besideName ? room - (dense ? badge : 0) - tagRoom - 5 : room
        // Old twins have no plan to tell them apart: the number the engine puts behind the second name stays whole, and
        // a name of the user's own keeps its end.
        let oldTwin = besideName && (old || asks) && isTwin(row)
        var shown = name, number = ""
        if oldTwin, ink.width(name, size: 14, bold: true) > nameRoom,
           let suffix = name.range(of: " · [0-9]+$", options: .regularExpression) {
            shown = String(name[..<suffix.lowerBound])
            number = String(name[suffix].dropFirst())
        }
        let numberRoom = number.isEmpty ? 0 : ink.width(number, size: 11) + 3
        var end = Self.left + ink.text(shown, x: Self.left, baseline: base, width: nameRoom - numberRoom, size: 14,
                                       color: TEQuotaInk.light, bold: true, cut: oldTwin && number.isEmpty ? .middle : .end)
        if !number.isEmpty {
            end += 3 + ink.text(number, x: end + 3, baseline: base, width: numberRoom, size: 11, color: TEQuotaInk.light)
        }
        if besideName {
            end += 5
            if asks {
                ink.badge("?", x: end, baseline: base)
                end += badge
            }
            end += ink.text(tag, x: end, baseline: base, width: tagRoom + 0.1, size: 11,
                            color: old || asks ? TEQuotaInk.muted : TEQuotaInk.light, cut: asks ? .end : .middle)
        }
        // The name takes the arrow's room first; the whole row opens the Deck either way.
        if !row.memberId.isEmpty || row.kind == .add, end + 10 <= Self.left + room { ink.chevron(x: end + 4, baseline: base) }
        if !dense {
            // The wallet's label stands on this line in the second column; every other row without numbers leaves it free.
            let width: CGFloat = hasNumbers(row) || !local(row.detail).isEmpty ? 118 : Self.right - Self.left
            if asks { ink.badge("?", x: Self.left, baseline: y + 42.25) }
            ink.text(plan, x: Self.left + badge, baseline: y + 42.25, width: width - badge, size: 11,
                     color: row.emphasis == .plan ? TEQuotaInk.light : TEQuotaInk.muted, cut: old && !asks ? .middle : .end)
        }
        if row.kind != .add { drawReading(row, at: y, alone: alone, ink) }
    }

    /// Two subscriptions of one tool.
    private func isTwin(_ row: WireSurfaceRow) -> Bool {
        !row.rowId.isEmpty && rows.filter { $0.rowId == row.rowId }.count > 1
    }

    private func hasNumbers(_ row: WireSurfaceRow) -> Bool { row.short != nil || row.long != nil || row.bar != nil }

    private func drawReading(_ row: WireSurfaceRow, at y: CGFloat, alone: Bool, _ ink: TEQuotaInk) {
        let base = y + firstLine, value = local(row.value), detail = local(row.detail)
        if row.kind == .reading {
            for index in 0..<3 {
                ink.fill(CGRect(x: Self.short + CGFloat(index) * 5, y: base - 4, width: 3, height: 3),
                         index == 0 ? TEQuotaInk.muted : TEQuotaInk.unlit)
            }
            return
        }
        if row.short != nil || row.long != nil {
            for (cell, x) in [(row.short, Self.short), (row.long, Self.long)] {
                guard let cell else { continue }
                draw(Cell(value: local(cell.value), unit: local(cell.unit), details: [local(cell.detail), local(cell.detailShort)],
                          warning: cell.mark == .warning, emphasis: cell.emphasis, bar: cell.bar), x: x, y: y, ink)
            }
            return
        }
        if row.mark == .question, !hasNumbers(row) {
            // The cause. A row without a tool carries it on its own second line.
            let line = alone && !dense ? y + 42.25 : base, x = alone && !dense ? Self.left : Self.short
            ink.badge("?", x: x, baseline: line)
            ink.text(value, x: x + 15, baseline: line, width: Self.right - x - 15, size: 11, color: TEQuotaInk.light)
            if !dense, !alone {
                ink.text(detail, x: x, baseline: y + 42.25, width: Self.right - x, size: 11, color: TEQuotaInk.muted)
            }
            return
        }
        if row.emphasis == .plan {
            ink.text(value, x: Self.short, baseline: base, width: Self.right - Self.short, size: 11, color: TEQuotaInk.light)
            return
        }
        if let bar = row.bar {
            // Rows of an engine without the two columns: the main number, with its window's own name beside it.
            ink.text(local(row.label), x: Self.short, baseline: base, width: 80, size: 11, color: TEQuotaInk.muted)
            draw(Cell(value: value, unit: local(row.unit), details: [detail], warning: row.mark == .warning,
                      emphasis: row.emphasis, bar: bar), x: Self.long, y: y, ink)
            return
        }
        // A wallet: the amount in the second column, its label under it or, from five rows, in the first.
        let room = Self.right - Self.long
        let size: CGFloat = ink.width(value, size: 14, bold: true) <= room ? 14 : 11
        ink.text(value, x: Self.long, baseline: base, width: room, size: size,
                 color: row.emphasis == .value ? TEQuotaInk.light : TEQuotaInk.muted, bold: true)
        ink.text(detail, x: dense ? Self.short : Self.long, baseline: dense ? base : y + 42.25, width: dense ? 80 : room, size: 11,
                 color: TEQuotaInk.muted)
    }

    private struct Cell {
        let value: String
        let unit: String
        /// The small text, then its shorter form.
        let details: [String]
        let warning: Bool
        let emphasis: WireSurfaceEmphasis
        let bar: WireSurfaceBar?
    }

    private func draw(_ cell: Cell, x: CGFloat, y: CGFloat, _ ink: TEQuotaInk) {
        let width: CGFloat = 80, base = y + firstLine
        let color = cell.emphasis == .value ? TEQuotaInk.light : TEQuotaInk.muted
        let number = !cell.unit.isEmpty
        let size: CGFloat = number ? (cell.emphasis == .value && !dense ? 19 : 14) : dense ? 11 : 14
        var end = x + ink.text(cell.value, x: x, baseline: base, width: width, size: size, color: color, bold: true)
        if number {
            end += 1 + ink.text(cell.unit, x: end + 1, baseline: base, width: x + width - end - 1, size: 11, color: TEQuotaInk.muted)
        }
        if cell.warning {
            ink.badge("!", x: end + 5, baseline: base)
            end += 15
        }
        if let bar = cell.bar { ink.bar(bar, in: CGRect(x: x, y: y + barTop, width: 79.8, height: 4), lit: color) }
        // A time is never cut: its shorter form, else nothing.
        let room = dense ? x + width - end - 4 : 84
        guard let detail = cell.details.first(where: { !$0.isEmpty && ink.width($0, size: 11) <= room }) else { return }
        ink.text(detail, x: dense ? end + 4 : x, baseline: dense ? base : y + 42.25, width: room, size: 11,
                 color: cell.emphasis == .detail ? TEQuotaInk.light : TEQuotaInk.muted, align: dense ? .right : .left)
    }

    // MARK: Conclusion and time strip

    private func drawConclusion(_ ink: TEQuotaInk) {
        rule(Self.lower, ink)
        var sentence = local(surface.sentence)
        let note = local(surface.note), width = Self.right - Self.left
        // #3192: a forecast opens with what it assumes. As on the Deck, that goes first when the line is too long.
        let pace = chinese ? "按当前速度，" : "At this pace, "
        if sentence.hasPrefix(pace), ink.width(sentence, size: 14, bold: true) > width { sentence.removeFirst(pace.count) }
        let baseline = Self.lower + 19.75
        // The sentence begins with a name and ends with a time, so a long one loses its middle.
        let used = ink.text(sentence, x: Self.left, baseline: baseline, width: width, size: 14, color: TEQuotaInk.light,
                            bold: true, cut: .middle)
        guard drawStrip(ink) else {
            ink.text(note, x: Self.left, baseline: baseline + 20, width: width, size: 11, color: TEQuotaInk.muted)
            return
        }
        // One line above the strip: the note goes first when there is no room.
        let room = width - used - 5
        if ink.width(note, size: 11) <= room {
            ink.text(note, x: Self.left + used + 5, baseline: baseline, width: room, size: 11, color: TEQuotaInk.muted)
        }
    }

    /// False when there is nothing to draw: no lane, or nothing has been read.
    private func drawStrip(_ ink: TEQuotaInk) -> Bool {
        switch surface.state {
        case .loading, .empty, .consent: return false
        default: break
        }
        let lanes = rows.compactMap { row in row.lane.map { (row, $0) } }
        guard !lanes.isEmpty else { return false }
        rule(Self.lower + 32, ink)
        let top = Self.lower + 52.5
        for day in surface.days {
            let label = local(day.label), width = ink.width(label, size: 11)
            let x = EngineResetTimestampContract.date(day.at).map { min(position($0) - width / 2, Self.right - width) } ?? Self.left
            ink.text(label, x: x, baseline: top - 6.25, width: width + 0.1, size: 11, color: TEQuotaInk.muted)
        }
        // More than four lanes: every one of them, thinner and named by its mark.
        let thin = lanes.count > 4
        let pitch: CGFloat = thin ? 8 : 16, height: CGFloat = thin ? 4 : 7
        for (index, (row, lane)) in lanes.enumerated() {
            let middle = top + (CGFloat(index) + 0.5) * pitch
            let old = row.emphasis == .none
            if thin {
                ink.vendor(row, name: local(row.name), zaiMarkEnabled: zaiMarkEnabled,
                           center: CGPoint(x: Self.left + 3.5, y: middle), side: 7)
            } else {
                ink.text(local(row.name), x: Self.left, baseline: middle + 3.75, width: 70, size: 11, color: TEQuotaInk.muted)
            }
            var start = Self.laneLeft
            // An old value does not say when the subscription can be used now: its lane is one grey band. One that has
            // no value, or waits for consent, has an empty lane.
            let known = (row.mark != .question || hasNumbers(row)) && row.emphasis != .plan
            if old, known {
                ink.fill(CGRect(x: start, y: middle - height / 2, width: Self.right - start, height: height), TEQuotaInk.retained)
            }
            for band in lane.bands where known && !old {
                let end = max(start, EngineResetTimestampContract.date(band.until).map(position) ?? Self.right)
                defer { start = end }
                if band.usable {
                    ink.fill(CGRect(x: start, y: middle - height / 2, width: end - start, height: height), TEQuotaInk.usable)
                } else {
                    for x in stride(from: start, to: end, by: 3) {
                        ink.fill(CGRect(x: x, y: middle - 0.5, width: min(1, end - x), height: 1), TEQuotaInk.muted)
                    }
                }
            }
            let mark = height + (thin ? 2 : 6)
            for reset in lane.resets.compactMap({ EngineResetTimestampContract.date($0) }) {
                let x = position(reset)
                ink.fill(CGRect(x: x - 1.5, y: middle - mark / 2, width: 3, height: mark), .black)
                ink.fill(CGRect(x: x - 0.5, y: middle - mark / 2, width: 1, height: mark), old ? TEQuotaInk.muted : TEQuotaInk.light)
            }
        }
        ink.fill(CGRect(x: Self.laneLeft, y: top - 1, width: 1, height: CGFloat(lanes.count) * pitch + 1), TEQuotaInk.accent)
        return true
    }

    private func position(_ date: Date) -> CGFloat {
        let share = date.timeIntervalSince(now) / (Double(surface.rangeDays ?? 7) * 86_400)
        return Self.laneLeft + CGFloat(min(1, max(0, share))) * (Self.right - Self.laneLeft)
    }
}
