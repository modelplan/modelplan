// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

enum ProviderDiagnosticCondition: Int, Sendable {
    case normal = 0, loading = 1, stale = 2, refreshUnavailable = 3, failed = 4, permission = 5
}
struct ProviderDiagnosticFact: Sendable {
    let providerID: String
    let name: String
    let condition: ProviderDiagnosticCondition
}
/// D636: a tool that has never produced a good reading on this Mac shows its read problem only in Settings.
/// "Ever read" is session memory of the rows the engine has delivered (a row that carried an account or was
/// fresh); nothing is stored, so a failure straight after launch counts as never read until a good reading
/// arrives. Forgetting data clears it.
struct ProviderReadHistory: Sendable {
    private var read = Set<String>()
    mutating func observe(_ rows: [RowsRow]) {
        for row in rows where !row.accounts.isEmpty || row.state == .fresh { read.insert(row.id) }
    }
    mutating func reset() { read.removeAll() }
    func hasRead(_ rowID: String) -> Bool { read.contains(rowID) }
}
enum ProviderDiagnosticSummary {
    /// `answers`: per tool, why the last press of Refresh or "Read again" started no read. It is newer than the condition.
    static func lines(_ facts: [ProviderDiagnosticFact], answers: [String: String] = [:], english: Bool) -> [String] {
        var best: [String: ProviderDiagnosticFact] = [:]
        var order: [String] = []
        for fact in facts where !fact.providerID.isEmpty && !fact.name.isEmpty && fact.condition.rawValue >= ProviderDiagnosticCondition.stale.rawValue {
            if best[fact.providerID] == nil { order.append(fact.providerID) }
            if best[fact.providerID].map({ $0.condition.rawValue < fact.condition.rawValue }) ?? true { best[fact.providerID] = fact }
        }
        return order.compactMap { id in
            guard let fact = best[id] else { return nil }
            let text: String
            if fact.condition != .permission, let answer = answers[id] { return fact.name + (english ? ": " : "：") + answer }
            switch fact.condition {
            case .stale: text = english ? "Reading stale · Details…" : "读数已过期 · 查看…"
            case .refreshUnavailable: text = english ? "Refresh unavailable · Details…" : "刷新暂不可用 · 查看…"
            case .failed: text = english ? "Couldn't read · Details…" : "读取失败 · 查看…"
            case .permission: text = english ? "Permission needed · Details…" : "需要读取权限 · 查看…"
            case .normal, .loading: return nil
            }
            return fact.name + (english ? ": " : "：") + text
        }
    }
}

/// D238: a supported tool installed after the first run that the user has not decided on yet and
/// that needs more than local logs (its saved login, runtime or a network call; local-log scopes
/// are allowed without a prompt, D240).
/// The engine offers it on the menu surface only: consent unset, no values, no reader run and,
/// like every unreadable tool, no Quota Gauges ring (G3-38, owner D76). Choosing the line opens
/// Settings › Subscriptions, where the tool's own switch grants its scope.
struct DetectedToolOffer: Equatable, Sendable {
    let rowID: String
    let title: String
    static func offers(_ rows: [RowsRow], english: Bool) -> [DetectedToolOffer] {
        var seen = Set<String>()
        return rows.compactMap { row in
            guard row.kind == .tool, row.consent == .unset, row.state == .needsConsent, row.accounts.isEmpty,
                  row.surfaces.contains(.menu), row.nextStep?.action == .openSettingsConsent,
                  seen.insert(row.id).inserted else { return nil }
            let name = english ? row.name.en : row.name.zh
            return .init(rowID: row.id, title: name + (english ? ": Detected · Enable…" : "：已检测到 · 启用…"))
        }
    }
}
