// SPDX-License-Identifier: MIT
/// Issue #2088: the decided caption words of a widget tile. They are the same at S, M and L; the large tile only adds
/// the thin bar under its cells.
public enum TEWidgetCaption {
    public enum State: Equatable, Sendable { case consent, stale, usedUp, ready }

    /// Nil for a ready window the decided words do not name (a model or pool window); its own label stays.
    public static func text(_ state: State, period: DockQuotaPeriod?, chinese: Bool) -> String? {
        switch state {
        case .consent: return chinese ? "待同意" : "ask"
        case .stale: return chinese ? "旧" : "old"
        case .usedUp: return chinese ? "恢复" : "back"
        case .ready:
            switch period {
            case .week: return chinese ? "周余" : "wk"
            case .fiveHour: return chinese ? "5时余" : "5h"
            case .month: return chinese ? "月余" : "mo"
            case .day: return chinese ? "日余" : "day"
            case .other, nil: return nil
            }
        }
    }
}
