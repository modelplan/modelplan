// SPDX-License-Identifier: MIT
// Runs a pull request's own opt-in captures of an arrived reset on the hover card, the Deck (#3515) and the Rocket
// cockpit's calendar (#3493). The
// design-captures workflow only sets MODELPLAN_DESIGN_CAPTURE_OUT, so each capture test runs in its own test process
// with the variable it reads. Staged by the Design-captures registry into the integration target. It names no type of
// the pull request, so it compiles against any head; on a head without the capture test no image is written and the
// scenario fails.
import Foundation
import XCTest

final class DesignCapture3515: XCTestCase {
    func testHostedDesignCapture3515ResetArrivalCard() throws {
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalCard", writingTo: "TEARRIVAL_CARD_OUTPUT")
    }

    func testHostedDesignCapture3515ResetArrivalDeck() throws {
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalDeck", writingTo: "TEARRIVAL_DECK_OUTPUT")
    }

    func testHostedDesignCapture3515ResetArrivalCalendar() throws {
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalCalendar", writingTo: "ROCKETARRIVAL_CALENDAR_OUTPUT")
    }

    /// The run that started this test already built it, so the same test bundle runs it. The child shares this process's
    /// output, so its first compile or test error reaches the workflow's annotation.
    private func run(_ test: String, writingTo variable: String) throws {
        var environment = ProcessInfo.processInfo.environment
        environment[variable] = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["xcrun", "xctest", "-XCTest", "ModelPlanAppIntegrationTests." + test,
                             Bundle(for: Self.self).bundlePath]
        process.environment = environment
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, "\(variable): the capture test failed; its error is above")
    }
}
