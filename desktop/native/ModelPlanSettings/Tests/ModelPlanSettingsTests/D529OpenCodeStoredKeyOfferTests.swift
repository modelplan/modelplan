// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// D529 (owner 2026-12-01, amends D230): when the OpenCode Go key exists only in OpenCode's own store, ModelPlan reads it
/// only after its own consent: asked once on detection (first run's opt-in tick, or the row's offer in Settings), deniable
/// and never offered again after a refusal, withdrawable in Settings > Data & Privacy. The tool switch never allows it.
@MainActor final class D529OpenCodeStoredKeyOfferTests: XCTestCase {
    private typealias Path = (scope: String, tool: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    private let store = "opencodego.account_usage.opencode_store"
    private func controller() -> ScopeConsentController {
        ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        }))
    }
    private func captures(_ name: String) throws -> URL {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures/" + name).path) { root.deleteLastPathComponent() }
        return root.appendingPathComponent("schema/app-cli/captures/" + name)
    }
    private func facts(_ paths: [Path]) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures("WireConsentFacts.json"))) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = paths.map { path -> [String: Any] in
            var value = base
            value["scope"] = path.scope; value["tool"] = path.tool; value["route"] = path.route; value["state"] = path.state
            value["detected"] = path.detected; value["retired"] = false; value["defaultCheck"] = path.defaultCheck; value["cleanupPending"] = false
            value.removeValue(forKey: "keychain"); value.removeValue(forKey: "disabledReason")
            return value
        }
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    /// The engine's OpenCode Go row: installed, key missing.
    private func keyMissingRows() throws -> WireRowsSnapshot {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["id"] = "opencodego"; row["vendorKey"] = "opencodego"; row["name"] = ["en": "OpenCode Go", "zh": "OpenCode Go"]
        row["kind"] = "tool"; row["state"] = "needs_action"; row["consent"] = "implicit"; row["surfaces"] = ["menu", "settings"]
        row["accounts"] = [[String: Any]]()
        row["reason"] = ["code": "key_missing", "text": ["en": "engine text", "zh": "engine text"]]
        row["expiresAt"] = "2099-01-01T00:00:00Z"; row.removeValue(forKey: "stateAfterExpiry"); row.removeValue(forKey: "nextStep")
        projection["rows"] = [row]; json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }
    private func paths(store state: String, detected: Bool = true) -> [Path] {
        [("opencodego.local_history", "opencodego", "local_log", "allowed", true, true),
         ("opencodego.account_usage.api_key", "opencodego", "api_key_api", "allowed", true, false),
         (store, "opencodego", "saved_login_api", state, detected, false)]
    }

    func testTheToolSwitchAndFirstRunDoneNeverAllowTheStoreWithoutItsOwnTick() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths(store: "unset")))
        let tool = try XCTUnwrap(controller.firstRunTools.first { $0.tool == "opencodego" })
        XCTAssertFalse(tool.scopes.contains(store), "the store path is a separate opt-in, not one of the tool's paths")
        XCTAssertEqual(controller.firstRunOptIn(forTool: "opencodego")?.scope, store, "first run asks for it with its own tick")
        XCTAssertFalse(controller.isFirstRunOptInChosen(store), "off until ticked")
        XCTAssertFalse(controller.firstRunChoiceIntent()?.allowIDs.contains(store) ?? false)
        controller.chooseFirstRunOptIn(store, chosen: true)
        XCTAssertTrue(controller.firstRunChoiceIntent()?.allowIDs.contains(store) ?? false, "the tick allows it")
    }

    func testNotOfferedWhenOpenCodeHasNoStoredKey() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths(store: "unset", detected: false)))
        controller.receiveAcceptedRows(try keyMissingRows())
        XCTAssertNil(controller.firstRunOptIn(forTool: "opencodego"))
        XCTAssertNil(controller.openCodeStoredKeyOffer(forTool: "opencodego"))
    }

    func testARowThatCannotReadOffersTheStoreOnceAndADenialIsRemembered() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths(store: "unset")))
        XCTAssertNil(controller.openCodeStoredKeyOffer(forTool: "opencodego"), "a row that reads (no key_missing) is not offered")
        controller.receiveAcceptedRows(try keyMissingRows())
        XCTAssertEqual(controller.openCodeStoredKeyOffer(forTool: "opencodego")?.scope, store)
        XCTAssertNotNil(controller.requestOpenCodeStoredKey(forTool: "opencodego", allow: true))
        guard case .confirmation(let allow) = controller.phase else { return XCTFail("the offer asks to confirm") }
        XCTAssertEqual(allow.intent.allowIDs, [store], "only the store path is allowed, by itself")
        XCTAssertTrue(allow.intent.denyIDs.isEmpty)
        controller.cancelConfirmation()
        XCTAssertNotNil(controller.requestOpenCodeStoredKey(forTool: "opencodego", allow: false))
        guard case .confirmation(let deny) = controller.phase else { return XCTFail("the refusal asks to confirm") }
        XCTAssertEqual(deny.intent.denyIDs, [store]); XCTAssertTrue(deny.intent.allowIDs.isEmpty)
        controller.cancelConfirmation()
        for state in ["allowed", "denied"] {
            controller.receiveAcceptedFacts(try facts(paths(store: state)))
            XCTAssertNil(controller.openCodeStoredKeyOffer(forTool: "opencodego"), "\(state): a decided path is never offered again")
        }
    }

    func testMissingStoreConsentIsActionableWithHistoryGrant() throws {
        let controller = controller()
        let original = try facts(paths(store: "unset"))
        let route = try WireReaderRouteFact(route: "stored-key", scope: store, consent: "unset", presence: "present", admitted: false, reason: "consent_required")
        controller.receiveAcceptedFacts(try WireConsentFacts(readerRoutes: [route], consentTextVersion: original.consentTextVersion, scopes: original.scopes))
        XCTAssertEqual(controller.openCodeStoredKeyOffer(forTool: "opencodego")?.scope, store)
        XCTAssertEqual(controller.requestOpenCodeStoredKey(forTool: "opencodego", allow: true)?.intent.allowIDs, [store])
    }

    func testTheSettingsRowShowsTheOfferAndTheStorePathCanBeWithdrawn() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths(store: "unset")))
        controller.receiveAcceptedRows(try keyMissingRows())
        let view = SettingsScopeConsentView(controller: controller, language: .chinese, compactTools: true)
        let button = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "scope.settings.storedKey.allow.opencodego" } as? NSButton)
        XCTAssertEqual(button.title, "读取 OpenCode 已保存的密钥…")
        XCTAssertNotNil(views(view).first { $0.accessibilityIdentifier() == "scope.settings.storedKey.deny.opencodego" })
        // Withdrawal: an allowed store path is read, and turning it off is a confirmed revoke of just that path.
        controller.receiveAcceptedFacts(try facts(paths(store: "allowed")))
        XCTAssertTrue(controller.isReading(store))
        XCTAssertNotNil(controller.requestRevoke(store))
        guard case .confirmation(let revoke) = controller.phase else { return XCTFail("withdrawal asks to confirm") }
        if case .revoke(let scope) = revoke.intent.mutation { XCTAssertEqual(scope, store) } else { XCTFail("not a revoke") }
    }

    /// macrevb-1388-4: with only the store path allowed the tool reads credentials, so its Settings switch shows On, and the
    /// one confirmed Off refuses the store path too. Turning the tool back On never re-allows it (its own opt-in only).
    func testAStoreOnlyToolShowsOnAndOneConfirmedOffRefusesTheStorePath() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts([("opencodego.local_history", "opencodego", "local_log", "denied", true, true),
                                                   ("opencodego.account_usage.api_key", "opencodego", "api_key_api", "denied", true, false),
                                                   (store, "opencodego", "saved_login_api", "allowed", true, false)]))
        XCTAssertTrue(controller.isToolReading("opencodego"), "the stored-key route is active: the switch must not read Off")
        XCTAssertNotNil(controller.requestToolChoice("opencodego", on: !controller.isToolReading("opencodego")))
        guard case .confirmation(let off) = controller.phase else { return XCTFail("Off asks to confirm") }
        XCTAssertTrue(off.intent.denyIDs.contains(store), "the ordinary Off refuses the stored-key route")
        XCTAssertTrue(off.intent.allowIDs.isEmpty)
        controller.cancelConfirmation()
        controller.receiveAcceptedFacts(try facts([("opencodego.local_history", "opencodego", "local_log", "denied", true, true),
                                                   ("opencodego.account_usage.api_key", "opencodego", "api_key_api", "denied", true, false),
                                                   (store, "opencodego", "saved_login_api", "denied", true, false)]))
        XCTAssertFalse(controller.isToolReading("opencodego"))
        XCTAssertNotNil(controller.requestToolChoice("opencodego", on: true))
        guard case .confirmation(let on) = controller.phase else { return XCTFail("On asks to confirm") }
        XCTAssertFalse(on.intent.allowIDs.contains(store), "the tool switch never allows the separate opt-in")
    }

    /// macrevb-1388-4: a refused store path is not presented again when first run is reopened, and Done leaves it refused.
    func testARefusedStorePathIsNotOfferedAgainInFirstRun() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths(store: "denied")))
        controller.receiveAcceptedRows(try keyMissingRows())
        XCTAssertNil(controller.firstRunOptIn(forTool: "opencodego"), "first run does not present a refused path again")
        XCTAssertNil(controller.openCodeStoredKeyOffer(forTool: "opencodego"), "nor does Settings")
        let intent = controller.firstRunChoiceIntent()
        XCTAssertFalse(intent?.allowIDs.contains(store) ?? false)
        XCTAssertFalse(intent?.denyIDs.contains(store) ?? false, "already refused: nothing to send")
    }

    private func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { views($0) } }
}
