// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest
import ModelPlanShell
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

@MainActor private final class StripScheduler: DockEdgeScheduling {
    private(set) var deadline: TimeInterval?
    private var action: (@MainActor () -> Void)?
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) { self.deadline = deadline; self.action = action }
    func cancel() { deadline = nil; action = nil }
    func fire() { let next = action; cancel(); next?() }
}
@MainActor private final class StripWorld {
    var elapsed: TimeInterval = 0, pointer = CGPoint(x: 400, y: 300), presence = DockPresence()
    let screen = DockDisplayArea(id: "main", frame: CGRect(x: 0, y: 0, width: 1200, height: 900),
                                 visibleFrame: CGRect(x: 0, y: 24, width: 1200, height: 850))
}
/// The app's own widget with its real panel, on a synthetic display and clock.
@MainActor private final class StripRig {
    static let away = CGPoint(x: 400, y: 300)
    let world = StripWorld(), scheduler = StripScheduler()
    let host: StaticDockPreviewHost
    private let store: SettingsStore, coordinator: SettingsApplicationCoordinator, folder: URL

    init() throws {
        _ = NSApplication.shared
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("dock-strip-motion-" + UUID().uuidString)
        let world = world
        let host = ProductionDockFactory.community(createsNativePanels: true, nativeEnvironment: {
            .init(displays: [world.screen], layouts: [], primaryDisplayID: "main", pointer: world.pointer, presence: world.presence)
        }, elapsedClock: { world.elapsed }, edgeScheduling: scheduler, currentDate: { Date(timeIntervalSince1970: 1_800_000_000) })
        self.host = host
        store = try SettingsStore(url: folder.appendingPathComponent("settings.json"))
        coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
    }
    func open() async throws -> PulseDockPanel {
        try await store.update { $0.autoHide = true; $0.dockEdge = .right }
        await coordinator.reload(); host.setPresentationAllowed(true)
        XCTAssertEqual(host.edgePresentation?.state, .sliver)
        return try XCTUnwrap(host.nativePanel as? PulseDockPanel)
    }
    func close() { host.close(); try? FileManager.default.removeItem(at: folder) }
    /// Lets every armed deadline up to `time` fire at its own time, as the app's timer does.
    func run(to time: TimeInterval) {
        while let due = scheduler.deadline, due <= time { world.elapsed = max(world.elapsed, due); scheduler.fire() }
        world.elapsed = time
    }
    func move(to point: CGPoint, at time: TimeInterval) { run(to: time); world.pointer = point; host.refreshPresence() }
    func wake() throws -> CGPoint {
        let frame = try XCTUnwrap(host.edgePresentation?.placement).wakeFrame
        return CGPoint(x: frame.midX, y: frame.midY)
    }
}

/// Key without a window server, so a strip in it has the keyboard.
private final class KeyStripWindow: NSWindow {
    override var isKeyWindow: Bool { true }
}

/// Motion and keyboard of the auto-hide strip on the real panel.
@MainActor final class DockWidgetStripJourneyTests: XCTestCase {
    private func key(_ code: UInt16, repeats: Bool = false, in panel: NSPanel) throws -> NSEvent {
        let text = code == 49 ? " " : code == 53 ? "\u{1B}" : "\r"
        return try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: panel.windowNumber,
            context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: repeats, keyCode: code))
    }

    func testAReversedCollapseContinuesFromWhereItWasAndThenLeavesNormally() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        XCTAssertEqual(panel.frame.width, 6, accuracy: 0.0001, "the painted strip")
        let inside = try rig.wake()
        rig.move(to: inside, at: 0); rig.run(to: 0.15)
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        XCTAssertEqual(host.stripMotion.progress, 0, accuracy: 0.0001, "a reveal from rest plays from the start")
        rig.move(to: StripRig.away, at: 1); rig.run(to: 1.5)
        XCTAssertEqual(host.edgePresentation?.state, .sliver)
        XCTAssertEqual(host.stripMotion.progress, 1, accuracy: 0.0001)
        XCTAssertTrue(host.collapseAnimatingForChecks)

        let before = CACurrentMediaTime()
        rig.move(to: inside, at: 1.56)
        let after = CACurrentMediaTime()
        XCTAssertEqual(host.edgePresentation?.state, .expanded, "60 ms into the collapse: reversed")
        XCTAssertFalse(host.collapseAnimatingForChecks)
        XCTAssertEqual(host.stripMotion.progress, 0.5, accuracy: 0.0001)
        let fade = try XCTUnwrap(host.containerAnimationsForChecks["dock.reveal.opacity"])
        XCTAssertEqual(fade.duration, 0.16, accuracy: 0.0001)
        XCTAssertGreaterThanOrEqual(fade.beginTime, before - 0.08 - 0.001)
        XCTAssertLessThanOrEqual(fade.beginTime, after - 0.08 + 0.001, "half of the 160 ms reveal is already behind")

        // The pointer leaves while the reveal still runs: the ordinary 500 ms grace applies, not an instant collapse.
        rig.move(to: StripRig.away, at: 1.6); rig.run(to: 2.09)
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        rig.run(to: 2.11)
        XCTAssertEqual(host.edgePresentation?.state, .sliver)
    }

    func testFullScreenDuringTheCollapseEndsTheMotionAndLeavesNoReversal() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        let inside = try rig.wake()
        rig.move(to: inside, at: 0); rig.run(to: 0.15)
        rig.move(to: StripRig.away, at: 1); rig.run(to: 1.5)
        XCTAssertTrue(host.collapseAnimatingForChecks)
        rig.run(to: 1.55); rig.world.presence.allowedOverFullscreen = false; host.refreshPresence()
        XCTAssertEqual(host.edgePresentation?.state, .suppressed(.fullscreen))
        XCTAssertFalse(host.collapseAnimatingForChecks); XCTAssertFalse(panel.isVisible)
        rig.world.presence.allowedOverFullscreen = true
        rig.move(to: inside, at: 1.58)
        XCTAssertEqual(host.edgePresentation?.state, .sliver, "back from full screen the 150 ms dwell applies")
        XCTAssertEqual(host.stripMotion.progress, 0, accuracy: 0.0001)
    }

    func testThePointerNeverTakesTheKeyboardAndARepeatedKeyDoesNothing() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
        XCTAssertFalse(panel.canBecomeKey)
        strip.keyDown(with: try key(36, repeats: true, in: panel))
        XCTAssertEqual(host.edgePresentation?.state, .sliver, "a held key from elsewhere does not open the widget")
        rig.move(to: try rig.wake(), at: 0); rig.run(to: 0.15)
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        XCTAssertFalse(panel.holdsKeyboard); XCTAssertFalse(panel.canBecomeKey); XCTAssertFalse(panel.isKeyWindow)
    }

    func testReturnOnTheStripOpensTheWidget() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
        strip.keyDown(with: try key(36, in: panel))
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        XCTAssertFalse(panel.contentView is DockSliverView)
    }

    func testKeyboardFocusOnTheStripMovesToTheTopKeyAndHoldsTheWidget() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
        strip.setAccessibilityFocused(true)
        guard panel.isKeyWindow else {
            XCTAssertFalse(panel.holdsKeyboard, "a refused request leaves the panel non-key")
            throw XCTSkip("Strip keyboard focus needs a window server that grants the nonactivating panel key status")
        }
        XCTAssertTrue(strip.hasKeyboardFocus)
        XCTAssertEqual(host.edgePresentation?.state, .sliver, "focus alone does not open the widget")
        strip.keyDown(with: try key(49, in: panel))
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        XCTAssertTrue(panel.firstResponder is NSButton, "the top key has the focus")
        rig.run(to: 5)
        XCTAssertEqual(host.edgePresentation?.state, .expanded, "the focused key holds the widget with the pointer away")
        panel.resignKey()
        XCTAssertFalse(panel.holdsKeyboard); XCTAssertFalse(panel.canBecomeKey)
        host.refreshPresence(); rig.run(to: 6)
        XCTAssertEqual(host.edgePresentation?.state, .sliver, "without the keyboard the ordinary grace applies")
    }

    func testEscapeGivesTheKeyboardBackFromTheStripAndFromTheTopKey() async throws {
        let rig = try StripRig(); defer { rig.close() }
        let host = rig.host, panel = try await rig.open()
        let strip = try XCTUnwrap(panel.contentView as? DockSliverView)
        func focus() throws {
            strip.setAccessibilityFocused(true)
            guard panel.isKeyWindow else {
                throw XCTSkip("Strip keyboard focus needs a window server that grants the nonactivating panel key status")
            }
        }
        try focus()
        strip.keyDown(with: try key(53, in: panel))
        XCTAssertFalse(panel.holdsKeyboard); XCTAssertFalse(panel.isKeyWindow); XCTAssertFalse(strip.hasKeyboardFocus)
        XCTAssertTrue(panel.isVisible, "the strip stays on screen")
        XCTAssertEqual(host.edgePresentation?.state, .sliver)

        try focus()
        strip.keyDown(with: try key(36, in: panel))
        let top = try XCTUnwrap(panel.firstResponder as? NSButton)
        top.keyDown(with: try key(53, in: panel))
        XCTAssertFalse(panel.holdsKeyboard); XCTAssertFalse(panel.isKeyWindow)
        host.refreshPresence(); rig.run(to: 2)
        XCTAssertEqual(host.edgePresentation?.state, .sliver, "without the keyboard the ordinary grace applies")
    }

    /// #2859: an opaque 1 pt line, #85412f on silver and #fff1de on black.
    func testTheFocusLineIsOpaqueInTheFinishColour() throws {
        for (dark, line, body) in [(false, [133, 65, 47], [206, 207, 208]), (true, [255, 241, 222], [52, 53, 55])] {
            let view = DockSliverView(frame: .zero)
            try view.apply(image: nil, logicalSize: CGSize(width: 6, height: 120), scale: 2, accessibilityLabel: "strip")
            view.teStrip = DockTEStrip(dark: dark, edge: .right, marks: [], unread: 0)
            view.isTabStop = { true }
            let window = KeyStripWindow(contentRect: CGRect(x: 0, y: 0, width: 6, height: 120), styleMask: .borderless,
                                        backing: .buffered, defer: true)
            window.isReleasedWhenClosed = false
            window.contentView = view
            /// The view's own drawing at four pixels a point: the sRGB context's own bytes, not `colorAt`, which on
            /// hosted macOS takes them for gamma 1.8 RGB.
            func pixel(_ x: CGFloat) throws -> [Int] {
                let context = try XCTUnwrap(CGContext(data: nil, width: 24, height: 480, bitsPerComponent: 8, bytesPerRow: 96,
                    space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
                    bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
                context.translateBy(x: 0, y: 480)
                context.scaleBy(x: 4, y: -4)
                NSGraphicsContext.saveGraphicsState()
                defer { NSGraphicsContext.restoreGraphicsState() }
                NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                view.draw(view.bounds)
                let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
                let start = 240 * context.bytesPerRow + Int(x * 4) * 4
                return (0..<3).map { Int(bytes[start + $0]) }
            }
            let resting = try pixel(0.5)
            XCTAssertTrue(window.makeFirstResponder(view))
            XCTAssertTrue(view.hasKeyboardFocus)
            let focused = try pixel(0.5), beside = try pixel(1.5)
            XCTAssertNotEqual(focused, resting)
            for index in 0..<3 {
                XCTAssertLessThanOrEqual(abs(focused[index] - line[index]), 4, "dark=\(dark): \(focused)")
                XCTAssertLessThanOrEqual(abs(beside[index] - body[index]), 4, "1 pt and no wider, dark=\(dark): \(beside)")
            }
            window.contentView = nil
        }
    }
}
