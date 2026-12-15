// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class TEAboutTests: XCTestCase {
    func testD831AboutContainsDiagnosticsAndExactlyOneExport() throws {
        var context = SettingsPageContext()
        context.capabilities.diagnosticsExportAvailable = true
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: context,
            paneID: "about", structure: .te)
        XCTAssertEqual(rows.first?.key, .appVersion)
        XCTAssertEqual(rows.filter { $0.key == .readerDetails }.map(\.groupID), ["diagnostics"])
        XCTAssertEqual(rows.filter { $0.key == .exportDiagnosticsAbout || $0.key == .exportDiagnostics }.map(\.key), [.exportDiagnosticsAbout])
        XCTAssertFalse(SettingsStructure.te.panes.contains { $0.id == "diagnostics" })
    }
}
