// SPDX-License-Identifier: MIT
import Foundation
import OSLog
import UserNotifications
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire

/// Serializes event admission and delivery using the shared Settings notification policy.
@MainActor final class EngineResetNotifier:EngineStoreSink {
    private static let logger=Logger(subsystem:"ai.modelplan.notifications",category:"reset-ledger")
    private weak var composition:EngineDockMenuComposition?
    private let settings:SettingsStore
    private struct SavedLedger: Codable {
        let official: NotificationLedger
        let previous: NotificationLedger?
    }
    private let consumer:SettingsNotificationConsumer
    private let previousPolicy: NotificationPolicy?
    private let cacheURL:URL
    private let deliverToSystem:Bool
    private var pending=Set<String>()
    private var eventsToRecheck = Set<String>()
    private var deliveryGeneration = UUID()
    private var attachment:UUID?
    var deliveryOverride:(@MainActor (String,String) async throws -> Void)?
    /// Test seam with the Settings kind; set by a non-windowed host. Either override suppresses the OS.
    var kindDeliveryOverride:(@MainActor (NotificationKind,String) async throws -> Void)?
    /// Test seam with the words under a delivery's title, which neither override carries.
    var bodyObserver:(@MainActor (String) -> Void)?
    /// Observe the same content passed to macOS when a host substitutes delivery.
    var contentObserver: (@MainActor (UNNotificationContent) -> Void)?
    /// Last read reset instant per member window. A later instant read after the earlier one
    /// passed is one "quota reset" episode; the first reading of a window never notifies.
    private struct QuotaReadings {
        let locator: String?
        let session = UUID()
        var resets: [String: Date] = [:]
    }
    private var readings: [String: QuotaReadings] = [:]
    private var disconnectedFloor: EngineConsentFloor?
    /// True when this notifier can actually deliver (system delivery or a host override).
    var delivers:Bool { deliverToSystem || deliveryOverride != nil || kindDeliveryOverride != nil }
    init(composition:EngineDockMenuComposition,settings:SettingsStore,cacheURL:URL,deliverToSystem:Bool) throws {
        self.composition=composition;self.settings=settings;self.cacheURL=cacheURL;self.deliverToSystem=deliverToSystem
        let saved: SavedLedger
        if FileManager.default.fileExists(atPath: cacheURL.path) {
            let bytes = try Data(contentsOf: cacheURL)
            let decoder = JSONDecoder()
            do { saved = try decoder.decode(SavedLedger.self, from: bytes) }
            catch is DecodingError {
                saved = try SavedLedger(official: .init(), previous: decoder.decode(NotificationLedger.self, from: bytes))
            }
        } else { saved = SavedLedger(official: .init(), previous: nil) }
        previousPolicy = saved.previous.map { NotificationPolicy(authorization: .authorized, ledger: $0) }
        consumer = SettingsNotificationConsumer(policy: NotificationPolicy(ledger: saved.official))
    }
    static func recovering(composition:EngineDockMenuComposition,settings:SettingsStore,cacheURL:URL,deliverToSystem:Bool) throws -> EngineResetNotifier {
        do {
            return try .init(composition:composition,settings:settings,cacheURL:cacheURL,deliverToSystem:deliverToSystem)
        } catch let error as DecodingError {
            logger.error("Reset notification ledger is corrupt; quarantining it before starting a fresh ledger: \(error.localizedDescription, privacy: .private)")
            let timestamp=ISO8601DateFormatter().string(from:Date()).replacingOccurrences(of:":",with:"-")
            let quarantine=cacheURL.deletingLastPathComponent().appendingPathComponent(cacheURL.lastPathComponent+".corrupt-"+timestamp+"-"+UUID().uuidString)
            do { try FileManager.default.moveItem(at:cacheURL,to:quarantine) }
            catch { logger.error("Could not quarantine the corrupt reset notification ledger: \(error.localizedDescription, privacy: .private)");throw error }
            return try .init(composition:composition,settings:settings,cacheURL:cacheURL,deliverToSystem:deliverToSystem)
        } catch {
            logger.error("Could not read the reset notification ledger: \(error.localizedDescription, privacy: .private)")
            throw error
        }
    }
    func start() { guard let composition,attachment == nil else { return };attachment=composition.store.attach(self) }
    func stop() { if let attachment { composition?.store.detach(attachment) };attachment=nil }
    func clearPrivateViews(_ invalidation:EngineInvalidation) {
        // Queued work can resume after a new snapshot has arrived for the same key.
        deliveryGeneration = UUID()
        pending.removeAll()
        eventsToRecheck.removeAll()
        // The replacement child's handshake also advances the delivery revision when consent is unchanged.
        if invalidation.reason == .connectionLost || invalidation.reason == .protocolFault {
            disconnectedFloor = invalidation.previous?.floor
        } else if invalidation.reason == .generationAdvanced, let disconnectedFloor,
                  invalidation.nextFloor == disconnectedFloor {
            return
        } else {
            disconnectedFloor = nil
            readings.removeAll()
            return
        }
        // A reconnect can span a reset. Only a locator lets us match the next reading.
        readings = readings.filter { $0.value.locator != nil }
    }
    func apply(_ snapshot:EngineStoreSnapshot) {
        guard delivers else { return }
        applyQuotaResets(snapshot)
        guard case .available(let events)=EngineRowsEventDecoder.decode(snapshot.rows) else { return }
        // D166 / #3494: a forecast never notifies. A reset tells each account once: when it arrives there, or when it is confirmed.
        for event in events where event.status == "confirmed" || event.hasArrival {
            let key = event.rowID + "#" + event.id
            guard pending.insert(key).inserted else {
                eventsToRecheck.insert(key)
                continue
            }
            let generation = deliveryGeneration
            Task { @MainActor [weak self] in
                guard let self else { return }
                // Keep the event reserved until delivery is recorded. Coalesce intervening snapshots
                // and read the current audience again, including accounts that arrived during the send.
                repeat {
                    await self.sendIfAllowed(event, generation: generation)
                    guard self.deliveryGeneration == generation else { return }
                } while self.eventsToRecheck.remove(key) != nil
                self.pending.remove(key)
            }
        }
    }

    private func currentEvent(matching observed: EngineResetEvent, in composition: EngineDockMenuComposition) -> EngineResetEvent? {
        guard case .available(let current) = EngineRowsEventDecoder.decode(composition.store.snapshot.rows) else { return nil }
        return current.filter { event in
            event.id == observed.id && event.rowID == observed.rowID && composition.accountMembers.members.contains { member in
                member.rowID == event.rowID && (event.planIDs.map { $0.contains(member.account.plan.id) } ?? true)
            }
        }.max { $0.publishedAt < $1.publishedAt }
    }

    private func wasDeliveredByPreviousVersion(_ notice: SettingsNotice, snapshot: SettingsSnapshot, now: Date) -> Bool {
        guard let previousPolicy else { return false }
        var preferences = snapshot.preferences
        preferences.notifications.kinds.insert(.reset)
        return ["announced", "confirmed"].contains { status in
            let episode = notice.episodeID + ":" + status
            guard episode.utf8.count <= 256 else { return false }
            let legacy = SettingsNotice(kind: .reset, subscriptionID: notice.subscriptionID, episodeID: episode,
                beganAt: notice.beganAt, expiresAt: notice.expiresAt)
            return previousPolicy.delivery(for: legacy, preferences: preferences, now: now) == nil
        }
    }

    /// The accounts a reset is counted for: those the engine can name, or else the row's own reading.
    private static func audience(of event: EngineResetEvent, in composition: EngineDockMenuComposition) -> [EngineAccountMember] {
        let members = composition.accountMembers.members.filter { member in
            member.rowID == event.rowID && (event.planIDs.map { $0.contains(member.account.plan.id) } ?? true)
        }
        let named = members.filter { $0.subscriptionRef != nil }
        return named.isEmpty ? members : named
    }

    private func sendIfAllowed(_ observed: EngineResetEvent, generation: UUID) async {
        guard let composition, attachment != nil, deliveryGeneration == generation, await authorizeDelivery() else { return }
        let snapshot = await settings.snapshot()
        // Confirmation keeps the announcement's event ID on the wire. Read the current
        // status after suspension so a confirmation can replace an in-flight announcement.
        guard attachment != nil, deliveryGeneration == generation,
              let event = currentEvent(matching: observed, in: composition) else { return }
        let now = composition.currentDate()
        guard event.publishedAt <= now, now < event.expiresAt else { return }
        // A later confirmation can carry the same event ID beyond the announcement's expiry.
        // Keep delivered identities within the policy's existing bounded ledger.
        func notice(_ kind: NotificationKind, _ subscriptionID: String) -> SettingsNotice {
            SettingsNotice(kind: kind, subscriptionID: subscriptionID, episodeID: event.id,
                beganAt: event.publishedAt, expiresAt: .distantFuture)
        }
        // The row's confirmation notice covers every account of the row.
        let row = notice(.official, event.rowID)
        guard !consumer.policy.recorded(row), !wasDeliveredByPreviousVersion(row, snapshot: snapshot, now: now) else { return }
        let audience = Self.audience(of: event, in: composition)
        let untold = audience.filter { member in
            !consumer.policy.recorded(notice(.official, member.id)) && !consumer.policy.recorded(notice(.reset, member.id))
        }
        // An account told of the arrival hears nothing about the same reset again, also not its confirmation.
        if event.status == "confirmed", untold.count == audience.count,
           consumer.delivery(for: row, snapshot: snapshot, now: now) != nil {
            // #3494: one banner for every account of the row, so "in effect" only when each of them has arrived.
            let rose = !audience.isEmpty && audience.allSatisfy { event.arrivedAt(for: $0.account) != nil }
            let text = EngineResetEventWording(english: snapshot.preferences.language == .english)
                .notification(event, rose: rose)
            await send(row, identifier: "reset-" + event.rowID + "-" + event.id, snapshot: snapshot, now: now,
                       title: text.title, body: text.body, member: nil)
            return
        }
        for candidate in untold {
            // The delivery before this one was awaited: consent, the accounts, the engine's answer and the notification
            // choices are read again, and nothing is awaited between these reads and the send.
            let snapshot = await settings.snapshot()
            guard attachment != nil, deliveryGeneration == generation,
                  let event = currentEvent(matching: observed, in: composition),
                  let member = Self.audience(of: event, in: composition).first(where: { $0.id == candidate.id }),
                  let since = event.arrivedAt(for: member.account) else { continue }
            let now = composition.currentDate()
            guard event.publishedAt <= now, now < event.expiresAt else { continue }
            let english = snapshot.preferences.language == .english
            // "Official reset" or "Quota reset": either choice asks to hear of this.
            guard let admitted = [notice(.official, member.id), notice(.reset, member.id)].first(where: {
                consumer.delivery(for: $0, snapshot: snapshot, now: now) != nil
            }) else { continue }
            let (title, body) = Self.arrivalText(event, since: since, now: now, name: member.name(english: english),
                english: english, showNames: snapshot.preferences.showProjectNames)
            await send(admitted, identifier: "reset-" + member.id + "-" + event.id, snapshot: snapshot, now: now,
                       title: title, body: body, member: member)
        }
    }
    /// #3494: the period that began with an official reset's arrival is told by that reset, not as a second "quota reset".
    private static func arrivalStarted(_ window: RowsWindow, reset: Date, of member: EngineAccountMember,
                                       events: [EngineResetEvent], at now: Date) -> Bool {
        guard let duration = window.durationSeconds else { return false }
        let start = reset.addingTimeInterval(-TimeInterval(duration))
        return events.contains { event in
            guard event.rowID == member.rowID, event.publishedAt <= now, now < event.expiresAt,
                  let since = event.arrivedAt(for: member.account) else { return false }
            return abs(start.timeIntervalSince(since)) <= 60
        }
    }
    /// "Quota reset" (Settings kind `.reset`): a current reading of a member window reports a
    /// later reset instant than the one read before, after that earlier instant passed.
    private func applyQuotaResets(_ snapshot:EngineStoreSnapshot) {
        // An empty store during reconnect says nothing about which accounts signed out.
        guard let rows = snapshot.rows, !rows.projection.rows.isEmpty else { return }
        disconnectedFloor = nil
        let members = EngineAccountMemberCatalogue(rows: rows.projection.rows).members
        var events:[EngineResetEvent]=[]
        if case .available(let decoded)=EngineRowsEventDecoder.decode(snapshot.rows) { events=decoded }
        let now=composition?.currentDate() ?? Date()
        // A tool and route can be reused by another login when there is no subscription ref.
        // Forget only the missing or signed-out members. Any other failed reading keeps the baseline,
        // and the login is compared on a current reading only (MATCH CodexBar@a26ca57b UsageStore+Refresh.swift).
        let signedIn = Set(members.filter { $0.account.lastFailure?.code != .notSignedIn }.map(\.id))
        readings = readings.filter { signedIn.contains($0.key) }
        for member in members where signedIn.contains(member.id) && member.account.valueState == .current {
            if readings[member.id] == nil || readings[member.id]?.locator != member.account.accountLocator {
                readings[member.id] = QuotaReadings(locator: member.account.accountLocator)
            }
            guard let session = readings[member.id]?.session else { continue }
            for window in member.account.windows where window.current {
                guard let reset=EngineResetTimestampContract.date(window.resetsAt),
                      let observed=EngineResetTimestampContract.date(window.observedAt) else { continue }
                let previous = readings[member.id]?.resets[window.id]
                if previous == nil || reset > previous! {
                    readings[member.id]?.resets[window.id] = reset
                }
                guard let previous,reset > previous,previous <= observed,
                      !Self.arrivalStarted(window,reset:reset,of:member,events:events,at:now) else { continue }
                let episode="quota:"+window.id+":"+String(Int(previous.timeIntervalSince1970))
                let pendingKey=session.uuidString+"#"+episode
                guard pending.insert(pendingKey).inserted else { continue }
                let notice=SettingsNotice(kind:.reset,subscriptionID:member.id,episodeID:episode,beganAt:observed,expiresAt:reset)
                let english=member.name(english:true),chinese=member.name(english:false)
                let memberID=member.id,windowID=window.id
                let generation = deliveryGeneration
                Task { @MainActor [weak self] in
                    defer { if self?.deliveryGeneration == generation { self?.pending.remove(pendingKey) } }
                    await self?.deliver(notice,member:member,identifier:"quota-reset-"+memberID+"-"+episode,stillCurrent:{ [weak self] in
                        guard let self, self.deliveryGeneration == generation, self.readings[memberID]?.session == session,
                              let composition=self.composition else { return false }
                        return composition.accountMembers.members.contains { $0.id == memberID && $0.account.windows.contains { $0.id == windowID } }
                    }) { isEnglish,showNames in
                        Self.quotaResetText(name:isEnglish ? english : chinese,english:isEnglish,showNames:showNames)
                    }
                }
            }
        }
    }
    /// "Project names" off also keeps names out of notifications, as the row promises.
    static func quotaResetText(name:String,english:Bool,showNames:Bool) -> (String,String) {
        if english { return ("Quota reset",showNames ? name+": a new quota cycle was read." : "A new quota cycle was read.") }
        return ("额度已重置",showNames ? name+"：已读取到新的额度周期。" : "已读取到新的额度周期。")
    }
    /// #3494: an arrival's notification is the "quota reset" one of its account, saying since when. With project names off
    /// the banner names no account, so its body does not point at "this" one.
    static func arrivalText(_ event:EngineResetEvent,since:Date,now:Date,name:String,english:Bool,showNames:Bool) -> (String,String) {
        let wording=EngineResetEventWording(english:english),title=quotaResetText(name:name,english:english,showNames:showNames).0
        guard showNames else {
            let at=wording.time(since,now:now)
            return (title,english ? "One of your accounts has reset since \(at)." : "有账号 \(at) 起已重置。")
        }
        return (title,name+(english ? ": " : "：")+wording.title(event,arrivedAt:since,now:now)+(english ? "." : "。"))
    }
    /// Authorization is the system's current state; this never requests permission (Settings' opt-in does that).
    private func authorizeDelivery() async -> Bool {
        if deliveryOverride != nil || kindDeliveryOverride != nil { consumer.observeAuthorization(.authorized); return true }
        guard deliverToSystem else { return false }
        let authorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        consumer.observeAuthorization(authorization == .authorized ? .authorized : authorization == .provisional ? .provisional : .denied)
        return true
    }
    /// The quota kind's admission; the official kind has its own above, for its event identity.
    private func deliver(_ notice:SettingsNotice,member:EngineAccountMember,identifier:String,stillCurrent:@MainActor () -> Bool,
                         text:(Bool,Bool) -> (String,String)) async {
        guard let composition,stillCurrent(),await authorizeDelivery() else { return }
        let snapshot=await settings.snapshot()
        let now=composition.currentDate()
        guard stillCurrent(),consumer.delivery(for:notice,snapshot:snapshot,now:now) != nil else { return }
        let (title,body)=text(snapshot.preferences.language == .english,snapshot.preferences.showProjectNames)
        await send(notice,identifier:identifier,snapshot:snapshot,now:now,title:title,body:body,member:member)
    }
    /// One delivery and ledger path for every kind.
    private func send(_ notice:SettingsNotice,identifier:String,snapshot:SettingsSnapshot,now:Date,title:String,body:String,
                      member: EngineAccountMember?) async {
        // A row-wide confirmation or an account without a durable identity opens the overview.
        let target = member.flatMap { $0.isStable && ($0.subscriptionRef != nil || $0.account.accountLocator != nil) ? $0 : nil }
        let content = EngineDesktopNotifier.content(title: title, body: body, form: .deck,
                                                    subscription: target?.id ?? "", locator: target?.account.accountLocator ?? "")
        contentObserver?(content)
        bodyObserver?(body)
        do {
            if let kindDeliveryOverride { try await kindDeliveryOverride(notice.kind,notice.episodeID) }
            else if let deliveryOverride { try await deliveryOverride(notice.episodeID,title) }
            else {
                try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:identifier,content:content,trigger:nil))
            }
        } catch { return }
        consumer.recordAccepted(notice, snapshot: snapshot, now: now)
        do {
            try FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let saved = SavedLedger(official: consumer.policy.ledger, previous: previousPolicy?.ledger)
            try JSONEncoder().encode(saved).write(to: cacheURL, options: .atomic)
        } catch {
            Self.logger.error("Could not persist the reset notification ledger: \(error.localizedDescription, privacy: .private)")
        }
    }
}
