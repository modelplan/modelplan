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
        XCTAssertFalse(rows.contains { [.exportDiagnosticsAbout, .exportDiagnostics, .feedback, .updateStatus].contains($0.key) })
        XCTAssertEqual(diagnostics.filter { [.exportDiagnostics, .feedback].contains($0.key) }.map(\.key), [.exportDiagnostics, .feedback])
        XCTAssertEqual(diagnostics.first { $0.key == .exportDiagnostics }?.value, .action(nil))
    }
}
