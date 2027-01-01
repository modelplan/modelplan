// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// G8 (owner b8-owner-50, b8-owner-58): one provider result gives one reason on every surface. The shared fixture
/// `desktop/tests/shared/reader-causes.json` is also asserted by the cockpit (`g8-reader-causes.test.mjs`, the overview and
/// alert list) and by the producer (`g8_reader_causes_test.go`, provider result to row code). Here: the Settings row, with the
/// engine's sentence and the button that leads out of the cause (`ReaderRowFix`).
final class G8ReaderCauseFixtureTests: XCTestCase {
    private struct Both: Decodable { let en: String; let zh: String }
    private struct Settings: Decodable { let reason: Both; let action: Both; let target: String; let app: String? }
    private struct Recovery: Decodable { let kind: String; let tool: String; let rowCode: String }
    private struct Case: Decodable {
        let name: String, tool: String, toolName: String, rowCode: String, reason: String
        let settings: Settings, recovery: Recovery
    }
    private struct Fixture: Decodable { let signInReason: String; let recoveryTargets: [String: [String]]; let cases: [Case] }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/reader-causes.json").standardizedFileURL
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }
    private func text(_ b: Both) -> SettingsText { .init(b.en, b.zh) }

    @MainActor func testG8TheSettingsRowSaysTheEnginesReasonAndItsButtonRecovers() throws {
        let f = try fixture()
        XCTAssertGreaterThanOrEqual(f.cases.count, 4)
        for c in f.cases {
            XCTAssertEqual(ReaderCause.words(c.rowCode, tool: c.tool).settingsLine(tool: c.tool), text(c.settings.reason), c.name)
            let row = try XCTUnwrap(ReaderRowFix.entry(code: c.rowCode, tool: c.tool, toolName: c.toolName, keyEntryAvailable: c.settings.target == "addKey"), c.name)
            XCTAssertEqual(row.action, text(c.settings.action), c.name)
            XCTAssertEqual(row.target.rawValue, c.settings.target, c.name)
            XCTAssertFalse(row.isInformational, c.name)
            // The suggested action recovers: its target is one that leads to the fixture's next state, which reads.
            XCTAssertTrue(f.recoveryTargets[c.recovery.kind]?.contains(row.target.rawValue) ?? false, c.name)
            XCTAssertNil(ReaderRowFix.entry(code: c.recovery.rowCode, tool: c.recovery.tool), c.name)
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
            case .addKey:
                // #2986: the button opens the tool's own key field, which offers Replace and Remove (ReaderKeyTests).
                XCTAssertNotNil(ReaderKeyProvider(rawValue: c.tool), c.name)
                XCTAssertEqual(c.tool, c.recovery.tool, c.name)
            case .explain, .installTool, .installNode:
                let url = try XCTUnwrap(SubscriptionFixLauncher.url(for: row.target, tool: c.tool), c.name)
                if c.reason == f.signInReason { XCTAssertNotEqual(url, SettingsAbout.consentHelpURL, c.name) }
            default:
                XCTFail("\(c.name): unexpected target \(row.target)")
            }
        }
    }

    /// #4290: "Check the key" of a key set outside the app says where that key is set, also when the row is paused and the
    /// button stands beside "Try again". Sending the press to a help page, or dropping the notice, fails this.
    @MainActor func testPressingCheckTheKeySaysWhereTheKeyIsSet() throws {
        for cause in [ReaderCause.words("http_401", tool: "minimax"),
                      ReaderCause.words("never_read", tool: "minimax", lastCause: "http_401")] {
            let controller = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
                try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                          allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
            }))
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            let subscription = SettingsSubscription(id: "minimax", name: .init("MiniMax", "MiniMax"), source: .unavailable,
                                                    cause: cause, tool: "minimax")
            view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [subscription], orderedIDs: ["minimax"], hiddenIDs: [], canSave: true))
            func all(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { all($0) } }
            let button = try XCTUnwrap(all(view).compactMap { $0 as? ConnectionButton }.first { $0.title == "Check the key" }, cause.code)
            XCTAssertTrue(button.isEnabled, cause.code)
            let said = "Change the key in MINIMAX_CODING_API_KEY, or in the variable you chose instead."
            XCTAssertFalse(all(view).contains { ($0 as? NSTextField)?.stringValue.contains(said) == true }, cause.code)
            try XCTUnwrap(button.invoke, "the fix has its production action")()
            XCTAssertTrue(all(view).contains { ($0 as? NSTextField)?.stringValue.contains(said) == true }, cause.code)
        }
    }

    /// macrevb-1407-2 ruling, through the production path: the Settings window's Antigravity row shows "Restart Antigravity";
    /// pressing that row's own button (the action the view runs for `.restartTool`) quits the running app, waits for it to exit
    /// and opens it again; an app that is not running is opened; one that will not quit is never reopened and the row says so.
    /// Only the app lookup and the quit/open operations are fakes; disconnecting the `.restartTool` case from the view fails this.
    @MainActor func testPressingTheSettingsRestartButtonQuitsAndReopensAntigravity() async throws {
        let app = URL(fileURLWithPath: "/Applications/Antigravity.app")
        for (running, exits, expected, notice) in [
            (true, true, ["running? Antigravity.app", "quit Antigravity.app", "wait 10s", "open Antigravity.app"], nil),
            (false, true, ["running? Antigravity.app", "open Antigravity.app"], nil),
            (true, false, ["running? Antigravity.app", "quit Antigravity.app", "wait 10s"], "The app did not quit. Quit it yourself, then open it again."),
        ] as [(Bool, Bool, [String], String?)] {
            let controller = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
                try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                          allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
            }))
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            let fake = FakeApp(running: running, exits: exits)
            view.restartAppURL = { $0 == "antigravity" ? app : nil }
            view.restartOps = fake.ops
            let subscription = SettingsSubscription(id: "antigravity", name: .init("Antigravity", "Antigravity"), source: .unavailable,
                                                    cause: .words("unsupported_login", tool: "antigravity"), tool: "antigravity")
            view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [subscription], orderedIDs: ["antigravity"], hiddenIDs: [], canSave: true))
            func all(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { all($0) } }
            let button = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.fix.antigravity" } as? ConnectionButton)
            XCTAssertEqual(button.title, "Restart Antigravity"); XCTAssertTrue(button.isEnabled)
            // The view is offscreen and ConnectionButton.pressed ignores clicks without a visible window by design; run the
            // button's own production action, as the other row tests do.
            try XCTUnwrap(button.invoke, "the fix has its production action")()
            for _ in 0..<40 where fake.log.count < expected.count { try await Task.sleep(for: .milliseconds(25)) }
            try await Task.sleep(for: .milliseconds(50))
            if let notice { // written after the last operation, late on a busy Mac (#4477)
                try await waitForState { all(view).contains { ($0 as? NSTextField)?.stringValue.contains(notice) == true } }
            }
            XCTAssertEqual(fake.log, expected, "running=\(running) exits=\(exits)")
            if let notice {
                XCTAssertTrue(all(view).contains { ($0 as? NSTextField)?.stringValue.contains(notice) == true }, "the row shows the notice")
            }
        }
        // The row still says what the button is, and the fixture ties it to the app.
        let row = try XCTUnwrap(ReaderRowFix.entry(code: "unsupported_login", tool: "antigravity", toolName: "Antigravity"))
        XCTAssertEqual(row.target, .restartTool)
        XCTAssertEqual(row.action, SettingsText("Restart Antigravity", "重启 Antigravity"))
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
