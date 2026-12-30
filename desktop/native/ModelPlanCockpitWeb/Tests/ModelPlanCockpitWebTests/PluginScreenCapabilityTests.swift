// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanCockpitWeb

final class PluginScreenCapabilityTests: XCTestCase {
  @MainActor func testTERejectsScreenRequestsAndDropsHeldRocketRequest() async {
    let coordinator = EngineCockpitCoordinator { _ in fatalError("No page needed") }
    coordinator.openPluginScreen("resources")
    XCTAssertEqual(coordinator.pluginScreenRequest, "resources")
    coordinator.updateAppearance(.init(theme: .night, locale: .en, profile: .full, skin: .teBlack))
    XCTAssertNil(coordinator.pluginScreenRequest)
    for id in ["calendar", "resources", "placeholder"] {
      coordinator.openPluginScreen(id)
      XCTAssertNil(coordinator.pluginScreenRequest)
    }
    coordinator.updateAppearance(.init(theme: .night, locale: .en, profile: .full, skin: .graphite))
    coordinator.openPluginScreen("calendar")
    XCTAssertEqual(coordinator.pluginScreenRequest, "calendar")
    await coordinator.shutdown()
  }
}
