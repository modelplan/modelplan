// SPDX-License-Identifier: MIT
import AppKit

/// The former window's own views, hosted by the new Settings window (#3151): a block as wide as the page's column and as
/// tall as its content, so the page scrolls as one. What the hosted views do is unchanged.
@MainActor public class SettingsHostedPane: NSView {
    private final class Column: NSStackView {
        var resized: (() -> Void)?
        override func setFrameSize(_ newSize: NSSize) {
            let height = frame.height
            super.setFrameSize(newSize)
            if abs(height - newSize.height) > 0.5 { resized?() }
        }
    }
    let stack: NSStackView
    /// The focusable views inside, in reading order. A redraw replaces them.
    public private(set) var keyViews: [NSView] = []
    public var onKeyViewsChanged: (() -> Void)?
    /// The content is a different height, so the page places its groups again.
    public var onHeightChange: (() -> Void)?
    private var reportedHeight: CGFloat = 0

    init(width: CGFloat) {
        let column = Column()
        stack = column
        super.init(frame: NSRect(x: 0, y: 0, width: width, height: 0))
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.setHuggingPriority(.required, for: .vertical)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor), stack.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: topAnchor),
        ])
        column.resized = { [weak self] in
            // After the layout pass that moved it.
            DispatchQueue.main.async { self?.reportHeight() }
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    public override var isFlipped: Bool { true }
    public override var intrinsicContentSize: NSSize {
        .init(width: NSView.noIntrinsicMetric, height: ceil(stack.frame.height))
    }

    private func reportHeight() {
        let height = ceil(stack.frame.height)
        guard abs(height - reportedHeight) > 0.5 else { return }
        reportedHeight = height
        invalidateIntrinsicContentSize()
        onHeightChange?()
        updateKeyViews()
    }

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
            if let row = view as? SubscriptionDropRow, row.acceptsFirstResponder {
                return [row] + row.subviews.flatMap(focusable)
            }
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
@MainActor public final class SettingsSubscriptionsPane: SettingsHostedPane {
    private let editor: SettingsEditor
    private let consent: SettingsScopeConsentView
    private let controller: ScopeConsentController
    public private(set) var plugins: SettingsCockpitPluginsView?
    /// Why a row's change was not saved, or nil when a new one starts; the window's one status line says it.
    public var onStatus: ((SettingsText?) -> Void)?
    private var aliases: [String: SettingsAliasControl] = [:]
    private var editorObserver: UUID?
    private var consentObserver: UUID?
    private var pending = false
    private struct PluginKey: Equatable {
        let language: SettingsLanguage, preferences: CockpitPluginPreferences, catalogue: [CockpitPluginDefinition]
    }
    private var pluginKey: PluginKey?
    private var language: SettingsLanguage { editor.snapshot?.preferences.language ?? .fallback }
    public let listPane = SettingsHostedPane(width: 432)
    public var permissionsHeading: NSView? { consent.permissionsHeading }
    /// The new window's look; a change of finish or language gives the views the new one.
    public var look: (any SettingsHostedLook)? {
        didSet {
            guard look !== oldValue else { return }
            consent.listPane = look == nil ? nil : listPane
            consent.look = look
            plugins?.look = look
            for field in aliases.values { dress(field) }
            padCard()
        }
    }

    public init(editor: SettingsEditor, entry: ScopeConsentEntry, look: (any SettingsHostedLook)? = nil) {
        self.editor = editor
        consent = entry.view
        controller = entry.controller
        super.init(width: 432)
        self.look = look
        consent.listPane = look == nil ? nil : listPane
        consent.look = look
        add(consent)
        padCard()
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
        view.look = look
        plugins = view
        add(view)
        padCard()
        refreshPlugins()
    }
    /// The card ends where the pane does. The plugin rows bring their own room below; the consent view brings none.
    private func padCard() {
        stack.edgeInsets.bottom = look != nil && plugins == nil ? SettingsScopeConsentView.cardPadding : 0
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
    public func toggleAvailableTools() { consent.toggleAvailableTools() }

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
        consent.rowActions.keyViewsChanged = { [weak self] in
            self?.listPane.updateKeyViews()
            self?.updateKeyViews()
        }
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
        dress(field)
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

    private func dress(_ field: SettingsAliasControl) {
        if let look { look.dress(field, .name) }
    }

    private func showError(_ message: SettingsText?) { onStatus?(message) }

    /// One change at a time, as in the former window; a refused one says so and keeps the saved value.
    private func submit(alias: SettingsAliasControl? = nil, text: String = "",
                        operation: @escaping @MainActor () async throws -> SettingsSnapshot) {
        guard !pending else {
            alias?.resolveSave(submittedText: text, saved: false)
            showError(.init("Another change is still saving. This edit is not saved; try again after saving finishes.", "另一项更改仍在保存。此次更改尚未保存，请在保存完成后重试。"))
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
                    ? .init("Not saved. Press Return to retry, or Escape to cancel.", "还没保存。按回车重试，或按 Escape 取消。")
                    : SettingsEditor.saveFailure(error))
            }
        }
    }
    /// The alias field of one row (for checks).
    func aliasControl(subscriptionID: String) -> SettingsAliasControl? { aliases[subscriptionID] }
}
