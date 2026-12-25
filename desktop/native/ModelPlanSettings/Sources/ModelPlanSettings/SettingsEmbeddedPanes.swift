// SPDX-License-Identifier: MIT
import AppKit

/// The former window's own views, hosted by the new Settings window (#3151): a column of fixed height that scrolls,
/// so a long list does not grow the window without end. What the hosted views do is unchanged.
@MainActor public class SettingsScrollingPane: NSView {
    private final class Column: NSView { override var isFlipped: Bool { true } }
    let stack = NSStackView()
    private let scroll = NSScrollView()
    private let height: CGFloat
    /// The focusable views inside, in reading order. A redraw replaces them.
    public private(set) var keyViews: [NSView] = []
    public var onKeyViewsChanged: (() -> Void)?

    init(height: CGFloat) {
        self.height = height
        super.init(frame: .zero)
        let column = Column()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = column
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        for view in [scroll, column, stack] { view.translatesAutoresizingMaskIntoConstraints = false }
        addSubview(scroll)
        column.addSubview(stack)
        // As wide as the page; content that cannot shrink that far keeps its width and scrolls sideways.
        let fitted = column.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor)
        fitted.priority = .dragThatCannotResizeWindow
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
            column.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            column.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            column.widthAnchor.constraint(greaterThanOrEqualTo: scroll.contentView.widthAnchor), fitted,
            stack.leadingAnchor.constraint(equalTo: column.leadingAnchor), stack.trailingAnchor.constraint(equalTo: column.trailingAnchor),
            stack.topAnchor.constraint(equalTo: column.topAnchor), stack.bottomAnchor.constraint(equalTo: column.bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    public override var intrinsicContentSize: NSSize { .init(width: NSView.noIntrinsicMetric, height: height) }

    func add(_ view: NSView) {
        stack.addArrangedSubview(view)
        view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }

    /// Reads the focusable views once the hosted views have redrawn.
    func scheduleKeyViews() {
        DispatchQueue.main.async { [weak self] in self?.updateKeyViews() }
    }

    public func updateKeyViews() {
        func focusable(in view: NSView) -> [NSView] {
            guard !view.isHidden else { return [] }
            if view is NSControl, view.acceptsFirstResponder { return [view] }
            return view.subviews.flatMap(focusable)
        }
        let found = focusable(in: stack)
        guard !found.elementsEqual(keyViews, by: { $0 === $1 }) else { return }
        keyViews = found
        onKeyViewsChanged?()
    }
}

/// Subscriptions on the new window: the consent view (reading permissions, the keys, subscription rows, paths, plugin
/// install) and the cockpit plugin rows. The row edits are the ones the former window commits; none changes consent
/// or where a key is stored.
@MainActor public final class SettingsSubscriptionsPane: SettingsScrollingPane {
    private let editor: SettingsEditor
    private let consent: SettingsScopeConsentView
    private let controller: ScopeConsentController
    public private(set) var plugins: SettingsCockpitPluginsView?
    private let status = NSTextField(wrappingLabelWithString: "")
    private var aliases: [String: SettingsAliasControl] = [:]
    private var editorObserver: UUID?
    private var consentObserver: UUID?
    private var pending = false
    private struct PluginKey: Equatable {
        let language: SettingsLanguage, preferences: CockpitPluginPreferences, catalogue: [CockpitPluginDefinition]
    }
    private var pluginKey: PluginKey?
    private var language: SettingsLanguage { editor.snapshot?.preferences.language ?? .fallback }

    public init(editor: SettingsEditor, entry: ScopeConsentEntry) {
        self.editor = editor
        consent = entry.view
        controller = entry.controller
        super.init(height: 360)
        status.font = .systemFont(ofSize: 12)
        status.textColor = UIToken.critText
        status.setAccessibilityIdentifier("settings.status")
        status.isHidden = true
        add(status)
        add(consent)
        // Another presentation may have drawn the rows with alias fields of its own; draw them again with these.
        consent.setSubscriptionRows(nil)
        editorObserver = editor.observeChanges { [weak self] in self?.refresh() }
        consentObserver = controller.observe { [weak self] in self?.scheduleKeyViews() }
        refresh()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    deinit {
        MainActor.assumeIsolated {
            if let editorObserver { editor.removeChangeObserver(editorObserver) }
            if let consentObserver { controller.removeObserver(consentObserver) }
        }
    }

    /// CKP-PLG-54 (D376): the former window's Plugins pane, under the subscriptions.
    public func attachCockpitPlugins(_ model: CockpitPluginSettingsModel) {
        guard plugins == nil else { return }
        let view = SettingsCockpitPluginsView(model: model, language: language)
        plugins = view
        add(view)
        refreshPlugins()
    }
    /// Redraws the plugin rows only when something they show changed, so an engine update leaves focus where it is.
    public func refreshPlugins() {
        guard let plugins else { return }
        let key = PluginKey(language: language, preferences: plugins.model.preferences, catalogue: plugins.model.catalogue)
        if key != pluginKey { pluginKey = key; plugins.applyEmbedded(language: language) }
        scheduleKeyViews()
    }

    /// A link to one tool or list (a Deck row, a widget card): the consent view scrolls to it and marks it.
    public func reveal(_ key: String) { consent.revealConnectTarget(key) }

    public func refresh() {
        guard let snapshot = editor.snapshot else { return }
        wireRows(snapshot)
        refreshPlugins()
        scheduleKeyViews()
    }

    private func wireRows(_ snapshot: SettingsSnapshot) {
        let subscriptions = editor.context.subscriptions
        let ordered = (try? snapshot.preferences.presentedSubscriptionIDs(subscriptions.map(\.id), includingHidden: true)) ?? subscriptions.map(\.id)
        consent.rowActions.setVisible = { [weak self] id, visible in
            guard let self else { return }
            self.submit { [editor = self.editor] in try await editor.commit(SettingsB21Edit.visible(id, visible)) }
        }
        consent.rowActions.aliasField = { [weak self] id in self?.aliasField(id) }
        let known = Set(subscriptions.map(\.id))
        for id in Array(aliases.keys) where !known.contains(id) { aliases.removeValue(forKey: id)?.retire() }
        for sub in subscriptions {
            let field = aliasField(sub.id)
            field.configure(committed: snapshot.preferences.subscriptionSettings[sub.id]?.alias ?? "", language: language)
            field.isEnabled = (!editor.isSaving && !pending) || field.editing
            field.setAccessibilityLabel(SettingsWords.text("Alias: ", "别名：", language) + sub.name.value(language))
            field.placeholderString = SettingsWords.text("Alias", "别名", language)
        }
        consent.rowActions.resetOrder = { [weak self] in
            guard let self else { return }
            self.submit { [editor = self.editor] in try await editor.commit(SettingsB21Edit.resetOrder) }
        }
        consent.rowActions.move = { [weak self] id, delta in
            guard let self, let current = self.editor.snapshot else { return }
            let stable = self.editor.context.subscriptions.filter { !$0.isUnstable }.map(\.id)
            guard let order = try? current.preferences.presentedSubscriptionIDs(stable, includingHidden: true),
                  let from = order.firstIndex(of: id), order.indices.contains(from + delta) else { return }
            self.submit { [editor = self.editor] in
                try await editor.commit(SettingsB21Edit.moveSubscription(id, to: from + delta, expectedOrder: order))
            }
        }
        consent.apply(language: language)
        consent.setSubscriptionRows(SubscriptionRowsContext(subscriptions: subscriptions, orderedIDs: ordered,
                                                            hiddenIDs: snapshot.preferences.subscriptions.hiddenIDs,
                                                            canSave: !editor.isSaving && !pending,
                                                            canResetOrder: !snapshot.preferences.subscriptions.order.isEmpty))
    }

    private func aliasField(_ id: String) -> SettingsAliasControl {
        if let field = aliases[id] { return field }
        let field = SettingsAliasControl(subscriptionID: id)
        field.font = .systemFont(ofSize: 12)
        field.placeholderString = SettingsWords.text("Alias", "别名", language)
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(equalToConstant: SettingsGrid.alias).isActive = true
        field.onFinish = { [weak self] sender, draft in
            guard let self, self.aliases[id] === sender, sender.isEnabled, !sender.isRetired else { return }
            self.submit(alias: sender, text: draft.text) { [editor = self.editor] in try await editor.commit(SettingsB21Edit.alias(draft)) }
        }
        field.onDraftCleared = { [weak self] _ in self?.showError(nil) }
        aliases[id] = field
        return field
    }

    private func showError(_ message: String?) {
        status.stringValue = message ?? ""
        status.isHidden = message == nil
        if message != nil { NSAccessibility.post(element: status, notification: .valueChanged) }
    }

    /// One change at a time, as in the former window; a refused one says so and keeps the saved value.
    private func submit(alias: SettingsAliasControl? = nil, text: String = "",
                        operation: @escaping @MainActor () async throws -> SettingsSnapshot) {
        guard !pending else {
            alias?.resolveSave(submittedText: text, saved: false)
            showError(SettingsWords.text("Another change is still saving. This edit is not saved; try again after saving finishes.", "另一项更改仍在保存。此次更改尚未保存，请在保存完成后重试。", language))
            return
        }
        pending = true
        showError(nil)
        Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.pending = false; self.refresh() }
            do {
                _ = try await operation()
                alias?.resolveSave(submittedText: text, saved: true)
            } catch {
                alias?.resolveSave(submittedText: text, saved: false)
                self.showError(alias != nil
                    ? SettingsWords.text("This alias is not saved. Check the text and finish editing again to retry, or press Escape to cancel.", "此别名尚未保存。请检查文本并重新结束编辑以重试，或按 Escape 取消。", self.language)
                    : SettingsWords.text("Could not save this change. The saved settings are retained.", "无法保存此次更改，已保留原设置。", self.language))
            }
        }
    }
    /// The alias field of one row (for checks).
    func aliasControl(subscriptionID: String) -> SettingsAliasControl? { aliases[subscriptionID] }
}

/// Data & Privacy on the new window: the local usage history import.
@MainActor public final class SettingsHistoryImportPane: SettingsScrollingPane {
    private let model: HistoryImportModel
    private let view: SettingsHistoryImportView
    public init(model: HistoryImportModel, language: SettingsLanguage) {
        self.model = model
        view = SettingsHistoryImportView(model: model, language: language)
        super.init(height: 180)
        add(view)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    /// The page is on screen: redraw in the saved language and ask for the state once, as the former window does.
    public func refresh(language: SettingsLanguage) {
        view.apply(language: language)
        if model.status == nil { Task { [model] in await model.refreshIfNeeded() } }
        scheduleKeyViews()
    }
}
