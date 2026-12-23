// SPDX-License-Identifier: MIT
// Runs a pull request's own opt-in captures of the TE Settings pages and window frames (#2404). The design-captures
// workflow only sets MODELPLAN_DESIGN_CAPTURE_OUT, so each capture test runs in its own test process with the variable
// it reads. Staged by the Design-captures registry into the integration target. It names no type of the pull request,
// so it compiles against any head; on a head without the capture test no image is written and the scenario fails.
import Foundation
import XCTest

final class DesignCapture2404: XCTestCase {
    func testHostedDesignCapture2404SettingsPages() throws {
        // The run that started this test already built it, so the same test bundle runs it.
        try run(["xctest", "-XCTest", "ModelPlanAppIntegrationTests.TEGeneralSectionTests/testCaptureGeneralWhenRequested",
                 Bundle(for: Self.self).bundlePath], writingTo: "TEGENERAL_OUTPUT")
    }

    func testHostedDesignCapture2404WindowFrames() throws {
        // This capture test belongs to the TE shell package, which the workflow does not build.
        var native = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { native.deleteLastPathComponent() }
        let temporary = ProcessInfo.processInfo.environment["RUNNER_TEMP"] ?? NSTemporaryDirectory()
        let scratch = URL(fileURLWithPath: temporary).appendingPathComponent("design-capture-build-teshell")
        // Its own scratch path: the outer swift test holds the lock on the workflow's one.
        try run(["swift", "test", "--package-path", native.appendingPathComponent("ModelPlanTEShell").path,
                 "--scratch-path", scratch.path, "--jobs", "2",
                 "--filter", "TEWindowFrameTests/testD831CaptureFourWindowFramesWhenRequested$"],
                writingTo: "TESHELL_WINDOW_FRAME_OUTPUT")
    }

    /// The child shares this process's output, so its first compile or test error reaches the workflow's annotation.
    private func run(_ arguments: [String], writingTo variable: String) throws {
        var environment = ProcessInfo.processInfo.environment
        environment[variable] = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["xcrun"] + arguments
        process.environment = environment
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, "\(variable): the capture test failed; its error is above")
    }
}
