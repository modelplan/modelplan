// SPDX-License-Identifier: MIT

/// The engine's return time of one widget tile (`surfaces/query`, #2850): already rounded up, so it is never earlier
/// than true (140 hours is 5.9 天 / 5.9 d). The widget writes it as it came and formats nothing. A used-up tile gives
/// value and unit (an unknown return is "—" with an empty unit); a tile in paid use gives the whole time as its value.
public struct TEWidgetReturnTime: Equatable, Sendable {
    public let valueZH: String, unitZH: String, valueEN: String, unitEN: String
    /// Paid use goes on: the time is the included quota's, written under the number and never in its place.
    public let overage: Bool

    public init(valueZH: String, unitZH: String, valueEN: String, unitEN: String, overage: Bool = false) {
        self.valueZH = valueZH; self.unitZH = unitZH; self.valueEN = valueEN; self.unitEN = unitEN
        self.overage = overage
    }

    public func value(chinese: Bool) -> String { chinese ? valueZH : valueEN }
    public func unit(chinese: Bool) -> String { chinese ? unitZH : unitEN }

    /// "5.9天后" / "in 5.9d": the time a sentence or the line under a tile in paid use is built from; nil when the
    /// return is unknown.
    public func spoken(chinese: Bool) -> String? {
        let value = value(chinese: chinese)
        guard value != "—" else { return nil }
        let time = value + unit(chinese: chinese)
        return chinese ? "\(time)后" : "in \(time)"
    }

    /// The line under a tile in paid use, in the state table's words: "5.9天后恢复" / "in 5.9d".
    public func paidUseLine(chinese: Bool) -> String? {
        let value = value(chinese: chinese)
        guard value != "—" else { return nil }
        let time = value + unit(chinese: chinese)
        return chinese ? "\(time)后恢复" : "in \(time)"
    }
}
