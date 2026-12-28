// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire

@MainActor final class ScopeConsentButton: SettingsDressableButton {
    var invoke: (@MainActor () async -> Void)?
    init(title: String, id: String, invoke: @escaping @MainActor () async -> Void) {
        self.invoke = invoke; super.init(frame: .zero)
        self.title = title; bezelStyle = .rounded; setAccessibilityIdentifier(id)
        target = self; action = #selector(pressed)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    @objc private func pressed() {
        guard isEnabled, !isHiddenOrHasHiddenAncestor, window?.isVisible == true, let invoke else { return }
        Task { await invoke() }
    }
    func retire() { invoke = nil; target = nil; action = nil; isEnabled = false }
}

/// Native scope surface. Constructing or rerendering it never sends a command.
@MainActor public final class SettingsScopeConsentView: NSStackView {
    private let controller: ScopeConsentController
    private var language: SettingsLanguage
    private let buildSigning:ScopeConsentBuildSigning
    /// G3-25: the first-run page shows only what FR-9 lists (paths, select all, allow);
    /// diagnostics, plugins and revoke/forget stay in Settings.
    public let firstRun: Bool
    /// G3-45: the vendor mark for a tool id, supplied by the app (the same checked marks as the Dock).
    private var markImage: (@MainActor (String) -> NSImage?)?
    /// Settings (owner build 13): one row per tool, like the first-run list; the per-path rows (and their
    /// revoke / forget buttons) are behind a disclosure instead of filling the page.
    private let compactTools: Bool
    private var pathDetailsExpanded = false
    private var notFoundExpanded = false
    private var scanTimer: Timer?
    private var observer: UUID?
    private var buttons: [NSButton] = []
    private var wrappingLabels: [NSTextField] = []
    /// G3-155: the ZCode opt-in checkbox wraps its promise inside the card column; layout() pins its height to
    /// the wrapped cell height (an NSButton cell does not re-derive its height from a pinned width).
    private var wrappingButtons: [NSButton] = []
    private var wrappingButtonHeights: [ObjectIdentifier: NSLayoutConstraint] = [:]
    private var wrappingWidthUpdateScheduled = false
    private var keySection: ReaderKeySection?
    /// #3151: the new window's fonts and faces; nil keeps the former window's look. It changes nothing but the drawing.
    public var look: (any SettingsHostedLook)? {
        didSet { if look !== oldValue { keySection?.look = look; render() } }
    }
    /// The new window's column.
    private static let hostedColumn: CGFloat = 424
    /// The least width a row's text keeps beside its buttons there.
    private static let hostedRowText: CGFloat = 200
    /// D87 slice 6/7: the Subscriptions rows. Nil context keeps the plain per-tool list (first run, direct drives).
    private var rowsContext: SubscriptionRowsContext?
    private var rowsSignature: String?
    private var rowsView: SubscriptionRowsView?
    private var notInstalledExpanded = false
    /// b8-owner-56: rows whose reading details (diagnosis, Copy diagnostics, Report issue) are open.
    private var expandedDetails: Set<String> = []
    private var fixNotices: [String: SettingsText] = [:]
    private var highlightedRowID: String?
    /// The row whose ⌥↑ / ⌥↓ move is in flight: the keyboard selection returns to it after the list is redrawn.
    private var keyboardRowID: String?
    private var keyboardMoveAt = Date.distantPast
    /// Key-only tools whose "Add key" fix was pressed: their key entry stays open on the row.
    private var keyEntryOpen: Set<String> = []
    /// Providers whose entry is already on a row in the current render (one view can sit in one place).
    private var mountedKeyEntries: Set<ReaderKeyProvider> = []
    /// Tools whose key was removed here and whose row has not yet moved into the collapsed list.
    private var removedKeyTools: Set<String> = []
    /// What the app can do for a row: visibility, order and the two fixes that need the engine.
    public var rowActions = SubscriptionRowActions()
    /// G8: the seams of the Settings `.restartTool` fix (the installed app and the quit/open operations). Production keeps the
    /// defaults; a test replaces them and still presses the row's real button (macrevb-1407-2).
    var restartAppURL: (String) -> URL? = { SubscriptionFixLauncher.appURL(for: $0) }
    var restartOps: ToolAppRestart.Ops = ToolAppRestart.live
    /// The accepted rows the key entries last refreshed their status for.
    private var keyStatusRowsRevision = 0
    /// D90: the optional manual key area. Set by the app when the engine supports it.
    public var readerKeys: ReaderKeyBackend? {
        didSet { if keySection != nil { keySection?.dismiss(); keySection = nil }; render() }
    }
    public init(controller: ScopeConsentController, language: SettingsLanguage = .fallback,
                buildSigning:ScopeConsentBuildSigning = .current, firstRun: Bool = false,
                markImage: (@MainActor (String) -> NSImage?)? = nil, compactTools: Bool = false) {
        self.controller = controller; self.language = language;self.buildSigning=buildSigning; self.firstRun = firstRun
        self.markImage = markImage; self.compactTools = compactTools
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 8
        setAccessibilityIdentifier("settings.scopeConsent")
        observer = controller.observe { [weak self] in self?.render() }; render()
    }
    /// The app supplies its checked marks after the view exists; draw them as soon as they arrive.
    public func setMarkImage(_ value: (@MainActor (String) -> NSImage?)?) { markImage = value; render() }
    /// The host pushes the subscriptions, their shared order and hidden set whenever they change.
    public func setSubscriptionRows(_ context: SubscriptionRowsContext?) {
        guard compactTools, context?.signature != rowsSignature else { return }
        rowsSignature = context?.signature; rowsContext = context; render()
    }
    /// D87 slice 9: a widget card's reason links here. Mark the subscription's row for a few seconds and scroll to it.
    public func revealSubscriptionRow(_ id: String) {
        guard compactTools else { return }
        highlightedRowID = id; render()
        layoutSubtreeIfNeeded(); rowsView?.scrollToRow(id)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, self.highlightedRowID == id else { return }
            self.highlightedRowID = nil; self.render()
        }
    }
    /// b8-owner-55 (D549): the cockpit's empty state opens Settings › Subscriptions here. `supported` expands the supported,
    /// not installed list; `detected` scrolls to the detected, not added section; a tool id marks that tool's row for a few
    /// seconds, as a widget card's reason does.
    public func revealConnectTarget(_ key: String) {
        guard compactTools else { return }
        switch key {
        case "supported":
            if !notInstalledExpanded { notInstalledExpanded = true; render() }
            layoutSubtreeIfNeeded(); rowsView?.scrollToIdentifier("subscriptions.notInstalled.toggle")
        case "detected":
            layoutSubtreeIfNeeded(); rowsView?.scrollToIdentifier("subscriptions.detected.heading")
        default:
            revealSubscriptionRow(key)
        }
    }
    /// Show or hide the per-path rows of the compact Settings page.
    public func setPathDetailsExpanded(_ expanded: Bool) {
        guard pathDetailsExpanded != expanded else { return }
        pathDetailsExpanded = expanded; render()
    }
    /// Follow the shared Settings editor language without changing any draft.
    public func apply(language: SettingsLanguage) {
        guard self.language != language else { return }
        self.language = language; keySection?.apply(language: language); render()
    }
    /// Retire this presentation before detaching it from the accepted-event sink.
    public func retirePresentation() {
        scanTimer?.invalidate(); scanTimer = nil
        if let observer { controller.removeObserver(observer); self.observer = nil }
        for button in buttons {
            (button as? ScopeConsentButton)?.retire(); (button as? ConnectionButton)?.retire()
        }
        buttons = []
        rowsView?.retire(); rowsView = nil
        keySection?.dismiss()
        wrappingLabels.removeAll(); wrappingButtons.removeAll(); wrappingButtonHeights.removeAll()
        for view in arrangedSubviews { removeArrangedSubview(view); view.removeFromSuperview() }
    }
    public func suspend() { retirePresentation();controller.clearAcceptedPrivateState() }
    public override func layout() {
        super.layout()
        guard !wrappingWidthUpdateScheduled, !(wrappingLabels.isEmpty && wrappingButtons.isEmpty) else { return }
        wrappingWidthUpdateScheduled = true
        // Updating a label's preferred width dirties intrinsic sizing. Let AppKit finish laying out
        // the window before using the resolved widths so the update cannot restart that layout pass.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            defer { self.wrappingWidthUpdateScheduled = false }
            // A resize can leave the descendants dirty after the stack's own layout callback.
            self.layoutSubtreeIfNeeded()
            for label in self.wrappingLabels {
                let width = floor(label.bounds.width)
                if width > 0, label.preferredMaxLayoutWidth != width {
                    label.preferredMaxLayoutWidth = width
                }
            }
            // Wrapping checkbox cells settle the same way, in this deferred pass: while the pinned height disagrees with the wrapped
            // cell height at the current width, move the height constraint (equal → no further invalidation).
            for button in self.wrappingButtons {
                let width = button.bounds.width
                guard width > 0, let cell = button.cell else { continue }
                let wrapped = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: .greatestFiniteMagnitude)).height
                if let pinned = self.wrappingButtonHeights[ObjectIdentifier(button)] {
                    if abs(pinned.constant - wrapped) > 0.5 { pinned.constant = wrapped }
                } else {
                    let pinned = button.heightAnchor.constraint(equalToConstant: wrapped)
                    pinned.isActive = true; self.wrappingButtonHeights[ObjectIdentifier(button)] = pinned
                }
            }
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    deinit {
        if let observer { let controller = controller; Task { @MainActor in controller.removeObserver(observer) } }
    }
    /// The status line follows the same reading state as the switch (G3-67): "On by default" is only said while the
    /// engine is actually reading the path; a compiled default the engine does not admit says so and how to turn it on.
    static func pathStatus(_ controller: ScopeConsentController, id: String, denied: Bool) -> SettingsText {
        if controller.isAllowed(id) { return .init("On", "已开启") }
        if controller.isOnByDefault(id) {
            return controller.isReading(id)
                ? .init("On by default. Turn it off to stop reading this path.", "默认开启；关闭后不再读取此路径。")
                : .init("Not being read right now: the engine has no permission for this path. Allow this path to start reading it.", "目前未读取：引擎尚无此路径的权限。授权此读取路径后才会开始读取。")
        }
        if denied { return .init("Off. Turn it on to read this path.", "已关闭；打开后才会读取此路径。") }
        return .init("Not granted. Select this path and confirm to allow it.", "尚未授权；选择该读取路径并确认后才会授权。")
    }
    public static func routeDiagnosticLine(_ fact: WireReaderRouteFact) -> SettingsText {
        let title: SettingsText
        switch fact.route {
        case "pasted-key": title = .init("Pasted API key", "手动输入的 API 密钥")
        case "saved-login": title = .init("ZCode saved sign-in", "ZCode 已保存的登录")
        case "api-key": title = .init("OpenCode Go API key", "OpenCode Go API 密钥")
        case "stored-key": title = .init("OpenCode stored key", "OpenCode 已保存的密钥")
        case "history": title = .init("Local history", "本机历史")
        default: title = .init("Reading path", "读取路径")
        }
        let presence: SettingsText = fact.presence == "present" ? .init("Present", "存在") : fact.presence == "absent" ? .init("Absent", "不存在") : .init("Unknown", "未知")
        let grant: SettingsText
        switch fact.consent {
        case "granted": grant = .init("Permission granted", "权限已授予")
        case "denied": grant = .init("Permission refused", "权限已拒绝")
        case "outdated": grant = .init("Permission outdated", "权限已过期")
        default: grant = .init("Permission undecided", "权限尚未决定")
        }
        let admission: SettingsText = fact.admitted ? .init("Admitted", "已准入") : .init("Not admitted", "未准入")
        let reason: SettingsText
        switch fact.reason {
        case "ready": reason = .init("Ready", "就绪")
        case "not_detected": reason = .init("Source not found", "未找到来源")
        case "not_selected": reason = .init("Another source is selected", "已选择其他来源")
        case "last_login_expired": reason = .init("Last sign-in expired; sign in again", "上次登录已过期；请重新登录")
        case "consent_required": reason = .init("Permission needed", "需要授权")
        case "consent_denied": reason = .init("Permission refused", "授权已拒绝")
        case "consent_outdated": reason = .init("Review permission", "请重新确认授权")
        case "keychain_required": reason = .init("Keychain permission needed", "需要钥匙串授权")
        case "native_off": reason = .init("Native readers off", "原生读取器已关闭")
        case "privacy_off", "privacy_passive": reason = .init("Privacy mode blocks this path", "隐私模式禁用此路径")
        case "history_off": reason = .init("History reading off", "历史读取已关闭")
        case "cleanup_pending": reason = .init("Cleanup pending", "等待清理")
        default: reason = .init("Unavailable", "不可用")
        }
        return .init("\(title.english) · \(presence.english) · \(grant.english) · \(admission.english) · \(reason.english)",
                     "\(title.chinese) · \(presence.chinese) · \(grant.chinese) · \(admission.chinese) · \(reason.chinese)")
    }
    private func label(_ text: SettingsText, secondary: Bool = false, heading: Bool = false) {
        let field = SettingsHostedLabel(wrappingLabelWithString: text.value(language))
        field.font = heading ? .systemFont(ofSize: 13, weight: .semibold) : .systemFont(ofSize: secondary ? 12 : 13)
        if secondary { field.textColor = .secondaryLabelColor }
        field.lineBreakMode = .byWordWrapping; field.maximumNumberOfLines = 0
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        wrappingLabels.append(field)
        if let look {
            if heading { return look.addHeading(field, to: self) }
            look.dress(field, secondary ? .note : .name)
        }
        addArrangedSubview(field)
        field.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
    }
    /// One horizontal line of related buttons, in reading order.
    private func line(_ views: [NSView]) {
        let row = NSStackView(views: views); row.orientation = .horizontal; row.alignment = .centerY; row.spacing = 8
        // The window's column does not scroll sideways: buttons that do not fit beside each other go under each other.
        if look != nil, views.reduce(-row.spacing, { $0 + $1.intrinsicContentSize.width + row.spacing }) > Self.hostedColumn {
            row.orientation = .vertical; row.alignment = .leading
        }
        addArrangedSubview(row)
    }
    private func gap() { if let last = arrangedSubviews.last { setCustomSpacing(16, after: last) } }
    /// D371 (opus-r7): a Settings row. Name and note on the left, the button(s) on the right, a thin line below.
    private func settingsRow(_ title: SettingsText, note: SettingsText?, buttons rowButtons: [NSView], id: String) {
        let name = SettingsHostedLabel(wrappingLabelWithString: title.value(language))
        name.font = .systemFont(ofSize: 13, weight: .semibold)
        wrappingLabels.append(name)
        var copyViews: [NSView] = [name]
        var notes: [NSTextField] = []
        if let note {
            let field = SettingsHostedLabel(wrappingLabelWithString: note.value(language))
            field.font = .systemFont(ofSize: 12); field.textColor = .secondaryLabelColor
            wrappingLabels.append(field); notes.append(field); copyViews.append(field)
        }
        let copy = NSStackView(views: copyViews); copy.orientation = .vertical; copy.alignment = .leading; copy.spacing = 3
        copy.setContentHuggingPriority(.defaultLow, for: .horizontal)
        copy.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        for field in [name] + notes {
            field.setContentHuggingPriority(.defaultLow, for: .horizontal)
            field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            field.widthAnchor.constraint(equalTo: copy.widthAnchor).isActive = true
        }
        let controls = NSStackView(views: rowButtons)
        controls.orientation = .horizontal; controls.alignment = .centerY; controls.distribution = .fill; controls.spacing = 8
        if let look {
            look.dress(name, .name)
            for field in notes { look.dress(field, .note) }
        }
        for button in rowButtons {
            button.setContentHuggingPriority(.required, for: .horizontal)
        }
        // Give the buttons their natural widths and the copy the remaining space. The
        // labels' preferred widths then affect their height without resizing the column.
        let row = NSStackView(views: [copy, controls])
        row.orientation = .horizontal; row.alignment = .centerY; row.distribution = .fill; row.spacing = 16
        row.edgeInsets = .init(top: 8, left: 0, bottom: 8, right: 0)
        if look != nil { row.edgeInsets = .init(top: 4, left: 0, bottom: 4, right: 0) }
        row.setAccessibilityIdentifier(id)
        // In the window's column wide buttons beside the text would squeeze it into words broken in two: they go under it.
        let buttonsWidth = rowButtons.reduce(-controls.spacing) { $0 + $1.intrinsicContentSize.width + controls.spacing }
        let stacked = look != nil && row.spacing + buttonsWidth > Self.hostedColumn - Self.hostedRowText
        if stacked {
            row.orientation = .vertical; row.alignment = .leading; row.spacing = 6
            if buttonsWidth > Self.hostedColumn { controls.orientation = .vertical; controls.alignment = .leading }
        }
        addArrangedSubview(row); row.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        if stacked { copy.widthAnchor.constraint(equalTo: row.widthAnchor).isActive = true }
        guard look == nil else { return }
        let line = SettingsGrid.divider()
        addArrangedSubview(line); line.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
    }
    private func button(_ text: SettingsText, id: String, enabled: Bool = true,
                        action: @escaping @MainActor () async -> Void) -> ScopeConsentButton {
        let value = ScopeConsentButton(title: text.value(language), id: id, invoke: action)
        if let look { value.dress = .init(look: look, face: .key) }
        value.isEnabled = enabled; buttons.append(value); return value
    }
    private func synchronousButton(_ text: SettingsText, id: String, enabled: Bool = true,
                                   action: @escaping @MainActor () -> Void) -> ConnectionButton {
        let value = ConnectionButton(title: text.value(language), identifier: id, invoke: action)
        if let look { value.dress = .init(look: look, face: .key) }
        value.isEnabled = enabled; buttons.append(value); return value
    }
    static func scopeTitleName(forTool tool: String) -> String? {
        // The headings that are shorter than the row's name; every other tool is headed as its row is.
        ["gemini": "Gemini", "cursor": "Cursor", "codex": "Codex", "claude": "Claude Code",
         "zai": "ZCode", "opencode": "OpenCode", "minimax": "MiniMax", "kimi": "Kimi"][tool]
            ?? GeneratedProviders.catalogue.providers.first { $0.id == tool }?.en
    }
    private func scopeTitle(_ scope: WireConsentScope) -> SettingsText {
        // b8-owner-30: the tool's own name, so ZCode's history path reads "ZCode · 本地历史", not "Z.ai" (owner 12-01: the history lives in ~/.zcode for both BigModel and Z.ai accounts).
        let name = Self.scopeTitleName(forTool: scope.tool)
        let tool = name.map { SettingsText($0, $0) } ?? .init("Other tool", "其他工具")
        if scope.scope == ZCodeSavedLogin.scope { return Self.zcodeOptInTitle }
        if scope.scope == OpenCodeStoredKey.scope { return Self.openCodeStoreTitle }
        if scope.scope == CodexSavedLogin.scope { return Self.codexSavedLoginTitle }
        if ScopeConsentController.separateOptInScopes.contains(scope.scope) {
            // D232: the separate refresh choice names the endpoint it reaches.
            return .init(tool.english + " · Renew the Gemini CLI sign-in when it lapses (Google's token endpoint; the new token stays in memory)",
                         tool.chinese + " · Gemini CLI 登录过期时自动续期（访问 Google 的令牌接口，新令牌只保存在内存中）")
        }
        let route: SettingsText
        switch scope.route {
        case .savedLoginApi: route = .init("Existing sign-in usage", "使用已有登录读取用量")
        case .runtimeRpc: route = .init("Owning-tool runtime usage", "所属工具运行时用量")
        case .localLog, .localSqlite: route = .init("Local history", "本地历史")
        case .apiKeyApi: route = .init("Configured API-key usage", "已配置密钥的用量")
        case .statusLine: route = .init("Tool status-line readings", "工具状态栏读数")
        case .browserSession: route = .init("Browser-session usage", "浏览器会话用量")
        case .manual: route = .init("Manually supplied readings", "手动提供的读数")
        case .knownUnknown, .unknown: route = .init("Unrecognized reading path", "尚不识别的读取路径")
        }
        return .init(tool.english + " · " + route.english, tool.chinese + " · " + route.chinese)
    }
    /// Activity reading is separate from usage reading and is always disclosed (D27).
    private static let activityDisclosure = SettingsText("Local session files are read to show tool activity. Their contents are not uploaded.",
                                                         "读取本地会话文件以显示工具活动状态，文件内容不会上传。")
    /// G3-45 (owner 2026-11-08, Pulse reference) and FR-9-11 (owner-approved mock, D189): the first-run page lists
    /// each tool found on this Mac as a card with a checkbox, what it reads out now (D61) and, for a Keychain login,
    /// Allow and Later (D41). Done sends the choices as the one first-run consent.
    private func renderFirstRunChooser() {
        let heading = NSTextField(labelWithString: FirstRunCopy.toolsHeading.value(language).uppercased())
        heading.font = .systemFont(ofSize: 11, weight: .semibold); heading.textColor = .secondaryLabelColor
        heading.setAccessibilityIdentifier("scope.firstRun.heading")
        let hint = NSTextField(labelWithString: FirstRunCopy.toolsHint.value(language))
        hint.font = .systemFont(ofSize: 11); hint.textColor = .tertiaryLabelColor
        hint.setAccessibilityIdentifier("scope.firstRun.notice")
        let header = NSStackView(); header.orientation = .horizontal; header.alignment = .firstBaseline
        header.setViews([heading], in: .leading); header.setViews([hint], in: .trailing)
        addArrangedSubview(header); header.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        let tools = controller.firstRunListTools
        let missing = controller.firstRunNotFound
        let engine = controller.firstRunEngine
        // Owner 11-12: the real count while the reader works, never a made-up bar.
        if engine == .ready, !tools.isEmpty {
            let progress = controller.firstRunProgress
            hint.stringValue = (progress.done < progress.total ? FirstRunCopy.progress(done: progress.done, total: progress.total)
                                                               : FirstRunCopy.found(tools.count)).value(language)
        }
        switch engine {
        case .ready: break
        case .starting: label(FirstRunCopy.engineStarting, secondary: true)
        case .waiting(let seconds): label(FirstRunCopy.engineWaiting(seconds), secondary: true)
        case .slow(let seconds): label(FirstRunCopy.engineSlow(seconds), secondary: true)
        case .failed:
            label(FirstRunCopy.engineFailed)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.engine")
            line([synchronousButton(FirstRunCopy.retry, id: "scope.firstRun.engine.retry") { [weak self] in self?.controller.retryFirstRunEngine() }])
        }
        if engine != .ready, engine != .failed { arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.engine") }
        if !controller.firstRunPresenceDone, controller.facts == nil {
            label(FirstRunCopy.looking, secondary: true)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.looking")
        } else if tools.isEmpty {
            label(FirstRunCopy.emptyTitle)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.none")
            label(FirstRunCopy.emptyBody(supportedCount: missing.count), secondary: true)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.none.detail")
            line([synchronousButton(FirstRunCopy.lookAgain, id: "scope.firstRun.lookAgain") { [weak self] in self?.controller.lookAgainForTools() }])
        }
        for tool in tools { firstRunCard(tool) }
        if !missing.isEmpty, !tools.isEmpty || controller.firstRunPresenceDone {
            let names = missing.map { Self.toolName($0).value(language) }
            let summary = synchronousButton(FirstRunCopy.notFound(names: names), id: "scope.firstRun.notFound") { [weak self] in
                guard let self else { return }
                self.notFoundExpanded.toggle(); self.render()
            }
            summary.isBordered = false; summary.alignment = .left
            summary.attributedTitle = NSAttributedString(string: summary.title, attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.secondaryLabelColor])
            line([summary])
            if notFoundExpanded {
                label(FirstRunCopy.notFoundOpen, secondary: true)
                label(.init(names.joined(separator: ", "), names.joined(separator: "、")), secondary: true)
                arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.notFound.names")
            }
        }
        if let block = controller.firstRunDoneBlock, block == .chooseOne {
            label(FirstRunCopy.needOne)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.pickOne")
        }
        // The three former small-print paragraphs in one (FR-9-11).
        let smallPrint = FirstRunCopy.smallPrint
        if let afterDone = controller.facts?.firstRunUsage?.afterDone {
            label(SettingsText(afterDone.en + " " + smallPrint.english, afterDone.zh + " · " + smallPrint.chinese), secondary: true)
        } else {
            label(smallPrint, secondary: true)
        }
        arrangedSubviews.last?.setAccessibilityIdentifier("scope.firstRun.import")
        updateScanTimer()
    }
    /// The page counts seconds (the reader's wait, each tool's 15) while the scan is not settled; one timer step re-renders it.
    private func updateScanTimer() {
        let running = !controller.firstRunScanSettled
        if running, scanTimer == nil {
            scanTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
                MainActor.assumeIsolated {
                    guard let self, self.observer != nil else { timer.invalidate(); return }
                    self.controller.firstRunTick()
                }
            }
        } else if !running {
            scanTimer?.invalidate(); scanTimer = nil
        }
    }
    /// Width of the right-hand column of a card: the readings, or Allow and Later.
    private static let cardRightWidth: CGFloat = 136, cardInset: CGFloat = 12, cardSpacing: CGFloat = 10
    private static func readingColour(_ percent: Int) -> NSColor {
        if percent >= 50 { return NSColor(srgbRed: 0.50, green: 0.83, blue: 0.72, alpha: 1) }
        if percent >= 25 { return NSColor(srgbRed: 0.91, green: 0.78, blue: 0.35, alpha: 1) }
        return NSColor(srgbRed: 0.95, green: 0.45, blue: 0.40, alpha: 1)
    }
    private func readingField(_ reading: FirstRunReading, tool: String) -> NSTextField {
        let name = FirstRunCopy.window(reading.kind).value(language), value = FirstRunCopy.left(reading.percent).value(language)
        let text = NSMutableAttributedString(string: name + "  ", attributes: [.font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular), .foregroundColor: NSColor.secondaryLabelColor])
        text.append(NSAttributedString(string: value, attributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), .foregroundColor: Self.readingColour(reading.percent)]))
        let field = NSTextField(labelWithAttributedString: text)
        field.alignment = .right
        field.setAccessibilityIdentifier("scope.firstRun.reading." + tool + "." + (reading.kind == .fiveHour ? "fiveHour" : "weekly"))
        field.setAccessibilityLabel(name + " " + value)
        return field
    }
    /// One tool as a first-run card (FR-9-11). Settings keeps its own compact row (`toolRow`).
    private func firstRunCard(_ tool: FirstRunTool) {
        let id = tool.tool, prefix = "scope.firstRun."
        let box = synchronousButton(.init("", ""), id: prefix + "tool." + id, enabled: controller.canMutate && tool.canRead) { [weak self] in
            guard let self else { return }
            self.controller.chooseFirstRunTool(id, chosen: !self.controller.isFirstRunToolChosen(id))
        }
        // Before the reader's rows exist the row is the local presence check: ticked as it will be, but not yet changeable.
        box.setButtonType(.switch); box.title = ""; box.state = controller.isFirstRunToolChosen(id) || controller.facts == nil ? .on : .off
        box.setAccessibilityLabel(Self.toolName(id).value(language))
        box.translatesAutoresizingMaskIntoConstraints = false
        box.widthAnchor.constraint(equalToConstant: Self.boxWidth).isActive = true
        let mark = markView(id)
        let name = NSTextField(labelWithString: Self.toolName(id).value(language))
        name.font = .systemFont(ofSize: 14, weight: .semibold)
        name.setAccessibilityIdentifier(prefix + "name." + id)
        let column = NSStackView(views: [name]); column.orientation = .vertical; column.alignment = .leading; column.spacing = 3
        func line(_ text: SettingsText, id lineID: String, color: NSColor = .secondaryLabelColor) {
            let field = NSTextField(wrappingLabelWithString: text.value(language))
            field.font = .systemFont(ofSize: 12); field.textColor = color
            field.lineBreakMode = .byWordWrapping; field.maximumNumberOfLines = 0
            field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            field.setAccessibilityIdentifier(lineID)
            column.addArrangedSubview(field); wrappingLabels.append(field)
            field.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        }
        // Owner 11-12: each row shows its own step, so a slow tool never holds the others back.
        let status = controller.firstRunToolStatus(id)
        switch status {
        case .finding: line(FirstRunCopy.finding, id: prefix + "reads." + id)
        case .waitingForEngine: line(FirstRunCopy.waitingForReader, id: prefix + "reads." + id)
        case .reading: line(FirstRunCopy.reading, id: prefix + "reads." + id)
        case .slowReading(let seconds): line(FirstRunCopy.readingSlow(seconds), id: prefix + "reads." + id)
        case .couldNotRead: line(FirstRunCopy.couldNotRead, id: prefix + "status." + id, color: UIToken.hintNormal)
        case .notRead: line(FirstRunCopy.notRead, id: prefix + "reads." + id)
        case .notSaved: line(FirstRunCopy.notSaved, id: prefix + "status." + id, color: UIToken.hintNormal)
        case .read, .readAfterDone, .signInNeeded, .unsupportedLogin, .notReadable:
            // An unsupported login is not read at all, so its card says only why (D52). A supported tool
            // that is merely signed out still says what happens once the user signs in.
            if tool.detected, tool.block != .unsupportedLogin, !tool.scopes.isEmpty, let reads = FirstRunCopy.readsLine(tool) {
                line(reads, id: prefix + "reads." + id)
            }
            if let block = tool.block {
                line(Self.blockLine(block, tool: id), id: prefix + "status." + id, color: UIToken.hintNormal)
            } else if tool.detected, !tool.canRead {
                // Only browser-session or unrecognised paths: never describe a read that will not happen.
                line(Self.unreadableLine, id: prefix + "status." + id)
            }
        }
        // D90 / FR-9-05: first run keeps its single consent; a detected key-only tool says where a key can be added later.
        if ReaderKeyProvider(rawValue: id) != nil, tool.detected { line(Self.firstRunKeyLine, id: prefix + "keylater." + id) }
        if let history = controller.facts?.firstRunUsage?.toolHistory[id] {
            line(SettingsText(history.en, history.zh), id: prefix + "history." + id)
        }
        // D87 slice 8: what the tool still needs, from the same table as the Subscriptions rows (the card replaced toolRow here).
        // The Keychain prompt is already said by the row's own keychain line above: say it once.
        let saidKeychain = tool.promptsKeychain && tool.detected && tool.block != .unsupportedLogin && !tool.scopes.isEmpty
            && [.read, .readAfterDone, .signInNeeded, .unsupportedLogin, .notReadable].contains(status)
        if tool.detected, tool.block == nil {
            let pre = SubscriptionRowModel.prerequisite(tool: tool, name: Self.toolName(id).english,
                                                        facts: controller.toolRowFacts[id], keyEntryAvailable: readerKeys != nil)
            if !(saidKeychain && !pre.needsAttention && pre.text.english == SubscriptionRowModel.keychainPromptLine.english) {
                line(pre.text, id: prefix + "prereq." + id, color: pre.needsAttention ? UIToken.hintNotice : .secondaryLabelColor)
            }
        }
        // G3-155: ZCode's QR-code sign-in is its own choice, off until ticked; the tool's box never allows it.
        if let optIn = controller.firstRunOptIn(forTool: id) {
            let optInTitle = optIn.scope == OpenCodeStoredKey.scope ? Self.openCodeStoreOptInTitle : Self.zcodeOptInTitle
            let optInBox = synchronousButton(optInTitle, id: prefix + "optin." + id, enabled: controller.canMutate) { [weak self] in
                guard let self else { return }
                self.controller.chooseFirstRunOptIn(optIn.scope, chosen: !self.controller.isFirstRunOptInChosen(optIn.scope))
            }
            optInBox.setButtonType(.switch); optInBox.state = controller.isFirstRunOptInChosen(optIn.scope) ? .on : .off
            // The promise wraps inside the card column like the lines above: one title-wide line drags the
            // column and the wrapped status line above it never settles its height (the G345 "cut off").
            optInBox.translatesAutoresizingMaskIntoConstraints = false
            optInBox.font = .systemFont(ofSize: 12); optInBox.lineBreakMode = .byWordWrapping
            optInBox.cell?.truncatesLastVisibleLine = false; optInBox.cell?.wraps = true
            optInBox.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            optInBox.setAccessibilityLabel(optInTitle.value(language))
            // Add the box to the column before pinning it to the column: activating a constraint between views that
            // share no ancestor raises an NSException (PR #1153 abort in G3153FirstRunDefaultsTests).
            column.addArrangedSubview(optInBox); wrappingButtons.append(optInBox)
            optInBox.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        }
        // D564: new installs see the default-on Codex saved sign-in on the consent page.
        if id == "codex", controller.codexSavedLoginScope?.defaultCheck == true {
            line(Self.codexSavedLoginFirstRunLine, id: prefix + "savedlogin." + id)
        }
        let right = NSStackView(); right.orientation = .vertical; right.alignment = .trailing; right.spacing = 2
        right.translatesAutoresizingMaskIntoConstraints = false
        right.widthAnchor.constraint(equalToConstant: Self.cardRightWidth).isActive = true
        if id == "claude", controller.firstRunKeychainChoiceOpen {
            // D41: Allow is the consent (the engine's foreground read follows it); Later asks nothing now.
            let allow = button(FirstRunCopy.allow, id: prefix + "keychain.allow", enabled: controller.canMutate) { [weak self] in await self?.controller.allowKeychain() }
            let later = synchronousButton(FirstRunCopy.later, id: prefix + "keychain.later", enabled: controller.canMutate) { [weak self] in self?.controller.chooseKeychainLater() }
            let choice = NSStackView(views: [allow, later]); choice.orientation = .horizontal; choice.spacing = 6
            right.addArrangedSubview(choice)
        } else if status == .couldNotRead {
            right.addArrangedSubview(synchronousButton(FirstRunCopy.retry, id: prefix + "tryAgain." + id) { [weak self] in self?.controller.retryFirstRunTool(id) })
        } else {
            for reading in controller.firstRunReadings(forTool: id) { right.addArrangedSubview(readingField(reading, tool: id)) }
        }
        let card = NSStackView(views: [box, mark, column, right])
        card.orientation = .horizontal; card.alignment = .centerY; card.spacing = Self.cardSpacing
        card.edgeInsets = NSEdgeInsets(top: Self.cardInset, left: Self.cardInset, bottom: Self.cardInset, right: Self.cardInset)
        card.wantsLayer = true; card.layer?.cornerRadius = 10; card.layer?.borderWidth = 1
        card.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.06).cgColor
        card.layer?.borderColor = NSColor.white.withAlphaComponent(0.09).cgColor
        card.setAccessibilityIdentifier(prefix + "row." + id)
        addArrangedSubview(card)
        card.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        column.widthAnchor.constraint(equalTo: card.widthAnchor,
            constant: -(2 * Self.cardInset + Self.boxWidth + Self.markSize + Self.cardRightWidth + 3 * Self.cardSpacing)).isActive = true
    }
    private func separator() {
        let line = NSBox(); line.boxType = .separator
        addArrangedSubview(line)
        line.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
    }
    private static let markSize: CGFloat = 20, boxWidth: CGFloat = 18
    /// One tool, as the first-run list shows it. In Settings (`settings`) the box is the tool's current reading
    /// state, and changing it asks for the same confirmation a path change does; the row ids differ only by prefix.
    private func toolRow(_ tool: FirstRunTool, settings: Bool = false) {
        let id = tool.tool
        let prefix = settings ? "scope.settings." : "scope.firstRun."
        let isOn = settings ? controller.isToolReading(id) : controller.isFirstRunToolChosen(id)
        let box = synchronousButton(.init("", ""), id: prefix + "tool." + id, enabled: controller.canMutate && tool.canRead) { [weak self] in
            guard let self else { return }
            if settings { self.controller.requestToolChoice(id, on: !self.controller.isToolReading(id)) }
            else { self.controller.chooseFirstRunTool(id, chosen: !self.controller.isFirstRunToolChosen(id)) }
        }
        box.setButtonType(.switch); box.title = ""; box.state = isOn ? .on : .off
        box.setAccessibilityLabel(Self.toolName(id).value(language))
        box.translatesAutoresizingMaskIntoConstraints = false
        box.widthAnchor.constraint(equalToConstant: Self.boxWidth).isActive = true
        let mark = markView(id)
        let name = NSTextField(labelWithString: Self.toolName(id).value(language))
        name.font = .systemFont(ofSize: 14, weight: .semibold)
        name.setAccessibilityIdentifier(prefix + "name." + id)
        let tag = NSTextField(labelWithString: Self.presenceTag(tool).value(language))
        tag.font = .systemFont(ofSize: 11); tag.textColor = .secondaryLabelColor
        let title = NSStackView(views: [name, tag]); title.orientation = .horizontal; title.alignment = .firstBaseline; title.spacing = 8
        let column = NSStackView(views: [title]); column.orientation = .vertical; column.alignment = .leading; column.spacing = 3
        func line(_ text: SettingsText, id lineID: String, color: NSColor = .secondaryLabelColor) {
            let field = NSTextField(wrappingLabelWithString: text.value(language))
            field.font = .systemFont(ofSize: 12); field.textColor = color
            field.lineBreakMode = .byWordWrapping; field.maximumNumberOfLines = 0
            field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            field.setAccessibilityIdentifier(lineID)
            column.addArrangedSubview(field); wrappingLabels.append(field)
            field.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        }
        if settings {
            for route in controller.facts?.readerRoutes ?? [] where route.scope.hasPrefix(id + ".") {
                line(Self.routeDiagnosticLine(route), id: prefix + "route." + route.scope + "." + route.route)
            }
        }
        // An unsupported login is not read at all, so its row says only why (D52). A supported tool
        // that is merely signed out still says what will be read once the user signs in.
        if tool.detected, tool.block != .unsupportedLogin, !tool.scopes.isEmpty { line(Self.readLine(tool), id: prefix + "reads." + id) }
        // #3135: an API account has nothing to install, so it offers its key field also while nothing detects it.
        let takesKeyHere = tool.detected || ReaderKeyProvider(rawValue: id)?.isAPIAccount == true
        if !tool.detected, !(settings && takesKeyHere && readerKeys != nil) {
            line(SettingsText("Not installed. ModelPlan reads it once it is installed on this Mac and you turn it on here.",
                              "未安装。安装到这台 Mac 后，可在这里打开，ModelPlan 才会读取。"), id: prefix + "status." + id, color: UIToken.hintNormal)
        }
        // D90: in Settings a detected key-only tool carries the optional key entry on its own row.
        let keyEntry: ReaderKeyEntryView? = {
            guard settings, takesKeyHere, let provider = ReaderKeyProvider(rawValue: id), let section = readerKeySection() else { return nil }
            return section.inlineEntry(for: provider)
        }()
        var keyMissingShown = false
        if let block = tool.block {
            line(Self.blockLine(block, tool: id), id: prefix + "status." + id, color: UIToken.hintNormal)
        } else if tool.detected, tool.keyMissing, let missing = Self.keyMissingLine(tool, keyEntry: keyEntry != nil) {
            line(missing, id: prefix + "status." + id, color: UIToken.hintNormal); keyMissingShown = true
        } else if tool.detected, !tool.canRead {
            // Only browser-session or unrecognised paths: never describe a read that will not happen.
            line(Self.unreadableLine, id: prefix + "status." + id)
        }
        if let provider = ReaderKeyProvider(rawValue: id), takesKeyHere {
            if let keyEntry {
                // D90 / SET-9-41: a detected key-only tool that is not being read says why and offers the one
                // optional key entry right here; an entered key wins over a detected one (owner 2026-11-14).
                // A saved key with reading off is not "no key found" (GLMREV Q2): say reading is off instead.
                if !controller.isToolReading(id) {
                    if keyEntry.entry.status.foundInKeychain {
                        // The entry's own line says that a key was found and offers it.
                    } else if keyEntry.entry.status.present {
                        line(Self.keySavedReadingOffLine(id), id: prefix + "nokey." + id, color: UIToken.hintNormal)
                    } else if !keyMissingShown {
                        line(Self.noKeyLine(provider), id: prefix + "nokey." + id, color: UIToken.hintNormal)
                    }
                }
                column.addArrangedSubview(keyEntry)
            } else if !settings, tool.detected {
                line(Self.firstRunKeyLine, id: prefix + "keylater." + id)
            }
        }
        if settings, !takesKeyHere, let provider = ReaderKeyProvider(rawValue: id),
           let note = keySection?.removalNote(for: provider) {
            column.addArrangedSubview(note)
        }
        if settings, tool.detected, controller.openCodeAPIKeyOffer(forTool: id) != nil {
            let allow = synchronousButton(.init("Allow API key reading…", "允许读取 API 密钥…"),
                id: prefix + "apiKey.allow." + id, enabled: controller.canMutate) { [weak self] in
                    self?.controller.requestOpenCodeAPIKey(forTool: id)
                }
            column.addArrangedSubview(allow)
        }
        // D529: a row that cannot read for want of a key, while OpenCode's own store has one, offers to read it (once).
        if settings, tool.detected, controller.openCodeStoredKeyOffer(forTool: id) != nil {
            line(Self.openCodeStoreOfferLine, id: prefix + "storedKey." + id, color: UIToken.hintNotice)
            let allow = synchronousButton(Self.openCodeStoreOfferButton, id: prefix + "storedKey.allow." + id, enabled: controller.canMutate) { [weak self] in
                self?.controller.requestOpenCodeStoredKey(forTool: id, allow: true)
            }
            let decline = synchronousButton(Self.openCodeStoreDeclineButton, id: prefix + "storedKey.deny." + id, enabled: controller.canMutate) { [weak self] in
                self?.controller.requestOpenCodeStoredKey(forTool: id, allow: false)
            }
            let offer = NSStackView(views: [allow, decline]); offer.orientation = .horizontal; offer.spacing = 6
            column.addArrangedSubview(offer)
        }
        // D87 slice 8: what the tool still needs, from the same table as the Subscriptions rows.
        if !settings, tool.detected, tool.block == nil {
            let pre = SubscriptionRowModel.prerequisite(tool: tool, name: Self.toolName(id).english,
                                                        facts: controller.toolRowFacts[id], keyEntryAvailable: readerKeys != nil)
            line(pre.text, id: prefix + "prereq." + id, color: pre.needsAttention ? UIToken.hintNotice : .secondaryLabelColor)
        }
        // b8-owner-30: a row that reads but never decided its local history says so and offers it right here.
        if settings, tool.detected, controller.undecidedHistoryScope(forTool: id) != nil {
            line(Self.historyOfferLine, id: prefix + "history." + id, color: UIToken.hintNotice)
            let offer = synchronousButton(Self.historyOfferButton, id: prefix + "history.allow." + id, enabled: controller.canMutate) { [weak self] in
                self?.controller.requestAllowHistory(forTool: id)
            }
            column.addArrangedSubview(offer)
        }
        let row = NSStackView(views: [box, mark, column]); row.orientation = .horizontal; row.alignment = .top; row.spacing = 10
        row.setAccessibilityIdentifier(prefix + "row." + id)
        addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        column.widthAnchor.constraint(equalTo: row.widthAnchor, constant: -(Self.boxWidth + Self.markSize + 2 * row.spacing)).isActive = true
    }
    /// The vendor's own mark, drawn in the label colour like the rest of the page; two letters
    /// when no checked mark is available (as on the Quota Gauges, G3-32).
    private func markView(_ tool: String) -> NSView {
        Self.markView(tool, image: markImage?(tool), tint: look?.color(.name) ?? .labelColor)
    }
    /// The mark a row draws: the app's artwork, or two letters where there is none. The paused rows' capture draws it too.
    static func markView(_ tool: String, image: NSImage?, tint: NSColor = .labelColor) -> NSView {
        let view: NSView
        if let image {
            // A template mark follows the label colour; a coloured one keeps its own colours.
            let imageView = NSImageView(image: image); imageView.imageScaling = .scaleProportionallyUpOrDown
            imageView.contentTintColor = image.isTemplate ? tint : nil
            view = imageView
        } else {
            let letters = NSTextField(labelWithString: String(toolName(tool).english.prefix(2)))
            letters.font = .systemFont(ofSize: 10, weight: .semibold); letters.alignment = .center
            letters.textColor = .secondaryLabelColor
            view = letters
        }
        view.setAccessibilityElement(false); view.setAccessibilityIdentifier("scope.mark." + tool)
        view.translatesAutoresizingMaskIntoConstraints = false
        view.widthAnchor.constraint(equalToConstant: markSize).isActive = true
        view.heightAnchor.constraint(equalToConstant: markSize).isActive = true
        return view
    }
    /// Display names follow the engine's row titles. Public for the cockpit's detection list (b8-owner-55).
    public static func toolName(_ tool: String) -> SettingsText {
        for provider in GeneratedProviders.catalogue.providers where provider.firstRunTitle {
            if provider.id == tool { return SettingsText(provider.en, provider.zh) }
            if let name = provider.displayAliases?[tool] { return SettingsText(name, name) }
        }
        return .init("Other tool", "其他工具")
    }
    /// G3-105: presence is what the engine detects, so say what was found. OpenCode installed is not an
    /// OpenCode Go subscription; D230: the engine reports the OpenCode Go account path as detected only when
    /// OpenCode's key store has an opencode-go entry (or OPENCODE_API_KEY is set).
    static func presenceTag(_ tool: FirstRunTool) -> SettingsText {
        guard tool.detected else { return .init("Not detected on this Mac", "本机未检测到") }
        if tool.tool == "opencodego", !hasOpenCodeGoSubscription(tool) {
            return .init("OpenCode installed · no OpenCode Go subscription found", "OpenCode 已安装 · 未找到 OpenCode Go 订阅")
        }
        return .init("Detected on this Mac", "本机已检测到")
    }
    static func hasOpenCodeGoSubscription(_ tool: FirstRunTool) -> Bool { ToolKeyLines.hasOpenCodeGoSubscription(tool) }
    /// G3-105 / #954 / D90: see `ToolKeyLines.keyMissingLine` (nonisolated, so the row model can use it too).
    static func keyMissingLine(_ tool: FirstRunTool, keyEntry: Bool = false) -> SettingsText? { ToolKeyLines.keyMissingLine(tool, keyEntry: keyEntry) }
    private static func firstRunDisclosure(_ id: String, authFile: String = "", host: String = "") -> SettingsText {
        let copy = GeneratedProviders.catalogue.providers.first { $0.id == id }!.firstRunDisclosure!
        func resolve(_ value: String) -> String {
            value.replacingOccurrences(of: "{authFile}", with: authFile).replacingOccurrences(of: "{host}", with: host)
        }
        return .init(resolve(copy.en), resolve(copy.zh))
    }
    /// G3-155 (D369): ZCode's QR-code / OAuth sign-in, a read of the saved login; off until ticked. The promise is the D369
    /// one: read-only, on this Mac, nothing uploaded (the account request goes to Z.ai's own usage endpoint with that login).
    /// b8-owner-37: the tick also allows the sign-in's Keychain read (D380), so the line says macOS may ask once.
    static let zcodeOptInTitle = firstRunDisclosure("zai")
    /// D529: OpenCode's stored OpenCode Go key, read only with this consent, in memory for the quota request, never kept.
    /// macrevb-1388-8: the copy names where the key goes (OpenCode's own usage endpoint, opencode.ai) instead of promising
    /// that nothing leaves the Mac.
    static let openCodeStoreTitle = SettingsText("OpenCode Go · Read the key OpenCode saved (sent only to opencode.ai to look up quota; never stored)",
                                                 "OpenCode Go · 读取 OpenCode 已保存的密钥（只发送给 opencode.ai 查询额度，不保存）")
    static let openCodeStoreOptInTitle = firstRunDisclosure("opencodego")
    static let openCodeStoreOfferLine = SettingsText("OpenCode has an OpenCode Go key saved. ModelPlan reads it only if you allow it, sends it only to opencode.ai to look up quota, and never stores it.",
                                                     "OpenCode 里保存了 OpenCode Go 密钥。只有你允许后 ModelPlan 才会读取，只发送给 opencode.ai 查询额度，不会保存。")
    static let openCodeStoreOfferButton = SettingsText("Read the key OpenCode saved…", "读取 OpenCode 已保存的密钥…")
    static let openCodeStoreDeclineButton = SettingsText("Don't read it", "不读取")
    /// b9-owner-105: the D35-revised wording for Codex's saved sign-in (own checkbox, off until ticked).
    static let codexSavedLoginTitle = SettingsText("Codex \u{00B7} Read Codex's saved sign-in (\(CodexSavedLogin.authFile), read-only) to ask \(CodexSavedLogin.host) for usage and banked resets; never refreshed, stored or sent elsewhere",
                                                   "Codex \u{00B7} 读取 Codex 已保存的登录（\(CodexSavedLogin.authFile)，只读）向 \(CodexSavedLogin.host) 查询用量和额外重置次数；不刷新、不保存、不发往别处")
    /// D564: the one-time Settings notice and the first-run line for the default-on Codex saved sign-in.
    static let codexSavedLoginNotice = SettingsText("ModelPlan now reads Codex's saved sign-in (\(CodexSavedLogin.authFile), read-only) and sends it only to \(CodexSavedLogin.host) to look up usage. You can turn it off here at any time.",
                                                    "ModelPlan 现在会读取 Codex 已保存的登录（\(CodexSavedLogin.authFile)，只读），仅发往 \(CodexSavedLogin.host) 查询用量。可随时在此关闭。")
    static let codexSavedLoginFirstRunLine = firstRunDisclosure("codex", authFile: CodexSavedLogin.authFile, host: CodexSavedLogin.host)
    static let historyOfferLine = SettingsText("Local history is not being read, so this tool's usage tab and 7/30-day views stay empty.",
                                               "本机历史记录尚未读取，所以这个工具的用量页和 7/30 天视图是空的。")
    static let historyOfferButton = SettingsText("Also read its local history…", "同时读取它的本机历史记录…")
    static let unreadableLine = SettingsText("ModelPlan can't read this tool's sign-in on this Mac yet.", "暂不支持读取这个工具在本机的登录。")
    private static let noKeychain = SettingsText(" No Keychain prompt.", "不会弹出钥匙串授权。")
    private static let mayAskKeychain = SettingsText(" macOS may ask once for Keychain access; choose \u{201C}Always Allow\u{201D}.",
                                                     "macOS 可能会询问一次钥匙串权限，请选“始终允许”。")
    /// One plain line per tool: what is read, then whether macOS may ask for the Keychain. The
    /// Keychain part follows the paths' access class (D61), not the vendor.
    static func readLine(_ tool: FirstRunTool) -> SettingsText {
        let base: SettingsText
        if let disclosure = GeneratedProviders.catalogue.providers.first(where: { $0.id == tool.tool })?.readDisclosure {
            base = .init(disclosure.en, disclosure.zh)
        } else {
            var english: [String] = [], chinese: [String] = []
            let routes = Set(tool.routes.map(\.rawValue))
            if routes.contains("saved_login_api") { english.append("the sign-in it saved on this Mac"); chinese.append("它在本机保存的登录") }
            if routes.contains("runtime_rpc") { english.append("usage from its own runtime"); chinese.append("它自带运行时提供的用量") }
            if routes.contains("api_key_api") { english.append("the API key you configured for it"); chinese.append("你为它配置的接口密钥") }
            if routes.contains("local_log") || routes.contains("local_sqlite") { english.append("its local history"); chinese.append("本机历史记录") }
            base = english.isEmpty ? .init("Reads its usage on this Mac.", "读取它在本机的用量。")
                : .init("Reads " + english.joined(separator: " and ") + ".", "读取" + chinese.joined(separator: "和") + "。")
        }
        let keychain = tool.promptsKeychain ? mayAskKeychain : noKeychain
        return .init(base.english + keychain.english, base.chinese + keychain.chinese)
    }
    /// Honest status for a detected key-only tool that is not being read: no key was found.
    static func noKeyLine(_ provider: ReaderKeyProvider) -> SettingsText {
        switch provider {
        case .zai: return .init("No GLM key found, so it is not read yet. Sign in to ZCode, or add a key below.",
                                "没有找到 GLM 密钥，所以暂未读取。请在 ZCode 里登录，或在下面添加密钥。")
        case .opencodego: return .init("No OpenCode Go key found, so it is not read yet. Set OPENCODE_API_KEY, or add a key below.",
                                       "没有找到 OpenCode Go 密钥，所以暂未读取。请设置 OPENCODE_API_KEY 环境变量，或在下面添加密钥。")
        case .deepseek: return .init("No DeepSeek API key found, so it is not read yet. Add a key below, or set DEEPSEEK_API_KEY.",
                                     "没有找到 DeepSeek API 密钥，所以暂未读取。请在下面添加密钥，或设置 DEEPSEEK_API_KEY 环境变量。")
        }
    }
    /// A key is saved but the tool's reading is off (switched off, or the grant after Save failed).
    static func keySavedReadingOffLine(_ tool: String) -> SettingsText {
        let name = toolName(tool)
        return .init("A key is saved, but reading " + name.english + " is off. Turn it on to read it.",
                     "已保存密钥，但 " + name.chinese + " 的读取已关闭。打开后才会读取。")
    }
    static let firstRunKeyLine = SettingsText("If no key is found on this Mac, you can add one later in Settings › Subscriptions.",
                                              "如果本机上没有找到密钥，之后可在 设置 › 订阅 中添加。")
    static func blockLine(_ block: ScopeToolBlock, tool: String) -> SettingsText {
        let name = toolName(tool)
        switch block {
        case .notSignedIn:
            // One sentence pair with the engine rows (rows.NotSignedInText): first run, Settings and the menu agree.
            return .init("Not signed in to " + name.english + ". ModelPlan reads it after you sign in.",
                         "未登录 " + name.chinese + "。登录后会自动读取。")
        case .unsupportedLogin where ["zai", "zcode", "glm"].contains(tool):
            // Owner 11-22: the pasted-key route still reads the quota (the row's "Paste key…" opens the D90 field).
            return ReaderCauseTable.zcodeUnreadable.reason
        case .unsupportedLogin:
            // G3-155: ZCode's QR-code sign-in is readable behind its own opt-in (D369); this says only that no readable
            // sign-in was found, never "unsupported".
            if tool == "zai" {
                return .init("No readable GLM sign-in found in ZCode, so nothing is read.",
                             "没有在 ZCode 里找到可读取的 GLM 登录，因此不读取。")
            }
            return .init("Signed in with an account ModelPlan cannot read yet, so nothing is read.",
                         "这种账号登录方式暂不支持读取，因此不读取。")
        }
    }
    /// D380: the same words as the engine row (rows.ZCodeKeychainText); a test pins them.
    public static let zcodeKeychainLine = SettingsText(
        "ZCode may keep its sign-in key in the Keychain. Allow ModelPlan to read it in Settings; when macOS asks, choose Always Allow.",
        "ZCode 的登录密钥可能保存在钥匙串中。请在设置中允许 ModelPlan 读取；macOS 询问时请选择“始终允许”。")
    public static let cleanupPendingLine = SettingsText(
        "Permission cleanup is pending. Check current permissions to follow progress.", "权限清理尚未完成，可检查当前权限查看进度。")
    private func keychainAllowButton() -> ScopeConsentButton {
        button(.init("Allow reading", "允许读取"), id: "scope.keychain.allow", enabled: controller.canMutate) { [weak self] in await self?.controller.allowKeychain() }
    }
    private func render() {
        for button in buttons {
            (button as? ScopeConsentButton)?.retire(); (button as? ConnectionButton)?.retire()
        }
        buttons = []
        rowsView?.retire(); rowsView = nil
        for view in arrangedSubviews { removeArrangedSubview(view); view.removeFromSuperview() }
        wrappingLabels = []
        wrappingButtons = []; wrappingButtonHeights = [:]
        if let keySection, controller.rowsRevision != keyStatusRowsRevision {
            keyStatusRowsRevision = controller.rowsRevision; keySection.refreshStatus()
        }
        if firstRun { renderFirstRunChooser(); return }
        let rowsMode = compactTools && rowsContext != nil
        if rowsMode, let context = rowsContext { renderSubscriptionRows(context); gap() }
        // D371: in Settings the reading permission, the two tool plugins and the read paths are rows (name and note on the
        // left, the button on the right, a thin line between), under one heading. The first-run page keeps its own layout.
        if rowsMode { label(.init("Read access and tool plugins", "读取和工具插件"), heading: true) }
        else {
            label(.init("Reading permissions", "读取权限"), heading: true)
            label(Self.activityDisclosure, secondary: true)
        }
        if controller.needsKeychainAccess && !rowsMode {
            label(.init("Keychain access needed to read Claude Code", "需要允许读取钥匙串"))
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.keychain.needed")
            line([keychainAllowButton()])
        }
        if controller.needsZCodeKeychainAccess {
            // D380: one sentence with the engine row (rows.ZCodeKeychainText), including the "Always Allow" hint.
            label(Self.zcodeKeychainLine)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.keychain.zcode.needed")
            line([button(.init("Allow reading", "允许读取"), id: "scope.keychain.zcode.allow", enabled: controller.canMutate) { [weak self] in await self?.controller.allowKeychain(tool: "zai") }])
        }
        if controller.codexSavedLoginNoticePending {
            // D564: one-time notice for the default-on Codex saved sign-in; either answer records a choice.
            label(Self.codexSavedLoginNotice)
            arrangedSubviews.last?.setAccessibilityIdentifier("scope.notice.codexSavedLogin")
            line([button(.init("Keep on", "保持开启"), id: "scope.notice.codexSavedLogin.keep", enabled: controller.canMutate) { [weak self] in await self?.controller.keepCodexSavedLogin() },
                  synchronousButton(.init("Turn off", "关闭"), id: "scope.notice.codexSavedLogin.off", enabled: controller.canMutate) { [weak self] in self?.controller.turnOffCodexSavedLogin() }])
        }
        switch controller.notice {
        case .none: break
        case .outcomeUnknown: label(.init("The change outcome is unknown. Check current permissions before trying again.", "这次变更结果未知，请先检查当前权限，再决定是否重试。"))
        case .committedAwaitingFacts: label(.init("The engine recorded the change. Check current permissions to verify its visible result.", "引擎已记录变更，请检查当前权限核验显示结果。"))
        case .requestFailed: label(.init("The request could not finish. Check the engine connection and current permissions.", "请求未能完成，请检查引擎连接和当前权限。"))
        case .checking: label(.init("Checking current permissions…", "正在检查当前权限…"))
        case .waitingForFacts: label(.init("Waiting for current permission facts. No change has been assumed.", "等待当前权限信息；尚未假定变更成功。"))
        case .cleanupPending: label(Self.cleanupPendingLine)
        }
        let inspect = button(.init("Check current permissions", "检查当前权限"), id: "scope.inspect", enabled: controller.canInspect) { [weak self] in await self?.controller.inspectConsent() }
        if firstRun { line([inspect]) }
        else {
            let diagnostics = button(.init("Request sanitized diagnostics", "获取脱敏诊断"), id: "scope.diagnostics", enabled: controller.canRequestDiagnostics) { [weak self] in await self?.controller.requestDiagnostics() }
            if rowsMode {
                settingsRow(.init("Reading permissions", "读取权限"), note: Self.activityDisclosure, buttons: [inspect, diagnostics], id: "scope.row.permissions")
                if controller.needsKeychainAccess {
                    label(.init("Keychain access needed to read Claude Code", "需要允许读取钥匙串"))
                    arrangedSubviews.last?.setAccessibilityIdentifier("scope.keychain.needed")
                    line([keychainAllowButton()])
                }
            } else { line([inspect, diagnostics]) }
        }
        if !firstRun, let report = controller.diagnosticsPresentation { label(report, secondary: true) }
        // SET-9-20: Copy diagnostics belongs to About, not this consent surface.
        if !firstRun {
            let installTitle: SettingsText = SettingsText("Install…", "安装…")
            let codexTitle: SettingsText = rowsMode ? installTitle : SettingsText("Install Codex plugin…", "安装 Codex 插件…")
            let claudeTitle: SettingsText = rowsMode ? installTitle : SettingsText("Install Claude Code plugin…", "安装 Claude Code 插件…")
            let installCodex = synchronousButton(codexTitle, id: "scope.plugin.codex", enabled: controller.canRequestPlugin) { [weak self] in self?.controller.requestPluginInstall(.codex) }
            let installClaude = synchronousButton(claudeTitle, id: "scope.plugin.claude", enabled: controller.canRequestPlugin) { [weak self] in self?.controller.requestPluginInstall(.claudeCode) }
            if rowsMode {
                installCodex.setAccessibilityLabel(language == .english ? "Install Codex plugin" : "安装 Codex 插件")
                installClaude.setAccessibilityLabel(language == .english ? "Install Claude Code plugin" : "安装 Claude Code 插件")
                settingsRow(.init("Codex plugin", "Codex 插件"), note: SettingsText("See quota and the recommended tier inside Codex.", "在 Codex 里直接看额度和推荐档位。"),
                            buttons: [installCodex], id: "scope.row.plugin.codex")
                settingsRow(.init("Claude Code plugin", "Claude Code 插件"), note: SettingsText("See quota and the recommended tier inside Claude Code.", "在 Claude Code 里直接看额度和推荐档位。"),
                            buttons: [installClaude], id: "scope.row.plugin.claude")
            } else {
                gap()
                label(.init("Tool plugins", "工具插件"), heading: true)
                line([installCodex, installClaude])
            }
            switch controller.pluginPhase {
            case .idle: break
            case .confirmation(let id, let tool):
                let name = tool == .codex ? "Codex" : "Claude Code"
                label(.init("Confirm installing the plugin for " + name + "? This does not grant reading permissions.", "确认安装 " + name + " 插件？这不会授予读取权限。"))
                line([button(.init("Confirm plugin installation", "确认安装插件"), id: "scope.plugin.confirm") { [weak self] in await self?.controller.confirmPluginInstall(id) },
                      synchronousButton(.init("Cancel", "取消"), id: "scope.plugin.cancel") { [weak self] in self?.controller.cancelPluginConfirmation() }])
            case .sending: label(.init("Sending the plugin request…", "正在提交插件请求…"))
            case .unverified: label(.init("Could not confirm the plugin was installed. Check in that tool.", "确认不了装没装上，请在那个工具里看一下。"))
            case .result(let status):
                switch status {
                case .installed: label(.init("The plugin is installed. Check it in that tool.", "插件装好了，请在那个工具里看一下。"))
                case .planned: label(.init("Follow that tool's instructions to finish installing.", "按那个工具的说明完成安装。"))
                case .instructions: label(.init("Set up the plugin by hand in that tool.", "需要在那个工具里手动设置插件。"))
                case .failed: label(.init("The plugin installation did not finish. Check the target tool and try again.", "插件安装未完成，请检查目标工具后重试。"))
                case .unknown: label(.init("The plugin result is not recognized. Check the target tool.", "无法识别插件结果，请在目标工具中检查。"))
                }
            }
        }
        if !firstRun, !compactTools, let backend = readerKeys {
            gap()
            let section = keySection ?? ReaderKeySection(backend: backend, language: language)
            keySection = section
            addArrangedSubview(section)
            section.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        }
        gap()
        guard let facts = controller.facts else {
            label(.init("Permission details are not ready. Check the engine connection.", "权限信息尚未就绪，请检查引擎连接。")); return
        }
        if !controller.isMutationServiceReady {
            label(.init("Permission changes are unavailable. Check the engine connection and current permission details before trying again.", "权限变更暂不可用，请先检查引擎连接和当前权限信息，再决定是否重试。"))
        }
        switch controller.phase {
        case .sending: label(.init("Submitting the confirmed change…", "正在提交已确认的变更…"))
        case .waitingForFacts: label(.init("Current permissions still need verification. Use Check current permissions.", "当前权限仍需核验，请使用“检查当前权限”。"))
        default: break
        }
        if facts.scopes.isEmpty {
            label(.init("No saved or detected reading paths are available. Choose Check current permissions after connecting the engine.", "还没有已保存或已检测的读取路径，连接引擎后可点“检查当前权限”。"))
        }
        if compactTools {
            if !rowsMode {
                for (index, tool) in controller.settingsTools.enumerated() {
                    if index > 0 { separator() }
                    toolRow(tool, settings: true)
                }
                gap()
            }
            if !facts.scopes.isEmpty {
                let shortTitle: SettingsText = pathDetailsExpanded ? SettingsText("Hide", "收起") : SettingsText("Show", "展开")
                let longTitle: SettingsText = pathDetailsExpanded ? SettingsText("Hide reading paths", "收起读取路径") : SettingsText("Show reading paths and saved permissions", "展开读取路径与已保存权限")
                let toggle = synchronousButton(rowsMode ? shortTitle : longTitle, id: "scope.details.toggle") { [weak self] in
                    guard let self else { return }; self.setPathDetailsExpanded(!self.pathDetailsExpanded)
                }
                if rowsMode {
                    toggle.setAccessibilityLabel(pathDetailsExpanded ? SettingsWords.text("Hide reading paths", "收起读取路径", language)
                                                                     : SettingsWords.text("Show reading paths and saved permissions", "展开读取路径与已保存权限", language))
                    settingsRow(SettingsText("Reading paths and saved permissions", "读取路径与已保存权限"), note: nil, buttons: [toggle], id: "scope.row.paths")
                } else { line([toggle]) }
            }
        }
        for scope in facts.scopes where !compactTools || pathDetailsExpanded {
            let id = scope.scope
            let title = scopeTitle(scope)
            if let last = arrangedSubviews.last { setCustomSpacing(14, after: last) }
            label(title, heading: true)
            if scope.route == .savedLoginApi && buildSigning == .unsigned {
                label(.init("This needs the signed app.", "这种读取方式需要正式签名的应用。"))
            }
            // #3404: under the two sentences that say the path has nothing, nothing can be selected.
            var nothingToSelect = false
            if !scope.route.isKnown || scope.route == .knownUnknown {
                label(.init("This reading path is not recognized. Update the app or check the tool connection; Revoke and Forget remain available.", "尚不识别此读取路径。请更新应用或检查工具连接；仍可撤销或忘记已保存权限。"))
            } else if !scope.retired, !scope.detected, facts.scopes.contains(where: { $0.tool == scope.tool && $0.detected && !$0.retired }) {
                // The tool is on this Mac but this path has nothing to read (for example no OpenCode Go subscription key).
                label(.init("Nothing to read on this path: the tool is installed but no key for it was found. Saved permissions can still be revoked or forgotten.", "此读取路径还没有可读内容：已安装该工具，但没有找到对应的密钥；仍可撤销或忘记已保存权限。"))
                nothingToSelect = true
            } else if !scope.retired, !scope.detected, scope.state == .unset {
                // #3404: no saved choice and nothing here: it was never said to have been here.
                label(.init("Not detected on this Mac.", "本机未检测到。"))
                nothingToSelect = true
            } else if scope.retired || !scope.detected {
                label(.init("This tool is no longer detected. Saved permissions can still be revoked or forgotten.", "未检测到该工具；仍可撤销或忘记已保存权限。"))
            } else if scope.disabledReason != nil {
                label(.init("This path cannot be newly allowed under the engine's current policy. Existing permissions can still be revoked.", "引擎当前策略不允许新增授权；仍可撤销已有权限。"))
            }
            // G3-38 (owner D52): say why a detected tool has no reading, e.g. Claude Code signed out.
            if scope.detected, let block = controller.block(forTool: scope.tool) {
                label(Self.blockLine(block, tool: scope.tool))
                arrangedSubviews.last?.setAccessibilityIdentifier("scope.status." + id)
            }
            // D27: a standard reader is on by default; its row says so and its switch is on. With no saved choice and
            // nothing to select, no line asks for a choice, on by default or not; a saved choice is still said.
            if !(nothingToSelect && scope.state == .unset) {
                label(Self.pathStatus(controller, id: id, denied: scope.state == .denied), secondary: true)
            }
            let box: ConnectionButton
            if controller.isReading(id) {
                // Turning a reading path off is a confirmed revoke (the engine records the refusal).
                let switchable = controller.canMutate && scope.detected && !scope.retired && !scope.cleanupPending
                box = synchronousButton(.init("Read this path", "读取此路径"), id: "scope.allow." + id, enabled: switchable) { [weak self] in
                    self?.controller.requestRevoke(id)
                }
                box.setButtonType(.switch); box.state = .on
            } else {
                let selected = controller.selectedIDs.contains(id)
                box = synchronousButton(.init("Allow this path", "授权此读取路径"), id: "scope.allow." + id, enabled: controller.canChoose(id)) { [weak self] in
                    self?.controller.choose(id, selected: !selected)
                }
                box.setButtonType(.switch); box.state = selected ? .on : .off
            }
            // One line per path: the choice, then its saved-permission actions (Settings only).
            if firstRun { line([box]) }
            else {
                let saved = [synchronousButton(.init("Revoke this path…", "撤销此路径授权…"), id: "scope.revoke." + id, enabled: controller.canMutate) { [weak self] in self?.controller.requestRevoke(id) },
                             synchronousButton(.init("Forget saved permission…", "忘记已保存权限…"), id: "scope.forget." + id, enabled: controller.canMutate) { [weak self] in self?.controller.requestForget(id) }]
                if let look, !look.keepsSystemControls {
                    // The window's switch carries no title, so the choice is named beside it.
                    box.dress = .init(look: look, face: .toggle(language))
                    let name = NSTextField(labelWithString: box.title); look.dress(name, .name)
                    line([name, box])
                    line(saved)
                } else { line([box] + saved) }
            }
        }
        gap()
        if !compactTools || pathDetailsExpanded {
            line([synchronousButton(.init("Select all available paths", "全选可授权路径"), id: "scope.selectAll", enabled: controller.canMutate) { [weak self] in self?.controller.selectAll() },
                  synchronousButton(.init("Allow selected paths…", "授权所选路径…"), id: "scope.allowSelected", enabled: controller.canRequestAllow) { [weak self] in self?.controller.requestAllow() }])
        }
        if !rowsMode { renderConfirmation(facts) }
    }
    /// The existing confirmation for a pending change (Add, a tool choice, revoke, forget).
    private func renderConfirmation(_ facts: WireConsentFacts) {
        if case .confirmation(let confirmation) = controller.phase {
            let ids = Set(confirmation.intent.allowIDs + confirmation.intent.denyIDs + confirmation.intent.forgetIDs + confirmation.intent.stopHistoryIDs)
            switch (compactTools, confirmation.intent.mutation) {
            case (true, .choose), (true, .revokeTool):
                // A whole-tool change names the tool once, not each of its reading paths.
                var seen = Set<String>()
                for scope in facts.scopes where ids.contains(scope.scope) && seen.insert(scope.tool).inserted { label(Self.toolName(scope.tool)) }
            default:
                for scope in facts.scopes where ids.contains(scope.scope) { label(scopeTitle(scope)) }
            }
            switch confirmation.intent.mutation {
            case .allow: label(.init("Confirm the selected reading paths?", "确认授权所选读取路径？"))
            case .revoke: label(.init("Revoke this specific reading permission?", "撤销这一项读取授权？"))
            case .revokeTool: label(.init("Revoke reading permission for the entire tool?", "撤销此工具的全部读取授权？"))
            case .remove: label(.init("Remove this subscription?", "移除此订阅？"))
            case .forget: label(.init("Forget this saved decision and request cleanup?", "忘记这一项已保存的决定并请求清理？"))
            case .choose: label(.init("Save these reading choices?", "保存这些读取选择？"))
            }
            line([button(.init("Confirm", "确认"), id: "scope.confirm") { [weak self] in await self?.controller.confirm(confirmation.id) },
                  synchronousButton(.init("Cancel", "取消"), id: "scope.cancel") { [weak self] in self?.controller.cancelConfirmation() }])
        }
    }
    /// The one optional key area (created once and reused, so a re-render never clears what is being typed).
    private func readerKeySection() -> ReaderKeySection? {
        guard let backend = readerKeys else { return nil }
        let section = keySection ?? ReaderKeySection(backend: backend, language: language)
        section.look = look
        section.onPresenceChange = { [weak self] in self?.render() }
        // #3404: keep the field open where allowed and follow the row if it moves.
        section.onKeyRemoved = { [weak self] provider in
            self?.keyEntryOpen.insert(provider.rawValue); self?.removedKeyTools.insert(provider.rawValue)
        }
        keySection = section
        return section
    }
    /// D90 / SET-9-41 in the rows layout (macrev2-804-1): a key-only tool's row carries its key entry once
    /// "Add key" was pressed, or while a key is saved or was found in the Keychain (so its actions stay reachable). One row per provider.
    private func rowKeyEntry(_ row: SubscriptionRow) -> (entry: NSView?, removalNote: NSView?) {
        guard let provider = ReaderKeyProvider(rawValue: row.tool), !mountedKeyEntries.contains(provider) else { return (nil, nil) }
        guard row.section != .notInstalled || provider.isAPIAccount else {
            return (nil, keySection?.removalNote(for: provider))
        }
        guard let section = readerKeySection() else { return (nil, nil) }
        let entry = section.inlineEntry(for: provider)
        guard keyEntryOpen.contains(row.tool) || entry.entry.status.hasKey else { return (nil, nil) }
        mountedKeyEntries.insert(provider)
        return (entry, nil)
    }
    /// D87 slice 6/7: build the row model from the host's context and the controller's accepted facts, and show it.
    private func renderSubscriptionRows(_ context: SubscriptionRowsContext) {
        if let facts = controller.facts { renderConfirmation(facts) }
        let model = SubscriptionRowModel.build(
            subscriptions: context.subscriptions, orderedIDs: context.orderedIDs, hiddenIDs: context.hiddenIDs,
            tools: controller.settingsTools, facts: controller.toolRowFacts, isReading: { [controller] in controller.isToolReading($0) },
            keyEntryAvailable: readerKeys != nil, capabilityFacts: controller.capabilityFacts,
            unchecked: controller.uncheckedFailedTools, held: controller.heldRetryTools, name: { Self.toolName($0) })
        mountedKeyEntries = []
        // A row without its key can move into the collapsed list; that list opens once, so the row stays in view.
        let moved = removedKeyTools.intersection(model.notInstalled.map(\.tool))
        if !moved.isEmpty { notInstalledExpanded = true; removedKeyTools.subtract(moved) }
        var handlers = SubscriptionRowsView.Handlers()
        handlers.setVisible = { [weak self] id, visible in self?.rowActions.setVisible?(id, visible) }
        handlers.move = { [weak self] id, delta in self?.rowActions.move?(id, delta) }
        handlers.resetOrder = { [weak self] in self?.rowActions.resetOrder?() }
        handlers.fix = { [weak self] row in self?.performFix(row.withCapabilityFix) }
        handlers.addKey = { [weak self] row in self?.openKeyEntry(row) }
        handlers.keyboardMoved = { [weak self] id in self?.keyboardRowID = id; self?.keyboardMoveAt = Date() }
        handlers.add = { [weak self] tool in _ = self?.controller.requestToolChoice(tool, on: true) }
        handlers.stopReading = { [weak self] tool in _ = self?.controller.requestToolRevoke(tool) }
        handlers.toggleDetails = { [weak self] id in
            guard let self else { return }
            if !self.expandedDetails.insert(id).inserted { self.expandedDetails.remove(id) }
            self.render()
        }
        handlers.reportIssue = { [weak self] tool in
            if let report = self?.rowActions.reportIssue { report(tool) }
            else if let url = URL(string: "https://github.com/modelplan/modelplan/issues/new") { NSWorkspace.shared.open(url) }
        }
        handlers.toggleNotInstalled = { [weak self] in
            guard let self else { return }; self.notInstalledExpanded.toggle(); self.render()
        }
        var notices = fixNotices
        // The tools that are found but not added offer the same press. A held one says what it waits for, button or not.
        for row in model.added + model.detected where notices[row.id] == nil && (row.offersRetry || controller.heldRetryTools.contains(row.tool)) {
            guard let notice = controller.retryNotice(tool: row.tool) else { continue }
            // The engine does not read a hidden subscription, so its row never says that a read follows.
            if notice.promisesRead && context.hiddenIDs.contains(row.id) { continue }
            notices[row.id] = notice.text
        }
        let view = SubscriptionRowsView(.init(
            model: model, language: language, mark: { [weak self] in self?.markView($0) ?? NSView() }, toolName: { Self.toolName($0) },
            lockedReason: { id in context.subscriptions.first { $0.id == id }?.persistenceDisabledReason },
            canMutate: controller.canMutate, canSave: context.canSave, canResetOrder: context.canResetOrder && rowActions.resetOrder != nil,
            fixAvailable: { [weak self] row in self?.canPerformFix(row.withCapabilityFix) ?? false },
            notInstalledExpanded: notInstalledExpanded, notices: notices, handlers: handlers, highlightedID: highlightedRowID,
            expandedDetails: expandedDetails,
            keyEntry: { [weak self] row in self?.rowKeyEntry(row) ?? (nil, nil) },
            aliasField: { [weak self] row in self?.rowActions.aliasField?(row.id) },
            look: look, keyViewsChanged: { [weak self] in self?.rowActions.keyViewsChanged?() },
            mayRead: { [controller] tool in
                // Before the permissions are checked, a failed or held row was one the engine may read.
                controller.mayReadTool(tool) || controller.uncheckedFailedTools.contains(tool) ||
                    (controller.facts == nil && controller.heldRetryTools.contains(tool))
            }))
        rowsView = view
        addArrangedSubview(view)
        view.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
        if let keyboardRowID, Date().timeIntervalSince(keyboardMoveAt) < 3 { view.restoreKeyboardFocus(keyboardRowID) }
    }
    private func canPerformFix(_ row: SubscriptionRow) -> Bool {
        guard let fix = row.fix else { return false }
        switch fix.target {
        case .allowKeychain: return controller.canAllowKeychain(tool: row.tool)
        case .retry: return rowActions.retry != nil
        case .checkUpdate: return rowActions.checkUpdate != nil
        case .addKey: return readerKeys != nil && ReaderKeyProvider(rawValue: row.tool) != nil
        case .installTool, .installNode, .explain: return SubscriptionFixLauncher.url(for: fix.target, tool: row.tool) != nil
        case .openTool: return true
        case .restartTool: return restartAppURL(fix.appTool ?? row.tool) != nil
        case .openSettings: return true
        }
    }
    /// Open the manual key entry on this row, then put the cursor in its field (D90).
    private func openKeyEntry(_ row: SubscriptionRow) {
        guard readerKeys != nil, let provider = ReaderKeyProvider(rawValue: row.tool) else { return }
        fixNotices[row.id] = nil
        keyEntryOpen.insert(row.tool); render()
        readerKeySection()?.inlineEntry(for: provider).focusField()
    }
    /// One press, one fix. Every target is either handled here, by the host, or shown disabled.
    private func performFix(_ row: SubscriptionRow) {
        guard let fix = row.fix, canPerformFix(row) else { return }
        fixNotices[row.id] = nil
        switch fix.target {
        case .allowKeychain: Task { await controller.allowKeychain(tool: row.tool) }
        case .retry: rowActions.retry?(row.tool)
        case .checkUpdate: rowActions.checkUpdate?()
        case .addKey: openKeyEntry(row)
        case .installTool, .installNode, .explain:
            if let url = SubscriptionFixLauncher.url(for: fix.target, tool: row.tool) { NSWorkspace.shared.open(url) }
        case .openTool:
            // G8: a fix may open another tool's app (Gemini's migration opens Antigravity).
            if !SubscriptionFixLauncher.openApplication(for: fix.appTool ?? row.tool) {
                fixNotices[row.id] = .init("Could not find the app on this Mac.", "在这台 Mac 上找不到这个应用。"); render()
            }
        case .restartTool:
            let tool = fix.appTool ?? row.tool
            Task { @MainActor [weak self] in
                guard let self, let notice = await SubscriptionFixLauncher.restart(tool: tool, appURL: .some(self.restartAppURL(tool)), ops: self.restartOps) else { return }
                self.fixNotices[row.id] = notice; self.render()
            }
        case .openSettings: pathDetailsExpanded = true; render()
        }
    }
}

/// The subscriptions, their shared order and the hidden set, as the Settings window knows them.
public struct SubscriptionRowsContext {
    public let subscriptions: [SettingsSubscription]
    public let orderedIDs: [String]
    public let hiddenIDs: Set<String>
    /// False while another change is still saving.
    public let canSave: Bool
    /// A saved order exists, so "Reset order" has something to do.
    public let canResetOrder: Bool
    public init(subscriptions: [SettingsSubscription], orderedIDs: [String], hiddenIDs: Set<String>, canSave: Bool, canResetOrder: Bool = false) {
        self.subscriptions = subscriptions; self.orderedIDs = orderedIDs; self.hiddenIDs = hiddenIDs; self.canSave = canSave; self.canResetOrder = canResetOrder
    }
    var signature: String {
        let fieldSeparator: String = "\u{1F}", rowSeparator: String = "\u{1E}"
        var rows: [String] = []
        for sub in subscriptions {
            let cause: String = (sub.causeCode ?? "") + "/" + (sub.lastCauseCode ?? "")
            let stability: String = sub.isUnstable ? "u" : "s"
            let fields: [String] = [sub.id, sub.name.english, sub.plan, sub.vendor, sub.tool, sub.source.rawValue, cause, stability]
            rows.append(fields.joined(separator: fieldSeparator))
        }
        let subscriptionPart: String = rows.joined(separator: rowSeparator)
        let orderPart: String = orderedIDs.joined(separator: ",")
        let hiddenPart: String = hiddenIDs.sorted().joined(separator: ",")
        let saveFlag: String = canSave ? "1" : "0"
        let resetFlag: String = canResetOrder ? "r" : ""
        let parts: [String] = [subscriptionPart, orderPart, hiddenPart, saveFlag + resetFlag]
        return parts.joined(separator: "|")
    }
}

/// What the host does for the rows. A nil closure shows that action disabled.
public struct SubscriptionRowActions {
    public var setVisible: (@MainActor (String, Bool) -> Void)?
    /// A subscription id and -1 (up) or +1 (down).
    public var move: (@MainActor (String, Int) -> Void)?
    public var retry: (@MainActor (String) -> Void)?
    /// b8-owner-56 / D531: check for a newer ModelPlan (the fix for a reading format that changed). Nil: the button is not drawn.
    public var checkUpdate: (@MainActor () -> Void)?
    /// D533: open the feedback channel for one tool's reading problem. Nil: "Report issue" is not drawn.
    public var reportIssue: (@MainActor (String) -> Void)?
    public var resetOrder: (@MainActor () -> Void)?
    /// D371: the editable alias field for a verified subscription's row (the window owns the field).
    public var aliasField: (@MainActor (String) -> NSView?)?
    /// A row opened or closed its alias field, so the host links its keyboard order again.
    public var keyViewsChanged: (@MainActor () -> Void)?
    public init() {}
}

/// Opening a tool or a help page for a fix action. Nothing here reads or writes a credential.
@MainActor enum SubscriptionFixLauncher {
    static func url(for target: RowFixTarget, tool: String) -> URL? {
        switch target {
        case .installNode: return URL(string: "https://nodejs.org/en/download")
        case .installTool:
            switch tool {
            case "kiro": return URL(string: "https://kiro.dev/cli/")
            case "codex": return URL(string: "https://developers.openai.com/codex/cli")
            default: return nil
            }
        case .explain:
            switch tool {
            case "kiro": return URL(string: "https://kiro.dev/docs/cli/")
            // G8 (macrevb-1407-2): Copilot has no app of its own; its sign-in lives in GitHub's Copilot docs.
            case "copilot": return URL(string: "https://docs.github.com/copilot")
            default: return SettingsAbout.consentHelpURL
            }
        default: return nil
        }
    }
    /// The app `.openTool` opens for a tool; nil when the tool has no app (Copilot), so the fix table never offers it.
    static func appName(for tool: String) -> String? { appNames[tool] }
    private static let appNames = ["zai": "ZCode", "opencodego": "OpenCode", "opencode": "OpenCode", "claude": "Claude", "codex": "Codex",
                                   "cursor": "Cursor", "kimi": "Kimi", "grok": "Grok", "gemini": "Gemini",
                                   "antigravity": "Antigravity"]
    /// The installed app for a tool, in /Applications or ~/Applications; nil when there is none.
    static func appURL(for tool: String, exists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }) -> URL? {
        guard let name = appNames[tool] else { return nil }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        for folder in ["/Applications", home + "/Applications"] {
            let path = folder + "/" + name + ".app"
            if exists(path) { return URL(fileURLWithPath: path) }
        }
        return nil
    }
    static func openApplication(for tool: String) -> Bool {
        guard let url = appURL(for: tool) else { return false }
        return NSWorkspace.shared.open(url)
    }
    /// G8: the Settings `.restartTool` action. Quits and reopens the tool's app through ToolAppRestart; nil when that
    /// worked, else the notice the row shows.
    static func restart(tool: String, appURL url: URL?? = nil, ops: ToolAppRestart.Ops = ToolAppRestart.live) async -> SettingsText? {
        switch await ToolAppRestart.restart(appAt: url ?? appURL(for: tool), ops: ops) {
        case .reopened, .opened: return nil
        case .didNotQuit: return .init("The app did not quit. Quit it yourself, then open it again.", "应用没有退出。请手动退出后再打开。")
        case .notFound: return .init("Could not find the app on this Mac.", "在这台 Mac 上找不到这个应用。")
        }
    }
}
