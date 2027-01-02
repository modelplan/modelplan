// SPDX-License-Identifier: MIT
// #3020: the movements of the widget's hover card, against desktop/tests/shared/states/movements.json, on the normal
// entry with native panels.
import AppKit
import ModelPlanTEShell
import QuartzCore
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanShell
import ModelPlanShellInterface
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

private actor CardMovementEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    var rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "movement", floor: .init(storeEpoch: "movement", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    private func publish() async throws {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        try await publish()
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    /// The engine's next view of its rows.
    func send(_ next: WireRowsSnapshot) async throws { rows = next; try await publish() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        try await publish()
        return .init(requestID: .string("movement-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class CardMovementNoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

@MainActor private final class CardMovementClock { var elapsed = 10.0, wall = Date() }
@MainActor private final class CardMovementPointer { var at = CGPoint(x: 600, y: 450) }
/// How often the card or its window was hidden while watched.
private final class CardMovementHidings: @unchecked Sendable { var count = 0 }
private enum CardMovementPlace { case right, left, floating }

@MainActor final class CardMovementStateTableTests: XCTestCase {
    private struct Shown {
        let dock: StaticDockPreviewHost, view: DockInstrumentView, engine: CardMovementEngine
        let pointer: CardMovementPointer, clock: CardMovementClock, ids: [String]
    }

    /// Three subscriptions, or with `removed` the later view in which none is left. With `twoQuotas` the second one has
    /// a five-hour quota beside the weekly one, so its card is taller than the others.
    private func rows(removed: Bool = false, twoQuotas: Bool = false) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let observed = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60))
        let reset = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3 * 86_400 + 5 * 3600 + 600))
        let members = [("codex", "openai"), ("claude-code", "claude"), ("zcode", "zhipu")]
        projection["rows"] = members.enumerated().map { order, item -> [String: Any] in
            var row = template
            row["id"] = item.0; row["order"] = order + 1; row["vendorKey"] = item.1
            row["name"] = ["en": item.0, "zh": item.0]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["expiresAt"] = "2099-01-01T00:00:00Z"
            var copy = account
            copy["subscriptionRef"] = String(format: "%016x", order + 1)
            copy["valueState"] = "current"; copy["freshUntil"] = "2099-01-01T00:00:00Z"
            if var windows = copy["windows"] as? [[String: Any]], !windows.isEmpty {
                windows[0]["remainingPercent"] = [12, 62, 76][order]; windows[0]["role"] = "weekly"
                windows[0]["durationSeconds"] = 604_800; windows[0]["limitKey"] = "weekly"; windows[0]["poolKey"] = "main"
                windows[0]["current"] = true; windows[0]["observedAt"] = observed
                windows[0]["resetsAt"] = reset; windows[0]["validUntil"] = reset
                windows[0].removeValue(forKey: "modelScope")
                var quotas = [windows[0]]
                if twoQuotas, order == 1 {
                    var short = windows[0]
                    short["id"] = "short"; short["role"] = "session"; short["durationSeconds"] = 18_000
                    short["limitKey"] = "five_hour"; short["remainingPercent"] = 80
                    let soon = ISO8601DateFormatter().string(from: Date().addingTimeInterval(2 * 3600))
                    short["resetsAt"] = soon; short["validUntil"] = soon
                    quotas.append(short)
                }
                copy["windows"] = quotas; copy["route"] = "runtime_rpc"; copy["observedAt"] = observed
            }
            row["accounts"] = [copy]
            return row
        }
        if removed {
            json["sequence"] = try XCTUnwrap(json["sequence"] as? Int) + 1
            projection["rows"] = [Any]()
        }
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }

    /// Hosted Macs run with Reduce Motion on, so the test sets the system value it needs instead of reading the machine:
    /// NSWorkspace answers `false` until the test ends, and the app's own setting alone decides the motion.
    private func setSystemReduceMotionOff() throws {
        let method = try XCTUnwrap(class_getInstanceMethod(type(of: NSWorkspace.shared),
            #selector(getter: NSWorkspace.accessibilityDisplayShouldReduceMotion)))
        let off: @convention(block) (AnyObject) -> Bool = { _ in false }
        let original = method_setImplementation(method, imp_implementationWithBlock(off))
        tearDownOnMain { _ = method_setImplementation(method, original) }
    }

    /// The TE widget, on the right edge unless `place` says else, with three cells and no card.
    private func widget(reduceMotion: Bool, place: CardMovementPlace = .right, twoQuotas: Bool = false) async throws -> Shown {
        try setSystemReduceMotionOff()
        XCTAssertFalse(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
                       "the test sets the system's Reduce Motion off to see the card move")
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("card-movement-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = place == .left ? .left : .right; p.size = .medium; p.magnification = .none
            if place == .floating { p.dockFloating = true; p.dockFloatingSpot = SettingsDockFloating(x: 700, ratio: 0.5) }
            p.motion = reduceMotion ? .on : .off; for _ in 0..<16 { p.onboarding.next() }
        }
        let snapshot = try rows(twoQuotas: twoQuotas)
        let clock = CardMovementClock(), pointer = CardMovementPointer()
        var engine: CardMovementEngine?
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
                                     visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: true, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: pointer.at) },
            deadlineNow: { [clock] in clock.wall }, deadlineElapsed: { [clock] in clock.elapsed },
            makeClient: { _, target in
                let value = CardMovementEngine(store: target, rows: snapshot)
                engine = value
                return value
            }, makeSettingsSurface: { _ in CardMovementNoWindowSurface() },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        app.makeFirstRunSurface = { _ in CardMovementNoWindowSurface() }
        // Three cards with their own words; the second has a reserve line, so it is taller than the others.
        try teAnswerCards(app.composition, ["spent_today", "keptCredits", "kept-balance"])
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        app.allowDockPresentation()
        let dock = app.composition.dock, view = dock.dockView
        tearDownOnMain { await app.stopLifecycle(); dock.close() }
        for _ in 0..<1000 {
            if !app.lifecyclePaused, view.interactionTargets(edge: .right).count == 3, view.window != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let ids = view.interactionTargets(edge: .right).map(\.id)
        XCTAssertEqual(ids.count, 3, "three cells")
        return Shown(dock: dock, view: view, engine: try XCTUnwrap(engine), pointer: pointer, clock: clock, ids: ids)
    }

    /// Moves the pointer onto a cell and waits until that cell's card is shown. Returns at once when it is, so the
    /// animations added for it are still on their layers.
    private func point(at id: String, _ shown: Shown) async throws {
        let window = try XCTUnwrap(shown.view.window)
        let anchor = try XCTUnwrap(shown.view.interactionAnchor(id))
        let hit = window.convertToScreen(shown.view.convert(anchor, to: nil))
        shown.pointer.at = CGPoint(x: hit.midX, y: hit.midY)
        let events = try XCTUnwrap(shown.view.nozzleEventDelegate)
        if shown.dock.cardPlateForChecks == nil { events.hoverNozzle(nil) }
        events.hoverNozzle(id)
        for _ in 0..<200 {
            if isOpen(id, shown) { return }
            shown.clock.elapsed += 0.3; shown.clock.wall.addTimeInterval(0.3)
            shown.dock.interactionControllerForChecks?.refresh()
            if isOpen(id, shown) { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("the card of \(id) did not open")
        throw CancellationError()
    }

    private func isOpen(_ id: String, _ shown: Shown) -> Bool {
        shown.dock.cardPlateForChecks != nil
            && shown.dock.interactionControllerForChecks?.presentation?.card.subscriptionID == id
    }

    private func animation(_ key: String, _ shown: Shown) -> CAAnimation? { shown.dock.card.layer?.animation(forKey: key) }

    func testCardOpens() async throws {
        let row = try MovementRow.named("card-open")
        let still = try await widget(reduceMotion: true)
        try await point(at: still.ids[0], still)
        XCTAssertEqual(animation("te.drawer.opacity", still)?.duration ?? 0, row.reducedSeconds, accuracy: 1e-9)
        XCTAssertNil(animation("te.drawer.shift", still), "Reduce Motion does not slide")
        XCTAssertNil(still.dock.cardChromeForChecks?.layer?.mask, "Reduce Motion has no edge reveal")

        let moving = try await widget(reduceMotion: false)
        try await point(at: moving.ids[0], moving)
        let fade = try XCTUnwrap(animation("te.drawer.opacity", moving), "the opening fades")
        XCTAssertNotNil(animation("te.drawer.shift", moving), "and slides")
        XCTAssertEqual(fade.duration, row.seconds, accuracy: 1e-9)
    }

    /// The card starts six points above the tile.
    private func cellFrame(_ id: String, _ shown: Shown) throws -> CGRect {
        let window = try XCTUnwrap(shown.view.window)
        let anchor = try XCTUnwrap(shown.view.cardRingAnchor(id))
        return window.convertToScreen(shown.view.convert(anchor, to: nil)).offsetBy(dx: 0, dy: 6)
    }

    /// The plate fills the card's window, and the shadow panel lies around that window, so the shadow is the plate's.
    private func assertPlateFillsWindow(_ panel: NSPanel, _ shown: Shown, _ message: String) throws {
        let plate = try XCTUnwrap(shown.dock.cardPlateForChecks, message)
        XCTAssertEqual(plate.maxY, panel.frame.maxY, accuracy: 0.5, message)
        XCTAssertEqual(plate.height, panel.frame.height, accuracy: 0.5, message)
        try assertShadowAroundCard(panel, shown, message)
    }

    /// #2981: the TE card's shadow is a panel of its own. It lies under the card's window, at its place and its size.
    private func assertShadowAroundCard(_ panel: NSPanel, _ shown: Shown, _ message: String) throws {
        XCTAssertFalse(panel.hasShadow, "\(message): the window server draws no second shadow")
        let shadow = try XCTUnwrap(shown.dock.cardShadow, message)
        XCTAssertTrue(shadow.parent === panel, "\(message): the shadow lies under the card")
        XCTAssertTrue(panel.isVisible && shadow.isVisible, "\(message): the card and its shadow are both on screen")
        let margin = TEOuterShadowPanel.Cast.window(dark: false).margin
        let around = shadow.frame.insetBy(dx: margin, dy: margin)
        let body = try XCTUnwrap(shadow.casts[0].shadowPath?.boundingBoxOfPath, message)
        XCTAssertEqual(body.minX, margin, accuracy: 0.5, message)
        XCTAssertEqual(body.minY, margin, accuracy: 0.5, message)
        for (found, wanted) in [(around, panel.frame), (body.offsetBy(dx: shadow.frame.minX, dy: shadow.frame.minY), panel.frame)] {
            XCTAssertEqual(found.minX, wanted.minX, accuracy: 0.5, "\(message): the shadow's left side")
            XCTAssertEqual(found.minY, wanted.minY, accuracy: 0.5, "\(message): the shadow's bottom")
            XCTAssertEqual(found.width, wanted.width, accuracy: 0.5, "\(message): the shadow's width")
            XCTAssertEqual(found.height, wanted.height, accuracy: 0.5, "\(message): the shadow's height")
        }
    }

    /// The card of the first cell is open and the pointer goes on to each of `next`, the later ones while the card is
    /// still on its way. The card and its window are never hidden or made transparent, nothing opens again, and the
    /// words are the new cell's at once. Without Reduce Motion the card moves in the table's time, each movement from
    /// the frame on screen; with it the card is at the new cell at once.
    private func changes(_ id: String, through next: [Int], place: CardMovementPlace = .right) async throws {
        let row = try MovementRow.named(id)
        for reduceMotion in [false, true] {
            let shown = try await widget(reduceMotion: reduceMotion, place: place)
            try await point(at: shown.ids[0], shown)
            let panel = try XCTUnwrap(shown.dock.cardPanelForChecks)
            var now = 100.0
            shown.dock.cardMoveNow = { now }
            let hidings = CardMovementHidings()
            let watches = [
                panel.observe(\.isVisible, options: [.new]) { _, change in if change.newValue == false { hidings.count += 1 } },
                shown.dock.card.observe(\.isHidden, options: [.new]) { _, change in if change.newValue == true { hidings.count += 1 } },
            ]
            defer { watches.forEach { $0.invalidate() } }
            for index in next {
                let label = "\(id) [\(place), Reduce Motion \(reduceMotion), cell \(index)]"
                shown.dock.card.layer?.removeAllAnimations()
                let from = panel.frame, words = shown.dock.card.accessibilityLabel()
                try await point(at: shown.ids[index], shown)
                XCTAssertIdentical(shown.dock.cardPanelForChecks, panel, "\(label): reuse the same window")
                XCTAssertTrue(panel.isVisible, label)
                XCTAssertNil(animation("te.drawer.opacity", shown), "\(label): no opening animation on a changed cell")
                XCTAssertNil(animation("te.drawer.shift", shown), "\(label): no opening slide on a changed cell")
                XCTAssertEqual(shown.dock.card.layer?.opacity, 1, label)
                XCTAssertEqual(shown.dock.card.alphaValue, 1, label)
                XCTAssertEqual(panel.alphaValue, 1, label)
                XCTAssertNotEqual(shown.dock.card.accessibilityLabel(), words, "\(label): the new words on the first frame")
                XCTAssertEqual(shown.view.teMarkedSubscriptionIDForChecks, shown.ids[index], "\(label): the orange line at once")
                let top = try cellFrame(shown.ids[index], shown).maxY
                if reduceMotion {
                    XCTAssertNil(shown.dock.cardMoveForChecks, "\(label): no movement")
                    XCTAssertEqual(panel.frame.maxY, top, accuracy: 1, label)
                    try assertPlateFillsWindow(panel, shown, label)
                    continue
                }
                let move = try XCTUnwrap(shown.dock.cardMoveForChecks, "\(label): the card moves")
                XCTAssertEqual(move.from, from, "\(label): from the frame on screen")
                XCTAssertEqual(panel.frame, from, "\(label): no jump")
                XCTAssertEqual(move.to.maxY, top, accuracy: 0.5, "\(label): to the new cell's top")
                XCTAssertEqual(DockWidgetSpec.cardMove, row.seconds, accuracy: 1e-9)
                try assertPlateFillsWindow(panel, shown, label)
                now += row.seconds / 5
                shown.dock.stepCardMove()
                XCTAssertGreaterThan(panel.frame.maxY, min(from.maxY, move.to.maxY), "\(label): on its way")
                XCTAssertLessThan(panel.frame.maxY, max(from.maxY, move.to.maxY), "\(label): on its way")
                try assertPlateFillsWindow(panel, shown, label)
            }
            if !reduceMotion {
                let to = try XCTUnwrap(shown.dock.cardMoveForChecks).to
                now += row.seconds
                shown.dock.stepCardMove()
                XCTAssertNil(shown.dock.cardMoveForChecks, "\(id): the movement ends")
                XCTAssertEqual(panel.frame.maxY, to.maxY, accuracy: 1, id)
                XCTAssertEqual(panel.frame.height, to.height, accuracy: 1, id)
                try assertPlateFillsWindow(panel, shown, id)
            }
            XCTAssertEqual(hidings.count, 0, "\(id): the card never disappears")
        }
    }

    func testCardChangesCell() async throws { try await changes("card-change-cell", through: [1]) }
    func testCardChangesCellDockedLeft() async throws { try await changes("card-change-cell", through: [1], place: .left) }
    func testCardChangesCellFloating() async throws { try await changes("card-change-cell", through: [1], place: .floating) }
    func testCardChangesCellAgain() async throws { try await changes("card-change-again", through: [1, 2]) }

    /// #3048: the delays and the safe triangle on what the app runs, at the numbers of `DockWidgetSpec`: 300 ms to
    /// open, 120 ms to another cell, 220 ms while the pointer heads for the card across it, 250 ms to leave.
    func testCardDelaysAndSafeTriangleOnTheNormalEntry() async throws {
        let shown = try await widget(reduceMotion: false)
        let window = try XCTUnwrap(shown.view.window)
        let events = try XCTUnwrap(shown.view.nozzleEventDelegate)
        let controller = try XCTUnwrap(shown.dock.interactionControllerForChecks)
        var moving = 100.0
        shown.dock.cardMoveNow = { moving }
        let cells = try shown.ids.map { id in
            window.convertToScreen(shown.view.convert(try XCTUnwrap(shown.view.interactionAnchor(id)), to: nil))
        }
        let rest = cells.map { CGPoint(x: $0.midX, y: $0.midY) }
        func move(_ point: CGPoint, over id: String?) { shown.pointer.at = point; events.hoverNozzle(id) }
        func card(at time: Double) -> String? {
            shown.clock.elapsed = time; controller.refresh()
            return shown.dock.cardPlateForChecks == nil ? nil : controller.presentation?.card.subscriptionID
        }

        var since = shown.clock.elapsed
        move(rest[0], over: shown.ids[0])
        XCTAssertNil(card(at: since + 0.299), "no card before the 300 ms dwell")
        XCTAssertEqual(card(at: since + 0.301), shown.ids[0])

        // Two samples on the open card's cell, so the move to the next one does not head for the card.
        move(CGPoint(x: rest[0].x, y: rest[0].y + 1), over: shown.ids[0])
        move(rest[0], over: shown.ids[0])
        since = shown.clock.elapsed
        move(rest[1], over: shown.ids[1])
        XCTAssertEqual(shown.dock.interactionEnvironment().hoverDelay, DockWidgetSpec.hoverSwitch)
        XCTAssertEqual(card(at: since + 0.119), shown.ids[0], "119 ms on another cell: the card stays")
        XCTAssertEqual(card(at: since + 0.121), shown.ids[1])
        moving += 1
        shown.dock.stepCardMove()

        // From the card's own cell towards the card, across the cell below.
        let apex = CGPoint(x: cells[1].maxX - 2, y: cells[1].midY), crossing = CGPoint(x: cells[2].minX + 2, y: cells[2].midY)
        move(apex, over: shown.ids[1])
        move(CGPoint(x: apex.x, y: apex.y + 1), over: shown.ids[1])
        since = shown.clock.elapsed
        move(crossing, over: shown.ids[2])
        let panel = try XCTUnwrap(shown.dock.cardPanelForChecks)
        XCTAssertTrue(DockHoverTriangle.contains(crossing, apex: apex, card: panel.frame, tolerance: DockWidgetSpec.triangleTolerancePt),
                      "the path used here is inside the safe triangle")
        XCTAssertEqual(shown.dock.interactionEnvironment().hoveredID, shown.ids[2], "the pointer is on the third cell")
        XCTAssertEqual(shown.dock.interactionEnvironment().hoverDelay, DockWidgetSpec.triangleMax)
        XCTAssertEqual(card(at: since + 0.219), shown.ids[1], "heading for the card: it stays")
        XCTAssertNil(shown.dock.cardMoveForChecks, "and does not move")
        try assertShadowAroundCard(panel, shown, "heading for the card")
        XCTAssertEqual(card(at: since + 0.221), shown.ids[2], "at most 220 ms")

        since = shown.clock.elapsed
        move(CGPoint(x: 200, y: 200), over: nil)
        XCTAssertNotNil(card(at: since + 0.249))
        XCTAssertNil(animation("te.drawer.close", shown), "no closing before 250 ms")
        _ = card(at: since + 0.251)
        XCTAssertEqual(try XCTUnwrap(animation("te.drawer.close", shown), "closing after 250 ms").duration,
                       try MovementRow.named("card-close").seconds, accuracy: 1e-9)
    }

    /// #3048 with #2624: the card is a part of its cell, also after it moved. A press on the card that slid to
    /// another cell is that cell's press: it asks for the Deck with that subscription, and the card goes.
    func testAPressOnTheMovedCardOpensTheDeckForItsCell() async throws {
        let shown = try await widget(reduceMotion: false)
        shown.dock.cockpitEntryEnabled = true
        var opened: [String?] = []
        shown.dock.teWidgetEntryRequested = { id, _ in opened.append(id); return true }
        var now = 100.0
        shown.dock.cardMoveNow = { now }
        try await point(at: shown.ids[0], shown)
        try await point(at: shown.ids[1], shown)
        now += DockWidgetSpec.cardMove
        shown.dock.stepCardMove()

        let card = shown.dock.card
        let content = try XCTUnwrap(shown.dock.cardPanelForChecks?.contentView)
        let inWindow = card.convert(CGPoint(x: card.bounds.midX, y: 20), to: nil)
        let target = try XCTUnwrap(content.hitTest(content.superview?.convert(inWindow, from: nil) ?? inWindow))
        XCTAssertTrue(target === card, "a press on the card's words is the card's")
        func event(_ type: NSEvent.EventType) throws -> NSEvent {
            try XCTUnwrap(NSEvent.mouseEvent(with: type, location: inWindow, modifierFlags: [], timestamp: 0,
                windowNumber: card.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
        }
        target.mouseDown(with: try event(.leftMouseDown))
        target.mouseUp(with: try event(.leftMouseUp))
        XCTAssertEqual(opened, [shown.ids[1]], "the Deck for the cell the card is at, not the one it opened at")
        XCTAssertTrue(card.isHidden, "handing over to the Deck closes the card")
    }

    /// The pointer leaves widget and card; returns the closing animation, or nil when the card went at once.
    private func leave(_ shown: Shown) async throws -> CAAnimation? {
        shown.pointer.at = CGPoint(x: 200, y: 200)
        let events = try XCTUnwrap(shown.view.nozzleEventDelegate)
        events.hoverNozzle(nil)
        for _ in 0..<200 {
            if let closing = animation("te.drawer.close", shown) { return closing }
            if shown.dock.cardPlateForChecks == nil { return nil }
            shown.clock.elapsed += 0.1; shown.clock.wall.addTimeInterval(0.1)
            shown.dock.interactionControllerForChecks?.refresh()
            if let closing = animation("te.drawer.close", shown) { return closing }
            if shown.dock.cardPlateForChecks == nil { return nil }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("the card did not close")
        return nil
    }

    func testCardCloses() async throws {
        let row = try MovementRow.named("card-close")
        let moving = try await widget(reduceMotion: false)
        try await point(at: moving.ids[0], moving)
        let found = try await leave(moving)
        let closing = try XCTUnwrap(found, "the closing moves")
        XCTAssertEqual(closing.duration, row.seconds, accuracy: 1e-9)

        for place in [CardMovementPlace.right, .left, .floating] {
            let still = try await widget(reduceMotion: true, place: place)
            try await point(at: still.ids[0], still)
            let found = try await leave(still)
            let group = try XCTUnwrap(found as? CAAnimationGroup, "\(place): the card fades before dismissal")
            XCTAssertEqual(group.duration, row.reducedSeconds, accuracy: 1e-9)
            let parts = try XCTUnwrap(group.animations)
            XCTAssertEqual(parts.count, 1, "\(place): no slide")
            let fade = try XCTUnwrap(parts.first as? CABasicAnimation)
            XCTAssertEqual(fade.keyPath, "opacity")
            XCTAssertEqual(fade.toValue as? Double, 0)
            XCTAssertEqual(fade.duration, row.reducedSeconds, accuracy: 1e-9)
        }
    }

    /// #3048 with the shadow panel of #2981: on every frame the shadow lies around the card's window. AppKit moves a
    /// child window with its owner but never resizes it, so the second card here is taller than the other two.
    private func shadowFollows(reduceMotion: Bool, place: CardMovementPlace) async throws {
        let label = "[\(place), Reduce Motion \(reduceMotion)]"
        let shown = try await widget(reduceMotion: reduceMotion, place: place, twoQuotas: true)
        var now = 100.0
        shown.dock.cardMoveNow = { now }

        try await point(at: shown.ids[0], shown)
        let panel = try XCTUnwrap(shown.dock.cardPanelForChecks), shadow = try XCTUnwrap(shown.dock.cardShadow)
        let layer = try XCTUnwrap(shadow.contentView?.layer)
        try assertShadowAroundCard(panel, shown, "\(label) opening")
        XCTAssertEqual(layer.opacity, 1, label)
        XCTAssertEqual(layer.animation(forKey: "te.shadow.fade")?.duration ?? 0,
                       try XCTUnwrap(animation("te.drawer.opacity", shown)).duration, accuracy: 1e-9, "\(label): comes in with the card")
        XCTAssertEqual(layer.mask == nil, reduceMotion, "\(label): shows no more of the outline than the drawer shows of the card")

        for index in [1, 2, 1] {
            let from = panel.frame
            try await point(at: shown.ids[index], shown)
            try assertShadowAroundCard(panel, shown, "\(label) cell \(index), first frame")
            if !reduceMotion {
                let to = try XCTUnwrap(shown.dock.cardMoveForChecks, label).to
                XCTAssertGreaterThan(abs(to.height - from.height), 4, "\(label): the card changes its height on the way")
                // The last pass turns round on the way: the third cell is left before the card is there.
                for step in 1...(index == 2 ? 5 : 20) {
                    now += 0.008
                    shown.dock.stepCardMove()
                    try assertShadowAroundCard(panel, shown, "\(label) cell \(index), step \(step)")
                }
                XCTAssertEqual(shown.dock.cardMoveForChecks == nil, index != 2, label)
            }
            XCTAssertEqual(layer.opacity, 1, label)
        }

        let closing = try await leave(shown)
        XCTAssertEqual(layer.opacity, 0, "\(label): goes with the card")
        XCTAssertEqual(layer.animation(forKey: "te.shadow.fade")?.duration ?? 0, try XCTUnwrap(closing).duration,
                       accuracy: 1e-9, "\(label): goes in the card's time")
        for _ in 0..<200 where shown.dock.cardPlateForChecks != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(panel.isVisible, "\(label): the card is gone")
        XCTAssertFalse(shadow.isVisible, "\(label): and no shadow is left")
        XCTAssertNil(shadow.parent, label)
    }

    func testTheShadowFollowsTheCard() async throws {
        for place in [CardMovementPlace.right, .left, .floating] { try await shadowFollows(reduceMotion: false, place: place) }
    }
    func testTheShadowFollowsTheCardUnderReduceMotion() async throws { try await shadowFollows(reduceMotion: true, place: .right) }

    /// #2981: a drawer closes with its shadow faded out. The reason card of a widget with nothing to read is placed
    /// without opening a drawer, and has its shadow all the same.
    func testTheReasonCardAfterAClosedCardHasItsShadow() async throws {
        let shown = try await widget(reduceMotion: false)
        try await point(at: shown.ids[0], shown)
        let closing = try await leave(shown)
        XCTAssertNotNil(closing, "the card slides away")
        let faded = try XCTUnwrap(shown.dock.cardShadow?.contentView?.layer)
        XCTAssertEqual(faded.opacity, 0, "and its shadow fades with it")
        for _ in 0..<200 where shown.dock.cardPlateForChecks != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(shown.dock.cardPlateForChecks, "the card is gone")

        try await shown.engine.send(rows(removed: true))
        for _ in 0..<1000 where shown.view.emptyStationRectForChecks == nil { try await Task.sleep(for: .milliseconds(10)) }
        let station = try XCTUnwrap(shown.view.emptyStationRectForChecks, "the widget has nothing to read")
        shown.view.hoverEmptyStationForChecks(atLocal: CGPoint(x: station.midX, y: station.midY))
        XCTAssertTrue(shown.dock.emptyCardShownForChecks, "the reason card is open")
        let shadow = try XCTUnwrap(shown.dock.cardShadow)
        XCTAssertNotNil(shadow.parent, "the shadow lies under it")
        XCTAssertEqual(shadow.contentView?.layer?.opacity, 1, "and is not left faded out")
    }
}
