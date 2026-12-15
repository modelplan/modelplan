// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class Settings65DataTests: XCTestCase {
    func testSourceDetailsHaveOneDiagnosticsHomeInBothStructures() throws {
        for structure in [SettingsStructure.task65, .provisional] {
            let rows = try SettingsCatalogue.rows(preferences: .init(), context: .init(), structure: structure)
            XCTAssertEqual(rows.filter { $0.key == .source }.map(\.paneID), ["diagnostics"])
            let subscriptions = rows.filter { $0.paneID == "subscriptions" }.map(\.key)
            XCTAssertTrue(subscriptions.contains(.visible)); XCTAssertTrue(subscriptions.contains(.alias))
            XCTAssertFalse(subscriptions.contains(.source))
        }
    }
    func testDiagnosticsPaneAndKnownHomesStayDataDriven() {
        XCTAssertFalse(Settings65Homes.paneCountPending)
        // D376: Plugins is its own pane right after Subscriptions.
        XCTAssertEqual(SettingsStructure.task65.panes.map(\.id), ["general","dock","cockpit","appearance","subscriptions","plugins","notifications","privacy","diagnostics","about"])
        XCTAssertEqual(SettingsStructure.task65.panes.map(\.title.chinese), ["通用","额度条","完整面板","外观","订阅","插件","通知","数据与隐私","诊断","关于"])
        XCTAssertEqual(SettingsStructure.task65.panes.first { $0.id == "plugins" }?.title.english, "Plugins")
        XCTAssertEqual(SettingsStructure.task65.panes.first { $0.id == "plugins" }?.groups.isEmpty, true, "the plugin rows are the pane's own view, not catalogue rows")
        XCTAssertEqual(SettingsPane(rawValue: "plugins")?.title.chinese, "插件")
        XCTAssertEqual(SettingsStructure.task65.panes.count, 10)
        XCTAssertEqual(SettingsStructure.task65.panes.last?.id, "about")
        XCTAssertEqual(Settings65Homes.dock.map(\.id), ["display","numbers","location"])
        XCTAssertFalse(Settings65Homes.dock.flatMap(\.keys).contains(.order))
        XCTAssertEqual(SettingsStructure.task65.panes.first { $0.id == "subscriptions" }?.groups.first?.keys, [.order])
        XCTAssertTrue(Settings65Homes.dock[0].keys.contains(.size)); XCTAssertTrue(Settings65Homes.dock[2].keys.contains(.dockEdge))
        XCTAssertEqual(Settings65Homes.cockpit.keys, [.cockpitSize,.opening,.countdown,.showAllModels])
        XCTAssertFalse(Settings65Homes.general.keys.contains(.opening)); XCTAssertFalse(Settings65Homes.appearance.keys.contains(.size))
    }
    func testCurrentTableHasEachKeyOnceAndDefaultCatalogueUsesConfirmedHomes() throws {
        XCTAssertNoThrow(try SettingsStructure(panes: SettingsStructure.task65.panes))
        var context = SettingsPageContext(); context.refreshHistory = []
        let p = SettingsPreferences(), rows = try SettingsCatalogue.rows(preferences: p, context: context)
        XCTAssertEqual(Set(rows.map(\.key)), Set(SettingKey.allCases).subtracting([.skin, .teRunLamp, .updateChannelSummary]))
        XCTAssertEqual(rows.count, SettingKey.allCases.count - 3)
        let size = try XCTUnwrap(rows.first { $0.key == .size }); XCTAssertEqual(size.paneID, "dock"); XCTAssertEqual(size.groupID, "display")
        let opening = try XCTUnwrap(rows.first { $0.key == .opening }); XCTAssertEqual(opening.paneID, "cockpit")
        let login = try XCTUnwrap(rows.first { $0.key == .login }); XCTAssertEqual(login.paneID, "general")
        let diagnostics = try XCTUnwrap(rows.first { $0.key == .diagnostics }); XCTAssertEqual(diagnostics.paneID, "diagnostics")
        XCTAssertEqual(try XCTUnwrap(rows.first { $0.key == .source }).paneID, "diagnostics")
        XCTAssertEqual(try XCTUnwrap(rows.first { $0.key == .readerDetails }).paneID, "diagnostics")
        XCTAssertEqual(try XCTUnwrap(rows.first { $0.key == .refreshHistory }).paneID, "diagnostics")
        XCTAssertEqual(rows.first?.key, .login)
    }
    func testReaderDiagnosticsUseUnknownMarkersForUnavailableFacts() throws {
        var context = SettingsPageContext()
        context.readerDiagnostics = [.init(name: .init("Codex", "Codex"), source: .init("Local history", "本地历史"), lastRead: nil, nextRefresh: nil)]
        var preferences = SettingsPreferences(); preferences.language = .english
        let english = try SettingsCatalogue.rows(preferences: preferences, context: context, paneID: "diagnostics")
        XCTAssertEqual(english.first { $0.key == .readerDetails }?.value, .text("Codex · Source: Local history · Last read: -- · Next refresh: --"))
        XCTAssertNil(english.first { $0.key == .refreshHistory }, "Absent producer must not surface a permanently empty row")
        context.refreshHistory = []
        XCTAssertEqual(try SettingsCatalogue.rows(preferences: preferences, context: context, paneID: "diagnostics").first { $0.key == .refreshHistory }?.value, .text("--"))
        preferences.language = .chinese
        let chinese = try SettingsCatalogue.rows(preferences: preferences, context: context, paneID: "diagnostics")
        XCTAssertEqual(chinese.first { $0.key == .readerDetails }?.value, .text("Codex · 来源：本地历史 · 上次读取：-- · 下次刷新：--"))
        context.refreshHistory = (0..<25).map { .init(relativeTime: "t\($0)", scope: "scope", outcome: "deferred", reason: $0 == 24 ? "invalid\nreason" : "cooldown") }
        let historyRows = try SettingsCatalogue.rows(preferences: preferences, context: context, paneID: "diagnostics")
        guard case .text(let history) = try XCTUnwrap(historyRows.first { $0.key == .refreshHistory }).value else { return XCTFail("Missing refresh history") }
        XCTAssertEqual(history.components(separatedBy: "\n").count, 20)
        XCTAssertFalse(history.contains("t0 ·")); XCTAssertTrue(history.contains("t24 · scope · deferred · --"))
    }
    func testFiveDiagramInputsHaveFiniteAnimationAndStaticReducedMotionWithoutGeometryChanges() throws {
        var p = SettingsPreferences(); p.showPercentages = false; p.dockEdge = .bottom; p.subscriptionSettings["b"] = .init(percentagePin: .week)
        let inputs = SettingsDiagrams.inputs(p, orderedIDs: ["a","b"], lastChangedSubscriptionID: "b")
        XCTAssertEqual(inputs.count, 5); XCTAssertEqual(inputs[0], .edge(.bottom)); XCTAssertEqual(inputs[1], .percentages(shown: false, eventDot: true))
        XCTAssertEqual(inputs.last, .quotaWindow(subscriptionID: "b", pin: .week))
        XCTAssertEqual(SettingsDiagrams.inputs(p, orderedIDs: [], lastChangedSubscriptionID: "missing").last, .quotaWindow(subscriptionID: nil, pin: .auto))
        XCTAssertEqual(SettingsDiagramPolicy(reduceMotion: false).duration, 0.4)
        XCTAssertFalse(SettingsDiagramPolicy(reduceMotion: false).loops); XCTAssertFalse(SettingsDiagramPolicy(reduceMotion: false).changesControlGeometry)
        XCTAssertEqual(SettingsDiagramPolicy.sizeRatio, [36,44,52]); XCTAssertTrue(SettingsDiagramPolicy.clockwiseFromTwelve)
        var playback = SettingsDiagramPlayback(); try playback.trigger(at: 1, reduceMotion: false)
        XCTAssertEqual(try playback.progress(at: 1), 0); XCTAssertEqual(try playback.progress(at: 1.2), 0.5, accuracy: 1e-9)
        XCTAssertEqual(try playback.progress(at: 1.4), 1); XCTAssertEqual(try playback.progress(at: 100), 1)
        try playback.trigger(at: 101, reduceMotion: true); XCTAssertNil(playback.endsAt); XCTAssertEqual(try playback.progress(at: 101), 1)
        try playback.trigger(at: 102, reduceMotion: false); playback.reduceMotionNow(); XCTAssertEqual(try playback.progress(at: 102.1), 1)
        XCTAssertThrowsError(try playback.trigger(at: .nan, reduceMotion: false))
    }
    func testDiagnosticsOnlyContainVersionsOSReaderIDsAndErrorCodesNeverConsentAsEnabled() {
        var p = SettingsPreferences(); p.readerConsent.gemini = true
        var about = SettingsAbout(appVersion: "1.2.3", cliVersion: "0.5.38")
        about.macOSVersion = "14.0"; about.enabledReaders = [.codex]; about.recentErrorCodes = [.readerUnavailable,.permissionDenied]
        XCTAssertEqual(about.diagnosticText, "app=1.2.3\ncli=0.5.38\nmacOS=14.0\nreaders=codex\nerrors=readerUnavailable,permissionDenied")
        XCTAssertFalse(about.diagnosticText.contains("gemini"))
        about.macOSVersion = "/Users/private"; XCTAssertTrue(about.diagnosticText.contains("macOS=unknown"))
        about.recentErrorCodes = Array(repeating: .stale, count: 20)
        XCTAssertEqual(about.diagnosticText.components(separatedBy: "stale").count-1, 8)
    }
}
