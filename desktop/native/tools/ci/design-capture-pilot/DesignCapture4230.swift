// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import QuartzCore
import ScreenCaptureKit
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

@MainActor final class DesignCapture4230: XCTestCase {
    func testHostedDesignCapture4230FirstFrame() async throws {
        let output = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]))
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/cockpit/.tmp/official").standardizedFileURL
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest),
                                               allowOfficial: true)
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        application.activate(ignoringOtherApps: true)
        let screen = try XCTUnwrap(NSScreen.main)
        let display = try XCTUnwrap(CockpitScreenSelection.system().first { $0.frame == screen.frame })
        let centre = CGPoint(x: screen.visibleFrame.midX, y: screen.visibleFrame.midY)
        var frames: [[String: Any]] = []
        for dark in [false, true] {
            for distance: CGFloat in [300, 100] {
                let finish = dark ? "black" : "silver"
                let point = CGPoint(x: centre.x + distance, y: centre.y)
                let session = CockpitShellSession()
                let size = CockpitSize.percent100
                let fit = try XCTUnwrap(session.landing(at: point, glance: nil, size: size, anchor: nil))
                let origin = CGPoint(x: (centre.x - fit.frame.width / 2).rounded(),
                                     y: (centre.y - fit.frame.height / 2).rounded())
                session.remember(origin, arrangement: CockpitDeckPlacement.key(for: display), on: screen.frame)
                let landing = try XCTUnwrap(session.landing(at: point, glance: nil, size: size, anchor: nil))
                let arrival = TEDeckArrival(landing: landing, point: point, glance: nil, reduced: false)
                let name = finish + (arrival.far ? "-far" : "-near")
                XCTAssertEqual(arrival.far, distance > 160)

                // The press supplies the plan. The release creates the page and orders in both windows.
                let release = CACurrentMediaTime()
                CockpitTimingLog.markClick()
                let page = CockpitWindowController(bundle: bundle,
                    context: try .init(sessionID: UUID(), storeEpoch: "design-capture", generation: 1),
                    appearance: .init(theme: dark ? .night : .day, locale: .en, profile: .full, reduceMotion: false,
                                      size: size, skin: dark ? .teBlack : .teSilver),
                    shellSession: session, statusScreen: { screen.frame }, openPoint: { point })
                defer { page.discard() }
                page.makeNativeDeck = { try? NativeDeckMount(appearance: $0, bundle: bundle) }
                session.nextArrival = arrival
                page.open()
                let window = try XCTUnwrap(page.window)
                let shadow = try XCTUnwrap(window.childWindows?.first as? TEOuterShadowPanel)
                XCTAssertTrue(page.hasNativeDeck)
                XCTAssertTrue(page.arriving)
                let start = shadow.frame
                let region = start.union(start.offsetBy(dx: -arrival.offset.x, dy: -arrival.offset.y))
                    .insetBy(dx: -8, dy: -8).integral.intersection(screen.frame)
                let samples = [0, 16, 33, 66, 100, 200, 400].map { target in
                    Task { @MainActor in
                        let remaining = Double(target) / 1000 - (CACurrentMediaTime() - release)
                        if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
                        let file = "\(name)-\(target).png"
                        var sample: [String: Any] = ["file": file, "targetMs": target,
                            "requestMs": (CACurrentMediaTime() - release) * 1000]
                        do {
                            // Both windows can be absent from the shareable list at zero opacity.
                            let content = try await SCShareableContent.current
                            let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
                            guard let display = content.displays.first(where: { $0.displayID == number?.uint32Value }),
                                  let body = content.windows.first(where: { $0.windowID == CGWindowID(window.windowNumber) }),
                                  let under = content.windows.first(where: { $0.windowID == CGWindowID(shadow.windowNumber) })
                            else { throw CocoaError(.fileNoSuchFile) }
                            let filter = SCContentFilter(display: display, including: [under, body])
                            let config = SCStreamConfiguration()
                            config.sourceRect = CGRect(x: region.minX - screen.frame.minX, y: screen.frame.maxY - region.maxY,
                                                       width: region.width, height: region.height)
                            config.width = Int(region.width)
                            config.height = Int(region.height)
                            config.showsCursor = false
                            config.colorSpaceName = CGColorSpace.sRGB
                            sample["captureMs"] = (CACurrentMediaTime() - release) * 1000
                            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                            sample["capturedMs"] = (CACurrentMediaTime() - release) * 1000
                            guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                            else { throw CocoaError(.fileWriteUnknown) }
                            try png.write(to: output.appendingPathComponent(file), options: .atomic)
                            sample["saved"] = true
                        } catch {
                            sample["saved"] = false
                            sample["error"] = String(describing: error)
                        }
                        return sample
                    }
                }
                for sample in samples { frames.append(await sample.value) }
            }
        }
        frames += try await capturesBeforeThePage(output)
        let data = try JSONSerialization.data(withJSONObject: frames, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: output.appendingPathComponent("frames.json"), options: .atomic)
    }
    /// #4268: the Deck as it stands until the page's first frame. The app keeps the page's view hidden that long, so an
    /// empty hidden one takes its place here and no page can answer before the picture.
    private func capturesBeforeThePage(_ output: URL) async throws -> [[String: Any]] {
        var pictures: [[String: Any]] = []
        for dark in [false, true] {
            for locale in [CockpitAppearance.Locale.en, .zhCN] {
                let deck = try NativeDeckMount(appearance: .init(theme: dark ? .night : .day, locale: locale, profile: .full,
                    reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver))
                let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.borderless], backing: .buffered, defer: false)
                window.isReleasedWhenClosed = false
                window.isOpaque = false
                window.backgroundColor = .clear
                defer { window.close() }
                let web = WKWebView()
                web.isHidden = true
                deck.install(web, in: try XCTUnwrap(window.contentView))
                window.center()
                window.makeKeyAndOrderFront(nil)
                deck.place(in: deck.surfaceBounds, scale: 1)
                let end = ContinuousClock.now.advanced(by: .seconds(5))
                while deck.metal.drawCount == 0 || !window.occlusionState.contains(.visible), ContinuousClock.now < end {
                    try await Task.sleep(for: .milliseconds(30))
                }
                XCTAssertGreaterThan(deck.metal.drawCount, 0)
                try await Task.sleep(for: .milliseconds(300))
                let image = try await captureSingleWindow(window, scale: 2)
                XCTAssertNil(deck.lastFrame)
                let file = "names-\(dark ? "black" : "silver")-\(locale.rawValue).png"
                let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                try png.write(to: output.appendingPathComponent(file), options: .atomic)
                pictures.append(["file": file, "beforeFirstFrame": true, "saved": true])
            }
        }
        return pictures
    }
}
