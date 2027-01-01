// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// #2976: "Allow reading" on the first-run page. One press is one grant with the one path that the tool's consent names;
/// it never touches another tool, local history or a further sign-in.
@MainActor final class FirstRunQuotaConsentTests: XCTestCase {
    private typealias Path = (scope: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    private func tool(_ scope: String) -> String { String(scope.prefix { $0 != "." }) }
    private func make() -> (ScopeConsentController, ScopeConsentTestClient) {
        let engine = ScopeConsentTestClient()
        return (ScopeConsentController(commands: EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs,
                      keychain: intent.keychainIDs.isEmpty ? nil : Dictionary(uniqueKeysWithValues: intent.keychainIDs.map { ($0, WireKeychainChoice.allow) }))
        })), engine)
    }
    private func facts(_ paths: [Path], keychain: [String: String] = [:], present: Set<String> = []) throws -> WireConsentFacts {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        let capture = "schema/app-cli/captures/WireConsentFacts.json"
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent(capture).path) { root.deleteLastPathComponent() }
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent(capture))) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = paths.map { path -> [String: Any] in
            var value = base
            value["scope"] = path.scope; value["tool"] = tool(path.scope); value["route"] = path.route; value["state"] = path.state
            value["detected"] = path.detected; value["retired"] = false; value["defaultCheck"] = path.defaultCheck; value["cleanupPending"] = false
            value.removeValue(forKey: "disabledReason"); value["keychain"] = keychain[path.scope]
            return value
        }
        object["readerRoutes"] = present.map { ["route": $0, "scope": $0, "consent": "unset", "presence": "present", "admitted": false, "reason": "consent_required"] as [String: Any] }
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    private let codex: [Path] = [("codex.local_history", "local_log", "unset", true, true),
                                 ("codex.runtime_usage", "runtime_rpc", "unset", true, true),
                                 ("codex.account_usage.saved_login", "saved_login_api", "unset", true, true)]
    private let claude: [Path] = [("claude.local_history", "local_log", "unset", true, true),
                                  ("claude.account_usage.saved_login", "saved_login_api", "unset", true, true)]

    func testKeychainGrantsStayWithTheirExactProviderScope() async throws {
        let login = "zai.account_usage.saved_login"
        let paths = claude + [(login, "saved_login_api", "allowed", true, false)]
        let choices = ["claude.account_usage.saved_login": "deny", login: "deny"]
        let expected = ["claude": "claude.account_usage.saved_login", "zai": login, "glm": login, "zcode": login]
        let providers = GeneratedProviders.catalogue.providers
        for tool in providers.flatMap({ [$0.id] + $0.aliases }) + ["unknown", "declared:zai"] {
            let (controller, engine) = make()
            controller.receiveAcceptedFacts(try facts(paths, keychain: choices))
            controller.setRowForTesting("zai", state: .needsKeychain)
            let scope = expected[tool]
            XCTAssertEqual(controller.canAllowKeychain(tool: tool), scope != nil, tool)
            XCTAssertEqual(controller.needsKeychainAccess(tool: tool), scope != nil, tool)
            await controller.allowKeychain(tool: tool)
            let grants = await engine.recordedGrants()
            XCTAssertEqual(grants.count, scope == nil ? 0 : 1, tool)
            if let scope {
                XCTAssertEqual(grants.first?.allow, [scope], tool)
                XCTAssertEqual(grants.first?.keychain, [scope: .allow], tool)
            }
        }
    }

    func testSeparateConsentAndHistoryChoicesForEveryProvider() throws {
        let (controller, _) = make()
        let catalogue = GeneratedProviders.catalogue
        let paths: [Path] = catalogue.scopes.map { ($0.id, $0.route, "unset", true, $0.defaultCheck) }
        controller.receiveAcceptedFacts(try facts(paths))
        let separate: Set<String> = ["gemini.account_usage.token_refresh", "zai.account_usage.saved_login",
                                     "opencodego.account_usage.opencode_store", "codex.account_usage.saved_login"]
        XCTAssertEqual(ScopeConsentController.separateOptInScopes, separate)
        XCTAssertEqual(ScopeConsentController.conditionalKeychainScopes, ["zai.account_usage.saved_login"])
        for provider in catalogue.providers {
            let tool = provider.id
            let entry = try XCTUnwrap(controller.firstRunTools.first { $0.tool == tool }, tool)
            let expected = paths.filter { self.tool($0.scope) == tool && !separate.contains($0.scope) }
            XCTAssertEqual(entry.scopes, expected.map(\.scope), tool)
            for path in expected {
                XCTAssertEqual(controller.isOnByDefault(path.scope), path.defaultCheck && path.scope != "antigravity.local_history", path.scope)
            }
            XCTAssertEqual(controller.deckQuotaSources(forTool: tool), ["kiro", "copilot", "antigravity"].contains(tool) ? ["runtime"] : [], tool)
        }
    }

    func testAllowingOneToolGrantsItsOneDisclosedPathAndNothingElse() async throws {
        let (controller, engine) = make()
        controller.receiveAcceptedFacts(try facts(codex + claude))
        let sent = await controller.allowQuota(forTool: "codex")
        XCTAssertEqual(sent, .sent)
        let grants = await engine.recordedGrants()
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]], "one grant, one tool, no history and no second sign-in")
        XCTAssertEqual(grants.first?.deny ?? [], []); XCTAssertEqual(grants.first?.forget ?? [], [])
        XCTAssertNil(grants.first?.keychain)
    }
    func testAKeychainSignInIsAllowedTogetherWithItsKeychainChoice() async throws {
        let login = "claude.account_usage.saved_login"
        for (choice, sentKeychain) in [("unset", true), ("deny", true), ("allow", false)] {
            let (controller, engine) = make()
            controller.receiveAcceptedFacts(try facts(codex + claude, keychain: [login: choice]))
            let sent = await controller.allowQuota(forTool: "claude")
            XCTAssertEqual(sent, .sent, choice)
            let grants = await engine.recordedGrants()
            XCTAssertEqual(grants.map(\.allow), [[login]], choice)
            XCTAssertEqual(grants.first?.keychain?[login], sentKeychain ? .allow : nil, choice)
        }
    }
    /// What each kind of tool asks for. A key the user would still have to type is no consent to offer here.
    func testTheOfferedPathIsTheOneThatBringsTheQuota() throws {
        let key: Path = ("zai.account_usage.api_key", "api_key_api", "unset", true, false)
        let cases: [(String, [Path], Set<String>, String?)] = [
            ("codex", codex, [], "codex.runtime_usage"),
            ("codex", codex.filter { $0.route != "runtime_rpc" }, [], nil),
            ("claude", claude, [], "claude.account_usage.saved_login"),
            ("claude", [claude[0]], [], nil),
            ("zai", [key], [], nil),
            ("zai", [key], [key.scope], key.scope),
            ("kimi", codex + claude, [], nil),
        ]
        for (tool, paths, present, expected) in cases {
            let (controller, _) = make()
            controller.receiveAcceptedFacts(try facts(paths, present: present))
            XCTAssertEqual(controller.quotaConsentScope(forTool: tool)?.scope, expected, "\(tool) \(paths.map(\.scope))")
        }
    }
    /// The engine's row names the sign-in as the route it waits for: a key path that is only on by default, with no key
    /// found, must not take its place. A key that was found does.
    func testTheSignInTheEngineWaitsForComesBeforeAKeyThatWasNotFound() throws {
        let key: Path = ("zai.account_usage.api_key", "api_key_api", "unset", true, true)
        let signIn: Path = ("zai.account_usage.saved_login", "saved_login_api", "unset", true, false)
        let (controller, _) = make()
        controller.receiveAcceptedFacts(try facts([key, signIn]))
        XCTAssertEqual(controller.quotaConsentScope(forTool: "zai")?.scope, key.scope)
        controller.setRowForTesting("zai", state: .needsAction, code: "consent_required")
        XCTAssertEqual(controller.quotaConsentScope(forTool: "zai")?.scope, signIn.scope)
        controller.receiveAcceptedFacts(try facts([key, signIn], present: [key.scope]))
        XCTAssertEqual(controller.quotaConsentScope(forTool: "zai")?.scope, key.scope)
    }
    /// Upgraded and revoked profiles: a refusal is offered again but stays until the user presses, a path that is already
    /// allowed is not offered, and history that is read does not count as quota.
    func testRevokedAndUpgradedStatesAreOfferedOnlyWhatIsStillClosed() async throws {
        let (controller, engine) = make()
        controller.receiveAcceptedFacts(try facts(codex.map { ($0.scope, $0.route, "denied", $0.detected, $0.defaultCheck) }))
        XCTAssertFalse(controller.isQuotaReading("codex"))
        XCTAssertEqual(controller.quotaConsentScope(forTool: "codex")?.scope, "codex.runtime_usage")
        let before = await engine.recordedGrants()
        XCTAssertTrue(before.isEmpty, "looking at the offer changes nothing")
        controller.receiveAcceptedFacts(try facts([codex[0], codex[1]].map { ($0.scope, $0.route, $0.route == "runtime_rpc" ? "denied" : "allowed", true, true) }))
        XCTAssertFalse(controller.isQuotaReading("codex"), "local history alone is not the quota")
        controller.receiveAcceptedFacts(try facts([codex[0], codex[1]].map { ($0.scope, $0.route, "allowed", true, true) }))
        XCTAssertTrue(controller.isQuotaReading("codex"))
        XCTAssertNil(controller.quotaConsentScope(forTool: "codex"))
        let sent = await controller.allowQuota(forTool: "codex")
        XCTAssertEqual(sent, .notSent)
        let after = await engine.recordedGrants()
        XCTAssertTrue(after.isEmpty)
    }
    /// Only a decision is "allowed". That an undecided path is read by default is said only when the engine's rows say it:
    /// `implicit` is that, `allowed` can stand for the local history alone, and neither opens a Keychain sign-in.
    func testAnUndecidedPathIsReadByDefaultOnlyWhenTheEngineSaysSo() throws {
        let login = "claude.account_usage.saved_login"
        let cases: [(String, [Path], [String: String], String, String?, ScopeConsentController.QuotaDefault)] = [
            ("codex", codex, [:], "off", nil, .no),
            ("codex", codex, [:], "off", "unset", .no),
            ("codex", codex, [:], "off", "implicit", .reading),
            ("codex", codex, [:], "off", "allowed", .unsure),
            ("codex", codex.map { ($0.scope, $0.route, $0.route == "local_log" ? "allowed" : "unset", true, $0.route == "local_log") }, [:], "off", "allowed", .no),
            ("claude", claude, [login: "unset"], "off", "implicit", .unsure),
            ("claude", claude, [login: "allow"], "off", "implicit", .reading),
        ]
        for (tool, paths, keychain, state, consent, expected) in cases {
            let (controller, _) = make(), name = "\(tool) \(consent ?? "no rows") \(keychain)"
            controller.receiveAcceptedFacts(try facts(paths, keychain: keychain))
            if let consent { controller.receiveAcceptedRows(try rows(tool, consent: consent, state: state)) }
            XCTAssertEqual(controller.quotaDefault(tool), expected, name)
            XCTAssertFalse(controller.isQuotaAllowed(tool), name)
            XCTAssertEqual(controller.isQuotaReading(tool), expected == .reading, name)
            XCTAssertNotNil(controller.quotaConsentScope(forTool: tool), name)
        }
    }
    private func rows(_ tool: String, consent: String, state: String) throws -> WireRowsSnapshot {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        let capture = "schema/app-cli/captures/WireRowsSnapshot.json"
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent(capture).path) { root.deleteLastPathComponent() }
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent(capture))) as? [String: Any])
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["id"] = tool; row["consent"] = consent; row["state"] = state
        projection["rows"] = [row]; object["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
    }
    func testNothingIsSentWithoutAcceptedFactsOrWhileAnotherRequestRuns() async throws {
        let (controller, engine) = make()
        let early = await controller.allowQuota(forTool: "codex")
        XCTAssertEqual(early, .notSent)
        controller.receiveAcceptedFacts(try facts(codex + claude))
        await engine.holdGrant()
        let first = Task { await controller.allowQuota(forTool: "codex") }
        await engine.waitForGrantStart()
        for tool in ["codex", "claude"] {
            XCTAssertNotNil(controller.quotaConsentScope(forTool: tool), "\(tool) still waits while no second grant can be sent")
        }
        let second = await controller.allowQuota(forTool: "claude")
        XCTAssertEqual(second, .notSent, "a second press waits for the first answer; it is not added to it")
        await engine.finishGrant()
        _ = await first.value
        let grants = await engine.recordedGrants()
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
    }
    /// A press that was refused or not sent is remembered for that tool only, until a later press is saved.
    func testAPressThatWasNotSavedIsRememberedForItsToolUntilItIsAllowed() async throws {
        for error in [EngineClientError.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")), .notReady] {
            let (controller, engine) = make(), name = "\(error)"
            controller.receiveAcceptedFacts(try facts(codex + claude))
            XCTAssertFalse(controller.isQuotaNotSaved("claude"), name)
            await engine.failGrant(error)
            let refused = await controller.allowQuota(forTool: "claude")
            XCTAssertEqual(refused, .rejected, name)
            XCTAssertTrue(controller.isQuotaNotSaved("claude"), name)
            XCTAssertFalse(controller.isQuotaNotSaved("codex"), name)
            // The engine went away and came back: the press is still not saved.
            controller.clearAcceptedPrivateState()
            controller.receiveAcceptedFacts(try facts(codex + claude))
            XCTAssertTrue(controller.isQuotaNotSaved("claude"), name)
            await engine.failGrant(nil)
            let sent = await controller.allowQuota(forTool: "claude")
            XCTAssertEqual(sent, .sent, name)
            XCTAssertFalse(controller.isQuotaNotSaved("claude"), name)
        }
    }
    /// The second press finds another tool's grant on its way: it is not sent, and says so.
    func testAPressThatCannotBeSentIsNotSilent() async throws {
        let (controller, engine) = make()
        controller.receiveAcceptedFacts(try facts(codex + claude))
        await engine.holdGrant()
        let first = Task { await controller.allowQuota(forTool: "codex") }
        await engine.waitForGrantStart()
        let second = await controller.allowQuota(forTool: "claude")
        XCTAssertEqual(second, .notSent)
        XCTAssertTrue(controller.isQuotaNotSaved("claude"))
        await engine.finishGrant()
        _ = await first.value
        XCTAssertFalse(controller.isQuotaNotSaved("codex"))
        // Allowed from another window: nothing is left to say, also when it is revoked later.
        controller.receiveAcceptedFacts(try facts(codex + claude.map { ($0.scope, $0.route, "allowed", $0.detected, $0.defaultCheck) }))
        controller.receiveAcceptedFacts(try facts(codex + claude))
        XCTAssertFalse(controller.isQuotaNotSaved("claude"))
    }
    /// The engine's refusing receipt can come after the request was answered. It names its request, so its tool says it.
    func testARefusalThatComesLateIsSaidOnItsTool() async throws {
        let (controller, engine) = make()
        controller.receiveAcceptedFacts(try facts(codex + claude))
        let sent = await controller.allowQuota(forTool: "claude")
        XCTAssertEqual(sent, .sent)
        XCTAssertFalse(controller.isQuotaNotSaved("claude"))
        let recorded = await engine.recordedGrants(), request = try XCTUnwrap(recorded.first).requestId
        for (id, said) in [("another", false), (request, true)] {
            controller.receiveAcceptedGrant(.init(receipt: try WireConsentReceipt(requestId: id, committed: false, code: .rejected), committedAt: nil,
                delivery: .init(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1), supersededByLaterConsent: false))
            XCTAssertEqual(controller.isQuotaNotSaved("claude"), said, id)
        }
        XCTAssertFalse(controller.isQuotaNotSaved("codex"))
    }
}
