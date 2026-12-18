// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire

final class ProviderCatalogueParityTests: XCTestCase {
    func testProviderCatalogueParity() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let source = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/provider-descriptors.json"))
        let expected = try JSONSerialization.jsonObject(with: source) as? NSDictionary
        let actual = try JSONSerialization.jsonObject(with: JSONEncoder().encode(GeneratedProviders.catalogue)) as? NSDictionary
        XCTAssertNotNil(expected)
        XCTAssertEqual(actual, expected)
    }
}
