// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanResourceLookup

final class ResourceLookupTests: XCTestCase {
    func testRelocatedAppNeverEvaluatesSwiftPMAccessorEvenWhenMissing() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: root) }
        let app = root.appendingPathComponent("Moved ModelPlan.app")
        let resources = app.appendingPathComponent("Contents/Resources/Example_Example.bundle")
        func forbidden() -> Bundle { XCTFail("An app must never consult the build folder"); return .main }
        func lookup() -> URL? {
            ResourceLookup.file("Example", path: "Scenes/silver.json", appURL: app, module: forbidden())
        }
        XCTAssertNil(lookup())
        for prefix in ["", "Contents/Resources/"] {
            let path = resources.appendingPathComponent(prefix + "Scenes/silver.json")
            try fm.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("{}".utf8).write(to: path)
            XCTAssertEqual(lookup()?.path, path.path)
            try fm.removeItem(at: path)
            XCTAssertNil(lookup())
        }
    }
}
