// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// A fake console scheduler and monotonic clock: callbacks fire only when a test advances it, in due order.
final class FakeRecoveryClock {
    var now: UInt64 = 1_000
    private var nextID = 0
    private(set) var timers: [Int: (due: UInt64, fire: @MainActor () -> Void)] = [:]
    func arm(_ delay: UInt64, _ fire: @escaping @MainActor () -> Void) -> () -> Void {
        let id = nextID; nextID += 1
        timers[id] = (due: now + delay, fire: fire)
        return { [weak self] in self?.timers[id] = nil }
    }
    @MainActor func advance(by ms: UInt64) {
        let end = now + ms
        while let next = timers.filter({ $0.value.due <= end }).min(by: { ($0.value.due, $0.key) < ($1.value.due, $1.key) }) {
            timers[next.key] = nil; now = next.value.due; next.value.fire()
        }
        now = end
    }
}

final class CockpitConsoleRecoveryTests: XCTestCase {
    @MainActor func testD800ClosingDuringCooldownCancelsTheProbeAndKeepsTheBudget() async {
        let clock = FakeRecoveryClock()
        var reopens = 0
        var notices: [CockpitUnavailableNotice] = []
        let recovery = CockpitConsoleRecovery(
            host: .init(wantsVisible: { true }, pageOpened: { false }, isForeground: { true },
                        engineState: { "synthetic" }, reopen: { reopens += 1 }, invalidateBundle: {},
                        presentNotice: { notice, _ in notices.append(notice) }),
            noticeGrace: .seconds(4), slowDeadline: .seconds(60), now: { clock.now },
            schedule: { clock.arm($0, $1) })

        recovery.beginOpen()
        let rebuildDelays: [UInt64] = [1_000, 4_000]
        for delay in rebuildDelays {
            recovery.pageFailed(.contentTerminated)
            XCTAssertTrue(recovery.didClosePage())
            clock.advance(by: delay)
            recovery.didOpenPage()
        }
        XCTAssertEqual(reopens, 2)
        recovery.pageFailed(.contentTerminated)
        XCTAssertTrue(recovery.didClosePage())
        XCTAssertEqual(notices.count, 1)
        XCTAssertEqual(clock.timers.values.map { $0.due }, [clock.now + 60_000])

        recovery.cancelPresentation()
        XCTAssertTrue(clock.timers.isEmpty)
        clock.advance(by: 60_000)
        XCTAssertEqual(reopens, 2)
        XCTAssertEqual(recovery.budget.attempts.count, 2)
        XCTAssertEqual(notices.count, 1)
    }
}

