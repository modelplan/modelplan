// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-42 About (the only About, D831): version, the four update states, the update channel readout, the CLI, links,
/// feedback and the diagnostics export. The update channel itself is edited in General.
@MainActor final class TEAboutSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var structure = ""
    typealias Reader = @Sendable () async -> [ProcessCLITransport.InstalledCLI]
    private let readPath: Reader
    private var installed: [ProcessCLITransport.InstalledCLI] = []
    private var probe: Task<Void, Never>?
    private var activation: NSObjectProtocol?

    static let liveReader: Reader = {
        await ProcessCLITransport.installedCLIs()
    }

    private static func releaseNumbers(_ version: String) -> [Int]? {
        // Capture the release and optional prerelease before the build metadata.
        let pattern = #/(v?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?/#
        guard let match = version.wholeMatch(of: pattern) else { return nil }
        let core = match.1
        let release = core.prefix { $0 != "-" }
        let numbers = release.dropFirst(release.hasPrefix("v") ? 1 : 0).split(separator: ".").compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        return numbers + [core.contains("-") ? 0 : 1]
    }

    static func olderOnPath(_ output: String?, bundled: String) -> Bool {
        olderVersion(output, bundled: bundled) != nil
    }

    private static func olderVersion(_ output: String?, bundled: String) -> String? {
        guard let line = output?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        let fields = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        guard fields.count == 2, fields[0] == "modelplan",
              let installed = releaseNumbers(String(fields[1])),
              let shipped = releaseNumbers(bundled), installed.lexicographicallyPrecedes(shipped) else { return nil }
        return String(fields[1])
    }

    private static func shellFolder(_ folder: String) -> String {
        // Leave the home shorthand expandable. Quote newlines literally because
        // a backslash followed by a newline would disappear in the shell.
        if folder.first == "~" { return folder }
        if folder.contains(where: \.isNewline) {
            return "'" + folder.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }
        return folder.map { character in
            if character.isLetter || character.isNumber || "-._/".contains(character) {
                return String(character)
            }
            return "\\" + String(character)
        }.joined()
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

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, readPath: @escaping Reader = liveReader) {
        self.editor = editor
        self.finish = finish
        self.readPath = readPath
        page = TESettingsPage(finish: finish)
        super.init()
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        activation = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification,
                                                            object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.shown() }
        }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
            if let activation { NotificationCenter.default.removeObserver(activation) }
            probe?.cancel()
        }
    }

    func shown() {
        probe?.cancel()
        probe = nil
        readIfReady()
    }

    private func readIfReady() {
        guard probe == nil, editor.context.about.cliState == .ready,
              editor.context.about.cliExecutablePath != nil else { return }
        probe = Task { [weak self, readPath] in
            let answer = await readPath()
            guard !Task.isCancelled else { return }
            self?.installed = answer
            self?.refresh()
        }
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        let c = editor.context
        readIfReady()
        var notice = ""
        var command = ""
        if c.about.cliState == .ready, c.about.cliExecutablePath != nil {
            for copy in installed {
                guard let version = Self.olderVersion(copy.output, bundled: c.about.cliVersion) else { continue }
                let locale = p.language.rawValue
                if let folder = copy.folder {
                    notice = WireCatalogue.sentence("about.olderFolderCLI", locale: locale,
                                                    params: ["installed": version, "bundled": c.about.cliVersion, "folder": folder])!
                    command = WireCatalogue.sentence("about.folderUpdateCommand", locale: locale,
                                                     params: ["folder": Self.shellFolder(folder)])!
                } else {
                    notice = WireCatalogue.sentence("about.olderTerminalCLI", locale: locale,
                                                    params: ["installed": version, "bundled": c.about.cliVersion])!
                    command = WireCatalogue.sentence("about.updateCommand", locale: locale)!
                }
                break
            }
        }
        let update = UpdateRow.make(state: c.updateState, version: c.availableUpdateVersion,
                                    skipped: c.skippedUpdateVersion, automatic: p.automaticUpdates,
                                    serviceAvailable: c.capabilities.updateServiceAvailable)
        let checked = c.updateCheckDateText(language: p.language, automatic: p.automaticUpdates)
        let key = [p.language.rawValue, checked, String(describing: update), p.updateChannel.rawValue, c.about.version,
                   c.about.buildNumber ?? "", c.about.cliExecutablePath ?? "", c.about.cliStatus.value(p.language), c.about.cliVersion, notice,
                   String(c.capabilities.diagnosticsExportAvailable), String(c.licenseNotices.count),
                   c.about.architecture == .intelUntested ? "intel" : "", c.diagnosticsExportFile?.path ?? ""].joined(separator: "|")
        guard key != structure else { return }
        structure = key
        build(p, update: update, checked: checked, notice: notice, command: command)
    }

    private func link(_ title: String, _ label: String, _ link: SettingsPublicLink) -> TEWindowLink {
        let view = TEWindowLink(title, finish: finish)
        view.setAccessibilityLabel(label)
        view.target = self
        view.action = #selector(openLink(_:))
        view.identifier = NSUserInterfaceItemIdentifier(link.rawValue)
        return view
    }

    private func key(_ title: String, label: String, style: TEWindowFrame.KeyStyle = .grey, enabled: Bool = true,
                     action: Selector) -> NSButton {
        let key = TEWindowFrame.makeKey(title, style: style, finish: finish)
        key.target = self
        key.action = action
        key.isEnabled = enabled
        key.setAccessibilityLabel(label)
        return key
    }

    private func build(_ p: SettingsPreferences, update: UpdateRow, checked: String, notice: String, command: String) {
        let t = TESettingsText(english: p.language == .english)
        let c = editor.context
        func release(_ version: String) -> String {
            SettingsAbout.releaseVersion(version, language: p.language)
        }
        var version = t("版本 ", "Version ") + release(c.about.version)
        if let build = c.about.buildNumber, !build.isEmpty {
            version += t("（" + build + "）", " (" + build + ")")
        }
        let identity = TEWindowIdentity(version: version,
            summary: t("一台看得见额度、能比较档位的小仪器", "A small instrument for seeing quota and comparing tiers"), finish: finish)
        var updateNote: String
        var updateKeys: [NSView]
        func versionNote(_ message: String, _ version: String) -> String {
            let shown = release(version)
            return WireCatalogue.sentence(message, locale: p.language.rawValue, params: ["version": shown]) ?? shown
        }
        func installKey() -> NSButton {
            key(t("安装…", "Install…"), label: t("安装新版本", "Install the new version"), style: .primary, action: #selector(checkForUpdates))
        }
        switch update {
        case .available(let v):
            updateNote = release(v) == "unknown" ? t("新版本可安装", "An update is available")
                : versionNote("about.updateAvailable", v)
            if !p.automaticUpdates && !checked.isEmpty { updateNote += " · " + checked }
            updateKeys = [installKey()]
        case .skipped(let v):
            updateNote = versionNote("about.updateSkipped", v)
            updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), action: #selector(checkForUpdates))]
        case .checking:
            updateNote = t("正在检查…", "Checking…")
            updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), enabled: false, action: #selector(checkForUpdates))]
        case .off:
            updateNote = t("自动检查已关", "Automatic checks are off")
            updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), action: #selector(checkForUpdates))]
        case .failed(let available, _):
            updateNote = c.failedUpdateNote(language: p.language, checked: checked)
            if available != nil {
                updateKeys = [installKey()]
            } else {
                updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), action: #selector(checkForUpdates))]
            }
        case .unavailable:
            updateNote = t("此版本不能自动更新", "This build cannot update itself")
            updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), enabled: false, action: #selector(checkForUpdates))]
        case .latest, .notChecked:
            // On restart the updater retains the time of the attempt alone.
            updateNote = update == .latest ? t("已是最新", "Up to date") : checked.isEmpty ? t("尚未检查", "Not checked") : checked
            updateKeys = [key(t("检查更新", "Check for Updates"), label: t("检查更新", "Check for Updates"), action: #selector(checkForUpdates))]
        }
        if !checked.isEmpty && (update == .latest || update == .off) {
            updateNote += " · " + checked
        }
        let channel = TEWindowValueText(p.updateChannel == .beta ? t("测试版", "Beta") : t("正式版", "Stable"), finish: finish)
        let ready = c.about.displayCLIVersion.map { $0 + t(" · 正常", " · OK") } ?? t("正常", "OK")
        let cliPath = c.about.cliExecutablePath.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? ""
        let status = c.about.cliState == .ready ? ready : c.about.cliStatus.value(p.language)
        let cli = TEWindowValueText(status, finish: finish)
        let locale = p.language.rawValue
        var cliRow = TESettingsRow(id: "cli", title: WireCatalogue.sentence("about.cliTitle", locale: locale)!,
                                   note: cliPath, controls: [cli], noteStyle: .path)
        if !notice.isEmpty, !command.isEmpty {
            cliRow.commandLine = (notice, TEWindowValueText(command, finish: finish, selectable: true))
        }
        let linkRows: [(String, String, String, SettingsPublicLink)] = [
            ("website", t("网站", "Website"), "modelplan.ai ↗", .website),
            ("methodology", t("方法说明", "Methodology"), t("额度和指数怎么算 ↗", "How quota and the index are worked out ↗"), .methodology),
            ("privacy", t("隐私政策", "Privacy policy"), "modelplan.ai/privacy ↗", .privacy),
            ("repository", t("源码", "Source"), "github.com/modelplan/modelplan ↗", .repository),
        ]
        var rows = linkRows.map { id, title, label, target in
            TESettingsRow(id: id, title: title, controls: [link(label, title, target)])
        }
        let notices = TEWindowLink(c.licenseNotices.isEmpty ? t("第三方声明", "Third-party notices")
                                   : t("第三方声明 ↗", "Third-party notices ↗"), finish: finish)
        notices.setAccessibilityLabel(t("许可与商标", "Licences and trademarks"))
        notices.target = self
        notices.action = #selector(showNotices)
        notices.isEnabled = !c.licenseNotices.isEmpty
        if !notices.isEnabled {
            notices.attributedTitle = NSAttributedString(string: notices.title, attributes: [
                .font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor.disabledControlTextColor,
            ])
        }
        rows.append(.init(id: "licenses", title: t("许可与商标", "Licences and trademarks"), controls: [notices], enabled: !c.licenseNotices.isEmpty))
        // #2997: after an export the row says where the file is and offers to show it.
        let saved = c.diagnosticsExportFile == nil ? nil
            : (try? SettingsCatalogue.rows(preferences: p, context: c, paneID: "about", structure: .te))?
                .first { $0.key == .exportDiagnosticsAbout }?.subtitle.value(p.language)
        var exportKeys: [NSView] = [key(t("导出诊断…", "Export Diagnostics…"), label: t("导出诊断", "Export diagnostics"),
                                        enabled: c.capabilities.diagnosticsExportAvailable, action: #selector(exportDiagnostics))]
        if c.diagnosticsExportFile != nil {
            exportKeys.insert(key(t("在访达中显示", "Show in Finder"), label: t("在访达中显示", "Show in Finder"),
                                  action: #selector(showExport)), at: 0)
        }
        let chip = c.about.architecture == .intelUntested ? SettingsAbout.intelNote.value(p.language) : t("苹果芯片", "Apple silicon")
        // This footer carries the credits, which need primary ink on both finishes.
        let credits = TEWindowFooter(
            Self.fontNames + t("（\(Self.fontLicence)）· 厂商标志归各自所有",
                               " (\(Self.fontLicence)) · Vendor marks belong to their owners"), finish: finish)
        (credits.subviews.first as? NSTextField)?.textColor = .labelColor
        page.setGroups([
            .init(id: "identity", content: identity),
            .init(id: "machine", title: "", rows: [
                .init(id: "architecture", title: t("架构", "Architecture"), controls: [TEWindowValueText(chip, finish: finish)]),
            ]),
            .init(id: "update", title: t("更新", "UPDATES"), rows: [
                .init(id: "update", title: t("更新", "Updates"), note: updateNote, controls: updateKeys,
                      enabled: update != .checking && update != .unavailable,
                      noteStyle: update == .checking ? .checking : .regular),
                .init(id: "channel", title: t("渠道", "Channel"), note: t("在 通用 › 更新渠道 里改", "Change it in General › Update channel"), controls: [channel]),
            ]),
            .init(id: "cli", title: WireCatalogue.sentence("about.commandLine", locale: locale)!, rows: [cliRow]),
            .init(id: "links", title: t("链接", "LINKS"), rows: rows, compact: true),
            .init(id: "feedback", title: t("反馈", "FEEDBACK"), rows: [
                .init(id: "feedback", title: t("发送反馈", "Send feedback"),
                      note: t("先给你看要填进公开表单的内容，你确认后才打开浏览器",
                              "Shows what goes into the public form first; the browser opens only after you confirm"),
                      controls: [key(t("发送反馈…", "Send Feedback…"), label: t("发送反馈", "Send feedback"), action: #selector(sendFeedback))]),
                .init(id: "export", title: t("导出诊断", "Export diagnostics"),
                      note: saved ?? t("存成文件，只在本机；不含密钥、令牌、账户名、项目名",
                                       "Saved as a file on this Mac only; no keys, tokens, account names or project names"),
                      controls: exportKeys,
                      enabled: c.capabilities.diagnosticsExportAvailable),
            ]),
            // Font and licence names read the same in both languages, so they sit outside the translated pair.
            .init(id: "credits", content: credits),
        ])
    }

    private static let fontNames = "DM Sans · JetBrains Mono"
    private static let fontLicence = "OFL"

    @objc private func checkForUpdates() { try? editor.request(.checkForUpdates) }
    @objc private func sendFeedback() { try? editor.request(.openLink(.feedback)) }
    @objc private func exportDiagnostics() { try? editor.request(.exportDiagnostics) }
    @objc private func showExport() { try? editor.request(.showExportedDiagnostics) }
    @objc private func openLink(_ sender: NSControl) {
        guard let raw = sender.identifier?.rawValue, let link = SettingsPublicLink(rawValue: raw) else { return }
        try? editor.request(.openLink(link))
    }

    @objc private func showNotices() {
        guard let window = page.window, window.attachedSheet == nil else { return }
        let language = editor.snapshot?.preferences.language ?? .chinese
        let alert = NSAlert()
        alert.messageText = SettingsText("Third-party notices", "第三方声明").value(language)
        let body = editor.context.licenseNotices.map { "\($0.component) — \($0.license)\n\($0.text)" }.joined(separator: "\n\n")
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
        let view = NSTextView(frame: scroll.bounds)
        view.textStorage?.setAttributedString(TEWindowFrame.noticeText(body))
        view.isEditable = false
        scroll.documentView = view
        scroll.hasVerticalScroller = true
        alert.accessoryView = scroll
        alert.addButton(withTitle: SettingsText("OK", "好").value(language))
        alert.beginSheetModal(for: window)
    }
}
