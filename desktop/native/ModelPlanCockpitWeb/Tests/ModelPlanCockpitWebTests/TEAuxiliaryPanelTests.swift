// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanCockpitWeb

/// #2976: what the first-run page may ask of the app. It names one tool in every consent request.
@MainActor final class TEAuxiliaryPanelTests: XCTestCase {
    private func intent(_ json: String, _ kind: TEAuxiliaryPanel.Kind) throws -> TEAuxiliaryPanel.Intent? {
        TEAuxiliaryPanel.intent(try JSONDecoder().decode(TEAuxiliaryPanel.Request.self, from: Data(json.utf8)), kind: kind)
    }
    func testTheFirstRunPageAllowsOneNamedToolAndNothingWider() throws {
        XCTAssertEqual(try intent(#"{"action":"manage","key":"codex","value":"allow"}"#, .firstRun), .manage(tool: "codex", action: "allow"))
        XCTAssertEqual(try intent(#"{"action":"manage","key":"kiro","value":"update"}"#, .firstRun), .manage(tool: "kiro", action: "update"))
        XCTAssertEqual(try intent(#"{"action":"firstRunSubscriptions"}"#, .firstRun), .subscriptions)
        XCTAssertEqual(try intent(#"{"action":"firstRunRetry"}"#, .firstRun), .retryEngine)
        for refused in [#"{"action":"firstRunRetry","key":"codex"}"#, #"{"action":"manage","value":"allow"}"#, #"{"action":"allowAll"}"#, #"{"action":"manage","key":"codex","value":"remove"}"#,
                        #"{"action":"manage","key":"codex","value":"key"}"#, #"{"action":"move","key":"codex","value":"kiro"}"#] {
            XCTAssertNil(try intent(refused, .firstRun), refused)
        }
    }
    func testSubscriptionsKeepsItsOwnRequests() throws {
        XCTAssertEqual(try intent(#"{"action":"manage","key":"codex","value":"remove"}"#, .subscriptions), .manage(tool: "codex", action: "remove"))
        XCTAssertEqual(try intent(#"{"action":"move","key":"codex","value":"kiro"}"#, .subscriptions), .move(tool: "codex", target: "kiro"))
        XCTAssertNil(try intent(#"{"action":"firstRunSubscriptions"}"#, .subscriptions))
        XCTAssertNil(try intent(#"{"action":"firstRunRetry"}"#, .subscriptions))
    }
    func testEachWindowLoadsItsOwnPage() {
        XCTAssertEqual(TEAuxiliaryPanel.page(.firstRun), "first-run")
        XCTAssertEqual(TEAuxiliaryPanel.page(.subscriptions), "subscriptions")
    }
}
