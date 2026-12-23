// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanEngineClient

private actor NoConsumer: EngineClientEventConsumer { func consume(_ event: EngineClientEvent) async {} }

final class SystemSignalTests: XCTestCase {
    private func client() -> ProcessEngineClient {
        ProcessEngineClient(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic"), applicationVersion: "test", allowedEnvironment: [:]), consumer: NoConsumer())
    }

    func testSignalsSeenWithoutAnEngineGoIntoTheNextHandshake() async throws {
        let client = client(), now = ContinuousClock.now
        let none = try await client.launchSignals()
        XCTAssertNil(none)
        await client.system(.networkLost, at: now.advanced(by: .seconds(-30)))
        await client.system(.wake, at: now.advanced(by: .seconds(-4)))
        let signals = try await client.launchSignals() ?? []
        XCTAssertEqual(signals.map(\.kind), [.wake, .networkLost])
        XCTAssertGreaterThanOrEqual(signals[0].agoMs, 4_000)
        XCTAssertGreaterThanOrEqual(signals[1].agoMs, 30_000)
    }

    func testAnOlderReportDoesNotReplaceANewerOne() async throws {
        let client = client(), now = ContinuousClock.now
        await client.system(.networkReturned, at: now)
        await client.system(.networkLost, at: now.advanced(by: .seconds(-1)))
        await client.system(.wake, at: now)
        await client.system(.wake, at: now.advanced(by: .seconds(-60)))
        let signals = try await client.launchSignals() ?? []
        XCTAssertEqual(signals.map(\.kind), [.wake])
        XCTAssertLessThan(signals[0].agoMs, 60_000)
    }

    /// Issue #2157: an older engine refuses a handshake that names a kind it does not know, so the unlock never goes
    /// there. It is kept, and each launch marks it as not yet reported.
    func testUnlockIsKeptOutOfTheHandshake() async throws {
        let client = client(), now = ContinuousClock.now
        await client.system(.unlock, at: now)
        await client.system(.unlock, at: now.advanced(by: .seconds(-5)))
        let alone = try await client.launchSignals()
        XCTAssertNil(alone)
        await client.system(.wake, at: now)
        let signals = try await client.launchSignals() ?? []
        XCTAssertEqual(signals.map(\.kind), [.wake])
        let unlocked = await client.unlockedAt, announced = await client.announcedUnlock
        XCTAssertEqual(unlocked, now, "an older report does not replace a newer one")
        XCTAssertNil(announced)
    }
}
