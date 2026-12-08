// SPDX-License-Identifier: MIT
import Foundation

/// D514: the engine table's run-out wording. ModelPlanInstruments is a standalone package with no dependencies, so it cannot
/// import ModelPlanDock's `RunOutWording`; this is the same relative and narrow forms, and `EngineRunOutWordingTests` holds
/// both to `desktop/tests/shared/run-out-wording.json` so they cannot drift.
enum RunOutWording {
    static func relative(_ duration: String, english: Bool) -> String { english ? "est. out in \(duration)" : "预计 \(duration) 后用完" }
    static func narrow(_ duration: String, english: Bool) -> String { english ? "out \(duration)" : "\(duration)用完" }
}
