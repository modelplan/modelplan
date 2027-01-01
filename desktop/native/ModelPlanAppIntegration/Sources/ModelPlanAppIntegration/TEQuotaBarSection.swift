// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-40 Quota Bar (settings table, "额度条"): show, size, position (left, right or free float), display, full-screen
/// hiding and auto-collapse with its reveal delay. The percentage rows, magnification,
/// captureHiding and sliverAlert are retired; their stored values stay on disk.
@MainActor final class TEQuotaBarSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var structure = ""
    private var show: SettingsSwitch?
    private var size: SettingsPictures?
    private var position: SettingsPictures?
    private let collapse = CollapsePreview()
    private var display: NSPopUpButton?
    private var displayIDs: [String?] = []
    private var fullscreen: SettingsSwitch?
    private var autoHide: SettingsSwitch?
    private var reveal: TEWindowRocker?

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
        let show = SettingsSwitch(name: t("显示额度条", "Show the Quota Bar")) { [weak self] on in
            self?.commit { try await $0.commit(SettingsB21Edit.showDock(on)) }
        }
        let size = SettingsPictures(kind: .size, name: t("大小", "Size"), labels: [t("小", "Small"), t("中", "Medium"), t("大", "Large")]) { [weak self] i in
            self?.commit { try await $0.commit(SettingsB20Edit.size([.small, .medium, .large][i])) }
        }
        // A setting must not offer what the app cannot do yet: Free float appears only when the widget host reports it.
        let canFloat = editor.context.capabilities.dockFloatingAvailable
        let positionLabels = [t("左", "Left"), t("右", "Right")] + (canFloat ? [t("悬浮", "Floating")] : [])
        let position = SettingsPictures(kind: .position, name: t("位置", "Position"), labels: positionLabels) { [weak self] i in
            // Left and Right dock at the saved height; free float keeps the saved edge and height.
            let edit: SettingsB21Edit = i == 2 ? .dockMode(edge: nil, floating: true) : .dockMode(edge: i == 0 ? .left : .right, floating: false)
            self?.commit { try await $0.commit(edit) }
        }
        var ids: [String?] = [nil, nil]
        var names = [t("主显示器", "Main display"), t("跟随当前屏幕", "Follow active display")]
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
        let fullscreen = SettingsSwitch(name: t("全屏应用时隐藏", "Hide in full-screen apps")) { [weak self] on in
            // The stored value is the opposite: whether the bar shows over full-screen apps.
            self?.commit { try await $0.commit(SettingsB21Edit.fullscreen(!on)) }
        }
        let autoHide = SettingsSwitch(name: t("自动收起", "Auto-collapse")) { [weak self] on in
            self?.commit { try await $0.commit(SettingsB21Edit.autoHide(on)) }
        }
        let reveal = rocker([t("马上", "Instantly"), t("停一下", "After a pause")], name: t("展开方式", "Reveal")) { [weak self] i in
            self?.commit { try await $0.commit(SettingsB21Edit.reveal(i == 0 ? 100 : 150)) }
        }
        (self.show, self.size, self.position, self.display, self.fullscreen, self.autoHide, self.reveal) = (show, size, position, popup, fullscreen, autoHide, reveal)
        collapse.setAccessibilityElement(false)
        page.setGroups([
            .init(id: "display", title: t("显示", "DISPLAY"), rows: [
                .init(id: "showDock", title: t("显示额度条", "Show the Quota Bar"), controls: [show]),
                .init(id: "size", title: t("大小", "Size"), controls: [size]),
                .init(id: "dockEdge", title: t("位置", "Position"), controls: [position]),
                .init(id: "dockDisplay", title: t("显示在", "Show on"), controls: [popup]),
                .init(id: "fullscreen", title: t("全屏应用时隐藏", "Hide in full-screen apps"), controls: [fullscreen]),
            ]),
            .init(id: "collapse", title: "", rows: [
                .init(id: "autoHide", title: t("自动收起", "Auto-collapse"), controls: [collapse, autoHide]),
                .init(id: "reveal", title: t("展开方式", "Reveal"),
                      note: t("停一下：指针停稳片刻才展开，路过不误开", "After a pause: the bar opens only once the pointer rests on it"),
                      controls: [reveal]),
            ]),
        ])
    }

    private func sync(_ p: SettingsPreferences) {
        let t = TESettingsText(english: p.language == .english)
        // A saved floating flag counts only while the host can float; otherwise the bar is docked on its saved edge.
        let floating = p.dockFloating == true && editor.context.capabilities.dockFloatingAvailable
        show?.state = p.showDock ? .on : .off
        size?.selectDetent(Self.sizeIndex(p.size))
        position?.selectDetent(Self.positionIndex(p, canFloat: editor.context.capabilities.dockFloatingAvailable))
        fullscreen?.state = p.showOverFullscreen ? .off : .on
        autoHide?.state = p.autoHide ? .on : .off
        collapse.left = p.dockEdge == .left
        reveal?.selectDetent(p.revealMilliseconds == 100 ? 0 : 1) // 150 and the old 300 both read as "After a pause".
        let index = p.followActiveDisplay ? 1 : (p.dockDisplayID.flatMap { id in displayIDs.firstIndex { $0 == id } } ?? 0)
        display?.selectItem(at: index)
        let edgeName = p.dockEdge == .left ? t("左边", "left") : t("右边", "right")
        page.update(row: "dockEdge", enabled: true,
                    note: floating ? t("停在你放下的位置；放到屏幕边缘时会贴边。", "Stays where you leave it. Dropped at a screen edge, it docks there.")
                                   : t("贴在屏幕\(edgeName)，可以沿边上下拖", "Docked to the \(edgeName) edge of the screen; drag it up or down along the edge"))
        page.update(row: "autoHide", enabled: !floating,
                    note: floating ? t("悬浮时不收起；位置改成左或右才能用", "A floating bar does not collapse; set Position to Left or Right to use it")
                                   : t("指针离开后缩成贴边的细条", "Shrinks to a thin strip on the edge when the pointer leaves"))
        let revealNote = t("停一下：指针停稳片刻才展开，路过不误开", "After a pause: the bar opens only once the pointer rests on it")
        let blocked = WireCatalogue.sentence("settings.revealRequiresCollapse", locale: p.language.rawValue)!
        page.update(row: "reveal", enabled: !floating && p.autoHide, note: !floating && !p.autoHide ? blocked : revealNote)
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


    private func commit(_ perform: @escaping (SettingsEditor) async throws -> Void) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            await status.save { try await perform(self.editor) }
            refresh()
        }
    }
}

@MainActor final class CollapsePreview: NSView {
    var left = false { didSet { needsDisplay = true } }
    override var intrinsicContentSize: NSSize { NSSize(width: 100, height: 28) }
    override func draw(_ dirtyRect: NSRect) {
        for x: CGFloat in [1, 65] {
            QuotaBarIllustration.screen(NSRect(x: x, y: 2, width: 34, height: 24))
            let width: CGFloat = x == 1 ? 9 : 1
            let bar = NSRect(x: left ? x + 1 : x + 33 - width, y: 5, width: width, height: 18)
            if x == 1 {
                QuotaBarIllustration.bar(bar)
            } else {
                NSColor.secondaryLabelColor.setFill()
                bar.fill()
            }
        }
        NSImage(systemSymbolName: "arrow.right", accessibilityDescription: nil)?.draw(in: NSRect(x: 43, y: 7, width: 14, height: 14))
    }
}
