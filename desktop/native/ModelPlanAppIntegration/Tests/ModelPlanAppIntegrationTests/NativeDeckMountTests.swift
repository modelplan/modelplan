// SPDX-License-Identifier: MIT
import AppKit
@testable import ModelPlanCockpitWeb
import ModelPlanEngineClient
@testable import ModelPlanTEShell
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class NativeDeckMountTests: XCTestCase {
    func testNoModelDoesNotLightOrEmphasizeATier() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        deck.apply(.init(context: "fixture", viewRevision: 1, lamps: [],
                         disabled: [.init(partId: "knob", reason: "No efforts")],
                         recommendedTier: .h, a11ySummary: "No model"))
        XCTAssertNil(deck.controls.currentTier)
        XCTAssertNil(deck.controls.recommendedTier)
    }

    func testExtraNeedleStaysOnScaleThroughKeyboardHelpAndStepsLeftToMax() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full,
                                                        reduceMotion: true, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events: [HardwareInputEvent] = []
        deck.onInput = { events.append($0.event) }
        let ladder = HardwareKnobLadder(stops: [
            .init(tier: .l, angle: -120), .init(tier: .m, angle: -60), .init(tier: .h, angle: 0),
            .init(tier: .xh, angle: 60), .init(tier: .max, angle: 120), .init(label: "EXTR", angle: 180)
        ], currentIndex: 5)

        @MainActor func apply(help: Bool) {
            deck.apply(.init(context: "models", viewRevision: 1, lamps: [], disabled: [], knobLadder: ladder,
                             a11ySummary: "Models", focus: .focusRequest(.init(partId: help ? "lcd-main" : "knob")),
                             inputLock: help ? .init(reason: "Keyboard shortcuts are open") : nil))
        }
        @MainActor func press(_ code: UInt16, _ characters: String) throws {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code))
            XCTAssertTrue(deck.routeKey(event))
        }

        apply(help: false)
        XCTAssertEqual(deck.metal.displayedKnobAngle, 120)
        try press(44, "?")
        XCTAssertEqual(events.last, .key(.init(key: "?", code: "Slash", modifiers: [.shift], isRepeat: false)))
        apply(help: true)
        XCTAssertFalse(deck.input.knob.enabled)
        XCTAssertEqual(deck.metal.displayedKnobAngle, 120)
        try press(53, "\u{1b}")
        apply(help: false)
        XCTAssertTrue(deck.input.knob.enabled)
        XCTAssertEqual(deck.metal.displayedKnobAngle, 120)
        try press(123, "\u{F702}")
        XCTAssertEqual(events.last, .knobStep(.init(partId: "knob", tier: .max)))
    }

    func testLCDEnvelopeExcludesKeysAndSeams() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let page = WKWebView()
        let root = NSView(frame: deck.surfaceBounds)
        deck.install(page, in: root)
        deck.place(in: root.bounds, scale: 1)
        XCTAssertEqual(page.frame.size, CGSize(width: 460, height: 460))
        XCTAssertNotNil(deck.lcd.hitTest(NSPoint(x: 200, y: 100)))
        XCTAssertNil(deck.lcd.hitTest(NSPoint(x: 200, y: 435)))
        XCTAssertNotNil(deck.lcd.hitTest(NSPoint(x: 380, y: 455)))
    }
}

import ModelPlanSettings
import ModelPlanShellInterface

extension NativeDeckMountTests {
    private func deckBundle(at root: URL) throws -> VerifiedCockpitBundle {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let html = Data("<!doctype html><title>deck</title>".utf8)
        try html.write(to: root.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "official", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
        return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    }

    func testColdOpenDrawsSavedDeckFinishOnFirstFrame() async throws {
        let app = NSApplication.shared
        let previous = app.appearance
        defer { app.appearance = previous }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let bundle = try JourneyDeckPage.officialBundle(skipIfMissing: true)
        let capture = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")
        let data = try WireDecoder.decode(WireCockpitData.self, from: Data(contentsOf: capture))
        let package = root.appendingPathComponent("ModelPlan.app")
        let contents = package.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: [CommunityConsentBundleIdentity.ownerTestKey: true],
                                           format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))

        let cases: [(SettingsTheme, CockpitAppearance.Skin, NSAppearance.Name, String)] = [
            (.day, .teSilver, .darkAqua, "silver"), (.night, .teBlack, .aqua, "black"),
            (.system, .teSystem, .aqua, "silver"), (.system, .teSystem, .darkAqua, "black")
        ]
        for (saved, skin, system, expected) in cases {
            app.appearance = try XCTUnwrap(NSAppearance(named: system))
            XCTAssertEqual(app.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]), system)
            let url = root.appendingPathComponent("settings.json")
            let writer = try SettingsStore(url: url)
            try await writer.update { $0.te.appearance = saved; $0.motion = .off }
            let store = try SettingsStore(url: url)
            let owner = CockpitConsoleOwner(bundle: package, settingsStore: store)
            owner.hasSubscriptions = { true }
            owner.adoptAppearance(await store.snapshot(), applied: nil)
            // adoptAppearance pins the incoming theme to night even when the saved skin is silver.
            XCTAssertEqual(owner.appearance.skin, skin)
            XCTAssertEqual(owner.appearance.theme, .night)
            let coordinator = EngineCockpitCoordinator { context in
                let page = owner.makePage(context: context, verified: bundle)
                #if MODELPLAN_TEST_ONLY_SPI
                page.verificationIgnoreDesktopOcclusion = true
                #endif
                return page
            }
            let client = RouteClient()
            await client.suspendCockpit()
            owner.coordinator = coordinator
            tearDownOnMain { await client.stop() }
            defer {
                coordinator.close()
                owner.coordinator = nil
            }
            coordinator.bind(client: client)
            let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                                                 floor: .init(storeEpoch: "test", generation: 1), revision: 1)
            await coordinator.consume(.context(delivery))
            coordinator.updateAppearance(owner.appearance)
            var renders = 0
            coordinator.onRenderVerified = { renders += 1 }
            XCTAssertFalse(coordinator.prewarmEnabled)
            XCTAssertNil(owner.currentPage)

            func open() throws -> (CockpitWindowController, NativeDeckMount) {
                coordinator.open()
                let page = try XCTUnwrap(owner.currentPage)
                let window = try XCTUnwrap(page.window)
                let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
                // Stay in the open turn, before a page reply can correct a wrongly mounted scene.
                XCTAssertEqual(deck.metal.scene.theme, expected, "\(skin) under \(system)")
                if deck.metal.drawCount == 0 { deck.metal.draw() }
                XCTAssertGreaterThan(deck.metal.drawCount, 0)
                XCTAssertEqual(deck.metal.scene.theme, expected)
                return (page, deck)
            }

            func waitFor(_ event: String, _ ready: () async -> Bool) async throws {
                let deadline = ContinuousClock.now.advanced(by: .seconds(30))
                while !(await ready()) {
                    guard ContinuousClock.now < deadline else {
                        XCTFail("Missing \(event) for \(skin) under \(system)")
                        throw CancellationError()
                    }
                    // A sleep, not a yield: a spinning main actor competes with the page it is waiting for (#4477).
                    try await Task.sleep(for: .milliseconds(10))
                }
            }

            func checkRendered(_ page: CockpitWindowController, _ deck: NativeDeckMount, after count: Int) async throws {
                try await waitFor("rendered content and layout") {
                    renders > count && deck.lastFrame != nil && page.layout != nil
                }
                XCTAssertTrue(coordinator.presentedPageRendered)
                XCTAssertTrue(owner.currentPage === page)
                XCTAssertTrue(deck.window === page.window)
                XCTAssertTrue((page.deck as? NativeDeckMount) === deck)
                XCTAssertFalse(deck.frame.isEmpty)
                XCTAssertEqual(deck.metal.scene.theme, expected)
            }

            func answerQuery(_ page: CockpitWindowController, _ deck: NativeDeckMount) async throws {
                try await waitFor("visible cockpit query") {
                    guard page.visibilityFence.isConfirmedVisible else { return false }
                    return await client.cockpitPending
                }
                let count = renders
                let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                                consentGeneration: delivery.floor.generation, data: data)
                await coordinator.consume(.response(requestID: .string(UUID().uuidString),
                                                    .cockpit(.init(envelope: envelope, delivery: delivery))))
                // RouteClient holds the call until the test releases it. The reply travels through consume().
                await client.failCockpit()
                #if DEBUG
                // The next refresh must start a new query, even when the render arrives first.
                await coordinator.joinCurrentQueryForVerification()
                #endif
                try await checkRendered(page, deck, after: count)
            }

            let (first, deck) = try open()
            try await answerQuery(first, deck)
            coordinator.refresh()
            try await answerQuery(first, deck)

            func hideForReopen() async throws {
                // A rendered receipt can precede the return of callAsyncJavaScript. Invalidation
                // drops queued work but keeps the active call ahead of the clear on the hidden page.
                try await waitFor("visible Deck with no outstanding page calls") {
                    first.visibilityFence.isConfirmedVisible && !first.bridge.hasPendingDisplay &&
                        first.delivery.outstanding == 0 && !first.awaitingShown && !first.arriving &&
                        !first.animation.isMoving && first.fadeEntranceTiming == nil
                }
                let revision = first.bridge.viewRevision
                print("Deck close skin=\(skin) appearance=\(system) revision=\(revision) outstanding=\(first.delivery.outstanding)")
                first.keepClearedPageAfterClose = true
                coordinator.requestClose()
                // The coordinator leaves `presented` when the clear has ended: by the page's receipt, or with the page gone.
                try await waitFor("hidden page, its clear ended") { !coordinator.presented && !first.isClearingAfterClose }
                XCTAssertTrue(owner.currentPage === first)
                let window = try XCTUnwrap(first.window, "The app threw the hidden page away instead of keeping it: see the "
                    + "page-failure log line (clearDeadline: the page sent no clear receipt within the app's 2 s)")
                XCTAssertFalse(window.isVisible)
                XCTAssertFalse(first.bridge.blocked)
                XCTAssertFalse(first.delivery.clearPending)
                XCTAssertEqual(first.bridge.viewRevision, revision + 1)
                try await waitFor("clear call completion") { first.delivery.outstanding == 0 }
                print("Deck clear acknowledged revision=\(first.bridge.viewRevision) retained=\(owner.currentPage === first)")
            }

            // Exercise both the retained window and the next open after releasing it.
            try await hideForReopen()
            let retainedCount = renders
            let (retained, retainedDeck) = try open()
            XCTAssertTrue(retained === first)
            XCTAssertTrue(retainedDeck === deck)
            try await checkRendered(retained, retainedDeck, after: retainedCount)
            try await answerQuery(retained, retainedDeck)

            try await hideForReopen()
            coordinator.releaseWarmPage()
            XCTAssertNil(first.window)
            XCTAssertFalse(coordinator.prewarmEnabled)
            let count = renders
            let (reopened, replacement) = try open()
            XCTAssertFalse(reopened === first)
            XCTAssertFalse(replacement === deck)
            try await checkRendered(reopened, replacement, after: count)
            try await answerQuery(reopened, replacement)
        }
    }

    #if MODELPLAN_TEST_ONLY_SPI
    func testReleaseDuringCloseCannotCommitAndReversalStartsClean() throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let bundle = try deckBundle(at: root)
        let appearance = CockpitAppearance(theme: .day, locale: .en, profile: .full, reduceMotion: false, skin: .teSilver)
        let page = CockpitWindowController(bundle: bundle,
            context: try .init(sessionID: UUID(), storeEpoch: "test", generation: 1),
            appearance: appearance, anchor: { CGRect(x: 300, y: 700, width: 20, height: 20) })
        defer { page.discard() }
        let deck = try NativeDeckMount(appearance: appearance)
        page.makeNativeDeck = { _ in deck }
        page.verificationIgnoreDesktopOcclusion = true
        page.open()
        XCTAssertTrue(page.hasNativeDeck)
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        let frame = HardwareFrame(context: "close", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 0, a11ySummary: "")
        deck.apply(frame)
        let lever = try XCTUnwrap(deck.input.parts["range-lever"])
        let right = CGPoint(x: lever.bounds.maxX - 1, y: lever.bounds.midY)
        deck.input.begin(lever, at: right, forceTouch: true)
        page.closeAnimated()
        events.removeAll()
        deck.apply(frame)
        deck.input.end(lever, at: right)
        XCTAssertFalse(lever.accessibilityPerformIncrement())
        XCTAssertTrue(events.isEmpty)
        page.open()
        events.removeAll()
        deck.input.end(lever, at: right)
        XCTAssertTrue(events.isEmpty)
        XCTAssertTrue(lever.accessibilityPerformIncrement())
        XCTAssertEqual(events.last, .slider(.init(partId: lever.id, phase: .committed, position: 1)))
    }

    func testNativePageWaitsForKnownSubscriptionsBeforeFirstReading() async throws {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../").standardizedFileURL
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let manifest = try? Data(contentsOf: root.appendingPathComponent("bundle-manifest.json")) else {
            throw XCTSkip("Requires the official cockpit bundle")
        }
        _ = NSApplication.shared
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: try SettingsStore(url: directory.appendingPathComponent("settings.json")))
        owner.appearance = .init(theme: .day, locale: .zhCN, profile: .full, reduceMotion: true, skin: .teSilver)
        for connected in [true, false] {
            owner.hasSubscriptions = { connected }
            let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1), verified: bundle)
            defer { page.discard() }
            page.verificationIgnoreDesktopOcclusion = true
            page.prewarm()
            let web = try XCTUnwrap(page.verificationWebView)
            for _ in 0..<250 where page.queryTicket == nil { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertNotNil(page.queryTicket)
            page.open()
            XCTAssertEqual(page.verificationShellState?.busy, connected)
            let body = try await web.evaluateJavaScript("document.body.innerText") as? String
            XCTAssertEqual(body?.contains("正在读取额度"), connected)
            XCTAssertEqual(body?.contains("还没有订阅"), !connected)
            let window = try XCTUnwrap(page.window)
            let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
            for _ in 0..<100 where deck.lastFrame == nil { try await Task.sleep(for: .milliseconds(10)) }
            deck.input.fullKeyboardAccess = { false }
            let point = CGPoint(x: window.frame.midX, y: window.frame.midY)
            for button in [NSEvent.EventType.leftMouseDown, .rightMouseDown, .otherMouseDown] {
                let tab = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                    timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "\t",
                    charactersIgnoringModifiers: "\t", isARepeat: false, keyCode: 48))
                XCTAssertTrue(deck.routeKey(tab))
                XCTAssertNotNil(deck.input.focusRing)
                page.localPress(in: window, at: point, eventType: button)
                XCTAssertNil(deck.input.focusRing)
            }
        }
    }

    #endif

    /// The Deck's click list. A scene is a page, a view (`all` or one tool), a state of the readings and the clicks that
    /// open it further. A row names the scenes it is for by a pattern, what the click sends, and what must be different
    /// afterwards: `expect` in the words of `deck-lcd-probe.js` and the hardware frame. A row without `expect` changes
    /// nothing. `dead` marks a click that should work and does not. The WebKit check in
    /// desktop/tests/cockpit/browser/deck-click-list.spec.mjs runs every row in every scene of the same list.
    private struct ClickList: Decodable {
        struct Scene: Decodable {
            let id: String, page: String, view: String, state: String
            let open: [String]?
        }
        struct Row: Decodable {
            let element: String, event: String, target: String, scenes: String, visibleChange: String
            let expect: [String: String]?
            let dead: String?
        }
        let scenes: [Scene]
        let rows: [Row]

        func matching(_ scene: String) -> [Row] {
            rows.filter { scene.range(of: "^(?:\($0.scenes))$", options: .regularExpression) != nil }
        }
        /// Each part of the shell once for each thing its press sends.
        var hardware: [Row] {
            var seen = Set<String>()
            return rows.filter { $0.target != "lcd" && seen.insert($0.element + " " + $0.event).inserted }
        }
    }

    private func clickList() throws -> ClickList {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "deck-click-list", withExtension: "json"))
        let list = try JSONDecoder().decode(ClickList.self, from: Data(contentsOf: url))
        XCTAssertEqual(Set(list.scenes.map(\.id)).count, list.scenes.count, "Duplicate click-list scene")
        XCTAssertTrue(list.rows.allSatisfy { !$0.element.isEmpty && !$0.visibleChange.isEmpty })
        for scene in list.scenes {
            let elements = list.matching(scene.id).map(\.element)
            XCTAssertEqual(Set(elements).count, elements.count, "Duplicate click-list element in \(scene.id)")
        }
        return list
    }

    /// AppKit keeps the number of a press in 16 signed bits: it is negative on a Mac that has been up for long, and 0 on
    /// a press made by software.
    private static let pressNumbers = [-25_818, 0, 1]

    private func mouse(_ type: NSEvent.EventType, at point: CGPoint, in window: NSWindow, number: Int) throws -> NSEvent {
        let event = try XCTUnwrap(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            eventNumber: number, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0))
        XCTAssertEqual(event.eventNumber, number, "the event carries the number under test")
        XCTAssertTrue(event.window === window)
        return event
    }

    /// A press takes the way of a real one: the application, its event monitors, the Deck's own window, its hit test and
    /// first responder. Accessibility presses and `DeckInput.begin` skip all of these.
    func testEveryPartActsOnceForAPressThroughTheDeckWindow() throws {
        _ = NSApplication.shared
        #if MODELPLAN_TEST_ONLY_SPI
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("<!doctype html><title>deck</title>".utf8)
        try html.write(to: root.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "official", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        #endif
        let placement = (usable: CGRect(x: 0, y: 0, width: 1024, height: 768),
                         anchor: CGRect(x: 300, y: 700, width: 20, height: 20))

        let rows = try clickList().hardware
        let plain = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .m, sliderPosition: 0, a11ySummary: "")
        let comparing = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                      currentTier: .m, previewTier: .xh, sliderPosition: 0, a11ySummary: "")
        // One action of the user: the comparison ends and the knob is back on the current tier.
        let backToCurrent: [HardwareInputEvent] = [.knobStep(.init(partId: "knob", tier: .m)),
                                                   .knobPreviewExit(.init(partId: "knob"))]
        var widths = Set<CGFloat>()
        for reduced in [false, true] {
            let size: CockpitSize = reduced ? .percent80 : .percent100
            let appearance = CockpitAppearance(theme: .day, locale: .en, profile: .full, reduceMotion: true,
                                               size: size, skin: .teSilver)
            let clock = TEManualClock()
            let deck = try NativeDeckMount(appearance: appearance)
            deck.input = DeckInput(deck: deck, clock: clock)
            #if MODELPLAN_TEST_ONLY_SPI
            let page = CockpitWindowController(bundle: bundle,
                context: try .init(sessionID: UUID(), storeEpoch: "test", generation: 1),
                appearance: appearance, anchor: { placement.anchor })
            defer { page.discard() }
            page.makeNativeDeck = { _ in deck }
            page.verificationPlacement = placement
            page.verificationIgnoreDesktopOcclusion = true
            page.open()
            XCTAssertTrue(page.hasNativeDeck)
            let window = try XCTUnwrap(page.window)
            #else
            // The hosted hardware test supplies its own frames. A controller with a stub page
            // can suspend input in response to the runner's window visibility or app activation.
            let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: placement.usable, anchor: placement.anchor, size: size))
            let window = CockpitPanel(contentRect: fit.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.hidesOnDeactivate = false
            window.isReleasedWhenClosed = false
            defer { window.close() }
            let root = NSView(frame: CGRect(origin: .zero, size: fit.frame.size))
            window.contentView = root
            deck.install(WKWebView(), in: root)
            deck.place(in: root.bounds, scale: fit.scale)
            window.orderFront(nil)
            #endif
            widths.insert(deck.frame.width)
            var sequence = 0
            deck.nextPointer = { sequence += 1; return sequence }
            var events = [HardwareInputEvent]()
            deck.onInput = { input in
                if case .focusChanged = input.event { return }
                events.append(input.event)
            }
            deck.apply(plain)

            // Discover the native targets independently of the inventory, then require a row for
            // every target. The rows drive the clicks and the exact expected hardware messages.
            var targets = [String: CGPoint]()
            var knobTargets = [String: CGPoint]()
            for (id, view) in deck.input.parts {
                XCTAssertTrue(deck.input.canUse(view), id)
                let middle = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
                switch view.part.kind {
                case .knob:
                    let rect = view.part.rect
                    let center = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
                    knobTargets["knob-cap"] = center
                    knobTargets["knob-rim"] = CGPoint(x: center.x + 24, y: center.y)
                case .slider:
                    for position in 0..<3 {
                        let target = CGPoint(x: view.bounds.width * (CGFloat(position) + 0.5) / 3, y: middle.y)
                        targets["\(id)-\(position)"] = view.convert(target, to: nil)
                    }
                default:
                    targets[id] = view.convert(middle, to: nil)
                }
            }
            // Tier points are kept in design coordinates until dispatch. Other targets
            // are inside actual views, whose centers are already in window coordinates.
            var tierTargets = [String: (level: TEEffortLevel, rect: CGRect)]()
            typealias Print = TEDesignParams.DeckPrint
            for level in TEEffortLevel.allCases {
                let lampID = "tier-lamp-" + level.code.lowercased()
                let rect = try XCTUnwrap(deck.surface.parts.first { $0.id == lampID }).rect
                let lamp = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
                let label = CGPoint(x: lamp.x + Print.tierDX[level.rawValue], y: lamp.y + Print.tierDY[level.rawValue])
                let size = (level.code as NSString).size(withAttributes: [
                    .font: NSFont.systemFont(ofSize: Print.tierSize, weight: .medium)
                ])
                tierTargets["tier-\(level.code)-lamp"] = (level, CGRect(x: rect.x, y: rect.y, width: rect.w, height: rect.h))
                tierTargets["tier-\(level.code)-label"] = (level, CGRect(x: label.x - size.width / 2,
                    y: label.y - size.height / 2, width: size.width, height: size.height))
            }
            XCTAssertEqual(Set(targets.keys).union(tierTargets.keys).union(knobTargets.keys), Set(rows.map(\.element)), "Deck click-list coverage")

            for row in rows {
                let frame: HardwareFrame
                let expected: (Int) -> [HardwareInputEvent]
                if row.event == "commit" {
                    frame = plain
                    expected = { gen in [.commit(.init(partId: row.target, pointerGen: gen))] }
                } else if row.event == "return-current" {
                    frame = comparing
                    expected = { _ in backToCurrent }
                } else if row.event.hasPrefix("slider:") {
                    let position = try XCTUnwrap(Int(row.event.dropFirst("slider:".count)))
                    frame = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                          currentTier: .m, sliderPosition: (position + 1) % 3, a11ySummary: "")
                    expected = { _ in [.slider(.init(partId: row.target, phase: .committed, position: position))] }
                } else if row.event.hasPrefix("knob-step:") {
                    let tier = try XCTUnwrap(HardwareTier(rawValue: String(row.event.dropFirst("knob-step:".count))))
                    frame = plain
                    expected = { _ in [.knobStep(.init(partId: row.target, tier: tier))] }
                } else if row.event == "none" {
                    // The tier that already shows: the current one, or the one being compared.
                    frame = row.element.hasPrefix("tier-M-") ? plain : comparing
                    expected = { _ in [] }
                } else {
                    XCTFail("Unknown click-list event: \(row.event)")
                    continue
                }
                for number in Self.pressNumbers {
                    #if MODELPLAN_TEST_ONLY_SPI
                    let holdModes = [false, true]
                    #else
                    let holdModes = [false]
                    #endif
                    for held in holdModes {
                        deck.apply(frame)
                        let point: CGPoint
                        let tier = tierTargets[row.element]
                        let center = tier.map { CGPoint(x: $0.rect.midX, y: $0.rect.midY) } ?? knobTargets[row.element]
                        if let center {
                            let physical = deck.controls.frame
                            let design = deck.surfaceBounds
                            let transform = CGAffineTransform(scaleX: physical.width / design.width,
                                                              y: physical.height / design.height)
                            let scaled = center.applying(transform)
                            let inMount = CGPoint(x: physical.minX + scaled.x, y: physical.minY + scaled.y)
                            point = deck.convert(inMount, to: nil)
                            let logical = deck.controls.layoutPoint(inParent: deck.convert(point, from: nil))
                            let knob = try XCTUnwrap(deck.input.parts["knob"])
                            let diagnostic = "\(row.element), deck \(deck.frame), controls \(physical), knob frame \(knob.frame), design center \(center), window click \(point), logical click \(logical)"
                            XCTAssertEqual(logical.x, center.x, accuracy: 0.01, diagnostic)
                            XCTAssertEqual(logical.y, center.y, accuracy: 0.01, diagnostic)
                            XCTAssertTrue(deck.bounds.contains(inMount), diagnostic)
                            XCTAssertTrue(knob.frame.contains(logical), diagnostic)
                            if let tier {
                                XCTAssertEqual(deck.input.tier(at: logical), tier.level, diagnostic)
                                let rect = tier.rect.applying(transform).offsetBy(dx: physical.minX, dy: physical.minY)
                                if number == Self.pressNumbers.first && !held {
                                    print("DECK-TIER-GEOMETRY", row.element, "physical frame", rect, diagnostic)
                                }
                            }
                            XCTAssertTrue(deck.controls.hitTest(inMount) === knob, diagnostic)
                        } else {
                            point = try XCTUnwrap(targets[row.element], row.element)
                        }
                        events.removeAll()
                        let previousSequence = sequence
                        let down = try mouse(.leftMouseDown, at: point, in: window, number: number)
                        // Exercise the window's own dispatch as well as the application's event-monitor path.
                        if held { NSApplication.shared.sendEvent(down) } else { window.sendEvent(down) }
                        if held {
                            // Shorter than the knob's press-and-hold comparison. The page's answer to the focus move arrives now.
                            clock.advance(120)
                            deck.apply(frame)
                        }
                        let up = try mouse(.leftMouseUp, at: point, in: window, number: number)
                        if held { NSApplication.shared.sendEvent(up) } else { window.sendEvent(up) }
                        XCTAssertEqual(sequence, previousSequence + 1, "one pointer transaction for \(row.element), event number \(number)")
                        XCTAssertEqual(events, expected(sequence),
                                       "\(row.element), event number \(number), held \(held), deck width \(deck.frame.width)")
                        clock.advance(1_000)
                    }
                }
            }
        }
        XCTAssertEqual(widths, [464, 580], "the Deck was pressed at 80% and 100%")
    }

    #if MODELPLAN_TEST_ONLY_SPI
    /// The same press through the hardware link and the official page, to the frame that answers it.
    func testAPressThroughTheDeckWindowReachesThePageAndItsAnswerReturns() async throws {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../").standardizedFileURL
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let manifest = try? Data(contentsOf: root.appendingPathComponent("bundle-manifest.json")) else {
            throw XCTSkip("Requires the official cockpit bundle")
        }
        _ = NSApplication.shared
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let data = try JSONDecoder().decode(WireCockpitData.self,
            from: Data(contentsOf: repo.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: try SettingsStore(url: directory.appendingPathComponent("settings.json")))
        owner.appearance = .init(theme: .day, locale: .en, profile: .full, reduceMotion: true, skin: .teSilver)
        owner.hasSubscriptions = { true }
        let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1), verified: bundle)
        defer { page.discard() }
        page.verificationIgnoreDesktopOcclusion = true
        // The test process is never the active application; the page acts only for the key window of an active one.
        page.verificationApplicationActive = { true }
        var rendered = false, closes = 0
        page.onRendered = { rendered = true }
        page.onReady = { [weak page] in
            if let ticket = page?.queryTicket { page?.display(data, ticket: ticket) }
        }
        page.verificationCloseStarted = { _ in closes += 1 }
        page.open()
        let window = try XCTUnwrap(page.window)
        let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)

        @MainActor func wait(_ what: String, _ done: @MainActor () -> Bool) async throws {
            let end = ContinuousClock.now.advanced(by: .seconds(30))
            while !done() {
                guard ContinuousClock.now < end else { XCTFail("no " + what); throw CancellationError() }
                try await Task.sleep(for: .milliseconds(10))
            }
        }
        @MainActor func lit(_ id: String) -> Bool {
            deck.lastFrame?.lamps.first { $0.partId == id + "-lamp" }?.state == .orange
        }
        try await wait("first page with data") { rendered && lit("key-page-quota") }

        let link = try XCTUnwrap(deck.onInput)
        let nextPointer = deck.nextPointer
        var pointerTransactions = 0
        deck.nextPointer = {
            pointerTransactions += 1
            return nextPointer()
        }
        var sent = [HardwareInputEvent]()
        deck.onInput = { input in
            if case .focusChanged = input.event {} else { sent.append(input.event) }
            link(input)
        }
        @MainActor func press(_ id: String, across: CGFloat = 0.5, number: Int, held: Bool = false) async throws {
            let view = try XCTUnwrap(deck.input.parts[id])
            XCTAssertTrue(deck.input.canUse(view), id)
            let point = view.convert(CGPoint(x: view.bounds.width * across, y: view.bounds.midY), to: nil)
            sent.removeAll()
            let before = pointerTransactions
            window.sendEvent(try mouse(.leftMouseDown, at: point, in: window, number: number))
            if held { try await Task.sleep(for: .milliseconds(120)) }
            window.sendEvent(try mouse(.leftMouseUp, at: point, in: window, number: number))
            XCTAssertEqual(pointerTransactions, before + 1, id)
        }
        let rows = try clickList().hardware
        let pages = rows.filter { $0.target.hasPrefix("key-page-") }
        XCTAssertEqual(pages.count, 4)
        let ranges = rows.filter { $0.event.hasPrefix("slider:") }
        for number in Self.pressNumbers {
            // Start on each page and click each other page, checking the actual returned hardware frame.
            for source in pages {
                try await press(source.target, number: number)
                try await wait(source.visibleChange) { lit(source.target) }
                for destination in pages where destination.target != source.target {
                    try await press(destination.target, number: number, held: destination.target == "key-page-where")
                    try await wait(destination.visibleChange) { lit(destination.target) }
                    XCTAssertEqual(sent.count, 1, destination.element)
                    guard case .commit(let commit)? = sent.first else {
                        XCTFail("\(destination.element) sent no commit")
                        continue
                    }
                    XCTAssertEqual(commit.partId, destination.target)
                    try await press(source.target, number: number)
                    try await wait(source.visibleChange) { lit(source.target) }
                }
                for row in ranges {
                    let range = try XCTUnwrap(Int(row.event.dropFirst("slider:".count)))
                    if deck.lastFrame?.sliderPosition == range {
                        try await press(row.target, across: (CGFloat((range + 1) % 3) + 0.5) / 3, number: number)
                        try await wait("different range") { deck.lastFrame?.sliderPosition != range }
                    }
                    try await press(row.target, across: (CGFloat(range) + 0.5) / 3, number: number)
                    try await wait(row.visibleChange) { deck.lastFrame?.sliderPosition == range }
                    XCTAssertEqual(sent, [.slider(.init(partId: row.target, phase: .committed, position: range))])
                }
            }
        }
        try await press("key-alert", number: 0)
        try await wait("Alerts open") { deck.ownsDeckInput }
        try await press("key-alert", number: 0)
        try await wait("Alerts closed") { !deck.ownsDeckInput }

        // Settings takes key. Closing it can leave another application frontmost.
        let (manager, consent, _) = try await TEManagedSubscriptionsTests.manager(.allowed)
        let settings = try SubscriptionPage(manager, entry: consent)
        tearDownOnMain { settings.close() }
        page.verificationApplicationActive = { false }
        page.visibilityChanged()
        try settings.press("connect")
        let commandW = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: settings.window.windowNumber,
            context: nil, characters: "w", charactersIgnoringModifiers: "w", isARepeat: false, keyCode: 13))
        XCTAssertTrue(settings.window.performKeyEquivalent(with: commandW))
        XCTAssertFalse(settings.window.isVisible)
        XCTAssertTrue(window.isVisible)
        XCTAssertFalse(page.isInFront)
        var performers = TEEntryCoordinator.Performers()
        performers.closeDeck = { page.requestClose() }
        let entry = TEEntryCoordinator(performers: performers, deckFacts: {
            .init(showing: page.shown, visibleToUser: window.isVisible, display: nil, closing: page.isClosing)
        }, now: { 0 })
        var requests = 0
        owner.closesDeck = {
            requests += 1
            return !entry.handle(.deckClose).isEmpty
        }
        XCTAssertEqual(closes, 0)
        let close = try XCTUnwrap(rows.first { $0.target == "key-close" })
        try await press(close.target, number: Self.pressNumbers[0])
        try await wait(close.visibleChange) { closes > 0 && !window.isVisible }
        XCTAssertEqual(requests, 1)
        XCTAssertEqual(closes, 1)
        XCTAssertEqual(sent.count, 1)
    }

    private struct DeckClickState {
        let data: WireCockpitData
        let detected: [CockpitDetectedTool]
    }

    /// The synthetic readings the WebKit check uses, with clocks near this Mac's own.
    private func clickState(_ name: String, repo: URL) throws -> DeckClickState {
        struct Tool: Decodable {
            let id: String, name: String, detected: Bool
            let quotaSources: [String]?
            let historyConsentPending: Bool?
        }
        let process = Process(), pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", repo.appendingPathComponent("desktop/tests/cockpit/deck-click-fixture.mjs").path,
                             name, ISO8601DateFormatter().string(from: Date())]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, name)
        let parts = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        let data = try WireDecoder.decode(WireCockpitData.self,
            from: JSONSerialization.data(withJSONObject: XCTUnwrap(parts["data"])))
        XCTAssertEqual(data.projection.invalidRowCount, 0, name)
        let tools = try JSONDecoder().decode([Tool].self,
            from: JSONSerialization.data(withJSONObject: XCTUnwrap(parts["detected"])))
        return .init(data: data, detected: tools.map {
            .init(id: $0.id, name: $0.name, detected: $0.detected, quotaSources: $0.quotaSources ?? [],
                  historyConsentPending: $0.historyConsentPending ?? false)
        })
    }

    /// What a click asks of the app, as the list writes it. Bookkeeping that shows nothing is left out.
    private func hostAction(_ intent: CockpitIntent) -> String? {
        switch intent {
        case .scopeSelect, .rangeSelect, .deckTape, .deckDetent, .unreadAck: return nil
        case .openSettingsSubscriptions: return "openSettingsSubscriptions"
        case .openSettingsRow(let row): return "openSettingsRow " + row
        case .openReaderPermissions: return "openReaderPermissions"
        case .retryReadings: return "retryReadings"
        case .refreshMember(let member): return "refreshMember " + member
        case .teCheckUpdates: return "teCheckUpdates"
        case .teAcknowledgeUpdate(let id): return "teAcknowledgeUpdate " + id.uuidString.lowercased()
        case .historyConsent(let tool): return "historyConsent " + tool
        case .deckConsent(let tool, let sources): return (["deckConsent", tool] + sources.sorted()).joined(separator: " ")
        default: return "\(intent)"
        }
    }

    /// The shell's own click points: a key's middle, a third of the lever, the knob, a tier's lamp or its letter.
    private func hardwarePoints(_ deck: NativeDeckMount) throws -> [String: CGPoint] {
        var points = [String: CGPoint]()
        let physical = deck.controls.frame, design = deck.surfaceBounds
        func inWindow(_ point: CGPoint) -> CGPoint {
            deck.convert(CGPoint(x: physical.minX + point.x * physical.width / design.width,
                                 y: physical.minY + point.y * physical.height / design.height), to: nil)
        }
        typealias Print = TEDesignParams.DeckPrint
        for (id, view) in deck.input.parts where deck.input.canUse(view) {
            switch view.part.kind {
            case .knob:
                let rect = view.part.rect, center = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
                // Without a comparison the knob itself is only turned; there is nothing for a press to end.
                if deck.lastFrame?.previewTier != nil {
                    points["knob-cap"] = inWindow(center)
                    points["knob-rim"] = inWindow(CGPoint(x: center.x + 24, y: center.y))
                }
                for level in TEEffortLevel.allCases {
                    let lamp = try XCTUnwrap(deck.surface.parts.first { $0.id == "tier-lamp-" + level.code.lowercased() }).rect
                    let middle = CGPoint(x: lamp.x + lamp.w / 2, y: lamp.y + lamp.h / 2)
                    guard deck.input.tier(at: middle) == level else { continue }
                    points["tier-\(level.code)-lamp"] = inWindow(middle)
                    points["tier-\(level.code)-label"] = inWindow(CGPoint(x: middle.x + Print.tierDX[level.rawValue],
                                                                          y: middle.y + Print.tierDY[level.rawValue]))
                }
            case .slider:
                for position in 0..<3 {
                    points["\(id)-\(position)"] = view.convert(
                        CGPoint(x: view.bounds.width * (CGFloat(position) + 0.5) / 3, y: view.bounds.midY), to: nil)
                }
            default:
                points[id] = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
            }
        }
        return points
    }

    /// #2325: the click list on the real Deck: the window, its shell and the official page. In every scene the parts and
    /// the glass must offer exactly the listed clicks, and every row is pressed once and must show the change it names.
    func testEveryListedClickShowsItsChangeOnTheOfficialDeck() async throws {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../").standardizedFileURL
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let manifest = try? Data(contentsOf: root.appendingPathComponent("bundle-manifest.json")) else {
            if ProcessInfo.processInfo.environment["CI"] != nil { XCTFail("CI builds the official cockpit bundle before this test"); return }
            throw XCTSkip("Requires the official cockpit bundle")
        }
        _ = NSApplication.shared
        let list = try clickList()
        let probe = try String(contentsOf: XCTUnwrap(Bundle.module.url(forResource: "deck-lcd-probe", withExtension: "js")), encoding: .utf8)
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }

        // A hosted runner cannot activate an app, and WebKit takes the first click on an inactive window only to raise it.
        // For this test the page's view takes that click, as it does when the Deck is the key window.
        let method = try XCTUnwrap(class_getInstanceMethod(CockpitWebView.self, #selector(NSView.acceptsFirstMouse(for:))))
        let takesClick: @convention(block) (AnyObject, NSEvent?) -> Bool = { _, _ in true }
        let original = method_setImplementation(method, imp_implementationWithBlock(takesClick))
        defer { method_setImplementation(method, original) }

        struct Glass: Decodable {
            struct Target: Decodable { let element: String, x: Double, y: Double }
            let targets: [Target], hidden: [String], shown: [String: String]
            let leads: [String: String], back: String, focus: String, offsets: [Double]
        }
        var pressed = Set<Int>()
        var states = [String]()
        for scene in list.scenes where !states.contains(scene.state) { states.append(scene.state) }

        for (stateIndex, state) in states.enumerated() {
            let readings = try clickState(state, repo: repo)
            let owner = CockpitConsoleOwner(bundle: root,
                settingsStore: try SettingsStore(url: directory.appendingPathComponent(state + ".json")))
            owner.appearance = .init(theme: .day, locale: .en, profile: .full, reduceMotion: true, skin: .teSilver, teCanUpdate: true)
            owner.hasSubscriptions = { true }
            if state == "update" {
                let id = try XCTUnwrap(UUID(uuidString: "00000000-0000-4000-8000-000000000123"))
                owner.teUpdateAlert = { TEUpdateAlert(id: id, read: false) }
            }
            let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1), verified: bundle)
            defer { page.discard() }
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            var rendered = false, actions = [String]()
            page.onRendered = { rendered = true }
            page.onIntent = { [weak self] in if let action = self?.hostAction($0) { actions.append(action) } }
            page.verificationCloseStarted = { _ in actions.append("close") }
            page.onReady = { [weak page] in
                guard let page, let ticket = page.queryTicket else { return }
                page.display(readings.data, ticket: ticket)
                page.setDetected(readings.detected)
            }
            page.open()
            let window = try XCTUnwrap(page.window)
            let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
            let web = try XCTUnwrap(page.verificationWebView)

            /// The glass as the probe names it, and the last hardware frame.
            @MainActor func read() async throws -> Glass? {
                // Taken before the page is asked, so the glass is never older than the frame and the host calls it is read
                // with: a frame that arrives during the question must not stand beside the glass of the paint before (#4477).
                let frame = deck.lastFrame, host = actions.joined(separator: ", ")
                guard let raw = try await web.evaluateJavaScript(probe) as? String, let frame else { return nil }
                let glass = try JSONDecoder().decode(Glass.self, from: Data(raw.utf8))
                var shown = glass.shown
                shown["host"] = host
                shown["range"] = frame.sliderPosition.map(String.init) ?? ""
                shown["tier"] = frame.currentTier?.rawValue ?? ""
                shown["preview"] = frame.previewTier?.rawValue ?? ""
                for lamp in frame.lamps { shown["lamp:" + lamp.partId.replacingOccurrences(of: "-lamp", with: "")] = lamp.state.rawValue }
                return Glass(targets: glass.targets, hidden: glass.hidden, shown: shown,
                             leads: glass.leads, back: glass.back, focus: glass.focus, offsets: glass.offsets)
            }
            /// Reads until the condition holds. On a timeout it reports the last reading and gives that back.
            @MainActor func wait(_ what: String, seconds: Double = 10, _ done: @MainActor (Glass) -> Bool) async throws -> Glass {
                let end = ContinuousClock.now.advanced(by: .seconds(seconds))
                while true {
                    // Quota and All may already be lit. Read the glass after the input's frame arrives,
                    // and sample again if the frame changed while WebKit answered.
                    let pending = page.delivery.hardware.verificationAwaitingFrame
                    let frame = deck.lastFrame
                    let glass = try await read()
                    if let glass, !pending, frame == deck.lastFrame, done(glass) { return glass }
                    guard ContinuousClock.now < end else {
                        let last = try XCTUnwrap(glass, "\(state): no page for \(what)")
                        XCTFail("\(state): no \(what); the Deck shows \(last.shown.filter { !$0.value.isEmpty })")
                        return last
                    }
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
            @MainActor func press(at point: CGPoint) throws {
                window.sendEvent(try mouse(.leftMouseDown, at: point, in: window, number: 1))
                window.sendEvent(try mouse(.leftMouseUp, at: point, in: window, number: 1))
            }
            @MainActor func pressPart(_ element: String) async throws {
                let end = ContinuousClock.now.advanced(by: .seconds(10))
                while true {
                    if let point = try hardwarePoints(deck)[element] { try press(at: point); return }
                    guard ContinuousClock.now < end else { XCTFail("\(state): \(element) stays locked"); throw CancellationError() }
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
            @discardableResult
            @MainActor func pressGlass(_ element: String) async throws -> [Double] {
                let current = try await read()
                var glass = try XCTUnwrap(current)
                // Reveal a clipped row without activating it. The probe must find a fresh hit point after scrolling.
                if glass.hidden.contains(element), let lead = glass.leads[element] {
                    let id = String(decoding: try JSONEncoder().encode(lead), as: UTF8.self)
                    _ = try await web.evaluateJavaScript("""
                        Array.from(document.querySelectorAll('[data-lead]')).find(row => row.dataset.lead === \(id))
                            ?.scrollIntoView({block: 'nearest', inline: 'nearest'})
                        """)
                    glass = try await wait("a hit point for \(element)") { $0.targets.contains { $0.element == element } }
                }
                let target = try XCTUnwrap(glass.targets.first { $0.element == element }, "\(state): \(element) is on the glass")
                let x = target.x * web.pageZoom, y = target.y * web.pageZoom
                let point = web.convert(CGPoint(x: x, y: web.isFlipped ? y : web.bounds.height - y), to: nil)
                let content = try XCTUnwrap(window.contentView)
                let hit = content.hitTest(content.superview?.convert(point, from: nil) ?? point)
                XCTAssertTrue(hit?.isDescendant(of: web) == true, "\(state): the window gives \(element) to the page")
                try press(at: point)
                // The pointer leaves the glass, so a hover does not change the next reading.
                web.mouseMoved(with: try mouse(.mouseMoved, at: CGPoint(x: 1, y: 1), in: window, number: 0))
                return glass.offsets
            }
            var entered = false
            /// From anywhere to the scene, by the clicks a user has.
            @MainActor func enter(_ scene: ClickList.Scene) async throws {
                try await pressPart("key-page-quota")
                _ = try await wait("Quota page for \(scene.id)") {
                    $0.shown["lamp:key-page-quota"] == "orange" && $0.shown["lamp:key-alert"] != "orange" && $0.shown["preview"] == ""
                }
                try await pressPart("key-all")
                let all = try await wait("All for \(scene.id)") {
                    $0.shown["lamp:key-all"] == "orange" && !["tape-preview", "gap", "disclosure"].contains($0.shown["panel"])
                }
                if all.shown["bank"] == "2/2" {
                    try await pressPart("key-next")
                    _ = try await wait("first bank for \(scene.id)") { $0.shown["bank"] == "1/2" }
                }
                if all.shown["range"] != "0" {
                    try await pressPart("range-lever-0")
                    _ = try await wait("Today for \(scene.id)") {
                        $0.shown["range"] == "0" && ($0.shown["panel"] != "tape" || $0.shown["tapeRange"] == "today")
                    }
                }
                if !["quota", "alerts"].contains(scene.page) {
                    try await pressPart("key-page-" + scene.page)
                    _ = try await wait(scene.id) { $0.shown["lamp:key-page-" + scene.page] == "orange" }
                }
                if scene.view != "all" {
                    let key = scene.view.replacingOccurrences(of: "tool", with: "key-sub")
                    try await pressPart(key)
                    _ = try await wait(scene.id) { $0.shown["lamp:" + key] == "orange" }
                }
                // #2119: the chosen model stays across page and subscription changes, so the way back also chooses the
                // view's first model again. The first entry presses nothing, so what the page opens with is still checked.
                let glass = try await read()
                if entered, glass?.shown["lamp:key-model-1"] == "off" {
                    try await pressPart("key-model-1")
                    let selected = try await wait("first model for \(scene.id)") { $0.shown["lamp:key-model-1"] == "orange" }
                    // Outside Models the first press also opens the comparison. Close it before setting up the scene.
                    if scene.page != "models", selected.shown["panel"] == "tier-comparison" {
                        try await pressPart("key-model-1")
                        _ = try await wait("comparison closed for \(scene.id)") { $0.shown["panel"] != "tier-comparison" }
                    }
                }
                entered = true
                if scene.page == "alerts" {
                    try await pressPart("key-alert")
                    _ = try await wait(scene.id) { $0.shown["panel"] == "alerts" && $0.shown["lamp:key-alert"] == "orange" }
                }
                for element in scene.open ?? [] {
                    let base = [scene.page, scene.view, scene.state].joined(separator: "/")
                    let row = try XCTUnwrap(list.matching(base).first { $0.element == element }, "\(scene.id) opens with a listed click")
                    if row.target == "lcd" { try await pressGlass(element) } else { try await pressPart(element) }
                    _ = try await wait("\(scene.id): \(row.visibleChange)") { glass in
                        row.expect?.allSatisfy { $0.value == "*" ? glass.shown[$0.key] != "" : glass.shown[$0.key] == $0.value } == true
                    }
                }
                actions.removeAll()
            }

            _ = try await wait("first page with data", seconds: 30) { glass in
                rendered && glass.shown["lamp:key-page-quota"] == "orange" && (state == "empty" || state == "update" || !glass.targets.isEmpty)
            }
            let link = try XCTUnwrap(deck.onInput)
            var sent = [HardwareInputEvent]()
            deck.onInput = { input in
                if case .focusChanged = input.event {} else { sent.append(input.event) }
                link(input)
            }
            for scene in list.scenes where scene.state == state {
                let rows = list.matching(scene.id)
                try await enter(scene)
                let listed = Set(rows.map(\.element))
                let start = try await wait("exactly the listed clicks in \(scene.id)", seconds: 5) { glass in
                    let parts = Set((try? hardwarePoints(deck))?.keys.map { $0 } ?? [])
                    return parts.union(glass.targets.map(\.element)).union(glass.hidden) == listed && glass.back.isEmpty
                }
                // The message above names what shows; these name the difference.
                let offered = Set(try hardwarePoints(deck).keys).union(start.targets.map(\.element)).union(start.hidden)
                XCTAssertEqual(offered.subtracting(listed).sorted(), [], "\(scene.id): clickable without a row")
                XCTAssertEqual(listed.subtracting(offered).sorted(), [], "\(scene.id): a row without its element")
                XCTAssertEqual(start.hidden.filter { start.leads[$0] == nil }, [], "\(scene.id): clickable but out of reach")

                var untouched = true
                for row in rows where offered.contains(row.element) && row.target != "key-close" {
                    let index = try XCTUnwrap(list.rows.firstIndex { $0.element == row.element && $0.scenes == row.scenes })
                    // A shared hardware row describes one part. The glass draws a new target in each scene.
                    if !pressed.insert(index).inserted && row.target != "lcd" { continue }
                    let name = "\(scene.id), \(row.element): \(row.visibleChange)"
                    if !untouched {
                        try await enter(scene)
                        _ = try await wait("return to \(scene.id)") { $0.shown == start.shown }
                    }
                    untouched = false
                    sent.removeAll()
                    var offsets = [Double]()
                    if row.target == "lcd" {
                        offsets = try await pressGlass(row.element)
                    } else {
                        try await pressPart(row.element)
                    }
                    if let expect = row.expect, row.dead == nil {
                        // A row that is followed has a way back to where it was pressed; the wait is for that too.
                        var way: String?
                        if start.leads[row.element] != nil {
                            let scope = scene.view == "all" ? "All" : try XCTUnwrap(start.shown["tool"])
                            let origin = scene.page == "alerts" || scene.id.hasSuffix("+alerts")
                                ? "Alerts" : try XCTUnwrap(start.shown["page"]) + " · " + scope
                            way = "Back to " + origin
                        }
                        let destination = try await wait(name) { glass in
                            expect.allSatisfy { $0.value == "*" ? glass.shown[$0.key] != start.shown[$0.key] : glass.shown[$0.key] == $0.value }
                                && (way == nil || glass.back == way)
                        }
                        XCTAssertFalse(expect.allSatisfy { start.shown[$0.key] == $0.value }, "\(name): the change was there before")
                        if let lead = start.leads[row.element] {
                            XCTAssertEqual(destination.back, way, name)
                            try await pressGlass("back")
                            _ = try await wait("Back from \(name)") { returned in
                                let restored = ["page", "tool", "bank", "range", "lamp:key-alert"]
                                return returned.back.isEmpty && returned.focus == lead && returned.offsets == offsets &&
                                    restored.allSatisfy { key in returned.shown[key] == start.shown[key] }
                            }
                        }
                    } else {
                        try await Task.sleep(for: .milliseconds(150))
                        let after = try await read()
                        XCTAssertEqual(after?.shown, start.shown, name)
                        // The shell still answers a press on what is already selected; only an idle tier sends nothing.
                        if row.event == "none" { XCTAssertEqual(sent, [], name) }
                    }
                    if row.event == "commit" {
                        XCTAssertEqual(sent.count, 1, name)
                        guard case .commit(let commit)? = sent.first else { XCTFail("\(name) sent no commit"); continue }
                        XCTAssertEqual(commit.partId, row.target, name)
                    } else if row.target == "lcd" { XCTAssertEqual(sent, [], name) }
                }
            }
            // Close last on this page, after the other clicks have been checked.
            if state == "update" || stateIndex == states.count - 1 {
                let scene = try XCTUnwrap(list.scenes.first { $0.state == state && ($0.page == "alerts") == (state == "update") })
                let row = try XCTUnwrap(list.matching(scene.id).first { $0.target == "key-close" })
                let close = try XCTUnwrap(list.rows.firstIndex { $0.target == row.target && $0.scenes == row.scenes })
                let expected = try XCTUnwrap(row.expect?["host"])
                try await enter(scene)
                try await pressPart(row.element)
                let end = ContinuousClock.now.advanced(by: .seconds(10))
                while !actions.contains("close"), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertEqual(actions.joined(separator: ", "), expected, row.visibleChange)
                pressed.insert(close)
            }
        }
        let missed = list.rows.indices.filter { !pressed.contains($0) }.map { list.rows[$0].element + " in " + list.rows[$0].scenes }
        XCTAssertEqual(missed, [], "every row was pressed")
    }
    #endif

    func testMountedOfficialPage() async throws {
        guard let path = ProcessInfo.processInfo.environment["TE_DECK_PROOF"] else {
            throw XCTSkip("Opt-in native window proof")
        }
        let output = URL(fileURLWithPath: path, isDirectory: true)
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../").standardizedFileURL
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let data = try JSONDecoder().decode(WireCockpitData.self, from: Data(contentsOf:
            output.appendingPathComponent("normal.json")))
        let store = try SettingsStore(url: output.appendingPathComponent("settings.json"))
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: store)
        let app = NSApplication.shared
        let savedPolicy = app.activationPolicy()
        app.setActivationPolicy(.regular)
        defer { app.setActivationPolicy(savedPolicy) }
        let makeDeck = owner.makeDeck
        let edgeCases = ProcessInfo.processInfo.environment["TE_DECK_PRINT_STATES"] == "1"
        let names = edgeCases ? ["silver", "L", "M", "XH", "MAX"] : ["silver", "black", "silver-en", "off"]
        for name in names {
            let recommendation = HardwareTier(rawValue: name)
            owner.makeDeck = name == "off" ? { _, _ in throw NativeDeckResources.Failure.device } : makeDeck
            let english = name == "silver-en"
            let dark = name == "black"
            owner.appearance = .init(theme: dark ? .night : .day, locale: english ? .en : .zhCN, profile: .full,
                                     reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver)
            let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1)
            let page = owner.makePage(context: context, verified: bundle)
            defer { page.discard() }
            var rendered = false
            page.onFailure = { XCTFail("Page failure: \($0)") }
            page.onRendered = { rendered = true }
            page.onReady = { [weak page] in
                if let ticket = page?.queryTicket { page?.display(data, ticket: ticket) }
            }
            #if MODELPLAN_TEST_ONLY_SPI
            page.verificationIgnoreDesktopOcclusion = true
            #endif
            page.open()
            app.activate(ignoringOtherApps: true)
            page.window?.center()
            page.window?.makeKeyAndOrderFront(nil)
            let window = try XCTUnwrap(page.window)
            let end = ContinuousClock.now.advanced(by: .seconds(6))
            while !rendered && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(30)) }
            XCTAssertTrue(rendered)
            let deck = window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first
            if name != "off" {
                let deck = try XCTUnwrap(deck)
                XCTAssertNotNil(deck.lastFrame)
                let web = try XCTUnwrap(deck.lcd.subviews.first as? WKWebView)
                let metrics = try await web.evaluateJavaScript("""
                JSON.stringify([location.search, ...['#cockpit','.te-screen','.te-dot'].map(s=>document.querySelector(s)?.getBoundingClientRect())])
                """)
                print("DECK-METRICS", name, metrics ?? "", deck.metal.frame, deck.metal.drawableSize, deck.metal.drawCount)
                XCTAssertGreaterThan(deck.metal.drawCount, 0)
                let frame = try XCTUnwrap(deck.lastFrame)
                let actual = try XCTUnwrap(frame.legends)
                XCTAssertTrue(actual.contains { $0.partId == "key-page-quota" })
                let legends: [HardwareLegend] = [
                    .init(partId: "key-model-1", text: "Sol 6.2", detail: "H", recommended: true),
                    .init(partId: "key-model-2", text: "GLM-5.4", detail: "H", recommended: true),
                    .init(partId: "key-model-3", text: "GPT-6\nLuna", detail: "XH"),
                    .init(partId: "key-model-more", text: english ? "More" : "更多", detail: "+5")
                ]
                if english {
                    XCTAssertEqual(actual.first { $0.partId == "key-next" }?.text, "Next")
                    XCTAssertEqual(actual.first { $0.partId == "key-page-where" }?.text, "Where")
                }
                var printed = actual.filter { !$0.partId.hasPrefix("key-model-") } + legends
                let lamps = frame.lamps.filter { recommendation == nil || $0.partId != "key-sub-4-lamp" }.map { lamp in
                    guard lamp.partId.hasPrefix("key-model-") else { return lamp }
                    return HardwareLamp(partId: lamp.partId, state: lamp.partId == "key-model-2-lamp" ? .orange : .off)
                }
                var disabled = frame.disabled.filter { !$0.partId.hasPrefix("key-model-") }
                if recommendation != nil {
                    printed.removeAll { ["key-sub-3", "key-sub-4", "key-model-3"].contains($0.partId) }
                    printed.append(.init(partId: "key-sub-3", text: "3", detail: "Ac"))
                    printed.append(.init(partId: "key-sub-4", text: "4", dimmed: true))
                    printed.append(.init(partId: "key-model-3", text: "GPT-6\nLuna Extended", detail: "XH"))
                    disabled.append(.init(partId: "key-sub-4", reason: "Empty slot"))
                    disabled.append(.init(partId: "key-model-1", reason: "Unavailable"))
                }
                deck.apply(.init(context: frame.context, viewRevision: frame.viewRevision,
                                 lamps: lamps, disabled: disabled, legends: printed,
                                 currentTier: .h, recommendedTier: recommendation ?? .h, sliderPosition: 1, a11ySummary: frame.a11ySummary))
                try await Task.sleep(for: .milliseconds(300))
                let settled = deck.metal.drawCount
                try await Task.sleep(for: .seconds(1))
                XCTAssertEqual(deck.metal.drawCount, settled)
            } else { XCTAssertNil(deck) }
            try await Task.sleep(for: .milliseconds(400))
            let image = try await captureSingleWindow(window, scale: 2)
            let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try png.write(to: output.appendingPathComponent(name + "-native.png"))
            if let deck {
                let previousContext = try XCTUnwrap(deck.lastFrame?.context)
                XCTAssertEqual(previousContext, page.bridge.hardwareView?.context)
                let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "restart", generation: 2)
                await page.clearPrivateViews(adopting: next)
                XCTAssertNotEqual(deck.lastFrame?.context, previousContext)
                owner.appearance = .init(theme: dark ? .night : .day, locale: english ? .en : .zhCN, profile: .full,
                                         reduceMotion: true, size: .percent80, skin: dark ? .teBlack : .teSilver)
                page.updateAppearance(owner.appearance)
                XCTAssertEqual(deck.lcd.frame.width, deck.lcd.envelope.width * 0.8, accuracy: 1)
            }
        }
    }
}

extension NativeDeckMountTests {
    func testExhaustionDimsOnlyTheBrandAndEmptySlotsKeepAFadedNumber() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        deck.controls.frame = deck.surfaceBounds
        func samples(_ legend: HardwareLegend) throws -> (number: CGFloat, brand: CGFloat) {
            deck.apply(.init(context: "fixture", viewRevision: 1, lamps: [], disabled: [],
                             legends: [legend], a11ySummary: ""))
            let layer = deck.controls
            let image = try XCTUnwrap(layer.bitmapImageRepForCachingDisplay(in: layer.bounds))
            layer.cacheDisplay(in: layer.bounds, to: image)
            let scale = CGFloat(image.pixelsWide) / layer.bounds.width
            func peak(_ xs: Range<Int>) -> CGFloat {
                var value: CGFloat = 0
                for x in xs {
                    for y in 103..<137 {
                        let pixel = image.colorAt(x: Int(CGFloat(x)*scale), y: Int(CGFloat(y)*scale))
                        value = max(value, pixel?.alphaComponent ?? 0)
                    }
                }
                return value
            }
            return (peak(22..<50), peak(67..<95))
        }
        let full = try samples(.init(partId: "key-sub-1", text: "1", detail: "Ac"))
        let exhausted = try samples(.init(partId: "key-sub-1", text: "1", detail: "Ac", dimmed: true))
        let empty = try samples(.init(partId: "key-sub-1", text: "1", dimmed: true))
        XCTAssertGreaterThan(full.number, 0.8)
        XCTAssertEqual(exhausted.number, full.number, accuracy: 0.01)
        XCTAssertEqual(exhausted.brand, full.brand * 0.52, accuracy: 0.02)
        XCTAssertGreaterThan(empty.number, 0)
        XCTAssertLessThan(empty.number, full.number)
        XCTAssertEqual(empty.brand, 0)
    }
}

extension NativeDeckMountTests {
    func testModels3DHintSurvivesARebuiltAnimatorAndResetHintsClearsIt() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("settings.json")
        let editor = SettingsEditor(store: try SettingsStore(url: url))
        await editor.reload()
        let lamps = ["key-page-models-lamp": TEShellAnimator.LampColor.orange]
        let first = TEShellAnimator(clock: TEManualClock())
        first.setLamps(lamps)
        XCTAssertTrue(first.isBreathing)
        XCTAssertFalse(first.models3DSeen)
        first.setLamps(lamps, models3D: true)
        XCTAssertTrue(first.models3DSeen)
        _ = try await editor.commit(TESurfaceEdit.models3DSeen)

        let reopened = SettingsEditor(store: try SettingsStore(url: url))
        await reopened.reload()
        let clock = TEManualClock()
        let rebuilt = TEShellAnimator(clock: clock)
        rebuilt.models3DSeen = reopened.snapshot?.preferences.te.models3DSeen == true
        rebuilt.setLamps(lamps)
        clock.advance(1200)
        XCTAssertEqual(rebuilt.nextFrame()?.modelsLower, 0)
        XCTAssertFalse(rebuilt.isBreathing)
        rebuilt.setLamps(lamps, models3D: true)
        XCTAssertEqual(rebuilt.nextFrame()?.modelsLower, 1)

        _ = try await reopened.commit(SettingsB21Edit.resetHints)
        let reset = try SettingsStore(url: url)
        let restored = await reset.snapshot()
        XCTAssertEqual(restored.preferences.te.models3DSeen, false)
        let fresh = TEShellAnimator(clock: clock)
        fresh.models3DSeen = restored.preferences.te.models3DSeen == true
        fresh.setLamps(lamps)
        clock.advance(1200)
        XCTAssertTrue(fresh.isBreathing)
        XCTAssertEqual(try XCTUnwrap(fresh.nextFrame()).modelsLower, 0.55, accuracy: 1e-9)
    }

    func testRestingUsageBaselineMatchesTheSameLegendDrawnDirectlyByTheView() throws {
        _ = NSApplication.shared
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont)
        for english in [true, false] {
            for dark in [false, true] {
                let deck = try NativeDeckMount(appearance: .init(theme: dark ? .night : .day,
                    locale: english ? .en : .zhCN, profile: .full, skin: dark ? .teBlack : .teSilver))
                let controls = deck.controls
                controls.frame = deck.surfaceBounds
                let ids = [TEKeyTravel.pilot, "key-page-where"]
                controls.legends = ids.map { .init(partId: $0, text: english ? "Usage" : "用量", icon: "usage") }
                let boxes = try ids.map { id in
                    let r = try XCTUnwrap(deck.surface.parts.first { $0.id == id }).rect
                    return CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
                }
                for scale in [1, 2] {
                    let width = Int(controls.bounds.width) * scale, height = Int(controls.bounds.height) * scale
                    let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
                    let ctx = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                        bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                    ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
                    ctx.translateBy(x: 0, y: CGFloat(height))
                    ctx.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
                    NSGraphicsContext.saveGraphicsState()
                    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
                    controls.draw(controls.bounds)
                    NSGraphicsContext.restoreGraphicsState()
                    let pixels = try XCTUnwrap(ctx.data).assumingMemoryBound(to: UInt8.self)
                    let ink = try boxes.map { box -> (top: Int, bottom: Int, left: Int, right: Int) in
                        let baseline = controls.pageKeyBaseline(in: box, context: ctx) * CGFloat(scale)
                        XCTAssertEqual(baseline, baseline.rounded())
                        // Start in the gap after the icon, as in the handover test.
                        let start = (Int(box.minX) + (english ? 24 : 34)) * scale
                        let end = Int(box.maxX) * scale
                        var rows = IndexSet(), columns = IndexSet()
                        let top = Int(box.minY) * scale
                        for y in top..<Int(box.maxY) * scale {
                            for x in start..<end where pixels[(y * width + x) * 4 + 3] != 0 {
                                rows.insert(y - top)
                                columns.insert(x - start)
                            }
                        }
                        return (try XCTUnwrap(rows.first), try XCTUnwrap(rows.last),
                                try XCTUnwrap(columns.first), try XCTUnwrap(columns.last))
                    }
                    let label = "English=\(english) dark=\(dark) \(scale)x"
                    // The word stands on the neighbour's pixel rows, with no allowance.
                    XCTAssertEqual(ink[0].top, ink[1].top, label)
                    XCTAssertEqual(ink[0].bottom, ink[1].bottom, label)
                    // The blitted print and the view's own text smooth a glyph's side edges
                    // differently. Any coverage counts as ink here, so a faint edge pixel can
                    // move the first or last column by one picture pixel, and no further.
                    XCTAssertLessThanOrEqual(abs(ink[0].left - ink[1].left), 1, label)
                    XCTAssertLessThanOrEqual(abs(ink[0].right - ink[1].right), 1, label)
                }
            }
        }
    }

    func testUsageWordAndIconStayOnTheSamePixelsThroughThePrintHandover() throws {
        _ = NSApplication.shared
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont)
        let ink = try TEShellRenderer()
        let bare = try TEShellRenderer(device: ink.device)
        let id = TEKeyTravel.pilot
        for english in [true, false] {
            for dark in [false, true] {
                let deck = try NativeDeckMount(appearance: .init(theme: dark ? .night : .day,
                    locale: english ? .en : .zhCN, profile: .full, skin: dark ? .teBlack : .teSilver))
                deck.controls.frame = deck.surfaceBounds
                deck.controls.legends = [.init(partId: id, text: english ? "Usage" : "用量", icon: "usage")]
                let rect = try XCTUnwrap(deck.surface.parts.first { $0.id == id }).rect
                let scene = deck.metal.scene
                let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
                ink.printKey = try XCTUnwrap(deck.metal.drawKeyPrint)
                ink.invalidatePrint()
                for scale in [1, 2] {
                    let width = Int(rect.w) * scale, height = Int(rect.h) * scale
                    let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
                    let ctx = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                        bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                    ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
                    ctx.translateBy(x: 0, y: CGFloat(height))
                    ctx.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
                    ctx.translateBy(x: -rect.x, y: -rect.y)
                    NSGraphicsContext.saveGraphicsState()
                    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
                    deck.controls.draw(deck.controls.bounds)
                    NSGraphicsContext.restoreGraphicsState()
                    let pixels = try XCTUnwrap(ctx.data).assumingMemoryBound(to: UInt8.self)
                    let left = Int(origin[0] + rect.x) * scale, top = Int(origin[1] + rect.y) * scale
                    // The gap between the icon and word is clear in both languages.
                    let split = (english ? 24 : 34) * scale
                    func centre(_ columns: Range<Int>, weight: (Int, Int) -> Double) -> CGPoint {
                        var sum = 0.0, xSum = 0.0, ySum = 0.0
                        for y in 0..<height {
                            for x in columns {
                                let w = weight(x, y)
                                sum += w
                                xSum += w * Double(x)
                                ySum += w * Double(y)
                            }
                        }
                        XCTAssertGreaterThan(sum, 0, "missing Usage ink")
                        return CGPoint(x: xSum / sum, y: ySum / sum)
                    }
                    let clock = TEManualClock()
                    let animator = TEShellAnimator(clock: clock)
                    func press(_ down: Bool) {
                        animator.setControls(pressed: down ? [id: .light] : [:], knobAngle: nil, leverPosition: nil, focus: nil)
                    }
                    press(true)
                    for ms in [29.0, 29.0, 25.0] {
                        if ms == 25 { press(false) }
                        clock.advance(ms)
                        let frame = try XCTUnwrap(animator.nextFrame())
                        let moving = try ink.render(scene, dpr: Double(scale), frame: frame, layout: deck.surface)
                        let background = try bare.render(scene, dpr: Double(scale), frame: frame, layout: deck.surface)
                        for columns in [0..<split, split..<width] {
                            let rest = centre(columns) { x, y in Double(pixels[(y * width + x) * 4 + 3]) }
                            let travel = centre(columns) { x, y in
                                let a = moving.pixel(left + x, top + y)
                                let b = background.pixel(left + x, top + y)
                                return Double(abs(Int(a.g) - Int(b.g)))
                            }
                            let label = "\(scene.theme) \(english ? "en" : "zh") \(scale)x at \(clock.nowMs) ms"
                            XCTAssertEqual(travel.x, rest.x, accuracy: 0.2, label)
                            XCTAssertEqual(travel.y, rest.y, accuracy: 0.2, label)
                        }
                    }
                }
            }
        }
    }

    func testPageKeyInkClearsTheLampInBothLanguagesAndFinishes() throws {
        _ = NSApplication.shared
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont)
        let layout = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../shared/te/layout/deck.layout.json")
        let surface = try XCTUnwrap(ShellLayout.decode(Data(contentsOf: layout)).surfaces.first { $0.id == "range-lever" })
        let controls = TEControlLayer(frame: CGRect(x: 0, y: 0, width: surface.width, height: surface.height))
        controls.surface = surface
        let icons = ["quota", "usage", "where", "models"]
        typealias Ink = TEDesignParams.LampInk
        for english in [true, false] {
            let labels = english ? ["Quota", "Usage", "Where", "Models"] : ["额度", "用量", "去向", "模型"]
            controls.legends = zip(icons, labels).map { icon, text in
                HardwareLegend(partId: "key-page-" + icon, text: text, icon: icon)
            }
            for dark in [false, true] {
                controls.presentation = .init(theme: dark ? .night : .day, locale: english ? .en : .zhCN,
                                              profile: .full, skin: dark ? .teBlack : .teSilver)
                let lens = Ink.keyAxis - Ink.keyLens[dark ? 1 : 0]
                for legend in controls.legends {
                    let key = try XCTUnwrap(surface.parts.first { $0.id == legend.partId }).rect
                    let scale = 2
                    let width = Int(key.w) * scale, height = Int(key.h) * scale
                    let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                        bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                    context.translateBy(x: 0, y: CGFloat(height))
                    context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
                    context.translateBy(x: -key.x, y: -key.y)
                    NSGraphicsContext.saveGraphicsState()
                    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                    controls.draw(controls.bounds)
                    NSGraphicsContext.restoreGraphicsState()
                    let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
                    let ink = (0..<(width * height)).filter { pixels[$0 * 4 + 3] != 0 }.map { $0 % width }
                    let right = Double(try XCTUnwrap(ink.max()) + 1) / Double(scale)
                    XCTAssertGreaterThan(right, 40, "Missing label for \(legend.partId)")
                    XCTAssertGreaterThanOrEqual(lens - right, 3, "\(legend.partId) English=\(english) dark=\(dark)")
                }
            }
        }
    }

    func testBrandEdgesHavePartialCoverageAtBothBackingScales() throws {
        _ = NSApplication.shared
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../cockpit/.tmp/official").standardizedFileURL
        guard let manifest = FileManager.default.contents(atPath: root.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("Requires the official cockpit bundle")
        }
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver), bundle: bundle)
        let marks = ["openai", "zai", "antigravity", "claude"]
        deck.controls.frame = deck.surfaceBounds
        deck.controls.legends = marks.enumerated().map {
            HardwareLegend(partId: "key-sub-\($0.offset + 1)", text: String($0.offset + 1), icon: $0.element)
        }
        for scale in [1, 2] {
            for (index, id) in marks.enumerated() {
                let side = 16 * scale
                let context = try XCTUnwrap(CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                    bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                // A surrounding AppKit layer can leave nearest-neighbour interpolation active.
                context.interpolationQuality = .none
                context.translateBy(x: 0, y: CGFloat(side))
                context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
                context.translateBy(x: -69, y: -CGFloat(113 + 48 * index))
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                deck.controls.draw(deck.controls.bounds)
                NSGraphicsContext.restoreGraphicsState()
                let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
                let coverage = (0..<side * side).map { pixels[$0*4+3] }
                let partial = coverage.filter { (8...247).contains($0) }.count
                XCTAssertGreaterThan(partial, side, "\(id) at \(scale)x needs antialiased edges")
                if id == "openai", scale == 2 {
                    let ink = coverage.indices.filter { coverage[$0] >= 90 }
                    let columns = ink.map { $0 % side }
                    let width = try XCTUnwrap(columns.max()) - XCTUnwrap(columns.min()) + 1
                    XCTAssertEqual(width, 15 * scale)
                }
                if let path = ProcessInfo.processInfo.environment["TE_MARK_PROOF"] {
                    let rep = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
                    let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                    try png.write(to: URL(fileURLWithPath: path).appendingPathComponent("\(id)-\(scale)x.png"))
                }
            }
        }
    }
}
