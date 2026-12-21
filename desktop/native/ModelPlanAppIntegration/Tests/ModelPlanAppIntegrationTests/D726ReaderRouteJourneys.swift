// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

private actor JourneyCredentialAgent: CredentialAgent {
    private var requests = 0

    func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult {
        requests += 1
        return try! WireCredentialResult(operationId: operation.request.operationId, outcome: .ok,
            accessToken: "synthetic-d726-claude",
            expiresAt: WireTimestamp(ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))))
    }

    func count() -> Int { requests }
}

@MainActor final class D726ReaderRouteJourneys: XCTestCase {
    private struct Route {
        let id: String
        let tool: String
        let scope: String
        let remaining: Double
    }

    private struct Fixture: Decodable {
        let fixture: String
        let remainingPercent: Double

        func route(tool: String, scope: String) -> Route {
            Route(id: fixture, tool: tool, scope: scope, remaining: remainingPercent / 100)
        }
    }

    private struct Registry: Decodable {
        struct Entry: Decodable {
            struct Journey: Decodable {
                let cases: [Fixture]?
                let reason: String?
            }

            let id: String
            let reader: String
            let scope: String
            let journey: Journey
        }

        struct Supplementary: Decodable {
            let fixture: String
            let reader: String
            let scope: String
            let remainingPercent: Double
        }

        let routes: [Entry]
        let supplementaryJourneys: [Supplementary]
    }

    func testD726_NativeFixtureRegistryDecodesWithCoverageForEveryRoute() async throws {
        let registryURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../cli/internal/quota/routes.registry.json").standardizedFileURL
        let registry = try loadRegistry(at: registryURL)
        for entry in registry.routes {
            let hasFixtures = entry.journey.cases?.isEmpty == false
            let hasReason = entry.journey.reason?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            XCTAssertNotEqual(hasFixtures, hasReason, entry.id)
        }

        let routes = fixtureRoutes(in: registry)
        XCTAssertEqual(Set(routes.map(\.id)).count, routes.count, "Fixture names must be unique")
        for route in routes {
            XCTAssertTrue(route.scope.hasPrefix(route.tool + "."), route.id)
            XCTAssertTrue((0...1).contains(route.remaining), route.id)
        }
    }

    func testD726_ConsentToRealReaderCardByRoute() async throws {
        guard let executable = ProcessInfo.processInfo.environment["MODELPLAN_READER_JOURNEY_CLI"], !executable.isEmpty else {
            throw XCTSkip("Use desktop/native/tools/ci/run-reader-journeys.sh to build the fixture-enabled app server")
        }
        let registryPath = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_READER_JOURNEY_REGISTRY"])
        let registry = try loadRegistry(at: URL(fileURLWithPath: registryPath))
        for route in fixtureRoutes(in: registry) {
            try await replay(route, executable: executable)
        }
    }

    private func loadRegistry(at url: URL) throws -> Registry {
        let registry = try JSONDecoder().decode(Registry.self, from: Data(contentsOf: url))
        XCTAssertTrue(registry.routes.contains { $0.journey.cases?.isEmpty == false }, "The registry must supply native journeys")
        return registry
    }

    private func fixtureRoutes(in registry: Registry) -> [Route] {
        let registered = registry.routes.flatMap { entry in
            (entry.journey.cases ?? []).map { $0.route(tool: entry.reader, scope: entry.scope) }
        }
        let supplementary = registry.supplementaryJourneys.map { entry in
            Fixture(fixture: entry.fixture, remainingPercent: entry.remainingPercent).route(tool: entry.reader, scope: entry.scope)
        }
        return registered + supplementary
    }

    private func replay(_ route: Route, executable: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("d726-" + route.id + "-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": root.path + ":/usr/bin:/bin", "LANG": "C"]
        let launcher = try script("app-cli", in: root, """
            #!/bin/sh
            export MODELPLAN_TEST_READER_JOURNEY=\(quote(route.id)) MODELPLAN_VERIFY_READERS=\(quote(route.tool))
            export MODELPLAN_BASE=http://127.0.0.1:1 MODELPLAN_AIHOT_BASE=http://127.0.0.1:1
            exec \(quote(executable)) "$@"
            """)
        let agent = route.id == "claude-keychain" ? JourneyCredentialAgent() : nil
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let application = EngineRowsEntry.make(configuration: .init(executableURL: launcher, applicationVersion: "synthetic-d726",
            allowedEnvironment: environment), settingsStore: settings, createsNativePanels: false,
            bundleURL: root.appendingPathComponent("Synthetic.app"), dockEnvironment: normalEntryTestEnvironment,
            makeClient: { ProcessEngineClient(configuration: $0, credentialAgent: agent, consumer: $1) }, activateSettings: {})
        await application.prepare()
        application.allowDockPresentation()
        await application.composition.start()
        let requestsBefore: Int
        let credentialRequestsBefore: Int?
        do {
            let controller = application.scopeConsentEntry.controller
            try await wait(route, "consent controls") {
                controller.canMutate && controller.firstRunTools.contains {
                    $0.tool == route.tool && $0.scopes.contains(route.scope)
                }
            }
            if route.id == "claude-file" {
                XCTAssertEqual(controller.facts?.scopes.first { $0.scope == route.scope }?.state, .denied)
            }
            _ = try application.scopeConsentEntry.makeFirstRunView(language: .english)
            if route.tool == "claude", route.id != "claude-keychain" {
                controller.chooseKeychainLater()
            }
            for tool in controller.firstRunTools {
                controller.chooseFirstRunTool(tool.tool, chosen: tool.tool == route.tool)
            }
            let accepted = await controller.commitFirstRunChoices()
            XCTAssertTrue(accepted, route.id + " first-run choice")
            try await wait(route, "route grant") {
                controller.canMutate && controller.facts?.scopes.first { $0.scope == route.scope }?.state == .allowed
            }
            if route.id == "claude-statusline" {
                let savedLogin = "claude.account_usage.saved_login"
                if let remote = controller.requestRevoke(savedLogin) {
                    let removed = await controller.confirm(remote.id)
                    XCTAssertEqual(removed, .sent, "switch to the local statusline route")
                }
                try await wait(route, "saved-login scope revoked") {
                    controller.facts?.scopes.first { $0.scope == savedLogin }?.state == .denied
                }
                try await captureStatusline(launcher: launcher, environment: environment)
            }
            // Match the binary journey: read the route after its grant and fixture setup are visible.
            _ = try await application.composition.client.refresh(.init(scopes: [route.scope]), timeout: nil)
            try await wait(route, "rendered quota card") {
                let member = application.composition.accountMembers.members.first { $0.rowID == route.tool }
                guard let member, let card = try? application.composition.dock.cardContent(for: member.id) else { return false }
                return card.rows.contains { row in
                    guard row.kind == .quota || row.kind == .extraQuota,
                          let remaining = row.remainingFraction else { return false }
                    return abs(remaining - route.remaining) < 0.0001
                }
            }
            if let agent {
                let requests = await agent.count()
                XCTAssertGreaterThan(requests, 0, route.id + " must use the private credential channel")
            }

            requestsBefore = try fixtureRequestCount(in: root)
            credentialRequestsBefore = await agent?.count()
            if route.id != "claude-statusline" {
                XCTAssertGreaterThan(requestsBefore, 0, route.id + " must invoke the fixture reader")
            }
            let confirmation = try XCTUnwrap(controller.requestRevoke(route.scope), route.id + " revoke control")
            let revoked = await controller.confirm(confirmation.id)
            XCTAssertEqual(revoked, .sent, route.id + " revoke was submitted")
            try await wait(route, "quota windows removed on revocation") {
                controller.facts?.scopes.first { $0.scope == route.scope }?.state == .denied
                    && !application.composition.accountMembers.members.contains { $0.rowID == route.tool && !$0.account.windows.isEmpty }
            }
            let store = application.composition.store
            var replies: [(WireRequestID, [WireRefreshScheduled])] = []
            let observer = store.observeRefreshReplies { replies.append(($0, $1)) }
            defer { store.removeRefreshReplyObserver(observer) }
            let refresh = try await application.composition.client.refresh(.init(scopes: [route.scope]), timeout: nil)
            let reply = try XCTUnwrap(replies.first { $0.0 == refresh.requestID }?.1.first)
            XCTAssertEqual(reply.scope, route.scope)
            XCTAssertEqual(reply.disabledReason, .readOnly, route.id + " revoked refresh must be refused")
        } catch {
            await application.composition.stop()
            application.composition.dock.close()
            throw error
        }
        await application.composition.stop()
        application.composition.dock.close()
        XCTAssertEqual(try fixtureRequestCount(in: root), requestsBefore,
                       route.id + " must make no reader requests after revocation")
        let credentialRequestsAfter = await agent?.count()
        XCTAssertEqual(credentialRequestsAfter, credentialRequestsBefore, route.id + " must make no credential requests after revocation")
    }

    private func fixtureRequestCount(in root: URL) throws -> Int {
        let log = root.appendingPathComponent("journey-requests.log")
        do {
            return try String(contentsOf: log, encoding: .utf8).split(separator: "\n").count
        } catch CocoaError.fileReadNoSuchFile {
            return 0
        }
    }

    private func wait(_ route: Route, _ stage: String, until predicate: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(20)
        while !predicate() && ContinuousClock.now < end {
            try await Task.sleep(for: .milliseconds(25))
        }
        if !predicate() {
            XCTFail("\(route.id) timed out waiting for \(stage)")
            throw CancellationError()
        }
    }

    private func quote(_ value: String) -> String { "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'" }

    private func script(_ name: String, in root: URL, _ value: String) throws -> URL {
        let path = root.appendingPathComponent(name)
        try value.write(to: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path.path)
        return path
    }

    private func captureStatusline(launcher: URL, environment: [String: String]) async throws {
        let child = Process(), input = Pipe()
        child.executableURL = launcher
        child.arguments = ["statusline", "--offline", "--record-only"]
        child.environment = environment
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        child.standardInput = input
        try child.run()
        let reset = Int(Date().addingTimeInterval(6 * 3600).timeIntervalSince1970)
        let body = #"{"session_id":"d726-statusline","rate_limits":{"seven_day":{"used_percentage":45,"resets_at":\#(reset)}}}"#
        try input.fileHandleForWriting.write(contentsOf: Data(body.utf8))
        try input.fileHandleForWriting.close()
        let end = ContinuousClock.now + .seconds(8)
        while child.isRunning && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
        if child.isRunning { child.terminate(); throw CancellationError() }
        XCTAssertEqual(child.terminationStatus, 0)
    }
}
