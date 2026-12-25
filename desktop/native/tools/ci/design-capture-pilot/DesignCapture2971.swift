// SPDX-License-Identifier: MIT
// The pictures of the medium TE widget drawn from the engine's rows (#2971). Staged by the Design-captures registry into
// the integration target. The scenes and the drawing are TEWidgetMediumFaceTests' own, so the tests and the pictures read
// the same engine scenes.
import XCTest

@MainActor final class DesignCapture2971: XCTestCase {
    func testHostedDesignCapture2971WidgetMediumFace() async throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try await TEWidgetMediumFaceTests.drawCaptureScenes(into: out)
    }
}
