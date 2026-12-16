// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// Requests Go's finished surface projection. Only accepted replies from the current
/// delivery can outlive the request; privacy invalidation clears the face synchronously.
@MainActor final class TEEngineSurfaces: EngineStoreSink {
    struct Display {
        let surfaces: WireSurfaces
        let unread: Bool
    }

    private let store: EngineStore
    private let client: any EngineClient
    private let seen: () -> [String]?
    private let onChange: () -> Void
    private var settings: SettingsPreferences?
    private var snapshot: EngineStoreSnapshot
    private var generation: UInt64 = 0
    private var requestTask: Task<Void, Never>?
    private var wakeTask: Task<Void, Never>?
    private var accepted: WireSurfaces?
    private var failed = false
    private var suspended = false
    private var unread = false

    init(store: EngineStore, client: any EngineClient, seen: @escaping () -> [String]?,
         onChange: @escaping () -> Void) {
        self.store = store
        snapshot = store.snapshot
        self.client = client
        self.seen = seen
        self.onChange = onChange
        store.attach(self)
    }

    deinit { requestTask?.cancel(); wakeTask?.cancel() }

    var display: Display {
        guard !suspended, case .ready = snapshot.connection, let delivery = snapshot.delivery,
              client.isCurrent(delivery) else {
            let fallback: WireSurfaces = snapshot.connection == .idle || snapshot.connection == .starting
                ? WireOfflineSurfaces.loading : WireOfflineSurfaces.unreadable
            return Display(surfaces: fallback, unread: false)
        }
        return Display(surfaces: accepted ?? (failed ? WireOfflineSurfaces.unreadable : WireOfflineSurfaces.loading),
                       unread: unread)
    }

    func configure(_ preferences: SettingsPreferences) {
        let old = settings
        settings = preferences
        guard old?.subscriptions != preferences.subscriptions ||
                old?.subscriptionSettings != preferences.subscriptionSettings ||
                old?.percentageMode != preferences.percentageMode ||
                old?.showDock != preferences.showDock || old?.size != preferences.size else { return }
        accepted = nil
        request()
    }

    func setSuspended(_ value: Bool) {
        guard suspended != value else { return }
        suspended = value
        accepted = nil
        request()
        onChange()
    }

    func clearPrivateViews(_ invalidation: EngineInvalidation) {
        generation &+= 1
        requestTask?.cancel(); wakeTask?.cancel()
        snapshot = store.snapshot
        accepted = nil
        failed = false
        unread = false
        onChange()
    }

    func apply(_ snapshot: EngineStoreSnapshot) {
        let connectionChanged = self.snapshot.connection != snapshot.connection
        let rowsChanged = self.snapshot.rows?.sequence != snapshot.rows?.sequence
        self.snapshot = snapshot
        let nextUnread = TEWidgetMediumFace.hasUnread(snapshot)
        if nextUnread != unread { unread = nextUnread; onChange() }
        if connectionChanged {
            accepted = nil
            onChange()
        }
        if connectionChanged || rowsChanged { request() }
    }

    private func request() {
        generation &+= 1
        requestTask?.cancel()
        wakeTask?.cancel()
        guard !suspended, let settings, settings.showDock, settings.size == .medium,
              case .ready = snapshot.connection, let delivery = snapshot.delivery,
              client.isCurrent(delivery) else { return }
        let token = generation
        let height = NSScreen.main?.visibleFrame.height ?? 0
        let slots = max(4, min(8, Int((height - 174) / 48)))
        requestTask = Task { [weak self, client] in
            guard let self else { return }
            do {
                let aliases = try settings.subscriptionSettings.sorted(by: { $0.key < $1.key }).compactMap { id, preference in
                    try preference.alias.isEmpty ? nil as WireSurfaceAlias? : WireSurfaceAlias(memberId: id, alias: preference.alias)
                }
                let query = try WireSurfacesQueryParams(order: settings.subscriptions.order,
                    hidden: settings.subscriptions.hiddenIDs.sorted(), seen: self.seen(),
                    aliases: aliases, basis: WireSurfaceBasis(rawValue: settings.percentageMode.rawValue),
                    timeZone: TimeZone.current.identifier, glanceSlots: slots)
                let completion = try await client.surfaces(query, timeout: nil)
                guard !Task.isCancelled, token == self.generation, client.isCurrent(delivery),
                      self.store.snapshot.lastResponseRequestID == completion.requestID,
                      let surfaces = self.store.snapshot.surfaces else { return }
                self.accepted = surfaces
                self.failed = false
                self.onChange()
                if let next = EngineResetTimestampContract.date(surfaces.nextChangeAt) {
                    self.wakeTask = Task { [weak self] in
                        do { try await Task.sleep(for: .seconds(max(0.1, next.timeIntervalSinceNow))) }
                        catch { return }
                        guard let self, self.generation == token else { return }
                        self.request()
                    }
                }
            } catch {
                guard !Task.isCancelled, token == self.generation else { return }
                self.accepted = nil
                self.failed = true
                self.onChange()
            }
        }
    }
}
