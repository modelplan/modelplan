// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// Synthetic key only.
private let fakeKey = "fake-normal-entry-key-0001"
private let zaiScope = "zai.account_usage.api_key"

/// The backend as the last comparison left it: a found key, or one that only the signed app reads (P2-54).
@MainActor private final class ComparedKeys: ReaderKeyBackend {
    var found = false, signedAppKeeps = false
    /// What the next comparison finds, when it differs from the last one.
    var decided = false
    private(set) var removals = 0
    private var state: ReaderKeyStatus {
        if unconfirmed && !decided { return ReaderKeyStatus(present: true, region: .global, inKeychain: true).unconfirmedSave() }
        return .init(present: signedAppKeeps, region: nil, inKeychain: signedAppKeeps, foundInKeychain: found, keptBySignedApp: signedAppKeeps)
    }
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { state }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: state) }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: state) }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply { removals += 1; return .init(outcome: .failed, status: state) }
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: state) }
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { found }
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { signedAppKeeps }
    var unconfirmed = false
    func leavesSaveUnconfirmed(_ provider: ReaderKeyProvider) -> Bool { unconfirmed }
    var unfinished = false
    func leavesRemovalUnfinished(_ provider: ReaderKeyProvider) -> Bool { unfinished }
    var refused = false
    func savedKeyRefused(_ provider: ReaderKeyProvider) -> Bool { refused }
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
}

/// A stand-in engine: it answers `readerkey/*` like the real one and, once it is asked to allow the
/// provider's reading scope after a key was saved, publishes that provider's row.
private actor KeyEngine: EngineClient {
    struct KeyCall: Equatable { let method: String; let provider: String; let region: String; let key: String }
    let store: EngineStore
    let facts: WireConsentFacts
    let rows: WireRowsSnapshot
    let rowsWithZai: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "synthetic-key", floor: .init(storeEpoch: "synthetic-key", generation: 1), revision: 1)
    private(set) var keyCalls: [KeyCall] = []
    private(set) var grants: [[String]] = []
    private var denials: [[String]] = []
    private var saved = false
    private var savedKey = ""
    /// The GLM key the engine's latest reading detected (nil: none). Only compared, as the real engine does.
    private var detectedKey: String?
    private var savedRegion: WireReaderKeyRegion = .none
    var testOutcome: WireReaderKeyOutcome = .ok
    init(store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot, rowsWithZai: WireRowsSnapshot) {
        self.store = store; self.facts = facts; self.rows = rows; self.rowsWithZai = rowsWithZai
    }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool {
        value.sessionID == "synthetic-key" && value.floor.generation == 1 && value.revision == 1
    }
    func supportsCapability(_ capability: String) async -> Bool { capability == "reader_key" }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: facts), delivery: context)))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func recordedKeyCalls() -> [KeyCall] { keyCalls }
    func recordedGrants() -> [[String]] { grants }
    func recordedDenials() -> [[String]] { denials }
    /// A reading that detected `key`: the engine publishes new rows (an accepted refresh).
    func reading(detected key: String?) async throws {
        detectedKey = key
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rowsWithZai), delivery: context), invalidRowCount: 0))
    }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("facts")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        grants.append(request.allow)
        denials.append(request.deny)
        if saved && request.allow.contains(zaiScope) {
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rowsWithZai), delivery: context), invalidRowCount: 0))
        }
        return .init(requestID: .string(request.requestId))
    }
    func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        keyCalls.append(.init(method: method.rawValue, provider: params.provider.rawValue, region: params.region.rawValue, key: params.key))
        var outcome: WireReaderKeyOutcome
        switch method {
        case .test: outcome = testOutcome
        case .set: saved = true; savedKey = params.key; savedRegion = params.region; outcome = .saved
        case .remove: saved = false; savedKey = ""; savedRegion = .none; outcome = .removed
        case .status: outcome = .ok
        case .handoff, .moved, .kept: throw EngineClientError.unsupportedCapability // no vault in this journey
        }
        let id = WireRequestID.string("key-\(keyCalls.count)")
        let result = try WireReaderKeyResult(schemaVersion: 1, provider: params.provider, region: saved ? savedRegion : .none, present: saved, inKeychain: false,
                                             otherKeyFound: saved && detectedKey != nil && detectedKey != savedKey, outcome: outcome)
        await store.consume(.response(requestID: id, .readerKey(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: result), delivery: context))))
        return .init(requestID: id)
    }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class TEConsentKeyWindow: NSWindow {
    override var isKeyWindow: Bool { true }
}

@MainActor final class ReaderKeyNormalEntryTests: XCTestCase {
    private func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    private func find<T: NSView>(_ root: NSView, _ id: String, as: T.Type) -> T? {
        descendants(root).first { $0.accessibilityIdentifier() == id } as? T
    }

    private func zcodeFacts(key: WireConsentState, history: WireConsentState) throws -> WireConsentFacts {
        try .init(consentTextVersion: 17, scopes: [
            .init(scope: "zai.local_history", tool: "zai", route: .localLog, detected: true, retired: false,
                  state: history, defaultCheck: false, cleanupPending: false),
            .init(scope: zaiScope, tool: "zai", route: .apiKeyApi, detected: true, retired: false,
                  state: key, defaultCheck: false, cleanupPending: false),
        ])
    }

    private func teSubscriptions(facts: WireConsentFacts, root: URL, context: SettingsPageContext = SettingsPageContext(),
                                 vault: ReaderKeyVault? = nil) throws -> (TEManagedSubscriptions, ScopeConsentEntry, KeyEngine) {
        _ = NSApplication.shared
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json")))
        let store = EngineStore()
        let client = KeyEngine(store: store, facts: facts, rows: rows, rowsWithZai: rows)
        let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-key", expectGeneration: 1,
                      consentTextVersion: facts.consentTextVersion, allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        })
        entry.readerKeys = AppServerReaderKeyBackend(client: client, store: store, vault: vault, allow: { _ in false })
        entry.acceptedFacts(facts)
        let editor = SettingsEditor(store: try SettingsStore(url: root.appendingPathComponent("settings.json")), context: context)
        return (TEManagedSubscriptions(entry: entry, editor: editor, focus: "zai"), entry, client)
    }

    private func zcodeRow(_ manager: TEManagedSubscriptions) throws -> [String: Any] {
        let tools = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
        return try XCTUnwrap(tools.first { ($0["id"] as? String) == "zai" })
    }

    func testTEBlockedToolRevokesEveryAdmittedRoute() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-revoke-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: root)
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var row = try XCTUnwrap(rows.first)
        row["id"] = "zai"
        row["vendorKey"] = "zai"
        row["reason"] = ["code": "not_signed_in", "text": ["en": "Sign in required", "zh": "需要登录"]]
        rows[0] = row
        projection["rows"] = rows
        object["projection"] = projection
        let blockedRows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
        entry.acceptedRows(blockedRows)

        let first = try zcodeRow(manager)
        XCTAssertEqual(first["status"] as? String, "signed-out")
        XCTAssertTrue(try XCTUnwrap(first["actions"] as? [String]).contains("revoke"), "blocked status must not hide revocation for two allowed routes")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        manager.perform(tool: "zai", action: "revoke", window: window)
        guard case .confirmation(let firstRevoke) = entry.controller.phase else { return XCTFail("expected a whole-tool revocation confirmation") }
        XCTAssertEqual(firstRevoke.intent.denyIDs, [zaiScope, "zai.local_history"])

        entry.acceptedFacts(try zcodeFacts(key: .allowed, history: .denied))
        manager.factsChanged()
        manager.perform(tool: "zai", action: "revoke", window: window)
        guard case .confirmation(let secondRevoke) = entry.controller.phase else { return XCTFail("the remaining route stays withdrawable") }
        XCTAssertEqual(secondRevoke.intent.denyIDs, [zaiScope])
    }

    func testTEUninstalledToolRevokesBothSavedGrants() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-revoke-absent-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let facts = try WireConsentFacts(consentTextVersion: 17, scopes: [
            .init(scope: "zai.local_history", tool: "zai", route: .localLog, detected: false, retired: false,
                  state: .allowed, defaultCheck: false, cleanupPending: false),
            .init(scope: zaiScope, tool: "zai", route: .apiKeyApi, detected: false, retired: true,
                  state: .allowed, defaultCheck: false, cleanupPending: false),
        ])
        let (manager, entry, client) = try teSubscriptions(facts: facts, root: root)
        XCTAssertTrue(entry.controller.firstRunTools.isEmpty)
        XCTAssertTrue(try XCTUnwrap(try zcodeRow(manager)["actions"] as? [String]).contains("revoke"))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        manager.perform(tool: "zai", action: "revoke", window: window)
        guard case .confirmation(let revoke) = entry.controller.phase else { return XCTFail("expected revocation") }
        XCTAssertEqual(revoke.intent.denyIDs, [zaiScope, "zai.local_history"])
        XCTAssertTrue(revoke.intent.allowIDs.isEmpty)
        XCTAssertTrue(revoke.intent.forgetIDs.isEmpty)
        let attempt = await entry.controller.confirm(revoke.id)
        XCTAssertEqual(attempt, .sent)
        let denials = await client.recordedDenials()
        XCTAssertEqual(denials, [[zaiScope, "zai.local_history"]])
        // Model the accepted engine facts after applying exactly the dispatched deny set.
        let denied = Set(denials.flatMap { $0 })
        let updated = try facts.scopes.map { scope in
            try WireConsentScope(scope: scope.scope, tool: scope.tool, route: scope.route, detected: scope.detected,
                                 retired: scope.retired, state: denied.contains(scope.scope) ? .denied : scope.state,
                                 defaultCheck: scope.defaultCheck, cleanupPending: scope.cleanupPending)
        }
        entry.acceptedFacts(try .init(consentTextVersion: 17, scopes: updated))
        XCTAssertFalse(updated.contains { entry.controller.isReading($0.scope) })
        let actions = try XCTUnwrap(try zcodeRow(manager)["actions"] as? [String])
        XCTAssertFalse(actions.contains("revoke"))
        XCTAssertTrue(actions.contains("paths"))
        XCTAssertNotNil(entry.controller.requestForget(zaiScope), "retired permission stays forgettable")
    }

    func testTESubscriptionsReportsWhereTheBackendSavesPastedKeys() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-storage-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let facts = try zcodeFacts(key: .unset, history: .allowed)
        let (file, _, _) = try teSubscriptions(facts: facts, root: root)
        XCTAssertEqual(file.snapshot()["savesInKeychain"] as? Bool, false)
        for keepsKeys in [false, true] {
            let vault = makeMemoryReaderKeyVault(keepsKeys: keepsKeys)
            let (manager, _, _) = try teSubscriptions(facts: facts, root: root, vault: vault)
            XCTAssertEqual(manager.snapshot()["savesInKeychain"] as? Bool, keepsKeys)
        }
    }

    func testTESubscriptionsKeepsTheRecordedFileLocationWhenReadingIsDenied() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-file-key-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let vault = makeMemoryReaderKeyVault(keepsKeys: true)
        let (manager, entry, client) = try teSubscriptions(facts: zcodeFacts(key: .denied, history: .unset), root: root, vault: vault)
        let backend = try XCTUnwrap(entry.readerKeys)
        // Seed the stand-in engine with the file record left by the earlier build. Status sees a present
        // key, so the vault never looks for an unrecorded item.
        let params = try WireReaderKeyParams(provider: .zai, region: .global, key: fakeKey)
        _ = try await client.readerKey(.set, params, timeout: nil)
        let status = await backend.status(.zai)
        XCTAssertTrue(status.present)
        XCTAssertFalse(status.inKeychain)
        XCTAssertEqual(manager.snapshot()["savesInKeychain"] as? Bool, true)
        XCTAssertEqual(try zcodeRow(manager)["savedInKeychain"] as? Bool, false)
        // The row names where this key is, not where the next one would go.
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        defer { page.close() }
        page.preview.reveal("zai")
        let words = try page.words("zai")
        let file = ["The API key is kept in a restricted local file and used only for quota", "密钥存于本机受限文件，只用来问额度"]
        let keychain = ["The API key is kept in the macOS Keychain and used only for quota", "密钥存在 macOS 钥匙串，只用来问额度"]
        XCTAssertTrue(words.contains(where: file.contains), "\(words)")
        XCTAssertFalse(words.contains(where: keychain.contains), "\(words)")
    }

    func testTESubscriptionsOffersSecureKeyEntryWithLocalHistoryAlreadyReading() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-key-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (manager, entry, client) = try teSubscriptions(facts: zcodeFacts(key: .unset, history: .allowed), root: root)
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        tearDownOnMain { page.close() }
        page.preview.reveal("zai")
        try page.press("key.zai")
        let sheet = try XCTUnwrap(page.window.attachedSheet)
        let fields = descendants(try XCTUnwrap(sheet.contentView)).compactMap { $0 as? NSSecureTextField }
        XCTAssertEqual(fields.count, 1)
        XCTAssertTrue(fields.first?.stringValue.isEmpty == true)
        page.window.endSheet(sheet, returnCode: .alertSecondButtonReturn)
        let row = try zcodeRow(manager)
        XCTAssertEqual(row["status"] as? String, "reading")
        XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("key"))
        let grants = await client.recordedGrants()
        XCTAssertTrue(grants.isEmpty)
    }

    /// P2-54: a key found without a record is offered even while its scope is on; an unsigned build names the signed app.
    func testTESubscriptionsOffersAFoundKeyAndNamesTheSignedApp() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-found-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        var context = SettingsPageContext()
        context.subscriptions = [.init(id: "zai", name: .init("GLM", "GLM"), source: .unavailable, cause: .words("keychain_not_found", tool: "zai"), tool: "zai")]
        let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: root, context: context)
        let keys = ComparedKeys()
        entry.readerKeys = keys
        XCTAssertFalse(try XCTUnwrap(try zcodeRow(manager)["actions"] as? [String]).contains("key"))
        keys.found = true
        XCTAssertTrue(try XCTUnwrap(try zcodeRow(manager)["actions"] as? [String]).contains("key"))
        keys.found = false
        // #4292: an unconfirmed Save has the key step too, where both keys can be removed.
        keys.unconfirmed = true
        XCTAssertTrue(try XCTUnwrap(try zcodeRow(manager)["actions"] as? [String]).contains("key"))
        keys.unconfirmed = false
        let signedAppLines = [ReaderKeyStatus.keptBySignedAppLine.english, ReaderKeyStatus.keptBySignedAppLine.chinese]
        XCTAssertFalse(signedAppLines.contains(try XCTUnwrap(try zcodeRow(manager)["reasonLabel"] as? String)))
        keys.signedAppKeeps = true
        XCTAssertTrue(signedAppLines.contains(try XCTUnwrap(try zcodeRow(manager)["reasonLabel"] as? String)))
    }

    /// #4269: "Test and add" of a first key whose answer is lost goes on to the step that says the key is there, with
    /// Use and Remove, and not to a result that says it was not saved. The site chosen for the paste stays chosen.
    func testTESubscriptionsOffersTheKeyThatALostFirstSaveLeft() async throws {
        try await withLostFirstSaveSheet()
    }

    func withLostFirstSaveSheet(language requestedLanguage: SettingsLanguage? = nil,
                                capture: ((NSWindow) async throws -> Void)? = nil) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-lost-first-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .unset, history: .allowed), root: root)
        entry.readerKeys = await lostFirstSaveBackend()
        if let language = requestedLanguage {
            try await manager.editor.store.update {
                $0.language = language
                $0.followsSystemLanguage = false
            }
        }
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        defer { page.close() }
        page.preview.reveal("zai")
        try page.press("key.zai")
        let paste = try XCTUnwrap(page.window.attachedSheet)
        let inputs = descendants(try XCTUnwrap(paste.contentView))
        let field = try XCTUnwrap(inputs.compactMap { $0 as? NSSecureTextField }.first)
        let site = try XCTUnwrap(inputs.compactMap { $0 as? NSPopUpButton }.first)
        field.stringValue = fakeKey
        site.selectItem(at: 1)
        page.window.endSheet(paste, returnCode: .alertFirstButtonReturn)
        try await page.wait { page.window.attachedSheet != nil && page.window.attachedSheet !== paste }
        let offer = descendants(try XCTUnwrap(page.window.attachedSheet?.contentView))
        let language = manager.editor.snapshot?.preferences.language ?? .fallback
        XCTAssertTrue(offer.contains { ($0 as? NSTextField)?.stringValue == ReaderKeyStatus.foundLine.value(language) })
        let titles = offer.filter { !($0 is NSPopUpButton) }.compactMap { ($0 as? NSButton)?.title }
        for title in [SettingsText("Use this key", "使用这个密钥"), SettingsText("Remove", "移除")] {
            XCTAssertTrue(titles.contains(title.value(language)), title.english)
        }
        XCTAssertEqual(offer.compactMap { $0 as? NSPopUpButton }.first?.indexOfSelectedItem, 1)
        if let capture {
            XCTAssertEqual(language, requestedLanguage)
            XCTAssertTrue(titles.contains(SettingsText("Cancel", "取消").value(language)))
            XCTAssertEqual(offer.compactMap { $0 as? NSPopUpButton }.first?.titleOfSelectedItem,
                           ReaderKeyRegion.china.title.value(language))
            try await capture(XCTUnwrap(page.window.attachedSheet))
        }
    }

    /// #4292: two keys wait. The sheet asks for no third one, only for their removal, and Return presses nothing.
    func testTheUnconfirmedKeySheetOffersOnlyRemoveAndCancel() throws {
        _ = NSApplication.shared
        for (language, titles) in [(SettingsLanguage.english, ["Remove", "Cancel"]), (.chinese, ["移除", "取消"])] {
            for provider in ReaderKeyProvider.allCases {
                let alert = TEManagedSubscriptions.unconfirmedKeyAlert(provider, language: language)
                let views = descendants(try XCTUnwrap(alert.window.contentView))
                XCTAssertFalse(views.contains { $0 is NSSecureTextField }); XCTAssertFalse(views.contains { $0 is NSPopUpButton })
                XCTAssertNil(alert.accessoryView)
                XCTAssertEqual(alert.buttons.map { $0.title }, titles)
                XCTAssertEqual(alert.buttons.map { $0.keyEquivalent }, ["", "\u{1b}"])
                XCTAssertNil(alert.window.defaultButtonCell)
                XCTAssertEqual(alert.informativeText, ReaderKeyStatus.unconfirmedLine.value(language))
            }
        }
    }

    /// #4292: the row's key step opens that sheet, Remove there takes the pair away, and a pair the engine can decide by
    /// now gets the ordinary sheet.
    func testTESubscriptionsNamesAnUnconfirmedSaveAndOpensItsOwnSheet() async throws {
        // The engine's own reason, and the one of an earlier reading, which only says that no key was given.
        for code in ["key_save_unconfirmed", "keychain_not_found"] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-unconfirmed-" + UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            var context = SettingsPageContext()
            context.subscriptions = [.init(id: "zai", name: .init("GLM", "GLM"), source: .unavailable, cause: .words(code, tool: "zai"), tool: "zai")]
            let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: root, context: context)
            let keys = ComparedKeys()
            keys.unconfirmed = true; keys.refused = true
            entry.readerKeys = keys
            await manager.editor.reload()
            let row = try zcodeRow(manager), actions = try XCTUnwrap(row["actions"] as? [String])
            XCTAssertEqual(row["reason"] as? String, "key_save_unconfirmed", code)
            let reasons = [ReaderKeyStatus.unconfirmedReason.english, ReaderKeyStatus.unconfirmedReason.chinese]
            XCTAssertTrue(reasons.contains(try XCTUnwrap(row["reasonLabel"] as? String)), code)
            XCTAssertEqual(row["keyUnconfirmed"] as? Bool, true, code); XCTAssertNil(row["keyRefused"], code)
            XCTAssertTrue(actions.contains("key"), code); XCTAssertFalse(actions.contains("retry"), code)

            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            page.preview.reveal("zai")
            try page.press("key.zai")
            try await page.wait { page.window.attachedSheet != nil }
            let sheet = try XCTUnwrap(page.window.attachedSheet)
            XCTAssertFalse(descendants(try XCTUnwrap(sheet.contentView)).contains { $0 is NSSecureTextField }, code)
            page.window.endSheet(sheet, returnCode: .alertFirstButtonReturn)
            try await page.wait { keys.removals == 1 }
            // The result of that Remove.
            try await page.wait { page.window.attachedSheet != nil && page.window.attachedSheet !== sheet }
            page.window.endSheet(try XCTUnwrap(page.window.attachedSheet), returnCode: .alertFirstButtonReturn)
            try await page.wait { page.window.attachedSheet == nil }

            keys.decided = true
            try page.press("key.zai")
            try await page.wait { page.window.attachedSheet != nil }
            let ordinary = try XCTUnwrap(page.window.attachedSheet)
            XCTAssertTrue(descendants(try XCTUnwrap(ordinary.contentView)).contains { $0 is NSSecureTextField }, code)
            page.window.endSheet(ordinary, returnCode: .cancel)
        }
    }

    /// #2986: the Deck's list names a refused saved key and offers the key step, not a retry, also while another source reads.
    func testTESubscriptionsReplacesThePreviousCauseAfterPartialRemoval() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        for code in ["key_save_unconfirmed", "keychain_not_found", "key_removal_unfinished"] {
            var context = SettingsPageContext()
            context.subscriptions = [.init(id: "zai", name: .init("GLM", "GLM"), source: .unavailable,
                                           cause: .words(code, tool: "zai"), tool: "zai")]
            let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: root, context: context)
            let keys = ComparedKeys()
            entry.readerKeys = keys
            await manager.editor.reload()
            keys.unfinished = true
            let row = try zcodeRow(manager)
            XCTAssertEqual(row["reason"] as? String, "key_removal_unfinished")
            XCTAssertNil(row["keyUnconfirmed"])
            XCTAssertFalse(try XCTUnwrap(row["actions"] as? [String]).contains("retry"))
            XCTAssertTrue([ReaderKeyStatus.removalCause.reason.english, ReaderKeyStatus.removalCause.reason.chinese]
                .contains(try XCTUnwrap(row["reasonLabel"] as? String)))
            XCTAssertTrue([ReaderKeyStatus.removalStep.english, ReaderKeyStatus.removalStep.chinese]
                .contains(try XCTUnwrap(row["reasonStep"] as? String)))
        }
    }

    func testTESubscriptionsNamesARefusedSavedKey() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-refused-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        var context = SettingsPageContext()
        context.subscriptions = [.init(id: "zai", name: .init("GLM", "GLM"), source: .unavailable, cause: .words("saved_key_refused", tool: "zai"), tool: "zai")]
        let (manager, entry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: root, context: context)
        entry.readerKeys = ComparedKeys()
        let row = try zcodeRow(manager), actions = try XCTUnwrap(row["actions"] as? [String])
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        tearDownOnMain { page.close() }
        page.preview.reveal("zai")
        try page.press("key.zai")
        let sheet = try XCTUnwrap(page.window.attachedSheet)
        let buttons = descendants(try XCTUnwrap(sheet.contentView)).compactMap { ($0 as? NSButton)?.title }
        let english = manager.editor.snapshot?.preferences.language == .english
        XCTAssertTrue(buttons.contains(english ? "Replace" : "更换"))
        XCTAssertTrue(buttons.contains(english ? "Remove" : "移除"))
        page.window.endSheet(sheet, returnCode: .alertThirdButtonReturn)
        XCTAssertEqual(row["status"] as? String, "failed"); XCTAssertEqual(row["keyRefused"] as? Bool, true)
        XCTAssertTrue(actions.contains("key")); XCTAssertFalse(actions.contains("retry"))
        XCTAssertTrue([ReaderKeyStatus.refusedLine.english, ReaderKeyStatus.refusedLine.chinese].contains(try XCTUnwrap(row["reasonLabel"] as? String)))

        let other = FileManager.default.temporaryDirectory.appendingPathComponent("te-refused-reading-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: other) }
        let (reading, readingEntry, _) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .allowed), root: other)
        let keys = ComparedKeys()
        readingEntry.readerKeys = keys
        XCTAssertNil(try zcodeRow(reading)["keyRefused"])
        keys.refused = true
        XCTAssertEqual(try zcodeRow(reading)["keyRefused"] as? Bool, true)
        XCTAssertTrue(try XCTUnwrap(try zcodeRow(reading)["actions"] as? [String]).contains("key"))
    }

    func testTESubscriptionsAsksToAllowOnlyTheUndecidedZCodeHistoryScope() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-history-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (manager, entry, client) = try teSubscriptions(facts: zcodeFacts(key: .allowed, history: .unset), root: root)
        let row = try zcodeRow(manager)
        XCTAssertEqual(row["status"] as? String, "reading")
        XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("history"))
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        tearDownOnMain { page.close() }
        let window = page.window
        page.preview.reveal("zai")
        XCTAssertNil(page.find("subscriptions.confirm.zai"))
        try page.press("history.zai")
        XCTAssertTrue(try page.words("zai").contains("~/.zcode/cli/db/db.sqlite"))
        XCTAssertNotNil(page.find("subscriptions.confirm.zai"))
        XCTAssertEqual(manager.snapshot()["subscriptionPending"] as? [String: String], ["id": "zai", "action": "history"])
        guard case .confirmation(let confirmation) = entry.controller.phase else { return XCTFail("expected separate history confirmation") }
        XCTAssertEqual(confirmation.intent.allowIDs, ["zai.local_history"])
        XCTAssertTrue(confirmation.intent.denyIDs.isEmpty)
        let stagedGrants = await client.recordedGrants()
        XCTAssertTrue(stagedGrants.isEmpty, "disclosing the history grant does not send it")

        manager.perform(tool: "zai", action: "confirm", window: window)
        XCTAssertNotNil(manager.snapshot()["subscriptionPending"], "a confirmation from another action cannot grant history")

        entry.acceptedFacts(try zcodeFacts(key: .allowed, history: .denied))
        manager.factsChanged()
        XCTAssertNil(page.find("subscriptions.confirm.zai"))
        XCTAssertNil(manager.snapshot()["subscriptionPending"])
        let denied = try zcodeRow(manager)
        XCTAssertFalse(try XCTUnwrap(denied["actions"] as? [String]).contains("history"))
        manager.perform(tool: "zai", action: "confirm-history", window: window)
        let grants = await client.recordedGrants()
        XCTAssertTrue(grants.isEmpty)

        entry.acceptedFacts(try zcodeFacts(key: .allowed, history: .unset))
        let keyWindow = TEConsentKeyWindow(contentRect: window.frame, styleMask: [.titled], backing: .buffered, defer: false)
        manager.perform(tool: "zai", action: "history", window: keyWindow)
        manager.perform(tool: "zai", action: "confirm-history", window: keyWindow)
        for _ in 0..<200 {
            if !(await client.recordedGrants()).isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let confirmed = await client.recordedGrants()
        XCTAssertEqual(confirmed, [["zai.local_history"]])
    }

    /// #2693: what the window's own Hide records must reach the page the Deck, Glance and Models page are drawn on: a
    /// member key, or the tool id of an entry with no member key. Restore takes it back.
    func testHideInTheSubscriptionsWindowReachesTheCockpitPage() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-hide-" + UUID().uuidString)
        let bundle = directory.appendingPathComponent("ModelPlan.app")
        try FileManager.default.createDirectory(at: bundle.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        // A TE build: only there does Settings offer Hide.
        try PropertyListSerialization.data(fromPropertyList: [CommunityConsentBundleIdentity.ownerTestKey: true], format: .xml, options: 0)
            .write(to: bundle.appendingPathComponent("Contents/Info.plist"))
        let store = try SettingsStore(url: directory.appendingPathComponent("preferences.json"))
        let owner = CockpitConsoleOwner(bundle: bundle, settingsStore: store)
        XCTAssertTrue(owner.usesTE)
        // The app's own route: each commit is applied to the appearance the page is sent.
        let app = SettingsApplicationCoordinator(store: store) { owner.appearance = owner.cockpitAppearance($0) }
        await app.reload()
        let stable = "0000000000000011"
        var context = app.editor.context
        context.subscriptions = [
            .init(id: stable, name: .init("Codex", "Codex"), source: .unavailable, tool: "codex"),
            .init(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable, isUnstable: true,
                  cause: .words("file_unreadable", tool: "cursor"), tool: "cursor"),
        ]
        app.update(context: context)
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: nil)
        let fact = try WireConsentScope(scope: "cursor.runtime_usage", tool: "cursor", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [fact]))
        let page = try SubscriptionPage(panel, entry: entry)
        tearDownOnMain { page.close() }
        func sent(_ expected: [String]) async throws {
            for _ in 0..<200 {
                if owner.appearance.hiddenMembers == expected { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(owner.appearance.hiddenMembers, expected)
        }

        try page.press("details.cursor")
        try page.press("dismiss.cursor")
        try await sent(["cursor"])
        try page.press("details." + stable)
        try page.press("dismiss." + stable)
        try await sent([stable, "cursor"])
        // A cockpit opened later starts from the saved settings.
        owner.adoptAppearance(await store.snapshot(), applied: nil)
        XCTAssertEqual(owner.appearance.hiddenMembers, [stable, "cursor"])
        try page.press("restore.cursor")
        try await sent([stable])
        try page.press("restore." + stable)
        try await sent([])
    }

    func testPermissionSheetsReportFailureAndKeepTheDenialUntilAgreement() async throws {
        let id = "0000000000000011"
        for (action, state, message) in [("remove", WireConsentState.allowed, "没有移除，请再试一次"),
                                         ("allow", .denied, "没有允许读取，请再试一次")] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let (manager, entry, client) = try await TEManagedSubscriptionsTests.manager(
                state, error: .interrupted(.notSent), language: .chinese, directory: root)
            if action == "allow" { try await manager.editor.commit(TESurfaceEdit.removedSubscription("codex", true)) }
            var spoken: [String] = []
            manager.announce = { _, text in spoken.append(text) }
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            let window = page.window
            page.preview.reveal(id)
            try page.press(action + "." + id)
            let sheet = try XCTUnwrap(window.attachedSheet)
            let before = await client.grantCount()
            XCTAssertEqual(before, 0)
            XCTAssertEqual(entry.controller.isReading("codex.runtime_usage"), state == .allowed)
            window.endSheet(sheet, returnCode: .alertFirstButtonReturn)
            for _ in 0..<200 where spoken.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(spoken, ["Codex。" + message])
            let rows = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
            XCTAssertEqual(rows.first?["notice"] as? String, message)
            XCTAssertTrue(try page.words(id).contains(message))
            // #4078: a grant that was not sent leaves the removed mark as it was. A failed removal keeps the
            // subscription listed; adding a removed one again keeps it removed.
            let listed = action == "remove"
            XCTAssertEqual(rows.first?["attached"] as? Bool, listed)
            let (restarted, _, _) = try await TEManagedSubscriptionsTests.manager(state, directory: root)
            XCTAssertEqual(try TEManagedSubscriptionsTests.row(restarted)["attached"] as? Bool, listed)
            XCTAssertEqual(restarted.editor.snapshot?.preferences.te.removedSubscriptions, listed ? nil : ["codex"])
            XCTAssertEqual(entry.controller.isReading("codex.runtime_usage"), state == .allowed)
            let calls = await client.grantCount()
            XCTAssertEqual(calls, 1)
        }
    }

    func testD831RemoveSheetHidesAndRestoresTheSameSubscriptionWithoutChangingConsent() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-remove-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("settings.json"))
        let editor = SettingsEditor(store: store)
        await editor.reload()
        let id = "0123456789abcdef"
        let other = "fedcba9876543210"
        var context = editor.context
        context.subscriptions = [.init(id: id, name: .init("Codex", "Codex"), source: .fresh, tool: "codex"),
                                 .init(id: other, name: .init("Claude", "Claude"), source: .fresh, tool: "claude")]
        editor.update(context: context)
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true },
                                      makeGrant: { _ in
            XCTFail("Hiding or restoring must not send a consent mutation")
            throw SettingsError.invalidPreference
        })
        let scope = try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
            detected: true, retired: false, state: .allowed, defaultCheck: false, cleanupPending: false)
        entry.controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [scope]))
        let manager = TEManagedSubscriptions(entry: entry, editor: editor, focus: id)
        let page = try SubscriptionPage(manager, entry: entry)
        let window = page.window
        tearDownOnMain {
            if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .alertThirdButtonReturn) }
            page.close()
        }
        XCTAssertNil(page.find("subscriptions.remove." + id))
        try page.press("details." + id)

        func isHidden() -> Bool { editor.snapshot?.preferences.subscriptions.hiddenIDs.contains(id) == true }
        func until(_ predicate: () -> Bool) async throws {
            for _ in 0..<200 {
                if predicate() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTFail("Subscription visibility action did not finish")
        }
        try page.press("remove." + id)
        let cancelled = try XCTUnwrap(window.attachedSheet)
        XCTAssertNil(cancelled.defaultButtonCell)
        window.endSheet(cancelled, returnCode: .alertThirdButtonReturn)
        try await until {
            if case .idle = entry.controller.phase { return true }
            return false
        }
        XCTAssertFalse(isHidden())

        try page.press("remove." + id)
        window.endSheet(try XCTUnwrap(window.attachedSheet), returnCode: .alertSecondButtonReturn)
        try await until { isHidden() }
        let stored = await editor.store.snapshot()
        XCTAssertEqual(try stored.preferences.presentedSubscriptionIDs([id]), [])
        XCTAssertNil(stored.preferences.te.dismissedSubscriptions)
        let managed = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
        XCTAssertEqual(managed.first?["actions"] as? [String], ["move", "alias", "restore"])
        XCTAssertTrue(entry.controller.isAllowed(scope.scope))

        let toggle = try XCTUnwrap(page.find("subscriptions.visible." + id) as? NSSwitch)
        XCTAssertEqual(toggle.state, .off)
        let move = try XCTUnwrap(toggle.accessibilityCustomActions()?.first)
        XCTAssertTrue(move.handler?() == true)
        try await until {
            (try? editor.snapshot?.preferences.presentedSubscriptionIDs([id, other], includingHidden: true)) == [other, id]
        }
        XCTAssertTrue(isHidden())

        try page.press("restore." + id)
        try await until { !isHidden() }
        let restored = await editor.store.snapshot()
        XCTAssertEqual(try restored.preferences.presentedSubscriptionIDs([id, other]), [other, id])
        XCTAssertTrue(entry.controller.isAllowed(scope.scope))
    }

    func testTESubscriptionsDisclosesExactlyTheStagedQuotaSources() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-quota-disclosure-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let saved = try WireConsentScope(scope: "claude.account_usage.saved_login", tool: "claude", route: .savedLoginApi,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let status = try WireConsentScope(scope: "claude.status", tool: "claude", route: .statusLine,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let runtime = try WireConsentScope(scope: "claude.runtime_usage", tool: "claude", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let facts = try WireConsentFacts(consentTextVersion: 17, scopes: [saved, status, runtime])
        let (manager, entry, client) = try teSubscriptions(facts: facts, root: root)
        let rows = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
        let row = try XCTUnwrap(rows.first { ($0["id"] as? String) == "claude" })
        XCTAssertTrue(try XCTUnwrap(row["location"] as? String).contains("Keychain"))
        await manager.editor.reload()
        let page = try SubscriptionPage(manager, entry: entry)
        let window = page.window
        tearDownOnMain {
            if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .alertSecondButtonReturn) }
            page.close()
        }
        try page.press("connect")
        try page.press("details.claude")
        XCTAssertNil(page.find("subscriptions.key.claude"))
        func openSheet() throws -> NSWindow {
            try page.press("allow.claude")
            return try XCTUnwrap(window.attachedSheet)
        }
        func waitForCompletion(_ predicate: () async -> Bool) async throws {
            for _ in 0..<200 {
                if await predicate() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTFail("Settings quota confirmation did not complete")
        }
        func sheetText(_ sheet: NSWindow) throws -> String {
            descendants(try XCTUnwrap(sheet.contentView)).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: "\n")
        }
        let sheet = try openSheet()
        let message = try sheetText(sheet)
        XCTAssertTrue(message.contains("Local runtime interface"))
        XCTAssertTrue(message.contains("The tool’s status-line readings"))
        XCTAssertFalse(message.contains("Keychain"))
        XCTAssertFalse(message.contains(".credentials.json"))
        if case .confirmation(let staged) = entry.controller.phase {
            XCTAssertEqual(staged.intent.allowIDs, [runtime.scope, status.scope])
        } else {
            XCTFail("Settings did not stage the disclosed quota scopes")
        }
        window.endSheet(sheet, returnCode: .alertSecondButtonReturn)
        try await waitForCompletion {
            guard window.attachedSheet == nil, case .idle = entry.controller.phase else { return false }
            return true
        }
        let afterCancel = await client.recordedGrants()
        XCTAssertTrue(afterCancel.isEmpty)

        let invalidated = try openSheet()
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [saved, status]))
        window.endSheet(invalidated, returnCode: .alertFirstButtonReturn)
        try await waitForCompletion { window.attachedSheet == nil }
        let afterInvalidation = await client.recordedGrants()
        XCTAssertTrue(afterInvalidation.isEmpty)

        let current = try openSheet()
        let updatedMessage = try sheetText(current)
        XCTAssertTrue(updatedMessage.contains("The tool’s status-line readings"))
        XCTAssertFalse(updatedMessage.contains("Local runtime interface"))
        window.endSheet(current, returnCode: .alertFirstButtonReturn)
        try await waitForCompletion { !(await client.recordedGrants()).isEmpty }
        let grants = await client.recordedGrants()
        XCTAssertEqual(grants, [[status.scope]])
    }

    /// Normal entry: the app is built the way production builds it; the key area is not there until
    /// the engine says it supports it; then paste a key, Test, Save, and the provider's row appears.
    func testPasteTestSaveThenTheProviderRowAppears() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reader-key-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures.appendingPathComponent("WireConsentFacts.json"))) as? [String: Any])
        var scope = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        scope["scope"] = zaiScope; scope["tool"] = "zai"; scope["route"] = "api_key_api"; scope["state"] = "unset"
        scope["detected"] = true; scope["retired"] = false; scope["defaultCheck"] = false
        scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
        object["scopes"] = [scope]
        let facts = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
        let rowsData = try Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json"))
        // The engine's own answer for a detected ZCode with no key: a needs-action row with the key_missing cause. The Settings
        // row offers Add key from that cause (SubscriptionRowModel), so the journey starts from it, as production does.
        var rowsObject = try XCTUnwrap(JSONSerialization.jsonObject(with: rowsData) as? [String: Any])
        var projection = try XCTUnwrap(rowsObject["projection"] as? [String: Any])
        var needsKey = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        needsKey["id"] = "zai"; needsKey["vendorKey"] = "zai"; needsKey["name"] = ["en": "ZCode / GLM", "zh": "ZCode / GLM"]
        needsKey["state"] = "needs_action"; needsKey["consent"] = "implicit"; needsKey["surfaces"] = ["menu", "settings"]
        needsKey["accounts"] = [[String: Any]]()
        needsKey["reason"] = ["code": "key_missing", "text": ["en": "engine text", "zh": "engine text"]]
        needsKey["expiresAt"] = "2099-01-01T00:00:00Z"; needsKey.removeValue(forKey: "stateAfterExpiry"); needsKey.removeValue(forKey: "nextStep")
        projection["rows"] = [needsKey]; rowsObject["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: rowsObject))
        let zaiText = String(decoding: rowsData, as: UTF8.self).replacingOccurrences(of: "\"codex\"", with: "\"zai\"")
        let rowsWithZai = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(zaiText.utf8))
        var engine: KeyEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false,
            makeClient: { _, store in let value = KeyEngine(store: store, facts: facts, rows: rows, rowsWithZai: rowsWithZai); engine = value; return value }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare(); await app.composition.start()
        let view = app.scopeConsentEntry.view
        view.apply(language: .english) // the oracles below are English; do not depend on the machine's language
        // SET-9-41: open the app's own Settings window (the production rows layout, with the production row actions) and drive
        // the key entry there, not a standalone consent view.
        let before = Set(NSApplication.shared.windows.map(ObjectIdentifier.init))
        await app.settingsHost.present(paneID: "subscriptions", origin: .userInitiated)
        let window = try XCTUnwrap(NSApplication.shared.windows.first { !before.contains(ObjectIdentifier($0)) && $0.isVisible }, "Settings opens")
        tearDownOnMain {
            if let sheet = window.attachedSheet {
                window.endSheet(sheet, returnCode: .cancel)
                sheet.orderOut(nil)
            }
            window.orderOut(nil)
            window.close()
        }
        let pane = try XCTUnwrap(window.contentView)
        // The detected tools are behind the page's Add control. Wait for the engine's
        // accepted facts before opening it, then use the row's own secure key action.
        let ready = {
            app.scopeConsentEntry.controller.settingsTools.contains { $0.tool == "zai" && $0.detected && $0.keyMissing }
                && app.scopeConsentEntry.readerKeys != nil
        }
        for _ in 0..<500 where !ready() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(ready(), "ZCode is detected, the key is missing and the engine supports key entry")
        let add = try XCTUnwrap(find(pane, "subscriptions.connect", as: NSButton.self))
        XCTAssertEqual(add.title, "Add…")
        XCTAssertTrue(add.isEnabled)
        if find(pane, "subscriptions.row.zai", as: NSView.self) == nil { add.performClick(nil) }
        for _ in 0..<500 { if find(pane, "subscriptions.fix.zai", as: ConnectionButton.self) != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        // SET-9-41: ZCode is detected but no key is found: its own row says so and offers Add key.
        let addKey = try XCTUnwrap(find(pane, "subscriptions.fix.zai", as: ConnectionButton.self), "the detected ZCode row offers Add key once the engine supports it")
        XCTAssertEqual(addKey.title, "Add key")
        XCTAssertTrue(addKey.isEnabled)
        XCTAssertNotNil(find(pane, "subscriptions.row.zai", as: NSView.self))
        XCTAssertNil(find(pane, "readerkey.opencodego.field", as: NSSecureTextField.self), "a tool that is not detected gets no key entry")
        XCTAssertNil(find(pane, "readerkey.zai.field", as: NSSecureTextField.self), "closed until Add key is pressed")
        addKey.performClick(nil)
        for _ in 0..<200 { if find(pane, "readerkey.zai.field", as: NSSecureTextField.self) != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        let field = try XCTUnwrap(find(pane, "readerkey.zai.field", as: NSSecureTextField.self), "Add key mounts the secure field on the row")
        let zaiState = { app.composition.store.snapshot.rows?.projection.rows.first { $0.id == "zai" }.map { String(describing: $0.state) } }
        let stateBeforeSave = zaiState()
        XCTAssertNotNil(stateBeforeSave, "the engine's needs-key row is there before a key is saved")

        // Paste the key.
        field.stringValue = fakeKey
        field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        // Test.
        try XCTUnwrap(find(pane, "readerkey.zai.test", as: ConnectionButton.self)).invoke?()
        let result = { self.find(pane, "readerkey.zai.result", as: NSTextField.self)?.stringValue ?? "" }
        for _ in 0..<300 { if result() == ReaderKeyOutcome.ok.message.english { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(result(), ReaderKeyOutcome.ok.message.english)
        // Save.
        try XCTUnwrap(find(pane, "readerkey.zai.save", as: ConnectionButton.self)).invoke?()
        for _ in 0..<500 { if zaiState() != stateBeforeSave { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNotEqual(zaiState(), stateBeforeSave, "after Test and Save the provider's row is read")

        let engineValue = try XCTUnwrap(engine)
        let calls = await engineValue.recordedKeyCalls()
        // The section loads each entry's stored state when it is created (one status call per entry, however many the page
        // builds); only the order of the key-carrying calls is the contract: Test, then Save reusing it.
        XCTAssertTrue(calls.contains { $0.method == "readerkey/status" }, "the entry reads the stored state first")
        XCTAssertEqual(calls.map(\.method).filter { $0 != "readerkey/status" }, ["readerkey/test", "readerkey/set"], "Save reuses the passing Test")
        // The accepted reading after Save refreshes each entry's status (readerkey/status), so the final call overall may be
        // a status call; the contract is that the last key-carrying call is the Save.
        XCTAssertEqual(calls.last { $0.method != "readerkey/status" }, .init(method: "readerkey/set", provider: "zai", region: "global", key: fakeKey))
        let grants = await engineValue.recordedGrants()
        XCTAssertEqual(grants, [[zaiScope]], "saving turns on exactly that provider's reading scope")
        XCTAssertEqual(find(pane, "readerkey.zai.field", as: NSSecureTextField.self)?.stringValue, "", "the key does not stay on screen")

        // Owner decision 2026-11-14 / macrevd-795-1: a reading then detects a different GLM key; the saved key
        // still wins (one row) and the open entry says another key was also found.
        let other = { self.find(pane, "readerkey.zai.otherkey", as: NSTextField.self) }
        XCTAssertTrue(other()?.isHidden ?? true, "no detected key yet")
        try await engineValue.reading(detected: "fake-detected-key-0007")
        for _ in 0..<300 { if other()?.isHidden == false { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(other()?.stringValue, ReaderKeyStatus.otherKeyLine.english, "the line appears after the reading, on the reused entry")
        XCTAssertEqual(other()?.isHidden, false)
        // Saving the detected key itself: same key, one row, no line.
        let again = try XCTUnwrap(find(pane, "readerkey.zai.field", as: NSSecureTextField.self))
        again.stringValue = "fake-detected-key-0007"
        again.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: again))
        try XCTUnwrap(find(pane, "readerkey.zai.save", as: ConnectionButton.self)).invoke?()
        for _ in 0..<300 { if other()?.isHidden ?? true { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(other()?.isHidden ?? true, "the same key detected and entered shows no line")
    }
}
