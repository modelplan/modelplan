// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

final class TEManagedSubscriptionsTests: XCTestCase {
    final class KeyWindow: NSWindow {
        override var isKeyWindow: Bool { true }
    }

    @MainActor static func manager(_ state: WireConsentState, error: EngineClientError? = nil,
                                    language: SettingsLanguage = .english, directory: URL? = nil,
                                    ready: @escaping @MainActor () -> Bool = { true },
                                    checkError: EngineClientError? = nil, cleanupPending: Bool = false) async throws
        -> (TEManagedSubscriptions, ScopeConsentEntry, SettingsJourneyClient) {
        _ = NSApplication.shared
        let root = directory ?? FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { if directory == nil { try? FileManager.default.removeItem(at: root) } }
        var context = SettingsPageContext()
        if state != .unset {
            context.subscriptions = [.init(id: "0000000000000011", name: .init("Codex", "Codex"),
                                           source: state == .denied ? .denied : .fresh, tool: "codex", readRoute: .runtimeRpc)]
        }
        let editor = SettingsEditor(store: try SettingsStore(url: root.appendingPathComponent("preferences.json")), context: context)
        try await editor.store.update { $0.language = language }
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let client = SettingsJourneyClient(store: EngineStore(), rows: rows, grantError: error, checkError: checkError)
        let entry = ScopeConsentEntry(client: client, ready: ready, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                      consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs,
                      stopHistory: intent.stopHistoryIDs, forget: intent.forgetIDs)
        })
        let tool = state == .unset ? "kiro" : "codex"
        let runtime = try WireConsentScope(scope: tool + ".runtime_usage", tool: tool, route: .runtimeRpc,
            detected: true, retired: false, state: state, defaultCheck: false, cleanupPending: false)
        let login = try WireConsentScope(scope: "codex.account_usage.saved_login", tool: "codex", route: .savedLoginApi,
            detected: true, retired: false, state: .denied, defaultCheck: true, cleanupPending: cleanupPending)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: state == .unset ? [runtime] : [runtime, login]))
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        entry.controller.observe { [weak panel] in panel?.factsChanged() }
        return (panel, entry, client)
    }

    @MainActor static func window() -> NSWindow {
        let window = KeyWindow(contentRect: .zero, styleMask: .titled, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        return window
    }

    @MainActor static func row(_ panel: TEManagedSubscriptions) throws -> [String: Any] {
        try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
    }

    @MainActor func testStopOutcomesStayOnTheirRowAndAreSpokenOnce() async throws {
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for (error, unknown) in [(refused, false), (.interrupted(.notSent), false), (.interrupted(.outcomeUnknown), true)] {
            let (panel, entry, client) = try await Self.manager(.allowed, error: error)
            defer { client.finishInspection() }
            let window = KeyWindow(contentRect: .zero, styleMask: .titled, backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            var spoken: [String] = []
            panel.announce = { _, message in spoken.append(message) }
            let id = "0000000000000011"
            panel.perform(tool: id, action: "revoke", window: window)
            XCTAssertNotNil(panel.snapshot()["subscriptionPending"])
            panel.perform(tool: id, action: "confirm", window: window)
            for _ in 0..<100 where spoken.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            let expected = unknown ? "Not sure yet whether reading stopped. Checking." : "Reading was not stopped. Try again."
            XCTAssertEqual(spoken, ["Codex. " + expected])
            XCTAssertTrue(entry.controller.isAllowed("codex.runtime_usage"))
            XCTAssertNil(panel.snapshot()["subscriptionPending"])
            let facts = try XCTUnwrap(entry.controller.facts)
            panel.factsChanged()
            let row = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            XCTAssertEqual(row["notice"] as? String, expected)
            panel.perform(tool: id, action: "confirm", window: window)
            let calls = await client.grantCount()
            XCTAssertEqual(calls, 1)
            entry.acceptedFacts(facts)
            let after = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            let failure = "Reading was not stopped. Try again."
            XCTAssertEqual(after["notice"] as? String, failure)
            entry.acceptedFacts(facts)
            XCTAssertEqual(spoken, unknown ? ["Codex. " + expected, "Codex. " + failure] : ["Codex. " + failure])
            panel.perform(tool: id, action: "revoke", window: window)
            let next = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            XCTAssertNil(next["notice"])
        }
    }

    @MainActor func testRemovedAccountAfterRestartCanAskAgainWithoutLiftingDenial() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let (original, before, removing) = try await Self.manager(.allowed, directory: directory)
        let window = Self.window()
        defer { window.close() }
        let removal = try XCTUnwrap(before.controller.requestRemoval(forTool: "codex"))
        XCTAssertTrue(removal.intent.forgetIDs.contains("codex.runtime_usage"))
        await original.confirm(removal.id, rowID: "0000000000000011", window: window)
        let removals = await removing.grantCount()
        XCTAssertEqual(removals, 1)
        before.clearPrivateViews()
        XCTAssertEqual(original.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
        let (_, denied, _) = try await Self.manager(.denied)
        before.acceptedFacts(try XCTUnwrap(denied.controller.facts))
        let removed = try Self.row(original)
        XCTAssertEqual(removed["attached"] as? Bool, false)
        XCTAssertNil(removed["notice"])
        let (panel, entry, client) = try await Self.manager(.denied, directory: directory)
        let row = try Self.row(panel)
        XCTAssertEqual(row["attached"] as? Bool, false)
        XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
        let prompt = try XCTUnwrap(entry.controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))
        XCTAssertEqual(prompt.intent.allowIDs, ["codex.runtime_usage"])
        entry.controller.cancelConfirmation(id: prompt.id)
        XCTAssertFalse(entry.controller.isReading("codex.runtime_usage"))
        let calls = await client.grantCount()
        XCTAssertEqual(calls, 0)
        let accepted = try XCTUnwrap(entry.controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))
        await panel.confirm(accepted.id, rowID: "0000000000000011", window: window)
        XCTAssertNil(panel.editor.snapshot?.preferences.te.removedSubscriptions)
        let (added, _, _) = try await Self.manager(.allowed, directory: directory)
        XCTAssertEqual(try Self.row(added)["attached"] as? Bool, true)
        let grants = await client.grantCount()
        XCTAssertEqual(grants, 1)
        XCTAssertFalse(entry.controller.isReading("codex.account_usage.saved_login"))
    }

    @MainActor func testRemovalSurvivesClosePrivacyClearAndRestart() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        for clear in [false, true] {
            let profile = directory.appendingPathComponent(UUID().uuidString)
            let window = Self.window()
            let entry: ScopeConsentEntry
            let client: SettingsJourneyClient
            do {
                let (panel, consent, engine) = try await Self.manager(.allowed, error: .interrupted(.outcomeUnknown), directory: profile)
                entry = consent
                client = engine
                panel.announce = { _, _ in }
                let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
                await panel.confirm(removal.id, rowID: "0000000000000011", window: window)
                XCTAssertEqual(panel.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
                XCTAssertEqual(try Self.row(panel)["attached"] as? Bool, true)
                XCTAssertEqual(try Self.row(panel)["notice"] as? String,
                               "Not sure yet whether the subscription was removed. Checking.")
                if clear { entry.clearPrivateViews() }
                panel.cancel()
                window.close()
            }
            defer { client.finishInspection() }
            let (_, denied, _) = try await Self.manager(.denied)
            entry.acceptedFacts(try XCTUnwrap(denied.controller.facts))
            let (reopened, _, _) = try await Self.manager(.denied, directory: profile)
            let calls = await client.grantCount()
            XCTAssertEqual(calls, 1)
            let row = try Self.row(reopened)
            XCTAssertEqual(row["attached"] as? Bool, false)
            XCTAssertEqual(row["routes"] as? [String], ["local"])
            XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
        }
    }

    @MainActor func testLostReplyResolvesFromFactsForEveryAction() async throws {
        let window = Self.window()
        defer { window.close() }
        for action in ["revoke", "allow", "remove"] {
            for applied in [false, true] {
                let initial: WireConsentState = action == "allow" ? .unset : .allowed
                let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: root) }
                let (panel, entry, client) = try await Self.manager(initial, error: .interrupted(.outcomeUnknown), directory: root)
                defer { client.finishInspection() }
                let controller = entry.controller
                let before = try XCTUnwrap(controller.facts)
                let id = try XCTUnwrap(Self.row(panel)["id"] as? String)
                var spoken: [String] = []
                panel.announce = { _, message in spoken.append(message) }
                let prompt: ScopeConsentConfirmation?
                switch action {
                case "allow": prompt = controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["runtime"])
                case "remove": prompt = controller.requestRemoval(forTool: "codex")
                default: prompt = controller.requestToolRevoke("codex")
                }
                await panel.confirm(try XCTUnwrap(prompt).id, rowID: id, window: window)
                let checking = try XCTUnwrap(Self.row(panel)["notice"] as? String)
                XCTAssertTrue(checking.hasSuffix("Checking."))
                entry.clearPrivateViews()
                XCTAssertEqual(try Self.row(panel)["notice"] as? String, checking)
                let changed: WireConsentState = action == "allow" ? .allowed : .denied
                let paths = try before.scopes.map { scope in
                    try WireConsentScope(scope: scope.scope, tool: scope.tool, route: scope.route,
                        detected: true, retired: false, state: scope.route == .runtimeRpc ? changed : .denied,
                        defaultCheck: scope.defaultCheck, cleanupPending: false)
                }
                let facts = applied ? try WireConsentFacts(consentTextVersion: 17, scopes: paths) : before
                entry.acceptedFacts(facts)
                entry.acceptedFacts(facts)
                let failure = action == "allow" ? "Reading was not allowed. Try again."
                    : action == "remove" ? "Subscription was not removed. Try again." : "Reading was not stopped. Try again."
                XCTAssertEqual(try Self.row(panel)["notice"] as? String, applied ? nil : failure)
                if action == "remove" {
                    let (restarted, _, _) = try await Self.manager(changed == .denied && applied ? .denied : .allowed, directory: root)
                    XCTAssertEqual(try Self.row(restarted)["attached"] as? Bool, !applied)
                }
                let name = action == "allow" ? "Kiro. " : "Codex. "
                XCTAssertEqual(spoken, applied ? [name + checking] : [name + checking, name + failure])
                let grants = await client.grantCount()
                XCTAssertEqual(grants, 1)
            }
        }
    }

    @MainActor func testCheckFailureAndUnavailableEngineRecoverWithoutRepeatingStop() async throws {
        let window = Self.window()
        defer { window.close() }
        for available in [true, false] {
            var ready = true
            let (panel, entry, client) = try await Self.manager(.allowed, error: .interrupted(.outcomeUnknown),
                ready: { ready }, checkError: .interrupted(.connectionLost))
            let facts = try XCTUnwrap(entry.controller.facts)
            let prompt = try XCTUnwrap(entry.controller.requestToolRevoke("codex"))
            var first = true
            entry.controller.observe {
                if first, case .outcomeUnknown = entry.controller.notice {
                    ready = available
                    first = false
                }
            }
            await panel.confirm(prompt.id, rowID: "0000000000000011", window: window)
            for _ in 0..<100 {
                if try Self.row(panel)["notice"] as? String == "Could not check whether reading stopped." { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(try Self.row(panel)["notice"] as? String, "Could not check whether reading stopped.")
            let checks = await client.checks
            XCTAssertEqual(checks, available ? 1 : 0)
            ready = false
            entry.controller.refreshAvailability()
            ready = true
            entry.controller.refreshAvailability()
            for _ in 0..<100 {
                if await client.checks > checks { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            let retried = await client.checks
            XCTAssertEqual(retried, checks + 1)
            entry.acceptedFacts(facts)
            XCTAssertEqual(try Self.row(panel)["notice"] as? String, "Reading was not stopped. Try again.")
            let grants = await client.grantCount()
            XCTAssertEqual(grants, 1)
        }
    }

    @MainActor func testStoppedSubscriptionStaysAttachedWithBothActions() async throws {
        let (panel, entry, stopping) = try await Self.manager(.allowed)
        let window = Self.window()
        defer { window.close() }
        let prompt = try XCTUnwrap(entry.controller.requestToolRevoke("codex"))
        await panel.confirm(prompt.id, rowID: "0000000000000011", window: window)
        let stops = await stopping.grantRequests
        XCTAssertEqual(stops.map(\.deny), [["codex.runtime_usage"]])
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (restarted, stopped, client) = try await Self.manager(.denied, directory: root)
        let scopes = try XCTUnwrap(stopped.controller.facts).scopes
        let history = try WireConsentScope(scope: "codex.local_history", tool: "codex", route: .localLog,
            detected: true, retired: false, state: .denied, defaultCheck: false, cleanupPending: false)
        stopped.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: scopes + [history]))
        entry.acceptedFacts(try XCTUnwrap(stopped.controller.facts))
        for manager in [panel, restarted] {
            let row = try Self.row(manager)
            XCTAssertEqual(row["status"] as? String, "stopped")
            XCTAssertEqual(row["attached"] as? Bool, true)
            let actions = try XCTUnwrap(row["actions"] as? [String])
            XCTAssertTrue(actions.contains("allow") && actions.contains("remove"))
        }
        let removal = try XCTUnwrap(stopped.controller.requestRemoval(forTool: "codex"))
        await restarted.confirm(removal.id, rowID: "0000000000000011", window: window)
        let requests = await client.grantRequests
        XCTAssertEqual(requests.count, 1)
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.forget, ["codex.account_usage.saved_login", "codex.runtime_usage"])
        XCTAssertEqual(request.stopHistory, [history.scope])
        XCTAssertTrue(request.allow.isEmpty && request.deny.isEmpty)
        XCTAssertEqual(restarted.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
        let (removed, _, _) = try await Self.manager(.denied, directory: root)
        XCTAssertEqual(removed.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
        XCTAssertEqual(try Self.row(removed)["attached"] as? Bool, false)
    }

    @MainActor func testRemovalWaitsForQuotaCleanupAcrossRestartWithoutRepeatingForget() async throws {
        let window = Self.window()
        defer { window.close() }
        let (_, clean, _) = try await Self.manager(.denied)
        let done = try XCTUnwrap(clean.controller.facts)
        for initial in [WireConsentState.allowed, .denied] {
            for lost in [false, true] {
                let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: root) }
                let (panel, entry, client) = try await Self.manager(initial,
                    error: lost ? .interrupted(.outcomeUnknown) : nil, directory: root)
                defer { client.finishInspection() }
                var spoken: [String] = []
                panel.announce = { _, message in spoken.append(message) }
                let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
                #if DEBUG
                // A duplicate readback during the settings save predates the request.
                let old = try XCTUnwrap(entry.controller.facts)
                panel.editor.storeReceiptBarrierForChecks = { entry.acceptedFacts(old) }
                #endif
                await panel.confirm(removal.id, rowID: "0000000000000011", window: window)
                XCTAssertEqual(try Self.row(panel)["attached"] as? Bool, true, "pre-dispatch denials cannot confirm Forget")

                // Only the saved-login path still owes erasure. The runtime denial is already clean.
                let (restarted, next, afterRestart) = try await Self.manager(.denied, directory: root, cleanupPending: true)
                let pending = try XCTUnwrap(next.controller.facts)
                entry.acceptedFacts(pending)
                entry.acceptedFacts(pending)
                let message = SettingsScopeConsentView.cleanupPendingLine.english
                XCTAssertEqual(spoken.last, "Codex. " + message)
                XCTAssertEqual(spoken.count, lost ? 2 : 1)
                for (manager, consent) in [(panel, entry), (restarted, next)] {
                    let row = try Self.row(manager)
                    XCTAssertEqual(row["attached"] as? Bool, true)
                    XCTAssertEqual(row["status"] as? String, "stopped")
                    XCTAssertEqual(row["notice"] as? String, message)
                    XCTAssertEqual(row["permissionNotice"] as? Bool, true)
                    let actions = try XCTUnwrap(row["actions"] as? [String])
                    XCTAssertTrue(actions.contains("remove"))
                    XCTAssertFalse(actions.contains("allow"))
                    consent.acceptedFacts(done)
                    let removed = try Self.row(manager)
                    XCTAssertEqual(removed["attached"] as? Bool, false)
                    XCTAssertNil(removed["notice"])
                    XCTAssertTrue(try XCTUnwrap(removed["actions"] as? [String]).contains("allow"))
                }
                let calls = await client.grantCount(), later = await afterRestart.grantCount()
                XCTAssertEqual(calls, 1)
                XCTAssertEqual(later, 0)
            }
        }
    }

    @MainActor func testLostRemovalWithAnUndecidedPathStaysRemovableAfterRestart() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (panel, entry, client) = try await Self.manager(.denied, error: .interrupted(.outcomeUnknown), directory: root)
        defer { client.finishInspection() }
        let window = Self.window()
        defer { window.close() }
        let scopes = try XCTUnwrap(entry.controller.facts).scopes
        let history = try WireConsentScope(scope: "codex.local_history", tool: "codex", route: .localLog,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let unchanged = try WireConsentFacts(consentTextVersion: 17, scopes: scopes + [history])
        entry.acceptedFacts(unchanged)
        let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
        await panel.confirm(removal.id, rowID: "0000000000000011", window: window)
        entry.acceptedFacts(unchanged)
        XCTAssertEqual(try Self.row(panel)["notice"] as? String, "Subscription was not removed. Try again.")
        let (restarted, next, _) = try await Self.manager(.denied, directory: root)
        next.acceptedFacts(unchanged)
        for manager in [panel, restarted] {
            let row = try Self.row(manager)
            XCTAssertEqual(row["attached"] as? Bool, true)
            XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("remove"))
        }
    }

    @MainActor func testStoppedRemovalCanRetryOnlyAfterKnownFailure() async throws {
        let window = Self.window()
        defer { window.close() }
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        // Lose readiness after opening the confirmation to exercise .notSent before dispatch.
        let cases: [(EngineClientError?, Bool)] = [(refused, false), (nil, false), (.interrupted(.outcomeUnknown), true)]
        for (error, unknown) in cases {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            var ready = true
            let (panel, entry, client) = try await Self.manager(.denied, error: error, directory: root, ready: { ready })
            defer { client.finishInspection() }
            let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
            ready = error != nil
            await panel.confirm(removal.id, rowID: "0000000000000011", window: window)
            ready = true
            let calls = await client.grantCount()
            XCTAssertEqual(calls, error == nil ? 0 : 1)
            entry.acceptedFacts(try XCTUnwrap(entry.controller.facts))
            if !unknown {
                XCTAssertEqual(try Self.row(panel)["notice"] as? String, "Subscription was not removed. Try again.")
            }
            let (restarted, next, retrying) = try await Self.manager(.denied, directory: root)
            for manager in [panel, restarted] {
                let row = try Self.row(manager)
                XCTAssertEqual(manager.editor.snapshot?.preferences.te.removedSubscriptions, unknown ? ["codex"] : nil)
                XCTAssertEqual(row["attached"] as? Bool, !unknown)
                XCTAssertEqual(try XCTUnwrap(row["actions"] as? [String]).contains("remove"), !unknown)
            }
            if unknown { continue }
            let retry = try XCTUnwrap(next.controller.requestRemoval(forTool: "codex"))
            await restarted.confirm(retry.id, rowID: "0000000000000011", window: window)
            let requests = await retrying.grantRequests
            XCTAssertEqual(requests.count, 1)
            XCTAssertEqual(try XCTUnwrap(requests.first).forget, removal.intent.forgetIDs)
        }
    }

    @MainActor func testStopAfterKeyReconnectionKeepsSubscriptionAcrossRestart() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (panel, entry, client) = try await Self.manager(.unset, directory: root)
        let window = Self.window()
        defer { window.close() }
        let api = "zai.account_usage.api_key"
        func facts(_ state: WireConsentState) throws -> WireConsentFacts {
            let scope = try WireConsentScope(scope: api, tool: "zai", route: .apiKeyApi,
                detected: true, retired: false, state: state, defaultCheck: false, cleanupPending: false)
            return try WireConsentFacts(consentTextVersion: 17, scopes: [scope])
        }
        let allowed = try facts(.allowed), denied = try facts(.denied)
        let keys = AppServerReaderKeyBackend(client: client, store: EngineStore()) { [weak entry] scope in
            XCTAssertEqual(scope, api)
            entry?.acceptedFacts(allowed)
            return true
        }
        entry.readerKeys = keys
        entry.acceptedFacts(allowed)
        let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "zai"))
        await panel.confirm(removal.id, rowID: "zai", window: window)
        entry.acceptedFacts(denied)
        XCTAssertEqual(try Self.row(panel)["attached"] as? Bool, false)

        // Adding a key grants its scope without going through the panel's confirmation.
        _ = await keys.allowReading(.zai)
        XCTAssertEqual(try Self.row(panel)["attached"] as? Bool, true)
        let stop = try XCTUnwrap(entry.controller.requestToolRevoke("zai"))
        await panel.confirm(stop.id, rowID: "zai", window: window)
        let requests = await client.grantRequests
        XCTAssertEqual(requests.last?.deny, [api])
        entry.acceptedFacts(denied)
        let (restarted, next, _) = try await Self.manager(.unset, directory: root)
        next.readerKeys = keys
        next.acceptedFacts(denied)
        for manager in [panel, restarted] {
            let row = try Self.row(manager)
            XCTAssertEqual(row["status"] as? String, "stopped")
            XCTAssertEqual(row["attached"] as? Bool, true)
            let actions = try XCTUnwrap(row["actions"] as? [String])
            XCTAssertTrue(actions.contains("key") && actions.contains("remove"))
        }
    }

    #if DEBUG
    @MainActor func testBusyEditorPreventsRemovalUntilRetry() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (panel, entry, client) = try await Self.manager(.allowed, directory: root)
        let window = Self.window()
        defer { window.close() }
        panel.announce = { _, _ in }
        let removal = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
        panel.editor.storeReceiptBarrierForChecks = {
            await panel.confirm(removal.id, rowID: "0000000000000011", window: window)
        }
        try await panel.editor.commit(TESurfaceEdit.contrast(true))
        let calls = await client.grantCount()
        XCTAssertEqual(calls, 0)
        XCTAssertEqual(try Self.row(panel)["notice"] as? String, "Subscription was not removed. Try again.")
        let (restarted, _, _) = try await Self.manager(.allowed, directory: root)
        XCTAssertNil(restarted.editor.snapshot?.preferences.te.removedSubscriptions)
        XCTAssertEqual(try Self.row(restarted)["attached"] as? Bool, true)
        let retry = try XCTUnwrap(entry.controller.requestRemoval(forTool: "codex"))
        await panel.confirm(retry.id, rowID: "0000000000000011", window: window)
        let retried = await client.grantCount()
        XCTAssertEqual(retried, 1)
    }
    #endif

    @MainActor func testDecliningAnUnreadStoreKeyReportsTheChoice() async throws {
        let window = Self.window()
        defer { window.close() }
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for (error, expected) in [(refused, "Your choice was not saved. Try again."),
                                  (.interrupted(.outcomeUnknown), "Not sure yet whether your choice was saved. Checking.")] {
            let (panel, entry, client) = try await Self.manager(.unset, error: error)
            defer { client.finishInspection() }
            let key = "opencodego.account_usage.opencode_store"
            let route = try WireReaderRouteFact(route: "stored-key", scope: key, consent: "unset",
                presence: "present", admitted: false, reason: "consent_required")
            let scope = try WireConsentScope(scope: key, tool: "opencodego", route: .savedLoginApi,
                detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
            let history = try WireConsentScope(scope: "opencodego.local_history", tool: "opencodego", route: .localLog,
                detected: true, retired: false, state: .allowed, defaultCheck: false, cleanupPending: false)
            entry.acceptedFacts(try WireConsentFacts(readerRoutes: [route], consentTextVersion: 17, scopes: [history, scope]))
            var spoken: [String] = []
            panel.announce = { _, message in spoken.append(message) }
            panel.perform(tool: "opencodego", action: "store-decline", window: window)
            panel.perform(tool: "opencodego", action: "confirm-store-decline", window: window)
            for _ in 0..<100 where spoken.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(try Self.row(panel)["notice"] as? String, expected)
            XCTAssertEqual(spoken, ["OpenCode Go. " + expected])
            XCTAssertTrue(entry.controller.isReading(history.scope))
            let grants = await client.grantCount()
            XCTAssertEqual(grants, 1)
        }
    }

    @MainActor func testD831RemoveAlertHasNoDefaultKey() {
        let alert = TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: true)
        XCTAssertEqual(alert.buttons.map(\.title), ["Remove", "Hide Instead", "Cancel"])
        XCTAssertEqual(alert.buttons[0].keyEquivalent, "", "Return never confirms the removal")
        XCTAssertEqual(alert.buttons[1].keyEquivalent, "")
        XCTAssertFalse(TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: true, canHide: false).buttons[1].isEnabled)
        XCTAssertEqual(alert.buttons.last?.keyEquivalent, "\u{1b}")
        XCTAssertNil(alert.window.defaultButtonCell)
    }

    /// #3001: a paused tool whose last read ended signed out is shown as signed out, not as a failed reading.
    @MainActor func testAPausedToolThatWasSignedOutReadsAsSignedOut() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-paused-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        func paused(_ tool: String, _ name: String, lastCause: String) -> SettingsSubscription {
            SettingsSubscription(id: tool, name: .init(name, name), source: .unavailable, isUnstable: true,
                                 causeCode: "never_read", tool: tool, lastCauseCode: lastCause)
        }
        var context = SettingsPageContext()
        context.subscriptions = [paused("kiro", "Kiro", lastCause: "not_signed_in"), paused("cursor", "Cursor", lastCause: "network")]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { _ in }
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        for (id, status) in [("kiro", "signed-out"), ("cursor", "failed")] {
            let row = try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)
            XCTAssertEqual(row["status"] as? String, status, id)
            XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("retry"), id)
        }
    }

    /// #3344: a held "Retry" keeps its tool listed with no permissions, readings or subscription, says what it waits for
    /// and offers nothing.
    @MainActor func testAHeldPressAloneKeepsTheToolListed() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-held-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: SettingsPageContext())
        try await editor.store.update { $0.language = .english }
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.setRetryNotice(RetryNotice.waiting(.reader), tool: "codex")
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        XCTAssertEqual(tools.compactMap { $0["id"] as? String }, ["codex"])
        XCTAssertEqual(tools.first?["held"] as? Bool, true)
        XCTAssertEqual(tools.first?["attached"] as? Bool, true)
        XCTAssertEqual(tools.first?["notice"] as? String, "Not running; will send")
        XCTAssertEqual(tools.first?["actions"] as? [String], [])
        entry.controller.setRetryNotice(nil, tool: "codex")
        XCTAssertEqual((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.count, 0)
    }

    @MainActor func testReadingNoticeFollowsVisibilityAndConsentInBothLanguages() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-retry-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture.appendingPathComponent("WireRowsSnapshot.json")))
        let data = try Data(contentsOf: fixture.appendingPathComponent("WireConsentFacts.json"))
        var facts = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var scopes = try XCTUnwrap(facts["scopes"] as? [[String: Any]])
        scopes[0]["detected"] = true
        scopes[0].removeValue(forKey: "disabledReason")
        facts["scopes"] = scopes
        let on = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: facts))
        scopes[0]["state"] = "denied"
        facts["scopes"] = scopes
        let off = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: facts))
        let scope = try XCTUnwrap(off.scopes.first)
        let tool = scope.tool
        let scheduled = try WireRefreshScheduled(scope: scope.scope, at: .init("2026-12-25T14:05:07Z"))
        let answer = try XCTUnwrap(RetryNotice.reply([scheduled], tool: tool))
        var context = SettingsPageContext()
        context.subscriptions = [.init(id: tool, name: .init("Test", "Test"), source: .stale,
                                       causeCode: "timeout", tool: tool, observedAt: Date().addingTimeInterval(-3600))]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { [weak controller = entry.controller] in controller?.setRetryNotice(answer, tool: $0) }
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        func row() throws -> [String: Any] {
            let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(tools.first { $0["id"] as? String == tool })
        }
        for language in [SettingsLanguage.english, .chinese] {
            try await editor.store.update { $0.language = language; $0.subscriptions.hiddenIDs = [] }
            await editor.reload()
            entry.controller.receiveAcceptedFacts(on)
            entry.controller.onRetryTool?(tool)
            XCTAssertEqual(try row()["notice"] as? String, answer.short.value(language))
            XCTAssertFalse(try XCTUnwrap(row()["last"] as? String).isEmpty)
            try await editor.store.update { $0.subscriptions.hiddenIDs = [tool] }
            await editor.reload()
            XCTAssertNil(try row()["notice"])
            try await editor.store.update { $0.subscriptions.hiddenIDs = [] }
            await editor.reload()
            entry.controller.onRetryTool?(tool)
            XCTAssertEqual(try row()["notice"] as? String, answer.short.value(language))
            entry.controller.receiveAcceptedFacts(off)
            XCTAssertFalse(entry.controller.isToolReading(tool))
            XCTAssertNil(try row()["notice"])
            entry.controller.clearAcceptedPrivateState()
        }
    }

    @MainActor func testRemoveAlertNamesTheRealAddKeyAndSaysHidingPausesReading() {
        for (language, chinese, page, pauses) in [(SettingsLanguage.english, false, "Subscriptions", "pauses reading"),
                                                  (.chinese, true, "订阅", "暂停读取")] {
            for history in [true, false] {
                let body = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: history).informativeText
                XCTAssertTrue(body.contains(page + " › " + TEAuxiliaryPanel.addKeyTitle(chinese: chinese)), body)
                XCTAssertTrue(body.contains(pauses), body)
            }
        }
    }

    /// #3621: the sheet says local usage history is kept only where the tool has some.
    @MainActor func testRemoveAlertSaysUsageHistoryIsKeptOnlyWhereThereIsSome() {
        for (language, deletes, keeps) in [(SettingsLanguage.english, "quota records on this Mac", "local usage history"),
                                           (.chinese, "额度记录", "保留本地用量历史")] {
            let with = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: true).informativeText
            let without = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: false).informativeText
            XCTAssertTrue(with.contains(deletes) && with.contains(keeps), with)
            XCTAssertTrue(without.contains(deletes), without)
            XCTAssertFalse(without.contains(keeps), without)
        }
        XCTAssertTrue(TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: false).informativeText
            .hasPrefix("This stops all reading and deletes its quota records on this Mac. You can reconnect it from"))
        XCTAssertTrue(TEManagedSubscriptions.removalAlert(name: "Codex", language: .chinese, hasLocalHistory: false).informativeText
            .hasPrefix("停止所有读取，删除它在这台 Mac 上的额度记录。以后可以在"))
    }

    /// #3621: history is there when a history path is read now, or was stopped with its saved usage kept.
    @MainActor func testLocalHistoryIsReadNowOrKeptFromAStop() throws {
        func scope(_ id: String, _ state: WireConsentState, kept: Bool? = nil) throws -> WireConsentScope {
            try WireConsentScope(scope: id, tool: "codex", route: .localLog, detected: true, retired: false, state: state,
                                 defaultCheck: false, cleanupPending: false, historyKept: kept)
        }
        let allowed = try scope("codex.local_history", .allowed)
        let neverAllowed = try scope("codex.local_history", .unset)
        let erased = try scope("codex.local_history", .denied)
        let kept = try scope("codex.local_history", .denied, kept: true)
        let quota = try scope("codex.runtime_usage", .allowed)
        let has = { (scopes: [WireConsentScope]) in
            TEManagedSubscriptions.hasLocalHistory(scopes) { id in scopes.contains { $0.scope == id && $0.state == .allowed } }
        }
        XCTAssertTrue(has([quota, allowed]))
        XCTAssertTrue(has([quota, kept]))
        XCTAssertFalse(has([quota, neverAllowed]))
        XCTAssertFalse(has([quota, erased]))
        XCTAssertFalse(has([quota]), "a key account has no local history path")
    }
}
