// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import XCTest
@testable import ModelPlanAppIntegration
final class TrapRepeat00: EngineRowsEntryTests {}
final class TrapRepeat01: EngineRowsEntryTests {}
final class TrapRepeat02: EngineRowsEntryTests {}
final class TrapRepeat03: EngineRowsEntryTests {}
final class TrapRepeat04: EngineRowsEntryTests {}
final class TrapRepeat05: EngineRowsEntryTests {}
final class TrapRepeat06: EngineRowsEntryTests {}
final class TrapRepeat07: EngineRowsEntryTests {}
final class TrapRepeat08: EngineRowsEntryTests {}
final class TrapRepeat09: EngineRowsEntryTests {}
final class TrapRepeat10: EngineRowsEntryTests {}
final class TrapRepeat11: EngineRowsEntryTests {}
final class TrapRepeat12: EngineRowsEntryTests {}
final class TrapRepeat13: EngineRowsEntryTests {}
final class TrapRepeat14: EngineRowsEntryTests {}
final class TrapRepeat15: EngineRowsEntryTests {}
final class TrapRepeat16: EngineRowsEntryTests {}
final class TrapRepeat17: EngineRowsEntryTests {}
final class TrapRepeat18: EngineRowsEntryTests {}
final class TrapRepeat19: EngineRowsEntryTests {}
final class TrapRepeat20: EngineRowsEntryTests {}
final class TrapRepeat21: EngineRowsEntryTests {}
final class TrapRepeat22: EngineRowsEntryTests {}
final class TrapRepeat23: EngineRowsEntryTests {}
final class TrapRepeat24: EngineRowsEntryTests {}
final class TrapRepeat25: EngineRowsEntryTests {}
final class TrapRepeat26: EngineRowsEntryTests {}
final class TrapRepeat27: EngineRowsEntryTests {}
final class TrapRepeat28: EngineRowsEntryTests {}
final class TrapRepeat29: EngineRowsEntryTests {}
final class TrapRepeat30: EngineRowsEntryTests {}
final class TrapRepeat31: EngineRowsEntryTests {}
final class TrapRepeat32: EngineRowsEntryTests {}
final class TrapRepeat33: EngineRowsEntryTests {}
final class TrapRepeat34: EngineRowsEntryTests {}
final class TrapRepeat35: EngineRowsEntryTests {}
final class TrapRepeat36: EngineRowsEntryTests {}
final class TrapRepeat37: EngineRowsEntryTests {}
final class TrapRepeat38: EngineRowsEntryTests {}
final class TrapRepeat39: EngineRowsEntryTests {}
final class TrapRepeat40: EngineRowsEntryTests {}
final class TrapRepeat41: EngineRowsEntryTests {}
final class TrapRepeat42: EngineRowsEntryTests {}
final class TrapRepeat43: EngineRowsEntryTests {}
final class TrapRepeat44: EngineRowsEntryTests {}
final class TrapRepeat45: EngineRowsEntryTests {}
final class TrapRepeat46: EngineRowsEntryTests {}
final class TrapRepeat47: EngineRowsEntryTests {}
final class TrapRepeat48: EngineRowsEntryTests {}
final class TrapRepeat49: EngineRowsEntryTests {}
final class TrapRepeat50: EngineRowsEntryTests {}
final class TrapRepeat51: EngineRowsEntryTests {}
final class TrapRepeat52: EngineRowsEntryTests {}
final class TrapRepeat53: EngineRowsEntryTests {}
final class TrapRepeat54: EngineRowsEntryTests {}
final class TrapRepeat55: EngineRowsEntryTests {}
final class TrapRepeat56: EngineRowsEntryTests {}
final class TrapRepeat57: EngineRowsEntryTests {}
final class TrapRepeat58: EngineRowsEntryTests {}
final class TrapRepeat59: EngineRowsEntryTests {}

final class TrapControlTests: XCTestCase {
    private final class Held {
        let died: (Bool) -> Void
        init(_ died: @escaping (Bool) -> Void) { self.died = died }
        deinit { died(Thread.isMainThread) }
    }
    private final class Box: @unchecked Sendable {
        var block: (@Sendable () async throws -> Void)?
        var diedOnMain: Bool?
    }

    /// The block as XCTest got it before.
    @MainActor func testWhatATeardownBlockHoldsIsReleasedOnTheMainThread() async throws {
        let box = Box()
        func prepare() {
            let held = Held { box.diedOnMain = $0 }
            box.block = { @MainActor in await Task.yield(); _ = held }
        }
        prepare()
        XCTAssertNil(box.diedOnMain, "the block holds the object")
        try await Task.detached { try await box.block?(); box.block = nil }.value
        XCTAssertEqual(box.diedOnMain, true)
    }
}
