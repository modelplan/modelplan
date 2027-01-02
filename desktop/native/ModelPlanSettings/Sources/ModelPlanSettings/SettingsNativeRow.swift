// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire

/// What a login item macOS cannot find tells its owner to do, in both Settings windows.
public enum SettingsLoginGuidance {
    public static let howTo = SettingsText("Drag ModelPlan into the Applications folder, then reopen it from there.",
                                           "把 ModelPlan 拖到“应用程序”文件夹，然后从那里重新打开。")
}

public extension SettingsPageContext {
    /// The attempt and the version remembered from an earlier check are independent.
    func failedUpdateNote(language: SettingsLanguage, checked: String) -> String {
        let locale = language.rawValue
        var parts = [WireCatalogue.sentence("about.updateFailed", locale: locale)!]
        if !checked.isEmpty { parts.append(checked) }
        if let version = availableUpdateVersion ?? skippedUpdateVersion {
            let shown = SettingsAbout.releaseVersion(version, language: language)
            let known = availableUpdateVersion == nil ? WireCatalogue.sentence("about.updateSkipped", locale: locale, params: ["version": shown])
                : WireCatalogue.sentence("about.updateAvailable", locale: locale, params: ["version": shown])
            parts.append(known ?? shown)
        }
        return parts.joined(separator: " · ")
    }

    /// Both update views use the updater's date and the same local calendar. Sparkle stamps that date when a check
    /// starts and again when it ends, whether or not it failed, so after a failed check it is the time of an attempt.
    func updateCheckDateText(language: SettingsLanguage, automatic: Bool) -> String {
        guard let date = lastUpdateCheckDate else { return "" }
        let calendar = Calendar.current
        let today = calendar.isDateInToday(date)
        let english = language == .english
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: english ? "en_US_POSIX" : "zh_CN")
        formatter.calendar = calendar
        if today {
            formatter.dateFormat = "HH:mm"
        } else {
            let sameYear = calendar.isDate(date, equalTo: Date(), toGranularity: .year)
            formatter.dateFormat = english ? (sameYear ? "MMM d" : "MMM d, yyyy") : (sameYear ? "M月d日" : "yyyy年M月d日")
        }
        let value = formatter.string(from: date)
        // On restart the updater retains the date alone. The result of that attempt is unknown.
        if updateState == .notChecked {
            if english { return today ? "Update check tried today at \(value)" : "Update check last tried \(value)" }
            return today ? "今天 \(value) 试过检查更新" : "上次尝试检查更新 \(value)"
        }
        if updateState == .failed {
            if english { return today ? "Tried today at \(value)" : "Last tried \(value)" }
            return today ? "今天 \(value) 试过" : "上次尝试 \(value)"
        }
        if english { return today ? "Checked today at \(value)" : "Last checked \(value)" }
        if today { return "今天 \(value) 检查过" }
        return automatic ? "\(value) 检查过" : "上次检查 \(value)"
    }
}

@MainActor final class SettingsNativeRow: NSStackView {
    let key: SettingKey
    let titleLabel = NSTextField(labelWithString: "")
    let subtitle = NSTextField(wrappingLabelWithString: "")
    let controls = NSStackView()
    let illustration = NSView()
    /// D371: the indented per-subscription lines of a per-subscription row (the percentage window): the subscription's
    /// name on the left and its dropdown on the same right-hand column as every other control.
    let subList = NSStackView()
    /// The title block and the control column side by side; the picture and `subList` sit under it.
    private let top = NSStackView()
    var diagram: SettingsDiagramView?
    var choices: [String: SettingsChoiceControl] = [:]
    var aliases: [String: SettingsAliasControl] = [:]
    var shortcut: SettingsShortcutControl?
    var order: SettingsOrderControl?
    var resetHints: SettingsActionControl?
    var surfaceAction: SettingsActionControl?
    /// #2997: "Show in Finder" under the About export button.
    var revealAction: SettingsActionControl?
    private var licenseView: SettingsLicenseView?
    private var aliasLines: [String: NSStackView] = [:]
    private var aliasLabels: [String: NSTextField] = [:]
    private var subscriptionLabels: [String: NSTextField] = [:]
    private var controlIDs: [String] = []
    private var tracking: NSTrackingArea?
    private let readout = NSTextField(wrappingLabelWithString: "")
    /// G3-69: "Show how" for a login item the system cannot find (app outside Applications).
    let loginHowButton = NSButton(), loginHowLabel = NSTextField(wrappingLabelWithString: "")

    init(key: SettingKey) {
        self.key = key
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; distribution = .fill; spacing = 8
        top.orientation = .horizontal; top.alignment = .centerY; top.distribution = .fill; top.spacing = 16
        subList.orientation = .vertical; subList.alignment = .leading; subList.spacing = 6; subList.isHidden = true
        edgeInsets = .init(top: 14, left: 8, bottom: 14, right: 8)
        titleLabel.font = .systemFont(ofSize: 14, weight: .semibold)
        titleLabel.lineBreakMode = .byTruncatingTail
        subtitle.font = .systemFont(ofSize: 12); subtitle.textColor = .secondaryLabelColor
        subtitle.lineBreakMode = .byWordWrapping
        subtitle.maximumNumberOfLines = 0
        subtitle.preferredMaxLayoutWidth = 160
        subtitle.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        subtitle.setContentCompressionResistancePriority(.required, for: .vertical)
        loginHowButton.bezelStyle = .rounded; loginHowButton.target = self; loginHowButton.action = #selector(toggleLoginHow)
        loginHowButton.setAccessibilityIdentifier("settings.login.how")
        loginHowLabel.font = .systemFont(ofSize: 12); loginHowLabel.textColor = .secondaryLabelColor
        loginHowLabel.setAccessibilityIdentifier("settings.login.howText")
        loginHowButton.isHidden = true; loginHowLabel.isHidden = true
        let copy = NSStackView(views: [titleLabel, subtitle, loginHowButton, loginHowLabel])
        copy.orientation = .vertical; copy.alignment = .leading; copy.spacing = 5
        copy.setContentHuggingPriority(.defaultLow, for: .horizontal)
        controls.orientation = .vertical; controls.alignment = .trailing; controls.distribution = .fill; controls.spacing = 7
        readout.font = .systemFont(ofSize: 12); readout.textColor = .secondaryLabelColor
        readout.preferredMaxLayoutWidth = 230
        top.addArrangedSubview(copy); top.addArrangedSubview(controls)
        // D371: the little picture sits under the explanation, left aligned, outside the control column.
        addArrangedSubview(top); addArrangedSubview(illustration); addArrangedSubview(subList)
        let separator = NSBox()
        separator.boxType = .separator
        separator.translatesAutoresizingMaskIntoConstraints = false
        addSubview(separator)
        NSLayoutConstraint.activate([
            separator.leadingAnchor.constraint(equalTo: leadingAnchor),
            separator.trailingAnchor.constraint(equalTo: trailingAnchor),
            separator.bottomAnchor.constraint(equalTo: bottomAnchor),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 74),
            copy.widthAnchor.constraint(greaterThanOrEqualToConstant: 160),
            subtitle.widthAnchor.constraint(equalTo: copy.widthAnchor),
            illustration.widthAnchor.constraint(equalToConstant: 96), illustration.heightAnchor.constraint(equalToConstant: 40),
            top.widthAnchor.constraint(equalTo: widthAnchor, constant: -16),
            subList.widthAnchor.constraint(equalTo: widthAnchor, constant: -16),
            controls.widthAnchor.constraint(equalToConstant: Self.controlColumnWidth(key)),
            readout.widthAnchor.constraint(lessThanOrEqualToConstant: 230),
        ])
        setAccessibilityElement(false)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    /// G3-26: rows listing every subscription give names room next to their controls. Since D87 (G3-68) the
    /// order list sits in Settings > Subscriptions beside visibility and aliases, so it shares their column.
    static func controlColumnWidth(_ key: SettingKey) -> CGFloat { [.visible, .alias, .order].contains(key) ? 380 : 230 }
    /// D371 (B5): every dropdown on the Quota Gauges page is this wide, in the 230 pt control column.
    static let dropdownWidth: CGFloat = 150

    override func layout() {
        super.layout()
        let width = subtitle.bounds.width
        if width > 0, abs(subtitle.preferredMaxLayoutWidth - width) > 0.5 {
            subtitle.preferredMaxLayoutWidth = width
            subtitle.invalidateIntrinsicContentSize()
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let next = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(next); tracking = next
    }
    override func mouseEntered(with event: NSEvent) { diagram?.play() }

    func retireControls() {
        diagram?.stop()
        for popup in choices.values { popup.retire() }
        for field in aliases.values { field.retire() }
        shortcut?.retire(); order?.retire(); resetHints?.retire(); surfaceAction?.retire(); revealAction?.retire()
        for view in controls.arrangedSubviews { controls.removeArrangedSubview(view); view.removeFromSuperview() }
        for view in subList.arrangedSubviews { subList.removeArrangedSubview(view); view.removeFromSuperview() }
        subList.isHidden = true
        choices = [:]; subscriptionLabels = [:]; controlIDs = []
        aliases = [:]; aliasLines = [:]; aliasLabels = [:]; shortcut = nil; order = nil; resetHints = nil
        surfaceAction = nil; revealAction = nil; licenseView = nil
    }

    func owns(_ view: NSView) -> Bool {
        choices.values.contains { $0 === view } || aliases.values.contains { $0 === view }
            || shortcut === view || order === view || resetHints === view || surfaceAction === view || revealAction === view
    }

    func apply(_ row: SettingsRow, language: SettingsLanguage, saving: Bool, input: SettingsDiagramInput?,
               reduced: Bool, onChoice: Selector, target: AnyObject,
               snapshot: SettingsSnapshot, context: SettingsPageContext, holdAvailable: Bool,
               hasHost: Bool, onEdit: @escaping (NSView & SettingsOwnedControl, SettingsB21Edit) -> Void,
               onSurfaceAction: @escaping (NSView & SettingsOwnedControl, SettingsSurfaceAction) -> Void,
               onDraftCleared: @escaping (SettingsAliasControl) -> Void) {
        let p = snapshot.preferences
        titleLabel.stringValue = row.title.value(language)
        subtitle.stringValue = row.subtitle.value(language)
        if let input {
            if diagram == nil {
                let view = SettingsDiagramView(input: input); diagram = view
                view.frame = illustration.bounds; view.autoresizingMask = [.width, .height]; illustration.addSubview(view)
            }
            diagram?.language = language
            diagram?.apply(input, reduceMotion: reduced, animate: true)
        }
        // G3-26: a row without a diagram gives its blank 96-point slot to the title and subtitle.
        illustration.isHidden = diagram == nil
        let enabled = (TESurfaceEdit.keys.contains(key) || SettingsB20Edit.keys.contains(key) || SettingsB21Edit.keys.contains(key) || SettingsB22Edit.keys.contains(key)) && row.availability == .available
        if key == .alias, case .subscriptions(let subs) = row.value {
            configureAliases(subs, context: context, enabled: enabled && !saving, language: language, onEdit: onEdit, onDraftCleared: onDraftCleared); return
        }
        if key == .order {
            configureOrder(p, context: context, enabled: enabled && !saving, language: language, onEdit: onEdit); return
        }
        if key == .openShortcut || key == .dockShortcut {
            configureShortcut(p, context: context, enabled: enabled && !saving, language: language, onEdit: onEdit); return
        }
        if key == .resetHints {
            if resetHints == nil {
                retireControls(); let button = SettingsActionControl(key: .resetHints)
                button.onInvoke = { onEdit($0, .resetHints) }; resetHints = button; controls.addArrangedSubview(button)
            }
            resetHints?.title = row.title.value(language); resetHints?.isEnabled = enabled && !saving; return
        }
        if key == .licenses, case .notices(let notices) = row.value {
            if licenseView == nil { retireControls(); let view = SettingsLicenseView(frame: .zero); licenseView = view; controls.addArrangedSubview(view) }
            licenseView?.apply(notices, language: language); return
        }
        let action: SettingsSurfaceAction?
        switch key {
        case .diagnostics: action = .copyDiagnostics
        case .clearAppCache: action = .request(.clearAppCache)
        case .feedback: action = .request(.openLink(.feedback))
        case .websiteLink: action = .request(.openLink(.website))
        case .methodologyLink: action = .request(.openLink(.methodology))
        case .privacyLink: action = .request(.openLink(.privacy))
        case .repositoryLink: action = .request(.openLink(.repository))
        case .updateStatus: action = .request(.checkForUpdates)
        // #2997: the Diagnostics row is a pointer to About until a file is saved, then "Show in Finder".
        case .exportDiagnostics where row.availability == .readOnly:
            action = context.diagnosticsExportFile == nil ? nil : .request(.showExportedDiagnostics)
        case .exportDiagnostics, .exportDiagnosticsAbout: action = .request(.exportDiagnostics)
        case .consentHelp, .diskAccessHelp, .keychainHelp: action = hasHost ? .request(.openLink(.consentHelp)) : nil
        case .loginSystemSettings: action = .request(.openSystemSettings(.loginItems))
        case .notificationSystemSettings: action = .request(.openSystemSettings(.notifications))
        default: action = nil
        }
        if let action {
            if surfaceAction == nil {
                retireControls(); let button = SettingsActionControl(key: key); surfaceAction = button
                button.onInvoke = { onSurfaceAction($0, action) }; controls.addArrangedSubview(button)
            }
            let reveals = key == .exportDiagnostics && row.availability == .readOnly && context.diagnosticsExportFile != nil
            let showInFinder = SettingsWords.text("Show in Finder", "在访达中显示", language)
            surfaceAction?.title = key == .diagnostics ? SettingsWords.text("Copy diagnostics", "复制诊断信息", language)
                : key == .updateStatus ? SettingsWords.text("Check for updates", "检查更新", language)
                : reveals ? showInFinder : row.title.value(language)
            surfaceAction?.isEnabled = !saving && (key == .diagnostics || (hasHost && (reveals || row.availability == .available)))
                && (key != .clearAppCache || context.capabilities.appCacheClearAvailable)
                && (key != .updateStatus || (context.capabilities.updateServiceAvailable && context.updateState != .checking))
                && (![.exportDiagnostics, .exportDiagnosticsAbout].contains(key) || reveals || context.capabilities.diagnosticsExportAvailable)
            if (key == .exportDiagnosticsAbout || (key == .exportDiagnostics && row.availability != .readOnly)) && context.diagnosticsExportFile != nil {
                if revealAction == nil {
                    let button = SettingsActionControl(key: key); revealAction = button
                    button.setAccessibilityIdentifier("settings.diagnostics.showInFinder")
                    button.onInvoke = { onSurfaceAction($0, .request(.showExportedDiagnostics)) }
                    controls.addArrangedSubview(button)
                }
                revealAction?.title = showInFinder
                revealAction?.isEnabled = !saving && hasHost
            }
            if key == .updateStatus {
                let words: (String, String)
                switch context.updateState {
                case .checking: words = ("Checking for updates…", "正在检查更新…")
                case .unavailable: words = ("Cannot check for updates", "暂时无法检查更新")
                case .notChecked: words = ("Not checked", "尚未检查")
                case .current: words = ("Up to date", "已是最新版本")
                case .available:
                    let version = context.about.safeVersion(context.availableUpdateVersion ?? "")
                    words = ("Available: " + version, "可用版本：" + version)
                case .skipped:
                    let version = SettingsAbout.releaseVersion(context.skippedUpdateVersion ?? "", language: language)
                    let skipped = WireCatalogue.sentence("about.updateSkipped", locale: language.rawValue, params: ["version": version]) ?? version
                    words = (skipped, skipped)
                case .failed:
                    let checked = context.updateCheckDateText(language: language, automatic: p.automaticUpdates)
                    let failure = context.failedUpdateNote(language: language, checked: checked)
                    words = (failure, failure)
                }
                if !context.capabilities.updateServiceAvailable {
                    subtitle.stringValue = SettingsWords.text("Cannot check for updates", "暂时无法检查更新", language)
                } else if !p.automaticUpdates && context.availableUpdateVersion == nil && context.updateState == .notChecked {
                    subtitle.stringValue = SettingsWords.text("Automatic checks off", "自动检查已关闭", language)
                } else {
                    subtitle.stringValue = SettingsWords.text(words.0, words.1, language)
                    if !p.automaticUpdates && [.current, .available].contains(context.updateState) {
                        let checked = context.updateCheckDateText(language: language, automatic: false)
                        if !checked.isEmpty { subtitle.stringValue += " · " + checked }
                    }
                }
                if context.availableUpdateVersion != nil && context.updateState != .checking {
                    surfaceAction?.title = SettingsWords.text("Install update", "安装更新", language)
                }
            }
            return
        }
        var values: [(String, String, String, [String])] = []
        switch row.value {
        case .choice(let value, let options): values = [("", "", value, options)]
        case .toggle(let value): values = [("", "", String(value), ["true", "false"])]
        case .subscriptions(let subs) where key == .percentagePin || key == .visible:
            values = subs.map { ($0.id, [$0.name, $0.plan].filter { !$0.isEmpty }.joined(separator: " · "), $0.value, $0.options) }
        case .login(let login): values = [("", "", String(login.requestedEnabled), ["true", "false"])]
        case .readers(let readers) where key == .optionalReaders:
            values = readers.compactMap { reader in reader.consent.map { (reader.id.rawValue, reader.title, String($0), ["true", "false"]) } }
        default: break
        }
        let ids = values.map(\.0)
        if controlIDs != ids || (values.isEmpty && controls.arrangedSubviews.isEmpty) {
            retireControls(); controlIDs = ids
            for (id, label, _, _) in values {
                let popup = SettingsChoiceControl(key: key, subscriptionID: id.isEmpty ? nil : id)
                popup.translatesAutoresizingMaskIntoConstraints = false
                popup.widthAnchor.constraint(equalToConstant: Self.dropdownWidth).isActive = true
                popup.target = target; popup.action = onChoice
                popup.onInteraction = { [weak self] in self?.diagram?.play() }
                choices[id] = popup
                if label.isEmpty { controls.addArrangedSubview(popup) }
                else {
                    let name = NSTextField(labelWithString: label); name.font = .systemFont(ofSize: 12)
                    name.setContentHuggingPriority(.defaultLow, for: .horizontal)
                    subscriptionLabels[id] = name
                    name.lineBreakMode = .byTruncatingTail; name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
                    name.toolTip = label
                    let line = NSStackView(views: [name, popup]); line.spacing = 6; line.distribution = .fill
                    if key == .percentagePin {
                        // D371: indented lines under the title; the dropdown ends on the control column's right edge.
                        line.edgeInsets = .init(top: 0, left: 16, bottom: 0, right: 0)
                        subList.addArrangedSubview(line)
                        line.widthAnchor.constraint(equalTo: subList.widthAnchor).isActive = true
                    } else {
                        controls.addArrangedSubview(line)
                        line.widthAnchor.constraint(equalTo: controls.widthAnchor).isActive = true
                    }
                }
            }
            if values.isEmpty { controls.addArrangedSubview(readout) }
        }
        subList.isHidden = subList.arrangedSubviews.isEmpty
        for (id, label, value, options) in values {
            guard let popup = choices[id] else { continue }
            subscriptionLabels[id]?.stringValue = label
            popup.configure(value: value, options: options, key: key, language: language)
            if key == .dockDisplay {
                for item in popup.itemArray {
                    guard let raw = item.representedObject as? String, raw != "primary" else { continue }
                    item.title = context.displays.first { $0.id == raw }?.name
                        ?? SettingsWords.text("Disconnected display", "已断开的显示器", language)
                }
            }
            if key == .cockpitSize, let actual = context.cockpitActualPercent {
                for item in popup.itemArray {
                    guard let raw = item.representedObject as? String else { continue }
                    item.title = SettingsCockpitSizeText.title(raw: raw, actual: actual(raw), language: language)
                }
            }
            let unstableReason = context.subscriptions.first { $0.id == id }?.persistenceDisabledReason?.value(language)
            popup.isEnabled = enabled && !saving && unstableReason == nil
            if key == .countdown { popup.isEnabled = popup.isEnabled && holdAvailable && p.opening == .hold }
            if key == .opening { popup.itemArray.first { $0.representedObject as? String == "hold" }?.isEnabled = holdAvailable }
            popup.setAccessibilityLabel([row.title.value(language), label].filter { !$0.isEmpty }.joined(separator: " · "))
            popup.setAccessibilityHelp(unstableReason ?? (enabled || row.availability == .unavailableWhileFloating ? row.subtitle.value(language) : SettingsWords.text("Not editable in this build.", "这个版本还改不了", language)))
            popup.toolTip = unstableReason
        }
        if case .readers(let readers) = row.value, !readers.isEmpty {
            subtitle.stringValue = readers.map { $0.title + ": " + $0.description.value(language) + " · " + Self.readerStatus($0.observation, language: language) }.joined(separator: " · ")
        }
        let reasons = values.compactMap { id, label, _, _ in
            context.subscriptions.first { $0.id == id }?.persistenceDisabledReason.map { label + ": " + $0.value(language) }
        }
        if !reasons.isEmpty { subtitle.stringValue = reasons.joined(separator: " · ") }
        if values.isEmpty {
            readout.isHidden = false
            if key == .percentagePin || key == .visible { readout.stringValue = SettingsWords.text("No subscriptions detected", "尚未检测到订阅", language) }
            else if key == .captureHiding { readout.stringValue = SettingsWords.text("Unavailable", "不可用", language) }
            else if key == .retention { readout.stringValue = SettingsWords.text("Sessions: 35 days\nDaily totals: 371 days\nManaged by the command-line tool", "会话：35 天\n每日汇总：371 天\n由命令行工具管理", language) }
            else if key == .clearCLI { readout.stringValue = SettingsWords.text("Unavailable; CLI-owned data", "这里清不了（数据归命令行工具管）", language) }
            else if key == .architecture {
                readout.stringValue = context.about.architecture == .intelUntested ? SettingsAbout.intelNote.value(language) : SettingsWords.text("Apple silicon", "Apple 芯片", language)
            }
            else if case .subscriptions(let subs) = row.value {
                readout.stringValue = subs.map { $0.name + " · " + Self.sourceStatus($0.value, language: language) }.joined(separator: "\n")
            }
            else if case .readers(let readers) = row.value {
                readout.stringValue = readers.map { $0.title + " · " + Self.readerStatus($0.observation, language: language) + "\n" + $0.description.value(language) }.joined(separator: "\n")
            }
            else if case .link(let url) = row.value {
                readout.stringValue = SettingsWords.text("Manual guide URL (select and copy):\n", "手动说明网址（可选择复制）：\n", language) + url.absoluteString
                readout.isSelectable = true
            }
            else if case .text(let text) = row.value { readout.stringValue = text }
            else { readout.stringValue = SettingsWords.text("Not available in this build", "这个版本还没有", language) }
        }
        let status: String
        switch key {
        case .login:
            let translocated = context.capabilities.login == .unavailable && context.capabilities.loginTranslocated
            let notInApps = context.capabilities.login == .unavailable && context.capabilities.loginNotInApplications || translocated
            status = Self.loginStatus(context.capabilities.login, notInApplications: notInApps, translocated: translocated,
                                      failureReason: context.capabilities.loginFailureReason, language: language)
            loginHowButton.isHidden = !notInApps
            loginHowButton.title = SettingsWords.text("Show how", "显示操作步骤", language)
            loginHowLabel.stringValue = Self.loginHowTo(language: language)
            if !notInApps { loginHowShown = false }
            loginHowLabel.isHidden = !notInApps || !loginHowShown
        case .automaticUpdates: status = context.capabilities.updateServiceAvailable
            ? SettingsWords.text("Updates can be checked", "可以检查更新", language)
            : SettingsWords.text("Cannot check for updates", "暂时无法检查更新", language)
        case .opening, .countdown: status = holdAvailable ? "" : SettingsWords.text("Currently opens quickly", "当前使用快速打开", language)
        case .notificationConsent: status = context.notificationAuthorization.settingsStatus.value(language)
        default: status = ""
        }
        if !status.isEmpty {
            subtitle.stringValue = status
            if !values.isEmpty { readout.isHidden = true }
        } else if !values.isEmpty { readout.isHidden = true }
    }

    private func configureAliases(_ subs: [SubscriptionRowValue], context: SettingsPageContext, enabled: Bool, language: SettingsLanguage,
                                  onEdit: @escaping (NSView & SettingsOwnedControl, SettingsB21Edit) -> Void,
                                  onDraftCleared: @escaping (SettingsAliasControl) -> Void) {
        let ids = Set(subs.map(\.id))
        for id in Array(aliases.keys) where !ids.contains(id) {
            aliases.removeValue(forKey: id)?.retire()
            if let line = aliasLines.removeValue(forKey: id) { controls.removeArrangedSubview(line); line.removeFromSuperview() }
            aliasLabels.removeValue(forKey: id)
        }
        for (index, sub) in subs.enumerated() {
            if aliases[sub.id] == nil {
                let field = SettingsAliasControl(subscriptionID: sub.id); aliases[sub.id] = field
                field.widthAnchor.constraint(equalToConstant: 132).isActive = true; field.font = .systemFont(ofSize: 12)
                field.onFinish = { onEdit($0, .alias($1)) }
                field.onDraftCleared = onDraftCleared
                let label = NSTextField(labelWithString: sub.name); label.font = .systemFont(ofSize: 12)
                label.setContentHuggingPriority(.defaultLow, for: .horizontal)
                label.lineBreakMode = .byTruncatingTail; label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
                aliasLabels[sub.id] = label
                let line = NSStackView(views: [label,field]); line.spacing = 6; line.distribution = .fill
                aliasLines[sub.id]=line
                controls.insertArrangedSubview(line, at: index)
                line.widthAnchor.constraint(equalTo:controls.widthAnchor).isActive = true
            }
            let field = aliases[sub.id]!, line = aliasLines[sub.id]!
            if controls.arrangedSubviews[index] !== line { controls.removeArrangedSubview(line); controls.insertArrangedSubview(line, at: index) }
            aliasLabels[sub.id]?.stringValue = sub.name
            let reason = context.subscriptions.first { $0.id == sub.id }?.persistenceDisabledReason?.value(language)
            field.configure(committed: reason == nil ? sub.value : "", language: language)
            field.isEnabled = reason == nil && (enabled || field.editing)
            field.toolTip = reason
            if let reason { field.setAccessibilityHelp(reason) }
            field.setAccessibilityLabel(SettingsWords.text("Alias: ", "别名：", language) + sub.name)
        }
        let reasons = subs.compactMap { sub in
            context.subscriptions.first { $0.id == sub.id }?.persistenceDisabledReason.map { sub.name + ": " + $0.value(language) }
        }
        if !reasons.isEmpty { subtitle.stringValue = reasons.joined(separator: " · ") }
        if subs.isEmpty {
            if readout.superview == nil { controls.addArrangedSubview(readout) }
            readout.isHidden = false
            readout.stringValue = SettingsWords.text("No subscriptions detected", "尚未检测到订阅", language)
        } else if readout.superview != nil { controls.removeArrangedSubview(readout); readout.removeFromSuperview() }
    }
    private func configureOrder(_ p: SettingsPreferences, context: SettingsPageContext, enabled: Bool, language: SettingsLanguage,
                                onEdit: @escaping (NSView & SettingsOwnedControl, SettingsB21Edit) -> Void) {
        let p = p.withoutUnstableMemberChoices(context.subscriptions)
        if order == nil {
            retireControls(); let view = SettingsOrderControl(frame: .zero); order = view; controls.addArrangedSubview(view)
            view.listWidth = Self.controlColumnWidth(key)
            view.onMove = { onEdit($0, .moveSubscription($1, to: $2, expectedOrder: $3)) }
            view.onReset = { onEdit($0, .resetOrder) }
        }
        let ids = (try? p.presentedSubscriptionIDs(context.subscriptions.map(\.id), includingHidden: true)) ?? []
        var names = [String: String]()
        for sub in context.subscriptions {
            let alias = p.subscriptionSettings[sub.id]?.alias ?? ""
            names[sub.id] = (alias.isEmpty ? sub.name.value(language) : alias)
                + (p.subscriptions.hiddenIDs.contains(sub.id) ? SettingsWords.text(" (hidden)", "（隐藏）", language) : "")
        }
        let reasons=Dictionary(uniqueKeysWithValues:context.subscriptions.compactMap { sub in
            sub.persistenceDisabledReason.map { (sub.id,$0.value(language)) }
        })
        order?.configure(ids:ids,names:names,language:language,canReset:!p.subscriptions.order.isEmpty,disabledReasons:reasons)
        order?.isEnabled = enabled
    }
    private func configureShortcut(_ p: SettingsPreferences, context: SettingsPageContext, enabled: Bool, language: SettingsLanguage,
                                   onEdit: @escaping (NSView & SettingsOwnedControl, SettingsB21Edit) -> Void) {
        let action: ShortcutAction = key == .openShortcut ? .openCockpit : .toggleDock
        let chord = action == .openCockpit ? p.openShortcut : p.dockShortcut
        if shortcut == nil {
            retireControls(); let recorder = SettingsShortcutControl(key: key, chord: chord); shortcut = recorder
            recorder.onRecord = { onEdit($0, .shortcut(action, $1)) }; controls.addArrangedSubview(recorder)
        }
        shortcut?.configure(chord: chord, language: language); shortcut?.isEnabled = enabled
        let policy = context.shortcutPolicy(preferences: p)
        let state = action == .openCockpit ? policy.openRegistration : policy.dockRegistration
        let status: String
        if let reason = context.unavailableControls[key] {
            status = reason.value(language)
        } else if chord.isUnassigned {
            status = SettingsWords.text("No shortcut set", "还没设置快捷键", language)
        } else {
            switch state {
            case .registered: status = SettingsWords.text("Works in every app", "快捷键在所有应用里可用", language)
            case .conflict: status = SettingsWords.text("Used by another app; works inside ModelPlan only", "和别的应用冲突，只在 ModelPlan 里可用", language)
            case .denied: status = SettingsWords.text("Not allowed by macOS; works inside ModelPlan only", "系统没有允许，只在 ModelPlan 里可用", language)
            case .unavailable: status = SettingsWords.text("Works inside ModelPlan only", "只在 ModelPlan 里可用", language)
            case .notRequested: status = SettingsWords.text("Works inside ModelPlan only", "只在 ModelPlan 里可用", language)
            }
        }
        subtitle.stringValue = status
        if readout.superview != nil { controls.removeArrangedSubview(readout); readout.removeFromSuperview() }
    }
    private var loginHowShown = false
    @objc private func toggleLoginHow() { loginHowShown.toggle(); loginHowLabel.isHidden = !loginHowShown }
    /// G3-69 / D87: no self-move (signing risk); the app only says what to do.
    static func loginHowTo(language: SettingsLanguage) -> String { SettingsLoginGuidance.howTo.value(language) }
    static func loginStatus(_ state: LoginServiceState, notInApplications: Bool = false, translocated: Bool = false, failureReason: String? = nil, language: SettingsLanguage) -> String {
        if let failureReason, state != .enabled {
            return SettingsWords.text("Couldn't turn on Open at login: \(failureReason) Use Open Login Items below.",
                                      "无法开启登录时自动打开：\(failureReason)请点下方“打开登录项设置”。", language)
        }
        if state == .unavailable && translocated {
            return SettingsWords.text("macOS is running ModelPlan from a temporary copy, so it can't be a login item. Move it to Applications and reopen it from there.",
                                      "macOS 正从临时副本运行 ModelPlan，所以不能设为登录项。请把它移到“应用程序”文件夹，再从那里重新打开。", language)
        }
        if state == .unavailable && notInApplications {
            return SettingsWords.text("ModelPlan isn't in the Applications folder (for example opened from Downloads), so it can't be a login item.",
                                      "ModelPlan 不在“应用程序”文件夹里（例如从“下载”直接打开），所以不能设为登录项。", language)
        }
        switch state {
        case .notRegistered: return SettingsWords.text("Not set", "未设置", language)
        case .enabled: return SettingsWords.text("On", "已开启", language)
        case .requiresApproval: return SettingsWords.text("Approve in System Settings", "需要在系统设置里批准", language)
        case .unavailable: return SettingsWords.text("Open at login is unavailable", "现在设不了开机启动", language)
        }
    }
    private static func sourceStatus(_ value: String, language: SettingsLanguage) -> String {
        let parts = value.components(separatedBy: SubscriptionSourceState.causeSeparator)
        if parts.count == 2, !parts[1].isEmpty { return parts[1] }
        let raw = parts[0]
        switch SubscriptionSourceState(rawValue: raw) {
        case .fresh: return SettingsWords.text("Current", "最新", language)
        case .stale: return SettingsWords.text("Old reading", "读数过期", language)
        case .denied: return SettingsWords.text("Access denied", "访问被拒绝", language)
        case .readerDisabled: return SettingsWords.text("Reader disabled", "读取已关闭", language)
        default: return SettingsWords.text("Unavailable", "不可用", language)
        }
    }
    private static func readerStatus(_ state: ReaderObservation, language: SettingsLanguage) -> String {
        switch state {
        case .detected: return SettingsWords.text("Detected", "已检测到", language)
        case .denied: return SettingsWords.text("Access denied", "访问被拒绝", language)
        case .unavailable: return SettingsWords.text("Unavailable", "不可用", language)
        case .unknown: return SettingsWords.text("Not checked", "尚未检查", language)
        }
    }
}
