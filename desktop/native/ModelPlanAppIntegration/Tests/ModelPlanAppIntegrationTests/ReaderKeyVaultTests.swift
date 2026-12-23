// SPDX-License-Identifier: MIT
import Security
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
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
}

/// The engine session's answer to "is this delivery still current": false once consent was withdrawn.
private final class LiveConsent: @unchecked Sendable {
    private let lock = NSLock()
    private var current = true
    var isCurrent: Bool { lock.withLock { current } }
    func revoke() { lock.withLock { current = false } }
}

private final class MemoryItems: ReaderKeyItems, @unchecked Sendable {
    private let lock = NSLock()
    private let journal: Journal
    private var keys: [String: String] = [:]
    private var blocked: [String: WireCredentialOutcome] = [:], spoilsWrites = false, deleteStatus = errSecSuccess, keepsSpare = false
    init(_ journal: Journal, _ keys: [String: String] = [:]) { self.journal = journal; self.keys = keys }
    func key(_ account: String) -> String? { lock.withLock { keys[account] } }
    /// Every item that is there now cannot be read; an item written later can.
    func block(_ outcome: WireCredentialOutcome) { lock.withLock { blocked = keys.mapValues { _ in outcome } } }
    func spoilWrites() { lock.withLock { spoilsWrites = true } }
    /// The provider's first item cannot be deleted; with `ofSpare`, no item can.
    func failDeletes(ofSpare: Bool = false) { lock.withLock { deleteStatus = errSecInteractionNotAllowed; keepsSpare = ofSpare } }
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
    func delete(_ account: String) -> OSStatus {
        note("delete", account)
        return lock.withLock {
            guard deleteStatus == errSecSuccess || account == spare && !keepsSpare else { return deleteStatus }
            blocked[account] = nil
            return keys.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess
        }
    }
}

/// The engine's side of `readerkey/*` for one provider (zai): a key in its file, or a record that the app has it.
private actor VaultEngine: EngineClient {
    enum Refusal { case none, refused, noAnswer, movedElsewhere }
    private let store: EngineStore, journal: Journal
    nonisolated let live = LiveConsent()
    private(set) var fileKey: String?
    private(set) var inKeychain = false
    private var handed = false, refusal = Refusal.none
    private(set) var testedKey: String?
    private var testOutcome = WireReaderKeyOutcome.ok
    private var calls = 0
    private let context = EngineDeliveryContext(sessionID: "synthetic-vault", floor: .init(storeEpoch: "synthetic-vault", generation: 1), revision: 1)
    init(_ store: EngineStore, _ journal: Journal, fileKey: String? = nil) { self.store = store; self.journal = journal; self.fileKey = fileKey }
    func refuse(_ value: Refusal) { refusal = value }
    func answerTest(_ value: WireReaderKeyOutcome) { testOutcome = value }

    func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        let zai = params.provider == .zai
        if method != .status, zai { journal.add(method.rawValue) }
        calls += 1
        let id = WireRequestID.string("vault-\(calls)")
        if method == .handoff {
            let key = zai && !handed ? fileKey ?? "" : ""
            if zai { handed = true }
            let value = try WireReaderKeyHandoff(schemaVersion: 1, provider: params.provider, region: .none, key: key)
            await store.consume(.response(requestID: id, .readerKeyHandoff(.init(envelope: try envelope(value), delivery: context))))
            return .init(requestID: id)
        }
        var outcome = WireReaderKeyOutcome.ok
        if method == .moved || method == .kept {
            XCTAssertEqual(params.key, "", "a key the app keeps never travels to the engine to be stored")
            if refusal == .noAnswer { throw EngineClientError.interrupted(.connectionLost) }
            outcome = refusal == .none ? .saved : .failed
            if refusal != .refused { fileKey = nil; inKeychain = true }
        }
        if method == .set { fileKey = params.key; inKeychain = false; outcome = .saved }
        if method == .remove { fileKey = nil; inKeychain = false; outcome = .removed }
        if method == .test { testedKey = params.key; outcome = testOutcome }
        let present = zai && (fileKey != nil || inKeychain)
        let value = try WireReaderKeyResult(schemaVersion: 1, provider: params.provider, region: present ? .global : .none, present: present,
                                            inKeychain: zai && inKeychain, otherKeyFound: false, outcome: outcome)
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
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class ReaderKeyVaultTests: XCTestCase {
    private struct Setup { let backend: AppServerReaderKeyBackend; let engine: VaultEngine; let items: MemoryItems; let vault: ReaderKeyVault; let journal: Journal }
    private func setup(fileKey: String? = nil, item: String? = nil, keepsKeys: Bool = true) -> Setup {
        let journal = Journal(), store = EngineStore()
        let items = MemoryItems(journal, item.map { ["zai": $0] } ?? [:])
        let engine = VaultEngine(store, journal, fileKey: fileKey)
        let vault = ReaderKeyVault(items: items, keepsKeys: keepsKeys)
        return .init(backend: .init(client: engine, store: store, vault: vault, allow: { _ in true }), engine: engine, items: items, vault: vault, journal: journal)
    }
    private func operation(_ provider: String = "zai", scope: String = "zai.account_usage.api_key", interactive: Bool = false, seconds: Double = 5) throws -> EngineCredentialOperation {
        .init(request: try .init(operationId: "op-1", provider: provider, scope: scope, interactive: interactive),
              delivery: .init(sessionID: "synthetic-vault", floor: .init(storeEpoch: "synthetic-vault", generation: 1), revision: 1),
              deadline: .now.advanced(by: .seconds(seconds)), userAction: nil)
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
            XCTAssertEqual(s.journal.take(), ["readerkey/handoff", "read", "read spare"], outcome.rawValue)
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
        await s.engine.refuse(.movedElsewhere) // another session finished the same move first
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

    // MARK: a pasted key

    func testAPastedKeyIsInItsItemBeforeTheEngineRecordsIt() async {
        let s = setup()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertTrue(reply.status.inKeychain)
        XCTAssertEqual(s.journal.take(), ["read", "read spare", "write", "read", "readerkey/kept"])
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
    func testAnEngineRefusalPutsTheEarlierItemBackAndASilenceKeepsTheCheckedOne() async {
        let refused = setup(item: keyB)
        await refused.engine.refuse(.refused)
        _ = await refused.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(refused.items.key("zai"), keyB)
        let silent = setup(item: keyB)
        await silent.engine.refuse(.noAnswer)
        let reply = await silent.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .failed)
        let checked = await silent.vault.read("zai")
        XCTAssertEqual(checked, .key(keyA))
    }
    func testANewPasteReplacesAnItemThisBuildCannotRead() async {
        let s = setup(item: keyB)
        s.items.block(.denied)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .saved)
        XCTAssertEqual(s.journal.take(), ["read", "read spare", "read spare", "write spare", "read spare", "delete", "readerkey/kept"],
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
        XCTAssertEqual(s.journal.take(), ["read", "read spare", "write spare", "read spare", "delete", "readerkey/kept"],
                       "the old item is not written over; it goes after the new one was read back")
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .key(keyA))
    }
    /// The Keychain locks after the write: neither the read back nor any clean-up works, and the old item is still in use.
    func testAReadableItemSurvivesAFailedReplacementWhenNothingCanBePutBack() async {
        let s = setup(item: keyB)
        s.items.spoilWrites()
        s.items.failDeletes(ofSpare: true)
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertEqual(s.items.key("zai"), keyB, "the old item was never written over")
        let held = await s.vault.read("zai")
        XCTAssertEqual(held, .key(keyB), "the unfinished replacement is not used")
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
    func testAnUnreadableItemThatCannotBeDeletedLeavesNoReplacement() async {
        let s = setup(item: keyB)
        s.items.block(.denied)
        s.items.failDeletes()
        let reply = await s.backend.set(.zai, key: keyA, region: .global)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertEqual(s.items.key("zai"), keyB)
        XCTAssertNil(s.items.key(spare))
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
        XCTAssertEqual(s.journal.take(), ["delete", "delete spare", "readerkey/remove"])
        let read = await agent(s).handle(try operation())
        XCTAssertEqual(read.outcome, .notFound)
        let again = await s.backend.remove(.zai)
        XCTAssertEqual(again.outcome, .removed, "removing from an empty set is not a failure")
    }
    func testAnItemThatCannotBeDeletedKeepsItsRecord() async {
        let s = setup()
        _ = await s.backend.set(.zai, key: keyA, region: .global); _ = s.journal.take()
        s.items.failDeletes()
        let reply = await s.backend.remove(.zai)
        XCTAssertEqual(reply.outcome, .keychainUnavailable)
        XCTAssertTrue(reply.status.inKeychain)
        XCTAssertEqual(s.journal.take(), ["delete"])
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
        XCTAssertEqual(Set(s.journal.take()), ["read", "read spare"])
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
