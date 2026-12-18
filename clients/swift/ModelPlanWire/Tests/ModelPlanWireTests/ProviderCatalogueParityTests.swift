// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire

final class ProviderCatalogueParityTests: XCTestCase {
    func testProviderCatalogueMatchesEngineJSON() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/provider-descriptors.json").standardizedFileURL
        let expected = try JSONDecoder().decode(ProviderCatalogue.self, from: Data(contentsOf: url))
        XCTAssertEqual(ProviderCatalogue.generated, expected)
    }
}
