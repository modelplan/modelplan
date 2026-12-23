// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

@MainActor final class DockPlacementTests: XCTestCase {
    func testMissingFieldsAndSavedChoices() throws {
        let missing = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertNil(missing.dockDisplayID); XCTAssertEqual(missing.dockAlongFraction, 0.5)
        XCTAssertFalse(missing.followActiveDisplay)
        var saved = missing
        saved.dockDisplayID = "display-negative-origin"; saved.dockAlongFraction = 0.327
        saved.dockEdge = .left; saved.followActiveDisplay = true
        let restored = try JSONDecoder().decode(SettingsPreferences.self, from: JSONEncoder().encode(saved))
        XCTAssertEqual(restored.dockDisplayID, saved.dockDisplayID)
        XCTAssertEqual(restored.dockAlongFraction, 0.327)
        XCTAssertEqual(restored.dockEdge, .left); XCTAssertTrue(restored.followActiveDisplay)
        for bad in [-0.01, 1.01, .nan, .infinity] {
            saved.dockAlongFraction = bad; XCTAssertThrowsError(try saved.validate())
        }
    }
    func testAFloatingSpotIsSavedAndClearedByAnEdgeChoice() async throws {
        let missing = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertNil(missing.dockFloating); XCTAssertNil(missing.dockFloatingSpot)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("settings.json")
        let editor = SettingsEditor(store: try SettingsStore(url: url))
        await editor.reload()
        func saved() throws -> SettingsPreferences { try XCTUnwrap(editor.snapshot).preferences }
        let spot = SettingsDockFloating(x: 640, ratio: 0.25)
        let float = SettingsB21Edit.dockPlacement(displayID: "external", edge: .bottom, alongFraction: 0.37, floating: spot)
        _ = try await editor.commit(float)
        let store = try SettingsStore(url: url)
        let reopened = await store.snapshot()
        XCTAssertEqual(reopened.preferences.dockFloating, true, "a drop sets the mode")
        XCTAssertEqual(reopened.preferences.dockFloatingSpot, spot)
        _ = try await editor.commit(.dockDisplay("other"))
        XCTAssertEqual(try saved().dockFloatingSpot, spot, "another display keeps the spot")
        _ = try await editor.commit(.dockMode(edge: nil, floating: true))
        XCTAssertEqual(try saved().dockFloatingSpot, spot, "choosing Free float again keeps the spot")
        for docked: SettingsB21Edit in [.dockEdge(.left), .dockPosition(0.5), .dockMode(edge: .right, floating: false),
                                        .dockPlacement(displayID: nil, edge: .right, alongFraction: 0.5)] {
            _ = try await editor.commit(float)
            _ = try await editor.commit(docked)
            XCTAssertNil(try saved().dockFloating)
            XCTAssertNil(try saved().dockFloatingSpot)
        }
        _ = try await editor.commit(.dockMode(edge: nil, floating: true))
        XCTAssertEqual(try saved().dockFloating, true)
        XCTAssertNil(try saved().dockFloatingSpot, "Free float chosen in Settings starts at the saved edge and height")
        for bad in [SettingsDockFloating(x: -1, ratio: 0), .init(x: .nan, ratio: 0), .init(x: 0, ratio: 1.01)] {
            var preferences = SettingsPreferences(); preferences.dockFloatingSpot = bad
            XCTAssertThrowsError(try preferences.validate())
        }
    }
    /// The spot has its own key, so a build that knows only the `dockFloating` flag still reads a file that carries one,
    /// and a file with the flag alone reads as free with no spot.
    func testABuildThatKnowsOnlyTheFlagReadsAFileWithASpot() throws {
        struct FlagOnlyBuild: Decodable { let dockFloating: Bool?; let dockEdge: SettingsDockEdge; let dockAlongFraction: Double }
        var preferences = SettingsPreferences()
        try SettingsB21Edit.dockPlacement(displayID: nil, edge: .bottom, alongFraction: 0.37,
                                          floating: .init(x: 640, ratio: 0.25)).apply(to: &preferences, catalogue: [])
        let bytes = try FoundationPreferenceFile.Document(settings: preferences, core: .init()).encoded()
        let file = try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        let values = try XCTUnwrap(file["settings"] as? [String: Any])
        XCTAssertNotNil(values["dockFloatingSpot"])
        let older = try JSONDecoder().decode(FlagOnlyBuild.self, from: JSONSerialization.data(withJSONObject: values))
        XCTAssertEqual(older.dockFloating, true)
        XCTAssertEqual(older.dockEdge, .bottom)
        XCTAssertEqual(older.dockAlongFraction, 0.37)
        let flagOnly = try JSONDecoder().decode(SettingsPreferences.self, from: Data(#"{"dockFloating":true}"#.utf8))
        XCTAssertEqual(flagOnly.dockFloating, true)
        XCTAssertNil(flagOnly.dockFloatingSpot)
    }
    /// A floating widget never auto-collapses, so the row is off and says why; it returns once docked.
    /// Fails before: the row stayed enabled while floating.
    func testTheAutoCollapseRowIsOffWhileTheWidgetFloats() throws {
        var context = SettingsPageContext()
        func row(floating: Bool, _ structure: SettingsStructure) throws -> SettingsRow {
            context.dockPlacementObservation = try .init(displayID: "screen", edge: .right, alongFraction: 0.5,
                                                         recovering: false, floating: floating)
            let rows = try SettingsCatalogue.rows(preferences: SettingsPreferences(), context: context, structure: structure)
            return try XCTUnwrap(rows.first { $0.key == .autoHide })
        }
        for structure in [SettingsStructure.task65, .te] {
            let off = try row(floating: true, structure)
            XCTAssertEqual(off.availability, .unavailableWhileFloating)
            XCTAssertEqual(off.subtitle.english, "Unavailable while floating")
            XCTAssertEqual(off.subtitle.chinese, "自由浮动时不可用")
            XCTAssertEqual(off.value, .toggle(SettingsPreferences().autoHide), "the saved choice is kept")
            let docked = try row(floating: false, structure)
            XCTAssertEqual(docked.availability, .available)
            XCTAssertNotEqual(docked.subtitle, off.subtitle)
        }
    }
    func testPlacementCommitsAtomicallyAndSurvivesDisconnectedDisplay() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("settings.json")
        let editor = SettingsEditor(store: try SettingsStore(url: url))
        await editor.reload()
        _ = try await editor.commit(.dockPlacement(displayID: "external", edge: .bottom, alongFraction: 0.37))
        let store = try SettingsStore(url: url)
        let snapshot = await store.snapshot()
        let saved = snapshot.preferences
        XCTAssertEqual(saved.dockDisplayID, "external"); XCTAssertEqual(saved.dockEdge, .bottom)
        XCTAssertEqual(saved.dockAlongFraction, 0.37)
        var context = SettingsPageContext()
        let disconnected = try SettingsCatalogue.rows(preferences: saved, context: context)
        XCTAssertEqual(disconnected.first { $0.key == .dockDisplay }?.value, .choice("external", options: ["primary", "external"]))
        XCTAssertEqual(disconnected.first { $0.key == .dockPosition }?.paneID, "dock")
        context.displays = [.init(id: "external", name: "External")]
        let reconnected = try SettingsCatalogue.rows(preferences: saved, context: context)
        XCTAssertEqual(reconnected.first { $0.key == .dockDisplay }?.value, .choice("external", options: ["primary", "external"]))
        _ = try await editor.commit(.activeDisplay(true))
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.37)
        _ = try await editor.commit(.dockDisplay("other"))
        XCTAssertFalse(try XCTUnwrap(editor.snapshot).preferences.followActiveDisplay)
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.37)
    }
}
