// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// Owner reports on build 8 (b8-owner-36..38): a second Mac, ZCode signed in by QR scan, no GLM key.
///  - 36: the Settings row said "ZCode sign-in found; reading it needs your permission · Allow in Settings", and the
///    link only unfolded the path list at the bottom of the pane. The row's button is now the permission itself.
///  - 37: the first-run tick allowed the sign-in without its Keychain choice (D380), so the engine kept waiting and
///    Done read nothing. The tick now sends both; when the sign-in is the route the engine waits on, the tool's own
///    tick and switch stand for it.
///  - 38: a scan-login user was offered the key form; the key entry is now only the row's second choice.
@MainActor final class B8Owner36ZCodeScanLoginTests: XCTestCase {
    private typealias Path = (scope: String, tool: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    private let login = "zai.account_usage.saved_login"
    private func controller() -> ScopeConsentController {
        ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        }).controller
    }
    private func facts(login state: String = "unset", keychain: String = "unset", standard: String = "unset") throws -> WireConsentFacts {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures/WireConsentFacts.json").path) { root.deleteLastPathComponent() }
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireConsentFacts.json"))) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        let paths: [Path] = [
            ("zai.local_history", "zai", "local_log", standard, true, true),
            ("zai.account_usage.api_key", "zai", "api_key_api", standard, true, true),
            (login, "zai", "saved_login_api", state, true, false),
        ]
        object["scopes"] = paths.map { path -> [String: Any] in
            var value = base
            value["scope"] = path.scope; value["tool"] = path.tool; value["route"] = path.route; value["state"] = path.state
            value["detected"] = path.detected; value["retired"] = false; value["defaultCheck"] = path.defaultCheck; value["cleanupPending"] = false
            value.removeValue(forKey: "disabledReason")
            if path.scope == login { value["keychain"] = keychain } else { value.removeValue(forKey: "keychain") }
            return value
        }
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }

    // MARK: b8-owner-36 the Settings row's action is the permission, granted on click

    func testTheZCodeRowActionIsTheSignInPermissionWithTheKeyAsSecondChoice() throws {
        for code in ["consent_required", "consent_denied", "keychain_unset", "keychain_denied"] {
            let fix = try XCTUnwrap(ReaderCauseTable.rowEntry(code: code, tool: "zai", toolName: "ZCode / GLM", keyEntryAvailable: true), code)
            XCTAssertEqual(fix.target, .allowKeychain, "\(code): one click grants the sign-in and its Keychain read (allowKeychain(tool:))")
            XCTAssertEqual(fix.action.chinese, "允许读取", code)
            XCTAssertTrue(fix.alternateKey, "\(code): the key entry stays a second choice")
            XCTAssertFalse(fix.action.chinese.contains("设置"), "\(code): never a bare pointer to Settings")
            let noKeyEntry = try XCTUnwrap(ReaderCauseTable.rowEntry(code: code, tool: "zai", toolName: "ZCode / GLM", keyEntryAvailable: false))
            XCTAssertFalse(noKeyEntry.alternateKey)
        }
        // Other tools keep their own consent step.
        XCTAssertEqual(ReaderCauseTable.rowEntry(code: "consent_required", tool: "kiro", toolName: "Kiro")?.target, .openSettings)
    }
    func testTheSubscriptionsRowCarriesThePermissionButton() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts())
        controller.setRowForTesting("zai", state: .needsConsent, code: "consent_required")
        let model = SubscriptionRowModel.build(subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: controller.settingsTools,
                                               facts: controller.toolRowFacts, isReading: { _ in true }, keyEntryAvailable: true,
                                               name: { SettingsScopeConsentView.toolName($0) })
        let row = try XCTUnwrap(model.all.first { $0.tool == "zai" })
        XCTAssertEqual(row.fix?.target, .allowKeychain)
        XCTAssertEqual(row.fix?.alternateKey, true)
        XCTAssertTrue(row.needsAttention)
    }

    // MARK: b8-owner-37 the first-run tick reads the sign-in

    func testTickingTheScanLoginSendsItsKeychainChoiceWithDone() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts())
        controller.chooseFirstRunOptIn(login, chosen: true)
        let intent = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertTrue(intent.allowIDs.contains(login))
        XCTAssertEqual(intent.keychainIDs, [login], "without the Keychain choice the engine keeps the sign-in waiting (keychain_unset)")
        controller.chooseFirstRunOptIn(login, chosen: false)
        let off = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertFalse(off.allowIDs.contains(login)); XCTAssertTrue(off.keychainIDs.isEmpty)
    }
    func testAnAllowedSignInStillWaitingForItsKeychainChoiceIsCompletedByTheTick() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(login: "allowed"))
        controller.setRowForTesting("zai", state: .needsKeychain, code: "keychain_unset")
        let intent = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertTrue(intent.allowIDs.contains(login), "the engine takes a Keychain allow only for a scope allowed in the same grant")
        XCTAssertEqual(intent.keychainIDs, [login])
    }
    func testWhenTheSignInIsTheRouteTheToolTickStandsForIt() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts())
        XCTAssertFalse(controller.savedLoginIsTheRoute("zai"), "no engine row yet: the sign-in keeps its own box")
        XCTAssertFalse(try XCTUnwrap(controller.firstRunChoiceIntent()).allowIDs.contains(login))
        controller.setRowForTesting("zai", state: .needsConsent, code: "consent_required")
        XCTAssertTrue(controller.savedLoginIsTheRoute("zai"))
        XCTAssertTrue(controller.isFirstRunOptInChosen(login), "the box follows the tool's tick")
        let intent = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertTrue(intent.allowIDs.contains(login)); XCTAssertEqual(intent.keychainIDs, [login])
        controller.chooseFirstRunTool("zai", chosen: false)
        let off = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertFalse(off.allowIDs.contains(login), "an unticked tool reads nothing")
        XCTAssertFalse(off.denyIDs.contains(login), "an untouched, never-allowed sign-in stays as it is")
        // A key that reads (row ok) leaves the sign-in to its own box.
        controller.chooseFirstRunTool("zai", chosen: true)
        controller.setRowForTesting("zai", state: .fresh, code: "ok")
        XCTAssertFalse(controller.savedLoginIsTheRoute("zai"))
        XCTAssertFalse(controller.isFirstRunOptInChosen(login))
    }
    func testTheSettingsSwitchAllowsTheSignInWhenItIsTheRoute() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts())
        controller.setRowForTesting("zai", state: .needsConsent, code: "consent_required")
        let on = try XCTUnwrap(controller.requestToolChoice("zai", on: true))
        XCTAssertTrue(on.intent.allowIDs.contains(login))
        XCTAssertEqual(on.intent.keychainIDs, [login])
        controller.cancelConfirmation()
        controller.setRowForTesting("zai", state: .fresh, code: "ok")
        let keyRoute = try XCTUnwrap(controller.requestToolChoice("zai", on: true))
        XCTAssertFalse(keyRoute.intent.allowIDs.contains(login), "a reading key route never widens to the sign-in")
    }
    // MARK: macrevb-1390-2 a standing refusal is never replaced by the inherited tool tick

    func testUntouchedDonePreservesAStandingKeychainDenial() throws {
        // History allowed, the sign-in allowed with an app-level Keychain denial, first run reopened, Done untouched.
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(login: "allowed", keychain: "deny", standard: "allowed"))
        controller.setRowForTesting("zai", state: .needsKeychain, code: "keychain_denied")
        XCTAssertFalse(controller.savedLoginFollowsTool("zai"))
        let untouched = controller.firstRunChoiceIntent()
        XCTAssertFalse(untouched?.keychainIDs.contains(login) ?? false, "the inherited tick sends no saved-login Keychain grant")
        XCTAssertFalse(untouched?.allowIDs.contains(login) ?? false)
        let on = controller.requestToolChoice("zai", on: true)
        XCTAssertFalse(on?.intent.keychainIDs.contains(login) ?? false, "the tool switch does not replace the denial either")
        controller.cancelConfirmation()
        // Only the sign-in's own deliberate choice replaces it.
        controller.chooseFirstRunOptIn(login, chosen: true)
        let chosen = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertTrue(chosen.allowIDs.contains(login)); XCTAssertEqual(chosen.keychainIDs, [login])
    }
    func testUntouchedDonePreservesADeniedSignInUntilItIsTickedOnPurpose() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(login: "denied", standard: "allowed"))
        controller.setRowForTesting("zai", state: .needsConsent, code: "consent_denied")
        XCTAssertFalse(controller.isFirstRunOptInChosen(login), "a refused sign-in shows unticked")
        let untouched = controller.firstRunChoiceIntent()
        XCTAssertFalse(untouched?.allowIDs.contains(login) ?? false)
        XCTAssertFalse(untouched?.keychainIDs.contains(login) ?? false)
        controller.chooseFirstRunOptIn(login, chosen: true)
        let chosen = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertTrue(chosen.allowIDs.contains(login), "the deliberate tick replaces the refusal")
        XCTAssertEqual(chosen.keychainIDs, [login])
    }

    // MARK: macrevb-1390-3 the compact switch reflects the sign-in permission and withdraws it

    func testTheSwitchIsOnForAnAllowedSignInAndItsPressWithdrawsIt() throws {
        // Standard paths refused, only the sign-in granted (the row's Allow reading button).
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(login: "allowed", keychain: "allow", standard: "denied"))
        controller.setRowForTesting("zai", state: .fresh, code: "not_read_yet")
        XCTAssertTrue(controller.isToolReading("zai"), "the switch shows On while the sign-in may be read")
        let off = try XCTUnwrap(controller.requestToolChoice("zai", on: !controller.isToolReading("zai")))
        XCTAssertTrue(off.intent.denyIDs.contains(login), "the press is the withdrawal")
        XCTAssertFalse(off.intent.allowIDs.contains(login))
        controller.cancelConfirmation()
        controller.receiveAcceptedFacts(try facts(login: "denied", keychain: "allow", standard: "denied"))
        XCTAssertFalse(controller.isToolReading("zai"))
    }
    func testTheRowButtonNeedsTheSignInPath() throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts())
        XCTAssertTrue(controller.canAllowKeychain(tool: "zai"))
        XCTAssertFalse(controller.canAllowKeychain(tool: "kimi"), "no saved-login path for that press to grant")
    }

    /// macrevb-1390-4: the ordinary first-run Done action (`commitFirstRunChoices`, through the real commands' intent check)
    /// delivers the scan-login permission and its Keychain choice to the engine client in one grant. Fails if Done stops
    /// sending either.
    func testFirstRunDoneDeliversTheSignInAndItsKeychainChoiceToTheEngine() async throws {
        let engine = ScopeConsentTestClient()
        let controller = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs,
                      keychain: intent.keychainIDs.isEmpty ? nil : Dictionary(uniqueKeysWithValues: intent.keychainIDs.map { ($0, WireKeychainChoice.allow) }))
        }))
        controller.receiveAcceptedFacts(try facts())
        controller.chooseFirstRunOptIn(login, chosen: true)
        let committed = await controller.commitFirstRunChoices()
        XCTAssertTrue(committed, "Done sent its one grant")
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.count, 1)
        let grant = try XCTUnwrap(sent.first)
        XCTAssertTrue(grant.allow.contains(login), "Done allows the scan login")
        XCTAssertEqual(grant.keychain?[login], .allow, "Done sends the scan login's Keychain choice (D380), or the engine never reads it")
    }
    func testTheOptInLineSaysMacOSMayAskForTheKeychain() {
        XCTAssertTrue(SettingsScopeConsentView.zcodeOptInTitle.chinese.contains("钥匙串"))
        XCTAssertTrue(SettingsScopeConsentView.zcodeOptInTitle.english.contains("Keychain"))
    }
}
