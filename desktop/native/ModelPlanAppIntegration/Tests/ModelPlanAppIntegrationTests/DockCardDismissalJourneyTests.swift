// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanResources
@testable import ModelPlanAppIntegration

private actor CardDismissalClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool {
        context.sessionID == "synthetic-entry" && context.floor.storeEpoch == "synthetic-entry" &&
            context.floor.generation == 1 && context.revision == 1
    }
    let store: EngineStore
    let rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "synthetic-entry", floor: .init(storeEpoch: "synthetic-entry", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-refresh")) }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class CardMemberRefresh: DockMemberRefreshAdapting {
    var current: DockMemberRefreshAdmission = .ready
    var requests: [String] = []
    func admission(for member: EngineAccountMember, delivery: EngineDeliveryContext, now: Date) -> DockMemberRefreshAdmission { current }
    func request(member: EngineAccountMember, delivery: EngineDeliveryContext) async throws { requests.append(member.id) }
}

@MainActor final class DockCardDismissalJourneyTests: XCTestCase {
    func testD16StaleCloseAndRetiredMenuCannotHoldOrReleaseCurrentTracking() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "test", allowedEnvironment: [:]), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        await app.prepare()
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.autoHide(true))
        app.allowDockPresentation()
        let dock = app.composition.dock
        defer { dock.close() }
        XCTAssertEqual(dock.edgePresentation?.state, .sliver)
        let strip = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
        let sliver = try dock.prepareSliver(size: strip.size)
        XCTAssertTrue(sliver.accessibilityPerformPress())
        XCTAssertEqual(dock.edgePresentation?.state, .expanded)
        let old = dock.menu(), current = dock.menu()
        let oldDelegate = try XCTUnwrap(old.delegate as? DockSliverMenu)
        let currentDelegate = try XCTUnwrap(current.delegate as? DockSliverMenu)
        oldDelegate.menuWillOpen(old)
        currentDelegate.menuWillOpen(current)
        oldDelegate.menuDidClose(old)
        XCTAssertTrue(dock.interactionEnvironment().menuActuallyOpen, "A stale close must not release the current menu")
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(dock.edgePresentation?.state, .expanded, "Tracking protects the widget past the leave deadline")
        currentDelegate.menuDidClose(current)
        for _ in 0..<100 where dock.edgePresentation?.state != .sliver {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(dock.edgePresentation?.state, .sliver, "The real close releases auto-hide")
        currentDelegate.menuWillOpen(current)
        dock.setPresentationAllowed(false)
        XCTAssertFalse(dock.interactionEnvironment().menuActuallyOpen, "Withdrawal retires the tracking owner")
        currentDelegate.menuWillOpen(current)
        XCTAssertFalse(dock.interactionEnvironment().menuActuallyOpen, "A retired surface cannot acquire a menu lock")
        dock.setPresentationAllowed(true)
        currentDelegate.menuDidClose(current)
        currentDelegate.menuWillOpen(current)
        XCTAssertFalse(dock.interactionEnvironment().menuActuallyOpen, "A menu from the old surface cannot reacquire tracking after restoration")
        let restored = dock.menu(), restoredDelegate = try XCTUnwrap(restored.delegate as? DockSliverMenu)
        restoredDelegate.menuWillOpen(restored)
        XCTAssertTrue(dock.interactionEnvironment().menuActuallyOpen)
        restoredDelegate.menuDidClose(restored)
    }

    func testNormalEntryStartsAfterPresentationAndOfficialCardCloses() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("card-dismissal-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["state"] = "fresh"; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["valueState"] = "current"; accounts[0]["freshUntil"] = "2099-01-01T00:00:00Z"
        var windows = try XCTUnwrap(accounts[0]["windows"] as? [[String: Any]])
        windows[0]["current"] = true; windows[0]["validUntil"] = "2099-01-01T00:00:00Z"
        windows[0]["resetsAt"] = "2099-01-01T00:00:00Z"; windows[0]["limitKey"] = "main"; windows[0]["poolKey"] = "main"
        windows[0].removeValue(forKey: "modelScope")
        accounts[0]["windows"] = windows; rows[0]["accounts"] = accounts
        projection["rows"] = rows; root["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        var pointer = CGPoint(x: 1430, y: 475)
        var elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: {
                var env = normalEntryTestEnvironment()
                env.pointer = pointer
                return env
            }, deadlineNow: { now }, deadlineElapsed: { elapsed }, makeClient: { _, store in CardDismissalClient(store: store, rows: fixture) }, activateSettings: {})
        await app.prepare()
        let dock = app.composition.dock
        XCTAssertTrue(dock.interactionBindingInstalled)
        XCTAssertFalse(dock.interactionControllerRunning, "The interaction controller must not start before presentation is allowed")
        // Exercise the real official controller with its parent surface expanded.
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.autoHide(false))
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.motion(.on))
        app.allowDockPresentation()
        XCTAssertTrue(dock.interactionControllerRunning)
        await app.composition.start()
        defer { dock.close() }
        XCTAssertTrue(dock.interactionEnvironment().active, "The official appearance must activate the real interaction projection")
        XCTAssertNotNil(dock.dockView.registeredHullPath)
        XCTAssertTrue(dock.interactionEnvironment().parentExpanded)
        func button(_ view: NSView, id: String) -> NSButton? {
            if let value = view as? NSButton, value.accessibilityIdentifier() == id { return value }
            for child in view.subviews { if let found = button(child, id: id) { return found } }
            return nil
        }
        let memberID = "0123456789abcdef"
        let view = dock.dockView
        let interaction = try XCTUnwrap(dock.interactionControllerForChecks)
        func hover() throws {
            let tile = try dockTileFrame(dock, id: memberID)
            pointer = CGPoint(x: tile.midX, y: tile.midY)
            interaction.refresh()
            elapsed += 0.301
            interaction.refresh()
            XCTAssertFalse(dock.card.isHidden)
        }
        func leaveTile() {
            pointer = CGPoint(x: 100, y: 100)
            interaction.refresh()
            elapsed += 0.26
            interaction.refresh()
        }
        try hover()
        XCTAssertEqual(dock.card.bounds.width, 240)
        XCTAssertNil(button(dock.card, id: "dock.card.enter"))
        XCTAssertNil(button(dock.card, id: "dock.card.close"))
        XCTAssertNil(dock.card.cockpitRowFrameForChecks, "The TE card routes through its tile")
        leaveTile()
        XCTAssertTrue(dock.card.isHidden, "Leaving both surfaces closes the card after its grace")

        let focused = try XCTUnwrap((view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            .first { $0.accessibilityIdentifier() == "dock.subscription." + memberID })
        focused.setAccessibilityFocused(true)
        interaction.refresh()
        XCTAssertFalse(dock.card.isHidden, "VoiceOver focus opens the tile's card")
        let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
        view.keyDown(with: escape)
        XCTAssertTrue(dock.card.isHidden, "Esc closes the keyboard-held card")
        XCTAssertEqual(view.keyboardTargetID, memberID, "Esc keeps the tile's focus")
        elapsed += 0.35
        interaction.refresh()
        XCTAssertTrue(dock.card.isHidden, "The card does not reopen under unchanged focus")
        focused.setAccessibilityFocused(false)

        try hover()
        var routed: [String] = []
        let originalEntry = dock.teWidgetEntryRequested
        dock.teWidgetEntryRequested = { id, _ in
            guard let id else { return false }
            routed.append(id)
            return true
        }
        XCTAssertTrue(focused.accessibilityPerformPress())
        XCTAssertEqual(routed, [memberID], "VoiceOver activation routes the TE tile's subscription")
        XCTAssertTrue(dock.card.isHidden, "Handing over to the Deck closes the card")
        dock.teWidgetEntryRequested = originalEntry

        var navigations = 0
        dock.showSettings = { navigations += 1 }
        for (language, settings, close) in [(SettingsLanguage.english, "Settings…", "Close"), (.chinese, "设置…", "关闭")] {
            leaveTile()
            _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(language))
            try hover()
            XCTAssertNil(button(dock.card, id: "dock.card.enter"))
            XCTAssertNil(button(dock.card, id: "dock.card.close"))
            let actions = dock.menu().items.filter { $0.title == settings || $0.title == close }
            XCTAssertEqual(actions.map(\.title), [settings])
            let item = try XCTUnwrap(actions.first)
            let before = navigations
            _ = try XCTUnwrap(item.target as? NSObject).perform(try XCTUnwrap(item.action), with: item)
            XCTAssertEqual(navigations, before + 1)
            XCTAssertTrue(dock.card.isHidden)
        }
        await app.composition.stop()
    }

    /// B4d (owner 11-21, Pulse: a ring's card stays while the pointer rests on its ring or the card). A content
    /// replacement (the composition's deadline clear: `withdrawAdmittedContent` keeping only engine members, then
    /// `refreshDockContent`) closed the Resources ring's card; the interaction controller still presented it and its
    /// de-duplicated publish never showed it again. Fails before: the card stayed hidden under the resting pointer.
    func testPluginCardStaysOpenAcrossAContentReplacementUnderARestingPointer() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("plugin-card-hold-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["state"] = "fresh"; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["valueState"] = "current"; accounts[0]["freshUntil"] = "2099-01-01T00:00:00Z"
        var windows = try XCTUnwrap(accounts[0]["windows"] as? [[String: Any]])
        windows[0]["current"] = true; windows[0]["validUntil"] = "2099-01-01T00:00:00Z"
        windows[0]["resetsAt"] = "2099-01-01T00:00:00Z"; windows[0]["limitKey"] = "main"; windows[0]["poolKey"] = "main"
        windows[0].removeValue(forKey: "modelScope")
        accounts[0]["windows"] = windows; rows[0]["accounts"] = accounts
        projection["rows"] = rows; root["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        var pointer = CGPoint(x: 1430, y: 475)
        var cardFrame: CGRect?
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: {
                var env = normalEntryTestEnvironment()
                env.pointer = pointer
                env.cardFrame = cardFrame
                return env
            }, deadlineNow: { now }, makeClient: { _, store in CardDismissalClient(store: store, rows: fixture) }, activateSettings: {})
        await app.prepare()
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.autoHide(false))
        app.allowDockPresentation()
        await app.composition.start()
        let dock = app.composition.dock
        defer { dock.close() }

        // The installed resource ring with a synthetic reader and a manual clock (as ResourceDockBridgeTests).
        final class Reader: ResourceReader {
            func read(uptime: TimeInterval, unixMs: Int64) -> ResourceSample? {
                let g: UInt64 = 1 << 30
                return ResourceSample(unixMs: 1_795_000_000_000 + Int64(uptime * 1000), uptime: uptime, cpuUser: 16.5, cpuSystem: 5.5, load: 2.4,
                                      memTotal: 32 * g, memApp: 9 * g, memWired: 4 * g, memCompressed: g, memCached: 12 * g, memFree: 6 * g,
                                      swapUsed: 0, pressure: .normal, diskTotal: 494 * g, diskFree: 120 * g)
            }
        }
        var clock: TimeInterval = 0
        var timers: [(deadline: TimeInterval, fire: @MainActor () -> Void)] = []
        let sampler = ResourceSampler(reader: Reader(), clock: { clock }, scheduler: { delay, _, fire in
            timers.append((clock + delay, fire)); let i = timers.count - 1
            return ResourceTimerHandle { timers[i].fire = {} }
        })
        func run(until end: TimeInterval) {
            while let i = timers.indices.filter({ timers[$0].deadline <= end }).min(by: { timers[$0].deadline < timers[$1].deadline }) {
                let t = timers[i]; timers[i].deadline = .infinity; clock = max(clock, t.deadline); t.fire()
            }
            clock = end
        }
        let binding = app.composition.installResourceWidget(sampler: sampler, language: { .english })
        binding.setVisibility(.init(pluginEnabled: true, columnShown: false, widgetShown: true, columnSetting: 5))
        run(until: 0)
        let id = ResourceDockBridge.subscriptionID, view = dock.dockView
        // B9: the ring is drawn with the admitted subscription content (the next install redraws it).
        for _ in 0..<300 where view.presentedReadingsForChecks[id] == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNotNil(view.presentedReadingsForChecks[id]?.pluginRing, "the resource ring is on the widget")

        // The pointer rests on the plugin ring: its card opens.
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX, y: placement.frame.maxY - anchor.midY + view.bounds.minY)
        let controller = try XCTUnwrap(dock.interactionControllerForChecks)
        // A detached synthetic host reads the ring from the reported hover while the pointer is on the widget.
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        controller.refresh()
        for _ in 0..<100 { if !dock.card.isHidden { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(dock.card.isHidden, "the plugin ring opens its card")
        XCTAssertEqual(controller.presentation?.card.subscriptionID, id)

        // A content replacement while the pointer stays: the composition's clear closure, which keeps only engine
        // members' cards (the plugin is never one), then the rebuild.
        if !dock.withdrawAdmittedContent(privacy: false, keepingCardFor: []) { dock.refreshDockContent() }
        controller.refresh()
        try await Task.sleep(for: .milliseconds(300))
        controller.refresh()
        XCTAssertEqual(controller.presentation?.card.subscriptionID, id, "the pointer still holds the card")
        XCTAssertFalse(dock.card.isHidden, "B4d: a replacement must not close the card the resting pointer holds")

        // An intended close still closes it, and a replacement does not bring it back.
        dock.prepareForCockpit()
        XCTAssertTrue(dock.card.isHidden)
        if !dock.withdrawAdmittedContent(privacy: false, keepingCardFor: []) { dock.refreshDockContent() }
        XCTAssertTrue(dock.card.isHidden, "a card the user's action closed stays closed across a rebuild")
        await app.composition.stop()
    }
}

/// G3-98 normal entry with motion on: the result arrives through the engine store, a failure through the adapter.
@MainActor private final class LandingMemberRefresh: DockMemberRefreshAdapting {
    var requests: [String] = []
    var admissions: [String] = []
    var onRequest: () async throws -> Void = {}
    func admission(for member: EngineAccountMember, delivery: EngineDeliveryContext, now: Date) -> DockMemberRefreshAdmission { admissions.append(member.id); return .ready }
    func request(member: EngineAccountMember, delivery: EngineDeliveryContext) async throws { requests.append(member.id); try await onRequest() }
}

@MainActor final class DockRingReadoutNormalEntryTests: XCTestCase {
    private func fixture(remaining: Double) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["state"] = "fresh"; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["valueState"] = "current"; accounts[0]["freshUntil"] = "2099-01-01T00:00:00Z"
        var windows = try XCTUnwrap(accounts[0]["windows"] as? [[String: Any]])
        windows[0]["current"] = true; windows[0]["validUntil"] = "2099-01-01T00:00:00Z"
        windows[0]["resetsAt"] = "2099-01-01T00:00:00Z"; windows[0]["limitKey"] = "main"; windows[0]["poolKey"] = "main"
        windows[0]["remainingPercent"] = remaining
        windows[0].removeValue(forKey: "modelScope")
        accounts[0]["windows"] = windows; rows[0]["accounts"] = accounts
        projection["rows"] = rows; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    func testRingClickWithMotionHoldsOutgoingNumberFadesInResultAndReleasesOnFailure() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("ring-readout-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let before = try fixture(remaining: 42.5), landed = try fixture(remaining: 80)
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        var pointer = CGPoint(x: 1430, y: 475)
        var engineStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: {
                var env = normalEntryTestEnvironment()
                env.pointer = pointer
                return env
            }, deadlineNow: { now }, makeClient: { _, store in engineStore = store; return CardDismissalClient(store: store, rows: before) }, activateSettings: {})
        await app.prepare()
        let refresh = LandingMemberRefresh(); app.memberRefreshAdapter = refresh
        let dock = app.composition.dock
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.autoHide(false))
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.motion(.system))
        var system = app.settingsHost.application.editor.environment; system.reduceMotion = false
        app.updateSystemAccessibility(system)
        app.allowDockPresentation()
        await app.composition.start()
        defer { dock.close() }
        XCTAssertEqual(app.composition.latestSettings?.effective.reduceMotion, false, "motion is on for this journey")
        let memberID = "0123456789abcdef"
        let view = dock.dockView
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(view.interactionAnchor(memberID))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
            y: placement.frame.maxY - anchor.midY + view.bounds.minY)
        let oldText = try XCTUnwrap(view.presentedReadingsForChecks[memberID]?.readout)
        let nozzle = try XCTUnwrap(view.nozzleEventDelegate)
        let target = try XCTUnwrap(dock.interactionEnvironment().targets.first { $0.id == memberID })
        let start = CGPoint(x: target.along, y: target.along)
        func click() { XCTAssertTrue(nozzle.beginNozzle(id: memberID, local: start)); nozzle.endNozzle(global: .zero, currentID: memberID) }
        func settle() async throws {
            for _ in 0..<500 where view.refreshSweepAnimatingForChecks { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertFalse(view.refreshSweepAnimatingForChecks)
        }
        func frames() -> [(id: String, alpha: Double, text: String)] { view.refreshSweepReadoutFramesForChecks.filter { $0.id == memberID } }

        // Result: the engine delivers new rows 400 ms after the click, while the number is hidden.
        refresh.onRequest = {
            try await Task.sleep(for: .milliseconds(400))
            let context = EngineDeliveryContext(sessionID: "synthetic-entry", floor: .init(storeEpoch: "synthetic-entry", generation: 1), revision: 1)
            await engineStore?.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: landed), delivery: context), invalidRowCount: 0))
        }
        click()
        XCTAssertTrue(view.refreshSweepAnimatingForChecks, "with motion on the click animates the readout")
        try await settle()
        XCTAssertEqual(refresh.requests, [memberID])
        let newText = try XCTUnwrap(view.presentedReadingsForChecks[memberID]?.readout)
        XCTAssertNotEqual(newText, oldText, "the landed result changed the number")
        var seen = frames()
        let lowest = try XCTUnwrap(seen.indices.min { seen[$0].alpha < seen[$1].alpha })
        XCTAssertEqual(seen[lowest].alpha, 0, "the number is fully hidden while the refresh runs")
        XCTAssertTrue(seen[..<lowest].allSatisfy { $0.text == oldText }, "the outgoing number is held through the fade-out")
        XCTAssertTrue(seen[(lowest + 1)...].allSatisfy { $0.alpha == 0 || $0.text == newText }, "only the new value fades in")
        XCTAssertEqual(seen.last?.alpha, 1)
        XCTAssertEqual(seen.last?.text, newText)

        // Failure: the request throws; activateMember releases the hold well before the 3 s cap.
        struct Failed: Error {}
        refresh.onRequest = { try await Task.sleep(for: .milliseconds(300)); throw Failed() }
        let clock = ContinuousClock(), started = clock.now
        click()
        XCTAssertTrue(view.refreshSweepAnimatingForChecks)
        try await settle()
        XCTAssertLessThan(clock.now - started, .milliseconds(2500), "a failed refresh releases the number before the cap")
        XCTAssertEqual(refresh.requests, [memberID, memberID])
        seen = frames()
        XCTAssertTrue(seen.contains { $0.alpha == 0 }, "the number was hidden during the failed refresh")
        XCTAssertEqual(seen.last?.alpha, 1)
        XCTAssertEqual(seen.last?.text, newText, "a failed refresh brings back the number it hid")
        await app.composition.stop()
    }

    /// Owner D277 (CKP-ENG-27), macrev2-1020-1 / glm-1020-1: the cockpit's Refresh reaches the normal entry's real member
    /// refresh through `refreshFromCockpit`: `all` asks once for every stable presented member, a rendered key asks for
    /// that member only, and an unknown key asks for nothing. Observed at the member-refresh adapter, not an owner stub.
    func testCockpitRefreshReachesTheNormalEntrysMemberRefresh() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-refresh-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let rows = try fixture(remaining: 42.5)
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { now }, makeClient: { _, store in CardDismissalClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        let refresh = LandingMemberRefresh(); app.memberRefreshAdapter = refresh
        let dock = app.composition.dock
        app.allowDockPresentation()
        await app.composition.start()
        defer { dock.close() }
        let memberID = "0123456789abcdef"
        for _ in 0..<100 where !app.composition.presentedContent.snapshot.inputs.contains(where: { $0.id == memberID }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let presented = Set(app.composition.presentedContent.snapshot.inputs.map(\.id))
        XCTAssertTrue(presented.contains(memberID), "the fixture's member is on the widget")
        let expected = app.composition.accountMembers.members.filter { $0.isStable && presented.contains($0.id) }.map(\.id)
        XCTAssertFalse(expected.isEmpty)
        func settle(_ count: Int) async throws {
            for _ in 0..<200 where refresh.requests.count < count { try await Task.sleep(for: .milliseconds(10)) }
            try await Task.sleep(for: .milliseconds(50))
        }

        app.refreshFromCockpit("all")
        try await settle(expected.count)
        XCTAssertEqual(refresh.requests.sorted(), expected.sorted(), "all = each stable presented member, once")

        app.refreshFromCockpit("ffffffffffffffff")
        try await settle(expected.count + 1)
        XCTAssertEqual(refresh.requests.count, expected.count, "an unknown key reads nothing")

        app.refreshFromCockpit(memberID)
        try await settle(expected.count + 1)
        XCTAssertEqual(refresh.requests.count, expected.count + 1)
        XCTAssertEqual(refresh.requests.last, memberID, "a rendered key reads that member only")
        await app.composition.stop()
    }

    private let hideableMemberID = "0123456789abcdef"

    /// The normal entry with one stable, visible member that Settings can hide, and a recording refresh adapter.
    private func makeHideableEntry() async throws -> (app: EngineDockMenuApplication, refresh: LandingMemberRefresh) {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("hidden-refresh-" + UUID().uuidString)
        let rows = try fixture(remaining: 42.5)
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { now }, makeClient: { _, store in CardDismissalClient(store: store, rows: rows) }, activateSettings: {})
        addTeardownBlock { @MainActor in
            await app.composition.stop()
            try? FileManager.default.removeItem(at: profile)
        }
        await app.prepare()
        let refresh = LandingMemberRefresh(); app.memberRefreshAdapter = refresh
        app.allowDockPresentation()
        await app.composition.start()
        let id = hideableMemberID
        for _ in 0..<200 where !app.composition.presentedContent.snapshot.inputs.contains(where: { $0.id == id })
            || !app.currentSettingsContext.subscriptions.contains(where: { $0.id == id && !$0.isUnstable }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(app.composition.accountMembers.members.contains { $0.id == id && $0.isStable })
        XCTAssertTrue(app.currentSettingsContext.subscriptions.contains { $0.id == id && !$0.isUnstable })
        return (app, refresh)
    }

    private func hide(_ app: EngineDockMenuApplication) async throws {
        try await app.settingsCoordinatorForChecks.editor.commit(SettingsB21Edit.visible(hideableMemberID, false))
        // The precondition of the defect: the engine snapshot still carries the hidden member.
        XCTAssertTrue(app.composition.presentedContent.snapshot.inputs.contains { $0.id == hideableMemberID })
    }

    private func assertShowingRestoresRefresh(_ app: EngineDockMenuApplication, _ refresh: LandingMemberRefresh, key: String) async throws {
        try await app.settingsCoordinatorForChecks.editor.commit(SettingsB21Edit.visible(hideableMemberID, true))
        app.refreshFromCockpit(key)
        for _ in 0..<200 where !refresh.requests.contains(hideableMemberID) { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(refresh.requests.filter { $0 == hideableMemberID }.count, 1, "a shown subscription refreshes once")
    }

    /// #2670: Refresh all skips a subscription hidden in Settings.
    func testRefreshAllSendsNothingForAHiddenSubscription() async throws {
        let (app, refresh) = try await makeHideableEntry()
        try await hide(app)
        app.refreshFromCockpit("all")
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(refresh.requests.contains(hideableMemberID), "Refresh all reads no hidden subscription")
        try await assertShowingRestoresRefresh(app, refresh, key: "all")
    }

    /// #2670: a refresh of the hidden subscription's own key sends nothing.
    func testRefreshOfOneKeySendsNothingForAHiddenSubscription() async throws {
        let (app, refresh) = try await makeHideableEntry()
        try await hide(app)
        app.refreshFromCockpit(hideableMemberID)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(refresh.requests, [], "its own key reads no hidden subscription")
        try await assertShowingRestoresRefresh(app, refresh, key: hideableMemberID)
    }

    /// #2670: a refresh admitted while the subscription was visible stops when the hide lands before it is sent.
    func testHidingWhileARefreshIsPreparedStopsIt() async throws {
        let (app, refresh) = try await makeHideableEntry()
        let id = hideableMemberID
        // The barrier runs on the main actor right before the hide reaches the editor, with no suspension between them.
        // The refresh is therefore admitted as visible, and its queued send runs only after the hide.
        app.settingsCoordinatorForChecks.editor.storeReceiptBarrierForChecks = { app.refreshFromCockpit(id) }
        try await hide(app)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(refresh.admissions, [id], "the refresh was admitted once, before the hide")
        XCTAssertEqual(refresh.requests, [], "the prepared refresh is not sent")
        try await assertShowingRestoresRefresh(app, refresh, key: id)
    }

    /// P2-43: hiding a subscription means it is not read. Once the member is hidden, neither Refresh all nor a refresh of
    /// its own key reaches the member-refresh adapter, while the other presented members are still read.
    func testHiddenSubscriptionSpendsNoReadRequest() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("hidden-no-read-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let rows = try fixture(remaining: 42.5)
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-05T12:00:00Z"))
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { now }, makeClient: { _, store in CardDismissalClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        let refresh = LandingMemberRefresh(); app.memberRefreshAdapter = refresh
        let dock = app.composition.dock
        app.allowDockPresentation()
        await app.composition.start()
        defer { dock.close() }
        let memberID = "0123456789abcdef"
        for _ in 0..<100 where !app.composition.presentedContent.snapshot.inputs.contains(where: { $0.id == memberID }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(app.composition.presentedContent.snapshot.inputs.contains { $0.id == memberID })
        let editor = app.settingsHost.application.editor
        try await editor.commit(SettingsB21Edit.visible(memberID, false))
        let saved = try XCTUnwrap(editor.snapshot)
        let catalogue = app.composition.presentedContent.snapshot.inputs.map(\.id)
        XCTAssertFalse(try saved.preferences.presentedSubscriptionIDs(catalogue).contains(memberID))
        // The classic Settings window reads the hidden row in the approved English words.
        func paused() -> Bool {
            (editor.context.readerDiagnostics).contains { $0.state?.english == "Hidden · reading paused" }
        }
        for _ in 0..<100 where !paused() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(paused(), "\(editor.context.readerDiagnostics)")
        app.refreshFromCockpit("all")
        app.refreshFromCockpit(memberID)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(refresh.requests.contains(memberID), "zero read requests for a hidden subscription")
        try await editor.commit(SettingsB21Edit.visible(memberID, true))
        app.refreshFromCockpit(memberID)
        for _ in 0..<100 where !refresh.requests.contains(memberID) {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(refresh.requests.filter { $0 == memberID }.count, 1, "showing the subscription restores refresh")
        await app.composition.stop()
    }
}
