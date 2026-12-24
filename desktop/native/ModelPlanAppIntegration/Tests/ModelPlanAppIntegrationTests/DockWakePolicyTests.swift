// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

@MainActor private final class DockWakeScheduler: DockEdgeScheduling {
    private(set) var deadline: TimeInterval?
    private var action: (@MainActor () -> Void)?
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) { self.deadline = deadline; self.action = action }
    func cancel() { deadline = nil; action = nil }
    func fire() { let next = action; cancel(); next?() }
}

@MainActor private final class DockWakeWorld {
    var elapsed: TimeInterval = 0, pointer = CGPoint(x: -400, y: 0), presence = DockPresence()
}

/// The widget exactly as the app builds it (`ProductionDockFactory.community`), on a synthetic display and clock.
@MainActor private final class DockWakeRig {
    static let screen = DockDisplayArea(id: "synthetic", frame: CGRect(x: -800, y: -300, width: 800, height: 600),
                                        visibleFrame: CGRect(x: -800, y: -300, width: 800, height: 600))
    static let away = CGPoint(x: -400, y: 0)
    private let world = DockWakeWorld()
    let scheduler = DockWakeScheduler()
    let host: StaticDockPreviewHost
    private let store: SettingsStore, coordinator: SettingsApplicationCoordinator, folder: URL

    init() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("dock-wake-" + UUID().uuidString)
        let world = world
        let host = ProductionDockFactory.community(createsNativePanels: false, nativeEnvironment: {
            .init(displays: [DockWakeRig.screen], layouts: [], primaryDisplayID: DockWakeRig.screen.id,
                  pointer: world.pointer, presence: world.presence)
        }, elapsedClock: { world.elapsed }, edgeScheduling: scheduler, currentDate: { Date(timeIntervalSince1970: 1_800_000_000) })
        self.host = host
        store = try SettingsStore(url: folder.appendingPathComponent("settings.json"))
        coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
    }
    func start(_ edit: @escaping @Sendable (inout SettingsPreferences) -> Void = { _ in }) async throws {
        try await store.update { edit(&$0) }
        await coordinator.reload(); host.setPresentationAllowed(true)
    }
    func close() { host.close(); try? FileManager.default.removeItem(at: folder) }
    var state: DockSurfaceState? { host.edgePresentation?.state }
    func placement() throws -> DockEdgePlacement { try XCTUnwrap(host.edgePresentation?.placement) }
    /// Lets every armed deadline up to `time` fire at its own time, as the app's timer does.
    func run(to time: TimeInterval) {
        while let due = scheduler.deadline, due <= time { world.elapsed = max(world.elapsed, due); scheduler.fire() }
        world.elapsed = time
    }
    /// The pointer moves at `time`; `seen` is false when no tracking area reports the move.
    func move(to point: CGPoint, at time: TimeInterval, seen: Bool = true) {
        run(to: time); world.pointer = point
        if seen { host.refreshPresence() }
    }
    func setFullScreen(_ value: Bool) { world.presence.allowedOverFullscreen = !value; host.refreshPresence() }
    /// Revealed at 0.15 s from the wake zone, left at 1 s, collapsed at 1.5 s.
    func collapseAtOneAndAHalfSeconds() throws -> CGPoint {
        let wake = try placement().wakeFrame, inside = CGPoint(x: wake.midX, y: wake.midY)
        move(to: inside, at: 0); run(to: 0.15)
        XCTAssertEqual(state, .expanded)
        move(to: Self.away, at: 1); run(to: 1.499)
        XCTAssertEqual(state, .expanded, "499 ms outside keeps the widget")
        run(to: 1.5)
        XCTAssertEqual(state, .sliver, "500 ms outside collapses it")
        return inside
    }
}

@MainActor final class DockWakePolicyTests: XCTestCase {
    func testTheAppRunsTheApprovedStripNumbers() async throws {
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start { $0.autoHide = true }
        let policy = rig.host.visibilityPolicy
        XCTAssertEqual(policy.revealDwell, 0.150); XCTAssertEqual(policy.leaveGrace, 0.500)
        XCTAssertEqual(policy.arrivalGuard, 0.300); XCTAssertEqual(policy.reverseWindow, 0.120)
        XCTAssertEqual(policy.insideSlack, 12); XCTAssertEqual(policy.wakeDepth, 20)
        XCTAssertEqual(policy, .widget, "at the default dwell the app runs the widget policy unchanged")
        XCTAssertEqual(DockRevealMotion.revealDuration, 0.160); XCTAssertEqual(DockRevealMotion.collapseDuration, 0.120)
        XCTAssertEqual(DockRevealMotion.slide, 14)
    }

    func testAutoHideIsOffUntilTheUserTurnsItOn() async throws {
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start()
        XCTAssertEqual(rig.state, .expanded)
        rig.run(to: 10)
        XCTAssertEqual(rig.state, .expanded, "no strip without the setting, however long the pointer is away")
    }

    func testFullScreenHidesTheStrip() async throws {
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start { $0.autoHide = true }
        XCTAssertEqual(rig.state, .sliver); XCTAssertNotNil(rig.host.edgePresentation?.paintedFrame)
        rig.setFullScreen(true)
        XCTAssertEqual(rig.state, .suppressed(.fullscreen)); XCTAssertNil(rig.host.edgePresentation?.paintedFrame)
        rig.setFullScreen(false)
        XCTAssertEqual(rig.state, .sliver)
    }

    func testSixPointStripAndTwentyPointWakeZoneAtEverySizeAndEdge() async throws {
        XCTAssertEqual(SettingsSize.allCases.map(\.nozzleDiameter), [36,44,52])
        XCTAssertEqual(SettingsPreferences().size.nozzleDiameter, 44)
        for size in SettingsSize.allCases { for edge in SettingsDockEdge.allCases {
            let rig = try DockWakeRig(); defer { rig.close() }
            try await rig.start { $0.size = size; $0.dockEdge = edge; $0.autoHide = true }
            let placement = try rig.placement(), wake = placement.wakeFrame, name = "\(size) \(edge)"
            XCTAssertEqual(rig.state, .sliver, name)
            XCTAssertEqual(rig.host.edgePresentation?.paintedFrame, placement.sliverFrame, name)
            XCTAssertEqual(edge.isHorizontal ? placement.sliverFrame.height : placement.sliverFrame.width, 6, accuracy: 0.0001, name)
            XCTAssertEqual(edge.isHorizontal ? wake.height : wake.width, 20, accuracy: 0.0001, name)
            var pointer = CGPoint(x: wake.midX, y: wake.midY), beyondDepth = pointer, beyondEnd = pointer
            switch edge {
            case .left: pointer.x = wake.minX + 19; beyondDepth.x = wake.minX + 21; beyondEnd.y = wake.maxY + 19
            case .right: pointer.x = wake.maxX - 19; beyondDepth.x = wake.maxX - 21; beyondEnd.y = wake.maxY + 19
            case .bottom: pointer.y = wake.minY + 19; beyondDepth.y = wake.minY + 21; beyondEnd.x = wake.maxX + 19
            case .top: pointer.y = wake.maxY - 19; beyondDepth.y = wake.maxY - 21; beyondEnd.x = wake.maxX + 19
            }
            let displays = [DockWakeRig.screen]
            XCTAssertTrue(DockEdgeGeometry.canWake(at: pointer, placement: placement, displays: displays), name)
            XCTAssertFalse(DockEdgeGeometry.canWake(at: beyondDepth, placement: placement, displays: displays), name)
            XCTAssertFalse(DockEdgeGeometry.canWake(at: beyondEnd, placement: placement, displays: displays), name)
            rig.move(to: beyondDepth, at: 0); rig.run(to: 1)
            XCTAssertEqual(rig.state, .sliver, "\(name): 21 pt in never wakes")
            rig.move(to: pointer, at: 1); rig.run(to: 1.149)
            XCTAssertEqual(rig.state, .sliver, "\(name): 149 ms is no dwell yet")
            rig.run(to: 1.151)
            XCTAssertEqual(rig.state, .expanded, "\(name): the outer 16-20 pt band reveals after 150 ms")
            rig.run(to: 3)
            XCTAssertEqual(rig.state, .expanded, "\(name): the full 20 pt wake stays inside after reveal")
            rig.move(to: DockWakeRig.away, at: 3); rig.move(to: pointer, at: 3.4); rig.run(to: 4)
            XCTAssertEqual(rig.state, .expanded, "\(name): a 400 ms absence is forgiven")
            rig.move(to: DockWakeRig.away, at: 4); rig.run(to: 4.499)
            XCTAssertEqual(rig.state, .expanded, name)
            rig.run(to: 4.501)
            XCTAssertEqual(rig.state, .sliver, "\(name): 500 ms outside collapses")
        } }
    }

    func testTwelvePointsOfSlackAroundTheOpenWidget() async throws {
        for (gap, expected) in [(CGFloat(11.9), DockSurfaceState.expanded), (12.1, .sliver)] {
            let rig = try DockWakeRig(); defer { rig.close() }
            try await rig.start { $0.autoHide = true; $0.dockEdge = .right }
            let placement = try rig.placement()
            rig.move(to: CGPoint(x: placement.wakeFrame.midX, y: placement.wakeFrame.midY), at: 0); rig.run(to: 0.15)
            XCTAssertEqual(rig.state, .expanded)
            let edge = try XCTUnwrap(placement.globalHoverRects.min { $0.minX < $1.minX })
            rig.move(to: CGPoint(x: edge.minX - gap, y: edge.midY), at: 1); rig.run(to: 3)
            XCTAssertEqual(rig.state, expected, "\(gap) pt outside the widget")
        }
    }

    func testAPressIsRefusedForThreeHundredMillisecondsAfterTheReveal() async throws {
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start { $0.autoHide = true; $0.dockEdge = .right }
        let wake = try rig.placement().wakeFrame
        rig.move(to: CGPoint(x: wake.midX, y: wake.midY), at: 0); rig.run(to: 0.15)
        XCTAssertEqual(rig.state, .expanded)
        let gate = try XCTUnwrap(rig.host.dockView.permitsAction)
        rig.run(to: 0.449)
        XCTAssertFalse(gate(.overflow, .pointer), "299 ms after the reveal")
        XCTAssertTrue(gate(.overflow, .accessibility), "a deliberate assistive press is not a stray click")
        rig.run(to: 0.451)
        XCTAssertTrue(gate(.overflow, .pointer), "301 ms after the reveal")
    }

    func testAReturnWithinTheCollapseReversesItAndALaterOneDwells() async throws {
        let early = try DockWakeRig(); defer { early.close() }
        try await early.start { $0.autoHide = true }
        let back = try early.collapseAtOneAndAHalfSeconds()
        early.move(to: back, at: 1.619)
        XCTAssertEqual(early.state, .expanded, "119 ms after the collapse: reversed with no new dwell")

        let late = try DockWakeRig(); defer { late.close() }
        try await late.start { $0.autoHide = true }
        _ = try late.collapseAtOneAndAHalfSeconds()
        late.move(to: back, at: 1.621)
        XCTAssertEqual(late.state, .sliver, "121 ms after the collapse the dwell applies again")
        late.run(to: 1.770)
        XCTAssertEqual(late.state, .sliver)
        late.run(to: 1.772)
        XCTAssertEqual(late.state, .expanded)
    }

    /// Only the painted strip has a tracking area, so a return through the rest of the wake zone is found by sampling.
    func testAReturnNoTrackingAreaReportsIsStillSampledInsideTheReverseWindow() async throws {
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start { $0.autoHide = true }
        let back = try rig.collapseAtOneAndAHalfSeconds()
        XCTAssertEqual(try XCTUnwrap(rig.scheduler.deadline), 1.53, accuracy: 0.0001)
        rig.move(to: back, at: 1.51, seen: false)
        rig.run(to: 1.54)
        XCTAssertEqual(rig.state, .expanded)

        let idle = try DockWakeRig(); defer { idle.close() }
        try await idle.start { $0.autoHide = true }
        _ = try idle.collapseAtOneAndAHalfSeconds()
        idle.run(to: 1.7)
        XCTAssertGreaterThan(try XCTUnwrap(idle.scheduler.deadline), 1.7)
        XCTAssertLessThanOrEqual(try XCTUnwrap(idle.scheduler.deadline), 1.7 + 0.15 + 0.0001)
        let resting = try XCTUnwrap(idle.scheduler.deadline)
        idle.run(to: resting)
        XCTAssertEqual(try XCTUnwrap(idle.scheduler.deadline), resting + 0.15, accuracy: 0.0001, "the ordinary sample rate returns")
    }

    func testAReversedTransitionStartsWhereTheOtherOneWas() {
        XCTAssertEqual(DockRevealMotion.elapsed(revealing: true, from: 0), 0)
        XCTAssertEqual(DockRevealMotion.elapsed(revealing: false, from: 1), 0)
        XCTAssertEqual(DockRevealMotion.elapsed(revealing: true, from: 0.5), 0.08, accuracy: 0.0001)
        XCTAssertEqual(DockRevealMotion.elapsed(revealing: false, from: 0.5), 0.06, accuracy: 0.0001)
        let layer = CALayer(), before = CACurrentMediaTime()
        DockRevealMotion.play(DockRevealMotion.animations(revealing: true, edge: .right, flipped: true, reduceMotion: false), on: layer, elapsed: 0.08)
        let after = CACurrentMediaTime()
        for key in ["dock.reveal.opacity", "dock.reveal.slide"] {
            guard let animation = layer.animation(forKey: key) else { XCTFail(key); continue }
            XCTAssertEqual(animation.duration, 0.16, accuracy: 0.0001)
            XCTAssertGreaterThanOrEqual(animation.beginTime, before - 0.08 - 0.0001)
            XCTAssertLessThanOrEqual(animation.beginTime, after - 0.08 + 0.0001)
        }
    }

    func testTheStripIsATabStopOnlyWhileShownAndEnterOrSpaceOpensTheWidget() async throws {
        for key in [DockWidgetStripKeyboard.Key.enter, .space] {
            let rig = try DockWakeRig(); defer { rig.close() }
            try await rig.start { $0.autoHide = true }
            let strip = try rig.host.prepareSliver(size: try rig.placement().sliverFrame.size)
            XCTAssertTrue(strip.acceptsFirstResponder)
            XCTAssertEqual(strip.onKey?(.other), false)
            XCTAssertEqual(rig.state, .sliver, "another key does nothing")
            XCTAssertEqual(strip.onKey?(key), true)
            XCTAssertEqual(rig.state, .expanded, "a key press needs no dwell")
            XCTAssertFalse(strip.acceptsFirstResponder, "no Tab stop once the widget is open")
            XCTAssertEqual(strip.onKey?(key), false)
        }
        let rig = try DockWakeRig(); defer { rig.close() }
        try await rig.start { $0.autoHide = true }
        let strip = try rig.host.prepareSliver(size: try rig.placement().sliverFrame.size)
        rig.setFullScreen(true)
        XCTAssertFalse(strip.acceptsFirstResponder, "no Tab stop while full screen hides it")
        XCTAssertEqual(strip.onKey?(.enter), false)
        XCTAssertEqual(rig.state, .suppressed(.fullscreen))
    }

    func testStripKeysAreReturnEnterAndSpaceWithoutModifiers() throws {
        func key(_ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws -> DockWidgetStripKeyboard.Key {
            DockSliverView.key(for: try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
                windowNumber: 0, context: nil, characters: " ", charactersIgnoringModifiers: " ", isARepeat: false, keyCode: code)))
        }
        XCTAssertEqual(try key(36), .enter); XCTAssertEqual(try key(76, .numericPad), .enter); XCTAssertEqual(try key(49), .space)
        XCTAssertEqual(try key(48), .other); XCTAssertEqual(try key(49, .command), .other); XCTAssertEqual(try key(36, .option), .other)
    }
}
