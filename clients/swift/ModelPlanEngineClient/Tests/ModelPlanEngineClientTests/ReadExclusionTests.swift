// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanEngineClient

private actor NoConsumer: EngineClientEventConsumer { func consume(_ event: EngineClientEvent) async {} }

private extension ProcessEngineClient {
    func announced() -> [String] { announcedExclusions }
    /// Queues a request and hides members in one turn of the actor, so the writer cannot run in between.
    func queue(_ params: WireRefreshRequestParams, thenHide members: [String], revision: UInt64) async throws -> EngineRequestCompletion {
        let json = try wireJSON(params)
        return try await withCheckedThrowingContinuation { continuation in
            do {
                try enqueue("refresh/request", params: json, purpose: .request, timeout: .seconds(20), continuation: continuation)
                exclusions = (members, revision)
                deliveryAuthority.hide(members)
            } catch { continuation.resume(throwing: error) }
        }
    }
}

final class ReadExclusionTests: XCTestCase {
    private func client() -> ProcessEngineClient {
        ProcessEngineClient(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic"), applicationVersion: "test", allowedEnvironment: [:]), consumer: NoConsumer())
    }

    /// The list outlives an engine: each launch, also a supervisor's restart, carries the current one.
    func testEveryHandshakeCarriesTheCurrentList() async throws {
        let client = client()
        let none = try await client.launchExclusions()
        XCTAssertNil(none, "an app that never named one reads as before")
        await client.exclude(["a", "b"], revision: 1)
        for _ in 0..<2 {
            let list = try await client.launchExclusions()
            XCTAssertEqual(list?.members, ["a", "b"])
        }
        await client.exclude([], revision: 2)
        let shown = try await client.launchExclusions()
        XCTAssertNil(shown)
    }

    func testAnOlderListDoesNotReplaceANewerOne() async throws {
        let client = client()
        await client.exclude(["a"], revision: 2)
        await client.exclude([], revision: 1)
        let list = try await client.launchExclusions()
        XCTAssertEqual(list?.members, ["a"])
    }
}

extension RealBinaryTests {
    /// #2672: the app's check passed, then the subscription was hidden while the request waited for the writer.
    func testAMemberRefreshHiddenWhileItWaitsForTheWriterIsNotSent() async throws {
        let binary = try binary(), home = try home()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: NoConsumer())
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        let named = try WireRefreshRequestParams(member: try WireRefreshMember(
            rowId: "claude", route: .savedLoginApi, subscriptionRef: "0123456789abcdef"))
        // Another hidden member does not hold this one back.
        _ = try await client.queue(named, thenHide: ["fedcba9876543210"], revision: 1)
        do {
            _ = try await client.queue(named, thenHide: ["0123456789abcdef"], revision: 2)
            XCTFail("a hidden subscription's refresh was written")
        } catch EngineClientError.interrupted(.notSent) {}
    }

    /// The bundled engine accepts the list in the handshake and a change after it, and still answers a refresh.
    func testTheRealEngineTakesTheListAtTheHandshakeAndLater() async throws {
        let binary = try binary(), home = try home()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: NoConsumer())
        addTeardownBlock { await client.stop() }
        await client.exclude(["0123456789abcdef"], revision: 1)
        _ = try await client.start()
        let supported = await client.supportsCapability("readExclusionsV1")
        XCTAssertTrue(supported)
        let first = await client.announced()
        XCTAssertEqual(first, ["0123456789abcdef"])
        await client.exclude(["fedcba9876543210"], revision: 2)
        let second = await client.announced()
        XCTAssertEqual(second, ["fedcba9876543210"], "the running engine is told of the change")
        _ = try await client.refresh(try .init(), timeout: nil)
    }
}
