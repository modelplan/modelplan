// SPDX-License-Identifier: MIT
import Foundation

public enum DockQuotaPeriod: String, Codable, Sendable {
    case fiveHour, day, week, month, other
    // These hints order known period kinds only. They are never a clock/duration observation.
    fileprivate var orderHint: Double {
        switch self { case .fiveHour:return 18_000;case .day:return 86_400;case .week:return 604_800;case .month:return 2_592_000;case .other:return .infinity }
    }
}
/// A provider may attest one window only after its consent, source, account and
/// own validity have been verified. Missing or unknown validity never grants it.
public enum DockWindowValidity: Sendable, Equatable {
    case inheritAggregate
    case verifiedCurrent(until: Date)
    /// DOCK-3.2-50 / DOCK-3.3-09 (amended, D290 item 9): an earlier reading of this same member, kept after a refresh
    /// did not land. Shown only while the input is stale and before `until` (the window's reset); an hour after
    /// `observedAt` the ring and the card dim it. Never current, never an alert, never fresh.
    case retained(observedAt: Date, until: Date)
    case unavailable
}
public struct DockQuotaWindowInput: Sendable {
    public var id: String, period: DockQuotaPeriod, label: String
    public var remainingPercent: Double?, resetsAt: Date?, durationSeconds: TimeInterval?
    /// Participation in named general quota presentation. False is not itself a
    /// model-scope claim; that classification needs an explicit wire field.
    public var isGeneral = true
    /// The read count is for the card only. It does not participate in quota selection.
    public var mcpRemaining: Int64?
    public var validity: DockWindowValidity = .inheritAggregate
    /// The producer's estimated run-out for this current window (WP-03 forecast), when one is admitted. Master spec
    /// D539: a run-out before the reset is a warning even above the fixed threshold.
    public var runOutAt: Date?
    /// D544: false for an API account's balance ring, whose card shows the balance row instead of a quota row.
    public var showsCardRow = true
    /// Where the card lists this window, as the engine ordered it (#2066). `windows` itself may be ordered tightest first
    /// for the ring and the shared pin. Nil keeps the window's place in `windows`.
    public var cardOrder: Int?
    public init(id: String, period: DockQuotaPeriod, label: String, remainingPercent: Double?, resetsAt: Date?, durationSeconds: TimeInterval?) {
        self.id=id;self.period=period;self.label=label;self.remainingPercent=remainingPercent
        self.resetsAt=resetsAt;self.durationSeconds=durationSeconds
    }
}
public struct DockWorkingSignal: Sendable {
    public var subscriptionID: String?
    public var bindingVerified: Bool, fresh: Bool, observedOutput: Bool
    /// Explicit admitted turn evidence is distinct from observed token output.
    public var observedInFlight: Bool
    public var expiresAt: Date?
    public init(subscriptionID: String?, bindingVerified: Bool, fresh: Bool, observedOutput: Bool,
                observedInFlight: Bool = false, expiresAt: Date? = nil) {
        self.subscriptionID=subscriptionID;self.bindingVerified=bindingVerified;self.fresh=fresh;self.observedOutput=observedOutput
        self.observedInFlight=observedInFlight;self.expiresAt=expiresAt
    }
}
/// #3206: the engine's headline of a card with no plan window to speak of. Go picks the window and writes the words.
public struct DockHeadline: Equatable, Sendable {
    public let windowID: String, text: String
    public let kept: Bool, usedUp: Bool
    public init(windowID: String, text: String, kept: Bool, usedUp: Bool) {
        self.windowID = windowID; self.text = text; self.kept = kept; self.usedUp = usedUp
    }
}

public struct DockInstrumentInput: Sendable {
    public var id: String, name: String, alias: String?, vendorResourceKey: String?
    public var duplicateAccountTag:Int?
    public var windows: [DockQuotaWindowInput]
    public var selectedWindowID: String?
    public var showUsedPercent = false
    public var dataState: DockDataState = .unavailable
    public var unavailableReason:String?
    public var working: DockWorkingSignal?
    /// A plugin ring (D327) instead of quota windows: evaluate draws it in the plugin ink and the card shows its rows.
    public var pluginRing: DockPluginRing?
    /// D544: an API account's money ("¥36.00"), shown as the readout when no window gives a percentage (the
    /// "balance only" basis, or no denominator yet). Nil for every subscription, whose readout stays "--".
    public var balanceReadout: String?
    /// The amount behind the current API balance ring when it measures an observed starting balance.
    public var startingBalanceText: String?
    /// D507 / Pulse b22fcc3: windows at 0 % that may run over are full, not used up (ring at 100 % in the normal ink, never red).
    public var fullWindowIDs: Set<String> = []
    /// D661: the Go display verdict for the widget dial.
    public var engineBindingWindowID: String?
    public var headline: DockHeadline?
    /// Legacy engine fallback when the wire has no display verdict.
    public var selectionMemory: DockWindowSelectionMemory?
    /// Window tag language (D661a A1).
    public var englishLabels = false
    /// Enables the widget dial's automatic selection. Menu and console use their own readout.
    public var bindingWindowSelection = false
    /// D661-3 (ruling 1646b): the one place an input opts in. Only the widget dial calls it; every other builder (menu title,
    /// menu lines, readings console, community menu bar, settings) keeps the least-remaining pick and never touches the hold.
    /// An input without a hold memory (not the engine's) stays on the default pick.
    public func forWidgetDial() -> DockInstrumentInput {
        var copy = self
        copy.bindingWindowSelection = engineBindingWindowID != nil || selectionMemory != nil
        return copy
    }
    public init(id: String, name: String, windows: [DockQuotaWindowInput]) {self.id=id;self.name=name;self.windows=windows}
    /// D40 / DOCK-3.5-01: a subscription that shares its name shows "name · alias" when the user
    /// gave it an alias, else the producer's "name · 2" (the first of the group stays plain).
    public var duplicateDisplayName: String {
        guard let tag = duplicateAccountTag, let alias, !alias.isEmpty else { return name }
        let number = " · " + String(tag)
        let base = tag > 1 && name.hasSuffix(number) ? String(name.dropLast(number.count)) : name
        return base + " · " + alias
    }
}
public enum DockQuotaStatus: String, Codable, Hashable, Sendable {case unknown, normal, warning, critical}
/// D399: the inner (5-hour) ring flags urgency by colour and brightness. Warning and critical arcs draw at full strength.
public enum DockRingBrightness {
    public static let urgentOpacity = 1.0
    public static func arcOpacity(base: Double, status: DockQuotaStatus, isInner: Bool) -> Double {
        isInner && (status == .warning || status == .critical) ? max(base, urgentOpacity) : base
    }
}
public struct DockQuotaArc: Equatable, Sendable {
    /// `fraction` is the drawn arc length (D130: remaining in remaining mode, used in used mode).
    /// `remainingFraction` is always the remaining truth (used-up detection, never reversed); `status` is keyed to it too.
    public let windowID: String, fraction: Double?, status: DockQuotaStatus, remainingFraction: Double?
    public init(windowID: String, fraction: Double?, status: DockQuotaStatus, remainingFraction: Double?) {
        self.windowID = windowID; self.fraction = fraction; self.status = status; self.remainingFraction = remainingFraction
    }
    public init(windowID: String, fraction: Double?, status: DockQuotaStatus) {
        self.init(windowID: windowID, fraction: fraction, status: status, remainingFraction: fraction)
    }
}
public struct DockHardLimitProjection: Equatable, Sendable {
    /// Nil when an admitted hard limit already blocks use.
    public let runOutAt: Date?
    public let restoresAt: Date?
    public var isExhausted: Bool { runOutAt == nil }
}

public struct DockInstrumentReading: Equatable, Sendable {
    public let subscriptionID: String, name: String, alias: String?, vendorResourceKey: String?
    public let duplicateAccountTag:Int?
    public let outer: DockQuotaArc?, inner: DockQuotaArc?
    public let selectedWindowID: String?, selectedWindowLabel: String?, selectedResetAt: Date?
    public let remainingPercent: Double?, readout: String, status: DockQuotaStatus
    public let dataState:DockDataState
    public let unavailableReason:String?
    public let timeLeftFraction: Double?
    /// Position count comes from the frozen appearance provider, not quota percentage or a ten-point helper.
    public func litTimePoints(positions: Int) -> Int? {
        guard (1...128).contains(positions),let timeLeftFraction else{return nil}
        // D129: the clock follows the remaining/used choice: time left in remaining mode, time elapsed in used mode.
        let shown = clockShowsElapsed ? 1-timeLeftFraction : timeLeftFraction
        return max(0,min(positions,Int(ceil(shown*Double(positions)))))
    }
    public let isWorking: Bool, jetEligible: Bool
    /// True when the Settings choice is "used": the clock lights time elapsed instead of time left.
    public var clockShowsElapsed = false
    /// DOCK-3.2-50: the shown window is a retained reading an hour old or older. Its number stays, in the dim ink.
    public var readoutDimmed = false
    /// Set for a plugin ring (DockPluginRingProjection): fixed ink, faint outer segment, no status colour.
    public var pluginRing: DockPluginRing? = nil
    /// D661a A1: "5h" / "周" / "wk" drawn before the number, only when the subscription has two or more windows.
    public var windowTag: String? = nil
    public var selectedWindowPeriod: DockQuotaPeriod? = nil
    /// D667: a used-up ring's centre text, when the window comes back ("1天后" / "in 1d"), drawn in the neutral ink in place
    /// of a red "0%". Set by the view for its locale (DockRestoreText); nil everywhere else.
    public var restoreReadout: String? = nil
    /// AUD-07: the selected current window has no included quota left and permits paid overage.
    public var atOverageLimit = false
    /// Subscription-wide hard-limit availability, independent of the displayed quota.
    public var widgetHardLimit: DockHardLimitProjection? = nil
    public var widgetRunOutAt: Date? { widgetHardLimit?.runOutAt }
    /// A transient display frame; the admitted reading and its observation time are never changed.
    /// `shown` keeps the outgoing number on screen while it fades out (G3-98).
    @_spi(DockResourceChecks) public func refreshSweepFrame(progress: Double, readout shown: String? = nil) -> DockInstrumentReading {
        let p = progress.isFinite ? min(1, max(0, progress)) : 1
        func scaled(_ arc: DockQuotaArc?) -> DockQuotaArc? {
            arc.map { .init(windowID: $0.windowID, fraction: $0.fraction.map { $0 * p }, status: $0.status, remainingFraction: ($0.remainingFraction.map { $0 * p })) }
        }
        return DockInstrumentReading(subscriptionID: subscriptionID, name: name, alias: alias,
            vendorResourceKey: vendorResourceKey, duplicateAccountTag: duplicateAccountTag,
            outer: scaled(outer), inner: scaled(inner), selectedWindowID: selectedWindowID,
            selectedWindowLabel: selectedWindowLabel, selectedResetAt: selectedResetAt,
            remainingPercent: remainingPercent, readout: shown ?? readout, status: status, dataState: dataState,
            unavailableReason: unavailableReason, timeLeftFraction: timeLeftFraction,
            isWorking: isWorking, jetEligible: jetEligible, clockShowsElapsed: clockShowsElapsed, readoutDimmed: readoutDimmed,
            pluginRing: pluginRing.map { var r = $0; r.outerFaint *= p; return r }, windowTag: windowTag,
            selectedWindowPeriod: selectedWindowPeriod, restoreReadout: restoreReadout,
            atOverageLimit: atOverageLimit, widgetHardLimit: widgetHardLimit)
    }
    /// Gallery-only fixture: the prototype varies level independently of its fixed 75% arc.
    @_spi(DockResourceChecks) public func comparisonFixture(status: DockQuotaStatus) -> DockInstrumentReading {
        let fixtureOuter = outer.map { DockQuotaArc(windowID: $0.windowID, fraction: $0.fraction, status: status, remainingFraction: ($0.remainingFraction)) }
        return DockInstrumentReading(subscriptionID: subscriptionID, name: name, alias: alias, vendorResourceKey: vendorResourceKey,
            duplicateAccountTag:duplicateAccountTag,
            outer: fixtureOuter, inner: inner, selectedWindowID: selectedWindowID, selectedWindowLabel: selectedWindowLabel,
            selectedResetAt: selectedResetAt, remainingPercent: remainingPercent, readout: readout, status: status,
            dataState: dataState, unavailableReason:unavailableReason, timeLeftFraction: timeLeftFraction, isWorking: isWorking, jetEligible: jetEligible, clockShowsElapsed: clockShowsElapsed, readoutDimmed: readoutDimmed, pluginRing: pluginRing, windowTag: windowTag, selectedWindowPeriod: selectedWindowPeriod, restoreReadout: restoreReadout, atOverageLimit: atOverageLimit, widgetHardLimit: widgetHardLimit)
    }
}

/// D667 (owner 2026-12-09): a used-up ring is dimmed and its centre says when the window comes back, never a red 0 %.
public enum DockRestoreText {
    /// A fresh quota reading whose shown window is at 0 % and not "full" (D507 full windows are normal, not used up).
    public static func isUsedUp(_ r: DockInstrumentReading) -> Bool {
        r.pluginRing == nil && r.dataState == .fresh && r.remainingPercent == 0 && r.status != .normal
    }
    /// "1天后" / "5小时后" / "40分钟后" (en "in 1d" / "in 5h" / "in 40m"): whole days, else whole hours, else minutes.
    public static func text(until reset: Date, now: Date, chinese: Bool) -> String? {
        let seconds = reset.timeIntervalSince(now)
        guard seconds.isFinite, seconds > 0 else { return nil }
        let minutes = Int((seconds / 60).rounded(.up))
        if minutes >= 1440 { let d = minutes / 1440; return chinese ? "\(d)天后" : "in \(d)d" }
        if minutes >= 60 { let h = minutes / 60; return chinese ? "\(h)小时后" : "in \(h)h" }
        return chinese ? "\(minutes)分钟后" : "in \(minutes)m"
    }
    /// The reading with its restore text for this locale and moment (unchanged when it is not used up).
    public static func applied(_ r: DockInstrumentReading, now: Date, chinese: Bool) -> DockInstrumentReading {
        var copy = r
        copy.restoreReadout = isUsedUp(r) ? r.selectedResetAt.flatMap { text(until: $0, now: now, chinese: chinese) } : nil
        return copy
    }
}

public enum TEWidgetTime {
    public static func lastRead(_ observed: Date, now: Date, chinese: Bool, calendar: Calendar = .modelPlan) -> String {
        let calendar = Calendar.modelPlan(of: calendar)
        if calendar.isDate(observed, inSameDayAs: now) {
            let parts = calendar.dateComponents([.hour, .minute], from: observed)
            return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
           calendar.isDate(observed, inSameDayAs: yesterday) {
            return chinese ? "昨天" : "yesterday"
        }
        let parts = calendar.dateComponents([.month, .day], from: observed)
        return "\(parts.month ?? 0)/\(parts.day ?? 0)"
    }

    public static func cannotRead(lastReadAt: Date?, now: Date, chinese: Bool) -> String {
        let message = chinese ? "读不到" : "Can't read"
        guard let lastReadAt else { return message }
        return message + (chinese ? " · 上次成功 " : " · last ok ") + lastRead(lastReadAt, now: now, chinese: chinese)
    }

    public static func duration(until reset: Date?, now: Date, chinese: Bool, compact: Bool = false) -> String? {
        guard let seconds = reset?.timeIntervalSince(now), seconds.isFinite, seconds > 0,
              seconds < Double(Int.max / 60) else { return nil }
        let minutes = Int(ceil(seconds / 60))
        let days = minutes / 1440, hours = minutes / 60 % 24, rest = minutes % 60
        let duration: String
        if days > 0 {
            duration = (chinese ? "\(days)天" : "\(days)d") + (compact || hours == 0 ? "" : (chinese ? "\(hours)时" : " \(hours)h"))
        } else if hours > 0 {
            duration = (chinese ? "\(hours)时" : "\(hours)h") + (compact || rest == 0 ? "" : (chinese ? "\(rest)分" : " \(rest)m"))
        } else {
            duration = chinese ? (compact ? "\(minutes)分" : "\(minutes) 分钟") : "\(minutes)m"
        }
        return duration
    }

    public static func after(until reset: Date?, now: Date, chinese: Bool, compact: Bool = false) -> String? {
        guard let duration = duration(until: reset, now: now, chinese: chinese, compact: compact) else { return nil }
        return chinese ? "\(duration)后" : "in \(duration)"
    }

    /// A one-time grant's end: "5天2时后到期" / "Expires in 5d 2h". It is not a reset, so nothing comes back.
    public static func expires(until expiry: Date?, now: Date, chinese: Bool) -> String? {
        guard let duration = duration(until: expiry, now: now, chinese: chinese) else { return nil }
        return chinese ? "\(duration)后到期" : "Expires in \(duration)"
    }

    public static func earlyRunOut(until runOut: Date?, now: Date, chinese: Bool) -> String? {
        guard let duration = duration(until: runOut, now: now, chinese: chinese) else { return nil }
        return chinese ? "预计\(duration)后用完" : "Est. out in \(duration)"
    }
}

public enum TEWidgetOverage {
    public static func label(chinese: Bool) -> String { chinese ? "超额按量" : "Overage" }

    public static func resetText(until reset: Date?, now: Date, chinese: Bool, compact: Bool = false) -> String? {
        guard let duration = TEWidgetTime.duration(until: reset, now: now, chinese: chinese, compact: compact) else { return nil }
        if compact { return chinese ? "\(duration)后恢复" : "in \(duration)" }
        return chinese ? "\(duration)后恢复" : "resets in \(duration)"
    }

    public static func detail(until reset: Date?, now: Date, chinese: Bool) -> String {
        let title = label(chinese: chinese)
        guard let resetText = resetText(until: reset, now: now, chinese: chinese) else { return title }
        return title + " · " + resetText
    }
}

/// Truth/identity projection only. Fixed artwork/ring geometry belongs to the injected appearance source.
public enum DockInstrumentProjection {
    /// The one rule for whether a window's number may be shown now: every surface reads it through here.
    public static func admittedRemaining(_ w: DockQuotaWindowInput, in input: DockInstrumentInput, now: Date) -> Double? {
        switch w.validity {
        case .inheritAggregate:
            guard input.dataState == .fresh else { return nil }
        case .verifiedCurrent(let deadline):
            // An unavailable/loading source cannot be revived by a window flag.
            guard input.dataState == .fresh || input.dataState == .stale,
                  deadline.timeIntervalSinceReferenceDate.isFinite, now < deadline else { return nil }
        case .retained(let observed, let until):
            // A kept reading never outlives its window: after the reset it is "--" (V1-FINAL §1).
            guard input.dataState == .stale, observed.timeIntervalSinceReferenceDate.isFinite,
                  until.timeIntervalSinceReferenceDate.isFinite, observed <= now, now < until else { return nil }
        case .unavailable:
            return nil
        }
        guard w.resetsAt.map({$0 > now}) ?? true,
              let r=w.remainingPercent, r.isFinite, (0...100).contains(r) else {return nil}
        return r
    }
    public static func isAtOverageLimit(_ window: DockQuotaWindowInput, in input: DockInstrumentInput, now: Date) -> Bool {
        input.dataState == .fresh && input.fullWindowIDs.contains(window.id) && admittedRemaining(window, in: input, now: now) == 0
    }

    private static func bindingCandidate(_ window: DockQuotaWindowInput, in input: DockInstrumentInput,
                                         now: Date) -> DockBindingWindow.Candidate? {
        guard let remaining = admittedRemaining(window, in: input, now: now) else { return nil }
        return .init(id: window.id, remaining: remaining,
                     exhausted: remaining == 0 && !input.fullWindowIDs.contains(window.id),
                     resetsAt: window.resetsAt, runOutAt: input.dataState == .fresh ? window.runOutAt : nil)
    }

    private static func generalHardLimit(_ candidates: [DockBindingWindow.Candidate], in input: DockInstrumentInput,
                                         now: Date) -> DockHardLimitProjection? {
        guard input.dataState == .fresh else { return nil }
        let exhausted = candidates.filter(\.exhausted)
        if !exhausted.isEmpty {
            let resets = exhausted.compactMap(\.resetsAt)
            let recovery = resets.count == exhausted.count ? resets.max() : nil
            return .init(runOutAt: nil, restoresAt: recovery)
        }

        // Pace forecasts assume continued use. The first hard stop interrupts that use.
        return candidates.lazy.compactMap { candidate -> (runOutAt: Date, resetsAt: Date?)? in
            guard candidate.remaining > 0, !input.fullWindowIDs.contains(candidate.id),
                  candidate.runsOutBeforeReset(now: now), let runOut = candidate.runOutAt else { return nil }
            return (runOut, candidate.resetsAt)
        }.min { $0.runOutAt < $1.runOutAt }.map {
            .init(runOutAt: $0.runOutAt, restoresAt: $0.resetsAt)
        }
    }
    /// D544: the id of an API account's one balance ring (it has no quota window, reset or forecast).
    public static let apiBalanceWindowID = "balance"
    public static func evaluate(_ input: DockInstrumentInput, now: Date, redBelow: Double = Double(QuotaColour.defaultRed), yellowBelow: Double = Double(QuotaColour.defaultYellow)) throws -> DockInstrumentReading {
        guard !input.id.isEmpty, input.windows.allSatisfy({!$0.id.isEmpty}), Set(input.windows.map(\.id)).count==input.windows.count else {throw DockLogicError.invalidCatalogue}
        guard now.timeIntervalSinceReferenceDate.isFinite, redBelow.isFinite, yellowBelow.isFinite, (0...100).contains(redBelow), (0...100).contains(yellowBelow) else {throw DockLogicError.invalidTime}
        if let ring = input.pluginRing { return try DockPluginRingProjection.reading(input, ring: ring) }
        func value(_ w: DockQuotaWindowInput) -> Double? { admittedRemaining(w, in: input, now: now) }
        /// DOCK-3.2-50: a retained reading an hour old keeps its number but loses its colour.
        func dimmed(_ w: DockQuotaWindowInput?) -> Bool {
            guard let w, value(w) != nil, case .retained(let observed, _) = w.validity else { return false }
            return DockStaleRule.isDimmed(observedAt: observed, now: now)
        }
        /// D507: a window that may run over is full at 100%, never red or amber.
        func isFull(_ r: Double?, _ w: DockQuotaWindowInput?) -> Bool { (r ?? 1) <= 0 && w.map { input.fullWindowIDs.contains($0.id) } == true }
        // D539 (one rule, QuotaColour.classify): the API balance ring has no forecast, so it turns amber at the shared yellow line like any window. Retained readings keep their number but carry no status colour.
        func status(_ remaining: Double?, _ window: DockQuotaWindowInput? = nil) -> DockQuotaStatus {
            if isFull(remaining, window) { return .normal }
            let fresh = window.map { w in
                if case .retained = w.validity { return false }
                return input.dataState == .fresh
            } ?? false
            let forecast = window.flatMap(\.runOutAt).map { out in
                out.timeIntervalSinceReferenceDate.isFinite && out > now
                    && (window?.resetsAt.map { out < $0 } ?? true)
            } ?? false
            switch QuotaColour.classify(remaining: remaining, fresh: fresh, forecast: forecast, red: redBelow, yellow: yellowBelow) {
            case .none: return .unknown
            case .normal: return .normal
            case .warning: return .warning
            case .critical: return .critical
            }
        }
        let general=input.windows.filter(\.isGeneral)
        // Match the study's ringWindows ordering by typed window length. Restricted
        // model and named pools have already been excluded from `general`.
        let sorted=general.enumerated().sorted { left,right in
            let a=left.element.period.orderHint,b=right.element.period.orderHint
            return a == b ? left.offset < right.offset : a < b
        }.map(\.element)
        // D399 (DOCK-3.2-02): the longer window (weekly, else the longest) is the OUTER ring and the shortest (5 h) the INNER
        // one. A single window is the outer ring alone. Urgency shows as colour and brightness on the inner ring, never as position.
        let shortest=sorted.first, rest=Array(sorted.dropFirst())
        let longer=rest.first { $0.period == .week } ?? rest.last
        let outer=longer ?? shortest, inner=longer == nil ? nil : shortest
        // D661: a pinned window never switches; otherwise the window that will stop the user first (CodexBar order, D661a hysteresis).
        let candidates = general.compactMap { bindingCandidate($0, in: input, now: now) }
        // A pinned window never reaches the selection, so it never touches the hold either: the card evaluates every window
        // with a pin (DockCardContent), and those single-window passes used to overwrite the held window.
        let pinned=input.selectedWindowID.flatMap{id in general.first{$0.id==id}}
        var automatic: DockQuotaWindowInput? = nil
        if pinned == nil && input.bindingWindowSelection {
            if let id = input.engineBindingWindowID {
                automatic = input.windows.first { $0.id == id && value($0) != nil }
            } else {
                automatic = DockBindingWindow.select(candidates, now: now, memory: input.selectionMemory)
                    .flatMap { candidate in general.first { $0.id == candidate.id } }
            }
        }
        let selected=pinned
            ?? automatic ?? general.filter{value($0) != nil}.min{value($0)!<value($1)!} ?? general.first
        let windowTag=general.count>=2 ? selected.flatMap{DockBindingWindow.tag(period:$0.period,english:input.englishLabels)} : nil
        let remaining=selected.flatMap(value), selectedStatus=status(remaining, selected)
        let widgetHardLimit = generalHardLimit(candidates, in: input, now: now)
        let shown=remaining.map{input.showUsedPercent ? 100-$0:$0}
        let text=shown.map{v in (v.rounded()==v ? String(Int(v)):String(v))+"%"} ?? (input.dataState == .fresh ? input.balanceReadout : nil) ?? "--"
        var time:Double?
        if let selected, value(selected) != nil, let reset=selected.resetsAt, reset>now,
           let duration=selected.durationSeconds, duration.isFinite, duration>0 {
            time=max(0,min(1,reset.timeIntervalSince(now)/duration))
        }
        let working=input.working.map { signal in
            signal.bindingVerified && signal.fresh && signal.subscriptionID == input.id &&
            (signal.observedOutput || (signal.observedInFlight && signal.expiresAt != nil)) &&
            (signal.expiresAt.map { now < $0 } ?? true)
        } == true && input.dataState == .fresh
        func arc(_ w:DockQuotaWindowInput?) -> DockQuotaArc? {w.map{let r=value($0),full=isFull(r,$0);return DockQuotaArc(windowID:$0.id,fraction:full ? 1 : r.map{(input.showUsedPercent ? 100-$0:$0)/100},status:status(r,$0),remainingFraction:full ? 1 : (r.map{$0/100}))}}
        return DockInstrumentReading(subscriptionID:input.id,name:input.name,alias:input.alias,vendorResourceKey:input.vendorResourceKey,duplicateAccountTag:input.duplicateAccountTag,
            outer:arc(outer),inner:arc(inner),selectedWindowID:selected?.id,selectedWindowLabel:selected?.label,
            selectedResetAt:selected.flatMap { value($0) == nil ? nil : $0.resetsAt },
            remainingPercent:remaining,readout:text,status:selectedStatus,dataState:input.dataState,
            unavailableReason:(remaining == nil || input.dataState == .stale) ? input.unavailableReason : nil,timeLeftFraction:time,isWorking:working,jetEligible:working && remaining != nil,clockShowsElapsed:input.showUsedPercent,readoutDimmed:dimmed(selected),windowTag:windowTag,
            selectedWindowPeriod: selected?.period,
            atOverageLimit: selected.map { isAtOverageLimit($0, in: input, now: now) } ?? false,
            widgetHardLimit: widgetHardLimit)
    }
}

public enum TEWidgetTimeline {
    /// Matches the Deck's tape: use only an admitted live window, with its first reset and the producer's paced estimate.
    public static func preview(_ reading: DockInstrumentInput, now: Date, at: Date) -> DockInstrumentInput {
        var result = reading
        result.engineBindingWindowID = nil
        result.selectionMemory = nil
        result.windows = reading.windows.map { window in
            var projected = window
            guard let remaining = DockInstrumentProjection.admittedRemaining(window, in: reading, now: now) else {
                projected.validity = .unavailable
                return projected
            }
            projected.validity = .inheritAggregate
            if let reset = window.resetsAt, at >= reset {
                projected.remainingPercent = 100
                projected.mcpRemaining = nil
                projected.resetsAt = nil
                projected.runOutAt = nil
            } else if let out = window.runOutAt, out > now, window.resetsAt.map({ out < $0 }) ?? true {
                let fraction = out.timeIntervalSince(at) / out.timeIntervalSince(now)
                projected.remainingPercent = max(0, min(1, fraction)) * remaining
            }
            return projected
        }
        return result
    }
}
