// SPDX-License-Identifier: MIT
import Foundation

/// D544: how the ring of a pay-as-you-go API account (DeepSeek, D543) gets its denominator.
///
/// Ported from Pulse@fd98328a9063b2be1f6e2446ebdde201915cda26 Sources/Pulse/Providers/DeepSeekBalanceBasis.swift
/// (`BalanceBasis`) and Sources/Pulse/Usage/BalanceRing.swift (`BalanceRing.window`), Apache-2.0 (qunqin24).
/// An API account reports money and nothing else: no allowance, window or reset. There are exactly three places a
/// denominator can come from: the highest balance this Mac watched since it last rose (the engine's
/// `credits.baseline`, the default, D544), a figure the user typed (my budget), or none (balance only).
/// Deviation from Pulse: the ring is drawn in ModelPlan's remaining direction (D130), so this returns the
/// remaining fraction (balance / basis) where Pulse returns the used one (1 - balance / basis).
public enum APIBalanceBasis: String, CaseIterable, Sendable {
    /// Pulse `.sinceTopUp`: the watched peak since the last top-up ("观测基准").
    case observedBaseline
    /// Pulse `.budget`: a figure the user considers a full tank ("我的预算").
    case budget
    /// Pulse `.balanceOnly`: no denominator; the ring shows the money itself ("只看余额").
    case balanceOnly

    public static let `default`: APIBalanceBasis = .observedBaseline
}

public enum APIBalanceRing {
    /// The remaining fraction (0...1) of the denominator the basis gives, or nil where it gives none. Finite and
    /// positive only: an infinite denominator makes the fraction NaN (Pulse BalanceRing.window), and a baseline of
    /// zero is an account that never had credit, not one that spent all of it (Pulse DeepSeekBaseline.usedFraction).
    public static func remainingFraction(balance: Double, basis: APIBalanceBasis, budget: Double?, baseline: Double?) -> Double? {
        guard balance.isFinite else { return nil }
        let denominator: Double?
        switch basis {
        case .balanceOnly: denominator = nil
        case .observedBaseline: denominator = baseline
        case .budget: denominator = budget
        }
        guard let denominator, denominator.isFinite, denominator > 0 else { return nil }
        return min(max(balance / denominator, 0), 1)
    }

    /// The card's basis line ("观测基准 ¥60.00 · 剩余 60%"), or nil when the basis gives no denominator.
    public static func basisLine(basis: APIBalanceBasis, denominatorText: String, remainingFraction: Double, english: Bool) -> String {
        let percent = Int((remainingFraction * 100).rounded())
        let name: String
        switch basis {
        case .observedBaseline: name = english ? "Observed baseline" : "观测基准"
        case .budget: name = english ? "My budget" : "我的预算"
        case .balanceOnly: name = ""
        }
        return name + " " + denominatorText + " · " + (english ? "\(percent)% left" : "剩余 \(percent)%")
    }

    /// The ring's sub-heading under the account name ("余额占观测基准"), in place of a window name.
    public static func ringLabel(basis: APIBalanceBasis, english: Bool) -> String {
        switch basis {
        case .observedBaseline: return english ? "Balance of observed baseline" : "余额占观测基准"
        case .budget: return english ? "Balance of my budget" : "余额占我的预算"
        case .balanceOnly: return english ? "Balance" : "余额"
        }
    }

    /// The plan line of an API account's card ("API · 按量付费").
    public static func planLine(english: Bool) -> String { english ? "API · Pay as you go" : "API · 按量付费" }
}
