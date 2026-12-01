// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanInstruments

/// D514: this package's copy of the run-out wording reads the same shared fixture as ModelPlanDock's `RunOutWording`.
final class EngineRunOutWordingTests: XCTestCase {
    private struct Forms: Decodable { let relative: String; let narrow: String }
    private struct Case: Decodable { let duration: String; let en: Forms; let zh: Forms }
    private struct Fixture: Decodable { let relative: [Case] }

    func testReadsTheSharedFixture() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/run-out-wording.json").standardizedFileURL
        let cases = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url)).relative
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            XCTAssertEqual(RunOutWording.relative(c.duration, english: true), c.en.relative)
            XCTAssertEqual(RunOutWording.narrow(c.duration, english: true), c.en.narrow)
            XCTAssertEqual(RunOutWording.relative(c.duration, english: false), c.zh.relative)
            XCTAssertEqual(RunOutWording.narrow(c.duration, english: false), c.zh.narrow)
        }
    }
}
