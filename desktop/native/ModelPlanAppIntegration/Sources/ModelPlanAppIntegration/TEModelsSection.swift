// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// P2-40 Models (settings table, "模型"): the one switch that lists every tracked model, not only the subscribed ones.
@MainActor final class TEModelsSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var language = ""
    private var all: TEWindowRocker?

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish) {
        self.editor = editor
        self.finish = finish
        page = TESettingsPage(finish: finish)
        super.init()
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
        }
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        if language != p.language.rawValue {
            language = p.language.rawValue
            let t = TESettingsText(english: p.language == .english)
            let rocker = TEWindowRocker(labels: [t("关", "Off"), t("开", "On")], selected: p.showAllModels ? 1 : 0, finish: finish)
            rocker.focusView.setAccessibilityLabel(t("显示全部模型", "Show all models"))
            rocker.onSelection = { [weak self] index in
                guard let self else { return }
                Task { @MainActor in
                    await self.status.save { _ = try await self.editor.commit(SettingsB20Edit.showAllModels(index == 1)) }
                    self.refresh()
                }
            }
            all = rocker
            page.setGroups([
                .init(id: "models", title: t("模型页", "MODELS PAGE"), rows: [
                    .init(id: "showAllModels", title: t("显示全部模型", "Show all models"),
                          note: t("关：只列你的订阅里能用的模型；开：列出 ModelPlan 收录的全部模型，订阅外的用灰色",
                                  "Off lists only the models your subscriptions can use; On lists every model ModelPlan tracks, greyed when outside your subscriptions"),
                          controls: [rocker]),
                ]),
            ])
        }
        all?.selectDetent(p.showAllModels ? 1 : 0)
    }
}
