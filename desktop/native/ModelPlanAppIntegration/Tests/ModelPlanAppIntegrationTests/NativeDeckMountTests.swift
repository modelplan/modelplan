// SPDX-License-Identifier: MIT
import AppKit
@testable import ModelPlanCockpitWeb
import ModelPlanTEShell
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class NativeDeckMountTests: XCTestCase {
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
        for name in ["silver", "black", "silver-en", "off"] {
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
                // The frozen English sample uses Page and Projects for the page-owned Next and Where.
                let printed = actual.filter { !$0.partId.hasPrefix("key-model-") }.map { item -> HardwareLegend in
                    guard english, let word = ["key-next": "Page", "key-page-where": "Projects"][item.partId] else { return item }
                    return .init(partId: item.partId, text: word, icon: item.icon)
                } + legends
                let lamps = frame.lamps.map { lamp in
                    guard lamp.partId.hasPrefix("key-model-") else { return lamp }
                    return HardwareLamp(partId: lamp.partId, state: lamp.partId == "key-model-2-lamp" ? .orange : .off)
                }
                let disabled = frame.disabled.filter { !$0.partId.hasPrefix("key-model-") }
                deck.apply(.init(context: frame.context, viewRevision: frame.viewRevision,
                                 lamps: lamps, disabled: disabled, legends: printed,
                                 currentTier: .h, recommendedTier: .h, sliderPosition: 1, a11ySummary: frame.a11ySummary))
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
                let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "restart", generation: 2)
                await page.clearPrivateViews(adopting: next)
                XCTAssertNotEqual(deck.lastFrame?.context, context.sessionID.uuidString + "/1/test")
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
