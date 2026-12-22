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

    func testStopDuringEpochConfirmationAllowsReplacementBootstrap() async throws {
        let home = try home(), probe = EventProbe()
        try Data().write(to: home.appendingPathComponent("hold-epoch-confirmation"))
        let client = lifecycleBootstrapClient(home: home, probe: probe)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        try await eventually {
            let rows = await client.deliveredRowRevision == original.revision
            let consent = await client.deliveredConsentRevision == original.revision
            return rows && consent
        }

        // A reply from an unfamiliar epoch closes the gate and starts a confirmation.
        do { _ = try await client.diagnostics(); XCTFail("unconfirmed epoch was delivered") } catch {}
        let marker = home.appendingPathComponent("epoch-confirmation-in-flight")
        try await eventually {
            let pending = await client.epochProbe != nil
            return pending && FileManager.default.fileExists(atPath: marker.path)
        }
        let closed = await client.gateClosed
        XCTAssertTrue(closed)
        XCTAssertFalse(client.isCurrent(original))

        // The sleep path explicitly stops the child before the confirmation reply.
        await client.stop()
        let resumed = Task { try await client.start() }
        defer { resumed.cancel() }
        try await eventually {
            guard let current = await client.context, current.sessionID != original.sessionID else { return false }
            return await client.handshaken && current.floor.storeEpoch == "replacement"
        }
        // Without retiring the old probe, the new handshake succeeds but the gate
        // stays closed and neither bootstrap fact is delivered. Bound the wait.
        try await eventually {
            guard let current = await client.context, client.isCurrent(current) else { return false }
            let rows = await client.deliveredRowRevision == current.revision
            let consent = await client.deliveredConsentRevision == current.revision
            return rows && consent
        }
        let replacement = try await resumed.value
        XCTAssertNotEqual(replacement.sessionID, original.sessionID)
        XCTAssertEqual(replacement.floor.storeEpoch, "replacement")
        let reopened = await client.gateClosed
        XCTAssertFalse(reopened)
        XCTAssertTrue(client.isCurrent(replacement))
        XCTAssertFalse(client.isCurrent(original))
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
