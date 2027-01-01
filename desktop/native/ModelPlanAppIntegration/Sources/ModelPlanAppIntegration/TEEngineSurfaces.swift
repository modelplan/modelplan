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
/// starts no reader. Rows go at once with a privacy clear, a consent change, an engine loss or `setSuspended(true)`. After a
/// change of the subscriptions the last rows stay until the next answer, without those that were hidden.
@MainActor final class TEEngineSurfaces: EngineStoreEventSink {
    struct Display {
        let surfaces: WireSurfaces
        let unread: Bool
        var countsUsed = false
    }
    /// What the rows depend on in the store. A new value asks again; a new delivery also drops the rows.
    private struct Basis: Equatable { let delivery: EngineDeliveryContext; let rows: UInt64? }
    private struct Arrival { let requestID: WireRequestID; let reply: EngineReply<WireSurfaces> }
    /// `hidden` is what the user had hidden when this was asked.
    private struct Accepted {
        let surfaces: WireSurfaces
        let delivery: EngineDeliveryContext
        let basis: Basis?
        let hidden: Set<String>
        let countsUsed: Bool
    }

    /// `display` may read differently now.
    var onChange: (() -> Void)?
    /// Return the Deck and widget to now when a held instant cannot be refreshed.
    var onPreviewFailure: ((Date) -> Void)?

    private let store: EngineStore
    private let client: any EngineClient
    private let seen: @MainActor () -> [String]?
    private let lastReads: @MainActor (Date) -> [String: Date]
    private let now: @MainActor () -> Date
    private let sleep: @Sendable (Duration) async throws -> Void
    private var attachment: UUID?
    private var preferences: SettingsPreferences?
    private var widgetWanted = false
    private var glanceWanted = false
    /// Keep the opening through a superseded request until the current query answers or Glance closes.
    private var glanceOpening = false
    private var slots = TEEngineSurfaces.minimumSlots
    private var suspended = false
    private var closed = false

    private var basis: Basis?
    private var connection: EngineConnectionState
    private var unread = false
    /// Names the one request whose reply still counts.
    private var generation: UInt64 = 0
    private var requestTask: Task<Void, Never>?
    private var retryTask: Task<Void, Never>?
    /// The accepted answer owns this timer, even while a replacement is in flight.
    private var wakeTask: Task<Void, Never>?
    private var appliedExpiries = 0
    /// The replies that arrived while a query of this feed was running.
    private var arrivals: [Arrival] = []
    private var running = 0
    private var accepted: Accepted?
    private var failed = false
    /// #3272: the instant the Deck's time strip previews, and the engine's latest answer for one. The rows of now, then the
    /// last previewed ones, stay until the answer for this instant is there.
    private var previewed: Date?
    private var previewedRows: Accepted?
    /// The held instant needs a fresh answer even if another query supersedes the one started by the clock.
    private var previewExpired = false
    private var previewTask: Task<Void, Never>?

    init(store: EngineStore, client: any EngineClient, seen: @escaping @MainActor () -> [String]?,
         lastReads: @escaping @MainActor (Date) -> [String: Date] = { _ in [:] },
         now: @escaping @MainActor () -> Date = { Date() },
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.store = store
        self.client = client
        self.seen = seen
        self.lastReads = lastReads
        self.now = now
        self.sleep = sleep
        connection = store.snapshot.connection
        attachment = store.attach(self)
    }

    deinit { requestTask?.cancel(); retryTask?.cancel(); wakeTask?.cancel(); previewTask?.cancel() }

    // MARK: What a face reads

    var display: Display {
        if !suspended, let delivery = liveDelivery {
            if let accepted, accepted.delivery == delivery {
                let glance = accepted.surfaces.glanceExpiries?.prefix(appliedExpiries).last?.glance
                return Display(surfaces: shown(accepted, glance: glance), unread: unread, countsUsed: accepted.countsUsed)
            }
            return Display(surfaces: failed ? WireOfflineSurfaces.unreadable : WireOfflineSurfaces.loading, unread: unread)
        }
        switch store.snapshot.connection {
        case .idle, .starting, .ready: return Display(surfaces: WireOfflineSurfaces.loading, unread: false)
        case .restarting, .stopped: return Display(surfaces: WireOfflineSurfaces.unreadable, unread: false)
        }
    }

    /// The widget's rows: those of the previewed instant once the engine has answered for one, else those of `display`.
    var widget: WireSurface {
        if previewed != nil, !suspended, let previewedRows, previewedRows.delivery == liveDelivery {
            return shown(previewedRows).widget
        }
        return display.surfaces.widget
    }

    /// A card or a menu line must still belong to the rows that the host is proving.
    /// The widget may keep painting the previous picture while its replacement is in flight.
    var dockRows: [WireSurfaceRow] {
        guard !suspended, let accepted, accepted.delivery == liveDelivery, accepted.basis == basis,
              let basis, basis.rows == store.snapshot.rows?.sequence else { return [] }
        if let end = EngineResetTimestampContract.date(accepted.surfaces.nextChangeAt), now() >= end { return [] }
        let surface = shown(accepted).widget
        return (surface.rows + surface.restRows).filter { !$0.memberId.isEmpty }
    }

    var previewCards: [WireSurfaceRow] {
        guard let previewedRows, previewedRows.basis == basis, previewedRows.delivery == liveDelivery,
              !suspended, previewed != nil else { return [] }
        if let end = EngineResetTimestampContract.date(previewedRows.surfaces.nextChangeAt), now() >= end { return [] }
        let surface = shown(previewedRows).widget
        return surface.rows + surface.restRows
    }

    /// The rows without a subscription hidden since the answer. The widget keeps its other tiles; the Glance, whose sentence
    /// speaks of all of them, waits for the next answer. "+N" does not name the subscriptions it counts: one hidden since
    /// may be among them, so it goes until the next answer.
    private func shown(_ answer: Accepted, glance replacement: WireSurface? = nil) -> WireSurfaces {
        let surfaces = answer.surfaces, loading = WireOfflineSurfaces.loading
        let glance = replacement ?? surfaces.glance
        let hidden = preferences?.subscriptions.hiddenIDs ?? [], countIsKnown = hidden.isSubset(of: answer.hidden)
        func stays(_ row: WireSurfaceRow) -> Bool { row.kind == .rest ? countIsKnown : !hidden.contains(row.memberId) }
        func isWhole(_ surface: WireSurface) -> Bool { surface.rows.allSatisfy(stays) && surface.restRows.allSatisfy(stays) }
        let old = surfaces.widget, rows = old.rows.filter(stays)
        if replacement == nil, isWhole(glance), isWhole(old) { return surfaces }
        // A partial answer's sentence can still name a hidden subscription. Wait for the next answer to speak it.
        var widget: WireSurface? = old
        if !isWhole(old) {
            widget = rows.contains { !$0.memberId.isEmpty } ? try? WireSurface(state: old.state, title: old.title, range: old.range,
                sentence: loading.widget.sentence, note: old.note, rows: rows, restRows: old.restRows.filter(stays), days: old.days) : nil
        }
        return (try? WireSurfaces(glance: isWhole(glance) ? glance : loading.glance, widget: widget ?? loading.widget,
                                  nextChangeAt: surfaces.nextChangeAt, at: surfaces.at)) ?? loading
    }

    // MARK: Who wants rows

    func setWidget(wanted: Bool) { demand { widgetWanted = wanted } }

    /// `visible` is the usable area of the display the Glance opens on; nil once it is closed.
    func setGlance(on visible: CGRect?) {
        demand {
            if visible == nil || !glanceWanted { glanceOpening = visible != nil }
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
        let before = (wanted, slots, glanceOpening)
        change()
        guard before != (wanted, slots, glanceOpening) else { return }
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
        ask()
        askPreview()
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
        askPreview()
        onChange?()
    }

    /// The instant the widget previews; nil shows now again. Whole seconds, so that a drag of the strip asks no more often.
    func preview(at date: Date?) {
        let next = date.map { Date(timeIntervalSince1970: $0.timeIntervalSince1970.rounded(.down)) }
        guard next != previewed else { return }
        previewed = next
        previewExpired = false
        if next == nil { previewedRows = nil }
        askPreview()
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
        guard running > 0, case .response(let requestID, .surfaces(let reply)) = event else { return }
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
        if asks { previewedRows = nil }
        if asks { ask(); askPreview() }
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
        clearAnswer()
        failed = false
        previewTask?.cancel()
        previewTask = nil
        previewedRows = nil
    }

    private func clearAnswer() {
        wakeTask?.cancel()
        wakeTask = nil
        appliedExpiries = 0
        accepted = nil
    }

    /// Retires the request and its retry, then asks again when a face may have rows.
    private func ask() {
        generation &+= 1
        requestTask?.cancel()
        requestTask = nil
        retryTask?.cancel()
        retryTask = nil
        guard !closed, !suspended, wanted, preferences != nil, liveDelivery != nil else { return }
        let token = generation
        requestTask = Task { [weak self] in await self?.run(token) }
    }

    private func run(_ token: UInt64) async {
        // Consent can go between the decision to ask and this turn.
        guard token == generation, let delivery = liveDelivery, let preferences else { return }
        do {
            let reply = try await send(try query(preferences, glanceOpened: glanceOpening ? true : nil))
            guard token == generation else { return }
            requestTask = nil
            // A clear is on its way; it asks again.
            guard reply.delivery == delivery, liveDelivery == delivery else { return }
            glanceOpening = false
            let surfaces = reply.envelope.data
            clearAnswer()
            accepted = Accepted(surfaces: surfaces, delivery: delivery, basis: basis, hidden: preferences.subscriptions.hiddenIDs,
                                countsUsed: preferences.percentageMode == .used)
            failed = false
            wake(at: surfaces.nextChangeAt)
        } catch {
            guard token == generation else { return }
            requestTask = nil
            switch error as? EngineClientError {
            // Too many queries are pending: the rows held already are as good as they were.
            case .localBusy? where accepted != nil: askLater(Self.retryDelay, token: token); return
            // An engine without the query never answers it.
            case .unsupportedCapability?: break
            default: askLater(Self.retryDelay, token: token)
            }
            clearAnswer()
            failed = true
        }
        onChange?()
    }

    private static let retryDelay = Duration.seconds(5)

    /// Asks one query and takes its own reply: another one can follow before this request completes.
    private func send(_ query: WireSurfacesQueryParams) async throws -> EngineReply<WireSurfaces> {
        running += 1
        defer {
            running -= 1
            if running == 0 { arrivals = [] }
        }
        let completion = try await client.surfaces(query, timeout: nil)
        guard let reply = arrivals.first(where: { $0.requestID == completion.requestID })?.reply else {
            throw EngineClientError.protocolViolation
        }
        return reply
    }

    /// Asks for the previewed instant. The last preview stays until the answer unless its clock deadline has passed.
    private func askPreview() {
        previewTask?.cancel()
        previewTask = nil
        guard let at = previewed, !closed, !suspended, widgetWanted, preferences != nil, liveDelivery != nil else { return }
        previewTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    guard let self, let delivery = self.liveDelivery, let preferences = self.preferences else { return }
                    let instant = try WireTimestamp(ISO8601DateFormatter().string(from: at))
                    let reply = try await self.send(try self.query(preferences, at: instant))
                    guard !Task.isCancelled, self.previewed == at, reply.delivery == delivery, self.liveDelivery == delivery else { return }
                    self.previewedRows = Accepted(surfaces: reply.envelope.data, delivery: delivery, basis: self.basis,
                                                  hidden: preferences.subscriptions.hiddenIDs, countsUsed: preferences.percentageMode == .used)
                    self.previewExpired = false
                    self.onChange?()
                    return
                } catch EngineClientError.localBusy {
                    // The open Deck's own queries take the same few places; the strip may rest here, so ask again.
                    try? await Task.sleep(for: .milliseconds(200))
                } catch {
                    guard !Task.isCancelled, let self, self.previewed == at, self.previewExpired else { return }
                    self.preview(at: nil)
                    self.onPreviewFailure?(at)
                    return
                }
            }
        }
    }

    private func query(_ preferences: SettingsPreferences, glanceOpened: Bool? = nil,
                       at: WireTimestamp? = nil) throws -> WireSurfacesQueryParams {
        let aliases = try preferences.subscriptionSettings.sorted { $0.key < $1.key }
            .filter { !$0.value.alias.isEmpty }
            .map { try WireSurfaceAlias(memberId: $0.key, alias: $0.value.alias) }
        let seenIDs = seen()
        let dates = lastReads(now())
        let clock = ISO8601DateFormatter()
        let reads = try dates.sorted { $0.key < $1.key }
            .filter { seenIDs?.contains($0.key) == true && !preferences.subscriptions.hiddenIDs.contains($0.key) }
            .map { entry in try WireSurfaceLastRead(memberId: entry.key, at: WireTimestamp(clock.string(from: entry.value))) }
        return try WireSurfacesQueryParams(order: preferences.subscriptions.order,
            hidden: preferences.subscriptions.hiddenIDs.sorted(), seen: seenIDs,
            lastReads: reads.isEmpty ? nil : reads, aliases: aliases,
            basis: WireSurfaceBasis(rawValue: preferences.percentageMode.rawValue),
            timeZone: TimeZone.current.identifier, glanceSlots: slots, glanceOpened: glanceOpened, at: at)
    }

    /// Apply all deadlines already reached, including those passed in transit. Only the query
    /// is throttled to a second. Later expiries still have to fire while that query is pending.
    private func wake(at stamp: WireTimestamp?) {
        let instant = now()
        var wait = EngineResetTimestampContract.date(stamp).map { max(1, $0.timeIntervalSince(instant)) }
        let expiries = accepted?.surfaces.glanceExpiries ?? []
        for expiry in expiries.dropFirst(appliedExpiries) {
            guard let at = EngineResetTimestampContract.date(expiry.at) else { break }
            let remaining = at.timeIntervalSince(instant)
            if remaining > 0 {
                wait = min(wait ?? remaining, remaining)
                break
            }
            appliedExpiries += 1
        }
        guard let wait else { return }
        wakeTask = Task { [weak self, sleep] in
            do { try await sleep(.seconds(wait)); try Task.checkCancellation() } catch { return }
            guard let self else { return }
            let before = self.appliedExpiries
            self.wake(at: nil)
            if self.requestTask == nil, self.retryTask == nil { self.ask() }
            // The old projection has expired. Show the current rows until the held instant has a fresh answer.
            let hadPreview = self.previewedRows != nil
            self.previewedRows = nil
            self.previewExpired = self.previewed != nil
            self.askPreview()
            if hadPreview || self.appliedExpiries != before || stamp != nil { self.onChange?() }
        }
    }

    private func askLater(_ wait: Duration, token: UInt64) {
        retryTask = Task { [weak self, sleep] in
            do { try await sleep(wait); try Task.checkCancellation() } catch { return }
            guard let self, self.generation == token else { return }
            self.ask()
        }
    }
}
