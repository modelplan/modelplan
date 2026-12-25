// SPDX-License-Identifier: MIT
// The pictures of the native TE Glance face (#2970). Staged by the Design-captures registry into the integration
// target. The scenes and their invented data are TEGlanceFaceTests' own, so the face is not drawn a second way here.
import XCTest

@MainActor final class DesignCapture2970: XCTestCase {
    func testHostedDesignCapture2970GlanceFace() throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try TEGlanceFaceTests.drawCaptureScenes(into: out)
    }
}
