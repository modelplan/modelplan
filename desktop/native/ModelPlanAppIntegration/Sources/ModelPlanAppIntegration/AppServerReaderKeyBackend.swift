// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// D90: the production `ReaderKeyBackend`. It sends `readerkey/*` through the one ordered engine
/// client and reads each answer from the accepted event stream, like the member-refresh adapter.
/// The key is only a request parameter: it is never stored here, logged or returned.
/// P2-54: with a vault that keeps keys, a key goes into its Keychain item first (written, read back and
/// compared) and only then does the engine drop its file copy or record that the app holds the key.
@MainActor final class AppServerReaderKeyBackend: EngineStoreEventSink, ReaderKeyBackend {
    private let client: any EngineClient
    private let allow: @MainActor (String) async -> Bool
    private let vault: ReaderKeyVault?
    var savesInKeychain: Bool { vault?.keepsKeys == true }
    private var savedLocations: [ReaderKeyProvider: Bool] = [:]
    func savedInKeychain(_ provider: ReaderKeyProvider) -> Bool? { savedLocations[provider] }
    private var replies: [String: (WireReaderKeyResult, EngineDeliveryContext)] = [:]
    /// Providers whose Keychain item the engine has no record of, as of the last comparison.
    private var found: Set<ReaderKeyProvider> = []
    /// Providers with a replacement that the engine's record neither confirms nor denies, as of the last comparison.
    private var undecided: Set<ReaderKeyProvider> = []
    private var unfinished: Set<ReaderKeyProvider> = []
    /// Providers whose key only the signed app reads, as this build (without a stable signature) last saw it.
    private var signedAppKeys: Set<ReaderKeyProvider> = []
    /// Saved keys the engine last reported as refused by their provider (#2986).
    private var refused: Set<ReaderKeyProvider> = []
    /// Those of them whose entry holds no usable key (#4291).
    private var unusable: Set<ReaderKeyProvider> = []
    /// Filled only while `takeFileKey` waits for its own answer.
    private var handoffs: [String: (WireReaderKeyHandoff, EngineDeliveryContext)]?
    /// Filled only while `liveConsent` waits for an answer of its own.
    private var consents: [String: (WireConsentFacts, EngineDeliveryContext)] = [:]
    private var consentWaits = 0

    /// `allow` grants one consent scope through the existing grant path.
    /// `vault`: nil when this engine session did not agree to keep pasted keys in the Keychain.
    init(client: any EngineClient, store: EngineStore, vault: ReaderKeyVault? = nil, allow: @escaping @MainActor (String) async -> Bool) {
        self.client = client; self.vault = vault; self.allow = allow
        _ = store.attach(self)
    }
    private func key(_ id: WireRequestID) -> String { String(describing: id) }
    private func wire(_ provider: ReaderKeyProvider) -> WireReaderKeyProvider {
        switch provider {
        case .zai: return .zai
        case .opencodego: return .opencodego
        case .deepseek: return .deepseek
        }
    }
    private func wire(_ region: ReaderKeyRegion?) -> WireReaderKeyRegion {
        switch region { case .some(.global): return .global; case .some(.china): return .china; case .none: return WireReaderKeyRegion.none }
    }
    private func region(_ value: WireReaderKeyRegion) -> ReaderKeyRegion? {
        switch value { case .global: return .global; case .china: return .china; default: return nil }
    }
    private func outcome(_ value: WireReaderKeyOutcome) -> ReaderKeyOutcome { ReaderKeyOutcome(wire: value.rawValue) }

    private func call(_ method: EngineReaderKeyMethod, _ provider: ReaderKeyProvider, key text: String, region: ReaderKeyRegion?) async -> WireReaderKeyResult? {
        guard let params = try? WireReaderKeyParams(provider: wire(provider), region: wire(region), key: text) else { return nil }
        do {
            let completion = try await client.readerKey(method, params, timeout: nil)
            let id = key(completion.requestID)
            defer { replies.removeValue(forKey: id) }
            guard let (reply, delivery) = replies[id], client.isCurrent(delivery) else { return nil }
            savedLocations[provider] = reply.present ? reply.inKeychain : nil
            if reply.present && reply.refused == true { refused.insert(provider) } else { refused.remove(provider) }
            if reply.present && reply.unusable == true { unusable.insert(provider) } else { unusable.remove(provider) }
            return reply
        } catch { return nil }
    }
    private func reply(_ result: WireReaderKeyResult?, fallback: ReaderKeyOutcome = .failed) -> ReaderKeyReply {
        guard let result else { return .init(outcome: fallback, status: .init(present: false, region: nil)) }
        return .init(outcome: outcome(result.outcome), status: .init(present: result.present, region: region(result.region), otherKeyFound: result.otherKeyFound, inKeychain: result.inKeychain, refused: result.present && result.refused == true, unusable: result.present && result.unusable == true))
    }

    private func record(_ result: WireReaderKeyResult) -> ReaderKeyRecord {
        .init(inKeychain: result.inKeychain, region: result.region.rawValue, generation: result.savedGeneration)
    }

    /// The engine's record compared with the app's own item. An item without a record is what a save leaves that
    /// ended between the Keychain and `readerkey/kept`: it is offered for use or removal, and its key is not read.
    private func compared(_ provider: ReaderKeyProvider, _ result: WireReaderKeyResult?) async -> ReaderKeyStatus {
        let recorded = reply(result).status
        guard let vault else { return recorded }
        // Recovery can discard an unrecorded paste and expose a retired survivor.
        // Check the resulting markers before publishing the engine's region.
        let recovered: Bool?
        if vault.keepsKeys, let result, result.outcome == .ok {
            recovered = await vault.recover(wire(provider).rawValue, record: record(result))
        } else {
            recovered = nil
        }
        if vault.keepsKeys, await vault.removalStopped(wire(provider).rawValue) {
            unfinished.insert(provider)
            found.remove(provider); undecided.remove(provider); refused.remove(provider)
            return .init(present: true, region: nil, inKeychain: true, removalStopped: true)
        }
        unfinished.remove(provider)
        guard let result else {
            // Without an answer only the items tell. A waiting pair stays unconfirmed, whatever was last seen (#4292).
            guard await vault.holdsUnconfirmedPair(wire(provider).rawValue) else {
                undecided.remove(provider)
                return recorded
            }
            found.remove(provider); undecided.insert(provider)
            return recorded.unconfirmedSave()
        }
        guard vault.keepsKeys else {
            if recorded.inKeychain { signedAppKeys.insert(provider) } else { signedAppKeys.remove(provider) }
            return recorded.inKeychain ? recorded.keptBySignedBuild() : recorded
        }
        // An unfinished replacement ends here, after a restart too: by the same comparison as in `keep`. Any other
        // answer than a status decides nothing, and a pair that is still there after it is unconfirmed.
        let waits: Bool
        if let recovered {
            waits = recovered
        } else {
            waits = await vault.holdsUnconfirmedPair(wire(provider).rawValue)
        }
        if waits {
            found.remove(provider); undecided.insert(provider)
            return recorded.unconfirmedSave()
        }
        undecided.remove(provider)
        // A file record stands on its own. For a Keychain record, check both names without reading a key.
        let holdsItem = recorded.present && !recorded.inKeychain ? false : await vault.holdsItem(wire(provider).rawValue)
        let unrecorded = !recorded.present && holdsItem
        if unrecorded { found.insert(provider) } else { found.remove(provider) }
        if recorded.inKeychain && !holdsItem {
            savedLocations.removeValue(forKey: provider)
            refused.remove(provider); unusable.remove(provider)
            return .init(present: false, region: nil)
        }
        return unrecorded ? .init(present: false, region: nil, foundInKeychain: true) : recorded
    }
    /// For work that already runs in the vault's one line of saves and removals.
    private func current(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus {
        await compared(provider, await call(.status, provider, key: "", region: nil))
    }
    /// Waits for a save, removal or move in progress, so a save is never seen between its item and its record.
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus {
        guard let vault else { return await current(provider) }
        return await vault.serially { await self.current(provider) }
    }
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { found.contains(provider) }
    func leavesSaveUnconfirmed(_ provider: ReaderKeyProvider) -> Bool { undecided.contains(provider) }
    func leavesRemovalUnfinished(_ provider: ReaderKeyProvider) -> Bool { unfinished.contains(provider) }
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { signedAppKeys.contains(provider) }
    func savedKeyRefused(_ provider: ReaderKeyProvider) -> Bool { refused.contains(provider) }
    func savedKeyUnusable(_ provider: ReaderKeyProvider) -> Bool { unusable.contains(provider) }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        guard let vault, savesInKeychain else {
            let result = await call(.set, provider, key: key, region: region)
            if result?.inKeychain == false { signedAppKeys.remove(provider) } // this build's own file key is in use now
            return reply(result)
        }
        return await vault.serially { await self.keep(key, provider, region: region, in: vault) }
    }
    private func keep(_ key: String, _ provider: ReaderKeyProvider, region: ReaderKeyRegion?, in vault: ReaderKeyVault) async -> ReaderKeyReply {
        // The engine's own rule for a key (manualkey.go): it never sees this one, so it is checked here.
        guard !key.isEmpty, key.utf8.count <= 4096, key.utf8.allSatisfy({ (0x21...0x7e).contains($0) }) else {
            return .init(outcome: .notAccepted, status: await current(provider))
        }
        // Snapshot the record before staging. Its count distinguishes a lost reply to a
        // save the engine recorded from an interruption before it did.
        guard let previous = await call(.status, provider, key: "", region: nil), previous.outcome == .ok else {
            let stored = await compared(provider, nil)
            return stored.saveUnconfirmed ? .init(outcome: .failed, status: stored, saveFailure: .earlierUnconfirmed) : reply(nil)
        }
        let mayReadEarlier = await earlierKeyAccess(provider)
        let before = await compared(provider, previous)
        // An earlier replacement is still undecided: a third key would push one of the two out.
        if before.saveUnconfirmed { return .init(outcome: .failed, status: before, saveFailure: .earlierUnconfirmed) }
        let earlier = ReaderKeyEarlierRecord(record(previous))
        guard let kept = await vault.keep(key, for: wire(provider).rawValue, replacesUnreadable: true,
                                          over: earlier,
                                          mayReadEarlier: mayReadEarlier,
                                          confirmConsent: consentQuestion(provider)) else {
            return .init(outcome: .keychainUnavailable, status: await current(provider))
        }
        let answer = await call(.kept, provider, key: "", region: region)
        let result: WireReaderKeyResult
        if let answer {
            result = answer
        } else {
            // Leave the pending pair blocked when the engine cannot tell us what it recorded.
            guard let record = await call(.status, provider, key: "", region: nil), record.outcome == .ok else {
                // The pair is on the Keychain now, so the status from before the save no longer holds.
                let waits = await compared(provider, nil).saveUnconfirmed
                return .init(outcome: .failed, status: waits ? before.unconfirmedSave() : before, saveFailure: .unconfirmed)
            }
            result = record
        }
        // The engine refuses an unsafe file before it writes, and that file tells no count. Otherwise the record
        // decides, as on restart: the first-read reset can fail after the save was recorded, or the reply can be lost.
        let taken: Bool? = result.outcome == .saved ? true : result.outcome == .fileUnsafe ? false : earlier.replaced(by: record(result))
        guard let taken else { return .init(outcome: .failed, status: await current(provider), saveFailure: .unconfirmed) }
        if taken {
            guard await vault.accept(kept, for: wire(provider).rawValue) else {
                return .init(outcome: .keychainUnavailable, status: await compared(provider, result), saveFailure: .unconfirmed)
            }
            return .init(outcome: .saved, status: await compared(provider, result))
        }

        // An interrupted first save leaves an unrecorded item available for adoption.
        let keepFound = answer == nil && kept.before == .absent
        let restored = keepFound ? true : await vault.restore(kept)
        let status = await compared(provider, result)
        // #4269: after a lost answer the words follow what is left. An item that no record names holds the pasted key
        // when this save wrote it first or found it there already.
        if answer == nil && status.foundInKeychain && (keepFound || kept.written == nil) {
            return .init(outcome: .failed, status: status, saveFailure: .storedNotInUse)
        }
        let failure: ReaderKeyReply.SaveFailure = restored ? .notSaved(earlierKeyKept: before.hasKey) : .unconfirmed
        return .init(outcome: answer == nil ? .failed : outcome(result.outcome), status: status, saveFailure: failure)
    }
    /// Whether a save may read the key it replaces: only while the engine's live consent allows the key's own scope.
    /// The answer holds as long as its delivery is current, which a consent change ends; no answer means no. That end
    /// arrives as a notification, so the vault also asks `consentQuestion` right before it reads.
    private func earlierKeyAccess(_ provider: ReaderKeyProvider) async -> @Sendable () -> Bool {
        guard let delivery = await liveConsent(provider) else { return { false } }
        let client = self.client
        return { client.isCurrent(delivery) }
    }
    /// The engine's answer now, for work that waited in the vault's queue. No answer means no.
    private func consentQuestion(_ provider: ReaderKeyProvider) -> @Sendable () async -> Bool {
        return { [weak self] in
            let delivery = await self?.liveConsent(provider)
            return delivery != nil
        }
    }
    /// The delivery of a fresh engine answer that allows the key's own scope; nil without one.
    private func liveConsent(_ provider: ReaderKeyProvider) async -> EngineDeliveryContext? {
        consentWaits += 1
        defer {
            consentWaits -= 1
            if consentWaits == 0 { consents = [:] }
        }
        guard let completion = try? await client.consent(timeout: nil), let (facts, delivery) = consents[key(completion.requestID)],
              client.isCurrent(delivery),
              facts.scopes.contains(where: { $0.scope == scope(provider) && $0.state == .allowed }) else { return nil }
        return delivery
    }
    /// Finishes a save that ended before the engine recorded it: recorded for the chosen region, allowed, then tested
    /// as a saved key. The app reads no key here. The engine takes it only while its own scope is allowed, and checks
    /// that again when it sends it. After a refused grant or test only the record goes, so the item is offered again.
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        guard let vault else { return .init(outcome: .failed, status: await current(provider)) }
        return await vault.serially { await self.recordFound(provider, region: region) }
    }
    private func recordFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        let before = await current(provider)
        guard before.foundInKeychain else { return .init(outcome: .failed, status: before) }
        guard let result = await call(.kept, provider, key: "", region: region) else {
            return .init(outcome: .failed, status: await current(provider))
        }
        guard outcome(result.outcome) == .saved else {
            return .init(outcome: outcome(result.outcome), status: await compared(provider, result))
        }
        // Never before the record: a scope is granted for a key that is in use, not for one that may not be.
        guard await allowReading(provider) else { return await dropRecord(provider, because: .notAllowed) }
        let check = reply(await call(.test, provider, key: "", region: region)).outcome
        guard check == .ok else { return await dropRecord(provider, because: check) }
        return .init(outcome: .saved, status: await current(provider))
    }
    /// Takes back the engine's record alone. The item stays and is offered again.
    private func dropRecord(_ provider: ReaderKeyProvider, because outcome: ReaderKeyOutcome) async -> ReaderKeyReply {
        _ = await call(.remove, provider, key: "", region: nil)
        return .init(outcome: outcome, status: await current(provider))
    }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        // A saved key is never read here: the engine checks the live consent first, then takes the key from its
        // file or asks for the Keychain item with `credentials/request`.
        if key == nil, let vault, await vault.removalStopped(wire(provider).rawValue) {
            return .init(outcome: .removalStopped, status: await status(provider))
        }
        if key == nil, let vault, !vault.keepsKeys {
            let stored = await status(provider)
            if stored.keptBySignedApp { return .init(outcome: .keptBySignedApp, status: stored) }
        }
        // #4292: of two unconfirmed keys neither is tested, and a typed one is not sent while they wait: the engine's
        // answer about it says nothing of the pair. The comparison may decide them first.
        var waits = savesInKeychain && undecided.contains(provider)
        if key != nil, savesInKeychain, let vault { waits = await vault.holdsUnconfirmedPair(wire(provider).rawValue) }
        if waits {
            let stored = await status(provider)
            if stored.saveUnconfirmed { return .init(outcome: .failed, status: stored) }
        }
        let answer = reply(await call(.test, provider, key: key ?? "", region: region))
        // The engine cannot say why the app gave it no key, so an unconfirmed pair is told apart here.
        if key == nil, savesInKeychain, answer.outcome == .keychainUnavailable {
            let stored = await status(provider)
            if stored.removalStopped { return .init(outcome: .removalStopped, status: stored) }
            if stored.saveUnconfirmed { return .init(outcome: .failed, status: stored) }
        }
        return answer
    }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply {
        guard let vault else { return reply(await call(.remove, provider, key: "", region: nil)) }
        return await vault.serially { await self.forget(provider, in: vault) }
    }
    private func forget(_ provider: ReaderKeyProvider, in vault: ReaderKeyVault) async -> ReaderKeyReply {
        let answer = await call(.status, provider, key: "", region: nil)
        let stored = await compared(provider, answer)
        // The item goes first: while it cannot be deleted, the engine's record of it stays.
        if vault.keepsKeys {
            guard await vault.forget(wire(provider).rawValue) else {
                if await vault.removalStopped(wire(provider).rawValue) {
                    let stopped = await compared(provider, answer)
                    return .init(outcome: stored.saveUnconfirmed ? .oneKeyRemoved : .removeRefused, status: stopped)
                }
                return .init(outcome: .keychainUnavailable, status: stored)
            }
            found.remove(provider); undecided.remove(provider); unfinished.remove(provider)
        } else {
            // This build cannot delete the item, so it must not drop the record that says where the key is.
            guard answer != nil else { return .init(outcome: .failed, status: stored) }
            if stored.keptBySignedApp { return .init(outcome: .keptBySignedApp, status: stored) }
        }
        return reply(await call(.remove, provider, key: "", region: nil))
    }

    /// Once per engine session: finishes what an earlier launch left open, then compares every item with the record.
    /// A build without a stable signature only asks the engine for its records.
    func settleAtLaunch() async {
        await moveFileKeys()
        guard vault != nil else { return }
        for provider in ReaderKeyProvider.allCases { _ = await status(provider) }
    }

    /// Moves the keys an earlier version left in the engine's file, once per engine session. The file keeps its
    /// key until the item was read back, so every failure, and an end in between, is retried at the next launch.
    func moveFileKeys() async {
        guard let vault, vault.keepsKeys else { return }
        for provider in ReaderKeyProvider.allCases {
            await vault.serially { await self.moveFileKey(provider, to: vault) }
        }
    }
    private func moveFileKey(_ provider: ReaderKeyProvider, to vault: ReaderKeyVault) async {
        guard let (held, delivery) = await takeFileKey(provider) else { return }
        // The move may wait in the vault's queue: it goes on only while the handoff's own delivery is current, and the
        // engine confirms the consent there before each read.
        let client = self.client
        guard let kept = await vault.keep(held, for: wire(provider).rawValue, replacesUnreadable: false,
                                          stopped: { client.isCurrent(delivery) ? nil : .canceled },
                                          confirmConsent: consentQuestion(provider)),
              let result = await call(.moved, provider, key: "", region: nil) else { return }
        // Refused, for example because reading was denied after the handoff: the file still has the key, so the
        // item goes back to what it was. When the engine records a key held here, the item may be its only copy.
        if outcome(result.outcome) != .saved, !result.inKeychain { await vault.undoMove(kept) }
    }
    private func takeFileKey(_ provider: ReaderKeyProvider) async -> (key: String, delivery: EngineDeliveryContext)? {
        guard let params = try? WireReaderKeyParams(provider: wire(provider), region: .none, key: "") else { return nil }
        handoffs = [:]
        defer { handoffs = nil }
        guard let completion = try? await client.readerKey(.handoff, params, timeout: nil),
              let (reply, delivery) = handoffs?[key(completion.requestID)], client.isCurrent(delivery),
              reply.provider == wire(provider), !reply.key.isEmpty else { return nil }
        return (reply.key, delivery)
    }
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool {
        await allow(scope(provider))
    }
    private func scope(_ provider: ReaderKeyProvider) -> String {
        switch provider {
        case .zai: return "zai.account_usage.api_key"
        case .opencodego: return "opencodego.account_usage.api_key"
        case .deepseek: return "deepseek.account_usage.api_key"
        }
    }

    func acceptedEvent(_ event: EngineClientEvent) {
        guard case .response(let id, let response) = event else { return }
        switch response {
        case .readerKey(let reply) where client.isCurrent(reply.delivery): replies[key(id)] = (reply.envelope.data, reply.delivery)
        case .readerKeyHandoff(let reply) where client.isCurrent(reply.delivery): handoffs?[key(id)] = (reply.envelope.data, reply.delivery)
        case .consent(let reply) where consentWaits > 0 && client.isCurrent(reply.delivery): consents[key(id)] = (reply.envelope.data, reply.delivery)
        default: break
        }
    }
    func clearPrivateViews(_ invalidation: EngineInvalidation) { replies.removeAll(); handoffs?.removeAll(); consents.removeAll() }
    func apply(_ snapshot: EngineStoreSnapshot) {}
}
