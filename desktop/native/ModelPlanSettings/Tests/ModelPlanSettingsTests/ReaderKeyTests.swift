// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanSettings

/// Synthetic keys only.
private let fakeKey = "fake-test-key-0001"

@MainActor private final class FakeKeyBackend: ReaderKeyBackend {
    struct Call: Equatable { let verb: String; let key: String?; let region: ReaderKeyRegion? }
    private(set) var calls: [Call] = []
    private(set) var allowed: [ReaderKeyProvider] = []
    var stored: ReaderKeyStatus
    var saveReply: ReaderKeyReply?
    var testOutcome: ReaderKeyOutcome = .ok
    var allowResult = true
    init(stored: ReaderKeyStatus = .init(present: false, region: nil)) { self.stored = stored }
    func setTestOutcome(_ outcome: ReaderKeyOutcome) { testOutcome = outcome }
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { stored }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        calls.append(.init(verb: "set", key: key, region: region))
        if let saveReply { stored = saveReply.status; return saveReply }
        stored = .init(present: true, region: region)
        return .init(outcome: .saved, status: stored)
    }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        calls.append(.init(verb: "test", key: key, region: region)); return .init(outcome: testOutcome, status: stored)
    }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply {
        calls.append(.init(verb: "remove", key: nil, region: nil)); stored = .init(present: false, region: nil)
        return .init(outcome: .removed, status: stored)
    }
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        calls.append(.init(verb: "use", key: nil, region: region))
        if testOutcome == .ok { stored = .init(present: true, region: region, inKeychain: true) }
        return .init(outcome: testOutcome == .ok ? .saved : testOutcome, status: stored)
    }
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { stored.foundInKeychain }
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { stored.keptBySignedApp }
    /// The last comparison, when the next one ends differently.
    var lastSeenUnconfirmed: Bool?
    func leavesSaveUnconfirmed(_ provider: ReaderKeyProvider) -> Bool { lastSeenUnconfirmed ?? stored.saveUnconfirmed }
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool { allowed.append(provider); return allowResult }
}

@MainActor final class ReaderKeyTests: XCTestCase {
    private func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    private func find<T: NSView>(_ root: NSView, _ id: String, as: T.Type) -> T? {
        descendants(root).first { $0.accessibilityIdentifier() == id } as? T
    }
    private func type(_ view: ReaderKeyEntryView, _ text: String) {
        let id = "readerkey." + view.entry.provider.rawValue
        let field = find(view, id + ".field", as: NSSecureTextField.self)!
        field.stringValue = text
        view.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: field))
    }
    private func button(_ view: ReaderKeyEntryView, _ verb: String) -> ConnectionButton {
        find(view, "readerkey." + view.entry.provider.rawValue + "." + verb, as: ConnectionButton.self)!
    }
    private func made(_ provider: ReaderKeyProvider, _ backend: FakeKeyBackend, language: SettingsLanguage = .english) -> ReaderKeyEntryView {
        ReaderKeyEntryView(entry: .init(provider: provider, backend: backend), language: language)
    }

    func testFieldIsSecureAndButtonsFollowWhatWasTyped() async {
        let view = made(.zai, FakeKeyBackend())
        await view.entry.load()
        XCTAssertNotNil(find(view, "readerkey.zai.field", as: NSSecureTextField.self))
        XCTAssertNotNil(find(view, "readerkey.zai.region", as: NSPopUpButton.self))
        XCTAssertFalse(button(view, "test").isEnabled); XCTAssertFalse(button(view, "save").isEnabled)
        XCTAssertFalse(button(view, "remove").isEnabled)
        type(view, "  " + fakeKey + "\n")
        XCTAssertTrue(button(view, "test").isEnabled); XCTAssertTrue(button(view, "save").isEnabled)
        XCTAssertFalse(button(view, "remove").isEnabled, "nothing is saved yet")
    }
    /// #2986: a refused saved key says so once and offers Replace and Remove; a key saved in its place clears it.
    func testRefusedSavedKeyOffersReplaceAndRemove() async {
        for (language, line, replace, remove) in [(SettingsLanguage.english, "Key no longer works", "Replace", "Remove"),
                                                  (.chinese, "密钥已失效", "更换", "移除")] {
            let backend = FakeKeyBackend(stored: .init(present: true, region: .global, otherKeyFound: true, refused: true))
            let view = made(.zai, backend, language: language)
            await view.entry.load()
            let refused = find(view, "readerkey.zai.refused", as: NSTextField.self)!
            XCTAssertEqual(refused.stringValue, line); XCTAssertFalse(refused.isHidden)
            XCTAssertEqual(button(view, "save").title, replace); XCTAssertEqual(button(view, "remove").title, remove)
            XCTAssertTrue(button(view, "remove").isEnabled)
            XCTAssertTrue(find(view, "readerkey.zai.otherkey", as: NSTextField.self)!.isHidden, "the entered key is not in use")
            type(view, fakeKey)
            await view.entry.save()
            XCTAssertTrue(refused.isHidden); XCTAssertNotEqual(button(view, "save").title, replace)
        }
    }
    /// #4291: an entry without a usable key was never sent, so its line does not speak of a refusal.
    func testAnUnusableSavedEntrySaysOnlyThatItCannotBeUsed() async {
        for (language, line) in [(SettingsLanguage.english, "The saved entry can't be used"), (.chinese, "已保存的条目无法使用")] {
            let view = made(.deepseek, FakeKeyBackend(stored: .init(present: true, region: nil, refused: true, unusable: true)), language: language)
            await view.entry.load()
            let field = find(view, "readerkey.deepseek.refused", as: NSTextField.self)!
            XCTAssertEqual(field.stringValue, line); XCTAssertFalse(field.isHidden)
            XCTAssertEqual(button(view, "save").title, language == .english ? "Replace" : "更换")
            XCTAssertTrue(button(view, "remove").isEnabled)
        }
    }
    func testOpenCodeGoHasNoRegionPicker() {
        let view = made(.opencodego, FakeKeyBackend())
        XCTAssertNil(find(view, "readerkey.opencodego.region", as: NSPopUpButton.self))
        XCTAssertNotNil(find(view, "readerkey.opencodego.field", as: NSSecureTextField.self))
    }
    func testSaveSendsTrimmedKeyWithRegionThenClearsTheField() async {
        let backend = FakeKeyBackend()
        let view = made(.zai, backend)
        await view.entry.load()
        view.entry.region = .china
        type(view, "  " + fakeKey + "\n")
        await view.entry.save()
        let calls = backend.calls
        XCTAssertEqual(calls, [.init(verb: "test", key: fakeKey, region: .china), .init(verb: "set", key: fakeKey, region: .china)], "Save tests the key first")
        XCTAssertEqual(backend.allowed, [.zai], "a saved key turns that provider on")
        XCTAssertEqual(find(view, "readerkey.zai.field", as: NSSecureTextField.self)?.stringValue, "", "the typed key must not stay on screen")
        XCTAssertEqual(view.entry.typed, "")
        XCTAssertTrue(button(view, "remove").isEnabled)
        XCTAssertEqual(find(view, "readerkey.zai.result", as: NSTextField.self)?.stringValue, ReaderKeyOutcome.saved.message.english)
    }
    func testTestUsesTypedKeyThenTheSavedOneAndShowsRefusedAndLapsedApart() async {
        let backend = FakeKeyBackend(stored: .init(present: true, region: .global))
        let view = made(.zai, backend)
        await view.entry.load()
        XCTAssertTrue(button(view, "test").isEnabled, "a saved key can be tested with an empty field")
        backend.setTestOutcome(.keyRefused)
        await view.entry.test()
        let refused = find(view, "readerkey.zai.result", as: NSTextField.self)?.stringValue
        backend.setTestOutcome(.planLapsed)
        type(view, fakeKey)
        await view.entry.test()
        let lapsed = find(view, "readerkey.zai.result", as: NSTextField.self)?.stringValue
        XCTAssertNotEqual(refused, lapsed)
        XCTAssertEqual(refused, ReaderKeyOutcome.keyRefused.message.english)
        XCTAssertEqual(lapsed, ReaderKeyOutcome.planLapsed.message.english)
        let calls = backend.calls
        XCTAssertEqual(calls.map(\.key), [nil, fakeKey])
    }
    /// #3135: only GLM has a site picker, so only its refusal speaks of a chosen site; the others are named as their row is.
    func testRefusedKeyWithoutASitePickerNamesTheProvider() async {
        // The English article follows the name: "an" before a vowel sound.
        let decided: [(ReaderKeyProvider, String, String)] = [(.opencodego, "an", "OpenCode Go"), (.deepseek, "a", "DeepSeek API")]
        XCTAssertEqual(decided.map { $0.0 }, ReaderKeyProvider.allCases.filter { !$0.hasRegion })
        for (provider, article, name) in decided {
            for language in [SettingsLanguage.english, .chinese] {
                let backend = FakeKeyBackend(); backend.setTestOutcome(.keyRefused)
                let view = made(provider, backend, language: language)
                type(view, fakeKey); await view.entry.test()
                let line = find(view, "readerkey.\(provider.rawValue).result", as: NSTextField.self)?.stringValue
                XCTAssertEqual(line, language == .english
                    ? "The provider did not accept this key. Check that it is \(article) \(name) key, not a relay or third-party key."
                    : "服务商不接受这个密钥。请确认它是 \(name) 的密钥，而不是中转或第三方服务的密钥。")
            }
        }
        XCTAssertEqual(ReaderKeyOutcome.keyRefused.message(for: .zai), ReaderKeyOutcome.keyRefused.message)
    }
    func testSaveAfterAnOkTestDoesNotTestAgainAndABadKeyIsNeverSaved() async {
        let backend = FakeKeyBackend()
        let view = made(.zai, backend)
        type(view, fakeKey); await view.entry.test(); await view.entry.save()
        XCTAssertEqual(backend.calls.map(\.verb), ["test", "set"])
        let bad = FakeKeyBackend(); bad.setTestOutcome(.keyRefused)
        let other = made(.zai, bad)
        type(other, fakeKey); await other.entry.save()
        XCTAssertEqual(bad.calls.map(\.verb), ["test"], "a refused key is not saved")
        XCTAssertTrue(bad.allowed.isEmpty)
        XCTAssertEqual(find(other, "readerkey.zai.result", as: NSTextField.self)?.stringValue, ReaderKeyOutcome.keyRefused.message.english)
    }
    func testFailedConsentGrantIsReportedNotHidden() async {
        let backend = FakeKeyBackend(); backend.allowResult = false
        let view = made(.opencodego, backend)
        type(view, fakeKey); await view.entry.save()
        XCTAssertTrue(find(view, "readerkey.opencodego.result", as: NSTextField.self)!.stringValue.contains("Permissions"))
        XCTAssertTrue(backend.calls.map(\.verb).contains("set"))
    }
    func testRemoveDropsTheSavedKey() async {
        let backend = FakeKeyBackend(stored: .init(present: true, region: .china))
        let view = made(.zai, backend)
        await view.entry.load()
        XCTAssertEqual(view.entry.region, .china, "the saved region comes back")
        await view.entry.remove()
        let calls = backend.calls
        XCTAssertEqual(calls.map(\.verb), ["remove"])
        XCTAssertFalse(button(view, "remove").isEnabled)
    }
    func testButtonPressRunsTheEngineCall() async {
        let backend = FakeKeyBackend()
        let view = made(.opencodego, backend)
        type(view, fakeKey)
        button(view, "save").invoke?()
        for _ in 0..<500 { if backend.calls.count >= 2 { break }; await Task.yield() }
        let calls = backend.calls
        XCTAssertEqual(calls, [.init(verb: "test", key: fakeKey, region: nil), .init(verb: "set", key: fakeKey, region: nil)])
    }
    func testHelpLineAndBothLanguages() {
        let zh = made(.zai, FakeKeyBackend(), language: .chinese)
        let help = descendants(zh).compactMap { ($0 as? NSTextField)?.stringValue }
        XCTAssertTrue(help.contains("保存在本机，只发送到智谱的官方站点用于读取套餐用量"))
        XCTAssertEqual(button(zh, "save").title, "保存")
        let go = made(.opencodego, FakeKeyBackend(), language: .english)
        XCTAssertTrue(descendants(go).compactMap { ($0 as? NSTextField)?.stringValue }.contains("Stored on this Mac and sent only to opencode.ai to read plan usage"))
    }
    /// #2986: a saved key was shown as "Add a key (optional)" over an empty field, as if nothing were saved.
    func testTheKeyFieldSaysThatAKeyIsSaved() async {
        let words: [(SettingsLanguage, add: String, paste: String, saved: String, replace: String)] = [
            (.english, "Add a key (optional)", "Paste your API key", "A key is saved", "Paste a new key to replace it"),
            (.chinese, "添加密钥（可选）", "粘贴你的密钥", "已保存密钥", "粘贴新密钥可替换"),
        ]
        for (language, add, paste, saved, replace) in words {
            let backend = FakeKeyBackend(stored: .init(present: true, region: .global))
            let view = ReaderKeyEntryView(entry: .init(provider: .zai, backend: backend), language: language, inline: true)
            let texts = { self.descendants(view).compactMap { ($0 as? NSTextField)?.stringValue } }
            let field = find(view, "readerkey.zai.field", as: NSSecureTextField.self)!
            await view.entry.load()
            XCTAssertTrue(texts().contains(saved), "\(texts())"); XCTAssertFalse(texts().contains(add), "\(texts())")
            XCTAssertEqual(field.placeholderString, replace)
            XCTAssertEqual(field.stringValue, "", "the saved key is never put back into the field")
            await view.entry.remove()
            XCTAssertTrue(texts().contains(add), "\(texts())"); XCTAssertFalse(texts().contains(saved), "\(texts())")
            XCTAssertEqual(field.placeholderString, paste)
            type(view, fakeKey); await view.entry.save()
            XCTAssertTrue(texts().contains(saved), "\(texts())"); XCTAssertEqual(field.placeholderString, replace)
        }
        // The full entry keeps the provider as its heading; its field says the same.
        let full = made(.opencodego, FakeKeyBackend(stored: .init(present: true, region: nil)))
        await full.entry.load()
        XCTAssertTrue(descendants(full).compactMap { ($0 as? NSTextField)?.stringValue }.contains(ReaderKeyProvider.opencodego.title.english))
        XCTAssertEqual(find(full, "readerkey.opencodego.field", as: NSSecureTextField.self)?.placeholderString, "Paste a new key to replace it")
        // A key the Keychain holds without a record is not in use, so the field does not call it saved.
        let found = made(.zai, FakeKeyBackend(stored: .init(present: false, region: nil, foundInKeychain: true)))
        await found.entry.load()
        XCTAssertEqual(find(found, "readerkey.zai.field", as: NSSecureTextField.self)?.placeholderString, "Paste your API key")
    }
    func testInlineEntryNamesTheActionNotTheProvider() {
        let section = ReaderKeySection(backend: FakeKeyBackend(), language: .english)
        let inline = section.inlineEntry(for: .zai)
        XCTAssertTrue(inline === section.inlineEntry(for: .zai), "one entry per provider, reused across renders")
        XCTAssertTrue(descendants(inline).compactMap { ($0 as? NSTextField)?.stringValue }.contains("Add a key (optional)"))
        XCTAssertNotNil(find(inline, "readerkey.zai.field", as: NSSecureTextField.self))
        XCTAssertEqual(SettingsScopeConsentView.noKeyLine(.zai).english.contains("add a key"), true)
    }
    /// LBL-2.2-07 / SET-9-38 (DESIGN @6fa8c82e): the Chinese field has no English word; the Settings privacy
    /// value says where an entered key goes (SET-9-41 "privacy copy says so", GLMREV 803 Q2/Q6).
    func testChineseFieldHasNoEnglishAndPrivacyValueNamesWhereAKeyGoes() {
        let zh = made(.zai, FakeKeyBackend(), language: .chinese)
        let field = find(zh, "readerkey.zai.field", as: NSSecureTextField.self)!
        XCTAssertEqual(field.placeholderString, "粘贴你的密钥")
        XCTAssertEqual(field.accessibilityLabel(), "密钥")
        XCTAssertNil(field.placeholderString?.range(of: "[A-Za-z]", options: .regularExpression))
        XCTAssertTrue(SettingsAbout.privacy.english.contains("a key you enter is sent only to its provider's official host"), SettingsAbout.privacy.english)
        XCTAssertTrue(SettingsAbout.privacy.chinese.contains("你输入的密钥只发送到对应服务商的官方主机"), SettingsAbout.privacy.chinese)
    }
    /// D90 / D230: OpenCode's saved login is never read, so the OpenCode Go no-key line names the two real sources.
    func testOpenCodeGoNoKeyLineNamesTheEnvironmentAndTheEntry() {
        let line = SettingsScopeConsentView.noKeyLine(.opencodego)
        XCTAssertTrue(line.english.contains("OPENCODE_API_KEY") && line.english.contains("add a key below"), line.english)
        XCTAssertFalse(line.english.contains("Sign in to OpenCode"), line.english)
        XCTAssertFalse(line.chinese.contains("登录"), line.chinese)
    }
    /// Owner decision 2026-11-14: one row; the entered key wins, and the row says another key was also found.
    func testRowSaysAnotherKeyWasAlsoFound() async {
        for (other, language) in [(true, SettingsLanguage.english), (true, .chinese), (false, .english)] {
            let view = made(.zai, FakeKeyBackend(stored: .init(present: true, region: .global, otherKeyFound: other)), language: language)
            await view.entry.load()
            let line = find(view, "readerkey.zai.otherkey", as: NSTextField.self)
            if other {
                XCTAssertEqual(line?.isHidden, false)
                XCTAssertEqual(line?.stringValue, language == .english ? "Another key was also found; using the key you entered."
                                                                       : "还检测到另一个密钥，当前使用你手动填写的密钥。")
            } else {
                XCTAssertTrue(line?.isHidden ?? true)
            }
        }
    }
    /// macrevd-795-1: a reading after Save changes the engine's answer; the reused entry picks it up and keeps
    /// what is being typed.
    func testRefreshAfterAReadingUpdatesTheOtherKeyLineAndKeepsTheTypedText() async {
        let backend = FakeKeyBackend(stored: .init(present: true, region: .global, otherKeyFound: false))
        let section = ReaderKeySection(backend: backend, language: .english)
        let view = section.inlineEntry(for: .zai)
        await view.entry.load()
        let line = { self.find(view, "readerkey.zai.otherkey", as: NSTextField.self) }
        XCTAssertTrue(line()?.isHidden ?? true)
        type(view, "fake-half-typed")
        backend.stored = .init(present: true, region: .global, otherKeyFound: true)
        await view.entry.refreshStatus()
        XCTAssertEqual(line()?.isHidden, false)
        XCTAssertEqual(find(view, "readerkey.zai.field", as: NSSecureTextField.self)?.stringValue, "fake-half-typed")
        backend.stored = .init(present: true, region: .global, otherKeyFound: false)
        await view.entry.refreshStatus()
        XCTAssertTrue(line()?.isHidden ?? true)
    }
    /// #4292: the entry says that a Save is not confirmed, and only Remove goes on from there.
    func testAnUnconfirmedSaveIsNamedAndCanBeRemoved() async {
        for language in [SettingsLanguage.english, .chinese] {
            let stored = ReaderKeyStatus(present: true, region: .global, otherKeyFound: true, inKeychain: true, refused: true)
            let view = made(.zai, FakeKeyBackend(stored: stored.unconfirmedSave()), language: language)
            await view.entry.load()
            XCTAssertEqual(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue, ReaderKeyStatus.unconfirmedLine.value(language))
            XCTAssertTrue(button(view, "remove").isEnabled); XCTAssertTrue(button(view, "usefound").isHidden)
            // Nothing beside the line offers to replace a key that cannot be replaced.
            XCTAssertEqual(button(view, "save").title, language == .english ? "Save" : "保存")
            XCTAssertTrue(find(view, "readerkey.zai.refused", as: NSTextField.self)!.isHidden)
            XCTAssertTrue(find(view, "readerkey.zai.otherkey", as: NSTextField.self)!.isHidden)
            XCTAssertEqual(find(view, "readerkey.zai.field", as: NSSecureTextField.self)?.placeholderString,
                           language == .english ? "Paste your API key" : "粘贴你的密钥")
        }
    }
    /// #4292: Remove takes two keys away, one of which worked, so the line names both and says that neither is used.
    func testTheUnconfirmedLineNamesBothKeysAndSaysThatNeitherIsUsed() {
        let line = ReaderKeyStatus.unconfirmedLine
        for part in ["your new key", "neither it nor the earlier key is in use", "Remove both"] { XCTAssertTrue(line.english.contains(part), part) }
        for part in ["新旧密钥都暂不使用", "移除这两个密钥"] { XCTAssertTrue(line.chinese.contains(part), part) }
    }
    /// The sentence is longer than the entry is wide: it wraps there and none of it is cut.
    func testTheUnconfirmedLineWrapsInTheEntry() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let view = made(.zai, FakeKeyBackend(stored: .init(present: true, region: .global, inKeychain: true).unconfirmedSave()), language: language)
            let host = NSView(frame: NSRect(x: 0, y: 0, width: 380, height: 600))
            view.translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(view)
            NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: host.leadingAnchor), view.topAnchor.constraint(equalTo: host.topAnchor),
                                         view.widthAnchor.constraint(equalToConstant: 380)])
            await view.entry.load()
            for _ in 0..<3 { host.layoutSubtreeIfNeeded() }
            let line = try XCTUnwrap(find(view, "readerkey.zai.keychain", as: NSTextField.self))
            let needed = try XCTUnwrap(line.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: line.bounds.width, height: 10_000))
            let one = NSTextField(labelWithString: "A").intrinsicContentSize.height
            XCTAssertLessThanOrEqual(line.frame.width, 384)
            XCTAssertGreaterThan(needed.height, one * 1.5, "it needs more than one line")
            XCTAssertGreaterThanOrEqual(line.bounds.height + 0.5, needed.height)
        }
    }
    /// #4292: there is no saved key to test, and an answer that finds the pair on the way is no Keychain or check problem.
    func testAnUnconfirmedSaveIsNotTested() async {
        let backend = FakeKeyBackend(stored: .init(present: true, region: .global, inKeychain: true))
        let unconfirmed = backend.stored.unconfirmedSave()
        let view = made(.zai, backend)
        await view.entry.load()
        XCTAssertTrue(button(view, "test").isEnabled)
        backend.stored = unconfirmed
        backend.setTestOutcome(.keychainUnavailable)
        await view.entry.test()
        XCTAssertNil(view.entry.message)
        XCTAssertEqual(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue, ReaderKeyStatus.unconfirmedLine.english)
        XCTAssertFalse(button(view, "test").isEnabled)
        await view.entry.test()
        XCTAssertEqual(backend.calls.map(\.verb), ["test"], "the second press asked nothing")
    }
    /// #4292: a typed key is not tested beside an unconfirmed pair, and no press changes what the entry says of the pair:
    /// neither when the entry knows it, nor when the backend's answer to the Test is the first to name it.
    func testATypedKeyBesideAnUnconfirmedSaveIsNotTestedAndTheEntryStaysAsItIs() async {
        for language in [SettingsLanguage.english, .chinese] {
            for known in [true, false] {
                for outcome in [ReaderKeyOutcome.ok, .keyRefused, .failed] {
                    let name = "\(language), known \(known), \(outcome)"
                    let saved = ReaderKeyStatus(present: true, region: .global, inKeychain: true)
                    let backend = FakeKeyBackend(stored: known ? saved.unconfirmedSave() : saved)
                    backend.setTestOutcome(outcome)
                    let view = ReaderKeyEntryView(entry: .init(provider: .zai, backend: backend), language: language, inline: true)
                    await view.entry.load()
                    backend.stored = saved.unconfirmedSave()
                    type(view, fakeKey)
                    XCTAssertEqual(button(view, "test").isEnabled, !known, name)
                    await view.entry.test()
                    XCTAssertEqual(backend.calls.count, known ? 0 : 1, name)
                    let labels = descendants(view).compactMap { $0 as? NSTextField }.filter { !$0.isHidden }.map(\.stringValue)
                    XCTAssertTrue(labels.contains(ReaderKeyStatus.unconfirmedReason.value(language)), name)
                    XCTAssertFalse(labels.contains(language == .english ? "A key is saved" : "已保存密钥"), name)
                    XCTAssertEqual(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue, ReaderKeyStatus.unconfirmedLine.value(language), name)
                    let field = find(view, "readerkey.zai.field", as: NSSecureTextField.self)
                    XCTAssertEqual(field?.placeholderString, language == .english ? "Paste your API key" : "粘贴你的密钥", name)
                    XCTAssertEqual(field?.stringValue, fakeKey, name)
                    XCTAssertTrue(find(view, "readerkey.zai.result", as: NSTextField.self)?.isHidden ?? true, name)
                    XCTAssertNil(view.entry.message, name)
                    XCTAssertFalse(button(view, "test").isEnabled, name)
                }
            }
        }
    }
    /// #4292: a reading that finds the pair takes back a result that spoke of a key in use.
    func testAReadingThatFindsAnUnconfirmedSaveClearsAnEarlierResult() async {
        let backend = FakeKeyBackend(stored: .init(present: true, region: .global, inKeychain: true))
        let view = made(.zai, backend)
        await view.entry.load()
        await view.entry.test()
        XCTAssertNotNil(view.entry.message)
        backend.stored = backend.stored.unconfirmedSave()
        await view.entry.refreshStatus()
        XCTAssertNil(view.entry.message)
        XCTAssertEqual(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue, ReaderKeyStatus.unconfirmedLine.english)
    }
    /// #4292: a paste while the earlier save is unconfirmed is refused in its own words and never sent anywhere.
    func testAPasteBesideAnUnconfirmedSaveSaysThatItWasNotSaved() async {
        for language in [SettingsLanguage.english, .chinese] {
            let backend = FakeKeyBackend(stored: .init(present: true, region: .global, inKeychain: true).unconfirmedSave())
            let view = made(.zai, backend, language: language)
            await view.entry.load()
            type(view, fakeKey)
            await view.entry.save()
            let result = find(view, "readerkey.zai.result", as: NSTextField.self)?.stringValue ?? ""
            XCTAssertTrue(result.hasPrefix(language == .english ? "This key was not saved." : "这次的密钥没有保存。"), result)
            XCTAssertNotEqual(result, find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue)
            XCTAssertTrue(backend.calls.isEmpty, "the key went to no provider")
        }
        // The next comparison decided the pair, so the paste is an ordinary one.
        let backend = FakeKeyBackend(stored: .init(present: true, region: .global, inKeychain: true))
        backend.lastSeenUnconfirmed = true
        let view = made(.zai, backend)
        await view.entry.load()
        type(view, fakeKey)
        await view.entry.save()
        XCTAssertEqual(backend.calls.map(\.verb), ["test", "set"])
    }
    /// #4269: the standing line first appears after Save, at the width the open row already has.
    func testLostFirstSaveWrapsTheFoundLineAboveTheSitePicker() async throws {
        let backend = FakeKeyBackend()
        backend.saveReply = .init(outcome: .failed, status: .init(present: false, region: nil, foundInKeychain: true),
                                  saveFailure: .storedNotInUse)
        let view = ReaderKeyEntryView(entry: .init(provider: .zai, backend: backend), language: .english, inline: true)
        view.look = PlainHostedLook()
        let host = NSView(frame: NSRect(x: 0, y: 0, width: 334, height: 600))
        view.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(view)
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: host.leadingAnchor),
                                     view.topAnchor.constraint(equalTo: host.topAnchor),
                                     view.widthAnchor.constraint(equalTo: host.widthAnchor)])
        await view.entry.load()
        type(view, fakeKey)
        host.layoutSubtreeIfNeeded()
        let picker = try XCTUnwrap(find(view, "readerkey.zai.region", as: NSPopUpButton.self))
        XCTAssertTrue(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.isHidden ?? true)
        let before = picker.convert(picker.bounds, to: host).maxY

        await view.entry.save()
        for _ in 0..<3 { host.layoutSubtreeIfNeeded() }
        XCTAssertNil(view.entry.message)
        let line = try XCTUnwrap(find(view, "readerkey.zai.keychain", as: NSTextField.self))
        XCTAssertEqual(line.stringValue, ReaderKeyStatus.foundLine.english)
        XCTAssertFalse(line.isHidden)
        XCTAssertEqual(line.preferredMaxLayoutWidth, line.bounds.width, accuracy: 0.5)
        let cell = try XCTUnwrap(line.cell)
        let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: line.bounds.width, height: 10_000))
        let single = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: 10_000, height: 10_000))
        let text = line.attributedStringValue.boundingRect(with: NSSize(width: line.bounds.width, height: 10_000),
                                                          options: [.usesLineFragmentOrigin, .usesFontLeading])
        XCTAssertGreaterThan(text.height, single.height)
        XCTAssertGreaterThanOrEqual(line.bounds.height + 0.5, text.height)
        XCTAssertGreaterThanOrEqual(line.bounds.height + 0.5, needed.height)
        XCTAssertGreaterThanOrEqual(before - picker.convert(picker.bounds, to: host).maxY, line.bounds.height - 0.5)
        XCTAssertFalse(line.frame.intersects(picker.frame))
    }

    /// P2-54: a save ended before the engine recorded its key. The entry says so and offers use and removal.
    func testAKeyFoundInTheKeychainCanBeUsedOrRemoved() async {
        for language in [SettingsLanguage.english, .chinese] {
            let backend = FakeKeyBackend(stored: .init(present: false, region: nil, foundInKeychain: true))
            let view = made(.zai, backend, language: language)
            XCTAssertTrue(button(view, "usefound").isHidden)
            await view.entry.load()
            XCTAssertEqual(find(view, "readerkey.zai.keychain", as: NSTextField.self)?.stringValue, ReaderKeyStatus.foundLine.value(language))
            XCTAssertFalse(button(view, "usefound").isHidden)
            XCTAssertTrue(button(view, "usefound").isEnabled); XCTAssertTrue(button(view, "remove").isEnabled)
            XCTAssertFalse(button(view, "test").isEnabled, "it is not a saved key yet")
            view.entry.region = .china
            backend.setTestOutcome(.keyRefused)
            await view.entry.useFound()
            XCTAssertTrue(backend.allowed.isEmpty)
            XCTAssertTrue(button(view, "usefound").isEnabled, "still offered, for example for the other region")
            backend.setTestOutcome(.ok)
            await view.entry.useFound()
            XCTAssertEqual(backend.calls.last, .init(verb: "use", key: nil, region: .china))
            XCTAssertTrue(backend.allowed.isEmpty, "the backend granted it before the test; a second grant could undo a withdrawal")
            XCTAssertEqual(view.entry.message, ReaderKeyOutcome.saved.message)
            XCTAssertTrue(button(view, "usefound").isHidden); XCTAssertTrue(button(view, "test").isEnabled)
        }
        let backend = FakeKeyBackend(stored: .init(present: false, region: nil, foundInKeychain: true))
        let view = made(.opencodego, backend)
        await view.entry.load(); await view.entry.remove()
        XCTAssertEqual(backend.calls.map(\.verb), ["remove"])
        XCTAssertFalse(button(view, "remove").isEnabled)
        XCTAssertEqual(find(view, "readerkey.opencodego.keychain", as: NSTextField.self)?.isHidden, true)
    }
    func testABuildWithoutASignatureSaysThatTheSignedAppKeepsTheKey() async {
        for language in [SettingsLanguage.english, .chinese] {
            let view = made(.zai, FakeKeyBackend(stored: .init(present: true, region: .china, inKeychain: true, keptBySignedApp: true)), language: language)
            await view.entry.load()
            let line = find(view, "readerkey.zai.keychain", as: NSTextField.self)
            XCTAssertEqual(line?.isHidden, false)
            XCTAssertEqual(line?.stringValue, ReaderKeyStatus.keptBySignedAppLine.value(language))
            XCTAssertTrue(button(view, "usefound").isHidden)
        }
    }
    func testDismissClearsTheTypedKey() {
        let view = made(.zai, FakeKeyBackend())
        type(view, fakeKey)
        view.entry.dismiss()
        XCTAssertEqual(find(view, "readerkey.zai.field", as: NSSecureTextField.self)?.stringValue, "")
    }
    func testWireOutcomeWordsMap() {
        XCTAssertEqual(ReaderKeyOutcome(wire: "key_refused"), .keyRefused)
        XCTAssertEqual(ReaderKeyOutcome(wire: "plan_lapsed"), .planLapsed)
        XCTAssertEqual(ReaderKeyOutcome(wire: "file_unsafe"), .fileUnsafe)
        XCTAssertEqual(ReaderKeyOutcome(wire: "not_allowed"), .notAllowed)
        XCTAssertEqual(ReaderKeyOutcome(wire: "keychain_unavailable"), .keychainUnavailable)
        XCTAssertTrue(ReaderKeyOutcome.notAllowed.message.english.contains("Permissions"))
        XCTAssertTrue(ReaderKeyOutcome.notAllowed.message.chinese.contains("权限"))
        XCTAssertEqual(ReaderKeyOutcome(wire: "anything else"), .failed)
        for outcome in [ReaderKeyOutcome.saved, .removed, .ok, .keyRefused, .planLapsed, .noKey, .unreachable, .failed, .notAccepted, .fileUnsafe, .notAllowed, .keychainUnavailable, .oneKeyRemoved, .keptBySignedApp] {
            XCTAssertFalse(outcome.message.english.isEmpty); XCTAssertFalse(outcome.message.chinese.isEmpty)
            XCTAssertFalse(outcome.message.english.contains(fakeKey))
        }
    }
}
