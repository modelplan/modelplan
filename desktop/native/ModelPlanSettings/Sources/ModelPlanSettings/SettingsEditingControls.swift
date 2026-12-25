// SPDX-License-Identifier: MIT
import AppKit

@MainActor protocol SettingsOwnedControl: AnyObject {
    var settingKey: SettingKey { get }
    var subscriptionID: String? { get }
    var isEnabled: Bool { get set }
    var isRetired: Bool { get }
    func retire()
}

@MainActor final class SettingsActionControl: NSButton, SettingsOwnedControl {
    let settingKey: SettingKey
    let subscriptionID: String? = nil
    private(set) var isRetired = false
    var onInvoke: ((SettingsActionControl) -> Void)?
    init(key: SettingKey) {
        settingKey = key; super.init(frame: .zero); bezelStyle = .rounded
        target = self; action = #selector(invoke)
        setAccessibilityIdentifier("settings." + key.rawValue)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    @objc private func invoke() { guard isEnabled, !isRetired else { return }; onInvoke?(self) }
    override func sendAction(_ action: Selector?, to target: Any?) -> Bool {
        guard isEnabled, !isRetired else { return false }; return super.sendAction(action, to: target)
    }
    override func accessibilityPerformPress() -> Bool {
        guard isEnabled, !isRetired else { return false }; return super.accessibilityPerformPress()
    }
    func retire() { isRetired = true; isEnabled = false; target = nil; action = nil; onInvoke = nil }
}

@MainActor final class SettingsAliasControl: NSTextField, NSTextFieldDelegate, SettingsOwnedControl {
    let settingKey: SettingKey = .alias
    let subscriptionID: String?
    private(set) var isRetired = false
    private(set) var editing = false
    private var committed = "", cancelled = false
    private var unconfirmedText: String?
    var hasUnsavedDraft: Bool { unconfirmedText != nil }
    private var language: SettingsLanguage = .fallback
    var onFinish: ((SettingsAliasControl, AliasDraft) -> Void)?
    var onDraftCleared: ((SettingsAliasControl) -> Void)?
    /// Set where the field is shown only while it is edited (#3151): editing ended, and whether a key asked for it
    /// (Return or Escape), so the focus goes back to the name.
    var onEditingEnded: ((SettingsAliasControl, _ byCommand: Bool) -> Void)?
    private var endingByCommand = false
    var committedAlias: String { committed }
    /// The saved alias or the unsaved text changed; the row's name follows it.
    var onStateChanged: (() -> Void)?
    init(subscriptionID: String) {
        self.subscriptionID = subscriptionID
        super.init(frame: .zero); delegate = self; isEditable = true; isSelectable = true
        setAccessibilityIdentifier("settings.alias." + subscriptionID)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    func configure(committed: String, language: SettingsLanguage) {
        self.committed = committed; self.language = language
        refreshDraft()
    }
    private func refreshDraft() {
        if !editing { stringValue = unconfirmedText ?? committed }
        setAccessibilityHelp(unconfirmedText == nil ? nil : language == .english
            ? "Not saved. Finish editing again to retry, or press Escape to cancel."
            : "尚未保存。重新结束编辑以重试，或按 Escape 取消。")
        onStateChanged?()
    }
    func resolveSave(submittedText: String, saved: Bool) {
        guard !isRetired, unconfirmedText == submittedText else { return }
        if saved { clearDraft() } else { refreshDraft() }
    }
    private func clearDraft() {
        let hadDraft = unconfirmedText != nil
        unconfirmedText = nil; refreshDraft()
        if hadDraft { onDraftCleared?(self) }
    }
    var draft: AliasDraft {
        var draft = AliasDraft(subscriptionID: subscriptionID!, committed: committed)
        draft.input(stringValue, composing: (currentEditor() as? NSTextView)?.hasMarkedText() == true)
        return draft
    }
    func controlTextDidBeginEditing(_ obj: Notification) { guard !isRetired else { return }; editing = true; cancelled = false }
    func controlTextDidEndEditing(_ obj: Notification) {
        defer { if !editing { let byCommand = endingByCommand; endingByCommand = false; onEditingEnded?(self, byCommand) } }
        guard !isRetired, !cancelled, isEnabled else { editing = false; return }
        let value = draft
        guard !value.composing else { return }
        editing = false
        guard value.text != committed else { clearDraft(); return }
        // End-editing is not a save receipt. Retain the completed text through busy/failed refreshes.
        unconfirmedText = value.text; refreshDraft()
        onFinish?(self, value)
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        guard !isRetired else { return true }
        // Let the input method finish/cancel marked text before interpreting Return/Escape as a form command.
        guard !textView.hasMarkedText() else { return false }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            cancelled = true; textView.string = committed; stringValue = committed; clearDraft()
            endingByCommand = true
            window?.makeFirstResponder(nil)
            // Escape before anything was typed ends no editing, so no notification follows.
            if endingByCommand { endingByCommand = false; editing = false; onEditingEnded?(self, true) }
            return true
        }
        if commandSelector == #selector(NSResponder.insertNewline(_:)), onEditingEnded != nil {
            endingByCommand = true
            window?.makeFirstResponder(nil)
            if endingByCommand { endingByCommand = false; editing = false; onEditingEnded?(self, true) }
            return true
        }
        return false
    }
    override func becomeFirstResponder() -> Bool { !isRetired && super.becomeFirstResponder() }
    func retire() {
        isRetired = true; cancelled = true; unconfirmedText = nil; isEnabled = false; isEditable = false; isSelectable = false
        onFinish = nil; onDraftCleared = nil; onEditingEnded = nil; onStateChanged = nil; target = nil; action = nil; delegate = nil
    }
}

@MainActor final class SettingsShortcutControl: NSButton, SettingsOwnedControl {
    let settingKey: SettingKey
    let subscriptionID: String? = nil
    private(set) var isRetired = false
    private(set) var recording = false
    private var chord: ShortcutChord
    private var language: SettingsLanguage = .fallback
    var onRecord: ((SettingsShortcutControl, ShortcutChord) -> Void)?
    override var acceptsFirstResponder: Bool { !isRetired && isEnabled }
    init(key: SettingKey, chord: ShortcutChord) {
        settingKey = key; self.chord = chord
        super.init(frame: .zero); bezelStyle = .rounded; target = self; action = #selector(beginRecording)
        setAccessibilityIdentifier("settings." + key.rawValue)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    func configure(chord: ShortcutChord, language: SettingsLanguage) {
        self.chord = chord; self.language = language
        if !recording { title = Self.label(chord, language: language) }
        setAccessibilityLabel(settingKey == .openShortcut
            ? (language == .english ? "Open Deck shortcut" : "打开完整面板快捷键")
            : (language == .english ? "Find Quota Bar shortcut" : "找到额度条快捷键"))
        setAccessibilityValueDescription(Self.label(chord, language: language))
        setAccessibilityHelp(language == .english ? "Press to record a shortcut. Escape cancels." : "按下以录制快捷键；Escape 取消。")
    }
    static func label(_ chord: ShortcutChord, language: SettingsLanguage = .english) -> String {
        if chord.isUnassigned { return language == .english ? "Not assigned" : "未设置" }
        let symbols: [(ShortcutChord.Modifier, String)] = [(.control,"⌃"),(.option,"⌥"),(.shift,"⇧"),(.command,"⌘")]
        return symbols.filter { chord.modifiers.contains($0.0) }.map(\.1).joined() + chord.key
    }
    @objc func beginRecording() {
        guard !isRetired, isEnabled else { return }
        window?.makeFirstResponder(self); recording = true
        title = language == .english ? "Type shortcut…" : "输入快捷键…"
    }
    @discardableResult func record(key: String, modifiers: Set<ShortcutChord.Modifier>, repeated: Bool = false) -> Bool {
        guard recording, isEnabled, !isRetired, !repeated else { return false }
        let candidate = ShortcutChord(key.uppercased(), modifiers: modifiers)
        guard candidate.isValid else { return false }
        recording = false; title = Self.label(chord, language: language); onRecord?(self, candidate); return true
    }
    private func handle(_ event: NSEvent) -> Bool {
        guard recording, !isRetired else { return false }
        if event.keyCode == 53 { cancelRecording(); return true }
        var modifiers = Set<ShortcutChord.Modifier>()
        for (flag, value) in [(NSEvent.ModifierFlags.command, ShortcutChord.Modifier.command),(.control,.control),(.option,.option),(.shift,.shift)] {
            if event.modifierFlags.contains(flag) { modifiers.insert(value) }
        }
        _ = record(key: event.charactersIgnoringModifiers ?? "", modifiers: modifiers, repeated: event.isARepeat)
        return true
    }
    override func keyDown(with event: NSEvent) { if !handle(event) { super.keyDown(with: event) } }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard window?.firstResponder === self, recording else { return super.performKeyEquivalent(with: event) }
        return handle(event)
    }
    private func cancelRecording() { recording = false; title = Self.label(chord, language: language) }
    override func resignFirstResponder() -> Bool { cancelRecording(); return super.resignFirstResponder() }
    override func sendAction(_ action: Selector?, to target: Any?) -> Bool {
        guard !isRetired, isEnabled else { return false }; return super.sendAction(action, to: target)
    }
    override func accessibilityPerformPress() -> Bool {
        guard !isRetired, isEnabled else { return false }; return super.accessibilityPerformPress()
    }
    func retire() { isRetired = true; isEnabled = false; cancelRecording(); target = nil; action = nil; onRecord = nil }
}
