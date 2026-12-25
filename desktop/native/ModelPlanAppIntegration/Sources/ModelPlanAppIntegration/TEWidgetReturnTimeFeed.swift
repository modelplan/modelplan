// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// The times for a previewed instant, and whether the engine has answered for that instant.
typealias TEPreviewReturnTimes = (times: [String: TEWidgetReturnTime], answered: Bool)

/// #2850: the widget writes the engine's return time of a used-up quota, rounded up in Go, and formats none itself. This
/// asks `surfaces/query` only while a window is at 0 % (used up, or in paid use), keeps the reply by member, and asks
/// again when the rows change or at the reply's `nextChangeAt`. A privacy clear, a lost connection or a failed query
/// drops the values; a busy client keeps them and is asked again. A time-strip preview is a second question, for the
/// previewed instant.
@MainActor final class TEWidgetReturnTimeFeed: EngineStoreEventSink {
    private(set) var returnTimes: [String: TEWidgetReturnTime] = [:]
    /// The wait before asking again after a failed query.
    var retryDelay: Duration = .seconds(5)
    private let client: any EngineClient
    private let onChange: @MainActor () -> Void
    private var delivery: EngineDeliveryContext?
    private var rowsSequence: UInt64?
    /// The members of the latest rows, and the saved order and hidden choices of the widget.
    private var catalogue = EngineAccountMemberCatalogue(rows: [])
    private var subscriptions = DockSubscriptionPreferences()
    /// The members with a window at 0 % that the widget shows, in its order; nothing is asked while there are none.
    private var members: [String] = []
    private var requestTask: Task<Void, Never>?
    private var wakeTask: Task<Void, Never>?
    /// The previewed instant and members last asked about, and the engine's latest answer for any preview.
    private var previewAsked: Preview?
    private var previewAnswer: (question: Preview, times: [String: TEWidgetReturnTime])?
    private var previewTask: Task<Void, Never>?
    /// The replies that arrived while a query of this feed was running, by request: another face asks the same query
    /// with other hidden rows and order (#2969), and its reply is not an answer here.
    private var running = 0
    private var arrivals: [(requestID: WireRequestID, reply: EngineReply<WireSurfaces>)] = []
    private struct Preview: Equatable { let at: Date, members: [String] }

    init(store: EngineStore, client: any EngineClient, onChange: @escaping @MainActor () -> Void) {
        self.client = client
        self.onChange = onChange
        store.attach(self)
    }

    func stop() {
        requestTask?.cancel(); wakeTask?.cancel()
        forgetPreview()
        catalogue = .init(rows: []); members = []; returnTimes = [:]
    }

    /// The query follows the widget's order and hidden choices (#3170, #3158).
    func configure(_ preferences: SettingsPreferences) {
        guard preferences.subscriptions != subscriptions else { return }
        subscriptions = preferences.subscriptions
        let shown = Self.usedUpMembers(catalogue, subscriptions: subscriptions)
        guard shown != members else { return }
        members = shown
        askForMembers()
    }

    /// The times for the instant the Deck's time strip previews; `members` are those used up or in paid use by then, and
    /// nil ends the preview. Until the engine has answered for this instant, the latest times it gave stay, so a known
    /// time does not blink to "—".
    func preview(at: Date?, members: [String]) -> TEPreviewReturnTimes? {
        guard let at else { forgetPreview(); return nil }
        guard !members.isEmpty else { previewTask?.cancel(); previewAsked = nil; return ([:], true) }
        // Whole seconds, so the reply's instant compares equal; rounding down never shortens a return time.
        let question = Preview(at: Date(timeIntervalSince1970: at.timeIntervalSince1970.rounded(.down)),
                               members: Array(members.prefix(256)))
        if question != previewAsked { askPreview(question) }
        if let previewAnswer, previewAnswer.question == question { return (previewAnswer.times, true) }
        return (returnTimes.merging(previewAnswer?.times ?? [:]) { _, previewed in previewed }, false)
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
        catalogue = .init(rows: rows.projection.rows)
        members = Self.usedUpMembers(catalogue, subscriptions: subscriptions)
        askForMembers()
        // A preview's answer was for the earlier rows.
        if let previewAsked { askPreview(previewAsked) }
    }

    func acceptedEvent(_ event: EngineClientEvent) {
        guard running > 0, case .response(let requestID, .surfaces(let reply)) = event else { return }
        arrivals.append((requestID, reply))
    }

    /// Asks one query and takes its own reply.
    private func send(_ query: WireSurfacesQueryParams) async throws {
        running += 1
        defer {
            running -= 1
            if running == 0 { arrivals = [] }
        }
        let completion = try await client.surfaces(query, timeout: nil)
        guard let reply = arrivals.first(where: { $0.requestID == completion.requestID })?.reply,
              !Task.isCancelled else { return }
        accept(reply)
    }

    private func accept(_ reply: EngineReply<WireSurfaces>) {
        guard client.isCurrent(reply.delivery) else { return }
        if let at = reply.envelope.data.at { acceptPreview(reply.envelope.data, at: at); return }
        guard !members.isEmpty else { return }
        publish(Self.returnTimes(reply.envelope.data).filter { members.contains($0.key) })
        wakeTask?.cancel()
        guard let next = EngineResetTimestampContract.date(reply.envelope.data.nextChangeAt) else { return }
        askLater(.seconds(max(1, next.timeIntervalSinceNow)))
    }

    /// Members with a quota window at 0 %, hidden ones left out, in the order the widget shows: only their tiles write a
    /// return time. As in the widget, an unstable member has no saved choice.
    private static func usedUpMembers(_ catalogue: EngineAccountMemberCatalogue,
                                      subscriptions: DockSubscriptionPreferences) -> [String] {
        let used = catalogue.members.filter { member in
            member.account.windows.contains { ($0.remainingPercent ?? 1) <= 0 }
        }.map(\.id)
        let saved = DockSubscriptionPreferences(order: subscriptions.order.filter { !catalogue.unstableKeys.contains($0) },
            hiddenIDs: subscriptions.hiddenIDs.subtracting(catalogue.unstableKeys))
        return (try? saved.orderedIDs(in: used, visibleOnly: true)) ?? used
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

    private func acceptPreview(_ surfaces: WireSurfaces, at: WireTimestamp) {
        guard let question = previewAsked, EngineResetTimestampContract.date(at) == question.at else { return }
        previewAnswer = (question, Self.returnTimes(surfaces).filter { question.members.contains($0.key) })
        onChange()
    }

    private func drop() {
        requestTask?.cancel(); wakeTask?.cancel()
        forgetPreview()
        catalogue = .init(rows: []); members = []
        publish([:])
    }

    private func askForMembers() {
        if members.isEmpty {
            requestTask?.cancel(); wakeTask?.cancel()
            publish([:])
        } else {
            publish(returnTimes.filter { members.contains($0.key) })
            ask()
        }
    }

    private func ask() {
        requestTask?.cancel(); wakeTask?.cancel()
        let order = Array(members.prefix(256))
        guard !order.isEmpty else { return }
        requestTask = Task { [weak self] in
            do {
                guard let query = try self?.query(order: order) else { return }
                try await self?.send(query)
            } catch {
                guard !Task.isCancelled else { return }
                self?.failed(error)
            }
        }
    }

    /// The engine writes at most eight widget rows, so it lists the members asked about, in this order, and hides every
    /// other. Only the values by member are read, so aliases and the basis stay out.
    private func query(order: [String], at: WireTimestamp? = nil) throws -> WireSurfacesQueryParams {
        let asked = Set(order)
        let others = catalogue.members.map(\.id).filter { !asked.contains($0) }
        return try WireSurfacesQueryParams(order: order, hidden: Array(others.prefix(256)), aliases: [], basis: .remaining,
                                    timeZone: TimeZone.current.identifier, glanceSlots: 4, at: at)
    }

    private func askPreview(_ question: Preview) {
        previewTask?.cancel()
        previewAsked = question
        previewTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let at = try WireTimestamp(ISO8601DateFormatter().string(from: question.at))
                    guard let query = try self?.query(order: question.members, at: at) else { return }
                    try await self?.send(query)
                    return
                } catch EngineClientError.localBusy {
                    // The open Deck's own queries take the same few places; the strip may rest here, so ask again.
                    try? await Task.sleep(for: .milliseconds(200))
                } catch {
                    // What is drawn stays; the next pass of the preview asks again.
                    if !Task.isCancelled { self?.previewAsked = nil }
                    return
                }
            }
        }
    }

    private func forgetPreview() {
        previewTask?.cancel()
        previewAsked = nil; previewAnswer = nil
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
