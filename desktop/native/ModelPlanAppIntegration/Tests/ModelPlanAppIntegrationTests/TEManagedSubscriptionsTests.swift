// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Use the real Settings page with the same synthetic engine and permission facts as the readback tests.
@MainActor final class SubscriptionPage {
    let preview: SettingsFramePreview
    var window: NSWindow { preview.hostWindow }

    init(_ manager: TEManagedSubscriptions, entry: ScopeConsentEntry, windowForChecks: NSWindow? = nil,
         update: (() -> Void)? = nil) throws {
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        preview = try SettingsFramePreview(editor: manager.editor, presence: presence, consentEntry: entry,
                                            windowForChecks: windowForChecks)
        preview.management = manager
        preview.checkForUpdates = update
        preview.show(paneID: "subscriptions")
        window.makeKeyAndOrderFront(nil)
        window.contentView?.layoutSubtreeIfNeeded()
    }

    func close() {
        if let sheet = window.attachedSheet {
            window.endSheet(sheet, returnCode: .cancel)
            sheet.orderOut(nil)
        }
        preview.hide()
        window.close()
    }

    func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
    func find(_ id: String) -> NSView? {
        guard let content = window.contentView else { return nil }
        return views(content).first { $0.accessibilityIdentifier() == id && !$0.isHiddenOrHasHiddenAncestor }
    }
    func button(_ id: String) throws -> NSButton { try XCTUnwrap(find("subscriptions." + id) as? NSButton, id) }
    func press(_ id: String) throws {
        let control = try button(id)
        XCTAssertTrue(control.isEnabled, id)
        control.performClick(nil)
        window.contentView?.layoutSubtreeIfNeeded()
    }
    func words(_ id: String) throws -> [String] {
        let row = try XCTUnwrap(find("subscriptions.row." + id), id)
        return views(row).compactMap { ($0 as? NSTextField)?.stringValue }
    }
    func wait(_ condition: () async -> Bool) async throws {
        for _ in 0..<200 {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The Settings row did not reach its expected state")
    }
}

final class TEManagedSubscriptionsTests: XCTestCase {
    final class KeyWindow: NSWindow {
        override var isKeyWindow: Bool { true }
    }

    @MainActor static func manager(_ state: WireConsentState, error: EngineClientError? = nil,
                                    language: SettingsLanguage = .english, directory: URL? = nil,
                                    ready: @escaping @MainActor () -> Bool = { true },
                                    checkError: EngineClientError? = nil, cleanupPending: Bool = false, dark: Bool? = nil) async throws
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
        try await editor.store.update {
            $0.language = language
            if let dark { $0.te.appearance = dark ? .night : .day }
        }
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

    @MainActor func testSubscriptionTitlesForEveryProvider() {
        let titles = ["claude": "Claude Code", "codex": "Codex", "cursor": "Cursor", "copilot": "GitHub Copilot",
                      "gemini": "Gemini CLI", "grok": "Grok", "kimi": "Kimi", "zai": "ZCode", "qwen": "Qwen",
                      "opencodego": "OpenCode Go", "kiro": "Kiro", "amp": "amp", "droid": "droid",
                      "antigravity": "Antigravity", "minimax": "MiniMax", "deepseek": "DeepSeek"]
        for provider in GeneratedProviders.catalogue.providers {
            XCTAssertEqual(TEManagedSubscriptions.toolTitle(provider.id), titles[provider.id], provider.id)
            for alias in provider.aliases {
                XCTAssertEqual(TEManagedSubscriptions.toolTitle(alias), alias)
            }
        }
    }

    @MainActor func testHistoryLocationRequiresTheExactScope() throws {
        for provider in GeneratedProviders.catalogue.providers {
            let tool = provider.id
            let scope = try WireConsentScope(scope: tool + ".local_history", tool: tool, route: .localLog,
                detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
            XCTAssertNil(TEManagedSubscriptions.historyPath(for: tool, scopes: []))
            XCTAssertEqual(TEManagedSubscriptions.historyPath(for: tool, scopes: [scope]),
                           tool == "zai" ? "~/.zcode/cli/db/db.sqlite" : nil, tool)
        }
    }

    private static func historyRows() throws -> WireRowsSnapshot {
        var snapshot = try Self.capture("WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        func detected(_ tool: String, reason: String) -> [String: Any] {
            var row = template
            row["id"] = tool
            row["vendorKey"] = tool
            row["name"] = ["en": tool, "zh": tool]
            row["kind"] = "tool"
            row["state"] = "needs_action"
            row["consent"] = "implicit"
            row["surfaces"] = ["menu", "settings"]
            row["accounts"] = [[String: Any]]()
            let words = ReaderCause.words(reason, tool: tool).reason
            row["reason"] = ["code": reason, "text": ["en": words.english, "zh": words.chinese]]
            row["expiresAt"] = "2099-01-01T00:00:00Z"
            row.removeValue(forKey: "stateAfterExpiry")
            row.removeValue(forKey: "nextStep")
            return row
        }
        projection["rows"] = [detected("opencodego", reason: "key_missing"), detected("kiro", reason: "not_signed_in")]
        snapshot["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
    }

    static func historyFacts(_ state: WireConsentState, removed: Bool = false) throws -> WireConsentFacts {
        let history = try WireConsentScope(scope: "opencodego.local_history", tool: "opencodego", route: .localLog,
            detected: true, retired: false, state: state, defaultCheck: false, cleanupPending: false)
        let key = try WireConsentScope(scope: "opencodego.account_usage.api_key", tool: "opencodego", route: .apiKeyApi,
            detected: false, retired: false, state: removed ? .denied : .unset, defaultCheck: false, cleanupPending: false)
        let login = try WireConsentScope(scope: "kiro.runtime_usage", tool: "kiro", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        return try .init(consentTextVersion: 17, scopes: [history, key, login])
    }

    @MainActor static func historyPage(_ language: SettingsLanguage, state: WireConsentState, dark: Bool = false, directory: URL? = nil)
        async throws -> (SubscriptionPage, TEManagedSubscriptions, ScopeConsentEntry, SettingsJourneyClient) {
        let (manager, entry, client) = try await Self.manager(.unset, language: language, directory: directory, dark: dark)
        entry.readerKeys = AppServerReaderKeyBackend(client: client, store: EngineStore()) { _ in
            XCTFail("Add must not ask for a key")
            return false
        }
        entry.acceptedFacts(try historyFacts(state))
        entry.controller.receiveAcceptedRows(try historyRows())
        // Confirm requires a key window even when the test runner is in the background.
        let page = try SubscriptionPage(manager, entry: entry, windowForChecks: Self.window())
        page.window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        return (page, manager, entry, client)
    }

    @MainActor func testDetectedAddAsksForHistoryOnlyAndKeepsSignedOutToolBlocked() async throws {
        for language in SettingsLanguage.allCases {
            let (page, manager, entry, client) = try await Self.historyPage(language, state: .unset)
            let history = try XCTUnwrap(entry.controller.facts?.scopes.first { $0.scope == "opencodego.local_history" })
            defer { page.close() }
            try page.press("connect")
            XCTAssertFalse(try page.button("add.kiro").isEnabled)
            XCTAssertTrue(try page.words("kiro").contains(language == .english
                ? "Not signed in to Kiro. Sign in first." : "Kiro 还没登录，请先登录。"))
            XCTAssertTrue(try page.button("fix.kiro").isEnabled)
            XCTAssertTrue(try page.button("fix.opencodego").isEnabled)
            manager.perform(tool: "opencodego", action: "add-history", window: page.window)
            XCTAssertNil(page.find("subscriptions.confirm.opencodego"))
            try page.press("details.opencodego")
            XCTAssertNil(page.find("subscriptions.allow.opencodego"))
            XCTAssertTrue(try page.button("key.opencodego").isEnabled)
            try page.press("add.opencodego")
            guard case .confirmation(let prompt) = entry.controller.phase else { return XCTFail("Missing history consent") }
            XCTAssertEqual(prompt.intent.allowIDs, [history.scope])
            XCTAssertTrue(prompt.intent.denyIDs.isEmpty)
            XCTAssertTrue(prompt.intent.keychainIDs.isEmpty)
            XCTAssertFalse(entry.controller.isReading(history.scope))
            XCTAssertNil(page.window.attachedSheet)
            XCTAssertTrue(try page.words("opencodego").contains(language == .english
                ? "Reads local session history on this Mac for Usage and the 7/30-day views"
                : "读取本机的会话历史，用于用量页和 7/30 天视图"))
            XCTAssertTrue(try page.button("confirm.opencodego").isEnabled)
            try page.press("cancel.opencodego")
            XCTAssertTrue(try page.button("add.opencodego").isEnabled)
            XCTAssertFalse(entry.controller.isReading(history.scope))
            let grants = await client.grantRequests
            XCTAssertTrue(grants.isEmpty)
        }
    }

    @MainActor func testRefusedHistoryAddAsksAgainAndOnlyConfirmAllowsIt() async throws {
        for language in SettingsLanguage.allCases {
            let (page, _, entry, client) = try await Self.historyPage(language, state: .denied)
            defer { page.close() }
            let scope = "opencodego.local_history"
            let english = language == .english
            let missingKey = english ? "No OpenCode Go subscription key was found, so no OpenCode Go quota is shown."
                                     : "没有找到 OpenCode Go 订阅密钥，因此不显示 OpenCode Go 额度。"
            try page.press("connect")
            XCTAssertTrue(try page.words("opencodego").contains(missingKey))
            try page.press("add.opencodego")
            guard case .confirmation(let prompt) = entry.controller.phase else { return XCTFail("Missing history consent") }
            XCTAssertEqual(prompt.intent.allowIDs, [scope])
            let add = try page.button("add.opencodego")
            XCTAssertFalse(add.isEnabled)
            XCTAssertEqual(add.toolTip, english ? "Confirm or cancel the question below." : "请先在下面确认或取消。")
            XCTAssertEqual(add.accessibilityHelp(), add.toolTip)
            XCTAssertTrue(prompt.intent.denyIDs.isEmpty)
            XCTAssertTrue(prompt.intent.keychainIDs.isEmpty)
            let words = try page.words("opencodego")
            let disclosure = english ? "Reads local session history on this Mac for Usage and the 7/30-day views"
                                     : "读取本机的会话历史，用于用量页和 7/30 天视图"
            let question = english ? "Confirm this change to reading permissions?" : "确认这次读取权限变更？"
            let index = try XCTUnwrap(words.firstIndex(of: disclosure))
            XCTAssertEqual(words.dropFirst(index + 1).first, question)
            XCTAssertFalse(words.contains(english ? "The API key is kept in the macOS Keychain and used only for quota"
                                                  : "密钥存在 macOS 钥匙串，只用来问额度"))
            XCTAssertFalse(words.contains(english ? "The API key is kept in a restricted local file and used only for quota"
                                                  : "密钥存于本机受限文件，只用来问额度"))
            XCTAssertFalse(words.contains(english ? "See the native consent details for this tool’s reading locations"
                                                  : "在原生授权说明里查看这家的读取位置"))
            for action in ["confirm", "cancel"] {
                let control = try page.button(action + ".opencodego")
                XCTAssertTrue(control.visibleRect.contains(control.bounds))
            }
            XCTAssertFalse(entry.controller.isReading(scope))
            try page.press("cancel.opencodego")
            XCTAssertEqual(entry.controller.facts?.scopes.first { $0.scope == scope }?.state, .denied)
            XCTAssertFalse(entry.controller.isReading(scope))
            let before = await client.grantRequests
            XCTAssertTrue(before.isEmpty)
            try page.press("add.opencodego")
            XCTAssertTrue(page.window.isKeyWindow)
            try page.press("confirm.opencodego")
            try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
            let grants = await client.grantRequests
            XCTAssertEqual(grants.map(\.allow), [[scope]])
            XCTAssertFalse(entry.controller.isReading(scope))
            entry.acceptedFacts(try Self.historyFacts(.allowed))
            XCTAssertTrue(entry.controller.isReading(scope))
            let toggle = try XCTUnwrap(page.find("subscriptions.visible.opencodego") as? NSSwitch)
            XCTAssertEqual(toggle.state, .on)
            XCTAssertTrue(toggle.isEnabled)
            XCTAssertTrue(try page.words("opencodego").contains(missingKey))
        }
    }

    @MainActor func testRemovedHistoryCanBeAddedAgain() async throws {
        for language in SettingsLanguage.allCases {
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let (page, manager, entry, client) = try await Self.historyPage(language, state: .unset, directory: directory)
            defer { page.close() }
            let scope = "opencodego.local_history"
            try page.press("connect")
            try page.press("add.opencodego")
            try page.press("confirm.opencodego")
            try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
            entry.acceptedFacts(try Self.historyFacts(.allowed))
            XCTAssertTrue(entry.controller.isReading(scope))
            try await Self.removeHistory(page, entry: entry, client: client)
            XCTAssertEqual(manager.editor.snapshot?.preferences.te.removedSubscriptions, ["opencodego"])
            XCTAssertTrue(try page.button("add.opencodego").isEnabled)
            try page.press("add.opencodego")
            guard case .confirmation(let prompt) = entry.controller.phase else { return XCTFail("Missing history consent") }
            XCTAssertEqual(prompt.intent.allowIDs, [scope])
            XCTAssertTrue(try page.words("opencodego").contains(language == .english
                ? "Reads local session history on this Mac for Usage and the 7/30-day views"
                : "读取本机的会话历史，用于用量页和 7/30 天视图"))
            try page.press("cancel.opencodego")
            XCTAssertEqual(manager.editor.snapshot?.preferences.te.removedSubscriptions, ["opencodego"])
            XCTAssertFalse(entry.controller.isReading(scope))
            let before = await client.grantCount()
            XCTAssertEqual(before, 2)
            try page.press("add.opencodego")
            try page.press("confirm.opencodego")
            try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
            let grants = await client.grantRequests
            XCTAssertEqual(grants.last?.allow, [scope])
            XCTAssertNil(manager.editor.snapshot?.preferences.te.removedSubscriptions)
            entry.acceptedFacts(try Self.historyFacts(.allowed, removed: true))
            XCTAssertTrue(entry.controller.isReading(scope))
            XCTAssertEqual((page.find("subscriptions.visible.opencodego") as? NSSwitch)?.state, .on)
        }
    }

    @MainActor static func removeHistory(_ page: SubscriptionPage, entry: ScopeConsentEntry, client: SettingsJourneyClient) async throws {
        if page.find("subscriptions.remove.opencodego") == nil { try page.press("details.opencodego") }
        try page.press("remove.opencodego")
        let sheet = try XCTUnwrap(page.window.attachedSheet)
        page.window.endSheet(sheet, returnCode: .alertFirstButtonReturn)
        try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
        let grants = await client.grantRequests
        XCTAssertEqual(grants.last?.stopHistory, ["opencodego.local_history"])
        XCTAssertEqual(grants.last?.forget, ["opencodego.account_usage.api_key"])
        entry.acceptedFacts(try historyFacts(.denied, removed: true))
        XCTAssertFalse(entry.controller.isReading("opencodego.local_history"))
    }

    @MainActor func testDetectedQuotaAddStillAsksForTheLocalSignIn() async throws {
        let (manager, entry, client) = try await Self.manager(.unset)
        let page = try SubscriptionPage(manager, entry: entry)
        defer { page.close() }
        try page.press("connect")
        try page.press("add.kiro")
        let sheet = try XCTUnwrap(page.window.attachedSheet)
        guard case .confirmation(let prompt) = entry.controller.phase else { return XCTFail("Missing quota consent") }
        XCTAssertEqual(prompt.intent.allowIDs, ["kiro.runtime_usage"])
        page.window.endSheet(sheet, returnCode: .alertSecondButtonReturn)
        let grants = await client.grantRequests
        XCTAssertTrue(grants.isEmpty)
    }

    @MainActor func testAddExplainsEmptyListsInBothLanguages() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let english = language == .english
            let (manager, entry, _) = try await Self.manager(.unset, language: language)
            let detected = try XCTUnwrap(entry.controller.facts)
            entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: []))
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            try page.press("connect")
            let first = try XCTUnwrap(page.find("subscriptions.added.empty") as? NSTextField)
            let result = try XCTUnwrap(page.find("subscriptions.detected.empty") as? NSTextField)
            XCTAssertEqual(first.stringValue, english ? "Nothing is being read yet." : "目前没有在读取的订阅。")
            XCTAssertEqual(result.stringValue, english ? "No tools found yet." : "目前还没有发现可添加的工具。")

            entry.acceptedFacts(detected)
            XCTAssertNotNil(page.find("subscriptions.row.kiro"))
            let invitation = try XCTUnwrap(page.find("subscriptions.added.empty") as? NSTextField)
            XCTAssertEqual(invitation.stringValue, english ? "Nothing is being read yet. Add a detected tool below."
                                                          : "目前没有在读取的订阅，可以从下面添加已检测到的工具。")
            XCTAssertNil(page.find("subscriptions.detected.empty"))
        }
    }

    @MainActor func testAddWithOneSubscriptionSaysOtherTools() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let (manager, entry, _) = try await Self.manager(.allowed, language: language)
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            try page.press("connect")
            XCTAssertNil(page.find("subscriptions.added.empty"))
            let result = try XCTUnwrap(page.find("subscriptions.detected.empty") as? NSTextField)
            XCTAssertEqual(result.stringValue, language == .english ? "No other tools found yet." : "目前还没有发现其他可添加的工具。")
        }
    }

    @MainActor func testAddWithOnlyCodexReportedThenAnotherSupportedTool() async throws {
        let (manager, entry, _) = try await Self.manager(.allowed)
        var context = manager.editor.context
        for number in 1...4 {
            let tool = "declared:sample\(number)"
            context.subscriptions.append(.init(id: tool, name: .init(tool, tool),
                                               source: .fresh, tool: tool))
        }
        manager.editor.update(context: context)
        let login = try WireConsentScope(scope: "codex.account_usage.saved_login", tool: "codex", route: .savedLoginApi,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let history = try WireConsentScope(scope: "codex.local_history", tool: "codex", route: .localLog,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let runtime = try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let codex = [login, history, runtime]
        entry.acceptedFacts(try .init(consentTextVersion: 17, scopes: codex))
        let page = try SubscriptionPage(manager, entry: entry)
        tearDownOnMain { page.close() }
        for row in context.subscriptions { XCTAssertNotNil(page.find("subscriptions.row." + row.id)) }
        XCTAssertNotNil(page.find("scope.notice.codexSavedLogin"))
        XCTAssertEqual(entry.controller.settingsTools.map(\.tool), ["codex"])
        let heading = "subscriptions.detected.heading", toggle = "subscriptions.notInstalled.toggle"
        XCTAssertNil(page.find(heading))
        try page.press("connect")
        XCTAssertNotNil(page.find(heading))
        let empty = try XCTUnwrap(page.find("subscriptions.detected.empty"))
        XCTAssertFalse(empty.visibleRect.isEmpty)
        try page.press("connect")
        XCTAssertNil(page.find(heading))
        try page.press("connect")
        let kiro = try WireConsentScope(scope: "kiro.runtime_usage", tool: "kiro", route: .runtimeRpc,
            detected: false, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        entry.acceptedFacts(try .init(consentTextVersion: 17, scopes: codex + [kiro]))
        try await page.wait { page.find("subscriptions.row.kiro") != nil }
        XCTAssertNotNil(page.find(toggle))
        XCTAssertNil(page.find("subscriptions.detected.empty"))
        try page.press("connect")
        XCTAssertNil(page.find(toggle))
        try page.press("connect")
        XCTAssertNotNil(page.find("subscriptions.row.kiro"))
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

    @MainActor func testPageChecksCleanupUntilAcceptedFactsAndReconnectsWithFreshConsent() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (manager, entry, client) = try await Self.manager(.denied, directory: root, cleanupPending: true)
        try await manager.editor.commit(TESurfaceEdit.removedSubscription("codex", true))
        let page = try SubscriptionPage(manager, entry: entry)
        tearDownOnMain { page.close() }
        let id = "0000000000000011"
        XCTAssertTrue(try page.words(id).contains(SettingsScopeConsentView.cleanupPendingLine.english))
        try page.press("details." + id)
        XCTAssertNil(page.find("subscriptions.allow." + id))
        XCTAssertNil(page.find("subscriptions.remove." + id))
        try page.press("inspect." + id)
        try await page.wait { await client.checks == 1 }
        XCTAssertTrue(try page.words(id).contains(SettingsScopeConsentView.cleanupPendingLine.english))
        let (_, clean, _) = try await Self.manager(.denied)
        entry.acceptedFacts(try XCTUnwrap(clean.controller.facts))
        XCTAssertNil(page.find("subscriptions.inspect." + id))
        try page.press("connect")
        page.preview.reveal(id)
        try page.press("allow." + id)
        let sheet = try XCTUnwrap(page.window.attachedSheet)
        guard case .confirmation(let staged) = entry.controller.phase else { return XCTFail("Expected fresh consent") }
        XCTAssertEqual(staged.intent.allowIDs, ["codex.runtime_usage"])
        page.window.endSheet(sheet, returnCode: .alertSecondButtonReturn)
        let grants = await client.grantRequests
        XCTAssertTrue(grants.isEmpty)
        XCTAssertEqual(manager.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
    }

    @MainActor func testPageStopFailureKeepsPermissionNoticeAndRetry() async throws {
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for (error, expectedChecks) in [(refused, 0), (.interrupted(.notSent), 0), (.interrupted(.outcomeUnknown), 1)] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let (manager, entry, client) = try await Self.manager(.allowed, error: error, directory: root, checkError: nil)
            defer { client.finishInspection() }
            let page = try SubscriptionPage(manager, entry: entry, windowForChecks: Self.window())
            defer { page.close() }
            let id = "0000000000000011"
            try page.press("details." + id)
            try page.press("revoke." + id)
            XCTAssertNotNil(page.find("subscriptions.confirm." + id))
            XCTAssertTrue(page.window.isKeyWindow)
            try page.press("confirm." + id)
            try await page.wait { (try? Self.row(manager)["notice"]) != nil }
            let notice = try XCTUnwrap(try Self.row(manager)["notice"] as? String)
            XCTAssertTrue(try page.words(id).contains(notice))
            let grants = await client.grantRequests
            XCTAssertEqual(grants.map(\.deny), [["codex.runtime_usage"]])
            if expectedChecks == 1 { try await page.wait { await client.checks == 1 } }
            let checks = await client.checks
            XCTAssertEqual(checks, expectedChecks)
            if notice.contains("Checking") {
                XCTAssertNil(page.find("subscriptions.revoke." + id))
                XCTAssertNotNil(page.find("subscriptions.inspect." + id))
            } else {
                XCTAssertNotNil(page.find("subscriptions.revoke." + id))
            }
        }
    }

    @MainActor func testPageShortcutsAndUnavailableUpdater() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let (manager, entry, _) = try await Self.manager(.allowed, language: language)
            var retries: [String] = []
            var updates = 0
            var opened: [URL] = []
            entry.controller.onRetryTool = { retries.append($0) }
            manager.openPermissions = { opened.append($0) }
            let page = try SubscriptionPage(manager, entry: entry, update: { updates += 1 })
            defer { page.close() }
            let id = "0000000000000011"
            func fail(_ code: String, updater: Bool = true, tool: String = "codex") {
                var context = manager.editor.context
                context.capabilities.updateServiceAvailable = updater
                // The engine reports this detection block outside the reader failure table.
                let cause: ReaderCause = code == "update_required"
                    ? .init(code: code, kind: .notApplicable, reason: .init("Update ModelPlan to read this", "更新 ModelPlan 后才能读取"))
                    : .words(code, tool: tool)
                let name = tool == "kiro" ? "Kiro" : "Codex"
                context.subscriptions = [.init(id: id, name: .init(name, name), source: .unavailable,
                                               cause: cause, tool: tool, readRoute: .runtimeRpc)]
                manager.editor.update(context: context)
            }
            fail("file_unreadable")
            try page.press("permissions." + id)
            XCTAssertEqual(opened.map(\.absoluteString), ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"])
            XCTAssertNil(page.find("subscriptions.retry." + id))
            for cause in ["schema_changed", "parse_error", "update_required"] {
                fail(cause, updater: false)
                XCTAssertNil(page.find("subscriptions.update." + id))
                XCTAssertNil(page.find("subscriptions.retry." + id))
                fail(cause)
                try page.press("update." + id)
            }
            XCTAssertEqual(updates, 3)
            for (tool, code) in [("kiro", "schema_changed"), ("codex", "parse_error")] {
                fail(code, updater: false, tool: tool)
                let step = language == .english ? "Update ModelPlan" : "更新 ModelPlan"
                let status = try XCTUnwrap(page.find("subscriptions.status." + id) as? NSTextField)
                XCTAssertTrue(status.stringValue.hasSuffix(step), status.stringValue)
                XCTAssertFalse(status.stringValue.contains(SubscriptionCapabilities.checkUpdate.value(language)))
                XCTAssertNil(page.find("subscriptions.update." + id))
                XCTAssertNil(page.find("subscriptions.fix." + id))
                fail(code, tool: tool)
                XCTAssertNotNil(page.find("subscriptions.update." + id))
            }
            for cause in ["network", "timeout", "not_signed_in", "login_expired"] {
                fail(cause)
                let transient = ["network", "timeout"].contains(cause)
                XCTAssertNil(page.find("subscriptions.retry." + id), cause)
                let fix = try page.button("fix." + id)
                XCTAssertTrue(fix.isEnabled, cause)
                if transient {
                    try page.press("fix." + id)
                } else {
                    XCTAssertFalse(fix.title.contains(language == .english ? "Retry" : "重试"), cause)
                    try page.press("details." + id)
                    try page.press("retry." + id)
                    try page.press("details." + id)
                    XCTAssertNil(page.find("subscriptions.retry." + id), cause)
                }
                XCTAssertFalse(try page.words(id).isEmpty)
            }
            XCTAssertEqual(retries, Array(repeating: "codex", count: 4))
            fail("saved_key_refused")
            XCTAssertNil(page.find("subscriptions.retry." + id))
        }
    }

    /// The engine's own rows and permissions of a profile with an older key file (`saved-key-scenes.json`).
    private static func savedKeyScene(_ name: String) throws -> (WireRowsSnapshot, WireConsentFacts) {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../..")
        func object(_ path: String) throws -> [String: Any] {
            let data = try Data(contentsOf: root.appendingPathComponent(path).standardizedFileURL)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any], path)
        }
        let scenes = try XCTUnwrap(object("desktop/tests/shared/saved-key-scenes.json")["scenes"] as? [String: Any])
        let scene = try XCTUnwrap(scenes[name] as? [String: Any], name)
        var snapshot = try object("schema/app-cli/captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        projection["rows"] = try XCTUnwrap(scene["rows"]); snapshot["projection"] = projection
        return (try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot)),
                try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(scene["consent"]))))
    }

    @MainActor func testUnusableEntryInTheManagerAndFirstRun() async throws {
        let (rows, facts) = try Self.savedKeyScene("unusable-entry")
        for language in [SettingsLanguage.english, .chinese] {
            let (manager, entry, client) = try await Self.manager(.unset, language: language)
            entry.readerKeys = AppServerReaderKeyBackend(client: client, store: EngineStore()) { _ in
                XCTFail("Listing the entry must not ask for a key")
                return false
            }
            entry.acceptedFacts(facts)
            entry.acceptedRows(rows)
            var context = manager.editor.context
            context.subscriptions = rows.projection.rows.map { row in
                SettingsSubscription(id: row.id, name: .init(row.name.en, row.name.zh), source: .unavailable,
                                     cause: ReaderCause(row.reason, nextStep: row.nextStep), tool: row.id)
            }
            manager.editor.update(context: context)
            let first = TEManagedSubscriptions(entry: entry, editor: manager.editor, focus: "opencodego", firstRun: true)
            for page in [manager, first] {
                let listed = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
                let row = try XCTUnwrap(listed.first { $0["id"] as? String == "opencodego" })
                XCTAssertEqual(row["status"] as? String, "failed")
                XCTAssertEqual(row["reason"] as? String, "saved_key_refused")
                XCTAssertEqual(row["reasonLabel"] as? String, language == .english ? "Key no longer works" : "密钥已失效")
                let actions = try XCTUnwrap(row["actions"] as? [String])
                XCTAssertTrue(actions.contains("key"))
                XCTAssertFalse(actions.contains("retry"))
                XCTAssertFalse(actions.contains("allow"))
                if page === first { XCTAssertEqual(row["quotaConsent"] as? String, "allowed") }
                let paths = try XCTUnwrap(row["routeFacts"] as? [String])
                XCTAssertTrue(paths.contains(language == .english
                    ? "OpenCode Go API key · Unknown · Permission granted · Not admitted · Not verified"
                    : "OpenCode Go API 密钥 · 未知 · 权限已授予 · 未准入 · 尚未核实"))
            }
        }
    }

    /// #4291: the first run asks for the older key before anyone looked for it. Its place says "if there is one", and
    /// names what is read otherwise. OpenCode Go's variable is named only when the engine found it set.
    @MainActor func testTheFirstRunDoesNotSayThatAKeyWasSaved() async throws {
        let saved = (en: "A key saved earlier in ModelPlan, if there is one", zh: "以前在 ModelPlan 里保存的密钥（如有）")
        for (name, isSet) in [("waits-no-variable", false), ("waits-variable-set", true)] {
            let (rows, facts) = try Self.savedKeyScene(name)
            for language in [SettingsLanguage.english, .chinese] {
                let english = language == .english
                let (settings, entry, _) = try await Self.manager(.unset, language: language)
                entry.acceptedFacts(facts)
                entry.acceptedRows(rows)
                let page = TEManagedSubscriptions(entry: entry, editor: settings.editor, focus: "opencodego", firstRun: true)
                let listed = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
                let variables: [(ReaderKeyProvider, String?)] = [(.opencodego, isSet ? "OPENCODE_API_KEY" : nil),
                                                                 (.deepseek, "DEEPSEEK_API_KEY"), (.zai, "Z_AI_API_KEY")]
                for (provider, variable) in variables {
                    let row = try XCTUnwrap(listed.first { $0["id"] as? String == provider.rawValue }, provider.rawValue)
                    XCTAssertEqual(row["status"] as? String, "waiting", provider.rawValue)
                    XCTAssertTrue((row["actions"] as? [String])?.contains("allow") == true, provider.rawValue)
                    let place = try XCTUnwrap(row["localLocation"] as? String, provider.rawValue)
                    XCTAssertTrue(place.hasPrefix(english ? saved.en : saved.zh), place)
                    if let variable { XCTAssertTrue(place.contains(variable), place) }
                    else { XCTAssertEqual(place, english ? saved.en : saved.zh) }
                }
            }
        }
    }

    /// #4291: a possible older saved key of each provider is listed with its own reason and one control, which asks
    /// before anything is allowed. Another try would change nothing, so none is offered.
    @MainActor func testAWaitingSavedKeyIsDecidedOnItsRow() async throws {
        for name in ["waits-no-variable", "waits-variable-set"] {
            let (rows, facts) = try Self.savedKeyScene(name)
            for provider in ReaderKeyProvider.allCases {
                let tool = provider.rawValue
                let (manager, entry, client) = try await Self.manager(.unset)
                entry.controller.onRetryTool = { _ in XCTFail("no retry") }
                entry.acceptedFacts(facts)
                entry.acceptedRows(rows)
                let listed = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
                let row = try XCTUnwrap(listed.first { $0["id"] as? String == tool }, tool)
                XCTAssertEqual(row["status"] as? String, "failed", tool)
                XCTAssertEqual(row["reason"] as? String, "saved_key_waits", tool)
                XCTAssertEqual(row["attached"] as? Bool, true, tool)
                let actions = try XCTUnwrap(row["actions"] as? [String], tool)
                XCTAssertTrue(actions.contains("key-consent"), "\(tool): \(actions)")
                XCTAssertFalse(actions.contains("retry"), "\(tool): \(actions)")
                let page = try SubscriptionPage(manager, entry: entry)
                defer { page.close() }
                try page.press("fix." + tool)
                guard case .confirmation(let asked) = entry.controller.phase else { return XCTFail("\(tool): nothing is asked") }
                XCTAssertEqual(asked.intent.allowIDs, [tool + ".account_usage.api_key"])
                XCTAssertNotNil(page.find("subscriptions.confirm." + tool), tool)
                let grants = await client.grantCount()
                XCTAssertEqual(grants, 0, "\(tool): nothing is allowed before the answer")
            }
        }
    }

    @MainActor func testPageShowsOnlyEligibleRemovalAndSeparateHistory() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let (manager, entry, client) = try await Self.manager(.allowed, language: language)
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            let id = "0000000000000011"
            try page.press("details." + id)
            XCTAssertEqual(try page.button("remove." + id).title, language == .english ? "Remove…" : "移除…")
            var context = manager.editor.context
            context.subscriptions.append(.init(id: "second", name: .init("Another account", "另一个账户"), source: .fresh, tool: "codex"))
            manager.editor.update(context: context)
            XCTAssertNil(page.find("subscriptions.remove." + id))
            page.preview.reveal("second")
            XCTAssertNil(page.find("subscriptions.remove.second"))
            context.subscriptions.append(.init(id: "declared:plan", name: .init("Team / EU", "Team / EU"),
                                               source: .fresh, tool: "declared:plan"))
            manager.editor.update(context: context)
            page.preview.reveal("declared:plan")
            XCTAssertTrue(try page.words("declared:plan").contains("Team / EU"))
            for action in ["remove", "allow", "revoke", "key"] {
                XCTAssertNil(page.find("subscriptions." + action + ".declared:plan"))
            }
            let history = try WireConsentScope(scope: "antigravity.local_history", tool: "antigravity", route: .localSqlite,
                detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
            let quota = try WireConsentScope(scope: "antigravity.runtime_usage", tool: "antigravity", route: .runtimeRpc,
                detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
            entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [history, quota]))
            page.preview.reveal("antigravity")
            XCTAssertTrue(try page.words("antigravity").contains(language == .english ? "OPTIONAL SOURCES" : "可选读取项"))
            try page.press("history.antigravity")
            guard case .confirmation(let confirmation) = entry.controller.phase else { return XCTFail("Missing history request") }
            XCTAssertEqual(confirmation.intent.allowIDs, [history.scope])
            try page.press("cancel.antigravity")
            let count = await client.grantCount()
            XCTAssertEqual(count, 0)
        }
    }

    @MainActor func testHiddenSubscriptionPausesOnlyQuotaAndRestoreReturnsItsCell() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let (manager, entry, _) = try await Self.manager(.allowed, language: language, directory: root)
            entry.acceptedFacts(try Self.facts([("codex.runtime_usage", "runtime_rpc", "allowed", false),
                                                ("codex.local_history", "local_log", "allowed", false)]))
            let data = try JSONSerialization.data(withJSONObject: Self.capture("WireRowsSnapshot.json"))
            entry.controller.receiveAcceptedRows(try WireDecoder.decode(WireRowsSnapshot.self, from: data))
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            let id = "0000000000000011"
            let tooltip = language == .english
                ? "Show in the Quota Bar and Deck; switching off pauses quota reading"
                : "在额度条和完整面板显示；关掉后停止读取额度"
            func checkCells(hidden: Bool) throws {
                let toggle = try XCTUnwrap(page.find("subscriptions.visible." + id) as? NSSwitch)
                XCTAssertEqual(toggle.toolTip, tooltip)
                XCTAssertEqual(toggle.state, hidden ? .off : .on)
                let synced = ["●", language == .english ? "Synced" : "已同步"]
                for part in ["quota", "history"] {
                    let cell = try XCTUnwrap(page.find("subscriptions.cap." + part + "." + id) as? NSStackView)
                    let words = cell.arrangedSubviews.compactMap { ($0 as? NSTextField)?.stringValue }
                    XCTAssertEqual(words, hidden && part == "quota" ? ["—"] : synced, part)
                    if hidden && part == "quota" {
                        let paused = language == .english ? "Hidden · quota reading paused" : "已隐藏 · 已停止读取额度"
                        XCTAssertEqual(cell.toolTip, paused)
                        XCTAssertEqual(cell.accessibilityLabel(), paused)
                    }
                }
            }
            try checkCells(hidden: false)
            try page.press("details." + id)
            try page.press("dismiss." + id)
            try await page.wait { page.find("subscriptions.restore." + id) != nil }
            try checkCells(hidden: true)
            try page.press("restore." + id)
            try await page.wait { (page.find("subscriptions.visible." + id) as? NSSwitch)?.state == .on }
            try checkCells(hidden: false)
        }
    }

    @MainActor func testHiddenReadingProblemShowsTheSameQuotaAndUsageInExpandedDetails() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let (manager, entry, _) = try await Self.manager(.allowed, language: language, directory: root)
            entry.acceptedFacts(try Self.facts([("codex.runtime_usage", "runtime_rpc", "allowed", false),
                                                ("codex.local_history", "local_log", "allowed", false)]))
            let data = try JSONSerialization.data(withJSONObject: Self.capture("WireRowsSnapshot.json"))
            entry.controller.receiveAcceptedRows(try WireDecoder.decode(WireRowsSnapshot.self, from: data))
            let id = "0000000000000011"
            var context = manager.editor.context
            let cause = ReaderCause.words("not_signed_in", tool: "codex")
            context.subscriptions = [.init(id: id, name: .init("Codex", "Codex"), source: .unavailable,
                                           cause: cause, tool: "codex", readRoute: .runtimeRpc)]
            manager.editor.update(context: context)
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            let quotaID = "subscriptions.cap.quota." + id
            let quota = try XCTUnwrap(page.find(quotaID) as? NSStackView)
            XCTAssertEqual((quota.arrangedSubviews.last as? NSTextField)?.stringValue, language == .english ? "Can't read" : "读不到")
            try await manager.editor.commit(SettingsB21Edit.visible(id, false))
            try await page.wait { page.find("subscriptions.restore." + id) != nil }
            try page.press("details." + id)
            let details = try XCTUnwrap(page.find("subscriptions.detailsBlock." + id) as? NSStackView)
            let lines = details.arrangedSubviews.compactMap { ($0 as? NSTextField)?.stringValue }
            for part in [ReaderCapability.quota, .history] {
                let cell = try XCTUnwrap(page.find("subscriptions.cap." + part.rawValue + "." + id) as? NSStackView)
                let word = try XCTUnwrap(cell.arrangedSubviews.last as? NSTextField).stringValue
                let expected = part == .quota ? "—" : (language == .english ? "Synced" : "已同步")
                XCTAssertEqual(word, expected)
                XCTAssertTrue(lines.contains(part.title.value(language) + " · " + word), "\(lines)")
            }
            XCTAssertNil(page.find("subscriptions.diagnosis." + id))
            XCTAssertFalse(try page.words(id).contains(cause.reason.value(language)))
        }
    }

    @MainActor func testPageShowsOneRetryForNetworkFailureAndKeepsHiddenRowsInOrder() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let (manager, entry, _) = try await Self.manager(.allowed, language: language, directory: root)
            let id = "0000000000000011"
            var context = manager.editor.context
            context.subscriptions = [.init(id: id, name: .init("Codex", "Codex"), plan: "Pro", source: .unavailable,
                                           cause: .words("network", tool: "codex"), tool: "codex", readRoute: .runtimeRpc),
                                     .init(id: "claude", name: .init("Claude Code", "Claude Code"), source: .fresh, tool: "claude")]
            manager.editor.update(context: context)
            entry.controller.onRetryTool = { _ in }
            let page = try SubscriptionPage(manager, entry: entry)
            defer { page.close() }
            let status = try XCTUnwrap(page.find("subscriptions.status." + id) as? NSTextField)
            let reason = status.stringValue
            XCTAssertFalse(reason.isEmpty)
            let plan = try XCTUnwrap(page.find("subscriptions.plan." + id))
            func edge(_ view: NSView) throws -> CGFloat {
                try XCTUnwrap(view.superview).convert(view.alignmentRect(forFrame: view.frame), to: nil).minX
            }
            XCTAssertEqual(try edge(status), try edge(plan), accuracy: 1, "the reason starts under the name")
            let retry = try page.button("fix." + id)
            XCTAssertNil(page.find("subscriptions.retry." + id))
            XCTAssertNil(page.find("subscriptions.fix.claude"))
            XCTAssertNil(page.find("subscriptions.retry.claude"))
            XCTAssertNil(page.find("subscriptions.status.claude"))
            XCTAssertGreaterThanOrEqual(retry.bounds.width + 0.5, retry.fittingSize.width, retry.title)
            XCTAssertGreaterThanOrEqual(retry.bounds.width, retry.attributedTitle.size().width, retry.title)
            try page.press("fix." + id)
            entry.controller.setRetryNotice(.unanswered, tool: "codex")
            let words = try page.words(id)
            XCTAssertTrue(words.contains(reason))
            XCTAssertTrue(words.contains(RetryNotice.unanswered.short.value(language)))
            XCTAssertTrue(words.contains("Pro"))
            // Rendering the retry replaces the row. Let the wrapping label invalidate its
            // intrinsic height at the new width before measuring the resulting stack.
            try await page.wait {
                page.window.contentView?.layoutSubtreeIfNeeded()
                guard let label = page.find("subscriptions.notice." + id) as? NSTextField else { return false }
                return label.bounds.width > 0 && label.bounds.height > 0
                    && abs(label.preferredMaxLayoutWidth - label.bounds.width) <= 0.5
            }
            page.window.contentView?.layoutSubtreeIfNeeded()
            let notice = try XCTUnwrap(page.find("subscriptions.notice." + id))
            let row = try XCTUnwrap(page.find("subscriptions.row." + id))
            let noticeBox = notice.convert(notice.bounds, to: row)
            XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(noticeBox), "\(noticeBox) in \(row.bounds)")
            let wrapped = try XCTUnwrap(page.find("subscriptions.status." + id) as? NSTextField)
            let reasonBox = wrapped.convert(wrapped.bounds, to: row)
            XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(reasonBox), "\(reasonBox) in \(row.bounds)")
            let needed = try XCTUnwrap(wrapped.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: wrapped.bounds.width, height: 10_000))
            XCTAssertGreaterThanOrEqual(wrapped.bounds.height + 0.5, needed.height)
            let other = try XCTUnwrap(page.find("subscriptions.row.claude"))
            let first = row.convert(row.bounds, to: page.window.contentView).midY
            let second = other.convert(other.bounds, to: page.window.contentView).midY
            XCTAssertNotEqual(first, second)
            try page.press("details." + id)
            XCTAssertNil(page.find("subscriptions.retry." + id))
            try page.press("dismiss." + id)
            try await page.wait { manager.editor.snapshot?.preferences.subscriptions.hiddenIDs.contains(id) == true }
            XCTAssertEqual((page.find("subscriptions.visible." + id) as? NSSwitch)?.state, .off)
            XCTAssertNil(page.find("subscriptions.notice." + id))
            XCTAssertNil(page.find("subscriptions.retry." + id))
            page.window.contentView?.layoutSubtreeIfNeeded()
            let paused = try XCTUnwrap(page.find("subscriptions.status." + id) as? NSTextField)
            XCTAssertEqual(paused.stringValue, language == .english ? "Hidden · quota reading paused" : "已隐藏 · 已停止读取额度")
            let size = try XCTUnwrap(paused.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: paused.bounds.width, height: 10_000))
            XCTAssertGreaterThanOrEqual(paused.bounds.height + 0.5, size.height)
            let hidden = try XCTUnwrap(page.find("subscriptions.row." + id))
            let neighbour = try XCTUnwrap(page.find("subscriptions.row.claude"))
            XCTAssertEqual(hidden.convert(hidden.bounds, to: page.window.contentView).midY <
                           neighbour.convert(neighbour.bounds, to: page.window.contentView).midY, first < second)
            try page.press("restore." + id)
            try await page.wait { manager.editor.snapshot?.preferences.subscriptions.hiddenIDs.isEmpty == true }
            XCTAssertEqual((page.find("subscriptions.visible." + id) as? NSSwitch)?.state, .on)
            XCTAssertNil(page.find("subscriptions.restore." + id))
            XCTAssertEqual((page.find("subscriptions.status." + id) as? NSTextField)?.stringValue, reason)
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

    @MainActor func testFirstRunReconnectsOnlyTheDisclosedPathAfterRemoval() async throws {
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        try await page.editor.commit(TESurfaceEdit.removedSubscription("codex", true))
        entry.acceptedFacts(try Self.facts([("codex.runtime_usage", "runtime_rpc", "denied", false),
                                            ("codex.account_usage.saved_login", "saved_login_api", "denied", true)]))
        let offer = try row("codex", page)
        XCTAssertEqual(offer.status, "waiting")
        XCTAssertTrue(offer.asks)
        page.perform(tool: "codex", action: "allow", window: NSWindow())
        var grants: [WireConsentGrantParams] = []
        for _ in 0..<300 where grants.isEmpty { try await Task.sleep(for: .milliseconds(10)); grants = await client.grants }
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
        XCTAssertNil(page.editor.snapshot?.preferences.te.removedSubscriptions)
    }

    /// #4078: adding a removed subscription again changes nothing when the grant is refused or never sent.
    @MainActor func testARefusedReAddKeepsTheSubscriptionRemoved() async throws {
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for error in [refused, nil] as [EngineClientError?] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            var ready = true
            let (panel, entry, client) = try await Self.manager(.denied, error: error, directory: root, ready: { ready })
            panel.announce = { _, _ in }
            try await panel.editor.commit(TESurfaceEdit.removedSubscription("codex", true))
            let window = Self.window()
            defer { window.close() }
            let prompt = try XCTUnwrap(entry.controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))
            // Without an engine to take it, the grant is not sent at all.
            ready = error != nil
            await panel.confirm(prompt.id, rowID: "0000000000000011", window: window)
            ready = true
            let calls = await client.grantCount()
            XCTAssertEqual(calls, error == nil ? 0 : 1)
            XCTAssertEqual(panel.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
            XCTAssertEqual(try Self.row(panel)["attached"] as? Bool, false)
            // The row keeps the answer and Allow, and offers nothing of a listed subscription.
            let actions = try XCTUnwrap(Self.row(panel)["actions"] as? [String])
            XCTAssertTrue(actions.contains("allow"))
            for listed in ["dismiss", "move", "alias"] { XCTAssertFalse(actions.contains(listed), listed) }
            let notice = try XCTUnwrap(Self.row(panel)["notice"] as? String)
            XCTAssertEqual(notice, "Reading was not allowed. Try again.")
            // The Settings pane shows the same, with nothing opened or revealed by hand.
            let page = try SubscriptionPage(panel, entry: entry)
            defer { page.close() }
            let id = "0000000000000011"
            XCTAssertTrue(try page.words(id).contains(notice))
            XCTAssertNotNil(page.find("subscriptions.allow." + id))
            for listed in ["visible.", "drag.", "dismiss."] { XCTAssertNil(page.find("subscriptions." + listed + id), listed) }
            let (restarted, _, _) = try await Self.manager(.denied, directory: root)
            XCTAssertEqual(try Self.row(restarted)["attached"] as? Bool, false)
        }
    }

    /// #4078: the same on the first-run page, whose one press clears the mark just before its grant.
    @MainActor func testARefusedFirstRunReAddKeepsTheSubscriptionRemoved() async throws {
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        try await page.editor.commit(TESurfaceEdit.removedSubscription("codex", true))
        entry.acceptedFacts(try Self.facts([("codex.runtime_usage", "runtime_rpc", "denied", false),
                                            ("codex.account_usage.saved_login", "saved_login_api", "denied", true)]))
        await client.failGrants(.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")))
        page.perform(tool: "codex", action: "allow", window: NSWindow())
        var sent = 0
        for _ in 0..<300 where sent == 0 { try await Task.sleep(for: .milliseconds(10)); sent = await client.grants.count }
        XCTAssertEqual(sent, 1)
        for _ in 0..<300 where page.editor.snapshot?.preferences.te.removedSubscriptions == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(page.editor.snapshot?.preferences.te.removedSubscriptions, ["codex"])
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
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for (error, expected, expectedChecks) in [(refused, "Your choice was not saved. Try again.", 0),
                (.interrupted(.outcomeUnknown), "Not sure yet whether your choice was saved. Checking.", 1)] {
            let (panel, entry, client) = try await Self.manager(.unset, error: error, checkError: nil)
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
            let page = try SubscriptionPage(panel, entry: entry, windowForChecks: Self.window())
            defer { page.close() }
            page.preview.reveal("opencodego")
            try page.press("paths.opencodego")
            XCTAssertNotNil(page.find("scope.allow." + key))
            XCTAssertNotNil(page.find("scope.forget." + history.scope))
            try page.press("store-consent.opencodego")
            XCTAssertNotNil(page.find("subscriptions.confirm.opencodego"))
            XCTAssertTrue(try page.words("opencodego").contains("Read the quota with the key OpenCode saved"), "the question names the choice")
            try page.press("cancel.opencodego")
            let before = await client.grantCount()
            XCTAssertEqual(before, 0)
            try page.press("store-decline.opencodego")
            XCTAssertTrue(try page.words("opencodego").contains("Do not read the key OpenCode saved"), "the question names the choice")
            XCTAssertTrue(page.window.isKeyWindow)
            try page.press("confirm.opencodego")
            for _ in 0..<100 where spoken.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(try Self.row(panel)["notice"] as? String, expected)
            XCTAssertEqual(spoken, ["OpenCode Go. " + expected])
            if expectedChecks == 1 { try await page.wait { await client.checks == 1 } }
            let checks = await client.checks
            XCTAssertEqual(checks, expectedChecks)
            XCTAssertTrue(entry.controller.isReading(history.scope))
            let grants = await client.grantCount()
            XCTAssertEqual(grants, 1)
        }
    }

    /// A Settings host replaced while its rows look the same leaves buttons that reach the current host.
    @MainActor func testUnchangedRowsSendTheirActionsToTheCurrentHost() async throws {
        let (panel, entry, client) = try await Self.manager(.allowed)
        defer { client.finishInspection() }
        let page = try SubscriptionPage(panel, entry: entry, windowForChecks: Self.window())
        tearDownOnMain { page.close() }
        @MainActor final class Calls { var made: [String] = [] }
        let id = "0000000000000011", calls = Calls()
        page.preview.reveal(id)
        func host(_ name: String) {
            entry.view.setManagement([id: .init(tool: id, details: ["same"], actions: ["cancel"], notice: nil, needsInspection: false,
                                                removed: false, pending: false, request: nil) { action, _ in calls.made.append(name + " " + action) }])
        }
        host("former")
        let shown = try page.button("cancel." + id)
        host("current")
        XCTAssertTrue(try page.button("cancel." + id) === shown, "the same rows are not drawn again")
        try page.press("cancel." + id)
        XCTAssertEqual(calls.made, ["current cancel"])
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
                                 cause: .words("never_read", tool: tool, lastCause: lastCause), tool: tool)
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
        let page = try SubscriptionPage(panel, entry: entry)
        tearDownOnMain { page.close() }
        XCTAssertTrue(try page.words("codex").contains("Not running; will send"))
        XCTAssertNil(page.find("subscriptions.retry.codex"))
        XCTAssertNil(page.find("subscriptions.status.codex"))
        entry.controller.setRetryNotice(nil, tool: "codex")
        XCTAssertNil(page.find("subscriptions.row.codex"))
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
                                       cause: .words("timeout", tool: tool), tool: tool, observedAt: Date().addingTimeInterval(-3600))]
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
            let page = try SubscriptionPage(panel, entry: entry)
            defer { page.close() }
            try page.press("fix." + tool)
            page.preview.reveal(tool)
            XCTAssertTrue(try page.words(tool).contains(answer.short.value(language)))
            let time = try XCTUnwrap(row()["last"] as? String)
            XCTAssertTrue(try page.words(tool).contains((language == .english ? "Last read " : "上次读到 ") + time))
            XCTAssertEqual(try row()["notice"] as? String, answer.short.value(language))
            let cause = try XCTUnwrap(context.subscriptions.first?.cause)
            XCTAssertEqual(try row()["reasonLabel"] as? String, cause.reason.value(language))
            XCTAssertEqual(try row()["reasonStep"] as? String, cause.stepBesideReason?.value(language))
            XCTAssertEqual(try row()["reasonClass"] as? String, cause.kind?.rawValue)
            XCTAssertFalse(try XCTUnwrap(row()["last"] as? String).isEmpty)
            try await editor.store.update { $0.subscriptions.hiddenIDs = [tool] }
            await editor.reload()
            XCTAssertNil(try row()["notice"])
            XCTAssertNil(page.find("subscriptions.notice." + tool))
            XCTAssertFalse(try page.words(tool).contains(where: { $0.contains(time) }))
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
                XCTAssertTrue(body.contains(page + " › " + TESubscriptionsSection.addKeyTitle(chinese: chinese)), body)
                XCTAssertTrue(body.contains(pauses), body)
            }
        }
    }

    private actor PageClient: EngineClient {
        nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
        private(set) var grants: [WireConsentGrantParams] = []
        private var held = false, waiting: CheckedContinuation<Void, Never>?
        private var failure: EngineClientError?
        func failGrants(_ error: EngineClientError?) { failure = error }
        func holdGrants() { held = true }
        func answerGrant() { held = false; waiting?.resume(); waiting = nil }
        func start() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func retry() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func stop() async {}
        func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
            grants.append(request)
            if held { await withCheckedContinuation { waiting = $0 } }
            if let failure { throw failure }
            return .init(requestID: .string(request.requestId))
        }
        func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    }

    private typealias Path = (scope: String, route: String, state: String, defaultCheck: Bool)
    private static func capture(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/" + name)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
    private static func facts(_ paths: [Path]) throws -> WireConsentFacts {
        var object = try capture("WireConsentFacts.json")
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = paths.map { path -> [String: Any] in
            var scope = base
            scope["scope"] = path.scope; scope["tool"] = String(path.scope.prefix { $0 != "." }); scope["route"] = path.route
            scope["state"] = path.state; scope["detected"] = true; scope["retired"] = false
            scope["defaultCheck"] = path.defaultCheck; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        object["readerRoutes"] = [[String: Any]]()
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    /// The first-run page over an engine that can take a grant.
    @MainActor private func firstRunPage(_ client: PageClient) async throws -> (TEManagedSubscriptions, ScopeConsentEntry) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-first-run-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        await editor.reload()
        let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
        })
        return (TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true), entry)
    }
    @MainActor private func row(_ id: String, _ page: TEManagedSubscriptions) throws -> (status: String?, consent: String?, asks: Bool) {
        let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
        let row = try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)
        return (row["status"] as? String, row["quotaConsent"] as? String, try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
    }

    /// #2976: on the first-run page each tool waits for its own consent, also one whose local history is read already, and
    /// one press sends one grant with that tool's one disclosed path. While that grant is on its way the other tool still
    /// waits for consent: only its key is away.
    @MainActor func testOnTheFirstRunPageOneAllowIsOneToolsOnePath() async throws {
        func paths(codex: String) -> [Path] {
            [("codex.local_history", "local_log", "allowed", false), ("codex.runtime_usage", "runtime_rpc", codex, false),
             ("cursor.account_usage.saved_login", "saved_login_api", "unset", false), ("kiro.runtime_usage", "runtime_rpc", "allowed", false),
             ("gemini.local_history", "local_log", "unset", false)]
        }
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        entry.controller.receiveAcceptedFacts(try Self.facts(paths(codex: "unset")))
        for (id, status, consent, asks) in [("codex", "waiting", "ask", true), ("cursor", "waiting", "ask", true),
                                            ("kiro", "reading", "allowed", false), ("gemini", "waiting", "none", false)] {
            let shown = try row(id, page)
            XCTAssertEqual(shown.status, status, id); XCTAssertEqual(shown.consent, consent, id); XCTAssertEqual(shown.asks, asks, id)
        }
        let before = await client.grants
        XCTAssertTrue(before.isEmpty, "opening the page allows nothing")
        await client.holdGrants()
        page.perform(tool: "codex", action: "allow", window: NSWindow())
        var grants: [WireConsentGrantParams] = []
        for _ in 0..<300 where grants.isEmpty { try await Task.sleep(for: .milliseconds(10)); grants = await client.grants }
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
        XCTAssertEqual(grants.first?.deny ?? [], [])
        for id in ["codex", "cursor"] {
            let held = try row(id, page)
            XCTAssertEqual(held.status, "waiting", id); XCTAssertEqual(held.consent, "ask", id)
            XCTAssertFalse(held.asks, "\(id): no second grant while the first is on its way")
        }
        await client.answerGrant()
        entry.controller.receiveAcceptedFacts(try Self.facts(paths(codex: "allowed")))
        for _ in 0..<300 where !entry.controller.canMutate { try await Task.sleep(for: .milliseconds(10)) }
        let codex = try row("codex", page), cursor = try row("cursor", page)
        XCTAssertEqual(codex.status, "reading"); XCTAssertEqual(codex.consent, "allowed")
        XCTAssertEqual(cursor.status, "waiting"); XCTAssertTrue(cursor.asks)
    }

    @MainActor func testFirstRunAllowCannotFollowARestartToAnotherPath() async throws {
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        entry.acceptedFacts(try Self.facts([("kimi.account_usage.saved_login", "saved_login_api", "unset", false)]))
        XCTAssertTrue(try row("kimi", page).asks)
        page.perform(tool: "kimi", action: "allow", window: NSWindow())
        // Replace the offer on the same main-actor turn, before the grant task starts.
        entry.clearPrivateViews()
        entry.acceptedFacts(try Self.facts([("kimi.account_usage.api_key", "api_key_api", "unset", true)]))
        for _ in 0..<300 where !entry.controller.isQuotaNotSaved("kimi") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(entry.controller.isQuotaNotSaved("kimi"))
        XCTAssertTrue(try row("kimi", page).asks)
        let grants = await client.grants
        XCTAssertTrue(grants.isEmpty)
    }

    /// #2976: a press on "Allow reading" that the engine refuses is said on that tool's row, and only there, until a press
    /// is saved.
    @MainActor func testARefusedAllowIsSaidOnItsRowUntilOneIsSaved() async throws {
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        entry.controller.receiveAcceptedFacts(try Self.facts([("claude.account_usage.saved_login", "saved_login_api", "unset", false),
                                                              ("codex.runtime_usage", "runtime_rpc", "unset", false)]))
        func notSaved(_ id: String) throws -> Bool {
            let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)["notSaved"] as? Bool ?? false
        }
        func press(_ count: Int) async throws {
            page.perform(tool: "claude", action: "allow", window: NSWindow())
            var sent = 0
            for _ in 0..<300 where sent < count { try await Task.sleep(for: .milliseconds(10)); sent = await client.grants.count }
            XCTAssertEqual(sent, count)
        }
        XCTAssertFalse(try notSaved("claude"))
        await client.failGrants(.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")))
        try await press(1)
        for _ in 0..<300 where try !notSaved("claude") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(try notSaved("claude")); XCTAssertFalse(try notSaved("codex"))
        XCTAssertTrue(try row("claude", page).asks, "the user can try again")
        await client.failGrants(nil)
        try await press(2)
        for _ in 0..<300 where try notSaved("claude") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(try notSaved("claude"))
    }

    /// #2976: a path that is on by default without a decision is not an allowed one. It offers its consent, and is called
    /// read only when the engine's rows say that it is.
    @MainActor func testAPathThatIsOnlyOnByDefaultStillOffersItsConsent() async throws {
        let (page, entry) = try await firstRunPage(PageClient())
        entry.controller.receiveAcceptedFacts(try Self.facts([("codex.local_history", "local_log", "unset", true),
                                                              ("codex.runtime_usage", "runtime_rpc", "unset", true)]))
        let early = try row("codex", page)
        XCTAssertEqual(early.status, "waiting"); XCTAssertEqual(early.consent, "ask"); XCTAssertTrue(early.asks)
        var object = try Self.capture("WireRowsSnapshot.json")
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        projection["rows"] = try XCTUnwrap(projection["rows"] as? [[String: Any]]).map { row -> [String: Any] in
            var row = row
            if row["id"] as? String == "codex" { row["consent"] = "implicit" }
            return row
        }
        object["projection"] = projection
        entry.controller.receiveAcceptedRows(try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object)))
        let read = try row("codex", page)
        XCTAssertEqual(read.status, "waiting"); XCTAssertEqual(read.consent, "default"); XCTAssertTrue(read.asks)
    }

    /// #2976: the first-run page has no other details to send the person to, so a tool it has no place for names none.
    /// The Subscriptions window keeps its sentence.
    @MainActor func testOnTheFirstRunPageAToolWithoutAPlaceNamesNone() async throws {
        let (firstRun, entry) = try await firstRunPage(PageClient())
        entry.controller.receiveAcceptedFacts(try Self.facts([("gemini.local_history", "local_log", "unset", false)]))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-no-place-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        await editor.reload()
        let window = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        func location(_ page: TEManagedSubscriptions) throws -> String {
            let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(tools.first { $0["id"] as? String == "gemini" }?["location"] as? String)
        }
        XCTAssertEqual(try location(firstRun), "")
        XCTAssertFalse(try location(window).isEmpty)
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

    /// #3958: permission alone does not establish that any usage was recorded.
    @MainActor func testLocalHistoryRequiresSavedUsage() throws {
        func scope(_ id: String, _ state: WireConsentState, kept: Bool? = nil) throws -> WireConsentScope {
            try WireConsentScope(scope: id, tool: "codex", route: .localLog, detected: true, retired: false, state: state,
                                 defaultCheck: false, cleanupPending: false, historyKept: kept)
        }
        let allowed = try scope("codex.local_history", .allowed)
        let recorded = try scope("codex.local_history", .allowed, kept: true)
        let neverAllowed = try scope("codex.local_history", .unset)
        let erased = try scope("codex.local_history", .denied)
        let kept = try scope("codex.local_history", .denied, kept: true)
        let quota = try scope("codex.runtime_usage", .allowed)
        let has = { (scopes: [WireConsentScope]) in
            TEManagedSubscriptions.hasLocalHistory(scopes)
        }
        XCTAssertFalse(has([quota, allowed]))
        XCTAssertTrue(has([quota, recorded]))
        XCTAssertTrue(has([quota, kept]))
        XCTAssertFalse(has([quota, neverAllowed]))
        XCTAssertFalse(has([quota, erased]))
        XCTAssertFalse(has([quota]), "a key account has no local history path")
    }
}
