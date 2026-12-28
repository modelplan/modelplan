// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// D87 slice 4: one shared table from the engine's fixed cause code to a reason and one action.
final class ReaderCauseTableTests: XCTestCase {
    func testEachCauseHasItsOwnReasonAndActionInBothLanguages() throws {
        let cases: [(String, String?, String?, String, String, String, String, ReaderCauseTarget)] = [
            ("runtime_missing", nil, nil, "Node.js is required", "需要 Node.js", "Install Node.js, then refresh", "安装 Node.js 后刷新", .guidance),
            ("not_found", "codex", "Codex", "Can't find the Codex command", "找不到 Codex 命令", "Check connected tools in Settings", "到设置里检查已连接的工具", .openSettings),
            ("timeout", nil, nil, "The reading timed out; it will retry on its own", "读取超时，稍后自动重试", "No action needed; it retries on its own", "会自动重试，不用处理", .guidance),
            ("rpc_error", "codex", "Codex", "Codex's background service returned an error", "Codex 后台服务出错", "It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具", .guidance),
            // Owner bad case 2026-11-28: each class of a Codex read failure names itself.
            ("schema_changed", "codex", "Codex", "The Codex CLI is too old; please update it", "Codex 命令行过旧，请更新", "Update the Codex CLI", "更新 Codex 命令行", .guidance),
            ("http_5xx", "codex", "Codex", "The provider service is unavailable; it will retry on its own", "服务商暂时不可用，稍后自动重试", "No action needed; it retries on its own", "会自动重试，不用处理", .guidance),
            ("keychain_temporarily_unavailable", "claude", "Claude Code", "The Keychain is temporarily unavailable; it will retry on its own", "钥匙串暂时不可用，稍后自动重试", "No action needed; it retries on its own", "会自动重试，不用处理", .guidance),
            ("http_429", nil, nil, "The provider is receiving too many requests; it will retry on its own", "请求太频繁，稍后自动重试", "No action needed; it retries on its own", "会自动重试，不用处理", .guidance),
            ("login_expired", "codex", "Codex", "The sign-in has expired", "登录已过期", "Open Codex and sign in again", "打开 Codex 并重新登录", .guidance),
            ("not_signed_in", "codex", "Codex", "Not signed in", "未登录", "Open Codex and sign in", "打开 Codex 并登录", .guidance),
            ("closed", nil, nil, "The quota could not be read; the reason is unknown", "读不到额度，原因未知", "It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具", .guidance),
            ("keychain_unset", "claude", "Claude Code", "Keychain access needed", "需要允许读取钥匙串", "Allow Keychain reading in Settings", "在设置允许读取钥匙串", .openSettings),
            ("key_missing", "zai", "GLM", "No GLM key found on this Mac", "本机没有找到 GLM 密钥", "Sign in to ZCode, or add a key in Settings", "在 ZCode 里登录，或在设置里添加密钥", .openSettings),
            ("region_refused", "zai", "GLM", "This address is a third-party relay, so its quota can't be read", "这个地址是第三方转发服务，查不到额度", "Use the official address to read its quota", "改用官方地址才能读取额度", .guidance),
            ("no_plan", "zai", "GLM", "This key has no GLM Coding Plan", "这个密钥没有开通 GLM 编程套餐", "Use a key with a GLM Coding Plan, or subscribe to one", "换用已开通 GLM 编程套餐的密钥，或开通套餐", .guidance),
            ("consent_required", nil, nil, "Reading permission needed", "需要读取授权", "Review permission in Settings", "在设置检查授权", .openSettings),
            // D369: ZCode's QR-code sign-in.
            ("consent_required", "zai", "GLM", "ZCode sign-in found; reading it needs your permission", "已找到 ZCode 登录，读取需要你的授权", "Allow reading it in Settings", "在设置中允许读取", .openSettings),
            ("login_expired", "zai", "GLM", "The ZCode sign-in has ended", "ZCode 登录已失效", "Sign in to ZCode again; it is read after that", "请重新登录 ZCode，之后会自动读取", .guidance),
        ]
        for (code, tool, name, reasonEN, reasonZH, actionEN, actionZH, target) in cases {
            let entry = try XCTUnwrap(ReaderCauseTable.entry(code: code, tool: tool, toolName: name), code)
            XCTAssertEqual(entry.reason, SettingsText(reasonEN, reasonZH), code)
            XCTAssertEqual(entry.action, SettingsText(actionEN, actionZH), code)
            XCTAssertEqual(entry.target, target, code)
        }
    }

    /// #3081: a refused link names itself in Settings; cards and the Dock keep the unreadable-file words.
    func testRefusedLinkSaysSoInBothLanguagesAndAMissingKeyDoesNot() throws {
        for tool in ["zai", nil] as [String?] {
            let entry = try XCTUnwrap(ReaderCauseTable.rowEntry(code: "file_linked", tool: tool, keyEntryAvailable: true))
            XCTAssertEqual(entry.reason, SettingsText("The sign-in file is behind a link; not read, for safety", "登录文件的位置是链接，出于安全没有读取"))
        }
        XCTAssertEqual(ReaderCauseTable.outsideSettings("file_linked"), "file_unreadable")
        XCTAssertEqual(ReaderCauseTable.outsideSettings("key_missing"), "key_missing")
        XCTAssertEqual(ReaderCauseTable.entry(code: "key_missing", tool: "zai")?.reason.english, "No GLM key found on this Mac")
    }

    /// D228: a balance-only reading names X Subscription for Grok and the tool otherwise; no control is drawn.
    func testUsageNotReportedNamesTheXSubscriptionForGrok() throws {
        let grok = try XCTUnwrap(ReaderCauseTable.entry(code: "usage_not_reported", tool: "grok", toolName: "Grok Build"))
        XCTAssertEqual(grok.reason, SettingsText("The X Subscription reports no usage percentage; only the balance is shown", "X 订阅不提供用量百分比，只显示余额"))
        XCTAssertEqual(grok.target, .guidance)
        let other = try XCTUnwrap(ReaderCauseTable.entry(code: "usage_not_reported", tool: "kimi", toolName: "Kimi Code"))
        XCTAssertEqual(other.reason.chinese, "Kimi Code 不提供用量百分比，只显示余额")
    }

    /// Review finding (GLM Q2): no step may suggest a button that does not exist. Only the card's Settings entry is a
    /// real control, so every cause either points at it or is plain guidance that renders no control.
    func testEveryCauseNextStepIsTheWiredSettingsEntryOrPlainGuidance() throws {
        let codes = ["not_found", "runtime_missing", "timeout", "rpc_error", "closed", "not_signed_in", "login_expired",
                     "keychain_unset", "keychain_unavailable", "keychain_not_found", "keychain_denied", "key_missing",
                     "region_refused", "no_plan", "consent_required"]
        let buttonWords = ["Retry", "Retry now", "Why?", "Install Node.js", "Open ZCode", "How to allow it", "Allow reading"]
        for code in codes {
            for tool in [nil, "zai", "codex"] {
                let entry = try XCTUnwrap(ReaderCauseTable.entry(code: code, tool: tool, toolName: tool.map { $0.capitalized }), code)
                XCTAssertTrue([ReaderCauseTarget.openSettings, .guidance].contains(entry.target), code)
                XCTAssertEqual(entry.target.rendersControl, entry.target == .openSettings, code)
                if entry.target == .guidance {
                    XCTAssertFalse(buttonWords.contains(entry.action.english), "\(code): guidance must not read like a button")
                    XCTAssertFalse(entry.action.english.hasSuffix("…"), code)
                } else {
                    XCTAssertTrue(entry.action.english.contains("Settings"), "\(code): the wired step names the Settings entry")
                }
            }
        }
    }

    func testLedgerNamesAreAliasesAndNoKeyDependsOnTheTool() throws {
        XCTAssertEqual(ReaderCauseTable.entry(code: "keychain_needed"), ReaderCauseTable.entry(code: "keychain_unset"))
        XCTAssertEqual(ReaderCauseTable.entry(code: "consent_needed"), ReaderCauseTable.entry(code: "consent_required"))
        XCTAssertEqual(ReaderCauseTable.entry(code: "no_key", tool: "zai")?.reason.chinese, "本机没有找到 GLM 密钥")
        XCTAssertEqual(ReaderCauseTable.entry(code: "no_key", tool: "opencode")?.reason.chinese, "需要配置密钥")
        XCTAssertEqual(ReaderCauseTable.entry(code: "tool_not_found")?.reason.chinese, "找不到工具命令")
    }

    func testMissingAndEmptyToolNamesUseCompleteSentencesOnTheCardAndRow() throws {
        let expected = SettingsText("Can't find the tool command", "找不到工具命令")
        for name in [nil, ""] as [String?] {
            for code in ["not_found", "tool_not_found"] {
                let card = try XCTUnwrap(ReaderCauseTable.entry(code: code, toolName: name))
                let row = try XCTUnwrap(ReaderCauseTable.rowEntry(code: code, toolName: name))
                XCTAssertEqual(card.reason, expected, code)
                XCTAssertEqual(row.reason, expected, code)
                XCTAssertEqual(card.action, SettingsText("Check connected tools in Settings", "到设置里检查已连接的工具"))
                XCTAssertEqual(row.action, SettingsText("Open install page", "打开安装页面"))
            }
            let signIn = try XCTUnwrap(ReaderCauseTable.entry(code: "not_signed_in", toolName: name))
            let fix = try XCTUnwrap(ReaderCauseTable.rowEntry(code: "not_signed_in", toolName: name))
            XCTAssertEqual(signIn.action, SettingsText("Open the tool and sign in", "打开工具并登录"))
            XCTAssertEqual(fix.action, SettingsText("Open the tool", "打开工具"))
        }
    }

    func testUnknownAndGenericCodesKeepTheEngineText() {
        for code in ["other", "reader_error", "parse_error", "stale_reading", "", "surprise"] {
            XCTAssertNil(ReaderCauseTable.entry(code: code), code)
        }
    }

    func testStaleLineNamesTheAgeAndTheCause() throws {
        let entry = try XCTUnwrap(ReaderCauseTable.entry(code: "timeout"))
        XCTAssertEqual(ReaderCauseTable.staleLine(entry: entry, ageSeconds: 3 * 3600 + 20, language: .chinese),
                       "上次成功读取：3 小时前 · 原因：读取超时，稍后自动重试")
        XCTAssertEqual(ReaderCauseTable.staleLine(entry: entry, ageSeconds: 5 * 60, language: .english),
                       "Last good reading 5m ago · cause: The reading timed out; it will retry on its own")
        XCTAssertTrue(ReaderCauseTable.staleLine(entry: entry, ageSeconds: 49 * 3600, language: .chinese).contains("2 天前"))
        XCTAssertTrue(ReaderCauseTable.staleLine(entry: entry, ageSeconds: -5, language: .chinese).contains("不到 1 分钟前"))
    }

    func testSettingsSourceRowShowsTheCauseInsteadOfTheBareState() throws {
        var context = SettingsPageContext()
        context.subscriptions = [SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .unavailable, causeCode: "runtime_missing"),
                                 SettingsSubscription(id: "grok", name: .init("Grok", "Grok"), source: .unavailable)]
        var preferences = SettingsPreferences(); preferences.language = .chinese
        let row = try XCTUnwrap(SettingsCatalogue.rows(preferences: preferences, context: context).first { $0.key == .source })
        guard case .subscriptions(let values) = row.value else { return XCTFail("not per-subscription") }
        XCTAssertEqual(values.first { $0.id == "codex" }?.value, "unavailable" + SubscriptionSourceState.causeSeparator + "需要 Node.js · 安装 Node.js 后刷新")
        XCTAssertEqual(values.first { $0.id == "grok" }?.value, "unavailable")
    }

    @MainActor func testParseFailureShowsTheSameUpdateStepInSourceAndSubscriptions() throws {
        let reason = try RowsReason(code: .parseError, text: .init(en: "The reader could not parse the response", zh: "返回的数据读不懂"))
        let step = try RowsNextStep(action: .updateCli, text: .init(en: "Check for updates", zh: "检查更新"))
        let cause = ReaderCauseEntry(reason: reason, nextStep: step)
        let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .unavailable,
                                       causeCode: reason.code.rawValue, tool: "codex", cause: cause)
        var context = SettingsPageContext()
        context.subscriptions = [sub]
        let model = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: [sub.id], hiddenIDs: [], tools: [],
                                               facts: [sub.tool: .init(consent: .allowed, state: .failed, code: sub.causeCode, cause: cause)],
                                               isReading: { _ in true }, name: { .init($0, $0) })
        let fix = try XCTUnwrap(model.added.first?.withCapabilityFix.fix)
        XCTAssertEqual(fix.target, .checkUpdate)
        XCTAssertEqual(fix.action, SettingsText("Check for updates", "检查更新"))
        for language in [SettingsLanguage.english, .chinese] {
            var preferences = SettingsPreferences()
            preferences.language = language
            let source = try XCTUnwrap(SettingsCatalogue.rows(preferences: preferences, context: context).first { $0.key == .source })
            guard case .subscriptions(let values) = source.value else { return XCTFail("not per-subscription") }
            let value = try XCTUnwrap(values.first { $0.id == sub.id }?.value)
            XCTAssertEqual(value, "unavailable" + SubscriptionSourceState.causeSeparator
                           + cause.reason.value(language) + " · " + fix.action.value(language))
            XCTAssertEqual(ReaderCauseTable.rowEntry(code: "parse_error")?.action.value(language), fix.action.value(language))
            let view = SubscriptionRowsView(.init(model: model, language: language, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false,
                fixAvailable: { $0.withCapabilityFix.fix?.target == .checkUpdate }, notices: [:], handlers: .init(), highlightedID: nil))
            func updateButton(in root: NSView) -> NSButton? {
                if root.accessibilityIdentifier() == "subscriptions.fix." + sub.id { return root as? NSButton }
                return root.subviews.lazy.compactMap { updateButton(in: $0) }.first
            }
            let button = try XCTUnwrap(updateButton(in: view))
            XCTAssertEqual(button.title, language == .english ? step.text.en : step.text.zh)
            XCTAssertTrue(value.hasSuffix(" · " + button.title))
        }
    }

    private func texts(in view: NSView) -> [String] {
        var out: [String] = []
        if let field = view as? NSTextField { out.append(field.stringValue) }
        for sub in view.subviews { out += texts(in: sub) }
        return out
    }

    /// The real renderer: the cause must reach the native row, and a stale source keeps its own status.
    @MainActor func testNativeSourceRowShowsTheCauseAndStaleKeepsItsStatus() throws {
        var context = SettingsPageContext(); context.configureV1NormalEntry()
        context.subscriptions = [SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .unavailable, causeCode: "runtime_missing"),
                                 SettingsSubscription(id: "claude", name: .init("Claude", "Claude"), source: .stale, causeCode: "timeout"),
                                 SettingsSubscription(id: "grok", name: .init("Grok", "Grok"), source: .unavailable)]
        for language in [SettingsLanguage.english, .chinese] {
            var preferences = SettingsPreferences(); preferences.language = language
            let snapshot = SettingsSnapshot(revision: 0, preferences: preferences)
            let rows = try SettingsCatalogue.rows(preferences: preferences, context: context)
            let row = SettingsNativeRow(key: .source)
            row.apply(try XCTUnwrap(rows.first { $0.key == .source }), language: language, saving: false,
                input: nil, reduced: false, onChoice: #selector(NSObject.description), target: self,
                snapshot: snapshot, context: context, holdAvailable: false, hasHost: true,
                onEdit: { _, _ in }, onSurfaceAction: { _, _ in }, onDraftCleared: { _ in })
            let shown = texts(in: row).joined(separator: "\n")
            let cause = try XCTUnwrap(ReaderCauseTable.entry(code: "runtime_missing", tool: "", toolName: "Codex"))
            XCTAssertTrue(shown.contains(cause.reason.value(language)), shown)
            XCTAssertTrue(shown.contains(cause.action.value(language)), shown)
            XCTAssertTrue(shown.contains("Claude · " + (language == .english ? "Stale" : "读数过期")), shown)
            XCTAssertTrue(shown.contains("Grok · " + (language == .english ? "Unavailable" : "不可用")), shown)
        }
    }
}
