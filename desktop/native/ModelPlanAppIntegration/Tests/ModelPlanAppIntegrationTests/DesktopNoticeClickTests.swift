// SPDX-License-Identifier: MIT
import Foundation
import UserNotifications
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// An engine that can hold the first rows until the test releases them.
private actor NoticeClickEngine: EngineClient {
    let store: EngineStore, rows: WireRowsSnapshot
    let holdRows: Bool
    let scopes: [WireConsentScope]
    let context = EngineDeliveryContext(sessionID: "notice-click", floor: .init(storeEpoch: "notice-click", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot, holdRows: Bool = false, scopes: [WireConsentScope] = []) {
        self.store = store; self.rows = rows; self.holdRows = holdRows
        self.scopes = scopes
    }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "notice-click" }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context, scopes: scopes)
        if !holdRows { try await replaceRows(rows) }
        return context
    }
    func replaceRows(_ rows: WireRowsSnapshot) async throws {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("refresh")) }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// The full panel as the entry sees it.
@MainActor private final class NoticeClickDeck: EngineRowsConsoleSurface {
    var shows = 0
    private(set) var isShowing = false
    var onShowingChanged: (() -> Void)?
    func show() { shows += 1; isShowing = true }
    var isDetached = false
    var isAwayFromMark: Bool { isDetached }
    func setAttached(_ attached: Bool) {}
    func growFromGlance(_ frame: CGRect?) {}
    var deckFrame: CGRect?
    func goHome() {}
    var isClosing = false
    func render() {}
    func applySettings(_ value: SettingsApplication) {}
    func hide() { isShowing = false }
    func requestClose() { isShowing = false }
}

@MainActor private final class NoticeClickGlance: TEGlanceSurface {
    var shows = 0
    var onClosed: (() -> Void)?
    func show(origin: TEEntryOrigin, offersDeck: Bool, display: CGRect?) { shows += 1 }
    func close() {}
    func closeAtOnce() {}
    func handOffToDeck() {}
    func surfaceFollows() {}
}

@MainActor private final class NoticeClickSettings: SettingsWindowSurface {
    var panes: [String?] = []
    func prepare() async {}
    func show(paneID: String?) { panes.append(paneID) }
    func hide() {}
}

/// The account `HostPairedProjectionTests.rows` binds.
private let shownSubscription = "aaaaaaaaaaaaaaaa"

/// #3145: a click on a desktop notification opens the surface its form names. The delegate method only passes the
/// response's action identifier and `userInfo` to `receive`, which these checks call.
@MainActor final class DesktopNoticeClickTests: XCTestCase, NoticeClickJourney {
    /// The payload the app puts on the notification it delivers for a notice of this form.
    private func delivered(_ form: String, subscription: String = shownSubscription) throws -> [AnyHashable: Any] {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireDesktopNotice.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        json["form"] = form; json["subscriptionRef"] = subscription
        let notice = try WireDecoder.decode(WireDesktopNotice.self, from: JSONSerialization.data(withJSONObject: json))
        return try XCTUnwrap(EngineDesktopNotifier.content(notice, language: .english)).userInfo
    }

    private func ignoredResponses() throws -> [(name: String, action: String, info: [AnyHashable: Any])] {
        let valid = try delivered("deck"), click = UNNotificationDefaultActionIdentifier
        var noForm = valid, noSubscription = valid, unknown = valid, mistyped = valid
        noForm["modelplanNoticeForm"] = nil
        noSubscription["subscription"] = nil
        unknown["modelplanNoticeForm"] = "a-later-form"
        mistyped["subscription"] = 1
        return [("dismiss", UNNotificationDismissActionIdentifier, valid), ("other action", "synthetic.action", valid),
                ("no form", click, noForm), ("no subscription", click, noSubscription), ("unknown form", click, unknown),
                ("subscription of another type", click, mistyped), ("empty payload", click, [:])]
    }

    private func makeNotifier(_ opened: @escaping @MainActor (WireDesktopNoticeForm, String) -> Void) throws -> EngineDesktopNotifier {
        let store = EngineStore()
        return EngineDesktopNotifier(client: NoticeClickEngine(store: store, rows: try HostPairedProjectionTests.rows(weekly: 75)),
                                     live: false, now: { Date() }, open: { form, ref, _ in opened(form, ref) })
    }

    func testADefaultClickRoutesEachDeliveredFormWithItsSubscription() async throws {
        var opened: [String] = []
        let notifier = try makeNotifier { opened.append($0.rawValue + " " + $1) }
        for form in ["deck", "glance", "diagnostics"] {
            await notifier.receive(actionIdentifier: UNNotificationDefaultActionIdentifier, userInfo: try delivered(form))
        }
        XCTAssertEqual(opened, ["deck", "glance", "diagnostics"].map { $0 + " " + shownSubscription })
    }

    func testOtherResponsesRouteNothing() async throws {
        var opened = 0
        let notifier = try makeNotifier { _, _ in opened += 1 }
        for response in try ignoredResponses() {
            await notifier.receive(actionIdentifier: response.action, userInfo: response.info)
            XCTAssertEqual(opened, 0, response.name)
        }
    }
}

/// Shared notification fixture for the headless checks and the hosted window capture.
@MainActor protocol NoticeClickJourney where Self: XCTestCase {}

private struct Running {
    let app: EngineDockMenuApplication
    let notifier: EngineDesktopNotifier
    let deck: NoticeClickDeck, glance: NoticeClickGlance, settings: NoticeClickSettings
    var scopes: () -> [TEDeckScope]
    @MainActor func click(_ info: [AnyHashable: Any], action: String = UNNotificationDefaultActionIdentifier) async throws {
        await notifier.receive(actionIdentifier: action, userInfo: info)
        // Diagnostics opens in its own task.
        try await Task.sleep(for: .milliseconds(100))
    }
}

extension NoticeClickJourney {
    /// The official edition with its TE surfaces, the one that has a Glance; `.neutral` is the Community build.
    fileprivate func startedApp(rows initial: WireRowsSnapshot? = nil, holdRows: Bool = false,
                                edition: ProductionEdition = .official,
                                picture: (language: SettingsLanguage, dark: Bool, activate: @MainActor () -> Void)? = nil) async throws -> Running {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("notice-click-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let locale = picture?.language == .chinese ? "zh-CN" : "en"
        let store = try await completedOnboarding(expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [locale]))
        let rows = try initial ?? HostPairedProjectionTests.rows(weekly: 75)
        if initial != nil {
            _ = try await store.update {
                $0.notifications.optedIn = true
                $0.notifications.kinds = [.reset, .official]
                if let picture {
                    $0.language = picture.language
                    $0.followsSystemLanguage = false
                    $0.te.appearance = picture.dark ? .night : .day
                }
            }
        }
        // The pictured profile has one active Codex subscription, including when its engine stops.
        let permissions: [WireConsentScope] = picture == nil ? [] : [
            try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
                                 detected: true, retired: false, state: .allowed, defaultCheck: true, cleanupPending: false)
        ]
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let deck = NoticeClickDeck(), glance = NoticeClickGlance(), settings = NoticeClickSettings()
        let makeSettingsSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)?
        if picture == nil {
            makeSettingsSurface = { _ in settings }
        } else {
            makeSettingsSurface = nil
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: edition, deadlineNow: { wall },
            makeClient: { _, store in NoticeClickEngine(store: store, rows: rows, holdRows: holdRows, scopes: permissions) },
            makeSettingsSurface: makeSettingsSurface, makeConsole: { _ in deck },
            activateSettings: picture?.activate ?? {})
        addTeardownBlock { @MainActor in await app.stopLifecycle(); await app.composition.stop(); app.composition.dock.close() }
        if edition == .official {
            app.usesPackagedTEDeck = true
            app.teGlance = glance
        }
        app.teEntry.doubleClickMs = { 0 }
        await app.prepare()
        var scopes: [TEDeckScope] = []
        app.selectTEDeckScope = { scopes.append($0) }
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        if holdRows {
            for _ in 0..<300 where app.lifecycleState?.reason != .awaitingRows {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(app.lifecycleState?.reason, .awaitingRows)
            XCTAssertNil(app.composition.store.snapshot.acceptedRows)
        } else {
            for _ in 0..<300 where app.lifecyclePaused || app.composition.store.snapshot.rows == nil {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertFalse(app.lifecyclePaused, "the lifecycle is ready")
            XCTAssertNotNil(app.composition.store.snapshot.rows)
        }
        return Running(app: app, notifier: try XCTUnwrap(app.composition.desktopNotifier),
                       deck: deck, glance: glance, settings: settings, scopes: { scopes })
    }

    fileprivate func assertOpened(_ running: Running, deck: Int = 0, glance: Int = 0, panes: [String?] = [],
                              _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(running.deck.shows, deck, "full panel " + message, file: file, line: line)
        XCTAssertEqual(running.glance.shows, glance, "Glance " + message, file: file, line: line)
        XCTAssertEqual(running.settings.panes, panes, "Settings " + message, file: file, line: line)
    }

    fileprivate func resetContent(_ running: Running, after rows: WireRowsSnapshot) async throws -> UNNotificationContent {
        let composition = running.app.composition
        let notifier = try XCTUnwrap(composition.resetNotifier)
        var delivered: UNNotificationContent?
        notifier.contentObserver = { delivered = $0 }
        composition.setResetNotificationDelivery { _ in }
        let client = try XCTUnwrap(composition.client as? NoticeClickEngine)
        try await client.replaceRows(rows)
        for _ in 0..<200 where delivered == nil { try await Task.sleep(for: .milliseconds(10)) }
        let content = try XCTUnwrap(delivered)
        XCTAssertEqual(EngineDesktopNotifier.presentationOptions(for: content), [.banner, .list])
        return content
    }

    fileprivate var scene: D3494Scene { .init(now: ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")!) }

    func clickCommunityReset(language: SettingsLanguage, dark: Bool, ready: Bool,
                             activate: @escaping @MainActor () -> Void) async throws -> EngineDockMenuApplication {
        let other = "fedcba9876543210"
        let before = try scene.rows([], week: (-120, -180), without: other)
        let running = try await startedApp(rows: before, edition: .neutral, picture: (language, dark, activate))
        let app = running.app
        addTeardownBlock { @MainActor in app.settingsHost.suspend() }
        XCTAssertFalse(app.cockpitEntryEnabled)
        let content = try await resetContent(running, after: scene.rows([], without: other))
        XCTAssertEqual(content.userInfo["subscription"] as? String, "0123456789abcdef")
        if !ready {
            await app.composition.store.consume(.connection(.stopped(.crashLimit)))
            XCTAssertEqual(app.lifecycleState?.reason, .engineUnavailable)
        }
        XCTAssertNil(app.settingsHost.window)
        try await running.click(content.userInfo)
        return app
    }
}

extension DesktopNoticeClickTests {
    func testQuotaResetOpensItsSubscriptionThenOverviewAfterAccountChange() async throws {
        let other = "fedcba9876543210"
        let running = try await startedApp(rows: scene.rows([], week: (-120, -180), without: other))
        let content = try await resetContent(running, after: scene.rows([], without: other))
        let member = try XCTUnwrap(running.app.composition.accountMembers.members.first)
        try await running.click(content.userInfo)
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes(), [.subscription(member.id)])

        let client = try XCTUnwrap(running.app.composition.client as? NoticeClickEngine)
        // The login changes under the same subscription.
        var data = try scene.reply([], without: other)
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["accountLocator"] = other
        rows[0]["accounts"] = accounts
        projection["rows"] = rows
        data["projection"] = projection
        try await client.replaceRows(WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data)))
        XCTAssertEqual(running.app.composition.accountMembers.members.first?.account.accountLocator, other)
        try await running.click(content.userInfo)
        XCTAssertEqual(running.scopes().last, .all)
    }

    func testOfficialResetForAllOpensOverview() async throws {
        let running = try await startedApp(rows: scene.rows([]))
        let event = scene.event("synthetic-confirmation", "confirmed", published: -60)
        let content = try await resetContent(running, after: scene.rows([event]))
        try await running.click(content.userInfo)
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes(), [.all])
    }

    /// #4054: the Community build has no Deck, so the click on its reset notification opens Settings at Subscriptions.
    func testCommunityResetClickOpensSubscriptionsInSettings() async throws {
        let other = "fedcba9876543210"
        let confirmation = scene.event("synthetic-confirmation", "confirmed", published: -60)
        let resets = [
            (name: "one account", before: try scene.rows([], week: (-120, -180), without: other),
             after: try scene.rows([], without: other)),
            (name: "all", before: try scene.rows([]), after: try scene.rows([confirmation])),
        ]
        for reset in resets {
            for readingsReady in [true, false] {
                let name = "after a reset of \(reset.name), readings \(readingsReady ? "ready" : "unavailable")"
                let running = try await startedApp(rows: reset.before, edition: .neutral)
                XCTAssertFalse(running.app.cockpitEntryEnabled, name)
                let content = try await resetContent(running, after: reset.after)
                let target = try XCTUnwrap(content.userInfo["subscription"] as? String)
                XCTAssertEqual(target.isEmpty, reset.name == "all", name)
                if !readingsReady {
                    await running.app.composition.store.consume(.connection(.stopped(.crashLimit)))
                    XCTAssertEqual(running.app.lifecycleState?.reason, .engineUnavailable, name)
                }
                try await running.click(content.userInfo)
                for _ in 0..<300 where running.settings.panes.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
                assertOpened(running, panes: ["subscriptions"], name)
            }
        }
    }

    func testOfficialArrivalOpensItsSubscriptionThenOverviewAfterWithdrawal() async throws {
        let running = try await startedApp(rows: scene.rows([]))
        let ref = "0123456789abcdef"
        let event = scene.event("synthetic-arrival", "announced", published: -600, through: 600,
                                arrivals: [scene.arrived(ref, at: -120)])
        let content = try await resetContent(running, after: scene.rows([event]))
        try await running.click(content.userInfo)
        XCTAssertEqual(running.scopes(), [.subscription(ref)])
        let member = try XCTUnwrap(running.app.composition.accountMembers.members.first { $0.id == ref })
        // A withdrawn reader keeps its row and must drop all accounts on the wire.
        var data = try scene.reply([])
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["consent"] = "denied"
        rows[0]["state"] = "needs_consent"
        rows[0]["accounts"] = []
        rows[0]["nextStep"] = ["action": "open_settings_consent", "text": ["en": "Review consent", "zh": "检查授权"]]
        rows[0]["expiresAt"] = NSNull()
        rows[0]["stateAfterExpiry"] = NSNull()
        rows[0]["reason"] = ["code": "consent_denied", "text": ["en": "Denied", "zh": "已拒绝"]]
        projection["rows"] = rows
        data["projection"] = projection
        let client = try XCTUnwrap(running.app.composition.client as? NoticeClickEngine)
        try await client.replaceRows(WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data)))
        let withdrawn = try XCTUnwrap(running.app.composition.store.snapshot.rows?.projection.rows.first)
        XCTAssertEqual(withdrawn.id, member.rowID)
        XCTAssertFalse(withdrawn.invalid)
        XCTAssertEqual(withdrawn.consent, .denied)
        XCTAssertTrue(withdrawn.accounts.isEmpty)
        XCTAssertFalse(running.app.composition.accountMembers.members.contains { $0.id == ref })
        try await running.click(content.userInfo)
        XCTAssertEqual(running.scopes().last, .all)
    }

    func testClickBeforeFirstRowsSelectsTheSubscriptionWhenTheyArrive() async throws {
        let running = try await startedApp(holdRows: true)
        let client = try XCTUnwrap(running.app.composition.client as? NoticeClickEngine)
        try await running.click(try delivered("deck"))
        XCTAssertTrue(running.scopes().isEmpty)
        try await client.replaceRows(client.rows)
        XCTAssertFalse(running.app.lifecyclePaused)
        let member = try XCTUnwrap(running.app.composition.accountMembers.members.first { $0.subscriptionRef == shownSubscription })
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes().last, .subscription(member.id))
    }

    func testOverviewClickOpensBeforeFirstRows() async throws {
        let running = try await startedApp(holdRows: true)
        let content = EngineDesktopNotifier.content(title: "Reset", body: "Reset", form: .deck, subscription: "")
        try await running.click(content.userInfo)
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes(), [.all])
    }

    func testPendingClickOpensOverviewWhenRowsFail() async throws {
        let running = try await startedApp(holdRows: true)
        try await running.click(try delivered("deck"))
        await running.app.composition.store.consume(.featureFailure(.rows, .unsupportedCapability))
        XCTAssertEqual(running.app.lifecycleState?.reason, .rowsUnavailable)
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes().last, .all)
    }

    func testADeckNoticeOpensTheFullPanelOnItsSubscription() async throws {
        let running = try await startedApp()
        let member = try XCTUnwrap(running.app.composition.accountMembers.members.first { $0.subscriptionRef == shownSubscription })
        try await running.click(try delivered("deck"))
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes(), [.subscription(member.id)])
    }

    func testAGlanceNoticeOpensTheGlance() async throws {
        let running = try await startedApp()
        try await running.click(try delivered("glance"))
        assertOpened(running, glance: 1)
    }

    func testADiagnosticsNoticeOpensTheDiagnosticsPane() async throws {
        let running = try await startedApp()
        try await running.click(try delivered("diagnostics"))
        assertOpened(running, panes: ["diagnostics"])
    }

    func testOtherResponsesOpenNothingAndAnUnlistedSubscriptionOpensOverview() async throws {
        let running = try await startedApp()
        for response in try ignoredResponses() {
            try await running.click(response.info, action: response.action)
            assertOpened(running, response.name)
        }
        try await running.click(try delivered("deck", subscription: "bbbbbbbbbbbbbbbb"))
        assertOpened(running, deck: 1)
        XCTAssertEqual(running.scopes(), [.all])
        try await running.click(try delivered("deck"))
        XCTAssertEqual(running.scopes().last, .subscription(shownSubscription))
    }
}
