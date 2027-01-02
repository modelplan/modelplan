// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-40 Appearance: the body finish, contrast, reduced motion, Deck lighting, the run lamp, haptics and the start-up self test
/// (settings table, "外观"). The old Rocket theme, transparency and hidden skin are not shown; their stored values
/// stay on disk (the old theme is carried into the finish once, see SettingsPreferences). The key sound switch is
/// hidden until a sample ships (#2608); its stored choice stays too.
@MainActor final class TEAppearanceSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let defaults: UserDefaults
    private let onDeckLightChange: () -> Void
    private var observer: UUID?
    private var language = ""
    private var appearance: SettingsPictures?
    private var allModels: SettingsSwitch?
    private var contrast: TEWindowRocker?
    private var motion: TEWindowRocker?
    private var deckLight: SettingsSwitch?
    private var lamp: TEWindowRocker?
    private var haptics: SettingsSwitch?
    private var selfTest: SettingsSwitch?

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, defaults: UserDefaults = .standard,
         onDeckLightChange: @escaping () -> Void = {}) {
        self.editor = editor
        self.finish = finish
        self.defaults = defaults
        self.onDeckLightChange = onDeckLightChange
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
            build(english: p.language == .english, p)
        }
        sync(p)
    }

    private func rocker(_ labels: [String], selected: Int, name: String, _ change: @escaping (Int) -> Void) -> TEWindowRocker {
        let rocker = TEWindowRocker(labels: labels, selected: selected, finish: finish)
        rocker.onSelection = change
        rocker.focusView.setAccessibilityLabel(name)
        return rocker
    }

    private func build(english: Bool, _ p: SettingsPreferences) {
        let t = TESettingsText(english: english)
        let locale = p.language.rawValue
        let finishes = [t("跟随系统", "Follow System"), WireCatalogue.sentence("settings.silver", locale: locale)!,
                        WireCatalogue.sentence("settings.black", locale: locale)!]
        let appearance = SettingsPictures(kind: .finish, name: t("外观", "Appearance"), labels: finishes) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.appearance([.system, .day, .night][index])) }
        }
        let contrast = rocker([t("标准", "Standard"), t("增强", "Increased")], selected: p.te.contrast ? 1 : 0, name: t("对比度", "Contrast")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.contrast(index == 1)) }
        }
        let motion = rocker([t("跟随系统", "Follow System"), t("开", "On"), t("关", "Off")], selected: Self.index(p.motion),
                            name: t("减弱动态效果", "Reduce motion")) { [weak self] index in
            self?.commit { try await $0.commit(SettingsB20Edit.motion([.system, .on, .off][index])) }
        }
        let deckLightName = t("完整面板光照（实验性）", "Deck lighting (experimental)")
        let deckLight = SettingsSwitch(name: deckLightName) { [weak self] on in
            guard let self else { return }
            self.defaults.set(on, forKey: CockpitConsoleOwner.deckLightFollowsKey)
            self.onDeckLightChange()
        }
        self.deckLight = deckLight
        let models = SettingsSwitch(name: t("显示全部模型", "Show all models")) { [weak self] on in
            self?.commit { try await $0.commit(SettingsB20Edit.showAllModels(on)) }
        }
        allModels = models
        let lamp = rocker([t("呼吸", "Breathing"), t("常亮", "Steady")], selected: (p.te.runLamp ?? .breathing) == .steady ? 1 : 0,
                          name: t("运行灯", "Run lamp")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.runLamp(index == 1 ? .steady : .breathing)) }
        }
        let haptics = SettingsSwitch(name: t("触感反馈", "Haptics")) { [weak self] on in
            self?.commit { try await $0.commit(TESurfaceEdit.haptics(on)) }
        }
        let selfTest = SettingsSwitch(name: t("启动自检", "Start-up self test")) { [weak self] on in
            self?.commit { try await $0.commit(TESurfaceEdit.selfTest(on)) }
        }
        (self.appearance, self.contrast, self.motion, self.lamp, self.haptics, self.selfTest) =
            (appearance, contrast, motion, lamp, haptics, selfTest)
        page.setGroups([
            .init(id: "body", title: t("面板", "PANEL"), rows: [
                .init(id: "teAppearance", title: t("外观", "Appearance"),
                      note: t("跟随系统：浅色用银色，深色用黑色", "Follow System: silver in light mode, black in dark mode"), controls: [appearance]),
                .init(id: "teContrast", title: t("对比度", "Contrast"),
                      note: t("增强：屏内灰字更亮，机身刻字更清楚", "Increased: brighter grey text on the screen, clearer engraving"), controls: [contrast]),
                .init(id: "motion", title: t("减弱动态效果", "Reduce motion"),
                      note: t("开：窗口淡入淡出，按键直接到位，不播自检", "On: windows fade, keys jump into place, no self test"), controls: [motion]),
                .init(id: "teDeckLight", title: deckLightName,
                      note: t("拖动完整面板时，光照随位置变化。减弱动态效果开启时，光照固定。",
                              "Lighting shifts as you drag the Deck. Reduce motion keeps it fixed."), controls: [deckLight]),
                .init(id: "showAllModels", title: t("显示全部模型", "Show all models"),
                      note: WireCatalogue.sentence("settings.showAllModelsNote", locale: locale)!, controls: [models]),
                .init(id: "teRunLamp", title: t("运行灯", "Run lamp"),
                      note: t("白灯表示这个工具在最近 10 分钟内运行过；选“常亮”只是不再呼吸，其他动效不变",
                              "White means the tool ran in the last 10 minutes. Steady stops the breathing. Other motion continues."), controls: [lamp]),
            ]),
            .init(id: "sound", title: t("触感与自检", "HAPTICS AND SELF TEST"), rows: [
                .init(id: "teHaptics", title: t("触感反馈", "Haptics"),
                      note: t("转旋钮过一档时轻震一下（触控板）", "A light tap on each knob detent (trackpad)"), controls: [haptics]),
                .init(id: "teSelfTest", title: t("启动自检", "Start-up self test"),
                      note: t("打开完整面板时，指示灯先全亮 0.3 秒，再显示读数。减弱动态效果开启时跳过自检。",
                              "All lamps light for 0.3 s when you open the Deck, then the readings appear. Reduce motion skips the test."), controls: [selfTest]),
            ]),
        ])
    }

    private func sync(_ p: SettingsPreferences) {
        appearance?.selectDetent(Self.index(p.te.appearance))
        contrast?.selectDetent(p.te.contrast ? 1 : 0)
        motion?.selectDetent(Self.index(p.motion))
        deckLight?.state = defaults.bool(forKey: CockpitConsoleOwner.deckLightFollowsKey) ? .on : .off
        allModels?.state = p.showAllModels ? .on : .off
        lamp?.selectDetent((p.te.runLamp ?? .breathing) == .steady ? 1 : 0)
        haptics?.state = p.te.haptics ? .on : .off
        selfTest?.state = p.te.selfTest ? .on : .off
    }

    private static func index(_ value: SettingsTheme) -> Int { value == .system ? 0 : (value == .day ? 1 : 2) }
    private static func index(_ value: AccessibilityPreference) -> Int { value == .system ? 0 : (value == .on ? 1 : 2) }

    /// Saves one edit, then re-reads the saved value so a refused edit puts the control back.
    private func commit(_ perform: @escaping (SettingsEditor) async throws -> Void) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            await status.save { try await perform(self.editor) }
            refresh()
        }
    }
}
