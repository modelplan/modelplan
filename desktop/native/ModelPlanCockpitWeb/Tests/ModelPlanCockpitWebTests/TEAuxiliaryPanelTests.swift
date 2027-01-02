// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanCockpitWeb

/// #2976: what the first-run page may ask of the app. It names one tool in every consent request.
@MainActor final class TEAuxiliaryPanelTests: XCTestCase {
    private func intent(_ json: String) throws -> TEAuxiliaryPanel.Intent? {
        TEAuxiliaryPanel.intent(try JSONDecoder().decode(TEAuxiliaryPanel.Request.self, from: Data(json.utf8)))
    }
    func testTheFirstRunPageAllowsOneNamedToolAndNothingWider() throws {
        XCTAssertEqual(try intent(#"{"action":"manage","key":"codex","value":"allow"}"#), .manage(tool: "codex", action: "allow"))
        XCTAssertEqual(try intent(#"{"action":"manage","key":"kiro","value":"update"}"#), .manage(tool: "kiro", action: "update"))
        XCTAssertEqual(try intent(#"{"action":"firstRunSubscriptions"}"#), .subscriptions)
        XCTAssertEqual(try intent(#"{"action":"firstRunRetry"}"#), .retryEngine)
        XCTAssertEqual(try intent(#"{"action":"firstRunDeck"}"#), .openDeck)
        XCTAssertEqual(try intent(#"{"action":"firstRunPlugin","key":"claude-code","value":"confirm"}"#),
                       .plugin(tool: "claude-code", step: "confirm"))
        for refused in [#"{"action":"firstRunDeck","key":"codex"}"#, #"{"action":"firstRunPlugin","key":"kiro","value":"install"}"#,
                        #"{"action":"firstRunPlugin","key":"codex","value":"run"}"#, #"{"action":"firstRunPlugin","key":"codex"}"#] {
            XCTAssertNil(try intent(refused), refused)
        }
        for refused in [#"{"action":"firstRunRetry","key":"codex"}"#, #"{"action":"manage","value":"allow"}"#, #"{"action":"allowAll"}"#, #"{"action":"manage","key":"codex","value":"remove"}"#,
                        #"{"action":"manage","key":"codex","value":"key"}"#, #"{"action":"move","key":"codex","value":"kiro"}"#] {
            XCTAssertNil(try intent(refused), refused)
        }
    }
}
