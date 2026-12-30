// SPDX-License-Identifier: MIT
// The status menu's alert line while percentages count what is used (#4301). Staged by the Design-captures registry into
// the integration target. The scene is StatusMenuPicture's, which the test target compiles on every run.
import XCTest

@MainActor final class DesignCapture4301: XCTestCase {
    func testHostedDesignCapture4301MenuAlertUsed() async throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try await StatusMenuPicture.writeAlertUsed(to: out)
    }
}
