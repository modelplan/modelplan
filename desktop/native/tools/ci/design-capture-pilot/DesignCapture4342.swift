// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
@testable import ModelPlanTEShell

extension G1SettingsJourneys {
    func testHostedDesignCaptureDeckKeyPress() async throws {
        try await edgeCaptures("key-press") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "deck", suffix: suffix, locale: locale, dark: dark,
                               reduceMotion: false) { deckPage in
                let deck = deckPage.deck, mount = deckPage.mount, window = deckPage.window
                let waitDOM = deckPage.waitDOM
                var images: [[String: Any]] = []
                let key = try XCTUnwrap(mount.input.parts[TEKeyTravel.pilot])
                let point = CGPoint(x: key.bounds.midX, y: key.bounds.midY)
                let shell = mount.metal
                let send = try XCTUnwrap(mount.onInput)
                let systemClock = shell.animator.clock
                // A hosted display can put a drawable on screen without reporting a
                // presentation time. Check the cast on the live window in that case.
                // The reference is only a light measurement, never a saved picture.
                let scale = window.backingScaleFactor
                let box = key.convert(key.bounds, to: nil)
                let rect = key.part.rect
                let origin = try XCTUnwrap(shell.scene.uniforms["uOrigin"])
                let count = Int(32 * scale)
                let reference = try TEShellRenderer(device: shell.device)
                // Two points below the cap, outside the well and inside the cast.
                let strip = 2
                @MainActor func shadowOnScreen() async throws -> Double {
                    let image = NSBitmapImageRep(cgImage: try await captureSingleWindow(window, scale: scale))
                    let left = Int((box.midX - 16) * scale)
                    let y = Int((window.frame.height - box.minY + CGFloat(strip)) * scale)
                    var sum = 0.0
                    for x in left..<(left + count) {
                        let color = try XCTUnwrap(image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
                        sum += Double(color.greenComponent) * 255
                    }
                    return sum / Double(count)
                }
                @MainActor func shadowInShell() throws -> Double {
                    let image = try reference.render(shell.scene, dpr: Double(scale), frame: shell.frameState,
                                                    layout: mount.surface, lamp: shell.light.drawn)
                    let left = Int((origin[0] + rect.x + rect.w / 2 - 16) * Double(scale))
                    let y = Int((origin[1] + rect.y + rect.h + Double(strip)) * Double(scale))
                    return (left..<(left + count)).reduce(0.0) { $0 + Double(image.pixel($1, y).g) } / Double(count)
                }
                defer {
                    mount.onInput = send
                    shell.animator.clock = systemClock
                }
                try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')")
                for page in ["quota", "usage"] {
                    try await g1Wait("Usage ready on \(page)") { mount.input.canUse(key) && !deck.engineBusy }
                    let lamp = page == "quota" ? "off" : "orange"
                    let label = locale == "en-US" ? "Usage" : "用量"
                    let legend = try XCTUnwrap(mount.controls.legends.first { $0.partId == key.id })
                    XCTAssertEqual(legend.text, label)
                    XCTAssertEqual(legend.icon, "usage")
                    var rest = try await deckPage.scaledImage("usage-rest-\(page)", 2)
                    rest["usageLamp"] = mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }?.state.rawValue
                    let resting = shell.frameState.pressDepth[key.id] ?? 0
                    XCTAssertEqual(resting, 0)
                    rest["keyDepth"] = resting
                    images.append(rest)
                    let restCast = try shadowInShell()
                    let restLight = try await shadowOnScreen()
                    var heldLight: Double?
                    let clock = TEManualClock(startMs: systemClock.nowMs)
                    shell.animator.clock = clock
                    // The page key commits on down. Hold delivery to the page for this
                    // sequence so its lamp cannot change before the window is photographed.
                    var commit: (() -> Void)?
                    mount.onInput = { event in
                        if case .commit = event.event { commit = { send(event) } }
                        else { send(event) }
                    }
                    @MainActor func photograph(_ state: String, after ms: Double, depth: Double) async throws {
                        let before = shell.presentation?.time ?? 0
                        let draws = shell.drawCount
                        clock.advance(ms)
                        shell.sampleFrame()
                        let sampled = shell.frameState.pressDepth[key.id] ?? 0
                        XCTAssertEqual(sampled, depth, accuracy: 0.000001, "Usage \(state) on \(page)")
                        // A frozen clock supplies no later change to wake a paused MTKView.
                        if shell.redraw.isOwed { shell.draw() }
                        CATransaction.flush()
                        // The manual clock stays here through the wait and the photograph.
                        // On the return, use both live endpoints to account for the display's
                        // colour conversion. The shader blends the two receiver images by cast.
                        let change: Double
                        if let heldLight {
                            change = (heldLight - restLight) * (1 - Double(TEKeyTravel.pose(sampled).cast))
                        } else {
                            change = try shadowInShell() - restCast
                        }
                        try await g1Wait("Usage \(state) presented on \(page), sampled \(sampled), draws before \(draws)") {
                            guard shell.drawCount > draws,
                                  abs((shell.frameState.pressDepth[key.id] ?? 0) - depth) < 0.000001,
                                  abs(shell.submittedKeyDepth - depth) < 0.000001 else { return false }
                            if let shown = shell.presentation, shown.time > before {
                                return abs(shown.keyDepth - depth) < 0.000001
                            }
                            // A retry clears isOwed on submission. The window can show the
                            // requested frame before or after that flag changes.
                            guard let light = try? await shadowOnScreen() else { return false }
                            return (depth == 0 || change > 2) && abs((light - restLight) - change) <= 1
                        }
                        let current = mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }
                        XCTAssertEqual(current?.state.rawValue, lamp)
                        var shot = try await capture.capture(window, scenario: "usage-\(state)-\(page)-\(suffix)",
                                                             locale: locale, scale: 2, activate: false)
                        XCTAssertEqual(shell.submittedKeyDepth, depth, accuracy: 0.000001, "Usage \(state) through capture")
                        shot["teFinish"] = rest["teFinish"]
                        shot["keyDepth"] = shell.submittedKeyDepth
                        shot["usageLamp"] = current?.state.rawValue
                        images.append(shot)
                    }
                    mount.input.begin(key, at: point)
                    XCTAssertEqual(mount.input.keys.heldControl, key.id)
                    try await photograph("half-down", after: 29, depth: 0.5)
                    try await photograph("held", after: 29, depth: 1)
                    heldLight = try await shadowOnScreen()
                    mount.input.end(key, at: point)
                    try await photograph("half-up", after: 25, depth: 0.3247183)
                    try await photograph("released", after: 21, depth: 0)
                    shell.animator.clock = systemClock
                    mount.onInput = send
                    let deliver = try XCTUnwrap(commit)
                    deliver()
                    try await waitDOM("!!document.querySelector('[data-role=te-usage-rows]')")
                    try await g1Wait("Usage lit") {
                        mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }?.state == .orange
                    }
                }
                return images
            }
        }
    }
}
