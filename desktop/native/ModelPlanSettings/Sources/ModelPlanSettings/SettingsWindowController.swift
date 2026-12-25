// SPDX-License-Identifier: MIT
import AppKit

enum SettingsWords {
    static func text(_ en: String, _ zh: String, _ language: SettingsLanguage) -> String { language == .english ? en : zh }
    static func firstRunPreviewTitle(language: SettingsLanguage, unavailable: Bool) -> String {
        if unavailable { return text("First run… (unavailable until setup is connected)", "首次运行…（设置接通前不可用）", language) }
        return text("First run…", "首次运行…", language)
    }
    static func option(_ raw: String, key: SettingKey, language: SettingsLanguage) -> String {
        let pair: (String, String)
        switch raw {
        case "system": pair = key == .theme ? ("System", "跟随系统") : ("Follow system", "跟随系统")
        case "day": pair = key == .teAppearance ? ("Silver", "银色") : ("Day", "白天")
        case "night": pair = key == .teAppearance ? ("Black", "黑色") : ("Night", "夜间")
        case "breathing": pair = ("Breathing", "呼吸")
        case "steady": pair = ("Steady", "常亮")
        case "S": pair = ("Small", "小")
        case "M": pair = ("Medium", "中")
        case "L": pair = ("Large", "大")
        case "graphite": pair = ("Deep graphite", "深石墨")
        case "grey": pair = ("Original grey", "原侧框灰")
        case "teSystem": pair = ("TE · Follow system", "机械面板 · 跟随系统")
        case "teSilver": pair = ("TE · Silver", "机械面板 · 银")
        case "teBlack": pair = ("TE · Black", "机械面板 · 黑")
        case "on": pair = ("On", "开启")
        case "off": pair = ("Off", "关闭")
        case "remaining": pair = ("Remaining", "剩余")
        case "used": pair = ("Used", "已用")
        case "auto": pair = ("Auto (tightest)", "自动（最紧的）")
        case "5h": pair = ("5h", "5小时")
        case "week": pair = ("Weekly", "每周")
        case "true": pair = key == .showPercentages ? ("Shown", "显示") : ("On", "开启")
        case "false": pair = key == .showPercentages ? ("Hidden", "隐藏") : ("Off", "关闭")
        case "right": pair = ("Right", "右侧")
        case "left": pair = ("Left", "左侧")
        case "bottom": pair = ("Bottom", "底部")
        case "top": pair = ("Top", "顶部")
        case "none": pair = ("None", "无")
        case "subtle": pair = ("Subtle", "轻微")
        case "strong": pair = ("Strong", "明显")
        case "icon": pair = ("Icon only", "仅图标")
        case "tightest": pair = ("Tightest percentage", "最紧的百分比")
        case "automatic" where key == .menuDisplay: pair = ("Automatic", "自动")
        case "twoWindows": pair = ("Two windows", "两个窗口")
        case "stable" where key == .updateChannel: pair = ("Stable", "正式版")
        case "beta" where key == .updateChannel: pair = ("Beta", "测试版")
        case "zh-CN": pair = ("Simplified Chinese", "简体中文")
        case "en": pair = ("English", "英语")
        case "hold": pair = ("Hold the Launch button", "按住启动键")
        case "quick": pair = ("Always quick", "始终快速打开")
        case "automatic": pair = ("Auto", "自动")
        default: pair = (raw, raw)
        }
        if key == .dockDisplay && raw == "primary" { return text("Primary display", "主显示器", language) }
        if key == .dockPosition, let fraction = Double(raw) { return String(format: "%.1f %%", fraction * 100) }
        if key == .redBelow || key == .yellowBelow || (key == .cockpitSize && raw != "automatic") { return raw + " %" }
        if key == .reveal || key == .countdown { return raw + " ms" }
        return text(pair.0, pair.1, language)
    }
}

@MainActor private final class SettingsBackground: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) { NSColor.windowBackgroundColor.setFill(); bounds.fill() }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance(); needsDisplay = true
    }
}

/// A table cell fills the 36-point selection row; its native label keeps its
/// intrinsic height and is centered independently of the row height.
@MainActor enum SettingsSidebarCell {
    static func make(title: String, identifier: String) -> NSView {
        let cell = NSView()
        let label = NSTextField(labelWithString: title)
        label.font = .systemFont(ofSize: 13)
        label.setAccessibilityIdentifier(identifier)
        label.translatesAutoresizingMaskIntoConstraints = false
        cell.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 8),
            label.trailingAnchor.constraint(lessThanOrEqualTo: cell.trailingAnchor, constant: -8),
            label.centerYAnchor.constraint(equalTo: cell.centerYAnchor),
        ])
        return cell
    }
}

@MainActor final class SettingsChoiceControl: NSPopUpButton, SettingsOwnedControl {
    let settingKey: SettingKey
    let subscriptionID: String?
    var onInteraction: (() -> Void)?
    private(set) var isRetired = false
    init(key: SettingKey, subscriptionID: String?) {
        settingKey = key; self.subscriptionID = subscriptionID
        super.init(frame: .zero, pullsDown: false)
        controlSize = .regular
        menu?.autoenablesItems = false
        setAccessibilityIdentifier("settings.\(key.rawValue)" + (subscriptionID.map { "." + $0 } ?? ""))
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    override func becomeFirstResponder() -> Bool {
        guard !isRetired else { return false }
        let accepted = super.becomeFirstResponder(); if accepted { onInteraction?() }; return accepted
    }
    func retire() {
        isRetired = true; isEnabled = false
        target = nil; action = nil; onInteraction = nil
        menu?.cancelTracking()
    }
    override func sendAction(_ action: Selector?, to target: Any?) -> Bool {
        guard !isRetired else { return false }
        return super.sendAction(action, to: target)
    }
    override func accessibilityPerformPress() -> Bool {
        guard !isRetired, isEnabled else { return false }
        return super.accessibilityPerformPress()
    }
    func configure(value: String, options: [String], key: SettingKey, language: SettingsLanguage) {
        // Keep the native control and its focus identity across appearance/locale/value transactions.
        if itemArray.compactMap({ $0.representedObject as? String }) != options {
            removeAllItems()
            for raw in options { addItem(withTitle: raw); lastItem?.representedObject = raw }
        }
        for (item, raw) in zip(itemArray, options) { item.title = SettingsWords.option(raw, key: key, language: language) }
        if let index = options.firstIndex(of: value) { selectItem(at: index) }
    }
}

/// App-owned singleton Settings surface. Assembly supplies its existing store and consumes commit receipts.
/// It does not activate the application, register services, run readers or own a second locale/store.
@MainActor public final class SettingsWindowController: NSWindowController, NSTableViewDataSource, NSTableViewDelegate,
                                                        NSSearchFieldDelegate, NSWindowDelegate {
    public let editor: SettingsEditor
    public private(set) var selectedPaneID = "general"
    public private(set) var errorMessage: String?
    public let searchField = NSSearchField()
    private let sidebar = NSTableView()
    private let glass = NSVisualEffectView()
    private let stack = NSStackView()
    private lazy var connectionsView = SettingsConnectionsView(editor: editor)
    private let scopeConsentEntry: ScopeConsentEntry?
    private let manageSubscriptionsButton = NSButton()
    public var openSubscriptionManager: (() -> Void)?
    /// The controller starts with the full catalogue. The app host supplies its edition-specific visibility.
    public var showsTESurfaceControls = true
    public var usesTESettingsContent = false
    private var structure: SettingsStructure { usesTESettingsContent ? .te : .task65 }
    private var historyImportView: SettingsHistoryImportView?
    /// The cockpit plugin rows of the Plugins pane (CKP-PLG-54, D376), attached by the app once its plugin store is open.
    public private(set) var cockpitPluginsView: SettingsCockpitPluginsView?
    private let heading = NSTextField(labelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    /// G3-71: the hidden-icon notice. General pane only, dismissible; never in the status line.
    private let iconNoticeBox = NSStackView()
    private let iconNoticeLabel = NSTextField(wrappingLabelWithString: "")
    private let iconNoticeShortcut = NSButton(), iconNoticeClose = NSButton()
    private let empty = NSTextField(wrappingLabelWithString: "")
    private var rows: [SettingKey: SettingsNativeRow] = [:]
    /// D371: with the Subscriptions rows, each verified subscription's alias field sits in its own row. The window owns
    /// the fields (so a draft survives a redraw of the rows) and they commit through the same alias edit.
    private var inlineAliases: [String: SettingsAliasControl] = [:]
    /// SET-9-16: true while the catalogue lists the per-subscription alias setting for this pane or search, even though
    /// the inline row fields draw it instead of a separate block. Acceptance reports it as a visible key.
    private var aliasServedInline = false
    private var displayedKeys: [SettingKey] = []
    private var sectionHeadings: [String: NSTextField] = [:]
    private var observers: [NSObjectProtocol] = []
    private var unhideObserver: NSObjectProtocol?
    private var appearanceObservation: NSKeyValueObservation?
    private let environmentProvider: @MainActor () -> SettingsEnvironment
    private var refreshing = false, pendingEdit = false
    /// G3-161: while the window is not visible, an engine context update (it changes nothing the user can see) only marks
    /// the content stale; showing the window refreshes it once. Off by default; the app host turns it on. User edits,
    /// pane changes and searches always refresh at once.
    public var defersContextRefreshWhileHidden = false
    private var refreshDeferred = false
    /// Counts content refreshes, for the G3-161 checks.
    private(set) var refreshCountForChecks = 0
    /// What the plugins section last showed. An engine update that leaves it equal does not rebuild the section.
    private struct PluginViewKey: Equatable {
        let language: SettingsLanguage, paneID: String, query: String
        let preferences: CockpitPluginPreferences, catalogue: [CockpitPluginDefinition]
    }
    private var pluginViewKey: PluginViewKey?
    private func editorDidChange() {
        if defersContextRefreshWhileHidden, editor.isDeliveringContextUpdate, window?.isVisible != true { refreshDeferred = true; return }
        refresh()
    }
    public override func showWindow(_ sender: Any?) {
        super.showWindow(sender)
        if refreshDeferred { refresh() }
    }
    public func windowDidDeminiaturize(_ notification: Notification) { if refreshDeferred { refresh() } }
    private var pendingSaveTask: Task<Void, Never>?
    private enum ErrorSource { case aliasDraft, persistence, clipboard, hostAction }
    private var errorSource: ErrorSource?
    enum Feedback { case copied, requested }
    private var feedback: Feedback?
    private var feedbackGeneration = 0
    /// How long a one-line confirmation ("Request sent to the app") stays before it clears itself.
    static var feedbackDuration: Duration = .seconds(3)
    /// Shows a confirmation under the heading and clears it once it has been read; a newer one restarts the wait.
    func showFeedback(_ value: Feedback) {
        feedback = value; feedbackGeneration += 1
        let generation = feedbackGeneration
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.feedbackDuration)
            guard let self, self.feedbackGeneration == generation, self.feedback != nil else { return }
            self.feedback = nil; self.refresh(); NSAccessibility.post(element: self.status, notification: .valueChanged)
        }
        refresh(); NSAccessibility.post(element: status, notification: .valueChanged)
    }
    static let minimumContentSize = NSSize(width: 900, height: 500)
    static let sidebarWidth: CGFloat = 236
    static let paneInset: CGFloat = 28
    /// The pane content at the smallest window: less the sidebar, its 1 pt divider and both insets.
    static var minimumPaneWidth: CGFloat { minimumContentSize.width - sidebarWidth - 1 - 2 * paneInset }
    private let clipboard: SettingsDiagnosticClipboard
    let firstRunPreviewButton = NSButton()

    public init(editor: SettingsEditor, environmentProvider: (@MainActor () -> SettingsEnvironment)? = nil,
                clipboard: SettingsDiagnosticClipboard? = nil, scopeConsentEntry: ScopeConsentEntry? = nil) {
        self.editor = editor; self.scopeConsentEntry = scopeConsentEntry; self.environmentProvider = environmentProvider ?? Self.systemEnvironment
        self.clipboard = clipboard ?? SystemDiagnosticClipboard()
        _ = NSApplication.shared
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 980, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.contentMinSize = Self.minimumContentSize
        window.isReleasedWhenClosed = false
        super.init(window: window)
        window.delegate = self
        buildWindow(window)
        editor.onChange = { [weak self] in self?.editorDidChange() }
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.refreshEnvironment() } })
        unhideObserver = NotificationCenter.default.addObserver(forName: NSApplication.didUnhideNotification, object: NSApplication.shared, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if let self, self.refreshDeferred, self.window?.isVisible == true { self.refresh() } }
        }
        appearanceObservation = NSApplication.shared.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.refreshEnvironment() }
        }
        refresh()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    deinit {
        for token in observers { NSWorkspace.shared.notificationCenter.removeObserver(token) }
        if let unhideObserver { NotificationCenter.default.removeObserver(unhideObserver) }
    }

    /// Reads only public OS UI preferences. The host may inject its authoritative environment instead.
    public static func systemEnvironment() -> SettingsEnvironment {
        var result = SettingsEnvironment()
        result.darkAppearance = NSApplication.shared.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        result.reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        result.reduceTransparency = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
        result.increaseContrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        result.macOSMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        return result
    }
    public func prepare() async { refreshEnvironment(); await editor.reload() }
    public func present(paneID: String? = nil) async {
        await prepare()
        if let paneID { selectPane(paneID) }
        showWindow(nil); window?.makeKeyAndOrderFront(nil)
    }
    public func selectPane(_ id: String) {
        guard let index = structure.panes.firstIndex(where: { $0.id == id }) else { return }
        // Explicit pane targets (including a widget card's Subscriptions link) must be visible in a reused window.
        searchField.stringValue = ""
        selectedPaneID = id
        sidebar.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
        refresh()
    }
    /// D376: the plugin choices changed outside this window (a widget "Turn Off <plugin>…"); redraw the Plugins pane.
    public func refreshCockpitPlugins() { guard cockpitPluginsView != nil else { return }; refresh() }
    public func refreshEnvironment() { editor.update(environment: environmentProvider()) }
    /// CKP-PLG-54 (D293, D376): the rows of the Plugins pane. They sit after the catalogue rows, so row insertion
    /// indices are unchanged; on the Plugins pane (no catalogue rows) they follow the pane title directly.
    public func attachCockpitPlugins(_ model: CockpitPluginSettingsModel) {
        guard cockpitPluginsView == nil else { return }
        let view = SettingsCockpitPluginsView(model: model, language: language)
        cockpitPluginsView = view; pluginViewKey = nil; stack.addArrangedSubview(view)
        view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        refresh()
    }
    /// The pane title shown now (for checks).
    var paneHeadingForChecks: String { heading.stringValue }
    /// Whether "No matching settings" is shown now (for checks).
    var emptyNoticeShownForChecks: Bool { !empty.isHidden }
    public func windowWillClose(_ notification: Notification) {
        for row in rows.values { row.diagram?.stop() }
        if scopeConsentEntry == nil { connectionsView.suspend() }
    }
    public func controlTextDidChange(_ obj: Notification) { if obj.object as? NSSearchField === searchField { refresh() } }
    public func numberOfRows(in tableView: NSTableView) -> Int { structure.panes.count }
    public func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        return SettingsSidebarCell.make(title: structure.panes[row].title.value(language),
                                        identifier: "settings.pane." + structure.panes[row].id)
    }
    public func tableViewSelectionDidChange(_ notification: Notification) {
        guard !refreshing, structure.panes.indices.contains(sidebar.selectedRow) else { return }
        selectedPaneID = structure.panes[sidebar.selectedRow].id; refresh()
    }
    private var language: SettingsLanguage { editor.snapshot?.preferences.language ?? .fallback }
    private func buildWindow(_ window: NSWindow) {
        let root = SettingsBackground(); window.contentView = root
        let side = SettingsBackground(); side.translatesAutoresizingMaskIntoConstraints = false
        glass.material = .sidebar; glass.blendingMode = .withinWindow; glass.state = .followsWindowActiveState
        glass.translatesAutoresizingMaskIntoConstraints = false; side.addSubview(glass)
        root.addSubview(side)
        searchField.translatesAutoresizingMaskIntoConstraints = false; searchField.delegate = self
        searchField.setAccessibilityIdentifier("settings.search"); side.addSubview(searchField)
        let tableScroll = NSScrollView(); tableScroll.drawsBackground = false; tableScroll.hasVerticalScroller = true
        tableScroll.translatesAutoresizingMaskIntoConstraints = false; side.addSubview(tableScroll)
        firstRunPreviewButton.isBordered = false; firstRunPreviewButton.alignment = .left
        firstRunPreviewButton.target = self; firstRunPreviewButton.action = #selector(previewFirstRun)
        firstRunPreviewButton.translatesAutoresizingMaskIntoConstraints = false; side.addSubview(firstRunPreviewButton)
        firstRunPreviewButton.setAccessibilityIdentifier("settings.firstRunPreview")
        sidebar.addTableColumn(NSTableColumn(identifier: .init("pane")))
        sidebar.headerView = nil; sidebar.rowHeight = 36; sidebar.style = .sourceList
        sidebar.dataSource = self; sidebar.delegate = self; sidebar.backgroundColor = .clear
        sidebar.setAccessibilityIdentifier("settings.sidebar"); tableScroll.documentView = sidebar
        let divider = NSBox(); divider.boxType = .separator; divider.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(divider)
        let scroll = NSScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false; scroll.hasVerticalScroller = true
        scroll.drawsBackground = false; root.addSubview(scroll)
        let document = SettingsBackground(); document.translatesAutoresizingMaskIntoConstraints = false; scroll.documentView = document
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 0
        stack.translatesAutoresizingMaskIntoConstraints = false; document.addSubview(stack)
        heading.font = .systemFont(ofSize: 23, weight: .semibold)
        status.font = .systemFont(ofSize: 12); status.textColor = UIToken.critText
        status.setAccessibilityIdentifier("settings.status"); status.setAccessibilityRole(.staticText)
        empty.font = .systemFont(ofSize: 13); empty.textColor = .secondaryLabelColor
        iconNoticeBox.orientation = .horizontal; iconNoticeBox.alignment = .centerY; iconNoticeBox.spacing = 8
        iconNoticeLabel.font = .systemFont(ofSize: 12); iconNoticeLabel.textColor = UIToken.warn
        iconNoticeLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        iconNoticeLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        iconNoticeShortcut.bezelStyle = .rounded; iconNoticeShortcut.target = self; iconNoticeShortcut.action = #selector(iconNoticeSetShortcut)
        iconNoticeClose.bezelStyle = .rounded; iconNoticeClose.target = self; iconNoticeClose.action = #selector(iconNoticeDismiss)
        iconNoticeClose.title = "×"
        iconNoticeBox.setAccessibilityIdentifier("settings.iconNotice"); iconNoticeShortcut.setAccessibilityIdentifier("settings.iconNotice.shortcut")
        iconNoticeClose.setAccessibilityIdentifier("settings.iconNotice.dismiss")
        for view in [iconNoticeLabel, iconNoticeShortcut, iconNoticeClose] { iconNoticeBox.addArrangedSubview(view) }
        iconNoticeBox.isHidden = true
        for view in [heading, iconNoticeBox, status, empty] { stack.addArrangedSubview(view); view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true }
        manageSubscriptionsButton.bezelStyle = .rounded
        manageSubscriptionsButton.target = self
        manageSubscriptionsButton.action = #selector(openManagedSubscriptions)
        manageSubscriptionsButton.setAccessibilityIdentifier("settings.subscriptions.manage")
        manageSubscriptionsButton.isHidden = true
        stack.addArrangedSubview(manageSubscriptionsButton)
        stack.setCustomSpacing(8, after: manageSubscriptionsButton)
        let connectionContent: NSView = scopeConsentEntry?.view ?? connectionsView
        stack.addArrangedSubview(connectionContent)
        connectionContent.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        if let model = scopeConsentEntry?.historyImport {
            let view = SettingsHistoryImportView(model: model, language: language)
            historyImportView = view; stack.addArrangedSubview(view)
            view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        NSLayoutConstraint.activate([
            side.leadingAnchor.constraint(equalTo: root.leadingAnchor), side.topAnchor.constraint(equalTo: root.topAnchor),
            side.bottomAnchor.constraint(equalTo: root.bottomAnchor), side.widthAnchor.constraint(equalToConstant: Self.sidebarWidth),
            glass.leadingAnchor.constraint(equalTo: side.leadingAnchor), glass.trailingAnchor.constraint(equalTo: side.trailingAnchor),
            glass.topAnchor.constraint(equalTo: side.topAnchor), glass.bottomAnchor.constraint(equalTo: side.bottomAnchor),
            searchField.leadingAnchor.constraint(equalTo: side.leadingAnchor, constant: 13), searchField.trailingAnchor.constraint(equalTo: side.trailingAnchor, constant: -13),
            searchField.topAnchor.constraint(equalTo: side.topAnchor, constant: 20), searchField.heightAnchor.constraint(equalToConstant: 28),
            tableScroll.leadingAnchor.constraint(equalTo: side.leadingAnchor, constant: 8), tableScroll.trailingAnchor.constraint(equalTo: side.trailingAnchor, constant: -8),
            tableScroll.topAnchor.constraint(equalTo: searchField.bottomAnchor, constant: 20), tableScroll.bottomAnchor.constraint(equalTo: firstRunPreviewButton.topAnchor, constant: -16),
            firstRunPreviewButton.leadingAnchor.constraint(equalTo: side.leadingAnchor, constant: 16),
            firstRunPreviewButton.trailingAnchor.constraint(equalTo: side.trailingAnchor, constant: -16),
            firstRunPreviewButton.bottomAnchor.constraint(equalTo: side.bottomAnchor, constant: -12),
            firstRunPreviewButton.heightAnchor.constraint(equalToConstant: 24),
            divider.leadingAnchor.constraint(equalTo: side.trailingAnchor), divider.widthAnchor.constraint(equalToConstant: 1),
            divider.topAnchor.constraint(equalTo: root.topAnchor), divider.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: divider.trailingAnchor), scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: root.topAnchor), scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            stack.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: Self.paneInset), stack.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -Self.paneInset),
            stack.topAnchor.constraint(equalTo: document.topAnchor, constant: 30), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor, constant: -28),
        ])
        window.initialFirstResponder = searchField
    }
    @objc private func openManagedSubscriptions() { openSubscriptionManager?() }

    private func refresh() {
        guard !refreshing else { return }; refreshing = true; defer { refreshing = false }
        refreshDeferred = false; refreshCountForChecks += 1
        window?.title = SettingsWords.text("Settings", "设置", language)
        searchField.placeholderString = SettingsWords.text("Search settings", "搜索设置", language)
        searchField.setAccessibilityLabel(searchField.placeholderString)
        let firstRunAvailable = editor.context.capabilities.firstRunPreviewAvailable && editor.canPresentFirstRun
        let firstRunUnavailable = editor.context.v1NormalEntry && !firstRunAvailable
        firstRunPreviewButton.title = SettingsWords.firstRunPreviewTitle(language: language, unavailable: firstRunUnavailable)
        firstRunPreviewButton.isEnabled = !editor.isSaving && firstRunAvailable
        firstRunPreviewButton.setAccessibilityHelp(firstRunUnavailable ? firstRunPreviewButton.title : nil)
        sidebar.reloadData()
        if !structure.panes.contains(where: { $0.id == selectedPaneID }) { selectedPaneID = "general" }
        if let index = structure.panes.firstIndex(where: { $0.id == selectedPaneID }) {
            sidebar.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
        }
        guard let snapshot = editor.snapshot, let effective = editor.effective else {
            heading.stringValue = SettingsWords.text("Loading settings…", "正在读取设置…", language); return
        }
        let hasAliasDraft = rows.values.contains { $0.aliases.values.contains { $0.hasUnsavedDraft } } || inlineAliases.values.contains { $0.hasUnsavedDraft }
        let completedAliasDraft = rows.values.contains { $0.aliases.values.contains { $0.hasUnsavedDraft && !$0.editing } }
            || inlineAliases.values.contains { $0.hasUnsavedDraft && !$0.editing }
        if errorSource == .aliasDraft, !hasAliasDraft { errorMessage = nil; errorSource = nil }
        if errorMessage == nil, !pendingEdit, !editor.isSaving, completedAliasDraft {
            errorMessage = SettingsWords.text("An alias is not saved. Finish editing it again to retry, or press Escape to cancel.", "有别名尚未保存。请重新结束该项编辑以重试，或按 Escape 取消。", language)
            errorSource = .aliasDraft
        }
        // Accessibility appearance names are matching-only, not constructible (NSAppearance.h).
        // AppKit resolves the system contrast variant; semantic inks are re-resolved on workspace changes.
        let desiredAppearance: NSAppearance.Name? = editor.context.v1NormalEntry ? .darkAqua : snapshot.preferences.theme == .system ? nil : effective.darkAppearance ? .darkAqua : .aqua
        if window?.appearance?.name != desiredAppearance { window?.appearance = desiredAppearance.flatMap(NSAppearance.init(named:)) }
        glass.isHidden = effective.reduceTransparency
        let query = searchField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        scopeConsentEntry?.view.apply(language: language)
        updateSubscriptionRows(snapshot)
        let connectionContent: NSView = scopeConsentEntry?.view ?? connectionsView
        let connectionsWereHidden = connectionContent.isHidden
        connectionContent.isHidden = query.isEmpty ? selectedPaneID != "subscriptions"
            : !["connect", "tool", "plugin", "alias", "连接", "工具", "插件", "订阅", "别名"].contains(where: { query.localizedCaseInsensitiveContains($0) })
        manageSubscriptionsButton.title = SettingsWords.text("Manage…", "管理…", language)
        manageSubscriptionsButton.isHidden = openSubscriptionManager == nil || connectionContent.isHidden
        if let view = historyImportView {
            view.apply(language: language)
            view.isHidden = query.isEmpty ? selectedPaneID != "privacy"
                : !["import", "history", "usage", "导入", "历史", "使用"].contains(where: { query.localizedCaseInsensitiveContains($0) })
            if !view.isHidden, scopeConsentEntry?.historyImport?.status == nil { Task { await scopeConsentEntry?.historyImport?.refreshIfNeeded() } }
        }
        if let view = cockpitPluginsView {
            let key = PluginViewKey(language: language, paneID: selectedPaneID, query: query,
                                    preferences: view.model.preferences, catalogue: view.model.catalogue)
            if key != pluginViewKey { pluginViewKey = key; view.apply(language: language, paneID: selectedPaneID, query: query) }
        }
        if scopeConsentEntry == nil {
            if connectionContent.isHidden && !connectionsWereHidden { connectionsView.suspend() }
            connectionsView.apply(language: language)
        }
        heading.stringValue = query.isEmpty
            ? structure.panes.first(where: { $0.id == selectedPaneID })!.title.value(language)
            : SettingsWords.text("Search results", "搜索结果", language)
        let feedbackText = feedback.map { $0 == .copied ? SettingsWords.text("Diagnostics copied", "诊断信息已复制", language) : SettingsWords.text("Request sent to the app", "请求已交给应用", language) }
        let deliveryWarning = editor.lastCommitDeliveryFailure?.message(language)
        let iconNotice = editor.context.statusItemNotice?.value(language)
        // G3-71: the hidden-icon notice has its own dismissible box, General pane only.
        let showIconNotice = iconNotice != nil && selectedPaneID == "general" && query.isEmpty && !editor.statusItemNoticeDismissed
        iconNoticeBox.isHidden = !showIconNotice
        iconNoticeLabel.stringValue = showIconNotice ? iconNotice ?? "" : ""
        iconNoticeShortcut.title = SettingsWords.text("Set Shortcut…", "设置快捷键…", language)
        // The recorder is disabled while the build cannot open the cockpit; a button that records nothing is not shown.
        iconNoticeShortcut.isHidden = !(rows[.openShortcut]?.shortcut?.isEnabled ?? false)
        iconNoticeClose.setAccessibilityLabel(SettingsWords.text("Dismiss", "关闭提示", language))
        status.stringValue = errorMessage ?? deliveryWarning ?? feedbackText ?? (editor.isSaving ? SettingsWords.text("Saving…", "正在保存…", language) : "")
        status.textColor = errorMessage != nil ? UIToken.critText : (deliveryWarning == nil ? .secondaryLabelColor : UIToken.warn)
        status.isHidden = status.stringValue.isEmpty
        do {
            let catalogued = try SettingsCatalogue.rows(preferences: snapshot.preferences, context: editor.context,
                                                     paneID: query.isEmpty ? selectedPaneID : nil, query: query, structure: structure)
            let consentRows = scopeConsentEntry?.retainingNonConsentRows(catalogued) ?? catalogued
            aliasServedInline = scopeConsentEntry != nil && !editor.context.subscriptions.isEmpty && consentRows.contains { $0.key == .alias }
            let visible = consentRows
                .filter { showsTESurfaceControls || !TESurfaceEdit.keys.contains($0.key) }
                .filter { row in
                    return !editor.connections.isAvailable || (row.key != .detectedReaders && row.key != .optionalReaders)
                }
                // D87/D89: with the Subscriptions rows, visibility and order live in the rows, not in separate controls.
                .filter { row in scopeConsentEntry == nil || (row.key != .visible && (usesTESettingsContent || row.key != .order)) }
                // D371: the alias field is a column of the subscription rows, so the separate alias block is gone.
                .filter { row in scopeConsentEntry == nil || row.key != .alias }
                // D371 / SET-9-29: a setting that is unavailable in this build is not listed (hiding from arbitrary
                // recorders is not supported). The catalogue row stays for the catalogue tests; the page does not draw it.
                .filter { row in row.key != .captureHiding }
            let ordered = try snapshot.preferences.presentedSubscriptionIDs(editor.context.subscriptions.map(\.id), includingHidden: true)
            let inputs = SettingsDiagrams.inputs(snapshot.preferences, orderedIDs: ordered, lastChangedSubscriptionID: editor.lastChangedSubscriptionID)
            let diagrams: [SettingKey: SettingsDiagramInput] = [.dockEdge: inputs[0], .showPercentages: inputs[1], .autoHide: inputs[2], .size: inputs[3], .percentagePin: inputs[4]]
            let keys = visible.map(\.key)
            if keys != displayedKeys {
                for heading in sectionHeadings.values {
                    stack.removeArrangedSubview(heading); heading.removeFromSuperview()
                }
                sectionHeadings.removeAll()
                let remaining = Set(keys)
                for key in displayedKeys where !remaining.contains(key) {
                    if let row = rows[key] { row.retireControls(); stack.removeArrangedSubview(row); row.removeFromSuperview() }
                }
                // Catalogue order is stable. Insert returning/new rows without detaching controls still displayed.
                for (index, key) in keys.enumerated() {
                    let row = rows[key] ?? SettingsNativeRow(key: key); rows[key] = row
                    if row.superview !== stack {
                        stack.insertArrangedSubview(row, at: index + (historyImportView == nil ? 5 : 6))
                        row.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
                    }
                }
                for item in visible {
                    let sectionID = "\(item.paneID).\(item.groupID)"
                    guard item.groupTitle != nil, sectionHeadings[sectionID] == nil,
                          let row = rows[item.key], let index = stack.arrangedSubviews.firstIndex(of: row) else { continue }
                    let label = NSTextField(labelWithString: "")
                    label.font = .systemFont(ofSize: 12, weight: .semibold)
                    label.setAccessibilityIdentifier("settings.section.\(sectionID)")
                    stack.insertArrangedSubview(label, at: index)
                    sectionHeadings[sectionID] = label
                }
                displayedKeys = keys
            }
            for item in visible {
                if let title = item.groupTitle {
                    sectionHeadings["\(item.paneID).\(item.groupID)"]?.stringValue = title.value(language)
                }
            }
            for item in visible {
                rows[item.key]?.apply(item, language: language, saving: editor.isSaving, input: diagrams[item.key],
                                     reduced: effective.reduceMotion, onChoice: #selector(changeChoice(_:)), target: self,
                                     snapshot: snapshot, context: editor.context,
                                     holdAvailable: editor.environment.macOSMajor >= 15 && editor.environment.entranceAccepted && !effective.reduceMotion,
                                     hasHost: editor.onHostRequest != nil,
                                     onEdit: { [weak self] sender, edit in self?.changeBehavior(edit, sender: sender) },
                                     onSurfaceAction: { [weak self] sender, action in self?.perform(action, sender: sender) },
                                     onDraftCleared: { [weak self] sender in guard let self, self.owns(sender) else { return }; self.refresh() })
            }
            // Hidden diagrams also stop immediately on a runtime accessibility transaction.
            if effective.reduceMotion { for row in rows.values { row.diagram?.stop() } }
            empty.isHidden = !visible.isEmpty || !connectionContent.isHidden || cockpitPluginsView?.isHidden == false
            empty.stringValue = SettingsWords.text("No matching settings", "没有匹配的设置", language)
        } catch {
            for row in rows.values { row.retireControls() }
            status.stringValue = SettingsWords.text("Settings are unavailable. Check the supplied subscription data.", "设置暂不可用，请检查订阅数据。", language)
            status.isHidden = false
        }
    }
    /// D87 slice 6: feed the Subscriptions rows the shared order and hidden set, and wire their visibility and
    /// order buttons to the same edits the catalogue rows use. Nothing here touches reading consent.
    private func updateSubscriptionRows(_ snapshot: SettingsSnapshot) {
        guard let view = scopeConsentEntry?.view else { return }
        view.look = nil  // the new window's look stays there (#3151)
        let subscriptions = editor.context.subscriptions
        let ordered = (try? snapshot.preferences.presentedSubscriptionIDs(subscriptions.map(\.id), includingHidden: true)) ?? subscriptions.map(\.id)
        view.rowActions.setVisible = { [weak self] id, visible in
            guard let self else { return }
            self.submit(operation: { [editor = self.editor] in try await editor.commit(SettingsB21Edit.visible(id, visible)) })
        }
        view.rowActions.aliasField = { [weak self] id in self?.inlineAliasField(id) }
        // Keep the fields in step with the saved aliases; a field for a subscription that is gone is retired.
        let known = Set(subscriptions.map(\.id))
        for id in Array(inlineAliases.keys) where !known.contains(id) { inlineAliases.removeValue(forKey: id)?.retire() }
        for sub in subscriptions {
            let field = inlineAliasField(sub.id)
            field.configure(committed: snapshot.preferences.subscriptionSettings[sub.id]?.alias ?? "", language: language)
            field.isEnabled = (!editor.isSaving && !pendingEdit) || field.editing
            field.setAccessibilityLabel(SettingsWords.text("Alias: ", "别名：", language) + sub.name.value(language))
        }
        view.rowActions.resetOrder = { [weak self] in
            guard let self else { return }
            self.submit(operation: { [editor = self.editor] in try await editor.commit(SettingsB21Edit.resetOrder) })
        }
        view.rowActions.move = { [weak self] id, delta in
            guard let self, let current = self.editor.snapshot else { return }
            let stable = self.editor.context.subscriptions.filter { !$0.isUnstable }.map(\.id)
            guard let order = try? current.preferences.presentedSubscriptionIDs(stable, includingHidden: true),
                  let from = order.firstIndex(of: id), order.indices.contains(from + delta) else { return }
            self.submit(operation: { [editor = self.editor] in
                try await editor.commit(SettingsB21Edit.moveSubscription(id, to: from + delta, expectedOrder: order))
            })
        }
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: subscriptions, orderedIDs: ordered,
                                                         hiddenIDs: snapshot.preferences.subscriptions.hiddenIDs,
                                                         canSave: !editor.isSaving && !pendingEdit,
                                                         canResetOrder: !snapshot.preferences.subscriptions.order.isEmpty))
    }
    private func inlineAliasField(_ id: String) -> SettingsAliasControl {
        if let field = inlineAliases[id] { return field }
        let field = SettingsAliasControl(subscriptionID: id)
        field.font = .systemFont(ofSize: 12)
        field.placeholderString = SettingsWords.text("Alias", "别名", language)
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(equalToConstant: SettingsGrid.alias).isActive = true
        field.onFinish = { [weak self] sender, draft in self?.changeBehavior(.alias(draft), sender: sender) }
        field.onDraftCleared = { [weak self] sender in guard let self, self.owns(sender) else { return }; self.refresh() }
        inlineAliases[id] = field
        return field
    }
    private func owns(_ sender: NSView & SettingsOwnedControl) -> Bool {
        if let alias = sender as? SettingsAliasControl, let id = alias.subscriptionID, inlineAliases[id] === alias {
            return scopeConsentEntry != nil && alias.isEnabled && !alias.isRetired && !alias.isHiddenOrHasHiddenAncestor
        }
        guard sender.isEnabled, !sender.isRetired,
              displayedKeys.contains(sender.settingKey), let row = rows[sender.settingKey],
              row.superview === stack, !row.isHiddenOrHasHiddenAncestor,
              row.owns(sender), sender.isDescendant(of: row) else { return false }
        return true
    }
    @objc private func changeChoice(_ sender: SettingsChoiceControl) {
        guard owns(sender), let value = sender.selectedItem?.representedObject as? String else { return }
        do {
            if TESurfaceEdit.keys.contains(sender.settingKey) {
                let edit = try TESurfaceEdit(key: sender.settingKey, value: value)
                submit(operation: { [editor] in try await editor.commit(edit) })
            } else if SettingsB20Edit.keys.contains(sender.settingKey) {
                let edit = try SettingsB20Edit(key: sender.settingKey, value: value, subscriptionID: sender.subscriptionID)
                submit(operation: { [editor] in try await editor.commit(edit) })
            } else if SettingsB21Edit.keys.contains(sender.settingKey) {
                let savedValue = usesTESettingsContent && sender.settingKey == .fullscreen
                    ? String(value == "false") : value
                let edit = try SettingsB21Edit(key: sender.settingKey, value: savedValue, subscriptionID: sender.subscriptionID)
                changeBehavior(edit, sender: sender)
            } else {
                let edit = try SettingsB22Edit(key: sender.settingKey, value: value)
                submit(operation: { [editor] in try await editor.commit(edit) })
            }
        } catch { refresh() }
    }
    private func changeBehavior(_ edit: SettingsB21Edit, sender: NSView & SettingsOwnedControl) {
        guard owns(sender) else { return }
        if case .alias(let draft) = edit, let field = sender as? SettingsAliasControl {
            submit(operation: { [editor] in try await editor.commit(edit) }, aliasCompletion: { [weak field] saved in
                field?.resolveSave(submittedText: draft.text, saved: saved)
            })
        } else { submit(operation: { [editor] in try await editor.commit(edit) }) }
    }
    private func submit(operation: @escaping @MainActor () async throws -> SettingsSnapshot,
                        aliasCompletion: ((Bool) -> Void)? = nil) {
        guard !pendingEdit else {
            aliasCompletion?(false)
            errorSource = aliasCompletion == nil ? .persistence : .aliasDraft
            errorMessage = aliasCompletion == nil
                ? SettingsWords.text("Another change is still saving. This edit is not saved; try again after saving finishes.", "另一项更改仍在保存。此次更改尚未保存，请在保存完成后重试。", language)
                : SettingsWords.text("Another change is still saving. This alias is not saved; finish editing again to retry after saving finishes.", "另一项更改仍在保存。此别名尚未保存，请在保存完成后重新结束编辑以重试。", language)
            refresh(); NSAccessibility.post(element: status, notification: .valueChanged)
            return
        }
        pendingEdit = true; errorMessage = nil; errorSource = nil; feedback = nil
        pendingSaveTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.pendingEdit = false; self.refresh() }
            do { _ = try await operation(); aliasCompletion?(true) }
            catch {
                aliasCompletion?(false)
                if aliasCompletion != nil {
                    self.errorSource = .aliasDraft
                    self.errorMessage = SettingsWords.text("This alias is not saved. Check the text and finish editing again to retry, or press Escape to cancel.", "此别名尚未保存。请检查文本并重新结束编辑以重试，或按 Escape 取消。", self.language)
                } else {
                    self.errorSource = .persistence
                    self.errorMessage = (error as? SettingsError) == .staleRevision || (error as? SettingsEditorError) == .staleContext
                        ? SettingsWords.text("Settings changed elsewhere. Review the current value and try again.", "设置已在别处更新，请检查当前值后重试。", self.language)
                        : SettingsWords.text("Could not save this change. The saved settings are retained.", "无法保存此次更改，已保留原设置。", self.language)
                }
                self.refresh(); NSAccessibility.post(element: self.status, notification: .valueChanged)
            }
        }
    }
    private func perform(_ action: SettingsSurfaceAction, sender: NSView & SettingsOwnedControl) {
        guard owns(sender) else { return }
        switch action {
        case .copyDiagnostics:
            if SettingsDiagnosticCopy.copy(editor.context.about, to: clipboard) {
                showFeedback(.copied)
                if errorSource == .clipboard { errorMessage = nil; errorSource = nil }
            } else {
                errorSource = .clipboard; errorMessage = SettingsWords.text("Could not copy diagnostics.", "无法复制诊断信息。", language)
            }
            refresh(); NSAccessibility.post(element: status, notification: .valueChanged)
        case .request(let request): requestHost(request)
        }
    }
    private func requestHost(_ action: SettingsB22Action) {
        do {
            try editor.request(action); showFeedback(.requested)
            if errorSource == .hostAction { errorMessage = nil; errorSource = nil }
        } catch {
            errorSource = .hostAction; errorMessage = SettingsWords.text("This action is unavailable in this build.", "此版本暂不支持该操作。", language)
        }
        refresh(); NSAccessibility.post(element: status, notification: .valueChanged)
    }
    @objc private func previewFirstRun() {
        guard firstRunPreviewButton.isEnabled else { return }; requestHost(.previewFirstRun)
    }
    // Native-control integration tests use these identities without exposing test-only actions in the product.
    /// Reads the retained controls and same store; does not reload, show, focus, edit or capture a window.
    @_spi(SettingsAcceptance) public func acceptanceCheckpoint() async -> SettingsAcceptanceCheckpoint {
        let before=editor.snapshot?.revision,stored=await editor.store.snapshot()
        var controls:[(String,NSView)]=[("settings.search",searchField),("settings.sidebar",sidebar)]
        var popups=[SettingsAcceptancePopup](),editing=0,unsaved=0
        for key in displayedKeys {
            guard let row=rows[key] else{continue}
            for (ordinal,id) in row.choices.keys.sorted().enumerated() {
                guard let choice=row.choices[id] else{continue}
                controls.append(("settings.choice."+key.rawValue,choice))
                popups.append(.init(key:key.rawValue,ordinal:ordinal,selectedIndex:choice.indexOfSelectedItem,itemCount:choice.numberOfItems,enabled:choice.isEnabled))
            }
            for alias in row.aliases.values {
                controls.append(("settings.alias",alias));if alias.editing{editing+=1};if alias.hasUnsavedDraft{unsaved+=1}
            }
            if let shortcut=row.shortcut{controls.append(("settings.shortcut",shortcut))}
            if let order=row.order{controls.append(("settings.order",order))}
            if let action=row.surfaceAction{controls.append(("settings.action."+key.rawValue,action))}
        }
        for alias in inlineAliases.values {
            controls.append(("settings.alias",alias));if alias.editing{editing+=1};if alias.hasUnsavedDraft{unsaved+=1}
        }
        let current=editor.snapshot?.revision
        return .init(surface:.settings,editorRevision:current,storeRevision:stored.revision,
            consistentRevision:before==current && current==stored.revision,isSaving:editor.isSaving,
            windowVisible:window?.isVisible ?? false,windowKey:window?.isKeyWindow ?? false,
            focus:settingsAcceptanceFocus(window:window,controls:controls),
            settings:.init(selectedPane:selectedPaneID,searchLength:searchField.stringValue.count,visibleKeys:displayedKeys.map(\.rawValue)+(aliasServedInline && !displayedKeys.contains(.alias) ? [SettingKey.alias.rawValue] : []),editingAliases:editing,unsavedAliases:unsaved,popups:popups),
            firstRun:nil,loginStateFromContext:editor.context.capabilities.login.rawValue)
    }
    func choice(key: SettingKey, subscriptionID: String = "") -> SettingsChoiceControl? { rows[key]?.choices[subscriptionID] }
    func diagram(key: SettingKey) -> SettingsDiagramView? { rows[key]?.diagram }
    var visibleSettingKeys: [SettingKey] { displayedKeys }
    func aliasControl(subscriptionID: String) -> SettingsAliasControl? { rows[.alias]?.aliases[subscriptionID] ?? inlineAliases[subscriptionID] }
    func shortcutControl(key: SettingKey) -> SettingsShortcutControl? { rows[key]?.shortcut }
    var iconNoticeVisible: Bool { !iconNoticeBox.isHidden }
    var iconNoticeText: String { iconNoticeLabel.stringValue }
    var iconNoticeShortcutButton: NSButton { iconNoticeShortcut }
    var iconNoticeDismissButton: NSButton { iconNoticeClose }
    @objc private func iconNoticeDismiss() { editor.dismissStatusItemNotice() }
    @objc private func iconNoticeSetShortcut() { rows[.openShortcut]?.shortcut?.beginRecording() }
    var orderControl: SettingsOrderControl? { rows[.order]?.order }
    var hintsResetControl: SettingsActionControl? { rows[.resetHints]?.resetHints }
    func actionControl(key: SettingKey) -> SettingsActionControl? { rows[key]?.surfaceAction }
    func revealControl(key: SettingKey) -> SettingsActionControl? { rows[key]?.revealAction }
    /// Wait for the accepted transaction and its UI acknowledgment, not just its store receipt.
    func waitForPendingSave() async { await pendingSaveTask?.value }
}
