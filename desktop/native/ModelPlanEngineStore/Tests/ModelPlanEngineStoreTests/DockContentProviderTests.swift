// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
import ModelPlanEngineClient
@testable import ModelPlanEngineStore

@MainActor final class DockContentProviderTests: XCTestCase {
    private func rows() throws -> WireRowsSnapshot {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        return try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: root.appendingPathComponent("WireRowsSnapshot.json")))
    }
    private func context() -> EngineDeliveryContext {
        .init(sessionID: "synthetic-u6", floor: .init(storeEpoch: "synthetic-u6", generation: 7), revision: 1)
    }
    func testAcceptedRowsReachTheirDeclaredSurfacesAndClearSynchronously() async throws {
        let store = EngineStore()
        let actual = EngineDockMenuProvider(store: store)
        XCTAssertEqual(actual.dockContent.status, .loading)
        let fixture = try rows(), context = context()
        let reply = EngineReply(envelope: try WireEnvelope(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 7, data: fixture), delivery: context)
        await store.consume(.rowsChanged(reply, invalidRowCount: 0))
        XCTAssertEqual(actual.dockContent.status, .ready)
        XCTAssertEqual(actual.dockContent.dockRows.map(\.id), ["codex"])
        XCTAssertEqual(actual.dockContent.menuRows.map(\.id), [])
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        XCTAssertEqual(try encoder.encode(actual.dockContent.dockRows), try encoder.encode(fixture.projection.rows.filter { $0.surfaces.contains(.dock) }))
        var clearedInsideCallback = false
        actual.dockContentDidChange = {
            if actual.dockContent.status == .cleared {
                clearedInsideCallback = true
                XCTAssertTrue(actual.dockContent.dockRows.isEmpty)
                XCTAssertTrue(actual.dockContent.menuRows.isEmpty)
                XCTAssertNil(actual.dockContent.summary)
            }
        }
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: context.floor)))
        XCTAssertTrue(clearedInsideCallback)
        XCTAssertEqual(actual.dockContent.status, .cleared)
    }
    func testLoadingFailureEmptyAndRestartAreDistinctWithoutReclassifyingRows() async throws {
        let store = EngineStore(), context = context()
        let provider = EngineDockMenuProvider(store: store)
        XCTAssertEqual(provider.dockContent.status, .loading)
        await store.consume(.featureFailure(.rows, .featureDecode(.rows)))
        XCTAssertEqual(provider.dockContent.status, .failed)
        XCTAssertTrue(provider.dockContent.dockRows.isEmpty)
        let captured = try rows()
        let empty = try WireRowsSnapshot(sequence: 8, projection: .init(rowsVersion: 1, rows: [], rowsSummary: captured.projection.rowsSummary))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 7, data: empty), delivery: context), invalidRowCount: 0))
        XCTAssertEqual(provider.dockContent.status, .empty)
        XCTAssertNotNil(provider.dockContent.summary)
        await store.consume(.featureFailure(.history, .featureDecode(.history)))
        XCTAssertEqual(provider.dockContent.status, .empty)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: context, nextFloor: nil)))
        XCTAssertEqual(provider.dockContent.status, .cleared)
        await store.consume(.connection(.starting))
        XCTAssertEqual(provider.dockContent.status, .loading)
    }

    /// b8-owner-63 (Pulse UsageStore: the last good reading stays while a pass is slow or refused): an engine connection
    /// that drops or restarts under the same consent never puts the widget through a privacy clear; the engine's next rows
    /// end the hold. Back under another consent floor, the held readings are withdrawn first. A consent clear is never held.
    func testAnEngineRestartUnderTheSameConsentKeepsTheReadingAndAnotherFloorClearsIt() async throws {
        let fixture = try rows()
        for sameFloor in [true, false] {
            let store = EngineStore(), first = context()
            let provider = EngineDockMenuProvider(store: store)
            func publish(_ c: EngineDeliveryContext) async throws {
                await store.consume(.connection(.ready(c))); await store.consume(.context(c))
                await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: c.sessionID, storeEpoch: c.floor.storeEpoch, consentGeneration: c.floor.generation, data: fixture), delivery: c), invalidRowCount: 0))
            }
            try await publish(first)
            XCTAssertEqual(provider.dockContent.status, .ready)
            var statuses: [DockContentStatus] = []
            provider.dockContentDidChange = { statuses.append(provider.dockContent.status) }
            await store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: first, nextFloor: first.floor)))
            XCTAssertTrue(provider.holdsLastReading, "the reading is held while the engine is away")
            await store.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
            await store.consume(.clearPrivateViews(.init(revision: 3, reason: .protocolFault, previous: nil, nextFloor: first.floor)))
            XCTAssertTrue(provider.holdsLastReading, "a second drop before the engine is back keeps the hold")
            XCTAssertFalse(statuses.contains(.cleared), "no privacy clear while the engine is away: \(statuses)")
            let next = EngineDeliveryContext(sessionID: "synthetic-u6-next",
                floor: sameFloor ? first.floor : .init(storeEpoch: "synthetic-u6-other", generation: 1), revision: 4)
            try await publish(next)
            XCTAssertFalse(provider.holdsLastReading)
            XCTAssertEqual(provider.dockContent.status, .ready)
            XCTAssertEqual(statuses.contains(.cleared), !sameFloor, sameFloor ? "same consent: the new rows replace the held ones" : "another floor: withdrawn first")
        }
        let store = EngineStore(), first = context()
        let provider = EngineDockMenuProvider(store: store)
        await store.consume(.connection(.ready(first))); await store.consume(.context(first))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: first.sessionID, storeEpoch: first.floor.storeEpoch, consentGeneration: first.floor.generation, data: fixture), delivery: first), invalidRowCount: 0))
        for reason in [EngineInvalidationReason.generationAdvanced, .epochChanged, .stopped] {
            await store.consume(.clearPrivateViews(.init(revision: 9, reason: reason, previous: first, nextFloor: first.floor)))
            XCTAssertFalse(provider.holdsLastReading, "\(reason) is never held")
            XCTAssertEqual(provider.dockContent.status, .cleared)
        }
    }

    /// #2157 L4: the replacement child's first floor arrives as `generationAdvanced` even when unchanged. That keeps the
    /// hold; an advanced floor (a revoke while the engine was away) clears at once.
    func testTheReplacementChildsUnchangedFloorKeepsTheHoldAndAnAdvancedFloorEndsIt() async throws {
        for advanced in [false, true] {
            let store = EngineStore(), first = context()
            let provider = EngineDockMenuProvider(store: store)
            await store.consume(.connection(.ready(first))); await store.consume(.context(first))
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: first.sessionID, storeEpoch: first.floor.storeEpoch, consentGeneration: first.floor.generation, data: try rows()), delivery: first), invalidRowCount: 0))
            await store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: first, nextFloor: first.floor)))
            XCTAssertTrue(provider.holdsLastReading)
            let floor = EngineConsentFloor(storeEpoch: first.floor.storeEpoch, generation: advanced ? 8 : 7)
            let next = EngineDeliveryContext(sessionID: "synthetic-u6-next", floor: floor, revision: 3)
            await store.consume(.clearPrivateViews(.init(revision: 3, reason: .generationAdvanced, previous: next, nextFloor: floor)))
            XCTAssertEqual(provider.holdsLastReading, !advanced)
            if advanced { XCTAssertEqual(provider.dockContent.status, .cleared) }
        }
    }

    /// The host's hold limit ends a hold that lasts; nothing is shown from it after that.
    func testReleasingAHoldEndsIt() async throws {
        let store = EngineStore(), first = context()
        let provider = EngineDockMenuProvider(store: store)
        await store.consume(.connection(.ready(first))); await store.consume(.context(first))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: first.sessionID, storeEpoch: first.floor.storeEpoch, consentGeneration: first.floor.generation, data: try rows()), delivery: first), invalidRowCount: 0))
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: first, nextFloor: first.floor)))
        XCTAssertTrue(provider.holdsLastReading)
        var changes = 0; provider.dockContentDidChange = { changes += 1 }
        provider.releaseHold()
        XCTAssertFalse(provider.holdsLastReading); XCTAssertEqual(changes, 1)
        XCTAssertTrue(provider.dockContent.dockRows.isEmpty)
    }

}
