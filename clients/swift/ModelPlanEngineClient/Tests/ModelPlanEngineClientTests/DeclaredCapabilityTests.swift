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

    /// P2-54: the pasted keys' vault is its own opt-in; it never opens the other tools' saved logins.
    func testTheKeyVaultIsDeclaredOnItsOwnAndNamesOnlyItsOwnScopes() throws {
        let vault = ProcessEngineClient.declaredCapabilities(withCredentials: false, withReaderKeys: true)
        XCTAssertTrue(vault.contains("readerKeyVaultV1")); XCTAssertFalse(vault.contains("credentials"))
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains("readerKeyVaultV1"))
        func own(_ provider: String, _ scope: String) throws -> Bool {
            ProcessEngineClient.isOwnKey(try .init(operationId: "op", provider: provider, scope: scope, interactive: false))
        }
        XCTAssertTrue(try own("zai", "zai.account_usage.api_key"))
        XCTAssertTrue(try own("opencodego", "opencodego.account_usage.api_key"))
        XCTAssertFalse(try own("zai", "zai.account_usage.saved_login"))
        XCTAssertFalse(try own("zai", "opencodego.account_usage.api_key"))
        XCTAssertFalse(try own("claude", "claude.account_usage.saved_login"))
    }

    func testDeclaredCapabilitiesHaveNoDuplicates() {
        let list = ProcessEngineClient.declaredCapabilities(withCredentials: true, withReaderKeys: true)
        XCTAssertEqual(list.count, Set(list).count)
    }
}
