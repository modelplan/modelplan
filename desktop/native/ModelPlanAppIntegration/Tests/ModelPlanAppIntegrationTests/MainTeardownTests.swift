// SPDX-License-Identifier: MIT
import XCTest

final class MainTeardownTests: XCTestCase {
    private final class Held {
        let died: (Bool) -> Void
        init(_ died: @escaping (Bool) -> Void) { self.died = died }
        deinit { died(Thread.isMainThread) }
    }
    private final class Box: @unchecked Sendable {
        var block: (@Sendable () async throws -> Void)?
        var diedOnMain: Bool?
    }

    /// #4465: the object is still held when the block's task ends on another thread, as XCTest does it.
    @MainActor func testWhatATeardownBlockHoldsIsReleasedOnTheMainThread() async throws {
        let box = Box()
        func prepare() {
            let held = Held { box.diedOnMain = $0 }
            box.block = MainTeardown.releasingOnMain { await Task.yield(); _ = held }
        }
        prepare()
        XCTAssertNil(box.diedOnMain, "the block holds the object")
        try await Task.detached { try await box.block?(); box.block = nil }.value
        XCTAssertEqual(box.diedOnMain, true)
    }

    @MainActor func testATeardownBlockOfThisTargetTakesThatWay() {
        let before = MainTeardown.registered
        addTeardownBlock { @MainActor in await Task.yield() }
        XCTAssertEqual(MainTeardown.registered, before + 1)
    }
}
