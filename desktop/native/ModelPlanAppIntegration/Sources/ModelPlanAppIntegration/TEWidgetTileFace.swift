// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// The tiles of the desktop widget at every size, drawn from the engine's finished rows (`WireSurfaces.widget`, #3272).
/// The engine says what stands on a tile, `TEWidgetTileLayout` says where, and this draws it: no word is chosen and no
/// state is derived here. `TEWidgetFace` keeps the shell, the lit cell, the orange line, the lamp's rule and the fill of a
/// bar.
@MainActor struct TEWidgetTileFace {
    private let rows: [WireSurfaceRow]
    private let chinese: Bool
    private let zaiMarkEnabled: Bool
    private let showsNumbers: Bool
    /// The pause, while Find holds a paused bar on screen (#4671). The empty tile then shows the widget's own mark, dimmed,
    /// without the dots and the word of a first read, and VoiceOver says this sentence.
    private let paused: String?

    init(_ surface: WireSurface, chinese: Bool, zaiMarkEnabled: Bool, showsPercentages: Bool = true, paused: String? = nil) {
        rows = surface.rows
        self.chinese = chinese
        self.zaiMarkEnabled = zaiMarkEnabled
        showsNumbers = showsPercentages
        self.paused = paused
    }

    /// The tiles there are, their order and what stands on them, all from this one answer.
    var tiles: TEWidgetTiles {
        TEWidgetTiles(rows.map(fact)) { index, rect, moment in
            guard rows.indices.contains(index) else { return [] }
            return strings(draw(rows[index], in: rect, moment: moment), row: rows[index])
        } readout: { TEWidgetTileLayout.of(side: $0.width).readoutRect.offsetBy(dx: $0.minX, dy: $0.minY) }
          lamp: { TEWidgetTileLayout.of(side: $0.width).lampRect.offsetBy(dx: $0.minX, dy: $0.minY) }
    }

    private func words(_ text: RowsText) -> String { chinese ? text.zh : text.en }

    private func fact(_ row: WireSurfaceRow) -> TEWidgetTiles.Fact {
        if let paused, row.kind == .reading { return .init(tile: .empty, spoken: paused) }
        let tile: TEWidgetTiles.Tile = row.kind == .rest ? .rest : row.memberId.isEmpty ? .empty : .subscription(row.memberId)
        // Numbers of the moment: not a kept one, and none while the tile waits or cannot be read.
        let current = row.tile == .normal || row.tile == .usedUp || row.tile == .paidUse || row.tile == .amount
        // The time until a quota is back is no number of its quota.
        let shows = row.tile == .normal || row.tile == .amount || row.tile == .kept
        let strip: DockTEStrip.Kind?
        switch row.tile {
        case .usedUp: strip = .usedUp
        case .unreadable, .kept: strip = row.needsUser == true ? .unreadable : nil
        case .normal: strip = TEWidgetTileLayout.sign(row) == "!" ? .runsOut : nil
        default: strip = nil
        }
        return .init(tile: tile, spoken: words(showsNumbers ? row.spoken : row.spokenPlain ?? row.spoken), name: words(row.name),
                     word: words(row.label), number: showsNumbers && shows ? words(row.value) + words(row.unit) : nil, isCurrent: current, cells: current && row.tile != .amount ? row.bar?.lit ?? 0 : nil, strip: strip)
    }

    /// What was painted, one entry for each string as read: a number and its unit are one.
    private func strings(_ lines: [TEQuotaInk.Line], row: WireSurfaceRow) -> [String] {
        let unit = words(row.unit)
        return lines.reduce(into: [String]()) { painted, line in
            if !unit.isEmpty, line.text == unit, let number = painted.popLast() { painted.append(number + line.text) }
            else { painted.append(line.text) }
        }
    }

    /// Draws one tile over the plate, in a flipped context, and returns the text it drew.
    @discardableResult
    func draw(_ row: WireSurfaceRow, in rect: CGRect, moment: TEWidgetTiles.Moment = .init()) -> [TEQuotaInk.Line] {
        let ink = TEQuotaInk(), at = TEWidgetTileLayout.of(side: rect.width), x = rect.minX, y = rect.minY
        // A reading that ended while the widget is held: the mark and the three dots, no word.
        let parts = moment.ended ? [.mark, .dots]
            : TEWidgetTileLayout.parts(row, size: at.size, showsNumbers: showsNumbers)
        let color = row.emphasis == .value ? TEQuotaInk.light : TEQuotaInk.muted
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(rect: rect).addClip()
        if paused != nil, row.kind == .reading {
            StaticDockPreviewHost.teWidgetTopMark?.draw(in: CGRect(x: x + at.markCenter.x - at.markSide / 2,
                    y: y + at.markCenter.y - at.markSide / 2, width: at.markSide, height: at.markSide),
                from: .zero, operation: .sourceOver, fraction: TEQuotaInk.dimmedMark, respectFlipped: true, hints: nil)
            return ink.lines
        }
        func write(_ value: String, _ place: TEWidgetTileLayout.Text, width: CGFloat? = nil, color: NSColor = TEQuotaInk.muted,
                   bold: Bool = false, align: TEQuotaInk.Align = .left) {
            ink.fitted(value, x: x + place.x, baseline: y + place.baseline, width: width ?? place.width, sizes: place.sizes,
                       color: color, bold: bold, align: align)
        }
        if parts.contains(.mark) {
            ink.vendor(row, name: words(row.name), zaiMarkEnabled: zaiMarkEnabled,
                       center: CGPoint(x: x + at.markCenter.x, y: y + at.markCenter.y), side: at.markSide, byInk: true)
        }
        if let lamp = moment.lamp {
            TECompactPlate.drawLamp(at: CGPoint(x: x + at.lampCenter.x, y: y + at.lampCenter.y),
                                    color: .white, dark: true, opacity: lamp)
        }
        let captions = parts.compactMap { part -> String? in
            switch part {
            case .plan: return words(row.plan)
            case .label: return words(row.label)
            case .counted: return row.counted.map(words)
            case .reset: return row.reset.map(words)
            default: return nil
            }
        }
        if captions.count > 1 {
            write(captions[0], at.upperCaption, width: moment.lamp == nil ? nil : at.upperBesideLamp)
            write(captions[1], at.lowerCaption)
        } else if let caption = captions.first {
            write(caption, at.caption)
        }
        var numberWidth: CGFloat = 0
        for part in parts {
            switch part {
            case .number:
                numberWidth = number(row, at: at, x: x, y: y, color: color, ink)
                if row.rowId == SettingsConnectionTool.codex.rawValue,
                   row.tile == .normal, numberWidth > 0 {
                    LaunchTimingLog.shared.mark("codex-widget-drawn")
                }
            case .badge:
                guard let sign = TEWidgetTileLayout.sign(row) else { break }
                let place = at.number(row), gap = numberWidth > 0 ? at.badgeGap : 0
                ink.badge(sign, x: x + place.x + numberWidth + gap, baseline: y + place.baseline, plate: at.badge, drop: at.badgeDrop,
                          size: at.badgeSize)
            case .dots:
                for dot in at.dots { ink.fill(dot.offsetBy(dx: x, dy: y), TEQuotaInk.muted) }
            case .bar:
                guard let bar = row.bar else { break }
                ink.tileBar(lit: bar.lit, needle: bar.needle, fill: moment.fill, peak: row.peak, in: at.bar.offsetBy(dx: x, dy: y),
                            gap: at.barGap, ink: color)
            case .under: write(words(TEWidgetTileLayout.under(row)), at.under)
            case .foot: write(words(row.label), at.foot, align: .center)
            case .count: write(words(row.value), at.count, color: TEQuotaInk.light, bold: true, align: .center)
            case .sign: write(words(row.value), at.sign, align: .center)
            case .mark, .plan, .label, .counted, .reset: break
            }
        }
        return ink.lines
    }

    /// The figure and its unit on one line, never wider than their room. Returns their width.
    private func number(_ row: WireSurfaceRow, at: TEWidgetTileLayout, x: CGFloat, y: CGFloat, color: NSColor,
                        _ ink: TEQuotaInk) -> CGFloat {
        let place = at.number(row), unit = words(row.unit), left = x + place.x, baseline = y + place.baseline
        let unitWidth = unit.isEmpty ? 0 : ink.width(unit, size: at.unitSize) + at.unitGap
        let used = ink.fitted(words(row.value), x: left, baseline: baseline, width: place.width - unitWidth, sizes: place.sizes,
                              color: color, bold: true)
        guard !unit.isEmpty else { return used }
        return used + at.unitGap + ink.text(unit, x: left + used + at.unitGap, baseline: baseline, width: unitWidth, size: at.unitSize,
                                            color: TEQuotaInk.muted)
    }
}
