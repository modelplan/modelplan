// SPDX-License-Identifier: MIT
import Foundation
import UserNotifications
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// An engine that publishes one subscription's rows once it starts.
private actor NoticeClickEngine: EngineClient {
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "notice-click", floor: .init(storeEpoch: "notice-click", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "notice-click" }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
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
@MainActor final class DesktopNoticeClickTests: XCTestCase {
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
                                     live: false, now: { Date() }, open: opened)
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

    // The app's own wiring: the notifier `EngineRowsEntry.make` installs, its open action and the surfaces behind it.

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

    /// The official edition with its TE surfaces: the one that has a Glance.
    private func startedApp() async throws -> Running {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("notice-click-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await completedOnboarding(expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"]))
        let rows = try HostPairedProjectionTests.rows(weekly: 75)
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let deck = NoticeClickDeck(), glance = NoticeClickGlance(), settings = NoticeClickSettings()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in NoticeClickEngine(store: store, rows: rows) },
            makeSettingsSurface: { _ in settings }, makeConsole: { _ in deck }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.stopLifecycle(); await app.composition.stop(); app.composition.dock.close() }
        app.usesPackagedTEDeck = true
        app.teGlance = glance
        app.teEntry.doubleClickMs = { 0 }
        await app.prepare()
        var scopes: [TEDeckScope] = []
        app.selectTEDeckScope = { scopes.append($0) }
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<300 where app.lifecyclePaused || app.composition.store.snapshot.rows == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(app.lifecyclePaused, "the lifecycle is ready")
        XCTAssertNotNil(app.composition.store.snapshot.rows)
        return Running(app: app, notifier: try XCTUnwrap(app.composition.desktopNotifier),
                       deck: deck, glance: glance, settings: settings, scopes: { scopes })
    }

    private func assertOpened(_ running: Running, deck: Int = 0, glance: Int = 0, panes: [String?] = [],
                              _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(running.deck.shows, deck, "full panel " + message, file: file, line: line)
        XCTAssertEqual(running.glance.shows, glance, "Glance " + message, file: file, line: line)
        XCTAssertEqual(running.settings.panes, panes, "Settings " + message, file: file, line: line)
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

    func testOtherResponsesAndAnUnlistedSubscriptionOpenNothingInTheApp() async throws {
        let running = try await startedApp()
        for response in try ignoredResponses() {
            try await running.click(response.info, action: response.action)
            assertOpened(running, response.name)
        }
        try await running.click(try delivered("deck", subscription: "bbbbbbbbbbbbbbbb"))
        assertOpened(running, "a subscription the rows do not show")
        // The same app does open on a click, so the silence above is not a dead harness.
        try await running.click(try delivered("deck"))
        assertOpened(running, deck: 1)
    }
}
