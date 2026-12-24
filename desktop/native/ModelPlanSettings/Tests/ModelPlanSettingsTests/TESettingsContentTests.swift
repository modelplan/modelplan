// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanSettings

final class TESettingsContentTests: XCTestCase {
    func testD817LegacySettingsRoundTripWithNewTEContent() throws {
        let legacy = Data(#"{"updateChannel":"beta","dockEdge":"left","dockAlongFraction":0.35,"autoHide":true,"showPercentages":false,"theme":"night","showAllModels":true}"#.utf8)
        var preferences = try JSONDecoder().decode(SettingsPreferences.self, from: legacy)
        let rows = try SettingsCatalogue.rows(preferences: preferences, context: .init(), structure: .te)
        XCTAssertTrue(Set(rows.map(\.key)).isDisjoint(with: SettingsStructure.teRetiredKeys))
        XCTAssertEqual(rows.first { $0.key == .dockEdge }?.value, .choice("left", options: ["left", "right"]))
        XCTAssertEqual(rows.first { $0.key == .showAllModels }?.value, .toggle(true))
        XCTAssertEqual(rows.first { $0.key == .updateChannel }?.paneID, "general")
        XCTAssertEqual(rows.first { $0.key == .teRunLamp }?.value, .choice("breathing", options: ["breathing", "steady"]))
        try TESurfaceEdit(key: .teRunLamp, value: "steady").apply(to: &preferences)
        let bytes = try FoundationPreferenceFile.Document(settings: preferences, core: .init()).encoded()
        let saved = try FoundationPreferenceFile.Document.decode(bytes).settings
        XCTAssertEqual(saved.updateChannel, .beta)
        XCTAssertEqual(saved.dockEdge, .left)
        XCTAssertEqual(saved.dockAlongFraction, 0.35)
        XCTAssertEqual(saved.theme, .night)
        XCTAssertFalse(saved.showPercentages)
        XCTAssertEqual(saved.te.runLamp, .steady)
    }

    func testKeySoundSwitchStaysHiddenUntilSamplesShip() throws {
        var preferences = SettingsPreferences()
        preferences.te.keySounds = true
        let rows = try SettingsCatalogue.rows(preferences: preferences, context: .init(), structure: .te)
        XCTAssertFalse(rows.contains { $0.key == .teKeySounds })
        XCTAssertTrue(rows.contains { $0.key == .teHaptics })
    }

    func testD831RevealDelayIsOnlyShownWithAutoHide() throws {
        var preferences = SettingsPreferences()
        XCTAssertFalse(try SettingsCatalogue.rows(preferences: preferences, context: .init(), structure: .te)
            .contains { $0.key == .reveal })
        preferences.autoHide = true
        XCTAssertTrue(try SettingsCatalogue.rows(preferences: preferences, context: .init(), structure: .te)
            .contains { $0.key == .reveal })
    }
}
