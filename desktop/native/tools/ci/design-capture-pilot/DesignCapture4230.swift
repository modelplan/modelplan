// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import QuartzCore
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture4230FirstFrame() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let bundle = try JourneyDeckPage.officialBundle()
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../..").standardizedFileURL
        let fixture = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json"))
        let data = try WireDecoder.decode(WireCockpitData.self, from: fixture)
        let previousLog = CockpitTimingLog.verificationLine
        defer { CockpitTimingLog.verificationLine = previousLog }
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        application.activate(ignoringOtherApps: true)
        var openings: [[String: Any]] = []
        for dark in [false, true] {
            let finish = dark ? "black" : "silver"
            let page = CockpitWindowController(bundle: bundle,
                context: try .init(sessionID: UUID(), storeEpoch: "design-capture", generation: 1),
                appearance: .init(theme: dark ? .night : .day, locale: .en, profile: .full,
                                  reduceMotion: false, size: .percent100, skin: dark ? .teBlack : .teSilver),
                anchor: { NSScreen.main.map { CGRect(x: $0.visibleFrame.midX, y: $0.visibleFrame.maxY, width: 20, height: 20) } })
            defer { page.discard() }
            page.makeNativeDeck = { try? NativeDeckMount(appearance: $0, bundle: bundle) }
            page.onShown = { [weak page] in
                if let page, let ticket = page.queryTicket { page.display(data, ticket: ticket) }
            }
            for opening in ["cold", "reopen"] {
                var stages: [String] = []
                CockpitTimingLog.verificationLine = { line in
                    if line.hasPrefix("open stage=") { stages.append(line) }
                }
                let click = CACurrentMediaTime()
                CockpitTimingLog.markClick()
                page.open()
                let window = try XCTUnwrap(page.window)
                XCTAssertTrue(page.hasNativeDeck)
                let samples = [0, 16, 33, 66, 100, 200, 400].map { target in
                    Task { @MainActor in
                        let name = "\(finish)-\(opening)-\(target).png"
                        let remaining = Double(target) / 1000 - (CACurrentMediaTime() - click)
                        if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
                        var sample: [String: Any] = [
                            "file": name, "targetMs": target, "requestMs": (CACurrentMediaTime() - click) * 1000,
                            "windowOpacity": Double(window.alphaValue),
                            "shadowOpacity": Double(window.childWindows?.first?.alphaValue ?? 0)
                        ]
                        do {
                            let image = try await captureSingleWindow(window, scale: window.backingScaleFactor,
                                                                      includeChildren: true)
                            sample["capturedMs"] = (CACurrentMediaTime() - click) * 1000
                            guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                            else { throw HostedDesignCapture.CaptureError.invalidImage }
                            try png.write(to: capture.output.appendingPathComponent(name), options: .atomic)
                            sample["saved"] = true
                        } catch {
                            sample["saved"] = false
                            sample["error"] = String(describing: error)
                        }
                        return sample
                    }
                }
                var frames: [[String: Any]] = []
                for sample in samples { frames.append(await sample.value) }
                openings.append(["finish": finish, "opening": opening, "stages": stages, "frames": frames])
                window.orderOut(nil)
            }
        }
        let report = try JSONSerialization.data(withJSONObject: openings, options: [.prettyPrinted, .sortedKeys])
        try report.write(to: capture.output.appendingPathComponent("frames.json"), options: .atomic)
    }
}
