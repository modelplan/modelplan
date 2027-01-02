// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanWire

public enum EngineRowsEventState:Equatable,Sendable {
    /// The producer did not supply the optional field.
    case absentFromSchema
    case available([EngineResetEvent])
}

/// The engine's answer for one account and one direct-reset event (`resetArrivalsV1`, #3494). The app never decides it.
public enum EngineResetArrival: Equatable, Sendable {
    /// The account's long period restarted ahead of its schedule. It says nothing about other accounts.
    case arrived(since: Date)
    case notArrived
    case cannotTell
}
public struct EngineResetSourceLink: Equatable, Sendable {
    public let kind: String, url: URL
}
public struct EngineResetEvent:Equatable,Sendable {
    public let id:String, rowID:String, provider:String
    public let status:String, publishedAt:Date, expiresAt:Date
    public let planIDs:[String]?
    public let confirms:String?
    public let sourceLinks: [EngineResetSourceLink]
    public let scheduledFrom: Date?, scheduledThrough: Date?
    public let schedulePrecision: String?
    /// D166: "reset_credit" (banked resets issued) or "direct_reset" (an older producer sends no kind).
    public let kind: String
    /// Confirmed events: when it was confirmed; nil from an older producer (then publishedAt stands in).
    public let confirmedAt: Date?
    /// "published", "observed" or "firstSeen" (an upper bound: the CLI first read it already confirmed).
    public let confirmedAtBasis: String?
    /// The engine's answers, keyed by subscription ref.
    public let arrivals: [String: EngineResetArrival]
    public var isResetCredit: Bool { kind == "reset_credit" }
    public init(id:String,rowID:String,provider:String,status:String,publishedAt:Date,expiresAt:Date,planIDs:[String]?,confirms:String?,sourceLinks:[EngineResetSourceLink]=[],scheduledFrom:Date?=nil,scheduledThrough:Date?=nil,schedulePrecision:String?=nil,kind:String="direct_reset",confirmedAt:Date?=nil,confirmedAtBasis:String?=nil,arrivals:[String:EngineResetArrival]=[:]) {
        self.id=id;self.rowID=rowID;self.provider=provider;self.status=status
        self.publishedAt=publishedAt;self.expiresAt=expiresAt;self.planIDs=planIDs;self.confirms=confirms
        self.sourceLinks=sourceLinks;self.scheduledFrom=scheduledFrom;self.scheduledThrough=scheduledThrough;self.schedulePrecision=schedulePrecision
        self.kind=kind;self.confirmedAt=confirmedAt;self.confirmedAtBasis=confirmedAtBasis;self.arrivals=arrivals
    }
}

/// Projects only explicit wire events; quota readings never create notices.
public enum EngineRowsEventDecoder {
    static func isHTTPSSourceURL(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && url.host?.isEmpty == false &&
            url.user == nil && url.password == nil && url.port == nil &&
            url.query == nil && url.fragment == nil
    }

    public static func decode(_ rows:WireRowsSnapshot?) -> EngineRowsEventState {
        guard let events=rows?.projection.resetEvents else { return .absentFromSchema }
        let rowIDs=Set(rows?.projection.rows.map(\.id) ?? [])
        func date(_ timestamp:WireTimestamp) -> Date? {
            let formatter=ISO8601DateFormatter(); formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
            return formatter.date(from:timestamp.rawValue) ?? ISO8601DateFormatter().date(from:timestamp.rawValue)
        }
        var seen=Set<String>()
        let decoded=events.compactMap { event -> EngineResetEvent? in
            guard event.version == 1, event.status.isKnown, rowIDs.contains(event.rowId),
                  let published=date(event.publishedAt), let expires=date(event.expiresAt), published < expires else { return nil }
            if event.status == .confirmed && (event.confirms?.isEmpty ?? true) { return nil }
            guard seen.insert(event.rowId+"#"+event.id+"#"+event.status.rawValue).inserted else { return nil }
            var sourceLinks = [EngineResetSourceLink](), seenURLs = Set<URL>()
            if event.source.kind == "publication" {
                func appendLink(kind: String, raw: String) {
                    guard sourceLinks.count < 8, raw.utf8.count <= 2048,
                          let url = URL(string: raw), isHTTPSSourceURL(url), seenURLs.insert(url).inserted else { return }
                    sourceLinks.append(.init(kind: kind, url: url))
                }
                for link in (event.source.links ?? []).prefix(8) where ["aihot", "official", "original"].contains(link.type) {
                    appendLink(kind: link.type, raw: link.url)
                }
                if let url = event.source.url { appendLink(kind: "publication", raw: url) }
            }
            let from = event.schedule.flatMap { date($0.from) }, through = event.schedule.flatMap { date($0.through) }
            let scheduled: Bool
            if let from, let through, let precision = event.schedule?.precision {
                scheduled = from <= through && ["window", "date", "approximate", "deadline"].contains(precision)
            } else { scheduled = false }
            let kind = event.kind?.rawValue == "reset_credit" ? "reset_credit" : "direct_reset"
            // A confirmation time is kept only on a confirmed event and never after its expiry.
            let confirmedAt = event.status == .confirmed ? event.confirmedAt.flatMap { date($0) }.flatMap { $0 < expires ? $0 : nil } : nil
            let basis = confirmedAt == nil ? nil : event.confirmedAtBasis.map(\.rawValue)
            var arrivals: [String: EngineResetArrival] = [:]
            for entry in event.arrivals ?? [] {
                switch entry.state {
                case .arrived:
                    if let since = entry.arrivedAt.flatMap({ date($0) }) { arrivals[entry.subscriptionRef] = .arrived(since: since) }
                case .notArrived: arrivals[entry.subscriptionRef] = .notArrived
                case .cannotTell, .unknown: break
                }
            }
            return .init(id:event.id,rowID:event.rowId,provider:event.provider,status:event.status.rawValue,
                         publishedAt:published,expiresAt:expires,planIDs:event.planIds,confirms:event.confirms,
                         sourceLinks:sourceLinks,scheduledFrom:scheduled ? from:nil,scheduledThrough:scheduled ? through:nil,schedulePrecision:scheduled ? event.schedule?.precision:nil,
                         kind:kind,confirmedAt:confirmedAt,confirmedAtBasis:basis,arrivals:arrivals)
        }
        return .available(decoded)
    }
}

extension EngineResetEvent {
    /// The news-clock id and anchor of this event at `now` (b8-owner-65: an announcement's due phase).
    public func newsIdentity(at now: Date) -> (id: String, anchor: Date) {
        DockNewsClock.identity(eventID: id, status: status, publishedAt: publishedAt, confirmedAt: confirmedAt,
                               scheduledThrough: scheduledThrough, at: now)
    }
    /// b8-owner-65: when an announced direct reset is scheduled, for the card's "接下来" block; nil for a reset credit,
    /// a confirmed event, a date-only schedule (the calendar shows it all day) or no schedule. A deadline is its own
    /// time ("before"); a window starts at its start; an approximate time is its middle.
    public var scheduledResetFact: DockNextFact? {
        guard status == "announced", !isResetCredit, let from = scheduledFrom, let through = scheduledThrough,
              let precision = schedulePrecision, from <= through else { return nil }
        switch precision {
        case "deadline": return DockNextFact(kind: .officialReset, at: through, byDeadline: true)
        case "window": return DockNextFact(kind: .officialReset, at: from)
        case "approximate": return DockNextFact(kind: .officialReset, at: from.addingTimeInterval(through.timeIntervalSince(from) / 2))
        default: return nil
        }
    }
}

extension EngineResetEvent {
    /// Reset lifecycle (design-audit-1202; the cockpit's NEWS_PENDING_RETIRE_MS and NEWS_UNDATED_RETIRE_MS): a dated
    /// announcement is kept 24 h past the end of its window (awaiting confirmation), an undated one 48 h after publication.
    public static let pendingRetention: TimeInterval = 24 * 3600
    public static let undatedRetention: TimeInterval = 48 * 3600
    var pendingDeadline: Date? {
        guard status == "announced" else { return nil }
        // A10: a date-only window ends with that whole day (a date makes no midnight), as the cockpit's pendingBound.
        if let through = scheduledThrough {
            let end = schedulePrecision == "date" ? through.addingTimeInterval(24 * 3600) : through
            return end.addingTimeInterval(Self.pendingRetention)
        }
        return publishedAt.addingTimeInterval(Self.undatedRetention)
    }
    public func pendingRetired(at now: Date) -> Bool {
        pendingDeadline.map { now >= $0 } ?? false
    }
}

extension EngineResetEvent {
    /// What the engine says for this account. A banked reset has no arrival, and an answer the engine did not give (an
    /// older engine, an account it cannot name, a state this build does not know) is "cannot tell", never "not arrived".
    public func arrival(for account: RowsAccount) -> EngineResetArrival {
        guard !isResetCredit, let ref = account.subscriptionRef else { return .cannotTell }
        return arrivals[ref] ?? .cannotTell
    }
    public var hasArrival: Bool { arrivals.values.contains { if case .arrived = $0 { return true } else { return false } } }
    public func arrivedAt(for account: RowsAccount) -> Date? {
        if case .arrived(let since) = arrival(for: account) { return since }
        return nil
    }
}
