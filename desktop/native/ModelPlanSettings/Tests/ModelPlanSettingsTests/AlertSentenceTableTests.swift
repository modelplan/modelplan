// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// ALR-50 (WP-11): the native sentence table and the cockpit page's table
/// (`desktop/tests/cockpit/unit/alr-50-alert-sentences.test.mjs`) assert the same shared fixture,
/// so the menu line and the widget card say exactly what the lamp and the alert list say.
final class AlertSentenceTableTests: XCTestCase {
    private struct Both: Decodable { let en: String; let zh: String }
    private struct Pair: Decodable { let text: String; let short: String }
    private struct Input: Decodable {
        let kind: String
        let subscription: Both?, window: Both?
        let remaining: Double?, runOutMinutes: Double?, resetMinutes: Double?
        let cause: String?, count: Int?, tool: String?
    }
    private struct Case: Decodable { let name: String; let form: String; let input: Input; let en: Pair; let zh: Pair }
    private struct Fixture: Decodable { let cases: [Case]; let causes: [String: Both]; let notUnreadable: [String] }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/alert-sentences.json").standardizedFileURL
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }
    private func text(_ b: Both) -> SettingsText { .init(b.en, b.zh) }

    func testALR_50EverySharedCaseReadsTheSame() throws {
        let cases = try fixture().cases
        XCTAssertGreaterThanOrEqual(cases.count, 10)
        for c in cases {
            let s: AlertSentenceText
            switch c.input.kind {
            case "quota":
                s = AlertSentence.quota(subscription: text(try XCTUnwrap(c.input.subscription)), window: text(try XCTUnwrap(c.input.window)),
                                        remaining: try XCTUnwrap(c.input.remaining), runOutMinutes: c.input.runOutMinutes, resetMinutes: c.input.resetMinutes)
            case "unreadable":
                s = AlertSentence.unreadable(subscription: text(try XCTUnwrap(c.input.subscription)), cause: c.input.cause, tool: c.input.tool)
            case "unreadableMany":
                s = AlertSentence.unreadableMany(try XCTUnwrap(c.input.count))
            default:
                XCTFail("unknown kind \(c.input.kind)"); continue
            }
            XCTAssertEqual(s.form.rawValue, c.form, c.name)
            XCTAssertEqual(s.text.english, c.en.text, c.name); XCTAssertEqual(s.short.english, c.en.short, c.name)
            XCTAssertEqual(s.text.chinese, c.zh.text, c.name); XCTAssertEqual(s.short.chinese, c.zh.short, c.name)
        }
    }

    /// D474 §3.2: every form keeps the reset time; the short form is the single-line one, never the reset-less one.
    func testD474EveryFormKeepsTheResetTime() throws {
        for c in try fixture().cases where c.input.kind == "quota" {
            guard let m = c.input.resetMinutes, m > 0 else { continue }
            let t = AlertSentence.duration(minutes: m)
            XCTAssertTrue(c.zh.short.contains(t) && c.en.short.contains(t) && c.zh.text.contains(t), c.name)
        }
        // D514: the run-out is the relative "预计 … 后用完" form; the older word is gone.
        let runOuts = try fixture().cases.filter { $0.input.kind == "quota" && $0.input.runOutMinutes != nil && ($0.input.remaining ?? 0) > 0 }
        XCTAssertFalse(runOuts.isEmpty)
        XCTAssertTrue(runOuts.allSatisfy { $0.zh.text.contains("预计 ") && $0.zh.text.contains(" 后用完") }, "预计 … 后用完")
        XCTAssertFalse(try fixture().cases.contains { $0.zh.text.contains("预" + "估") || $0.zh.short.contains("预" + "估") })
    }

    func testALR_50CausePhrasesMatchTheSharedTable() throws {
        let f = try fixture()
        for (code, phrase) in f.causes { XCTAssertEqual(AlertSentence.cause(code), text(phrase), code) }
        for code in ["other", "parse_error", "no_plan"] + f.notUnreadable { XCTAssertNil(AlertSentence.cause(code), code) }
        XCTAssertEqual(AlertSentence.notUnreadable, Set(f.notUnreadable))
        XCTAssertFalse(AlertSentence.isUnreadable(nil)); XCTAssertFalse(AlertSentence.isUnreadable("not_read_yet"))
        XCTAssertTrue(AlertSentence.isUnreadable("not_signed_in")); XCTAssertTrue(AlertSentence.isUnreadable("other"))
    }

    /// G3-218: Antigravity installed but not running says "not running", matching its card; other tools keep "not installed".
    func testAntigravityRuntimeMissingIsNotRunningNotNotInstalled() {
        XCTAssertEqual(AlertSentence.cause("runtime_missing", tool: "antigravity"), SettingsText("not running", "未运行"))
        // D943: a tool that is not open is no unreadable alert; the same code of another tool is one.
        XCTAssertFalse(AlertSentence.isUnreadable("runtime_missing", tool: "antigravity"))
        XCTAssertTrue(AlertSentence.isUnreadable("runtime_missing", tool: "codex"))
        XCTAssertEqual(AlertSentence.cause("runtime_missing", tool: "codex"), SettingsText("not installed", "未安装"))
        XCTAssertEqual(AlertSentence.cause("runtime_missing"), SettingsText("not installed", "未安装"))
        XCTAssertEqual(AlertSentence.cause("not_signed_in", tool: "antigravity"), SettingsText("not signed in", "未登录"))
    }
}
