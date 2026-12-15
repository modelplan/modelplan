// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// P2-40 Appearance: the body finish, contrast, reduced motion, the run lamp, key sound, haptics and the start-up self
/// test (settings table, "外观"). The old Rocket theme, transparency and hidden skin are not shown; their stored
/// values stay on disk (the old theme is carried into the finish once, see SettingsPreferences).
@MainActor final class TEAppearanceSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var language = ""
    private var appearance: TEWindowRocker?
    private var contrast: TEWindowRocker?
    private var motion: TEWindowRocker?
    private var lamp: TEWindowRocker?
    private var sounds: TEWindowRocker?
    private var haptics: TEWindowRocker?
    private var selfTest: TEWindowRocker?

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
            build(english: p.language == .english, p)
        }
        sync(p)
    }

    private func rocker(_ labels: [String], selected: Int, name: String, _ change: @escaping (Int) -> Void) -> TEWindowRocker {
        let rocker = TEWindowRocker(labels: labels, selected: selected, finish: finish, font: StaticDockPreviewHost.teWidgetFont)
        rocker.onSelection = change
        rocker.focusView.setAccessibilityLabel(name)
        return rocker
    }

    private func build(english: Bool, _ p: SettingsPreferences) {
        let t = TESettingsText(english: english)
        let offOn = [t("关", "Off"), t("开", "On")]
        let appearance = rocker([t("跟随系统", "Follow System"), t("银 · 日", "Silver · Day"), t("黑 · 夜", "Black · Night")],
                                selected: Self.index(p.te.appearance), name: t("外观", "Appearance")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.appearance([.system, .day, .night][index])) }
        }
        let contrast = rocker([t("标准", "Standard"), t("增强", "Increased")], selected: p.te.contrast ? 1 : 0, name: t("对比度", "Contrast")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.contrast(index == 1)) }
        }
        let motion = rocker([t("跟随系统", "Follow System"), t("开", "On"), t("关", "Off")], selected: Self.index(p.motion),
                            name: t("减少动态", "Reduce motion")) { [weak self] index in
            self?.commit { try await $0.commit(SettingsB20Edit.motion([.system, .on, .off][index])) }
        }
        let lamp = rocker([t("呼吸", "Breathing"), t("常亮", "Steady")], selected: (p.te.runLamp ?? .breathing) == .steady ? 1 : 0,
                          name: t("运行灯", "Run lamp")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.runLamp(index == 1 ? .steady : .breathing)) }
        }
        let sounds = rocker(offOn, selected: p.te.keySounds ? 1 : 0, name: t("按键声音", "Key sound")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.keySounds(index == 1)) }
        }
        let haptics = rocker(offOn, selected: p.te.haptics ? 1 : 0, name: t("触感", "Haptics")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.haptics(index == 1)) }
        }
        let selfTest = rocker(offOn, selected: p.te.selfTest ? 1 : 0, name: t("启动自检", "Start-up self test")) { [weak self] index in
            self?.commit { try await $0.commit(TESurfaceEdit.selfTest(index == 1)) }
        }
        (self.appearance, self.contrast, self.motion, self.lamp, self.sounds, self.haptics, self.selfTest) =
            (appearance, contrast, motion, lamp, sounds, haptics, selfTest)
        page.setGroups([
            .init(id: "body", title: t("机身", "BODY"), rows: [
                .init(id: "teAppearance", title: t("外观", "Appearance"),
                      note: t("跟随系统：浅色用银色，深色用黑色", "Follow System: silver in light mode, black in dark mode"), controls: [appearance]),
                .init(id: "teContrast", title: t("对比度", "Contrast"),
                      note: t("增强：屏内灰字更亮，刻字更深", "Increased: brighter grey text on the screen, darker engraving"), controls: [contrast]),
                .init(id: "motion", title: t("减少动态", "Reduce motion"),
                      note: t("开：窗口淡入淡出，按键直接到位，不播自检", "On: windows fade, keys jump into place, no self test"), controls: [motion]),
            ]),
            .init(id: "lamp", title: t("运行灯", "RUN LAMP"), rows: [
                .init(id: "teRunLamp", title: t("运行灯", "Run lamp"),
                      note: t("白灯 = 10 分钟内有运行信号；常亮只停掉呼吸，别的动效照旧",
                              "White lamp = a run signal in the last 10 minutes; Steady only stops the breathing"), controls: [lamp]),
            ]),
            .init(id: "sound", title: t("声音与触感", "SOUND AND HAPTICS"), rows: [
                .init(id: "teKeySounds", title: t("按键声音", "Key sound"),
                      note: t("只在完整面板上按键时响", "Only when keys on the full panel are pressed"), controls: [sounds]),
                .init(id: "teHaptics", title: t("触感", "Haptics"),
                      note: t("转旋钮过一档时轻震一下（触控板）", "A light tap on each knob detent (trackpad)"), controls: [haptics]),
                .init(id: "teSelfTest", title: t("启动自检", "Start-up self test"),
                      note: t("你打开完整面板时全亮 0.3 秒，再落到读数", "All lamps for 0.3 s when you open the full panel, then the readings"), controls: [selfTest]),
            ]),
        ])
    }

    private func sync(_ p: SettingsPreferences) {
        appearance?.selectDetent(Self.index(p.te.appearance))
        contrast?.selectDetent(p.te.contrast ? 1 : 0)
        motion?.selectDetent(Self.index(p.motion))
        lamp?.selectDetent((p.te.runLamp ?? .breathing) == .steady ? 1 : 0)
        sounds?.selectDetent(p.te.keySounds ? 1 : 0)
        haptics?.selectDetent(p.te.haptics ? 1 : 0)
        selfTest?.selectDetent(p.te.selfTest ? 1 : 0)
    }

    private static func index(_ value: SettingsTheme) -> Int { value == .system ? 0 : (value == .day ? 1 : 2) }
    private static func index(_ value: AccessibilityPreference) -> Int { value == .system ? 0 : (value == .on ? 1 : 2) }

    /// Saves one edit, then re-reads the saved value so a refused edit puts the control back.
    private func commit(_ perform: @escaping (SettingsEditor) async throws -> Void) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            try? await perform(editor)
            refresh()
        }
    }
}
