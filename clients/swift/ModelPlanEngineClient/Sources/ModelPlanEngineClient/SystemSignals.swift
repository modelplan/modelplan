// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// What the app saw happen to this Mac. The engine alone decides what it means for reads (D791).
public enum EngineSystemSignal: Sendable { case wake, networkLost, networkReturned, unlock }

extension ProcessEngineClient {
    /// Kept while no engine runs: the engine stops for a sleep, so the next `initialize` carries it. An older report
    /// than the last of its kind is dropped (callers report from unordered tasks).
    public func system(_ signal: EngineSystemSignal, at instant: ContinuousClock.Instant) async {
        switch signal {
        case .wake:
            guard wokeAt.map({ instant > $0 }) ?? true else { return }
            wokeAt = instant
        case .networkLost, .networkReturned:
            guard networkChangedAt.map({ instant > $0 }) ?? true else { return }
            networkChangedAt = instant; networkLost = signal == .networkLost
        case .unlock:
            guard unlockedAt.map({ instant > $0 }) ?? true else { return }
            unlockedAt = instant
        }
        sendSystemSignals()
    }
    /// For `initialize`: ages are taken at each launch, so an engine the supervisor restarts long after a wake gets no
    /// quiet time.
    func launchSignals() throws -> [WireSystemSignal]? {
        announcedWake = wokeAt; announcedLoss = networkLost
        // The unlock is never in `initialize`: an engine that does not know the kind refuses the whole handshake.
        // `sendSystemSignals` reports it to each new engine once the handshake says that the engine takes it.
        announcedUnlock = nil
        var signals: [WireSystemSignal] = []
        if let wokeAt { signals.append(try WireSystemSignal(kind: .wake, agoMs: Self.age(wokeAt))) }
        if networkLost, let networkChangedAt { signals.append(try WireSystemSignal(kind: .networkLost, agoMs: Self.age(networkChangedAt))) }
        return signals.isEmpty ? nil : signals
    }
    /// Sends what changed since the running engine was last told; also called once its handshake is accepted.
    func sendSystemSignals() {
        guard handshaken, child != nil, capabilities.contains("systemSignalsV1") else { return }
        if let wokeAt, announcedWake != wokeAt { announcedWake = wokeAt; send(.wake, since: wokeAt) }
        if let networkChangedAt, announcedLoss != networkLost {
            announcedLoss = networkLost; send(networkLost ? .networkLost : .networkReturned, since: networkChangedAt)
        }
        // After the wake, so the engine's quiet time is in place before a retry may go early.
        if let unlockedAt, announcedUnlock != unlockedAt, capabilities.contains(Self.credentialRecovery) {
            announcedUnlock = unlockedAt; send(.unlock, since: unlockedAt)
        }
    }
    private func send(_ kind: WireSystemSignalKind, since instant: ContinuousClock.Instant) {
        guard writes.count < 64, let params = try? WireSystemSignal(kind: kind, agoMs: Self.age(instant)),
              let data = try? encodedRequest("system/signal", id: nextID(), params: wireJSON(params)) else { return }
        // No pending entry: the reply carries nothing and nothing waits for it.
        writes.append(ClientWrite(data: data, key: nil, credentialOperation: nil))
        pumpWriter()
    }
    /// ContinuousClock keeps counting while the Mac sleeps.
    static func age(_ instant: ContinuousClock.Instant, now: ContinuousClock.Instant = .now) -> Int64 {
        let age = instant.duration(to: now).components
        return max(0, age.seconds * 1000 + age.attoseconds / 1_000_000_000_000_000)
    }
}
