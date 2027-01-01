// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanCockpitWeb

final class V2BridgeContractTests: XCTestCase {
    let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")
    let capabilities = ["appearanceUpdates", "shellState", "shellActions"]
    func state() throws -> CockpitBridgeState {
        CockpitBridgeState(context: try .init(sessionID: UUID(), storeEpoch: "synthetic-v2", generation: 1))
    }
    func encode(_ value: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    }
    func receipt(_ load: String, version: Int? = 2, capabilities: [String]? = ["appearanceUpdates", "shellState", "shellActions"]) throws -> [String: Any] {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        object["shell"] = nil; object["appearance"] = nil; object["redBelow"] = nil; object["yellowBelow"] = nil; object["showUsedPercent"] = nil; object["showAllModels"] = nil; object["skin"] = nil; object["type"] = "ready"; object["sequence"] = "1"
        object["appearanceVersion"] = version; object["capabilities"] = capabilities
        return object
    }
    func testFrozenLoadIncludesInitialClosedShellAndNativeTier() throws {
        let value = try state()
        let raw = try value.load(.init(theme: .night, locale: .en, profile: .full, reduceMotion: true, reduceTransparency: true, shutterClosed: true, detached: true), shell: .init(closed: true, attached: false, forcedClosed: true, tier: .tall))
        let load = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        XCTAssertEqual(load["version"] as? Int, 2)
        let appearance = try XCTUnwrap(load["appearance"] as? [String: Any])
        XCTAssertEqual(Set(appearance.keys), ["theme","locale","reduceMotion","reduceTransparency","showProjectNames"])
        let shell = try XCTUnwrap(load["shell"] as? [String: Any])
        XCTAssertEqual(Set(shell.keys), ["profile", "attached", "forcedClosed", "tier", "scope", "range", "refreshing", "busy"])
        XCTAssertEqual(shell["range"] as? String, "7d", "CKP-SHELL-50: the load carries the app's range (a fresh profile is at 7d)")
        XCTAssertEqual(shell["profile"] as? String, "closed")
        XCTAssertEqual(shell["tier"] as? String, "tall", "D444: one layout")
        XCTAssertEqual(shell["forcedClosed"] as? Bool, true)
        XCTAssertEqual(shell["attached"] as? Bool, false)
    }
    /// CKP-ENG-23 / SET-9-10: the Settings remaining/used choice is a top-level boolean on load and on every appearance update.
    func testUsedPercentChoiceIsEncodedOnLoadAndEachAppearanceUpdate() throws {
        for used in [false, true] {
            let value = try state()
            let load = try value.load(.init(theme: .night, locale: .en, profile: .full, showUsedPercent: used), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
            XCTAssertEqual(body["showUsedPercent"] as? Bool, used)
            XCTAssertNil((body["appearance"] as? [String: Any])?["showUsedPercent"], "The flag is not part of the strict appearance object")
            _ = try value.accept(encode(receipt(load)), source: source)
            let update = try value.setAppearance(.init(theme: .night, locale: .en, profile: .full, showUsedPercent: !used))
            let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
            XCTAssertEqual(message["showUsedPercent"] as? Bool, !used)
        }
        XCTAssertFalse(CockpitAppearance(theme: .night, locale: .en, profile: .full).showUsedPercent, "Default is remaining")
    }
    /// D135 / SET-9-30: the Settings "Show all models" choice is a top-level boolean on load and on every appearance update.
    func testShowAllModelsChoiceIsEncodedOnLoadAndEachAppearanceUpdate() throws {
        for all in [false, true] {
            let value = try state()
            let load = try value.load(.init(theme: .night, locale: .en, profile: .full, showAllModels: all), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
            XCTAssertEqual(body["showAllModels"] as? Bool, all)
            XCTAssertNil((body["appearance"] as? [String: Any])?["showAllModels"], "The flag is not part of the strict appearance object")
            _ = try value.accept(encode(receipt(load)), source: source)
            let update = try value.setAppearance(.init(theme: .night, locale: .en, profile: .full, showAllModels: !all))
            let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
            XCTAssertEqual(message["showAllModels"] as? Bool, !all)
        }
        XCTAssertFalse(CockpitAppearance(theme: .night, locale: .en, profile: .full).showAllModels, "Default is the own-plan set")
    }
    /// D604: graphite is the page's default, so the wire names only grey; an absent field means graphite and is never sent inside the strict appearance object.
    func testSkinIsNamedOnLoadAndEachAppearanceUpdateOnlyForGrey() throws {
        XCTAssertEqual(CockpitAppearance(theme: .night, locale: .en, profile: .full).skin, .graphite)
        for skin in [CockpitAppearance.Skin.graphite, .grey] {
            let value = try state()
            let load = try value.load(.init(theme: .night, locale: .en, profile: .full, skin: skin), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
            XCTAssertEqual(body["skin"] as? String, skin == .grey ? "grey" : nil)
            XCTAssertNil((body["appearance"] as? [String: Any])?["skin"], "The colourway is not part of the strict appearance object")
            _ = try value.accept(encode(receipt(load)), source: source)
            for next in [CockpitAppearance.Skin.grey, .graphite] {
                let update = try value.setAppearance(.init(theme: .night, locale: .en, profile: .full, skin: next))
                let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
                XCTAssertEqual(message["skin"] as? String, next == .grey ? "grey" : nil)
                XCTAssertEqual(message["theme"] as? String, "night")
            }
        }
    }
    func testCommittedThresholdIsEncodedOnLoadAndEachAppearanceUpdate() throws {
        for threshold in [10, 15, 20, 25, 30, 40] {
            let value = try state()
            let load = try value.load(.init(theme: .night, locale: .en, profile: .full, redBelow: threshold), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
            XCTAssertEqual(body["redBelow"] as? Int, threshold)
            _ = try value.accept(encode(receipt(load)), source: source)
            let next = threshold == 10 ? 40 : 10
            let update = try value.setAppearance(.init(theme: .night, locale: .en, profile: .full, redBelow: next))
            let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
            XCTAssertEqual(message["redBelow"] as? Int, next)
        }
        for threshold: Int? in [nil, 0, 16, 17, 100] {
            XCTAssertEqual(CockpitAppearance(theme: .night, locale: .en, profile: .full, redBelow: threshold).redBelow, 25)
        }
    }
    func testRequiresVersionTwoAndAllThreeCapabilitiesBeforeAnyQuery() throws {
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        XCTAssertEqual(try value.accept(encode(receipt(load)), source: source), .ready)
        XCTAssertNotNil(value.queryTicket)
    }
    func testVersionOneEnvelopeCannotClaimVersionTwoCapabilities() throws {
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var legacy = try receipt(load); legacy["version"] = 1
        XCTAssertThrowsError(try value.accept(encode(legacy), source: source))
        XCTAssertFalse(value.ready); XCTAssertNil(value.queryTicket)
    }
    func testLegacyReadyMustStayBlockedInsteadOfReadOnlyFallback() throws {
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        XCTAssertThrowsError(try value.accept(encode(receipt(load, version: nil, capabilities: nil)), source: source))
        XCTAssertFalse(value.ready); XCTAssertNil(value.queryTicket)
    }
    func testMissingDuplicateUnknownAndOverlongCapabilitiesFailClosed() throws {
        for capabilities in [["appearanceUpdates", "shellState"], ["appearanceUpdates", "shellState", "shellState"], ["appearanceUpdates", "shellState", "unknown"], ["appearanceUpdates", "shellState", "shellActions", "extra"]] {
            let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            XCTAssertThrowsError(try value.accept(encode(receipt(load, capabilities: capabilities)), source: source))
            XCTAssertNil(value.queryTicket)
        }
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var old = try receipt(load); old["appearanceVersion"] = 1
        XCTAssertThrowsError(try value.accept(encode(old), source: source))
        XCTAssertNil(value.queryTicket)
    }
    func testCapabilityArrayIsTheOnlyBoundedContainerAndDuplicateKeysStillFail() throws {
        XCTAssertThrowsError(try FlatReply.parse("{\"capabilities\":[[\"shellActions\"]]}"))
        XCTAssertThrowsError(try FlatReply.parse("{\"other\":[\"shellActions\"]}"))
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        let raw = try encode(receipt(load))
        XCTAssertThrowsError(try value.accept("{\"appearanceVersion\":2," + raw.dropFirst(), source: source))
        XCTAssertNil(value.queryTicket)
    }
    func testAppearanceAndShellHaveSeparateExactFieldsAndKeepQueryIdentity() throws {
        let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        _ = try value.accept(encode(receipt(load)), source: source)
        XCTAssertEqual(value.appearanceVersion, 2)
        XCTAssertEqual(value.readyCapabilities, Set(capabilities))
        let ticket = value.queryTicket
        let header: Set<String> = ["version","pageId","requestId","sessionId","storeEpoch","generation","viewRevision","sequence","type"]
        let appearanceRaw = try value.setAppearance(.init(theme: .night, locale: .zhCN, profile: .full, reduceMotion: true, reduceTransparency: true, showProjectNames: false))
        let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(appearanceRaw.utf8)) as? [String: Any])
        XCTAssertEqual(Set(appearance.keys), header.union(["theme","locale","reduceMotion","reduceTransparency","showProjectNames","redBelow","yellowBelow","showUsedPercent","showAllModels"]))
        XCTAssertEqual(appearance["type"] as? String, "appearance")
        XCTAssertEqual(appearance["reduceTransparency"] as? Bool, true)
        XCTAssertEqual(appearance["showProjectNames"] as? Bool, false)
        let shellRaw = try value.setShell(.init(closed: false, attached: true, forcedClosed: true, tier: .tall))
        let shell = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(shellRaw.utf8)) as? [String: Any])
        XCTAssertEqual(Set(shell.keys), header.union(["profile","attached","forcedClosed","tier","scope","range","refreshing","busy"]))
        XCTAssertEqual(shell["profile"] as? String, "closed")
        XCTAssertEqual(shell["tier"] as? String, "tall", "D444: one layout")
        XCTAssertEqual(shell["version"] as? Int, 2)
        XCTAssertEqual(ticket, value.queryTicket)
        _ = try value.clear()
        XCTAssertThrowsError(try value.setShell(.init(closed: false, attached: true, forcedClosed: false, tier: .tall)))
    }
    func testOnlyContractShellActionsAreAdmittedAndVisibilityStillGatesThem() throws {
        let actions: [(String, CockpitIntent)] = [("close",.close),("detach",.detach),("putBack",.putBack)]
        for (action, expected) in actions {
            let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            _ = try value.accept(encode(receipt(load)), source: source)
            var object = try receipt(load, version: nil, capabilities: nil)
            object["type"] = "action"; object["action"] = action; object["sequence"] = "2"; object["requestId"] = UUID().uuidString
            XCTAssertThrowsError(try value.accept(encode(object), source: source))
            _ = try value.setVisibility(.init(visible: true, occluded: false, key: true))
            XCTAssertEqual(try value.accept(encode(object), source: source), .action(expected))
        }
        for action in ["toggleAttachment","toggleShutter","shutterToggle","navigate"] {
            let value = try state(), load = try value.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            _ = try value.accept(encode(receipt(load)), source: source)
            _ = try value.setVisibility(.init(visible: true, occluded: false, key: true))
            var object = try receipt(load, version: nil, capabilities: nil)
            object["type"] = "action"; object["action"] = action; object["sequence"] = "2"; object["requestId"] = UUID().uuidString
            XCTAssertThrowsError(try value.accept(encode(object), source: source))
        }
    }
    func testManagedQuotaLocationsAreDisclosedWithoutAdmittingADeckGrant() throws {
        let value = try state()
        let load = try value.load(.init(theme: .night, locale: .en, profile: .full),
                                  shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        _ = try value.accept(encode(receipt(load)), source: source)
        let raw = try value.detected([.init(id: "codex", name: "Codex", detected: true, quotaLocations: ["saved-login", "runtime"])])
        let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        let tool = try XCTUnwrap((message["tools"] as? [[String: Any]])?.first)
        XCTAssertEqual(tool["quotaLocations"] as? [String], ["saved-login", "runtime"])
        XCTAssertNil(tool["quotaSources"])
        XCTAssertFalse(value.stillDisclosesDeckQuota(forTool: "codex", sources: ["runtime"]))
        XCTAssertThrowsError(try value.detected([.init(id: "codex", name: "Codex", detected: true,
                                                        quotaLocations: ["/Users/synthetic/private.json"])]))
    }

    func testDeckConsentRejectsBulkAndRequiresExactlyTheDisclosedSources() throws {
        let value = try state()
        let load = try value.load(.init(theme: .night, locale: .en, profile: .full),
                                  shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        _ = try value.accept(encode(receipt(load)), source: source)
        _ = try value.setVisibility(.init(visible: true, occluded: false, key: true))
        _ = try value.detected([
            .init(id: "codex", name: "Codex", detected: true, quotaSources: ["runtime"]),
            .init(id: "claude", name: "Claude Code", detected: true, quotaSources: ["status"]),
        ])
        var action = try receipt(load, version: nil, capabilities: nil)
        action["type"] = "action"
        action["action"] = "deckConsent"
        action["sequence"] = "2"
        action["requestId"] = UUID().uuidString
        action["key"] = "all"
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["sources"] = ["runtime", "status"]
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["key"] = "claude"
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["sources"] = ["status", "runtime", "status"]
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["sources"] = ["status", "status"]
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["sources"] = ["runtime"]
        XCTAssertThrowsError(try value.accept(encode(action), source: source, admitsDeckConsent: true))
        action["sources"] = ["status"]
        XCTAssertEqual(try value.accept(encode(action), source: source, admitsDeckConsent: true),
                       .action(.deckConsent(tool: "claude", sources: ["status"])))
        XCTAssertTrue(value.stillDisclosesDeckQuota(forTool: "claude", sources: ["status"]))
        _ = try value.detected([.init(id: "claude", name: "Claude Code", detected: true, quotaSources: ["runtime"])])
        XCTAssertFalse(value.stillDisclosesDeckQuota(forTool: "claude", sources: ["status"]))
    }

    func testModelsTeachingUsesTwoIndependentFlagsAndActivePageActions() throws {
        let value = try state()
        let load = try value.load(.init(theme: .night, locale: .en, profile: .full, skin: .teBlack, teKnobLearned: true),
                                  shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        let appearance = try XCTUnwrap(body["appearance"] as? [String: Any])
        XCTAssertEqual(appearance["teKnobLearned"] as? Bool, true)
        XCTAssertEqual(appearance["te3DLearned"] as? Bool, false)
        _ = try value.accept(encode(receipt(load)), source: source)
        let update = try value.setAppearance(.init(theme: .night, locale: .en, profile: .full, skin: .teBlack, te3DLearned: true))
        let message = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
        XCTAssertEqual(message["teKnobLearned"] as? Bool, false)
        XCTAssertEqual(message["te3DLearned"] as? Bool, true)

        var action = try receipt(load, version: nil, capabilities: nil)
        action["type"] = "action"
        action["action"] = "teLearnKnob"
        action["sequence"] = "2"
        action["requestId"] = UUID().uuidString
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        _ = try value.setVisibility(.init(visible: true, occluded: false, key: true))
        XCTAssertEqual(try value.accept(encode(action), source: source), .action(.teLearnKnob))
        action["action"] = "teLearn3D"
        action["sequence"] = "3"
        action["requestId"] = UUID().uuidString
        action["key"] = "extra"
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        action["key"] = nil
        XCTAssertEqual(try value.accept(encode(action), source: source), .action(.teLearn3D))
    }

    func testD678TapePreviewRequiresAnActivePageAndResetsOnDeactivation() throws {
        let value = try state()
        let load = try value.load(.init(theme: .night, locale: .en, profile: .full),
                                  shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        _ = try value.accept(encode(receipt(load)), source: source)
        var action = try receipt(load, version: nil, capabilities: nil)
        action["type"] = "action"
        action["action"] = "deckTape"
        action["sequence"] = "2"
        action["requestId"] = UUID().uuidString
        action["key"] = "1793804400000"
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        _ = try value.setVisibility(.init(visible: true, occluded: false, key: true))
        action["remaining"] = 100
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        action.removeValue(forKey: "remaining")
        action["key"] = "tomorrow"
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        action["key"] = "1793804400000"
        XCTAssertEqual(try value.accept(encode(action), source: source), .action(.deckTape(Date(timeIntervalSince1970: 1_793_804_400))))
        action["sequence"] = "3"
        action["requestId"] = UUID().uuidString
        _ = try value.setVisibility(.init(visible: true, occluded: false, key: false))
        XCTAssertThrowsError(try value.accept(encode(action), source: source))
        action["key"] = "now"
        XCTAssertEqual(try value.accept(encode(action), source: source), .action(.deckTape(nil)))
    }

}
