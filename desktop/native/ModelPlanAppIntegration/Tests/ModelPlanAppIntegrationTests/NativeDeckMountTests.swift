// SPDX-License-Identifier: MIT
import AppKit
@testable import ModelPlanCockpitWeb
import ModelPlanTEShell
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
import ScreenCaptureKit

extension NativeDeckMountTests {
    #if MODELPLAN_TEST_ONLY_SPI
    func testReleaseDuringCloseCannotCommitAndReversalStartsClean() throws {
        _ = NSApplication.shared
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

        struct Press {
            let name: String
            let point: CGPoint
            let frame: HardwareFrame
            /// What the page must hear; the argument is the number of the pointer sequence.
            let expected: (Int) -> [HardwareInputEvent]
        }
        let plain = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 0, a11ySummary: "")
        let comparing = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                      currentTier: .h, previewTier: .xh, sliderPosition: 0, a11ySummary: "")
        // One action of the user: the comparison ends and the knob is back on the current tier.
        let backToCurrent: [HardwareInputEvent] = [.knobStep(.init(partId: "knob", tier: .h)),
                                                   .knobPreviewExit(.init(partId: "knob"))]
        // Give both scales room to fit even when the test runs on a short display.
        let placement = (usable: CGRect(x: 0, y: 0, width: 1024, height: 768),
                         anchor: CGRect(x: 300, y: 700, width: 20, height: 20))
        var widths = Set<CGFloat>()
        for reduced in [false, true] {
            let appearance = CockpitAppearance(theme: .day, locale: .en, profile: .full, reduceMotion: true,
                                               size: reduced ? .percent80 : .percent100, skin: .teSilver)
            let page = CockpitWindowController(bundle: bundle,
                context: try .init(sessionID: UUID(), storeEpoch: "test", generation: 1),
                appearance: appearance, anchor: { placement.anchor })
            defer { page.discard() }
            let clock = TEManualClock()
            let deck = try NativeDeckMount(appearance: appearance)
            deck.input = DeckInput(deck: deck, clock: clock)
            page.makeNativeDeck = { _ in deck }
            page.verificationPlacement = placement
            page.verificationIgnoreDesktopOcclusion = true
            page.open()
            XCTAssertTrue(page.hasNativeDeck)
            let window = try XCTUnwrap(page.window)
            widths.insert(deck.frame.width)
            var sequence = 0
            deck.nextPointer = { sequence += 1; return sequence }
            var events = [HardwareInputEvent]()
            deck.onInput = { input in
                if case .focusChanged = input.event { return }
                events.append(input.event)
            }
            deck.apply(plain)

            var presses = [Press]()
            for (id, view) in deck.input.parts.sorted(by: { $0.key < $1.key }) {
                XCTAssertTrue(deck.input.canUse(view), id)
                let middle = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
                switch view.part.kind {
                case .knob:
                    let rim = CGPoint(x: middle.x + 24, y: middle.y)
                    presses.append(Press(name: "knob cap", point: view.convert(middle, to: nil), frame: comparing,
                                         expected: { _ in backToCurrent }))
                    presses.append(Press(name: "knob rim", point: view.convert(rim, to: nil), frame: comparing,
                                         expected: { _ in backToCurrent }))
                case .slider:
                    for position in 0..<3 {
                        let target = CGPoint(x: view.bounds.width * (CGFloat(position) + 0.5) / 3, y: middle.y)
                        let frame = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                                  currentTier: .h, sliderPosition: (position + 1) % 3, a11ySummary: "")
                        presses.append(Press(name: "\(id) position \(position)", point: view.convert(target, to: nil), frame: frame,
                                             expected: { _ in [.slider(.init(partId: id, phase: .committed, position: position))] }))
                    }
                default:
                    presses.append(Press(name: id, point: view.convert(middle, to: nil), frame: plain,
                                         expected: { gen in [.commit(.init(partId: id, pointerGen: gen))] }))
                }
            }
            typealias Print = TEDesignParams.DeckPrint
            for level in TEEffortLevel.allCases {
                let lampID = "tier-lamp-" + level.code.lowercased()
                let rect = try XCTUnwrap(deck.surface.parts.first { $0.id == lampID }).rect
                let lamp = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
                let label = CGPoint(x: lamp.x + Print.tierDX[level.rawValue], y: lamp.y + Print.tierDY[level.rawValue])
                let current = level == .high
                let step: [HardwareInputEvent] = [.knobStep(.init(partId: "knob", tier: level.hardwareTier))]
                for (name, point) in [("lamp", lamp), ("label", label)] {
                    presses.append(Press(name: "tier " + level.code + " " + name, point: deck.controls.convert(point, to: nil),
                                         frame: current ? comparing : plain,
                                         expected: { _ in current ? backToCurrent : step }))
                }
            }

            for press in presses {
                for number in Self.pressNumbers {
                    for held in [false, true] {
                        deck.apply(press.frame)
                        events.removeAll()
                        let previousSequence = sequence
                        let down = try mouse(.leftMouseDown, at: press.point, in: window, number: number)
                        // Exercise the window's own dispatch as well as the application's event-monitor path.
                        if held { NSApplication.shared.sendEvent(down) } else { window.sendEvent(down) }
                        if held {
                            // Shorter than the knob's press-and-hold comparison. The page's answer to the focus move arrives now.
                            clock.advance(120)
                            deck.apply(press.frame)
                        }
                        let up = try mouse(.leftMouseUp, at: press.point, in: window, number: number)
                        if held { NSApplication.shared.sendEvent(up) } else { window.sendEvent(up) }
                        XCTAssertEqual(sequence, previousSequence + 1, "one pointer transaction for \(press.name), event number \(number)")
                        XCTAssertEqual(events, press.expected(sequence),
                                       "\(press.name), event number \(number), held \(held), deck width \(deck.frame.width)")
                        clock.advance(1_000)
                    }
                }
            }
        }
        XCTAssertEqual(widths.count, 2, "the Deck was pressed at two scales")
    }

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
            NSApplication.shared.sendEvent(try mouse(.leftMouseDown, at: point, in: window, number: number))
            if held { try await Task.sleep(for: .milliseconds(120)) }
            NSApplication.shared.sendEvent(try mouse(.leftMouseUp, at: point, in: window, number: number))
        }
        for number in Self.pressNumbers {
            for id in ["key-page-usage", "key-page-where", "key-page-models", "key-page-quota"] {
                try await press(id, number: number, held: id == "key-page-where")
                try await wait("answer to \(id), event number \(number)") { lit(id) }
                XCTAssertEqual(sent.count, 1, id)
                guard case .commit(let commit)? = sent.first else { XCTFail("\(id) sent no commit"); continue }
                XCTAssertEqual(commit.partId, id)
            }
            let range = ((deck.lastFrame?.sliderPosition ?? 0) + 1) % 3
            try await press("range-lever", across: (CGFloat(range) + 0.5) / 3, number: number)
            try await wait("answer to the lever, event number \(number)") { deck.lastFrame?.sliderPosition == range }
            XCTAssertEqual(sent, [.slider(.init(partId: "range-lever", phase: .committed, position: range))])
        }
        XCTAssertEqual(closes, 0)
        try await press("key-close", number: Self.pressNumbers[0])
        try await wait("close") { closes > 0 }
        XCTAssertEqual(closes, 1)
        XCTAssertEqual(sent.count, 1)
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
                    XCTAssertEqual(actual.first { $0.partId == "key-next" }?.text, "Page")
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
            let available = try await SCShareableContent.current
            let subject = try XCTUnwrap(available.windows.first { $0.windowID == window.windowNumber })
            let filter = SCContentFilter(desktopIndependentWindow: subject)
            let config = SCStreamConfiguration()
            config.width = Int(window.frame.width * 2)
            config.height = Int(window.frame.height * 2)
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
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
