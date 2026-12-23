// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanEngineClient

final class DeclaredCapabilityTests: XCTestCase {
    /// The server attaches `rows.Account.Today` only when the client declares `accountTodayV1`; without it the
    /// widget and cockpit today row stayed at "-- · -- t/s" in every build (build 14c bad case).
    func testHandshakeDeclaresAccountTodayV1() {
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains("accountTodayV1"))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains("accountTodayV1"))
    }

    /// P2-38: the server sends `projection.unread` (the menu-bar dot's only source) only to a client that declares it.
    func testHandshakeDeclaresUnreadRecordsV1() {
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains("unreadRecordsV1"))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains("unreadRecordsV1"))
    }

    func testCredentialsAreDeclaredOnlyWithACredentialAgent() {
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains("credentials"))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains("credentials"))
    }

    /// Issue #2157: only a client that can answer a credential request declares its temporary outcome.
    func testCredentialRecoveryIsDeclaredWithCredentials() {
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains(ProcessEngineClient.credentialRecovery))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains(ProcessEngineClient.credentialRecovery))
    }

    func testDeclaredCapabilitiesHaveNoDuplicates() {
        let list = ProcessEngineClient.declaredCapabilities(withCredentials: true)
        XCTAssertEqual(list.count, Set(list).count)
    }
}
