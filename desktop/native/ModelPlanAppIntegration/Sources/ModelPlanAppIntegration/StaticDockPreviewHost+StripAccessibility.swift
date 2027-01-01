// SPDX-License-Identifier: MIT
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

extension StaticDockPreviewHost {
    func stripAccessibilityLabel(_ strip: DockTEStrip?) -> String {
        guard let strip else { return EngineRowsText.showQuotaWidget.value(preferences.language) }
        let chinese = preferences.language != .english
        let surface = preferences.sliverAlert && !lifecycleSuspended ? teSurface(teTapePreview) : nil
        // The strip's count leaves out what is hidden now (EngineDockMenuApplication.teUnreadAlerts). An answer asked
        // before a subscription was hidden can still count it, so its sentence is spoken only while the counts agree.
        let sentence = surface.flatMap { ($0.unread ?? 0) == strip.unread ? $0.sentence : nil }
        return strip.spokenLabel(chinese: chinese, sentence: chinese ? sentence?.zh : sentence?.en)
    }
}
