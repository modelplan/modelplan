// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// b8-owner-30: ZCode's tab showed no usage. Its local-history path (zai.local_history) is the only source of the tab and
/// the 7/30-day views, yet a ZCode row that reads through its key showed On and gave no way to grant the history path;
/// the path itself was titled "Z.ai", which the owner did not recognise as ZCode.
@MainActor final class ZCodeHistoryOfferTests: XCTestCase {
    private typealias Path = (scope: String, tool: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    private func controller() -> ScopeConsentController {
        ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        }))
    }
    private func facts(_ paths: [Path]) throws -> WireConsentFacts {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures/WireConsentFacts.json").path) { root.deleteLastPathComponent() }
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireConsentFacts.json"))) as? [String: Any])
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

    func testAReadingToolWithAnUndecidedHistoryPathOffersJustThatPath() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts([
            ("zai.local_history", "zai", "local_log", "unset", true, true),
            ("zai.account_usage.api_key", "zai", "api_key_api", "allowed", true, true),
        ]))
        XCTAssertEqual(controller.undecidedHistoryScope(forTool: "zai")?.scope, "zai.local_history")
        XCTAssertNotNil(controller.requestAllowHistory(forTool: "zai"))
        guard case .confirmation(let value) = controller.phase else { return XCTFail("the offer asks to confirm") }
        XCTAssertEqual(value.intent.allowIDs, ["zai.local_history"], "only the history path is allowed, never the key path again")
        XCTAssertTrue(value.intent.denyIDs.isEmpty)
    }

    func testNoOfferOnceDecidedOrWhenTheToolIsNotReading() throws {
        let controller = controller()
        for state in ["allowed", "denied"] {
            controller.receiveAcceptedFacts(try facts([
                ("zai.local_history", "zai", "local_log", state, true, true),
                ("zai.account_usage.api_key", "zai", "api_key_api", "allowed", true, true),
            ]))
            XCTAssertNil(controller.undecidedHistoryScope(forTool: "zai"), "\(state): a decided path is never offered again")
        }
        controller.receiveAcceptedFacts(try facts([
            ("zai.local_history", "zai", "local_log", "unset", true, false),
            ("zai.account_usage.api_key", "zai", "api_key_api", "denied", true, false),
        ]))
        XCTAssertNil(controller.undecidedHistoryScope(forTool: "zai"), "a tool the user switched off is not nagged")
        XCTAssertNil(controller.requestAllowHistory(forTool: "zai"))
    }

    func testAntigravityHistoryUndecidedDespiteDefaultCheck() throws {
        let controller = controller()
        let id = "antigravity.local_history"
        controller.receiveAcceptedFacts(try facts([
            (id, "antigravity", "local_log", "unset", true, true),
            ("antigravity.runtime_usage", "antigravity", "runtime_rpc", "allowed", true, true),
        ]))
        XCTAssertFalse(controller.isReading(id))
        XCTAssertEqual(controller.undecidedHistoryScope(forTool: "antigravity")?.scope, id)
        let confirmation = try XCTUnwrap(controller.requestAllowHistory(forTool: "antigravity"))
        XCTAssertEqual(confirmation.intent.allowIDs, [id])
    }

    func testZCodeHistoryPathIsTitledWithZCodesName() throws {
        XCTAssertEqual(SettingsScopeConsentView.scopeTitleName(forTool: "zai"), "ZCode")
    }

    /// #3135: a permission is headed by its tool's name. Every tool with a scope in the catalogue has one.
    func testEveryToolThatCanHaveAPermissionIsHeadedByName() {
        let tools = Set(GeneratedProviders.catalogue.scopes.flatMap { [$0.owner, String($0.id.prefix { $0 != "." })] })
        XCTAssertTrue(tools.isSuperset(of: ["deepseek", "opencodego", "opencode", "zai"]), "\(tools)")
        for tool in tools {
            let name = SettingsScopeConsentView.scopeTitleName(forTool: tool)
            XCTAssertNotNil(name, "\(tool) is headed Other tool")
            XCTAssertNotEqual(name, "Other tool", tool)
        }
        XCTAssertEqual(SettingsScopeConsentView.scopeTitleName(forTool: "deepseek"), "DeepSeek API")
        XCTAssertEqual(SettingsScopeConsentView.scopeTitleName(forTool: "opencodego"), "OpenCode Go")
    }
}
