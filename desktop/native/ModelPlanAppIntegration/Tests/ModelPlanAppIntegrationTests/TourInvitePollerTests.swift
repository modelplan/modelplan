// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

/// A clock the test drives: each sleep waits until `tick()` releases it.
private final class ManualClock: @unchecked Sendable {
    private let lock = NSLock()
    private var waiters: [CheckedContinuation<Void, Never>] = []
    func sleep(_ duration: Duration) async {
        await withCheckedContinuation { continuation in lock.lock(); waiters.append(continuation); lock.unlock() }
    }
    var pending: Int { lock.lock(); defer { lock.unlock() }; return waiters.count }
    func tick() {
        lock.lock(); let next = waiters.isEmpty ? nil : waiters.removeFirst(); lock.unlock()
        next?.resume()
    }
    func releaseAll() { while pending > 0 { tick() } }
}

@MainActor final class TourInvitePollerTests: XCTestCase {
    private func settle(_ condition: @MainActor () -> Bool) async {
        for _ in 0..<200 where !condition() { await Task.yield() }
    }

    /// The D641 failure: the last event-driven refresh ran while the gate was still false, and the gate turned
    /// true afterwards. With no event, only the timer can show the invite.
    func testD641InviteShowsWhenAGateInputTurnsTrueAfterTheLastRefresh() async {
        let clock = ManualClock(), poller = TourInvitePoller(sleep: { await clock.sleep($0) })
        var gateOpen = false, shown = false, evaluations = 0
        poller.start { evaluations += 1; if gateOpen { shown = true }; return shown }
        await settle { clock.pending == 1 }
        clock.tick(); await settle { evaluations == 1 }
        XCTAssertFalse(shown); XCTAssertTrue(poller.isActive)
        gateOpen = true   // first run finished; no refresh event follows
        await settle { clock.pending == 1 }
        clock.tick(); await settle { shown }
        XCTAssertTrue(shown)
        await settle { !poller.isActive }
        XCTAssertFalse(poller.isActive, "polling stops once the invite is shown")
        XCTAssertEqual(clock.pending, 0)
        clock.releaseAll()
    }

    func testPollingStopsAfterTheInviteWasSkippedOrTheTourStarted() async {
        let clock = ManualClock(), poller = TourInvitePoller(sleep: { await clock.sleep($0) })
        var resolved = false, evaluations = 0
        poller.start { evaluations += 1; return resolved }
        await settle { clock.pending == 1 }
        resolved = true; clock.tick(); await settle { !poller.isActive }
        XCTAssertEqual(evaluations, 1); XCTAssertFalse(poller.isActive)
        clock.releaseAll(); await Task.yield()
        XCTAssertEqual(evaluations, 1, "no evaluation after it resolved")
    }

    func testCancelStopsTheTimerAndASecondStartIsIgnoredWhileRunning() async {
        let clock = ManualClock(), poller = TourInvitePoller(sleep: { await clock.sleep($0) })
        var evaluations = 0
        poller.start { evaluations += 1; return false }
        poller.start { evaluations += 100; return false }
        await settle { clock.pending == 1 }
        poller.cancel(); XCTAssertFalse(poller.isActive)
        clock.releaseAll()
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(evaluations, 0)
        poller.start { evaluations += 1; return true }   // can be started again after a cancel
        await settle { clock.pending == 1 }
        clock.tick(); await settle { evaluations == 1 }
        XCTAssertEqual(evaluations, 1)
    }
}
