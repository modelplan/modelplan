// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanWire

/// Keep the engine's tile membership and verdicts. Surface names can be arbitrary aliases.
/// Only the catalogue's numbered tool name crosses into the shared file.
enum SystemWidgetProjection {
    typealias Item = (memberID: String, row: SystemWidgetRow)

    static func items(_ tiles: [WireSurfaceRow], rows: [RowsRow], english: Bool, now: Date) -> [Item] {
        let members = EngineAccountMemberCatalogue(rows: rows.filter { $0.surfaces.contains(.dock) }).members
        return tiles.compactMap { tile in
            guard tile.kind == .subscription, !tile.memberId.isEmpty,
                  let member = members.first(where: { $0.id == tile.memberId && $0.rowID == tile.rowId }) else { return nil }
            let account = member.account
            let date = EngineResetTimestampContract.date
            let staleAt = date(account.freshUntil)
            let state: SystemWidgetState
            switch tile.tile {
            case .reading: state = .loading
            case .normal:
                state = TEWidgetTileLayout.sign(tile) == "!" ? .risk(staleAt: staleAt) : .fresh(staleAt: staleAt)
            case .kept: state = .stale
            case .usedUp: state = .usedUp(staleAt: staleAt)
            case .paidUse: state = .paidUse(staleAt: staleAt)
            case .amount: state = tile.card?.balance.en.isEmpty == false ? .amount(staleAt: staleAt) : .today(staleAt: staleAt)
            case .nothing, .unreadable: state = .unavailable
            default: return nil
            }
            // The surface has the rounded figure and a relative caption. Get absolute
            // clocks from the engine's selected window, never by parsing that caption.
            var remaining: Int?
            if tile.tile == .usedUp || tile.tile == .paidUse {
                remaining = 0
            } else if tile.unit.en == "%", let number = Int(tile.value.en), (0...100).contains(number) {
                remaining = tile.counted == nil ? number : 100 - number
            }
            let verdict = account.quotaDisplay?.last { (date($0.from) ?? .distantPast) <= now }
            let selected = account.windows.first { $0.id == verdict?.limitingWindowId }
            let window = remaining == nil ? nil : selected ?? (account.windows.count == 1 ? account.windows.first : nil)
            var name = member.name(english: english)
            // A declared plan's catalogue entry can itself be a free-text name.
            if member.row.name.userAuthored == true || name.contains("@") {
                guard let index = members.firstIndex(where: { $0.id == member.id }) else { return nil }
                name = (english ? "Subscription" : "订阅") + " · " + String(index + 1)
            }
            let row = SystemWidgetRow(name: name, remaining: remaining,
                                      reset: date(window?.resetsAt), readAt: date(window?.observedAt ?? account.observedAt),
                                      state: state)
            return (member.id, row)
        }
    }
}
