// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

extension EngineDockMenuApplication {
    func wireTEHoverCard() {
        composition.dock.teCardAllowed = { [weak self] id in self?.teEntry.opensCard(id) ?? false }
        composition.dock.teDeckFrame = { [weak self] in self?.console?.deckFrame }
    }
}

extension StaticDockPreviewHost {
    func teCardContent(_ input: DockInstrumentInput, row: DockContentRow, now: Date, english: Bool,
                       model: CommunityDockSnapshot?, teTapePreview: Date?, preferences: SettingsPreferences,
                       application: SettingsApplication?, effectiveRedBelow: Double, effectiveYellowBelow: Double,
                       currentCardSourceLinks: (String, Date) -> [DockCardLink]) throws -> DockCardContent {
        let live = try DockInstrumentProjection.evaluate(input, now: now)
        // Only the live observation can establish the age of the reading.
        let liveHeadline = live.remainingPercent == nil ? input.headline : nil
        let liveWindowID = liveHeadline?.windowID ?? live.selectedWindowID
        let wallet = row.payAsYouGo ? row.additionalRows.first { $0.id == "credits" && $0.hint == "money" } : nil
        let observed = wallet == nil ? row.cardObservedAt(selectedWindowID: liveWindowID)
            : row.walletObservedAt ?? row.originalObservedAt
        let age = observed.map { now.timeIntervalSince($0) >= 600 } ?? false
        let stale = age || row.cardReadingState == .stale || row.cardReadingState == .errorLastGood
        let loading = row.cardReadingState == .loading
        // A retained reading can arrive as a stale row. The engine's card carries the failure
        // separately from the quota; only consult the card of this same admitted member.
        let engineCard = stale || row.cardReadingState == .error
            ? teSurface(nil).rows.first { $0.memberId == input.id }?.card : nil
        let failureCode: String?
        if row.cardFailureCode == nil, stale, live.remainingPercent != nil {
            switch engineCard?.cause.en {
            case "Sign-in expired": failureCode = "login_expired"
            case "Can't reach the service": failureCode = "network"
            default: failureCode = nil
            }
        } else {
            failureCode = row.cardFailureCode
        }
        let failed = row.cardReadingState == .error || row.cardReadingState == .errorLastGood
            || (row.cardReadingState == .stale && failureCode != nil && failureCode != "ok")
        let showWallet = !failed || (row.cardReadingState != .error && failureCode == "network")
        let awaitingConsent = model?.subscriptions.contains { $0.id == input.id && $0.source == .denied } == true
        let tape = !stale && !loading && !failed && input.dataState == .fresh ? teTapePreview.flatMap { $0 > now ? $0 : nil } : nil
        let at = tape ?? now
        var shown = tape.map { TEWidgetTimeline.preview(input, now: now, at: $0) } ?? input
        let rowLabels = english ? (week: "Week", fiveHour: "5h", month: "Month")
                                : (week: "周额", fiveHour: "5时额", month: "月额")
        for index in shown.windows.indices where shown.windows[index].isGeneral {
            switch shown.windows[index].period {
            case .week:
                shown.windows[index].label = rowLabels.week
                shown.windows[index].cardOrder = 0
            case .fiveHour:
                shown.windows[index].label = rowLabels.fiveHour
                shown.windows[index].cardOrder = 1
            case .month:
                shown.windows[index].label = rowLabels.month
                shown.windows[index].cardOrder = 2
            case .day: shown.windows[index].label = english ? "Daily" : "日额"
            case .other: break
            }
        }
        let reading = try DockInstrumentProjection.evaluate(shown, now: at)
        // #3206: only a model-only reading uses the engine's headline. The tape can
        // change the limiting plan window, so the bar follows the same reading as the sentence.
        let headline = reading.remainingPercent == nil ? shown.headline : nil
        let window = shown.windows.first { $0.id == reading.selectedWindowID }
        let paidWindow = shown.windows.first {
            $0.isGeneral && DockInstrumentProjection.isAtOverageLimit($0, in: shown, now: at)
        }
        let hardLimit = reading.widgetHardLimit
        let blocked = hardLimit?.isExhausted == true
        // D507: a window that may run over is full at 100%, never used up.
        let mayRunOver = shown.fullWindowIDs.union(row.fullWindowIDs).union(row.mayRunOverWindowIDs)
        let usedUp = blocked || (reading.remainingPercent == 0 && !reading.atOverageLimit
            && !(reading.selectedWindowID.map(mayRunOver.contains) ?? false))
        let liveReading = !stale && !loading && !failed && !awaitingConsent
        let runOut = liveReading && !usedUp ? hardLimit?.runOutAt : nil
        let overage = liveReading && !usedUp && runOut == nil && paidWindow != nil && reading.remainingPercent != nil
        let reset: Date?
        if blocked || runOut != nil {
            reset = hardLimit?.restoresAt
        } else {
            reset = overage ? paidWindow?.resetsAt : reading.selectedResetAt
        }
        /// The window as a sentence names it, and the same word at the start of an English one.
        func quotaName(_ window: DockQuotaWindowInput?) -> String {
            window.map { Self.teQuotaName($0, english: english) } ?? (english ? "quota" : "额度")
        }
        func openingName(_ window: DockQuotaWindowInput?) -> String {
            let name = quotaName(window)
            return name.prefix(1).uppercased() + name.dropFirst()
        }
        var mainID = headline?.windowID ?? reading.selectedWindowID
        var wrapBasis = false
        var lastOKText: String?
        var step = ""
        let conclusion: String
        let reason: String
        if awaitingConsent {
            conclusion = english ? "Waiting for consent" : "等你同意"
            reason = english ? "Click to see what would be read" : "点这一格，看要读什么"
        } else if loading {
            conclusion = WidgetCardText.reading.value(preferences.language)
            reason = ""
        } else if let wallet, showWallet {
            conclusion = wallet.value + (english ? " Wallet balance" : " 钱包余额")
            if stale {
                let warning = WidgetCardText.lastKnownReading.value(preferences.language)
                let read = observed.flatMap { Self.teReadingAge(observedAt: $0, now: now, english: english) }
                reason = [warning, read].compactMap { $0 }.joined(separator: " · ")
            } else {
                reason = english ? "Pay as you go · No reset" : "按量付费 · 没有重置"
            }
        } else if failed && failureCode == "ok" {
            // A successful observation with no usable quota is not a zero or a failed sign-in.
            conclusion = english ? "No quota reading" : "还没有额度读数"
            reason = observed.flatMap { Self.teReadingAge(observedAt: $0, now: now, english: english) }
                ?? WidgetCardText.updated(.unknown).value(preferences.language)
        } else if failed {
            // A failed attempt cannot date the value. Use only the selected kept reading.
            let kept: String?
            if let left = reading.remainingPercent {
                kept = english ? "\(openingName(window)) was \(Int(left.rounded()))%" : "\(quotaName(window))上次剩 \(Int(left.rounded()))%"
            } else {
                kept = headline?.kept == true ? headline?.text : nil
            }
            let lastOK = observed.flatMap { $0 <= now ? TEWidgetTime.lastRead($0, now: now, chinese: !english) : nil }
            lastOKText = lastOK.map { (english ? "last ok " : "上次成功 ") + $0 }
            if let cause = row.failureCause, cause.kind != nil {
                (conclusion, reason, step) = teFailureLines(row, cause: cause, kept: kept, lastOK: lastOKText,
                                                           language: preferences.language)
                wrapBasis = true
            } else {
                let suffix = lastOKText.map { " · " + $0 } ?? ""
                // Older feeds may supply only a code. Prefer their finished card words when present.
                let supplied = english ? engineCard?.cause.en : engineCard?.cause.zh
                let next = english ? engineCard?.nextStep.en : engineCard?.nextStep.zh
                switch failureCode {
                case "network", "timeout", "http_5xx", "parse_error", "schema_changed":
                    let cause = supplied.flatMap { $0.isEmpty ? nil : $0 } ?? (failureCode == "network" || failureCode == "timeout"
                        ? (english ? "Can't reach the service" : "连不上服务") : row.reason)
                    conclusion = kept ?? (cause + suffix)
                    reason = kept == nil ? "" : cause + suffix
                    step = next ?? ""
                case "login_expired", "http_401":
                    let name = row.cardToolName ?? shown.name
                    let tool = name.hasSuffix(" CLI") ? String(name.dropLast(4)) : name
                    conclusion = (english ? "? Sign-in expired" : "? 登录过期") + suffix
                    if let next, !next.isEmpty, engineCard?.cause.en == "Sign-in expired" {
                        reason = next
                    } else {
                        reason = english ? "Sign in to \(tool) again" : "重新登录 \(tool) 后再读"
                    }
                    wrapBasis = true
                case "privacy_blocked", "file_unreadable", "permission_denied":
                    conclusion = english ? "? No permission to read" : "? 没有读取权限"
                    reason = english ? "System Settings › Privacy & Security › Full Disk Access › ModelPlan"
                        : "系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan"
                    wrapBasis = true
                case "keychain_unset", "keychain_denied", "keychain_unavailable", "keychain_not_found":
                    conclusion = english ? "? Keychain access needed" : "? 需要钥匙串访问权限"
                    reason = english ? "Review this tool’s Keychain access in Subscriptions." : "在订阅管理中查看该工具的钥匙串访问权限"
                    wrapBasis = true
                default:
                    let action = next.flatMap { $0.isEmpty ? nil : $0 } ?? row.nextStep
                    let message = supplied.flatMap { $0.isEmpty ? nil : $0 } ?? row.reason
                    conclusion = (action.isEmpty ? "" : "? ") + message + suffix
                    reason = action
                    wrapBasis = true
                }
            }
        } else if row.payAsYouGo {
            let payment = english ? "pay as you go" : "按量付费，没有额度"
            conclusion = row.paidToday.map { english ? "Today \($0)" : "今天 \($0)" } ?? payment
            let week = row.paidWeek.map { english ? "7 days \($0)" : "7天 \($0)" }
            reason = [week, conclusion == payment ? nil : payment].compactMap { $0 }.joined(separator: " · ")
        } else if overage {
            mainID = paidWindow?.id
            conclusion = TEWidgetOverage.detail(until: paidWindow?.resetsAt, now: at, chinese: !english)
            reason = ""
        } else if stale {
            // An old reading comes before "used up": the headline is the last value.
            if let remaining = reading.remainingPercent {
                let left = Int(remaining.rounded())
                conclusion = english ? "\(openingName(window)) was \(left)%" : "\(quotaName(window))上次剩 \(left)%"
            } else if let headline, headline.kept {
                conclusion = headline.text
            } else {
                conclusion = english ? "Last reading" : "上次读数"
            }
            reason = observed.flatMap { Self.teReadingAge(observedAt: $0, now: now, english: english) } ?? ""
        } else if usedUp {
            // The window that comes back last holds the limit. One without a reset time comes back within its own length,
            // so it holds the limit only when that can outlast every known reset; it leaves the time unknown either way.
            let exhausted = shown.windows.filter {
                $0.isGeneral && !mayRunOver.contains($0.id)
                    && DockInstrumentProjection.admittedRemaining($0, in: shown, now: at) == 0
            }
            func latestReturn(_ window: DockQuotaWindowInput) -> Date {
                window.resetsAt ?? window.durationSeconds.map { at.addingTimeInterval($0) } ?? .distantFuture
            }
            let stopping = exhausted.max { latestReturn($0) < latestReturn($1) } ?? window
            mainID = stopping?.id
            let quota = quotaName(stopping), opening = openingName(stopping)
            if exhausted.allSatisfy({ $0.resetsAt != nil }),
               let back = TEWidgetTime.duration(until: stopping?.resetsAt, now: at, chinese: !english) {
                conclusion = english ? "\(opening) used up, back in \(back)" : "\(quota)已用完，\(back)后恢复"
                reason = ""
            } else {
                conclusion = english ? "\(opening) used up" : "\(quota)已用完"
                reason = english ? "Reset time unknown" : "恢复时间未知"
            }
        } else if let runOut, let estimate = TEWidgetTime.earlyRunOut(until: runOut, now: at, chinese: !english) {
            let early = shown.windows.first { $0.isGeneral && $0.runOutAt == runOut && $0.resetsAt == reset } ?? window
            mainID = early?.id
            if let reset, let gap = Self.teEarlyGap(from: runOut, to: reset, english: english) {
                conclusion = english ? "! \(openingName(early)) out ~\(gap) early" : "! \(quotaName(early))预计早用完约 \(gap)"
            } else {
                conclusion = estimate
            }
            let back = TEWidgetTime.duration(until: reset, now: at, chinese: !english)
            reason = back.map { english ? "Back in \($0)" : "\($0)后恢复" } ?? ""
        } else if reading.remainingPercent != nil {
            // "Lasts" is said only when the engine says it of every general window; its silence is not that claim.
            let general = shown.windows.filter(\.isGeneral)
            let lasts = !general.isEmpty && general.allSatisfy {
                row.lastingWindowIDs.contains($0.id) && ($0.resetsAt ?? .distantPast) > at
                    && DockInstrumentProjection.admittedRemaining($0, in: shown, now: at) != nil
            }
            if lasts {
                conclusion = english ? "\(openingName(window)) lasts to its reset" : "\(quotaName(window))够用到下次重置"
            } else {
                conclusion = english ? "Quota available" : "现在有额度可用"
            }
            reason = TEWidgetCardWords.reset(reset, now: at, chinese: !english)
        } else if let headline {
            let subject = shown.windows.first { $0.id == headline.windowID }
            if headline.usedUp, tape != nil, let subject,
               DockInstrumentProjection.admittedRemaining(subject, in: shown, now: at) == 100 {
                // The preview has restored this model's quota and cleared its reset date.
                conclusion = english ? "\(subject.label) 100% left" : "\(subject.label)剩 100%"
                reason = ""
            } else if !headline.usedUp {
                conclusion = headline.text
                reason = TEWidgetCardWords.reset(subject?.resetsAt, now: at, chinese: !english)
            } else if let back = TEWidgetTime.duration(until: subject?.resetsAt, now: at, chinese: !english) {
                conclusion = english ? "\(headline.text), back in \(back)" : "\(headline.text)，\(back)后恢复"
                reason = ""
            } else {
                conclusion = headline.text
                reason = english ? "Reset time unknown" : "恢复时间未知"
            }
        } else {
            conclusion = english ? "No quota reading" : "还没有额度读数"
            reason = row.reason
        }
        var details = [String: String]()
        if !loading {
            for window in shown.windows {
                // The reported reset is a separate fact from the quota value. In the tape preview
                // use the simulated cycle, including the deliberate absence of a proven next reset.
                let deadline = tape == nil ? (row.resetTimes[window.id] ?? window.resetsAt) : window.resetsAt
                details[window.id] = row.expiryTimes[window.id].map { TEWidgetTime.expires(until: $0, now: at, chinese: !english) }
                    ?? TEWidgetTime.after(until: deadline, now: at, chinese: !english)
            }
        }
        var footer = row.cardAdditionalRows(at: now, english: english, usesTETime: true).filter {
            // The provider admits public reset events independently of the private quota read.
            ($0.kind == .notice && $0.id.hasPrefix("reset-event:")) || (!loading && !failed && $0.kind == .reserve)
        }
        // A kept reading of a failed read still has a hatched bar, so its card names the peak too.
        if !loading, row.cardReadingState != .error, let peak = row.peaks.first(where: {
            !$0.tentative && $0.from <= at && ($0.to.map { at < $0 } ?? true)
        }) {
            footer.append(.init(id: "te.peak", kind: .reserve, label: english ? "Peak" : "高峰",
                                value: TEWidgetCardWords.peakNow(until: peak.to, chinese: !english)))
        }
        if row.payAsYouGo {
            footer.removeAll { $0.kind == .reserve && $0.id != "te.peak" }
        }
        if loading || awaitingConsent || row.payAsYouGo || row.cardReadingState == .error {
            shown.windows = []
        }
        let failedRead = failed && !awaitingConsent && !(showWallet && wallet != nil)
        let action = cardActionLabel(row, failed: failedRead && (row.failureCause != nil || !row.reason.isEmpty),
                                     language: preferences.language)
        let leading = teCardLines(conclusion: conclusion, reason: reason, step: step,
                                  failureID: failedRead ? shown.id : nil, language: preferences.language)
        let running = liveReading && live.isWorking && tape == nil
        var content = try DockCardProjection.content(input: shown, selectedWindowID: mainID,
            revision: application?.snapshot.revision ?? 0, plan: row.payAsYouGo ? "API" : row.plan,
            sourceAndAge: stale || (failed && failureCode != "ok") ? "" : loading ? WidgetCardText.reading.value(preferences.language)
                : row.cardUpdatedText(at: now, language: preferences.language, selectedWindowID: mainID),
            stateLabel: running ? (english ? "running" : "运行中") : "",
            windowDetails: details,
            leadingRows: leading,
            additionalRows: footer, links: currentCardSourceLinks(shown.id, now),
            enterLabel: EngineRowsText.cockpitAction.value(preferences.language),
            dismissLabel: EngineRowsText.contextClose.value(preferences.language),
            actionLabel: action,
            redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, teOverageCopy: !stale && !loading && !failed,
            teTimeMarkers: true, usedUpText: english ? "used" : "用完", neverUsedUp: mayRunOver, at: at)
        content.teDimmed = stale || failed
        content.teLastOK = lastOKText
        content.teDimmedHeadline = stale && showWallet && wallet != nil && !awaitingConsent && !loading
        content.teWrapBasis = wrapBasis
        // A kept model headline names the least remaining model. Keep its named row alongside
        // the other models: the large bar would hide that row and its label.
        let keptModels = stale && headline != nil
        if !keptModels, let mainID, let main = content.rows.first(where: { $0.id == "quota:" + mainID }),
           let fraction = main.remainingFraction {
            content.teMainRowID = main.id
            if !overage && (!usedUp || stale) {
                content.teLegend = TEWidgetCardWords.legend(remainingPercent: fraction * 100,
                                                           timeLeft: main.timeLeftFraction, chinese: !english)
            }
        }
        return content
    }

    /// The window as the hover card's sentences name it.
    private static func teQuotaName(_ window: DockQuotaWindowInput, english: Bool) -> String {
        switch window.period {
        case .week: return english ? "weekly" : "周额度"
        case .fiveHour: return english ? "5-hour" : "5时额"
        case .month: return english ? "monthly" : "月额度"
        case .day: return english ? "daily" : "日额度"
        case .other: return window.label
        }
    }

    /// How far before its reset a window runs out, in the largest whole unit. Nil when it does not run out early.
    static func teEarlyGap(from runOut: Date, to reset: Date, english: Bool) -> String? {
        let seconds = reset.timeIntervalSince(runOut)
        guard seconds.isFinite, seconds > 0, seconds < Double(Int.max / 60) else { return nil }
        let minutes = max(1, Int((seconds / 60).rounded()))
        let hours = Int((seconds / 3600).rounded())
        if minutes < 60 { return english ? "\(minutes) min" : "\(minutes) 分钟" }
        if hours < 24 { return english ? "\(hours) h" : "\(hours) 小时" }
        let days = Int((seconds / 86_400).rounded())
        return english ? "\(days) day\(days == 1 ? "" : "s")" : "\(days) 天"
    }

    /// "read 25 min ago" under an hour, "last 04:02" after that.
    static func teReadingAge(observedAt: Date, now: Date, english: Bool) -> String? {
        let seconds = now.timeIntervalSince(observedAt)
        guard seconds.isFinite, seconds >= 0 else { return nil }
        if seconds < 3600 {
            let minutes = max(1, Int(seconds / 60))
            return english ? "read \(minutes) min ago" : "\(minutes) 分钟前读到"
        }
        let read = TEWidgetTime.lastRead(observedAt, now: now, chinese: !english)
        return english ? "last \(read)" : "上次 \(read)"
    }
}
