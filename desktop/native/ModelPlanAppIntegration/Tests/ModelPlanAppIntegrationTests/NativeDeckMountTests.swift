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
        for name in ["silver", "black", "off"] {
            defaults.set(name != "off", forKey: "teNativeShell")
            let dark = name == "black"
            owner.appearance = .init(theme: dark ? .night : .day, locale: .zhCN, profile: .full,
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
                let legends: [HardwareLegend] = [
                    .init(partId: "key-all", text: "全部"), .init(partId: "key-next", text: "翻页"),
                    .init(partId: "key-alert", text: "提醒"), .init(partId: "key-close", text: "收起"),
                    .init(partId: "key-sub-1", text: "1", icon: "openai-white"),
                    .init(partId: "key-sub-2", text: "2", icon: "zai-white"),
                    .init(partId: "key-sub-3", text: "3", icon: "antigravity"),
                    .init(partId: "key-sub-4", text: "4", icon: "claude"),
                    .init(partId: "key-page-quota", text: "额度"), .init(partId: "key-page-usage", text: "用量"),
                    .init(partId: "key-page-where", text: "去向"), .init(partId: "key-page-models", text: "模型"),
                    .init(partId: "key-model-1", text: "Sol 6.2", detail: "H", recommended: true),
                    .init(partId: "key-model-2", text: "GLM-5.4", detail: "H", recommended: true),
                    .init(partId: "key-model-3", text: "Claude", detail: "XH"),
                    .init(partId: "key-model-more", text: "更多", detail: "+5")
                ]
                let frame = try XCTUnwrap(deck.lastFrame)
                deck.apply(.init(context: frame.context, viewRevision: frame.viewRevision,
                                 lamps: frame.lamps, disabled: frame.disabled, legends: legends,
                                 currentTier: .h, recommendedTier: .h, sliderPosition: 1, a11ySummary: frame.a11ySummary))
                deck.metal.draw()
                print("WINDOW", window.isVisible, window.occlusionState.contains(.visible), window.alphaValue,
                      deck.metal.layer as Any, deck.metal.isHiddenOrHasHiddenAncestor)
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
        }
    }
}
