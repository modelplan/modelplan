// SPDX-License-Identifier: MIT
// Pattern, no code copied: CodexBar KeychainStringStore and its migrator rule (MIT) and OpenUsage
// AccountCredentialVault (MIT).
import Foundation
import LocalAuthentication
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
import Security

/// One read of a pasted key's item. Unreadable is not absent: nothing is deleted or migrated over it.
enum ReaderKeyItem: Sendable, Equatable, CustomStringConvertible {
    case key(String), absent, unreadable(WireCredentialOutcome)
    /// The key never reaches a log or a test report through a printed value.
    var description: String {
        switch self {
        case .key: return "key([redacted])"
        case .absent: return "absent"
        case .unreadable(let outcome): return "unreadable(\(outcome.rawValue))"
        }
    }
}

/// The engine's record of a saved key, as one of its answers gives it. No key text.
struct ReaderKeyRecord: Sendable, Equatable {
    let inKeychain: Bool, region: String
    /// How often the engine recorded a save of this entry: 0 without an entry or a count, nil when it does not say.
    let generation: UInt64?
}
/// What the engine's record was before a replacement. The record now, compared with it, tells whether the engine
/// took the replacement (#4292). No key text.
enum ReaderKeyEarlierRecord: Sendable, Equatable {
    case generation(UInt64)
    /// Written by an app of before #4292. Only another region shows that the engine took the replacement.
    case region(String)
    case unknown

    init(_ record: ReaderKeyRecord) { self = record.generation.map(Self.generation) ?? .unknown }
    /// nil: the two records do not tell. Nothing may be deleted then.
    func replaced(by record: ReaderKeyRecord) -> Bool? {
        // The engine has no record of a key held here, so it has none of the replacement either.
        guard record.inKeychain else { return record.generation == nil ? nil : false }
        switch self {
        case .generation(let before):
            guard let now = record.generation else { return nil }
            if now == before { return false }
            // An older command line rewrites the file without the count, for a save or another provider's.
            return now == 0 ? nil : true
        case .region(let before): return record.region != before ? true : nil
        case .unknown: return nil
        }
    }
}

/// A nonsecret Keychain comment for a replacement or removal. It never contains key text.
enum ReaderKeyMarker: Sendable, Equatable {
    case plain, pending(ReaderKeyEarlierRecord), accepted, removing, retired, unavailable

    /// An app of before #4292 knows "pending:" with a region and would take a count for one. It reads this prefix as
    /// no marker and leaves both keys until the next paste.
    private static let counted = "pending-save:", byRegion = "pending:"
    init(comment: String?) {
        guard let comment else { self = .plain; return }
        if comment == "accepted" {
            self = .accepted
        } else if comment == "removing" {
            self = .removing
        } else if comment == "retired" {
            self = .retired
        } else if comment.hasPrefix(Self.counted) {
            self = .pending(UInt64(comment.dropFirst(Self.counted.count)).map(ReaderKeyEarlierRecord.generation) ?? .unknown)
        } else if comment.hasPrefix(Self.byRegion) {
            self = .pending(.region(String(comment.dropFirst(Self.byRegion.count))))
        } else {
            self = .plain
        }
    }
    var comment: String {
        switch self {
        case .plain, .unavailable: return ""
        case .accepted: return "accepted"
        case .removing: return "removing"
        case .retired: return "retired"
        case .pending(.generation(let value)): return Self.counted + String(value)
        case .pending(.region(let value)): return Self.byRegion + value
        case .pending(.unknown): return Self.counted
        }
    }
}

/// The Keychain seam. No call may show a Keychain prompt. Tests use an in-memory store.
protocol ReaderKeyItems: Sendable {
    func read(_ provider: String) -> ReaderKeyItem
    func write(_ key: String, for provider: String) -> OSStatus
    func delete(_ provider: String) -> OSStatus
    func marker(_ account: String) -> ReaderKeyMarker
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus
    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus
    /// Whether an item is there, without asking for its key.
    func exists(_ provider: String) -> Bool
}

/// P2-54: ModelPlan's own pasted keys in the login Keychain, one item per provider. The app alone holds
/// them; the engine asks for one per read over `credentials/request` (ADR 0003) and keeps no copy.
@MainActor public final class ReaderKeyVault {
    /// Whether this build uses the items at all: only under a signing identity that stays the same across
    /// updates. The item's access list names that identity, so an ad-hoc build would lose the key with every new
    /// build. Such a build keeps the engine's 0600 file and never touches an item a signed build left (`run`).
    nonisolated let keepsKeys: Bool
    private nonisolated let items: any ReaderKeyItems
    /// Item operations run here. The engine can ask for a key while the backend awaits its reply.
    private nonisolated let queue = DispatchQueue(label: "ai.modelplan.reader-keys")
    private var last: Task<Void, Never>?

    init(items: any ReaderKeyItems, keepsKeys: Bool) { self.items = items; self.keepsKeys = keepsKeys }
    public static func installed() -> ReaderKeyVault { .init(items: SystemReaderKeyItems(), keepsKeys: ReaderKeySigning.isStable) }

    /// The one way to an item, so the signature decides here for reading, writing and removal alike.
    private nonisolated func run<T: Sendable>(_ work: @escaping @Sendable (any ReaderKeyItems) -> T) async -> T {
        await withCheckedContinuation { continuation in
            queue.async { [items, keepsKeys] in continuation.resume(returning: work(keepsKeys ? items : NoReaderKeyItems())) }
        }
    }
    /// One save, removal or migration at a time, including its engine calls: a removal cannot be followed by
    /// a late write of the key it removed.
    func serially<T: Sendable>(_ work: @escaping @MainActor () async -> T) async -> T {
        let previous = last
        let task: Task<T, Never> = Task { @MainActor in
            if let previous { await previous.value }
            return await work()
        }
        last = Task { _ = await task.value }
        return await task.value
    }

    nonisolated func read(_ provider: String) async -> ReaderKeyItem { await run { Self.current(provider, in: $0)?.item ?? Self.withheld(provider, in: $0) } }

    /// Whether the provider has an item under either name. No key is read.
    nonisolated func holdsItem(_ provider: String) async -> Bool { await run { $0.exists(provider) || $0.exists(Self.spare(provider)) } }
    /// A survivor is still withheld even if a fresh paste retired it and then failed.
    private nonisolated static func removalStopped(_ provider: String, in items: any ReaderKeyItems) -> Bool {
        let first = items.marker(provider), second = items.marker(spare(provider))
        if first == .removing || second == .removing { return true }
        return (first == .retired && second == .plain) || (second == .retired && first == .plain)
    }
    nonisolated func removalStopped(_ provider: String) async -> Bool {
        await run { Self.removalStopped(provider, in: $0) }
    }

    /// The second item name of a provider. A replacement is written under the free name, so the old item
    /// stays until the new one was read back.
    private nonisolated static func spare(_ provider: String) -> String { provider + ".replacement" }
    private nonisolated static func other(_ account: String, of provider: String) -> String { account == provider ? spare(provider) : provider }
    /// With both names occupied, a pending paste blocks engine reads until its answer or
    /// recovery. An accepted marker wins even if deletion failed. For legacy pairs the
    /// provider's own name wins, even if unreadable. Readability never selects a region.
    private nonisolated static func current(_ provider: String, in items: any ReaderKeyItems) -> (account: String, item: ReaderKeyItem)? {
        let first = items.marker(provider), second = items.marker(spare(provider))
        if first == .removing || second == .removing { return nil }
        if case .pending = first { return nil }
        if case .pending = second { return nil }
        if first == .unavailable || second == .unavailable { return nil }
        if first == .accepted && second == .accepted { return nil }
        if first == .accepted { return (provider, items.read(provider)) }
        if second == .accepted { return (spare(provider), items.read(spare(provider))) }
        if first == .retired || second == .retired { return nil }
        let item = items.read(provider)
        if item != .absent { return (provider, item) }
        let replacement = items.read(spare(provider))
        return replacement == .absent ? (provider, item) : (spare(provider), replacement)
    }

    /// The markers distinguish an unfinished removal from a pending paste or a refused lookup.
    private nonisolated static func withheld(_ provider: String, in items: any ReaderKeyItems) -> ReaderKeyItem {
        if removalStopped(provider, in: items) { return .unreadable(.removalUnfinished) }
        for account in [provider, spare(provider)] {
            if case .pending = items.marker(account) { return .unreadable(.saveUnconfirmed) }
        }
        return .unreadable(.interactionRequired)
    }

    /// A pending item was written under the free name. The engine's record decides which of the two counts: the
    /// pending one when a save was recorded since, else the other, including when that is the spare. While the
    /// record does not tell, or the Keychain refuses to end the pair, both stay and block reads. Returns whether that is so.
    nonisolated func recover(_ provider: String, record: ReaderKeyRecord) async -> Bool {
        await run { items in
            // A pending paste left by Remove must never be accepted or restored by a later status.
            let first = items.marker(provider), second = items.marker(Self.spare(provider))
            if first == .removing || second == .removing || first == .unavailable || second == .unavailable {
                return Self.hasPendingPair(provider, in: items)
            }
            var undecided = false
            for account in [provider, Self.spare(provider)] {
                guard case .pending(let earlier) = items.marker(account) else { continue }
                let old = Self.other(account, of: provider)
                let taken: Bool? = items.exists(old) ? earlier.replaced(by: record) : true
                switch taken {
                case .some(true): if !Self.accept(account, replacing: old, in: items), items.exists(old) { undecided = true }
                case .some(false): if !Self.gone(items.delete(account)) { undecided = true }
                case .none: undecided = true
                }
            }
            return undecided
        }
    }
    private nonisolated static func hasPendingPair(_ provider: String, in items: any ReaderKeyItems) -> Bool {
        [provider, spare(provider)].contains { account in
            guard case .pending = items.marker(account) else { return false }
            return items.exists(other(account, of: provider))
        }
    }
    /// Whether a pending item stands beside another one. Decides nothing and reads no key.
    nonisolated func holdsUnconfirmedPair(_ provider: String) async -> Bool {
        await run { Self.hasPendingPair(provider, in: $0) }
    }

    /// What `keep` did: the item's earlier value, and the name the key was written under (nil: it was there already).
    struct Kept: Sendable { let before: ReaderKeyItem, written: String? }

    /// Writes the item, reads it back and compares. nil: the key is not kept and the item is as it was.
    /// `replacesUnreadable` is for a newly pasted key only. `stopped` is asked in the queue around each read and
    /// before each write; a paste is the user's own act and needs none. That act covers the new key alone: an item that
    /// was there before is read only while `mayReadEarlier`, asked there too. Otherwise it counts as unreadable.
    /// Neither sees a scope the command line withdrew before its notification arrived, so `confirmConsent` asks the
    /// engine itself, in the queue right before a read: for a paste (no `stopped`) before an earlier item, else before any.
    nonisolated func keep(_ key: String, for provider: String, replacesUnreadable: Bool,
                          over earlier: ReaderKeyEarlierRecord = .unknown,
                          mayReadEarlier: @escaping @Sendable () -> Bool = { true },
                          stopped: (@Sendable () -> WireCredentialOutcome?)? = nil,
                          confirmConsent: (@Sendable () async -> Bool)? = nil) async -> Kept? {
        await run { stored -> Kept? in
            let items: OwnReaderKeyItems
            if let stopped {
                var authorized = AuthorizedReaderKeyItems(items: stored, stopped: stopped)
                if let confirmConsent {
                    let check = ReaderKeyConsentCheck(confirm: confirmConsent, limit: Self.consentLimit, stopped: stopped)
                    authorized.authorize = { check.refusal() }
                }
                items = OwnReaderKeyItems(items: authorized, mayReadEarlier: mayReadEarlier)
            } else if let confirmConsent {
                let check = ReaderKeyConsentCheck(confirm: confirmConsent, limit: Self.consentLimit, stopped: { mayReadEarlier() ? nil : .canceled })
                items = OwnReaderKeyItems(items: stored, mayReadEarlier: mayReadEarlier, confirmEarlier: { check.refusal() == nil })
            } else {
                items = OwnReaderKeyItems(items: stored, mayReadEarlier: mayReadEarlier)
            }
            // A fresh paste may replace the last item of a failed removal. Never read it or
            // treat matching text as a save. A refused paste must leave it blocked.
            if replacesUnreadable {
                for old in [provider, Self.spare(provider)] {
                    let marker = items.marker(old)
                    guard marker == .removing || marker == .retired else { continue }
                    let free = Self.other(old, of: provider)
                    guard items.marker(free) == .plain, !items.exists(free) else { continue }
                    guard Self.replace(old, with: key, for: provider, in: items, over: earlier) else { return nil }
                    return Kept(before: .unreadable(.interactionRequired), written: free)
                }
            }
            guard let (account, before) = Self.current(provider, in: items) else { return nil }
            if before == .key(key) { return Kept(before: before, written: nil) }
            switch before {
            case .key, .unreadable:
                if !replacesUnreadable, case .unreadable = before { return nil }
                let free = Self.other(account, of: provider)
                guard Self.replace(account, with: key, for: provider, in: items,
                                   over: replacesUnreadable ? earlier : nil) else { return nil }
                return Kept(before: before, written: free)
            case .absent:
                if items.write(key, for: account) == errSecSuccess, items.read(account) == .key(key) {
                    return Kept(before: before, written: account)
                }
                _ = items.delete(account)
                return nil
            }
        }
    }
    /// How long a save or a move holds the queue for the engine's answer about the consent. No answer means no read.
    private nonisolated static let consentLimit = Duration.seconds(5)
    /// A paste stages the new item until the engine replies. A file move can finish
    /// immediately because the file still holds its key until the engine drops it.
    private nonisolated static func replace(_ old: String, with key: String, for provider: String, in items: any ReaderKeyItems,
                                            over earlier: ReaderKeyEarlierRecord?) -> Bool {
        let free = other(old, of: provider)
        if let earlier {
            if items.exists(free), !gone(items.delete(free)) { return false }
            // With only one name occupied its marker is redundant. Clear it before a
            // second replacement so two accepted markers can never compete.
            switch items.marker(old) {
            case .accepted:
                guard items.mark(old, as: .plain) == errSecSuccess else { return false }
            case .removing:
                // A new pending item can be settled beside a retired one. Only an accepted
                // replacement can be read if the retired item survives cleanup.
                guard items.mark(old, as: .retired) == errSecSuccess else { return false }
            case .plain, .retired: break
            case .pending, .unavailable: return false
            }
            guard items.stage(key, for: free, over: earlier) == errSecSuccess else { return false }
        } else {
            if items.read(free) != .absent {
                guard case .key = items.read(old), gone(items.delete(free)) else { return false }
            }
            guard items.write(key, for: free) == errSecSuccess else { return false }
        }
        if items.read(free) == .key(key), earlier != nil || gone(items.delete(old)) { return true }
        _ = items.delete(free)
        return false
    }

    /// Persist the choice before cleanup. If deletion fails, the marker still selects
    /// the new item. If marking fails, the pending pair blocks reads until recovery.
    private nonisolated static func accept(_ written: String, replacing old: String, in items: any ReaderKeyItems) -> Bool {
        guard items.mark(written, as: .accepted) == errSecSuccess else { return false }
        _ = items.delete(old)
        return true
    }

    nonisolated func accept(_ kept: Kept, for provider: String) async -> Bool {
        guard let written = kept.written, kept.before != .absent else { return true }
        return await run { Self.accept(written, replacing: Self.other(written, of: provider), in: $0) }
    }

    /// The earlier key stays in place. A refusal takes back only this paste's write.
    @discardableResult nonisolated func restore(_ kept: Kept) async -> Bool {
        guard let written = kept.written else { return true }
        return await run { Self.gone($0.delete(written)) }
    }
    /// Undoes a move the engine refused. Consent may be gone, so nothing is read; the key itself is still in the file.
    nonisolated func undoMove(_ kept: Kept) async {
        guard let written = kept.written else { return }
        await run { items in
            if case .key(let old) = kept.before { _ = items.write(old, for: written) } else { _ = items.delete(written) }
        }
    }
    /// Mark the last item before deleting either name. Its comment blocks both reads and
    /// recovery even if the app ends between deletions. On retry keep that item last.
    private nonisolated static func removeItems(_ provider: String, in items: any ReaderKeyItems) -> Bool {
        let spare = Self.spare(provider)
        let first = items.marker(provider), second = items.marker(spare)
        guard first != .unavailable, second != .unavailable else { return false }
        let firstToDelete: String
        switch (first, second) {
        case (.removing, _): firstToDelete = spare
        case (_, .removing): firstToDelete = provider
        case (.pending, _), (_, .accepted): firstToDelete = provider
        case (_, .pending), (.accepted, _): firstToDelete = spare
        default: firstToDelete = provider
        }
        let last = other(firstToDelete, of: provider)
        let previous = last == provider ? first : second
        var marked = last
        if previous != .removing {
            let status = items.mark(last, as: .removing)
            if status == errSecItemNotFound {
                marked = firstToDelete
                guard gone(items.mark(firstToDelete, as: .removing)) else { return false }
            } else if status != errSecSuccess {
                return false
            }
        }
        let deleted = items.delete(firstToDelete)
        if gone(deleted), gone(items.delete(last)) { return true }
        // A refusal before any deletion leaves the original choice intact. A retry
        // must preserve a mark already in place, including after a restart.
        if deleted != errSecSuccess {
            let original = marked == provider ? first : second
            if original != .removing { _ = items.mark(marked, as: original) }
        }
        return false
    }

    nonisolated func forget(_ provider: String) async -> Bool {
        await run { Self.removeItems(provider, in: $0) }
    }

    /// A reset can follow an interrupted replacement or a reset of the engine's files.
    /// Stop at the first refusal so later keys remain available for a retry.
    public func resetKeys() async -> Bool {
        await serially {
            await self.run { items in
                for provider in ReaderKeyProvider.allCases {
                    guard Self.removeItems(provider.rawValue, in: items) else { return false }
                }
                return true
            }
        }
    }

    private nonisolated static func gone(_ status: OSStatus) -> Bool { status == errSecSuccess || status == errSecItemNotFound }

    /// The engine's side of the vault. `isCurrent` is the engine client's own delivery fence: it turns false when
    /// consent changes. There is no way to answer the engine without it.
    public nonisolated func agent(isCurrent: @escaping @Sendable (EngineDeliveryContext) -> Bool) -> any CredentialAgent {
        ReaderKeyAgent(vault: self, isCurrent: isCurrent)
    }
    /// The engine's background read. It names a provider and that provider's own scope, nothing else. The read may
    /// wait in the queue, so whether it is still wanted is asked there, right before and after each item access. Right
    /// before it, the engine confirms the consent too, as for another tool's login (`NativeCredentialAgent`): a scope
    /// withdrawn by the command line is refused although no notification has ended the delivery yet.
    fileprivate nonisolated func answer(_ operation: EngineCredentialOperation,
                                        isCurrent: @escaping @Sendable (EngineDeliveryContext) -> Bool) async -> WireCredentialResult {
        let request = operation.request
        var outcome = WireCredentialOutcome.error
        if ProcessEngineClient.isOwnKey(request), !request.interactive {
            let cancellation = ReaderKeyCancellation()
            let stopped: @Sendable () -> WireCredentialOutcome? = {
                if cancellation.isCanceled || !isCurrent(operation.delivery) { return .canceled }
                return ContinuousClock.now >= operation.deadline ? .timeout : nil
            }
            let item = await withTaskCancellationHandler {
                await run { stored -> ReaderKeyItem in
                    let check = ReaderKeyConsentCheck(confirm: operation.confirmConsent, limit: nil, stopped: stopped)
                    let items = AuthorizedReaderKeyItems(items: stored, stopped: stopped, authorize: { check.refusal() })
                    return Self.current(request.provider, in: items)?.item ?? Self.withheld(request.provider, in: stored)
                }
            } onCancel: { cancellation.cancel() }
            switch item {
            case .key(let key):
                if let result = try? WireCredentialResult(operationId: request.operationId, outcome: .ok, accessToken: key) { return result }
            case .absent: outcome = .notFound
            case .unreadable(let reason): outcome = reason
            }
        }
        return try! WireCredentialResult(operationId: request.operationId, outcome: outcome) // no token: nothing to reject
    }
}

private struct ReaderKeyAgent: CredentialAgent {
    let vault: ReaderKeyVault
    let isCurrent: @Sendable (EngineDeliveryContext) -> Bool
    func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult {
        await vault.answer(operation, isCurrent: isCurrent)
    }
}
private final class ReaderKeyCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var canceled = false
    var isCanceled: Bool { lock.withLock { canceled } }
    func cancel() { lock.withLock { canceled = true } }
}
/// One answer of the engine about the consent, waited for on the vault's queue.
private final class ReaderKeyConsentProbe: @unchecked Sendable {
    private let ready = DispatchSemaphore(value: 0), lock = NSLock()
    private var allowed = false
    func finish(_ value: Bool) { lock.withLock { allowed = value }; ready.signal() }
    /// nil: no answer yet.
    func wait(milliseconds: Int) -> Bool? {
        guard ready.wait(timeout: .now() + .milliseconds(milliseconds)) == .success else { return nil }
        return lock.withLock { allowed }
    }
}
/// The engine's live consent for one piece of work in the vault's queue, asked right before a read. A refusal or a
/// missing answer holds for the rest of that work. Used on the queue alone, so `refused` needs no lock.
private final class ReaderKeyConsentCheck: @unchecked Sendable {
    private let confirm: @Sendable () async -> Bool
    /// The longest wait for one answer. nil: `stopped` alone ends it, because it has a deadline of its own.
    private let limit: Duration?
    private let stopped: @Sendable () -> WireCredentialOutcome?
    private var refused: WireCredentialOutcome?
    init(confirm: @escaping @Sendable () async -> Bool, limit: Duration?, stopped: @escaping @Sendable () -> WireCredentialOutcome?) {
        self.confirm = confirm; self.limit = limit; self.stopped = stopped
    }
    /// nil: the engine allows the read now.
    func refusal() -> WireCredentialOutcome? {
        if refused == nil { refused = ask() }
        return refused
    }
    private func ask() -> WireCredentialOutcome? {
        if let outcome = stopped() { return outcome }
        let probe = ReaderKeyConsentProbe(), confirm = self.confirm
        let task = Task.detached { probe.finish(await confirm()) }
        defer { task.cancel() }
        let end = limit.map { ContinuousClock.now.advanced(by: $0) }
        // The queue's own thread waits here, never the main actor; `stopped` and the limit end the wait.
        while true {
            let allowed = probe.wait(milliseconds: 20)
            if let outcome = stopped() { return outcome }
            if let allowed { return allowed ? nil : .denied }
            if let end, ContinuousClock.now >= end { return .timeout }
        }
    }
}
/// Items for work that needs live consent: once it was stopped, nothing is read or written and nothing read is
/// passed on. A delete stays possible, so that a new item can still be taken back. `authorize` is asked instead of
/// `stopped` right before a read, by work that can ask the engine itself.
private struct AuthorizedReaderKeyItems: ReaderKeyItems {
    let items: any ReaderKeyItems
    let stopped: @Sendable () -> WireCredentialOutcome?
    var authorize: (@Sendable () -> WireCredentialOutcome?)?
    func read(_ provider: String) -> ReaderKeyItem {
        if let outcome = (authorize ?? stopped)() { return .unreadable(outcome) }
        let item = items.read(provider)
        if let outcome = stopped() { return .unreadable(outcome) }
        return item
    }
    func write(_ key: String, for provider: String) -> OSStatus { stopped() == nil ? items.write(key, for: provider) : errSecUserCanceled }
    func marker(_ account: String) -> ReaderKeyMarker { items.marker(account) }
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus {
        stopped() == nil ? items.stage(key, for: account, over: earlier) : errSecUserCanceled
    }
    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus { items.mark(account, as: marker) }
    func delete(_ provider: String) -> OSStatus { items.delete(provider) }
    func exists(_ provider: String) -> Bool { stopped() == nil && items.exists(provider) }
}
/// Items for one save. What the save wrote itself can always be read back; any other item only while
/// `mayReadEarlier`, asked right before and after the read, and `confirmEarlier`, the engine's own answer right before
/// it. Without them the item's presence is all that is looked at.
/// One save uses it in the vault's queue, so `own` needs no lock.
private final class OwnReaderKeyItems: ReaderKeyItems, @unchecked Sendable {
    private let items: any ReaderKeyItems
    private let mayReadEarlier: @Sendable () -> Bool, confirmEarlier: @Sendable () -> Bool
    private var own: Set<String> = []
    init(items: any ReaderKeyItems, mayReadEarlier: @escaping @Sendable () -> Bool, confirmEarlier: @escaping @Sendable () -> Bool = { true }) {
        self.items = items; self.mayReadEarlier = mayReadEarlier; self.confirmEarlier = confirmEarlier
    }
    func read(_ provider: String) -> ReaderKeyItem {
        if own.contains(provider) { return items.read(provider) }
        guard mayReadEarlier(), confirmEarlier(), mayReadEarlier() else { return items.exists(provider) ? .unreadable(.denied) : .absent }
        let item = items.read(provider)
        if case .key = item, !mayReadEarlier() { return .unreadable(.denied) }
        return item
    }
    func write(_ key: String, for provider: String) -> OSStatus { own.insert(provider); return items.write(key, for: provider) }
    func marker(_ account: String) -> ReaderKeyMarker { items.marker(account) }
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus {
        own.insert(account)
        return items.stage(key, for: account, over: earlier)
    }
    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus { items.mark(account, as: marker) }
    func delete(_ provider: String) -> OSStatus { items.delete(provider) }
    func exists(_ provider: String) -> Bool { items.exists(provider) }
}
/// What a build without a stable signature gets in place of the items: every access is refused before the Keychain.
private struct NoReaderKeyItems: ReaderKeyItems {
    func read(_ provider: String) -> ReaderKeyItem { .unreadable(.interactionRequired) }
    func write(_ key: String, for provider: String) -> OSStatus { errSecInteractionNotAllowed }
    func marker(_ account: String) -> ReaderKeyMarker { .plain }
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus { errSecInteractionNotAllowed }
    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus { errSecInteractionNotAllowed }
    func delete(_ provider: String) -> OSStatus { errSecInteractionNotAllowed }
    func exists(_ provider: String) -> Bool { false }
}

/// The real items: generic passwords, this device only, no access group.
struct SystemReaderKeyItems: ReaderKeyItems {
    static let service = "ai.modelplan.reader-keys"
    private func item(_ provider: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: provider]
    }
    /// The context alone does not stop the login Keychain's own Allow/Deny prompt; the older fail policy does.
    private func quiet(_ provider: String) -> [String: Any] {
        let context = LAContext()
        context.interactionNotAllowed = true
        return item(provider).merging([kSecUseAuthenticationContext as String: context,
                                       kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]) { $1 }
    }
    /// Adding to or deleting from a locked login Keychain asks for its password, and an add takes no fail policy.
    private var isUnlocked: Bool {
        var status: SecKeychainStatus = 0
        return SecKeychainGetStatus(nil, &status) == errSecSuccess && status & 1 != 0 // kSecUnlockStateStatus
    }

    func read(_ provider: String) -> ReaderKeyItem {
        var value: CFTypeRef?
        let query = quiet(provider).merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        guard status == errSecSuccess else { return status == errSecItemNotFound ? .absent : .unreadable(Self.outcome(status)) }
        guard let data = value as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty else { return .unreadable(.error) }
        return .key(key)
    }
    func write(_ key: String, for provider: String) -> OSStatus {
        guard isUnlocked else { return errSecInteractionNotAllowed }
        let data = Data(key.utf8)
        let status = SecItemUpdate(quiet(provider) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        guard status == errSecItemNotFound else { return status }
        let new = item(provider).merging([kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        return SecItemAdd(new as CFDictionary, nil)
    }
    /// Attributes alone never request the password. A failed lookup cannot authorize
    /// a fallback to the other name.
    func marker(_ account: String) -> ReaderKeyMarker {
        var value: CFTypeRef?
        let query = quiet(account).merging([kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return .plain }
        guard status == errSecSuccess, let attributes = value as? [String: Any] else { return .unavailable }
        return ReaderKeyMarker(comment: attributes[kSecAttrComment as String] as? String)
    }

    /// Add the marker and key together. Even a crash immediately after the add leaves
    /// a distinguishable pair. An occupied name must never be updated here.
    func stage(_ key: String, for account: String, over earlier: ReaderKeyEarlierRecord) -> OSStatus {
        guard isUnlocked else { return errSecInteractionNotAllowed }
        let new = item(account).merging([kSecValueData as String: Data(key.utf8),
            kSecAttrComment as String: ReaderKeyMarker.pending(earlier).comment,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        return SecItemAdd(new as CFDictionary, nil)
    }

    func mark(_ account: String, as marker: ReaderKeyMarker) -> OSStatus {
        guard isUnlocked else { return errSecInteractionNotAllowed }
        let attributes = [kSecAttrComment as String: marker.comment]
        return SecItemUpdate(quiet(account) as CFDictionary, attributes as CFDictionary)
    }

    func delete(_ provider: String) -> OSStatus {
        guard isUnlocked else { return errSecInteractionNotAllowed }
        return SecItemDelete(quiet(provider) as CFDictionary)
    }
    /// Asks for no data, so no access list is consulted. A refusal still says that there is an item.
    func exists(_ provider: String) -> Bool {
        let query = quiet(provider).merging([kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
        // Only a definite miss makes a name free. An uncertain result must never authorize an overwrite.
        return SecItemCopyMatching(query as CFDictionary, nil) != errSecItemNotFound
    }
    static func outcome(_ status: OSStatus) -> WireCredentialOutcome {
        switch status {
        case errSecUserCanceled: return .canceled
        case errSecAuthFailed, errSecNoAccessForItem: return .denied
        case errSecInteractionNotAllowed, errSecInteractionRequired: return .interactionRequired
        default: return .error
        }
    }
}

/// Whether the running code has a signing identity that stays the same across updates.
enum ReaderKeySigning {
    static let isStable: Bool = {
        var running: SecCode?
        guard SecCodeCopySelf([], &running) == errSecSuccess, let code = running,
              SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return false }
        var stored: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &stored) == errSecSuccess, let onDisk = stored else { return false }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(onDisk, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let facts = information as? [String: Any] else { return false }
        return isStable(facts)
    }()
    /// A team identifier and no ad-hoc signature; a missing fact counts against it.
    static func isStable(_ facts: [String: Any]) -> Bool {
        guard let flags = facts[kSecCodeInfoFlags as String] as? NSNumber,
              !SecCodeSignatureFlags(rawValue: flags.uint32Value).contains(.adhoc),
              let team = facts[kSecCodeInfoTeamIdentifier as String] as? String else { return false }
        return !team.isEmpty
    }
}
