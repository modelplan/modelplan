// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// b8-owner-55 (D549): the cockpit's detection list from the engine's consent facts.
@MainActor final class CockpitDetectionBridgeTests: XCTestCase {
    func testNothingBeforeFactsThenDetectedFirstWithProductNames() {
        XCTAssertNil(CockpitDetectionBridge.tools(settingsTools: [(tool: "codex", detected: true)], hasFacts: false, isReading: { _ in false }))
        let tools = CockpitDetectionBridge.tools(settingsTools: [(tool: "claude", detected: false), (tool: "codex", detected: true), (tool: "zai", detected: false)], hasFacts: true, isReading: { _ in false })
        XCTAssertEqual(tools, [.init(id: "codex", name: "Codex", detected: true), .init(id: "claude", name: "Claude Code", detected: false),
                               .init(id: "zai", name: "ZCode / GLM", detected: false)])
    }
    func testADetectedToolThatAlreadyReadsIsNotOfferedAgain() {
        let tools = CockpitDetectionBridge.tools(settingsTools: [(tool: "codex", detected: true), (tool: "claude", detected: true)], hasFacts: true, isReading: { $0 == "codex" })
        XCTAssertEqual(tools?.map(\.id), ["claude"])
    }
    /// macrevb-1463-1: with no tool reading the engine refuses the cockpit query, so the page must be told to show the guide.
    func testIdleWhenNoToolReads() {
        XCTAssertTrue(CockpitDetectionBridge.isIdle(settingsTools: ["codex", "claude"], isReading: { _ in false }))
        XCTAssertFalse(CockpitDetectionBridge.isIdle(settingsTools: ["codex", "claude"], isReading: { $0 == "codex" }))
    }
    func testAtMostThirtyTwoUniqueValidTools() {
        var many: [(tool: String, detected: Bool)] = (0..<40).map { (tool: "t\($0)", detected: false) }
        many.append((tool: "t1", detected: true)); many.append((tool: "Bad Id", detected: true))
        let tools = CockpitDetectionBridge.tools(settingsTools: many, hasFacts: true, isReading: { _ in false }) ?? []
        XCTAssertEqual(tools.count, 32)
        XCTAssertEqual(Set(tools.map(\.id)).count, 32)
        XCTAssertFalse(tools.contains { $0.id == "Bad Id" })
    }
}
