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

enum TestFailure: Error { case timeout, childFailed, childExited(arguments: [String], status: Int32, stdout: String, stderr: String) }

actor EventProbe: EngineClientEventConsumer {
    var events: [EngineClientEvent] = []
    var pauseClear = false
    var pauseDiagnostics = false
    var responseWaiter: CheckedContinuation<Void, Never>?
    var clearWaiter: CheckedContinuation<Void, Never>?
    var timeline: [String] = []
    var pauseBootstrapReply = false
    var bootstrapWaiter: CheckedContinuation<Void, Never>?
    func consume(_ event: EngineClientEvent) async {
        events.append(event)
        // WP-17: the first rows or consent reply after start, so both bootstrap requests are still outstanding.
        if pauseBootstrapReply {
            var bootstrap = false
            if case .response(_, .rows) = event { bootstrap = true }
            if case .response(_, .consent) = event { bootstrap = true }
            if bootstrap { pauseBootstrapReply = false; await withCheckedContinuation { bootstrapWaiter = $0 } }
        }
        // Only the diagnostics reply: an unrelated reply landing first must not take the pause.
        if case .response(_, .diagnostics) = event, pauseDiagnostics {
            pauseDiagnostics = false
            await withCheckedContinuation { responseWaiter = $0 }
        }
        let dataRevision: UInt64?
        switch event {
        case .rowsChanged(let value, _): dataRevision = value.delivery.revision
        case .response(_, .rows(let value, _)): dataRevision = value.delivery.revision
        case .response(_, .history(let value)): dataRevision = value.delivery.revision
        case .response(_, .cockpit(let value)): dataRevision = value.delivery.revision
        case .response(_, .publication(let value)): dataRevision = value.delivery.revision
        case .response(_, .pluginInstall(let value)): dataRevision = value.delivery.revision
        default: dataRevision = nil
        }
        if let dataRevision { timeline.append("data:" + String(dataRevision)) }
        if case .clearPrivateViews(let value) = event { timeline.append("clear-start:" + String(value.revision)) }
        if case .clearPrivateViews = event, pauseClear {
            pauseClear = false
            await withCheckedContinuation { clearWaiter = $0 }
        }
        if case .clearPrivateViews(let value) = event { timeline.append("clear-ack:" + String(value.revision)) }
    }
    func suspendNextBootstrapReply() { pauseBootstrapReply = true }
    func bootstrapReplyIsPaused() -> Bool { bootstrapWaiter != nil }
    func resumeBootstrapReply() { bootstrapWaiter?.resume(); bootstrapWaiter = nil }
    func suspendNextDiagnostics() { pauseDiagnostics = true }
    func responseIsPaused() -> Bool { responseWaiter != nil }
    func resumeResponse() { responseWaiter?.resume(); responseWaiter = nil }
    func suspendNextClear() { pauseClear = true }
    func resumeClear() { clearWaiter?.resume(); clearWaiter = nil }
    func clearIsPaused() -> Bool { clearWaiter != nil }
    func orderedClears() -> Bool {
        for (index, item) in timeline.enumerated() where item.hasPrefix("data:") {
            let revision = item.dropFirst(5)
            guard let clear = timeline.firstIndex(of: "clear-ack:" + revision), clear < index else { return false }
        }
        return true
    }
    func grants() -> [EngineGrantResult] { events.compactMap { if case .response(_, .grant(let value)) = $0 { return value }; return nil } }
    func rowCount() -> Int { events.filter { event in
        if case .rowsChanged = event { return true }
        if case .response(_, .rows) = event { return true }
        return false
    }.count }
    func readyContexts() -> [EngineDeliveryContext] { events.compactMap { if case .connection(.ready(let value)) = $0 { return value }; return nil } }
    func clearCount() -> Int { events.filter { if case .clearPrivateViews = $0 { return true }; return false }.count }
    func consentReplies() -> [WireEnvelope<WireConsentFacts>] { events.compactMap { event in
        if case .response(_, .consent(let reply)) = event { return reply.envelope }
        if case .consentChanged(let reply) = event { return reply.envelope }
        return nil
    } }
    func crashDelays() -> [Double] { events.compactMap { if case .connection(.restarting(_, let delay)) = $0 { return durationSeconds(delay) }; return nil } }
    func consentFailures() -> Int { events.filter { if case .featureFailure(.consent, _) = $0 { return true }; return false }.count }
    func stopped(_ reason: EngineStopReason) -> Bool { events.contains { if case .connection(.stopped(let value)) = $0 { return value == reason }; return false } }
}

func eventually(_ check: @escaping @Sendable () async -> Bool, timeout: Double = 5, file: StaticString = #filePath, line: UInt = #line) async throws {
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    while !(await check()) {
        guard ProcessInfo.processInfo.systemUptime < deadline else { XCTFail("timed out waiting for observed protocol state", file: file, line: line); throw TestFailure.timeout }
        try await Task.sleep(for: .milliseconds(10))
    }
}

final class RealBinaryTests: XCTestCase {
    func testUnreadAcknowledgementIsSentToGoAndCannotCrossSessions() async throws {
        let binary = try binary(), home = try home(), events = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: events)
        addTeardownBlock { await client.stop() }

        let context = try await client.start()
        let params = try WireUnreadAcknowledgeParams(ids: [String(repeating: "a", count: 32)])
        let first = try await client.acknowledgeUnread(params, in: context)
        let repeated = try await client.acknowledgeUnread(params, in: context)
        let receipts = await events.events.compactMap { event -> WireRequestID? in
            if case .response(let id, .unreadAcknowledged) = event { return id }
            return nil
        }
        XCTAssertEqual(receipts, [first.requestID, repeated.requestID])

        let replacement = try await client.retry()
        XCTAssertNotEqual(replacement.sessionID, context.sessionID)
        do {
            _ = try await client.acknowledgeUnread(params, in: context)
            XCTFail("the previous session's request was accepted")
        } catch EngineClientError.staleValue {}
    }

    func binary() throws -> URL {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_ENGINE_TEST_BINARY"] else {
            throw XCTSkip("Build the real Go CLI and set MODELPLAN_ENGINE_TEST_BINARY")
        }
        return URL(fileURLWithPath: path)
    }
    func home() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("engine-client-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root
    }
    // A temporary HOME does not hide machine-wide installs: the app-server's automatic refresh
    // finds a real codex in /opt/homebrew/bin, /usr/local/bin or /Applications/Codex.app and runs
    // it under the reader lock, which adds rows/changed events and delays revoke cleanup on a
    // reused Mac. MODELPLAN_CODEX_ACCOUNT=off (an allowed child key) keeps Codex to its logs.
    func environment(_ home: URL) -> [String: String] { ["HOME": home.path, "TMPDIR": home.path, "PATH": "/usr/bin:/bin", "LANG": "C", "MODELPLAN_CODEX_ACCOUNT": "off"] }
    @discardableResult
    func cli(_ binary: URL, home: URL, arguments: [String], input: Data? = nil) throws -> Data {
        let process = Process(); let output = Pipe(); let errors = Pipe(); let stdin = Pipe()
        process.executableURL = binary; process.arguments = arguments; process.environment = environment(home)
        process.standardOutput = output; process.standardError = errors; process.standardInput = stdin
        try process.run()
        if let input { try stdin.fileHandleForWriting.write(contentsOf: input) }
        try stdin.fileHandleForWriting.close()
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        let errorBytes = errors.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0, errorBytes.isEmpty else {
            throw TestFailure.childExited(arguments: arguments, status: process.terminationStatus, stdout: String(decoding: bytes.prefix(2000), as: UTF8.self), stderr: String(decoding: errorBytes.prefix(2000), as: UTF8.self))
        }
        return bytes
    }
    func configuration(_ binary: URL, home: URL) -> EngineClientConfiguration {
        EngineClientConfiguration(executableURL: binary, applicationVersion: "synthetic-u4b", allowedEnvironment: environment(home))
    }
    func testRealHandshakeSubscriptionAndStdinClose() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let context = try await client.start()
        XCTAssertFalse(context.sessionID.isEmpty)
        try await eventually { await probe.rowCount() > 0 }
        let before = await probe.rowCount()
        _ = try await client.subscribeRows()
        let after = await probe.rowCount()
        XCTAssertEqual(before, after, "duplicate subscribe sequence must not redeliver a snapshot")
        await client.stop()
        try await eventually { await probe.stopped(.requested) }
        let child = Process(); let input = Pipe(); let output = Pipe(); let errors = Pipe()
        child.executableURL = binary; child.arguments = ["app-server"]; child.environment = environment(home)
        child.standardInput = input; child.standardOutput = output; child.standardError = errors
        try child.run(); try input.fileHandleForWriting.close()
        try await eventually { !child.isRunning }
        XCTAssertEqual(child.terminationStatus, 0)
    }
}


actor CompletionFlag {
    private var finished = false
    func complete() { finished = true }
    func value() -> Bool { finished }
}

extension RealBinaryTests {
    func proxy(_ home: URL, binary: URL, mode: String) throws -> URL {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_ENGINE_TEST_PROXY"] else { throw XCTSkip("Build FrameProxy and set MODELPLAN_ENGINE_TEST_PROXY") }
        let plan = try JSONSerialization.data(withJSONObject: ["binary": binary.path, "mode": mode])
        try plan.write(to: home.appendingPathComponent(".engine-client-proxy.json"))
        return URL(fileURLWithPath: path)
    }
    func state(_ home: URL) throws -> EngineConsentFloor {
        let data = try Data(contentsOf: home.appendingPathComponent(".config/modelplan/consent.json"))
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return EngineConsentFloor(storeEpoch: try XCTUnwrap(value["storeEpoch"] as? String), generation: try XCTUnwrap(value["generation"] as? UInt64))
    }
    func grantParams(_ floor: EngineConsentFloor, allow: [String] = [], deny: [String] = [], keychain: [String: WireKeychainChoice]? = nil, id: String = UUID().uuidString) throws -> WireConsentGrantParams {
        try WireConsentGrantParams(requestId: id, expectStoreEpoch: floor.storeEpoch, expectGeneration: floor.generation, consentTextVersion: 2, allow: allow, deny: deny, keychain: keychain)
    }
    func externalGrant(_ binary: URL, home: URL, deny: [String]) throws {
        let params = try grantParams(state(home), deny: deny)
        try cli(binary, home: home, arguments: ["consent", "grant", "--json"], input: JSONEncoder().encode(params))
    }
    func traceContains(_ home: URL, method: String) -> Bool {
        let data = (try? Data(contentsOf: home.appendingPathComponent("proxy.trace"))) ?? Data()
        return String(decoding: data, as: UTF8.self).contains("\"method\":\"" + method + "\"")
    }
    func testBusyBootstrapRowsAreRetriedWithoutChangingConsent() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "rows-busy-once"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let context = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        let observed = await client.context
        XCTAssertEqual(observed, context)
        XCTAssertTrue(client.isCurrent(context))
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertGreaterThanOrEqual(trace.components(separatedBy: "\"method\":\"rows/subscribe\"").count - 1, 2)
    }

    func testRealExternalEpochResetUsesEqualityAndLowerGeneration() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let file = home.appendingPathComponent(".config/modelplan/consent.json")
        var seed = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        seed["storeEpoch"] = String(repeating: "f", count: 32); seed["generation"] = 41
        try JSONSerialization.data(withJSONObject: seed).write(to: file)
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        let first = try await client.start()
        XCTAssertTrue(client.isCurrent(first))
        await probe.suspendNextClear()
        try cli(binary, home: home, arguments: ["consent", "reset", "confirmed", "--json"])
        try await eventually { await probe.clearIsPaused() }
        XCTAssertFalse(client.isCurrent(first), "an unfamiliar epoch withdraws the old context before clear acknowledgement")
        await probe.resumeClear()
        try await eventually { await probe.readyContexts().contains { $0.floor.storeEpoch != first.floor.storeEpoch } }
        let latestContext = await probe.readyContexts().last
        let latest = try XCTUnwrap(latestContext)
        XCTAssertTrue(client.isCurrent(latest))
        XCTAssertFalse(client.isCurrent(first))
        XCTAssertEqual(latest.floor.generation, 1)
        XCTAssertNotEqual(latest.floor.storeEpoch, first.floor.storeEpoch)
        XCTAssertEqual(latest.sessionID, first.sessionID, "epoch confirmation should not need a new child")
        let observed1 = await probe.orderedClears()
        XCTAssertTrue(observed1)
        let observed2 = await client.retiredEpochs.count
        XCTAssertEqual(observed2, 1)
    }
    func testRealWrongSessionAndSequenceAreDiscarded() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "wrong-session-sequence"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let context = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        _ = try await client.diagnostics()
        let observed3 = await probe.rowCount()
        XCTAssertEqual(observed3, 1)
        let observed4 = await client.floor
        XCTAssertEqual(observed4, context.floor)
        let observed5 = await probe.orderedClears()
        XCTAssertTrue(observed5)
    }
    func testRealHigherErrorWaitsForClearAcknowledgment() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "higher-error"), home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        _ = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        await probe.suspendNextClear()
        let flag = CompletionFlag()
        let request = Task { () -> Bool in
            do { _ = try await client.diagnostics(); await flag.complete(); return true }
            catch { await flag.complete(); return false }
        }
        try await eventually { await probe.clearIsPaused() }
        try await Task.sleep(for: .milliseconds(100))
        let observed6 = await flag.value()
        XCTAssertFalse(observed6, "higher-context RPC error must not bypass the clear barrier")
        await probe.resumeClear()
        let observed7 = await request.value
        XCTAssertFalse(observed7)
        let observed8 = await probe.orderedClears()
        XCTAssertTrue(observed8)
    }
    func testRealUnconfirmedEpochRemainsCleared() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.requestTimeout = .seconds(2)
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "probe-fails"), home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        XCTAssertTrue(client.isCurrent(original))
        do { _ = try await client.diagnostics(); XCTFail("unconfirmed epoch was delivered") } catch {}
        try await eventually { await client.confirmationIsPendingOrFailed() }
        let observed9 = await client.floor
        XCTAssertEqual(observed9, original.floor)
        let observed10 = await client.gateClosed
        XCTAssertTrue(observed10)
        XCTAssertFalse(client.isCurrent(original), "failed epoch confirmation must not restore the old authority")
        do { _ = try await client.subscribeRows(); XCTFail("private request admitted while epoch was uncertain") } catch {}
    }
    func testRealFiveCrashesStopAndUseFreshSessions() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        let began = ProcessInfo.processInfo.systemUptime
        for index in 0..<5 {
            let ownedPID = await client.processIdentifier
            let pid = try XCTUnwrap(ownedPID)
            XCTAssertEqual(kill(pid, SIGKILL), 0)
            if index < 4 { try await eventually({ await probe.readyContexts().count >= index + 2 }, timeout: Double(1 << index) + 5) }
        }
        try await eventually { await probe.stopped(.crashLimit) }
        XCTAssertFalse(client.isCurrent(original))
        let observed11 = await probe.crashDelays()
        XCTAssertEqual(observed11, [1, 2, 4, 8])
        let sessions = await probe.readyContexts().map(\.sessionID)
        XCTAssertEqual(Set(sessions).count, 5)
        XCTAssertGreaterThanOrEqual(ProcessInfo.processInfo.systemUptime - began, 15)
        do { _ = try await client.start(); XCTFail("crash limit was bypassed") } catch {}
    }
    func testRealMismatchDoesNotRestart() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "major-mismatch"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        do { _ = try await client.start(); XCTFail("major mismatch accepted") } catch {}
        try await eventually { await probe.stopped(.protocolMismatch) }
        let observed12 = await probe.crashDelays().isEmpty
        XCTAssertTrue(observed12)
        do { _ = try await client.retry(); XCTFail("major mismatch restarted") } catch {}
    }

    func testMinimumCLIVersionAtRealHandshake() async throws {
        for (mode, accepted) in [("server-too-old", false), ("server-malformed", false), ("server-malformed-metadata", false), ("server-supported", true)] {
            let binary = try binary(); let home = try home(); let probe = EventProbe()
            try cli(binary, home: home, arguments: ["consent", "init", "--json"])
            let executable = try proxy(home, binary: binary, mode: mode)
            let config = EngineClientConfiguration(executableURL: executable, applicationVersion: "synthetic-u4b",
                allowedEnvironment: environment(home), minimumServerVersion: "0.5.52")
            let client = ProcessEngineClient(configuration: config, consumer: probe)
            if accepted {
                _ = try await client.start()
                try await eventually { await probe.rowCount() > 0 }
            } else {
                do { _ = try await client.start(); XCTFail("unsupported helper was admitted") }
                catch EngineClientError.protocolMismatch {} catch { XCTFail("unexpected error: \(error)") }
                try await eventually { await probe.stopped(.protocolMismatch) }
                let delays = await probe.crashDelays()
                let rows = await probe.rowCount()
                XCTAssertTrue(delays.isEmpty)
                XCTAssertEqual(rows, 0)
            }
            await client.stop()
        }
    }
}


extension RealBinaryTests {
    func testRealRevokeKeepsDrainingDuringDelayedClear() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        let original = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        let originalCount = await probe.rowCount()
        await probe.suspendNextClear()
        try externalGrant(binary, home: home, deny: ["codex.local_history"])
        try await eventually { await probe.clearIsPaused() }
        XCTAssertFalse(client.isCurrent(original), "revoke must withdraw authority while the consumer is paused")
        let request = Task { () -> Bool in
            do { _ = try await client.diagnostics(); return true } catch { return false }
        }
        try externalGrant(binary, home: home, deny: ["claude.local_history"])
        let latest = try state(home)
        try await eventually { await client.floor == latest }
        let countWhilePaused = await probe.rowCount()
        XCTAssertEqual(countWhilePaused, originalCount)
        await probe.resumeClear()
        _ = await request.value
        try await eventually { await probe.readyContexts().last?.floor == latest }
        let currentValue = await probe.readyContexts().last
        XCTAssertTrue(client.isCurrent(try XCTUnwrap(currentValue)))
        XCTAssertFalse(client.isCurrent(original))
        try await eventually { await probe.rowCount() > originalCount }
        let ordered = await probe.orderedClears()
        XCTAssertTrue(ordered)
    }
    func testRealRestartTerminatesEveryOldWaiterAndPreservesUncertainty() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "hold"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        let read = Task { () -> EngineClientError? in
            do { _ = try await client.diagnostics(); return nil } catch { return error as? EngineClientError }
        }
        try await eventually { self.traceContains(home, method: "diagnostics/get") }
        let refresh = Task { () -> EngineClientError? in
            do { _ = try await client.refresh(try WireRefreshRequestParams(scopes: [])); return nil } catch { return error as? EngineClientError }
        }
        let params = try grantParams(initial.floor, deny: ["codex.local_history"], id: "uncertain-grant")
        let grant = Task { () -> EngineClientError? in
            do { _ = try await client.grant(params); return nil } catch { return error as? EngineClientError }
        }
        try await eventually { (try? self.state(home).generation) == initial.floor.generation + 1 }
        let ownedPID = await client.processIdentifier
        XCTAssertEqual(kill(try XCTUnwrap(ownedPID), SIGKILL), 0)
        guard case .interrupted(.connectionLost)? = await read.value else { return XCTFail("old read reported success/unknown outcome") }
        XCTAssertFalse(client.isCurrent(initial), "connection loss withdraws the old session before backoff completes")
        guard case .interrupted(.connectionLost)? = await refresh.value else { return XCTFail("old refresh did not terminate on restart") }
        guard case .mutationOutcomeUnknown(let requestID, let expected)? = await grant.value else { return XCTFail("sent grant without receipt reported success") }
        XCTAssertEqual(requestID, params.requestId); XCTAssertEqual(expected, initial.floor)
        let readyBeforeRestart = await probe.readyContexts().count
        XCTAssertEqual(readyBeforeRestart, 1, "old waiters must finish before a new handshake")
        try await eventually { await probe.readyContexts().count == 2 }
        let restartedValue = await probe.readyContexts().last
        XCTAssertTrue(client.isCurrent(try XCTUnwrap(restartedValue)))
        XCTAssertFalse(client.isCurrent(initial))
        // Explicit identical replay, no automatic mutation replay by the client.
        _ = try await client.grant(params)
        let replay = await probe.grants().last
        XCTAssertEqual(replay?.committedAt?.generation, initial.floor.generation + 1)
    }
    func testRealLateCancelledQueryStillRaisesFloor() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "late-error"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let initial = try await client.start()
        let query = try WireHistoryQueryParams(kind: WireHistoryKind(rawValue: "tokens"), tool: "codex", limit: 10)
        do { _ = try await client.history(query, timeout: .milliseconds(100)); XCTFail("held query succeeded") }
        catch EngineClientError.deadlineExceeded { } catch { XCTFail("wrong terminal disposition") }
        try await eventually { await client.floor?.generation == initial.floor.generation + 1 }
        XCTAssertTrue(traceContains(home, method: "$/cancel"))
        let ordered = await probe.orderedClears(); XCTAssertTrue(ordered)
    }
    func testRealOversizedUnterminatedOutputIsFatalWithoutWaitingForLF() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "oversized"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let began = ProcessInfo.processInfo.systemUptime
        do { _ = try await client.start(); XCTFail("oversized frame was accepted") } catch {}
        XCTAssertLessThan(ProcessInfo.processInfo.systemUptime - began, 3)
        let rows = await probe.rowCount(); XCTAssertEqual(rows, 0)
    }
    /// Recovery contract (step 5): a stalled consumer still stops its session (no second callback overlaps it), and once
    /// the stalled consume returns, a fresh session starts by itself through the supervisor.
    func testRealStalledConsumerIsBoundedAndRecoversOnceItReturns() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.consumerTimeout = .milliseconds(200)
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        let original = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        await probe.suspendNextClear()
        try externalGrant(binary, home: home, deny: ["codex.local_history"])
        try await eventually { await probe.clearIsPaused() }
        try await eventually { await client.consumerHasStopped() }
        XCTAssertFalse(client.isCurrent(original))
        let pid = await client.processIdentifier; XCTAssertNil(pid)
        do { _ = try await client.retry(); XCTFail("stalled consumer admitted another session") } catch {}
        await probe.resumeClear()
        try await eventually { await probe.stopped(.consumerUnavailable) }
        XCTAssertFalse(client.isCurrent(original), "a late clear acknowledgement cannot restore the stalled session")
        try await eventually({ await probe.readyContexts().contains { $0.sessionID != original.sessionID } }, timeout: 15)
        let contexts = await probe.readyContexts()
        let fresh = try XCTUnwrap(contexts.last)
        XCTAssertNotEqual(fresh.sessionID, original.sessionID, "a fresh session, never the stalled one")
        XCTAssertTrue(client.isCurrent(fresh))
    }
    /// macrev2-994-2: the cooldown chosen at the fifth crash still holds when the first reap of that child fails. The
    /// re-reap succeeds after 5 s, and the sixth child spawns only after the rest of the cooldown, never at once.
    func testRealCooldownChosenBeforeAFailedReapStillHolds() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let gate = ReapGate(), sleeps = SleepLog()
        var runtime = ClientRuntime(); runtime.sleep = { await sleeps.record($0); await Task.yield() }; runtime.reap = { await gate.reap($0) }
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        for index in 0..<5 {
            if index == 4 { await gate.failNext() }
            let ownedPID = await client.processIdentifier
            let pid = try XCTUnwrap(ownedPID)
            XCTAssertEqual(kill(pid, SIGKILL), 0)
            if index < 4 { try await eventually({ await probe.readyContexts().count >= index + 2 }, timeout: 15) }
        }
        try await eventually({ await probe.readyContexts().count >= 6 }, timeout: 15)
        let failed = await gate.failures(); XCTAssertEqual(failed, 1, "the fifth child's first reap failed")
        let log = await sleeps.seconds()
        let reReap = try XCTUnwrap(log.firstIndex(of: 5), "the re-reap waited 5 s: \(log)")
        let next = try XCTUnwrap(log.dropFirst(reReap + 1).first, "\(log)")
        XCTAssertGreaterThan(next, 100, "after the re-reap the rest of the 120 s cooldown is waited before the sixth spawn: \(log)")
    }
    /// macrev2-994-1: a stalled consumer whose child fails its first reap, and whose consume returns while the re-reap
    /// waits, still recovers: once the child is reaped, exactly one fresh session starts.
    func testRealStallRecoverySurvivesAFailedFirstReap() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let gate = ReapGate(), barrier = Barrier()
        var runtime = ClientRuntime(); runtime.consumerTimeout = .milliseconds(200)
        runtime.sleep = { if $0 == .seconds(5) { await barrier.wait() } else { await Task.yield() } }
        runtime.reap = { await gate.reap($0) }
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await probe.resumeClear(); await barrier.release(); await client.stop() }
        let original = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        await gate.failNext()
        await probe.suspendNextClear()
        try externalGrant(binary, home: home, deny: ["codex.local_history"])
        try await eventually { await probe.clearIsPaused() }
        try await eventually { await client.consumerHasStopped() }
        try await eventually { await gate.failures() == 1 } // the first reap failed; the re-reap waits at the barrier
        await probe.resumeClear()                             // the stalled consume returns while the re-reap waits
        try await eventually { await probe.stopped(.consumerUnavailable) }
        await barrier.release()                               // the re-reap succeeds
        try await eventually({ await probe.readyContexts().contains { $0.sessionID != original.sessionID } }, timeout: 15)
        let fresh = await probe.readyContexts().filter { $0.sessionID != original.sessionID }
        XCTAssertEqual(Set(fresh.map(\.sessionID)).count, 1, "exactly one fresh session")
    }
    /// Recovery contract (step 5): five crashes inside the window no longer stop the engine for good. After the cooldown
    /// one half-open attempt runs by itself and a fresh session becomes ready. Sleeps are injected, so nothing waits.
    func testRealCrashLimitCoolsDownAndRecoversByItself() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.sleep = { _ in await Task.yield() }
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        for index in 0..<5 {
            let ownedPID = await client.processIdentifier
            let pid = try XCTUnwrap(ownedPID)
            XCTAssertEqual(kill(pid, SIGKILL), 0)
            try await eventually({ await probe.readyContexts().count >= index + 2 }, timeout: 15)
        }
        let cooled = await probe.stopped(.crashLimit); XCTAssertTrue(cooled, "the fifth crash starts the cooldown")
        let delays = await probe.crashDelays(); XCTAssertEqual(delays, [1, 2, 4, 8])
        let sessions = await probe.readyContexts().map(\.sessionID)
        XCTAssertEqual(Set(sessions).count, 6, "the half-open attempt after the cooldown is a fresh session")
        let current = try await client.start()
        XCTAssertTrue(client.isCurrent(current), "start() works again once the half-open attempt is ready")
    }
    /// Recovery contract (step 5): a lost epoch probe no longer leaves the delivery gate closed for good; it is asked
    /// again with backoff and the confirmed epoch opens the gate. The proxy reports a foreign epoch in one diagnostics
    /// reply and loses the reply to exactly the probe that follows it; the store's real epoch never changes, so the
    /// retried probe confirms the original epoch on a new delivery revision.
    func testRealLostEpochProbeIsRetriedAndTheGateReopens() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.requestTimeout = .seconds(2); runtime.sleep = { _ in await Task.yield() }
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "probe-fails-once"), home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        let began = ProcessInfo.processInfo.systemUptime
        do { _ = try await client.diagnostics(); XCTFail("unconfirmed epoch was delivered") } catch {}
        XCTAssertFalse(client.isCurrent(original))
        try await eventually({ await probe.consentFailures() >= 1 }, timeout: 15) // the lost probe timed out
        XCTAssertGreaterThanOrEqual(ProcessInfo.processInfo.systemUptime - began, 1.9, "the probe's own 2 s timeout passed: it was really lost")
        try await eventually({ !(await client.gateClosed) }, timeout: 15) // the retried probe is answered
        let current = await client.context
        let confirmed = try XCTUnwrap(current)
        XCTAssertEqual(confirmed.floor.storeEpoch, original.floor.storeEpoch, "the store's real epoch is confirmed")
        XCTAssertGreaterThan(confirmed.revision, original.revision, "on a new delivery revision")
        XCTAssertTrue(client.isCurrent(confirmed))
    }
}


extension RealBinaryTests {
    func testRealQueuedReceiptBecomesHistoricalBeforeDispatch() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        let initial = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        await probe.suspendNextClear()
        let params = try grantParams(initial.floor, deny: ["codex.local_history"])
        let request = Task { try await client.grant(params) }
        try await eventually { await probe.clearIsPaused() }
        try await eventually { await client.hasValidatedReceipt() }
        try externalGrant(binary, home: home, deny: ["claude.local_history"])
        let latest = try state(home)
        try await eventually { await client.floor == latest }
        await probe.resumeClear()
        _ = try await request.value
        let value = await probe.grants().last
        XCTAssertEqual(value?.committedAt?.generation, initial.floor.generation + 1)
        XCTAssertEqual(value?.delivery.floor, latest)
        XCTAssertEqual(value?.supersededByLaterConsent, true)
    }
    func testRealCancelledStartCannotReturnSuccess() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        await probe.suspendNextClear()
        let flag = CompletionFlag()
        let request = Task { () -> Bool in
            do { _ = try await client.start(); await flag.complete(); return true }
            catch { await flag.complete(); return false }
        }
        try await eventually { await probe.clearIsPaused() }
        request.cancel()
        try await Task.sleep(for: .milliseconds(100))
        let completed = await flag.value()
        XCTAssertTrue(completed, "start cancellation must have a terminal outcome without a consumer acknowledgment")
        await probe.resumeClear()
        let succeeded = await request.value
        XCTAssertFalse(succeeded, "cancelled start was reported as success")
    }
}

extension ProcessEngineClient {
    func hasValidatedReceipt() -> Bool { pending.values.contains { $0.receiptKnown } }
}


extension RealBinaryTests {
    func testRealValidatedReceiptDoesNotBecomeUnknownOnRestart() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeClear(); await client.stop() }
        let initial = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        await probe.suspendNextClear()
        let params = try grantParams(initial.floor, deny: ["codex.local_history"])
        let request = Task { () -> EngineClientError? in
            do { _ = try await client.grant(params); return nil } catch { return error as? EngineClientError }
        }
        try await eventually { await client.hasValidatedReceipt() }
        let ownedPID = await client.processIdentifier
        XCTAssertEqual(kill(try XCTUnwrap(ownedPID), SIGKILL), 0)
        guard case .receiptDeliveryInterrupted(let id, let committed)? = await request.value else { return XCTFail("validated commit was lost or became successful cancellation") }
        XCTAssertEqual(id, params.requestId)
        XCTAssertEqual(committed.generation, initial.floor.generation + 1)
        await probe.resumeClear()
        try await eventually { await probe.readyContexts().count == 2 }
        try await eventually { await probe.grants().contains { $0.receipt.requestId == params.requestId } }
    }
}

actor ReentrantConsumer: EngineClientEventConsumer {
    var client: ProcessEngineClient?
    var armed = false
    var nestedFailed = false
    func attach(_ client: ProcessEngineClient) { self.client = client; armed = true }
    func consume(_ event: EngineClientEvent) async {
        if case .response(_, .diagnostics) = event, armed, let client {
            armed = false
            do { _ = try await client.consent() } catch { nestedFailed = true }
        }
    }
}

extension RealBinaryTests {
    func testRealReentrantConsumerIsTerminatedWithoutDeadlock() async throws {
        let binary = try binary(); let home = try home(); let consumer = ReentrantConsumer()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.consumerTimeout = .milliseconds(200)
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: consumer, runtime: runtime)
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        await consumer.attach(client)
        do { _ = try await client.diagnostics(); XCTFail("stalled delivery returned success") } catch {}
        try await eventually { await consumer.nestedFailed }
        let pid = await client.processIdentifier; XCTAssertNil(pid)
    }
    func testRealStopDuringBackoffCannotLaunchAnotherChild() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        let ownedPID = await client.processIdentifier
        XCTAssertEqual(kill(try XCTUnwrap(ownedPID), SIGKILL), 0)
        try await eventually { await client.restartTask != nil }
        await client.stop()
        try await Task.sleep(for: .milliseconds(1200))
        let pid = await client.processIdentifier; XCTAssertNil(pid)
        let contexts = await probe.readyContexts(); XCTAssertEqual(contexts.count, 1)
        let retried = try await client.retry()
        XCTAssertNotEqual(original.sessionID, retried.sessionID)
    }
    func testRealMalformedHistoryPreservesHealthyRows() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "history-malformed"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let original = try await client.start()
        try await eventually { await probe.rowCount() > 0 }
        let before = await probe.rowCount()
        let query = try WireHistoryQueryParams(kind: WireHistoryKind(rawValue: "tokens"), tool: "codex", limit: 10)
        do { _ = try await client.history(query); XCTFail("malformed history became success") }
        catch EngineClientError.featureDecode(.history) {}
        _ = try await client.subscribeRows()
        let context = try await client.start(); XCTAssertEqual(context, original)
        let after = await probe.rowCount(); XCTAssertEqual(after, before)
        // A malformed history body does not disable independent typed features.
        _ = try await client.pluginInstall(try WirePluginInstallParams(tool: .codex, offline: true))
        XCTAssertTrue(traceContains(home, method: "plugin/install"))
    }
    func testRealBrokenStdinWriteDoesNotRaiseHostSIGPIPE() async throws {
        let binary = try binary(); let home = try home()
        let process = try EngineProcess(id: UUID(), configuration: configuration(binary, home: home), writeTimeout: 1,
            frame: { _, _ in }, ended: { _, _ in })
        XCTAssertEqual(kill(process.process.processIdentifier, SIGKILL), 0)
        try await eventually { !process.process.isRunning }
        do { try await process.send(Data("{}\n".utf8)); XCTFail("broken pipe accepted a frame") } catch {}
        let reaped = await process.finish(); XCTAssertTrue(reaped)
    }
}

extension RealBinaryTests {
    func testRealInitializeRPCErrorFailsAllStartsAndRecoversFresh() async throws {
        try await assertInitializeFailureRecovers(mode: "initialize-error-once", rpcCode: -32603)
    }
    func testRealUnavailableInitializeFailsAllStartsAndRecoversFresh() async throws {
        try await assertInitializeFailureRecovers(mode: "initialize-unavailable-once", rpcCode: nil)
    }
    func assertInitializeFailureRecovers(mode: String, rpcCode: Int?) async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        var runtime = ClientRuntime(); runtime.requestTimeout = .seconds(1)
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: mode), home: home), consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        let firstDone = CompletionFlag(); let secondDone = CompletionFlag()
        let first = Task { () -> EngineClientError? in
            do { _ = try await client.start(); await firstDone.complete(); return nil }
            catch { await firstDone.complete(); return error as? EngineClientError }
        }
        let second = Task { () -> EngineClientError? in
            do { _ = try await client.start(); await secondDone.complete(); return nil }
            catch { await secondDone.complete(); return error as? EngineClientError }
        }
        try await eventually { await client.starts.count == 2 }
        try await eventually { self.traceContains(home, method: "initialize-error-held") }
        let oldSession = await client.sessionID
        let oldPID = await client.processIdentifier
        XCTAssertEqual(kill(try XCTUnwrap(oldPID), 0), 0, "peer must remain alive until client retires it")
        try Data().write(to: home.appendingPathComponent("release-initialize-error"))
        // The peer deliberately stays alive after its correlated error. Waiting
        // beyond the configured deadline catches an internal entry being removed
        // while the separate public start continuations remain stranded.
        try await eventually({
            let first = await firstDone.value(); let second = await secondDone.value()
            return first && second
        }, timeout: 1.2)
        for result in [await first.value, await second.value] {
            if let rpcCode {
                guard case .rpc(let code, let context)? = result else { return XCTFail("initialize error did not terminate every start with its typed RPC failure") }
                XCTAssertEqual(code, rpcCode); XCTAssertEqual(context.sessionId, oldSession)
            } else {
                guard case .notReady? = result else { return XCTFail("unavailable initialize did not terminate every start") }
            }
        }
        let oldWaiters = await client.starts.count; XCTAssertEqual(oldWaiters, 0)
        let pendingInitialize = await client.pending.values.contains { $0.purpose == .initialize }
        XCTAssertFalse(pendingInitialize)
        let currentPID = await client.processIdentifier; XCTAssertNil(currentPID)
        try await eventually { await probe.crashDelays() == [1] }
        let delays = await probe.crashDelays(); XCTAssertEqual(delays, [1], "initialize failure must count toward supervised backoff")
        let recovered = try await client.start()
        XCTAssertNotEqual(recovered.sessionID, oldSession)
        let freshPID = await client.processIdentifier; XCTAssertNotEqual(freshPID, oldPID)
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertEqual(trace.split(separator: "\n").filter { $0.contains("\"method\":\"initialize\"") }.count, 2)
        try await eventually { await probe.rowCount() > 0 }
    }
}

/// Recovery step 5 test seams: a reap that fails once on request, a log of the supervisor's waits, and a barrier.
actor ReapGate {
    private var failing = false, failed = 0
    func failNext() { failing = true }
    func failures() -> Int { failed }
    func reap(_ process: EngineProcess) async -> Bool {
        if failing { failing = false; failed += 1; return false }
        return await process.finish()
    }
}
actor SleepLog {
    private var values: [Double] = []
    func record(_ duration: Duration) { values.append(durationSeconds(duration)) }
    func seconds() -> [Double] { values }
}
actor Barrier {
    private var released = false, waiters: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        if released { return }
        await withCheckedContinuation { waiters.append($0) }
    }
    func release() { released = true; for waiter in waiters { waiter.resume() }; waiters.removeAll() }
}
