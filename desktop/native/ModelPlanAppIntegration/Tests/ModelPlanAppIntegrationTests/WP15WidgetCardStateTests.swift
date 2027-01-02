// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// WP-15 synthetic engine rows from the checked-in capture: one row per card state, built only from wire fields the
/// producer emits. Shared by the headless state table below and the GUI-leg ring and hover checks.
enum WP15Rows {
    enum Member: String, CaseIterable {
        /// Fresh and tight: 5h 9 % forecast to run out in 40 m (reset in 2 h), weekly 42 %, today 6.8M and 2 running, 1 reset card.
        case tight
        /// A kept reading 30 minutes old (weekly 63 %, resets in 5d5h) after a refresh that did not land.
        case keptRecent
        /// The same kept reading three hours old.
        case keptOld
        /// A kept 5h reading whose window reset an hour ago.
        case keptReset
        /// macrevb-1051-1: a kept 5h reading taken 10 minutes before its window ended, but the producer states no reset time.
        case keptNoReset
        /// macrevb-1051-2: tight like `tight`, but its one reset card expired an hour ago.
        case tightExpiredReserve
        /// Enabled but unreadable: not signed in, no reading at all.
        case unread
        /// The first read is still running.
        case loading
        var ref: String {
            switch self {
            case .tight: return "1111111111111111"
            case .keptRecent: return "2222222222222222"
            case .keptOld: return "3333333333333333"
            case .keptReset: return "4444444444444444"
            case .unread: return "5555555555555555"
            case .loading: return "6666666666666666"
            case .keptNoReset: return "7777777777777777"
            case .tightExpiredReserve: return "8888888888888888"
            }
        }
        var name: String {
            switch self {
            case .tight: return "Tight"
            case .keptRecent: return "Kept recent"
            case .keptOld: return "Kept old"
            case .keptReset: return "Kept reset"
            case .unread: return "Unread"
            case .loading: return "Loading"
            case .keptNoReset: return "Kept no reset"
            case .tightExpiredReserve: return "Tight expired"
            }
        }
    }
    static let session = "session:18000:main:main", weekly = "weekly:604800:main:main"

    static func monthly(_ amount: Double, at now: Date, mixed: Bool = false, old: Bool = false,
                        failure: String? = nil, reset: Bool = false, expired: Bool = false) throws -> WireRowsSnapshot {
        let base = try snapshot([.tight], base: now, sessionForecastKnown: false)
        let data = try JSONEncoder().encode(base)
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        var windows = try XCTUnwrap(account["windows"] as? [[String: Any]])
        // The shared wire sample carries every optional field, including a different credit amount.
        for index in windows.indices {
            for key in ["usedCredits", "mcpRemaining", "expiresAt"] {
                windows[index].removeValue(forKey: key)
            }
        }
        let kept = old || failure != nil || expired
        let formatter = ISO8601DateFormatter()
        let observed = formatter.string(from: now.addingTimeInterval(kept ? -3600 : -60))
        let until = formatter.string(from: now.addingTimeInterval(reset ? -1 : 3600))
        let cause = try failure.map { code in try XCTUnwrap(CauseWords.of("codex").first { $0.code == code }) }
        let state = cause?.class == "user_must_act" ? "failed" : kept ? "stale" : "normal"
        let monthly: [String: Any] = [
            "id": "monthly", "role": "monthly", "limitKey": "credits", "poolKey": "main",
            "label": ["en": "Monthly", "zh": "每月"], "resetMode": "fixed", "observedAt": observed,
            "current": !kept && !reset, "validUntil": until, "displayUntil": until, "displayEnds": "reset",
            "resetsAt": until, "durationSeconds": NSNull(), "remainingPercent": NSNull(), "usedCredits": amount
        ]
        account["windows"] = (mixed ? windows : []) + (reset ? [] : [monthly])
        account["valueState"] = kept ? "retained" : "current"
        account["observedAt"] = observed
        account["plan"] = ["id": "pro", "name": ["en": "Pro 200", "zh": "Pro 200"]]
        account.removeValue(forKey: "today")
        if !mixed { account.removeValue(forKey: "resetCards") }
        let cells: [[String: String]] = mixed ? [["windowId": session], ["windowId": weekly]] : [[:], [:]]
        let shown = (mixed ? [session, weekly] : []) + (reset ? [] : ["monthly"])
        var verdict: [String: Any] = [
            "state": state, "available": mixed, "payAsYouGo": false, "readingUsable": mixed,
            "order": "000000000000000000.00", "cells": cells, "windows": shown.map { ["id": $0, "state": state] }
        ]
        if expired {
            verdict["availabilityNotice"] = [
                "priority": 3, "showWithAvailable": true,
                "heading": ["en": "Readings are out of date", "zh": "读数已过期"],
                "detail": ["en": "Updates after the next successful read.", "zh": "下次成功读取后更新"]
            ] as [String: Any]
        }
        account["quotaDisplay"] = [verdict]
        if let cause {
            account["lastFailure"] = [
                "code": cause.code, "at": formatter.string(from: now), "class": cause.class,
                "text": ["en": cause.text.en, "zh": cause.text.zh],
                "nextStep": ["en": cause.nextStep.en, "zh": cause.nextStep.zh]
            ] as [String: Any]
        }
        row["id"] = "codex"
        row["name"] = ["en": "Codex", "zh": "Codex"]
        row["state"] = kept ? "stale" : "fresh"
        row["accounts"] = [account]
        projection["rows"] = [row]
        if mixed && !reset {
            // A second subscription starts at the very next rule on Quota All.
            var neighbor = row
            neighbor["id"] = "claude"
            neighbor["vendorKey"] = "anthropic"
            neighbor["name"] = ["en": "Claude Code", "zh": "Claude Code"]
            neighbor["order"] = 2
            var other = account
            other["subscriptionRef"] = Member.keptRecent.ref
            other["accountLocator"] = Member.keptRecent.ref
            other["windows"] = windows
            other.removeValue(forKey: "resetCards")
            verdict["windows"] = [session, weekly].map { ["id": $0, "state": state] }
            other["quotaDisplay"] = [verdict]
            neighbor["accounts"] = [other]
            projection["rows"] = [row, neighbor]
        }
        root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    /// The engine's card beside `monthly`: usage without a cap has no figure and no quota line of its own.
    static func monthlyCard(old: Bool = false, failure: String? = nil) throws -> WireSurfaceCard {
        let cause = try failure.map { code in try XCTUnwrap(CauseWords.of("codex").first { $0.code == code }) }
        let lastOK = (en: "last ok 09:30", zh: "上次成功 09:30")
        return try teEdited(teHoverCard("spent_today")) { card in
            func words(_ en: String, _ zh: String) -> [String: String] { ["en": en, "zh": zh] }
            for key in ["headerAge", "heldNote", "guidance", "actionLabel", "today", "sevenDays", "cause", "lastOk", "basis"] {
                card[key] = words("", "")
            }
            card["name"] = words("Codex", "Codex")
            card["plan"] = words("Pro 200", "Pro 200")
            card["readingState"] = "ok"
            card["conclusion"] = words("No quota reading", "还没有额度读数")
            card["basis"] = words("read 1 min ago", "1 分钟前读到")
            if old {
                card["readingState"] = "stale"
                card["dimmed"] = true
                card["conclusion"] = words("Last reading", "上次读数")
                card["basis"] = words("last 09:30", "上次 09:30")
            }
            if let cause {
                let mark = cause.class == "user_must_act" ? "? " : ""
                card["readingState"] = "errorLastGood"
                card["dimmed"] = true
                card["wrapBasis"] = true
                card["cause"] = words(cause.text.en, cause.text.zh)
                card["lastOk"] = words(lastOK.en, lastOK.zh)
                card["conclusion"] = words(mark + cause.text.en + " · " + lastOK.en, mark + cause.text.zh + " · " + lastOK.zh)
                card["basis"] = words("", "")
            }
        }
    }

    static func snapshot(_ members: [Member], base: Date, overage: Bool = false, sessionResetKnown: Bool = true,
                         sessionForecastKnown: Bool = true, weeklyRemaining: Double = 42,
                         weeklyResetKnown: Bool = true, weeklyForecastMinutes: Double? = nil,
                         sessionRemaining: Double = 9, weeklyResetHours: Double = 58, lasting: [String] = [],
                         provider: (id: String, name: String, vendorKey: String)? = nil,
                         refs: [String] = []) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let accountTemplate = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let windowTemplate = try XCTUnwrap((accountTemplate["windows"] as? [[String: Any]])?.first)
        let stamp = { (d: Date) in ISO8601DateFormatter().string(from: d) }
        let refresh: [String: Any] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"], "availableAt": NSNull(), "disabledReason": NSNull()]
        func window(_ id: String, remaining: Double?, resets: Date?, observed: Date?, current: Bool) -> [String: Any] {
            var w = windowTemplate
            let weekly = id == Self.weekly
            w["id"] = id; w["role"] = weekly ? "weekly" : "session"; w["durationSeconds"] = weekly ? 604_800 : 18_000
            w["label"] = weekly ? ["en": "Weekly", "zh": "每周"] : ["en": "5 hours", "zh": "5 小时"]
            w["limitKey"] = "main"; w["poolKey"] = "main"; w["current"] = current
            // The WP-15 legacy cases derive their deadlines from the resets set here.
            for key in ["modelScope", "displayUntil", "displayEnds", "nextChangeAt"] { w.removeValue(forKey: key) }
            if let remaining { w["remainingPercent"] = remaining } else { w.removeValue(forKey: "remainingPercent") }
            if let resets { w["resetsAt"] = stamp(resets); w["validUntil"] = stamp(resets) }
            else { w.removeValue(forKey: "resetsAt"); w.removeValue(forKey: "validUntil") }
            if let observed { w["observedAt"] = stamp(observed) } else { w.removeValue(forKey: "observedAt") }
            return w
        }
        var forecasts: [[String: Any]] = []
        func makeRow(_ order: Int, _ member: Member) -> [String: Any] {
            var row = template, account = accountTemplate
            // These synthetic windows and forecasts exercise the legacy wire path, without a captured display verdict.
            row.removeValue(forKey: "quotaDisplay")
            account.removeValue(forKey: "quotaDisplay")
            row["id"] = member.rawValue.lowercased(); row["order"] = order + 1; row["vendorKey"] = "openai"
            row["name"] = ["en": member.name, "zh": member.name]; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            account["subscriptionRef"] = member.ref; account["accountLocator"] = member.ref; account["route"] = "runtime_rpc"
            account["lastFailure"] = NSNull(); account["plan"] = ["id": "pro", "name": ["en": "Pro", "zh": "Pro"]]
            for key in ["activity", "resetCards", "credits", "today", "nextChangeAt"] { account.removeValue(forKey: key) }
            switch member {
            case .tight, .tightExpiredReserve:
                let observed = base.addingTimeInterval(-120)
                row["state"] = "fresh"; row["expiresAt"] = "2099-01-01T00:00:00Z"
                account["valueState"] = "current"; account["freshUntil"] = "2099-01-01T00:00:00Z"; account["observedAt"] = stamp(observed)
                var session = window(Self.session, remaining: overage ? 0 : sessionRemaining,
                                     resets: base.addingTimeInterval(overage ? 3600 : 7200), observed: observed, current: true)
                if !sessionResetKnown {
                    session.removeValue(forKey: "resetsAt")
                    session["validUntil"] = account["freshUntil"]
                }
                if overage { session["full"] = true }
                let weeklyReset = weeklyResetKnown ? base.addingTimeInterval(weeklyResetHours * 3600) : nil
                var weekly = window(Self.weekly, remaining: weeklyRemaining, resets: weeklyReset, observed: observed, current: true)
                if !weeklyResetKnown { weekly["validUntil"] = account["freshUntil"] }
                account["windows"] = [session, weekly]
                account["today"] = ["observedOutputTokens": 6_800_000, "runningSessions": 2, "bindingBasis": "source-wide-current-binding"]
                let cardAge: TimeInterval = member == .tightExpiredReserve ? -60 : 30 * 3600
                let card = stamp(base.addingTimeInterval(cardAge))
                account["resetCards"] = ["state": "complete", "count": 1, "earliestExpiresAt": card,
                                         "items": [["id": String(repeating: "a", count: 64), "expiresAt": card]], "truncated": false,
                                         "sources": [["source": "codex-account", "observedAt": stamp(observed)]]]
                if !overage && sessionForecastKnown {
                    forecasts.append(["source": member.rawValue.lowercased(), "subscriptionRef": member.ref, "windowId": Self.session,
                                      "runsOutAt": stamp(base.addingTimeInterval(40 * 60)), "pace": "tight", "basis": "recent-rate",
                                      "observedAt": stamp(observed)])
                }
                if let weeklyForecastMinutes {
                    forecasts.append(["source": member.rawValue.lowercased(), "subscriptionRef": member.ref, "windowId": Self.weekly,
                                      "runsOutAt": stamp(base.addingTimeInterval(weeklyForecastMinutes * 60)), "pace": "tight",
                                      "basis": "recent-rate", "observedAt": stamp(observed)])
                }
                for windowID in lasting {
                    forecasts.append(["source": member.rawValue.lowercased(), "subscriptionRef": member.ref, "windowId": windowID,
                                      "runsOutAt": NSNull(), "pace": "on_track", "basis": "none", "observedAt": stamp(observed)])
                }
            case .keptRecent, .keptOld, .keptReset, .keptNoReset:
                let keptAge: TimeInterval
                switch member {
                case .keptNoReset: keptAge = -10 * 60
                case .keptRecent: keptAge = -30 * 60
                case .keptOld: keptAge = -3 * 3600
                default: keptAge = -6 * 3600
                }
                let observed = base.addingTimeInterval(keptAge)
                row["state"] = "stale"; row["nextStep"] = refresh; row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
                row["reason"] = ["code": "stale_reading", "text": ["en": "A retained reading is shown", "zh": "正在显示保留的旧读数"]]
                account["valueState"] = "retained"; account["observedAt"] = stamp(observed)
                if member == .keptNoReset {
                    account["freshUntil"] = NSNull()
                    account["windows"] = [window(Self.session, remaining: 30, resets: nil, observed: observed, current: false)]
                } else if member == .keptReset {
                    let reset = base.addingTimeInterval(-3600)
                    account["freshUntil"] = stamp(reset)
                    account["windows"] = [window(Self.session, remaining: 30, resets: reset, observed: observed, current: false)]
                } else {
                    let reset = base.addingTimeInterval(5 * 86_400 + 5 * 3600)
                    account["freshUntil"] = stamp(reset)
                    account["windows"] = [window(Self.weekly, remaining: 63, resets: reset, observed: observed, current: false)]
                    account["credits"] = ["balance": 3148, "unit": "credits"]
                }
            case .unread, .loading:
                row["state"] = member == .unread ? "failed" : "pending"
                let unread: [String: Any] = ["code": "not_signed_in", "text": ["en": "Not signed in", "zh": "未登录"]]
                let pending: [String: Any] = ["code": "not_read_yet", "text": ["en": "Not read yet", "zh": "尚未读取"]]
                row["reason"] = member == .unread ? unread : pending
                row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
                account["valueState"] = "none"; account.removeValue(forKey: "observedAt"); account["freshUntil"] = NSNull()
                account["windows"] = [window(Self.session, remaining: nil, resets: nil, observed: nil, current: false)]
            }
            if let provider {
                row["id"] = provider.id
                row["name"] = ["en": provider.name, "zh": provider.name]
                row["vendorKey"] = provider.vendorKey
                account.removeValue(forKey: "resetCards")
            }
            row["accounts"] = [account]
            return row
        }
        var rows: [[String: Any]] = []
        for (order, member) in members.enumerated() { rows.append(makeRow(order, member)) }
        // #3170: more subscriptions than there are members: one `tight` row per ref, each with its own identity.
        for ref in refs {
            var row = makeRow(rows.count, .tight)
            var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            account["subscriptionRef"] = ref; account["accountLocator"] = ref
            row["id"] = "tight-" + ref; row["accounts"] = [account]
            rows.append(row)
        }
        projection["rows"] = rows
        projection["resetEvents"] = []
        projection["forecasts"] = forecasts
        root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }
}

/// One finished row of the widget as `surfaces/query` gives it. Words are (Chinese, English).
func engineTile(_ ref: String, _ tile: WireSurfaceTile, vendor: String? = nil, plan: (String, String) = ("", ""),
                label: (String, String), value: (String, String), unit: (String, String) = ("", ""), under: (String, String) = ("", ""),
                reset: (String, String)? = nil, mark: WireSurfaceMark = .none, lit: Int? = nil, needsUser: Bool? = nil,
                peak: Bool = false, spoken: (String, String)) throws -> WireSurfaceRow {
    func text(_ words: (String, String)) throws -> RowsText { try RowsText(en: words.1, zh: words.0) }
    let gray = tile == .kept || tile == .unreadable || tile == .reading
    return try WireSurfaceRow(kind: .subscription, memberId: ref, rowId: ref, vendorKey: vendor,
        markDimmed: tile == .unreadable || tile == .reading, name: text(("Synthetic", "Synthetic")), plan: text(plan),
        label: text(label), labelLong: text(label), value: text(value), unit: text(unit), detail: text(under), mark: mark,
        emphasis: gray ? .none : .value, bar: lit.map { try WireSurfaceBar(lit: $0) }, tile: tile, reset: reset.map(text),
        needsUser: needsUser, peak: peak, spoken: text(spoken))
}

/// The engine's answer with these rows on the widget. No check here reads the Glance.
func engineWidget(_ rows: [WireSurfaceRow], at: WireTimestamp? = nil) throws -> WireSurfaces {
    let empty = try RowsText(en: "", zh: "")
    let widget = try WireSurface(state: .ready, title: empty, range: empty, sentence: empty, note: empty,
                                 rows: rows, restRows: [], days: [])
    return try WireSurfaces(glance: widget, widget: widget, at: at)
}

/// One used-up subscription: the return time stands in the number's place, over an empty bar.
func engineUsedUp(_ ref: String, hours: Double?, at: WireTimestamp? = nil) throws -> WireSurfaces {
    let time = hours.map { String(Int($0)) }
    return try engineWidget([engineTile(ref, .usedUp, label: ("恢复", "back"), value: (time ?? "—", time ?? "—"),
        unit: time == nil ? ("", "") : ("时", "h"), lit: 0,
        spoken: ("Synthetic，周额度用完，" + (time.map { $0 + "时后恢复" } ?? "恢复时间未知"),
                 "Synthetic, weekly quota used up, " + (time.map { "back in " + $0 + "h" } ?? "return time unknown")))], at: at)
}

/// One subscription in paid use: the hours until the included quota is back, over the word for paid use (design ruling on #3331).
func enginePaidUse(_ ref: String, hours: Int) throws -> WireSurfaces {
    try engineWidget([engineTile(ref, .paidUse, label: ("恢复", "back"), value: ("\(hours)", "\(hours)"), unit: ("时", "h"),
        under: ("超额", "Overage"),
        spoken: ("Synthetic，周额度用完，超额按量，\(hours)时后恢复", "Synthetic, weekly quota used up, pay as you go now, back in \(hours)h"))])
}

/// An engine that serves the WP-15 rows and counts the card's "重新读取" refresh requests.
actor WP15Engine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "wp15", floor: .init(storeEpoch: "wp15", generation: 1), revision: 1)
    private(set) var refreshes = 0
    /// The `surfaces/query` reply; nil is an engine without the query.
    let finished: WireSurfaces?
    private(set) var asked: [[String]] = []
    /// Numbers the request IDs, which are unique per query.
    private var surfaceQueries = 0
    /// The reply for a query about a previewed instant; without one, such a query is answered like any other.
    private let previewed: (@Sendable (WireTimestamp) throws -> WireSurfaces)?
    private(set) var previewedAt: [WireTimestamp] = []
    /// A reply that depends on the query, in place of `finished`.
    private let answer: (@Sendable (WireSurfacesQueryParams) throws -> WireSurfaces)?
    init(store: EngineStore, rows: WireRowsSnapshot, finished: WireSurfaces? = nil,
         previewed: (@Sendable (WireTimestamp) throws -> WireSurfaces)? = nil,
         answer: (@Sendable (WireSurfacesQueryParams) throws -> WireSurfaces)? = nil) {
        self.store = store; self.rows = rows; self.finished = finished; self.previewed = previewed; self.answer = answer
    }
    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        guard var finished = try answer?(query) ?? finished else { throw EngineClientError.unsupportedCapability }
        if let at = query.at { previewedAt.append(at) }
        if let at = query.at, let previewed {
            finished = try previewed(at)
        } else {
            asked.append(query.order)
        }
        surfaceQueries += 1
        let id = WireRequestID.string("wp15-surfaces-\(surfaceQueries)")
        let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: finished), delivery: context)
        await store.consume(.response(requestID: id, .surfaces(reply)))
        return .init(requestID: id)
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context)
        await store.consume(.rowsChanged(reply, invalidRowCount: rows.projection.invalidRowCount))
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("wp15-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        refreshes += 1; throw EngineClientError.unsupportedCapability
    }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// WP-15 (V1-FINAL §1, §2, §12; D290 item 9): the widget ring's readout and the widget card for each state, through the
/// normal entry (real store, real provider, the host's proof check, the real card projection). Headless: no window.
/// Requirements: DOCK-3.3-09 (amended), DOCK-3.8-05/08/09 (amended), DOCK-3.2-50, DOCK-3.8-50, -51, -52, -53.
/// Reference: Pulse (qunqin24/Pulse v1.12.4) for the ring and the hover card; CodexBar `UsageMenuCardView` /
/// `UsageFormatter` for the card rows. Failing first on main: main shows "--" for every kept reading, a source and age in
/// the header, "-- · -- t/s" for an empty today, and no footer sentence.
@MainActor final class WP15WidgetCardStateTests: XCTestCase {
    // The engine's example cards use 10:30 local time, including their finished reset clocks.
    private let base = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 10, minute: 30))!

    private func launch(_ members: [WP15Rows.Member], language: SettingsLanguage = .english,
                        sessionResetKnown: Bool = true, sessionForecastKnown: Bool = true,
                        snapshot: WireRowsSnapshot? = nil,
                        scenario: String? = nil, tape: String? = nil,
                        finished: WireSurfaces? = nil,
                        previewed: (@Sendable (WireTimestamp) throws -> WireSurfaces)? = nil,
                        given: [WireSurfaceRow]? = nil,
                        order: [String] = [],
                        console: IgnitionConsole? = nil,
                        answer: (@Sendable (WireSurfacesQueryParams) throws -> WireSurfaces)? = nil) async throws
        -> (EngineDockMenuApplication, WP15Engine?) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-card-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.language = language; $0.subscriptions = .init(order: order) }
        let rows = try snapshot ?? WP15Rows.snapshot(members, base: base, sessionResetKnown: sessionResetKnown,
                                                     sessionForecastKnown: sessionForecastKnown)
        let wall = base
        var engine: WP15Engine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: console == nil ? nil : true,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in
                let value = WP15Engine(store: store, rows: rows, finished: finished, previewed: previewed, answer: answer)
                engine = value; return value
            },
            makeConsole: console.map { deck in { _ in deck } }, activateSettings: {})
        if finished == nil, answer == nil {
            let cards = try given ?? zip(members, rows.projection.rows).compactMap { member, row -> WireSurfaceRow? in
                let key: String
                switch member {
                case .tight: key = scenario ?? (sessionResetKnown ? (sessionForecastKnown ? "tight" : "current") : "unknown")
                case .keptRecent, .keptOld, .loading: key = member.rawValue
                case .keptReset: key = "expired"
                case .keptNoReset: key = "noReset"
                case .tightExpiredReserve: key = "expiredReserve"
                case .unread: return nil
                }
                return try teCardRow(teHoverCard(key), id: member.ref, tool: row.id)
            }
            app.composition.contentProvider.surfaceRows = { cards }
            if let tape, let first = cards.first {
                let preview = try teCardRow(teHoverCard(tape), id: first.memberId, tool: first.rowId)
                app.composition.contentProvider.previewRows = { [preview] }
            }
        }
        tearDownOnMain { app.composition.dock.close(); await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        return (app, engine)
    }
    private func reading(_ app: EngineDockMenuApplication, _ member: WP15Rows.Member) throws -> DockInstrumentReading {
        let input = try XCTUnwrap(app.composition.presentedContent.snapshot.inputs.first { $0.id == member.ref }, "\(member) has a ring")
        return try DockInstrumentProjection.evaluate(input, now: base, redBelow: 25)
    }
    private func card(_ app: EngineDockMenuApplication, _ member: WP15Rows.Member) throws -> DockCardContent {
        try XCTUnwrap(app.composition.dock.cardContent(for: member.ref, at: base), "\(member) has a card")
    }

    /// #3170, #3158: the engine writes at most eight widget rows (seven and "+N" from the ninth on). Every used-up tile
    /// the widget shows still gets its own time: after a subscription is moved into view, after one is hidden, and under
    /// the time strip.
    func testEveryShownUsedUpTileGetsItsTimeWithNineUsedUpSubscriptions() async throws {
        let refs = (1...9).map { String(repeating: String($0), count: 16) }
        let hours = Dictionary(uniqueKeysWithValues: refs.enumerated().map { ($0.element, $0.offset + 1) })
        let moved = [refs[8]] + refs.dropLast()
        let rows = try WP15Rows.snapshot([], base: base, sessionForecastKnown: false, sessionRemaining: 0, refs: refs)
        let (app, engine) = try await launch([], snapshot: rows, order: moved,
                                             answer: { try eightSlotWidget(refs, hours: hours, query: $0) })
        let dock = app.composition.dock
        func expect(_ shown: [String], _ step: String) async throws {
            func own() -> [String] {
                dock.dockView.teTilesForChecks.compactMap { if case .subscription(let id) = $0.tile { return id } else { return nil } }
            }
            func time(_ ref: String) -> String? { dock.dockView.teTileWordsForChecks(ref)?.first { $0.hasSuffix("h") } }
            for _ in 0..<500 where own() != shown || shown.contains(where: { time($0) == nil }) {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(own(), shown, step)
            for ref in shown { XCTAssertEqual(time(ref), hours[ref].map { "\($0)h" }, "\(step): \(ref)") }
        }
        // Nine tiles do not fit: seven of their own and "+2".
        try await expect(Array(moved.prefix(7)), "moved into view")
        XCTAssertEqual(dock.dockView.teTilesForChecks.last?.tile, .rest)

        // One hidden: eight are left, and each has a tile of its own.
        for _ in 0..<500 where !app.currentSettingsContext.subscriptions.contains(where: { $0.id == refs[0] }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let coordinator = SettingsApplicationCoordinator(store: app.foundationStore, context: app.currentSettingsContext) {
            app.composition.applySettings($0)
        }
        await coordinator.reload()
        coordinator.editor.update(context: app.currentSettingsContext)
        _ = try await coordinator.editor.commit(.visible(refs[0], false))
        let visible = moved.filter { $0 != refs[0] }
        try await expect(visible, "one hidden")

        // The time strip asks its own question: the eight tiles again.
        let asked = await engine?.previewedAt.count ?? 0
        dock.setTETapePreview(base.addingTimeInterval(1800))
        for _ in 0..<500 {
            if await engine?.previewedAt.count ?? 0 > asked { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let previewed = await engine?.previewedAt.count ?? 0
        XCTAssertGreaterThan(previewed, asked)
        try await expect(visible, "previewed")
    }

    func testMonthlyUsageHeadlineAndKeptReadings() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let english = language == .english
            for (value, formatted) in [(0.0, "0"), (1, "1"), (12.5, "12.5"), (19614.375, "19,614")] {
                let rows = try WP15Rows.monthly(value, at: base)
                let (app, _) = try await launch([], language: language, snapshot: rows,
                    given: [teCardRow(WP15Rows.monthlyCard(), id: WP15Rows.Member.tight.ref, tool: "codex")])
                let content = try card(app, .tight)
                let unit = value == 1 ? "credit" : "credits"
                let expected = english ? "\(formatted) \(unit) used this month" : "本月已用 \(formatted) 点数"
                XCTAssertEqual(content.rows.first { $0.id == "te.conclusion" }?.value, expected)
                XCTAssertEqual(content.rows.filter { $0.value == expected }.count, 1)
                XCTAssertFalse(content.rows.contains { $0.kind == .quota || $0.kind == .extraQuota || $0.id == "monthly-credits" })
                XCTAssertNil(content.teLegend)
            }
            for failure in ["network", "not_signed_in", "login_expired"] {
                let rows = try WP15Rows.monthly(12.5, at: base, failure: failure)
                let (app, _) = try await launch([], language: language, snapshot: rows,
                    given: [teCardRow(WP15Rows.monthlyCard(failure: failure), id: WP15Rows.Member.tight.ref, tool: "codex")])
                let kept = try card(app, .tight)
                XCTAssertNotNil(kept.teLastOK)
                XCTAssertTrue(kept.rows.contains { $0.value.contains("12.5") })
                XCTAssertTrue(kept.teDimmed)
                let title = try XCTUnwrap(kept.rows.first { $0.id == "te.conclusion" }?.value)
                if failure == "login_expired" {
                    XCTAssertTrue(title.hasPrefix("? "))
                    XCTAssertTrue(kept.rows.contains { $0.id == "monthly-credits" && $0.value.contains("12.5") })
                } else {
                    XCTAssertFalse(title.hasPrefix("? "))
                }
                let reset = try XCTUnwrap(app.composition.dock.cardContent(for: WP15Rows.Member.tight.ref, at: base.addingTimeInterval(3600)))
                XCTAssertFalse(reset.rows.contains { $0.value.contains("12.5") })
            }
        }
    }

    func testEveryProviderWithAReadingReachesTheWidgetCard() async throws {
        struct Provider: Decodable {
            let id: String
            let name: String
            let vendorKey: String
        }
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/cockpit/fidelity/provider-surfaces.json").standardizedFileURL
        let providers = try JSONDecoder().decode([Provider].self, from: Data(contentsOf: fixture))
        XCTAssertFalse(providers.isEmpty)
        let member = WP15Rows.Member.tight
        for provider in providers {
            let snapshot = try WP15Rows.snapshot([member], base: base, sessionForecastKnown: false,
                                                 provider: (provider.id, provider.name, provider.vendorKey))
            let (app, _) = try await launch([member], snapshot: snapshot)
            let content = try XCTUnwrap(app.composition.dock.cardContent(for: member.ref, at: base),
                                        "\(provider.id) has a widget card")
            let quota = try XCTUnwrap(content.rows.first { $0.id == "quota:" + WP15Rows.session },
                                      "\(provider.id) has a session quota row")
            XCTAssertEqual(quota.value, "9%", provider.id)
        }
    }

    func testTECardHonoursAnExhaustedWeeklyLimitWithThePaidSessionPinned() async throws {
        let member = WP15Rows.Member.tight
        for resetKnown in [true, false] {
            let snapshot = try WP15Rows.snapshot([member], base: base, overage: true, weeklyRemaining: 0,
                                                 weeklyResetKnown: resetKnown)
            let (app, _) = try await launch([member], snapshot: snapshot, scenario: resetKnown ? "paidSpent" : "paidSpentUnknown")
            _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.percentagePin(member.ref, .fiveHour))
            let tile = try XCTUnwrap(app.composition.dock.dockView.presentedReadingsForChecks[member.ref])
            XCTAssertEqual(tile.selectedWindowID, WP15Rows.session)
            XCTAssertTrue(tile.atOverageLimit, "the pinned window still carries its own overage fact")
            let content = try card(app, member)
            XCTAssertEqual(content.rows.first?.value, resetKnown ? "Weekly used up, back in 2d 10h" : "Weekly used up")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, resetKnown ? nil : "Reset time unknown",
                           "the paid session's reset does not release the weekly limit")
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.weekly }?.value, "used")
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.session }?.value, "0%", "paid, not used up")
            XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
        }
    }

    func testTECardKeepsTheWeeklyHardLimitForecastAlongsideSessionOverage() async throws {
        let member = WP15Rows.Member.tight
        let forecast = base.addingTimeInterval(20 * 60)
        for resetKnown in [true, false] {
            let snapshot = try WP15Rows.snapshot([member], base: base, overage: true, weeklyRemaining: 8,
                                                 weeklyResetKnown: resetKnown, weeklyForecastMinutes: 20)
            let (app, _) = try await launch([member], snapshot: snapshot, scenario: resetKnown ? "paidEarly" : "paidEarlyUnknown")
            let editor = app.settingsHost.application.editor
            let view = app.composition.dock.dockView
            _ = try await editor.commit(SettingsB20Edit.percentagePin(member.ref, .week))
            let weeklyTile = try XCTUnwrap(view.presentedReadingsForChecks[member.ref])
            XCTAssertEqual(weeklyTile.selectedWindowID, WP15Rows.weekly)
            XCTAssertEqual(weeklyTile.widgetRunOutAt, forecast)
            let weeklyCard = try card(app, member)

            _ = try await editor.commit(SettingsB20Edit.percentagePin(member.ref, .fiveHour))
            let sessionTile = try XCTUnwrap(view.presentedReadingsForChecks[member.ref])
            XCTAssertEqual(sessionTile.selectedWindowID, WP15Rows.session)
            XCTAssertTrue(sessionTile.atOverageLimit)
            XCTAssertEqual(sessionTile.remainingPercent, 0)
            XCTAssertEqual(sessionTile.widgetRunOutAt, forecast)
            let sessionCard = try card(app, member)

            for content in [weeklyCard, sessionCard] {
                XCTAssertEqual(content.rows.first?.value, resetKnown ? "! Weekly out ~2 days early" : "Est. out in 20m")
                // Without a reset there is no share of time left to state.
                XCTAssertEqual(content.teLegend?.quota, "quota left 8%")
                XCTAssertEqual(content.teLegend?.time, resetKnown ? "time left 35%" : nil)
                XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
            }
        }
    }

    func testTECardUsesTheEarliestOrdinaryHardLimitUnderEitherPin() async throws {
        let member = WP15Rows.Member.tight
        let forecast = base.addingTimeInterval(20 * 60)
        for resetKnown in [true, false] {
            let snapshot = try WP15Rows.snapshot([member], base: base, weeklyRemaining: 8,
                                                 weeklyResetKnown: resetKnown, weeklyForecastMinutes: 20)
            let (app, _) = try await launch([member], snapshot: snapshot,
                scenario: resetKnown ? "bothEarly" : "bothEarlyUnknown", tape: resetKnown ? "preview" : "previewUnknown")
            let editor = app.settingsHost.application.editor
            let dock = app.composition.dock
            let view = dock.dockView
            for (pin, windowID, liveValue, previewValue) in [
                (SettingsB20Edit.percentagePin(member.ref, .fiveHour), WP15Rows.session, 9.0, 6.75),
                (SettingsB20Edit.percentagePin(member.ref, .week), WP15Rows.weekly, 8.0, 4.0),
            ] {
                _ = try await editor.commit(pin)
                func checkForecast(minutes: Double, remaining: Double, weekly: Int, timeLeft: Int) throws {
                    let tile = try XCTUnwrap(view.presentedReadingsForChecks[member.ref])
                    XCTAssertFalse(tile.atOverageLimit)
                    XCTAssertEqual(tile.selectedWindowID, windowID)
                    XCTAssertEqual(try XCTUnwrap(tile.remainingPercent), remaining, accuracy: 0.0001)
                    XCTAssertEqual(tile.widgetRunOutAt, forecast)
                    let conclusion = "Est. out in \(Int(minutes))m"
                    let content = try card(app, member)
                    XCTAssertEqual(content.rows.first?.value, resetKnown ? "! Weekly out ~2 days early" : conclusion)
                    // The weekly window limits under either pin, so its figures stand in the legend.
                    XCTAssertEqual(content.teLegend?.quota, "quota left \(weekly)%")
                    XCTAssertEqual(content.teLegend?.time, resetKnown ? "time left \(timeLeft)%" : nil)
                    XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
                }
                try checkForecast(minutes: 20, remaining: liveValue, weekly: 8, timeLeft: 35)
                dock.setTETapePreview(base.addingTimeInterval(10 * 60))
                try checkForecast(minutes: 10, remaining: previewValue, weekly: 4, timeLeft: 34)
                dock.setTETapePreview(nil)
                try checkForecast(minutes: 20, remaining: liveValue, weekly: 8, timeLeft: 35)
            }
        }
    }

    /// #2850, #3272: a time-strip preview draws the engine's rows for the previewed instant. Until the engine has answered,
    /// the present picture stays, and it comes back with the end of the preview.
    func testATimeStripPreviewWritesTheEngineReturnTimeForThatInstant() async throws {
        let ref = WP15Rows.Member.tight.ref, tape = base.addingTimeInterval(3600)
        let snapshot = try WP15Rows.snapshot([.tight], base: base, sessionForecastKnown: false, weeklyRemaining: 0)
        let (app, engine) = try await launch([.tight], snapshot: snapshot, finished: try engineUsedUp(ref, hours: 140),
                                             previewed: { try engineUsedUp(ref, hours: 139, at: $0) })
        let dock = app.composition.dock
        func drawn() -> String? { dock.dockView.teTileWordsForChecks(ref)?.first { $0.hasSuffix("h") } }
        for _ in 0..<500 where drawn() != "140h" { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(drawn(), "140h")

        dock.setTETapePreview(tape)
        XCTAssertEqual(drawn(), "140h", "the present picture stays until the engine has answered")
        for _ in 0..<500 where drawn() != "139h" { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(drawn(), "139h")
        let previewedAt = await engine?.previewedAt
        XCTAssertEqual(previewedAt?.last?.rawValue, ISO8601DateFormatter().string(from: tape))

        dock.setTETapePreview(nil)
        XCTAssertEqual(drawn(), "140h")
    }

    func testTECardFollowsThePreviewedWindowAcrossAResetAndBack() async throws {
        let member = WP15Rows.Member.tight
        let snapshot = try WP15Rows.snapshot([member], base: base, sessionForecastKnown: false,
                                             weeklyRemaining: 20, sessionRemaining: 5)
        let (app, _) = try await launch([member], snapshot: snapshot, scenario: "acrossReset", tape: "afterReset")
        let dock = app.composition.dock
        let five = "quota:" + WP15Rows.session, week = "quota:" + WP15Rows.weekly
        let reset = base.addingTimeInterval(2 * 3600)
        let weeklyReset = base.addingTimeInterval(58 * 3600)

        func check(at instant: Date, main: String, percentage: Int, timeLeft: Int, deadline: Date,
                   other: String, otherValue: String, otherReset: Date?) throws {
            let content = try card(app, member)
            XCTAssertEqual(content.teMainRowID, main)
            XCTAssertEqual(content.teLegend?.quota, "quota left \(percentage)%")
            XCTAssertEqual(content.teLegend?.time, "time left \(timeLeft)%")
            XCTAssertEqual(content.rows.first?.value, "Can't tell yet if it will last")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           TEWidgetCardWords.reset(deadline, now: instant, chinese: false))
            let window = try XCTUnwrap(content.rows.first { $0.id == main })
            XCTAssertEqual(window.value, "\(percentage)%")
            XCTAssertTrue(window.emphasised)
            let others = content.rows.filter { $0.kind == .quota && $0.id != content.teMainRowID }
            XCTAssertEqual(others.map(\.id), [other])
            XCTAssertEqual(others.first?.value, otherValue)
            XCTAssertEqual(others.first?.detail, TEWidgetTime.after(until: otherReset, now: instant, chinese: false) ?? "")

            let view = DockCardView(frame: .zero)
            var style = DockCardStyle()
            style.width = 240
            style.teFont = StaticDockPreviewHost.teWidgetFont
            try view.apply(content, style: style)
            let fields = view.subviews.compactMap { $0 as? NSTextField }
            func painted(_ id: String) -> String? {
                fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id }?.stringValue
            }
            XCTAssertEqual(painted("legend.quota"), "quota left \(percentage)%")
            XCTAssertNil(painted("row." + main + ".value"))
            XCTAssertEqual(painted("row." + other + ".value"), otherValue)
        }

        func checkLive() throws {
            try check(at: base, main: five, percentage: 5, timeLeft: 40, deadline: reset,
                      other: week, otherValue: "20%", otherReset: weeklyReset)
        }
        try checkLive()
        let preview = reset.addingTimeInterval(3600)
        dock.setTETapePreview(preview)
        try check(at: preview, main: week, percentage: 20, timeLeft: 33, deadline: weeklyReset,
                  other: five, otherValue: "100%", otherReset: nil)
        dock.setTETapePreview(nil)
        try checkLive()
    }

    func testTECardChecksOverlappingHardLimitsBeforeShowingRecovery() async throws {
        let member = WP15Rows.Member.tight
        let cases: [(session: Double, weekly: Double, sessionResetKnown: Bool, weeklyResetKnown: Bool, recoveryHours: Double?)] = [
            (9, 42, true, true, 2),
            (9, 42, true, false, 2),
            (9, 42, false, true, nil),
            (0, 42, true, false, 2),
            (0, 0, true, true, 58),
            (0, 0, true, false, nil),
            (0, 0, false, true, nil),
        ]
        let scenarios = ["tight", "tight", "unknown", "shortSpent", "bothSpent", "bothSpentUnknown", "bothSpentUnknown"]
        for (index, fixture) in cases.enumerated() {
            let snapshot = try WP15Rows.snapshot([member], base: base, sessionResetKnown: fixture.sessionResetKnown,
                                                 weeklyRemaining: fixture.weekly, weeklyResetKnown: fixture.weeklyResetKnown,
                                                 weeklyForecastMinutes: 50, sessionRemaining: fixture.session)
            let (app, _) = try await launch([member], snapshot: snapshot, scenario: scenarios[index])
            _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.percentagePin(member.ref, .fiveHour))
            let view = app.composition.dock.dockView
            let tile = try XCTUnwrap(view.presentedReadingsForChecks[member.ref])
            let content = try card(app, member)
            XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
            let basis = content.rows.first { $0.id == "te.basis" }?.value
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.session }?.value,
                           fixture.session == 0 ? "used" : "9%")
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.weekly }?.value,
                           fixture.weekly == 0 ? "used" : "42%")
            if fixture.session == 0 {
                let back = fixture.recoveryHours.map { $0 == 58 ? "2d 10h" : "2h" }
                // The headline names the window that holds the limit: the one without a reset time, else the later one.
                let name = fixture.weekly == 0 ? "Weekly" : "5-hour"
                XCTAssertEqual(content.rows.first?.value, back.map { "\(name) used up, back in \($0)" } ?? "\(name) used up")
                XCTAssertNil(tile.widgetRunOutAt)
                XCTAssertEqual(basis, fixture.recoveryHours == nil ? "Reset time unknown" : nil)
                XCTAssertEqual(content.teLegend?.quota, "quota left 0%")
                XCTAssertEqual(content.teLegend?.time, fixture.recoveryHours == nil ? nil : fixture.weekly == 0 ? "time left 35%" : "time left 40%")
            } else {
                XCTAssertEqual(content.rows.first?.value, fixture.sessionResetKnown ? "! 5-hour out ~1 h early" : "Est. out in 40m")
                XCTAssertEqual(tile.widgetRunOutAt, base.addingTimeInterval(40 * 60))
                XCTAssertEqual(basis, fixture.sessionResetKnown ? "Back in 2h" : nil)
                XCTAssertEqual(content.teLegend?.time, fixture.sessionResetKnown ? "time left 40%" : nil)
            }
        }
    }

    /// DOCK-3.2-50 / DOCK-3.3-09 (amended): a kept reading stays on the ring without status colour and dims after an hour; "--" after its reset.
    func testRingKeepsAStaleReadingNormalForAnHourThenDimAndDashesAfterItsReset() async throws {
        let (app, _) = try await launch([.tight, .keptRecent, .keptOld, .keptReset])
        let recent = try reading(app, .keptRecent)
        XCTAssertEqual(recent.readout, "63%"); XCTAssertEqual(recent.status, .unknown); XCTAssertFalse(recent.readoutDimmed)
        XCTAssertEqual(recent.dataState, .stale)
        let old = try reading(app, .keptOld)
        XCTAssertEqual(old.readout, "63%", "an old reading keeps its number"); XCTAssertEqual(old.status, .unknown); XCTAssertTrue(old.readoutDimmed)
        XCTAssertEqual(old.outer?.fraction ?? 0, 0.63, accuracy: 1e-9)
        let reset = try reading(app, .keptReset)
        XCTAssertEqual(reset.readout, "--", "a kept reading shows -- only once its window has reset")
        let tight = try reading(app, .tight)
        XCTAssertEqual(tight.readout, "9%"); XCTAssertEqual(tight.status, .critical)
        // V1-FINAL §12: kept readings never light a notice.
        let signals = app.composition.presentedContent.signals
        XCTAssertTrue(signals.filter { [WP15Rows.Member.keptRecent.ref, WP15Rows.Member.keptOld.ref].contains($0.id) }
            .allSatisfy { DockNoticeProjection.candidates(for: $0, at: base).isEmpty })
    }

    /// D678 card20 leads with the estimate and gives each window its own reset time.
    func testTECardLeadsWithTheEstimateAndKeepsBothWindowsWithoutASevenDayStrip() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let (app, _) = try await launch([.tight], language: language)
            let en = language == .english
            let content = try card(app, .tight)
            XCTAssertEqual(content.name, "Tight"); XCTAssertEqual(content.plan, "Pro")
            XCTAssertEqual(content.sourceAndAge, en ? "Updated 2 min ago" : "2 分钟前更新", "the header is only the age")
            XCTAssertEqual(content.stateLabel, "")
            let five = try XCTUnwrap(content.rows.first { $0.id == "quota:" + WP15Rows.session })
            let conclusion = en ? "! 5-hour out ~1 h early" : "! 5时额预计早用完约 1 小时"
            XCTAssertEqual(content.rows.first?.id, "te.conclusion")
            XCTAssertEqual(content.rows.first?.value, conclusion)
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           en ? "Back in 2h" : "2时后恢复")
            XCTAssertEqual(content.teLegend?.quota, en ? "quota left 9%" : "额度剩 9%")
            XCTAssertEqual(content.teLegend?.time, en ? "time left 40%" : "本周期时间剩 40%")
            XCTAssertEqual(five.value, "9%"); XCTAssertEqual(five.detail, en ? "in 2h" : "2时后")
            XCTAssertEqual(try XCTUnwrap(five.timeLeftFraction), 2.0 / 5, accuracy: 0.0001)
            XCTAssertEqual(five.secondLine, "")
            XCTAssertTrue(five.emphasised, "the tightest row is lit"); XCTAssertEqual(five.tone, .critical)
            let week = try XCTUnwrap(content.rows.first { $0.id == "quota:" + WP15Rows.weekly })
            XCTAssertEqual(week.value, "42%"); XCTAssertEqual(week.detail, en ? "in 2d 10h" : "2天10时后"); XCTAssertFalse(week.emphasised)
            XCTAssertEqual(week.label, en ? "Week" : "周额")
            XCTAssertEqual(week.secondLine, "")
            XCTAssertNil(content.rows.first { $0.id == "today" })
            XCTAssertNil(content.rows.first { $0.id == "monthly-credits" }, "a percentage window cannot supply a monthly amount")
            XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
            let reserve = try XCTUnwrap(content.rows.first { $0.id == "reserve" })
            XCTAssertEqual(reserve.label, en ? "Reserve" : "储备")
            XCTAssertEqual(reserve.value, en ? "1" : "1 次")
            XCTAssertEqual(reserve.detail, en ? "expires in 1d 6h" : "1天6时后到期")
            let words = content.rows.flatMap { [$0.label, $0.value, $0.detail, $0.secondLine] }
            XCTAssertFalse(words.contains { word in ["先用", "改用", "建议"].contains { word.contains($0) } },
                           "the card states facts and never advises")
            XCTAssertFalse(content.rows.contains { $0.kind == .alert || $0.id.hasPrefix("next.") })
            XCTAssertEqual(content.rows.filter { [$0.value, $0.detail, $0.secondLine].contains(conclusion) }.count, 1)
            XCTAssertEqual(content.actionLabel, "")
            XCTAssertNoThrow(try content.validate())
        }
    }

    func testTECardKeepsAnAdmittedRunOutForecastWithoutAKnownReset() async throws {
        let (app, _) = try await launch([.tight], sessionResetKnown: false)
        let input = try XCTUnwrap(app.composition.presentedContent.snapshot.inputs.first { $0.id == WP15Rows.Member.tight.ref })
        let session = try XCTUnwrap(input.windows.first { $0.id == WP15Rows.session })
        XCTAssertNil(session.resetsAt)
        XCTAssertEqual(session.runOutAt, base.addingTimeInterval(40 * 60))
        XCTAssertEqual(DockInstrumentProjection.admittedRemaining(session, in: input, now: base), 9)
        XCTAssertEqual(try card(app, .tight).rows.first?.value, "Est. out in 40m")
    }

    func testTECardShowsCurrentQuotaAndResetWithoutInventingAForecast() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let (app, _) = try await launch([.tight], language: language, sessionForecastKnown: false)
            let en = language == .english
            let content = try card(app, .tight)
            XCTAssertEqual(content.rows.first?.value, en ? "Can't tell yet if it will last" : "暂时无法估算")
            XCTAssertTrue(content.teWrapBasis)
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           TEWidgetCardWords.reset(base.addingTimeInterval(7200), now: base, chinese: !en))
            XCTAssertEqual(content.teLegend?.time, en ? "time left 40%" : "本周期时间剩 40%")
            let session = try XCTUnwrap(content.rows.first { $0.id == "quota:" + WP15Rows.session })
            XCTAssertEqual(session.value, "9%")
            XCTAssertEqual(session.detail, en ? "in 2h" : "2时后")
            XCTAssertFalse(content.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
        }
    }

    /// D678 keeps the retained value muted and gives its reading age under the conclusion.
    func testKeptCardsShowTheirNumbersAndAgeWithoutBadgeOrAlert() async throws {
        let (app, _) = try await launch([.keptRecent, .keptOld, .keptReset], language: .chinese)
        let recent = try card(app, .keptRecent)
        XCTAssertEqual(recent.plan, "Pro")
        XCTAssertTrue(recent.teDimmed)
        XCTAssertEqual(recent.sourceAndAge, "", "and is said once"); XCTAssertEqual(recent.stateLabel, "")
        let week = try XCTUnwrap(recent.rows.first { $0.id == "quota:" + WP15Rows.weekly })
        XCTAssertEqual(week.value, "63%"); XCTAssertEqual(week.tone, .unknown); XCTAssertEqual(week.detail, "5天5时后")
        XCTAssertEqual(week.secondLine, "", "a kept reading makes no claim on line 2")
        XCTAssertFalse(recent.rows.contains { $0.kind == .alert }, "a kept reading never alerts")
        XCTAssertEqual(recent.rows.first?.value, "周额度上次剩 63%")
        XCTAssertEqual(recent.rows.first { $0.id == "te.basis" }?.value, "30 分钟前读到")
        XCTAssertNil(recent.rows.first { $0.id == "today" }, "no today half: no today row, never -- · -- t/s")
        XCTAssertFalse(recent.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
        XCTAssertEqual(recent.actionLabel, "")
        let old = try card(app, .keptOld)
        XCTAssertEqual(old.rows.first { $0.id == "te.basis" }?.value, "上次 " + TEWidgetTime.lastRead(base.addingTimeInterval(-3 * 3600), now: base, chinese: true),
                       "a clock time after the first hour")
        XCTAssertEqual(old.sourceAndAge, "")
        let oldWeek = try XCTUnwrap(old.rows.first { $0.id == "quota:" + WP15Rows.weekly })
        XCTAssertEqual(oldWeek.value, "63%"); XCTAssertEqual(oldWeek.tone, .unknown, "dimmed")
        let reset = try card(app, .keptReset)
        let expired = reset.rows.first { $0.id == "quota:" + WP15Rows.session }
        XCTAssertNil(expired?.remainingFraction, "a passed reset cannot show a quota")
        XCTAssertEqual(expired?.detail ?? "", "", "no reset text for a passed reset")
        let view = DockCardView(frame: .zero)
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        try view.apply(reset, style: style)
        XCTAssertFalse(view.subviews.contains { $0.accessibilityIdentifier() == "dock.card.quota.quota:" + WP15Rows.session })
        XCTAssertFalse(view.subviews.contains { $0.accessibilityIdentifier() == "dock.card.reset.quota:" + WP15Rows.session })
    }

    func testTECardSaysHowManyDaysEarlyTheWeeklyQuotaRunsOut() async throws {
        let member = WP15Rows.Member.tight
        for language in [SettingsLanguage.english, .chinese] {
            let snapshot = try WP15Rows.snapshot([member], base: base, sessionForecastKnown: false, weeklyRemaining: 8,
                                                 weeklyForecastMinutes: 120, weeklyResetHours: 74)
            let (app, _) = try await launch([member], language: language, snapshot: snapshot, scenario: "daysEarly")
            let content = try card(app, member)
            XCTAssertEqual(content.rows.first?.value,
                           language == .english ? "! Weekly out ~3 days early" : "! 周额度预计早用完约 3 天")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           language == .english ? "Back in 3d 2h" : "3天2时后恢复")
            XCTAssertEqual(content.teLegend?.time, language == .english ? "time left 44%" : "本周期时间剩 44%")
        }
    }

    func testTECardSaysItLastsOnlyWhenTheEngineSaysSoForEveryWindow() async throws {
        let member = WP15Rows.Member.tight
        for language in [SettingsLanguage.english, .chinese] {
            let en = language == .english
            for windows in [[WP15Rows.session, WP15Rows.weekly], [WP15Rows.session]] {
                let snapshot = try WP15Rows.snapshot([member], base: base, sessionForecastKnown: false, lasting: windows)
                let (app, _) = try await launch([member], language: language, snapshot: snapshot,
                                               scenario: windows.count == 2 ? "lasts" : "oneLasts")
                let content = try card(app, member)
                let lasts = windows.count == 2
                XCTAssertEqual(content.rows.first?.value, lasts ? (en ? "5-hour lasts to its reset" : "5时额够用到下次重置")
                               : (en ? "Can't tell yet if it will last" : "暂时无法估算"))
                XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                               TEWidgetCardWords.reset(base.addingTimeInterval(7200), now: base, chinese: !en))
                XCTAssertEqual(content.teLegend?.quota, en ? "quota left 9%" : "额度剩 9%")
                XCTAssertEqual(content.teLegend?.time, en ? "time left 40%" : "本周期时间剩 40%")
            }
        }
    }

    func testTECardSaysTheUsedUpQuotaAndWhenItIsBackInChinese() async throws {
        let member = WP15Rows.Member.tight
        for resetKnown in [true, false] {
            let snapshot = try WP15Rows.snapshot([member], base: base, weeklyRemaining: 0, weeklyResetKnown: resetKnown)
            let (app, _) = try await launch([member], language: .chinese, snapshot: snapshot,
                                           scenario: resetKnown ? "spent" : "spentUnknown")
            let content = try card(app, member)
            XCTAssertEqual(content.rows.first?.value, resetKnown ? "周额度已用完，2天10时后恢复" : "周额度已用完")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, resetKnown ? nil : "恢复时间未知")
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.weekly }?.value, "用完")
        }
    }

    /// The TE card of one supplied row.
    private func suppliedCard(_ row: DockContentRow, language: SettingsLanguage, preview: Date? = nil) async throws -> DockCardContent {
        let subscription = SettingsSubscription(id: row.input.id, name: .init(row.input.name, row.input.name))
        let provider = FixedDockContent(.init(snapshot: .init(inputs: [row.input], subscriptions: [subscription],
                                                              presentationRows: [row.input.id: row])))
        let wall = base
        let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, contentProvider: provider,
                                         usesTEWidget: true)
        tearDownOnMain { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-supplied-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        _ = try await store.update { $0.language = language }
        let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
        host.setTETapePreview(preview)
        return try XCTUnwrap(host.cardContent(for: row.input.id, at: wall))
    }

    /// #2088 design changes 5 and 8: the headline names the window in both languages, and an unknown reset says which
    /// time is unknown. The window's own row keeps its word.
    func testTECardNamesTheUsedUpWeeklyWindowInEnglish() async throws {
        try await assertHeadlines(.week, .english,
            unknown: ("Weekly used up", "Reset time unknown", "used"),
            usedUp: (58 * 3600, "Weekly used up, back in 2d 10h"),
            runOut: (86_400, 3 * 86_400, "! Weekly out ~2 days early"))
    }

    func testTECardNamesTheUsedUpWeeklyWindowInChinese() async throws {
        try await assertHeadlines(.week, .chinese,
            unknown: ("周额度已用完", "恢复时间未知", "用完"),
            usedUp: (58 * 3600, "周额度已用完，2天10时后恢复"),
            runOut: (86_400, 3 * 86_400, "! 周额度预计早用完约 2 天"))
    }

    func testTECardNamesTheUsedUpFiveHourWindowInEnglish() async throws {
        try await assertHeadlines(.fiveHour, .english,
            unknown: ("5-hour used up", "Reset time unknown", "used"),
            usedUp: (80 * 60, "5-hour used up, back in 1h 20m"),
            runOut: (80 * 60, 120 * 60, "! 5-hour out ~40 min early"))
    }

    func testTECardNamesTheUsedUpFiveHourWindowInChinese() async throws {
        try await assertHeadlines(.fiveHour, .chinese,
            unknown: ("5时额已用完", "恢复时间未知", "用完"),
            usedUp: (80 * 60, "5时额已用完，1时20分后恢复"),
            runOut: (80 * 60, 120 * 60, "! 5时额预计早用完约 40 分钟"))
    }

    /// One window of one period: used up without and with a reset time, then running out before its reset. Times are
    /// seconds from `base`.
    private func assertHeadlines(_ period: DockQuotaPeriod, _ language: SettingsLanguage,
                                 unknown: (headline: String, line: String, row: String),
                                 usedUp: (back: TimeInterval, headline: String),
                                 runOut: (out: TimeInterval, reset: TimeInterval, headline: String)) async throws {
        let prefix = period == .week ? "weekly" : "session"
        let id = period == .week ? WP15Rows.weekly : WP15Rows.session
        func card(_ scenario: String, remaining: Double, reset: TimeInterval?, out: TimeInterval? = nil) async throws -> DockCardContent {
            var window = DockQuotaWindowInput(id: id, period: period, label: "w", remainingPercent: remaining,
                resetsAt: reset.map { base.addingTimeInterval($0) }, durationSeconds: period == .week ? 604_800 : 18_000)
            window.runOutAt = out.map { base.addingTimeInterval($0) }
            var input = DockInstrumentInput(id: "named", name: "Named", windows: [window])
            input.dataState = .fresh
            var row = DockContentRow(input: input, reason: "", nextStep: "", plan: "Pro")
            row.surfaceCard = try teHoverCard(prefix + scenario)
            return try await suppliedCard(row, language: language)
        }
        let noReset = try await card("Unknown", remaining: 0, reset: nil)
        XCTAssertEqual(noReset.rows.first?.value, unknown.headline)
        XCTAssertEqual(noReset.rows.first { $0.id == "te.basis" }?.value, unknown.line)
        XCTAssertEqual(noReset.rows.first { $0.id == "quota:" + id }?.value, unknown.row, "the window's row is unchanged")
        let known = try await card("Spent", remaining: 0, reset: usedUp.back)
        XCTAssertEqual(known.rows.first?.value, usedUp.headline)
        for card in [known, noReset] {
            let timed = card.rows.first { $0.id == "te.basis" } == nil
            let main = try XCTUnwrap(card.rows.first { $0.id == card.teMainRowID })
            XCTAssertEqual(main.remainingFraction, 0)
            XCTAssertEqual(card.teLegend?.quota, language == .english ? "quota left 0%" : "额度剩 0%")
            XCTAssertEqual(card.teLegend?.time, timed ? TEWidgetCardWords.legend(
                remainingPercent: 0, timeLeft: main.timeLeftFraction, chinese: language == .chinese).time : nil)
            if timed { XCTAssertNotNil(card.teLegend?.time) }
            let view = DockCardView(frame: .zero)
            var style = DockCardStyle()
            style.width = 240
            style.teFont = StaticDockPreviewHost.teWidgetFont
            try view.apply(card, style: style)
            let message = view.subviews.compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: "\n")
            let bar = try XCTUnwrap(view.subviews.first { $0.accessibilityIdentifier() == "dock.card.quota.quota:" + id }, message)
            XCTAssertEqual(bar.frame, CGRect(x: 14, y: timed ? 61 : 79, width: 212, height: 7), message)
            XCTAssertEqual(view.subviews.contains { $0.accessibilityIdentifier() == "dock.card.reset.quota:" + id }, timed, message)
            let legend = try XCTUnwrap(view.subviews.compactMap { $0 as? NSTextField }
                .first { $0.accessibilityIdentifier() == "dock.card.text.legend.quota" }, message)
            XCTAssertEqual(legend.frame.minY + legend.firstBaselineOffsetFromTop, timed ? 83 : 101, message)
        }
        let early = try await card("Early", remaining: 8, reset: runOut.reset, out: runOut.out)
        XCTAssertEqual(early.rows.first?.value, runOut.headline)
    }

    /// #3206: with one quota per model and no plan window, the card says the engine's headline, not that nothing was read.
    func testTECardSaysTheHeadlineAbovePerModelQuotaRows() async throws {
        let proID = "weekly:604800:other:other:1"
        func window(_ id: String, _ remaining: Double, state: DockDataState) -> DockQuotaWindowInput {
            // The pool identity is independent of the model's display name.
            let poolID = id == "Pro" ? proID : "weekly:604800:other:other:2"
            var window = DockQuotaWindowInput(id: poolID, period: .week, label: id, remainingPercent: remaining,
                resetsAt: base.addingTimeInterval(58 * 3600), durationSeconds: 604_800)
            window.isGeneral = false
            if state == .stale {
                window.validity = .retained(observedAt: base.addingTimeInterval(-1800), until: base.addingTimeInterval(58 * 3600))
            }
            return window
        }
        func card(_ headline: DockHeadline?, remaining: Double = 20, state: DockDataState = .fresh,
                  preview: Date? = nil) async throws -> DockCardContent {
            let windows = headline == nil ? [] : [window("Flash", 80, state: state), window("Pro", remaining, state: state)]
            var input = DockInstrumentInput(id: "models", name: "Models", windows: windows)
            input.dataState = state
            input.headline = headline
            let key: String
            if let preview { key = preview.timeIntervalSince(base) < 58 * 3600 ? "modelsBefore" : "modelsAfter" }
            else if headline == nil { key = "modelsNone" }
            else if state == .stale { key = "modelsOld" }
            else { key = remaining == 0 ? "modelsSpent" : "models" }
            var row = DockContentRow(input: input, reason: "", nextStep: "", plan: "Pro")
            row.surfaceCard = try teHoverCard(preview == nil ? key : "modelsSpent")
            if preview != nil { row.previewCard = try teHoverCard(key) }
            return try await suppliedCard(row, language: .english, preview: preview)
        }
        func said(_ text: String, kept: Bool = false, usedUp: Bool = false) -> DockHeadline {
            DockHeadline(windowID: proID, text: text, kept: kept, usedUp: usedUp)
        }
        let current = try await card(said("Pro lasts to its reset"))
        XCTAssertEqual(current.rows.first?.value, "Pro lasts to its reset")
        let subject = try XCTUnwrap(teHoverCard("models").mainWindowId)
        XCTAssertEqual(subject, proID)
        XCTAssertEqual(current.teMainRowID, "quota:" + subject)
        XCTAssertEqual(current.teLegend?.quota, "quota left 20%")
        let spent = try await card(said("Pro used up", usedUp: true), remaining: 0)
        XCTAssertEqual(spent.rows.first?.value, "Pro used up, back in 2d 10h")
        // #3631: the sentence and the model row must describe the same instant.
        let exhausted = said("Pro used up", usedUp: true)
        let before = try await card(exhausted, remaining: 0, preview: base.addingTimeInterval(57 * 3600))
        XCTAssertEqual(before.rows.first?.value, "Pro used up, back in 1h")
        let after = try await card(exhausted, remaining: 0, preview: base.addingTimeInterval(59 * 3600))
        XCTAssertEqual(try teHoverCard("modelsAfter").mainWindowId, subject)
        XCTAssertEqual(after.rows.first { $0.id == "quota:" + subject }?.value, "100%")
        XCTAssertEqual(after.rows.first?.value, "Pro 100% left")
        XCTAssertEqual(after.teMainRowID, "quota:" + subject)
        XCTAssertEqual(after.teLegend?.quota, "quota left 100%")
        XCTAssertNil(after.rows.first { $0.id == "te.basis" })
        let kept = try await card(said("Pro was 20%", kept: true), state: .stale)
        XCTAssertEqual(kept.rows.first?.value, "Pro was 20%")
        XCTAssertEqual(kept.rows.first { $0.id == "te.basis" }?.value, "read 30 min ago")
        XCTAssertEqual(kept.rows.first { $0.id == "quota:" + proID }?.value, "20%")
        XCTAssertNil(kept.teMainRowID, "The kept model stays in its named row")
        let none = try await card(nil)
        XCTAssertEqual(none.rows.first?.value, "No quota reading")
    }

    /// #2088 / #2392: the host's adapter rebuilds each row, and the widget reads these facts from the rebuilt one.
    func testTheRebuiltRowKeepsTheFactsTheWidgetReads() throws {
        let weekly = DockQuotaWindowInput(id: "weekly", period: .week, label: "Week", remainingPercent: nil,
                                          resetsAt: nil, durationSeconds: 604_800)
        var input = DockInstrumentInput(id: "member", name: "Synthetic", windows: [weekly])
        input.dataState = .unavailable
        var row = DockContentRow(input: input, reason: "", nextStep: "")
        row.monthlyCreditsUntil = base.addingTimeInterval(300)
        row.mayRunOverWindowIDs = ["weekly"]
        row.lastingWindowIDs = ["weekly", "unproven"]
        row.widgetRefill = TEWidgetRefillFact(windowID: "weekly", at: base)
        row.payAsYouGo = true
        row.paidToday = "$1.00"
        let peaks = [DockPeakWindow(from: base.addingTimeInterval(-60), to: base.addingTimeInterval(60))]
        row.peaks = peaks
        row.hasPeakRules = true
        let subscription = SettingsSubscription(id: "member", name: .init("Synthetic", "合成"), source: .stale)
        let content = DockContent(snapshot: .init(inputs: [input], subscriptions: [subscription],
                                                  presentationRows: ["member": row]))
        let proof = HostVerifiedWindowFact(memberID: "member", windowID: "weekly", remainingPercent: 75,
            resetsAt: base.addingTimeInterval(1_000), issuedAt: base, until: base.addingTimeInterval(200))
        func rebuilt(_ proofs: [HostVerifiedWindowFact]) throws -> DockContent {
            try HostVerifiedWindowAdapter.apply(content, proofs: proofs, now: base, sourceToken: 1,
                                                sourceIsCurrent: { $0 == 1 })
        }
        let proved = try rebuilt([proof])
        let kept = try XCTUnwrap(proved.snapshot.presentationRows["member"])
        XCTAssertEqual(kept.monthlyCreditsUntil, row.monthlyCreditsUntil)
        XCTAssertEqual(kept.mayRunOverWindowIDs, ["weekly"])
        XCTAssertEqual(kept.lastingWindowIDs, ["weekly"], "a forecast holds for a proven window only")
        XCTAssertEqual(kept.widgetRefill?.windowID, "weekly")
        XCTAssertTrue(kept.payAsYouGo)
        XCTAssertEqual(kept.paidToday, "$1.00")
        XCTAssertEqual(kept.peaks, peaks)
        XCTAssertTrue(kept.hasPeakRules)
        let unproved = try XCTUnwrap(try rebuilt([]).snapshot.presentationRows["member"])
        XCTAssertTrue(unproved.lastingWindowIDs.isEmpty)
        XCTAssertNil(unproved.widgetRefill)
        XCTAssertEqual(unproved.peaks, peaks, "a published peak needs no quota proof")
        XCTAssertTrue(unproved.hasPeakRules)
        let held = try XCTUnwrap(HostHeldContent.make(proved, now: base)?.snapshot.presentationRows["member"])
        XCTAssertTrue(held.payAsYouGo)
        XCTAssertEqual(held.mayRunOverWindowIDs, ["weekly"])
        XCTAssertNil(held.widgetRefill)
        XCTAssertEqual(held.peaks, peaks, "a published peak has its own end")
        XCTAssertTrue(held.hasPeakRules)
    }

    /// An old reading comes before "used up": at 0 % it says what it was, never that this is certain.
    func testTECardSaysAnOldReadingAtZeroAsOldNotAsCertain() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let en = language == .english
            let reset = base.addingTimeInterval(100 * 3600)
            var week = DockQuotaWindowInput(id: WP15Rows.weekly, period: .week, label: "Week", remainingPercent: 0,
                                            resetsAt: reset, durationSeconds: 604_800)
            week.validity = .retained(observedAt: base.addingTimeInterval(-1800), until: reset)
            var input = DockInstrumentInput(id: "kept", name: "Kept", windows: [week])
            // A kept value is admitted only on a stale source.
            input.dataState = .stale
            var row = DockContentRow(input: input, reason: "", nextStep: "", plan: "Pro", cardReadingState: .stale)
            row.surfaceCard = try teHoverCard("old-at-zero")
            let content = try await suppliedCard(row, language: language)
            XCTAssertEqual(content.rows.first?.value, en ? "Weekly was 0%" : "周额度上次剩 0%")
            XCTAssertEqual(content.rows.first { $0.id == "quota:" + WP15Rows.weekly }?.value, "0%")
            XCTAssertTrue(content.teDimmed)
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, en ? "read 30 min ago" : "30 分钟前读到")
            XCTAssertEqual(content.plan, "Pro")
        }
    }

    func testReasonCardsUseOnlyTheOccupiedLinesAtEverySize() throws {
        for language in [SettingsLanguage.english, .chinese] {
            let reason = WidgetCardText.noReadingYet.value(language)
            let hint = WidgetCardText.noReadingYetHint.value(language)
            XCTAssertEqual(hint, language == .english ? "Check Subscriptions" : "到订阅管理里查看")
            for headline: CGFloat in [41, 48, 55] {
                var style = DockCardStyle()
                style.width = 240
                style.teFont = StaticDockPreviewHost.teWidgetFont
                style.teHeadlineBaseline = headline
                let view = DockCardView(frame: .zero)
                for text in ["Reading…", "Overage · resets in 2h", "Weekly used up, back in 1d 2h"] {
                    let title = DockCardRow(id: "te.conclusion", kind: .event, label: "", value: text)
                    try view.apply(DockCardContent(subscriptionID: "sample", name: "Test", rows: [title]), style: style)
                    XCTAssertEqual(view.bounds.height, headline + 12, text)
                    let foot = DockCardRow(id: "extra", kind: .notice, label: "", value: "Reset")
                    try view.apply(DockCardContent(subscriptionID: "sample", name: "Test", rows: [title, foot]), style: style)
                    let divider = try XCTUnwrap(view.subviews.first { $0.frame.width == 212 && $0.frame.height == 1 })
                    XCTAssertEqual(divider.frame.minY, headline + 12, text)
                }
                let rows = [DockCardRow(id: "empty-reason", kind: .event, label: "", value: reason),
                            DockCardRow(id: "empty-hint", kind: .footnote, label: "", value: hint)]
                try view.apply(DockCardContent(subscriptionID: "dock.empty", name: "ModelPlan", rows: rows), style: style)
                let fields = view.subviews.compactMap { $0 as? NSTextField }
                XCTAssertEqual(view.bounds.height, headline + 30, fields.map { $0.stringValue }.joined(separator: "\n"))
                XCTAssertEqual(fields.map(\.stringValue), [reason, hint])
                for (index, field) in fields.enumerated() {
                    XCTAssertEqual(field.frame.minX + 2, 14)
                    XCTAssertEqual(field.frame.minY + field.firstBaselineOffsetFromTop, headline + CGFloat(index) * 18)
                    XCTAssertEqual(field.font?.pointSize, index == 0 ? 14 : 10)
                    XCTAssertEqual(field.textColor, index == 0 ? style.ink : style.muted)
                }
            }
        }
    }

    func testTECardHeaderKeepsTheRunningLabelAndCutsThePlanFirst() throws {
        for running in ["running", "运行中"] {
            let content = DockCardContent(subscriptionID: "kept", name: "A subscription with a very long name",
                                          plan: "Enterprise Business Unlimited", stateLabel: running,
                                          rows: [.init(id: "te.conclusion", kind: .event, label: "", value: "Weekly lasts to its reset")])
            let view = DockCardView(frame: .zero)
            var style = DockCardStyle()
            style.width = 240
            style.teFont = StaticDockPreviewHost.teWidgetFont
            try view.apply(content, style: style)
            func field(_ id: String, in root: NSView) -> NSTextField? {
                if let field = root as? NSTextField, field.accessibilityIdentifier() == "dock.card.text." + id { return field }
                return root.subviews.lazy.compactMap { field(id, in: $0) }.first
            }
            let shown = try XCTUnwrap(field("plan", in: view)), name = try XCTUnwrap(field("name", in: view))
            let activity = try XCTUnwrap(field("running", in: view))
            XCTAssertEqual(name.frame.width - 4, 120)
            XCTAssertEqual(shown.frame.minX - name.frame.minX, 138)
            XCTAssertLessThan(shown.frame.width, shown.fittingSize.width)
            XCTAssertLessThan(name.frame.width, name.fittingSize.width)
            XCTAssertEqual(activity.frame.maxX - 2, 226)
            XCTAssertLessThan(shown.frame.maxX, activity.frame.minX)
            XCTAssertLessThanOrEqual(name.frame.maxX, shown.frame.minX)
            XCTAssertEqual(view.bounds.height, 60)
        }
    }

    /// #3272: a widget without subscriptions draws the engine's one tile, and without an answer the shipped one.
    func testAnEmptyTEWidgetDrawsTheEnginesTile() async throws {
        let host = StaticDockPreviewHost(currentDate: { [base] in base }, createsNativePanels: false,
                                         contentProvider: FixedDockContent(.init(snapshot: .init(inputs: []))), usesTEWidget: true)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-empty-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        _ = try await store.update { $0.language = .english }
        let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        await coordinator.reload(); host.setPresentationAllowed(true)
        let surfaces = try [("empty", teWidgetScene("empty")), ("all_hidden", teWidgetScene("all_hidden")),
                            ("reading", WireOfflineSurfaces.loading.widget), ("unreadable", WireOfflineSurfaces.unreadable.widget)]
        for (name, surface) in surfaces {
            host.teStatedRowsForChecks = { _, _, _ in surface }
            host.refreshDockContent()
            let row = try XCTUnwrap(surface.rows.first, name)
            XCTAssertEqual(host.dockView.teTilesForChecks.map(\.tile), [.empty], name)
            XCTAssertEqual(host.dockView.teTilesForChecks.first?.spoken, row.spoken.en, name)
        }
    }

    /// The engine's TE pass leaves a member without consent off the widget, so this card is built from a supplied catalogue.
    func testTECardAsksForConsentInTheDecidedWords() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let input = DockInstrumentInput(id: "asks", name: "Asks", windows: [])
            var row = DockContentRow(input: input, reason: "Reading permission required", nextStep: "")
            row.surfaceCard = try teHoverCard("waiting")
            let subscription = SettingsSubscription(id: "asks", name: .init("Asks", "Asks"), source: .denied)
            let provider = FixedDockContent(.init(snapshot: .init(inputs: [input], subscriptions: [subscription],
                                                                  presentationRows: [input.id: row])))
            let wall = base
            let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, contentProvider: provider,
                                             usesTEWidget: true)
            defer { host.close() }
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-consent-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
            _ = try await store.update { $0.language = language }
            let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
            await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
            let content = try XCTUnwrap(host.cardContent(for: "asks", at: wall))
            XCTAssertEqual(content.rows.first?.value, language == .english ? "Waiting for consent" : "等你同意")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           language == .english ? "Click to see what would be read" : "点这一格，看要读什么")
        }
    }

    func testTECardSaysPayAsYouGoAndPeakInTheDecidedWords() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let en = language == .english
            var input = DockInstrumentInput(id: "paid", name: "Paid", windows: [])
            input.dataState = .fresh
            var row = DockContentRow(input: input, reason: "", nextStep: "")
            row.payAsYouGo = true
            row.paidToday = "$3.40"
            row.paidWeek = "$21"
            row.surfaceCard = try teHoverCard("spent_today")
            row.peaks = [DockPeakWindow(from: base.addingTimeInterval(-3600), to: base.addingTimeInterval(3600))]
            let provider = FixedDockContent(.init(snapshot: .init(inputs: [input], subscriptions: [], presentationRows: [input.id: row])))
            let wall = base
            let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, contentProvider: provider,
                                             usesTEWidget: true)
            defer { host.close() }
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-payg-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
            _ = try await store.update { $0.language = language }
            let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
            await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
            let content = try XCTUnwrap(host.cardContent(for: "paid", at: wall))
            XCTAssertEqual(content.rows.first?.value, en ? "Today ≈$3.40" : "今天 ≈$3.40")
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value, en ? "7 days ≈$21 · pay as you go" : "7天 ≈$21 · 按量付费，没有额度")
            XCTAssertNil(content.teLegend)
            let peak = try XCTUnwrap(content.rows.first { $0.id == "te.peak" })
            XCTAssertEqual(peak.label, en ? "Peak" : "高峰")
            XCTAssertEqual(peak.value, TEWidgetCardWords.peakNow(until: base.addingTimeInterval(3600), chinese: !en))
            XCTAssertNil(content.rows.first { $0.id == "te.primaryModel" })
        }
    }

    /// #3143: a subscription whose last read failed keeps its number and its hatched bar, so its card has the Peak line.
    /// Without a kept number there is no bar to hatch, and no line.
    func testTECardPermissionPathsWrapWithoutRetryOrQuota() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let en = language == .english
            for code in ["file_unreadable", "keychain_denied"] {
                let input = DockInstrumentInput(id: "permission", name: "Tool", windows: [])
                let cause = ReaderCause.words(code)
                var row = DockContentRow(input: input, reason: cause.reason.value(language),
                                          nextStep: cause.stepBesideReason?.value(language) ?? "", cardReadingState: .error)
                let key = "bare:cause:" + code + ":" + cause.reason.value(.english)
                row.surfaceCard = try teHoverCard(key)
                let content = try await suppliedCard(row, language: language)
                XCTAssertEqual(content.rows.first?.value, code == "file_unreadable"
                    ? (en ? "? No permission to read" : "? 没有读取权限")
                    : (en ? "? Keychain access needed" : "? 需要钥匙串访问权限"))
                XCTAssertTrue(content.teWrapBasis)
                XCTAssertNil(content.teLegend)
                XCTAssertTrue(content.actionLabel.isEmpty)
                XCTAssertEqual(content.rows.count, 2)
                let view = DockCardView(frame: .zero)
                var style = DockCardStyle()
                style.width = 240
                style.teFont = StaticDockPreviewHost.teWidgetFont
                try view.apply(content, style: style)
                let field = try XCTUnwrap(view.subviews.compactMap { $0 as? NSTextField }.first {
                    $0.accessibilityIdentifier() == "dock.card.text.te.basis"
                })
                XCTAssertTrue(field.cell?.wraps == true)
                XCTAssertTrue(view.bounds.contains(field.frame))
                XCTAssertEqual(field.stringValue, code == "file_unreadable"
                    ? (en ? "System Settings › Privacy & Security › Full Disk Access › ModelPlan" : "系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan")
                    : (en ? "Review this tool’s Keychain access in Subscriptions." : "在订阅管理中查看该工具的钥匙串访问权限"))
            }
        }
    }

    func testTECardNamesARunningPeakBesideAKeptReadingOfAFailedRead() async throws {
        let end = base.addingTimeInterval(3600), reset = base.addingTimeInterval(2 * 86_400)
        let time = Calendar.current.dateComponents([.hour, .minute], from: end)
        let clock = String(format: "%02d:%02d", try XCTUnwrap(time.hour), try XCTUnwrap(time.minute))
        for language in [SettingsLanguage.english, .chinese] {
            func peakLine(_ state: DockCardReadingState) async throws -> DockCardRow? {
                var week = DockQuotaWindowInput(id: WP15Rows.weekly, period: .week, label: "Week",
                                                remainingPercent: state == .errorLastGood ? 34 : nil,
                                                resetsAt: reset, durationSeconds: 604_800)
                if state == .errorLastGood { week.validity = .retained(observedAt: base.addingTimeInterval(-1800), until: reset) }
                var input = DockInstrumentInput(id: "failed", name: "Failed", windows: [week])
                input.dataState = state == .errorLastGood ? .stale : .unavailable
                var row = DockContentRow(input: input, reason: "", nextStep: "", plan: "Pro", cardReadingState: state)
                row.surfaceCard = try teHoverCard(state == .errorLastGood ? "cause:network:Can't reach the service" : "bare:cause:network:Can't reach the service")
                row.peaks = [DockPeakWindow(from: base.addingTimeInterval(-3600), to: end)]
                return try await suppliedCard(row, language: language).rows.first { $0.id == "te.peak" }
            }
            let kept = try await peakLine(.errorLastGood)
            XCTAssertEqual(kept?.label, language == .english ? "Peak" : "高峰")
            XCTAssertEqual(kept?.value, language == .english ? "now, until \(clock)" : "现在，到 \(clock)")
            let unread = try await peakLine(.error)
            XCTAssertNil(unread, "no reading, no bar, no peak line")
        }
    }

    func testOpenDeckMarksOnlyItsSubscriptionAsTheScopeChanges() async throws {
        let console = IgnitionConsole()
        let (app, _) = try await launch([.tight, .keptRecent], console: console)
        let view = app.composition.dock.dockView
        var scope = TEDeckScope.subscription(WP15Rows.Member.tight.ref)
        app.teDeckScope = { scope }
        app.showConsole()
        app.refreshTEDeckMarks()
        XCTAssertEqual(view.teMarkedSubscriptionIDForChecks, WP15Rows.Member.tight.ref)
        scope = .subscription(WP15Rows.Member.keptRecent.ref)
        app.refreshTEDeckMarks()
        XCTAssertEqual(view.teMarkedSubscriptionIDForChecks, WP15Rows.Member.keptRecent.ref)
        scope = .all
        app.refreshTEDeckMarks()
        XCTAssertNil(view.teMarkedSubscriptionIDForChecks)
        scope = .subscription(WP15Rows.Member.tight.ref)
        app.refreshTEDeckMarks()
        console.closeFromPage()
        XCTAssertNil(view.teMarkedSubscriptionIDForChecks)
    }

    /// #2645: a card that is open for the subscription the Deck starts to show goes away; another one stays.
    func testOpenCardGoesWhenTheDeckShowsItsSubscription() async throws {
        let (app, _) = try await launch([.tight])
        let host = app.composition.dock, id = WP15Rows.Member.tight.ref
        try presentSyntheticHostCard(host, id: id)
        XCTAssertFalse(host.card.isHidden)
        host.teCardAllowed = { $0 != id }
        host.setTEDeck(showing: true, subscriptionID: "another")
        XCTAssertFalse(host.card.isHidden)
        host.setTEDeck(showing: true, subscriptionID: id)
        XCTAssertTrue(host.card.isHidden)
    }

    func testEarlyGapAndReadingAgeWords() throws {
        let early = try XCTUnwrap(teWidgetScene("normal").rows.first { $0.mark == .inverted }?.card)
        XCTAssertEqual(early.conclusion.en, "! Weekly out ~3 days early")
        XCTAssertEqual(early.conclusion.zh, "! 周额度预计早用完约 3 天")
        let old = try XCTUnwrap(teWidgetScene("old").rows.first { $0.tile == .kept }?.card)
        XCTAssertEqual(old.basis.en, "read 12 min ago")
        XCTAssertEqual(old.basis.zh, "12 分钟前读到")
    }

    /// b14-owner-39: an unreadable subscription without a reading stays available in Subscriptions.
    func testUnreadableSubscriptionKeepsItsCauseInManagementWithoutAWidgetCard() async throws {
        let (app, engine) = try await launch([.unread], language: .chinese)
        let id = WP15Rows.Member.unread.ref
        let snapshot = app.composition.presentedContent.snapshot
        XCTAssertTrue(snapshot.inputs.isEmpty)
        XCTAssertNil(try app.composition.dock.cardContent(for: id, at: base))
        let managed = try XCTUnwrap(app.currentSettingsContext.subscriptions.first { $0.id == id })
        XCTAssertEqual(managed.source, .unavailable)
        XCTAssertEqual(managed.causeCode, "not_signed_in")
        let refreshes = await engine?.refreshes
        XCTAssertEqual(refreshes, 0, "Displaying Subscriptions facts does not request a refresh")
    }

    func testLoadingCardShowsItsStateWithoutWindows() async throws {
        let (app, _) = try await launch([.loading])
        let content = try card(app, .loading)
        XCTAssertEqual(content.sourceAndAge, "Reading…")
        let rows = content.rows.filter { $0.kind == .quota || $0.kind == .extraQuota }
        XCTAssertTrue(rows.isEmpty)
        XCTAssertEqual(content.rows.first?.value, "Reading…")
        XCTAssertEqual(content.rows.count, 1)
        XCTAssertEqual(content.actionLabel, "")
    }

    /// macrevb-1051-1: a kept reading needs a producer-stated reset; without one it must not be shown from a guessed end
    /// (reading time plus 5 h would show it for ~5 h after a real reset the producer never told us about).
    func testKeptReadingWithoutAProducerResetIsNotKept() async throws {
        let (app, _) = try await launch([.keptNoReset])
        let ring = try reading(app, .keptNoReset)
        XCTAssertNotEqual(ring.readout, "30%", "no guessed end: the old number is not carried")
        XCTAssertNil(try card(app, .keptNoReset).rows.first { $0.id == "quota:" + WP15Rows.session })
    }

    /// macrevb-1051-2: under an alert, a positive but expired reserve is labelled expired and is not the lit action.
    func testExpiredReserveIsNotBrightenedUnderAnAlert() async throws {
        for language in SettingsLanguage.allCases {
            let (app, _) = try await launch([.tight, .tightExpiredReserve], language: language)
            let available = try XCTUnwrap(try card(app, .tight).rows.first { $0.id == "reserve" })
            XCTAssertEqual(available.detail, language == .english ? "expires in 1d 6h" : "1天6时后到期")
            let content = try card(app, .tightExpiredReserve)
            XCTAssertFalse(content.rows.contains { $0.kind == .alert }, "D514: the bottom alert line is gone")
            let reserve = try XCTUnwrap(content.rows.first { $0.id == "reserve" })
            XCTAssertEqual(reserve.value, language == .english ? "1" : "1 次")
            XCTAssertEqual(reserve.detail, language == .english ? "expired" : "已到期")
            XCTAssertFalse(reserve.emphasised, "an expired reset is not the action to take")
        }
    }

    func testPeakKeysFollowGeneratedProviderAliases() {
        for prefix in ["", "native:", "codexbar:"] {
            for provider in GeneratedProviders.catalogue.providers {
                for name in [provider.id] + provider.aliases {
                    XCTAssertEqual(EngineDockPeaks.key(prefix + name), provider.id, prefix + name)
                    XCTAssertEqual(EngineDockPeaks.forMember(rowID: prefix + name, wire: []).hasRules, provider.id == "zai", name)
                }
            }
            for id in ["unknown", "declared:glm", "declared:claude-code", "openai"] {
                XCTAssertEqual(EngineDockPeaks.key(prefix + id), id)
            }
        }
    }

    /// AUD-10 (headless, production mapping, the real ZCode path): the producer's peak for the `zai` row (status tentative, always, D328)
    /// reaches the ZCode member's card as the approved 接下来 lines: the state now, the upcoming "进入高峰（暂定）", and the next reset. A
    /// peak of another row never leaks in, and a confirmed peak keeps its plain wording.
    func testAUD10ZCodePeakReachesTheCardRows() throws {
        func peak(_ row: String, _ status: String) throws -> WireCockpitPeak {
            let json = #"{"rowId":"\#(row)","startsAt":"2026-12-08T22:00:00Z","endsAt":"2026-12-09T02:00:00Z","status":"\#(status)"}"#
            return try WireDecoder.decode(WireCockpitPeak.self, from: Data(json.utf8))
        }
        var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(identifier: "UTC")!
        let iso = ISO8601DateFormatter()
        func rows(_ member: String, _ wire: [WireCockpitPeak], now: String, english: Bool) -> [String] {
            var input = DockInstrumentInput(id: "member", name: "ZCode", windows: [
                .init(id: "five", period: .fiveHour, label: "5h", remainingPercent: 99, resetsAt: iso.date(from: "2026-12-09T02:20:00Z"), durationSeconds: 18000)])
            input.dataState = .fresh
            var row = DockContentRow(input: input, reason: "", nextStep: "")
            let mine = EngineDockPeaks.forMember(rowID: member, wire: wire)
            row.peaks = mine.windows; row.hasPeakRules = mine.hasRules
            return row.cardNextRows(at: iso.date(from: now)!, english: english, calendar: utc).map(\.value)
        }
        let zai = [try peak("zai", "tentative")]
        XCTAssertEqual(rows("zai", zai, now: "2026-12-08T21:37:00Z", english: false),
                       ["接下来 · 闲时", "22:00 进入高峰（暂定） · 持续 4h", "明天 02:20 5小时额度重置"])
        XCTAssertEqual(rows("zai", zai, now: "2026-12-08T21:37:00Z", english: true),
                       ["Next · Off-peak", "22:00 Peak starts (tentative) · lasts 4h", "Tomorrow 02:20 5h reset"])
        XCTAssertEqual(rows("zai", zai, now: "2026-12-08T23:00:00Z", english: false).first, "接下来 · 高峰中 · 02:00 结束", "the state line is not qualified")
        // The same row spelled the engine's other ways, and the plan-wide rule with no window published at all.
        XCTAssertEqual(rows("zcode", zai, now: "2026-12-08T21:37:00Z", english: true).first, "Next · Off-peak")
        XCTAssertEqual(rows("zai", [], now: "2026-12-08T21:37:00Z", english: true).first, "Next · Off-peak")
        // Another row's peak never reaches a ZCode card; a plan without peak rules has no state line.
        XCTAssertEqual(rows("zai", [try peak("declared:Other", "tentative")], now: "2026-12-08T21:37:00Z", english: true), ["Next · Off-peak", "Tomorrow 02:20 5h reset"])
        XCTAssertEqual(rows("codex", zai, now: "2026-12-08T21:37:00Z", english: true), ["Next", "Tomorrow 02:20 5h reset"])
        XCTAssertEqual(rows("zai", [try peak("zai", "confirmed")], now: "2026-12-08T21:37:00Z", english: true)[1], "22:00 Peak starts · lasts 4h")
    }
}

/// The engine's widget rows for a query over used-up subscriptions, as `surfaces.Build` arranges them: the hidden ones
/// left out, the others in the query's order and then their own, eight slots at most with "+N" in the last.
private func eightSlotWidget(_ refs: [String], hours: [String: Int], query: WireSurfacesQueryParams) throws -> WireSurfaces {
    let rank = { (ref: String) in query.order.firstIndex(of: ref) ?? query.order.count }
    let listed = refs.filter { !query.hidden.contains($0) }.enumerated()
        .sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    let own = listed.count <= 8 ? listed.count : 7
    let tiles = try listed.prefix(own).map { ref in
        try XCTUnwrap(try engineUsedUp(ref, hours: hours[ref].map(Double.init)).widget.rows.first)
    }
    let more = String(listed.count - own), word = try RowsText(en: "more", zh: "其余"), empty = try RowsText(en: "", zh: "")
    let rest = own == listed.count ? [] : [try WireSurfaceRow(kind: .rest, memberId: "", rowId: "", markDimmed: false, name: empty,
        plan: empty, label: word, labelLong: word, value: RowsText(en: "+" + more, zh: "+" + more), unit: empty, detail: empty,
        mark: .none, emphasis: .value, tile: .rest, peak: false, spoken: RowsText(en: more + " more", zh: "还有 " + more + " 个"))]
    return try engineWidget(tiles + rest, at: query.at)
}

@MainActor private final class FixedDockContent: DockContentProvider {
    private let value: DockContent
    init(_ value: DockContent) { self.value = value }
    func makeContent(_ context: DockContentContext) -> DockContent { value }
}
