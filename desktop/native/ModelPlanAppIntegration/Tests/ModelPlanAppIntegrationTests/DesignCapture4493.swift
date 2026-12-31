// SPDX-License-Identifier: MIT
// #4458: sample the normal entry's close animations at fixed times. Draw both windows at 2x
// with the same crop and widget throughout the sequence.
import AppKit
import QuartzCore
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanShellInterface
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

private struct CardCloseFrame: Encodable {
    let elapsedMs: Double
    let card: CGRect
    let shadow: CGRect
    let cardOffsetX: CGFloat
    let shadowOffsetX: CGFloat
    let cardOpacity: Float
    let shadowOpacity: Float
}

extension DesignCapture3048 {
    func testHostedDesignCapture4493CardCloseReduced() async throws {
        let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]
        let out = path.map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        defer { if path == nil { try? FileManager.default.removeItem(at: out) } }
        try setSystemReduceMotionOff()
        var frames: [String: CardCloseFrame] = [:]
        for finish in Self.finishes {
            try await withOpenCard(.right, finish.appearance, .english, reduced: true) { dock, view, _, pointer, clock in
                let sequence = try await self.captureClose(dock, view, pointer, clock, finish.name, out)
                for (name, frame) in sequence { frames[name] = frame }
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(frames).write(to: out.appendingPathComponent("frames.json"))
        let registry = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/native/tools/ci/design-captures.d/4493-te-card-close-reduced.json")
            .standardizedFileURL
        let scenario = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: registry)) as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        XCTAssertEqual((Array(frames.keys) + ["frames.json"]).sorted(), outputs.sorted())
    }

    /// Evaluate the installed opacity animation at a fraction of its duration. The drawer
    /// applies the timing function to its group, while the shadow applies it to the fade.
    private func opacity(_ fade: CABasicAnimation, timing: CAMediaTimingFunction?, fraction: Double) throws -> Float {
        XCTAssertEqual(fade.keyPath, "opacity")
        let from = try XCTUnwrap(fade.fromValue as? NSNumber).doubleValue
        let to = try XCTUnwrap(fade.toValue as? NSNumber).doubleValue
        let curve = try XCTUnwrap(timing)
        var first: [Float] = [0, 0], second: [Float] = [0, 0]
        curve.getControlPoint(at: 1, values: &first)
        curve.getControlPoint(at: 2, values: &second)
        let progress = TEGlanceMotion.bezier((Double(first[0]), Double(first[1]), Double(second[0]), Double(second[1])), fraction)
        return Float(from + (to - from) * progress)
    }

    private func captureClose(_ dock: StaticDockPreviewHost, _ view: DockInstrumentView, _ pointer: CardSlidePointer,
                              _ clock: CardSlideClock, _ finish: String, _ out: URL) async throws -> [String: CardCloseFrame] {
        // Wait for the opening animations to finish before drawing the unattenuated content.
        let window = try XCTUnwrap(view.window)
        let widget = window.convertToScreen(view.convert(view.bounds, to: nil))
        let panel = try XCTUnwrap(dock.cardPanelForChecks)
        let shadow = try XCTUnwrap(dock.cardShadow)
        let face = try XCTUnwrap(dock.card.layer)
        let shade = try XCTUnwrap(shadow.contentView?.layer)
        let composite = try XCTUnwrap(shadow.casts.first?.superlayer)
        for _ in 0..<200 {
            if face.animation(forKey: "te.drawer.opacity") == nil && shade.animation(forKey: "te.shadow.fade") == nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertLessThan(panel.frame.maxX, widget.maxX)
        XCTAssertTrue(shadow.parent === panel)
        let widgetImage = try draw(view)
        let cardImage = try draw(card: dock.card)
        let shadowImage = try TEBodyShadowPictures.shadowLayers(shadow, scale: 2)
        let cardFrame = panel.frame, shadowFrame = shadow.frame
        let area = widget.union(shadowFrame).insetBy(dx: -24, dy: -24).integral

        func sample(_ elapsed: Double, cardOpacity: Float, shadowOpacity: Float) throws -> CardCloseFrame {
            let body = try XCTUnwrap(face.presentation())
            let cast = try XCTUnwrap(composite.presentation())
            XCTAssertTrue(panel.isVisible && shadow.isVisible && shadow.parent === panel)
            return CardCloseFrame(elapsedMs: elapsed, card: panel.frame, shadow: shadow.frame,
                                  cardOffsetX: panel.frame.minX - cardFrame.minX + body.transform.m41,
                                  shadowOffsetX: shadow.frame.minX - shadowFrame.minX + cast.transform.m41,
                                  cardOpacity: cardOpacity, shadowOpacity: shadowOpacity)
        }
        let open = try sample(0, cardOpacity: XCTUnwrap(face.presentation()).opacity,
                              shadowOpacity: XCTUnwrap(shade.presentation()).opacity)
        XCTAssertEqual(open.cardOpacity, 1)
        XCTAssertEqual(open.shadowOpacity, 1)

        let events = try XCTUnwrap(view.nozzleEventDelegate)
        let controller = try XCTUnwrap(dock.interactionControllerForChecks)
        pointer.at = CGPoint(x: 200, y: 200)
        events.hoverNozzle(nil)
        controller.refresh()
        clock.elapsed += 0.249
        clock.wall.addTimeInterval(0.249)
        controller.refresh()
        XCTAssertNil(dock.cardDrawerClose, "The leave grace is still running")
        clock.elapsed += 0.002
        clock.wall.addTimeInterval(0.002)
        controller.refresh()
        let close = try XCTUnwrap(dock.cardDrawerClose)
        let animation = try XCTUnwrap(face.animation(forKey: "te.drawer.close") as? CAAnimationGroup)
        let parts = try XCTUnwrap(animation.animations)
        XCTAssertEqual(parts.count, 1)
        let cardFade = try XCTUnwrap(parts.first as? CABasicAnimation)
        let shadowFade = try XCTUnwrap(shade.animation(forKey: "te.shadow.fade") as? CABasicAnimation)
        XCTAssertEqual(animation.duration, 0.15, accuracy: 1e-9)
        XCTAssertEqual(cardFade.duration, animation.duration)
        XCTAssertEqual(shade.animation(forKey: "te.shadow.fade")?.duration, animation.duration)
        XCTAssertNil(composite.animation(forKey: "te.shadow.slide"))
        let durationMs = animation.duration * 1000
        let halfway = try sample(durationMs / 2,
                                 cardOpacity: opacity(cardFade, timing: animation.timingFunction, fraction: 0.5),
                                 shadowOpacity: opacity(shadowFade, timing: shadowFade.timingFunction, fraction: 0.5))
        XCTAssertEqual(halfway.cardOpacity, 2.0 / 3.0, accuracy: 0.15)
        XCTAssertEqual(halfway.shadowOpacity, halfway.cardOpacity, accuracy: 0.05)
        XCTAssertEqual(halfway.elapsedMs, 75, accuracy: 20)

        await close.value
        XCTAssertFalse(panel.isVisible)
        XCTAssertFalse(shadow.isVisible)
        XCTAssertNil(shadow.parent)
        XCTAssertNil(dock.cardPlateForChecks)
        let gone = CardCloseFrame(elapsedMs: durationMs, card: panel.frame,
                                  shadow: shadow.frame, cardOffsetX: panel.frame.minX - cardFrame.minX,
                                  shadowOffsetX: shadow.frame.minX - shadowFrame.minX, cardOpacity: 0, shadowOpacity: 0)
        XCTAssertGreaterThanOrEqual(gone.elapsedMs, 150)
        XCTAssertEqual(window.convertToScreen(view.convert(view.bounds, to: nil)), widget)

        var frames: [String: CardCloseFrame] = [:]
        for (state, frame) in [("1-open", open), ("2-halfway", halfway), ("3-gone", gone)] {
            XCTAssertEqual(frame.card, cardFrame, state)
            XCTAssertEqual(frame.shadow, shadowFrame, state)
            XCTAssertEqual(frame.cardOffsetX, 0, state)
            XCTAssertEqual(frame.shadowOffsetX, 0, state)
            let name = "card-close-reduced-right-\(finish)-en-US-\(state).png"
            let context = try bitmap(area.size)
            context.scaleBy(x: 2, y: 2)
            context.translateBy(x: -area.minX, y: -area.minY)
            context.setFillColor(CGColor(gray: 0.52, alpha: 1))
            context.fill(area)
            context.draw(widgetImage, in: widget)
            if frame.shadowOpacity > 0 {
                context.setAlpha(CGFloat(frame.shadowOpacity))
                context.draw(shadowImage, in: frame.shadow)
            }
            if frame.cardOpacity > 0 {
                context.setAlpha(CGFloat(frame.cardOpacity))
                context.draw(cardImage, in: frame.card)
            }
            let picture = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
            let png = try XCTUnwrap(picture.representation(using: .png, properties: [:]))
            try png.write(to: out.appendingPathComponent(name))
            frames[name] = frame
        }
        return frames
    }
}
