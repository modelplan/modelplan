// SPDX-License-Identifier: MIT
import XCTest

/// Runs an asynchronous teardown block on the main thread and lets go of it there.
///
/// XCTest runs such a block in a task and frees it on that task's thread, sometimes after the next test has started. A block
/// that holds the app is then its last owner, and the app and its windows are destroyed on that thread: the main actor's
/// check in their `deinit` ends the test process with signal 5 and no message (#4465).
final class MainTeardown: @unchecked Sendable {
    private var block: (@MainActor () async -> Void)?
    private init(_ block: @escaping @MainActor () async -> Void) { self.block = block }

    @MainActor private func run() async {
        guard let block else { return }
        self.block = nil
        await block()
    }

    /// What XCTest may free on any thread: after its run it holds nothing.
    static func releasingOnMain(_ block: @escaping @MainActor () async -> Void) -> @Sendable () async throws -> Void {
        let held = MainTeardown(block)
        return { await held.run() }
    }
}

extension XCTestCase {
    /// For every teardown block of the main actor. `native_test_partition.py check` refuses XCTest's own method for one: an
    /// overload of the same name is no help, Swift goes on choosing XCTest's.
    func tearDownOnMain(_ block: @escaping @MainActor () async -> Void) {
        let released: @Sendable () async throws -> Void = MainTeardown.releasingOnMain(block)
        addTeardownBlock(released)
    }
}
