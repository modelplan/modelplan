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

@MainActor
func captureSingleWindow(_ window: NSWindow, scale: CGFloat) async throws -> CGImage {
    let available = try await SCShareableContent.current
    let subject = try XCTUnwrap(available.windows.first { $0.windowID == window.windowNumber },
                                "Window \(window.windowNumber) is missing from ScreenCaptureKit's shareable content")
    let filter = SCContentFilter(desktopIndependentWindow: subject)
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width * scale)
    config.height = Int(window.frame.height * scale)
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
}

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

    #endif

    private struct ClickRow: Decodable {
        let page: String
        let state: String
        let element: String
        let event: String
        let visibleChange: String
        let target: String
    }

    private func clickList() throws -> [ClickRow] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "deck-click-list", withExtension: "json"))
        let rows = try JSONDecoder().decode([ClickRow].self, from: Data(contentsOf: url))
        XCTAssertEqual(Set(rows.map(\.element)).count, rows.count, "Duplicate click-list element")
        XCTAssertTrue(rows.allSatisfy { !$0.page.isEmpty && !$0.state.isEmpty && !$0.visibleChange.isEmpty })
        return rows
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

        let rows = try clickList()
        let plain = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 0, a11ySummary: "")
        let comparing = HardwareFrame(context: "press", viewRevision: 1, lamps: [], disabled: [],
                                      currentTier: .h, previewTier: .xh, sliderPosition: 0, a11ySummary: "")
        // One action of the user: the comparison ends and the knob is back on the current tier.
        let backToCurrent: [HardwareInputEvent] = [.knobStep(.init(partId: "knob", tier: .h)),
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
            let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: placement.usable, anchor: placement.anchor,
                                                          shutterClosed: false, size: size, usesTE: true))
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
                                          currentTier: .h, sliderPosition: (position + 1) % 3, a11ySummary: "")
                    expected = { _ in [.slider(.init(partId: row.target, phase: .committed, position: position))] }
                } else if row.event.hasPrefix("knob-step:") {
                    let tier = try XCTUnwrap(HardwareTier(rawValue: String(row.event.dropFirst("knob-step:".count))))
                    frame = plain
                    expected = { _ in [.knobStep(.init(partId: row.target, tier: tier))] }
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
        let rows = try clickList()
        let pages = rows.filter { $0.target.hasPrefix("key-page-") }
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
        XCTAssertEqual(closes, 0)
        let close = try XCTUnwrap(rows.first { $0.target == "key-close" })
        try await press(close.target, number: Self.pressNumbers[0])
        try await wait(close.visibleChange) { closes > 0 }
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
