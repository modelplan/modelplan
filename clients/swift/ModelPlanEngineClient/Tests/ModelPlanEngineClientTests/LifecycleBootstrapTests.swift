// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanEngineClient

extension RealBinaryTests {
    private func lifecycleBootstrapClient(home: URL, probe: EventProbe) -> ProcessEngineClient {
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../tests/fixtures/lifecycle-bootstrap.py").standardizedFileURL
        return ProcessEngineClient(configuration: configuration(script, home: home), consumer: probe)
    }

    func testSameSessionResubscribeAfterClear() async throws {
        let home = try home(), probe = EventProbe()
        let client = lifecycleBootstrapClient(home: home, probe: probe)
        addTeardownBlock { await client.stop() }
        let first = try await client.start()
        try await eventually { await client.deliveredRowRevision == first.revision }
        let sequence = await client.deliveredSequence
        _ = try await client.diagnostics()
        try await eventually {
            guard let current = await client.context, current.revision > first.revision else { return false }
            return await client.deliveredRowRevision == current.revision
        }
        let current = await client.context
        let recoveredSequence = await client.deliveredSequence
        XCTAssertEqual(current?.sessionID, first.sessionID)
        XCTAssertEqual(recoveredSequence, sequence)
        let rows = await probe.rowCount()
        XCTAssertEqual(rows, 2)
        _ = try await client.subscribeRows()
        let duplicateCount = await probe.rowCount()
        XCTAssertEqual(duplicateCount, rows)
        let ordered = await probe.orderedClears()
        XCTAssertTrue(ordered)
    }

    func testConsentChangedDuringBootstrapRecovers() async throws {
        let home = try home(), probe = EventProbe()
        try Data().write(to: home.appendingPathComponent("change-during-bootstrap"))
        let client = lifecycleBootstrapClient(home: home, probe: probe)
        addTeardownBlock { await client.stop() }
        let first = try await client.start()
        try await eventually {
            guard let current = await client.context, current.floor.generation == 2 else { return false }
            let rows = await client.deliveredRowRevision == current.revision
            let facts = await probe.consentReplies().contains { $0.consentGeneration == 2 }
            return rows && facts
        }
        let current = await client.context
        XCTAssertEqual(current?.sessionID, first.sessionID)
        let ordered = await probe.orderedClears()
        XCTAssertTrue(ordered)
    }
}
