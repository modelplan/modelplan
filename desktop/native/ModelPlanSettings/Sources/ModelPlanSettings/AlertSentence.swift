// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock

/// ALR-50 (WP-11, V1-FINAL §0, §8.1, §11): the one sentence an alert has, for the native surfaces (the menu line and the
/// Quota Gauges card footer). The cockpit page builds the same words (`desktop/cockpit/study/rocket-r1/alert-sentence.js`);
/// `desktop/tests/shared/alert-sentences.json` holds both tables to the same cases, so the lamp, the column wash, the
/// overview, the alert list, the menu and the widget card can never say it differently.
/// D474 §3.2, three forms, each keeping the reset time when it is known:
/// long (`text`) "Codex 每周 53% · 预计 2d16h 后用完 · 4d14h 后重置" (alert list, lamp tooltip);
/// `short` "Codex 每周 53% · 预计 2d16h 后用完 · 4d14h后重置" (menu line, 总览); used up "Codex 5小时 已用完 · 3h18 后重置" (all).
/// A form that does not fit fades the subscription name; the time is never cut.
public struct AlertSentenceText: Equatable, Sendable {
    /// Which form the sentence is (`tests/shared/alert-sentences.json` `form`).
    public enum Form: String, Sendable { case quota, usedUp, unreadable, unreadableMany }
    public let form: Form
    /// The long form: with the forecast and the reset when they are known.
    public let text: SettingsText
    /// The short form for single-line places; it still keeps the reset time.
    public let short: SettingsText
    public init(form: Form = .quota, text: SettingsText, short: SettingsText) { self.form = form; self.text = text; self.short = short }
}

public enum AlertSentence {
    /// V1-FINAL §0 times: "40m", "3h18", "1d20h". Whole minutes first (119.7 minutes is "2h00", never "1h60"); at least 1m.
    public static func duration(minutes: Double) -> String {
        let m = max(1, Int(minutes.rounded()))
        if m < 60 { return "\(m)m" }
        if m < 1440 { let rest = m % 60; return "\(m / 60)h" + (rest < 10 ? "0" : "") + "\(rest)" }
        return "\(m / 1440)d\((m % 1440) / 60)h"
    }

    /// A quota window: red (at the red line or used up) or amber (forecast to run out). `remaining` is the percent left.
    /// With `countsUsed` the number is the share used. `saysUsed` writes that beside it ("36% used" / "已用 36%"), for a
    /// place where nothing else does. Used up has no number, and counting what is left has no word.
    public static func quota(subscription: SettingsText, window: SettingsText, remaining: Double,
                             runOutMinutes: Double?, resetMinutes: Double?, countsUsed: Bool = false,
                             saysUsed: Bool = false) -> AlertSentenceText {
        let usedUp = remaining <= 0
        let r = countsUsed ? Int(floor((100 - remaining) + 0.5)) : Int(remaining.rounded())
        let head: SettingsText
        if usedUp {
            head = SettingsText("\(subscription.english) \(window.english) used up", "\(subscription.chinese) \(window.chinese) 已用完")
        } else if countsUsed && saysUsed {
            head = SettingsText("\(subscription.english) \(window.english) \(r)% used", "\(subscription.chinese) \(window.chinese) 已用 \(r)%")
        } else {
            head = SettingsText("\(subscription.english) \(window.english) \(r)%", "\(subscription.chinese) \(window.chinese) \(r)%")
        }
        var out: SettingsText?, outShort: SettingsText?
        if !usedUp, let m = runOutMinutes, m.isFinite {
            let t = duration(minutes: m)
            // D514: the one run-out wording (`RunOutWording`), the relative form.
            out = SettingsText(RunOutWording.relative(t, english: true), RunOutWording.relative(t, english: false))
            outShort = SettingsText(RunOutWording.short(t, english: true), RunOutWording.short(t, english: false))
        }
        var reset: SettingsText?, resetShort: SettingsText?
        if let m = resetMinutes, m.isFinite, m > 0 {
            let t = duration(minutes: m)
            reset = SettingsText("resets in \(t)", "\(t) 后重置"); resetShort = SettingsText("resets in \(t)", "\(t) 后重置")
        }
        if usedUp { let s = join([head, reset]); return .init(form: .usedUp, text: s, short: s) }
        return .init(form: .quota, text: join([head, out, reset]), short: join([head, outShort, resetShort]))
    }

    /// A subscription that cannot be read (grey, list-only). `cause` is the engine's sentence for it.
    public static func unreadable(subscription: SettingsText, cause: SettingsText?) -> AlertSentenceText {
        let head = SettingsText("\(subscription.english) no reading", "\(subscription.chinese) 读不到")
        return .init(form: .unreadable, text: join([head, cause]), short: head)
    }

    /// Three or more unreadable subscriptions merge into one line (the overview, the menu).
    public static func unreadableMany(_ count: Int) -> AlertSentenceText {
        let s = SettingsText(count == 1 ? "1 subscription has no reading" : "\(count) subscriptions have no reading", "\(count) 个订阅读不到")
        return .init(form: .unreadableMany, text: s, short: s)
    }

    private static func join(_ parts: [SettingsText?]) -> SettingsText {
        let p = parts.compactMap { $0 }
        return .init(p.map(\.english).joined(separator: " · "), p.map(\.chinese).joined(separator: " · "))
    }
}
