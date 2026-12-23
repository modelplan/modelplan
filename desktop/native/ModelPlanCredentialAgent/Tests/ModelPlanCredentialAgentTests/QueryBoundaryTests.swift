// SPDX-License-Identifier: MIT
import XCTest
import Security
import LocalAuthentication
import ModelPlanWire
import ModelPlanEngineClient
@testable import ModelPlanCredentialAgent

private final class BoundaryMatcher: ItemMatching, @unchecked Sendable {
    let entered = DispatchSemaphore(value: 0), releaseEnumeration = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var count = 0
    private let query: FixedItemQuery
    private let afterEnumeration: @Sendable () -> Void
    init(query: FixedItemQuery = .init(interactive: true), afterEnumeration: @escaping @Sendable () -> Void = {}) {
        self.query = query; self.afterEnumeration = afterEnumeration
    }
    var calls: Int { lock.lock(); defer { lock.unlock() }; return count }
    func waitForEnumeration() { XCTAssertEqual(entered.wait(timeout: .now() + 2), .success) }
    func copyMatching(_ attributes: [String: Any]) -> ItemMatch {
        XCTAssertEqual((attributes[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed, !query.interactive)
        lock.lock(); count += 1; let n = count; lock.unlock()
        if n == 1 {
            entered.signal(); _ = releaseEnumeration.wait(timeout: .now() + 3)
            var item: [String: Any] = [kSecAttrService as String: query.service, kSecValuePersistentRef as String: Data([1])]
            if let account = query.account { item[kSecAttrAccount as String] = account }
            afterEnumeration()
            return .init(status: errSecSuccess, value: [item])
        }
        XCTAssertEqual(attributes[kSecReturnData as String] as? Bool, true)
        return .init(status: errSecSuccess, value: Data(#"{"claudeAiOauth":{"accessToken":"BOUNDARY_FAKE_CANARY","expiresAt":4102444800000,"scopes":["user:profile"]}}"#.utf8))
    }
}
private final class BoundaryReader: FixedItemReading, @unchecked Sendable {
    let backend: SecurityItemReader
    let finished = DispatchSemaphore(value: 0)
    init(_ matcher: BoundaryMatcher, queue: DispatchQueue? = nil) {
        backend = queue.map { SecurityItemReader(matcher: matcher, queue: $0) } ?? SecurityItemReader(matcher: matcher)
    }
    func read(_ query: FixedItemQuery, authorize: @escaping @Sendable () -> ItemReadTermination?) async -> ItemRead {
        defer { finished.signal() }
        return await backend.read(query, authorize: authorize)
    }
    func waitForFinish() { XCTAssertEqual(finished.wait(timeout: .now() + 2), .success) }
}
private final class BoundaryAuthority: @unchecked Sendable {
    let lock = NSLock()
    private var valid = true
    func current() -> Bool { lock.lock(); defer { lock.unlock() }; return valid }
    func revoke() { lock.lock(); valid = false; lock.unlock() }
}
final class QueryBoundaryTests: XCTestCase {
    private func reproduce(_ stop: String) async throws {
        let matcher = BoundaryMatcher(), authority = BoundaryAuthority(), reader = BoundaryReader(matcher)
        let agent = NativeCredentialAgent(reader: reader, isCurrent: { _ in authority.current() })
        let operation = EngineCredentialOperation(request: try .init(operationId: UUID().uuidString, provider: "claude", scope: "claude.account_usage.saved_login", interactive: true),
            delivery: .init(sessionID: "session", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1),
            deadline: .now.advanced(by: .seconds(stop == "timeout" ? 0.15 : 2)), userAction: .init(id: UUID()), confirmConsent: { true })
        let task = Task { await agent.handle(operation) }
        await Task.detached { matcher.waitForEnumeration() }.value
        let result: WireCredentialResult
        if stop == "cancel" {
            task.cancel(); result = await task.value; matcher.releaseEnumeration.signal()
        } else if stop == "timeout" {
            result = await task.value; matcher.releaseEnumeration.signal()
        } else {
            if stop == "revoke" { authority.revoke() }
            matcher.releaseEnumeration.signal(); result = await task.value
        }
        await Task.detached { reader.waitForFinish() }.value
        XCTAssertEqual(matcher.calls, stop == "none" ? 2 : 1, "A terminal operation must never start the second interactive OS query")
        XCTAssertEqual(result.outcome, stop == "none" ? .ok : stop == "timeout" ? .timeout : .canceled)
        if stop != "none" { XCTAssertNil(result.accessToken) }
    }
    func testCancelWhileEnumerationBlockedSuppressesSecretQuery() async throws { try await reproduce("cancel") }
    func testExpiryWhileEnumerationBlockedSuppressesSecretQuery() async throws { try await reproduce("timeout") }
    func testRevokeWhileEnumerationBlockedSuppressesSecretQuery() async throws { try await reproduce("revoke") }
    func testActiveInteractiveOperationStillReadsAfterEnumeration() async throws { try await reproduce("none") }

    func testCommittedRevokeBeforePasswordQueryWithNotificationsWithheld() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let generation = home.appendingPathComponent("consent-generation")
        let granted = Data("1".utf8)
        for (provider, query) in [("claude", FixedItemQuery(interactive: false)), ("zai", FixedItemQuery(interactive: false, zcodeHome: home.path))] {
            try granted.write(to: generation, options: .atomic)
            let matcher = BoundaryMatcher(query: query), reader = BoundaryReader(matcher)
            let agent = NativeCredentialAgent(reader: reader, isCurrent: { _ in true }, home: home.path)
            let operation = EngineCredentialOperation(request: try .init(operationId: UUID().uuidString, provider: provider,
                scope: "\(provider).account_usage.saved_login", interactive: false),
                delivery: .init(sessionID: "session", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1),
                deadline: .now.advanced(by: .seconds(5)), userAction: nil, confirmConsent: {
                    (try? Data(contentsOf: generation)) == granted
                })
            let task = Task { await agent.handle(operation) }
            await Task.detached { matcher.waitForEnumeration() }.value
            try Data("2".utf8).write(to: generation, options: .atomic)
            matcher.releaseEnumeration.signal()
            let result = await task.value
            await Task.detached { reader.waitForFinish() }.value
            XCTAssertEqual(matcher.calls, 1, "\(provider) password query ran after the committed revoke")
            XCTAssertEqual(result.outcome, .denied)
            XCTAssertNil(result.accessToken)
        }
    }

    func testQueuedPasswordQueryRechecksConsentOnWorker() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let generation = directory.appendingPathComponent("consent-generation")
        let granted = Data("1".utf8)
        try granted.write(to: generation, options: .atomic)
        let worker = DispatchQueue(label: "ModelPlan.test.queued-keychain")
        let probed = DispatchSemaphore(value: 0)
        let queued = DispatchSemaphore(value: 0), resume = DispatchSemaphore(value: 0)
        defer { resume.signal() }
        let matcher = BoundaryMatcher(query: .init(interactive: false), afterEnumeration: {
            worker.async {
                queued.signal()
                _ = resume.wait(timeout: .now() + 5)
            }
        })
        let reader = BoundaryReader(matcher, queue: worker)
        let agent = NativeCredentialAgent(reader: reader, isCurrent: { _ in true })
        let operation = EngineCredentialOperation(request: try .init(operationId: UUID().uuidString, provider: "claude",
            scope: "claude.account_usage.saved_login", interactive: false),
            delivery: .init(sessionID: "session", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1),
            deadline: .now.advanced(by: .seconds(10)), userAction: nil, confirmConsent: {
                let allowed = (try? Data(contentsOf: generation)) == granted
                probed.signal()
                return allowed
            })
        let task = Task { await agent.handle(operation) }
        await Task.detached { matcher.waitForEnumeration() }.value
        matcher.releaseEnumeration.signal()
        await Task.detached {
            XCTAssertEqual(queued.wait(timeout: .now() + 2), .success)
            XCTAssertEqual(probed.wait(timeout: .now() + 2), .success)
        }.value
        try Data("2".utf8).write(to: generation, options: .atomic)
        resume.signal()
        let result = await task.value
        await Task.detached { reader.waitForFinish() }.value
        XCTAssertEqual(matcher.calls, 1, "the queued password query must see revocation before it starts")
        XCTAssertEqual(result.outcome, .denied)
        XCTAssertNil(result.accessToken)
    }
}
