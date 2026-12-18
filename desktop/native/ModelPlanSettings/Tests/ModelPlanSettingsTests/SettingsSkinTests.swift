// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// D604 (owner 2026-12-07): two cockpit colourways, deep graphite (default) and the original side-frame grey, chosen in
/// Settings > Appearance.
final class SettingsSkinTests: XCTestCase {
    func testGraphiteIsTheDefaultAndAMissingKeyMeansGraphite() throws {
        XCTAssertEqual(SettingsSkin.allCases.map(\.rawValue), ["graphite", "grey", "teSystem", "teSilver", "teBlack"])
        XCTAssertEqual(SettingsPreferences().skin, .graphite)
        let p = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertEqual(p.skin, .graphite, "a file saved before the colourway existed keeps graphite")
        let grey = try JSONDecoder().decode(SettingsPreferences.self, from: Data(#"{"skin":"grey"}"#.utf8))
        XCTAssertEqual(grey.skin, .grey)
        XCTAssertThrowsError(try JSONDecoder().decode(SettingsPreferences.self, from: Data(#"{"skin":"slate"}"#.utf8)))
    }

    func testTheEditChangesOnlyTheSkinAndRoundTrips() throws {
        var p = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let before = try encoder.encode(p)
        XCTAssertTrue(SettingsB20Edit.keys.contains(.skin))
        try SettingsB20Edit(key: .skin, value: "grey").apply(to: &p)
        XCTAssertEqual(p.skin, .grey)
        XCTAssertEqual(p.theme, SettingsPreferences().theme); XCTAssertEqual(p.size, SettingsPreferences().size)
        let saved = try JSONDecoder().decode(SettingsPreferences.self, from: try encoder.encode(p))
        XCTAssertEqual(saved.skin, .grey)
        try SettingsB20Edit(key: .skin, value: "graphite").apply(to: &p)
        XCTAssertEqual(try encoder.encode(p), before, "the whole document is unchanged after grey then graphite")
        for bad in ["", "Grey", "slate", "true"] { XCTAssertThrowsError(try SettingsB20Edit(key: .skin, value: bad), bad) }
    }

    func testD709TheAppearancePaneOmitsSkinButDecodesExistingPreferences() throws {
        XCTAssertFalse(Settings65Homes.appearance.keys.contains(.skin))
        XCTAssertNoThrow(try SettingsStructure(panes: SettingsStructure.task65.panes))
        XCTAssertTrue(Settings65Homes.appearance.keys.contains(.motion))
        var p = SettingsPreferences()
        XCTAssertEqual(EffectiveSettings(p, environment: SettingsEnvironment()).skin, .graphite)
        p.skin = .grey
        XCTAssertEqual(EffectiveSettings(p, environment: SettingsEnvironment()).skin, .grey)
    }

    func testD700TEChoicesRoundTripAndAreLocalized() throws {
        for skin in [SettingsSkin.teSystem, .teSilver, .teBlack] {
            var prefs = SettingsPreferences()
            try SettingsB20Edit(key: .skin, value: skin.rawValue).apply(to: &prefs)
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

    func testTheChoiceHasBothLabelsInBothLanguages() {
        for language in [SettingsLanguage.english, .chinese] {
            XCTAssertNotEqual(SettingsWords.option("graphite", key: .skin, language: language), "graphite")
            XCTAssertNotEqual(SettingsWords.option("grey", key: .skin, language: language), "grey")
        }
        XCTAssertEqual(SettingsWords.option("graphite", key: .skin, language: .chinese), "深石墨")
        XCTAssertEqual(SettingsWords.option("grey", key: .skin, language: .chinese), "原侧框灰")
    }
}
