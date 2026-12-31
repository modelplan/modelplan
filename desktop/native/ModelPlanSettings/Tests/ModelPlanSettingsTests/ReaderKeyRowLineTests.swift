// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// D90 manual key on the Settings tool row, against main's #954 OpenCode Go key line.
/// GLMREV 795 Q2 / DESIGN (terra) @6fa8c82e: a saved key with reading off must not say "no key found".
/// #954 consistency: with the key entry on the row, OpenCode Go shows one line (pointing to the entry), not two.
@MainActor final class ReaderKeyRowLineTests: XCTestCase {
    private typealias Path = (scope: String, tool: String, route: String, state: String, detected: Bool, defaultCheck: Bool)
    @MainActor private final class StoredKeyBackend: ReaderKeyBackend {
        let present: Bool
        init(present: Bool) { self.present = present }
        func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { .init(present: present, region: present && provider == .zai ? .global : nil) }
        func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: .init(present: present, region: nil)) }
        func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: .init(present: present, region: nil)) }
        func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply { .init(outcome: .failed, status: .init(present: present, region: nil)) }
        func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: .init(present: present, region: nil)) }
        func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { false }
        func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { false }
        func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
    }
    /// A key saved in an earlier session that Remove takes away, as the engine's reader_key does.
    @MainActor private final class RemovableKeyBackend: ReaderKeyBackend {
        private var present: Bool
        init(present: Bool) { self.present = present }
        private var now: ReaderKeyStatus { .init(present: present, region: nil) }
        func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { now }
        func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: now) }
        func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: now) }
        func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply { present = false; return .init(outcome: .removed, status: now) }
        func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { .init(outcome: .failed, status: now) }
        func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { false }
        func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { false }
        func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
    }
    private func controller() -> ScopeConsentController {
        ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        }))
    }
    private func captures(_ name: String) throws -> URL {
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures/" + name).path) { root.deleteLastPathComponent() }
        return root.appendingPathComponent("schema/app-cli/captures/" + name)
    }
    private func facts(_ paths: [Path]) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures("WireConsentFacts.json"))) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = paths.map { path -> [String: Any] in
            var value = base
            value["scope"] = path.scope; value["tool"] = path.tool; value["route"] = path.route; value["state"] = path.state
            value["detected"] = path.detected; value["retired"] = false; value["defaultCheck"] = path.defaultCheck; value["cleanupPending"] = false
            value.removeValue(forKey: "keychain"); value.removeValue(forKey: "disabledReason")
            return value
        }
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    private func keyMissingRows() throws -> WireRowsSnapshot {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["id"] = "opencodego"; row["vendorKey"] = "opencodego"; row["name"] = ["en": "OpenCode Go", "zh": "OpenCode Go"]
        row["kind"] = "tool"; row["state"] = "needs_action"; row["consent"] = "implicit"; row["surfaces"] = ["menu", "settings"]
        row["accounts"] = [[String: Any]]()
        row["reason"] = ["code": "key_missing", "text": ["en": "engine text", "zh": "engine text"]]
        row["expiresAt"] = "2099-01-01T00:00:00Z"; row.removeValue(forKey: "stateAfterExpiry"); row.removeValue(forKey: "nextStep")
        projection["rows"] = [row]; json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }
    private func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { views($0) } }
    private func text(_ root: NSView, _ id: String) -> String? {
        (views(root).first { $0.accessibilityIdentifier() == id } as? NSTextField)?.stringValue
    }
    private func loadEntry(_ root: NSView, _ provider: String) async throws {
        let entry = try XCTUnwrap(views(root).first { $0.accessibilityIdentifier() == "readerkey." + provider } as? ReaderKeyEntryView)
        await entry.entry.load()
    }

    func testASavedKeyWithReadingOffDoesNotSayNoKeyWasFound() async throws {
        for present in [false, true] {
            let controller = controller()
            controller.receiveAcceptedFacts(try facts([("zai.account_usage.api_key", "zai", "api_key_api", "denied", true, true)]))
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            view.readerKeys = StoredKeyBackend(present: present)
            try await loadEntry(view, "zai")
            let line = try XCTUnwrap(text(view, "scope.settings.nokey.zai"), "present=\(present)")
            if present {
                XCTAssertTrue(line.hasPrefix("A key is saved, but reading ZCode / GLM is off"), line)
            } else {
                XCTAssertTrue(line.hasPrefix("No GLM key found"), line)
            }
        }
    }

    /// macrev2-804-1 / GLMREV 804 Q1-Q2 / DESIGN SET-9-41: in the production rows layout (the Settings window always
    /// pushes a rows context) "Add key" opens a real key entry on the tool's own row; a saved key keeps it there.
    /// The row keeps #954's OpenCode Go line (OPENCODE_API_KEY).
    func testRowsLayoutAddKeyMountsTheEntryOnTheRow() async throws {
        for present in [false, true] {
            let controller = controller()
            controller.receiveAcceptedFacts(try facts([
                ("opencodego.local_history", "opencodego", "local_log", "denied", true, true),
                ("opencodego.account_usage.api_key", "opencodego", "api_key_api", "denied", true, true),
            ]))
            controller.receiveAcceptedRows(try keyMissingRows())
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            view.readerKeys = StoredKeyBackend(present: present)
            view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: true))
            // The row asks for the entry once (loading its saved state); a saved key re-renders the row with it.
            if let entry = views(view).first(where: { $0.accessibilityIdentifier() == "readerkey.opencodego" }) as? ReaderKeyEntryView {
                await entry.entry.load()
            } else {
                try await Task.sleep(for: .milliseconds(50))
                if present { // the saved key draws the row again from its own job (#4477)
                    try await waitForState { views(view).contains { $0.accessibilityIdentifier() == "readerkey.opencodego.field" } }
                }
            }
            let status = try XCTUnwrap(text(view, "subscriptions.status.opencodego"), "present=\(present)")
            XCTAssertTrue(status.contains("OPENCODE_API_KEY"), status)
            let fix = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix.opencodego" } as? NSButton)
            XCTAssertEqual(fix.title, "Add key"); XCTAssertTrue(fix.isEnabled)
            let row = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.row.opencodego" })
            func field() -> NSView? { views(row).first { $0.accessibilityIdentifier() == "readerkey.opencodego.field" } }
            if present {
                XCTAssertNotNil(field(), "a saved key keeps Test and Remove on the row")
            } else {
                XCTAssertNil(field(), "closed until Add key is pressed")
                // The view is offscreen (no orderFront in these tests), and ConnectionButton.pressed ignores clicks without a
                // visible window by design; run the button's own action, as the normal-entry tests do.
                let connection = try XCTUnwrap(fix as? ConnectionButton, "the fix is the production ConnectionButton")
                try XCTUnwrap(connection.invoke, "the fix has its production action")()
                let reopened = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.row.opencodego" })
                XCTAssertNotNil(views(reopened).first { $0.accessibilityIdentifier() == "readerkey.opencodego.field" } as? NSSecureTextField,
                                "Add key mounts the secure field on the row")
            }
        }
    }

    func testOpenCodeGoKeyMissingShowsOneLineThatPointsToTheEntry() async throws {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts([
            ("opencodego.local_history", "opencodego", "local_log", "unset", true, true),
            ("opencodego.account_usage.api_key", "opencodego", "api_key_api", "unset", true, true),
        ]))
        controller.receiveAcceptedRows(try keyMissingRows())
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        view.readerKeys = StoredKeyBackend(present: false)
        try await loadEntry(view, "opencodego")
        let status = try XCTUnwrap(text(view, "scope.settings.status.opencodego"))
        XCTAssertTrue(status.hasPrefix("An OpenCode Go key was found in OpenCode"), status)
        XCTAssertTrue(status.contains("OPENCODE_API_KEY") && status.contains("add it below"), status)
        XCTAssertNil(text(view, "scope.settings.nokey.opencodego"), "#954's key line already says why; no second no-key line")
        // Without the entry (no reader_key engine), #954's line is unchanged.
        let tool = try XCTUnwrap(controller.settingsTools.first { $0.tool == "opencodego" })
        XCTAssertFalse(try XCTUnwrap(SettingsScopeConsentView.keyMissingLine(tool)).english.contains("below"))
    }

    /// The Settings page with an undetected DeepSeek and no saved choice, its subscription rows pushed as the window does.
    private func deepSeekPage(keySaved: Bool, subscriptions: [SettingsSubscription] = []) throws -> SettingsScopeConsentView {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts([("deepseek.account_usage.api_key", "deepseek", "api_key_api", "unset", false, false)]))
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        view.readerKeys = RemovableKeyBackend(present: keySaved)
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id),
                                                         hiddenIDs: [], canSave: true))
        return view
    }
    private func element(_ root: NSView, _ id: String) -> NSView? { views(root).first { $0.accessibilityIdentifier() == id } }
    /// The buttons ignore clicks without a visible window by design; this runs the button's own action.
    private func press(_ root: NSView, _ id: String) throws {
        let button = try XCTUnwrap(element(root, id) as? ConnectionButton, id)
        try XCTUnwrap(button.invoke, id)()
    }

    func testHostedAddOffersDeepSeekKeyOnTheFirstPress() throws {
        let view = try deepSeekPage(keySaved: false)
        view.look = PlainHostedLook()
        view.setManagement(["deepseek": .init(tool: "deepseek", details: [], actions: ["key", "paths"], notice: nil,
                                              needsInspection: false, removed: false, pending: false, request: nil,
                                              perform: { _, _ in })])
        XCTAssertNil(element(view, "subscriptions.row.deepseek"))
        view.toggleAvailableTools()
        let row = try XCTUnwrap(element(view, "subscriptions.row.deepseek"))
        XCTAssertEqual(text(row, "subscriptions.status.deepseek"), "No API key in use")
        let add = try XCTUnwrap(element(row, "subscriptions.fix.deepseek") as? NSButton)
        XCTAssertEqual(add.title, "Add key")
        XCTAssertTrue(add.isEnabled)
        try press(row, "subscriptions.fix.deepseek")
        XCTAssertNotNil(element(view, "readerkey.deepseek.field"))
        XCTAssertNil(element(view, "subscriptions.fix.deepseek"))
    }

    func testHostedDeepSeekRowContainsTheWrappedSaveResult() async throws {
        let view = try deepSeekPage(keySaved: true)
        view.look = PlainHostedLook()
        view.toggleAvailableTools()
        if element(view, "readerkey.deepseek") == nil { try press(view, "subscriptions.fix.deepseek") }
        try await loadEntry(view, "deepseek")
        // Give the field room for its 280 points but force the English result to wrap.
        // As in the hosted pane, leave the stack free to grow vertically.
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 350, height: 900), styleMask: .titled,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let host = try XCTUnwrap(window.contentView)
        view.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(view)
        NSLayoutConstraint.activate([
            view.topAnchor.constraint(equalTo: host.topAnchor),
            view.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            view.widthAnchor.constraint(equalTo: host.widthAnchor),
        ])
        let row = try XCTUnwrap(element(view, "subscriptions.row.deepseek"))
        let entry = try XCTUnwrap(element(row, "readerkey.deepseek") as? ReaderKeyEntryView)
        entry.entry.setTyped("synthetic")
        host.layoutSubtreeIfNeeded()
        let initialHeight = row.bounds.height
        await entry.entry.save()
        host.layoutSubtreeIfNeeded()
        host.layoutSubtreeIfNeeded()

        let result = try XCTUnwrap(element(entry, "readerkey.deepseek.result") as? NSTextField)
        XCTAssertFalse(result.isHidden)
        let box = result.convert(result.bounds, to: row)
        let cell = try XCTUnwrap(result.cell)
        let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: box.width, height: 10_000))
        let single = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: 10_000, height: 10_000))
        let geometry = "row \(row.bounds), entry \(entry.frame), result \(box), needed \(needed)"
        XCTAssertGreaterThan(needed.height, single.height, geometry)
        XCTAssertGreaterThanOrEqual(box.height + 0.5, needed.height, geometry)
        XCTAssertGreaterThan(row.bounds.height, initialHeight, geometry)
        XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(box), geometry)
    }

    /// #3404: DeepSeek's open key field is its "Add key", and without a key it has no reading, so the key is not
    /// "optional". The collapsed list names accounts beside tools.
    func testAnOpenAPIAccountKeyFieldIsTheOnlyAddKey() async throws {
        let view = try deepSeekPage(keySaved: false)
        try press(view, "subscriptions.notInstalled.toggle")
        XCTAssertEqual((element(view, "subscriptions.notInstalled.toggle") as? NSButton)?.title,
                       "Hide supported tools and accounts that are not set up")
        XCTAssertNil(element(view, "readerkey.deepseek.field"))
        try press(view, "subscriptions.fix.deepseek")
        let row = try XCTUnwrap(element(view, "subscriptions.row.deepseek"))
        XCTAssertNotNil(element(row, "readerkey.deepseek.field"))
        XCTAssertNil(element(row, "subscriptions.fix.deepseek"), "no link that repeats the open field")
        let said = views(row).compactMap { ($0 as? NSTextField)?.stringValue }
        XCTAssertTrue(said.contains("Add a key"), "\(said)")
        XCTAssertFalse(said.contains("Add a key (optional)"), "\(said)")
    }

    /// #3404: after Remove the key area stays on the row, also when the row then moves into the collapsed list,
    /// which opens for it once.
    func testRemoveLeavesKeyRemovedWhereItCanBeRead() async throws {
        let added = SettingsSubscription(id: "deepseek", name: .init("DeepSeek API", "DeepSeek API"), vendor: "deepseek",
                                         source: .fresh, tool: "deepseek")
        let view = try deepSeekPage(keySaved: true, subscriptions: [added])
        for _ in 0..<200 where element(view, "readerkey.deepseek") == nil { try await Task.sleep(for: .milliseconds(10)) }
        let entry = try XCTUnwrap(element(view, "readerkey.deepseek") as? ReaderKeyEntryView)
        await entry.entry.remove()
        XCTAssertEqual(text(view, "readerkey.deepseek.result"), "Key removed.", "still on the row once no key is saved")
        // The engine stops listing the account: the row moves to the list of what is not set up.
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: true))
        XCTAssertEqual(text(view, "readerkey.deepseek.result"), "Key removed.", "the list opened for this row")
        // Opened once; the user's own collapse stays.
        try press(view, "subscriptions.notInstalled.toggle")
        view.apply(language: .chinese)
        XCTAssertNil(element(view, "subscriptions.row.deepseek"))
    }

    func testRemovalNoteFollowsEachProviderIntoTheCollapsedList() async throws {
        for provider in ReaderKeyProvider.allCases {
            let tool = provider.rawValue
            let controller = controller()
            let scope = tool + ".account_usage.api_key"
            controller.receiveAcceptedFacts(try facts([(scope, tool, "api_key_api", "unset", false, false)]))
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            view.readerKeys = RemovableKeyBackend(present: true)
            let added = SettingsSubscription(id: tool, name: provider.title, vendor: tool, source: .fresh, tool: tool)
            view.setSubscriptionRows(.init(subscriptions: [added], orderedIDs: [tool], hiddenIDs: [], canSave: true))
            let entryID = "readerkey." + tool
            let rowID = "subscriptions.row." + tool
            // The status of the saved entry comes from the engine; the form has it once it was asked.
            for _ in 0..<200 where (element(view, entryID + ".save") as? NSButton)?.title != "Replace" { try await Task.sleep(for: .milliseconds(10)) }
            let entry = try XCTUnwrap(element(view, entryID) as? ReaderKeyEntryView, tool)
            // AppKit may detach the hidden result, but it must stay in the key area's arranged views.
            let result = try XCTUnwrap(entry.arrangedSubviews.first { $0.accessibilityIdentifier() == entryID + ".result" }, tool)
            await entry.entry.remove()
            let addedRow = try XCTUnwrap(element(view, rowID), tool)
            XCTAssertTrue(result.superview === entry, tool)
            XCTAssertTrue(element(addedRow, entryID + ".result") === result, tool)
            XCTAssertEqual(text(addedRow, entryID + ".result"), "Key removed.", tool)

            view.setSubscriptionRows(.init(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: true))
            let moved = try XCTUnwrap(element(view, rowID), tool)
            XCTAssertEqual(text(moved, entryID + ".result"), "Key removed.", tool)
            XCTAssertEqual(element(moved, entryID + ".field") != nil, provider.isAPIAccount, tool)
            let movedResult = try XCTUnwrap(element(moved, entryID + ".result"), tool)
            XCTAssertEqual(movedResult === result, provider.isAPIAccount, tool)
            XCTAssertTrue(result.superview === entry, tool)
            try press(view, "subscriptions.notInstalled.toggle")
            XCTAssertNil(element(view, rowID), tool)
            view.apply(language: .chinese)
            try press(view, "subscriptions.notInstalled.toggle")
            let reopened = try XCTUnwrap(element(view, rowID), tool)
            XCTAssertEqual(text(reopened, entryID + ".result"), "密钥已移除。", tool)
        }
    }

    /// #3404: "no longer detected" is said of a path with a saved choice; one nobody decided was never seen here.
    func testAnUndetectedPathWithoutASavedChoiceIsNotSaidToBeGone() throws {
        let gone = "This tool is no longer detected. Saved permissions can still be revoked or forgotten."
        for (state, onByDefault, expected) in [("unset", false, "Not detected on this Mac."), ("unset", true, "Not detected on this Mac."),
                                               ("denied", false, gone)] {
            let said = try pathWords([("deepseek.account_usage.api_key", "deepseek", "api_key_api", state, false, onByDefault)])
            XCTAssertTrue(said.contains(expected), "\(state): \(said)")
            XCTAssertEqual(said.contains(gone), state == "denied", "\(state): \(said)")
            // Nothing can be selected under "Not detected": only a saved choice keeps its status line.
            XCTAssertEqual(said.filter(isStatus).count, state == "denied" ? 1 : 0, "\(state) \(onByDefault): \(said)")
        }
    }

    /// #3404: a path with nothing to read beside a detected one keeps no status line; the detected one keeps its own.
    func testAPathWithNothingToReadAsksForNoChoice() throws {
        for onByDefault in [false, true] {
            let said = try pathWords([("opencodego.quota.api_key", "opencodego", "api_key_api", "unset", true, onByDefault),
                                      ("opencodego.quota.stored_key", "opencodego", "saved_login_api", "unset", false, onByDefault)])
            XCTAssertTrue(said.contains { $0.hasPrefix("Nothing to read on this path") }, "\(said)")
            XCTAssertEqual(said.filter(isStatus).count, 1, "\(onByDefault): \(said)")
        }
    }

    /// The keys of a saved-key scene: what the engine says of each, never a key.
    @MainActor private final class SceneKeyBackend: ReaderKeyBackend {
        private let keys: [String: ReaderKeyStatus]
        init(_ keys: [String: ReaderKeyStatus]) { self.keys = keys }
        private func now(_ provider: ReaderKeyProvider) -> ReaderKeyStatus { keys[provider.rawValue] ?? .init(present: false, region: nil) }
        private func refusal(_ provider: ReaderKeyProvider) -> ReaderKeyReply { .init(outcome: .failed, status: now(provider)) }
        func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { now(provider) }
        func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
        func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
        func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply { refusal(provider) }
        func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
        func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { false }
        func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { false }
        func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
    }

    /// What the engine sends for a profile with an older key file (desktop/tests/shared/saved-key-scenes.json, written by its
    /// own test), as the Settings page shows it.
    private func savedKeyPage(_ name: String, language: SettingsLanguage, rowsMode: Bool = true,
                              subscriptions: [SettingsSubscription] = []) throws
        -> (view: SettingsScopeConsentView, controller: ScopeConsentController, rows: WireRowsSnapshot) {
        let file = try captures("WireRowsSnapshot.json").deletingLastPathComponent()
            .appendingPathComponent("../../../desktop/tests/shared/saved-key-scenes.json").standardizedFileURL
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let scene = try XCTUnwrap((all["scenes"] as? [String: Any])?[name] as? [String: Any], name)
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        projection["rows"] = try XCTUnwrap(scene["rows"]); json["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(rows.projection.rows.count, ReaderKeyProvider.allCases.count, name)
        let controller = controller()
        controller.receiveAcceptedFacts(try WireDecoder.decode(WireConsentFacts.self,
            from: JSONSerialization.data(withJSONObject: XCTUnwrap(scene["consent"]))))
        controller.receiveAcceptedRows(rows)
        let view = SettingsScopeConsentView(controller: controller, language: language, compactTools: true)
        let keys = try XCTUnwrap(scene["keys"] as? [String: [String: Bool]], name)
        view.readerKeys = SceneKeyBackend(keys.mapValues { .init(present: $0["present"] == true, region: nil, refused: $0["refused"] == true,
                                                                              unusable: $0["unusable"] == true) })
        if rowsMode {
            view.setSubscriptionRows(.init(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id), hiddenIDs: [], canSave: true))
        }
        return (view, controller, rows)
    }

    /// #4291: with and without the environment variable, the row of every provider says that an older saved key waits and
    /// has the control that decides it. No line says that there is no key, or asks for the variable.
    func testAWaitingSavedKeySaysSoAndIsDecidedOnItsRow() throws {
        for scene in ["waits-no-variable", "waits-variable-set"] {
            for language in [SettingsLanguage.english, .chinese] {
                for provider in ReaderKeyProvider.allCases {
                    let tool = provider.rawValue
                    let (view, controller, rows) = try savedKeyPage(scene, language: language)
                    let step = try XCTUnwrap(rows.projection.rows.first { $0.id == tool }?.nextStep).text
                    XCTAssertEqual(text(view, "subscriptions.status." + tool), language == .english ? step.en : step.zh, "\(scene) \(tool)")
                    let fix = try XCTUnwrap(element(view, "subscriptions.fix." + tool) as? NSButton, "\(scene) \(tool)")
                    XCTAssertEqual(fix.title, language == .english ? "Allow API key…" : "授权 API 密钥…")
                    XCTAssertTrue(fix.isEnabled)
                    for said in views(view).compactMap({ ($0 as? NSTextField)?.stringValue }) {
                        XCTAssertFalse(said.contains("_API_KEY") || said.contains("key found") || said.contains("没有找到"), said)
                    }
                    try press(view, "subscriptions.fix." + tool)
                    guard case .confirmation(let asked) = controller.phase else { return XCTFail("\(tool): nothing is asked") }
                    XCTAssertEqual(asked.intent.allowIDs, [tool + ".account_usage.api_key"])
                }
            }
        }
    }

    /// The tool list without subscription rows says the same and has the same control.
    func testAWaitingSavedKeyInTheToolListIsNotAMissingKey() throws {
        for scene in ["waits-no-variable", "waits-variable-set"] {
            let (view, _, rows) = try savedKeyPage(scene, language: .english, rowsMode: false)
            for provider in ReaderKeyProvider.allCases {
                let tool = provider.rawValue
                let step = try XCTUnwrap(rows.projection.rows.first { $0.id == tool }?.nextStep).text
                XCTAssertNil(element(view, "scope.settings.nokey." + tool), tool)
                XCTAssertEqual(text(view, "scope.settings.savedKey." + tool), step.en, tool)
                XCTAssertEqual((element(view, "scope.settings.apiKey.allow." + tool) as? NSButton)?.isEnabled, true, tool)
            }
        }
    }

    /// The key path is not "on by default" while it is not read, and it is no dead end: its box can be ticked.
    func testTheKeyPathOfAWaitingKeyCanBeTicked() throws {
        for scene in ["waits-no-variable", "waits-variable-set"] {
            let (view, controller, _) = try savedKeyPage(scene, language: .english)
            view.setPathDetailsExpanded(true)
            let line = SettingsScopeConsentView.savedKeyPathLine.english
            // The engine may have looked into the file for GLM, so the line promises no more than that no quota is read.
            XCTAssertEqual(line, "An older saved key may be here. No quota is read with it until you allow this path.")
            XCTAssertEqual(views(view).filter { ($0 as? NSTextField)?.stringValue == line }.count, ReaderKeyProvider.allCases.count)
            for provider in ReaderKeyProvider.allCases {
                let path = provider.rawValue + ".account_usage.api_key"
                XCTAssertFalse(controller.isOnByDefault(path), path)
                XCTAssertEqual(SettingsScopeConsentView.pathStatus(controller, id: path, denied: false).english, line, path)
                let box = try XCTUnwrap(element(view, "scope.allow." + path) as? NSButton, path)
                XCTAssertTrue(box.isEnabled, path); XCTAssertEqual(box.state, .off, path)
            }
        }
    }

    /// The engine has not opened the file, so it cannot call the key present. The offer does not depend on that word.
    func testAnUnknownKeyIsStillOffered() throws {
        let (_, controller, _) = try savedKeyPage("waits-no-variable", language: .english)
        let path = ReaderKeyProvider.opencodego.rawValue + ".account_usage.api_key"
        let route = try XCTUnwrap(controller.facts?.readerRoutes?.first { $0.scope == path })
        XCTAssertEqual(route.presence, "unknown"); XCTAssertEqual(route.reason, "consent_required")
        XCTAssertEqual(controller.apiKeyOffer(forTool: ReaderKeyProvider.opencodego.rawValue)?.scope, path)
        let withoutRows = self.controller()
        withoutRows.receiveAcceptedFacts(try XCTUnwrap(controller.facts))
        XCTAssertEqual(withoutRows.apiKeyOffer(forTool: ReaderKeyProvider.opencodego.rawValue)?.scope, path)
    }

    /// An entry that holds no usable key stays on its row, which offers to replace or remove it.
    func testAnUnusableSavedEntryOffersReplaceAndRemove() async throws {
        let (view, _, rows) = try savedKeyPage("unusable-entry", language: .english)
        for provider in ReaderKeyProvider.allCases {
            let tool = provider.rawValue, entryID = "readerkey." + tool
            // The status of the saved entry comes from the engine; the form has it once it was asked.
            for _ in 0..<200 where (element(view, entryID + ".save") as? NSButton)?.title != "Replace" { try await Task.sleep(for: .milliseconds(10)) }
            let reason = try XCTUnwrap(rows.projection.rows.first { $0.id == tool }).reason
            XCTAssertEqual(reason.code, .savedKeyRefused, tool)
            XCTAssertEqual(text(view, "subscriptions.status." + tool), reason.text.en, tool)
            XCTAssertEqual((element(view, entryID + ".save") as? NSButton)?.title, "Replace", tool)
            XCTAssertEqual((element(view, entryID + ".remove") as? NSButton)?.isEnabled, true, tool)
            // It was never sent, so the form does not say what a provider would have answered.
            XCTAssertEqual(text(view, entryID + ".refused"), "The saved entry can't be used", tool)
        }
    }

    /// The window's closed row of an unusable entry has the button to its key form for every provider, and the open row the
    /// form with its line, Replace and Remove. An API account's open form stands for the button (#3404).
    func testEveryClosedRowOfAnUnusableEntryOffersToReplaceIt() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let english = language == .english
            let subscriptions = ReaderKeyProvider.allCases.map(\.rawValue).map { tool in
                SettingsSubscription(id: tool, name: SettingsScopeConsentView.toolName(tool), source: .unavailable,
                                     cause: .words("saved_key_refused", tool: tool), tool: tool)
            }
            let (view, _, _) = try savedKeyPage("unusable-entry", language: language, subscriptions: subscriptions)
            view.look = PlainHostedLook()
            for provider in ReaderKeyProvider.allCases {
                let tool = provider.rawValue, entryID = "readerkey." + tool
                try press(view, "subscriptions.details." + tool)
                for _ in 0..<200 where (element(view, entryID + ".remove") as? NSButton)?.isEnabled != true { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertEqual((element(view, entryID + ".remove") as? NSButton)?.isEnabled, true, tool)
                XCTAssertEqual((element(view, entryID + ".save") as? NSButton)?.title, english ? "Replace" : "更换", tool)
                XCTAssertEqual(text(view, entryID + ".refused"), english ? "The saved entry can't be used" : "已保存的条目无法使用", tool)
                XCTAssertEqual(element(view, "subscriptions.fix." + tool) == nil, provider.isAPIAccount, tool)
                // The state of the saved entry is known now, so the closed row is the one a user sees.
                try press(view, "subscriptions.details." + tool)
                XCTAssertNil(element(view, entryID), tool)
                let fix = try XCTUnwrap(element(view, "subscriptions.fix." + tool) as? NSButton, tool)
                XCTAssertEqual(fix.title, english ? "Replace key" : "更换密钥", tool)
                XCTAssertTrue(fix.isEnabled, tool)
            }
        }
    }

    private func isStatus(_ words: String) -> Bool {
        ["Not granted.", "On by default.", "Not being read right now", "Off. Turn it on"].contains { words.hasPrefix($0) }
    }
    private func pathWords(_ paths: [Path]) throws -> [String] {
        let controller = controller()
        controller.receiveAcceptedFacts(try facts(paths))
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        view.setPathDetailsExpanded(true)
        return views(view).compactMap { ($0 as? NSTextField)?.stringValue }
    }
}
