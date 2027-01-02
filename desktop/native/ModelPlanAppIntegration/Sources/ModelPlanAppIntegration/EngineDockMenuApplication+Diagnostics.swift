// SPDX-License-Identifier: MIT
import ModelPlanSettings
import ModelPlanWire

extension EngineDockMenuApplication {
    /// The sessions without an account, counted per tool and reason, for Settings and for the diagnostics package.
    func updateHistoryDiagnostics(_ bindings: [WireCockpitUsageBinding]) {
        let counts = TEDiagnosticsSection.sessionCounts(bindings)
        diagnosticsSessionCounts.set(counts)
        var context = settings.editor.context
        guard context.unconfirmedSessions != counts else { return }
        context.unconfirmedSessions = counts
        settings.update(context: context)
    }
}
