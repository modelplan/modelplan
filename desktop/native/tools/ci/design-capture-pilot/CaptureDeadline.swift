// SPDX-License-Identifier: MIT
// An await that may never return (a page's promise, a screenshot, a process) ends here with a failure in seconds.
// Foundation only, so it also runs on Linux. Staged beside a capture harness that uses it.
import Foundation

struct CaptureDeadlinePassed: Error, CustomStringConvertible {
    let seconds: Double
    var description: String { "no answer after \(seconds) s" }
}

/// The work or the clock, whichever is first.
@MainActor private final class FirstAnswer<Value> {
    private var waiting: CheckedContinuation<Value, Error>?
    init(_ waiting: CheckedContinuation<Value, Error>) { self.waiting = waiting }
    var isOpen: Bool { waiting != nil }
    func give(_ answer: Result<Value, Error>) {
        waiting?.resume(with: answer)
        waiting = nil
    }
}

/// `work`'s result, or `CaptureDeadlinePassed` after `seconds`. Work that does not return is cancelled and left behind:
/// a task group would wait for it. A call that blocks the main thread is not covered.
@MainActor func withCaptureDeadline<Value>(_ seconds: Double,
                                           _ work: @escaping @MainActor () async throws -> Value) async throws -> Value {
    try await withCheckedThrowingContinuation { continuation in
        let answer = FirstAnswer(continuation)
        let task = Task { @MainActor in
            do { answer.give(.success(try await work())) } catch { answer.give(.failure(error)) }
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard answer.isOpen else { return }
            task.cancel()
            answer.give(.failure(CaptureDeadlinePassed(seconds: seconds)))
        }
    }
}
