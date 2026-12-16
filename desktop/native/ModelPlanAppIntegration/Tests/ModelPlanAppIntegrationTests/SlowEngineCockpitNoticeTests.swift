// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

#if MODELPLAN_TEST_ONLY_SPI
/// b8-owner-63 (owner report, build 8 under high load): a slow engine (its first context still pending, a read that timed
/// out or lost its connection) kept the cockpit open on "waiting for readings" and still raised the modal notice after 4 s,
/// telling the user to check tool access. Invariant: a slow engine never raises a cockpit notice before the long
/// deadline, and the notice then names the slow engine. A real failure keeps its short grace. Deterministic: every timer
/// runs on the fake scheduler of `RecoveryConsoleRig`.
extension CommunityCockpitEntryTests {
    @MainActor func testB8Owner63ASlowEngineRaisesNoNoticeBeforeTheLongDeadline() async throws {
        for (reason, pageUp) in [(CockpitUnavailableReason.query("deadlineExceeded"), true), (.query("interrupted"), true), (.noDelivery, false)] {
            let rig = try RecoveryConsoleRig()
            rig.surface.wantsVisible = true
            if pageUp { rig.coordinator.onOpened?() }          // the page is up, waiting for readings
            rig.coordinator.onUnavailable?(reason)
            rig.clock.advance(by: 4_000)
            XCTAssertTrue(rig.notices.isEmpty, "\(reason.path): no notice at the old 4 s grace")
            rig.coordinator.onUnavailable?(reason)               // the retried read times out again
            rig.clock.advance(by: 55_999)
            XCTAssertTrue(rig.notices.isEmpty, "\(reason.path): nothing before the long deadline")
            XCTAssertTrue(rig.surface.wantsVisible, "the cockpit stays open meanwhile")
            rig.clock.advance(by: 1)
            XCTAssertEqual(rig.notices.count, 1, "\(reason.path): announced once at 60 s")
            XCTAssertEqual(rig.notices.first?.slow, true, "the notice names the slow engine")
            XCTAssertEqual(rig.notices.first?.bundleProblem, false)
            XCTAssertTrue(rig.lines.contains { $0.hasPrefix("notice-shown cause=\(reason.path) bundleProblem=false") && $0.hasSuffix("slow=true") },
                          rig.lines.joined(separator: "\n"))
            await rig.finish()
        }
    }

    @MainActor func testB8Owner63ASlowReadThatRendersLaterIsNeverAnnounced() async throws {
        let rig = try RecoveryConsoleRig()
        rig.surface.wantsVisible = true
        rig.coordinator.onOpened?()
        rig.coordinator.onUnavailable?(.query("deadlineExceeded"))
        rig.clock.advance(by: 30_000)
        rig.coordinator.onRenderVerified?()                       // the retried read lands
        rig.clock.advance(by: 120_000)
        XCTAssertTrue(rig.notices.isEmpty, "a slow read that lands is a recovery")
        await rig.finish()
    }

    /// A real failure after a slow cause gets the short grace and its own copy; a slow cause after a real failure does not
    /// soften or delay it.
    @MainActor func testB8Owner63ARealFailureKeepsItsShortGraceAroundASlowCause() async throws {
        for slowFirst in [true, false] {
            let rig = try RecoveryConsoleRig()                    // notice grace 300 ms
            rig.surface.wantsVisible = true
            if slowFirst {
                rig.coordinator.onUnavailable?(.noDelivery)
                rig.clock.advance(by: 1_000)
                XCTAssertTrue(rig.notices.isEmpty)
                rig.coordinator.onUnavailable?(.pageCreation("synthetic"))
            } else {
                rig.coordinator.onUnavailable?(.pageCreation("synthetic"))
                rig.coordinator.onUnavailable?(.query("deadlineExceeded"))
            }
            rig.clock.advance(by: 299)
            XCTAssertTrue(rig.notices.isEmpty)
            rig.clock.advance(by: 1)
            XCTAssertEqual(rig.notices.count, 1, slowFirst ? "the real failure is announced after its short grace" : "unchanged by the later slow cause")
            XCTAssertEqual(rig.notices.first?.slow, false)
            XCTAssertTrue(rig.lines.contains { $0.hasPrefix("notice-shown cause=open.pageCreation.synthetic") }, rig.lines.joined(separator: "\n"))
            await rig.finish()
        }
    }

    /// Readers off: the engine's "no tool is allowed" ends a notice that an earlier failure of this open armed, short or
    /// slow, and keeps the window. It is not a rendered receipt: the rebuild budget learns nothing from it.
    @MainActor func testNothingAllowedRetiresAnArmedNoticeAndKeepsTheWindow() async throws {
        for reason in [CockpitUnavailableReason.query("rpc.-32099"), .query("deadlineExceeded"), .engineStopped] {
            let rig = try RecoveryConsoleRig(noticeGrace: .seconds(4))
            rig.surface.wantsVisible = true
            rig.coordinator.onOpened?()
            rig.coordinator.onUnavailable?(reason)
            rig.clock.advance(by: 2_000)                          // inside the 4 s grace of a cold start
            rig.coordinator.onNothingAllowed?()
            rig.clock.advance(by: 120_000)
            XCTAssertTrue(rig.notices.isEmpty, "\(reason.path): the engine answered, nothing is announced")
            XCTAssertTrue(rig.surface.wantsVisible, "\(reason.path): the window stays open")
            rig.coordinator.onUnavailable?(.query("rpc.-32099"))  // a later real failure is announced as ever
            rig.clock.advance(by: 4_000)
            XCTAssertEqual(rig.notices.count, 1, reason.path)
            await rig.finish()
        }
    }

    func testB8Owner63SlowCausesAreTheEngineWaitsOnly() {
        for path in ["open.noDelivery", "query.deadlineExceeded", "query.interrupted", "query.notReady", "query.localBusy"] {
            XCTAssertTrue(CockpitUnavailableNotice.isSlow(path: path), path)
        }
        for path in ["open.noClient", "open.invalidContext", "adopt.contextRejected", "feature.cockpit", "query.timeout", "query.rpc.-32000",
                     "open.pageCreation.integrity", "page.contentTerminated"] {
            XCTAssertFalse(CockpitUnavailableNotice.isSlow(path: path), path)
        }
        XCTAssertFalse(CockpitUnavailableNotice(history: false, bundleProblem: true, slow: true).slow, "a bundle problem is never called slow")
    }
}
#endif
