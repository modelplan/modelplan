// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import CoreText
import ModelPlanEngineStore
import ModelPlanDock
import ModelPlanWire
import ModelPlanSettings

/// Scheduling facts only; this type does not determine retained-value policy.
public enum EngineRecomputeDeadline: Equatable, Sendable {
    case scheduled(Date, hasUnknownDeadline: Bool)
    case unknown
    case none
}

/// An admitted window fact scoped to the same member key and projection. A
/// fallback member key is not a verified subscription identity. This does not
/// change the row's aggregate stale state or authorize cross-snapshot caching.
public struct EngineVerifiedWindow: Equatable, Sendable {
    public let memberID: String
    public let windowID: String
    public let remainingPercent: Double
    public let resetsAt: Date?
    public let issuedAt: Date
    public let until: Date
    /// A snapshot/generation token must additionally be checked by the host.
    public func isValid(memberID: String, windowID: String, at now: Date) -> Bool {
        now.timeIntervalSinceReferenceDate.isFinite && memberID == self.memberID && windowID == self.windowID && now >= issuedAt && now < until
    }
}

/// DOCK-3.2-50 / DOCK-3.3-09 (amended, D290 item 9): an earlier reading of one stable member, kept after its refresh
/// did not land. It is never a proof of currency: the host shows it only for a stale member, only until `until` (the
/// window's reset), and dims it an hour after `observedAt`. A retained window never alerts.
public struct EngineRetainedWindow: Equatable, Sendable {
    public let memberID: String
    public let windowID: String
    public let remainingPercent: Double
    public let resetsAt: Date?
    public let observedAt: Date
    public let until: Date
}

/// The content and scheduling facts from one synchronous Provider pass.
/// Host-owned snapshot tokens are still required to fence later callbacks.
public struct EngineContentAndDeadline: Sendable {
    public let content: DockContent
    public let deadline: EngineRecomputeDeadline
    public let verifiedWindows: [EngineVerifiedWindow]
    /// Kept readings from the same pass (WP-15); separate from `verifiedWindows`, which stay current-only.
    public var retainedWindows: [EngineRetainedWindow] = []
}

/// AUD-10: the producer's published peaks as the card's windows. A peak whose status is not "confirmed" (unverified plan
/// applicability or extra conditions) is tentative, the cockpit calendar's rule, so the card never presents it as definite.
enum EngineDockPeaks {
    /// Peak rows use provider aliases, including aliases that are not history sources.
    static func key(_ id: String) -> String {
        var value = id
        for prefix in ["native:", "codexbar:"] where value.hasPrefix(prefix) { value = String(value.dropFirst(prefix.count)) }
        return GeneratedProviders.catalogue.providers.first { $0.aliases.contains(value) }?.id ?? value
    }
    /// One member's published peak windows and whether its plan has peak rules at all (a declared plan, or ZCode / GLM, whose
    /// provider-wide windows apply to a subscription the tool read itself, D328): such a card says "Off-peak" / "In peak".
    static func forMember(rowID: String, wire: [WireCockpitPeak]) -> (windows: [DockPeakWindow], hasRules: Bool) {
        let id = key(rowID)
        let mine = wire.filter { key($0.rowId) == id }
        let scheduled = GeneratedProviders.catalogue.provider(id: id)?.native?.peakSchedule == true
        return (windows(mine), !mine.isEmpty || rowID.hasPrefix("declared:") || scheduled)
    }
    static func windows(_ peaks: [WireCockpitPeak]) -> [DockPeakWindow] {
        peaks.compactMap { peak in
            guard let from = EngineResetTimestampContract.date(peak.startsAt) else { return nil }
            let to = EngineResetTimestampContract.date(peak.endsAt)
            if let to, to <= from { return nil }
            return DockPeakWindow(from: from, to: to, tentative: peak.status != "confirmed")
        }
    }
}

/// The merged generated row decoder rejects malformed non-null reset timestamps
/// as an invalid row. There is no runtime override for this decoder contract.
enum EngineResetTimestampContract {
    enum Assurance: Equatable { case unverified, malformedNonNullRejected }
    static let activeAssurance: Assurance = .malformedNonNullRejected

    static func date(_ stamp: WireTimestamp?) -> Date? {
        guard let stamp else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: stamp.rawValue) ?? ISO8601DateFormatter().date(from: stamp.rawValue)
    }

    /// Null is admissible only under the strict decoder and when the remaining
    /// independent window and account deadlines agree.
    static func bound(account: Date, window: Date, reset: Date?, assurance: Assurance) -> Date? {
        guard account.timeIntervalSinceReferenceDate.isFinite, window.timeIntervalSinceReferenceDate.isFinite else { return nil }
        if let reset {
            guard reset.timeIntervalSinceReferenceDate.isFinite, window == min(account, reset) else { return nil }
            return window
        }
        guard assurance == .malformedNonNullRejected, window == account else { return nil }
        return window
    }
}

/// Reads only already-admitted rows. The consumer must recompute after each
/// replacement or invalidation and use its own snapshot token to cancel timers.
private extension RowsWindow {
    var isMonthlyUsage: Bool {
        role == .monthly && limitKey == "credits" && remainingPercent == nil &&
            usedCredits.map { $0.isFinite && $0 >= 0 } == true
    }
}

public enum EngineDeadlineFacts {
    public static func evaluate(rows: [RowsRow], events: [EngineResetEvent] = [], eventRows: [RowsRow]? = nil, now: Date) -> EngineRecomputeDeadline {
        guard now.timeIntervalSinceReferenceDate.isFinite else { return .unknown }
        var next: Date?
        var unknown = false
        func includeDate(_ date: Date) {
            guard date.timeIntervalSinceReferenceDate.isFinite else { unknown = true; return }
            guard date > now else { return }
            if next.map({ date < $0 }) ?? true { next = date }
        }
        func include(_ stamp: WireTimestamp?) {
            guard let date = EngineResetTimestampContract.date(stamp) else { unknown = true; return }
            includeDate(date)
        }
        for row in rows where row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired {
            let accounts = row.accounts.filter { $0.valueState == .current || $0.valueState == .retained }
            guard !accounts.isEmpty else { continue }
            include(row.expiresAt)
            for account in accounts {
                include(account.freshUntil)
                // Q1 (windowDeadlinesV1): an earlier next change may wake the host before either a window or the wallet expires.
                if let change = EngineResetTimestampContract.date(account.nextChangeAt) { includeDate(change) }
                if let until = EngineResetTimestampContract.date(account.credits?.displayUntil) { includeDate(until) }
                for window in account.windows {
                    if let until = EngineResetTimestampContract.date(window.displayUntil) { includeDate(until) }
                }
                for window in account.windows where window.current {
                    include(window.validUntil)
                    if window.resetsAt != nil { include(window.resetsAt) }
                    else if let accountDate = EngineResetTimestampContract.date(account.freshUntil),
                            let windowDate = EngineResetTimestampContract.date(window.validUntil),
                            EngineResetTimestampContract.bound(account: accountDate, window: windowDate, reset: nil,
                                assurance: EngineResetTimestampContract.activeAssurance) != nil {
                        // The strict decoder distinguishes admitted null from malformed input.
                    } else { unknown = true }
                }
            }
        }
        // Use the same admitted member catalogue as reset presentation. In
        // particular, a retired catalogue row may still contain an account.
        let eventMembers = EngineAccountMemberCatalogue(rows: eventRows ?? rows).members
        for event in events where event.publishedAt < event.expiresAt {
            let matches = eventMembers.contains { member in
                member.rowID == event.rowID && (event.planIDs.map { $0.contains(member.account.plan.id) } ?? true)
            }
            guard matches else { continue }
            includeDate(event.publishedAt)
            includeDate(event.expiresAt)
            // D166: the confirmed dot ends before the event does; recompute then on the existing deadline path.
            if event.status == "confirmed" {
                includeDate((event.confirmedAt ?? event.publishedAt).addingTimeInterval(DockResetSignal.confirmedDotHardCap))
            } else if let through = event.scheduledThrough {
                // The card turns to "awaiting confirmation" when the forecast window ends, and drops the record at the pending cap.
                includeDate(through)
                // The pending cap counts only while the event itself is still live (expiry was included above).
                let cap = through.addingTimeInterval(EngineResetEvent.pendingRetention)
                if cap < event.expiresAt { includeDate(cap) }
            } else {
                let cap = event.publishedAt.addingTimeInterval(EngineResetEvent.undatedRetention)
                if cap < event.expiresAt { includeDate(cap) }
            }
        }
        if let next { return .scheduled(next, hasUnknownDeadline: unknown) }
        return unknown ? .unknown : .none
    }
}

/// Shared host seam backed only by admitted app-server rows. Legacy context data is unused.
@MainActor public final class EngineDockContentProvider: DockContentProvider {
    public var resetEventState:() -> EngineRowsEventState = { .absentFromSchema }
    public private(set) var signals:[DockSubscriptionSignal] = []
    /// Facts from the latest makeContent pass, not a timer or a freshness claim.
    /// A consumer must discard its prior schedule on replacement/clear and
    /// invoke makeContent again before reading this value.
    public private(set) var recomputeDeadline: EngineRecomputeDeadline = .unknown
    public private(set) var verifiedWindows: [EngineVerifiedWindow] = []
    public private(set) var retainedWindows: [EngineRetainedWindow] = []
    /// WP-06 hook: the estimated cost text for a member's today row ("≈$10.2"). Unset in WP-15, so no ≈$ is shown yet.
    /// D544: the ring basis (and budget) the user chose for an API account, by member ID. Default: the observed
    /// baseline (Pulse BalanceBasis.default); Settings supplies the stored choice.
    public var apiBalanceBasis: (String) -> (basis: APIBalanceBasis, budget: Double?) = { _ in (APIBalanceBasis.default, nil) }
    public var todayCost: ((String) -> String?)?
    /// Master spec §2.1 / DOCK-3.8-51 (D474, C23): a verified subscription's today figures from `cost.daily` (total tokens,
    /// priced + unpriced, and the ≈$ text when any usage is priced); nil without a cost section. Keyed by subscription ref.
    public var todayFigures: ((String) -> (tokens: Int64, cost: String?)?)?
    var cardSpend: ((String, Date) -> (today: String?, week: String?))?
    /// Consumers must discard session placement and scope for these members on every refresh.
    public private(set) var memberInstability:[String:Bool] = [:]
    public var language="en"
    var percentageMode: PercentageMode = .remaining
    var teWidgetEnabled = false
    /// D466 / DOCK-3.7-05: the shared news clock (also handed to the Dock host, which records looks). Every refresh ticks
    /// it with the items drawn; an item it retired is left out of the dot, the card block and the alert row alike.
    public var newsClock = DockNewsClockStore()
    /// Whether the Mac is awake and unlocked now; presence is counted only while true.
    public var isPresent: () -> Bool = { true }
    /// Called after every refresh ticked the clock; the cockpit's news bridge re-answers the page from it.
    public var onNewsTick: (() -> Void)?
    /// Master spec decision 3 / C45 (D474): the members that had a good reading on this Mac (`seen-subscriptions.json`).
    /// With a store, a ring exists only for a member seen before or with a good reading now; nil (previews, tests that
    /// do not install it) keeps every member, as the cockpit page does without a `seen` message.
    public var seenSubscriptions: DockSeenSubscriptionsStore?
    /// The one event a member's widget slot, card news block and pointer dots show (D466), from its admitted events:
    /// an announcement already confirmed gives way to its confirmation; a confirmed direct reset whose window reading
    /// has restarted is no longer news (macrev2-1289-4, DOCK-3.7-03; a banked reset never is); a retired item is filtered
    /// out before the newest is chosen (macrev2-1289-2), so a still-live older event takes the slot.
    /// 12-03 design: what this Mac's own reading lets the confirmed card say. No value now: it cannot be read; a kept, stale or
    /// expired value: out of date; otherwise the reading either shows the change or does not yet.
    /// 12-03 design: the reserve counts this Mac read, per member, while the member is on screen (a member that leaves the
    /// display, as after a consent change or Forget, loses its readings on the next pass). A banked reset counts as arrived
    /// only when a count read at or after the confirmation exceeds the latest count read before it (never from the
    /// confirmation alone, never without a baseline). Independent of the direct-reset dot-retirement predicate.
    private var reserveReadings: [String: [(count: Int, at: Date)]] = [:]
    // #3820: a failed or waiting read can drop the entire observation. The card's date is kept with the record of
    // subscriptions read on this Mac; without that record (previews, tests) only for as long as the app runs.
    private let unsavedReadDates = DockSeenSubscriptionsStore()
    private var readDates: DockSeenSubscriptionsStore { seenSubscriptions ?? unsavedReadDates }
    nonisolated static func reserveRose(_ readings: [(count: Int, at: Date)], confirmedAt: Date) -> Bool {
        guard let baseline = readings.last(where: { $0.at < confirmedAt }),
              let latest = readings.last(where: { $0.at >= confirmedAt }) else { return false }
        return latest.count > baseline.count
    }
    private func noteReserveReadings(_ members: [EngineAccountMember]) {
        let present = Set(members.map(\.id))
        reserveReadings = reserveReadings.filter { present.contains($0.key) }
        for member in members {
            guard member.account.valueState == .current, let facts = member.account.resetCards, facts.state == .complete,
                  !facts.truncated, let count = facts.count, let at = date(member.account.observedAt) else { continue }
            var list = reserveReadings[member.id] ?? []
            if let last = list.last, last.at >= at { continue }
            list.append((count, at)); if list.count > 32 { list.removeFirst() }
            reserveReadings[member.id] = list
        }
    }

    /// How this Mac's reading stands, and what it shows: the engine's arrival for a direct reset, the reserve count
    /// (`rose`) for a banked one.
    static func resetReading(account: RowsAccount, rowFresh: Bool, arrival: EngineResetArrival, rose: Bool, credit: Bool, now: Date) -> EngineResetEventWording.Reading {
        guard account.valueState == .current || account.valueState == .retained else { return .unreadable }
        let expired = EngineResetTimestampContract.date(account.freshUntil).map { now >= $0 } ?? false
        if account.valueState == .retained || !rowFresh || expired { return .stale }
        if credit { return rose ? .observed : .notSeen }
        switch arrival {
        case .arrived: return .observed
        case .notArrived: return .notSeen
        case .cannotTell: return .cannotTell
        }
    }

    static func newsEvent(_ events: [EngineResetEvent], account: RowsAccount, clock: DockNewsClockStore, at now: Date) -> EngineResetEvent? {
        let confirmedIDs = Set(events.filter { $0.status == "confirmed" }.compactMap(\.confirms))
        return events.filter { event in
            guard event.status != "announced" || !confirmedIDs.contains(event.id) else { return false }
            // #3494: the reset has reached this account, so there is no dot left to show; the card keeps saying it.
            if event.arrivedAt(for: account) != nil { return false }
            // D537: an announcement's dot ends at its scheduled time, whatever its publication lead; the card then says it awaits confirmation.
            if event.status == "announced", let through = event.scheduledThrough, now >= through { return false }
            // b8-owner-65: an announcement in its due phase (its scheduled time within 24 h) has a fresh clock entry.
            let identity = event.newsIdentity(at: now)
            return clock.isLive(DockNewsClock.key(eventID: identity.id, status: event.status), anchor: identity.anchor, at: now)
        }.max { $0.publishedAt < $1.publishedAt }
    }
    /// Reset lifecycle (design-audit-1202): the event the card keeps saying after its dot has gone out. The dot and the
    /// news clock only say "there is something new"; the card also answers "what became of this announcement" until the
    /// record is settled: an announcement stays (awaiting confirmation once its window has passed) until the pending cap,
    /// a confirmation until it expires. An event that has arrived on this account (#3494) gives way to an announcement
    /// that is still ahead, not to one whose window has ended. A second Mac that never saw the dot (or whose clock ran out) still shows it.
    static func cardEvent(_ events: [EngineResetEvent], account: RowsAccount, news: EngineResetEvent? = nil, at now: Date) -> EngineResetEvent? {
        let confirmedIDs = Set(events.filter { $0.status == "confirmed" }.compactMap(\.confirms))
        let shown = events.filter { event in
            guard event.status != "announced" || !confirmedIDs.contains(event.id) else { return false }
            return !event.pendingRetired(at: now)
        }
        // The event with the dot also takes the card, unless a reset published after it has arrived here (#3494).
        if let news, !shown.contains(where: { $0.publishedAt > news.publishedAt && $0.arrivedAt(for: account) != nil }) { return news }
        let newest = shown.max { $0.publishedAt < $1.publishedAt }
        // An elapsed announcement still awaits confirmation, but an arrival takes its place on this account.
        let elapsed = newest?.status == "announced" && (newest?.scheduledThrough.map { now >= $0 } ?? false)
        guard elapsed || newest?.arrivedAt(for: account) != nil else { return newest }
        guard let arrival = shown.filter({ $0.arrivedAt(for: account) != nil }).max(by: { $0.publishedAt < $1.publishedAt }) else {
            return newest
        }
        return shown.filter { event in
            event.status == "announced" && event.arrivedAt(for: account) == nil && (event.scheduledThrough.map { now < $0 } ?? true)
        }.max { $0.publishedAt < $1.publishedAt } ?? arrival
    }
    /// The announced official resets the card's Next block lists: those with a scheduled time, minus announcements a confirmation
    /// took over or that have arrived on this account, and the one the card already says in its own notice (after its dot).
    static func nextOfficialResets(_ events: [EngineResetEvent], excluding settledIDs: Set<String>, cardOnly: String?) -> [DockNextFact] {
        events.filter { !settledIDs.contains($0.id) && $0.id != cardOnly }.compactMap(\.scheduledResetFact)
    }
    /// The one question every surface asks (the cockpit's alert list and key dot ask it too): is this event still news?
    public func isNews(eventID: String, status: String, anchor: Date, at now: Date) -> Bool {
        newsClock.isLive(DockNewsClock.key(eventID: eventID, status: status), anchor: anchor, at: now)
    }
    /// The user looked at this event (opened the cockpit on it, or the alert list): its 30 minutes start.
    public func recordNewsLook(eventID: String, status: String, at now: Date) {
        newsClock.look([DockNewsClock.key(eventID: eventID, status: status)], at: now)
    }
    private var english:Bool { language == "en" }
    private func text(_ value:RowsText) -> String { english ? value.en : value.zh }
    private func text(_ value:RowsName) -> String { english ? value.en : value.zh }
    private let liveMenus = LivePrivateMenus()
    func bindDockMenuTracking(_ host: StaticDockPreviewHost) { liveMenus.watch(host) }
    func scrubInvalidatedMenus() {
        guard source.dockContent.status == .cleared else { return }
        // The saved dates go with their record (Forget, privacy clear); a quit or a lost engine clears the views only.
        unsavedReadDates.clear()
        liveMenus.scrubAll()
    }
    public let source: EngineDockMenuProvider
    /// Legacy snapshots omit the Go verdict and keep the local dial's hold.
    private let windowMemories = DockWindowSelectionMemories()
    public init(source: EngineDockMenuProvider) { self.source = source }
    /// #3820: the saved dates of the last successful reads, brought up to this pass from the rows of every surface. The
    /// engine takes a subscription it cannot read off the widget (G3-38), and lists one without a reading without naming
    /// it, so a subscription that is not named keeps its date. It loses it only when the rows show it is gone: its tool
    /// names a subscription for every account it lists and not this one, or the tool's consent is withdrawn. A new date
    /// comes from a row on the widget only. The tool is saved with the date, so a list without the subscription removes it
    /// right after a reopen too.
    private func lastReadDates(_ value: DockContentSnapshot, now: Date) -> (dates: [String: Date], tools: [String: String]) {
        var dates = readDates.savedReads.filter { $0.value <= now }
        var tools = readDates.savedReadTools
        var passed = Set<String>()
        for row in value.dockRows + value.menuRows + value.settingsRows where passed.insert(row.id).inserted {
            let consented = row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired
            let named = row.accounts.compactMap(\.subscriptionRef)
            let allNamed = !named.isEmpty && named.count == row.accounts.count
            for (ref, tool) in tools where tool == row.id && (!consented || (allNamed && !named.contains(ref))) {
                dates[ref] = nil
            }
            guard consented else { continue }
            let failedRow = row.state == .failed || row.state == .needsAction
            for account in row.accounts {
                guard let ref = account.subscriptionRef else { continue }
                tools[ref] = row.id
                let hasReading = account.valueState == .current || account.valueState == .retained
                let failureCode = account.lastFailure?.code.rawValue
                if row.surfaces.contains(.dock), hasReading || failedRow || (failureCode != nil && failureCode != "ok"),
                   let observed = date(account.observedAt), observed <= now {
                    dates[ref] = max(observed, dates[ref] ?? observed)
                }
            }
        }
        return (dates, tools)
    }
    public func makeContentAndDeadline(_ context: DockContentContext) -> EngineContentAndDeadline {
        project(context)
    }
    public func makeContent(_ context: DockContentContext) -> DockContent {
        project(context).content
    }
    private func project(_ context: DockContentContext) -> EngineContentAndDeadline {
        let value = source.dockContent
        var inputs: [DockInstrumentInput] = []
        var reasons: [String: DockContentRow] = [:]
        let members=EngineAccountMemberCatalogue(rows:value.dockRows).members
        noteReserveReadings(members)
        let passWindows = value.status == .ready ? verifiedWindowFacts(members, now: context.now) : []
        let passInstability=Dictionary(uniqueKeysWithValues:members.map { ($0.id,!$0.isStable) })
        let events:[EngineResetEvent]
        if case .available(let admitted)=resetEventState() { events=admitted } else { events=[] }
        // A window with a current proof is never also a kept reading (the host would refuse the pair).
        var passRetained: [EngineRetainedWindow] = []
        if value.status == .ready {
            for member in members {
                for window in member.account.windows {
                    guard let kept = retainedWindow(member, window, now: context.now),
                          !passWindows.contains(where: { $0.memberID == kept.memberID && $0.windowID == kept.windowID }) else { continue }
                    passRetained.append(kept)
                }
            }
        }
        var passDeadline = EngineDeadlineFacts.evaluate(rows: value.dockRows + value.menuRows, events: events, eventRows: value.dockRows, now: context.now)
        // A kept reading changes look an hour after it was read and disappears when its window resets: both are recompute times.
        var keptBoundaries: [Date] = []
        for kept in passRetained {
            keptBoundaries.append(kept.until)
            if let dims = DockStaleRule.dimsAt(observedAt: kept.observedAt, now: context.now) { keptBoundaries.append(dims) }
        }
        var passSignals:[DockSubscriptionSignal] = []
        var passNewsKeys:[String] = []
        var passSeen:[(key:String,durable:Bool)] = []
        let (successfulReads, readTools) = lastReadDates(value, now: context.now)
        let wirePeaks=value.peaks
        for member in members {
            let row=member.row
            var input = makeInput(member, now: context.now)
            if let timeline = member.account.quotaDisplay {
                for verdict in timeline {
                    if let from = EngineResetTimestampContract.date(verdict.from), from > context.now { break }
                    input.engineBindingWindowID = verdict.limitingWindowId
                    input.headline = verdict.headline.map { said in
                        DockHeadline(windowID: said.windowId, text: english ? said.text.en : said.text.zh,
                                     kept: said.state == .stale || said.state == .failed, usedUp: said.state == .usedUp)
                    }
                }
            } else {
                input.selectionMemory = windowMemories.memory(for: member.id)
            }
            input.fullWindowIDs = fullWindowIDs(member, forecasts: value.forecasts)
            // Decision 3: a good reading now (current or kept) records the member; one never read on this Mac has no
            // ring (Settings and the grey line carry it). A numbered fallback is remembered for this session only.
            let hasReading = member.account.valueState == .current || member.account.valueState == .retained
            let goodNow = value.status == .ready && hasReading
            if goodNow { passSeen.append((member.id, member.isStable)) }
            let failureCode = member.account.lastFailure?.code.rawValue
            let readFailed = row.state == .failed || row.state == .needsAction ||
                (failureCode != nil && failureCode != "ok")
            // A last successful date supplies card copy only. It cannot grant a widget slot.
            // D943: the engine's placeholder of a subscription that was read before on this Mac and needs the user now. The
            // engine decides that by the cause, for every tool; it keeps its ring and shows "?".
            let establishedPlaceholder = member.account.route.rawValue == "unknown" &&
                member.account.valueState == .none && (member.account.quotaDisplay?.first.map { $0.state == .failed } ?? true)
            if teWidgetEnabled {
                let needsConsent = row.consent == .denied || row.consent == .unset || row.state == .needsConsent ||
                    row.reason.code.rawValue == "consent_changed"
                let unreadable = readFailed || row.state == .needsKeychain
                // Older snapshots can still mark an admitted reading "off" with a successful reason.
                // The account keeps its slot; makeInput still checks whether its quota is current.
                let inactive = row.state == .off && (row.reason.code.rawValue != "ok" || !hasReading)
                if !establishedPlaceholder && (needsConsent || inactive || row.state == .unsupported ||
                    (unreadable && !hasReading)) { continue }
            }
            if let seen = seenSubscriptions, value.status == .ready,
               !seen.shows(member.id, goodNow: goodNow || establishedPlaceholder) { continue }
            inputs.append(input)
            let account=member.account
            let hasWindowSources = account.windows.contains { $0.source != nil }
            var resets:[String:Date]=[:]
            var expiries:[String:Date]=[:]
            var descriptions:[String:String]=[:]
            for window in account.windows {
                if let reset=date(window.resetsAt) { resets[window.id]=reset }
                else if window.role == .other, let expiry=date(window.expiresAt) { expiries[window.id]=expiry }
                switch window.role {
                case .daily: descriptions[window.id]=english ? "Daily":"每日"
                case .monthly: descriptions[window.id]=english ? "Monthly":"每月"
                case .other,.unknown: descriptions[window.id]=text(window.label)
                case .session,.weekly:break
                }
            }
            var reserve:[DockCardRow]=[]
            let today = todayRow(member)
            let memberEvents=events.filter { event in
                event.rowID == member.rowID && event.publishedAt <= context.now && context.now < event.expiresAt &&
                (event.planIDs.map { $0.contains(member.account.plan.id) } ?? true)
            }
            var signal=DockSubscriptionSignal(id:member.id);signal.dataState=input.dataState
            // D466: the news clock retires an announcement 30 min after a look, after 3 present hours, or 24 h after it
            // was confirmed (published, for an announcement). A retired event is not news on any surface.
            // macrev2-1289-2: retired items are filtered out before the newest is chosen, so a still-live older event
            // takes the slot once its newer neighbour retires.
            // #3494: a reset that has arrived on this account, as the engine says, shows no dot; the card says since when.
            var cardOnlyEventID: String?
            var cardShownEvent: EngineResetEvent?
            let preferred=Self.newsEvent(memberEvents, account: member.account, clock: newsClock, at: context.now)
            if let event=preferred { passNewsKeys.append(DockNewsClock.key(eventID:event.newsIdentity(at:context.now).id,status:event.status)) }
            if let event=preferred {
                if event.status == "confirmed" {
                    let confirmedAt=event.confirmedAt ?? event.publishedAt
                    var reset=DockResetSignal(id:event.id,status:.confirmed,confirmedAt:confirmedAt,expiresAt:event.expiresAt)
                    reset.kind=event.isResetCredit ? .resetCredit : .directReset
                    // The clock, not the 3 h default, bounds the dot (D466); 24 h stays the hard cap.
                    reset.confirmedDotUntil = confirmedAt.addingTimeInterval(DockResetSignal.confirmedDotHardCap)
                    signal.reset=reset
                } else {
                    var reset=DockResetSignal(id:event.id,status:.announced,announcedAt:event.publishedAt,scheduledThrough:event.expiresAt,expiresAt:event.expiresAt)
                    reset.kind=event.isResetCredit ? .resetCredit : .directReset
                    reset.newsID=event.newsIdentity(at:context.now).id
                    signal.reset=reset
                }
            }
            passSignals.append(signal)
            // The card keeps the message after the dot is out (neutral state word, no dot glyph).
            if let event = Self.cardEvent(memberEvents, account: member.account, news: preferred, at: context.now) {
                let isNews = event.id == preferred?.id && event.status == preferred?.status
                cardShownEvent = event
                let wording = EngineResetEventWording(english: english)
                let arrivedAt = event.arrivedAt(for: member.account)
                let pending = event.status == "announced" && arrivedAt == nil && (event.scheduledThrough.map { context.now >= $0 } ?? false)
                // One place per event: after its dot is out, an announcement still ahead lives in the Next block only.
                // macrev2-1586-3: after its dot, an announcement is ONE card item (this notice, with deadline, countdown and sources);
                // Next does not list it again, so a 24 h Next horizon can never make it vanish.
                if !isNews && event.status == "announced" { cardOnlyEventID = event.id }
                // A confirmed banked reset says only what the public message says until this Mac's inventory shows it.
                // macrev2-1586-4: the same wording during and after the dot; the count is unverified until local evidence.
                let reading = Self.resetReading(account: account, rowFresh: row.state == .fresh,
                    arrival: event.arrival(for: member.account),
                    rose: event.isResetCredit && event.status == "confirmed" && Self.reserveRose(reserveReadings[member.id] ?? [], confirmedAt: event.confirmedAt ?? event.publishedAt),
                    credit: event.isResetCredit, now: context.now)
                // Only the plan-wide week can speak for the account's reset. Extra pools have their own rows.
                let showsWeek = input.windows.contains { window in
                    window.isGeneral && window.period == .week && window.showsCardRow &&
                        DockInstrumentProjection.admittedRemaining(window, in: input, now: context.now) != nil
                }
                let showDetail = arrivedAt == nil || (reading == .observed && showsWeek)
                var notice = DockCardRow(id: "reset-event:" + event.id + ":" + event.status, kind: .notice,
                    label: wording.label(event), value: wording.cardTitle(event, arrivedAt: arrivedAt, now: context.now),
                    detail: showDetail ? wording.detail(event, reading: reading, now: context.now) : "",
                    // D466: the state is a dot and a word: hollow = announced, solid = confirmed (one rule on every surface).
                    pill: event.status == "confirmed" ? (english ? (isNews ? "● Confirmed" : "Confirmed") : (isNews ? "● 已确认" : "已确认"))
                        : pending ? (english ? "Pending" : "待确认")
                        : (english ? (isNews ? "○ Announced" : "Announced") : (isNews ? "○ 已公告" : "已公告")))
                notice.teResetArrived = arrivedAt != nil
                if arrivedAt == nil, event.status == "confirmed" {
                    notice.teNotice = wording.confirmedNotice(event, now: context.now)
                } else if arrivedAt == nil, let date = event.scheduledFrom, date == event.scheduledThrough, !pending {
                    // The title already carries the deadline qualifier. Keep it with the clock
                    // when the compact card replaces the separate title and detail fields.
                    let deadline = event.schedulePrecision == "deadline"
                    let clock = deadline ? notice.value : TEWidgetCardWords.resetClock(date, now: context.now, chinese: !english)
                    let prefix = deadline ? "announced reset · " : "announced reset "
                    let line = english ? prefix + clock + " (unconfirmed)" : "官宣 \(clock) 重置（待确认）"
                    let font = DockCardStyle.teRowFont(StaticDockPreviewHost.teWidgetFont(10, .medium))
                    let text = CTLineCreateWithAttributedString(NSAttributedString(string: line, attributes: [.font: font]))
                    if CTLineGetTypographicBounds(text, nil, nil, nil) > 212, let time = line.range(of: clock) {
                        let timed = String(line[time.lowerBound...])
                        notice.teNotice = english ? "Reset · " + timed : timed
                    } else {
                        notice.teNotice = line
                    }
                }
                reserve.append(notice)
            }
            if let today { reserve.append(today) }
            let resetCount = resetCountRow(member, now: context.now)
            if let resetCount { reserve.append(resetCount.row) }
            let monthly = account.windows.first { $0.isMonthlyUsage }
            if (row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired),
               account.valueState == .current || account.valueState == .retained,
               let monthly, let used = monthly.usedCredits,
               date(monthly.displayUntil ?? monthly.resetsAt).map({ context.now < $0 }) ?? true {
                let number = M5CreditsDisplayFormat.text(used, unit: .credits, english: english)
                let amount: String
                switch number {
                case .formatted(let text):
                    amount = used >= 1 && used < 1000 ? M5CreditsDisplayFormat.moneyText(used, english: english) : text
                case .fallback(let value, _): amount = String(value)
                case .missing, .invalid: amount = String(used)
                }
                let locale = (english ? SettingsLanguage.english : .chinese).rawValue
                let headline = amount == "1"
                    ? WireCatalogue.sentence("widget.monthlyCredit", locale: locale, params: ["amount": amount])
                    : WireCatalogue.sentence("widget.monthlyCredits", locale: locale, params: ["amount": amount])
                reserve.append(.init(id: "monthly-credits", kind: .reserve, label: "",
                                     value: headline ?? amount, hint: "credits"))
            }
            if (row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired),
               account.valueState == .current || account.valueState == .retained,
               let credits = displayableCredits(account, now: context.now), let balance = credits.balance, balance.isFinite, balance >= 0 {
                let lastKnown = account.valueState == .retained || row.state != .fresh ||
                    (date(row.expiresAt).map { context.now >= $0 } ?? false) ||
                    (date(account.freshUntil).map { context.now >= $0 } ?? false)
                func reserveDetail(_ detail: String = "") -> String {
                    [detail, lastKnown ? WidgetCardText.lastKnownReading.value(english ? .english : .chinese) : ""]
                        .filter { !$0.isEmpty }.joined(separator: " · ")
                }
                switch credits.unit {
                case "credits":
                    let number:String?
                    switch M5CreditsDisplayFormat.text(balance,unit:.credits,english:english) {
                    case .formatted(let text): number=text
                    case .fallback(let value, _): number=String(value)
                    case .missing,.invalid: number=nil
                    }
                    if let number { reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Reserve":"储备",value:number+(english ? " credits":" 点数"),detail:reserveDetail(),hint:"credits")) }
                case "money" where account.kind == .api:
                    // D544: the balance with the basis it is measured against ("起始余额 ¥60.00 · 剩余 60%"); the
                    // ring shows the same fraction. Balance only, or no denominator yet: just the money.
                    let money = Self.apiMoneyText(credits, balance, english: english)
                    let choice = apiBalanceBasis(member.id)
                    let denominator = choice.basis == .observedBaseline ? credits.baseline : choice.basis == .budget ? choice.budget : nil
                    var detail = ""
                    if let denominator, let fraction = APIBalanceRing.remainingFraction(balance: balance, basis: choice.basis, budget: choice.budget, baseline: credits.baseline) {
                        detail = APIBalanceRing.basisLine(basis: choice.basis, denominatorText: Self.apiMoneyText(credits, denominator, english: english), remainingFraction: fraction, english: english)
                    }
                    reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Balance":"余额",value:money,detail:reserveDetail(detail),hint:"money"))
                case "money":
                    // G3-103 follow-up: a reader that reports its currency (Grok: USD) shows it; only a balance
                    // without one keeps the "currency not reported" note.
                    if let code = credits.currency, let money = M5CreditsDisplayFormat.currencyText(balance, code: code, english: english) {
                        reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Balance":"余额",value:money,detail:reserveDetail(),hint:"money"))
                    } else {
                        reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Balance":"余额",value:M5CreditsDisplayFormat.moneyText(balance,english:english),detail:reserveDetail(english ? "Currency not reported":"未说明币种"),hint:"money"))
                    }
                default:
                    let unit=M5CreditsDisplayFormat.Unit(identifier:credits.unit)
                    switch M5CreditsDisplayFormat.unknownUnitText(balance,unit:unit,knowledge:.unknown,english:english) {
                    case .rendered(_,_,let text,_):
                        reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Reserve":"储备",value:text,detail:reserveDetail()))
                    case .fallback(let value,_),.notApplicable(let value?,_):
                        reserve.append(.init(id:"credits",kind:.reserve,label:english ? "Reserve":"储备",value:String(value),detail:reserveDetail()))
                    case .missing,.invalid,.notApplicable(nil,_): break
                    }
                }
            }
            // D228/D233: a reading with a balance but no usage percentage needs no action, so the engine's sentence is only a
            // small grey footnote at the bottom of the card (no fix line, no button).
            if row.reason.code == .usageNotReported, account.kind != .api {
                reserve.append(.init(id: "usage-not-reported", kind: .footnote, label: "", value: text(row.reason.text)))
            }
            let cause = cause(member, now: context.now)
            let failed = row.state == .failed || row.state == .needsAction || row.state == .needsKeychain
            let cardState: DockCardReadingState
            if row.consent != .allowed && row.consent != .implicit && row.consent != .notRequired {
                cardState = .error
            } else if row.state == .pending {
                cardState = .loading
            } else if failed {
                cardState = account.valueState == .retained && account.observedAt != nil ? .errorLastGood : .error
            } else if account.valueState == .none {
                // An expired freshness deadline cannot turn an absent reading into a kept one.
                cardState = .error
            } else if row.state == .stale || account.valueState == .retained ||
                        (date(row.expiresAt).map { context.now >= $0 } ?? false) ||
                        (date(account.freshUntil).map { context.now >= $0 } ?? false) {
                cardState = .stale
            } else {
                cardState = input.dataState == .fresh ? .ok : .error
            }
            let observations: [String: DockWindowObservation]? = hasWindowSources
                ? Dictionary(grouping: account.windows, by: \.id).compactMapValues { windows in
                    guard windows.count == 1, let window = windows.first else { return nil }
                    let observed = date(window.observedAt)
                    // A single unbound account, such as local Codex history, has no subscription
                    // reference but is still one stable member: its card keeps its source and age.
                    let verifiedRetained = account.valueState == .retained && member.isStable &&
                        (member.subscriptionRef == nil || member.subscriptionRef == member.id) && sourceState(member, now: context.now) == .stale &&
                        window.source?.isKnown == true && (observed.map { $0 <= context.now } ?? false)
                    return DockWindowObservation(sourceName: windowSourceName(window.source),
                                                 observedAt: observed, verifiedRetained: verifiedRetained)
                }
                : nil
            // The engine words the cause and its one step (ADR 0002). A kept reading says its age with it.
            let language: SettingsLanguage = english ? .english : .chinese
            let needsKeychain = row.state == .needsKeychain &&
                GeneratedProviders.catalogue.keychainScope(for: row.id)?.defaultCheck == true
            var reasonText = displayReason(cause, input: input, language: language)
            let keptAfterFailure = !needsKeychain && (row.state == .stale || account.valueState == .retained) &&
                account.lastFailure.map { $0.code != .ok } ?? false
            if keptAfterFailure, let observed = date(account.observedAt) {
                reasonText = cause.keptLine(ageSeconds: Int(max(0, context.now.timeIntervalSince(observed))), language: language)
            }
            let nextStepText = cause.stepBesideReason?.value(language) ?? ""
            // D544: an API account's plan line says how it is paid ("API · 按量付费"), never a subscription plan.
            let planName: String = account.kind == .api ? APIBalanceRing.planLine(english: english) : account.plan.name.map { text($0) } ?? ""
            // The kept card item carries the same sources as the news item did (original, official, AIHot).
            let linkList = cardShownEvent.map(resetEventLinks) ?? []
            var presentation = DockContentRow(input: input, reason: reasonText, nextStep: nextStepText,
                originalObservedAt: date(account.observedAt), plan: planName,
                sourceName: Self.sourceName(account, tool: row.id, english: english), resetTimes: resets, windowDescriptions: descriptions,
                additionalRows: reserve, resetCountExpiry: resetCount?.expiry, links: linkList,
                windowObservations: observations, cardReadingState: cardState,
                runOutTimes: runOutTimes(member, forecasts: value.forecasts, now: context.now),
                fullWindowIDs: fullWindowIDs(member, forecasts: value.forecasts))
            presentation.expiryTimes=expiries
            presentation.monthlyCreditsUntil = date(monthly?.displayUntil ?? monthly?.resetsAt)
            if readFailed && !hasReading {
                presentation.cardFailure = DockCardFailure(lastSuccessfulReadAt: successfulReads[member.id])
            }
            presentation.mayRunOverWindowIDs = Set(account.windows.filter { $0.full == true }.map(\.id))
            presentation.lastingWindowIDs = lastingWindowIDs(member, forecasts: value.forecasts, now: context.now)
            presentation.payAsYouGo = account.kind == .api
            if presentation.payAsYouGo, let credits = displayableCredits(account, now: context.now), credits.unit == "money" {
                presentation.walletObservedAt = date(credits.observedAt)
            }
            if account.kind == .api, member.isStable, let ref = member.subscriptionRef, member.id == ref {
                let spend = cardSpend?(ref, context.now)
                presentation.paidToday = spend?.today
                presentation.paidWeek = spend?.week
                if spend == nil, let figures = todayFigures?(ref), figures.tokens > 0 {
                    presentation.paidToday = figures.cost
                }
                // A fresh API row can have no wallet for this member. Only its own priced
                // history can fill the card, and only while the read is authorized and successful.
                presentation.spendOnly = value.status == .ready && row.state == .fresh &&
                    (row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired) &&
                    (row.reason.code == .usageNotReported || row.reason.code == .ok) &&
                    account.valueState == .none && account.credits == nil && account.lastFailure == nil &&
                    (date(row.expiresAt).map { context.now < $0 } ?? true) &&
                    (date(account.freshUntil).map { context.now < $0 } ?? true) &&
                    (presentation.paidToday != nil || presentation.paidWeek != nil)
            }
            if account.valueState == .current, let refill = account.widgetRefill, let at = date(refill.at) {
                presentation.widgetRefill = TEWidgetRefillFact(windowID: refill.windowId, at: at, fromEmpty: refill.fromEmpty ?? false)
            }
            let memberPeaks=EngineDockPeaks.forMember(rowID:member.rowID,wire:wirePeaks)
            presentation.peaks=memberPeaks.windows
            // b8-owner-65: every announced official reset of this member with a scheduled time, news or not (one post can
            // carry a done reset and the next one; the done one never hides the next).
            let confirmedIDs = Set(memberEvents.filter { $0.status == "confirmed" }.compactMap(\.confirms))
            let arrivedIDs = Set(memberEvents.filter { $0.arrivedAt(for: member.account) != nil }.map(\.id))
            presentation.officialResets = Self.nextOfficialResets(memberEvents, excluding: confirmedIDs.union(arrivedIDs), cardOnly: cardOnlyEventID)
            presentation.hasPeakRules = memberPeaks.hasRules
            // An unavailable card can also be a successful observation with no usable quota.
            if failed || keptAfterFailure || cardState == .error { presentation.failureCause = cause }
            reasons[member.id] = presentation
            if needsKeychain { reasons[member.id]?.actionLabel = english ? "Allow reading" : "允许读取" }
            else if presentation.allowsRetry && (keptAfterFailure || row.state == .failed || row.state == .needsAction) {
                reasons[member.id]?.actionLabel = WidgetCardText.readAgain.value(language)
            }
        }
        let status: String
        switch value.status {
        case .loading: status = english ? "Loading readings…" : "正在读取…"
        case .empty: status = english ? "No readings are available. Check Settings." : "还没有读数，请检查设置。"
        case .failed: status = EngineRowsText.readingServiceUnavailable.value(english ? .english : .chinese)
        case .cleared: status = english ? "Readings cleared. Waiting for current data." : "读数已清除，正在等待当前数据。"
        case .ready: status = value.summary.map { $0.sentence(locale: (english ? SettingsLanguage.english : .chinese).rawValue) ?? text($0.text) } ?? (english ? "Readings" : "读数")
        }
        let lines = EngineAccountMemberCatalogue(rows: value.menuRows).members.map { member -> String in
            let row = member.row
            let input = makeInput(member, now: context.now)
            let reading = try? DockInstrumentProjection.evaluate(input, now: context.now)
            let number = reading?.remainingPercent.map { remaining in
                " · " + EngineMenuBarTitle.menuPercentage(remaining: remaining, input: input)
            } ?? input.balanceReadout.map { " · " + $0 } ?? ""
            let language: SettingsLanguage = english ? .english : .chinese
            let cause = cause(member, now: context.now)
            let failed = row.state == .failed || row.state == .needsAction || row.state == .needsKeychain ||
                ((row.state == .stale || member.account.valueState == .retained) && member.account.lastFailure.map { $0.code != .ok } == true)
            let step = failed ? cause.stepBesideReason?.value(language) : nil
            let reason = displayReason(cause, input: input, language: language)
            return [member.name(english: english) + number, reason, step]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        // S9 (#1099 D322-2): a row on the Settings surface only (a free $0 Grok Build balance) has accounts but no
        // Dock member; its Settings line comes from the same account projection, from the Settings surface.
        let memberRows = Set(members.map(\.rowID)), memberIDs = Set(members.map(\.id))
        let settingsOnly = EngineAccountMemberCatalogue(rows: value.settingsRows.filter {
            !$0.accounts.isEmpty && !memberRows.contains($0.id) && !$0.surfaces.contains(.dock)
        }).members.filter { !memberIDs.contains($0.id) }
        let settingsOnlyIDs = Set(settingsOnly.map(\.id))
        let subscriptions: [SettingsSubscription] = (members + settingsOnly).map { member -> SettingsSubscription in
            let failing = member.row.state == .failed || member.row.state == .needsAction
            let stated: ReaderCause = ReaderCause(member.row.reason, nextStep: member.row.nextStep)
            let retainedFailure = member.row.state == .stale || member.account.valueState == .retained
                ? ReaderCause(member.account.lastFailure, row: stated) : nil
            let cause: ReaderCause?
            // Only a member that is failing carries a cause; a stale but live row keeps its own status.
            if retainedFailure != nil, member.row.state == .needsKeychain {
                // What the user must do now, not why an older read failed.
                cause = stated
            } else if let retainedFailure {
                cause = retainedFailure
            } else if failing {
                let (reason, nextStep) = message(member.row, now: context.now)
                cause = ReaderCause(reason, nextStep: nextStep)
            } else if member.row.reason.code == .neverRead {
                // #3001: a paused tool is no failure, but its Settings line says why and offers the two ways out.
                cause = stated
            } else if settingsOnlyIDs.contains(member.id), member.row.reason.code == .usageNotReported {
                // The Settings line is the one place it is shown, so it says why (no usage percentage).
                cause = stated
            } else {
                cause = nil
            }
            var planName: String = member.account.plan.name.map { text($0) } ?? ""
            // S9: "only the balance is shown" (usage_not_reported) holds on the Settings line too.
            if settingsOnlyIDs.contains(member.id), let credits = displayableCredits(member.account, now: context.now),
               let balance = settingsBalance(credits) {
                planName = planName.isEmpty ? balance : planName + " · " + balance
                if let until = date(credits.displayUntil) { keptBoundaries.append(until) }
            }
            return SettingsSubscription(id: member.id,
                name: .init(member.name(english: true), member.name(english: false)),
                plan: planName, vendor: member.row.vendorKey ?? "",
                source: sourceState(member, now: context.now), isUnstable: !member.isStable,
                cause: cause, tool: member.row.id, readRoute: member.account.route,
                observedAt: date(member.account.observedAt), payAsYouGo: member.account.kind == .api)
        }
        // SET-9-42: a reader that failed before any account or reading exists has no Dock member, yet its tool
        // still owns a Settings row carrying the cause. Build those rows from the Settings surface, not the Dock.
        let accountless: [SettingsSubscription] = value.settingsRows.compactMap { row in
            guard row.accounts.isEmpty, !memberRows.contains(row.id),
                  row.state == .failed || row.state == .needsAction || row.state == .needsKeychain || row.state == .unsupported ||
                    row.reason.code == .neverRead else { return nil }
            let authorized = row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired
            let (reason, nextStep) = message(row, now: context.now)
            return SettingsSubscription(id: row.id, name: .init(row.name.en, row.name.zh), vendor: row.vendorKey ?? row.id,
                source: authorized ? .unavailable : .denied, isUnstable: true, cause: ReaderCause(reason, nextStep: nextStep))
        }
        if teWidgetEnabled {
            let readTimes = passWindows.compactMap { fact in
                reasons[fact.memberID]?.cardObservedAt(selectedWindowID: fact.windowID)
            } + passRetained.map(\.observedAt)
            keptBoundaries += readTimes.map { $0.addingTimeInterval(600) }
        }
        if let soonest = keptBoundaries.filter({ $0 > context.now }).min() {
            switch passDeadline {
            case .scheduled(let date, let unknown): passDeadline = .scheduled(min(date, soonest), hasUnknownDeadline: unknown)
            case .unknown: passDeadline = .scheduled(soonest, hasUnknownDeadline: true)
            case .none: passDeadline = .scheduled(soonest, hasUnknownDeadline: false)
            }
        }
        let content = DockContent(snapshot: .init(inputs: inputs, subscriptions: subscriptions + accountless,presentationRows: reasons),
                     menuStatusLines: lines.isEmpty ? [status] : lines, emptyText: status, signals:passSignals)
        seenSubscriptions?.record(passSeen)
        // Only a ready pass knows which subscriptions are still there; any other one keeps what is saved.
        if value.status == .ready { readDates.keepLastReads(successfulReads, tools: readTools) }
        newsClock.tick(shown:passNewsKeys,present:isPresent(),at:context.now)
        onNewsTick?()
        verifiedWindows = passWindows; retainedWindows = passRetained; recomputeDeadline = passDeadline
        memberInstability = passInstability; signals = passSignals
        return .init(content: content, deadline: passDeadline, verifiedWindows: passWindows, retainedWindows: passRetained)
    }
    /// DOCK-3.8-51 (board-3): "≈$10.2 33.9M" on the left, "● 1 个在跑 · 66 t/s" on the right; an absent half is
    /// left out and the row is left out when both are. No "--" placeholders. The ≈$ half waits for WP-06 (`todayCost`).
    private func todayRow(_ member: EngineAccountMember) -> DockCardRow? {
        let today = member.account.today
        let language: SettingsLanguage = english ? .english : .chinese
        let running = today?.runningSessions.flatMap { $0 > 0 ? WidgetCardText.running($0).value(language) : nil }
        // The cost section's total tokens and ≈$ when the reply has them (the cockpit's own sums); "未计价" when the
        // tokens have no public price. Without it, the account's own today tokens as before.
        let figures = member.subscriptionRef.flatMap { ref in member.isStable && member.id == ref ? todayFigures?(ref) : nil }
        var tokens = today?.observedTotalTokens ?? today?.observedOutputTokens
        var cost = todayCost?(member.id)
        if let figures, figures.tokens > 0 {
            tokens = figures.tokens
            cost = cost ?? figures.cost ?? WidgetCardText.unpriced.value(language)
        }
        return DockTodayRow.make(label: WidgetCardText.today.value(language), cost: cost,
                                 tokens: tokens, running: running, tokensPerSecond: today?.generationTps)
    }
    /// AUD-07: the row can carry an overage fact directly. Older producers supply a subscription-scoped forecast.
    private func fullWindowIDs(_ member: EngineAccountMember, forecasts: [WireCockpitForecast]) -> Set<String> {
        guard member.account.valueState == .current,
              member.row.consent == .allowed || member.row.consent == .implicit || member.row.consent == .notRequired else { return [] }
        var result = Set(member.account.windows.filter { $0.current && $0.full == true }.map(\.id))
        guard let ref = member.subscriptionRef, member.isStable, member.id == ref else { return result }
        for forecast in forecasts where forecast.source == member.row.id && forecast.subscriptionRef == ref && forecast.pace == .full {
            if let window = member.account.windows.first(where: { $0.id == forecast.windowId && $0.current }) { result.insert(window.id) }
        }
        return result
    }
    /// WP-15: the producer's run-out forecast (WP-03) for a current window of this same verified subscription, when it
    /// falls before the window's reset; the card writes "约40m用完" in place of the reset time and the footer can alert.
    private func runOutTimes(_ member: EngineAccountMember, forecasts: [WireCockpitForecast], now: Date) -> [String: Date] {
        guard let ref = member.subscriptionRef, member.isStable, member.id == ref, member.account.valueState == .current,
              member.row.consent == .allowed || member.row.consent == .implicit || member.row.consent == .notRequired else { return [:] }
        var result: [String: Date] = [:]
        for forecast in forecasts where forecast.source == member.row.id && forecast.subscriptionRef == ref {
            guard let window = member.account.windows.first(where: { $0.id == forecast.windowId && $0.current }),
                  let runsOut = date(forecast.runsOutAt), runsOut > now,
                  date(window.validUntil).map({ now < $0 }) ?? false else { continue }
            if let reset = date(window.resetsAt), reset <= runsOut { continue }
            result[window.id] = min(result[window.id] ?? runsOut, runsOut)
        }
        return result
    }
    /// The producer's forecast for a current window that reaches its reset: a safe pace with no run-out moment. A window
    /// the producer cannot judge has no forecast, so it is never in this set.
    private func lastingWindowIDs(_ member: EngineAccountMember, forecasts: [WireCockpitForecast], now: Date) -> Set<String> {
        guard let ref = member.subscriptionRef, member.isStable, member.id == ref, member.account.valueState == .current,
              member.row.consent == .allowed || member.row.consent == .implicit || member.row.consent == .notRequired else { return [] }
        var safe = Set<String>(), unsafe = Set<String>()
        for forecast in forecasts where forecast.source == member.row.id && forecast.subscriptionRef == ref {
            guard let window = member.account.windows.first(where: { $0.id == forecast.windowId && $0.current }),
                  date(window.validUntil).map({ now < $0 }) ?? false else { continue }
            let reaches = forecast.runsOutAt == nil && (forecast.pace == .onTrack || forecast.pace == .surplus || forecast.pace == .full)
            if reaches { safe.insert(window.id) } else { unsafe.insert(window.id) }
        }
        return safe.subtracting(unsafe)
    }
    /// DOCK-3.2-50 / DOCK-3.3-09 (amended): a stale member keeps the number it last read for a window until that window
    /// resets. Only a stable member that is its own subscription (or a single unbound account), with a known reading time
    /// and a producer-stated reset (never a guessed end). Never a current window, never a peer's value.
    private func retainedWindow(_ member: EngineAccountMember, _ window: RowsWindow, now: Date) -> EngineRetainedWindow? {
        let row = member.row, account = member.account
        let staleAfterExpiry = date(row.expiresAt).map { now >= $0 } == true && row.stateAfterExpiry?.state == .stale
        // WP-15 keeps producer-declared stale/retained readings until reset. A fresh row that merely reaches its validity
        // deadline is not a retained reading unless the producer explicitly declares that stale transition.
        guard row.state == .stale || account.valueState == .retained || staleAfterExpiry else { return nil }
        guard now.timeIntervalSinceReferenceDate.isFinite,
              row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired,
              member.isStable, member.subscriptionRef == nil || member.subscriptionRef == member.id,
              account.valueState == .current || account.valueState == .retained,
              Set(account.windows.map(\.id)).count == account.windows.count,
              sourceState(member, now: now) == .stale,
              let percent = window.remainingPercent, percent.isFinite, (0...100).contains(percent),
              let observed = date(window.observedAt) ?? date(account.observedAt),
              observed.timeIntervalSinceReferenceDate.isFinite, observed <= now else { return nil }
        // macrevb-1051-1: only a producer-stated reset ends a kept reading. A guessed end (reading time plus duration) can
        // outlive the real reset by hours when the reading was taken near the window's end, so no reset means no kept value.
        // A one-time grant has no reset; its producer-stated expiry ends it in the same way.
        let reset = date(window.resetsAt)
        guard let end = reset ?? (window.role == .other ? date(window.expiresAt) : nil) else { return nil }
        // Q1: the engine's display deadline (reset, or 24 h after this window's own reading) ends a kept value too.
        let until = date(window.displayUntil).map { min($0, end) } ?? end
        guard until.timeIntervalSinceReferenceDate.isFinite, until > now else { return nil }
        return .init(memberID: member.id, windowID: window.id, remainingPercent: percent, resetsAt: reset, observedAt: observed, until: until)
    }
    private func resetEventLinks(_ event: EngineResetEvent) -> [DockCardLink] {
        let order = english
            ? [("original", "Original ↗"), ("aihot", "AIHot ↗"), ("official", "Official source ↗"), ("publication", "Source ↗")]
            : [("aihot", "AIHot ↗"), ("official", "官方来源 ↗"), ("original", "原文 ↗"), ("publication", "来源 ↗")]
        return order.flatMap { kind, label in
            event.sourceLinks.filter { $0.kind == kind }.map { DockCardLink(label: label, url: $0.url) }
        }
    }

    private func resetCountRow(_ member: EngineAccountMember, now: Date) -> (row: DockCardRow, expiry: Date?)? {
        let row = member.row, account = member.account
        guard row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired,
              account.valueState == .current || account.valueState == .retained,
              let facts = account.resetCards, facts.state == .complete || facts.state == .partial,
              facts.count != nil || facts.earliestExpiresAt != nil else { return nil }
        let title = facts.count.map { "↺\($0)" } ?? "↺"
        var details: [String] = []
        if facts.state == .partial { details.append(english ? "Reported subset" : "只含已给出的部分") }
        if facts.truncated { details.append(english ? "Details truncated" : "明细没有列全") }
        if account.valueState == .retained || row.state != .fresh ||
            (date(row.expiresAt).map { now >= $0 } ?? false) ||
            (date(account.freshUntil).map { now >= $0 } ?? false) {
            details.append(WidgetCardText.lastKnownReading.value(english ? .english : .chinese))
        }
        return (.init(id: "reset-count", kind: .reserve, label: english ? "Reserve" : "储备", value: title, detail: details.joined(separator: " · ")),
                date(facts.earliestExpiresAt))
    }

    /// D544: an API account's money in its reported currency ("¥36.00"); without a currency, the grouped number.
    static func apiMoneyText(_ credits: RowsCredits, _ value: Double, english: Bool) -> String {
        if let code = credits.currency, let money = M5CreditsDisplayFormat.currencyText(value, code: code, english: english) { return money }
        return M5CreditsDisplayFormat.moneyText(value, english: english)
    }
    private func displayableCredits(_ account: RowsAccount, now: Date) -> RowsCredits? {
        guard let credits = account.credits, date(credits.displayUntil).map({ now < $0 }) ?? true else { return nil }
        return credits
    }
    /// S9: a reported money balance for a Settings-only line ("$0.00"); nil without a finite money balance.
    private func settingsBalance(_ credits: RowsCredits) -> String? {
        guard let balance = credits.balance, balance.isFinite, balance >= 0, credits.unit == "money" else { return nil }
        if let code = credits.currency, let money = M5CreditsDisplayFormat.currencyText(balance, code: code, english: english) { return money }
        return M5CreditsDisplayFormat.moneyText(balance, english: english)
    }
    private func sourceState(_ member:EngineAccountMember,now:Date) -> SubscriptionSourceState {
        let row=member.row, account=member.account
        guard row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired else { return .denied }
        if row.state == .off && row.reason.code != .neverRead { return .readerDisabled }
        if row.state == .stale || account.valueState == .retained { return .stale }
        if row.state == .fresh && account.valueState == .current {
            if (date(row.expiresAt).map { now >= $0 } ?? false) ||
                (date(account.freshUntil).map { now >= $0 } ?? false) { return .stale }
            return .fresh
        }
        return .unavailable
    }
    private func date(_ stamp: WireTimestamp?) -> Date? {
        guard let stamp else { return nil }
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: stamp.rawValue) ?? ISO8601DateFormatter().date(from: stamp.rawValue)
    }
    /// Preserve only independently matched members with explicit, still-future
    /// account/window evidence. Retained and unknown values are not promoted.
    private func verifiedWindowFacts(_ members: [EngineAccountMember], now: Date) -> [EngineVerifiedWindow] {
        guard now.timeIntervalSinceReferenceDate.isFinite else { return [] }
        return members.flatMap { member -> [EngineVerifiedWindow] in
            let row = member.row, account = member.account
            guard account.route.isKnown, account.route != .knownUnknown else { return [] }
            let memberKey: String
            if let subscriptionRef = member.subscriptionRef {
                guard member.id == subscriptionRef else { return [] }
                memberKey = subscriptionRef
            } else {
                // This is a snapshot-local display key, never a verified ref.
                guard member.isStable, member.id == row.id + "#" + account.route.rawValue else { return [] }
                memberKey = member.id
            }
            let rowCanContainCurrent = row.state == .fresh ||
                (row.state == .stale && (row.reason.code == .staleReading || row.reason.code == .observationTimeUnknown))
            guard member.isStable,
                  row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired,
                  rowCanContainCurrent, let rowDeadline = date(row.expiresAt),
                  let accountDeadline = date(account.freshUntil), accountDeadline > now,
                  let observed = date(account.observedAt), observed <= now,
                  account.valueState == .current,
                  Set(account.windows.map(\.id)).count == account.windows.count else { return [] }
            if now >= rowDeadline && row.stateAfterExpiry?.state != .stale { return [] }
            let windows = account.windows.compactMap { window -> EngineVerifiedWindow? in
                let reset = date(window.resetsAt)
                guard window.current, let windowObserved = date(window.observedAt), windowObserved <= now,
                      let deadline = date(window.validUntil), deadline > now,
                      let windowUntil = EngineResetTimestampContract.bound(account: accountDeadline, window: deadline, reset: reset,
                          assurance: EngineResetTimestampContract.activeAssurance), windowUntil > now,
                      let percent = window.remainingPercent, percent.isFinite, (0...100).contains(percent) else { return nil }
                let until = rowDeadline > now ? min(windowUntil, rowDeadline) : windowUntil
                return .init(memberID: memberKey, windowID: window.id, remainingPercent: percent, resetsAt: reset, issuedAt: now, until: until)
            }
            // #4370: the balance ring of an API account is no window of the reply, so its proof is issued here. Without
            // one the host drops the ring and calls a balance it has just read unreadable. makeInput adds the ring to a
            // fresh row before its deadline only, and the host refuses a proof without a ring.
            guard account.kind == .api, row.state == .fresh, now < rowDeadline,
                  let credits = displayableCredits(account, now: now), let ring = balanceRing(member, credits) else { return windows }
            let until = min(accountDeadline, rowDeadline, date(credits.displayUntil) ?? .distantFuture)
            return windows + [.init(memberID: memberKey, windowID: DockInstrumentProjection.apiBalanceWindowID,
                                    remainingPercent: ring.percent, resetsAt: nil, issuedAt: now, until: until)]
        }
    }
    /// D544: the one ring of an API account, what its chosen basis leaves of the balance; nil without a denominator.
    private func balanceRing(_ member: EngineAccountMember, _ credits: RowsCredits) -> (basis: APIBalanceBasis, percent: Double)? {
        guard let balance = credits.balance, balance >= 0 else { return nil }
        let choice = apiBalanceBasis(member.id)
        return APIBalanceRing.remainingFraction(balance: balance, basis: choice.basis, budget: choice.budget, baseline: credits.baseline)
            .map { (basis: choice.basis, percent: ($0 * 100).rounded()) }
    }
    private func sourceName(_ route:RowsRoute) -> String {
        Self.sourceName(route, english: english)
    }
    /// The account's source label: the route's name, or the finer lane when the reading names one (D563; Token Monitor
    /// connectionPresentation.js:sourceForReading lets `sourceDetail` win over `source`). Antigravity's CLI is named by its
    /// program, "agy", as Pulse does (UsageRoute.swift: `antigravityCLI` -> "agy"), in both languages.
    static func sourceName(_ account: RowsAccount, tool: String, english: Bool) -> String {
        if account.sourceDetail == .cli {
            return GeneratedProviders.catalogue.provider(id: tool)?.native?.cliName ?? (english ? "Tool CLI" : "工具命令行")
        }
        return sourceName(account.route, english: english)
    }
    static func sourceName(_ route: RowsRoute, english: Bool) -> String {
        switch route {
        case .savedLoginApi:return english ? "Saved sign-in":"已有登录"
        case .runtimeRpc:return english ? "Tool runtime":"工具自带接口"
        case .localLog,.localSqlite:return english ? "Local history":"本机历史"
        case .apiKeyApi:return english ? "Configured key":"已配置密钥"
        case .browserSession:return english ? "Browser session":"浏览器会话"
        case .statusLine:return english ? "Tool status line":"工具状态栏"
        case .manual:return english ? "Manual reading":"手动读数"
        case .knownUnknown,.unknown:return english ? "Unknown source":"未知来源"
        }
    }
    private func windowSourceName(_ source: RowsWindowSource?) -> String {
        switch source {
        case .localHistory: return sourceName(.localLog)
        case .runtime: return sourceName(.runtimeRpc)
        case .savedLogin: return sourceName(.savedLoginApi)
        case .apiKey: return sourceName(.apiKeyApi)
        case .other: return english ? "Other source" : "其他来源"
        case .none, .unknown: return sourceName(.knownUnknown)
        }
    }
    private func displayReason(_ cause: ReaderCause, input: DockInstrumentInput, language: SettingsLanguage) -> String {
        // The measured wallet already explains its percentage in the menu readout and its basis on the card.
        if cause.code == RowsCode.usageNotReported.rawValue, input.startingBalanceText != nil { return "" }
        return cause.reason.value(language)
    }
    /// Why this member has no new reading: its account's own failure, else what its row says. A row that needs the Keychain
    /// waits for the user whatever the last read said. The widget and the Glance take the same one (cli/internal/surfaces, `cause`).
    private func cause(_ member: EngineAccountMember, now: Date) -> ReaderCause {
        let (reason, nextStep) = message(member.row, now: now), stated = ReaderCause(reason, nextStep: nextStep)
        let failing: Bool
        switch member.row.state {
        case .needsKeychain: return stated
        case .failed, .stale, .needsAction: failing = true
        default: failing = member.account.valueState == .retained
        }
        return failing ? ReaderCause(member.account.lastFailure, row: stated) ?? stated : stated
    }
    private func message(_ row: RowsRow, now: Date) -> (RowsReason, RowsNextStep?) {
        if let expiry = date(row.expiresAt), now >= expiry, let after = row.stateAfterExpiry {
            return (after.reason, after.nextStep)
        }
        return (row.reason, row.nextStep)
    }
    /// D417: an extra window is named by what it is (MCP, Opus, Fable), from the engine's own short label, never "Other".
    /// Only a window the engine names (a model scope or the MCP allowance) takes that label; the rest keep the role heading.
    private func quotaLabel(_ window:RowsWindow) -> String {
        Self.rowLabel(role: window.role, limitKey: window.limitKey, scoped: window.modelScope != nil, name: text(window.label), english: english)
    }
    /// Limit keys the engine names by what they are: ZCode's MCP allowance, Antigravity's Claude/GPT and Argon groups (b8-owner-1),
    /// Kiro's two monthly pools, Credit and Agent (D507).
    static let namedLimitKeys: Set<String> = ["mcp", "claude_gpt", "gemini_argon", "kiro_credits", "kiro_agentic_requests"]
    static func rowLabel(role:RowsRole, limitKey:String, scoped:Bool, name:String, english:Bool) -> String {
        if let numbered = numberedShort(name, english: english) { return numbered }
        if scoped, let other = otherModelShort(name) { return other }
        if (scoped || namedLimitKeys.contains(limitKey)) && name.count <= 6 { return name }
        return quotaLabel(role, english: english)
    }
    /// G8: an unreviewed per-model quota ("Other model" / 其他模型, numbered when an account has two or more) in the card's
    /// six-character column: "Other", "Other2"; the Chinese form already fits. The cockpit's `otherModelShort` and
    /// desktop/tests/shared/reader-causes.json `otherModel` hold the same.
    static func otherModelShort(_ name: String) -> String? {
        if name == "其他模型" || name.hasPrefix("其他模型 ") { return name }
        if name == "Other model" { return "Other" }
        if name.hasPrefix("Other model "), let n = Int(name.dropFirst("Other model ".count)) { return "Other\(n)" }
        return nil
    }
    /// #2988: the engine numbers a name two windows would share ("Other limit 2", "Weekly 2"); the card's column keeps
    /// the number, so their rows stay apart.
    static func numberedShort(_ name: String, english: Bool) -> String? {
        guard let space = name.lastIndex(of: " "), let number = Int(name[name.index(after: space)...]) else { return nil }
        // Compared without spaces: the engine and the app's own words space "5 hours" differently.
        let base = name[..<space].filter { $0 != " " }
        guard ["Otherlimit", "其他额度", "5hours", "5小时", "Session", "会话", "Daily", "每日",
               "Weekly", "每周", "Monthly", "每月"].contains(String(base)) else { return nil }
        return (english ? "Extra " : "额外 ") + String(number)
    }
    private static func quotaLabel(_ role:RowsRole, english:Bool) -> String {
        switch role {
        case .session:return english ? "5h":"5小时"
        case .weekly:return english ? "Weekly":"每周"
        case .daily,.monthly,.other,.unknown:return english ? "Extra":"额外"
        }
    }
    private func makeInput(_ member:EngineAccountMember, now: Date) -> DockInstrumentInput {
        let row=member.row
        var input = DockInstrumentInput(id: member.id, name: member.name(english:english), windows: [])
        // D42: most catalogue rows carry no vendor key; their tool ID names the mark.
        input.vendorResourceKey = row.vendorKey.flatMap { $0.isEmpty ? nil : $0 } ?? row.id
        input.duplicateAccountTag=member.duplicateTag
        // D661a: the window tag follows the interface language. Only the widget dial opts into the binding-window choice, through forWidgetDial() (ruling 1646b).
        input.englishLabels=english
        input.showUsedPercent = percentageMode == .used
        // A non-fresh row remains non-fresh. The Dock model currently cannot
        // display a current weekly window while its overall input is non-fresh.
        let authorized = row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired
        let rowCurrent = authorized && row.state == .fresh && (date(row.expiresAt).map { now < $0 } ?? true)
        let account=member.account
            let accountCurrent = rowCurrent && account.valueState == .current && (date(account.freshUntil).map { now < $0 } ?? true)
            var currentReading = false, keptReading = false
            // D539: the admitted forecast can turn the ring yellow above the fixed threshold.
            let runOuts = runOutTimes(member, forecasts: source.dockContent.forecasts, now: now)
            for (engineOrder, window) in account.windows.enumerated() {
                let current = accountCurrent && window.current && (date(window.validUntil).map { now < $0 } ?? true)
                let period:DockQuotaPeriod
                switch window.role {
                case .session: period = .fiveHour
                case .daily: period = .day
                case .weekly: period = .week
                case .monthly: period = .month
                case .other,.unknown: period = .other
                }
                var projected=DockQuotaWindowInput(id: window.id, period: period, label: quotaLabel(window),
                    remainingPercent: current ? window.remainingPercent : nil,
                    resetsAt: current ? date(window.resetsAt) : nil,
                    durationSeconds: window.durationSeconds.map { Double($0) })
                // Only known plan-wide session, weekly and monthly limits participate.
                // Named, unknown and model-scoped pools remain card-only.
                let generalLimit = (period == .fiveHour && ["main", "five_hour"].contains(window.limitKey)) ||
                    (period == .week && ["main", "weekly"].contains(window.limitKey)) ||
                    (period == .month && ["main", "monthly"].contains(window.limitKey))
                projected.isGeneral = window.modelScope == nil && window.poolKey == "main" && generalLimit
                projected.cardOrder = engineOrder
                if window.isMonthlyUsage {
                    currentReading = currentReading || current
                    continue
                }
                if current { projected.runOutAt = runOuts[window.id] }
                if current { currentReading = currentReading || window.remainingPercent != nil }
                else if let kept = retainedWindow(member, window, now: now) {
                    // DOCK-3.2-50: the earlier reading stays until its window resets; the host re-checks it.
                    projected.remainingPercent = kept.remainingPercent; projected.resetsAt = kept.resetsAt
                    projected.validity = .retained(observedAt: kept.observedAt, until: kept.until)
                    keptReading = true
                }
                if window.limitKey == "mcp", let count = window.mcpRemaining, count >= 0 {
                    projected.mcpRemaining = count
                }
                input.windows.append(projected)
            }
        func rank(_ period:DockQuotaPeriod) -> Int {
            switch period { case .fiveHour:return 0;case .week:return 1;case .month:return 2;case .day:return 3;case .other:return 4 }
        }
        // Canonicalize each role's tightest first for rings and the shared pin consumer; the card lists by `cardOrder`.
        input.windows.sort { left,right in
            if rank(left.period) != rank(right.period) { return rank(left.period) < rank(right.period) }
            let a=left.remainingPercent ?? .infinity,b=right.remainingPercent ?? .infinity
            return a == b ? left.id < right.id:a < b
        }
        // D544: an API account has no quota window; its one ring is the balance against the chosen basis, with no
        // reset or time dots (no resetsAt, no duration). With no denominator the readout is the money itself.
        let credits = displayableCredits(account, now: now)
        var apiBalance = false
        if account.kind == .api, accountCurrent, let credits, let balance = credits.balance, balance.isFinite, balance >= 0 {
            apiBalance = true
            input.balanceReadout = Self.apiMoneyText(credits, balance, english: english)
            if let left = balanceRing(member, credits) {
                if left.basis == .observedBaseline, let baseline = credits.baseline {
                    input.startingBalanceText = Self.apiMoneyText(credits, baseline, english: english)
                }
                var ring = DockQuotaWindowInput(id: DockInstrumentProjection.apiBalanceWindowID, period: .other, label: APIBalanceRing.ringLabel(basis: left.basis, english: english),
                    remainingPercent: left.percent, resetsAt: nil, durationSeconds: nil)
                ring.showsCardRow = false
                input.windows.append(ring)
            }
        }
        // D228: a current balance-only reading (Grok's X Subscription: a balance, no usage percentage) is a
        // successful read. Its quota stays unknown ("--"), but the card is not presented as a failed one.
        let balanceOnly = accountCurrent && row.reason.code == .usageNotReported && credits?.balance != nil &&
            input.windows.allSatisfy { $0.remainingPercent == nil }
        input.dataState = currentReading || balanceOnly || apiBalance ? .fresh : keptReading ? .stale : .unavailable
        if source.dockContent.status == .ready, accountCurrent, member.isStable, let ref=member.subscriptionRef {
            let admitted=(account.activity ?? []).compactMap { activity -> Date? in
                guard activity.bindingVerified, activity.subscriptionRef == ref,
                      let recorded=date(activity.recordAt), let expiry=date(activity.expiresAt),
                      recorded <= now, now < expiry else { return nil }
                if let childTime = activity.subagentAt {
                    guard row.id == SettingsConnectionTool.claude.rawValue, activity.phase == .model || activity.phase == .tool,
                          let child = date(childTime), recorded < child, child <= now,
                          abs(expiry.timeIntervalSince(child) - 600) < 0.001 else { return nil }
                    return expiry
                }
                let grace:TimeInterval
                switch activity.phase {
                case .model: grace=90
                case .tool: grace=300
                case .fallback: grace=30
                case .finished:
                    // Owner item 49: a turn that ended moments ago still counts, so the gap before the next turn
                    // (Codex writes task_complete, then task_started) does not stop the ring. Ends on its own.
                    let held=recorded.addingTimeInterval(EngineDockWorkingHold.seconds)
                    return now < held ? held : nil
                case .unknown: return nil
                }
                guard abs(expiry.timeIntervalSince(recorded)-grace) < 0.001 else { return nil }
                return expiry
            }
            // One live, verified session is sufficient for this account only. Use
            // the member key, never its shared provider/row ID or a peer's rate.
            if let expiry=admitted.max() {
                input.working = .init(subscriptionID:member.id,bindingVerified:true,fresh:true,
                    observedOutput:false,observedInFlight:true,expiresAt:expiry)
            }
        }
        return input
    }

}

/// Owner item 49 (Pulse-style continuous working ring). Pulse samples each agent's turn state every 2 s
/// (`AgentActivityMonitor.interval`, Pulse v1.12.4 Sources/Pulse/Usage/AgentActivity.swift:534), so a turn that ends and
/// the next that starts within one sample never stops its ring. The same window holds "working" after a finished turn.
enum EngineDockWorkingHold {
    static let seconds: TimeInterval = 2
}
