// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// b8-owner-55 (D549): the cockpit's detection list from the engine's consent facts.
@MainActor final class CockpitDetectionBridgeTests: XCTestCase {
    func testNothingBeforeFactsThenDetectedFirstWithProductNames() {
        XCTAssertNil(CockpitDetectionBridge.tools(settingsTools: [("codex", true)], hasFacts: false, isReading: { _ in false }))
        let tools = CockpitDetectionBridge.tools(settingsTools: [("codex", true), ("claude", false), ("zai", false)], hasFacts: true, isReading: { _ in false })
        XCTAssertEqual(tools, [.init(id: "codex", name: "Codex", detected: true), .init(id: "claude", name: "Claude Code", detected: false),
                               .init(id: "zai", name: "ZCode / GLM", detected: false)])
    }
    func testADetectedToolThatAlreadyReadsIsNotOfferedAgain() {
        let tools = CockpitDetectionBridge.tools(settingsTools: [("codex", true), ("claude", true)], hasFacts: true, isReading: { $0 == "codex" })
        XCTAssertEqual(tools?.map(\.id), ["claude"])
    }
    func testAtMostThirtyTwoUniqueValidTools() {
        let many = (0..<40).map { (tool: "t\($0)", detected: false) } + [("t1", true), ("Bad Id", true)]
        let tools = CockpitDetectionBridge.tools(settingsTools: many, hasFacts: true, isReading: { _ in false }) ?? []
        XCTAssertEqual(tools.count, 32)
        XCTAssertEqual(Set(tools.map(\.id)).count, 32)
        XCTAssertFalse(tools.contains { $0.id == "Bad Id" })
    }
}
