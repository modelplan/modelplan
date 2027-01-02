// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanSettings

/// b8-owner-56 (D549): the Subscriptions row names quota, usage history and sessions apart; only a tool with a problem gets a second line.
final class SubscriptionCapabilitiesTests: XCTestCase {
    private let toolLabel = SettingsText("Tool", "工具")
    private func status(_ tool: String, scopes: [String], consent: RowsConsent? = .allowed, code: String? = nil, stale: Bool = false,
                        waiting: Bool = false, age: Int? = nil, extra: [ReaderCapability: CapabilityFacts] = [:]) -> CapabilityStatus {
        let fix = code.flatMap { ReaderRowFix.entry(code: $0, tool: tool, toolName: "Tool") }
        return SubscriptionCapabilities.status(tool: tool, toolName: toolLabel, scopes: scopes, consent: consent, quotaCode: code, quotaStale: stale,
                                               quotaWaiting: waiting, quotaAgeSeconds: age, existingFix: fix, extra: extra,
                                               cause: code.map { .words($0, tool: tool) })
    }
    private func words(_ s: CapabilityStatus) -> [String] { s.cells.map { $0.word.chinese } }

    func testAllPartsFineSaysNothingExtra() {
        let s = status("codex", scopes: ["codex.runtime_usage", "codex.local_history", "codex.sessions"], age: 180, extra: [.session: .init(state: .fresh)])
        XCTAssertEqual(words(s), ["3 分钟前", "已同步", "已同步"])
        XCTAssertEqual(s.cells.map(\.mark), [.filled, .filled, .filled])
        XCTAssertNil(s.line, "silence means fine (D522)")
        XCTAssertNil(s.fix)
        XCTAssertFalse(s.hasProblem)
    }

    func testTransientQuotaFailureOffersRetryQuotaOnly() throws {
        let s = status("claude", scopes: ["claude.local_history", "claude.sessions"], code: "http_5xx")
        XCTAssertEqual(words(s), ["暂时读不到", "已同步", "—"], "sessions have no reading of their own here")
        XCTAssertEqual(s.cells.map(\.mark), [.hollow, .filled, .none])
        XCTAssertEqual(s.line?.chinese.hasPrefix("额度暂时读不到 · "), true)
        XCTAssertEqual(s.line?.chinese, "额度暂时读不到 · 服务商暂时不可用")
        XCTAssertEqual(s.fix?.action, SubscriptionCapabilities.retryQuota)
        XCTAssertEqual(s.fix?.target, .retry)
        XCTAssertEqual(s.line?.english.hasPrefix("Quota: temporarily unavailable"), true)
    }

    func testPermissionNeededOffersAllowReading() throws {
        let s = status("zai", scopes: ["zai.local_history"], consent: .unset, code: "consent_required")
        XCTAssertEqual(s.cells[0].word.chinese, "需要授权")
        XCTAssertEqual(s.line?.chinese, "额度需要授权")
        XCTAssertEqual(s.fix?.action, SubscriptionCapabilities.allowReading)
        XCTAssertEqual(s.fix?.target, .allowKeychain, "a GLM row grants the saved-login scope on click (b8-owner-36), not a trip to Settings")
        let keychain = status("claude", scopes: [], code: "keychain_unset")
        XCTAssertEqual(keychain.fix?.action, SubscriptionCapabilities.allowKeychain)
        XCTAssertEqual(keychain.fix?.target, .allowKeychain)
    }

    /// P2-54: the pasted key's own Keychain item is unreadable: the row asks for a new paste, never for ZCode's saved login.
    @MainActor func testAnUnreadablePastedKeyAsksForANewPaste() throws {
        for tool in ["zai", "opencodego"] {
            let cause = ReaderCause.words("keychain_not_found", tool: tool)
            XCTAssertEqual(cause.reason, .init("Keychain access needed", "需要钥匙串访问权限"))
            XCTAssertEqual(cause.nextStep, .init("Paste the key again in Settings", "在设置中重新粘贴密钥"))
            XCTAssertEqual(ReaderRowFix.entry(code: "keychain_not_found", tool: tool, keyEntryAvailable: true)?.target, .addKey)
            XCTAssertEqual(status(tool, scopes: [], code: "keychain_not_found").fix?.target, .openSettings, "no key entry in this host")
        }
        XCTAssertEqual(status("claude", scopes: [], code: "keychain_not_found").fix?.target, .allowKeychain)
        XCTAssertFalse(ScopeConsentController.savedLoginWaitingCodes.contains("keychain_not_found"))
    }

    func testChangedFormatChecksForUpdatesAndNotProvidedPartsSayWhy() throws {
        let s = status("kiro", scopes: ["kiro.runtime_usage"], code: "schema_changed")
        XCTAssertEqual(words(s), ["读不到", "不提供", "不提供"])
        XCTAssertEqual(s.cells.map(\.mark), [.hollow, .none, .none])
        XCTAssertEqual(s.line?.chinese, "额度读不到 · 返回格式变了，需更新 ModelPlan")
        XCTAssertEqual(s.line?.english, "Quota: can't read · Answer format changed; needs a ModelPlan update")
        XCTAssertEqual(status("kiro", scopes: [], code: "schema_changed", stale: true).fix?.target, .checkUpdate)
        XCTAssertEqual(ReaderCause.words("parse_error", tool: "kiro").reason,
                       .init("The reader could not parse the response", "返回的数据读不懂"))
        XCTAssertEqual(s.fix?.action, SubscriptionCapabilities.checkUpdate)
        XCTAssertEqual(s.fix?.target, .checkUpdate, "a retry cannot fix a changed format")
        XCTAssertEqual(s.diagnosis, "kiro · schema_changed")
        XCTAssertTrue(SubscriptionCapabilities.diagnosticsText(tool: "kiro", status: s).contains("diagnosis: kiro · schema_changed"))
        // Codex keeps its own rule: the CLI is outdated.
        let codex = status("codex", scopes: [], code: "schema_changed")
        XCTAssertNotEqual(codex.fix?.target, .checkUpdate)
    }

    func testParseFailureUsesTheSameUpdateStepInSourceAndSubscriptions() throws {
        let cause = ReaderCause.words("parse_error", tool: "kiro")
        let sub = SettingsSubscription(id: "kiro", name: toolLabel, source: .unavailable, cause: cause, tool: "kiro")
        var context = SettingsPageContext()
        context.subscriptions = [sub]
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: [sub.id], hiddenIDs: [], tools: [], facts: [:],
                                               isReading: { _ in true }, name: { _ in sub.name })
        let row = try XCTUnwrap(model.added.first)
        let fix = try XCTUnwrap(row.withCapabilityFix.fix)
        XCTAssertEqual(fix.target, .checkUpdate)
        XCTAssertEqual(fix.action, cause.nextStep)
        for language in [SettingsLanguage.english, .chinese] {
            var preferences = SettingsPreferences()
            preferences.language = language
            let source = try XCTUnwrap(SettingsCatalogue.rows(preferences: preferences, context: context).first { $0.key == .source })
            guard case .subscriptions(let values) = source.value else { return XCTFail("Missing source column") }
            let expected = cause.reason.value(language) + " · " + fix.action.value(language)
            XCTAssertEqual(values.first?.value, "unavailable" + SubscriptionSourceState.causeSeparator + expected)
            XCTAssertEqual(row.status.value(language), cause.reason.value(language))
        }
    }

    func testOldAntigravityReadingHasNoFakeButton() {
        let s = status("antigravity", scopes: [], code: "runtime_missing", stale: true)
        XCTAssertEqual(s.cells[0].mark, .half)
        XCTAssertEqual(s.cells[0].word.chinese, "读数过期")
        XCTAssertEqual(s.cells[0].tableWord, SettingsText("Old reading", "读数过期"))
        XCTAssertEqual(s.cells[0].word.english, "Reading is old")
        XCTAssertEqual(s.line?.english.hasPrefix("Quota: reading is old"), true)
        XCTAssertNil(s.fix, "nothing to press: it reads once the app is open")
        XCTAssertEqual(s.line?.chinese.hasSuffix("打开后会自动读取"), true)
        let closed = status("antigravity", scopes: [], code: "runtime_missing")
        XCTAssertNil(closed.fix)
        XCTAssertEqual(closed.line, SettingsText("Open Antigravity to read the quota", "打开 Antigravity 后读取额度"))
        XCTAssertFalse(closed.hasProblem, "D943: a tool that is not open is no error")
        XCTAssertFalse(closed.cells.contains(where: \.isProblem))
        XCTAssertTrue(status("codex", scopes: [], code: "runtime_missing").hasProblem)
    }

    func testReaderFactsForHistoryAndSessionsOverrideTheToolLevelState() {
        let s = status("claude", scopes: ["claude.local_history", "claude.sessions"],
                       extra: [.history: .init(state: .stale, code: nil, ageSeconds: 7200), .session: .init(state: .failed, code: "timeout")])
        XCTAssertEqual(s.cells[1].word.chinese, "读数过期")
        XCTAssertEqual(s.cells[2].word.chinese, "暂时读不到")
        XCTAssertEqual(s.line?.chinese.hasPrefix("用量记录读数过期"), true, "the first broken part names the line")
        XCTAssertNil(s.fix, "the spec's buttons are for quota; a history or session cause gets none to retry")
    }

    /// AUD-08: the engine projects sessions from the tools' local_history scopes (cockpit_details.go sourceScope), so a
    /// production scope list with no "sessions" name still provides Sessions for codex, claude, opencodego and zai.
    func testSessionsFollowTheEnginesLocalHistoryScopesForSessionTools() {
        for (tool, scope) in [("codex", "codex.local_history"), ("claude", "claude.local_history"),
                              ("opencodego", "opencodego.local_history"), ("zai", "zai.local_history")] {
            // macrevb-1568-1: supported, but a permitted quota row alone is not a session reading.
            let bare = status(tool, scopes: ["\(tool).runtime_usage", scope])
            XCTAssertEqual(words(bare), ["已同步", "已同步", "—"], tool)
            XCTAssertEqual(bare.cells[2].mark, CapabilityMark.none, tool)
            XCTAssertFalse(bare.hasProblem, tool)
            // With session evidence only the Sessions cell changes; quota is untouched.
            let s = status(tool, scopes: ["\(tool).runtime_usage", scope], extra: [.session: .init(state: .fresh)])
            XCTAssertEqual(words(s), ["已同步", "已同步", "已同步"], tool)
            XCTAssertEqual(s.cells[2].mark, .filled, tool)
            XCTAssertEqual(s.cells[0], bare.cells[0], tool)
        }
        // A tool the engine reads no sessions from keeps an honest "not provided".
        XCTAssertEqual(words(status("kiro", scopes: ["kiro.local_history"]))[2], "不提供")
    }

    func testDeniedLocalHistoryNamesBothHistoryAndSessions() {
        XCTAssertEqual(SubscriptionCapabilities.capabilities(forScope: "codex.local_history"), [.history, .session])
        XCTAssertEqual(SubscriptionCapabilities.capabilities(forScope: "kiro.local_history"), [.history])
        XCTAssertEqual(SubscriptionCapabilities.capabilities(forScope: "codex.runtime_usage"), [])
    }

    /// macrevb-1568-2: a refusal fact wins over the support guard, so a scope missing from the tool's list (cleanup pending)
    /// still shows both supported parts refused; the unsupported control keeps "Not provided".
    func testRefusalFactsWinOverTheSupportGuard() {
        let denied = CapabilityFacts(state: .needsConsent, code: "consent_denied")
        let s = status("codex", scopes: ["codex.runtime_usage"], extra: [.history: denied, .session: denied])
        XCTAssertEqual(words(s), ["已同步", "需要授权", "需要授权"])
        XCTAssertEqual(s.cells.map(\.mark), [.filled, .hollow, .hollow])
        XCTAssertEqual(words(status("kiro", scopes: ["kiro.runtime_usage"]))[2], "不提供")
    }

    func testDeniedPermissionOnHistoryNamesThatPart() {
        let s = status("codex", scopes: ["codex.local_history"], consent: .denied)
        XCTAssertEqual(s.cells[1].word.chinese, "需要授权")
        XCTAssertEqual(s.line?.chinese, "用量记录需要授权")
        XCTAssertEqual(s.fix?.action, SubscriptionCapabilities.allowReading)
    }

    func testReaderOffRowKeepsOffStatusAndNeverShowsSynced() {
        let s = SubscriptionCapabilities.status(tool: "claude", toolName: toolLabel, scopes: ["claude.local_history", "claude.sessions"], consent: .allowed,
                                                quotaCode: nil, quotaStale: false, quotaWaiting: false, quotaOff: true, existingFix: nil)
        XCTAssertEqual(words(s), ["已关闭", "已关闭", "已关闭"])
        XCTAssertFalse(s.cells.contains { $0.mark == .filled })
        XCTAssertEqual(s.line?.chinese, "额度读取已关闭")
        XCTAssertNil(s.fix)
    }

    func testRetainedRowWithReaderOffThroughTheRowModel() {
        guard let en = WireCatalogue.sentence("summary.readersOff", locale: "en"),
              let zh = WireCatalogue.sentence("summary.readersOff", locale: "zh-CN") else {
            return XCTFail("Missing reader-off text in the Wire bundle")
        }
        XCTAssertEqual(en, "Reading is off")
        XCTAssertEqual(zh, "读取已关闭")
        let sub = SettingsSubscription(id: "claude", name: .init("Claude", "Claude"), vendor: "claude", source: .readerDisabled)
        let tool = FirstRunTool(tool: "claude", scopes: ["claude.local_history"], routes: [], block: nil, promptsKeychain: false)
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["claude"], hiddenIDs: [], tools: [tool], facts: [:],
                                               isReading: { _ in false }, name: { .init($0, $0) })
        let capability = model.added[0].capability
        XCTAssertEqual(capability?.cells[0].word.chinese, "已关闭")
        XCTAssertEqual(capability?.line?.chinese, "额度读取已关闭")
        XCTAssertFalse(capability?.cells.contains { $0.mark == .filled } ?? true)
    }

    func testQuotaAllowedHistoryDeniedShowsHistoryPermissionNotSynced() {
        let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "codex", source: .fresh)
        let tool = FirstRunTool(tool: "codex", scopes: ["codex.runtime_usage", "codex.local_history"], routes: [], block: nil, promptsKeychain: false)
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["codex"], hiddenIDs: [], tools: [tool],
                                               facts: ["codex": ToolRowFacts(consent: .allowed, state: .fresh)],
                                               isReading: { _ in true },
                                               capabilityFacts: ["codex": [.history: .init(state: .needsConsent, code: "consent_denied")]], name: { .init($0, $0) })
        let capability = model.added[0].capability
        XCTAssertEqual(capability?.cells.map(\.word.chinese), ["已同步", "需要授权", "—"], "sessions have no reading of their own (macrevb-1568-1)")
        XCTAssertEqual(capability?.cells[1].mark, .hollow)
        XCTAssertEqual(capability?.line?.chinese, "用量记录需要授权")
    }

    func testRowModelCarriesTheStatusAndTheCapabilityFixReachesTheHost() {
        let sub = SettingsSubscription(id: "claude", name: .init("Claude", "Claude"), vendor: "claude", source: .unavailable, cause: .words("http_5xx", tool: "claude"))
        let tool = FirstRunTool(tool: "claude", scopes: ["claude.local_history"], routes: [], block: nil, promptsKeychain: false)
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["claude"], hiddenIDs: [], tools: [tool], facts: [:],
                                               isReading: { _ in false }, name: { .init($0, $0) })
        let row = model.added[0]
        XCTAssertEqual(row.capability?.cells.count, 3)
        XCTAssertEqual(row.withCapabilityFix.fix?.target, .retry)
        XCTAssertEqual(row.withCapabilityFix.fix?.action.chinese, "重新读取额度")
    }

    /// Main train red after #1462: an old reading whose cause only the row table knows (http_401) kept no cause in its line.
    func testOldReadingKeepsACauseThatOnlyTheRowTableKnows() {
        let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "codex", source: .stale, cause: .words("http_401"))
        let tool = FirstRunTool(tool: "codex", scopes: [], routes: [], block: nil, promptsKeychain: false)
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["codex"], hiddenIDs: [], tools: [tool], facts: [:],
                                               isReading: { _ in false }, name: { .init($0, $0) })
        let line = model.added[0].capability?.line?.english ?? ""
        XCTAssertTrue(line.hasPrefix("Quota: reading is old"), line)
        XCTAssertTrue(line.contains("Sign-in expired"), line)
    }

    /// #2991: with the permission granted, only the engine's state says what the reader found; "Synced" needs a counted source.
    func testLocalUsageStateNamesReadEmptyUncountedAndNotOffered() {
        let expected: [(String, String, String, CapabilityMark)] = [
            ("empty", "No record", "没有记录", .filled), ("not_detected", "No record", "没有记录", .filled),
            ("not_counted", "Not counted", "未计入", .filled), ("not_offered", "Not provided", "不提供", .none),
            ("partial", "Incomplete", "不完整", .half), ("stale", "Waiting", "等待读取", .hollow),
            ("off", "Off", "已关闭", .hollow), ("privacy_blocked", "Off", "已关闭", .hollow), ("denied", "Can't read", "读不到", .hollow), ("not_supported_yet", "Can't read", "读不到", .hollow),
        ]
        for (state, english, chinese, mark) in expected {
            let s = status("grok", scopes: ["grok.account_usage.saved_login", "grok.local_history"], extra: [.history: .init(localUsage: state)])
            XCTAssertEqual(s.cells[1].word, SettingsText(english, chinese), state)
            XCTAssertEqual(s.cells[1].mark, mark, state)
            XCTAssertEqual(s.cells[0].word.chinese, "已同步", "quota is its own part")
            XCTAssertNil(s.line, state)
            XCTAssertEqual(s.cells[1].detail, state == "empty" ? SettingsText("No local records in the last 30 days", "近 30 天本机没有记录") : nil, state)
        }
        // The engine sends no state for a tool of the history ledgers: its cell still follows the permission alone.
        XCTAssertEqual(status("codex", scopes: ["codex.local_history"]).cells[1].word, SettingsText("Synced", "已同步"))
        let off = SubscriptionCapabilities.status(tool: "kiro", toolName: toolLabel, scopes: ["kiro.runtime_usage"], consent: .allowed,
                                                  quotaCode: nil, quotaStale: false, quotaWaiting: false, quotaOff: true, existingFix: nil,
                                                  extra: [.history: .init(localUsage: "not_offered")])
        XCTAssertEqual(off.cells[1].word.chinese, "不提供", "a part without a reader is not off")
    }

    func testCalmRowKeepsItsOwnFixAndNoSecondLine() {
        let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "codex", source: .fresh)
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["codex"], hiddenIDs: [], tools: [], facts: [:],
                                               isReading: { _ in false }, name: { .init($0, $0) })
        XCTAssertNil(model.added[0].capability?.line)
        XCTAssertEqual(model.added[0].withCapabilityFix, model.added[0])
    }
}
