// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// The engine's finished rows for the native Glance and widget (`surfaces/query`), kept only while they may be shown.
///
/// It asks while a face wants rows (`setWidget`, `setGlance`), never because of a Dock setting, and only with live
/// consent: the consent facts of the current delivery are accepted and the client still vouches for that delivery. That
/// is checked again at dispatch. An empty grant is live consent too: the engine then answers with its consent state and
/// starts no reader. Rows go at once with a privacy clear, a consent change, an engine loss or `setSuspended(true)`.
@MainActor final class TEEngineSurfaces: EngineStoreEventSink {
    struct Display {
        let surfaces: WireSurfaces
        let unread: Bool
    }
    /// What the rows depend on in the store. A new value asks again; a new delivery also drops the rows.
    private struct Basis: Equatable { let delivery: EngineDeliveryContext; let rows: UInt64? }
    private struct Arrival { let requestID: WireRequestID; let reply: EngineReply<WireSurfaces> }
    private struct Accepted { let surfaces: WireSurfaces; let delivery: EngineDeliveryContext }

    /// `display` may read differently now.
    var onChange: (() -> Void)?

    private let store: EngineStore
    private let client: any EngineClient
    private let seen: @MainActor () -> [String]?
    private let now: @MainActor () -> Date
    private let sleep: @Sendable (Duration) async throws -> Void
    private var attachment: UUID?
    private var preferences: SettingsPreferences?
    private var widgetWanted = false
    private var glanceWanted = false
    private var slots = TEEngineSurfaces.minimumSlots
    private var suspended = false
    private var closed = false

    private var basis: Basis?
    private var connection: EngineConnectionState
    private var unread = false
    /// Names the one request whose reply still counts.
    private var generation: UInt64 = 0
    private var requestTask: Task<Void, Never>?
    private var wakeTask: Task<Void, Never>?
    private var arrivals: [Arrival] = []
    private var accepted: Accepted?
    private var failed = false

    init(store: EngineStore, client: any EngineClient, seen: @escaping @MainActor () -> [String]?,
         now: @escaping @MainActor () -> Date = { Date() },
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.store = store
        self.client = client
        self.seen = seen
        self.now = now
        self.sleep = sleep
        connection = store.snapshot.connection
        attachment = store.attach(self)
    }

    deinit { requestTask?.cancel(); wakeTask?.cancel() }

    // MARK: What a face reads

    var display: Display {
        if !suspended, let delivery = liveDelivery {
            if let accepted, accepted.delivery == delivery { return Display(surfaces: accepted.surfaces, unread: unread) }
            return Display(surfaces: failed ? WireOfflineSurfaces.unreadable : WireOfflineSurfaces.loading, unread: unread)
        }
        switch store.snapshot.connection {
        case .idle, .starting, .ready: return Display(surfaces: WireOfflineSurfaces.loading, unread: false)
        case .restarting, .stopped: return Display(surfaces: WireOfflineSurfaces.unreadable, unread: false)
        }
    }

    // MARK: Who wants rows

    func setWidget(wanted: Bool) { demand { widgetWanted = wanted } }

    /// `visible` is the usable area of the display the Glance opens on; nil once it is closed.
    func setGlance(on visible: CGRect?) {
        demand {
            glanceWanted = visible != nil
            if let visible { slots = Self.glanceSlots(usableHeight: visible.height) }
        }
    }

    private static let minimumSlots = 4
    private static let maximumSlots = 8
    /// D880: floor((usable height - 174) / 48), from 4 to 8.
    static func glanceSlots(usableHeight: CGFloat) -> Int {
        guard usableHeight.isFinite else { return minimumSlots }
        let room = ((usableHeight - 174) / 48).rounded(.down)
        return Int(min(max(room, CGFloat(minimumSlots)), CGFloat(maximumSlots)))
    }

    private var wanted: Bool { widgetWanted || glanceWanted }

    private func demand(_ change: () -> Void) {
        let before = (wanted, slots)
        change()
        guard before != (wanted, slots) else { return }
        if !wanted { forget() }
        ask()
        if !wanted { onChange?() }
    }

    // MARK: Preferences and lifecycle

    func configure(_ next: SettingsPreferences) {
        let old = preferences
        preferences = next
        guard old?.subscriptions != next.subscriptions || old?.subscriptionSettings != next.subscriptionSettings ||
                old?.percentageMode != next.percentageMode else { return }
        forget()
        ask()
        onChange?()
    }

    /// Sleep, lock and every other withdrawal of the presentation. Resuming while running asks once more: the wall clock
    /// or the time zone changed.
    func setSuspended(_ value: Bool) {
        if value {
            guard !suspended else { return }
            suspended = true
            forget()
        } else {
            suspended = false
        }
        ask()
        onChange?()
    }

    func stop() {
        guard !closed else { return }
        closed = true
        if let attachment { store.detach(attachment) }
        attachment = nil
        forget()
        ask()
    }

    // MARK: Store

    func clearPrivateViews(_ invalidation: EngineInvalidation) {
        basis = nil
        unread = false
        forget()
        ask()
        onChange?()
    }

    func acceptedEvent(_ event: EngineClientEvent) {
        // The reply is kept with its own request ID: another reply can follow before this request completes.
        guard requestTask != nil, case .response(let requestID, .surfaces(let reply)) = event else { return }
        arrivals.append(Arrival(requestID: requestID, reply: reply))
    }

    func apply(_ snapshot: EngineStoreSnapshot) {
        let next = liveDelivery.map { Basis(delivery: $0, rows: snapshot.rows?.sequence) }
        // The engine omits this field without the capability and removes acknowledged records.
        let nextUnread = next != nil && snapshot.rows?.projection.unread?.records.isEmpty == false
        let replaced = next?.delivery != basis?.delivery
        let shownChanged = replaced || nextUnread != unread || snapshot.connection != connection
        let asks = next != basis
        basis = next
        unread = nextUnread
        connection = snapshot.connection
        if replaced { forget() }
        if asks { ask() }
        if shownChanged { onChange?() }
    }

    /// The delivery whose consent facts are accepted and still current, or nil.
    private var liveDelivery: EngineDeliveryContext? {
        let snapshot = store.snapshot
        guard let delivery = snapshot.delivery, snapshot.connection == .ready(delivery),
              snapshot.acceptedConsent?.delivery == delivery, client.isCurrent(delivery) else { return nil }
        return delivery
    }

    // MARK: Requests

    private func forget() {
        accepted = nil
        failed = false
    }

    /// Retires the running request and the timer, then asks again when a face may have rows.
    private func ask() {
        generation &+= 1
        requestTask?.cancel()
        requestTask = nil
        wakeTask?.cancel()
        wakeTask = nil
        arrivals = []
        guard !closed, !suspended, wanted, preferences != nil, liveDelivery != nil else { return }
        let token = generation
        requestTask = Task { [weak self] in await self?.run(token) }
    }

    private func run(_ token: UInt64) async {
        // Consent can go between the decision to ask and this turn.
        guard token == generation, let delivery = liveDelivery, let preferences else { return }
        do {
            let completion = try await client.surfaces(try query(preferences), timeout: nil)
            guard token == generation else { return }
            guard let reply = arrivals.first(where: { $0.requestID == completion.requestID })?.reply else {
                throw EngineClientError.protocolViolation
            }
            requestTask = nil
            arrivals = []
            // A clear is on its way; it asks again.
            guard reply.delivery == delivery, liveDelivery == delivery else { return }
            let surfaces = reply.envelope.data
            accepted = Accepted(surfaces: surfaces, delivery: delivery)
            failed = false
            wake(at: surfaces.nextChangeAt, token: token)
        } catch {
            guard token == generation else { return }
            requestTask = nil
            arrivals = []
            accepted = nil
            failed = true
        }
        onChange?()
    }

    private func query(_ preferences: SettingsPreferences) throws -> WireSurfacesQueryParams {
        let aliases = try preferences.subscriptionSettings.sorted { $0.key < $1.key }
            .filter { !$0.value.alias.isEmpty }
            .map { try WireSurfaceAlias(memberId: $0.key, alias: $0.value.alias) }
        return try WireSurfacesQueryParams(order: preferences.subscriptions.order,
            hidden: preferences.subscriptions.hiddenIDs.sorted(), seen: seen(), aliases: aliases,
            basis: WireSurfaceBasis(rawValue: preferences.percentageMode.rawValue),
            timeZone: TimeZone.current.identifier, glanceSlots: slots)
    }

    /// Asks again at the first instant the rows read differently from the clock alone. At least a second apart, so an
    /// instant that has already passed cannot turn into a busy loop.
    private func wake(at stamp: WireTimestamp?, token: UInt64) {
        guard let next = EngineResetTimestampContract.date(stamp) else { return }
        let wait = Duration.seconds(max(1, next.timeIntervalSince(now())))
        wakeTask = Task { [weak self, sleep] in
            do { try await sleep(wait); try Task.checkCancellation() } catch { return }
            guard let self, self.generation == token else { return }
            self.ask()
        }
    }
}
