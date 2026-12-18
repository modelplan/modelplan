// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanSettings

/// P2-40: every one of the 73 catalogue keys (plus the new run lamp) has exactly one destination in the TE Settings
/// window, or is retired from the window with its stored value kept. Settings table: parity-v2 section 5.
final class TESettingsDestinationTests: XCTestCase {
    private enum Destination: Equatable { case pane(String), retired }

    private static let table: [SettingKey: Destination] = {
        var t: [SettingKey: Destination] = [:]
        func put(_ pane: String, _ keys: [SettingKey]) { for key in keys { t[key] = .pane(pane) } }
        put("general", [.login, .loginSystemSettings, .language, .openShortcut, .dockShortcut, .automaticUpdates, .updateChannel, .resetHints])
        put("appearance", [.teAppearance, .teContrast, .teKeySounds, .teHaptics, .teSelfTest, .motion, .teRunLamp])
        put("dock", [.showDock, .size, .dockEdge, .autoHide, .reveal, .fullscreen, .dockDisplay, .activeDisplay, .order])
        put("notifications", [.notificationConsent, .notificationSystemSettings, .reset, .official, .forecast, .expiring, .stale])
        put("subscriptions", [.visible, .alias, .detectedReaders, .optionalReaders])
        put("models", [.showAllModels])
        put("privacy", [.projectNames, .retention, .clearAppCache, .privacyStatement])
        put("diagnostics", [.source, .readerDetails, .refreshHistory, .diagnostics, .exportDiagnostics])
        put("about", [.appVersion, .cliStatus, .consentHelp, .architecture, .updateStatus, .updateChannelSummary, .websiteLink, .methodologyLink,
                      .privacyLink, .repositoryLink, .feedback, .exportDiagnosticsAbout, .licenses])
        for key in [SettingKey.theme, .transparency, .skin, .percentageMode, .showPercentages, .percentagePin, .redBelow, .yellowBelow,
                    .sliverAlert, .magnification, .captureHiding, .dockPosition, .opening, .countdown, .menuDisplay, .cockpitSize, .clearCLI] {
            t[key] = .retired
        }
        return t
    }()

    func testEveryKeyHasExactlyOneDestination() {
        XCTAssertEqual(Set(Self.table.keys), Set(SettingKey.allCases))
        XCTAssertEqual(SettingKey.allCases.count, 75, "73 catalogue keys plus the run lamp and the About update channel readout")
    }

    func testEachKeyIsInItsOwnPaneOrInNoPane() {
        for key in SettingKey.allCases {
            let homes = SettingsStructure.te.panes.filter { pane in pane.groups.contains { $0.keys.contains(key) } }.map(\.id)
            switch Self.table[key] {
            case .pane(let id)?: XCTAssertEqual(homes, [id], "\(key) belongs to \(id)")
            case .retired?: XCTAssertEqual(homes, [], "\(key) is retired from the window")
            case nil: XCTFail("\(key) has no destination")
            }
        }
    }

    func testRetiredSetMatchesTheStructureConstant() {
        let retired = Set(Self.table.filter { $0.value == .retired }.keys)
        XCTAssertEqual(retired, SettingsStructure.teRetiredKeys.union([.skin]))
    }

    func testOpeningCountdownAndMenuDisplayLeaveTheGeneralCatalogue() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: .init(), structure: .te)
        for key in [SettingKey.opening, .countdown, .menuDisplay] { XCTAssertFalse(rows.contains { $0.key == key }, "\(key)") }
    }

    /// Each retired key that stores a value keeps it through a save and a load (old values are never dropped).
    func testEveryRetiredStoredValueSurvivesTheSavedFile() throws {
        typealias Change = (inout SettingsPreferences) -> Void
        let defaults = SettingsPreferences()
        let red = try XCTUnwrap(SettingsPreferences.redBelowChoices.first {
            $0 != defaults.redBelow && $0 < defaults.yellowBelow
        })
        let changes: [(SettingKey, Change, (SettingsPreferences) -> AnyHashable)] = [
            (.theme, { $0.theme = .night }, { $0.theme }),
            (.transparency, { $0.transparency = .on }, { $0.transparency }),
            (.skin, { $0.skin = .teBlack }, { $0.skin }),
            (.percentageMode, { $0.percentageMode = .used }, { $0.percentageMode }),
            (.showPercentages, { $0.showPercentages = false }, { $0.showPercentages }),
            (.redBelow, { $0.redBelow = red }, { $0.redBelow }),
            (.yellowBelow, { $0.yellowBelow = $0.yellowBelowChoices.last ?? $0.yellowBelow }, { $0.yellowBelow }),
            (.sliverAlert, { $0.sliverAlert = false }, { $0.sliverAlert }),
            (.magnification, { $0.magnification = .strong }, { $0.magnification }),
            (.dockPosition, { $0.dockAlongFraction = 0.25 }, { $0.dockAlongFraction }),
            (.opening, { $0.opening = .quick }, { $0.opening }),
            (.countdown, { $0.beatMilliseconds = 200 }, { $0.beatMilliseconds }),
            (.menuDisplay, { $0.menuDisplay = .tightest }, { $0.menuDisplay }),
            (.cockpitSize, { $0.cockpitSize = .percent85 }, { $0.cockpitSize }),
        ]
        for (key, change, read) in changes {
            var preferences = SettingsPreferences()
            change(&preferences)
            let bytes = try FoundationPreferenceFile.Document(settings: preferences, core: .init()).encoded()
            let saved = try FoundationPreferenceFile.Document.decode(bytes).settings
            XCTAssertEqual(read(saved), read(preferences), "\(key) keeps its stored value")
        }
        // The retired keys left out above hold no stored value: they are actions or read-only rows.
        let stored = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SettingsPreferences())) as? [String: Any] ?? [:]
        for name in ["percentagePin", "captureHiding", "clearCLI"] { XCTAssertNil(stored[name], name) }
    }

    func testAnOldDayOrNightThemeIsCarriedIntoTheTEAppearanceOnce() throws {
        let night = try JSONDecoder().decode(SettingsPreferences.self, from: Data(#"{"theme":"night"}"#.utf8))
        XCTAssertEqual(night.te.appearance, .night)
        XCTAssertEqual(night.theme, .night, "the old value stays stored")
        // Saved with the carry marker, a later explicit "follow system" is not overwritten by the theme again.
        var chosen = night
        chosen.te.appearance = .system
        let bytes = try FoundationPreferenceFile.Document(settings: chosen, core: .init()).encoded()
        let reloaded = try FoundationPreferenceFile.Document.decode(bytes).settings
        XCTAssertEqual(reloaded.te.appearance, .system)
        let none = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertEqual(none.te.appearance, .system)
        let explicit = try JSONDecoder().decode(SettingsPreferences.self,
            from: Data(#"{"theme":"night","te":{"appearance":"day","contrast":false,"keySounds":false,"haptics":true,"selfTest":true}}"#.utf8))
        XCTAssertEqual(explicit.te.appearance, .day)
        var explicitThenSystem = explicit
        TESurfaceEdit.appearance(.system).apply(to: &explicitThenSystem)
        let systemBytes = try FoundationPreferenceFile.Document(settings: explicitThenSystem, core: .init()).encoded()
        let savedSystem = try FoundationPreferenceFile.Document.decode(systemBytes).settings
        XCTAssertEqual(savedSystem.te.appearance, .system)
        XCTAssertEqual(savedSystem.theme, .night)
    }

    func testAThemeSavedByThisBuildIsNotCarriedAgainAfterARestart() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("modelplan-theme-carry-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("preferences.json")
        let first = try SettingsStore(url: url)
        try await first.update { $0.theme = .night }
        let restarted = try SettingsStore(url: url)
        var saved = await restarted.snapshot().preferences
        XCTAssertEqual(saved.theme, .night)
        XCTAssertEqual(saved.te.appearance, .system, "the TE appearance saved before the restart")
        // Without a day or night theme there is nothing to carry, so a default `te` stays out of the file.
        try await restarted.update { $0.theme = .system }
        let other = try SettingsStore(url: dir.appendingPathComponent("untouched.json"))
        try await other.update { $0.showDock = false }
        let text = try String(contentsOf: dir.appendingPathComponent("untouched.json"), encoding: .utf8)
        XCTAssertFalse(text.contains("\"te\""))
        saved = try await SettingsStore(url: url).snapshot().preferences
        XCTAssertEqual(saved.te.appearance, .system)
    }

    func testFreeFloatIsOffUntilTheWidgetHostReportsIt() {
        XCTAssertFalse(SettingsPageContext().capabilities.dockFloatingAvailable)
    }

    func testDockFloatingIsOptionalStoredAndNeverDropsTheSavedEdge() throws {
        var p = SettingsPreferences()
        XCTAssertNil(p.dockFloating)
        try SettingsB21Edit.dockPlacement(displayID: nil, edge: .left, alongFraction: 0.3).apply(to: &p, catalogue: [])
        try SettingsB21Edit.dockMode(edge: nil, floating: true).apply(to: &p, catalogue: [])
        let saved = try FoundationPreferenceFile.Document.decode(try FoundationPreferenceFile.Document(settings: p, core: .init()).encoded()).settings
        XCTAssertEqual(saved.dockFloating, true)
        XCTAssertEqual(saved.dockEdge, .left)
        XCTAssertEqual(saved.dockAlongFraction, 0.3)
        var back = saved
        try SettingsB21Edit.dockMode(edge: .right, floating: false).apply(to: &back, catalogue: [])
        XCTAssertNil(back.dockFloating)
        XCTAssertEqual(back.dockEdge, .right)
        XCTAssertEqual(back.dockAlongFraction, 0.3)
        // An old file without the flag reads as docked.
        XCTAssertNil(try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8)).dockFloating)
    }

    /// SWIFT-01: a beta enrolment is always written, whatever this build's default channel is.
    func testSWIFT01BetaChannelStillSurvivesAfterTheMigration() throws {
        var preferences = SettingsPreferences()
        preferences.updateChannel = .beta
        let bytes = try FoundationPreferenceFile.Document(settings: preferences, core: .init()).encoded()
        XCTAssertEqual(try FoundationPreferenceFile.Document.decode(bytes).settings.updateChannel, .beta)
    }
}
