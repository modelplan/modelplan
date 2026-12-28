// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanAppIntegration

/// #2976: what the app asks the engine for before the first engine start of a clean profile.
final class FirstRunConsentGateTests: XCTestCase {
    private final class Calls: @unchecked Sendable {
        private let lock = NSLock()
        private var values: [[String]] = []
        func add(_ value: [String]) { lock.lock(); values.append(value); lock.unlock() }
        var all: [[String]] { lock.lock(); defer { lock.unlock() }; return values }
    }
    private let reset = ["consent", "reset", "confirmed", "--json"]

    private func scope(_ state: String, cleanupPending: Bool = false) -> String {
        "{\"scope\":\"codex.runtime_usage\",\"tool\":\"codex\",\"state\":\"\(state)\",\"cleanupPending\":\(cleanupPending)}"
    }
    private func calls(epoch: String, mode: String = "automatic", scopes: [String], toolAllowed: Bool = false) async throws -> [[String]] {
        let calls = Calls()
        let view = "{\"storeEpoch\":\"\(epoch)\",\"generation\":0,\"mode\":\"\(mode)\",\"scopes\":[\(scopes.joined(separator: ","))],\"tools\":[{\"id\":\"codex\",\"allowed\":\(toolAllowed)}]}"
        try await FirstRunConsentGate(run: { arguments in
            calls.add(arguments)
            return Data((arguments == ["consent", "--json"] ? view : "{\"storeEpoch\":\"new\",\"generation\":1}").utf8)
        }).requireConsent()
        return calls.all
    }

    func testACleanProfileStartsWithAStoreThatAsksForEveryTool() async throws {
        let value = try await calls(epoch: "", scopes: [scope("unset")])
        XCTAssertEqual(value, [["consent", "--json"], reset])
    }

    func testAStoreWithoutAnyDecisionAsksToo() async throws {
        let value = try await calls(epoch: "old", scopes: [scope("unset"), scope("unset")])
        XCTAssertEqual(value.last, reset)
    }

    func testAnUpgradedOrRevokedStoreIsLeftAsItIs() async throws {
        for (name, scopes, mode, allowed) in [("allowed", [scope("allowed"), scope("unset")], "automatic", false),
                                              ("revoked", [scope("denied"), scope("unset")], "automatic", false),
                                              ("erasing", [scope("unset", cleanupPending: true)], "automatic", false),
                                              ("tool of an older store", [scope("unset")], "automatic", true),
                                              ("passive", [scope("unset")], "passive", false),
                                              ("off", [scope("unset")], "off", false)] {
            let value = try await calls(epoch: "old", mode: mode, scopes: scopes, toolAllowed: allowed)
            XCTAssertEqual(value, [["consent", "--json"]], name)
        }
    }

    func testAnUnreadableAnswerOrARefusedStoreFails() async {
        for answers in [["not json"], ["{\"error\":\"consent_unreadable\"}"], ["{\"storeEpoch\":\"\",\"mode\":\"automatic\",\"scopes\":[],\"tools\":[]}", "{\"ok\":false}"]] {
            let calls = Calls()
            let gate = FirstRunConsentGate(run: { arguments in
                calls.add(arguments)
                return Data(answers[min(calls.all.count, answers.count) - 1].utf8)
            })
            do { try await gate.requireConsent(); XCTFail("accepted \(answers)") } catch {}
        }
    }

    /// The process seam: arguments and environment reach the engine, and a failure or a hang is an error.
    func testTheEngineRunsWithTheGivenEnvironmentAndAFailureThrows() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-gate-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let engine = folder.appendingPathComponent("engine")
        try """
        #!/bin/sh
        case "$1" in
          fail) exit 1 ;;
          hang) exec sleep 60 ;;
        esac
        printf '%s|%s' "$MODELPLAN_PROFILE_ROOT" "$*"
        """.write(to: engine, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: engine.path)
        let gate = FirstRunConsentGate.engine(executable: engine, environment: ["PATH": "/usr/bin:/bin", "MODELPLAN_PROFILE_ROOT": "/profile"], timeout: 1)
        let output = try await gate.run(["consent", "--json"])
        XCTAssertEqual(String(decoding: output, as: UTF8.self), "/profile|consent --json")
        for argument in ["fail", "hang"] {
            do { _ = try await gate.run([argument]); XCTFail(argument) } catch {}
        }
        let missing = FirstRunConsentGate.engine(executable: folder.appendingPathComponent("none"), environment: [:])
        do { try await missing.requireConsent(); XCTFail("missing engine") } catch {}
    }
}
