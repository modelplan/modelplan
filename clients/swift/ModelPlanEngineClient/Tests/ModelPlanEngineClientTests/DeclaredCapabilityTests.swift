// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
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

    /// Issue #3494: `projection.resetEvents[].arrivals` reaches only a client that declares it beside `resetEvents`; the
    /// app's reset card and notification, and the cockpit page the app hosts, read the answer.
    func testHandshakeDeclaresResetArrivalsV1() {
        for withCredentials in [false, true] {
            let declared = ProcessEngineClient.declaredCapabilities(withCredentials: withCredentials)
            XCTAssertTrue(declared.contains("resetEvents"))
            XCTAssertTrue(declared.contains("resetArrivalsV1"))
        }
    }

    /// #4205: the Quota page needs the engine's statements, daily readings and past weeks in either login mode.
    func testHandshakeDeclaresQuotaStatementsAndHistory() {
        for withCredentials in [false, true] {
            let declared = ProcessEngineClient.declaredCapabilities(withCredentials: withCredentials)
            for capability in ["quotaDisplayV1", "quotaConclusionV1", "cockpitHistoryV1", "cockpitQuotaDaysV1"] {
                XCTAssertTrue(declared.contains(capability), capability)
            }
        }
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

    /// Issue #2984: another tool's saved login is asked for by its own provider and scope together, and only for the two listed.
    func testASavedLoginIsNamedByItsProviderAndScopeTogether() throws {
        func saved(_ provider: String, _ scope: String) throws -> Bool {
            ProcessEngineClient.isSavedLogin(try .init(operationId: "op", provider: provider, scope: scope, interactive: true))
        }
        XCTAssertTrue(try saved("claude", "claude.account_usage.saved_login"))
        XCTAssertTrue(try saved("zai", "zai.account_usage.saved_login"))
        XCTAssertFalse(try saved("claude", "zai.account_usage.saved_login"))
        XCTAssertFalse(try saved("zai", "claude.account_usage.saved_login"))
        XCTAssertFalse(try saved("zai", "zai.account_usage.api_key"))
        XCTAssertFalse(try saved("codex", "codex.account_usage.saved_login"))
    }

    /// The consent of an own key's scope is enough; another tool's login still needs its own Keychain choice.
    func testOnlyAnOwnKeyIsPermittedWithoutAKeychainChoice() throws {
        func permits(_ provider: String, _ path: String, state: WireConsentState = .allowed, keychain: WireKeychainChoice? = nil, asked: String? = nil) throws -> Bool {
            let scope = provider + "." + path
            return ProcessEngineClient.permits(
                try .init(operationId: "op", provider: provider, scope: asked ?? scope, interactive: false),
                by: try .init(scope: scope, tool: provider, route: .apiKeyApi, detected: true, retired: false, state: state, defaultCheck: true,
                              keychain: keychain, cleanupPending: false))
        }
        for provider in ["zai", "opencodego"] {
            XCTAssertTrue(try permits(provider, "account_usage.api_key"))
            XCTAssertFalse(try permits(provider, "account_usage.api_key", state: .denied))
            XCTAssertFalse(try permits(provider, "account_usage.api_key", state: .unset))
        }
        XCTAssertFalse(try permits("zai", "account_usage.saved_login"))
        XCTAssertFalse(try permits("zai", "account_usage.saved_login", asked: "zai.account_usage.api_key"))
        XCTAssertFalse(try permits("claude", "account_usage.saved_login"))
        XCTAssertFalse(try permits("claude", "account_usage.saved_login", keychain: .deny))
        XCTAssertTrue(try permits("claude", "account_usage.saved_login", keychain: .allow))
    }

    /// Issue #2157: only a client that can answer a credential request declares its temporary outcome.
    func testCredentialRecoveryIsDeclaredWithCredentials() {
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains(ProcessEngineClient.credentialRecovery))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains(ProcessEngineClient.credentialRecovery))
    }

    /// Issue #2984: an engine without the capability rejects the field, so it gets the same grant without it.
    func testAPartialGrantIsAskedForOnlyWhereTheEngineTakesIt() throws {
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: false).contains(ProcessEngineClient.partialGrant))
        let scope = "claude.account_usage.saved_login"
        let grant = try WireConsentGrantParams(requestId: "done", expectStoreEpoch: "epoch", expectGeneration: 3, consentTextVersion: 2,
                                               allow: [scope], deny: ["zai.local_history"], keychain: [scope: .allow], partial: true)
        XCTAssertEqual(try ProcessEngineClient.supported(grant, by: [ProcessEngineClient.partialGrant]).partial, true)
        let whole = try ProcessEngineClient.supported(grant, by: [])
        XCTAssertNil(whole.partial)
        XCTAssertEqual(whole.requestId, "done"); XCTAssertEqual(whole.expectStoreEpoch, "epoch"); XCTAssertEqual(whole.expectGeneration, 3)
        XCTAssertEqual(whole.allow, grant.allow); XCTAssertEqual(whole.deny, grant.deny); XCTAssertEqual(whole.keychain?[scope], .allow)
    }

    /// Issue #4292: only a client with pasted keys declares the outcome, and an engine that does not know it gets the old one.
    func testAnUnfinishedRemovalIsSentOnlyWhereTheEngineTakesIt() throws {
        let name = ProcessEngineClient.keyRemovalUnfinished
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains(name))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true, withReaderKeys: true).contains(name))
        let result = try WireCredentialResult(operationId: "done", outcome: .removalUnfinished)
        XCTAssertEqual(ProcessEngineClient.supported(result, by: [name]).outcome, .removalUnfinished)
        XCTAssertEqual(ProcessEngineClient.supported(result, by: [ProcessEngineClient.keySaveUnconfirmed]).outcome, .interactionRequired)
    }

    func testAnUnconfirmedSaveIsSentOnlyWhereTheEngineTakesIt() throws {
        let name = ProcessEngineClient.keySaveUnconfirmed
        XCTAssertFalse(ProcessEngineClient.declaredCapabilities(withCredentials: true).contains(name))
        XCTAssertTrue(ProcessEngineClient.declaredCapabilities(withCredentials: true, withReaderKeys: true).contains(name))
        let result = try WireCredentialResult(operationId: "done", outcome: .saveUnconfirmed)
        XCTAssertEqual(ProcessEngineClient.supported(result, by: [name]).outcome, .saveUnconfirmed)
        let plain = ProcessEngineClient.supported(result, by: ["readerKeyVaultV1"])
        XCTAssertEqual(plain.outcome, .interactionRequired); XCTAssertEqual(plain.operationId, "done")
        let other = try WireCredentialResult(operationId: "other", outcome: .denied)
        XCTAssertEqual(ProcessEngineClient.supported(other, by: []).outcome, .denied)
    }

    func testDeclaredCapabilitiesHaveNoDuplicates() {
        let list = ProcessEngineClient.declaredCapabilities(withCredentials: true, withReaderKeys: true)
        XCTAssertEqual(list.count, Set(list).count)
    }
}
