// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// Owner report on internal build 2 (G3-155): ZCode's QR-code sign-in (D369) is a separate opt-in. It is off by default, no
/// tool switch or Select all allows it (b8-owner-37: unless the engine says the sign-in is the route it waits on), and it is
/// never described as unsupported.
@MainActor final class G3155ZCodeSignInOptInTests: XCTestCase {
    private typealias Path = (scope: String, tool: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    private let zcodeLogin = "zai.account_usage.saved_login"
    private func entry() -> ScopeConsentEntry {
        ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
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
    private func tools(zcode: Bool = false) throws -> WireConsentFacts {
        var paths: [Path] = [
            ("codex.local_history", "codex", "local_log", "unset", true, true),
            ("cursor.local_history", "cursor", "local_log", "unset", true, true),
            ("grok.local_history", "grok", "local_log", "unset", true, true),
            ("zai.local_history", "zai", "local_log", "unset", true, true),
            ("zai.account_usage.api_key", "zai", "api_key_api", "unset", true, true),
        ]
        if zcode { paths.append((zcodeLogin, "zai", "saved_login_api", "unset", true, false)) }
        return try facts(paths)
    }

    // MARK: G3-154 / G3-155 ZCode QR-code sign-in

    func testTheZCodeSignInIsOffByDefaultAndTheToolTickNeverAllowsIt() throws {
        let controller = entry().controller
        controller.receiveAcceptedFacts(try tools(zcode: true))
        XCTAssertEqual(controller.firstRunOptIn(forTool: "zai")?.scope, zcodeLogin)
        XCTAssertFalse(controller.firstRunTools.first { $0.tool == "zai" }?.scopes.contains(zcodeLogin) ?? true)
        controller.selectAll()
        XCTAssertFalse(controller.selectedIDs.contains(zcodeLogin), "Select all never includes it")
    }
    /// A layout the reader found nothing readable in says so plainly, not "unsupported".
    func testAnUnreadableSignInNeverSaysUnsupported() {
        XCTAssertTrue(SettingsScopeConsentView.zcodeOptInTitle.chinese.contains("检测到扫码登录 · 勾选后读取本机登录信息查询额度（只读，不上传）"))
        let line = SettingsScopeConsentView.blockLine(.unsupportedLogin, tool: "zai")
        XCTAssertFalse(line.chinese.contains("暂不支持"))
        XCTAssertFalse(line.english.lowercased().contains("unsupported"))
    }
    func testNoZCodeSignInFoundOffersNoOptIn() throws {
        let controller = entry().controller
        controller.receiveAcceptedFacts(try tools(zcode: false))
        XCTAssertNil(controller.firstRunOptIn(forTool: "zai"))
    }
}
