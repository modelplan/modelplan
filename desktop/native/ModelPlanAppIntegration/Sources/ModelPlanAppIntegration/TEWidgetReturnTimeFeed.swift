// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire

/// #2850: the widget writes the engine's return time of a used-up quota, rounded up in Go, and formats none itself. This
/// asks `surfaces/query` only while a window is at 0 % (used up, or in paid use), keeps the reply by member, and asks
/// again when the rows change or at the reply's `nextChangeAt`. A privacy clear, a lost connection or a failed query
/// drops the values; a busy client keeps them and is asked again.
@MainActor final class TEWidgetReturnTimeFeed: EngineStoreEventSink {
    private(set) var returnTimes: [String: TEWidgetReturnTime] = [:]
    /// The wait before asking again after a failed query.
    var retryDelay: Duration = .seconds(5)
    private let client: any EngineClient
    private let onChange: @MainActor () -> Void
    private var delivery: EngineDeliveryContext?
    private var rowsSequence: UInt64?
    /// The members of the latest rows with a window at 0 %; nothing is asked while there are none.
    private var members: [String] = []
    private var requestTask: Task<Void, Never>?
    private var wakeTask: Task<Void, Never>?

    init(store: EngineStore, client: any EngineClient, onChange: @escaping @MainActor () -> Void) {
        self.client = client
        self.onChange = onChange
        store.attach(self)
    }

    func stop() {
        requestTask?.cancel(); wakeTask?.cancel()
        members = []; returnTimes = [:]
    }

    func clearPrivateViews(_ invalidation: EngineInvalidation) {
        delivery = nil; rowsSequence = nil
        drop()
    }

    func apply(_ snapshot: EngineStoreSnapshot) {
        guard case .ready = snapshot.connection, let current = snapshot.delivery, client.isCurrent(current),
              let rows = snapshot.rows else {
            delivery = nil; rowsSequence = nil
            drop()
            return
        }
        guard current != delivery || rows.sequence != rowsSequence else { return }
        delivery = current; rowsSequence = rows.sequence
        members = Self.usedUpMembers(rows.projection.rows)
        guard !members.isEmpty else { drop(); return }
        publish(returnTimes.filter { members.contains($0.key) })
        ask()
    }

    func acceptedEvent(_ event: EngineClientEvent) {
        guard !members.isEmpty, case .response(_, let response) = event, case .surfaces(let reply) = response,
              client.isCurrent(reply.delivery) else { return }
        publish(Self.returnTimes(reply.envelope.data).filter { members.contains($0.key) })
        wakeTask?.cancel()
        guard let next = EngineResetTimestampContract.date(reply.envelope.data.nextChangeAt) else { return }
        askLater(.seconds(max(1, next.timeIntervalSinceNow)))
    }

    /// Members with a quota window at 0 %: only their tiles write a return time. They lead the query's order, so they
    /// have a tile of their own even when others share "+N".
    static func usedUpMembers(_ rows: [RowsRow]) -> [String] {
        EngineAccountMemberCatalogue(rows: rows).members.filter { member in
            member.account.windows.contains { ($0.remainingPercent ?? 1) <= 0 }
        }.map(\.id)
    }

    /// The times of the engine's widget form. A used-up tile is a dimmed mark over a bar (a waiting or failed tile has no
    /// bar); a tile in paid use keeps its number and carries the time as its detail.
    static func returnTimes(_ surfaces: WireSurfaces) -> [String: TEWidgetReturnTime] {
        var result: [String: TEWidgetReturnTime] = [:]
        for row in surfaces.widget.rows where row.kind == .subscription {
            if row.markDimmed, row.bar != nil {
                result[row.memberId] = TEWidgetReturnTime(valueZH: row.value.zh, unitZH: row.unit.zh,
                                                          valueEN: row.value.en, unitEN: row.unit.en)
            } else if !row.detail.zh.isEmpty {
                result[row.memberId] = TEWidgetReturnTime(valueZH: row.detail.zh, unitZH: "",
                                                          valueEN: row.detail.en, unitEN: "", overage: true)
            }
        }
        return result
    }

    private func publish(_ values: [String: TEWidgetReturnTime]) {
        guard values != returnTimes else { return }
        returnTimes = values
        onChange()
    }

    private func drop() {
        requestTask?.cancel(); wakeTask?.cancel()
        members = []
        publish([:])
    }

    private func ask() {
        requestTask?.cancel(); wakeTask?.cancel()
        let order = Array(members.prefix(256))
        guard !order.isEmpty else { return }
        requestTask = Task { [weak self, client] in
            do {
                // Only the values by member are read, so the display preferences that arrange rows stay out.
                let query = try WireSurfacesQueryParams(order: order, hidden: [], aliases: [], basis: .remaining,
                                                        timeZone: TimeZone.current.identifier, glanceSlots: 4)
                _ = try await client.surfaces(query, timeout: nil)
            } catch {
                guard !Task.isCancelled else { return }
                self?.failed(error)
            }
        }
    }

    private func failed(_ error: any Error) {
        switch error as? EngineClientError {
        // An engine without the query never answers it.
        case .unsupportedCapability?: publish([:])
        // Too many queries are pending: the times already held are still never earlier than true.
        case .localBusy?: askLater(retryDelay)
        default: publish([:]); askLater(retryDelay)
        }
    }

    private func askLater(_ delay: Duration) {
        wakeTask?.cancel()
        wakeTask = Task { [weak self] in
            do { try await Task.sleep(for: delay) } catch { return }
            self?.ask()
        }
    }
}
