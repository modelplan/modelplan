// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanEngineClient

private actor BootstrapRetryGate {
    private var heldFirstRetry = false
    private var released = false

    func sleep(_ delay: Duration) async throws {
        if delay == .milliseconds(250), !heldFirstRetry {
            heldFirstRetry = true
            while !released { try await Task.sleep(for: .milliseconds(5)) }
        } else {
            try await Task.sleep(for: delay)
        }
    }

    func release() { released = true }
}

/// Advance the first rows deadline only after the child and coalesced caller are ready.
/// Later rows requests wait for their replies; the test's bounded state checks detect stalls.
private actor StartupRowsDeadlines {
    private var first = true
    private var expired = false
    private(set) var completedCalls = 0

    func sleep(method: String, delay: Duration) async throws {
        guard method == "rows/subscribe" else { try await Task.sleep(for: delay); return }
        let isFirst = first
        first = false
        while !isFirst || !expired { try await Task.sleep(for: .milliseconds(10)) }
    }

    func expireFirst() { expired = true }

    func subscribe(_ client: ProcessEngineClient) async throws -> EngineRequestCompletion {
        defer { completedCalls += 1 }
        return try await client.subscribeRows(timeout: nil)
    }
}

/// WP-17 (cold start): `EngineDockMenuComposition.start()` asks for the rows and the consent facts right after
/// `start()`, while the session's own bootstrap has already asked for both. Each duplicate was a second request and a
/// second ordered delivery to wait for. Now a caller with no deadline of its own is answered by the bootstrap request.
extension RealBinaryTests {
    func testWP17StartCallersAreAnsweredByTheBootstrapRequests() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeBootstrapReply(); await client.stop() }
        await probe.suspendNextBootstrapReply()
        _ = try await client.start()
        // The first bootstrap reply is held in the consumer, so neither bootstrap request has completed.
        try await eventually { await probe.bootstrapReplyIsPaused() }
        let sent = await client.requestCounter
        let rows = Task { try await client.subscribeRows(timeout: nil) }
        let consent = Task { try await client.consent(timeout: nil) }
        try await eventually { await client.coalescedRequests == 2 }
        let after = await client.requestCounter
        XCTAssertEqual(after, sent, "no second rows/subscribe or consent/get is sent")
        await probe.resumeBootstrapReply()
        _ = try await rows.value
        _ = try await consent.value
        let rowReplies = await probe.rowCount()
        XCTAssertEqual(rowReplies, 1, "one rows delivery answers both the bootstrap and the caller")
        // A caller with its own deadline still sends its own request.
        _ = try await client.consent(timeout: .seconds(5))
        let later = await client.requestCounter
        XCTAssertEqual(later, sent + 1)
    }

    /// A cancelled caller only detaches: the bootstrap subscription still delivers the rows.
    func testWP17ACancelledCallerLeavesTheBootstrapSubscription() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(binary, home: home), consumer: probe)
        addTeardownBlock { await probe.resumeBootstrapReply(); await client.stop() }
        await probe.suspendNextBootstrapReply()
        _ = try await client.start()
        try await eventually { await probe.bootstrapReplyIsPaused() }
        let rows = Task { try await client.subscribeRows(timeout: nil) }
        try await eventually { await client.coalescedRequests >= 1 }
        rows.cancel()
        do { _ = try await rows.value; XCTFail("a cancelled caller is told so") } catch {}
        await probe.resumeBootstrapReply()
        try await eventually { await probe.rowCount() == 1 }
    }

    func testBusyCoalescedRowsCallerRetriesOnTheSameSession() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let client = ProcessEngineClient(configuration: configuration(try proxy(home, binary: binary, mode: "rows-busy-held"), home: home), consumer: probe)
        addTeardownBlock { await client.stop() }
        let context = try await client.start()
        let held = home.appendingPathComponent("rows-busy-held")
        try await eventually { FileManager.default.fileExists(atPath: held.path) }
        let rows = Task { try await client.subscribeRows(timeout: nil) }
        try await eventually { await client.coalescedRequests >= 1 }
        try Data().write(to: home.appendingPathComponent("rows-busy-release"))
        _ = try await rows.value
        try await eventually { await probe.rowCount() > 0 }
        XCTAssertTrue(client.isCurrent(context), "the retry succeeds on the original session")
    }

    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() async throws {
        try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows()
    }

    // Each invocation has its own home, subprocess, and XCTest teardown. One CI run reports all ten outcomes.
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows02() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows03() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows04() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows05() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows06() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows07() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows08() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows09() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }
    func testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows10() async throws { try await checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() }

    private func checkBootstrapTimeoutThenBusyRetryRecoversTheFirstRows() async throws {
        let home = try home()
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../tests/fixtures/rows-startup-timeout.py").standardizedFileURL
        let probe = EventProbe()
        var runtime = ClientRuntime()
        // The fixture controls the rows deadline. Initialization uses the ordinary request deadline.
        let deadlines = StartupRowsDeadlines()
        runtime.requestDeadlineSleep = { try await deadlines.sleep(method: $0, delay: $1) }
        let client = ProcessEngineClient(configuration: configuration(script, home: home), consumer: probe, runtime: runtime)
        let release = home.appendingPathComponent("rows-release")
        addTeardownBlock {
            try? Data().write(to: release)
            await client.stop()
        }

        // XCTest can attribute a thrown error to a different task's source line. Record both sides of the exchange.
        func step<T: Sendable>(_ name: String, file: StaticString = #filePath, line: UInt = #line,
                               _ body: () async throws -> T) async throws -> T {
            do { return try await body() } catch {
                let cancelled = Task.isCancelled
                let traceURL = home.appendingPathComponent("rows-startup-trace")
                let trace = (try? String(contentsOf: traceURL, encoding: .utf8)) ?? "(no events recorded)"
                let coalesced = await client.coalescedRequests
                let rows = await probe.rowCount()
                XCTFail("step '\(name)' ended with \(error) (test task cancelled: \(cancelled), coalesced: \(coalesced), rows delivered: \(rows))\n\(trace)",
                        file: file, line: line)
                throw error
            }
        }

        let context = try await step("start") { try await client.start() }
        let first = Task { try await deadlines.subscribe(client) }
        defer { first.cancel() }
        try await step("bootstrap timeout") {
            let held = home.appendingPathComponent("rows-bootstrap-held")
            try await eventually { FileManager.default.fileExists(atPath: held.path) }
            try await eventually { await client.coalescedRequests == 1 }
            await deadlines.expireFirst()
            try await eventually { await deadlines.completedCalls == 1 }
            do {
                _ = try await first.value
                XCTFail("the coalesced bootstrap request must time out")
            } catch EngineClientError.deadlineExceeded(.cancelled) {}
        }

        try await step("busy retry") {
            let retry = Task { try await deadlines.subscribe(client) }
            defer { retry.cancel() }
            try await eventually { await deadlines.completedCalls == 2 }
            do {
                _ = try await retry.value
                XCTFail("the first retry must receive busy")
            } catch EngineClientError.rpc(let code, let errorContext) {
                XCTAssertEqual(code, WireErrorCode.busy)
                XCTAssertEqual(errorContext.sessionId, context.sessionID)
            }
        }

        try await step("background retry") {
            let success = home.appendingPathComponent("rows-success-request")
            try await eventually({ FileManager.default.fileExists(atPath: success.path) }, timeout: 4)
            XCTAssertEqual(try String(contentsOf: success, encoding: .utf8), context.sessionID)
            let rowsBeforeRelease = await probe.rowCount()
            XCTAssertEqual(rowsBeforeRelease, 0)
        }
        try await step("first rows") {
            try Data().write(to: release)
            try await eventually { await probe.rowCount() == 1 }
        }
        XCTAssertTrue(client.isCurrent(context), "the successful subscription belongs to the original session")
    }

    func testBootstrapRecoversAfterTheCoalescedFallbackAlsoReturnsBusy() async throws {
        let binary = try binary(); let home = try home(); let probe = EventProbe()
        try cli(binary, home: home, arguments: ["consent", "init", "--json"])
        let retryGate = BootstrapRetryGate()
        var runtime = ClientRuntime()
        runtime.sleep = { try await retryGate.sleep($0) }
        let client = ProcessEngineClient(
            configuration: configuration(try proxy(home, binary: binary, mode: "rows-busy-twice-held"), home: home),
            consumer: probe, runtime: runtime)
        addTeardownBlock { await client.stop() }
        let context = try await client.start()
        let first = home.appendingPathComponent("rows-busy-held-1")
        try await eventually { FileManager.default.fileExists(atPath: first.path) }
        let rows = Task { try await client.subscribeRows(timeout: nil) }
        try await eventually { await client.coalescedRequests == 1 }

        try Data().write(to: home.appendingPathComponent("rows-busy-release-1"))
        let second = home.appendingPathComponent("rows-busy-held-2")
        try await eventually { FileManager.default.fileExists(atPath: second.path) }
        // Fire the 250 ms timer while the ordinary request is still held.
        await retryGate.release()
        try await eventually { await client.rowsBootstrapRetry == nil }
        let deliveredBeforeRelease = await probe.rowCount()
        XCTAssertEqual(deliveredBeforeRelease, 0)

        try Data().write(to: home.appendingPathComponent("rows-busy-release-2"))
        do {
            _ = try await rows.value
            XCTFail("the ordinary caller must receive its typed busy error")
        } catch EngineClientError.rpc(let code, let errorContext) {
            XCTAssertEqual(code, WireErrorCode.busy)
            XCTAssertEqual(errorContext.sessionId, context.sessionID)
        }

        try await eventually { await probe.rowCount() == 1 }
        let observed = await client.context
        XCTAssertEqual(observed, context)
        XCTAssertTrue(client.isCurrent(context))
        let trace = try String(contentsOf: home.appendingPathComponent("proxy.trace"), encoding: .utf8)
        XCTAssertEqual(trace.components(separatedBy: "\"method\":\"rows/subscribe\"").count - 1, 3)
    }
}
