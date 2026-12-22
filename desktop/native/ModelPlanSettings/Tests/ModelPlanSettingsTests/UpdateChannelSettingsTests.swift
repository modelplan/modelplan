// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanSettings

/// D531: the update channel is an additive, strict preference and its row only exists with an update service.
@MainActor final class UpdateChannelSettingsTests: XCTestCase {
    func testChannelIsAdditiveStableByDefaultAndStrict() throws {
        let decoder = JSONDecoder()
        XCTAssertEqual(try decoder.decode(SettingsPreferences.self, from: Data("{}".utf8)).updateChannel, .stable)
        XCTAssertEqual(try decoder.decode(SettingsPreferences.self, from: Data(#"{"updateChannel":"beta"}"#.utf8)).updateChannel, .beta)
        for raw in ["null", "1", #""nightly""#, #""Beta""#] {
            XCTAssertThrowsError(try decoder.decode(SettingsPreferences.self, from: Data("{\"updateChannel\":\(raw)}".utf8)))
        }
        var round = SettingsPreferences(); round.updateChannel = .beta
        XCTAssertEqual(try decoder.decode(SettingsPreferences.self, from: JSONEncoder().encode(round)).updateChannel, .beta)
    }

    /// #1393 P1-1: with no saved choice a copy reads the channel its build was packaged for, so a beta build stays on beta.
    func testUnsetChannelFollowsThePackagedChannel() {
        XCTAssertEqual(UpdateChannel.packaged(info: ["ModelPlanUpdateChannel": "beta"]), .beta)
        XCTAssertEqual(UpdateChannel.packaged(info: ["ModelPlanUpdateChannel": "stable"]), .stable)
        XCTAssertEqual(UpdateChannel.packaged(info: ["ModelPlanUpdateChannel": "nightly"]), .stable)
        XCTAssertEqual(UpdateChannel.packaged(info: [:]), .stable)
        XCTAssertEqual(UpdateChannel.packaged(info: nil), .stable)
        let decoded = try? JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertEqual(decoded?.updateChannel, UpdateChannel.installed)    }

    /// SWIFT-01 (invariant: a beta enrollment is only ever dropped by the user's own channel change). A save on a beta
    /// build used to leave `updateChannel` out because it equalled that build's default, so the next stable build read
    /// the missing key as stable and stopped offering betas.
    func testBetaEnrollmentSurvivesASaveOnABetaBuild() throws {
        var betaBuild = SettingsPreferences(); betaBuild.updateChannel = .beta
        var saved = betaBuild; saved.theme = .night
        let written = try SettingsSparseFile.sparse(saved, defaults: betaBuild)
        XCTAssertEqual(written["updateChannel"] as? String, "beta", "a beta enrollment is written even when it is the build default")
        let reread = try JSONDecoder().decode(SettingsPreferences.self, from: JSONSerialization.data(withJSONObject: written))
        XCTAssertEqual(reread.updateChannel, .beta, "the next build, whatever its packaged channel, keeps offering betas")
        var leftBeta = betaBuild; leftBeta.updateChannel = .stable
        XCTAssertEqual(try SettingsSparseFile.sparse(leftBeta, defaults: betaBuild)["updateChannel"] as? String, "stable",
                       "choosing stable on a beta build is stored")
        var stableBuild = SettingsPreferences(); stableBuild.updateChannel = .stable
        XCTAssertNil(try SettingsSparseFile.sparse(stableBuild, defaults: stableBuild)["updateChannel"],
                     "an untouched stable copy stays sparse, so a later beta install follows its packaged channel (#1393 P1-1)")
    }

    /// SWIFT-01 end to end through the canonical document: the encoded file carries the beta enrollment.
    func testCanonicalDocumentKeepsBetaEnrollment() throws {
        var preferences = SettingsPreferences(); preferences.updateChannel = .beta
        let bytes = try FoundationPreferenceFile.Document(settings: preferences, core: .init()).encoded()
        XCTAssertEqual(try FoundationPreferenceFile.Document.decode(bytes).settings.updateChannel, .beta)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        XCTAssertEqual((object["settings"] as? [String: Any])?["updateChannel"] as? String, "beta")
    }

    func testSparkleChannelsOnlyWidenForBeta() {
        XCTAssertEqual(UpdateChannel.stable.sparkleChannels, [])
        XCTAssertEqual(UpdateChannel.beta.sparkleChannels, ["beta"])
    }

    func testEditAppliesOnlyKnownChannels() throws {
        var p = SettingsPreferences()
        try SettingsB21Edit(key: .updateChannel, value: "beta").apply(to: &p, catalogue: [])
        XCTAssertEqual(p.updateChannel, .beta)
        XCTAssertTrue(SettingsB21Edit.keys.contains(.updateChannel))
        XCTAssertThrowsError(try SettingsB21Edit(key: .updateChannel, value: "nightly"))
    }

    func testEditableChannelAppearsInGeneralOnlyWithAnUpdateService() throws {
        var context = SettingsPageContext(); context.configureV1NormalEntry()
        func row() throws -> SettingsRow? {
            try SettingsCatalogue.rows(preferences: .init(), context: context).first { $0.key == .updateChannel }
        }
        XCTAssertNil(try row(), "no update service: no channel picker (D5 builds stay unchanged)")
        context.capabilities.updateServiceAvailable = true
        XCTAssertNil(try row(), "the service must also clear the unavailable reason")
        for key in [SettingKey.automaticUpdates, .updateStatus, .updateChannel] { context.unavailableControls.removeValue(forKey: key) }
        let shown = try XCTUnwrap(try row())
        XCTAssertEqual(shown.paneID, "general")
        XCTAssertEqual(shown.availability, .available)
        XCTAssertEqual(shown.value, .choice("stable", options: ["stable", "beta"]))
        XCTAssertEqual(shown.title.chinese, "更新渠道")
    }
}
