// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// P2-40 Quota Bar (settings table, "额度条"): show, size, position (left, right or free float), display, full-screen
/// hiding, auto-collapse with its reveal delay, and the subscription order. The percentage rows, magnification,
/// captureHiding and sliverAlert are retired; their stored values stay on disk.
@MainActor final class TEQuotaBarSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let manageSubscriptions: () -> Void
    private var observer: UUID?
    private var structure = ""
    private var show: TEWindowRocker?
    private var size: TEWindowRocker?
    private var position: TEWindowRocker?
    private var display: NSPopUpButton?
    private var displayIDs: [String?] = []
    private var fullscreen: TEWindowRocker?
    private var autoHide: TEWindowRocker?
    private var reveal: TEWindowRocker?

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, manageSubscriptions: @escaping () -> Void = {}) {
        self.editor = editor
        self.finish = finish
        self.manageSubscriptions = manageSubscriptions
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
        let displays = editor.context.displays
        let key = [p.language.rawValue, displays.map(\.id).joined(separator: ","), p.dockDisplayID ?? "",
                   String(editor.context.capabilities.dockFloatingAvailable)].joined(separator: "|")
        if key != structure {
            structure = key
            build(p, displays: displays)
        }
        sync(p)
    }

    private static func sizeIndex(_ s: SettingsSize) -> Int { s == .small ? 0 : (s == .medium ? 1 : 2) }
    private static func positionIndex(_ p: SettingsPreferences, canFloat: Bool) -> Int {
        canFloat && p.dockFloating == true ? 2 : (p.dockEdge == .left ? 0 : 1)
    }

    private func rocker(_ labels: [String], name: String, _ change: @escaping (Int) -> Void) -> TEWindowRocker {
        let rocker = TEWindowRocker(labels: labels, selected: 0, finish: finish)
        rocker.onSelection = change
        rocker.focusView.setAccessibilityLabel(name)
        return rocker
    }

    private func build(_ p: SettingsPreferences, displays: [SettingsDisplayChoice]) {
        let t = TESettingsText(english: p.language == .english)
        let offOn = [t("关", "Off"), t("开", "On")]
        let show = rocker(offOn, name: t("显示额度条", "Show the Quota Bar")) { [weak self] i in self?.commit { try await $0.commit(SettingsB21Edit.showDock(i == 1)) } }
        let size = rocker([t("小", "Small"), t("中", "Medium"), t("大", "Large")], name: t("大小", "Size")) { [weak self] i in
            self?.commit { try await $0.commit(SettingsB20Edit.size([.small, .medium, .large][i])) }
        }
        // A setting must not offer what the app cannot do yet: Free float appears only when the widget host reports it.
        let canFloat = editor.context.capabilities.dockFloatingAvailable
        let positionLabels = [t("左", "Left"), t("右", "Right")] + (canFloat ? [t("自由浮动", "Free float")] : [])
        let position = rocker(positionLabels, name: t("位置", "Position")) { [weak self] i in
            // Left and Right dock at the saved height; free float keeps the saved edge and height.
            let edit: SettingsB21Edit = i == 2 ? .dockMode(edge: nil, floating: true) : .dockMode(edge: i == 0 ? .left : .right, floating: false)
            self?.commit { try await $0.commit(edit) }
        }
        var ids: [String?] = [nil, nil]
        var names = [t("主显示器", "Main display"), t("跟随活动屏", "Follow active display")]
        for choice in displays where choice.id != "primary" { ids.append(choice.id); names.append(choice.name) }
        if let saved = p.dockDisplayID, !ids.contains(where: { $0 == saved }) {
            ids.append(saved)
            names.append(t("已断开的显示器", "Disconnected display"))
        }
        displayIDs = ids
        let popup = TEWindowFrame.makePopup(names, selected: 0, finish: finish)
        popup.target = self
        popup.action = #selector(displayChanged(_:))
        popup.setAccessibilityLabel(t("显示在", "Show on"))
        let fullscreen = rocker(offOn, name: t("全屏应用时隐藏", "Hide in full-screen apps")) { [weak self] i in
            // The stored value is the opposite: whether the bar shows over full-screen apps.
            self?.commit { try await $0.commit(SettingsB21Edit.fullscreen(i != 1)) }
        }
        let autoHide = rocker(offOn, name: t("自动收起", "Auto-collapse")) { [weak self] i in self?.commit { try await $0.commit(SettingsB21Edit.autoHide(i == 1)) } }
        let reveal = rocker([t("马上", "Instantly"), t("停一下", "After a pause")], name: t("唤出", "Reveal")) { [weak self] i in
            self?.commit { try await $0.commit(SettingsB21Edit.reveal(i == 0 ? 100 : 150)) }
        }
        (self.show, self.size, self.position, self.display, self.fullscreen, self.autoHide, self.reveal) = (show, size, position, popup, fullscreen, autoHide, reveal)
        let order = TEWindowFrame.makeKey(t("调整…", "Adjust…"), style: .grey, finish: finish)
        order.target = self
        order.action = #selector(adjustOrder)
        order.setAccessibilityLabel(t("调整订阅顺序", "Adjust the subscription order"))
        page.setGroups([
            .init(id: "display", title: t("显示", "DISPLAY"), rows: [
                .init(id: "showDock", title: t("显示额度条", "Show the Quota Bar"), controls: [show]),
                .init(id: "size", title: t("大小", "Size"), controls: [size]),
                .init(id: "dockEdge", title: t("位置", "Position"), controls: [position]),
                .init(id: "dockDisplay", title: t("显示在", "Show on"), controls: [popup]),
                .init(id: "fullscreen", title: t("全屏应用时隐藏", "Hide in full-screen apps"), controls: [fullscreen]),
            ]),
            .init(id: "collapse", title: t("自动收起", "AUTO-COLLAPSE"), rows: [
                .init(id: "autoHide", title: t("自动收起", "Auto-collapse"), controls: [autoHide]),
                .init(id: "reveal", title: t("唤出", "Reveal"),
                      note: t("停一下：指针停稳片刻才展开，路过不误开", "After a pause: the bar opens only once the pointer rests on it"),
                      controls: [reveal], indented: true),
            ]),
            .init(id: "order", title: t("顺序", "ORDER"), rows: [
                .init(id: "order", title: t("订阅顺序", "Subscription order"),
                      note: t("在订阅管理里拖动；额度条、速览、完整面板用同一个顺序",
                              "Drag in subscription management; the Quota Bar, glance and Deck share one order"), controls: [order]),
            ]),
        ])
    }

    private func sync(_ p: SettingsPreferences) {
        let t = TESettingsText(english: p.language == .english)
        // A saved floating flag counts only while the host can float; otherwise the bar is docked on its saved edge.
        let floating = p.dockFloating == true && editor.context.capabilities.dockFloatingAvailable
        show?.selectDetent(p.showDock ? 1 : 0)
        size?.selectDetent(Self.sizeIndex(p.size))
        position?.selectDetent(Self.positionIndex(p, canFloat: editor.context.capabilities.dockFloatingAvailable))
        fullscreen?.selectDetent(p.showOverFullscreen ? 0 : 1)
        autoHide?.selectDetent(p.autoHide ? 1 : 0)
        reveal?.selectDetent(p.revealMilliseconds == 100 ? 0 : 1) // 150 and the old 300 both read as "After a pause".
        let index = p.followActiveDisplay ? 1 : (p.dockDisplayID.flatMap { id in displayIDs.firstIndex { $0 == id } } ?? 0)
        display?.selectItem(at: index)
        let edgeName = p.dockEdge == .left ? t("左边", "left") : t("右边", "right")
        page.update(row: "dockEdge", enabled: true,
                    note: floating ? t("停在你放下的位置；放到屏幕边缘时会贴边。", "Stays where you leave it. Dropped at a screen edge, it docks there.")
                                   : t("贴在屏幕\(edgeName)，可以沿边上下拖", "Docked to the \(edgeName) edge of the screen; drag it up or down along the edge"))
        page.update(row: "autoHide", enabled: !floating,
                    note: floating ? t("自由浮动时不收起；位置改成左或右才能用", "A free-floating bar does not collapse; set Position to Left or Right to use it")
                                   : t("指针离开后缩成贴边的细条", "Shrinks to a thin strip on the edge when the pointer leaves"))
        page.update(row: "reveal", enabled: !floating && p.autoHide)
    }

    @objc private func displayChanged(_ sender: NSPopUpButton) {
        let index = sender.indexOfSelectedItem
        if index == 1 {
            commit { try await $0.commit(SettingsB21Edit.activeDisplay(true)) }
        } else if displayIDs.indices.contains(index) {
            let id = displayIDs[index]
            commit { try await $0.commit(SettingsB21Edit.dockDisplay(id)) }
        }
    }

    @objc private func adjustOrder() { manageSubscriptions() }

    private func commit(_ perform: @escaping (SettingsEditor) async throws -> Void) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            await status.save { try await perform(self.editor) }
            refresh()
        }
    }
}
