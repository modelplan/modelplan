// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

@MainActor private final class RuntimeCardTimer: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

@MainActor final class DockCodexRuntimeRealServerTests: XCTestCase {
    /// The test's own bound on one real-server request. The product calls these with its own request limit
    /// (`timeout: nil`); 4 s is kept on our runners, while a shared hosted Mac gets the product's limit, since a
    /// 4 s miss there (run 44395830015, deadlineExceeded at 40.5 s) is machine load, not a product wait.
    static var requestWait: Duration? { HostedRunnerTiming.isHosted ? nil : .seconds(4) }
    /// How long a test waits for a concrete state to appear before its assertions check it.
    static var stateWait: Duration { HostedRunnerTiming.isHosted ? .seconds(30) : .seconds(10) }
    /// rows/changed precedes the independent surfaces/query reply. Hover only
    /// once the host has admitted that member's card for the observed reading.
    private func waitForCard(_ dock: StaticDockPreviewHost, member: String, remaining: Int) async throws {
        let end = ContinuousClock.now + Self.stateWait
        let expected = "quota left \(remaining)%"
        while ContinuousClock.now < end {
            if try dock.cardContent(for: member)?.teLegend?.quota == expected { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(try dock.cardContent(for: member)?.teLegend?.quota, expected, member)
    }
    private func quote(_ path: String) -> String { "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'" }

    private func script(_ name: String, in root: URL, _ text: String) throws -> URL {
        let url = root.appendingPathComponent(name)
        try text.write(to: url, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
        return url
    }

    private func sandbox() throws -> (URL, URL, [String: String]) {
        // The U11 workflow builds the real CLI from this commit and requires these journeys;
        // the native legs have no Go toolchain and skip them (allowed skips in the partition).
        let environmentValues = ProcessInfo.processInfo.environment
        guard let executable = [environmentValues["MODELPLAN_DOCK_TEST_CLI"], environmentValues["MODELPLAN_U11_TEST_CLI"]]
                .compactMap({ $0 }).first(where: { !$0.isEmpty }) else {
            if environmentValues["MODELPLAN_U11_TEST_REQUIRED"] == "1" {
                XCTFail("U11 must provide the real synthetic-test CLI"); throw CancellationError()
            }
            throw XCTSkip("Build the real synthetic-test CLI for the Codex runtime card journeys")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("codex-card-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": root.path + ":/usr/bin:/bin", "LANG": "C"]
        // Keep production scheduling enabled while blocking child network access.
        let helper = try script("app-cli", in: root, """
            #!/bin/sh
            exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \(quote(executable)) "$@"
            """)
        return (root, helper, environment)
    }

    private func encode(_ json: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: json) }
    private func decode(_ data: Data) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    private func command(_ arguments: [String], helper: URL, environment: [String: String], input: [String: Any]? = nil) async throws -> [String: Any] {
        let child = Process(), output = Pipe(), stdin = input.map { _ in Pipe() }
        child.executableURL = helper; child.arguments = arguments; child.environment = environment
        child.standardOutput = output; child.standardError = FileHandle.nullDevice
        child.standardInput = stdin ?? FileHandle.nullDevice
        try child.run()
        if let input, let stdin {
            try stdin.fileHandleForWriting.write(contentsOf: encode(input))
            try stdin.fileHandleForWriting.close()
        }
        let deadline = ContinuousClock.now + .seconds(8)
        while child.isRunning && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        if child.isRunning { child.terminate(); throw CocoaError(.fileReadUnknown) }
        guard child.terminationStatus == 0 else {
            XCTFail("Synthetic CLI failed: \(arguments.joined(separator: " "))")
            throw CocoaError(.fileReadUnknown)
        }
        // --quiet, as the app itself asks: the account is read, nothing is printed and no later read is started.
        if arguments.contains("--quiet") { return [:] }
        return try decode(output.fileHandleForReading.readDataToEndOfFile())
    }

    /// The three journeys below need the real CLI; this one keeps the way they ask for a read honest without it.
    func testAQuietRefreshIsAcceptedWithoutOutput() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("codex-quiet-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        let environment = ["HOME": root.path, "PATH": "/usr/bin:/bin"]
        // Like the CLI: --quiet prints nothing; any other way of asking fails the test.
        let helper = try script("app-cli", in: root, """
            #!/bin/sh
            [ "$*" = "quota --refresh-account --quiet" ] || exit 2
            """)
        let silent = try await command(["quota", "--refresh-account", "--quiet"], helper: helper, environment: environment)
        XCTAssertTrue(silent.isEmpty)
    }

    func testSameRuntimeMemberUpdatesTheOpenCard() async throws {
        let (root, helper, environment) = try sandbox()
        let cache = root.appendingPathComponent("Library/Caches/modelplan/observed")
        let payload = root.appendingPathComponent("rpc-response.json")
        let hold = root.appendingPathComponent("hold-runtime-reply")
        let requested = root.appendingPathComponent("runtime-requested")
        _ = try script("codex", in: root, """
            #!/bin/sh
            [ "$1" = app-server ] || exit 2
            while IFS= read -r line; do
                case "$line" in
                *'"id":1,'*) echo '{"id":1,"result":{"userAgent":"synthetic"}}' ;;
                *'"method":"account/rateLimits/read"'*)
                    if [ -e \(quote(hold.path)) ]; then
                        : > \(quote(requested.path))
                        while [ -e \(quote(hold.path)) ]; do sleep 0.02; done
                    fi
                    printf '{"id":2,"result":%s}\\n' "$(cat \(quote(payload.path)))" ;;
                *'"method":"account/read"'*) echo '{"id":3,"result":{"account":{"type":"chatgpt","email":"synthetic@example.invalid"}}}' ;;
                esac
            done
            """)
        let now = Date(), iso = ISO8601DateFormatter(), scope = "codex.runtime_usage"
        func response(used: Int) throws {
            try encode(["rateLimits": ["planType": "plus", "secondary": ["usedPercent": used,
                "windowDurationMins": 10080, "resetsAt": Int(now.timeIntervalSince1970) + 86_400]]]).write(to: payload, options: .atomic)
        }
        _ = try await command(["consent", "init", "--json"], helper: helper, environment: environment)
        let before = try await command(["consent", "--json"], helper: helper, environment: environment)
        _ = try await command(["consent", "grant", "--json"], helper: helper, environment: environment, input: [
            "requestId": UUID().uuidString.lowercased(), "expectStoreEpoch": try XCTUnwrap(before["storeEpoch"] as? String),
            "expectGeneration": try XCTUnwrap(before["generation"] as? Int),
            "consentTextVersion": try XCTUnwrap(before["consentTextVersion"] as? Int), "allow": [scope], "deny": [String]()
        ])
        try response(used: 80)
        _ = try await command(["quota", "--refresh-account", "--quiet"], helper: helper, environment: environment)
        // Age only the disposable fixture, keeping the producer-generated binding and admission stamp.
        let readingURL = cache.appendingPathComponent("codex-account.json")
        var seed = try decode(Data(contentsOf: readingURL))
        let ref = try XCTUnwrap(seed["subscriptionRef"] as? String)
        let old = iso.string(from: now.addingTimeInterval(-3 * 3600 - 30))
        seed["observedAt"] = old
        var windows = try XCTUnwrap(seed["windows"] as? [[String: Any]])
        XCTAssertEqual(windows.count, 1)
        windows[0]["observedAt"] = old
        seed["windows"] = windows
        let retainedBytes = try encode(seed)
        try retainedBytes.write(to: readingURL, options: .atomic)
        let reservation = cache.appendingPathComponent("reader-attempts/codex.json")
        try encode(["schemaVersion": 1, "nextAttemptAt": old]).write(to: reservation, options: .atomic)
        try response(used: 30)

        // The sandbox teardown removes this file with everything else.
        try Data().write(to: hold)

        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 880))
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.autoHide = false } // explicit off (kept from D56): these journeys open a card on the expanded widget
        func makeApplication(offline: Bool = false) async -> EngineDockMenuApplication {
            let app = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-runtime-card",
                allowedEnvironment: environment, offline: offline), settingsStore: settings, createsNativePanels: false,
                bundleURL: root.appendingPathComponent("Synthetic.app"),
                dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
                deadlineNow: { Date() }, deadlineElapsed: { elapsed }, deadlineScheduling: RuntimeCardTimer(), activateSettings: {})
            tearDownOnMain { await app.composition.stop() }
            await app.prepare()
            app.allowDockPresentation()
            return app
        }
        func account(in app: EngineDockMenuApplication) -> RowsAccount? {
            let row = app.composition.store.snapshot.rows?.projection.rows.first { $0.id == "codex" }
            return row?.accounts.first { $0.subscriptionRef == ref && $0.route == .runtimeRpc }
        }
        func blockedRefresh(in app: EngineDockMenuApplication, reason: WireRefreshDisabledReason) async throws {
            let store = app.composition.store
            var replies: [(WireRequestID, [WireRefreshScheduled])] = []
            let observer = store.observeRefreshReplies { replies.append(($0, $1)) }
            defer { store.removeRefreshReplyObserver(observer) }
            let result = try await app.composition.client.refresh(.init(scopes: [scope]), timeout: Self.requestWait)
            let reply = try XCTUnwrap(replies.first { $0.0 == result.requestID }?.1.first)
            XCTAssertEqual(reply.disabledReason, reason)
            XCTAssertFalse(FileManager.default.fileExists(atPath: requested.path),
                           "Neither startup nor an explicit blocked request may call the runtime")
        }

        let offline = await makeApplication(offline: true)
        _ = try await offline.composition.client.start()
        _ = try await offline.composition.client.subscribeRows(timeout: Self.requestWait)
        XCTAssertEqual(account(in: offline)?.valueState, .retained)
        XCTAssertEqual(account(in: offline)?.observedAt?.rawValue, old)
        try await blockedRefresh(in: offline, reason: .offline)
        XCTAssertEqual(try Data(contentsOf: readingURL), retainedBytes, "Offline may not replace the retained cache")
        await offline.composition.stop()

        let app = await makeApplication()
        let delivery = try await app.composition.client.start()
        func wait(until predicate: () -> Bool) async throws {
            let deadline = ContinuousClock.now + Self.stateWait
            while !predicate() && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        }
        try await wait { account(in: app)?.valueState == .retained }
        XCTAssertEqual(account(in: app)?.observedAt?.rawValue, old)
        XCTAssertEqual(account(in: app)?.valueState, .retained)

        let dock = app.composition.dock
        func openCard() throws -> DockCardView {
            let tile = try dockTileFrame(dock, id: ref)
            pointer = CGPoint(x: tile.midX, y: tile.midY)
            let interaction = try XCTUnwrap(dock.interactionControllerForChecks)
            interaction.refresh()
            elapsed += 0.301
            interaction.refresh()
            return try XCTUnwrap(dock.detachedCardForChecks)
        }
        try await waitForCard(dock, member: ref, remaining: 20)
        let card = try openCard()
        let window = try XCTUnwrap(account(in: app)?.windows.first)
        XCTAssertEqual(window.remainingPercent, 20)
        XCTAssertEqual(window.observedAt?.rawValue, old)
        XCTAssertEqual(window.source, .runtime)
        XCTAssertEqual(dockCardText("legend.quota", in: card), "quota left 20%", "A retained reading whose producer-stated reset has not passed stays on the card (macrevb-1051-1)")
        XCTAssertTrue(dockCardText("te.basis", in: card)?.contains("last ") == true)
        XCTAssertNil(dockCardText("source", in: card))
        try await wait { FileManager.default.fileExists(atPath: requested.path) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: requested.path), "The normal session started the runtime RPC")
        try FileManager.default.removeItem(at: hold)
        try await wait { account(in: app)?.valueState == .current && account(in: app)?.windows.first?.remainingPercent == 70 }
        XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
        let recovered = try XCTUnwrap(account(in: app)?.windows.first)
        XCTAssertEqual(recovered.id, window.id)
        XCTAssertEqual(recovered.remainingPercent, 70)
        XCTAssertEqual(recovered.source, .runtime)
        XCTAssertNotEqual(recovered.observedAt?.rawValue, old)
        XCTAssertEqual(account(in: app)?.valueState, .current)
        try await waitForCard(dock, member: ref, remaining: 70)
        XCTAssertTrue(dock.detachedCardForChecks === card, "The still-hovered card must update without closing")
        // If continuity fails, a fresh hover still distinguishes projection from the close.
        let currentCard: DockCardView
        if let displayed = dock.detachedCardForChecks { currentCard = displayed }
        else { currentCard = try openCard() }
        XCTAssertEqual(dockCardText("legend.quota", in: currentCard), "quota left 70%")
        XCTAssertEqual(try dock.cardContent(for: ref)?.sourceAndAge, "Updated just now")

        let deny = try WireConsentGrantParams(requestId: UUID().uuidString.lowercased(),
            expectStoreEpoch: delivery.floor.storeEpoch, expectGeneration: delivery.floor.generation,
            consentTextVersion: XCTUnwrap(before["consentTextVersion"] as? Int), allow: [], deny: [scope])
        // The product's limit, with a loose bound: withdrawal took about 7 s on the hosted runner.
        let revokeStarted = ContinuousClock.now
        _ = try await app.composition.client.grant(deny, userAction: .init(id: UUID()), timeout: nil)
        HostedRunnerTiming.enforce("Consent withdrawal must not creep toward the 30 s limit (s)", measured: Double(revokeStarted.duration(to: .now) / .seconds(1)), atMost: 20)
        XCTAssertNil(dock.detachedCardForChecks, "Consent withdrawal must close the card before the grant returns")
        XCTAssertNil(dockCardText("legend.quota", in: currentCard))
        _ = try await app.composition.client.subscribeRows(timeout: Self.requestWait)
        XCTAssertNil(account(in: app), "A revoked subscription must not reappear on the next real rows reply")
        XCTAssertNil(try dock.cardContent(for: ref))
        await app.composition.stop()

        try FileManager.default.removeItem(at: requested)
        try Data().write(to: hold)
        let denied = await makeApplication()
        _ = try await denied.composition.client.start()
        _ = try await denied.composition.client.subscribeRows(timeout: Self.requestWait)
        XCTAssertNil(account(in: denied), "A new launch must honor the persisted denial")
        try await blockedRefresh(in: denied, reason: .readOnly)
        XCTAssertNil(try denied.composition.dock.cardContent(for: ref))
    }
    func testR01ExplicitLocalGrantShowsFourThenThreePercentWithSourceTime() async throws {
        try await exerciseLocalHistory(initialRemaining: 4, updatedRemaining: 3, initialAge: 150, initialState: .current)
    }

    func testR06LocalHistoryChangeReachesTheSameSubscribedMember() async throws {
        try await exerciseLocalHistory(initialRemaining: 20, updatedRemaining: 70, initialAge: 3 * 3600 + 30, initialState: .retained)
    }

    private func exerciseLocalHistory(initialRemaining: Int, updatedRemaining: Int, initialAge: TimeInterval,
                                      initialState: RowsValueState) async throws {
        let (root, helper, environment) = try sandbox()
        // Establish tool presence without a usable runtime executable.
        _ = try script("codex", in: root, "#!/bin/sh\nexit 64\n")
        let scope = "codex.local_history"
        let runtimeScope = "codex.runtime_usage"
        _ = try await command(["consent", "init", "--json"], helper: helper, environment: environment)
        let before = try await command(["consent", "--json"], helper: helper, environment: environment)
        _ = try await command(["consent", "grant", "--json"], helper: helper, environment: environment, input: [
            "requestId": UUID().uuidString.lowercased(), "expectStoreEpoch": try XCTUnwrap(before["storeEpoch"] as? String),
            "expectGeneration": try XCTUnwrap(before["generation"] as? Int),
            "consentTextVersion": try XCTUnwrap(before["consentTextVersion"] as? Int), "allow": [scope], "deny": [runtimeScope]
        ])
        let now = Date(), iso = ISO8601DateFormatter()
        let day = iso.string(from: now).prefix(10).replacingOccurrences(of: "-", with: "/")
        let log = root.appendingPathComponent(".codex/sessions/" + day + "/rollout-synthetic.jsonl")
        try FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        func line(used: Int, at time: Date) throws -> Data {
            var bytes = try encode(["timestamp": iso.string(from: time), "type": "event_msg", "payload": [
                "type": "token_count", "rate_limits": ["limit_id": "codex", "plan_type": "plus", "primary": [
                    "used_percent": used, "window_minutes": 10080, "resets_at": Int(now.timeIntervalSince1970) + 86_400
                ]]
            ]])
            bytes.append(10)
            return bytes
        }
        let old = now.addingTimeInterval(-initialAge)
        try line(used: 100 - initialRemaining, at: old).write(to: log)
        let report = try await command(["quota", "--json", "--offline"], helper: helper, environment: environment)
        let reportAccounts = try XCTUnwrap(report["accounts"] as? [[String: Any]])
        let directLocal = try XCTUnwrap(reportAccounts.first { $0["source"] as? String == "codex" },
                                       "The same explicit local grant must expose the fixture to CLI quota")
        let directWindow = try XCTUnwrap((directLocal["windows"] as? [[String: Any]])?.first)
        XCTAssertEqual(directWindow["remainingPercent"] as? Double, Double(initialRemaining))

        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.autoHide = false } // explicit off (kept from D56): these journeys open a card on the expanded widget
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-local-card",
            allowedEnvironment: environment, readOnly: true), settingsStore: settings, createsNativePanels: false,
            bundleURL: root.appendingPathComponent("Synthetic.app"), dockEnvironment: {
                var topology = normalEntryTestEnvironment()
                topology.pointer = pointer
                return topology
            }, deadlineElapsed: { elapsed }, deadlineScheduling: RuntimeCardTimer(), activateSettings: {})
        tearDownOnMain { await app.composition.stop() }
        await app.prepare()
        app.allowDockPresentation()
        let delivery = try await app.composition.client.start()
        _ = try await app.composition.client.subscribeRows(timeout: Self.requestWait)
        func localAccount() -> RowsAccount? {
            app.composition.store.snapshot.rows?.projection.rows.first { $0.id == "codex" }?.accounts.first { $0.route == .localLog }
        }
        let row = app.composition.store.snapshot.rows?.projection.rows.first { $0.id == "codex" }
        let diagnostic = row.map { "\($0.state) / \($0.reason.code), routes: \($0.accounts.map(\.route))" } ?? "absent"
        let first = try XCTUnwrap(localAccount(), diagnostic)
        let firstWindow = try XCTUnwrap(first.windows.first)
        XCTAssertEqual(first.valueState, initialState)
        XCTAssertEqual(firstWindow.remainingPercent, Double(initialRemaining))
        XCTAssertEqual(firstWindow.source, .localHistory)
        XCTAssertEqual(firstWindow.observedAt?.rawValue, iso.string(from: old))

        let dock = app.composition.dock
        let member = "codex#local_log"
        func openLocalCard() throws -> DockCardView {
            let tile = try dockTileFrame(dock, id: member)
            pointer = CGPoint(x: tile.midX, y: tile.midY)
            let interaction = try XCTUnwrap(dock.interactionControllerForChecks)
            interaction.refresh()
            elapsed += 0.301
            interaction.refresh()
            return try XCTUnwrap(dock.detachedCardForChecks)
        }
        if initialState == .current {
            try await waitForCard(dock, member: member, remaining: initialRemaining)
            let initialCard = try openLocalCard()
            XCTAssertEqual(dockCardText("legend.quota", in: initialCard), "quota left \(initialRemaining)%")
            XCTAssertEqual(try dock.cardContent(for: member)?.sourceAndAge, "Updated 2 min ago")
        }

        func appendReading(used: Int, at observed: Date) throws {
            let handle = try FileHandle(forWritingTo: log)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: line(used: used, at: observed))
        }
        let fresh = Date()
        try appendReading(used: 100 - updatedRemaining, at: fresh)
        func waitForFreshReading(timeout: Duration) async throws -> Bool {
            let end = ContinuousClock.now + timeout
            while localAccount()?.windows.first?.remainingPercent != Double(updatedRemaining) && ContinuousClock.now < end {
                try await Task.sleep(for: .milliseconds(20))
            }
            return localAccount()?.windows.first?.remainingPercent == Double(updatedRemaining)
        }
        let deliveredOnAppend = try await waitForFreshReading(timeout: .seconds(6))
        XCTAssertTrue(deliveredOnAppend, "The existing subscription must receive the new local observation without a request")
        guard deliveredOnAppend else { return }
        let current = try XCTUnwrap(localAccount())
        let currentWindow = try XCTUnwrap(current.windows.first)
        XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
        XCTAssertEqual(current.subscriptionRef, first.subscriptionRef)
        XCTAssertEqual(currentWindow.id, firstWindow.id)
        XCTAssertEqual(current.valueState, .current)
        XCTAssertEqual(currentWindow.remainingPercent, Double(updatedRemaining))
        XCTAssertEqual(currentWindow.source, .localHistory)
        XCTAssertEqual(currentWindow.observedAt?.rawValue, iso.string(from: fresh))
        XCTAssertNil(current.subscriptionRef, "Local history must not be linked to a runtime account")
        try await waitForCard(dock, member: member, remaining: updatedRemaining)
        let card = try openLocalCard()
        XCTAssertEqual(dockCardText("legend.quota", in: card), "quota left \(updatedRemaining)%")
        XCTAssertEqual(try dock.cardContent(for: member)?.sourceAndAge, "Updated just now")

        // Commit the denial from the same synthetic profile while the read-only
        // App stays subscribed. The consent event must withdraw the actual card.
        _ = try await command(["consent", "grant", "--json"], helper: helper, environment: environment, input: [
            "requestId": UUID().uuidString.lowercased(), "expectStoreEpoch": delivery.floor.storeEpoch,
            "expectGeneration": delivery.floor.generation, "consentTextVersion": try XCTUnwrap(before["consentTextVersion"] as? Int),
            "allow": [String](), "deny": [scope]
        ])
        let withdrawal = ContinuousClock.now + .seconds(4)
        while dock.detachedCardForChecks != nil && ContinuousClock.now < withdrawal {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertNil(dock.detachedCardForChecks)
        XCTAssertNil(dockCardText("legend.quota", in: card))
        try appendReading(used: 10, at: Date())
        try await Task.sleep(for: .milliseconds(1_250))
        XCTAssertNil(localAccount())
        XCTAssertNil(try dock.cardContent(for: member))

    }

}
