// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanWire
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// #3313: the hover card's half of the one test over every cause. The engine's half (the row, the Glance and the widget) is
/// cli/internal/surfaces/cause_words_test.go and the Deck's half is cause-words.test.mjs; all three read one list.
@MainActor final class CauseWordsTests: XCTestCase {
    private let now = ISO8601DateFormatter().date(from: "2026-11-16T01:00:00Z")!

    /// A kept reading of every tool of `entry`, two hours old, after a read that failed for this cause.
    /// The retry pictures draw the same rows.
    static func rows(_ entry: CauseWords.Entry, state: String = "stale",
                     reason: [String: Any] = ["code": "stale_reading", "text": ["en": "generic words", "zh": "generic words"]],
                     nextStep: [String: Any]? = nil, names: [String] = []) throws -> (snapshot: WireRowsSnapshot, refs: [String]) {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var refs: [String] = []
        projection["rows"] = try entry.tools.enumerated().map { index, tool -> [String: Any] in
            var row = template, account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
            let ref = String(format: "%016x", index + 1)
            refs.append(ref)
            account["subscriptionRef"] = ref; account["accountLocator"] = ref; account["valueState"] = "retained"
            account["observedAt"] = "2026-11-15T23:00:00Z"; account["freshUntil"] = "2026-11-15T23:30:00Z"
            account["lastFailure"] = ["code": entry.code, "at": "2026-11-16T00:00:00Z", "class": entry.class,
                                      "text": ["en": entry.text.en, "zh": entry.text.zh],
                                      "nextStep": ["en": entry.nextStep.en, "zh": entry.nextStep.zh]]
            for key in ["resetCards", "quotaDisplay"] { account.removeValue(forKey: key) }
            // Every kept cause uses the same 34% week as membersForCause, including stale rows.
            account["credits"] = NSNull()
            account["windows"] = [[
                "id": "weekly:604800:main:main", "role": "weekly", "durationSeconds": 604800,
                "label": ["en": "Weekly", "zh": "每周"], "limitKey": "weekly", "poolKey": "main",
                "resetMode": "fixed", "remainingPercent": 34, "current": false,
                "observedAt": "2026-11-15T23:00:00Z", "resetsAt": "2026-11-17T01:00:00Z",
                "validUntil": "2026-11-17T01:00:00Z"
            ] as [String: Any]]
            row["id"] = tool; row["vendorKey"] = tool; row["order"] = index + 1; row["state"] = state
            row["name"] = names.indices.contains(index) ? ["en": names[index], "zh": names[index]] : ["en": "Tool \(index)", "zh": "工具 \(index)"]
            row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["reason"] = reason
            for key in ["expiresAt", "stateAfterExpiry", "quotaDisplay", "nextStep"] { row.removeValue(forKey: key) }
            if let nextStep { row["nextStep"] = nextStep }
            row["accounts"] = [account]
            return row
        }
        projection["resetEvents"] = [[String: Any]](); projection["forecasts"] = [[String: Any]]()
        root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(rows.projection.invalidRowCount, 0, entry.code)
        return (rows, refs)
    }

    private func content(_ rows: WireRowsSnapshot, language: SettingsLanguage) async throws -> DockContent {
        let provider = try await providerFor(rows, language: language)
        return provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: now))
    }

    private func providerFor(_ rows: WireRowsSnapshot, language: SettingsLanguage) async throws -> EngineDockContentProvider {
        let store = EngineStore(), source = EngineDockMenuProvider(store: store), provider = EngineDockContentProvider(source: source)
        provider.language = language == .english ? "en" : "zh-CN"
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 7, data: rows), delivery: context), invalidRowCount: 0))
        let cards = try rows.projection.rows.map { row -> WireSurfaceRow in
            let account = try XCTUnwrap(row.accounts.first)
            let id = try XCTUnwrap(account.subscriptionRef)
            let last = try XCTUnwrap(account.lastFailure)
            let key: String
            if row.state == .needsKeychain {
                key = last.code.rawValue == "timeout" ? "keychainAfterTimeout" : "claudeKeychain"
            } else {
                let words = try XCTUnwrap(last.text)
                let step = try XCTUnwrap(last.nextStep)
                key = causeCardKey(last.code.rawValue, words.en, step.en)
            }
            return try teCardRow(teHoverCard(key), id: id, tool: row.id)
        }
        provider.surfaceRows = { cards }
        return provider
    }

    func testTheHoverCardTheMenuAndSettingsSayWhatTheEngineSaysForEveryCause() async throws {
        XCTAssertGreaterThan(CauseWords.entries.count, 40)
        for entry in CauseWords.entries {
            for language in [SettingsLanguage.english, .chinese] {
                let (rows, refs) = try Self.rows(entry)
                let provider = try await providerFor(rows, language: language)
                let pair = provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: now))
                let content = pair.content
                let words = entry.text.text.value(language), menu = (content.menuStatusLines ?? []).joined(separator: "\n")
                XCTAssertEqual(content.snapshot.presentationRows.count, refs.count, entry.code)
                for (tool, ref) in zip(entry.tools, refs) {
                    let card = try XCTUnwrap(content.snapshot.presentationRows[ref], "\(tool) \(entry.code)")
                    XCTAssertEqual(card.reason, language == .english ? "Last good reading 2h ago · cause: \(words)" : "上次成功读取：2 小时前 · 原因：\(words)",
                                   "\(tool) \(entry.code)")
                    XCTAssertEqual(card.nextStep, entry.cause.stepBesideReason?.value(language), "\(tool) \(entry.code)")
                    XCTAssertTrue(entry.nextStep.text.value(language).hasSuffix(card.nextStep), "\(tool) \(entry.code)")
                    let action = entry.class == "not_applicable" ? "" : WidgetCardText.readAgain.value(language)
                    XCTAssertEqual(card.actionLabel, action, "\(tool) \(entry.code)")
                    let row = try XCTUnwrap(content.snapshot.subscriptions.first { $0.id == ref }, "\(tool) \(entry.code)")
                    XCTAssertEqual(row.cause, entry.cause, "\(tool) \(entry.code): the class travels with the row")
                }
                XCTAssertTrue(menu.contains(words), "\(entry.code): \(menu)")
                let retained = pair.retainedWindows.map {
                    HostRetainedWindowFact(memberID: $0.memberID, windowID: $0.windowID,
                        remainingPercent: $0.remainingPercent, resetsAt: $0.resetsAt, observedAt: $0.observedAt, until: $0.until)
                }
                XCTAssertEqual(Set(retained.map(\.memberID)), Set(refs), entry.code)
                let checked = try HostVerifiedWindowAdapter.apply(content, proofs: [], retained: retained, now: now,
                    sourceToken: 1, language: provider.language, sourceIsCurrent: { $0 == 1 })
                for ref in refs {
                    XCTAssertEqual(checked.snapshot.presentationRows[ref]?.surfaceCard?.windows.first?.remainingFraction, 0.34, entry.code)
                }
                let step = try XCTUnwrap(entry.cause.stepBesideReason?.value(language))
                for projection in [content, checked] {
                    let lines = try XCTUnwrap(projection.menuStatusLines)
                    XCTAssertEqual(lines.count, refs.count, entry.code)
                    for line in lines {
                        XCTAssertTrue(line.hasSuffix(words + " · " + step), "\(entry.code): \(line)")
                    }
                }
                XCTAssertFalse(menu.contains("generic words"), entry.code)
            }
        }
    }

    func testRetainedFailureStateSurvivesEnglishCopyChanges() throws {
        let wall = now
        let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, usesTEWidget: true)
        defer { host.close() }
        let reply = SettingsText("Retry reply", "重试答复")
        host.retryAnswer = { _ in RetryNotice(text: reply, short: reply) }
        for scene in ["login_kept", "network_kept"] {
            let surface = try teWidgetScene(scene)
            let tile = try XCTUnwrap(surface.rows.first)
            let original = try XCTUnwrap(tile.card)
            let revised = "A different explanation"
            let changed = try editedTEWidget(surface) { rows in
                var card = try XCTUnwrap(rows[0]["card"] as? [String: Any])
                for field in ["cause", "conclusion", "basis", "keptReason", "menuLine"] {
                    var words = try XCTUnwrap(card[field] as? [String: String])
                    words["en"] = try XCTUnwrap(words["en"]).replacingOccurrences(of: original.cause.en, with: revised)
                    card[field] = words
                }
                rows[0]["card"] = card
            }
            let answer = try XCTUnwrap(changed.rows.first?.card)
            XCTAssertEqual(answer.cause.en, revised)
            XCTAssertEqual(answer.cause.zh, original.cause.zh)
            XCTAssertEqual(answer.readingState, DockCardReadingState.errorLastGood.rawValue)
            let input = DockInstrumentInput(id: tile.memberId, name: tile.name.en, windows: [])
            let row = DockContentRow(input: input, reason: "", nextStep: "")
            for language in SettingsLanguage.allCases {
                let before = try host.teCardContent(original, row: row, now: wall, language: language, revision: 1, links: [])
                let after = try host.teCardContent(answer, row: row, now: wall, language: language, revision: 1, links: [])
                XCTAssertEqual(after.rows.map(\.id), before.rows.map(\.id))
                XCTAssertTrue(after.teDimmed)
                XCTAssertEqual(after.teMainRowID, before.teMainRowID)
                XCTAssertEqual(after.teWrapBasis, before.teWrapBasis)
                XCTAssertEqual(after.teLastOK, language == .english ? original.lastOk.en : original.lastOk.zh)
                XCTAssertEqual(after.actionLabel, before.actionLabel)
                XCTAssertEqual(after.rows.first { $0.id == "te.retryAnswer" }?.value, reply.value(language))
                let step = language == .english ? original.guidance.en : original.guidance.zh
                XCTAssertTrue(after.rows.contains { $0.value == step })
                XCTAssertTrue(after.rows.contains { $0.kind == .quota && $0.value == "34%" })
                if language == .english {
                    XCTAssertTrue(after.rows.contains { $0.value.contains(revised) })
                } else {
                    XCTAssertEqual(after.rows.map(\.value), before.rows.map(\.value))
                }
            }
        }
    }

    func testHoverRetryFollowsTheReadingStateInBothLanguages() throws {
        let wall = now
        let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, usesTEWidget: true)
        defer { host.close() }
        let retry = SettingsText("Retry reply", "重试答复")
        for (scene, state) in [("login_kept", DockCardReadingState.errorLastGood), ("old_week", .stale)] {
            let surface = try teWidgetScene(scene)
            let tile = try XCTUnwrap(surface.rows.first)
            let original = try XCTUnwrap(tile.card)
            XCTAssertEqual(original.readingState, state.rawValue)
            // Keep the finished lines intact while making the cause field
            // misleading in each locale. Only the state may control the reply.
            let changed = try editedTEWidget(surface) { rows in
                var card = try XCTUnwrap(rows[0]["card"] as? [String: Any])
                card["cause"] = state == .errorLastGood ? ["en": "", "zh": ""] : ["en": "Old", "zh": "旧"]
                rows[0]["card"] = card
            }
            let answer = try XCTUnwrap(changed.rows.first?.card)
            let input = DockInstrumentInput(id: tile.memberId, name: tile.name.en, windows: [])
            let row = DockContentRow(input: input, reason: "", nextStep: "")
            host.retryAnswer = { $0 == tile.memberId ? RetryNotice(text: retry, short: retry) : nil }
            for language in SettingsLanguage.allCases {
                let card = try host.teCardContent(answer, row: row, now: wall, language: language, revision: 1, links: [])
                let reply = card.rows.first { $0.id == "te.retryAnswer" }?.value
                if state == .errorLastGood {
                    let english = language == .english
                    let title = english ? "? Sign-in expired · last ok 09:20" : "? 登录过期 · 上次成功 09:20"
                    XCTAssertEqual(card.rows.first { $0.id == "te.conclusion" }?.value, title)
                    XCTAssertEqual(card.rows.first { $0.id == "te.basis" }?.value,
                                   english ? "Sign in to Gemini again" : "重新登录 Gemini 后再读")
                    XCTAssertEqual(card.actionLabel, english ? "Read again" : "重新读取")
                    XCTAssertEqual(reply, retry.value(language))
                    XCTAssertTrue(card.teDimmed)
                    XCTAssertTrue(card.rows.contains { $0.kind == .quota && $0.value == "34%" })
                } else {
                    XCTAssertNil(reply)
                    XCTAssertTrue(card.actionLabel.isEmpty)
                }
            }
        }
    }

    func testKeptActionAndKeychainCardsShowTheCauseClockAndStep() async throws {
        for (tool, code, state, action) in [
            ("gemini", "unsupported_client", "needs_action", "none"),
            ("claude", "keychain_denied", "needs_keychain", "open_settings_keychain")
        ] {
            let entry = try XCTUnwrap(CauseWords.of(tool).first { $0.code == code })
            let (rows, refs) = try Self.rows(entry, state: state,
                reason: ["code": code, "class": entry.class, "text": ["en": entry.text.en, "zh": entry.text.zh]],
                nextStep: ["action": action, "text": ["en": entry.nextStep.en, "zh": entry.nextStep.zh]])
            let ref = refs[try XCTUnwrap(entry.tools.firstIndex(of: tool))]
            for language in [SettingsLanguage.english, .chinese] {
                let provider = try await providerFor(rows, language: language)
                let wall = now
                let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false,
                                                 contentProvider: provider, usesTEWidget: true)
                defer { host.close() }
                let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: root) }
                let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
                _ = try await store.update { $0.language = language }
                let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
                await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
                let card = try XCTUnwrap(host.cardContent(for: ref, at: wall))
                let observed = try XCTUnwrap(EngineResetTimestampContract.date(rows.projection.rows.first?.accounts.first?.observedAt))
                let clock = TEWidgetTime.lastRead(observed, now: wall, chinese: language == .chinese)
                let title = "? " + entry.text.text.value(language) + (language == .english ? " · last ok " : " · 上次成功 ") + clock
                XCTAssertEqual(card.rows.first { $0.id == "te.conclusion" }?.value, title, state)
                XCTAssertEqual(card.rows.first { $0.id == "te.basis" }?.value, entry.cause.stepBesideReason?.value(language), state)
                XCTAssertTrue(card.rows.contains { $0.kind == .quota && $0.value == "34%" }, state)
                XCTAssertEqual(card.actionLabel, action == "none" ? "" : language == .english ? "Allow reading" : "允许读取")
                let view = DockCardView(frame: .zero)
                var style = DockCardStyle()
                style.width = 240
                style.teFont = StaticDockPreviewHost.teWidgetFont
                try view.apply(card, style: style)
                let fields = view.subviews.compactMap { $0 as? NSTextField }
                let heading = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.te.conclusion" })
                let step = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.te.basis" })
                XCTAssertEqual(heading.frame.minY + heading.firstBaselineOffsetFromTop, 48)
                XCTAssertTrue(heading.stringValue.hasPrefix(entry.text.text.value(language)))
                XCTAssertEqual(view.teLinesForChecks("te.conclusion").map { $0.text }.joined(), heading.stringValue)
                XCTAssertEqual(step.stringValue, entry.cause.stepBesideReason?.value(language))
                XCTAssertGreaterThanOrEqual(step.frame.minY, heading.frame.maxY)
                XCTAssertEqual(fields.filter { $0.stringValue.contains(clock) }.count, 1)
                XCTAssertTrue(fields.contains { $0.stringValue.hasSuffix(clock) })
                XCTAssertTrue(view.bounds.contains(step.frame))
                if tool == "gemini" && language == .english {
                    let reason = view.teLinesForChecks("te.conclusion")
                    XCTAssertEqual(reason.count, 3, reason.map { $0.text }.joined(separator: "\n"))
                    XCTAssertGreaterThanOrEqual(heading.frame.height, 54)
                    XCTAssertEqual(heading.stringValue, entry.text.en)
                    XCTAssertLessThanOrEqual(try XCTUnwrap(reason.first).width, 197)
                    for line in reason.dropFirst() {
                        XCTAssertLessThanOrEqual(line.width, 212, line.text)
                    }
                    let clockLine = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.lastOK" })
                    XCTAssertEqual(view.teLinesForChecks("lastOK").count, 1)
                    XCTAssertEqual(clockLine.stringValue, card.teLastOK)
                    XCTAssertEqual(clockLine.textColor, style.muted)
                    XCTAssertGreaterThanOrEqual(clockLine.frame.minY, heading.frame.maxY)
                    XCTAssertGreaterThanOrEqual(step.frame.minY, clockLine.frame.maxY)
                }
            }
        }
    }

    func testExpiredSignInKeepsYesterdayTogetherBeforeTheStep() throws {
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        let clock = "last ok yesterday"
        let title = DockCardRow(id: "te.conclusion", kind: .event, label: "", value: "? Sign-in expired · " + clock)
        let step = DockCardRow(id: "te.basis", kind: .footnote, label: "", value: "Sign in to Gemini again")
        var card = DockCardContent(subscriptionID: "cause", name: "Tool", rows: [title, step])
        card.teLastOK = clock
        card.teWrapBasis = true
        let view = DockCardView(frame: .zero)
        try view.apply(card, style: style)
        let heading = view.teLinesForChecks("te.conclusion")
        let time = view.teLinesForChecks("lastOK")
        let lines = heading + time
        XCTAssertEqual(lines.map(\.text).joined(separator: " ").replacingOccurrences(of: " · ", with: " "),
                       "Sign-in expired last ok yesterday")
        XCTAssertTrue(lines.contains { $0.text.hasSuffix(clock) })
        for (index, line) in lines.enumerated() {
            XCTAssertLessThanOrEqual(line.width, index == 0 ? 197 : 212)
        }
        let fields = view.subviews.compactMap { $0 as? NSTextField }
        let clockField = try XCTUnwrap(fields.first { $0.stringValue.hasSuffix(clock) })
        let fix = try XCTUnwrap(fields.first { $0.stringValue == step.value })
        XCTAssertLessThanOrEqual(clockField.frame.maxY, fix.frame.minY)
    }

    func testEveryCauseFitsThreeUnscaledHeadlineLinesInBothLanguages() throws {
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        let view = DockCardView(frame: .zero)
        for entry in CauseWords.entries {
            for language in [SettingsLanguage.english, .chinese] {
                let cause = entry.text.text.value(language)
                let clock = language == .english ? "last ok 09:20" : "上次成功 09:20"
                let title = DockCardRow(id: "te.conclusion", kind: .event, label: "", value: "? " + cause + " · " + clock)
                var card = DockCardContent(subscriptionID: "cause", name: "Tool", rows: [title])
                card.teLastOK = clock
                card.teWrapBasis = true
                try view.apply(card, style: style)
                let lines = view.teLinesForChecks("te.conclusion")
                let message = "\(entry.code) \(language)\n" + lines.map { "\($0.width) \($0.text)" }.joined(separator: "\n")
                XCTAssertLessThanOrEqual(lines.count, 3, message)
                let text = lines.map { $0.text }.joined()
                XCTAssertTrue(text == cause || text == cause + " · " + clock, message)
                for (index, line) in lines.enumerated() {
                    XCTAssertLessThanOrEqual(line.width, index == 0 ? 197 : 212, message)
                    XCTAssertFalse(line.text.hasSuffix("…"), message)
                }
                let clockRows = text == cause ? 1 : 0
                XCTAssertEqual(view.bounds.height, 60 + CGFloat(lines.count - 1 + clockRows) * 18, message)
            }
        }
    }

    func testEverySharedStepFitsTheGlassCardAt212PointsInBothLanguages() throws {
        let host = StaticDockPreviewHost(currentDate: { Date() }, createsNativePanels: false, usesTEWidget: true)
        defer { host.close() }
        let view = DockCardView(frame: .zero)
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        for entry in CauseWords.entries + CauseWords.keyRouteEntries {
            for language in [SettingsLanguage.english, .chinese] {
                let cause = entry.cause
                let message = "\(entry.tools) \(entry.code) \(language)"
                let step = try XCTUnwrap(cause.stepBesideReason?.value(language), message)
                let input = DockInstrumentInput(id: "step", name: "Tool", windows: [])
                let row = DockContentRow(input: input, reason: cause.reason.value(language), nextStep: step,
                                         cardReadingState: .errorLastGood)
                let answer = try teHoverCard(causeCardKey(entry.code, entry.text.en, entry.nextStep.en))
                let card = try host.teCardContent(answer, row: row, now: now, language: language, revision: 1, links: [])
                try view.apply(card, style: style)
                let reason = language == .english ? answer.basis.en : answer.basis.zh
                let id = reason.isEmpty ? "te.basis" : "te.step"
                let fields = view.subviews.compactMap { $0 as? NSTextField }
                let field = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id }, message)
                XCTAssertEqual(field.stringValue, step, message)
                XCTAssertEqual(field.bounds.width - 4, 212, message)
                XCTAssertTrue(field.cell?.wraps == true, message)
                XCTAssertTrue(view.bounds.contains(field.frame), message)
                let lines = view.teLinesForChecks(id)
                XCTAssertEqual(lines.map { $0.text }.joined(), step, message)
                for line in lines {
                    XCTAssertLessThanOrEqual(line.width, 212, message + " " + line.text)
                    XCTAssertFalse(line.text.hasSuffix("…"), message)
                }
                // #4290: what to do about a refused key stands on one card line, so the region it names is not wrapped away.
                if ["Key rejected", "GLM key rejected", "Key no longer works"].contains(entry.text.en) {
                    XCTAssertEqual(lines.count, 1, message + "\n" + lines.map { "\($0.width) \($0.text)" }.joined(separator: "\n"))
                }
                if entry.tools.contains("gemini") && entry.code == "login_expired" && language == .english {
                    XCTAssertEqual(step, "Sign in to Gemini again")
                }
                if language == .english && entry.code == "file_unreadable" {
                    XCTAssertEqual(lines.count, 2, message)
                }
            }
        }
    }

    func testCooldownAnswerFollowsTheStepAndPromisesOnlyOneRetry() throws {
        let host = StaticDockPreviewHost(currentDate: { Date() }, createsNativePanels: false, usesTEWidget: true)
        defer { host.close() }
        let entry = try XCTUnwrap(CauseWords.entries.first { $0.code == "network" })
        let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-11-16T01:04:07Z"), disabledReason: .cooldown)
        let answer = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro"))
        host.retryAnswer = { _ in answer }
        let card = try XCTUnwrap(teWidgetScene("network_kept").rows.first?.card)
        let cooldown = try XCTUnwrap(card.cooldownGuidance)
        for language in [SettingsLanguage.english, .chinese] {
            let rows = host.teCardLines(conclusion: "Weekly was 34%", reason: entry.text.text.value(language),
                                        step: entry.nextStep.text.value(language), cooldownStep: language == .english ? cooldown.en : cooldown.zh,
                                        failureID: "kiro", language: language)
            XCTAssertEqual(rows.map(\.id), ["te.conclusion", "te.basis", "te.step", "te.retryAnswer"])
            XCTAssertEqual(rows[2].value, language == .english ? "Check the connection" : "请检查网络")
            XCTAssertEqual(rows[3].value, answer.text.value(language))
            var style = DockCardStyle()
            style.width = 240
            style.teFont = StaticDockPreviewHost.teWidgetFont
            let view = DockCardView(frame: .zero)
            try view.apply(.init(subscriptionID: "kiro", name: "Kiro", rows: rows), style: style)
            let fields = view.subviews.compactMap { $0 as? NSTextField }
            let step = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.te.step" })
            let reply = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.te.retryAnswer" })
            XCTAssertEqual(reply.textColor, style.muted)
            XCTAssertGreaterThanOrEqual(reply.frame.minY, step.frame.maxY)
            XCTAssertEqual(view.teLinesForChecks("te.retryAnswer").map { $0.text }.joined(), answer.text.value(language))
            XCTAssertTrue(view.bounds.contains(reply.frame))
        }
    }

    /// The Keychain is what the user must allow now; the timeout of an older read is still beside the kept numbers.
    func testARowThatNeedsTheKeychainSaysSoAfterAnOlderFailure() async throws {
        let timeout = try XCTUnwrap(CauseWords.entries.first { $0.code == "timeout" && $0.tools.contains("claude") })
        let (rows, refs) = try Self.rows(timeout, state: "needs_keychain",
            reason: ["code": "keychain_unset", "text": ["en": "Keychain access needed", "zh": "需要钥匙串访问权限"]],
            nextStep: ["action": "open_settings_keychain", "text": ["en": "Review this tool’s Keychain access in Subscriptions.", "zh": "在订阅管理中查看该工具的钥匙串访问权限"]])
        for (language, words) in [(SettingsLanguage.english, "Keychain access needed"), (.chinese, "需要钥匙串访问权限")] {
            let content = try await content(rows, language: language)
            let menu = (content.menuStatusLines ?? []).joined(separator: "\n"), old = timeout.text.text.value(language)
            XCTAssertTrue(menu.contains(words), menu)
            XCTAssertFalse(menu.contains(old), menu)
            let step = language == .english ? "Review this tool’s Keychain access in Subscriptions." : "在订阅管理中查看该工具的钥匙串访问权限"
            XCTAssertTrue(menu.contains(words + " · " + step), menu)
            for (tool, ref) in zip(timeout.tools, refs) {
                let card = try XCTUnwrap(content.snapshot.presentationRows[ref], tool)
                XCTAssertTrue(card.reason.contains(words), "\(tool): \(card.reason)")
                XCTAssertEqual(card.nextStep, step, tool)
                XCTAssertFalse(card.reason.contains(old), "\(tool): \(card.reason)")
                let row = try XCTUnwrap(content.snapshot.subscriptions.first { $0.id == ref }, tool)
                XCTAssertEqual(row.cause?.code, "keychain_unset", tool)
            }
        }
    }
}
