// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class TEAboutTests: XCTestCase {
    func testD831AboutHasOneExportAndReaderDetailsStayInDiagnostics() throws {
        var context = SettingsPageContext()
        context.capabilities.diagnosticsExportAvailable = true
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: context,
            paneID: "about", structure: .te)
        XCTAssertEqual(rows.first?.key, .appVersion)
        let diagnostics = try SettingsCatalogue.rows(preferences: .init(), context: context,
            paneID: "diagnostics", structure: .te)
        XCTAssertFalse(rows.contains { $0.key == .readerDetails })
        XCTAssertEqual(diagnostics.filter { $0.key == .readerDetails }.count, 1)
        XCTAssertEqual(rows.filter { $0.key == .exportDiagnosticsAbout || $0.key == .exportDiagnostics }.map(\.key), [.exportDiagnosticsAbout])
    }
}
