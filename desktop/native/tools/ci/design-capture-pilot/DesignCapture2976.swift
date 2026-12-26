// SPDX-License-Identifier: MIT
// Runs a pull request's own opt-in capture of the first-run window (#2976). The design-captures workflow only sets
// MODELPLAN_DESIGN_CAPTURE_OUT, so the capture test runs in its own test process with the variable it reads. Staged by
// the Design-captures registry into the integration target. It names no type of the pull request, so it compiles against
// any head; on a head without the capture test no image is written and the scenario fails.
import Foundation
import XCTest

final class DesignCapture2976: XCTestCase {
    func testHostedDesignCapture2976FirstRun() throws {
        var environment = ProcessInfo.processInfo.environment
        environment["TEFIRSTRUN_WINDOW_OUTPUT"] = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        // The run that started this test already built it, so the same test bundle runs it. The child shares this
        // process's output, so its first compile or test error reaches the workflow's annotation.
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["xcrun", "xctest", "-XCTest",
                             "ModelPlanAppIntegrationTests.FirstRunWindowTests/testTheWindowShowsTheListOneConsentNoToolAndAFailedEngine",
                             Bundle(for: Self.self).bundlePath]
        process.environment = environment
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, "the first-run window capture test failed; its error is above")
    }
}
