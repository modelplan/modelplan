// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class SettingsSkinTests: XCTestCase {
    func testOnlyTEChoicesAreAvailableAndLegacyPreferencesMigrate() throws {
        XCTAssertEqual(SettingsSkin.allCases.map(\.rawValue), ["teSystem", "teSilver", "teBlack"])
        XCTAssertEqual(SettingsPreferences().skin, .teSystem)
        for json in ["{}", #"{"skin":"graphite"}"#, #"{"skin":"grey"}"#] {
            let prefs = try JSONDecoder().decode(SettingsPreferences.self, from: Data(json.utf8))
            XCTAssertEqual(prefs.skin, .teSystem)
            XCTAssertEqual(EffectiveSettings(prefs, environment: SettingsEnvironment()).skin, .teSystem)
        }
        XCTAssertThrowsError(try JSONDecoder().decode(SettingsPreferences.self, from: Data(#"{"skin":"slate"}"#.utf8)))
        for bad in ["", "graphite", "grey", "Grey", "slate", "true"] {
            XCTAssertThrowsError(try SettingsB20Edit(key: .skin, value: bad), bad)
        }
    }

    func testD709TheAppearancePaneOmitsSkinButDecodesExistingPreferences() throws {
        XCTAssertFalse(Settings65Homes.appearance.keys.contains(.skin))
        XCTAssertNoThrow(try SettingsStructure(panes: SettingsStructure.task65.panes))
        XCTAssertTrue(Settings65Homes.appearance.keys.contains(.motion))
    }

    func testD700TEChoicesRoundTripAndAreLocalized() throws {
        XCTAssertTrue(SettingsB20Edit.keys.contains(.skin))
        for skin in SettingsSkin.allCases {
            var prefs = SettingsPreferences()
            try SettingsB20Edit(key: .skin, value: skin.rawValue).apply(to: &prefs)
            XCTAssertEqual(prefs.theme, SettingsPreferences().theme)
            XCTAssertEqual(prefs.size, SettingsPreferences().size)
            let saved = try JSONDecoder().decode(SettingsPreferences.self, from: JSONEncoder().encode(prefs))
            XCTAssertEqual(saved.skin, skin)
            for language in [SettingsLanguage.english, .chinese] {
                XCTAssertNotEqual(SettingsWords.option(skin.rawValue, key: .skin, language: language), skin.rawValue)
            }
        }
    }

    @MainActor func testD709SettingsDoesNotExposeASkinPickerEvenWithASavedTEPreference() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("settings.json"))
        let saved = try await store.update { $0.skin = .teSilver }
        let editor = SettingsEditor(store: store)
        await editor.reload()
        let rows = try SettingsCatalogue.rows(preferences: saved.preferences, context: editor.context, pane: .appearance)
        XCTAssertFalse(rows.contains { $0.key == .skin })
        do {
            _ = try await editor.commit(.skin(.teBlack))
            XCTFail("An unavailable finish was accepted by the community editor")
        } catch SettingsEditorError.actionUnavailable {}
        let after = await store.snapshot()
        XCTAssertEqual(after.preferences.skin, .teSilver, "An edition fallback preserves the saved official choice")
    }
}
