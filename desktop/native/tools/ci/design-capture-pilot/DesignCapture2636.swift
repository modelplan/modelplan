// SPDX-License-Identifier: MIT
// #2636. The official Deck, native widget and Glance on a plain desktop, as in DesignCaptureWidget.
import AppKit
import ModelPlanWire
import XCTest
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture2636Place() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        try FileManager.default.createDirectory(at: capture.output, withIntermediateDirectories: true)
        _ = try await edgeDeck(capture, area: "deck", suffix: "silver-en-US", locale: "en-US", dark: false) { page, session in
            let panel = try XCTUnwrap(page.window)
            let deck = try await captureSingleWindow(panel, scale: 1)
            let camera = PlaceCamera(output: capture.output, deck: deck, panel: panel, page: page, session: session)
            panel.orderOut(nil)
            let widget = DesignCaptureWidget(selector: NSSelectorFromString("testHostedDesignCapture2088WidgetFace"))
            try await widget.withPlaceWidget { dock, button in
                try await camera.widget(dock, button: button, renderer: widget)
            }
            try await camera.glance(renderer: widget)
            try camera.writePictures()
        }
    }
}

/// Keep a single camera for the whole sequence. The Deck is the actual rendered window, the outline is the
/// cue panel's layer, and the two faces are the AppKit views accepting the press. No screen pixels from other apps.
@MainActor private final class PlaceCamera {
    let output: URL
    let deck: CGImage
    let panel: NSWindow
    let page: CockpitWindowController
    let session: CockpitShellSession
    let target: CGRect
    let cue = TEPlaceCue()
    private var arrived = false
    private var released: TEDeckArrival?
    private var source: CGImage?
    private var sourceFrame = CGRect.zero
    private var glanceWindow: TEGlanceWindow?
    private var glanceSample: CGFloat?
    private var outline: CGImage?
    private var pictures: [String: CGImage] = [:]

    init(output: URL, deck: CGImage, panel: NSWindow, page: CockpitWindowController, session: CockpitShellSession) {
        self.output = output
        self.deck = deck
        self.panel = panel
        self.page = page
        self.session = session
        self.target = panel.frame
    }

    private func plan(point: CGPoint, glance: CGRect? = nil, reduced: Bool = false) -> TEDeckArrival {
        let landing = CockpitDeckPlacement.Result(frame: target, source: .record, display: nil)
        return TEDeckArrival(landing: landing, point: point, glance: glance, reduced: reduced)
    }

    private func readOutline() throws {
        XCTAssertEqual(cue.outline != nil, cue.pressed?.far == true)
        outline = nil
        if let panel = cue.outline {
            XCTAssertEqual(panel.frame, target)
            let layer = try XCTUnwrap(panel.contentView?.layer)
            let bitmap = try context(target.size)
            layer.render(in: bitmap)
            outline = try XCTUnwrap(bitmap.makeImage())
        }
    }

    private func context(_ size: CGSize) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
                               bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private func picture(_ name: String, deckVisible: Bool = false,
                         flight: (frame: CGRect, opacity: CGFloat, outlined: Bool)? = nil) throws {
        let desktop = CGRect(x: target.minX - 48, y: target.minY - 48, width: target.width + 600,
                             height: max(target.height + 96, 760))
        let bitmap = try context(desktop.size)
        bitmap.translateBy(x: -desktop.minX, y: -desktop.minY)
        bitmap.setFillColor(CGColor(gray: 0.52, alpha: 1))
        bitmap.fill(desktop)
        if let source, glanceSample != nil || glanceWindow?.phase != .hidden {
            var frame = sourceFrame
            if let glanceWindow {
                // A closing Glance may have cleared its face by the time the bitmap is composed.
                let progress = glanceSample ?? glanceWindow.currentProgress()
                glanceSample = nil
                let state = TEGlanceMotion.frame(progress: progress, reduceMotion: glanceWindow.environment.reduceMotion())
                let grow = try XCTUnwrap(glanceWindow.placement).grow
                frame.origin.x += grow.x * (1 - state.scale)
                frame.origin.y += grow.y * (1 - state.scale)
                frame.size.width *= state.scale
                frame.size.height *= state.scale
                bitmap.setAlpha(state.opacity)
            }
            bitmap.draw(source, in: frame)
            bitmap.setAlpha(1)
        }
        if let flight {
            bitmap.setAlpha(flight.opacity)
            bitmap.draw(deck, in: flight.frame)
            bitmap.setAlpha(1)
        } else if deckVisible {
            bitmap.setAlpha(panel.alphaValue)
            bitmap.draw(deck, in: panel.frame)
            bitmap.setAlpha(1)
        }
        if flight?.outlined ?? (cue.outline != nil) {
            bitmap.draw(try XCTUnwrap(outline), in: target)
        }
        XCTAssertNil(pictures[name])
        pictures[name] = try XCTUnwrap(bitmap.makeImage())
    }

    /// Encode after the sequence so PNG work cannot delay the Glance transitions.
    func writePictures() throws {
        for (name, image) in pictures {
            let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try png.write(to: output.appendingPathComponent(name + ".png"), options: .atomic)
        }
    }

    private func release() {
        arrived = false
        released = nil
        cue.release { [weak self] arrival in
            guard let self, var arrival else { return }
            self.released = arrival
            let finish = arrival.finished
            arrival.finished = { [weak self] in
                finish?()
                self?.arrived = true
            }
            self.session.nextArrival = arrival
            self.page.open()
        }
    }

    private func arrival(_ name: String, reduced: Bool) async throws {
        try await g1Wait("\(name) released") { self.released != nil }
        let flight = try XCTUnwrap(released)
        let sample = CockpitWindowController.arrivalFrame(flight, destination: target, time: 0.5)
        XCTAssertEqual(flight.keepsOutline, reduced)
        XCTAssertEqual(sample.opacity, reduced ? 0.5 : 0.883, accuracy: 0.001)
        // A Deck that grows out of a near Glance fades in at its place, without travel.
        if flight.offset == .zero { XCTAssertEqual(sample.frame, target) }
        else { XCTAssertGreaterThan(sample.frame.midX, target.midX) }
        try picture(name, flight: (sample.frame, sample.opacity, flight.keepsOutline))
        try await g1Wait("the Deck settled") { self.arrived }
        XCTAssertNil(cue.outline)
        XCTAssertEqual(panel.frame, target)
        XCTAssertEqual(panel.alphaValue, 1)
        try picture(name + "-settled", deckVisible: true)
        panel.orderOut(nil)
    }

    func widget(_ dock: StaticDockPreviewHost, button: NSButton, renderer: DesignCaptureWidget) async throws {
        // The stand-alone widget scene has no packaged bundle. Its Deck is the official page supplied by edgeDeck.
        dock.cockpitEntryEnabled = true
        try XCTUnwrap(dock.offersFreeFloat && button.isEnabled ? button : nil, "The TE widget mark must be enabled")
        let view = dock.dockView
        let bounds = try XCTUnwrap(dock.registeredConsoleButtonForChecks)
        let inside = CGPoint(x: button.bounds.midX, y: button.bounds.midY)
        let outside = CGPoint(x: button.bounds.maxX + 1, y: inside.y)
        let down = try mouse(.leftMouseDown, inside, button)
        let up = try mouse(.leftMouseUp, inside, button)
        let drag = try mouse(.leftMouseDragged, outside, button)
        var pressed: TEDeckArrival?
        dock.teWidgetPlacePress = { [weak self] point in
            guard let self else { return }
            if point == nil { self.cue.cancel() }
            else if let pressed { self.cue.press(pressed) }
        }
        dock.teWidgetEntryRequested = { [weak self] _, _ in self?.release(); return true }
        defer { cue.cancel(); dock.teWidgetPlacePress = nil; dock.teWidgetEntryRequested = nil }

        for (state, distance) in [("edge", CGFloat(160)), ("far", target.width / 2 + 120), ("reduced", target.width / 2 + 120)] {
            let point = CGPoint(x: target.midX + distance, y: target.midY)
            sourceFrame = CGRect(x: point.x - bounds.midX, y: point.y + bounds.midY - view.bounds.height,
                                 width: view.bounds.width, height: view.bounds.height)
            let value = plan(point: point, reduced: state == "reduced")
            pressed = value
            if state == "far" {
                source = try renderer.draw(view, scale: 1)
                XCTAssertNil(cue.outline)
                try picture("widget-far-rest")
            }
            button.mouseDown(with: down)
            XCTAssertEqual(cue.pressed?.far, state != "edge")
            try readOutline()
            source = try renderer.draw(view, scale: 1)
            try picture("widget-\(state)-held")
            if state == "far" {
                button.mouseDragged(with: drag)
                XCTAssertNil(cue.outline)
                XCTAssertNil(cue.pressed)
                source = try renderer.draw(view, scale: 1)
                try picture("widget-far-slide-off")
                button.mouseDown(with: down)
            }
            button.mouseUp(with: up)
            source = try renderer.draw(view, scale: 1)
            if state == "far" {
                XCTAssertTrue(cue.waiting)
                try picture("widget-far-release")
            }
            try await arrival("widget-\(state)-arrival", reduced: value.reduced)
        }
    }

    private func mouse(_ type: NSEvent.EventType, _ point: CGPoint, _ button: NSButton) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: button.convert(point, to: nil), modifierFlags: [],
                                         timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: 0, context: nil,
                                         eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1))
    }

    func glance(renderer: DesignCaptureWidget) async throws {
        let (rows, now) = try TEGlanceFaceTests.glance("normal")
        let key = TEGlanceGeometry.keys[1]
        let inside = CGPoint(x: key.midX, y: key.midY)
        let outside = CGPoint(x: key.minX - 1, y: key.midY)
        for (state, distance) in [("edge", CGFloat(160)), ("far", target.width / 2 + 240), ("reduced", target.width / 2 + 240)] {
            let reduced = state == "reduced"
            // The Glance rounds its origin to a whole point. Keep an odd-width Deck on the near side of the boundary.
            let mark = CGRect(x: floor(target.midX + distance) - 12, y: target.maxY + 6, width: 24, height: 24)
            var environment = TEGlanceWindow.Environment()
            environment.reduceMotion = { reduced }
            environment.anchor = { _, _ in mark }
            let visible = CGRect(x: target.minX, y: target.minY, width: target.width + 500, height: target.height + 6)
            environment.visibleFrame = { _ in visible }
            let glance = TEGlanceWindow(environment: environment)
            glanceWindow = glance
            defer { glance.handOffToDeck(); cue.cancel(); glanceWindow = nil }
            let content = TEGlanceNativeContent(environment: .init(
                display: { (rows, false) }, want: { _ in },
                alerts: { _, _, _, _ in TEGlanceAlerts(rows: [], ids: [], update: nil, chinese: false) },
                acknowledge: { _, _ in }, chinese: { false }, dark: { false }, zaiMarkEnabled: true,
                now: { now }, addSubscription: {}, manageSubscriptions: {}, reviewConsent: { _ in }, deckPlace: { CGPoint(x: 0, y: 0) }))
            content.enabled = true
            glance.content = content
            glance.show(origin: .mark, offersDeck: false, display: nil)
            try await g1Wait("Glance open") { glance.phase == .open }
            let view = try XCTUnwrap(content.view)
            sourceFrame = try XCTUnwrap(glance.placement).frame
            let value = plan(point: .zero, glance: sourceFrame, reduced: reduced)
            XCTAssertEqual(value.far, state != "edge")
            content.panelPress = { [weak self] held in self?.cue.press(held ? value : nil) }
            var returnFace: Result<CGImage, Error>?
            content.route = { [weak self, weak glance] entry in
                guard entry == .glanceToDeck else { return }
                if value.far {
                    // The key has lifted. Save the face before close can clear its rows.
                    returnFace = Result { try renderer.draw(view, scale: 1) }
                    glance?.close()
                } else { glance?.handOffToDeck() }
                self?.release()
            }
            if state == "far" {
                content.hover(at: inside)
                XCTAssertNil(cue.outline)
                source = try renderer.draw(view, scale: 1)
                try picture("glance-far-hover")
            }
            content.down(at: inside, primary: true)
            try readOutline()
            source = try renderer.draw(view, scale: 1)
            try picture("glance-\(state)-held")
            if state == "far" {
                content.drag(to: outside)
                XCTAssertNil(cue.outline)
                source = try renderer.draw(view, scale: 1)
                try picture("glance-far-slide-off")
                content.up(at: outside)
                XCTAssertFalse(cue.waiting)
                content.down(at: inside, primary: true)
            }
            content.up(at: inside)
            if state == "far" {
                XCTAssertTrue(cue.waiting)
                source = try XCTUnwrap(returnFace).get()
                try picture("glance-far-release")
                try await sampleGlance(glance, "Glance returning", in: 0.15..<0.85)
                try picture("glance-return")
            } else if reduced {
                source = try renderer.draw(view, scale: 1)
            }
            try await arrival("glance-\(state)-arrival", reduced: reduced)
            if state == "far" { try await reversal(glance, view: view, renderer: renderer) }
        }
    }

    /// Keep the exact presentation value that satisfied the wait, even if the next tick hides the window.
    private func sampleGlance(_ glance: TEGlanceWindow, _ name: String, in range: Range<CGFloat>) async throws {
        try await g1Wait(name) {
            let progress = glance.currentProgress()
            guard range.contains(progress) else { return false }
            self.glanceSample = progress
            return true
        }
    }

    private func reversal(_ glance: TEGlanceWindow, view: NSView, renderer: DesignCaptureWidget) async throws {
        glance.show(origin: .mark, offersDeck: false, display: nil)
        try await g1Wait("Glance open for reversal") { glance.phase == .open }
        source = try renderer.draw(view, scale: 1)
        glance.close()
        try await sampleGlance(glance, "Glance halfway back", in: 0.35..<0.65)
        let before = try XCTUnwrap(glanceSample)
        try picture("glance-reversal-before")
        glance.show(origin: .mark, offersDeck: false, display: nil)
        XCTAssertEqual(glance.currentProgress(), before, accuracy: 0.15)
        try await sampleGlance(glance, "Glance growing again", in: (before + 0.1)..<0.95)
        try picture("glance-reversal-after")
    }
}
