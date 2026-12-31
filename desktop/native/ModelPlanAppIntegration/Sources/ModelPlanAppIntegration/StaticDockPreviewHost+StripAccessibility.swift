// SPDX-License-Identifier: MIT
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

extension StaticDockPreviewHost {
    func stripAccessibilityLabel(_ strip: DockTEStrip?) -> String {
        guard let strip else { return EngineRowsText.showQuotaWidget.value(preferences.language) }
        let chinese = preferences.language != .english
        let sentence = preferences.sliverAlert && !lifecycleSuspended ? teSurface(teTapePreview).sentence : nil
        return strip.spokenLabel(chinese: chinese, sentence: chinese ? sentence?.zh : sentence?.en)
    }
}
