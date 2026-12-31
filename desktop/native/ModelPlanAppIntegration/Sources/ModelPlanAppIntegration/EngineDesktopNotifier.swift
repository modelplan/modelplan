// SPDX-License-Identifier: MIT
import Foundation
import UserNotifications
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// Reconciles the engine's consent-fenced active set with macOS.
@MainActor final class EngineDesktopNotifier: NSObject, EngineStoreSink, UNUserNotificationCenterDelegate {
    private let client: any EngineClient
    private let center: UNUserNotificationCenter?
    private let now: @MainActor () -> Date
    private let open: @MainActor (WireDesktopNoticeForm, String, String?) -> Void
    private var snapshot: EngineStoreSnapshot?
    private var settings: SettingsPreferences?
    private var sentPolicy: WireDesktopNoticeSettings?
    private var sentSession: String?
    private var submitted: Set<String> = []
    private var policyTask: Task<Void, Never>?
    private var deliveryTask: Task<Void, Never>?
    private var expiryTask: Task<Void, Never>?
    /// Stands in for macOS delivery in checks, for every kind.
    var deliveryOverride: (@MainActor (String) async throws -> Void)?

    init(client: any EngineClient, live: Bool, now: @escaping @MainActor () -> Date,
         open: @escaping @MainActor (WireDesktopNoticeForm, String, String?) -> Void) {
        self.client = client
        center = live && Bundle.main.bundleURL.pathExtension == "app" ? .current() : nil
        self.now = now
        self.open = open
        super.init()
        center?.delegate = self
    }

    func clearPrivateViews(_ invalidation: EngineInvalidation) { clear() }

    func clear() {
        snapshot = nil
        deliveryTask?.cancel()
        expiryTask?.cancel()
        expiryTask = nil
        reconcile([])
    }

    func update(_ preferences: SettingsPreferences) {
        settings = preferences
        reconsider()
    }

    func apply(_ snapshot: EngineStoreSnapshot) {
        self.snapshot = snapshot
        reconsider()
    }

    private func reconsider() {
        expiryTask?.cancel()
        expiryTask = nil
        guard center != nil || deliveryOverride != nil, let settings,
              let snapshot, let delivery = snapshot.delivery, client.isCurrent(delivery) else {
            reconcile([])
            return
        }
        let rows = snapshot.rows?.projection.rows ?? []
        let hidden = settings.subscriptions.hiddenIDs
        let hiddenRefs = Set(hidden.filter(Self.verifiedRef)).union(rows.flatMap { row in
            hidden.contains(row.id) ? row.accounts.compactMap(\.subscriptionRef) : []
        })
        let preferences = settings.notifications
        guard let policy = try? WireDesktopNoticeSettings(enabled: preferences.optedIn && hiddenRefs.count <= 256,
            forecast: Self.sends(.forecast, preferences), expiring: Self.sends(.expiring, preferences),
            stale: Self.sends(.stale, preferences), hiddenSubscriptions: Array(hiddenRefs.sorted().prefix(256))) else { reconcile([]); return }
        if policyTask == nil, sentSession != delivery.sessionID || !policyMatches(policy) {
            send(policy, for: delivery)
        }

        let visible = Set(rows.flatMap { $0.accounts.compactMap(\.subscriptionRef) }).subtracting(hiddenRefs)
        let notices = (snapshot.rows?.projection.desktopNotices ?? []).filter { notice in
            guard policy.enabled, visible.contains(notice.subscriptionRef),
                  let kind = NotificationKind(rawValue: notice.kind.rawValue), Self.sends(kind, preferences) else { return false }
            return notice.expiresAt.map { Self.date($0).map { now() < $0 } ?? false } ?? true
        }
        reconcile(Set(notices.map(\.id)))
        if let expires = notices.compactMap({ $0.expiresAt.flatMap(Self.date) }).min() {
            let delay = min(60, max(0, expires.timeIntervalSince(now())))
            expiryTask = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                self?.reconsider()
            }
        }
        guard deliveryTask == nil, notices.contains(where: { !submitted.contains($0.id) }) else { return }
        deliveryTask = Task { @MainActor [weak self] in
            await self?.deliver(notices, expected: delivery, sequence: snapshot.rows?.sequence, preferences: settings)
        }
    }

    /// ALR-52: a kind v1 does not send is never asked for or delivered, whatever the saved preference
    /// holds or the engine offers.
    private static func sends(_ kind: NotificationKind, _ preferences: NotificationPreferences) -> Bool {
        NotificationKind.delivered.contains(kind) && preferences.kinds.contains(kind)
    }

    private func policyMatches(_ policy: WireDesktopNoticeSettings) -> Bool {
        guard let sentPolicy else { return false }
        return policy.enabled == sentPolicy.enabled && policy.forecast == sentPolicy.forecast &&
            policy.expiring == sentPolicy.expiring && policy.stale == sentPolicy.stale &&
            policy.hiddenSubscriptions == sentPolicy.hiddenSubscriptions
    }

    private func send(_ policy: WireDesktopNoticeSettings, for delivery: EngineDeliveryContext) {
        sentSession = delivery.sessionID
        sentPolicy = policy
        policyTask = Task { @MainActor [weak self] in
            guard let self else { return }
            if await client.supportsCapability("desktopNoticesV1") {
                do {
                    try await client.configureDesktopNotices(policy, in: delivery)
                } catch {
                    // A context change can invalidate an in-flight write. Retry with current settings.
                    sentPolicy = nil
                    try? await Task.sleep(for: .seconds(2))
                }
            }
            policyTask = nil
            reconsider()
        }
    }

    private func reconcile(_ currentIDs: Set<String>) {
        let removed = Array(submitted.subtracting(currentIDs))
        guard !removed.isEmpty else { return }
        center?.removePendingNotificationRequests(withIdentifiers: removed)
        center?.removeDeliveredNotifications(withIdentifiers: removed)
        submitted.subtract(removed)
    }

    private func deliver(_ notices: [WireDesktopNotice], expected: EngineDeliveryContext,
                         sequence: UInt64?, preferences: SettingsPreferences) async {
        defer {
            deliveryTask = nil
            if snapshot?.delivery != expected || snapshot?.rows?.sequence != sequence || settings?.notifications != preferences.notifications {
                reconsider()
            }
        }
        let authorization = await center?.notificationSettings().authorizationStatus
        guard deliveryOverride != nil || authorization == .authorized || authorization == .provisional else { return }
        for notice in notices where !submitted.contains(notice.id) {
            guard eligible(notice, expected: expected) else { continue }
            if let deliveryOverride {
                do { try await deliveryOverride(notice.id); submitted.insert(notice.id) } catch {}
            } else if let center, let content = Self.content(notice, language: settings?.language ?? preferences.language) {
                do {
                    try await center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
                    submitted.insert(notice.id)
                } catch {}
            }
            if !eligible(notice, expected: expected) {
                center?.removePendingNotificationRequests(withIdentifiers: [notice.id])
                center?.removeDeliveredNotifications(withIdentifiers: [notice.id])
                // Remember a completed submission across a newer snapshot of the same episode.
            }
        }
    }

    private func eligible(_ notice: WireDesktopNotice, expected: EngineDeliveryContext) -> Bool {
        guard !Task.isCancelled, let snapshot, snapshot.delivery == expected, client.isCurrent(expected),
              let settings, settings.notifications.optedIn,
              let kind = NotificationKind(rawValue: notice.kind.rawValue), Self.sends(kind, settings.notifications),
              let projection = snapshot.rows?.projection,
              !settings.subscriptions.hiddenIDs.contains(notice.subscriptionRef),
              projection.rows.contains(where: { row in
                  !settings.subscriptions.hiddenIDs.contains(row.id) &&
                      row.accounts.contains(where: { $0.subscriptionRef == notice.subscriptionRef })
              }),
              let active = projection.desktopNotices?.first(where: { $0.id == notice.id }) else { return false }
        return active.expiresAt.map { Self.date($0).map { now() < $0 } ?? false } ?? true
    }

    private static func verifiedRef(_ value: String) -> Bool {
        value.utf8.count == 16 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private static func date(_ timestamp: WireTimestamp) -> Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: timestamp.rawValue) ?? ISO8601DateFormatter().date(from: timestamp.rawValue)
    }

    static func content(_ notice: WireDesktopNotice, language: SettingsLanguage) -> UNMutableNotificationContent? {
        let english = language == .english
        let title: String
        switch notice.kind {
        case .forecast: title = english ? "May run out before reset" : "可能撑不到重置"
        case .expiring: title = english ? "Extra reset expiring" : "额外重置即将过期"
        case .stale: title = english ? "Data stopped updating" : "数据停止更新"
        case .unknown: return nil
        }
        var body = english ? notice.text.en : notice.text.zh
        let locale = Locale.current
        if let used = notice.usedPercent {
            body = body.replacingOccurrences(of: "{usedPercent}", with: used.formatted(.number.precision(.fractionLength(0...1)).locale(locale)))
        }
        if let days = notice.daysBegun {
            body = body.replacingOccurrences(of: "{daysBegun}", with: days.formatted(.number.locale(locale)))
        }
        if let time = notice.runsOutAt.flatMap(date) {
            body = body.replacingOccurrences(of: "{runsOutAt}", with: time.formatted(.dateTime.month().day().hour().minute().locale(locale)))
        }
        guard !body.contains("{") else { return nil }
        return content(title: title, body: body, form: notice.form, subscription: notice.subscriptionRef)
    }

    static func content(title: String, body: String, form: WireDesktopNoticeForm,
                        subscription: String, locator: String? = nil) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.userInfo = ["modelplanNoticeForm": form.rawValue, "subscription": subscription]
        if let locator { content.userInfo["accountLocator"] = locator }
        return content
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        Self.presentationOptions(for: notification.request.content)
    }

    nonisolated static func presentationOptions(for content: UNNotificationContent) -> UNNotificationPresentationOptions {
        content.userInfo["modelplanNoticeForm"] == nil ? [] : [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await receive(actionIdentifier: response.actionIdentifier, userInfo: response.notification.request.content.userInfo)
    }

    /// The click routing, apart from the delegate so checks can drive it: `UNNotificationResponse` has no initializer.
    nonisolated func receive(actionIdentifier: String, userInfo info: [AnyHashable: Any]) async {
        guard actionIdentifier == UNNotificationDefaultActionIdentifier,
              let rawForm = info["modelplanNoticeForm"] as? String,
              let ref = info["subscription"] as? String else { return }
        let form = WireDesktopNoticeForm(rawValue: rawForm)
        guard form.isKnown else { return }
        let locator = info["accountLocator"] as? String
        guard info["accountLocator"] == nil || locator != nil else { return }
        await open(form, ref, locator)
    }
}
