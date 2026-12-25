// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCore
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

/// Presentation locators never assert a subscription ref or verified account join.
public enum DockCardReadingState: Equatable, Sendable { case ok, loading, stale, errorLastGood, error }
public struct DockWindowObservation: Sendable {
    public let sourceName: String
    public let observedAt: Date?
    // Retained provenance conveys neither a numeric reading nor an active reset deadline.
    var verifiedRetained = false
}

public struct DockContentRow: Sendable {
    public let input: DockInstrumentInput
    public let reason: String
    public let nextStep: String
    /// D41: the label of a local action the card offers for this row; empty when none.
    public var actionLabel = ""
    public let originalObservedAt: Date?
    public let plan:String, sourceName:String
    public let resetTimes:[String:Date]
    public let windowDescriptions:[String:String]
    public let additionalRows:[DockCardRow]
    let resetCountExpiry: Date?
    public let links: [DockCardLink]
    public let windowObservations: [String: DockWindowObservation]?
    public let cardReadingState: DockCardReadingState
    /// WP-15: a window's admitted run-out forecast (WP-03), before its reset; the card row says "约40m用完" instead.
    public let runOutTimes: [String: Date]
    /// D507 step 3: windows whose limit may run over (producer pace "full"). At 100% such a window is full, never used up.
    public let fullWindowIDs: Set<String>
    /// Windows that are one-time grants (Kiro bonus credits) and when they lapse. An expiry is worded as one and is never a reset.
    public var expiryTimes: [String: Date] = [:]
    /// D507: windows the reading itself marks "may run over", kept readings included.
    var mayRunOverWindowIDs: Set<String> = []
    /// Windows the engine's current forecast says reach their reset (a safe pace and no run-out moment).
    var lastingWindowIDs: Set<String> = []
    /// #2088: an API account pays as it goes; `paidToday` is today's spend at list price when the history has it.
    var payAsYouGo = false
    var paidToday: String?
    /// #2971: a pay-as-you-go wallet's balance as last read, kept through a failed read.
    var walletAmount: String?
    /// #2392: the confirmed refill of the shown window, as the engine reports it.
    var widgetRefill: TEWidgetRefillFact?
    /// D466: this subscription's published peak windows (empty when the producer sends none); `hasPeakRules` is whether it
    /// has peak rules at all, so "now off-peak" can be said.
    public var peaks: [DockPeakWindow] = []
    public var hasPeakRules = false
    /// b8-owner-65: this subscription's announced official resets with a scheduled time (`EngineResetEvent.scheduledResetFact`).
    /// They are timed facts like a window reset, so they stay in "接下来" whether or not the news clock still shows a dot.
    public var officialResets: [DockNextFact] = []
    /// The failure is one the user has to act on (`DockCellMustAct`).
    public var needsUser = false
    public init(input: DockInstrumentInput, reason: String, nextStep: String, originalObservedAt: Date? = nil,
                plan:String="",sourceName:String="",resetTimes:[String:Date]=[:],windowDescriptions:[String:String]=[:],additionalRows:[DockCardRow]=[],resetCountExpiry: Date? = nil,links:[DockCardLink]=[],windowObservations:[String:DockWindowObservation]?=nil,cardReadingState:DockCardReadingState?=nil,runOutTimes:[String:Date]=[:],fullWindowIDs:Set<String>=[]) {
        self.input = input; self.reason = reason; self.nextStep = nextStep; self.runOutTimes = runOutTimes; self.fullWindowIDs = fullWindowIDs
        self.originalObservedAt = originalObservedAt
        self.plan=plan;self.sourceName=sourceName;self.resetTimes=resetTimes;self.windowDescriptions=windowDescriptions;self.additionalRows=additionalRows;self.resetCountExpiry=resetCountExpiry;self.links=links
        self.windowObservations = windowObservations
        self.cardReadingState = cardReadingState ?? {
            switch input.dataState { case .fresh: return .ok; case .loading: return .loading; case .stale: return .stale; case .unavailable: return .error }
        }()
    }
    private func cardAge(at now:Date,english:Bool) -> String {
        CommunityObservationAge.cardText(observedAt: originalObservedAt, now: now, english: english)
    }
    public func cardSourceAndAge(at now:Date,english:Bool,selectedWindowID:String?=nil) -> String {
        if let selectedWindowID, windowObservations != nil {
            return observationText(for: selectedWindowID, at: now, english: english)
        }
        let age = cardAge(at: now, english: english)
        return sourceName.isEmpty ? age : sourceName + " · " + age
    }
    private func observationText(for windowID: String?, at now: Date, english: Bool) -> String {
        let fact = windowID.flatMap { id -> DockWindowObservation? in
            guard let window = input.windows.first(where: { $0.id == id }) else { return nil }
            if case .verifiedCurrent(let until) = window.validity, now >= until { return nil }
            return windowObservations?[id]
        }
        let source = fact?.sourceName ?? (english ? "Unknown source" : "未知来源")
        let age = CommunityObservationAge.cardText(observedAt: fact?.observedAt, now: now, english: english)
        return source + " · " + age
    }

    /// DOCK-3.8-50 (V1-FINAL §2, board-3 item 5): the card header's right side is only the age of the reading the ring
    /// shows, "3 分钟前更新" / "Updated 3 min ago". The source moved to Settings' diagnostics. A kept reading names its own age.
    public func cardUpdatedText(at now: Date, language: SettingsLanguage, selectedWindowID: String? = nil) -> String {
        WidgetCardText.updated(WidgetCardText.age(observedAt: cardObservedAt(selectedWindowID: selectedWindowID), now: now)).value(language)
    }
    /// Master spec header (D474): over an hour old, the age is drawn in ink-3.
    public func cardAgeOverAnHour(at now: Date, selectedWindowID: String? = nil) -> Bool {
        guard let observed = cardObservedAt(selectedWindowID: selectedWindowID) else { return false }
        let seconds = now.timeIntervalSince(observed)
        return seconds.isFinite && seconds >= 3600
    }
    func cardObservedAt(selectedWindowID: String?) -> Date? {
        var observed = originalObservedAt
        if let window = selectedWindowID.flatMap({ id in input.windows.first { $0.id == id } }) {
            if case .retained(let at, _) = window.validity { observed = at }
            else if let fact = windowObservations?[window.id]?.observedAt { observed = fact }
        }
        return observed
    }
    /// Master spec S4 / decision 1 (D474): a quota row's line 1 is always the real reset, "5d18h 后重置"; blank when it is
    /// not known (board-3: no "--" there). The estimate moved to line 2 (`cardRowSecondLines`). No per-row source or age.
    public func cardRowDetails(at now: Date, language: SettingsLanguage) -> [String: String] {
        return input.windows.reduce(into: [:]) { result, window in
            var detail = ""
            if let reset = resetTimes[window.id] ?? window.resetsAt, let m = Self.minutes(until: reset, now: now) {
                detail = WidgetCardText.resetsIn(DockWidgetFigures.duration(minutes: m)).value(language)
            } else if let expiry = expiryTimes[window.id], let m = Self.minutes(until: expiry, now: now) {
                detail = WidgetCardText.expiresIn(DockWidgetFigures.duration(minutes: m)).value(language)
            }
            if let description = windowDescriptions[window.id], !description.isEmpty, description != window.label {
                detail = detail.isEmpty ? description : description + " · " + detail
            }
            result[window.id] = detail
        }
    }
    private static func minutes(until date: Date, now: Date) -> Double? {
        let seconds = date.timeIntervalSince(now)
        guard seconds.isFinite, seconds > 0, seconds < Double(Int.max / 60) else { return nil }
        return ceil(seconds / 60)
    }
    /// Master spec S4 / decision 1 (D474): a quota row's line 2, for a current reading only. Used up: "已用完". An estimate
    /// before the reset: "预计 40m 后用完" (the projection colours it the one run-out red, D514). Otherwise, with a reset
    /// ahead, or a window that lasts to its reset: nothing (D522: silence means fine). A kept or failing reading says nothing here.
    public func cardRowSecondLines(at now: Date, language: SettingsLanguage) -> [String: DockCardSecondLine] {
        guard cardReadingState == .ok else { return [:] }
        return input.windows.reduce(into: [:]) { result, window in
            guard let remaining = DockInstrumentProjection.admittedRemaining(window, in: input, now: now) else { return }
            let resetDate = resetTimes[window.id] ?? window.resetsAt
            let runsOutBeforeReset = runOutTimes[window.id].map { runOut in resetDate.map { runOut < $0 } ?? true } ?? false
            if remaining <= 0 && fullWindowIDs.contains(window.id) {
                return // D522: a full window (may run over) has no second line; the ring at 100% in the normal ink says it
            } else if remaining <= 0 {
                result[window.id] = .init(kind: .usedUp, text: WidgetCardText.usedUp.value(language))
            } else if DockPlentyHint.applies(period: window.period, remainingPercent: remaining, minutesToReset: resetDate.flatMap { Self.minutes(until: $0, now: now) }, runsOutBeforeReset: runsOutBeforeReset) {
                result[window.id] = .init(kind: .plenty, text: WidgetCardText.plentyHint.value(language))
            } else if let runOut = runOutTimes[window.id], let m = Self.minutes(until: runOut, now: now) {
                result[window.id] = .init(kind: .estimate, text: WidgetCardText.estimateOut(DockWidgetFigures.duration(minutes: m)).value(language))
            }
        }
    }
    /// D466 section 5: the card's "接下来" block, the same lines as the cockpit strip hover. It replaces the footer alert
    /// sentence, which repeated the quota row above it.
    func cardNextRows(at now: Date, english: Bool, inAlert: Bool = false, calendar: Calendar = .current) -> [DockCardRow] {
        var facts = [DockNextFact]()
        for window in input.windows where window.isGeneral {
            guard let reset = resetTimes[window.id] ?? window.resetsAt, reset > now else { continue }
            switch window.period {
            case .fiveHour: facts.append(DockNextFact(kind: .fiveHourReset, at: reset))
            case .week: facts.append(DockNextFact(kind: .weeklyReset, at: reset))
            case .month: facts.append(DockNextFact(kind: .monthlyReset, at: reset))
            case .day, .other: break
            }
        }
        // b8-owner-65: an announced official reset is a timed fact too ("明天 16:00 前 官方额度重置 · 已公告").
        facts += officialResets.filter { $0.kind == .officialReset && $0.at > now }
        // D519: the card says the run-out once, in its quota row's second line; 接下来 does not repeat it (the cockpit
        // calendar and its Next list keep the clock form).
        return DockNextBlock.rows(facts: facts, peaks: peaks, hasPeakRules: hasPeakRules, now: now, english: english, inAlert: inAlert, calendar: calendar)
    }
    /// The reserve brightens under an alert only when a reset is there to use (V1-FINAL §2 item 5).
    /// macrevb-1051-2: judged at presentation time; a positive count whose earliest expiry has passed is not spendable.
    func hasResetAvailable(at now: Date) -> Bool {
        guard let value = additionalRows.first(where: { $0.id == "reset-count" })?.value,
              Int(String(value.drop { $0 == "↺" })).map({ $0 > 0 }) ?? false else { return false }
        if let expiry = resetCountExpiry, expiry <= now { return false }
        return true
    }

    public func cardBadge(at now:Date,english:Bool) -> String {
        let age=cardAge(at:now,english:english)
        switch cardReadingState {
        case .ok: return ""
        case .loading: return english ? "Reading" : "读取中"
        case .stale: return age
        case .errorLastGood: return english ? "Read failed · showing " + age : "读取失败 · 保留 " + age + "的读数"
        case .error: return reason.isEmpty ? (english ? "Read failed · no reading" : "读取失败 · 无可用读数") : reason
        }
    }
    /// card.js: one reserve line, reset cards and credits on the left and the earliest expiry on the right.
    func cardAdditionalRows(at now: Date, english: Bool, usesTETime: Bool = false) -> [DockCardRow] {
        let count = additionalRows.first { $0.id == "reset-count" }, credits = additionalRows.first { $0.id == "credits" }
        guard count != nil || credits != nil else { return additionalRows }
        var expiryText = ""
        if let expiry = resetCountExpiry, count != nil {
            let seconds = expiry.timeIntervalSince(now)
            if seconds.isFinite, seconds < Double(Int.max) {
                if seconds <= 0 { expiryText = english ? "expired" : "已到期" }
                else if usesTETime {
                    expiryText = TEWidgetTime.duration(until: expiry, now: now, chinese: !english)
                        .map { english ? "expires in " + $0 : $0 + "后到期" } ?? ""
                }
                else {
                    let duration = Self.expiryDuration(Int(ceil(seconds / 60)))
                    expiryText = english ? "exp in " + duration : duration + " 后到期"
                }
            }
        }
        // The count and the credits can carry the same note; the folded line says it once.
        var seen = Set<String>()
        let notes = ([expiryText] + [count?.detail ?? "", credits?.detail ?? ""].flatMap { $0.components(separatedBy: " · ") })
            .filter { !$0.isEmpty && seen.insert($0).inserted }
        // The line is plain labelled text ("Resets 1 · Credits 19,614"), never an icon plus bare figures and never swapped on hover.
        // Master spec §5.1 / C7 (D474): within 48 h the expiry clause is amber (the row tone colours only the clause, which
        // leads the detail); never a dot, never the ring.
        let soon = count != nil && ReserveExpiry.soon(resetCountExpiry, now: now)
        let label = english ? "Reserve" : "储备"
        var value = Self.reserveText(resets: count?.value, credits: credits?.value, creditsClass: credits?.hint ?? "", creditsLabel: credits?.label ?? "", english: english)
        // Banked resets alone read "Reserve 1 · expires in 16d 23h" on the TE card.
        if usesTETime, credits == nil, let resets = count?.value {
            let number = String(resets.drop { $0 == "↺" })
            value = number.isEmpty ? "--" : english ? number : number + " 次"
        }
        let reserve = DockCardRow(id: "reserve", kind: .reserve, label: label, value: value,
            detail: notes.joined(separator: " · "), tone: soon ? .warning : .unknown)
        var placed = false
        return additionalRows.flatMap { row -> [DockCardRow] in
            guard row.id == "reset-count" || row.id == "credits" else { return [row] }
            if placed { return [] }
            placed = true
            return [reserve]
        }
    }
    /// The reserve line's text with each figure named. `resets` is the reset-count row's value ("↺1");
    /// `creditsClass` is the producer's classification on the credits row ("credits", "money" or "" when the unit is unclassified).
    /// Only a classified figure is called Credits or Balance; an unclassified unit keeps the row's own neutral name and its unit text.
    static func reserveText(resets: String?, credits: String?, creditsClass: String = "", creditsLabel: String = "", english: Bool) -> String {
        var parts = [String]()
        if let resets {
            let number = String(resets.drop { $0 == "↺" })
            parts.append((english ? "Banked resets " : "额外重置 ") + (number.isEmpty ? "--" : number))
        }
        if let credits {
            switch creditsClass {
            case "money": parts.append((english ? "Balance " : "余额 ") + credits)
            case "credits":
                let number = credits.replacingOccurrences(of: english ? " credits" : " 点数", with: "")
                parts.append((english ? "Credits " : "点数 ") + number)
            // The row already says "Reserve"; a credits row named the same is not named twice (owner 2026-11-28).
            default: parts.append(creditsLabel.isEmpty || creditsLabel == (english ? "Reserve" : "储备") ? credits : creditsLabel + " " + credits)
            }
        }
        return parts.joined(separator: " · ")
    }
    public func resetDetails(at now:Date,english:Bool,selectedWindowID:String?=nil) -> [String:String] {
        let selectedObservation = selectedWindowID.map { observationText(for: $0, at: now, english: english) }
        return input.windows.reduce(into:[:]) { result,window in
            var detail=Self.resetDetail(resetTimes[window.id] ?? window.resetsAt,now:now,english:english)
            if let expiry = expiryTimes[window.id], let m = Self.minutes(until: expiry, now: now) {
                detail = WidgetCardText.expiresIn(Self.compactDuration(Int(m))).value(english ? .english : .chinese)
            }
            if let description = windowDescriptions[window.id], !description.isEmpty, description != window.label {
                detail = description + " · " + detail
            }
            // The header names the selected window's source and age; a row repeats it only when it differs.
            if windowObservations != nil {
                let own = observationText(for: window.id, at: now, english: english)
                if own != selectedObservation { detail += " · " + own }
            }
            result[window.id] = detail
        }
    }
    private static func resetDetail(_ reset:Date?,now:Date,english:Bool) -> String {
        guard let reset else { return "--" }
        let seconds=reset.timeIntervalSince(now)
        guard seconds.isFinite,seconds < Double(Int.max/60) else { return "--" }
        guard seconds > 0 else { return english ? "Reset time passed":"已过重置时间" }
        // D40: the card's compact form, so it fits the 85 pt column: "18m", "3h18", "5d20h";
        // "5d20h 后重置" / "resets 5d20h". Prototype: opus-r7/src/rocket-r1/window-time.js:6
        // (duration, imported as dhm by card.js:46) and strings/card.js:13 (card.resetIn).
        let minutes=Int(ceil(seconds/60))
        return english ? "resets in "+compactDuration(minutes):compactDuration(minutes)+" 后重置"
    }
    /// card.js expiryDuration: an expiry under two days stays in hours, "30h", "30h05".
    static func expiryDuration(_ minutes:Int) -> String {
        guard minutes >= 60, minutes < 48*60 else { return compactDuration(minutes) }
        return "\(minutes/60)h"+(minutes%60 == 0 ? "":String(format:"%02d",minutes%60))
    }
    static func compactDuration(_ minutes:Int) -> String {
        if minutes < 60 { return "\(minutes)m" }
        if minutes < 1440 { return "\(minutes/60)h"+String(format:"%02d",minutes%60) }
        return "\(minutes/1440)d\(minutes%1440/60)h"
    }
    public func sourceAndAge(at now: Date) -> String {
        CommunityObservationAge.text(observedAt: originalObservedAt, now: now)
    }
}
typealias CommunityUnboundDockRow = DockContentRow

enum CommunityUnboundDockRows {
    static func make(_ snapshot: JoinedSnapshot, diagnostics: StoreDiagnostics, now: Date,
                     canonicalConsent: ConsentPreview? = nil, language: SettingsLanguage? = nil) -> [CommunityUnboundDockRow] {
        /// One language when the caller knows the choice; both at once only for callers that do not (legacy probes).
        func both(_ english: String, _ chinese: String) -> String {
            guard let language else { return english + " / " + chinese }
            return language == .english ? english : chinese
        }
        let readable = CommunityReaderReason.isReadable(snapshot, diagnostics: diagnostics, now: now)
        let allowed = Set((canonicalConsent?.mode == .off ? [] : canonicalConsent?.tools ?? []).filter(\.allowed).map { canonical($0.id) })
        let connections = snapshot.personal.connections ?? []
        let sources = snapshot.personal.sources ?? []
        func guidance(_ provider: String, current: Bool) -> (String, String) {
            let source = sources.first { $0.source == "native:" + provider }
            let connection = connections.first { canonical($0.id) == provider }
            let pendingCodes: Set<String> = ["missing", "no-reading", "not-enabled", "not read yet", "not-read-yet", "not_read_yet", "pending"]
            let extraCodes: Set<String> = ["consent_required", "keychain_choice_needed", "keychain_denied", "not_detected", "expired", "stale", "unsupported_schema", "reader_error", "parse_error", "timeout", "runtime_missing", "not_found", "rpc_error", "closed", "region_refused", "no_key", "key_missing", "error", "unavailable"]
            let machineCodes: Set<String> = pendingCodes.union(extraCodes)
            let reasonCode = (source?.reason).flatMap { machineCodes.contains($0) ? $0 : nil }
            func next(_ fallback: String) -> String {
                let nativeRemedy = source.flatMap { value -> String? in
                    guard ["consent_required", "keychain_choice_needed", "keychain_denied"].contains(value.status),
                          let reason = value.reason, !machineCodes.contains(reason) else { return nil }
                    return reason
                }
                guard let text = nativeRemedy ?? connection?.quota?.nextStep,
                      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf8.count <= 512,
                      !text.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return fallback }
                return text
            }
            // D87 slice 4: the shared table names the cause and its one action; no lumped line.
            func causeResult(_ code: String?) -> (String, String)? {
                guard let code, let entry = ReaderCauseTable.entry(code: ReaderCauseTable.outsideSettings(code), tool: provider, toolName: title(provider, language)) else { return nil }
                return (both(entry.reason.english, entry.reason.chinese), next(both(entry.action.english, entry.action.chinese)))
            }
            if current { return (both("Local account reading", "本地账户读数"), next(both("Check connected tools in Settings", "在设置检查已连接工具"))) }
            let status = source?.status ?? connection?.quota?.status
            let nativeFailure = source.map { ["consent_required", "unavailable", "error", "stale", "expired", "unsupported_schema", "keychain_choice_needed", "keychain_denied"].contains($0.status) || reasonCode.map { !pendingCodes.contains($0) } == true } ?? false
            let code = nativeFailure ? reasonCode ?? source?.status : reasonCode ?? connection?.quota?.reason ?? connection?.quotaAccess?.blocked ?? status
            // The engine's own failure code (Codex's account snapshot reports `codex-account`) beats a generic status.
            var causeCode: String? = source?.errorCode
            if causeCode == nil, provider == "codex" {
                causeCode = sources.first(where: { $0.source == "codex-account" })?.errorCode
            }
            if let causeCode, causeCode != "other", let result = causeResult(causeCode) { return result }
            if provider == "claude", ["consent_required", "keychain_choice_needed", "keychain_denied"].contains(code ?? "") {
                return (code == "keychain_denied" ? both("Keychain permission denied", "钥匙串许可被拒绝") : both("Keychain permission required", "需要钥匙串许可"),
                        next(both("Allow Keychain for Claude Code in Settings", "在设置允许Claude Code使用钥匙串")))
            }
            if !nativeFailure, allowed.contains(provider),
               ["missing", "no-reading", "not-enabled", "not read yet", "not-read-yet", "not_read_yet", "pending"].contains(status ?? "") || ["missing", "not read yet", "not-read-yet", "not_read_yet", "pending"].contains(code ?? "") || code == nil {
                return (both("Waiting for first reading", "等待首次读取"), next(both("Check this tool in Settings", "在设置检查此工具")))
            }
            switch code {
            case "consent_required": return (both("Reader permission required", "需要读取许可"), next(both("Review consent in Settings", "在设置检查授权")))
            case "not_detected": return (both("Reader not detected", "未检测到读取组件"), next(both("Sign in to the tool, then check Settings", "登录工具后在设置检查")))
            case "expired", "stale": return (both("Reading expired", "读数已过期"), next(both("Check this tool in Settings", "在设置检查此工具")))
            case "unsupported_schema": return (both("Reader update required", "需要更新读取组件"), next(both("Check component updates in Settings", "在设置检查组件更新")))
            case "not_found", "rpc_error", "closed", "region_refused", "no_key", "key_missing":
                return causeResult(code) ?? (both("Reading unavailable", "读取暂不可用"), next(both("Check reader status in Settings", "在设置检查读取状态")))
            // A bare `timeout` or `runtime_missing` reason string (no engine errorCode) stays the generic line; the
            // specific cause above comes from the engine's errorCode.
            case "reader_error", "parse_error", "timeout", "runtime_missing", "error", "unavailable": return (both("Reading unavailable", "读取暂不可用"), next(both("Check reader status in Settings", "在设置检查读取状态")))
            default: return (both("No current reading", "还没有当前读数"), next(both("Check connected tools in Settings", "在设置检查已连接工具")))
            }
        }
        var result: [CommunityUnboundDockRow] = [], represented = Set<String>(), emitted = Set<String>()
        var used = Set((snapshot.personal.subscriptions ?? []).map(\.subscriptionRef) + (snapshot.personal.accounts ?? []).compactMap { $0.subscription?.subscriptionRef })
        func locator(_ base: String) -> String { var id = base; while used.contains(id) { id += "." }; used.insert(id); return id }
        var offset = 0
        for (index, account) in (snapshot.personal.accounts ?? []).enumerated() {
            let provider = canonical(account.source), windows = account.windows ?? []
            defer { offset += windows.count }
            represented.insert(provider)
            var current = false
            let values = windows.enumerated().map { wi, window -> DockQuotaWindowInput in
                let position = offset + wi
                let quota = snapshot.presentation.quotas.indices.contains(position) ? snapshot.presentation.quotas[position] : nil
                let bound = account.subscription?.subscriptionRef.isEmpty == false
                let valid = readable && account.stale != true && quota?.source == account.source && quota?.kind == window.kind && quota?.reason == nil && quota?.observedAt.map { $0 <= now } == true && window.reason == nil && window.unknownReason == nil && (!bound || account.subscription?.status == "verified")
                current = current || (valid && quota?.remaining != nil)
                return .init(id: "account.\(index).window.\(wi)", period: .other, label: window.kind, remainingPercent: valid ? quota?.remaining : nil, resetsAt: valid ? window.resetsAt?.date : nil, durationSeconds: nil)
            }
            let id: String
            if let ref = account.subscription?.subscriptionRef, !ref.isEmpty { id = ref }
            else { id = locator("presentation.account.\(index)") }
            guard emitted.insert(id).inserted else { continue }
            let (reason, next) = guidance(provider, current: current)
            var input = DockInstrumentInput(id: id, name: title(provider, language), windows: values)
            input.vendorResourceKey = ProviderMarks.vendorKey(provider)
            input.dataState = current ? .fresh : .unavailable
            if !current { input.alias = title(provider, language) + " · " + reason }
            result.append(.init(input: input, reason: reason, nextStep: next, originalObservedAt: account.observedAt?.date))
        }
        var providers: [String] = []
        for tool in canonicalConsent?.tools ?? [] where allowed.contains(canonical(tool.id)) {
            let key = canonical(tool.id); if !providers.contains(key) { providers.append(key) }
        }
        for source in sources where source.source.hasPrefix("native:") {
            let key = canonical(source.source); if !providers.contains(key) { providers.append(key) }
        }
        for connection in connections where allowed.contains(canonical(connection.id)) {
            let key = canonical(connection.id); if !providers.contains(key) { providers.append(key) }
        }
        for (index, provider) in providers.enumerated() where !represented.contains(provider) {
            let (reason, next) = guidance(provider, current: false)
            var input = DockInstrumentInput(id: locator("presentation.connection.\(index)"), name: title(provider, language), windows: [])
            input.alias = title(provider, language) + " · " + reason; input.dataState = .unavailable
            result.append(.init(input: input, reason: reason, nextStep: next, originalObservedAt: connections.first { canonical($0.id) == provider }?.quota?.at?.date))
        }
        return result
    }
    static func canonical(_ value: String) -> String {
        var id = value.lowercased()
        for prefix in ["native:", "codexbar:"] where id.hasPrefix(prefix) { id = String(id.dropFirst(prefix.count)) }
        return id == "claude-code" ? "claude" : id == "openai" ? "codex" : id
    }
    private static func title(_ id: String, _ language: SettingsLanguage?) -> String {
        SettingsConnectionTool(rawValue: id)?.title ?? (id == "amp" ? "Amp" : (language.map { $0 == .english ? "Reader" : "用量读取" } ?? "Reader / 用量读取"))
    }
}
