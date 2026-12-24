// SPDX-License-Identifier: MIT
import Foundation

/// The actor is the sole writer. Synchronous readers never access actor state.
/// The lock protects the complete value; no user code runs while it is held.
final class DeliveryAuthority: @unchecked Sendable {
    private let lock = NSLock()
    private var accepted: EngineDeliveryContext?
    private var hidden: Set<String> = []

    func replace(with context: EngineDeliveryContext?) {
        lock.lock()
        defer { lock.unlock() }
        accepted = context
    }

    /// The members of the do-not-read list (#2672), by the ids the app hides them by.
    func hide(_ members: [String]) {
        lock.lock()
        defer { lock.unlock() }
        hidden = Set(members)
    }

    func isHidden(_ member: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return hidden.contains(member)
    }

    func isCurrent(_ context: EngineDeliveryContext) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return accepted == context
    }
}
