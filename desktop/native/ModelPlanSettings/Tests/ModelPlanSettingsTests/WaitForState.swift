// SPDX-License-Identifier: MIT
import Foundation

/// Polls for the state that is checked next, because a loaded hosted Mac is late with timers and follow-up jobs.
/// The assertion after the call still decides: the limit only ends the wait.
@MainActor func waitForState(seconds: Double = 10, _ ready: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(seconds)
    while !ready(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
}
