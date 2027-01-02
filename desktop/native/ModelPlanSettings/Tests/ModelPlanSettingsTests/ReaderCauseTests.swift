// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// #3313: a cause is the engine's; the app reads it from the row and frames it, and words nothing itself.
final class ReaderCauseTests: XCTestCase {
    private func decode<T: Decodable>(_ json: String) throws -> T { try WireDecoder.decode(T.self, from: Data(json.utf8)) }

    func testAnAccountsFailureBringsItsOwnClassWordsAndStep() throws {
        let row = ReaderCause(code: "stale_reading", kind: .reading, reason: .init("generic", "通用"), nextStep: .init("wait", "等"))
        let full: RowsFailure = try decode(#"{"at":"2026-11-16T00:00:00Z","code":"login_expired","class":"user_must_act","text":{"en":"Sign-in expired","zh":"登录过期"},"nextStep":{"en":"Sign in to Codex again","zh":"重新登录 Codex 后再读"}}"#)
        XCTAssertEqual(ReaderCause(full, row: row), .words("login_expired"))
        // An older engine names only the code: the row's words stand, never words of the app.
        let bare: RowsFailure = try decode(#"{"at":"2026-11-16T00:00:00Z","code":"login_expired"}"#)
        XCTAssertEqual(ReaderCause(bare, row: row), .init(code: "login_expired", kind: .reading, reason: row.reason, nextStep: row.nextStep))
        let fine: RowsFailure = try decode(#"{"at":"2026-11-16T00:00:00Z","code":"ok"}"#)
        XCTAssertNil(ReaderCause(fine, row: row)); XCTAssertNil(ReaderCause(nil, row: row))
    }

    /// #3081: a refused link names itself in Settings; cards and the Dock keep the unreadable-file words.
    func testRefusedLinkSaysSoInSettingsOnly() {
        let cause = ReaderCause.words("file_linked", tool: "zai")
        XCTAssertEqual(cause.settingsLine(tool: "zai"), .init("The sign-in file is behind a link; not read, for safety", "登录文件的位置是链接，出于安全没有读取"))
        XCTAssertEqual(cause.reason, ReaderCause.words("file_unreadable", tool: "zai").reason)
    }

    func testAKeptReadingNamesItsAgeAndTheCause() {
        let cause = ReaderCause(code: "timeout", reason: .init("the cause", "原因文字"))
        XCTAssertEqual(cause.keptLine(ageSeconds: 3 * 3600 + 20, language: .chinese), "上次成功读取：3 小时前 · 原因：原因文字")
        XCTAssertEqual(cause.keptLine(ageSeconds: 5 * 60, language: .english), "Last good reading 5m ago · cause: the cause")
        XCTAssertTrue(cause.keptLine(ageSeconds: 49 * 3600, language: .chinese).contains("2 天前"))
        XCTAssertTrue(cause.keptLine(ageSeconds: -5, language: .chinese).contains("不到 1 分钟前"))
    }

    func testSettingsSourceRowShowsTheCauseInsteadOfTheBareState() throws {
        var context = SettingsPageContext()
        context.subscriptions = [SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .unavailable, cause: .words("runtime_missing")),
                                 SettingsSubscription(id: "grok", name: .init("Grok", "Grok"), source: .unavailable)]
        var preferences = SettingsPreferences(); preferences.language = .chinese
        let row = try XCTUnwrap(SettingsCatalogue.rows(preferences: preferences, context: context).first { $0.key == .source })
        guard case .subscriptions(let values) = row.value else { return XCTFail("not per-subscription") }
        XCTAssertEqual(values.first { $0.id == "codex" }?.value, "unavailable" + SubscriptionSourceState.causeSeparator + "缺少这个工具的运行环境 · 安装 Node.js 后刷新")
        XCTAssertEqual(values.first { $0.id == "grok" }?.value, "unavailable")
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
        context.subscriptions = [SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .unavailable, cause: .words("runtime_missing")),
                                 SettingsSubscription(id: "claude", name: .init("Claude", "Claude"), source: .stale, cause: .words("timeout", tool: "claude")),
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
            let cause = ReaderCause.words("runtime_missing"), step = try XCTUnwrap(cause.nextStep)
            XCTAssertTrue(shown.contains(cause.reason.value(language)), shown)
            XCTAssertTrue(shown.contains(step.value(language)), shown)
            XCTAssertTrue(shown.contains("Claude · " + (language == .english ? "Old reading" : "读数过期")), shown)
            XCTAssertTrue(shown.contains("Grok · " + (language == .english ? "Unavailable" : "不可用")), shown)
        }
    }
}
