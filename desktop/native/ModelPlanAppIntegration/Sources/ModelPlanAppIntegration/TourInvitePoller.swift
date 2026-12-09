// SPDX-License-Identifier: MIT
import Foundation

/// D641: re-evaluates the first-run invite while the tour has not started. The invite gate is level-triggered
/// (first run done, Find Quota Gauges finished, widget surface published) but the coordinator only refreshes on
/// events, so a condition that turns true after the last event would never show the invite. This looks again on a
/// timer until `done` reports the invite shown, skipped or started. The sleep is injected so a test drives the clock.
@MainActor final class TourInvitePoller {
    private let interval: Duration
    private let sleep: @Sendable (Duration) async -> Void
    private var task: Task<Void, Never>?
    private var generation = 0

    init(interval: Duration = .seconds(1), sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
        self.interval = interval; self.sleep = sleep
    }

    var isActive: Bool { task != nil }

    /// Starts the timer unless one is running. `done` runs on each tick and returns true to stop.
    func start(until done: @escaping @MainActor () -> Bool) {
        guard task == nil else { return }
        generation += 1
        let mine = generation
        let wait = interval, napper = sleep
        task = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                await napper(wait)
                guard !Task.isCancelled, let poller = self, poller.generation == mine else { return }
                if done() { if poller.generation == mine { poller.task = nil }; return }
            }
        }
    }

    func cancel() {
        task?.cancel(); task = nil; generation += 1
    }
}
