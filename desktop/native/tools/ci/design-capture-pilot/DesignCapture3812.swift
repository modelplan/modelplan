// SPDX-License-Identifier: MIT
import Foundation
import XCTest

// Staged into the integration target only for the refused replacement scenario.
extension SettingsWindowCaptureTests {
    func testHostedDesignCapture3812RefusedReplacement() async throws {
        let destination = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        try await drawRefusedReplacement(into: URL(fileURLWithPath: destination, isDirectory: true)) {
            await refusedReplacementBackend()
        }
    }
}
