// SPDX-License-Identifier: MIT
import AppKit
import Security
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Synthetic keys only, and an in-memory store: no test here or anywhere else reaches a real Keychain.
private let keyA = "fake-vault-key-aaaa", keyB = "fake-vault-key-bbbb"
/// The second item name a replacement of an unreadable item is written to.
private let spare = "zai.replacement"

/// What the store and the engine did, in one order, without any key text.
private final class Journal: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String] = []
    func add(_ entry: String) { lock.withLock { entries.append(entry) } }
    func take() -> [String] { lock.withLock { defer { entries = [] }; return entries } }
    /// Looks without taking, for a wait on an entry that is checked next.
    func holds(_ entry: String) -> Bool { lock.withLock { entries.contains(entry) } }
}

/// The engine session's answer to "is this delivery still current": false once consent was withdrawn.
private final class LiveConsent: @unchecked Sendable {
    private let lock = NSLock()
    private var current = true
    var isCurrent: Bool { lock.withLock { current } }
    func revoke() { lock.withLock { current = false } }
    func grant() { lock.withLock { current = true } }
}

/// What a test does while the consent grant is asked for.
@MainActor private final class DuringGrant { var work: @MainActor () -> Bool = { true } }

private final class MemoryItems: ReaderKeyItems, @unchecked Sendable {
    private let lock = NSLock()
    private let journal: Journal
    private var keys: [String: String] = [:]
    private var markers: [String: ReaderKeyMarker] = [:]
    private var blocked: [String: WireCredentialOutcome] = [:], spoilsWrites = false, deleteStatus = errSecSuccess, keepsSpare = false, refusesMarks = false
    init(_ journal: Journal, _ keys: [String: String] = [:]) { self.journal = journal; self.keys = keys }
    func key(_ account: String) -> String? { lock.withLock { keys[account] } }
    /// Every item that is there now cannot be read; an item written later can.
    func block(_ outcome: WireCredentialOutcome) { lock.withLock { blocked = keys.mapValues { _ in outcome } } }
    func spoilWrites() { lock.withLock { spoilsWrites = true } }
    /// The provider's first item cannot be deleted; with `ofSpare`, no item can.
    func failDeletes(ofSpare: Bool = false) { lock.withLock { deleteStatus = errSecInteractionNotAllowed; keepsSpare = ofSpare } }
    func allowDeletes() { lock.withLock { deleteStatus = errSecSuccess } }
    /// No marker can be changed.
    func failMarks() { lock.withLock { refusesMarks = true } }
    /// The next read stops inside the store until `release`, so later work waits in the vault's queue.
    private var gate: (entered: DispatchSemaphore, release: DispatchSemaphore)?
    private var onRead: (@Sendable () -> Void)?
    func holdNextRead() -> (entered: DispatchSemaphore, release: DispatchSemaphore) {
        let made = (entered: DispatchSemaphore(value: 0), release: DispatchSemaphore(value: 0))
        lock.withLock { gate = made }
        return made
    }
    private var accounts: [String] = []
    /// Every item name that was read, in order.
    var readAccounts: [String] { lock.withLock { accounts } }
    func takeReadAccounts() -> [String] { lock.withLock { defer { accounts = [] }; return accounts } }
    func duringRead(_ work: @escaping @Sendable () -> Void) { lock.withLock { onRead = work } }
    private var onWrite: (@Sendable () -> Void)?
    func duringWrite(_ work: @escaping @Sendable () -> Void) { lock.withLock { onWrite = work } }
    private func note(_ work: String, _ account: String) { journal.add(account == spare ? work + " spare" : work) }

    func read(_ account: String) -> ReaderKeyItem {
        let held = lock.withLock { defer { gate = nil }; return gate }
        if let held { held.entered.signal(); held.release.wait() }
        note("read", account)
        lock.withLock { onRead }?()
        return lock.withLock { accounts.append(account); return blocked[account].map(ReaderKeyItem.unreadable) ?? keys[account].map(ReaderKeyItem.key) ?? .absent }
    }
    func write(_ key: String, for account: String) -> OSStatus {
        note("write", account)
        lock.withLock { onWrite }?()
        return lock.withLock {
            guard blocked[account] == nil else { return errSecAuthFailed }
            keys[account] = spoilsWrites && key == keyA ? "fake-spoiled" : key
            return errSecSuccess
        }
    }
    func marker(_ account: String) -> ReaderKeyMarker { lock.withLock { markers[account] ?? .plain } }
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus {
        guard !lock.withLock({ keys[account] != nil }) else { return errSecDuplicateItem }
        let status = write(key, for: account)
        if status == errSecSuccess { lock.withLock { markers[account] = .pending(earlier) } }
        return status
    }
    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus {
        lock.withLock {
            guard keys[account] != nil else { return errSecItemNotFound }
            guard !refusesMarks else { return errSecInteractionNotAllowed }
            markers[account] = marker
            return errSecSuccess
        }
    }
    func delete(_ account: String) -> OSStatus {
        note("delete", account)
        return lock.withLock {
            guard deleteStatus == errSecSuccess || account == spare && !keepsSpare else { return deleteStatus }
            blocked[account] = nil
            markers[account] = nil
            return keys.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess
        }
    }
    func exists(_ account: String) -> Bool { note("exists", account); return lock.withLock { keys[account] != nil } }
}

/// The engine's side of `readerkey/*` for one provider (zai unless a test says another): a key in its file, or a record
/// that the app has it.
private actor VaultEngine: EngineClient {
    enum Refusal { case none, refused, noAnswer, failedAfterCommit, lostAfterCommit, lostWithUnreadableRecord, noAnswerWithUnreadableRecord, lostWithoutACount }
    private let store: EngineStore, journal: Journal, provider: WireReaderKeyProvider
    /// The provider each `readerkey/*` request named, in order.
    private(set) var askedFor: [WireReaderKeyProvider] = []
    nonisolated let live = LiveConsent()
    private(set) var fileKey: String?
    private(set) var inKeychain: Bool
    private(set) var recordedRegion: WireReaderKeyRegion?
    private var handed = false, refusal = Refusal.none
    private var recordUnavailable = false
    /// The count of the last recorded save (`savedGeneration`); with `saysNoCount` an answer leaves it out.
    private(set) var generation: UInt64
    /// No status question is answered from now on, or again.
    func answerStatus(_ value: Bool) { recordUnavailable = !value }
    private var saysNoCount = false
    func leaveOutTheCount(_ value: Bool) { saysNoCount = value }
    /// Runs while the engine handles `readerkey/kept`, before it answers or not.
    private var whileRecording: (@Sendable () -> Void)?
    func whileRecordingASave(_ work: @escaping @Sendable () -> Void) { whileRecording = work }
    private var probe: (any CredentialAgent)?
    private(set) var readDuringSave: WireCredentialOutcome?
    func probeDuringSave(_ agent: any CredentialAgent) { probe = agent }
    private(set) var testedKey: String?
    private var testOutcome = WireReaderKeyOutcome.ok
    private var calls = 0
    private let context = EngineDeliveryContext(sessionID: "synthetic-vault", floor: .init(storeEpoch: "synthetic-vault", generation: 1), revision: 1)
    init(_ store: EngineStore, _ journal: Journal, provider: WireReaderKeyProvider = .zai, fileKey: String? = nil, inKeychain: Bool = false, generation: UInt64? = nil) {
        self.generation = generation ?? (fileKey != nil || inKeychain ? 1 : 0)
        self.store = store; self.journal = journal; self.provider = provider; self.fileKey = fileKey; self.inKeychain = inKeychain
    }
    func refuse(_ value: Refusal) { refusal = value }
    func setRecordedRegion(_ region: WireReaderKeyRegion) { recordedRegion = region }
    func answerTest(_ value: WireReaderKeyOutcome) { testOutcome = value }
    /// The engine's own test of a saved key (`TestStoredManualKey`): the live scope, the app's item, the scope again,
    /// and only then the request to the provider, noted as "sent".
    private var app: (any CredentialAgent)?, scope: LiveConsent?
    func testsSavedKeys(through app: any CredentialAgent, scope: LiveConsent) { self.app = app; self.scope = scope }
    private func testSavedKey() async throws -> WireReaderKeyOutcome {
        guard let app, let scope else { return testOutcome }
        guard scope.isCurrent else { return .notAllowed }
        let read = await app.handle(.init(request: try .init(operationId: "test-1", provider: "zai", scope: "zai.account_usage.api_key", interactive: false),
                                          delivery: context, deadline: .now.advanced(by: .seconds(5)), userAction: nil,
                                          confirmConsent: { scope.isCurrent }))
        guard scope.isCurrent else { return .notAllowed }
        guard read.outcome == .ok else { return .keychainUnavailable }
        journal.add("sent")
        return testOutcome
    }

    func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        askedFor.append(params.provider)
        let own = params.provider == provider
        if method == .status && recordUnavailable { throw EngineClientError.interrupted(.connectionLost) }
        if method != .status, own { journal.add(method.rawValue) }
        calls += 1
        let id = WireRequestID.string("vault-\(calls)")
        if method == .handoff {
            let key = own && !handed ? fileKey ?? "" : ""
            if own { handed = true }
            let value = try WireReaderKeyHandoff(schemaVersion: 1, provider: params.provider, region: .none, key: key)
            await store.consume(.response(requestID: id, .readerKeyHandoff(.init(envelope: try envelope(value), delivery: context))))
            return .init(requestID: id)
        }
        var outcome = WireReaderKeyOutcome.ok
        if method == .moved || method == .kept {
            XCTAssertEqual(params.key, "", "a key the app keeps never travels to the engine to be stored")
            whileRecording?()
            if let probe {
                let read = await probe.handle(.init(request: try .init(operationId: "during-save", provider: "zai",
                    scope: "zai.account_usage.api_key", interactive: false), delivery: context,
                    deadline: .now.advanced(by: .seconds(5)), userAction: nil, confirmConsent: { true }))
                readDuringSave = read.outcome
            }
            if refusal == .noAnswer || refusal == .noAnswerWithUnreadableRecord {
                recordUnavailable = refusal == .noAnswerWithUnreadableRecord
                throw EngineClientError.interrupted(.connectionLost)
            }
            outcome = refusal == .none ? .saved : .failed
            if refusal != .refused { fileKey = nil; inKeychain = true; if method == .kept { recordedRegion = params.region; generation += 1 } }
            if refusal == .lostWithoutACount { saysNoCount = true }
            if refusal == .lostAfterCommit || refusal == .lostWithUnreadableRecord || refusal == .lostWithoutACount {
                recordUnavailable = refusal == .lostWithUnreadableRecord
                throw EngineClientError.interrupted(.connectionLost)
            }
        }
        if method == .set { fileKey = params.key; inKeychain = false; generation += 1; outcome = .saved }
        if method == .remove {
            fileKey = nil; inKeychain = false; outcome = .removed
        }
        if method == .test {
            testedKey = params.key
            outcome = testOutcome
            if params.key.isEmpty { outcome = try await testSavedKey() }
        }
        let present = own && (fileKey != nil || inKeychain)
        let value = try WireReaderKeyResult(schemaVersion: 1, provider: params.provider, region: present ? (recordedRegion ?? .global) : .none, present: present,
                                            inKeychain: own && inKeychain, otherKeyFound: false, savedGeneration: saysNoCount ? nil : present ? generation : 0, outcome: outcome)
        await store.consume(.response(requestID: id, .readerKey(.init(envelope: try envelope(value), delivery: context))))
        return .init(requestID: id)
    }
    private func envelope<T: Codable & Sendable>(_ value: T) throws -> WireEnvelope<T> {
        try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: value)
    }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "synthetic-vault" && live.isCurrent }
    func supportsCapability(_ capability: String) async -> Bool { ["reader_key", "readerKeyVaultV1"].contains(capability) }
    func start() async throws -> EngineDeliveryContext { context }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { context }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    /// The live consent of the provider’s own scope, as `consent/get` answers it. nil: no answer.
    private var consentState: WireConsentState? = .allowed
    func setConsent(_ state: WireConsentState?) { consentState = state }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion {
        guard let consentState else { throw EngineClientError.interrupted(.connectionLost) }
        calls += 1
        let id = WireRequestID.string("vault-\(calls)")
        let facts = try WireConsentFacts(consentTextVersion: 17, scopes: [
            try .init(scope: provider.rawValue + ".account_usage.api_key", tool: provider.rawValue, route: .apiKeyApi, detected: true, retired: false,
                      state: consentState, defaultCheck: false, cleanupPending: false)])
        await store.consume(.response(requestID: id, .consent(.init(envelope: try envelope(facts), delivery: context))))
        return .init(requestID: id)
    }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// The Settings capture uses the same in-memory vault and refused engine reply as the regression tests.
@MainActor func refusedReplacementBackend() async -> AppServerReaderKeyBackend {
    let journal = Journal(), store = EngineStore()
    let items = MemoryItems(journal, [ReaderKeyProvider.deepseek.rawValue: keyB])
    let engine = VaultEngine(store, journal, provider: .deepseek, inKeychain: true)
    await engine.setConsent(.denied)
    await engine.refuse(.refused)
    return AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                     allow: { _ in false })
}

/// #4292: a GLM key and its replacement, saved while the reply was lost and the engine states no count. Every later
/// comparison leaves the pair undecided, and a key that is typed next would pass its test.
@MainActor func unconfirmedSaveBackend() async -> AppServerReaderKeyBackend {
    let journal = Journal(), store = EngineStore()
    let items = MemoryItems(journal, [ReaderKeyProvider.zai.rawValue: keyB])
    let engine = VaultEngine(store, journal, inKeychain: true)
    let backend = AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                            allow: { _ in false })
    await engine.refuse(.lostWithoutACount)
    _ = await backend.set(.zai, key: keyA, region: .global)
    await engine.refuse(.none)
    return backend
}

/// The two launches share the items and the recorded region, but each starts with its own backend and vault.
@MainActor func removalCaptureBackends() async -> (before: AppServerReaderKeyBackend, reopened: AppServerReaderKeyBackend, unsigned: AppServerReaderKeyBackend) {
    let journal = Journal(), items = MemoryItems(journal, [ReaderKeyProvider.zai.rawValue: keyB])
    let store = EngineStore(), engine = VaultEngine(store, journal, inKeychain: true)
    let before = AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                           allow: { _ in false })
    await engine.setRecordedRegion(.china)
    await engine.refuse(.lostWithoutACount)
    _ = await before.set(.zai, key: keyA, region: .global)
    items.failDeletes()
    let nextStore = EngineStore()
    let next = VaultEngine(nextStore, journal, inKeychain: true, generation: await engine.generation)
    await next.setRecordedRegion(.global)
    let reopened = AppServerReaderKeyBackend(client: next, store: nextStore, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                             allow: { _ in false })
    let unsigned = AppServerReaderKeyBackend(client: next, store: nextStore, vault: ReaderKeyVault(items: items, keepsKeys: false),
                                             allow: { _ in false })
    return (before, reopened, unsigned)
}

/// #4269: no key is saved. The next Save writes the item, then gets no answer, and the engine records nothing.
@MainActor func lostFirstSaveBackend() async -> AppServerReaderKeyBackend {
    let journal = Journal(), store = EngineStore()
    let engine = VaultEngine(store, journal)
    await engine.refuse(.noAnswer)
    return AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: MemoryItems(journal), keepsKeys: true),
                                     allow: { _ in false })
}

/// #4292: a GLM key that is saved and in use. The next Save is recorded, but neither its reply nor the status question
/// after it arrives.
@MainActor func lostReplyBackend() async -> AppServerReaderKeyBackend {
    let journal = Journal(), store = EngineStore()
    let items = MemoryItems(journal, [ReaderKeyProvider.zai.rawValue: keyB])
    let engine = VaultEngine(store, journal, inKeychain: true)
    await engine.refuse(.lostWithUnreadableRecord)
    return AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                     allow: { _ in false })
}

@MainActor func makeMemoryReaderKeyVault(keepsKeys: Bool) -> ReaderKeyVault {
    ReaderKeyVault(items: MemoryItems(Journal()), keepsKeys: keepsKeys)
}

@MainActor final class ReaderKeyVaultTests: XCTestCase {
    func testAppResetRefusesRunningLegacyAppBeforeDeletingKeysOrFiles() async throws {
        try await checkPreservedReset(input: "reset", language: .english,
                                      expected: .appOpen("Quit ModelPlan first."))
    }

    func testAppResetReportsCancellationInEnglishAndChineseAndPreservesKeysAndFiles() async throws {
        for input in ["Reset", "", nil] {
            try await checkPreservedReset(input: input, language: .english,
                                          expected: .cancelled("Reset cancelled. Nothing changed."))
            try await checkPreservedReset(input: input, language: .chinese,
                                          expected: .cancelled("已取消重置。未做任何更改。"))
        }
    }

    private func checkPreservedReset(input: String?, language: SettingsLanguage,
                                     expected: AppResetConfirmation) async throws {
        let items = MemoryItems(Journal(), [spare: keyA])
        let vault = ReaderKeyVault(items: items, keepsKeys: true)
        let files = FileManager.default
        let settings = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("settings".utf8).write(to: settings)
        defer { try? files.removeItem(at: settings) }

        let result = await AppResetConfirmation.run(
            input: input, language: language, currentID: "ai.modelplan.app", processID: 10,
            running: { id in
                if id == "ai.modelplan.app" { return [10] }
                if id == "org.modelplan.community.swift.scaffold" && input == "reset" { return [20] }
                return []
            },
            confirmed: {
                if await vault.resetKeys() { try? files.removeItem(at: settings) }
            })
        XCTAssertEqual(result, expected)
        XCTAssertEqual(items.key(spare), keyA)
        XCTAssertEqual(try Data(contentsOf: settings), Data("settings".utf8))
    }

    func testAppResetDeletesBothNamesWithoutReadingKeysOrNeedingRecords() async {
        let accounts = ReaderKeyProvider.allCases.flatMap { [$0.rawValue, $0.rawValue + ".replacement"] }
        let items = MemoryItems(Journal(), Dictionary(uniqueKeysWithValues: accounts.map { ($0, keyA) }))
        items.block(.denied)
        let vault = ReaderKeyVault(items: items, keepsKeys: true)
        let success = await vault.resetKeys()
        XCTAssertTrue(success)
        for account in accounts { XCTAssertNil(items.key(account)) }
        XCTAssertTrue(items.readAccounts.isEmpty)
        let repeated = await vault.resetKeys()
        XCTAssertTrue(repeated)
    }

    func testAppResetWithholdsTheEarlierRegionAfterPartialDeletion() async throws {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.setRecordedRegion(.china)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        s.items.failDeletes()
        let failed = await s.vault.resetKeys()
        XCTAssertFalse(failed)
        XCTAssertNil(s.items.key(spare))
        XCTAssertEqual(s.items.key("zai"), keyB)
        let next = await relaunch(s)
        let status = await next.backend.status(.zai)
        XCTAssertTrue(status.removalStopped)
        XCTAssertNil(status.region)
        let result = await agent(next).handle(try operation())
        XCTAssertNil(result.accessToken)
        s.items.allowDeletes()
        let retried = await next.vault.resetKeys()
        XCTAssertTrue(retried)
        XCTAssertNil(s.items.key("zai"))
    }

    func testAppResetSignalStopsBeforeKeyDeletionAndReportsPreviewFailure() async {
        let journal = Journal()
        let items = MemoryItems(journal, [spare: keyA])
        let vault = ReaderKeyVault(items: items, keepsKeys: true)
        let preview = AppResetConfirmation.preview(reason: .uncaughtSignal, status: 9)
        if case .ready = preview { _ = await vault.resetKeys() }
        XCTAssertEqual(preview, .failed(.init("Could not preview the reset.", "无法预览重置。")))
        XCTAssertEqual(items.key(spare), keyA)
        XCTAssertTrue(journal.take().isEmpty)
        XCTAssertEqual(AppResetConfirmation.preview(reason: .exit, status: 1), .reportedByHelper)
    }

    func testAppResetHandoffAllocationFailureReportsFileResetCouldNotStart() {
        let message = AppResetConfirmation.startFileReset("modelplan") { _ in nil }
        XCTAssertEqual(message.english, "Could not start the file reset.")
        XCTAssertEqual(message.chinese, "无法启动文件重置。")
    }

    func testAppResetWarningNamesOnlySavedReadPermissions() {
        guard case .ready(let warning) = AppResetConfirmation.preview(reason: .exit, status: 0) else {
            return XCTFail("A successful preview should show the warning")
        }
        XCTAssertTrue(warning.english.contains("ModelPlan’s saved read permissions"))
        XCTAssertTrue(warning.chinese.contains("ModelPlan 保存的读取权限"))
    }

    func testAppResetStopsAtFirstRefusalAndPreservesLaterKeyAndSettings() async throws {
        let journal = Journal()
        let first = try XCTUnwrap(ReaderKeyProvider.allCases.first?.rawValue)
        let later = first + ".replacement"
        let items = MemoryItems(journal, [first: keyA, later: keyB])
        items.failDeletes()
        let vault = ReaderKeyVault(items: items, keepsKeys: true)
        let settings = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("settings".utf8).write(to: settings)
        defer { try? FileManager.default.removeItem(at: settings) }

        let success = await vault.resetKeys()
        if success { try FileManager.default.removeItem(at: settings) }
        XCTAssertFalse(success)
        XCTAssertEqual(journal.take(), ["delete"])
        XCTAssertEqual(items.key(first), keyA)
        XCTAssertEqual(items.key(later), keyB)
        XCTAssertEqual(try Data(contentsOf: settings), Data("settings".utf8))
    }

    func testAppResetReportsRefusalAndSkipsUnsignedBuilds() async {
        let journal = Journal()
        let items = MemoryItems(journal, [spare: keyA])
        let unsigned = ReaderKeyVault(items: items, keepsKeys: false)
        let skipped = await unsigned.resetKeys()
        XCTAssertFalse(skipped)
        XCTAssertTrue(journal.take().isEmpty)
        items.failDeletes(ofSpare: true)
        let signed = ReaderKeyVault(items: items, keepsKeys: true)
        let success = await signed.resetKeys()
        XCTAssertFalse(success)
        XCTAssertNotNil(items.key(spare))
        let held = await signed.read("zai")
        XCTAssertEqual(held, .key(keyA))
    }

    private struct Setup { let backend: AppServerReaderKeyBackend; let engine: VaultEngine; let items: MemoryItems; let vault: ReaderKeyVault; let journal: Journal }
    /// `grant` answers the consent grant of the provider's scope; it is noted as "allow".
    /// Waits, at most ten seconds, for the handoff that is checked next. Its own loop: design captures stage this file
    /// without the shared wait helpers.
    private func waitForHandoff(_ journal: Journal) async throws {
        let end = ContinuousClock.now + .seconds(10)
        while !journal.holds("readerkey/handoff"), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
    }
    private func setup(fileKey: String? = nil, item: String? = nil, inKeychain: Bool = false, keepsKeys: Bool = true,
                       grant: @escaping @MainActor () -> Bool = { true }) -> Setup {
        let journal = Journal(), store = EngineStore()
        let items = MemoryItems(journal, item.map { ["zai": $0] } ?? [:])
        let engine = VaultEngine(store, journal, fileKey: fileKey, inKeychain: inKeychain)
        let vault = ReaderKeyVault(items: items, keepsKeys: keepsKeys)
        return .init(backend: .init(client: engine, store: store, vault: vault, allow: { _ in journal.add("allow"); return grant() }), engine: engine, items: items, vault: vault, journal: journal)
    }
    /// #3135: a DeepSeek key is saved, and its reading allowed, under DeepSeek's own name and scope.
    func testSavingADeepSeekKeyNamesDeepSeekAndItsScope() async {
        let journal = Journal(), store = EngineStore()
        let items = MemoryItems(journal)
        let engine = VaultEngine(store, journal, provider: .deepseek)
        let backend = AppServerReaderKeyBackend(client: engine, store: store, vault: ReaderKeyVault(items: items, keepsKeys: true),
                                                allow: { scope in journal.add("allow " + scope); return true })
        let saved = await backend.set(.deepseek, key: keyA, region: nil)
        let allowed = await backend.allowReading(.deepseek)
        XCTAssertEqual(saved.outcome, .saved)
        XCTAssertTrue(saved.status.present)
        XCTAssertTrue(allowed)
        let askedFor = await engine.askedFor
        XCTAssertFalse(askedFor.isEmpty)
        XCTAssertTrue(askedFor.allSatisfy { $0 == .deepseek }, "\(askedFor)")
        XCTAssertEqual(items.key("deepseek"), keyA, "the app's Keychain item carries the provider's name")
        XCTAssertEqual(journal.take().filter { $0.hasPrefix("allow") }, ["allow deepseek.account_usage.api_key"])
    }
    private func operation(_ provider: String = "zai", scope: String = "zai.account_usage.api_key", interactive: Bool = false, seconds: Double = 5,
                           confirm: @escaping @Sendable () async -> Bool = { true }) throws -> EngineCredentialOperation {
        .init(request: try .init(operationId: "op-1", provider: provider, scope: scope, interactive: interactive),
              delivery: .init(sessionID: "synthetic-vault", floor: .init(storeEpoch: "synthetic-vault", generation: 1), revision: 1),
              deadline: .now.advanced(by: .seconds(seconds)), userAction: nil, confirmConsent: confirm)
    }

    private func agent(_ s: Setup, _ live: LiveConsent = LiveConsent()) -> any CredentialAgent {
        s.vault.agent(isCurrent: { _ in live.isCurrent })
    }

    // MARK: migration

    func testMigrationWritesReadsBackAndOnlyThenDropsTheFileKey() async {
        let s = setup(fileKey: keyA)
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.journal.take(), ["readerkey/handoff", "read", "read spare", "write", "read", "readerkey/moved"])
        XCTAssertEqual(s.items.key("zai"), keyA)
        let left = await s.engine.fileKey
        XCTAssertNil(left)
    }
    func testReadbackMismatchKeepsTheFileAndLeavesNoItem() async {
        let s = setup(fileKey: keyA)
        s.items.spoilWrites()
        await s.backend.moveFileKeys()
        XCTAssertFalse(s.journal.take().contains("readerkey/moved"))
        XCTAssertNil(s.items.key("zai"))
        let left = await s.engine.fileKey
        XCTAssertEqual(left, keyA)
    }
    func testReadbackMismatchPutsAnEarlierItemBack() async {
        let s = setup(fileKey: keyA, item: keyB)
        s.items.spoilWrites()
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.items.key("zai"), keyB)
        let left = await s.engine.fileKey
        XCTAssertEqual(left, keyA)
    }
    func testAnUnreadableItemIsNotAbsentSoTheMigrationChangesNothing() async {
        for outcome in [WireCredentialOutcome.denied, .interactionRequired, .canceled, .error] {
            let s = setup(fileKey: keyA, item: keyB)
            s.items.block(outcome)
            await s.backend.moveFileKeys()
            XCTAssertEqual(s.journal.take(), ["readerkey/handoff", "read"], outcome.rawValue)
            XCTAssertEqual(s.items.key("zai"), keyB, outcome.rawValue)
            let left = await s.engine.fileKey
            XCTAssertEqual(left, keyA, outcome.rawValue)
        }
    }
    func testAnEndBetweenTheWriteAndTheFileDeletionIsFinishedAtTheNextLaunch() async {
        let first = setup(fileKey: keyA)
        await first.engine.refuse(.noAnswer) // the engine ends before it drops its key
        await first.backend.moveFileKeys()
        XCTAssertEqual(first.items.key("zai"), keyA)
        let kept = await first.engine.fileKey
        XCTAssertEqual(kept, keyA)

        let next = setup(fileKey: kept, item: first.items.key("zai"))
        await next.backend.moveFileKeys()
        XCTAssertEqual(next.journal.take(), ["readerkey/handoff", "read", "readerkey/moved"], "the equal item is not written again")
        XCTAssertEqual(next.items.key("zai"), keyA)
        let left = await next.engine.fileKey
        XCTAssertNil(left)
    }
    /// The engine refuses the drop when consent was revoked after the handoff: the key is then only in the file again.
    func testARefusedMoveTakesTheNewItemBack() async {
        let s = setup(fileKey: keyA)
        await s.engine.refuse(.refused)
        await s.backend.moveFileKeys()
        XCTAssertNil(s.items.key("zai"))
        let left = await s.engine.fileKey
        XCTAssertEqual(left, keyA)
    }
    /// Consent is withdrawn after the handoff, while the move waits in the vault's queue: no item is read or written.
    func testConsentWithdrawnWhileTheMoveIsQueuedTouchesNoItem() async throws {
        let s = setup(fileKey: keyA, item: keyB), vault = s.vault, backend = s.backend
        let gate = s.items.holdNextRead()
        async let other = vault.read("opencodego") // occupies the queue
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { gate.entered.wait(); done.resume() }
        }
        let move = Task { await backend.moveFileKeys() }
        // A busy Mac hands the key over late (#4477); the pause after it lets the move reach the queue.
        try await waitForHandoff(s.journal)
        try await Task.sleep(for: .milliseconds(100)) // the key was handed over and the move is queued
        XCTAssertTrue(s.journal.take().contains("readerkey/handoff"))
        s.engine.live.revoke()
        gate.release.signal()
        _ = await other
        await move.value
        XCTAssertFalse(s.items.readAccounts.contains("zai"), "a protected item was read")
        let journal = s.journal.take()
        XCTAssertFalse(journal.contains { $0.hasPrefix("write") || $0.hasPrefix("delete") || $0 == "readerkey/moved" })
        XCTAssertEqual(s.items.key("zai"), keyB)
        let left = await s.engine.fileKey
        XCTAssertEqual(left, keyA)
    }
    /// #2979: the command line withdraws the scope while the move waits in the queue, and no notification has arrived: the
    /// handoff's delivery still counts as current. Only the engine's own answer, asked on the queue, stops the read.
    func testAQueuedMoveAsksTheEngineAgainWhenNoNotificationArrived() async throws {
        for state: WireConsentState? in [.denied, nil, .allowed] as [WireConsentState?] {
            let s = setup(fileKey: keyA, item: keyB), vault = s.vault, backend = s.backend
            let gate = s.items.holdNextRead()
            async let other = vault.read("opencodego") // occupies the queue
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global().async { gate.entered.wait(); done.resume() }
            }
            let move = Task { await backend.moveFileKeys() }
            // A busy Mac hands the key over late (#4477); the pause after it lets the move reach the queue.
            try await waitForHandoff(s.journal)
            try await Task.sleep(for: .milliseconds(100)) // the key was handed over and the move is queued
            XCTAssertTrue(s.journal.take().contains("readerkey/handoff"))
            await s.engine.setConsent(state)
            gate.release.signal()
            _ = await other
            await move.value
            let allowed = state == .allowed
            XCTAssertTrue(s.engine.live.isCurrent, "the delivery never ended")
            XCTAssertEqual(s.items.readAccounts.contains("zai"), allowed, "the protected item was read")
            XCTAssertEqual(s.journal.take().contains { $0.hasPrefix("write") || $0.hasPrefix("delete") || $0 == "readerkey/moved" }, allowed)
            XCTAssertEqual(s.items.key("zai"), allowed ? nil : keyB)
            XCTAssertEqual(s.items.key(spare), allowed ? keyA : nil)
            let left = await s.engine.fileKey
            XCTAssertEqual(left, allowed ? nil : keyA)
        }
    }
    func testConsentWithdrawnDuringTheMoveTakesTheNewItemBackWithoutReadingIt() async {
        let s = setup(fileKey: keyA), live = s.engine.live
        s.items.duringWrite { live.revoke() }
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.journal.take(), ["readerkey/handoff", "read", "read spare", "write", "delete"])
        XCTAssertNil(s.items.key("zai"))
        let left = await s.engine.fileKey
        XCTAssertEqual(left, keyA)
    }
    /// A refusal often means that consent is gone, so undoing the move reads nothing.
    func testARefusedMoveIsUndoneWithoutAnotherRead() async {
        let fresh = setup(fileKey: keyA)
        await fresh.engine.refuse(.refused)
        await fresh.backend.moveFileKeys()
        XCTAssertEqual(fresh.journal.take(), ["readerkey/handoff", "read", "read spare", "write", "read", "readerkey/moved", "delete"])
        let replaced = setup(fileKey: keyA, item: keyB)
        await replaced.engine.refuse(.refused)
        await replaced.backend.moveFileKeys()
        XCTAssertEqual(replaced.journal.take(), ["readerkey/handoff", "read", "read spare", "write spare", "read spare", "delete",
                                                 "readerkey/moved", "write spare"])
        let held = await replaced.vault.read("zai")
        XCTAssertEqual(held, .key(keyB))
    }
    func testARefusedMoveKeepsTheItemWhenTheFileNoLongerHoldsTheKey() async {
        let s = setup(fileKey: keyA)
        await s.engine.refuse(.failedAfterCommit) // another session finished the same move first
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.items.key("zai"), keyA, "the item is the only copy")
    }
    func testNothingInTheFileTouchesNoItem() async {
        let s = setup()
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.journal.take(), ["readerkey/handoff"])
    }
    func testAnAdHocBuildKeepsTheFileForOldAndNewKeys() async {
        let s = setup(fileKey: keyA, keepsKeys: false)
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.journal.take(), [])
        let saved = await s.backend.set(.zai, key: keyB, region: .global)
        XCTAssertEqual(saved.outcome, .saved)
        XCTAssertFalse(saved.status.inKeychain)
        let removed = await s.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .removed)
        XCTAssertEqual(s.journal.take(), ["readerkey/set", "readerkey/remove"], "no item is read, written or deleted")
    }

    /// The profile a signed build migrated, opened by a build without a stable signature: no item is read, written,
    /// deleted or looked for on any path, the record stays, and the text says who keeps the key.
    func testAnAdHocBuildLeavesAMigratedKeyToTheSignedApp() async throws {
        let signed = setup(fileKey: keyA)
        await signed.backend.settleAtLaunch()
        let recorded = await signed.engine.inKeychain
        XCTAssertTrue(recorded)

        let s = setup(item: signed.items.key("zai"), inKeychain: recorded, keepsKeys: false)
        await s.backend.settleAtLaunch()
        XCTAssertTrue(s.backend.leavesKeyToSignedApp(.zai)); XCTAssertFalse(s.backend.leavesKeyToSignedApp(.opencodego))
        let status = await s.backend.status(.zai)
        XCTAssertTrue(status.present); XCTAssertTrue(status.keptBySignedApp); XCTAssertFalse(status.foundInKeychain)
        XCTAssertEqual(status.keychainLine, ReaderKeyStatus.keptBySignedAppLine)
        let tested = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(tested.outcome, .keptBySignedApp)
        let removed = await s.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .keptBySignedApp)
        XCTAssertTrue(removed.status.inKeychain)
        let used = await s.backend.useFound(.zai, region: .global)
        XCTAssertEqual(used.outcome, .failed)
        let read = await agent(s).handle(try operation())
        XCTAssertEqual(read.outcome, .interactionRequired)
        XCTAssertNil(read.accessToken)
        XCTAssertEqual(s.journal.take(), [], "neither an item nor the engine's record was touched")
        XCTAssertEqual(s.items.key("zai"), keyA)
        // The vault itself refuses, whatever its caller does.
        let forgotten = await s.vault.forget("zai"), direct = await s.vault.read("zai")
        let kept = await s.vault.keep(keyB, for: "zai", replacesUnreadable: true), holds = await s.vault.holdsItem("zai")
        await s.vault.restore(.init(before: .absent, written: "zai"))
        XCTAssertFalse(forgotten); XCTAssertEqual(direct, .unreadable(.interactionRequired)); XCTAssertNil(kept); XCTAssertFalse(holds)
        XCTAssertEqual(s.journal.take(), [])
        XCTAssertEqual(s.items.key("zai"), keyA)
    }

    // MARK: an end during a save or a removal

    /// The next launch over the state an earlier one left.
    /// The app settles every provider then, which is the first comparison; with `settles` false it has not come to that yet.
    private func relaunch(_ s: Setup, region: WireReaderKeyRegion? = nil, generation: UInt64? = nil, statesCount: Bool = true,
                          settles: Bool = true) async -> Setup {
        let store = EngineStore()
        let recorded = await s.engine.generation
        let engine = VaultEngine(store, s.journal, fileKey: await s.engine.fileKey, inKeychain: await s.engine.inKeychain,
                                 generation: generation ?? recorded)
        await engine.leaveOutTheCount(!statesCount)
        if let region {
            await engine.setRecordedRegion(region)
            await engine.setConsent(.denied)
        } else if let saved = await s.engine.recordedRegion {
            await engine.setRecordedRegion(saved)
        }
        let vault = ReaderKeyVault(items: s.items, keepsKeys: true)
        let backend = AppServerReaderKeyBackend(client: engine, store: store, vault: vault,
                                                allow: { [journal = s.journal] _ in journal.add("allow"); return true })
        let next = Setup(backend: backend, engine: engine, items: s.items, vault: vault, journal: s.journal)
        if settles { await next.backend.settleAtLaunch() }
        _ = next.journal.take()
        return next
    }
    func testAnEndBeforeTheItemIsWrittenLeavesNothing() async {
        let next = await relaunch(setup())
        let status = await next.backend.status(.zai)
        XCTAssertFalse(status.hasKey)
        XCTAssertFalse(next.backend.offersFoundKey(.zai))
    }
    /// The first save ended after the item was written (checked or not) and before `readerkey/kept`.
    func testAnEndBetweenTheItemAndItsRecordIsFoundAtTheNextLaunchAndCanBeUsed() async {
        let first = setup()
        let written = await first.vault.keep(keyA, for: "zai", replacesUnreadable: true)
        XCTAssertNotNil(written) // the app ends here
        let next = await relaunch(first)
        XCTAssertTrue(next.backend.offersFoundKey(.zai)); XCTAssertFalse(next.backend.offersFoundKey(.opencodego))
        let status = await next.backend.status(.zai)
        XCTAssertFalse(status.present); XCTAssertTrue(status.foundInKeychain)
        XCTAssertEqual(next.journal.take(), ["exists"], "the comparison reads no key")

        // A key that does not work for the chosen region loses its record and stays offered.
        await next.engine.answerTest(.keyRefused)
        let refused = await next.backend.useFound(.zai, region: .global)
        XCTAssertEqual(refused.outcome, .keyRefused)
        XCTAssertTrue(refused.status.foundInKeychain)
        XCTAssertTrue(next.backend.offersFoundKey(.zai))
        XCTAssertEqual(next.items.key("zai"), keyA)
        XCTAssertEqual(next.journal.take(), ["exists", "readerkey/kept", "allow", "readerkey/test", "readerkey/remove", "exists"],
                       "only the engine's record is dropped")
        await next.engine.answerTest(.ok)
        let used = await next.backend.useFound(.zai, region: .china)
        XCTAssertEqual(used.outcome, .saved)
        XCTAssertTrue(used.status.inKeychain); XCTAssertFalse(used.status.foundInKeychain)
        XCTAssertEqual(next.journal.take(), ["exists", "readerkey/kept", "allow", "readerkey/test", "exists"],
                       "recorded, then allowed, then tested; the app reads no key itself")
        let tested = await next.engine.testedKey
        XCTAssertEqual(tested, "", "the engine asks for the item, after its consent check")
        let region = await next.engine.recordedRegion
        XCTAssertEqual(region, .china)
        XCTAssertFalse(next.backend.offersFoundKey(.zai))
        XCTAssertEqual(next.items.key("zai"), keyA)
    }
    /// A key left without a record, with an engine that reads it only through the app and only while `scope` is allowed.
    private func leftover(scope: LiveConsent, grant: @escaping @MainActor () -> Bool) async -> Setup {
        let s = setup(item: keyA, grant: grant)
        await s.engine.testsSavedKeys(through: agent(s, scope), scope: scope)
        await s.backend.settleAtLaunch()
        _ = s.journal.take()
        return s
    }
    /// Reading is off and the grant is refused: the item is not read, nothing is tested, and the key is offered again.
    func testAFoundKeyIsNeitherReadNorTestedWhenItsScopeIsDeniedAndTheGrantRefused() async {
        let scope = LiveConsent(); scope.revoke()
        let s = await leftover(scope: scope, grant: { false })
        let used = await s.backend.useFound(.zai, region: .global)
        XCTAssertEqual(used.outcome, .notAllowed)
        XCTAssertFalse(used.status.present); XCTAssertTrue(used.status.foundInKeychain)
        XCTAssertEqual(s.journal.take(), ["exists", "readerkey/kept", "allow", "readerkey/remove", "exists"])
        XCTAssertEqual(s.items.readAccounts, []); XCTAssertEqual(s.items.key("zai"), keyA)
        let tested = await s.engine.testedKey
        XCTAssertNil(tested)
    }
    /// Reading was off: the item is read and sent only after the grant.
    func testAFoundKeyIsReadOnlyAfterItsScopeWasGranted() async {
        let scope = LiveConsent(); scope.revoke()
        let s = await leftover(scope: scope, grant: { scope.grant(); return true })
        let used = await s.backend.useFound(.zai, region: .global)
        XCTAssertEqual(used.outcome, .saved)
        XCTAssertTrue(used.status.inKeychain); XCTAssertFalse(used.status.foundInKeychain)
        XCTAssertEqual(s.journal.take(), ["exists", "readerkey/kept", "allow", "readerkey/test", "read", "sent", "exists"])
    }
    /// Consent is withdrawn after the grant, while the engine's read of the found key waits in the item queue.
    func testConsentWithdrawnWhileTheReadOfAFoundKeyIsQueuedSendsNothing() async throws {
        let scope = LiveConsent(), during = DuringGrant()
        let s = await leftover(scope: scope, grant: { during.work() }), backend = s.backend, vault = s.vault, items = s.items
        let gate = items.holdNextRead()
        during.work = {
            // Another provider's read occupies the queue before the test asks for this one.
            Task.detached { _ = await vault.read("opencodego") }
            gate.entered.wait()
            return true
        }
        let using = Task { await backend.useFound(.zai, region: .global) }
        for _ in 0..<1000 {
            if await s.engine.testedKey != nil { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        try await Task.sleep(for: .milliseconds(100)) // the engine's read is queued behind the other one
        scope.revoke()
        gate.release.signal()
        let used = await using.value
        XCTAssertEqual(used.outcome, .notAllowed)
        XCTAssertFalse(used.status.present); XCTAssertTrue(used.status.foundInKeychain, "it is offered again")
        XCTAssertFalse(items.readAccounts.contains("zai"), "the protected item was read")
        let journal = s.journal.take()
        XCTAssertTrue(journal.contains("readerkey/test")); XCTAssertFalse(journal.contains("sent"))
        XCTAssertEqual(items.key("zai"), keyA)
    }
    func testAFoundKeyCanBeRemoved() async {
        let first = setup()
        _ = await first.vault.keep(keyA, for: "zai", replacesUnreadable: true)
        let next = await relaunch(first)
        let removed = await next.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .removed)
        XCTAssertNil(next.items.key("zai"))
        XCTAssertFalse(next.backend.offersFoundKey(.zai))
        let status = await next.backend.status(.zai)
        XCTAssertFalse(status.hasKey)
    }
    func testAFoundItemThatCannotBeReadStaysAndIsStillRemovable() async {
        let first = setup()
        _ = await first.vault.keep(keyA, for: "zai", replacesUnreadable: true)
        let next = await relaunch(first)
        next.items.block(.denied)
        await next.engine.testsSavedKeys(through: agent(next), scope: LiveConsent())
        let used = await next.backend.useFound(.zai, region: .global)
        XCTAssertEqual(used.outcome, .keychainUnavailable)
        XCTAssertTrue(used.status.foundInKeychain)
        let removed = await next.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .removed)
    }
    /// Legacy items without markers still prefer the provider name when both exist.
    func testAnEndDuringAReplacementLeavesOneKeyInUse() async {
        for (oldIsThere, inUse) in [(true, keyB), (false, keyA)] {
            let first = setup()
            _ = await first.backend.set(.zai, key: keyB, region: .global)
            XCTAssertEqual(first.items.write(keyA, for: spare), errSecSuccess)
            if !oldIsThere { XCTAssertEqual(first.items.delete("zai"), errSecSuccess) } // the app ends here
            let next = await relaunch(first)
            let status = await next.backend.status(.zai), held = await next.vault.read("zai")
            XCTAssertTrue(status.inKeychain); XCTAssertFalse(status.foundInKeychain)
            XCTAssertEqual(held, .key(inUse))
            let removed = await next.backend.remove(.zai)
            XCTAssertEqual(removed.outcome, .removed)
            XCTAssertNil(next.items.key("zai")); XCTAssertNil(next.items.key(spare))
        }
    }
    func testInterruptedPasteKeepsTheEarlierNameUntilTheRecordChanges() async throws {
        for old in ["zai", spare] {
            for committed in [false, true] {
                let s = setup(inKeychain: true)
                let free = old == spare ? "zai" : spare
                _ = s.items.write(keyB, for: old)
                let kept = await s.vault.keep(keyA, for: "zai", replacesUnreadable: true,
                                              over: .generation(1), mayReadEarlier: { false })
                XCTAssertEqual(kept?.written, free)
                XCTAssertEqual(s.items.key(old), keyB)
                XCTAssertEqual(s.items.key(free), keyA)
                let pending = await agent(s).handle(try operation())
                XCTAssertNil(pending.accessToken)
                let next = await relaunch(s, region: committed ? .china : .global, generation: committed ? 2 : 1)
                let status = await next.backend.status(.zai)
                XCTAssertEqual(status.region, committed ? .china : .global)
                XCTAssertEqual(next.items.key(old), committed ? nil : keyB)
                XCTAssertEqual(next.items.key(free), committed ? keyA : nil)
                XCTAssertEqual(next.items.readAccounts, [free])
            }
        }
    }
    /// An item without a record under the second name only is found too.
    func testAnUnrecordedItemUnderTheSecondNameIsFound() async {
        let first = setup()
        XCTAssertEqual(first.items.write(keyA, for: spare), errSecSuccess)
        let next = await relaunch(first)
        XCTAssertTrue(next.backend.offersFoundKey(.zai))
        let removed = await next.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .removed)
        XCTAssertNil(next.items.key(spare))
    }
    /// The engine recorded the key and the app ended before it saw the answer.
    func testAnEndAfterTheRecordLeavesASavedKey() async {
        let first = setup()
        _ = await first.backend.set(.zai, key: keyA, region: .global)
        let next = await relaunch(first)
        let status = await next.backend.status(.zai)
        XCTAssertTrue(status.inKeychain); XCTAssertFalse(status.foundInKeychain)
        XCTAssertEqual(next.journal.take(), ["exists"])
    }
    /// A save whose record failed says so at once, without a restart.
    func testASaveWithoutAnAnswerOffersItsKey() async {
        let s = setup()
        await s.engine.refuse(.noAnswer)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .failed)
        XCTAssertTrue(reply.status.foundInKeychain)
    }
    /// A removal ended after the item went and before the record did: the missing key stays hidden and the record can still be removed.
    func testAnEndDuringARemovalIsFinishedByTheNextOne() async {
        let first = setup()
        _ = await first.backend.set(.zai, key: keyA, region: .global)
        let deleted = await first.vault.forget("zai")
        XCTAssertTrue(deleted) // the app ends here
        let next = await relaunch(first)
        let status = await next.backend.status(.zai)
        XCTAssertFalse(status.present)
        XCTAssertFalse(status.foundInKeychain)
        let staleRecord = await next.engine.inKeychain
        XCTAssertTrue(staleRecord)
        let removed = await next.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .removed)
        XCTAssertFalse(removed.status.hasKey)
        let remainingRecord = await next.engine.inKeychain
        XCTAssertFalse(remainingRecord)
    }
    /// A status asked for during a save waits for it, so an unfinished save is never offered as a found key.
    func testAStatusDuringASaveWaitsForItsRecord() async {
        let s = setup(), backend = s.backend
        let gate = s.items.holdNextRead()
        let save = Task { await backend.set(.zai, key: keyA, region: .global) }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { gate.entered.wait(); done.resume() }
        }
        let asked = Task { await backend.status(.zai) }
        await Task.yield()
        gate.release.signal()
        _ = await save.value
        let status = await asked.value
        XCTAssertTrue(status.inKeychain); XCTAssertFalse(status.foundInKeychain)
        XCTAssertEqual(s.journal.take(), ["exists", "exists spare", "read", "read spare", "write", "read", "readerkey/kept", "exists", "exists"])
    }

    // MARK: a pasted key

    func testAPastedKeyIsInItsItemBeforeTheEngineRecordsIt() async {
        let s = setup()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertTrue(reply.status.inKeychain)
        XCTAssertEqual(s.journal.take(), ["exists", "exists spare", "read", "read spare", "write", "read", "readerkey/kept", "exists"])
        XCTAssertEqual(s.items.key("zai"), keyA)
        let file = await s.engine.fileKey
        XCTAssertNil(file)
    }
    func testAPasteThatCannotBeKeptIsNotStoredAnywhere() async {
        let s = setup()
        s.items.spoilWrites()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertFalse(reply.status.present)
        XCTAssertNil(s.items.key("zai"))
        XCTAssertFalse(s.journal.take().contains { $0.hasPrefix("readerkey/") })
        let refused = await s.backend.set(.zai, key: "two words", region: .global)
        XCTAssertEqual(refused.outcome, .notAccepted)
    }
    private func saveEntry(_ s: Setup, refusal: VaultEngine.Refusal, region: ReaderKeyRegion = .china) async -> ReaderKeyEntry {
        await s.engine.setConsent(.denied)
        await s.engine.refuse(refusal)
        let entry = ReaderKeyEntry(provider: .zai, backend: s.backend)
        await entry.load()
        entry.region = region
        entry.setTyped(keyA)
        await entry.save()
        return entry
    }

    func testRefusedSaveReportsWhichKeyRemains() async {
        for earlier in [true, false] {
            let s = setup(item: earlier ? keyB : nil, inKeychain: earlier)
            let entry = await saveEntry(s, refusal: .refused)
            XCTAssertEqual(entry.message, earlier
                ? SettingsText("The new key was not saved. The earlier key is unchanged.", "新密钥未保存，原密钥未改动。")
                : SettingsText("The new key was not saved.", "新密钥未保存。"))
            XCTAssertTrue(entry.typed == keyA)
            XCTAssertEqual(entry.status.present, earlier)
            XCTAssertEqual(s.items.key("zai"), earlier ? keyB : nil)
            XCTAssertNil(s.items.key(spare))
        }
    }

    func testLostSaveReplyReportsTheRecoveredKey() async {
        for (committed, region) in [(false, .global), (true, .global), (false, .china), (true, .china)] as [(Bool, ReaderKeyRegion)] {
            let s = setup(item: keyB, inKeychain: true)
            let entry = await saveEntry(s, refusal: committed ? .lostAfterCommit : .noAnswer, region: region)
            XCTAssertEqual(entry.status.region, committed ? region : .global)
            XCTAssertEqual(entry.message, committed
                ? SettingsText("Key saved on this Mac.", "密钥已保存在本机。")
                : SettingsText("The new key was not saved. The earlier key is unchanged.", "新密钥未保存，原密钥未改动。"))
            XCTAssertTrue(entry.typed == (committed ? "" : keyA))
            XCTAssertEqual(s.items.key("zai"), committed ? nil : keyB)
            XCTAssertEqual(s.items.key(spare), committed ? keyA : nil)
            XCTAssertEqual(s.items.readAccounts, [spare])
        }
    }

    func testLostSaveReplyAndUnreadableRecordLeaveBothKeysPending() async {
        let s = setup(item: keyB, inKeychain: true)
        let entry = await saveEntry(s, refusal: .lostWithUnreadableRecord)
        XCTAssertEqual(entry.message, SettingsText("Couldn't confirm whether the key was saved.", "无法确认密钥是否已保存。"))
        XCTAssertTrue(entry.status.inKeychain)
        XCTAssertTrue(entry.typed == keyA)
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertEqual(s.items.key(spare), keyA)
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .unreadable(.saveUnconfirmed))
        XCTAssertEqual(s.items.readAccounts, [spare])
    }

    /// #4292: the reply to a Save is lost. The engine's record alone decides which key stays, at once and after a restart.
    func testALostReplyEndsAsTheEngineRecordedIt() async {
        // Whether the engine took the save, and whether the status request after it is answered.
        let losses: [(VaultEngine.Refusal, Bool, Bool)] = [
            (.lostAfterCommit, true, true), (.noAnswer, false, true),
            (.lostWithUnreadableRecord, true, false), (.noAnswerWithUnreadableRecord, false, false)]
        for first in [false, true] {
            for region in ReaderKeyRegion.allCases {
                for (loss, taken, answered) in losses {
                    let name = "first \(first), \(region), \(loss)"
                    let s = setup(item: first ? nil : keyB, inKeychain: !first)
                    await s.engine.refuse(loss)
                    let reply = await s.backend.set(.zai, key: keyA, region: region)
                    if answered {
                        XCTAssertEqual(reply.outcome, taken ? .saved : .failed, name)
                        let failure: ReaderKeyReply.SaveFailure? = taken ? nil : first ? .storedNotInUse : .notSaved(earlierKeyKept: true)
                        XCTAssertEqual(reply.saveFailure, failure, name)
                        await checkEnd(s, first: first, region: region, taken: taken, name)
                    } else {
                        XCTAssertEqual(reply.outcome, .failed, name)
                        XCTAssertEqual(reply.saveFailure, .unconfirmed, name)
                        XCTAssertTrue(s.items.key("zai") == (first ? keyA : keyB), name)
                        XCTAssertTrue(s.items.key(spare) == (first ? nil : keyA), name)
                    }
                    await checkEnd(await relaunch(s), first: first, region: region, taken: taken, name + ", restarted")
                }
            }
        }
    }
    /// Where a save ends. A first one that was not recorded leaves its key to use or remove.
    private func checkEnd(_ s: Setup, first: Bool, region: ReaderKeyRegion, taken: Bool, _ name: String) async {
        let status = await s.backend.status(.zai), held = await s.vault.read("zai")
        let endRegion: ReaderKeyRegion? = taken ? region : first ? nil : .global
        let firstName: String? = first ? keyA : taken ? nil : keyB, secondName: String? = !first && taken ? keyA : nil
        XCTAssertFalse(status.saveUnconfirmed, name)
        XCTAssertEqual(status.inKeychain, taken || !first, name)
        XCTAssertEqual(status.foundInKeychain, first && !taken, name)
        XCTAssertEqual(status.region, endRegion, name)
        XCTAssertTrue(held == .key(taken || first ? keyA : keyB), name)
        XCTAssertTrue(s.items.key("zai") == firstName, name)
        XCTAssertTrue(s.items.key(spare) == secondName, name)
    }

    /// #4269: the answer to a first Save is lost and the engine has no record of the key. The words follow what is left:
    /// the pasted key in its item, offered to use or remove, or nothing of it, and then it was not saved.
    func testALostFirstSaveSaysWhatIsLeftOfTheKey() async {
        let notSaved = SettingsText("The new key was not saved.", "新密钥未保存。")
        for gone in [false, true] {
            let s = setup(), items = s.items, name = "gone \(gone)"
            if gone { await s.engine.whileRecordingASave { _ = items.delete("zai") } }
            let entry = await saveEntry(s, refusal: .noAnswer)
            XCTAssertEqual(entry.message, gone ? notSaved : nil, name)
            XCTAssertEqual(entry.status.keychainLine, gone ? nil : ReaderKeyStatus.foundLine, name)
            XCTAssertEqual(entry.canUseFound, !gone, name); XCTAssertEqual(entry.canRemove, !gone, name)
            XCTAssertTrue(s.items.key("zai") == (gone ? nil : keyA), name)
            XCTAssertTrue(entry.typed == keyA, name)
            guard !gone else { continue }
            // With reading allowed, the same paste again finds its own item, and loses its answer again.
            await s.engine.setConsent(.allowed)
            await entry.save()
            XCTAssertNil(entry.message, "pasted again")
            XCTAssertTrue(entry.canUseFound, "pasted again")
            XCTAssertTrue(s.items.key("zai") == keyA); XCTAssertNil(s.items.key(spare))
        }
        // Beside an older key that no record names, the pasted one is removed again. The older one stays offered.
        let s = setup(item: keyB)
        let entry = await saveEntry(s, refusal: .noAnswer)
        XCTAssertEqual(entry.message, SettingsText("The new key was not saved. The earlier key is unchanged.", "新密钥未保存，原密钥未改动。"))
        XCTAssertTrue(entry.canUseFound)
        XCTAssertTrue(s.items.key("zai") == keyB); XCTAssertNil(s.items.key(spare))
    }

    /// The item cannot be removed or accepted: by the Save itself, or by Remove and Use on the key that a lost first
    /// Save left.
    func testTheLineWhenRemovingOrAcceptingTheItemFails() async {
        let unconfirmed = SettingsText("Couldn't confirm whether the key was saved.", "无法确认密钥是否已保存。")
        // The engine took the replacement, and the Keychain cannot mark it accepted.
        let accept = setup(item: keyB, inKeychain: true)
        accept.items.failMarks()
        let accepted = await saveEntry(accept, refusal: .none)
        XCTAssertEqual(accepted.message, unconfirmed, "accept")
        XCTAssertEqual(accepted.status.keychainLine, ReaderKeyStatus.unconfirmedLine, "accept")
        // The engine refused, and the Keychain cannot delete what the Save wrote.
        for earlier in [true, false] {
            let s = setup(item: earlier ? keyB : nil, inKeychain: earlier), name = "remove, earlier \(earlier)"
            s.items.failDeletes(ofSpare: true)
            let entry = await saveEntry(s, refusal: .refused)
            XCTAssertEqual(entry.message, unconfirmed, name)
            XCTAssertEqual(entry.status.keychainLine, earlier ? ReaderKeyStatus.unconfirmedLine : ReaderKeyStatus.foundLine, name)
            XCTAssertTrue(entry.canRemove, name)
            XCTAssertTrue(s.items.key(earlier ? spare : "zai") == keyA, name)
        }
        // A lost first Save, then each of the two buttons fails: the key and both buttons stay.
        let s = setup()
        let entry = await saveEntry(s, refusal: .noAnswer)
        XCTAssertNil(entry.message)
        func checkLeft(_ name: String) {
            XCTAssertEqual(entry.status.keychainLine, ReaderKeyStatus.foundLine, name)
            XCTAssertTrue(entry.canUseFound, name); XCTAssertTrue(entry.canRemove, name)
            XCTAssertTrue(s.items.key("zai") == keyA, name)
        }
        s.items.failDeletes()
        await entry.remove()
        XCTAssertEqual(entry.message, SettingsText("Keychain access needed. Nothing was changed; paste the key again.",
                                                   "需要允许读取钥匙串。没有做任何更改，请重新粘贴密钥。"))
        checkLeft("remove")
        await entry.useFound() // the engine still does not answer
        XCTAssertEqual(entry.message, SettingsText("The check could not be completed.", "无法完成检查。"))
        checkLeft("use")
        s.items.allowDeletes()
        await entry.remove()
        XCTAssertEqual(entry.message, ReaderKeyOutcome.removed.message)
        XCTAssertFalse(entry.status.hasKey); XCTAssertNil(s.items.key("zai"))
    }

    /// The status is answered without a count: both keys stay, no other paste starts, and the count decides once it is there.
    func testAnAnswerWithoutACountKeepsBothKeysUnconfirmed() async throws {
        for ending in ["count", "restart", "remove"] {
            let s = setup(item: keyB, inKeychain: true)
            await s.engine.refuse(.lostWithoutACount)
            let reply = await s.backend.set(.zai, key: keyA, region: .global)
            XCTAssertEqual(reply.saveFailure, .unconfirmed)
            XCTAssertTrue(reply.status.saveUnconfirmed); XCTAssertTrue(reply.status.hasKey)
            XCTAssertTrue(s.backend.leavesSaveUnconfirmed(.zai)); XCTAssertFalse(s.backend.offersFoundKey(.zai))
            let read = await agent(s).handle(try operation())
            XCTAssertNil(read.accessToken)
            XCTAssertEqual(read.outcome, .saveUnconfirmed, "no Keychain access is missing")
            await s.engine.refuse(.none)
            let next = await s.backend.set(.zai, key: "fake-vault-key-cccc", region: .global)
            XCTAssertEqual(next.outcome, .failed); XCTAssertEqual(next.saveFailure, .earlierUnconfirmed)
            XCTAssertTrue(s.items.key("zai") == keyB); XCTAssertTrue(s.items.key(spare) == keyA)
            switch ending {
            case "count":
                await s.engine.leaveOutTheCount(false)
                await checkEnd(s, first: false, region: .global, taken: true, ending)
                XCTAssertFalse(s.backend.leavesSaveUnconfirmed(.zai))
            case "restart":
                await checkEnd(await relaunch(s), first: false, region: .global, taken: true, ending)
            default:
                let removed = await s.backend.remove(.zai)
                XCTAssertEqual(removed.outcome, .removed)
                XCTAssertFalse(s.backend.leavesSaveUnconfirmed(.zai))
                XCTAssertNil(s.items.key("zai")); XCTAssertNil(s.items.key(spare))
            }
        }
    }

    /// While the pair is unconfirmed, Test asks for neither key and a paste is not sent to its provider. No answer speaks of
    /// Keychain access. Once the count is there, Test works again.
    func testAnUnconfirmedPairIsNeitherTestedNorReportedAsAKeychainProblem() async {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.testsSavedKeys(through: agent(s), scope: s.engine.live)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        await s.engine.refuse(.none)
        _ = s.journal.take()
        let tested = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(tested.outcome, .failed); XCTAssertTrue(tested.status.saveUnconfirmed)
        let entry = ReaderKeyEntry(provider: .zai, backend: s.backend)
        await entry.load()
        XCTAssertFalse(entry.canTest)
        entry.setTyped("fake-vault-key-cccc")
        await entry.save()
        XCTAssertEqual(entry.message, SettingsText("This key was not saved. An earlier save is still unconfirmed; remove the saved keys first.",
                                                   "这次的密钥没有保存。之前的一次保存仍未确认，请先移除已存的密钥。"))
        XCTAssertFalse(s.journal.take().contains { $0.hasPrefix("readerkey/") || $0 == "sent" }, "no key was tested or saved")
        await s.engine.leaveOutTheCount(false)
        let decided = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(decided.outcome, .ok); XCTAssertFalse(decided.status.saveUnconfirmed)
    }

    /// A launch has not settled the providers yet when the engine asks for the key: the refused Test is told apart afterwards.
    func testATestBeforeTheFirstComparisonFindsTheUnconfirmedPair() async {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        let next = await relaunch(s, statesCount: false, settles: false)
        await next.engine.testsSavedKeys(through: agent(next), scope: next.engine.live)
        XCTAssertFalse(next.backend.leavesSaveUnconfirmed(.zai))
        let tested = await next.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(tested.outcome, .failed); XCTAssertTrue(tested.status.saveUnconfirmed)
        XCTAssertTrue(next.backend.leavesSaveUnconfirmed(.zai))
        XCTAssertEqual(next.journal.take().filter { $0.hasPrefix("readerkey/") || $0 == "sent" }, ["readerkey/test"], "the engine asked and was given no key")
        let settled = await relaunch(s, statesCount: false)
        XCTAssertTrue(settled.backend.leavesSaveUnconfirmed(.zai), "a launch that settled knows the pair already")
    }

    /// An entry in a Settings row as the user reads it: its visible sentences and its placeholder.
    private func shown(_ view: NSView) -> (texts: [String], placeholder: String?) {
        func all(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(all) }
        let fields = all(view).compactMap { $0 as? NSTextField }.filter { !$0.isHidden }
        return (fields.filter { !($0 is NSSecureTextField) }.map(\.stringValue),
                fields.first { $0 is NSSecureTextField }?.placeholderString)
    }
    private func checkUnconfirmed(_ view: ReaderKeyEntryView, _ language: SettingsLanguage, _ name: String) {
        let seen = shown(view)
        XCTAssertTrue(view.entry.status.saveUnconfirmed, name)
        XCTAssertTrue(seen.texts.contains(ReaderKeyStatus.unconfirmedReason.value(language)), name + ": the heading")
        XCTAssertTrue(seen.texts.contains(ReaderKeyStatus.unconfirmedLine.value(language)), name + ": the standing line")
        XCTAssertFalse(seen.texts.contains(language == .english ? "A key is saved" : "已保存密钥"), name)
        XCTAssertFalse(seen.texts.contains(ReaderKeyOutcome.ok.message(for: .zai).value(language)), name + ": no key works")
        XCTAssertEqual(seen.placeholder, language == .english ? "Paste your API key" : "粘贴你的密钥", name)
        XCTAssertTrue(view.entry.canRemove, name); XCTAssertFalse(view.entry.canTest, name)
    }

    /// The reply to a Save and the status question after it are both lost. The entry and the row leave the earlier state at
    /// once, and the next paste goes to no provider, because the pair is known before it is tested.
    func testAReplacementWithoutAnyAnswerIsUnconfirmedAtOnce() async {
        for language in [SettingsLanguage.english, .chinese] {
            for loss in [VaultEngine.Refusal.lostWithUnreadableRecord, .noAnswerWithUnreadableRecord] {
                let name = "\(loss), \(language)"
                let s = setup(item: keyB, inKeychain: true)
                await s.engine.refuse(loss)
                let view = ReaderKeyEntryView(entry: ReaderKeyEntry(provider: .zai, backend: s.backend), language: language, inline: true)
                await view.entry.load()
                XCTAssertEqual(shown(view).placeholder, language == .english ? "Paste a new key to replace it" : "粘贴新密钥可替换", name)
                view.entry.setTyped(keyA)
                await view.entry.save()
                checkUnconfirmed(view, language, name)
                XCTAssertEqual(view.entry.message, SettingsText("Couldn't confirm whether the key was saved.", "无法确认密钥是否已保存。"), name)
                XCTAssertTrue(s.backend.leavesSaveUnconfirmed(.zai), name + ": the row offers the removal")
                XCTAssertFalse(s.backend.offersFoundKey(.zai), name)
                // A question without an answer changes nothing, here or after a new load.
                await view.entry.refreshStatus()
                checkUnconfirmed(view, language, name + ", asked again")
                await view.entry.load()
                checkUnconfirmed(view, language, name + ", loaded again")
                _ = s.journal.take()
                view.entry.setTyped("fake-vault-key-cccc")
                await view.entry.save()
                checkUnconfirmed(view, language, name + ", another paste")
                XCTAssertEqual(view.entry.message, SettingsText("This key was not saved. An earlier save is still unconfirmed; remove the saved keys first.",
                                                                "这次的密钥没有保存。之前的一次保存仍未确认，请先移除已存的密钥。"), name)
                XCTAssertFalse(s.journal.take().contains { $0.hasPrefix("readerkey/") }, name + ": the key went nowhere")
                XCTAssertTrue(s.items.key("zai") == keyB, name); XCTAssertTrue(s.items.key(spare) == keyA, name)
            }
        }
    }
    /// Without an earlier key there is no pair, so the same loss leaves the status as it was.
    func testAFirstSaveWithoutAnyAnswerIsNoUnconfirmedPair() async {
        let s = setup()
        await s.engine.refuse(.lostWithUnreadableRecord)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.saveFailure, .unconfirmed)
        XCTAssertFalse(reply.status.hasKey); XCTAssertFalse(s.backend.leavesSaveUnconfirmed(.zai))
        XCTAssertTrue(s.items.key("zai") == keyA)
    }

    /// A launch has not settled the providers yet. A typed key is neither tested nor saved beside the pair, whether the
    /// engine answers the status question or not, and the entry then says what the pair needs.
    func testATypedKeyBeforeTheFirstComparisonFindsTheUnconfirmedPair() async {
        for answers in [true, false] {
            for saves in [true, false] {
                let name = "answers \(answers), saves \(saves)"
                let s = setup(item: keyB, inKeychain: true)
                await s.engine.refuse(.lostWithoutACount)
                _ = await s.backend.set(.zai, key: keyA, region: .global)
                let next = await relaunch(s, statesCount: false, settles: false)
                await next.engine.answerStatus(answers)
                let view = ReaderKeyEntryView(entry: ReaderKeyEntry(provider: .zai, backend: next.backend), language: .english, inline: true)
                view.entry.setTyped("fake-vault-key-cccc")
                XCTAssertFalse(next.backend.leavesSaveUnconfirmed(.zai), name)
                if saves { await view.entry.save() } else { await view.entry.test() }
                checkUnconfirmed(view, .english, name)
                XCTAssertEqual(view.entry.message?.english,
                               saves ? "This key was not saved. An earlier save is still unconfirmed; remove the saved keys first." : nil, name)
                XCTAssertFalse(next.journal.take().contains { $0.hasPrefix("readerkey/") || $0 == "sent" }, name)
                let direct = await next.backend.set(.zai, key: "fake-vault-key-cccc", region: .global)
                XCTAssertEqual(direct.saveFailure, .earlierUnconfirmed, name); XCTAssertTrue(direct.status.saveUnconfirmed, name)
                XCTAssertTrue(next.items.key("zai") == keyB, name); XCTAssertTrue(next.items.key(spare) == keyA, name)
            }
        }
    }

    /// The Keychain refuses to end the pair after the engine's answer: both keys stay and neither is read, so no status
    /// says that one is saved.
    func testAPairTheKeychainDoesNotEndStaysUnconfirmed() async {
        for refusal in [VaultEngine.Refusal.none, .refused] {
            let s = setup(item: keyB, inKeychain: true)
            await s.engine.refuse(refusal)
            if refusal == .none { s.items.failMarks() } else { s.items.failDeletes(ofSpare: true) }
            let reply = await s.backend.set(.zai, key: keyA, region: .global)
            XCTAssertEqual(reply.saveFailure, .unconfirmed, "\(refusal)")
            XCTAssertTrue(reply.status.saveUnconfirmed, "\(refusal)")
            let later = await s.backend.status(.zai), held = await s.vault.read("zai")
            XCTAssertTrue(later.saveUnconfirmed, "\(refusal)"); XCTAssertTrue(s.backend.leavesSaveUnconfirmed(.zai), "\(refusal)")
            XCTAssertEqual(held, .unreadable(.saveUnconfirmed), "\(refusal)")
        }
    }

    /// Remove while the engine or the Keychain does not answer. The status says what is still there.
    func testARemovalThatFailsKeepsWhatIsLeftOfThePair() async throws {
        for answers in [true, false] {
            let s = setup(item: keyB, inKeychain: true)
            await s.engine.setRecordedRegion(.china)
            await s.engine.refuse(.lostWithoutACount)
            _ = await s.backend.set(.zai, key: keyA, region: .global)
            let region = await s.engine.recordedRegion
            XCTAssertEqual(region, .global)
            await s.engine.answerStatus(answers)
            s.items.failDeletes(ofSpare: true)
            let none = await s.backend.remove(.zai)
            XCTAssertEqual(none.outcome, .keychainUnavailable); XCTAssertTrue(none.status.saveUnconfirmed, "answers \(answers)")
            XCTAssertTrue(s.backend.leavesSaveUnconfirmed(.zai))
            XCTAssertEqual(s.items.marker("zai"), .plain)
            let stillWaiting = await s.backend.status(.zai)
            XCTAssertTrue(stillWaiting.saveUnconfirmed)
            let blocked = await agent(s).handle(try operation())
            XCTAssertNil(blocked.accessToken)
            s.items.failDeletes() // the replacement can be deleted now, the earlier key cannot
            let one = await s.backend.remove(.zai)
            XCTAssertEqual(one.outcome, .oneKeyRemoved)
            XCTAssertFalse(one.status.saveUnconfirmed, "one key is left, so the page shows a saved key")
            XCTAssertFalse(s.backend.leavesSaveUnconfirmed(.zai))
            XCTAssertEqual(s.items.key("zai"), keyB)
            XCTAssertNil(s.items.key(spare))
            let next = await relaunch(s, settles: false)
            for app in [s, next] {
                let held = await app.vault.read("zai")
                XCTAssertEqual(held, .unreadable(.removalUnfinished))
                let result = await agent(app).handle(try operation())
                XCTAssertEqual(result.outcome, .removalUnfinished)
                XCTAssertNil(result.accessToken)
            }
            let status = await next.backend.status(.zai)
            XCTAssertNil(status.region)
            XCTAssertTrue(status.removalStopped)
            let tested = await next.backend.test(.zai, key: nil, region: .global)
            XCTAssertEqual(tested.outcome, .removalStopped)
            XCTAssertNil(tested.status.region)
            let afterStatus = await agent(next).handle(try operation())
            XCTAssertNil(afterStatus.accessToken)
            s.items.allowDeletes()
            let retry = await next.backend.remove(.zai)
            XCTAssertEqual(retry.outcome, .removed)
            XCTAssertFalse(retry.status.hasKey)
            XCTAssertNil(s.items.key("zai"))
        }
    }

    func testARefusedRemoveStillLetsTheEngineSettleThePair() async throws {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.setRecordedRegion(.china)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        s.items.failDeletes(ofSpare: true)
        let refused = await s.backend.remove(.zai)
        XCTAssertTrue(refused.status.saveUnconfirmed)
        await s.engine.leaveOutTheCount(false)
        let next = await relaunch(s)
        let status = await next.backend.status(.zai)
        XCTAssertEqual(status.region, .global)
        XCTAssertFalse(status.saveUnconfirmed)
        let result = await agent(next).handle(try operation())
        XCTAssertEqual(result.accessToken, keyA)
    }

    func testRestartWithholdsTheSurvivorOnTheFirstStatusAfterAnInterruptedPaste() async throws {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.setRecordedRegion(.china)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        s.items.failDeletes()
        let partial = await s.backend.remove(.zai)
        XCTAssertEqual(partial.outcome, .oneKeyRemoved)
        let generation = await s.engine.generation
        // Stop after staging the paste, before the engine records it.
        let staged = await s.vault.keep(keyA, for: "zai", replacesUnreadable: true, over: .generation(generation))
        XCTAssertNotNil(staged)
        XCTAssertEqual(s.items.marker("zai"), .retired)
        XCTAssertEqual(s.items.marker(spare), .pending(.generation(generation)))

        let next = await relaunch(s, settles: false)
        let first = await next.backend.status(.zai)
        XCTAssertNil(s.items.key(spare))
        XCTAssertTrue(first.removalStopped)
        XCTAssertNil(first.region)
        XCTAssertTrue(next.backend.leavesRemovalUnfinished(.zai))
        XCTAssertFalse(next.backend.leavesSaveUnconfirmed(.zai))
        let result = await agent(next).handle(try operation())
        XCTAssertEqual(result.outcome, .removalUnfinished)
        XCTAssertNil(result.accessToken)
    }

    func testARefusedPasteKeepsTheRemovalBlockedUntilANewSaveIsAccepted() async throws {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.setRecordedRegion(.china)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        s.items.failDeletes()
        _ = await s.backend.remove(.zai)
        await s.engine.leaveOutTheCount(false)
        await s.engine.refuse(.refused)
        _ = await s.backend.set(.zai, key: keyA, region: .china)
        let refused = await agent(s).handle(try operation())
        XCTAssertNil(refused.accessToken)
        await s.engine.refuse(.none)
        let saved = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(saved.outcome, .saved)
        let next = await relaunch(s)
        let result = await agent(next).handle(try operation())
        XCTAssertEqual(result.accessToken, keyA)
        XCTAssertEqual(s.items.key("zai"), keyB, "cleanup is still refused")
    }

    func testARefusedRemovalMarkPreventsAnyDeletion() async {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.refuse(.lostWithoutACount)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        s.items.failMarks()
        _ = s.journal.take()
        let removed = await s.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .keychainUnavailable)
        XCTAssertTrue(removed.status.saveUnconfirmed)
        XCTAssertFalse(s.journal.take().contains { $0.hasPrefix("delete") })
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertEqual(s.items.key(spare), keyA)
    }

    /// Remove took one of two keys. The entry says so, and that a key is still saved, with and without an answer of the
    /// engine, until the other one is removed too.
    func testAKeyThatARemovalLeftIsStillShownAsSaved() async {
        _ = NSApplication.shared
        for language in [SettingsLanguage.english, .chinese] {
            for answers in [true, false] {
                let name = "answers \(answers), \(language)"
                let s = setup(item: keyB, inKeychain: true)
                await s.engine.setRecordedRegion(.china)
                await s.engine.refuse(.lostWithoutACount)
                _ = await s.backend.set(.zai, key: keyA, region: .global)
                await s.engine.answerStatus(answers)
                var view = ReaderKeyEntryView(entry: ReaderKeyEntry(provider: .zai, backend: s.backend), language: language, inline: true)
                var changes = 0
                view.onPresenceChange = { changes += 1 }
                await view.entry.load()
                checkUnconfirmed(view, language, name)
                func remove() -> NSButton? { view.buttons.first { $0.accessibilityIdentifier() == "readerkey.zai.remove" } }
                let standing = language == .english ? "This key is not used: a removal did not finish. Paste it again, or remove it."
                    : "此密钥未被使用：上次移除未完成。请重新粘贴，或将它移除。"
                func checkSaved(_ when: String) {
                    let seen = shown(view), step = name + ", " + when
                    XCTAssertTrue(seen.texts.contains(language == .english ? "A key is saved" : "已保存密钥"), step + ": the heading")
                    XCTAssertFalse(seen.texts.contains(ReaderKeyStatus.unconfirmedLine.value(language)), step)
                    XCTAssertTrue(seen.texts.contains(standing), step)
                    XCTAssertTrue(view.entry.status.removalStopped, step)
                    XCTAssertNil(view.entry.status.region, step)
                    XCTAssertFalse(view.entry.canUseFound, step)
                    XCTAssertTrue(view.entry.status.present, step); XCTAssertEqual(remove()?.isEnabled, true, step + ": Remove")
                    XCTAssertFalse(s.backend.leavesSaveUnconfirmed(.zai), step)
                }
                s.items.failDeletes() // the replacement can be deleted, the earlier key cannot
                await view.entry.remove()
                checkSaved("after the removal")
                XCTAssertEqual(changes, 2, "the row must redraw even though both states have a key")
                let said = language == .english ? "Only one of the two keys was removed. Allow Keychain access, then remove again."
                    : "只移除了两个密钥中的一个。请允许读取钥匙串，然后再次移除。"
                XCTAssertTrue(shown(view).texts.contains(said), name + ": the result line")
                let alert = view.entry.message.map { TEManagedSubscriptions.keyResultAlert($0, language: language) }
                XCTAssertEqual(alert?.messageText, said, name + ": the alert of the key sheet")
                XCTAssertTrue(s.items.key("zai") == keyB, name); XCTAssertNil(s.items.key(spare), name)

                await view.entry.load()
                checkSaved("asked again")
                let next = await relaunch(s)
                view = ReaderKeyEntryView(entry: ReaderKeyEntry(provider: .zai, backend: next.backend), language: language, inline: true)
                await view.entry.load()
                checkSaved("after restart")
                XCTAssertTrue(view.entry.canTest)
                await view.entry.test()
                checkSaved("after Test")
                XCTAssertEqual(view.entry.message?.value(language), standing)
                XCTAssertFalse(shown(view).texts.contains(ReaderKeyOutcome.keychainUnavailable.message.value(language)))
                XCTAssertFalse(next.journal.take().contains("readerkey/test"))
                await view.entry.remove()
                checkSaved("refused again")
                let refusal = language == .english ? "The key could not be removed. Allow Keychain access, then remove again."
                    : "无法移除密钥。请允许读取钥匙串，然后再次移除。"
                XCTAssertEqual(view.entry.message?.value(language), refusal, name)
                XCTAssertTrue(shown(view).texts.contains(refusal), name)
                XCTAssertNotEqual(refusal, standing)
                let stillBlocked = await next.vault.read("zai")
                XCTAssertEqual(stillBlocked, .unreadable(.removalUnfinished))
                s.items.allowDeletes()
                await view.entry.remove()
                XCTAssertEqual(view.entry.message, ReaderKeyOutcome.removed.message, name)
                XCTAssertFalse(view.entry.status.hasKey, name); XCTAssertEqual(remove()?.isEnabled, false, name)
                await view.entry.load()
                XCTAssertFalse(view.entry.status.hasKey, name); XCTAssertNil(s.items.key("zai"), name)
            }
        }
    }

    /// A pair that an app of before #4292 left names only the earlier region. The same region proves nothing, another
    /// one proves the replacement, also in the answer of an engine that states no count.
    func testAPairMarkedWithARegionIsDecidedOnlyByAnotherRegion() async {
        for statesCount in [true, false] {
            for region in [WireReaderKeyRegion.global, .china] {
                let name = "states a count \(statesCount), \(region)"
                let s = setup(item: keyB, inKeychain: true)
                _ = await s.vault.keep(keyA, for: "zai", replacesUnreadable: true, over: .region("global"))
                let next = await relaunch(s, region: region, statesCount: statesCount)
                let status = await next.backend.status(.zai), other = region == .china
                let earlier: String? = other ? nil : keyB
                XCTAssertEqual(status.saveUnconfirmed, !other, name)
                XCTAssertTrue(next.items.key("zai") == earlier, name)
                XCTAssertTrue(next.items.key(spare) == keyA, name)
            }
        }
    }

    func testTheEarlierRecordDecidesOnlyWhatItCanTell() {
        func now(_ generation: UInt64?, _ inKeychain: Bool = true, _ region: String = "global") -> ReaderKeyRecord {
            .init(inKeychain: inKeychain, region: region, generation: generation)
        }
        let counted = ReaderKeyEarlierRecord(now(4))
        XCTAssertEqual(counted, .generation(4))
        XCTAssertEqual(counted.replaced(by: now(4)), false)
        XCTAssertEqual(counted.replaced(by: now(5)), true)
        XCTAssertEqual(counted.replaced(by: now(0, false)), false, "the engine has no Keychain record at all")
        XCTAssertNil(counted.replaced(by: now(nil)))
        XCTAssertNil(counted.replaced(by: now(0)), "an older command line dropped the count")
        XCTAssertEqual(ReaderKeyEarlierRecord(now(0)).replaced(by: now(0)), false)
        XCTAssertEqual(ReaderKeyEarlierRecord(now(0)).replaced(by: now(1)), true)
        XCTAssertEqual(ReaderKeyEarlierRecord(now(nil)), .unknown)
        XCTAssertNil(ReaderKeyEarlierRecord.unknown.replaced(by: now(5)))
        XCTAssertNil(ReaderKeyEarlierRecord.region("global").replaced(by: now(5)))
        XCTAssertEqual(ReaderKeyEarlierRecord.region("global").replaced(by: now(5, true, "china")), true)
        XCTAssertEqual(ReaderKeyEarlierRecord.region("global").replaced(by: now(nil, true, "china")), true, "a region needs no count")
        XCTAssertNil(ReaderKeyEarlierRecord.region("global").replaced(by: now(nil)))
        XCTAssertNil(ReaderKeyEarlierRecord.region("global").replaced(by: now(nil, false, "china")))
        XCTAssertNil(ReaderKeyEarlierRecord.unknown.replaced(by: now(nil, true, "china")))
    }

    func testTheKeychainCommentRoundTripsAndAnOlderAppSeesNoRegionInIt() {
        for marker in [.plain, .accepted, .removing, .retired, .pending(.generation(7)), .pending(.region("china")), .pending(.unknown)] as [ReaderKeyMarker] {
            XCTAssertEqual(ReaderKeyMarker(comment: marker.comment), marker)
        }
        XCTAssertEqual(ReaderKeyMarker(comment: nil), .plain)
        XCTAssertEqual(ReaderKeyMarker(comment: "pending:global"), .pending(.region("global")))
        XCTAssertFalse(ReaderKeyMarker.pending(.generation(7)).comment.hasPrefix("pending:"))
    }

    func testFailedCheckDistinguishesTestFromSave() async {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.answerTest(.failed)
        let entry = ReaderKeyEntry(provider: .zai, backend: s.backend)
        entry.setTyped(keyA)
        await entry.test()
        XCTAssertEqual(entry.message, SettingsText("The check could not be completed.", "无法完成检查。"))
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertNil(s.items.key(spare))
        await entry.save()
        XCTAssertEqual(entry.message, SettingsText("The new key was not saved. The earlier key is unchanged.", "新密钥未保存，原密钥未改动。"))
        XCTAssertTrue(entry.typed == keyA)
        XCTAssertFalse(s.journal.take().contains("readerkey/kept"))
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertNil(s.items.key(spare))
    }

    func testARefusalOrUnchangedRecordKeepsTheEarlierItem() async {
        let refused = setup(item: keyB)
        await refused.engine.refuse(.refused)
        _ = await refused.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(refused.items.key("zai"), keyB)
        let silent = setup(item: keyB)
        await silent.engine.refuse(.noAnswer)
        let reply = await silent.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .failed)
        let checked = await silent.vault.read("zai")
        XCTAssertEqual(checked, .key(keyB))
    }
    func testRefusedReplacementPreservesAnUnreadableItemWithOrWithoutARecord() async {
        for recorded in [false, true] {
            let s = setup(item: keyB, inKeychain: recorded)
            s.items.block(.denied)
            await s.engine.refuse(.refused)
            let reply = await s.backend.set(.zai, key: keyA, region: .china)
            XCTAssertEqual(reply.outcome, .failed)
            XCTAssertEqual(s.items.key("zai"), keyB)
            XCTAssertNil(s.items.key(spare))
            XCTAssertEqual(s.items.readAccounts, ["zai", spare], "the access list refused the first read")
            XCTAssertEqual(reply.status.present, recorded)
            XCTAssertEqual(reply.status.foundInKeychain, !recorded)
            let later = await s.backend.status(.zai)
            XCTAssertEqual(later.region, recorded ? .global : nil)
            XCTAssertEqual(later.foundInKeychain, !recorded)
            XCTAssertFalse(s.journal.take().contains("readerkey/remove"))
            let stillRecorded = await s.engine.inKeychain
            XCTAssertEqual(stillRecorded, recorded)
        }
    }
    /// Reading is off, undecided or unknown: a paste is stored and replaces the earlier key, whose content is never read.
    func testAPasteReadsNoEarlierKeyWhileItsScopeIsNotAllowed() async {
        for state: WireConsentState? in [.denied, .unset, nil] as [WireConsentState?] {
            for old in ["zai", spare] {
                let s = setup(inKeychain: true)
                _ = s.items.write(keyB, for: old); _ = s.journal.take()
                await s.engine.setConsent(state)
                await s.engine.probeDuringSave(agent(s))
                let reply = await s.backend.set(.zai, key: keyA, region: .china)
                let duringSave = await s.engine.readDuringSave
                XCTAssertEqual(duringSave, .saveUnconfirmed)
                XCTAssertEqual(reply.outcome, .saved)
                XCTAssertEqual(reply.status.region, .china)
                XCTAssertFalse(s.items.readAccounts.contains(old), "the earlier key was read")
                XCTAssertNil(s.items.key(old))
                XCTAssertEqual(s.items.key(old == spare ? "zai" : spare), keyA)
            }
        }
    }
    /// The engine wrote the new region before failing to reset the first-read counter.
    func testFailedReplyAfterRegionChangeUsesOnlyTheNewKeyAcrossRestart() async throws {
        for old in ["zai", spare] {
            let s = setup(inKeychain: true)
            let free = old == spare ? "zai" : spare
            _ = s.items.write(keyB, for: old)
            await s.engine.setConsent(.denied)
            await s.engine.refuse(.failedAfterCommit)
            let reply = await s.backend.set(.zai, key: keyA, region: .china)
            XCTAssertEqual(reply.outcome, .saved)
            XCTAssertTrue(reply.status.inKeychain)
            XCTAssertEqual(reply.status.region, .china)
            XCTAssertNil(s.items.key(old))
            XCTAssertEqual(s.items.key(free), keyA)
            XCTAssertEqual(s.items.readAccounts, [free])

            await s.engine.setConsent(.allowed)
            let read = await agent(s).handle(try operation())
            XCTAssertEqual(read.accessToken, keyA)
            let next = await relaunch(s, region: await s.engine.recordedRegion)
            let status = await next.backend.status(.zai)
            XCTAssertEqual(status.region, .china)
            await next.engine.setConsent(.allowed)
            let restarted = await agent(next).handle(try operation())
            XCTAssertEqual(restarted.accessToken, keyA)
            XCTAssertEqual(next.items.readAccounts, [free, free, free])
        }
    }
    func testARefusedPasteReadsNoEarlierKeyWhileItsScopeIsDenied() async {
        for old in ["zai", spare] {
            let s = setup(inKeychain: true)
            let free = old == spare ? "zai" : spare
            _ = s.items.write(keyB, for: old)
            await s.engine.setConsent(.denied)
            await s.engine.refuse(.refused)
            let reply = await s.backend.set(.zai, key: keyA, region: .china)
            XCTAssertEqual(reply.outcome, .failed)
            XCTAssertTrue(reply.status.inKeychain)
            XCTAssertEqual(reply.status.region, .global)
            XCTAssertEqual(s.backend.savedInKeychain(.zai), true)
            XCTAssertEqual(s.items.key(old), keyB)
            XCTAssertNil(s.items.key(free))
            let later = await s.backend.status(.zai)
            XCTAssertTrue(later.inKeychain)
            XCTAssertEqual(later.region, .global)
            XCTAssertEqual(s.items.readAccounts, [free])
            XCTAssertFalse(s.journal.take().contains("readerkey/remove"))
        }
    }
    func testRefusedPasteKeepsTheEngineFileRecord() async {
        let s = setup(fileKey: keyB)
        await s.engine.refuse(.refused)
        let reply = await s.backend.set(.zai, key: keyA, region: .china)
        XCTAssertEqual(reply.outcome, .failed)
        XCTAssertTrue(reply.status.present)
        XCTAssertFalse(reply.status.inKeychain)
        XCTAssertFalse(s.journal.take().contains("readerkey/remove"))
        let file = await s.engine.fileKey
        XCTAssertEqual(file, keyB)
    }
    /// Consent is withdrawn while the save waits in the item queue, after it was found allowed.
    func testConsentWithdrawnWhileAPasteIsQueuedReadsNoEarlierKey() async throws {
        let s = setup(item: keyB, inKeychain: true), vault = s.vault, backend = s.backend
        let gate = s.items.holdNextRead()
        async let other = vault.read("opencodego") // occupies the queue
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { gate.entered.wait(); done.resume() }
        }
        let save = Task { await backend.set(.zai, key: keyA, region: .global) }
        try await Task.sleep(for: .milliseconds(100)) // consent was asked and the save is queued
        s.engine.live.revoke()
        gate.release.signal()
        _ = await other
        _ = await save.value
        XCTAssertFalse(s.items.readAccounts.contains("zai"), "the earlier key was read")
        XCTAssertEqual(s.items.key(spare), keyA)
    }
    /// #2979: the same without a notification: the delivery still counts as current, and only the engine's own answer,
    /// asked on the queue, stops the read of the earlier key. The new key is stored either way.
    func testAQueuedPasteAsksTheEngineAgainWhenNoNotificationArrived() async throws {
        for state: WireConsentState? in [.denied, nil, .allowed] as [WireConsentState?] {
            let s = setup(item: keyB, inKeychain: true), vault = s.vault, backend = s.backend
            let gate = s.items.holdNextRead()
            async let other = vault.read("opencodego") // occupies the queue
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global().async { gate.entered.wait(); done.resume() }
            }
            let save = Task { await backend.set(.zai, key: keyA, region: .global) }
            try await Task.sleep(for: .milliseconds(100)) // consent was asked and the save is queued
            await s.engine.setConsent(state)
            gate.release.signal()
            _ = await other
            let reply = await save.value
            XCTAssertTrue(s.engine.live.isCurrent, "the delivery never ended")
            XCTAssertEqual(reply.outcome, .saved)
            XCTAssertEqual(s.items.readAccounts.contains("zai"), state == .allowed, "the earlier key was read")
            XCTAssertEqual(s.items.key(spare), keyA)
            XCTAssertNil(s.items.key("zai"))
        }
    }
    func testConsentWithdrawnDuringTheReadOfAnEarlierKeyDropsIt() async {
        let s = setup(item: keyB, inKeychain: true), live = s.engine.live
        s.items.duringRead { live.revoke() }
        let kept = await s.vault.keep(keyA, for: "zai", replacesUnreadable: true, mayReadEarlier: { live.isCurrent })
        XCTAssertEqual(kept?.before, .unreadable(.denied))
    }
    /// With the scope allowed a refusal still leaves the earlier item untouched.
    func testAnAllowedRefusalLeavesTheEarlierKeyInPlace() async {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.refuse(.refused)
        _ = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(s.journal.take(), ["exists", "read", "exists spare", "write spare", "read spare",
                                          "readerkey/kept", "delete spare", "exists"])
        XCTAssertEqual(s.items.key("zai"), keyB); XCTAssertNil(s.items.key(spare))
    }
    func testANewPasteReplacesAnItemThisBuildCannotRead() async {
        let s = setup(item: keyB)
        s.items.block(.denied)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertEqual(s.journal.take(), ["exists", "read", "exists spare", "write spare", "read spare", "readerkey/kept", "delete", "exists", "exists spare"],
                       "the old item goes only after the new one was read back")
        XCTAssertNil(s.items.key("zai"))
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .key(keyA))
        // The next paste replaces the live item where it is, and a removal leaves neither.
        _ = await s.backend.set(.zai, key: keyB, region: .global)
        let next = await s.vault.read("zai")
        XCTAssertEqual(next, .key(keyB))
        _ = await s.backend.remove(.zai)
        let gone = await s.vault.read("zai")
        XCTAssertEqual(gone, .absent)
    }
    func testAReadableItemStaysUntilItsReplacementWasReadBack() async {
        let s = setup(item: keyB)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertEqual(s.journal.take(), ["exists", "read", "exists spare", "write spare", "read spare", "readerkey/kept", "delete", "exists", "exists spare"],
                       "the old item is not written over; it goes after the new one was read back")
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .key(keyA))
    }
    /// A failed read back and failed cleanup leave both items blocked until recovery.
    func testAReadableItemSurvivesAFailedReplacementWhenNothingCanBePutBack() async {
        let s = setup(item: keyB)
        s.items.spoilWrites()
        s.items.failDeletes(ofSpare: true)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertEqual(s.items.key("zai"), keyB, "the old item was never written over")
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .unreadable(.saveUnconfirmed), "the unfinished replacement is not used")
        XCTAssertFalse(s.journal.take().contains("readerkey/kept"))
    }
    /// What an earlier, unfinished replacement left under the free name does not stand in the way of the next one.
    func testALeftoverReplacementIsClearedBeforeTheNextOne() async {
        let s = setup(item: keyB)
        _ = s.items.write("fake-leftover", for: spare); _ = s.journal.take()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .key(keyA))
        XCTAssertNil(s.items.key("zai"))
    }
    func testAPasteWithBothNamesOccupiedReadsOnlyTheNewKeyWithoutConsent() async {
        for state: WireConsentState? in [.denied, .unset, nil] as [WireConsentState?] {
            let s = setup(item: keyB, inKeychain: true)
            _ = s.items.write("fake-leftover", for: spare)
            _ = s.journal.take()
            await s.engine.setConsent(state)
            let reply = await s.backend.set(.zai, key: keyA, region: .global)
            XCTAssertEqual(reply.outcome, .saved)
            XCTAssertEqual(s.items.readAccounts, [spare])
            XCTAssertEqual(s.journal.take(), ["exists", "exists", "exists spare", "delete spare",
                                              "write spare", "read spare", "readerkey/kept", "delete", "exists", "exists spare"])
            XCTAssertNil(s.items.key("zai"))
            XCTAssertEqual(s.items.key(spare), keyA)
        }
    }
    func testAMoveWithBothNamesOccupiedAndScopeDeniedTouchesNeitherItem() async {
        let s = setup(fileKey: keyA, item: keyB)
        _ = s.items.write("fake-leftover", for: spare)
        _ = s.journal.take()
        await s.engine.setConsent(.denied)
        await s.backend.moveFileKeys()
        XCTAssertEqual(s.journal.take(), ["readerkey/handoff"])
        XCTAssertTrue(s.items.readAccounts.isEmpty)
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertEqual(s.items.key(spare), "fake-leftover")
        let file = await s.engine.fileKey
        XCTAssertEqual(file, keyA)
    }
    func testAReplacementThatFailsItsReadBackLeavesTheUnreadableItem() async {
        let s = setup(item: keyB)
        s.items.block(.denied)
        s.items.spoilWrites()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertEqual(s.items.key("zai"), keyB, "the old item survives")
        XCTAssertNil(s.items.key(spare))
        let journal = s.journal.take()
        XCTAssertFalse(journal.contains("delete"))
        XCTAssertFalse(journal.contains("readerkey/kept"))
    }
    func testFailedDeleteAfterAcceptanceNeverRevivesTheEarlierItem() async throws {
        let s = setup(item: keyB, inKeychain: true)
        await s.engine.setConsent(.denied)
        s.items.failDeletes()
        let reply = await s.backend.set(.zai, key: keyA, region: .china)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertEqual(reply.status.region, .china)
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertEqual(s.items.key(spare), keyA)
        XCTAssertEqual(s.items.readAccounts, [spare], "the save reads back only the replacement")
        let next = await relaunch(s, region: .china)
        let status = await next.backend.status(.zai)
        XCTAssertEqual(status.region, .china)
        await next.engine.setConsent(.allowed)
        XCTAssertEqual(next.items.takeReadAccounts(), [spare], "relaunch and status read no key")
        let read = await agent(next).handle(try operation())
        await next.engine.setConsent(.denied)
        XCTAssertEqual(read.accessToken, keyA)
        XCTAssertEqual(next.items.readAccounts, [spare])
        let retry = await next.backend.set(.zai, key: keyB, region: .global)
        XCTAssertEqual(retry.outcome, .keychainUnavailable)
        XCTAssertEqual(next.items.readAccounts, [spare])
        XCTAssertEqual(next.items.key(spare), keyA)
        let removed = await next.backend.remove(.zai)
        XCTAssertEqual(removed.outcome, .keychainUnavailable)
        XCTAssertEqual(next.items.key(spare), keyA)
        XCTAssertEqual(next.items.readAccounts, [spare])
    }
    func testTheStoredKeyIsTestedByTheEngineAndAnUnreadableOneShowsTheRecoveryText() async {
        let s = setup()
        _ = await s.backend.set(.zai, key: keyA, region: .global); _ = s.journal.take()
        let ok = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(ok.outcome, .ok)
        let tested = await s.engine.testedKey
        XCTAssertEqual(tested, "", "the engine asks for the item itself, after its consent check")
        XCTAssertEqual(s.journal.take(), ["readerkey/test"], "the backend reads no item")
        await s.engine.answerTest(.keychainUnavailable)
        let blocked = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(blocked.outcome, .keychainUnavailable)
        XCTAssertTrue(blocked.outcome.message.english.hasPrefix("Keychain access needed"))
        XCTAssertTrue(blocked.outcome.message.chinese.hasPrefix("需要允许读取钥匙串"))
    }

    func testWithoutConsentTheStoredKeyIsNeitherReadNorSentAndTheTextSaysWhatToDo() async {
        let s = setup()
        _ = await s.backend.set(.zai, key: keyA, region: .global); _ = s.journal.take()
        await s.engine.answerTest(.notAllowed)
        let refused = await s.backend.test(.zai, key: nil, region: .global)
        XCTAssertEqual(refused.outcome, .notAllowed)
        XCTAssertTrue(refused.outcome.message.english.contains("Allow it under Permissions"))
        XCTAssertEqual(s.journal.take(), ["readerkey/test"], "no item is read")
        let tested = await s.engine.testedKey
        XCTAssertEqual(tested, "")
    }

    // MARK: removal

    func testRemovalDeletesTheItemFirstAndTheSetIsThenEmpty() async throws {
        let s = setup()
        _ = await s.backend.set(.zai, key: keyA, region: .global); _ = s.journal.take()
        let reply = await s.backend.remove(.zai)
        XCTAssertEqual(reply.outcome, .removed)
        XCTAssertFalse(reply.status.present)
        XCTAssertEqual(s.journal.take(), ["exists", "delete", "delete spare", "readerkey/remove"])
        let read = await agent(s).handle(try operation())
        XCTAssertEqual(read.outcome, .notFound)
        let again = await s.backend.remove(.zai)
        XCTAssertEqual(again.outcome, .removed, "removing from an empty set is not a failure")
    }
    func testAnItemThatCannotBeDeletedKeepsItsRecord() async throws {
        let s = setup()
        _ = await s.backend.set(.zai, key: keyA, region: .global); _ = s.journal.take()
        s.items.failDeletes()
        let reply = await s.backend.remove(.zai)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertTrue(reply.status.inKeychain)
        XCTAssertEqual(s.journal.take(), ["exists", "delete"])
        let result = await agent(s).handle(try operation())
        XCTAssertEqual(result.accessToken, keyA)
        let next = await relaunch(s)
        let restarted = await agent(next).handle(try operation())
        XCTAssertEqual(restarted.accessToken, keyA)
    }

    func testARefusedRemoveLeavesTheFoundKeyUsable() async {
        let s = setup(item: keyA)
        let entry = ReaderKeyEntry(provider: .zai, backend: s.backend)
        await entry.load()
        s.items.failDeletes()
        await entry.remove()
        XCTAssertTrue(entry.canUseFound)
        s.items.allowDeletes()
        await s.engine.testsSavedKeys(through: agent(s), scope: s.engine.live)
        await entry.useFound()
        XCTAssertEqual(entry.message, ReaderKeyOutcome.saved.message)
        XCTAssertTrue(entry.status.inKeychain)
        XCTAssertTrue(s.journal.take().contains("sent"))
    }

    // MARK: the engine's background read

    func testABackgroundReadAnswersOnlyForAnOwnKeyAndItsOwnScope() async throws {
        let s = setup(item: keyA)
        let ok = await agent(s).handle(try operation())
        XCTAssertEqual(ok.outcome, .ok)
        XCTAssertEqual(ok.accessToken, keyA)
        _ = s.journal.take()
        for refused in [try operation(interactive: true), try operation("claude", scope: "claude.account_usage.saved_login"),
                        try operation("zai", scope: "opencodego.account_usage.api_key"), try operation("zai", scope: "zai.account_usage.saved_login")] {
            let result = await agent(s).handle(refused)
            XCTAssertEqual(result.outcome, .error)
            XCTAssertNil(result.accessToken)
        }
        XCTAssertEqual(s.journal.take(), [], "a refused request reads nothing")
    }
    /// Consent is withdrawn while the read waits behind other work in the vault's queue: the item is not touched.
    func testConsentWithdrawnWhileTheReadIsQueuedReadsNothing() async throws {
        let s = setup(item: keyA), live = LiveConsent(), reader = agent(s, live), vault = s.vault
        let gate = s.items.holdNextRead()
        async let other = vault.read("opencodego") // occupies the queue
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { gate.entered.wait(); done.resume() }
        }
        let request = try operation()
        let waiting = Task { await reader.handle(request) }
        try await Task.sleep(for: .milliseconds(100)) // the request is admitted and queued behind it
        live.revoke()
        gate.release.signal()
        _ = await other
        _ = s.journal.take()
        let result = await waiting.value
        XCTAssertEqual(result.outcome, .canceled)
        XCTAssertNil(result.accessToken)
        XCTAssertFalse(s.items.readAccounts.contains("zai"), "the protected item was read")
    }
    /// The command line withdraws the scope while the read waits in the queue, and no notification has arrived: the
    /// delivery still counts as current. Only the engine's own answer, asked on the queue, stops the read.
    func testAQueuedReadAsksTheEngineAgainWhenNoNotificationArrived() async throws {
        for withdrawn in [true, false] {
            let s = setup(item: keyA), stored = LiveConsent(), reader = agent(s), vault = s.vault
            let gate = s.items.holdNextRead()
            async let other = vault.read("opencodego") // occupies the queue
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global().async { gate.entered.wait(); done.resume() }
            }
            let request = try operation(confirm: { stored.isCurrent })
            let waiting = Task { await reader.handle(request) }
            try await Task.sleep(for: .milliseconds(100)) // the request is admitted and queued behind it
            if withdrawn { stored.revoke() }
            gate.release.signal()
            _ = await other
            let result = await waiting.value
            XCTAssertEqual(result.outcome, withdrawn ? .denied : .ok)
            XCTAssertEqual(result.accessToken, withdrawn ? nil : keyA)
            XCTAssertEqual(s.items.readAccounts.contains("zai"), !withdrawn, "the protected item was read")
        }
    }
    /// An engine that does not answer holds the queue no longer than the read's own deadline or its cancellation.
    func testAnUnansweredConsentCheckEndsWithTheDeadlineOrACancellationAndReadsNothing() async throws {
        let s = setup(item: keyA), reader = agent(s)
        let never: @Sendable () async -> Bool = { try? await Task.sleep(for: .seconds(30)); return true }
        let late = await reader.handle(try operation(seconds: 0.2, confirm: never))
        XCTAssertEqual(late.outcome, .timeout)
        let request = try operation(seconds: 20, confirm: never)
        let started = ContinuousClock.now
        let canceled = Task { await reader.handle(request) }
        try await Task.sleep(for: .milliseconds(100))
        canceled.cancel()
        let result = await canceled.value
        XCTAssertEqual(result.outcome, .canceled)
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(5))
        XCTAssertEqual(s.items.readAccounts, [])
    }
    func testConsentWithdrawnDuringTheReadDropsTheKey() async throws {
        let s = setup(item: keyA), live = LiveConsent()
        s.items.duringRead { live.revoke() }
        let result = await agent(s, live).handle(try operation())
        XCTAssertEqual(result.outcome, .canceled)
        XCTAssertNil(result.accessToken)
    }
    func testAnExpiredOrCanceledReadTouchesNoItem() async throws {
        let s = setup(item: keyA), reader = agent(s)
        let late = await reader.handle(try operation(seconds: -1))
        XCTAssertEqual(late.outcome, .timeout)
        let request = try operation()
        let canceled = Task { () -> WireCredentialResult in
            while !Task.isCancelled { await Task.yield() }
            return await reader.handle(request)
        }
        canceled.cancel()
        let result = await canceled.value
        XCTAssertEqual(result.outcome, .canceled)
        XCTAssertEqual(s.items.readAccounts, [])
    }
    func testADeniedOrBlockedReadIsReportedAndDeletesNothing() async throws {
        let s = setup(item: keyA)
        for outcome in [WireCredentialOutcome.denied, .interactionRequired, .canceled, .error] {
            s.items.block(outcome)
            let result = await agent(s).handle(try operation())
            XCTAssertEqual(result.outcome, outcome)
            XCTAssertNil(result.accessToken)
        }
        XCTAssertEqual(Set(s.journal.take()), ["read"])
        XCTAssertEqual(s.items.key("zai"), keyA)
    }
    func testKeychainStatusesBecomeTheWireOutcomes() {
        for (status, outcome) in [(errSecUserCanceled, WireCredentialOutcome.canceled), (errSecAuthFailed, .denied), (errSecNoAccessForItem, .denied),
                                  (errSecInteractionNotAllowed, .interactionRequired), (errSecInteractionRequired, .interactionRequired), (errSecDecode, .error)] {
            XCTAssertEqual(SystemReaderKeyItems.outcome(status), outcome)
        }
    }

    // MARK: identity, redaction, audit

    func testOnlyATeamSignatureIsAStableIdentity() {
        let flags = kSecCodeInfoFlags as String, team = kSecCodeInfoTeamIdentifier as String
        XCTAssertTrue(ReaderKeySigning.isStable([flags: NSNumber(value: 0x10000), team: "SYNTHTEAM1"]))
        XCTAssertFalse(ReaderKeySigning.isStable([flags: NSNumber(value: 0x10002), team: "SYNTHTEAM1"]), "ad-hoc")
        XCTAssertFalse(ReaderKeySigning.isStable([flags: NSNumber(value: 0x10000)]), "self-signed or unsigned: no team")
        XCTAssertFalse(ReaderKeySigning.isStable([flags: NSNumber(value: 0x10000), team: ""]))
        XCTAssertFalse(ReaderKeySigning.isStable([team: "SYNTHTEAM1"]), "unknown flags")
    }
    func testPrintedValuesCarryNoKey() throws {
        let params = try WireReaderKeyParams(provider: .zai, region: .global, key: keyA)
        XCTAssertFalse(String(describing: params).contains(keyA))
        XCTAssertFalse(String(reflecting: params).contains(keyA))
        let handoff = try WireReaderKeyHandoff(schemaVersion: 1, provider: .zai, region: .global, key: keyA)
        XCTAssertFalse(String(describing: handoff).contains(keyA))
        XCTAssertFalse(String(reflecting: handoff).contains(keyA))
        XCTAssertFalse(String(describing: ReaderKeyItem.key(keyA)).contains(keyA))
        XCTAssertFalse("\(Optional(ReaderKeyItem.key(keyA)) as Any)".contains(keyA))
    }
    /// Source audit: no test calls the Security item functions or builds a store that does.
    func testNoTestReachesARealKeychain() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../..").standardizedFileURL
        let direct = #"SecItem(Add|Update|CopyMatching|Delete)\s*\(|SystemReaderKeyItems\s*\(|ReaderKeyVault\s*\.\s*installed|SystemItemMatcher\s*\(|SecurityItemReader\s*\(\s*\)"#
        var audited = 0
        for folder in ["desktop/native", "clients/swift"] {
            let walker = try XCTUnwrap(FileManager.default.enumerator(at: root.appendingPathComponent(folder), includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]))
            for case let file as URL in walker where file.pathExtension == "swift" && file.path.contains("Tests/") {
                let text = try String(contentsOf: file, encoding: .utf8)
                audited += 1
                XCTAssertNil(text.range(of: direct, options: .regularExpression), file.lastPathComponent)
            }
        }
        XCTAssertGreaterThan(audited, 100, "the audit must find the test sources")
    }
}
