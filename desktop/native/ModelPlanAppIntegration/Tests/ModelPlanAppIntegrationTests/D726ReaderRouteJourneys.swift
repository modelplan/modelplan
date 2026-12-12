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

    func testD726_ConsentToRealReaderCardByRoute() async throws {
        guard let executable = ProcessInfo.processInfo.environment["MODELPLAN_READER_JOURNEY_CLI"], !executable.isEmpty else {
            throw XCTSkip("Use desktop/native/tools/ci/run-reader-journeys.sh to build the fixture-enabled app server")
        }
        let routes = [
            Route(id: "claude-file", tool: "claude", scope: "claude.account_usage.saved_login", remaining: 0.60),
            Route(id: "claude-keychain", tool: "claude", scope: "claude.account_usage.saved_login", remaining: 0.60),
            Route(id: "claude-statusline", tool: "claude", scope: "claude.local_history", remaining: 0.55),
            Route(id: "antigravity-hub", tool: "antigravity", scope: "antigravity.runtime_usage", remaining: 0.65),
            Route(id: "antigravity-language-server", tool: "antigravity", scope: "antigravity.runtime_usage", remaining: 0.65),
            Route(id: "antigravity-agy", tool: "antigravity", scope: "antigravity.runtime_usage", remaining: 0.65),
            Route(id: "kiro-acp", tool: "kiro", scope: "kiro.runtime_usage", remaining: 0.70),
            Route(id: "copilot-sdk", tool: "copilot", scope: "copilot.runtime_usage", remaining: 0.75)
        ]
        for route in routes {
            try await replay(route, executable: executable)
        }
    }

    private func replay(_ route: Route, executable: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("d726-" + route.id + "-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": root.path + ":/usr/bin:/bin", "LANG": "C"]
        let launcher = try script("app-cli", in: root, """
            #!/bin/sh
            export MODELPLAN_TEST_READER_JOURNEY=\(route.id)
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
        do {
            let controller = application.scopeConsentEntry.controller
            try await wait(route, "consent controls") { controller.canMutate && controller.facts?.scopes.contains { $0.scope == route.scope } == true }
            _ = try application.scopeConsentEntry.makeFirstRunView(language: .english)
            controller.chooseFirstRunTool(route.tool, chosen: true)
            let accepted = await controller.commitFirstRunChoices()
            XCTAssertTrue(accepted, route.id + " first-run choice")
            if route.id == "claude-statusline" {
                try await wait(route, "local capture grant") {
                    controller.canMutate && controller.facts?.scopes.first { $0.scope == route.scope }?.state == .allowed
                }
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
            try await wait(route, "rendered quota card") {
                let member = application.composition.accountMembers.members.first { $0.rowID == route.tool }
                guard let member, let card = try? application.composition.dock.cardContent(for: member.id) else { return false }
                return card.rows.compactMap(\.remainingFraction).contains { abs($0 - route.remaining) < 0.0001 }
            }
            if let agent {
                let requests = await agent.count()
                XCTAssertGreaterThan(requests, 0, route.id + " must use the private credential channel")
            }

            let confirmation = try XCTUnwrap(controller.requestRevoke(route.scope), route.id + " revoke control")
            let revoked = await controller.confirm(confirmation.id)
            XCTAssertEqual(revoked, .sent, route.id + " revoke was submitted")
            try await wait(route, "card removed on revocation") {
                !application.composition.accountMembers.members.contains { $0.rowID == route.tool && !$0.account.windows.isEmpty }
            }
        } catch {
            await application.composition.stop()
            application.composition.dock.close()
            throw error
        }
        await application.composition.stop()
        application.composition.dock.close()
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
