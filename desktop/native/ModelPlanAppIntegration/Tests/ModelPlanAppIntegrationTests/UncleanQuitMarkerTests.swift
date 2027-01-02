// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanAppIntegration

/// D534: one crash asks at most once; a normal quit, a reboot and a first launch never ask.
final class UncleanQuitMarkerTests: XCTestCase {
    private func marker() throws -> UncleanQuitMarker {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("unclean-quit-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        return UncleanQuitMarker(directory: dir)
    }
    private let boot = Date(timeIntervalSince1970: 1_800_000_000)

    func testFirstLaunchDoesNotAsk() throws {
        XCTAssertFalse(try marker().beginRun(bootTime: boot))
    }
    func testNormalQuitDoesNotAsk() throws {
        let m = try marker()
        _ = m.beginRun(bootTime: boot); m.endRun()
        XCTAssertFalse(m.beginRun(bootTime: boot))
    }
    func testLeftoverMarkerAsksOnceAndNotAgainForTheSameCrash() throws {
        let m = try marker()
        _ = m.beginRun(bootTime: boot)
        XCTAssertTrue(m.beginRun(bootTime: boot), "the previous run never removed its marker")
        m.endRun()
        XCTAssertFalse(m.beginRun(bootTime: boot), "the crash was already reported by the launch that replaced the marker")
    }
    func testEachNewUncleanRunAsksOnceMore() throws {
        let m = try marker()
        _ = m.beginRun(bootTime: boot)
        XCTAssertTrue(m.beginRun(bootTime: boot))
        // The third launch sees the marker the second one wrote, which is a new unclean run, not the old crash.
        XCTAssertTrue(m.beginRun(bootTime: boot))
    }
    func testRebootIsNotACrash() throws {
        let m = try marker()
        _ = m.beginRun(bootTime: boot)
        XCTAssertFalse(m.beginRun(bootTime: boot.addingTimeInterval(3600)))
    }
    /// #4574: the engine is told a closed stretch only after a normal quit, and only until the next launch.
    func testOnlyANormalQuitSaysWhenTheAppWasClosed() throws {
        let m = try marker()
        let quit = Date(timeIntervalSince1970: 1_800_000_000), launch = quit.addingTimeInterval(172_800)
        func told() -> String? { try? String(contentsOf: m.closedStretch, encoding: .utf8) }
        _ = m.beginRun(bootTime: boot)
        m.noteClosedStretch(launched: launch)
        XCTAssertNil(told(), "a run that never quit leaves no time")
        m.endRun(now: quit)
        m.noteClosedStretch(launched: launch)
        XCTAssertEqual(told(), "2027-01-15T08:00:00Z,2027-01-17T08:00:00Z")
        m.noteClosedStretch(launched: launch.addingTimeInterval(60))
        XCTAssertNil(told(), "the run after it never quit")
        m.endRun(now: launch)
        m.noteClosedStretch(launched: quit)
        XCTAssertNil(told(), "a clock set back proves nothing")
    }
    func testUnreadableMarkerIsIgnored() throws {
        let m = try marker()
        try FileManager.default.createDirectory(at: m.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: m.url)
        XCTAssertFalse(m.beginRun(bootTime: boot))
    }
}
