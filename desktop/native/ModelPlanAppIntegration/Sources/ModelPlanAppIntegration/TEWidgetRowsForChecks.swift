// SPDX-License-Identifier: MIT
#if DEBUG
import Foundation
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

/// Checks only, and in no release build: many checks drive the widget with readings and an engine that does not answer
/// `surfaces/query`. Under XCTest this states plain rows for those readings, so that such a check still has its tiles to
/// point at, press and drag. It is no second drawing: the tiles go through `TEWidgetTileFace`, and what a tile says is
/// tested with the engine's own rows. They state no sentence: only the engine writes those.
@MainActor enum TEWidgetRowsForChecks {
    private static let underTest = NSClassFromString("XCTestCase") != nil

    /// Nil where the engine has answered or nothing has been read yet, and outside a check.
    static func standIn(_ surface: WireSurface, _ readings: [DockInstrumentReading], _ model: CommunityDockSnapshot) -> WireSurface? {
        guard underTest, surface.rows.allSatisfy({ $0.memberId.isEmpty && $0.kind != .add }) else { return nil }
        let shown = readings.filter { $0.pluginRing == nil }
        let waiting = Set(model.presentationRows.values.filter { $0.cardReadingState == .loading }.map { $0.input.id })
        // A failure the user must act on has a step of its own; the others only read again.
        let mustAct = Set(model.subscriptions.filter { item in
            guard let code = item.causeCode, let fix = ReaderCauseTable.rowEntry(code: code, tool: item.tool) else { return false }
            return fix.target != .retry && !fix.isInformational
        }.map(\.id))
        return shown.isEmpty && surface.state == .loading ? nil : try? self.surface(shown, waiting: waiting, mustAct: mustAct)
    }

    static func surface(_ readings: [DockInstrumentReading], waiting: Set<String> = [], mustAct: Set<String> = []) throws -> WireSurface {
        let shown = readings.count > 8 ? readings.prefix(7) : readings.prefix(8)
        var rows = try shown.map { try row($0, waiting: waiting.contains($0.subscriptionID), mustAct: mustAct.contains($0.subscriptionID)) }
        if readings.isEmpty {
            rows = [try bare(.add, tile: .add, value: "+", label: ("接入", "Add"), spoken: ("接入订阅", "Add a subscription"))]
        } else if readings.count > shown.count {
            let count = readings.count - shown.count
            // It states no sentence, so the widget says its own words for the tile and the count.
            rows.append(try bare(.rest, tile: .rest, value: "+\(count)", label: ("其余", "more"), spoken: ("", "")))
        }
        let empty = try RowsText(en: "", zh: "")
        return try WireSurface(state: .ready, title: empty, range: empty, sentence: empty, note: empty, rows: rows, restRows: [], days: [])
    }

    private static func bare(_ kind: WireSurfaceRowKind, tile: WireSurfaceTile, value: String, label: (String, String),
                             spoken: (String, String)) throws -> WireSurfaceRow {
        let empty = try RowsText(en: "", zh: ""), word = try RowsText(en: label.1, zh: label.0)
        return try WireSurfaceRow(kind: kind, memberId: "", rowId: "", markDimmed: false, name: empty, plan: empty, label: word,
                                  labelLong: word, value: RowsText(en: value, zh: value), unit: empty, detail: empty, mark: .none,
                                  emphasis: .value, tile: tile, peak: false, spoken: RowsText(en: spoken.1, zh: spoken.0))
    }

    private static func row(_ reading: DockInstrumentReading, waiting: Bool, mustAct: Bool) throws -> WireSurfaceRow {
        let name = reading.alias ?? reading.name, left = reading.remainingPercent
        let old = reading.dataState == .stale || reading.readoutDimmed
        let tile: WireSurfaceTile = reading.dataState == .loading || waiting && left == nil ? .reading
            : reading.dataState == .unavailable || left == nil ? .unreadable
            : old ? .kept : reading.atOverageLimit ? .paidUse : left == 0 ? .usedUp : .normal
        // Used up and in paid use the figure is the engine's return time, which a stand-in does not know.
        let number = left.map { "\(Int((reading.clockShowsElapsed ? 100 - $0 : $0).rounded()))" } ?? "—"
        let counts = tile == .normal || tile == .kept, value = counts ? number : tile == .reading ? "" : "—"
        let window: (String, String)
        switch reading.selectedWindowPeriod {
        case .week: window = ("周", "wk")
        case .fiveHour: window = ("5时", "5h")
        case .month: window = ("月", "mo")
        case .day: window = ("日", "day")
        case .other, nil: window = (reading.selectedWindowLabel ?? "", reading.selectedWindowLabel ?? "")
        }
        let word: (String, String)
        switch tile {
        case .reading: word = ("读取中", "Reading")
        case .unreadable: word = ("读不到", "No data")
        case .kept: word = ("旧", "old")
        case .usedUp, .paidUse: word = ("恢复", "back")
        default: word = window
        }
        let empty = try RowsText(en: "", zh: ""), label = try RowsText(en: word.1, zh: word.0)
        let counted = counts && left != nil && reading.clockShowsElapsed ? try RowsText(en: "used", zh: "已用") : nil
        let under = tile == .paidUse ? try RowsText(en: "Overage", zh: "超额") : empty
        let unit = try RowsText(en: counts ? "%" : "", zh: counts ? "%" : "")
        let bar = tile == .unreadable || tile == .reading ? nil
            : try WireSurfaceBar(lit: min(12, max(0, Int(((left ?? 0) / 100 * 12).rounded(.up)))), needle: reading.timeLeftFraction)
        return try WireSurfaceRow(kind: .subscription, memberId: reading.subscriptionID, rowId: reading.subscriptionID,
            vendorKey: reading.vendorResourceKey, markDimmed: tile == .reading || tile == .unreadable, name: RowsText(en: name, zh: name),
            plan: empty, label: label, labelLong: label, counted: counted, value: RowsText(en: value, zh: value), unit: unit, detail: under,
            mark: tile == .unreadable ? .question : reading.widgetRunOutAt != nil && tile == .normal ? .inverted : .none,
            emphasis: tile == .kept || tile == .unreadable || tile == .reading ? .none : .value, bar: bar, tile: tile,
            needsUser: tile == .unreadable && mustAct ? true : nil, peak: false, spoken: empty)
    }
}
#endif
