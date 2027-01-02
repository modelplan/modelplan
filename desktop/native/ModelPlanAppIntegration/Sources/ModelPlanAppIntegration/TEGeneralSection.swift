// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-40 General: start at login, language, the two shortcuts, updates and the one-time hints (settings table, "通用").
/// Deleted by the table and no longer shown here: opening, countdown and menuDisplay (their keys leave the catalogue).
@MainActor final class TEGeneralSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let openSystemSettings: (SettingsSystemPane) -> Void
    private var observer: UUID?
    private var structure = ""
    private var loginRocker: SettingsSwitch?
    private var languagePopup: NSPopUpButton?
    private var updatesRocker: SettingsSwitch?
    private var channelRocker: TEWindowRocker?
    private weak var updateButton: NSButton?
    private var readouts: [ShortcutAction: TEWindowReadout] = [:]
    private var recordKeys: [ShortcutAction: NSButton] = [:]
    private(set) var recording: ShortcutAction?
    private var monitor: Any?
    private var windowObservers: [NSObjectProtocol] = []

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish,
         openSystemSettings: @escaping (SettingsSystemPane) -> Void = { _ in }) {
        self.editor = editor
        self.finish = finish
        self.openSystemSettings = openSystemSettings
        page = TESettingsPage(finish: finish)
        super.init()
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
            if let monitor { NSEvent.removeMonitor(monitor) }
            for observer in windowObservers { NotificationCenter.default.removeObserver(observer) }
        }
    }

    private var loginHowShown = false
    private var firstRunAvailable: Bool { editor.context.capabilities.firstRunPreviewAvailable && editor.canPresentFirstRun }
    /// G3-71: the "your menu bar icon may be hidden" notice, until it is dismissed.
    private var statusNotice: SettingsText? { editor.statusItemNoticeDismissed ? nil : editor.context.statusItemNotice }

    private var preferences: SettingsPreferences { editor.snapshot?.preferences ?? SettingsPreferences() }
    private var text: TESettingsText { TESettingsText(english: preferences.language == .english) }

    func refresh() {
        guard let snapshot = editor.snapshot else { return }
        let p = snapshot.preferences
        let capabilities = editor.context.capabilities
        let policy = editor.context.shortcutPolicy(preferences: p)
        let key = [p.language.rawValue, String(capabilities.login.rawValue), String(capabilities.loginNotInApplications),
                   String(capabilities.loginTranslocated), capabilities.loginFailureReason ?? "",
                   String(p.openShortcut.isUnassigned), String(p.dockShortcut.isUnassigned),
                   String(describing: policy.openRegistration), String(describing: policy.dockRegistration),
                   String(firstRunAvailable), statusNotice?.value(p.language) ?? "", String(loginHowShown)].joined(separator: "|")
        if key != structure {
            structure = key
            build(p, capabilities: capabilities, policy: policy)
        } else if let updatesRocker, let channelRocker, let updateButton {
            // A check can start or finish while the shortcut recorder is listening.
            for row in updateRows(p, automatic: updatesRocker, channel: channelRocker, button: updateButton) {
                page.update(row: row.id, enabled: row.enabled, note: row.note, noteStyle: row.noteStyle)
            }
        }
        sync(p)
    }

    private func build(_ p: SettingsPreferences, capabilities: SettingsCapabilities, policy: ShortcutPolicy) {
        cancelRecording()
        let t = text
        let loginRocker = SettingsSwitch(name: t("开机时启动", "Open at login")) { [weak self] on in self?.commit(.login(on)) }
        self.loginRocker = loginRocker
        let loginAvailable = capabilities.login != .unavailable
        var loginControls: [NSView] = [loginRocker]
        var loginNote = ""
        var loginKeys: [NSView] = []
        // Outside the Applications folder (or run from a temporary copy) System Settings has nothing to allow.
        let outsideApplications = capabilities.login == .unavailable
            && (capabilities.loginNotInApplications || capabilities.loginTranslocated)
        let failure = capabilities.login == .enabled ? nil : capabilities.loginFailureReason
        let needsSystemSettings = capabilities.login == .requiresApproval || capabilities.login == .unavailable || failure != nil
        if let failure {
            loginNote = t("无法开启开机时启动：\(failure)", "Couldn't turn on Open at login: \(failure)")
        } else if outsideApplications {
            loginNote = loginHowShown ? SettingsLoginGuidance.howTo.value(p.language)
                : t("先把 ModelPlan 放进“应用程序”文件夹", "Move ModelPlan to the Applications folder first")
        } else if capabilities.login == .unavailable {
            // #3387: nothing waits for approval here and the switch is dimmed; the words are the catalogue's own.
            loginNote = t("此副本不支持，请用系统设置里的登录项", "Not available in this copy. Use Login Items in System Settings")
        } else if needsSystemSettings {
            loginNote = t("需要在 系统设置 › 登录项 里允许", "Allow it in System Settings › Login Items")
        }
        if needsSystemSettings && !outsideApplications {
            let open = TEWindowFrame.makeKey(t("打开系统设置", "Open System Settings"), style: .grey, finish: finish)
            open.target = self
            open.action = #selector(openLoginItems)
            open.setAccessibilityLabel(t("打开系统设置", "Open System Settings"))
            loginControls.insert(open, at: 0)
            loginKeys = [open]
        }
        if outsideApplications {
            // G3-69: the former row's "Show how".
            let label = loginHowShown ? t("收起操作步骤", "Hide steps") : t("显示操作步骤", "Show how")
            let how = TEWindowFrame.makeKey(label, style: .grey, finish: finish)
            how.target = self
            how.action = #selector(toggleLoginHow)
            how.setAccessibilityLabel(label)
            loginControls.insert(how, at: 0)
            loginKeys = [how]
        }

        let popup = TEWindowFrame.makePopup([t("跟随系统", "Follow System"), "中文", "English"], selected: languageIndex(p), finish: finish)
        popup.target = self
        popup.action = #selector(languageChanged(_:))
        popup.setAccessibilityLabel(t("语言", "Language"))
        languagePopup = popup

        readouts = [:]
        recordKeys = [:]
        let openRow = shortcutRow(.openCockpit, chord: p.openShortcut, registration: policy.openRegistration,
                                  title: t("打开完整面板", "Open the Deck"),
                                  note: t("在任何应用里按下都能打开", "Opens from any app"))
        let findRow = shortcutRow(.toggleDock, chord: p.dockShortcut, registration: policy.dockRegistration,
                                  title: t("找到额度条", "Find the Quota Bar"),
                                  note: t("额度条被挡住或拖丢时，把它带回原位", "Brings it back when covered or lost"))

        let updates = SettingsSwitch(name: t("自动检查更新", "Check for updates automatically")) { [weak self] on in
            self?.commit(.automaticUpdates(on))
        }
        updatesRocker = updates
        let channel = TEWindowRocker(labels: [t("正式版", "Stable"), t("测试版", "Beta")], selected: p.updateChannel == .beta ? 1 : 0, finish: finish)
        channel.onSelection = { [weak self] index in self?.commit(.updateChannel(index == 1 ? .beta : .stable)) }
        channel.focusView.setAccessibilityLabel(t("更新渠道", "Update channel"))
        channelRocker = channel

        let hints = TEWindowFrame.makeKey(t("重新显示", "Show again"), style: .grey, finish: finish)
        hints.target = self
        hints.action = #selector(resetHints)
        hints.setAccessibilityLabel(t("重新显示一次性提示和导览", "Show the one-time hints and tour again"))

        // The former window's sidebar button, and its notice above General.
        // The row says "First run"; its key only says that it opens.
        let firstRun = TEWindowFrame.makeKey(t("打开…", "Open…"), style: .grey, finish: finish)
        firstRun.target = self
        firstRun.action = #selector(previewFirstRun)
        firstRun.setAccessibilityLabel(t("首次设置…", "First run…"))
        var notices: [TESettingsGroup] = []
        if let notice = statusNotice {
            var keys: [NSView] = []
            // Offered only where this build can record the shortcut.
            if editor.context.unavailableControls[.openShortcut] == nil {
                let set = TEWindowFrame.makeKey(t("设置快捷键…", "Set Shortcut…"), style: .grey, finish: finish)
                set.target = self
                set.action = #selector(recordOpen)
                keys.append(set)
            }
            let dismiss = TEWindowFrame.makeKey("×", style: .grey, finish: finish)
            dismiss.target = self
            dismiss.action = #selector(dismissNotice)
            dismiss.setAccessibilityLabel(t("关闭提示", "Dismiss"))
            keys.append(dismiss)
            notices = [.init(id: "notice", title: "", rows: [.init(id: "iconNotice", title: notice.value(p.language), controls: keys)])]
        }

        page.setGroups(notices + [
            .init(id: "startup", title: t("启动", "STARTUP"), rows: [
                .init(id: "login", title: t("开机时启动", "Open at login"), note: loginNote, controls: loginControls, enabled: loginAvailable,
                      alwaysEnabled: loginKeys),
                .init(id: "language", title: t("语言", "Language"),
                      note: t("跟随系统：中文系统显示中文，其他显示英文", "Follow System: English unless macOS is in Chinese"),
                      controls: [popup]),
            ]),
            .init(id: "shortcuts", title: t("快捷键", "SHORTCUTS"), rows: [openRow, findRow]),
            .init(id: "updates", title: t("更新", "UPDATES"), rows: updateRows(p, automatic: updates, channel: channel)),
            .init(id: "hints", title: t("提示与导览", "HINTS AND TOUR"), rows: [
                .init(id: "resetHints", title: t("一次性提示和导览", "One-time hints and tour"),
                      note: t("下次打开完整面板时再出现一次", "Appear once more the next time you open the Deck"), controls: [hints]),
                .init(id: "firstRun", title: t("首次设置", "First run"),
                      note: firstRunAvailable ? "" : t("此版本无法打开首次设置", "First run is unavailable in this build"),
                      controls: [firstRun], enabled: firstRunAvailable),
            ]),
        ])
    }

    private func updateRows(_ p: SettingsPreferences, automatic: SettingsSwitch, channel: TEWindowRocker,
                            button: NSButton? = nil) -> [TESettingsRow] {
        let t = text
        let available = editor.context.capabilities.updateServiceAvailable && editor.context.updateState != .unavailable
        let unavailable = t("此版本不能自动更新", "This build cannot update itself")
        return [
            .init(id: "automaticUpdates", title: t("自动检查更新", "Check for updates automatically"),
                  note: available ? WireCatalogue.sentence("general.updateNote", locale: p.language.rawValue)! : unavailable,
                  controls: [automatic], enabled: available),
            .init(id: "updateChannel", title: t("更新渠道", "Update channel"),
                  note: available ? t("测试版更早拿到新功能，也可能更早遇到问题", "Beta gets features sooner but may have problems") : unavailable,
                  controls: [channel], enabled: available),
            updateStatus(p, button: button),
        ]
    }

    /// The four update states of the prototype, plus the ones that cannot ask.
    enum UpdateRow: Equatable {
        case latest, notChecked, checking, off, available(String), skipped(String), unavailable
        case failed(available: String?, skipped: String?)
        static func make(state: SettingsUpdateState, version: String?, skipped: String? = nil, automatic: Bool, serviceAvailable: Bool) -> UpdateRow {
            guard serviceAvailable else { return .unavailable }
            switch state {
            case .available: return .available(version ?? "")
            case .checking: return version.map { .available($0) } ?? .checking
            case .failed: return .failed(available: version, skipped: skipped)
            case .skipped: return .skipped(skipped ?? "")
            case .current: return .latest
            // A version with no check yet is the offer kept from the last launch.
            case .notChecked: return version.map { .available($0) } ?? (automatic ? .notChecked : .off)
            case .unavailable: return .unavailable
            }
        }
    }

    private func updateStatus(_ p: SettingsPreferences, button existing: NSButton? = nil) -> TESettingsRow {
        let t = text
        let context = editor.context
        let update = UpdateRow.make(state: context.updateState, version: context.availableUpdateVersion,
                                    skipped: context.skippedUpdateVersion, automatic: p.automaticUpdates,
                                    serviceAvailable: context.capabilities.updateServiceAvailable)
        let checked = context.updateCheckDateText(language: p.language, automatic: p.automaticUpdates)
        var note: String
        var title = t("检查更新", "Check for Updates")
        switch update {
        case .available(let version):
            let shown = SettingsAbout.releaseVersion(version, language: p.language)
            note = shown == "unknown" ? t("新版本可安装", "An update is available")
                : WireCatalogue.sentence("about.updateAvailable", locale: p.language.rawValue, params: ["version": shown]) ?? shown
            if !p.automaticUpdates && !checked.isEmpty { note += " · " + checked }
            title = t("安装…", "Install…")
        case .skipped(let version):
            let shown = SettingsAbout.releaseVersion(version, language: p.language)
            note = WireCatalogue.sentence("about.updateSkipped", locale: p.language.rawValue, params: ["version": shown]) ?? shown
        case .checking: note = t("正在检查…", "Checking…")
        case .off: note = t("自动检查已关", "Automatic checks are off")
        case .failed(let available, _):
            note = context.failedUpdateNote(language: p.language, checked: checked)
            if available != nil { title = t("安装…", "Install…") }
        case .unavailable: note = t("此版本不能自动更新", "This build cannot update itself")
        case .latest: note = t("已是最新", "Up to date")
        case .notChecked: note = checked.isEmpty ? t("尚未检查", "Not checked") : checked
        }
        if !checked.isEmpty && (update == .latest || update == .off) {
            note += " · " + checked
        }
        let button = existing ?? TEWindowFrame.makeKey(title, style: .grey, finish: finish)
        updateButton = button
        if button.title != title {
            button.title = title
            page.invalidateRowSizes()
        }
        button.target = self
        button.action = #selector(checkForUpdates)
        button.setAccessibilityLabel(title == t("安装…", "Install…") ? t("安装新版本", "Install the new version") : title)
        return .init(id: "updateStatus", title: WireCatalogue.sentence("settings.updateStatus", locale: p.language.rawValue)!,
                     note: note, controls: [button],
                     enabled: update != .checking && update != .unavailable, noteStyle: update == .checking ? .checking : .regular)
    }

    @objc private func checkForUpdates() { try? editor.request(.checkForUpdates) }

    private func shortcutRow(_ action: ShortcutAction, chord: ShortcutChord, registration: ShortcutRegistration,
                             title: String, note: String) -> TESettingsRow {
        let t = text
        let readout = TEWindowFrame.makeReadout(Self.label(chord, english: t.english), empty: chord.isUnassigned, finish: finish)
        readouts[action] = readout
        var controls: [NSView] = [readout]
        if chord.isUnassigned {
            let record = TEWindowFrame.makeKey(t("录制", "Record"), style: .grey, finish: finish)
            record.target = self
            record.action = action == .openCockpit ? #selector(recordOpen) : #selector(recordFind)
            record.setAccessibilityLabel(t("录制\(title)的快捷键", "Record shortcut for \(title)"))
            recordKeys[action] = record
            controls.append(record)
        } else {
            let clear = TEWindowFrame.makeKey(t("清除", "Clear"), style: .grey, finish: finish)
            clear.target = self
            clear.action = action == .openCockpit ? #selector(clearOpen) : #selector(clearFind)
            clear.setAccessibilityLabel(t("清除\(title)的快捷键", "Clear shortcut for \(title)"))
            controls.append(clear)
        }
        let detail: String
        switch registration {
        case .conflict: detail = t("这个快捷键被别的应用占用了", "Another app already uses this shortcut")
        case .denied, .unavailable: detail = t("系统没有接受这个快捷键，换一个试试", "macOS did not accept this shortcut; try another one")
        case .registered, .notRequested: detail = note
        }
        return .init(id: action.rawValue, title: title, note: detail, controls: controls)
    }

    private func sync(_ p: SettingsPreferences) {
        loginRocker?.state = p.openAtLogin ? .on : .off
        languagePopup?.selectItem(at: languageIndex(p))
        updatesRocker?.state = p.automaticUpdates ? .on : .off
        channelRocker?.selectDetent(p.updateChannel == .beta ? 1 : 0)
        if recording == nil {
            readouts[.openCockpit]?.setText(Self.label(p.openShortcut, english: text.english), empty: p.openShortcut.isUnassigned)
            readouts[.toggleDock]?.setText(Self.label(p.dockShortcut, english: text.english), empty: p.dockShortcut.isUnassigned)
        }
    }

    private func languageIndex(_ p: SettingsPreferences) -> Int {
        p.followsSystemLanguage ? 0 : (p.language == .chinese ? 1 : 2)
    }

    static func label(_ chord: ShortcutChord, english: Bool) -> String {
        if chord.isUnassigned { return english ? "Not set" : "未设置" }
        let symbols: [(ShortcutChord.Modifier, String)] = [(.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘")]
        return symbols.filter { chord.modifiers.contains($0.0) }.map(\.1).joined(separator: " ") + " " + chord.key
    }

    /// Saves one edit. The page re-reads the saved snapshot afterwards, so a refused edit puts the control back.
    private func commit(_ edit: SettingsB21Edit, focusRecorder: ShortcutAction? = nil) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            await status.save { _ = try await self.editor.commit(edit) }
            refresh()
            if let focusRecorder, let record = recordKeys[focusRecorder] {
                page.window?.makeFirstResponder(record)
            }
        }
    }

    @objc private func languageChanged(_ sender: NSPopUpButton) {
        switch sender.indexOfSelectedItem {
        case 0: commit(.followSystemLanguage(resolved: SettingsLanguage.resolve(preferredLanguages: Locale.preferredLanguages)))
        case 1: commit(.language(.chinese))
        default: commit(.language(.english))
        }
    }

    @objc private func resetHints() { commit(.resetHints) }
    @objc private func previewFirstRun() { try? editor.request(.previewFirstRun) }
    @objc private func dismissNotice() { editor.dismissStatusItemNotice() }
    @objc private func openLoginItems() { openSystemSettings(.loginItems) }
    @objc private func toggleLoginHow() { loginHowShown.toggle(); refresh() }
    @objc private func recordOpen() { beginRecording(.openCockpit) }
    @objc private func recordFind() { beginRecording(.toggleDock) }
    @objc private func clearOpen() { commit(.shortcut(.openCockpit, .unassigned), focusRecorder: .openCockpit) }
    @objc private func clearFind() { commit(.shortcut(.toggleDock, .unassigned), focusRecorder: .toggleDock) }

    private func beginRecording(_ action: ShortcutAction) {
        cancelRecording()
        guard let window = page.window else { return }
        recording = action
        readouts[action]?.setText(text("输入快捷键…", "Type a shortcut…"), empty: true)
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            return self.capture(event)
        }
        // Recording belongs to this window: it ends when the window stops being key (another window or app) or closes.
        windowObservers = [NSWindow.didResignKeyNotification, NSWindow.willCloseNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.cancelRecording()
                    self.sync(self.preferences)
                }
            }
        }
    }

    /// What the key monitor does with an event: nil when the recorder takes it. The monitor sees the whole app, so
    /// typing in another window passes through.
    func capture(_ event: NSEvent) -> NSEvent? {
        guard let action = recording, event.window === page.window else { return event }
        return handle(event, for: action) ? nil : event
    }

    private func handle(_ event: NSEvent, for action: ShortcutAction) -> Bool {
        if event.keyCode == 53 { cancelRecording(); sync(preferences); return true }
        guard !event.isARepeat else { return true }
        var modifiers = Set<ShortcutChord.Modifier>()
        for (flag, value) in [(NSEvent.ModifierFlags.command, ShortcutChord.Modifier.command), (.control, .control),
                              (.option, .option), (.shift, .shift)] where event.modifierFlags.contains(flag) {
            modifiers.insert(value)
        }
        let candidate = ShortcutChord((event.charactersIgnoringModifiers ?? "").uppercased(), modifiers: modifiers)
        guard candidate.isValid else { return true } // Keep listening until a valid chord or Esc.
        cancelRecording()
        commit(.shortcut(action, candidate))
        return true
    }

    private func cancelRecording() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        for observer in windowObservers { NotificationCenter.default.removeObserver(observer) }
        windowObservers = []
        recording = nil
    }
}
