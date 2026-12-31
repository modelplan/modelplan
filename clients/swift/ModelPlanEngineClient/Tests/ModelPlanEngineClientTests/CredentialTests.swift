// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanEngineClient
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

private let credentialScope = "claude.account_usage.saved_login"
private let tokenCanary = "U4B-SYNTHETIC-TOKEN-CANARY"

final class CredentialPipeTests: XCTestCase {
    func testWithdrawalWhileFirstWriteIsBlocked() async throws {
        try await checkWithdrawal(afterPartialWrite: false)
    }

    func testWithdrawalAfterPartialWriteCompletesFrame() async throws {
        try await checkWithdrawal(afterPartialWrite: true)
    }

    private func checkWithdrawal(afterPartialWrite: Bool) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: folder) }
        let helper = folder.appendingPathComponent("engine")
        let drain = folder.appendingPathComponent("drain")
        try """
        #!/bin/sh
        while [ ! -f "$HOME/drain" ]; do sleep 0.01; done
        exec cat
        """.write(to: helper, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
        let config = EngineClientConfiguration(executableURL: helper, applicationVersion: "test",
            allowedEnvironment: ["HOME": folder.path, "PATH": "/bin:/usr/bin"])
        let (lines, output) = AsyncStream<Data>.makeStream()
        let engine = try EngineProcess(id: UUID(), configuration: config, writeTimeout: 5,
            frame: { _, line in output.yield(line) }, ended: { _, _ in output.finish() })
        addTeardownBlock {
            try? Data().write(to: drain)
            _ = await engine.finish()
        }

        let pipe = try XCTUnwrap(engine.process.standardInput as? Pipe)
        let fd = pipe.fileHandleForWriting.fileDescriptor
        var prefix = Data()
        if !afterPartialWrite {
            // Fill even the last few bytes, independent of the platform's pipe capacity.
            let block = [UInt8](repeating: 120, count: 4096)
            var size = block.count
            while true {
                let count = write(fd, block, size)
                if count > 0 { prefix.append(contentsOf: block.prefix(count)); continue }
                guard count == -1, errno == EAGAIN else { throw TestFailure.childFailed }
                if size == 1 { break }
                size = 1
            }
        }

        let authority = DeliveryAuthority()
        let delivery = EngineDeliveryContext(sessionID: "test", floor: .init(storeEpoch: "test", generation: 1), revision: 1)
        authority.replace(with: delivery)
        let admitted = DispatchSemaphore(value: 0)
        let frame = Data(repeating: 121, count: afterPartialWrite ? 1 << 20 : 1) + Data([10])
        let sending = Task {
            try await engine.send(frame) {
                let allowed = authority.isCurrent(delivery)
                admitted.signal()
                return allowed
            }
        }
        try await eventually { admitted.wait(timeout: .now()) == .success }
        try await eventually {
            var descriptor = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            return poll(&descriptor, 1, 0) == 0
        }
        // Give the writer a poll interval with the reader still held.
        try await Task.sleep(for: .milliseconds(50))
        authority.replace(with: nil)
        try Data().write(to: drain)
        let sent = try await sending.value
        XCTAssertEqual(sent, afterPartialWrite)
        // Terminate the prefix and expose even a stray byte to the line reader.
        if !afterPartialWrite { try await engine.send(Data([10])) }
        await engine.closeInput()
        var received = Data()
        for await line in lines { received.append(line); received.append(10) }
        let expected = afterPartialWrite ? frame : prefix + Data([10])
        XCTAssertTrue(received == expected, "received \(received.count) bytes, expected \(expected.count)")
    }
}

actor SyntheticAgent: CredentialAgent {
    enum Mode { case success, wrongOperation, blocked, refusedWhenReleased, consentBetweenQueries, expired, oversized }
    let mode: Mode
    var calls: [EngineCredentialOperation] = []
    var wait: CheckedContinuation<Void, Never>?
    var sawCancellation = false
    var passwordQueries = 0
    init(_ mode: Mode) { self.mode = mode }
    func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult {
        calls.append(operation)
        if mode == .blocked || mode == .refusedWhenReleased || mode == .consentBetweenQueries {
            await withCheckedContinuation { wait = $0 }
            sawCancellation = Task.isCancelled
        }
        if mode == .refusedWhenReleased {
            return try! WireCredentialResult(operationId: operation.request.operationId, outcome: .denied)
        }
        if mode == .consentBetweenQueries {
            guard await operation.confirmConsent() else {
                return try! WireCredentialResult(operationId: operation.request.operationId, outcome: .denied)
            }
            passwordQueries += 1
        }
        return try! WireCredentialResult(operationId: mode == .wrongOperation ? "mismatch" : operation.request.operationId,
            outcome: WireCredentialOutcome(rawValue: "ok"), accessToken: mode == .oversized ? String(repeating: "x", count: 65_537) : tokenCanary,
            expiresAt: mode == .expired ? try! WireTimestamp("2000-01-01T00:00:00Z") : nil)
    }
    func release() { wait?.resume(); wait = nil }
    func count() -> Int { calls.count }
    func latest() -> EngineCredentialOperation? { calls.last }
}

extension ProcessEngineClient {
    func credentialResultsSettled() -> Bool {
        !seenCredentialOperations.isEmpty && credentialRequests.isEmpty && credentialWorkers.isEmpty &&
            !pending.values.contains { $0.purpose == .credentialResult }
    }

    // Test-only scheduling control: stop the writer only after its real queue
    // drains, then exercise ingress before either writer admission or completion.
    func holdIdleCredentialWriter() -> Bool {
        guard !writerRunning, pending.isEmpty else { return false }
        writerRunning = true
        return true
    }
    func credentialResultIsQueued() -> Bool {
        credentialWorkers.isEmpty && pending.values.contains { $0.purpose == .credentialResult }
    }
    func credentialReadHasReturned() -> Bool {
        pending.values.contains { $0.purpose == .credentialProbe || $0.purpose == .credentialResult }
    }
    /// Offers a frame for a delivery that was withdrawn after the writer had already admitted the frame.
    func writeAfterWithdrawal() async throws -> Bool {
        guard let process = child, let delivery = context else { throw TestFailure.childFailed }
        let authority = deliveryAuthority
        guard authority.isCurrent(delivery) else { throw TestFailure.childFailed }
        let frame = Data(#"{"jsonrpc":"2.0","id":"withdrawn","method":"credentials/result","params":{}}"#.utf8) + Data("\n".utf8)
        authority.replace(with: nil)
        defer { authority.replace(with: delivery) }
        return try await process.send(frame, admit: { authority.isCurrent(delivery) })
    }
    func resumeCredentialWriter() {
        writerRunning = false
        pumpWriter()
    }
    func forwardHeldCredentialProbe() async throws {
        guard writerRunning, let process = child, let message = nextWrite(process.id),
              let key = message.key, pending[key]?.purpose == .credentialProbe else { throw TestFailure.childFailed }
        try await process.send(message.data)
    }
    func replayCredentialBeforeWriteCompletes(admitWrite: Bool, expire: Bool) async throws -> Int {
        guard writerRunning, let process = child, let waiting = credentialRequests["claude"], let facts,
              case .object(var fields) = try wireJSON(facts) else { throw TestFailure.childFailed }
        // Dequeue without completing the write to force the second vulnerable
        // interval as well as the interval before nextWrite.
        let admitted = admitWrite ? nextWrite(process.id) : nil
        if admitWrite && admitted?.credentialOperation != waiting.request.operationId { throw TestFailure.childFailed }
        fields["data"] = try wireJSON(waiting.request)
        let duplicate = WireJSONValue.object(["jsonrpc": .string("2.0"), "method": .string("credentials/request"), "params": .object(fields)])
        let changed = WireJSONValue.object(["jsonrpc": .string("2.0"), "method": .string("consent/changed"), "params": try wireJSON(facts)])
        receive(process.id, bytes: try JSONEncoder().encode(duplicate))
        receive(process.id, bytes: try JSONEncoder().encode(changed))
        // Expiry must retire admission metadata without appending a timeout
        // after a result is queued. An admitted write can already be in flight.
        if expire { credentialExpired("claude", operation: waiting.request.operationId) }
        let results = pending.values.filter { $0.purpose == .credentialResult }.count
        if let admitted {
            try await process.send(admitted.data)
            writeCompleted(admitted, child: process.id)
        }
        writerRunning = false
        pumpWriter()
        return results
    }
}

extension RealBinaryTests {
    func credentialHome() throws -> URL {
        let root = try home()
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".claude"), withIntermediateDirectories: true)
        return root
    }
    func assertNoCanary(_ home: URL, probe: EventProbe) async throws {
        let eventStrings = await probe.events.map { String(describing: $0) }
        XCTAssertFalse(eventStrings.contains { $0.contains(tokenCanary) }, "token reached UI event path")
        try assertNoCanaryFiles(home)
    }
    func assertNoCanaryFiles(_ home: URL) throws {
        let enumeration = FileManager.default.enumerator(at: home, includingPropertiesForKeys: nil)!
        for case let file as URL in enumeration {
            if let data = try? Data(contentsOf: file) {
                XCTAssertFalse(data.range(of: Data(tokenCanary.utf8)) != nil, "token persisted in synthetic home")
            }
        }
    }
    func testRealCredentialBeforeReceiptDoesNotPromptUntilMatch() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.success)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "credential-first"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let action = EngineUserAction(id: UUID())
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        let request = Task { try await client.grant(params, userAction: action) }
        try await eventually { await client.credentialRequests["claude"] != nil }
        try await Task.sleep(for: .milliseconds(100))
        let before = await agent.count(); XCTAssertEqual(before, 0)
        try Data().write(to: home.appendingPathComponent("release-receipt"))
        _ = try await request.value
        try await eventually { await agent.count() == 1 }
        try await eventually { self.traceContains(home, method: "credentials/result") }
        let latestOperation = await agent.latest()
        let operation = try XCTUnwrap(latestOperation)
        let latestGrant = await probe.grants().last
        let grant = try XCTUnwrap(latestGrant)
        XCTAssertEqual(operation.userAction?.id, action.id)
        XCTAssertEqual(operation.delivery.floor, grant.committedAt)
        XCTAssertEqual(operation.request.interactive, true)
        try await assertNoCanary(home, probe: probe)
    }
    func testRealReceiptBeforeCredentialAndWrongAgentResultFailClosed() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.wrongOperation)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "receipt-first"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        let before = await agent.count(); XCTAssertEqual(before, 0)
        try Data().write(to: home.appendingPathComponent("release-credential"))
        try await eventually { self.traceContains(home, method: "credentials/result") }
        let agentCalls = await agent.count(); XCTAssertEqual(agentCalls, 1)
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"), "mismatched operation token was forwarded")
        try await assertNoCanary(home, probe: probe)
    }
    func testRealHistoricReceiptIsMetadataAndCannotPrompt() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.success)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "historic"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        let latestReceipt = await probe.grants().last
        let receipt = try XCTUnwrap(latestReceipt)
        XCTAssertTrue(receipt.supersededByLaterConsent)
        XCTAssertEqual(receipt.committedAt?.generation, initial.floor.generation + 1)
        XCTAssertGreaterThan(receipt.delivery.floor.generation, receipt.committedAt!.generation)
        let count = await agent.count(); XCTAssertEqual(count, 0)
        try await assertNoCanary(home, probe: probe)
    }
    func testRealMissingCommitMetadataIsUnknownNotSuccess() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "receipt-malformed"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, deny: ["codex.local_history"])
        do { _ = try await client.grant(params); XCTFail("missing commit metadata became successful receipt") }
        catch EngineClientError.mutationOutcomeUnknown(let requestID, _) { XCTAssertEqual(requestID, params.requestId) }
        let grants = await probe.grants(); XCTAssertTrue(grants.isEmpty)
        XCTAssertGreaterThan(try state(home).generation, initial.floor.generation)
    }
    func testRealOldEpochReceiptRequiresReconciliation() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "receipt-old-epoch"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, deny: ["codex.local_history"])
        do { _ = try await client.grant(params); XCTFail("old epoch receipt became success") }
        catch EngineClientError.supersededEpoch(let requestID) { XCTAssertEqual(requestID, params.requestId) }
        let real = try state(home)
        try await eventually { await client.hasOpenFloor(real) }
        let grants = await probe.grants(); XCTAssertTrue(grants.isEmpty)
    }
    func testRealConcurrentActionsAndLateWorkerAreBounded() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.blocked)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "receipt-first"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await agent.release(); await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        try Data().write(to: home.appendingPathComponent("release-credential"))
        try await eventually { await agent.count() == 1 }
        let next = try grantParams(state(home), allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        do { _ = try await client.grant(next, userAction: EngineUserAction(id: UUID())); XCTFail("ambiguous concurrent action admitted") }
        catch EngineClientError.localBusy {}
        try externalGrant(binary, home: home, deny: [credentialScope])
        let revoked = try state(home)
        try await eventually { await client.floor == revoked }
        await agent.release()
        try await eventually { await agent.sawCancellation }
        let calls = await agent.count(); XCTAssertEqual(calls, 1)
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"), "late revoked token reached writer")
        try await assertNoCanary(home, probe: probe)
    }
}

extension RealBinaryTests {
    func testRealCredentialPasswordAdmissionSeesDurableRevokeBeforeNotification() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe()
        let agent = SyntheticAgent(.consentBetweenQueries)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "credential-revoke-race"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await agent.release(); await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: .allow])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        try await eventually { await agent.count() == 1 }
        try Data().write(to: home.appendingPathComponent("hold-revoke-notifications"))
        let granted = try state(home)
        try externalGrant(binary, home: home, deny: [credentialScope])
        let revoked = try state(home)
        XCTAssertGreaterThan(revoked.generation, granted.generation)
        let before = await client.floor
        XCTAssertEqual(before, granted)
        await agent.release()
        try await eventually { self.traceContains(home, method: "credential-denied") }
        let observed = await client.floor
        let passwordQueries = await agent.passwordQueries
        XCTAssertEqual(observed, revoked, "the operation's probe must refresh the client's floor")
        XCTAssertEqual(passwordQueries, 0)
        try await assertNoCanary(home, probe: probe)
    }

    func testRealRevokeBeforeCredentialReturnsDiscardsToken() async throws {
        try await assertCredentialRevocation(revokeBeforeReturn: true)
    }

    func testRealRevokeAfterCredentialReturnsDiscardsToken() async throws {
        try await assertCredentialRevocation(revokeBeforeReturn: false)
    }

    private func assertCredentialRevocation(revokeBeforeReturn: Bool) async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.blocked)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "credential-revoke-race"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await agent.release(); await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        try await eventually { await agent.count() == 1 }
        try await eventually { await client.holdIdleCredentialWriter() }
        try Data().write(to: home.appendingPathComponent("hold-revoke-notifications"))
        let granted = try state(home)
        if revokeBeforeReturn { try externalGrant(binary, home: home, deny: [credentialScope]) }
        await agent.release()
        try await eventually { await client.credentialReadHasReturned() }
        if !revokeBeforeReturn { try externalGrant(binary, home: home, deny: [credentialScope]) }
        XCTAssertGreaterThan(try state(home).generation, granted.generation)
        let observed = await client.floor
        XCTAssertEqual(observed, granted, "the client must still have the grant generation when the writer resumes")
        await client.resumeCredentialWriter()
        try await eventually { self.resultCount(home) == 1 }
        await client.stop()
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"), "a keychain value crossed the wire after revocation")
        XCTAssertTrue(traceContains(home, method: "credential-denied"))
        try await assertNoCanary(home, probe: probe)
    }

    /// #2891: the probe has passed and the login is encoded and queued. A revoke that is durable, but not announced,
    /// before the writer takes the frame must keep the login off the pipe.
    func testRealRevokeBetweenConsentProbeAndWriteDiscardsToken() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.blocked)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "credential-revoke-race"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await agent.release(); await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        try await eventually { await agent.count() == 1 }
        try await eventually { await client.holdIdleCredentialWriter() }
        await agent.release()
        try await eventually { await client.credentialReadHasReturned() }
        try await client.forwardHeldCredentialProbe()
        try await eventually { await client.credentialResultIsQueued() }
        try Data().write(to: home.appendingPathComponent("hold-revoke-notifications"))
        let granted = try state(home)
        try externalGrant(binary, home: home, deny: [credentialScope])
        XCTAssertGreaterThan(try state(home).generation, granted.generation)
        let observed = await client.floor
        XCTAssertEqual(observed, granted, "the client must still have the grant generation when the writer resumes")
        await client.resumeCredentialWriter()
        try await eventually { self.resultCount(home) == 1 }
        await client.stop()
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"), "a login crossed the wire after its permission was withdrawn")
        XCTAssertTrue(traceContains(home, method: "credential-denied"))
        try await assertNoCanary(home, probe: probe)
    }

    func testRealWithdrawnDeliveryWritesNoByteOfAnAdmittedFrame() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "observe"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        let wrote = try await client.writeAfterWithdrawal()
        XCTAssertFalse(wrote)
        _ = try await client.diagnostics() // The pipe still carries whole frames.
        await client.stop()
        XCTAssertEqual(resultCount(home), 0)
    }

    func resultCount(_ home: URL) -> Int {
        guard let trace = try? String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8) else { return 0 }
        return trace.split(separator: "\n").filter { $0.contains("\"method\":\"credentials/result\"") }.count
    }
    func testRealDuplicateCredentialRequestCannotUseOperationTwice() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.success)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "duplicate-credential"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        // Join the result's RPC acknowledgement and the proxy's late replay.
        // The following round trip fences ingress after both duplicate copies.
        try await eventually {
            let settled = await client.credentialResultsSettled()
            return settled && self.traceContains(home, method: "duplicate-credential-replayed")
        }
        _ = try await client.diagnostics()
        await client.stop() // Join the child so the final trace cannot grow later.
        let count = await agent.count(); XCTAssertEqual(count, 1)
        XCTAssertEqual(resultCount(home), 1, "duplicate operation displaced or repeated the valid result")
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertTrue(trace.contains("\"tokenInCredentialResult\":true"), "the sole result must be the legitimate agent result")
        try await assertNoCanary(home, probe: probe)
    }
    func testRealCredentialResultCannotBeReadmittedBeforeWriteCompletion() async throws {
        for (admitWrite, expire) in [(false, false), (true, true), (false, true)] {
            let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.blocked)
            try cli(binary, home: home, arguments: ["consent", "init", "--json"])
            let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "duplicate-credential"), home: home), credentialAgent: agent, consumer: probe)
            addTeardownBlock { await agent.release(); await client.stop() }
            let initial = try await client.start()
            let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
            _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
            try await eventually { await agent.count() == 1 }
            try await eventually { await client.holdIdleCredentialWriter() }
            await agent.release()
            try await eventually { await client.credentialReadHasReturned() }
            try await client.forwardHeldCredentialProbe()
            try await eventually { await client.credentialResultIsQueued() }
            let queued = try await client.replayCredentialBeforeWriteCompletes(admitWrite: admitWrite, expire: expire)
            XCTAssertEqual(queued, 1, "facts, duplicate ingress and an expired timer must not queue another result (admitted: \(admitWrite))")
            try await eventually { await client.credentialResultsSettled() }
            _ = try await client.diagnostics()
            await client.stop()
            let calls = await agent.count(); XCTAssertEqual(calls, 1)
            let expectedResults = !admitWrite && expire ? 0 : 1
            XCTAssertEqual(resultCount(home), expectedResults, "each operation must write at most one result; expiry before admission must discard it (admitted: \(admitWrite), expired: \(expire))")
            let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
            XCTAssertEqual(trace.contains("\"tokenInCredentialResult\":true"), expectedResults == 1, "only the original, unexpired result may reach the writer")
            try await assertNoCanary(home, probe: probe)
        }
    }
    func testRealBackgroundAgentHasNoActionAndNoPromptAdmission() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.success)
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "observe"), home: home), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params) // no local action; interactive request must fail closed
        try await eventually { self.resultCount(home) == 1 }
        let before = await agent.count(); XCTAssertEqual(before, 0)
        _ = try await client.refresh(try WireRefreshRequestParams(scopes: [credentialScope]))
        // The serial refresh worker can be inside a Codex read first; only the request matters.
        try await eventually({ await agent.count() == 1 }, timeout: 15)
        let last = await agent.latest()
        XCTAssertEqual(last?.request.interactive, false)
        XCTAssertNil(last?.userAction)
        try await assertNoCanary(home, probe: probe)
    }
    func testRealMissingAgentSendsTypedNonSuccess() async throws {
        let binary = try binary(); let home = try credentialHome(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "no-agent"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        try await eventually { self.resultCount(home) == 1 }
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"))
        try await assertNoCanary(home, probe: probe)
    }
}

extension RealBinaryTests {
    func testRealInvalidAgentTokenBoundsBecomeTypedFailure() async throws {
        for mode in [SyntheticAgent.Mode.expired, .oversized] {
            let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(mode)
            try cli(binary, home: home, arguments: ["consent", "init", "--json"])
            let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "observe"), home: home), credentialAgent: agent, consumer: probe)
            addTeardownBlock { await client.stop() }
            let initial = try await client.start()
            let params = try grantParams(initial.floor, allow: [credentialScope], keychain: [credentialScope: WireKeychainChoice(rawValue: "allow")])
            _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
            try await eventually { self.resultCount(home) == 1 }
            let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
            XCTAssertFalse(trace.contains("\"tokenInCredentialResult\":true"))
            await client.stop()
        }
    }
}

/// P2-54: the keys ModelPlan keeps in its own Keychain items.
extension RealBinaryTests {
    private func readerKeyOutcomes(_ probe: EventProbe) async -> [WireReaderKeyResult] {
        await probe.events.compactMap { if case .response(_, .readerKey(let reply)) = $0 { return reply.envelope.data }; return nil }
    }
    private func ownKeyResults(_ home: URL, withKey: Bool) -> Int {
        let trace = (try? String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)) ?? ""
        return trace.split(separator: "\n").filter { $0.contains("\"method\":\"credentials/result\"") && $0.contains("\"tokenInCredentialResult\":\(withKey)") }.count
    }
    /// After the move the file has no key, so both a test of the saved key and a background refresh need the app's item.
    /// The consent of the key's own scope is enough for them: that scope carries no Keychain choice.
    func testRealMigratedKeyIsGivenForATestAndARefreshUnderItsOwnScope() async throws {
        for (provider, region) in [(WireReaderKeyProvider.zai, WireReaderKeyRegion.global), (.zai, .china), (.opencodego, .none)] {
            let name = "\(provider.rawValue) \(region.rawValue)", scope = provider.rawValue + ".account_usage.api_key"
            let binary = try binary(); let home = try credentialHome(); let probe = EventProbe(); let agent = SyntheticAgent(.success)
            try cli(binary, home: home, arguments: ["consent", "init", "--json"])
            // Consent can be given only for a tool that is found on this Mac.
            for folder in [".zcode", ".config/opencode"] {
                try FileManager.default.createDirectory(at: home.appendingPathComponent(folder), withIntermediateDirectories: true)
            }
            // No request may leave this Mac. Until the key was moved no quota reader runs at all, so the first read is due then.
            let engine = try proxy(home, binary: binary, mode: "own-key")
            func launch(_ agent: SyntheticAgent?, readers: Bool, _ probe: EventProbe) -> ProcessEngineClient {
                var environment = environment(home); environment["HTTPS_PROXY"] = "http://127.0.0.1:1"
                if !readers { environment["MODELPLAN_NATIVE"] = "off" }
                let client = ProcessEngineClient(configuration: .init(executableURL: engine, applicationVersion: "synthetic-u4b", allowedEnvironment: environment),
                                                 readerKeyAgent: agent, consumer: probe)
                addTeardownBlock { await client.stop() }
                return client
            }
            @Sendable func call(_ client: ProcessEngineClient, _ method: EngineReaderKeyMethod, key: String = "", region: WireReaderKeyRegion = .none) async throws {
                _ = try await client.readerKey(method, WireReaderKeyParams(provider: provider, region: region, key: key), timeout: nil)
            }
            // An earlier version saved the key in the file and turned its scope on.
            let earlier = launch(nil, readers: false, EventProbe())
            let initial = try await earlier.start()
            try await call(earlier, .set, key: "fake-migrated-key-0001", region: region)
            _ = try await earlier.grant(grantParams(initial.floor, allow: [scope]))
            await earlier.stop()
            // The next launch moves it.
            let moving = launch(agent, readers: false, probe)
            _ = try await moving.start()
            try await call(moving, .handoff)
            try await call(moving, .moved)
            let moved = await readerKeyOutcomes(probe).last
            XCTAssertEqual(moved?.outcome, .saved, name); XCTAssertEqual(moved?.inKeychain, true, name); XCTAssertEqual(moved?.region, region, name)
            await moving.stop()

            // The proxy takes the key out of each answer, so the engine sends no request; its trace says that a key was given.
            let client = launch(agent, readers: true, probe)
            _ = try await client.start()
            _ = try? await client.refresh(WireRefreshRequestParams(scopes: [scope]))
            try await eventually({ self.ownKeyResults(home, withKey: true) == 1 }, timeout: 20)
            try await eventually({
                try? await call(client, .test)
                return self.ownKeyResults(home, withKey: true) > 1
            }, timeout: 20)
            XCTAssertEqual(ownKeyResults(home, withKey: false), 0, name + ": an allowed read was refused")
            let operations = await agent.calls
            XCTAssertTrue(operations.allSatisfy { $0.request.scope == scope && !$0.request.interactive }, name)

            // A withdrawn consent still stops it.
            let given = ownKeyResults(home, withKey: true)
            _ = try await client.grant(grantParams(state(home), deny: [scope]))
            try await eventually {
                try? await call(client, .test)
                return await self.readerKeyOutcomes(probe).last?.outcome == .notAllowed
            }
            XCTAssertEqual(ownKeyResults(home, withKey: true), given, name)
            await client.stop()
            try await assertNoCanary(home, probe: probe)
        }
    }
}

/// Issue #2984: Settings and first run send ZCode's saved login with its Keychain choice, alone, with Claude Code's or among other scopes.
extension RealBinaryTests {
    private static let zcodeScope = "zai.account_usage.saved_login"
    /// A home where Claude Code and ZCode's own sign-in are found. The files are empty objects: nothing in them is a login.
    private func zcodeHome() throws -> URL {
        let home = try credentialHome(), store = home.appendingPathComponent(".zcode/v2")
        try FileManager.default.createDirectory(at: store, withIntermediateDirectories: true)
        for name in ["setting.json", "config.json", "credentials.json"] { try Data("{}".utf8).write(to: store.appendingPathComponent(name)) }
        return home
    }
    private func savedLoginClient(_ home: URL, agent: SyntheticAgent, probe: EventProbe) throws -> ProcessEngineClient {
        let binary = try binary()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        // No request may leave this Mac.
        var environment = environment(home); environment["HTTPS_PROXY"] = "http://127.0.0.1:1"
        let client = ProcessEngineClient(configuration: .init(executableURL: try proxy(home, binary: binary, mode: "observe"),
            applicationVersion: "synthetic-u4b", allowedEnvironment: environment), credentialAgent: agent, consumer: probe)
        addTeardownBlock { await client.stop() }
        return client
    }
    /// The decisions of the engine's own record: scope to "state keychain".
    private func recorded(_ probe: EventProbe) async -> [String: String] {
        guard let facts = await probe.consentReplies().last?.data else { return [:] }
        return Dictionary(facts.scopes.map { ($0.scope, $0.state.rawValue + " " + ($0.keychain?.rawValue ?? "none")) }, uniquingKeysWith: { first, _ in first })
    }
    private func explicitReads(_ agent: SyntheticAgent) async -> [EngineCredentialOperation] {
        await agent.calls.filter { $0.request.interactive }
    }

    func testRealSeveralAllowsWithTheZCodeKeychainAllowAreWritten() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success)
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start()
        let others = ["claude.local_history", "zai.local_history"]
        let params = try grantParams(initial.floor, allow: others + [Self.zcodeScope], keychain: [Self.zcodeScope: .allow])
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        let receipt = await probe.grants().last
        XCTAssertEqual(receipt?.receipt.requestId, params.requestId)
        XCTAssertEqual(receipt?.receipt.committed, true)
        XCTAssertGreaterThan(try state(home).generation, initial.floor.generation)
        _ = try await client.consent()
        let decisions = await recorded(probe)
        for scope in others { XCTAssertEqual(decisions[scope], "allowed none", scope) }
        XCTAssertEqual(decisions[Self.zcodeScope], "allowed allow")
        XCTAssertEqual(decisions[credentialScope], "unset unset", "ZCode's choice is not Claude Code's")
        try await assertNoCanary(home, probe: probe)
    }

    /// One tool that the engine cannot admit (it is not on this Mac) does not lose the others, and the receipt names it.
    func testRealPartialGrantSavesTheOthersAndNamesTheRefusedTool() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success)
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start()
        let missing = "kiro.runtime_usage", others = ["claude.local_history", "zai.local_history"]
        let params = try WireConsentGrantParams(requestId: UUID().uuidString, expectStoreEpoch: initial.floor.storeEpoch, expectGeneration: initial.floor.generation,
            consentTextVersion: 2, allow: others + [missing], deny: [], partial: true)
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        let receipt = await probe.grants().last
        XCTAssertEqual(receipt?.receipt.committed, true)
        XCTAssertEqual(receipt?.receipt.refused?.map { $0.tool + " " + $0.reason }, ["kiro unknown_tool"])
        _ = try await client.consent()
        let decisions = await recorded(probe)
        for scope in others { XCTAssertEqual(decisions[scope], "allowed none", scope) }
        XCTAssertNotEqual(decisions[missing]?.hasPrefix("allowed"), true, "a refused choice is never a grant")
    }

    /// The only tool asked for is not on this Mac and nothing is denied, so nothing is saved. The request still completes,
    /// and the consumer gets the receipt that names the refusal.
    func testRealPartialGrantWithOnlyARefusedToolDeliversAnUncommittedReceipt() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success)
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start(), before = try state(home)
        let params = try WireConsentGrantParams(requestId: UUID().uuidString, expectStoreEpoch: initial.floor.storeEpoch, expectGeneration: initial.floor.generation,
            consentTextVersion: 2, allow: ["kiro.runtime_usage"], deny: [], partial: true)
        _ = try await client.grant(params, userAction: EngineUserAction(id: UUID()))
        let grants = await probe.grants()
        let answer = try XCTUnwrap(grants.last)
        XCTAssertEqual(grants.count, 1); XCTAssertEqual(answer.receipt.requestId, params.requestId)
        XCTAssertFalse(answer.receipt.committed); XCTAssertNil(answer.receipt.committedGeneration); XCTAssertNil(answer.committedAt)
        XCTAssertEqual(answer.receipt.code, .rejected)
        XCTAssertEqual(answer.receipt.refused?.map { $0.tool + " " + $0.reason }, ["kiro unknown_tool"])
        let after = try state(home)
        XCTAssertEqual(after.storeEpoch, before.storeEpoch); XCTAssertEqual(after.generation, before.generation, "the store is unchanged")
    }

    func testRealClaudeAndZCodeKeychainAllowsTogetherAskOnceEach() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success), action = EngineUserAction(id: UUID())
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start()
        let scopes = [credentialScope, Self.zcodeScope]
        _ = try await client.grant(grantParams(initial.floor, allow: scopes, keychain: [credentialScope: .allow, Self.zcodeScope: .allow]), userAction: action)
        try await eventually { await self.explicitReads(agent).count == 2 }
        let reads = await explicitReads(agent)
        XCTAssertEqual(Set(reads.map { $0.request.provider + " " + $0.request.scope }), ["claude " + credentialScope, "zai " + Self.zcodeScope])
        XCTAssertTrue(reads.allSatisfy { $0.userAction?.id == action.id })
        _ = try await client.consent()
        let decisions = await recorded(probe)
        for scope in scopes { XCTAssertEqual(decisions[scope], "allowed allow", scope) }
        try await assertNoCanary(home, probe: probe)
    }

    /// Issue #3006: the second prompt is asked for only after the first has its answer, a refusal too, and its own
    /// time starts then.
    func testRealSecondKeychainPromptWaitsForTheFirstAnswer() async throws {
        for mode in [SyntheticAgent.Mode.blocked, .refusedWhenReleased] {
            let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(mode), action = EngineUserAction(id: UUID())
            let client = try savedLoginClient(home, agent: agent, probe: probe)
            addTeardownBlock { await agent.release() }
            let initial = try await client.start()
            let scopes = [credentialScope, Self.zcodeScope]
            _ = try await client.grant(grantParams(initial.floor, allow: scopes, keychain: [credentialScope: .allow, Self.zcodeScope: .allow]), userAction: action)
            try await eventually { await self.explicitReads(agent).count == 1 }
            try await Task.sleep(for: .milliseconds(500))
            let open = await explicitReads(agent)
            XCTAssertEqual(open.count, 1, "the second prompt was asked for while the first was open")
            await agent.release()
            try await eventually { await self.explicitReads(agent).count == 2 }
            let reads = await explicitReads(agent)
            XCTAssertEqual(Set(reads.map { $0.request.provider }), ["claude", "zai"])
            XCTAssertTrue(reads.allSatisfy { $0.userAction?.id == action.id })
            XCTAssertGreaterThan(reads[1].deadline, reads[0].deadline.advanced(by: .milliseconds(400)), "the wait was taken from the second prompt's time")
            await agent.release()
            try await assertNoCanary(home, probe: probe)
        }
    }

    func testRealInteractiveZCodeRequestReachesTheAgent() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success), action = EngineUserAction(id: UUID())
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start()
        _ = try await client.grant(grantParams(initial.floor, allow: [Self.zcodeScope], keychain: [Self.zcodeScope: .allow]), userAction: action)
        try await eventually { await self.explicitReads(agent).count == 1 }
        let reads = await explicitReads(agent)
        let read = try XCTUnwrap(reads.first)
        XCTAssertEqual(read.request.provider, "zai"); XCTAssertEqual(read.request.scope, Self.zcodeScope)
        XCTAssertEqual(read.userAction?.id, action.id)
        try await eventually {
            let trace = (try? String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)) ?? ""
            return trace.contains("\"tokenInCredentialResult\":true")
        }
        try await assertNoCanary(home, probe: probe)
    }

    /// Nothing is sent or remembered for a Keychain allow outside the list, or for a listed one without its own allow.
    /// The refusal's code is in the log that the diagnostics export takes.
    func testRealUnknownOrUnallowedKeychainScopeIsStillRefused() async throws {
        let home = try zcodeHome(), probe = EventProbe(), agent = SyntheticAgent(.success)
        let client = try savedLoginClient(home, agent: agent, probe: probe)
        let initial = try await client.start()
        let log = RotatingLogFile(url: home.appendingPathComponent("ModelPlan.log"))
        DiagnosticsLog.shared.configure(app: log, engine: nil)
        addTeardownBlock { DiagnosticsLog.shared.configure(app: nil, engine: nil) }
        let unknown = "codex.account_usage.saved_login"
        let refused: [(allow: [String], keychain: [String])] = [
            ([unknown], [unknown]), ([Self.zcodeScope, unknown], [Self.zcodeScope, unknown]),
            (["zai.account_usage.api_key"], ["zai.account_usage.api_key"]),
            ([credentialScope], [Self.zcodeScope]), ([credentialScope], [credentialScope, Self.zcodeScope]),
        ]
        for (allow, keychain) in refused {
            let choices = Dictionary(uniqueKeysWithValues: keychain.map { ($0, WireKeychainChoice.allow) })
            do {
                _ = try await client.grant(grantParams(initial.floor, allow: allow, keychain: choices), userAction: EngineUserAction(id: UUID()))
                XCTFail("accepted \(keychain) with allow \(allow)")
            } catch EngineClientError.invalidConfiguration {}
            let intents = await client.intents
            XCTAssertTrue(intents.isEmpty, "a refused grant leaves no admission behind")
        }
        XCTAssertFalse(traceContains(home, method: "consent/grant"))
        XCTAssertEqual(try state(home).generation, initial.floor.generation)
        let calls = await agent.count(); XCTAssertEqual(calls, 0)
        log.flush()
        let written = try String(contentsOf: log.url, encoding: .utf8)
        XCTAssertEqual(written.components(separatedBy: "notice [consent] grant failed error=invalidConfiguration ").count - 1, refused.count, written)
    }
}
