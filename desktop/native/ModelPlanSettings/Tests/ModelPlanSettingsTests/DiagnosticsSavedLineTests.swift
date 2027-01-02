// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanSettings

/// #2997: "Saved" is one line in Settings with "Show in Finder", not a dialog.
@MainActor final class DiagnosticsSavedLineTests: XCTestCase {
    private let file = URL(fileURLWithPath: "/synthetic/Exports/ModelPlan-diagnostics-20261224-101500.zip")

    func testTheDiagnosticsAndAboutRowsSayWhatWasSavedAndWhere() throws {
        var context = SettingsPageContext(); context.configureV1NormalEntry()
        context.capabilities.diagnosticsExportAvailable = true
        for (pane, key) in [("diagnostics", SettingKey.exportDiagnostics), ("about", .exportDiagnosticsAbout)] {
            let before = try XCTUnwrap(SettingsCatalogue.rows(preferences: .init(), context: context, paneID: pane).first { $0.key == key })
            XCTAssertFalse(before.subtitle.english.hasPrefix("Diagnostics file saved"), "no line before an export")
        }
        context.diagnosticsExportFile = file
        let te = try SettingsCatalogue.rows(preferences: .init(), context: context, paneID: "diagnostics", structure: .te)
        let export = try XCTUnwrap(te.first { $0.key == .exportDiagnostics })
        XCTAssertEqual(export.value, .action(nil))
        XCTAssertTrue(export.subtitle.english.contains(file.lastPathComponent))
        for (pane, key) in [("diagnostics", SettingKey.exportDiagnostics), ("about", .exportDiagnosticsAbout)] {
            let row = try XCTUnwrap(SettingsCatalogue.rows(preferences: .init(), context: context, paneID: pane).first { $0.key == key })
            XCTAssertEqual(row.subtitle, SettingsText("Diagnostics file saved: ModelPlan-diagnostics-20261224-101500.zip, in the “Exports” folder.",
                                                      "诊断包已存好：“Exports”文件夹里的 ModelPlan-diagnostics-20261224-101500.zip。"))
        }
    }

    func testShowInFinderIsAHostRequestOnBothRowsAndOnlyAfterAnExport() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("diagnostics-saved-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("preferences.json"))
        try await store.update { $0.language = .english }
        let editor = SettingsEditor(store: store); await editor.reload()
        var requests = [SettingsHostRequest]()
        editor.onHostRequest = { requests.append($0) }
        var context = editor.context; context.capabilities.diagnosticsExportAvailable = true; editor.update(context: context)
        XCTAssertThrowsError(try editor.request(.showExportedDiagnostics), "nothing was saved yet")
        let controller = SettingsWindowController(editor: editor, environmentProvider: { .init() })
        defer { controller.close() }
        await controller.prepare(); controller.selectPane("diagnostics")
        XCTAssertNil(controller.actionControl(key: .exportDiagnostics))

        context.diagnosticsExportFile = file; editor.update(context: context)
        let show = try XCTUnwrap(controller.actionControl(key: .exportDiagnostics))
        XCTAssertEqual(show.title, "Show in Finder")
        XCTAssertTrue(show.isEnabled)
        XCTAssertTrue(show.sendAction(show.action, to: show.target))
        controller.selectPane("about")
        let again = try XCTUnwrap(controller.revealControl(key: .exportDiagnosticsAbout))
        XCTAssertEqual(again.title, "Show in Finder")
        XCTAssertTrue(again.sendAction(again.action, to: again.target))
        XCTAssertEqual(requests.map(\.intent), [.showExportedDiagnostics, .showExportedDiagnostics])
        XCTAssertNotNil(controller.actionControl(key: .exportDiagnosticsAbout), "the export button stays")
    }
}
