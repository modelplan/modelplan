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
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: "teNativeShell")
        defaults.set(true, forKey: "teNativeShell")
        defer { defaults.set(previous, forKey: "teNativeShell") }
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
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: "teNativeShell")
        defer { defaults.set(previous, forKey: "teNativeShell") }
        let edgeCases = ProcessInfo.processInfo.environment["TE_DECK_PRINT_STATES"] == "1"
        let names = edgeCases ? ["silver", "L", "M", "XH", "MAX"] : ["silver", "black", "silver-en", "off"]
        for name in names {
            let recommendation = HardwareTier(rawValue: name)
            defaults.set(name != "off", forKey: "teNativeShell")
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
