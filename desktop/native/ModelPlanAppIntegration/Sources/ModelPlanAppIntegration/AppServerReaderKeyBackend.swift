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
    private var replies: [String: (WireReaderKeyResult, EngineDeliveryContext)] = [:]
    /// Filled only while `takeFileKey` waits for its own answer.
    private var handoffs: [String: (WireReaderKeyHandoff, EngineDeliveryContext)]?

    /// `allow` grants one consent scope through the existing grant path.
    /// `vault`: nil when this engine session did not agree to keep pasted keys in the Keychain.
    init(client: any EngineClient, store: EngineStore, vault: ReaderKeyVault? = nil, allow: @escaping @MainActor (String) async -> Bool) {
        self.client = client; self.vault = vault; self.allow = allow
        _ = store.attach(self)
    }
    private func key(_ id: WireRequestID) -> String { String(describing: id) }
    private func wire(_ provider: ReaderKeyProvider) -> WireReaderKeyProvider { provider == .zai ? .zai : .opencodego }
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
            return reply
        } catch { return nil }
    }
    private func reply(_ result: WireReaderKeyResult?, fallback: ReaderKeyOutcome = .failed) -> ReaderKeyReply {
        guard let result else { return .init(outcome: fallback, status: .init(present: false, region: nil)) }
        return .init(outcome: outcome(result.outcome), status: .init(present: result.present, region: region(result.region), otherKeyFound: result.otherKeyFound, inKeychain: result.inKeychain))
    }

    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus {
        reply(await call(.status, provider, key: "", region: nil)).status
    }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        guard let vault, vault.keepsKeys else { return reply(await call(.set, provider, key: key, region: region)) }
        return await vault.serially { await self.keep(key, provider, region: region, in: vault) }
    }
    private func keep(_ key: String, _ provider: ReaderKeyProvider, region: ReaderKeyRegion?, in vault: ReaderKeyVault) async -> ReaderKeyReply {
        // The engine's own rule for a key (manualkey.go): it never sees this one, so it is checked here.
        guard !key.isEmpty, key.utf8.count <= 4096, key.utf8.allSatisfy({ (0x21...0x7e).contains($0) }) else {
            return .init(outcome: .notAccepted, status: await status(provider))
        }
        guard let kept = await vault.keep(key, for: wire(provider).rawValue, replacesUnreadable: true) else {
            return .init(outcome: .keychainUnavailable, status: await status(provider))
        }
        // No answer is not a refusal: the engine may have recorded the key, so the checked item stays.
        guard let result = await call(.kept, provider, key: "", region: region) else {
            return .init(outcome: .failed, status: await status(provider))
        }
        if outcome(result.outcome) != .saved { await vault.restore(kept.before, for: wire(provider).rawValue) }
        return reply(result)
    }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply {
        // A saved key is never read here: the engine checks the live consent first, then takes the key from its
        // file or asks for the Keychain item with `credentials/request`.
        reply(await call(.test, provider, key: key ?? "", region: region))
    }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply {
        guard let vault else { return reply(await call(.remove, provider, key: "", region: nil)) }
        return await vault.serially { await self.forget(provider, in: vault) }
    }
    private func forget(_ provider: ReaderKeyProvider, in vault: ReaderKeyVault) async -> ReaderKeyReply {
        let stored = await status(provider)
        // The item goes first: while it cannot be deleted, the engine's record of it stays.
        if vault.keepsKeys || stored.inKeychain {
            guard await vault.forget(wire(provider).rawValue) else { return .init(outcome: .keychainUnavailable, status: stored) }
        }
        return reply(await call(.remove, provider, key: "", region: nil))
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
        // The move may wait in the vault's queue: it goes on only while the handoff's own delivery is current.
        let client = self.client
        guard let kept = await vault.keep(held, for: wire(provider).rawValue, replacesUnreadable: false,
                                          stopped: { client.isCurrent(delivery) ? nil : .canceled }),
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
        await allow(provider == .zai ? "zai.account_usage.api_key" : "opencodego.account_usage.api_key")
    }

    func acceptedEvent(_ event: EngineClientEvent) {
        guard case .response(let id, let response) = event else { return }
        switch response {
        case .readerKey(let reply) where client.isCurrent(reply.delivery): replies[key(id)] = (reply.envelope.data, reply.delivery)
        case .readerKeyHandoff(let reply) where client.isCurrent(reply.delivery): handoffs?[key(id)] = (reply.envelope.data, reply.delivery)
        default: break
        }
    }
    func clearPrivateViews(_ invalidation: EngineInvalidation) { replies.removeAll(); handoffs?.removeAll() }
    func apply(_ snapshot: EngineStoreSnapshot) {}
}
