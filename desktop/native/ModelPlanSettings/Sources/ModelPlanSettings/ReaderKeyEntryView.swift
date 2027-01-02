// SPDX-License-Identifier: MIT
import AppKit

/// The small "enter a key" fix action for one key-only provider: a secure field, a Global/China
/// picker (GLM only), Test, Save and Remove, and one line of help. It is created once and reused, so
/// re-rendering the Subscriptions area never clears what the user is typing.
@MainActor final class ReaderKeyEntryView: NSStackView, NSTextFieldDelegate {
    let entry: ReaderKeyEntry
    private var language: SettingsLanguage
    private let title = NSTextField(labelWithString: "")
    private let field = NSSecureTextField()
    private let picker = SettingsDressablePopup(frame: .zero, pullsDown: false)
    private var actions: NSStackView!
    /// #3151: the new window's fonts and faces. Set once on the entry that is reused, so typing is kept.
    var look: (any SettingsHostedLook)? { didSet { if look !== oldValue { dress(from: oldValue) } } }
    private let help = SettingsHostedLabel(wrappingLabelWithString: "")
    private let result = SettingsHostedLabel(wrappingLabelWithString: "")
    private let otherKey = SettingsHostedLabel(wrappingLabelWithString: "")
    /// P2-54: a key found in the Keychain without a record, or one that only the signed app reads.
    private let keychain = SettingsHostedLabel(wrappingLabelWithString: "")
    private lazy var keychainHeight = keychain.heightAnchor.constraint(greaterThanOrEqualToConstant: 0)
    /// #2986: the provider refused the saved key; Replace and Remove are the steps.
    private let refused = SettingsHostedLabel(wrappingLabelWithString: "")
    /// Sentences longer than one line: the standing line about the key and the result of the last press.
    private var wrapping: [NSTextField] { [keychain, result] }
    private var useFound: ConnectionButton!
    private var test: ConnectionButton!
    private var save: ConnectionButton!
    private var remove: ConnectionButton!
    /// GLM only: opens the region's official console, where a key is created (owner 11-22).
    private var getKey: ConnectionButton?
    var buttons: [ConnectionButton] { [test, save, useFound, remove] }
    /// The host row also needs changes between two states that both have a saved key.
    var onPresenceChange: (() -> Void)?
    /// Called when Remove took the key away, before the host hears that none is saved.
    var onRemoved: (() -> Void)?
    private var lastStatus = ReaderKeyStatus(present: false, region: nil)

    /// Inline in a tool row: the heading names the action ("Add a key") or says that a key is saved, not the
    /// provider the row already names.
    private let inline: Bool

    init(entry: ReaderKeyEntry, language: SettingsLanguage, inline: Bool = false) {
        self.entry = entry; self.language = language; self.inline = inline
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 6
        let id = "readerkey." + entry.provider.rawValue
        setAccessibilityIdentifier(id)
        title.font = .systemFont(ofSize: 12, weight: .semibold)
        field.setAccessibilityIdentifier(id + ".field"); field.delegate = self
        field.setAccessibilityLabel(SettingsWords.text("API key", "密钥", language))
        field.widthAnchor.constraint(greaterThanOrEqualToConstant: 280).isActive = true
        picker.setAccessibilityIdentifier(id + ".region")
        for region in ReaderKeyRegion.allCases { picker.addItem(withTitle: ""); picker.lastItem?.representedObject = region.rawValue }
        picker.target = self; picker.action = #selector(regionChanged)
        help.font = .systemFont(ofSize: 11); help.textColor = .secondaryLabelColor
        result.font = .systemFont(ofSize: 12); result.setAccessibilityIdentifier(id + ".result")
        otherKey.font = .systemFont(ofSize: 12); otherKey.textColor = .secondaryLabelColor; otherKey.setAccessibilityIdentifier(id + ".otherkey")
        keychain.font = .systemFont(ofSize: 12); keychain.textColor = .secondaryLabelColor; keychain.setAccessibilityIdentifier(id + ".keychain")
        useFound = ConnectionButton(title: "", identifier: id + ".usefound") { [weak self] in
            guard let entry = self?.entry else { return }; Task { @MainActor in await entry.useFound() }
        }
        test = ConnectionButton(title: "", identifier: id + ".test") { [weak self] in
            guard let entry = self?.entry else { return }; Task { @MainActor in await entry.test() }
        }
        save = ConnectionButton(title: "", identifier: id + ".save") { [weak self] in
            guard let entry = self?.entry else { return }; Task { @MainActor in await entry.save() }
        }
        remove = ConnectionButton(title: "", identifier: id + ".remove") { [weak self] in
            guard let entry = self?.entry else { return }; Task { @MainActor in await entry.remove() }
        }
        refused.font = .systemFont(ofSize: 12); refused.setAccessibilityIdentifier(id + ".refused")
        addArrangedSubview(title)
        addArrangedSubview(refused)
        addArrangedSubview(otherKey)
        addArrangedSubview(keychain)
        if entry.provider.hasRegion { addArrangedSubview(picker) }
        addArrangedSubview(field)
        if entry.provider.hasRegion {
            getKey = ConnectionButton(title: "", identifier: id + ".getkey") { [weak self] in
                guard let region = self?.entry.region else { return }; NSWorkspace.shared.open(region.keyConsoleURL)
            }
        }
        actions = NSStackView(views: [test, save, useFound, remove] + (getKey.map { [$0] } ?? []))
        addArrangedSubview(actions)
        addArrangedSubview(help)
        addArrangedSubview(result)
        // The stack aligns the label's alignment rect. Leave room for the frame
        // beyond its trailing edge, as the hosted row does for its own text fields.
        for label in wrapping {
            label.widthAnchor.constraint(equalTo: widthAnchor, constant: -label.alignmentRectInsets.right).isActive = true
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            label.setContentCompressionResistancePriority(.required, for: .vertical)
        }
        entry.onChange = { [weak self] in
            guard let self else { return }
            self.refresh()
            if self.entry.status != self.lastStatus {
                self.lastStatus = self.entry.status
                self.onPresenceChange?()
            }
        }
        entry.onRemoved = { [weak self] in self?.onRemoved?() }
        refresh()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    override func layout() {
        super.layout()
        for label in wrapping where !label.isHidden {
            let width = label.bounds.width
            guard width > 0, label.preferredMaxLayoutWidth != width else { continue }
            label.preferredMaxLayoutWidth = width
            label.invalidateIntrinsicContentSize()
        }
        // A first Save can reveal the line in an already laid-out row. Its intrinsic height
        // can still be one line, even though the cell wraps the last words above the picker.
        guard !keychain.isHidden, keychain.bounds.width > 0, let cell = keychain.cell else { return }
        let bounds = NSRect(x: 0, y: 0, width: keychain.bounds.width, height: 10_000)
        let textSize = cell.drawingRect(forBounds: bounds).size
        let text = keychain.attributedStringValue.boundingRect(with: textSize, options: [.usesLineFragmentOrigin, .usesFontLeading])
        let height = ceil(max(cell.cellSize(forBounds: bounds).height, text.height))
        if keychainHeight.constant != height { keychainHeight.constant = height }
    }

    private var fieldWell: SettingsFieldWell?
    private lazy var fieldWidth: NSLayoutConstraint? = self.field.constraints.first(where: { $0.firstAttribute == .width })
    /// The entry is only ever moved from the former window's look to the new window's; going back restores the plain views.
    private func dress(from previous: (any SettingsHostedLook)?) {
        let keys = actions.arrangedSubviews.compactMap { $0 as? SettingsDressableButton }
        guard let look else {
            guard previous != nil else { return }
            for key in keys { key.dress = nil; key.isBordered = true; key.focusRingType = .default }
            picker.dress = nil; picker.isBordered = true; picker.focusRingType = .default
            if let well = fieldWell, let index = arrangedSubviews.firstIndex(of: well) {
                field.removeFromSuperview(); well.removeFromSuperview(); fieldWell = nil
                field.isBezeled = true; field.drawsBackground = true; field.focusRingType = .default
                field.font = nil; field.textColor = .controlTextColor
                insertArrangedSubview(field, at: index)
                fieldWidth?.isActive = true
            }
            title.font = .systemFont(ofSize: 12, weight: .semibold); title.textColor = .labelColor
            help.font = .systemFont(ofSize: 11); help.textColor = .secondaryLabelColor
            for text in [result, refused] { text.font = .systemFont(ofSize: 12); text.textColor = .labelColor }
            for text in [otherKey, keychain] { text.font = .systemFont(ofSize: 12); text.textColor = .secondaryLabelColor }
            for text in [help, result, refused, otherKey, keychain] { text.printsLikeWindow = false }
            return
        }
        look.dress(title, .name)
        for text in [result, refused, otherKey, keychain, help] { look.dress(text, .note) }
        for key in keys { key.dress = .init(look: look, face: .key) }
        picker.dress = .init(look: look, face: .popup)
        if fieldWell == nil, let index = arrangedSubviews.firstIndex(of: field) {
            fieldWidth?.isActive = false
            field.removeFromSuperview()
            let well = SettingsFieldWell(field, look: look, width: 280)
            insertArrangedSubview(well, at: index)
            fieldWell = well
        }
        arrangeActions()
    }
    /// Keys that do not fit beside each other in the window's column go in two columns' worth of lines.
    private func arrangeActions() {
        guard look != nil else { actions.orientation = .horizontal; return }
        let shown = actions.arrangedSubviews.filter { !$0.isHidden }
        let width = shown.reduce(-actions.spacing) { $0 + $1.intrinsicContentSize.width + actions.spacing }
        actions.orientation = width > 380 ? .vertical : .horizontal
        actions.alignment = width > 380 ? .leading : .centerY
    }

    /// Bring the field into view and put the cursor in it (the row's "Add key" fix).
    func focusField() { field.scrollToVisible(field.bounds); window?.makeFirstResponder(field) }
    func apply(language: SettingsLanguage) { self.language = language; field.setAccessibilityLabel(SettingsWords.text("API key", "密钥", language)); refresh() }

    func controlTextDidChange(_ notification: Notification) {
        guard notification.object as AnyObject? === field else { return }
        entry.setTyped(field.stringValue)
    }
    @objc private func regionChanged() {
        if let raw = picker.selectedItem?.representedObject as? String, let region = ReaderKeyRegion(rawValue: raw) { entry.region = region }
    }

    private func refresh() {
        // #2986: the field stays empty once a key is saved, so the heading and the placeholder say there is one.
        let saved = entry.status.present
        // An unconfirmed save (#4292) can be removed but not replaced, so nothing here offers that.
        let unconfirmed = entry.status.saveUnconfirmed
        title.stringValue = !inline ? entry.provider.title.value(language)
            : unconfirmed ? ReaderKeyStatus.unconfirmedReason.value(language)
            : saved ? SettingsWords.text("A key is saved", "已保存密钥", language)
            // #3404: without a key an API account has no reading, so its key is not optional.
            : entry.provider.isAPIAccount ? SettingsWords.text("Add a key", "添加密钥", language)
            : SettingsWords.text("Add a key (optional)", "添加密钥（可选）", language)
        field.placeholderString = saved && !unconfirmed ? SettingsWords.text("Paste a new key to replace it", "粘贴新密钥可替换", language)
            : SettingsWords.text("Paste your API key", "粘贴你的密钥", language)
        if field.stringValue != entry.typed { field.stringValue = entry.typed }
        for (index, region) in ReaderKeyRegion.allCases.enumerated() {
            picker.item(at: index)?.title = region.title.value(language)
            if region == entry.region { picker.selectItem(at: index) }
        }
        test.title = language == .english ? "Test" : "测试"
        let isRefused = saved && entry.status.refused && !unconfirmed
        refused.stringValue = isRefused ? ReaderKeyStatus.problemLine(unusable: entry.status.unusable).value(language) : ""
        refused.isHidden = !isRefused
        save.title = isRefused ? SettingsWords.text("Replace", "更换", language) : language == .english ? "Save" : "保存"
        useFound.title = language == .english ? "Use this key" : "使用这个密钥"
        remove.title = language == .english ? "Remove" : "移除"
        getKey?.title = language == .english ? "Get a key" : "获取密钥"
        test.isEnabled = entry.canTest; save.isEnabled = entry.canSave; remove.isEnabled = entry.canRemove
        useFound.isEnabled = entry.canUseFound; useFound.isHidden = !entry.status.foundInKeychain
        keychain.stringValue = entry.status.keychainLine?.value(language) ?? ""
        keychain.isHidden = keychain.stringValue.isEmpty
        keychainHeight.isActive = !keychain.isHidden
        needsLayout = true
        field.isEnabled = !entry.isBusy; picker.isEnabled = !entry.isBusy
        help.stringValue = entry.provider.help.value(language)
        result.stringValue = entry.isBusy ? (language == .english ? "Checking…" : "检查中…") : (entry.message?.value(language) ?? "")
        result.isHidden = result.stringValue.isEmpty || result.stringValue == keychain.stringValue
        // Save can replace the one-line progress label with a wrapped result at the same width.
        for label in wrapping { label.invalidateIntrinsicContentSize() }
        otherKey.stringValue = saved && entry.status.otherKeyFound && !isRefused && !unconfirmed ? ReaderKeyStatus.otherKeyLine.value(language) : ""
        otherKey.isHidden = otherKey.stringValue.isEmpty
        if look != nil {
            for key in actions.arrangedSubviews { key.invalidateIntrinsicContentSize() }
            picker.invalidateIntrinsicContentSize()
            arrangeActions()
        }
    }
}

/// The whole optional "add a key" area: a heading, one sentence, and one entry per key-only provider.
/// Created once per host and reused, so re-rendering the host never clears what is being typed.
@MainActor final class ReaderKeySection: NSStackView {
    private let entries: [ReaderKeyEntryView]
    private var inlineEntries: [ReaderKeyProvider: ReaderKeyEntryView] = [:]
    private let backend: ReaderKeyBackend
    private let heading = NSTextField(wrappingLabelWithString: "")
    private let note = NSTextField(wrappingLabelWithString: "")
    private var language: SettingsLanguage
    var look: (any SettingsHostedLook)? { didSet { for view in entries + Array(inlineEntries.values) { view.look = look } } }
    /// The host re-renders its rows when an inline entry's status changes.
    var onPresenceChange: (() -> Void)?
    /// A row's entry removed its key (#3404: the host keeps the result where it can be seen).
    var onKeyRemoved: ((ReaderKeyProvider) -> Void)?

    init(backend: ReaderKeyBackend, language: SettingsLanguage) {
        self.language = language; self.backend = backend
        entries = ReaderKeyProvider.allCases.map { ReaderKeyEntryView(entry: .init(provider: $0, backend: backend), language: language) }
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 8
        setAccessibilityIdentifier("readerkey.section")
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        note.font = .systemFont(ofSize: 12); note.textColor = .secondaryLabelColor
        addArrangedSubview(heading); addArrangedSubview(note)
        for entry in entries { addArrangedSubview(entry) }
        refresh()
        for entry in entries { let model = entry.entry; Task { @MainActor in await model.load() } }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    func apply(language: SettingsLanguage) {
        self.language = language; for entry in entries + Array(inlineEntries.values) { entry.apply(language: language) }; refresh()
    }
    /// One provider's entry for its own tool row (created once per provider and reused, so a re-render of the
    /// row never clears what is being typed).
    func inlineEntry(for provider: ReaderKeyProvider) -> ReaderKeyEntryView {
        if let existing = inlineEntries[provider] { existing.apply(language: language); return existing }
        let view = ReaderKeyEntryView(entry: .init(provider: provider, backend: backend), language: language, inline: true)
        view.look = look
        view.onPresenceChange = { [weak self] in self?.onPresenceChange?() }
        view.onRemoved = { [weak self] in self?.onKeyRemoved?(provider) }
        inlineEntries[provider] = view
        let model = view.entry; Task { @MainActor in await model.load() }
        return view
    }
    func removalNote(for provider: ReaderKeyProvider) -> NSView? {
        guard let message = inlineEntries[provider]?.entry.message, message == ReaderKeyOutcome.removed.message else { return nil }
        // The live result stays in the key area, even while its stack detaches hidden views.
        let label = SettingsHostedLabel(wrappingLabelWithString: message.value(language))
        label.setAccessibilityIdentifier("readerkey." + provider.rawValue + ".result")
        label.font = .systemFont(ofSize: 12)
        look?.dress(label, .note)
        return label
    }
    /// macrev2/macrevd-795-1: after each accepted reading the inline entries ask the engine again, so the
    /// "another key" line follows a detected key that appeared, changed or went away.
    func refreshStatus() {
        for view in inlineEntries.values { let model = view.entry; Task { @MainActor in await model.refreshStatus() } }
    }
    func dismiss() { for entry in entries { entry.entry.dismiss() }; for entry in inlineEntries.values { entry.entry.dismiss() } }
    private func refresh() {
        heading.stringValue = language == .english ? "Add a key (optional)" : "添加密钥（可选）"
        note.stringValue = language == .english
            ? "A key you enter here is used instead of one found on this Mac."
            : "填了密钥就用这个，不用本机找到的。"
    }
}
