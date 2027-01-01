// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// Version, architecture, CLI and public links.
@MainActor final class TEAboutSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var structure = ""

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
        let c = editor.context
        let key = [p.language.rawValue, c.about.version,
                   c.about.buildNumber ?? "", c.about.cliExecutablePath ?? "", c.about.cliStatus.value(p.language),
                   String(c.licenseNotices.count), c.about.architecture == .intelUntested ? "intel" : ""].joined(separator: "|")
        guard key != structure else { return }
        structure = key
        build(p)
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

    private func build(_ p: SettingsPreferences) {
        let t = TESettingsText(english: p.language == .english)
        let c = editor.context
        var version = t("版本 ", "Version ") + Self.release(c.about.version, t)
        if let build = c.about.buildNumber, !build.isEmpty {
            version += t("（" + build + "）", " (" + build + ")")
        }
        let identity = TEWindowIdentity(version: version,
            summary: t("不被额度卡住，也不让额度白白过期。", "Don't run out mid-task. Don't let quota go to waste."), finish: finish)
        let ready = c.about.displayCLIVersion.map { $0 + t(" · 正常", " · OK") } ?? t("正常", "OK")
        let cliPath = c.about.cliExecutablePath.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? ""
        let cli = TEWindowValueText(c.about.cliState == .ready ? ready : c.about.cliStatus.value(p.language), finish: finish)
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
                .init(id: "cli", title: "modelplan CLI", note: cliPath, controls: [cli], noteStyle: .path),
            ]),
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
