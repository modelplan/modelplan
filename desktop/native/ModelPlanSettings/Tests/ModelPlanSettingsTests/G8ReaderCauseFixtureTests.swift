// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// G8 (owner b8-owner-50, b8-owner-58): one provider result gives one reason on every surface. The shared fixture
/// `desktop/tests/shared/reader-causes.json` is also asserted by the cockpit (`g8-reader-causes.test.mjs`, the overview and
/// alert list) and by the producer (`g8_reader_causes_test.go`, provider result to row code). Here: the widget footer and
/// menu line (`AlertSentence`), the widget card (`ReaderCauseTable.entry`, as EngineDockContentProvider shows it) and the
/// Settings row (`ReaderCauseTable.rowEntry`).
final class G8ReaderCauseFixtureTests: XCTestCase {
    private struct Both: Decodable { let en: String; let zh: String }
    private struct Settings: Decodable { let reason: Both; let action: Both; let target: String; let app: String? }
    private struct Card: Decodable { let action: Both; let target: String }
    private struct Recovery: Decodable { let kind: String; let tool: String; let rowCode: String }
    private struct Case: Decodable {
        let name: String, tool: String, toolName: String, rowCode: String, reason: String
        let cause: Both, settings: Settings, card: Card, recovery: Recovery
    }
    private struct Fixture: Decodable { let signInReason: String; let recoveryTargets: [String: [String]]; let cases: [Case] }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/reader-causes.json").standardizedFileURL
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }
    private func text(_ b: Both) -> SettingsText { .init(b.en, b.zh) }

    @MainActor func testG8SameReasonOnWidgetMenuCardAndSettings() throws {
        let f = try fixture()
        XCTAssertGreaterThanOrEqual(f.cases.count, 4)
        let signIn = try XCTUnwrap(AlertSentence.cause("not_signed_in"))
        for c in f.cases {
            // Widget footer and menu line: the same reason key and words as the cockpit.
            XCTAssertTrue(AlertSentence.isUnreadable(c.rowCode), c.name)
            XCTAssertEqual(AlertSentence.causeKey(c.rowCode, tool: c.tool), c.reason, c.name)
            XCTAssertEqual(AlertSentence.cause(c.rowCode, tool: c.tool), text(c.cause), c.name)
            let line = AlertSentence.unreadable(subscription: .init(c.toolName, c.toolName), cause: c.rowCode, tool: c.tool)
            XCTAssertEqual(line.text, SettingsText("\(c.toolName) no reading · \(c.cause.en)", "\(c.toolName) 读不到 · \(c.cause.zh)"), c.name)
            // Only a signed-out code says "not signed in" (owner 50).
            if c.reason == f.signInReason { XCTAssertEqual(text(c.cause), signIn, c.name) } else { XCTAssertNotEqual(text(c.cause), signIn, c.name) }
            // Widget card (EngineDockContentProvider.causeLine) and Settings row: one reason sentence.
            let card = try XCTUnwrap(ReaderCauseTable.entry(code: c.rowCode, tool: c.tool, toolName: c.toolName), c.name)
            XCTAssertEqual(card.reason, text(c.settings.reason), c.name)
            XCTAssertEqual(card.action, text(c.card.action), c.name)
            XCTAssertEqual(card.target.rawValue, c.card.target, c.name)
            let row = try XCTUnwrap(ReaderCauseTable.rowEntry(code: c.rowCode, tool: c.tool, toolName: c.toolName), c.name)
            XCTAssertEqual(row.reason, text(c.settings.reason), c.name)
            XCTAssertEqual(row.action, text(c.settings.action), c.name)
            XCTAssertEqual(row.target.rawValue, c.settings.target, c.name)
            XCTAssertFalse(row.isInformational, c.name)
            // The suggested action recovers: its target is one that leads to the fixture's next state, which reads.
            XCTAssertTrue(f.recoveryTargets[c.recovery.kind]?.contains(row.target.rawValue) ?? false, c.name)
            XCTAssertFalse(AlertSentence.isUnreadable(c.recovery.rowCode), c.name)
            XCTAssertNil(ReaderCauseTable.rowEntry(code: c.recovery.rowCode, tool: c.recovery.tool), c.name)
            // macrevb-1407-2: the button does what it says. An open-app button opens an app this Mac's launcher knows
            // (the fixture's `app`); for a migration or restart that app is the tool that then reads (recovery.tool).
            // A page button opens a page made for this tool, never the generic consent help.
            switch row.target {
            case .openTool:
                let app = row.appTool ?? c.tool
                XCTAssertEqual(app, c.settings.app, c.name)
                XCTAssertNotNil(SubscriptionFixLauncher.appName(for: app), c.name)
                if c.recovery.kind == "switchTool" || c.recovery.kind == "restartTool" { XCTAssertEqual(app, c.recovery.tool, c.name) }
            case .restartTool:
                // The ruling: the Antigravity action quits and reopens the app that then reads (testRestartAction...).
                XCTAssertNotNil(SubscriptionFixLauncher.appName(for: c.tool), c.name)
                XCTAssertEqual(c.tool, c.recovery.tool, c.name)
            case .explain, .installTool, .installNode:
                let url = try XCTUnwrap(SubscriptionFixLauncher.url(for: row.target, tool: c.tool), c.name)
                if c.reason == f.signInReason { XCTAssertNotEqual(url, SettingsAbout.consentHelpURL, c.name) }
            default:
                XCTFail("\(c.name): unexpected target \(row.target)")
            }
        }
    }

    /// G8 acceptance 2 on the native side: the Gemini line names the replacement, never 未登录.
    func testGeminiConsumerTierShowsTheMigrationHint() {
        let line = AlertSentence.unreadable(subscription: .init("Gemini CLI", "Gemini CLI"), cause: "unsupported_client", tool: "gemini")
        XCTAssertEqual(line.text.chinese, "Gemini CLI 读不到 · 请改用 Antigravity")
        XCTAssertFalse(line.text.chinese.contains("未登录"))
    }

    /// macrevb-1407-2 ruling: the Settings Antigravity action, from the row's own fix (`rowEntry`) through the Settings
    /// launcher (`SubscriptionFixLauncher.restart`, what `performFix` runs for `.restartTool`), really quits the running
    /// app, waits for it to exit and opens it again; an app that is not running is opened; one that will not quit is
    /// never reopened and the row says so.
    @MainActor func testRestartActionQuitsAndReopensAntigravity() async throws {
        let row = try XCTUnwrap(ReaderCauseTable.rowEntry(code: "unsupported_login", tool: "antigravity", toolName: "Antigravity"))
        XCTAssertEqual(row.target, .restartTool)
        XCTAssertEqual(row.action, SettingsText("Restart Antigravity", "重启 Antigravity"))
        let app = URL(fileURLWithPath: "/Applications/Antigravity.app")
        var fake = FakeApp(running: true, exits: true)
        var notice = await SubscriptionFixLauncher.restart(tool: "antigravity", appURL: app, ops: fake.ops)
        XCTAssertNil(notice)
        XCTAssertEqual(fake.log, ["running? Antigravity.app", "quit Antigravity.app", "wait 10s", "open Antigravity.app"])
        fake = FakeApp(running: false, exits: true)
        notice = await SubscriptionFixLauncher.restart(tool: "antigravity", appURL: app, ops: fake.ops)
        XCTAssertNil(notice)
        XCTAssertEqual(fake.log, ["running? Antigravity.app", "open Antigravity.app"])
        fake = FakeApp(running: true, exits: false)
        notice = await SubscriptionFixLauncher.restart(tool: "antigravity", appURL: app, ops: fake.ops)
        XCTAssertEqual(notice?.english, "The app did not quit. Quit it yourself, then open it again.")
        XCTAssertFalse(fake.log.contains("open Antigravity.app"))
        notice = await SubscriptionFixLauncher.restart(tool: "antigravity", appURL: .some(nil), ops: FakeApp(running: true, exits: true).ops)
        XCTAssertEqual(notice?.english, "Could not find the app on this Mac.")
    }
}

/// A fake app for ToolAppRestart: records each step and exits on quit when `exits`.
@MainActor private final class FakeApp {
    var log: [String] = []
    var alive: Bool
    let exits: Bool
    init(running: Bool, exits: Bool) { alive = running; self.exits = exits }
    var ops: ToolAppRestart.Ops {
        .init(isRunning: { [self] in log.append("running? \($0.lastPathComponent)"); return alive },
              quit: { [self] in log.append("quit \($0.lastPathComponent)"); if exits { alive = false } },
              waitUntilExited: { [self] _, timeout in log.append("wait \(Int(timeout))s"); return !alive },
              open: { [self] in log.append("open \($0.lastPathComponent)"); return true })
    }
}
