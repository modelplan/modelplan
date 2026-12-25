// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// P2-40 Data and Privacy (settings table, "数据与隐私"): project names, the CLI-owned retention text, the app cache
/// (size measured whenever the page is shown and after a clear; clearing asks first in the host) and the privacy statement.
@MainActor final class TEPrivacySection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let measureCache: @Sendable () -> Int64?
    private var observer: UUID?
    private var structure = ""
    private var names: TEWindowRocker?
    private let sizeText: TEWindowValueText
    private var clearKey: NSButton?
    private var measurement = 0
    private var sheetObserver: NSObjectProtocol?
    /// The local usage history import, the page's last group; absent where the app has none.
    private var historyImport: TEHistoryImportGroup?

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, measureCache: @escaping @Sendable () -> Int64? = { nil },
         historyImport: HistoryImportModel? = nil) {
        self.editor = editor
        self.finish = finish
        self.measureCache = measureCache
        sizeText = TEWindowValueText("", finish: finish)
        page = TESettingsPage(finish: finish)
        super.init()
        if let model = historyImport {
            let group = TEHistoryImportGroup(model: model, finish: finish, page: page)
            group.onStructureChange = { [weak self] in
                self?.structure = ""
                self?.refresh()
            }
            self.historyImport = group
        }
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        refresh()
        measure()
        // The key in the navigation column builds the page without showing the window again.
        self.historyImport?.shown()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
            if let sheetObserver { NotificationCenter.default.removeObserver(sheetObserver) }
        }
    }

    /// Measures the cache folder off the main thread. Until the first answer (or when it cannot be read) the text is empty;
    /// later the last figure stays until the new one arrives.
    func measure() {
        measurement += 1
        let current = measurement, measure = measureCache
        Task { @MainActor [weak self] in
            let bytes = await Task.detached(priority: .utility) { measure() }.value
            guard let self, current == self.measurement else { return }
            self.sizeText.setText(bytes.map { Self.sizeLabel($0) } ?? "")
            self.page.needsLayout = true
        }
    }

    /// Digits also for nothing: "0 KB", not the formatter's words in the system's language.
    static func sizeLabel(_ bytes: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        formatter.allowedUnits = [.useKB, .useMB, .useGB]
        formatter.allowsNonnumericFormatting = false
        return formatter.string(fromByteCount: bytes)
    }

    func shown() {
        measure()
        historyImport?.shown()
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        let available = editor.context.capabilities.appCacheClearAvailable
        let key = p.language.rawValue + "|" + String(available)
        if key != structure {
            structure = key
            build(p, clearAvailable: available)
        }
        names?.selectDetent(p.showProjectNames ? 1 : 0)
        historyImport?.update()
    }

    private func build(_ p: SettingsPreferences, clearAvailable: Bool) {
        let t = TESettingsText(english: p.language == .english)
        let rocker = TEWindowRocker(labels: [t("关", "Off"), t("开", "On")], selected: p.showProjectNames ? 1 : 0, finish: finish)
        rocker.focusView.setAccessibilityLabel(t("显示项目名", "Show project names"))
        rocker.onSelection = { [weak self] index in
            guard let self else { return }
            Task { @MainActor in
                await self.status.save { _ = try await self.editor.commit(SettingsB22Edit.projectNames(index == 1)) }
                self.refresh()
            }
        }
        names = rocker
        let retention = TEWindowValueText(t("会话 35 天 · 每日汇总 371 天", "Sessions 35 days · Daily totals 371 days"), finish: finish)
        let clear = TEWindowFrame.makeKey(t("清除…", "Clear…"), style: .grey, finish: finish)
        clear.target = self
        clear.action = #selector(clearCache)
        clear.setAccessibilityLabel(t("清除应用缓存", "Clear the app cache"))
        clearKey = clear
        let link = TEWindowLink(t("打开 ↗", "Open ↗"), finish: finish)
        link.target = self
        link.action = #selector(openPrivacy)
        link.setAccessibilityLabel(t("打开隐私说明", "Open the privacy statement"))
        page.setGroups([
            .init(id: "display", title: t("显示", "DISPLAY"), rows: [
                .init(id: "projectNames", title: t("显示项目名", "Show project names"),
                      note: t("去向页和通知里写项目文件夹名；关掉后写“项目 1”“项目 2”",
                              "The Projects page and notifications use project folder names; off shows “Project 1”, “Project 2”"),
                      controls: [rocker]),
            ]),
            .init(id: "data", title: t("本机数据", "DATA ON THIS MAC"), rows: [
                .init(id: "retention", title: t("保留多久", "Retention"), note: t("由 modelplan 命令行管理", "Managed by the modelplan command"), controls: [retention]),
                .init(id: "clearAppCache", title: t("应用缓存", "App cache"),
                      note: t("读数缓存和图标；清掉后下次读取时重建。不动订阅、同意、设置和 CLI 的数据",
                              "Reading cache and icons; rebuilt on the next read. Subscriptions, consent, settings and CLI data stay untouched"),
                      controls: [sizeText, clear], enabled: clearAvailable),
            ]),
            .init(id: "statement", title: t("说明", "NOTES"), rows: [
                .init(id: "privacyStatement", title: t("隐私说明", "Privacy statement"),
                      note: t("读什么、存在哪、不做什么", "What is read, where it is kept, what is never done"), controls: [link]),
            ]),
        ] + (historyImport.map { [$0.group(language: p.language)] } ?? []))
    }

    /// The host asks for confirmation and clears on "Clear". Without a window the answer is in before the request returns;
    /// #2997: asked as a sheet on this window, the folder is read again once the sheet ends.
    @objc private func clearCache() {
        try? editor.request(.clearAppCache)
        measure()
        guard sheetObserver == nil, let window = page.window, window.attachedSheet != nil else { return }
        sheetObserver = NotificationCenter.default.addObserver(forName: NSWindow.didEndSheetNotification, object: window,
                                                               queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let ended = self.sheetObserver { NotificationCenter.default.removeObserver(ended); self.sheetObserver = nil }
                self.measure() // its task runs after the sheet's answer, so after the clear
            }
        }
    }

    @objc private func openPrivacy() { try? editor.request(.openLink(.privacy)) }
}
