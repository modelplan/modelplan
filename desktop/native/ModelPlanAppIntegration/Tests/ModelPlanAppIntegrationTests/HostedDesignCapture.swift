// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import ScreenCaptureKit
import XCTest

@MainActor
func captureSingleWindow(_ window: NSWindow, scale: CGFloat) async throws -> CGImage {
    let available = try await SCShareableContent.current
    let subject = try XCTUnwrap(available.windows.first { $0.windowID == window.windowNumber },
                                "Window \(window.windowNumber) is missing from ScreenCaptureKit's shareable content")
    let filter = SCContentFilter(desktopIndependentWindow: subject)
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width * scale)
    config.height = Int(window.frame.height * scale)
    // More pixels than the display gives the window (2x on a 1x runner): fill the picture, not its upper left corner.
    if scale > window.backingScaleFactor { config.scalesToFit = true }
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    // A panel's shadow is a larger child window; including it shrinks the subject to fit the frame.
    if #available(macOS 14.2, *) { config.includeChildWindows = false }
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
}

@MainActor
struct HostedDesignCapture {
    enum CaptureError: Error { case invalidImage }

    let output: URL
    let headSHA: String
    let attempt: Int

    init?() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let path = environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else { return nil }
        output = URL(fileURLWithPath: path, isDirectory: true)
        headSHA = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_SHA"])
        attempt = try XCTUnwrap(environment["GITHUB_RUN_ATTEMPT"].flatMap(Int.init))
    }

    func capture(_ window: NSWindow, scenario: String, locale: String, scale requestedScale: CGFloat? = nil,
                 activate: Bool = true, including deck: NSWindow? = nil) async throws -> [String: Any] {
        if activate {
            window.makeKeyAndOrderFront(nil)
            NSApplication.shared.activate(ignoringOtherApps: true)
        }
        try await g1Wait("the \(scenario) window to become visible to WindowServer") {
            window.occlusionState.contains(.visible)
        }
        try await Task.sleep(for: .milliseconds(400))

        let screen = try XCTUnwrap(window.screen)
        let frame = window.frame
        guard screen.frame.contains(frame) else {
            XCTFail("\(scenario) window \(frame) extends beyond the display \(screen.frame)")
            throw CaptureError.invalidImage
        }
        let scale = requestedScale ?? window.backingScaleFactor
        let image: CGImage
        do {
            if let deck {
                // Use only the two app windows on the flight's display, never the desktop behind them.
                let available = try await SCShareableContent.current
                let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
                let display = try XCTUnwrap(available.displays.first { $0.displayID == number?.uint32Value })
                let subjects = available.windows.filter { $0.windowID == deck.windowNumber || $0.windowID == window.windowNumber }
                XCTAssertEqual(subjects.count, 2)
                let filter = SCContentFilter(display: display, including: subjects)
                let config = SCStreamConfiguration()
                config.width = Int(frame.width * scale)
                config.height = Int(frame.height * scale)
                config.showsCursor = false
                image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            } else {
                image = try await captureSingleWindow(window, scale: scale)
            }
        } catch {
            let failure = error as NSError
            XCTFail("ScreenCaptureKit: \(failure.domain) (\(failure.code)): \(failure.localizedDescription)")
            throw error
        }
        let bitmap = NSBitmapImageRep(cgImage: image)
        var colours: [NSColor] = []
        for row in 1...9 {
            let y = image.height * row / 10
            for column in 1...9 {
                let x = image.width * column / 10
                if let sample = bitmap.colorAt(x: x, y: y),
                   let colour = sample.usingColorSpace(.deviceRGB),
                   colour.alphaComponent > 0.9 {
                    colours.append(colour)
                }
            }
        }
        guard image.width == Int(frame.width * scale),
              image.height == Int(frame.height * scale),
              let first = colours.first,
              colours.contains(where: { $0 != first }) else {
            XCTFail("ScreenCaptureKit returned a blank or incorrectly sized \(scenario) window")
            throw CaptureError.invalidImage
        }

        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let name = "\(scenario).png"
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        return [
            "scenarioID": scenario,
            "headSHA": headSHA,
            "macOSVersion": ProcessInfo.processInfo.operatingSystemVersionString,
            "displayScale": Double(scale),
            "appearance": window.effectiveAppearance.name.rawValue,
            "locale": locale,
            "windowSizePoints": ["width": Double(frame.width), "height": Double(frame.height)],
            "imageSizePixels": ["width": image.width, "height": image.height],
            "sha256": [name: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()],
            "runAttempt": attempt
        ]
    }

    func writeManifest(_ manifest: [String: Any]) throws {
        let json = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        try json.write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
    }
}
