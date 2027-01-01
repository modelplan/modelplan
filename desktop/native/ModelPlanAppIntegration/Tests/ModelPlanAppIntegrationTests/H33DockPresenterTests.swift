// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import XCTest
import ModelPlanCore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor final class H33DockPresenterTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func snapshot(accounts: [[String: Any]] = [], connections: [[String: Any]] = [], sources: [[String: Any]] = []) throws -> JoinedSnapshot {
        let iso = ISO8601DateFormatter()
        let object: [String: Any] = ["schemaVersion": 1, "kind": "modelplan.personal-snapshot",
            "generatedAt": iso.string(from: now.addingTimeInterval(-10)), "validUntil": iso.string(from: now.addingTimeInterval(300)),
            "accounts": accounts, "connections": connections, "sources": sources]
        let personal = try FeedDecoder.personal(JSONSerialization.data(withJSONObject: object))
        var ledger = ExpiryLedger()
        return .make(personal: personal, presentation: PersonalProjection.evaluate(personal, now: now, ledger: &ledger), publication: nil)
    }
    private func consent(_ ids: [String], mode: String = "automatic", generation: UInt64 = 1) throws -> ConsentPreview {
        let tools = ids.map { ["id": $0, "displayName": $0, "backend": "native", "readerId": "native:" + $0,
            "accessClass": "standard", "detected": true, "allowed": true, "keychain": "unset", "hosts": []] as [String: Any] }
        var capture = try GeneratedAppCLIFixtures.object("consented-consent.json")
        capture["mode"] = mode; capture["generation"] = generation; capture["tools"] = tools // Explicit presenter-scope mutations of the generated capture.
        return try FeedDecoder.consentPreview(JSONSerialization.data(withJSONObject: capture))
    }
    private func model(_ snapshot: JoinedSnapshot, consent: ConsentPreview? = nil,
                       answers: [WireSurfaceRow] = []) -> CommunityDockSnapshot {
        var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
        return .init(snapshot: snapshot, diagnostics: diagnostics, now: now, canonicalConsent: consent, surfaceRows: answers)
    }

    /// A legacy locator can receive only the engine's explanation for its own tool.
    private func answer(_ tool: String, _ code: String, id: String) throws -> WireSurfaceRow {
        let card = try teHoverCard("native:" + tool + ":" + code)
        XCTAssertTrue(card.windows.isEmpty)
        XCTAssertFalse(card.reason.en.isEmpty)
        XCTAssertFalse(card.guidance.en.isEmpty)
        return try teCardRow(card, id: id, tool: tool)
    }

    private func assertFailure(_ host: StaticDockPreviewHost, _ answer: WireSurfaceRow, excluding raw: [String]) throws {
        let card = try XCTUnwrap(answer.card)
        func labels(_ view: NSView) -> [String] {
            (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(labels)
        }
        let lines = labels(host.card)
        XCTAssertFalse(card.cause.zh.isEmpty)
        XCTAssertEqual(lines.filter { $0.contains(card.cause.zh) }.count, 1, lines.description)
        XCTAssertEqual(lines.filter { $0.contains(card.guidance.zh) }.count, 1, lines.description)
        for text in raw { XCTAssertFalse(lines.contains { $0.contains(text) }, lines.description) }
    }
    func testAlwaysYesCodexConnectionRequiresCanonicalConsentAndWaitsForFirstRead() throws {
        let value = try snapshot(connections: [["id": "codex", "authorization": ["status": "yes"], "quota": ["status": "no", "reason": "missing"]]])
        XCTAssertTrue(model(value).inputs.isEmpty)
        XCTAssertTrue(model(value, consent: try consent(["codex"], mode: "off")).inputs.isEmpty)
        let admitted = model(value, consent: try consent(["codex"]))
        let row = try XCTUnwrap(admitted.presentationRows.values.first)
        XCTAssertTrue(row.reason.isEmpty)
        XCTAssertEqual(row.input.name, "Codex")
        XCTAssertFalse(row.reason.contains("not detected"))
        XCTAssertTrue(admitted.subscriptions.isEmpty)
    }
    func test545ClaudeStatusLineConnectionStillShowsNativeKeychainGuidance() throws {
        let value = try snapshot(connections: [["id": "claude-code", "authorization": ["status": "not-applicable", "via": "status-line"]]],
            sources: [["source": "native:claude", "status": "consent_required"]])
        let row = try XCTUnwrap(model(value).presentationRows.values.first)
        XCTAssertTrue(row.nextStep.isEmpty)
        XCTAssertEqual(row.input.name, "Claude Code")
        XCTAssertNil(row.input.alias)
        XCTAssertTrue(row.input.windows.isEmpty)
    }
    func testAnyAccountSuppressesDuplicateButRetainsNativeSourceReasonAndMembership() throws {
        for bound in [false, true] {
            var account: [String: Any] = ["source": "claude-code", "stale": true, "windows": []]
            if bound { account["subscription"] = ["subscriptionRef": "actual-ref", "status": "verified"] }
            let value = try snapshot(accounts: [account], connections: [["id": "native:claude", "authorization": ["status": "yes"]]],
                sources: [["source": "native:claude", "status": "consent_required"]])
            let result = model(value, consent: try consent(["claude"]))
            XCTAssertEqual(result.inputs.count, 1)
            XCTAssertEqual(result.subscriptions.count, bound ? 1 : 0)
            XCTAssertEqual(result.inputs[0].name, "Claude Code")
            let row = try XCTUnwrap(result.presentationRows[result.inputs[0].id])
            XCTAssertTrue(row.nextStep.isEmpty)
        }
    }
    func testEveryEmptyReasonHasSettingsNextStep() throws {
        XCTAssertTrue(model(try snapshot()).emptyDiagnostic != nil)
        let text = CommunityReaderStatusPresentation.emptyText(model(try snapshot()), english: true)
        XCTAssertTrue(text.contains("Settings"))
    }
    func testActualHostWithdrawsPhantomConnectionWhenCanonicalConsentInvalidates() async throws {
        _ = NSApplication.shared
        let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("h33-host-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
        let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
        await app.reload()
        var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
        let value = try snapshot(connections: [["id": "codex", "authorization": ["status": "yes"], "quota": ["status": "no", "reason": "missing"]]])
        host.render(snapshot: value, diagnostics: diagnostics)
        host.updateDockConsent(try consent(["codex"]))
        XCTAssertFalse(host.menu().items.contains { $0.title.contains("Waiting for first reading") })
        func rowCount() -> Int {
            (host.dockView.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
                .filter { $0.accessibilityIdentifier()?.hasPrefix("dock.subscription.") == true }.count
        }
        XCTAssertEqual(rowCount(), 1)
        host.updateDockConsent(nil)
        XCTAssertEqual(rowCount(), 0, "reader diagnostic menu copy is not a quota/presentation row")
        XCTAssertNil(host.nativePanel)
    }
    func testRealFactoryRoutesCanonicalReadbackAndInvalidationToSameDock() async throws {
        final class Port: CommunityConsentCommandPort {
            let value: ConsentPreview
            var fail = false
            init(_ value: ConsentPreview) { self.value = value }
            var availability: SettingsConnectionAvailability { .init(canInspect: true, canGrant: true, canForget: false) }
            func readCanonicalConsent() async throws -> ConsentPreview { if fail { throw SettingsConnectionFailure.requestFailed }; return value }
            func applyConsentJSON(_ payload: Data) async throws { XCTFail("No grant in readback test") }
        }
        actor Desktop: CLITransport {
            func execute(_ command: CLICommand) async throws -> CommandResult { XCTFail("No helper in factory test"); throw TransportError.launchFailed }
        }
        _ = NSApplication.shared
        let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
        defer { host.close() }
        let port = Port(try consent(["codex"])), desktop = Desktop()
        let backend = CommunityConnectionBackend(port: port, desktop: .init(readOnly: desktop, normal: desktop))
        let delegate = CommunityApplicationFactory.makeDelegate(surfaces: CommunityInstrumentSurfaceProvider(), companion: host,
            consentBackend: backend) { _ in throw SettingsConnectionFailure.unavailable }
        defer { withExtendedLifetime(delegate) {} }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("h33-factory-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
        let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
        await app.reload()
        var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
        host.render(snapshot: try snapshot(connections: [["id": "codex", "authorization": ["status": "yes"], "quota": ["status": "no", "reason": "missing"]]]), diagnostics: diagnostics)
        _ = try await backend.detect()
        XCTAssertFalse(host.menu().items.contains { $0.title.contains("Waiting for first reading") })
        port.fail = true
        do { _ = try await backend.detect(); XCTFail("Expected readback failure") } catch {}
        XCTAssertFalse(host.menu().items.contains { $0.title.contains("Waiting for first reading") }, "Reader status is not a menu item")
        XCTAssertNil(host.nativePanel)
    }
    func testNativeFailurePrecedesLegacyMissingOnActualHost() async throws {
        _ = NSApplication.shared
        for failure in ["parse_error", "timeout"] {
            for connectionID in ["claude-code", "native:claude"] {
                let value = try snapshot(connections: [["id": connectionID, "authorization": ["status": "yes"],
                    "quota": ["status": "no", "reason": "missing"]]], sources: [["source": "native:claude", "status": "unavailable", "reason": failure]])
                let granted = try consent(["claude"])
                let id = try XCTUnwrap(model(value, consent: granted).inputs.first?.id)
                let stated = try answer("claude", failure, id: id)
                let row = try XCTUnwrap(model(value, consent: granted, answers: [stated]).presentationRows[id])
                XCTAssertFalse(row.reason.contains("Waiting"), "native failure must beat the legacy missing state")
                let cause = try XCTUnwrap(stated.card).cause
                XCTAssertTrue(row.reason.contains(cause.en))
                XCTAssertFalse(row.nextStep.isEmpty)
                let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
                defer { host.close() }
                let root = FileManager.default.temporaryDirectory.appendingPathComponent("native-failure-host-" + UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: root) }
                let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
                try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
                let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
                await app.reload()
                var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
                host.teDockRows = { [stated] }
                host.updateDockConsent(granted)
                host.render(snapshot: value, diagnostics: diagnostics); host.setPresentationAllowed(true)
                let menu = host.menu().items.map(\.title).joined(separator: " ")
                XCTAssertFalse(menu.contains("Reading unavailable")); XCTAssertFalse(menu.contains("Waiting"))
                XCTAssertFalse(menu.contains(failure))
                try presentSyntheticHostCard(host, id: row.input.id)
                try assertFailure(host, stated, excluding: [failure, "missing", "Waiting", "等待首次读取"])
                XCTAssertNil(host.nativePanel)
            }
        }
    }
    func testSupersededDetectAndMutationCannotWithdrawNewCanonicalPresentation() async throws {
        final class Port: CommunityConsentCommandPort {
            let value: ConsentPreview
            init(_ value: ConsentPreview) { self.value = value }
            var availability: SettingsConnectionAvailability { .init(canInspect: true, canGrant: true, canForget: false) }
            func readCanonicalConsent() async throws -> ConsentPreview { value }
            func applyConsentJSON(_ payload: Data) async throws { XCTFail("Old mutation must not dispatch") }
        }
        actor Desktop: CLITransport { func execute(_ command: CLICommand) async throws -> CommandResult { throw TransportError.launchFailed } }
        final class Delay {
            var pending: CheckedContinuation<UInt64, Never>?
            var value: UInt64 = 0
            var entered = false
            func holdFirst(_ token: UInt64) async -> UInt64 {
                if entered { return token }
                entered = true; value = token
                return await withCheckedContinuation { pending = $0 }
            }
            func release() { pending?.resume(returning: value); pending = nil }
        }
        for mutation in [false, true] {
            let desktop = Desktop(), delay = Delay()
            let gate = ConsentGatedDesktopTransport(readOnly: desktop, normal: desktop)
            let backend = CommunityConnectionBackend(port: Port(try consent(["codex"])), desktop: gate,
                invalidateConsent: { await delay.holdFirst(await gate.invalidateConsent()) })
            var presented = false
            backend.onCanonicalInvalidated = { presented = false }
            backend.onCanonicalReadback = { _ in presented = true }
            let old = Task {
                if mutation { return try await backend.applyStandardConsent(allow: [.codex], deny: [], request: .init(id: UUID(), expectedConsentGeneration: 1, consentTextVersion: 2)) }
                return try await backend.detect()
            }
            for _ in 0..<100 where !delay.entered { await Task.yield() }
            XCTAssertTrue(delay.entered)
            _ = try await backend.detect()
            XCTAssertTrue(presented)
            delay.release()
            do { _ = try await old.value; XCTFail("Old token must fail") } catch {}
            XCTAssertTrue(presented, "delayed stale detect/mutation must not publish invalidation")
        }
    }

    func testH37EveryAllowedToolAndNativeFailureHasNamedReasonAndNextStep() throws {
        let value = try snapshot(sources: [
            ["source": "native:grok", "status": "error", "reason": "reader_error"],
            ["source": "native:amp", "status": "unavailable", "reason": "reader_error"]
        ])
        let granted = try consent(["grok", "antigravity", "minimax", "qwen"])
        let original = model(value, consent: granted)
        XCTAssertEqual(original.inputs.count, 5)
        XCTAssertEqual(Set(original.inputs.map(\.name)), Set(["Grok", "Antigravity", "MiniMax", "Qwen", "Amp"]))
        let tools = ["grok", "antigravity", "minimax", "qwen", "amp"]
        let answers = try zip(tools, original.inputs).map { tool, input in
            try answer(tool, tool == "grok" || tool == "amp" ? "reader_error" : "pending", id: input.id)
        }
        let result = model(value, consent: granted, answers: answers)
        for stated in answers {
            let row = try XCTUnwrap(result.presentationRows[stated.memberId])
            let card = try XCTUnwrap(stated.card)
            XCTAssertEqual(row.reason, card.keptReason.en + " / " + card.keptReason.zh)
            XCTAssertEqual(row.nextStep, card.guidance.en + " / " + card.guidance.zh)
            XCTAssertFalse(row.reason.contains("reader_error"))
            XCTAssertFalse(row.nextStep.isEmpty)
            if stated.rowId == "grok" || stated.rowId == "amp" {
                XCTAssertFalse(card.cause.en.isEmpty)
                XCTAssertTrue(row.reason.contains(card.cause.en))
                XCTAssertFalse(row.reason.contains("Waiting"))
            } else {
                XCTAssertTrue(row.reason.contains("Waiting for the first reading"))
            }
        }
        XCTAssertTrue(result.subscriptions.isEmpty)
    }
    func testH37KeychainAndPendingExpiredSchemaStatesKeepTheirSpecificGuidance() throws {
        for code in ["keychain_choice_needed", "keychain_denied"] {
            let value = try snapshot(connections: [["id": "claude-code", "quota": ["status": "no", "nextStep": "Open Claude Keychain choice"]]], sources: [["source": "native:claude", "status": "unavailable", "reason": code]])
            let row = try XCTUnwrap(model(value).presentationRows.values.first)
            XCTAssertTrue(row.reason.isEmpty); XCTAssertTrue(row.nextStep.isEmpty)
        }
        for status in ["expired", "unsupported_schema", "not-enabled", "no-reading", "not read yet"] {
            let value = try snapshot(sources: [["source": "native:grok", "status": status]])
            let row = try XCTUnwrap(model(value, consent: try consent(["grok"])).presentationRows.values.first)
            XCTAssertTrue(row.reason.isEmpty, status)
            XCTAssertTrue(row.nextStep.isEmpty, status)
        }
    }

    func testH37RetainedPresentationDoesNotRestoreExecutionAndCommittedRevokeWithdraws() async throws {
        final class Port: CommunityConsentCommandPort {
            var value: ConsentPreview
            let revoked: ConsentPreview
            var fail = false, failAfterMutation = false
            init(_ value: ConsentPreview, _ revoked: ConsentPreview) { self.value = value; self.revoked = revoked }
            var availability: SettingsConnectionAvailability { .init(canInspect: true, canGrant: true, canForget: true) }
            func readCanonicalConsent() async throws -> ConsentPreview { if fail { throw SettingsConnectionFailure.requestFailed }; return value }
            func applyConsentJSON(_ payload: Data) async throws { value = revoked; fail = failAfterMutation }
        }
        actor Marker: CLITransport {
            let text: String
            init(_ text: String) { self.text = text }
            func execute(_ command: CLICommand) async throws -> CommandResult { .init(exitCode: 0, stdout: Data(text.utf8)) }
        }
        let port = Port(try consent(["codex"]), try consent([], generation: 2))
        let gate = ConsentGatedDesktopTransport(readOnly: Marker("read-only"), normal: Marker("normal"))
        let backend = CommunityConnectionBackend(port: port, desktop: gate)
        var presented = false
        backend.onCanonicalReadback = { _ in presented = true }
        backend.onCanonicalInvalidated = { presented = false }
        _ = try await backend.detect()
        let normal = try await gate.execute(.desktop); XCTAssertEqual(String(data: normal.stdout, encoding: .utf8), "normal")
        port.fail = true
        do { _ = try await backend.detect(); XCTFail("Expected inspection failure") } catch {}
        XCTAssertTrue(presented, "last canonical presentation remains during failed inspection")
        let restricted = try await gate.execute(.desktop); XCTAssertEqual(String(data: restricted.stdout, encoding: .utf8), "read-only")
        port.fail = false; _ = try await backend.detect(); port.failAfterMutation = true
        do { _ = try await backend.applyStandardConsent(allow: [], deny: [.codex], request: .init(id: UUID(), expectedConsentGeneration: 1, consentTextVersion: 2)); XCTFail("Expected post-revoke readback failure") }
        catch { XCTAssertEqual(error as? SettingsConnectionFailure, .mutationReadbackUnavailable) }
        XCTAssertFalse(presented, "acknowledged revoke withdraws even if its next readback fails")
        let revoked = try await gate.execute(.desktop); XCTAssertEqual(String(data: revoked.stdout, encoding: .utf8), "read-only")
    }

    func testH37PendingReasonAndNativeFailurePrecedenceAreDistinct() throws {
        let pending = try snapshot(connections: [["id": "grok", "authorization": ["status": "yes"],
            "quota": ["status": "no", "reason": "not read yet", "nextStep": "Wait for the first Grok reading"]]])
        let row = try XCTUnwrap(model(pending, consent: try consent(["grok"])).presentationRows.values.first)
        XCTAssertTrue(row.reason.isEmpty); XCTAssertTrue(row.nextStep.isEmpty)
        let failure = try snapshot(connections: [["id": "grok", "quota": ["status": "no-reading", "reason": "missing"]]],
            sources: [["source": "native:grok", "status": "unavailable", "reason": "timeout"]])
        let failed = try XCTUnwrap(model(failure, consent: try consent(["grok"])).presentationRows.values.first)
        XCTAssertTrue(failed.reason.isEmpty); XCTAssertTrue(failed.nextStep.isEmpty)
    }
    func testH37NativeOnlyFirstFailureReachesActualHostCardAndSettingsAction() async throws {
        _ = NSApplication.shared
        let value = try snapshot(sources: [["source": "native:grok", "status": "error", "reason": "reader_error"]])
        let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("h37-grok-host-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
        let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
        await app.reload()
        var opens = 0; host.showSettings = { opens += 1 }
        var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
        let granted = try consent(["grok"])
        let row = try XCTUnwrap(model(value, consent: granted).inputs.first)
        XCTAssertEqual(row.name, "Grok"); XCTAssertNil(row.alias)
        let stated = try answer("grok", "reader_error", id: row.id)
        host.teDockRows = { [stated] }
        host.updateDockConsent(granted); host.render(snapshot: value, diagnostics: diagnostics); host.setPresentationAllowed(true)
        let menu = host.menu().items.map(\.title).joined(separator: " ")
        XCTAssertFalse(menu.contains("Grok")); XCTAssertTrue(menu.contains("设置"))
        try presentSyntheticHostCard(host, id: row.id)
        func views(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(views) }
        try assertFailure(host, stated, excluding: ["reader_error", "native:grok"])
        let button = try XCTUnwrap(views(host.card).compactMap { $0 as? NSButton }.first { $0.accessibilityIdentifier() == "dock.card.enter" })
        XCTAssertEqual(button.title, "设置")
        _ = (try XCTUnwrap(button.target as? NSObject)).perform(try XCTUnwrap(button.action), with: button)
        XCTAssertEqual(opens, 1); XCTAssertNil(host.nativePanel)
    }

    /// #3313: this feed has the code of a failure and no sentence for it. The card says that the reading is unavailable and
    /// invents no cause; the engine's rows are where the cause is worded.
    func testAFeedWithoutTheEnginesWordsNamesNoCauseOnTheActualHostCard() async throws {
        _ = NSApplication.shared
        let value = try snapshot(sources: [["source": "codex-account", "status": "binary_found_but_runtime_missing",
                                            "reason": "Install Node.js, or make node available beside the tool CLI, then retry in Settings",
                                            "errorCode": "runtime_missing"]])
        let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("d87-codex-host-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
        let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
        await app.reload() // same host wiring as the Grok host-card test beside it
        var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
        host.updateDockConsent(try consent(["codex"])); host.render(snapshot: value, diagnostics: diagnostics); host.setPresentationAllowed(true)
        let row = try XCTUnwrap(model(value, consent: try consent(["codex"])).inputs.first)
        XCTAssertTrue(model(value, consent: try consent(["codex"])).presentationRows.values.allSatisfy { $0.reason.isEmpty })
        try presentSyntheticHostCard(host, id: row.id)
        func views(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(views) }
        let labels = views(host.card).compactMap { $0 as? NSTextField }
        XCTAssertEqual(labels.filter { $0.stringValue == "读取暂不可用" }.count, 1)
        XCTAssertEqual(labels.filter { $0.stringValue == "在设置检查读取状态" }.count, 1)
        XCTAssertFalse(labels.contains { $0.stringValue.contains("Node.js") || $0.stringValue.contains("runtime_missing") })
    }
    func testAFeedWithoutTheEnginesWordsHasOneLineForEveryCode() throws {
        for code in ["not_found", "timeout", "rpc_error", "closed"] {
            let value = try snapshot(sources: [["source": "codex-account", "status": "error", "errorCode": code]])
            let row = try XCTUnwrap(model(value, consent: try consent(["codex"])).presentationRows.values.first)
            XCTAssertTrue(row.reason.isEmpty, "\(code): \(row.reason)")
        }
        let generic = try snapshot(sources: [["source": "native:grok", "status": "error", "reason": "reader_error"]])
        XCTAssertTrue(try XCTUnwrap(model(generic, consent: try consent(["grok"])).presentationRows.values.first).reason.isEmpty)
    }

    func testH37ActualHumanSourceReasonsDoNotOverrideMachineStatusOnHost() async throws {
        _ = NSApplication.shared
        for (provider, status, human, expected) in [
            ("claude", "consent_required", "Allow Keychain for Claude Code in Settings", "Keychain"),
            ("grok", "stale", "A previous local observation is old", "expired"),
            ("grok", "unsupported_schema", "The reader format is newer", "update")
        ] {
            let value = try snapshot(sources: [["source": "native:" + provider, "status": status, "reason": human]])
            let granted = try consent([provider])
            let id = try XCTUnwrap(model(value, consent: granted).inputs.first?.id)
            let stated = try answer(provider, status, id: id)
            let row = try XCTUnwrap(model(value, consent: granted, answers: [stated]).presentationRows[id])
            let cause = try XCTUnwrap(stated.card).cause
            XCTAssertTrue(row.reason.contains(cause.en))
            XCTAssertFalse(row.nextStep.isEmpty)
            XCTAssertFalse(row.reason.contains(human))
            let host = StaticDockPreviewHost(currentDate: { self.now }, createsNativePanels: false)
            defer { host.close() }
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("human-source-" + UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let chineseStore = try SettingsStore(url: root.appendingPathComponent("settings.json"))
            try await chineseStore.update { $0.language = .chinese } // the default is English now (SET-9-39); these tests read Chinese
            let app = SettingsApplicationCoordinator(store: chineseStore) { host.apply($0) }
            await app.reload()
            var diagnostics = StoreDiagnostics(); diagnostics.personal = nil
            host.teDockRows = { [stated] }
            host.updateDockConsent(granted); host.render(snapshot: value, diagnostics: diagnostics); host.setPresentationAllowed(true)
            XCTAssertFalse(host.menu().items.contains { $0.title.contains(expected) })
            try presentSyntheticHostCard(host, id: row.input.id)
            try assertFailure(host, stated, excluding: [human, status])
            XCTAssertNil(host.nativePanel)
        }
    }


}
