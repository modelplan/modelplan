// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

/// D709 report-only fixtures for the retired Rocket cockpit.
final class FrozenRocketCockpitTests: XCTestCase {
    #if MODELPLAN_TEST_ONLY_SPI
    override func setUp() async throws {
        try await super.setUp()
        await MainActor.run { CommunityCockpitApplicationFactory.verificationFrozenRocket = true }
    }

    override func tearDown() async throws {
        await MainActor.run { CommunityCockpitApplicationFactory.verificationFrozenRocket = false }
        try await super.tearDown()
    }
    #endif
}
