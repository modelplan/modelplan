// SPDX-License-Identifier: MIT
import XCTest

@MainActor final class DesignCapture4084: XCTestCase {
    func testHostedDesignCapture4084Lamps() throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try TEWidgetTileFaceTests.compareLamps(into: out)
    }
}
