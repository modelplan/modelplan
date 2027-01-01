// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// Version, architecture, CLI and public links.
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
        let key = [p.language.rawValue, c.about.version,
                   c.about.buildNumber ?? "", c.about.cliExecutablePath ?? "", c.about.cliStatus.value(p.language), c.about.cliVersion, notice, command,
                   String(c.licenseNotices.count), c.about.architecture == .intelUntested ? "intel" : ""].joined(separator: "|")
        guard key != structure else { return }
        structure = key
        build(p, notice: notice, command: command)
    }

    private func link(_ title: String, _ label: String, _ link: SettingsPublicLink) -> TEWindowLink {
        let view = TEWindowLink(title, finish: finish)
        view.setAccessibilityLabel(label)
        view.target = self
        view.action = #selector(openLink(_:))
        view.identifier = NSUserInterfaceItemIdentifier(link.rawValue)
        return view
    }

    static func release(_ version: String, _ t: TESettingsText) -> String {
        let parts = version.components(separatedBy: "-beta.")
        guard parts.count == 2, Int(parts[1]) != nil else { return version }
        let base = parts[0].hasSuffix(".0") && parts[0].split(separator: ".").count == 3
            ? String(parts[0].dropLast(2)) : parts[0]
        return base + t(" 测试版 ", " Beta ") + parts[1]
    }

    private func build(_ p: SettingsPreferences, notice: String, command: String) {
        let t = TESettingsText(english: p.language == .english)
        let c = editor.context
        var version = t("版本 ", "Version ") + Self.release(c.about.version, t)
        if let build = c.about.buildNumber, !build.isEmpty {
            version += t("（" + build + "）", " (" + build + ")")
        }
        let locale = p.language.rawValue
        let identity = TEWindowIdentity(version: version,
            summary: WireCatalogue.sentence("about.summary", locale: locale)!, finish: finish)
        let ready = c.about.displayCLIVersion.map { $0 + t(" · 正常", " · OK") } ?? t("正常", "OK")
        let cliPath = c.about.cliExecutablePath.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? ""
        let status = c.about.cliState == .ready ? ready : c.about.cliStatus.value(p.language)
        let cli = TEWindowValueText(status, finish: finish)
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
            .init(id: "cli", title: WireCatalogue.sentence("about.commandLine", locale: locale)!, rows: [cliRow]),
            .init(id: "links", title: t("链接", "LINKS"), rows: rows),
            // Font and licence names read the same in both languages, so they sit outside the translated pair.
            .init(id: "credits", content: credits),
        ])
    }

    private static let fontNames = "DM Sans · JetBrains Mono"
    private static let fontLicence = "OFL"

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
