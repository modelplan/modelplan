// SPDX-License-Identifier: MIT
import Foundation

public enum DockDataState: Equatable, Sendable { case fresh, stale, unavailable, loading }
public enum DockAlertSeverity: Int, Codable, Comparable, Sendable {
    case none, warning, critical
    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
}
public struct DockForecastSignal: Sendable {
    public let windowID: String
    public let validUntil: Date
    public init(windowID: String, validUntil: Date) { self.windowID = windowID; self.validUntil = validUntil }
}
public struct DockResetSignal: Sendable {
    public enum Status: Sendable { case announced, confirmed }
    /// D166: banked resets issued (a reset credit) or a direct limit reset. Same dot rules; the card words differ.
    public enum Kind: Sendable { case resetCredit, directReset }
    /// D166 PR 1: a confirmation's dot stays this long after the confirmation, within the event's own expiry
    /// and never past `confirmedDotHardCap`. A presence-based lifetime replaces the wall-clock one in PR 2 by
    /// setting `confirmedDotUntil`; the projection reads only that bound.
    public static let confirmedDotLifetime: TimeInterval = 3 * 3600
    public static let confirmedDotHardCap: TimeInterval = 24 * 3600
    public var id: String, status: Status
    public var kind: Kind = .directReset
    public var announcedAt: Date?, confirmedAt: Date?, scheduledThrough: Date?
    public var expiresAt: Date?
    /// Overrides the wall-clock dot lifetime (PR 2: presence-counted); still capped by `confirmedDotHardCap`.
    public var confirmedDotUntil: Date?
    /// A restarted local reading clears a direct limit reset's dot. A banked reset (`.resetCredit`) never restarts a
    /// window: it only adds to the reserve, so a reading is never evidence for it (D466, DOCK-3.7-03).
    public var restartedReading = false
    /// D466 / DOCK-3.7-05: false once the shared news clock (`DockNewsClock`) retired this event: 30 minutes after a
    /// look, 3 present hours, or 24 hours. The provider sets it from the clock on every refresh.
    public var newsLive = true
    /// The news-clock id of this event now (`DockNewsClock.identity`): `<id>~due` for an announcement in its due phase.
    public var newsID: String?
    /// The news-clock key of this event and status.
    public var newsKey: String { DockNewsClock.key(eventID: newsID ?? id, status: status == .confirmed ? "confirmed" : "announced") }
    /// Whether a restarted reading retires the dot: only for a direct reset.
    public var readingRetiresDot: Bool { kind == .directReset && restartedReading }
    /// The last moment the confirmed dot may show, or nil without a confirmation time.
    public var confirmedDotEnd: Date? {
        guard let at = confirmedAt else { return nil }
        let cap = at.addingTimeInterval(Self.confirmedDotHardCap)
        return min(confirmedDotUntil ?? at.addingTimeInterval(Self.confirmedDotLifetime), cap)
    }
    public init(id: String, status: Status, announcedAt: Date? = nil, confirmedAt: Date? = nil, scheduledThrough: Date? = nil, expiresAt:Date? = nil) {
        self.id = id; self.status = status; self.announcedAt = announcedAt
        self.confirmedAt = confirmedAt; self.scheduledThrough = scheduledThrough; self.expiresAt=expiresAt
    }
}
public struct DockResetCardSignal: Sendable {
    public let id: String
    public let expiresAt: Date
    public init(id: String, expiresAt: Date) { self.id = id; self.expiresAt = expiresAt }
}
/// A validated display projection supplied by the data owner; never a second CLI reader/scorer.
public struct DockSubscriptionSignal: Sendable {
    public var id: String
    public var dataState: DockDataState = .unavailable
    public var alert: DockAlertSeverity = .none
    public var forecast: DockForecastSignal?
    public var reset: DockResetSignal?
    public var cards: [DockResetCardSignal] = []
    public var drawingCredits = false, creditsKnown = false, exhaustedQuotaObserved = false
    public init(id: String) { self.id = id }
}
public enum DockNoticeKind: Int, Codable, Hashable, Sendable {
    case forecast, resetAnnounced, resetConfirmed, cardsExpiring, credits
}
public struct DockNoticeKey: Hashable, Sendable {
    public let subscriptionID: String
    public let kind: DockNoticeKind
    public let sourceIDs: [String]
}
public struct DockNotice: Equatable, Sendable {
    public enum Tone: Equatable, Hashable, Sendable { case amber, blue, green, white }
    public enum Shape: Equatable, Sendable { case solid, hollow }
    public let key: DockNoticeKey
    public let tone: Tone
    public let shape: Shape
    /// D166/D428: true only for a reset_credit event; a direct reset, and a legacy event with no kind, stay false.
    public var banked = false
    public var rank: Int {
        switch key.kind {
        case .forecast, .cardsExpiring: return 0
        case .resetAnnounced: return 1
        case .resetConfirmed: return 2
        case .credits: return 3
        }
    }
}
/// D166: the reset dot colours await the owner's choice. Flip `DockNotice.resetPalette` to switch every
/// surface (Dock face, strip, menu indicator); shapes stay hollow = announced, solid = confirmed.
public enum DockResetPalette: Sendable { case blue, amberGreen }
extension DockNotice {
    public static let resetPalette: DockResetPalette = .blue
    public static var resetAnnouncedTone: Tone { resetPalette == .blue ? .blue : .amber }
    public static var resetConfirmedTone: Tone { resetPalette == .blue ? .blue : .green }
}
public enum DockNoticeProjection {
    public static func candidates(for signal: DockSubscriptionSignal, at now: Date) -> [DockNotice] {
        guard !signal.id.isEmpty, now.timeIntervalSinceReferenceDate.isFinite else { return [] }
        var notices = [DockNotice]()
        func append(_ kind: DockNoticeKind, _ ids: [String], _ tone: DockNotice.Tone, _ shape: DockNotice.Shape = .solid, banked: Bool = false) {
            notices.append(DockNotice(key: DockNoticeKey(subscriptionID: signal.id, kind: kind, sourceIDs: ids), tone: tone, shape: shape, banked: banked))
        }
        // D466: one dot meaning, blue = new reset news (hollow announced, solid confirmed). The amber forecast and
        // reserve-expiry dots and the white credits dot are gone: the ring/number colour, the card's reserve line and the
        // 0% red ring with "扣点中" already say those. The signal fields stay (the card and the alert rule read them).
        if let reset = signal.reset, reset.newsLive, !reset.id.isEmpty, reset.expiresAt.map({$0.timeIntervalSinceReferenceDate.isFinite && $0 > now}) ?? true {
            switch reset.status {
            case .announced:
                let until = reset.scheduledThrough ?? reset.announcedAt?.addingTimeInterval(48*3600)
                let observed = reset.announcedAt.map { $0 <= now } ?? (reset.scheduledThrough != nil)
                if observed, let until, until > now { append(.resetAnnounced, [reset.id], DockNotice.resetAnnouncedTone, .hollow, banked: reset.kind == .resetCredit) }
            case .confirmed:
                if !reset.readingRetiresDot, let at = reset.confirmedAt, at <= now, let end = reset.confirmedDotEnd, now < end {
                    append(.resetConfirmed, [reset.id], DockNotice.resetConfirmedTone)
                }
            }
        }
        return notices
    }
    public static func selected(for signal: DockSubscriptionSignal, at now: Date) -> DockNotice? { candidates(for: signal, at: now).min { $0.rank < $1.rank } }
}
public struct DockSliverSegment: Equatable, Sendable {
    public let subscriptionID: String, stationID: String
    public let severity: DockAlertSeverity
}
public struct DockSliverDot: Equatable, Sendable {
    public let stationID: String
    public let notice: DockNotice
}
public struct DockAttentionProjection: Sendable {
    public enum Base: Sendable { case neutral }
    public let base = Base.neutral
    public let segments: [DockSliverSegment]
    public let dots: [DockSliverDot]
    public let menuNotice: DockNotice?
}
public enum DockNoticeSurface: Hashable, Sendable { case sliver, dock, menu }

/// Tracks semantic acknowledgements only. Renderers decide positions/colours, and explicitly consume first appearance.
public struct DockAttentionState: Sendable {
    private var sliverAcknowledgements = Set<DockNoticeKey>(), menuAcknowledgements = Set<DockNoticeKey>()
    private var appeared: [DockNoticeSurface: Set<DockNoticeKey>] = [:]
    private var activeKeys = Set<DockNoticeKey>()
    public init() {}
    public var retainedKeyCount: Int { sliverAcknowledgements.count + menuAcknowledgements.count + appeared.values.reduce(0) { $0+$1.count } }
    private mutating func reconcile(_ signals: [DockSubscriptionSignal], at now: Date) throws {
        guard now.timeIntervalSinceReferenceDate.isFinite else { throw DockLogicError.invalidTime }
        let ids = signals.map(\.id)
        guard !ids.contains(""), Set(ids).count == ids.count else { throw DockLogicError.invalidCatalogue }
        activeKeys = Set(signals.flatMap { DockNoticeProjection.candidates(for: $0, at: now).map(\.key) })
        // Preserve acknowledgements across a transient stale/unavailable read, but never display that data.
        // Retention uses the original deadlines; expiration/removal still retires every retained key.
        let retainedKeys = Set(signals.flatMap { signal -> [DockNoticeKey] in
            var lastEvidence = signal; lastEvidence.dataState = .fresh
            return DockNoticeProjection.candidates(for: lastEvidence, at: now).map(\.key)
        })
        sliverAcknowledgements.formIntersection(retainedKeys); menuAcknowledgements.formIntersection(retainedKeys)
        for surface in Array(appeared.keys) { appeared[surface]?.formIntersection(retainedKeys) }
    }
    public mutating func acknowledgeDockOpen(_ signals: [DockSubscriptionSignal], at now: Date) throws {
        try reconcile(signals, at: now)
        for s in signals {
            if let notice = DockNoticeProjection.selected(for: s, at: now) {
                sliverAcknowledgements.insert(notice.key)
                menuAcknowledgements.insert(notice.key)
            }
        }
    }
    /// Master spec §5.1 / §3.3 (D474): the pointer dots (menu bar, sliver) clear on the first LOOK at the item, the same
    /// look the news clock records (a card that shows it, the cockpit page drawing it or its alert list). `looked` are the
    /// news keys (`DockResetSignal.newsKey`) the clock has a first look for. Revealing the widget is not a look.
    public mutating func acknowledgeLooked(_ signals: [DockSubscriptionSignal], looked: (String) -> Bool, at now: Date) throws {
        try reconcile(signals, at: now)
        for s in signals {
            guard let key = s.reset?.newsKey, looked(key), let notice = DockNoticeProjection.selected(for: s, at: now) else { continue }
            sliverAcknowledgements.insert(notice.key)
            menuAcknowledgements.insert(notice.key)
        }
    }
    public mutating func acknowledgeCockpitOpen(_ signals: [DockSubscriptionSignal], at now: Date) throws {
        try reconcile(signals, at: now)
        for s in signals { if let n = DockNoticeProjection.selected(for: s, at: now) { menuAcknowledgements.insert(n.key) } }
    }
    public mutating func firstAppearance(of key: DockNoticeKey, on surface: DockNoticeSurface) -> Bool {
        guard activeKeys.contains(key) else { return false }
        return appeared[surface, default: []].insert(key).inserted
    }
    /// stationBySubscription is provided by frozen geometry. Several overflow subscriptions may share one station.
    public mutating func project(_ signals: [DockSubscriptionSignal], stationBySubscription stations: [String: String], sliverAlerts: Bool = true, at now: Date) throws -> DockAttentionProjection {
        try reconcile(signals, at: now)
        var segments = [DockSliverSegment](), dots = [DockSliverDot](), menu: DockNotice?
        for s in signals {
            if sliverAlerts, s.dataState == .fresh, s.alert > .none, let station = stations[s.id] {
                segments.append(DockSliverSegment(subscriptionID: s.id, stationID: station, severity: s.alert))
            }
            if let n = DockNoticeProjection.selected(for: s, at: now) {
                if !sliverAcknowledgements.contains(n.key), let station = stations[s.id] { dots.append(DockSliverDot(stationID: station, notice: n)) }
                if !menuAcknowledgements.contains(n.key), menu == nil || n.rank < menu!.rank { menu = n }
            }
        }
        return DockAttentionProjection(segments: segments, dots: dots, menuNotice: menu)
    }
}
