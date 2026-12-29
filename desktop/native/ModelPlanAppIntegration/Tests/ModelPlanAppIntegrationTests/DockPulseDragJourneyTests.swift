// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
#if MODELPLAN_DOCK_NATIVE_JOURNEY
import ModelPlanShell
#endif
@testable import ModelPlanAppIntegration

@MainActor private final class DragTopology {
    let a = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1400, height: 900),
        visibleFrame: CGRect(x: 0, y: 70, width: 1400, height: 800), backingScale: 2)
    let b = DockDisplayArea(id: "B", frame: CGRect(x: 1400, y: -100, width: 1600, height: 1000),
        visibleFrame: CGRect(x: 1400, y: -100, width: 1600, height: 975))
    let c = DockDisplayArea(id: "C", frame: CGRect(x: -1200, y: -800, width: 1200, height: 800),
        visibleFrame: CGRect(x: -1200, y: -800, width: 1200, height: 775))
    var pointer = CGPoint(x: 700, y: 400)
    var active: [DockDisplayArea] = []
    init() { active = [a, b, c] }
    func read() -> DockEdgeEnvironment {
        .init(displays: active, layouts: [], primaryDisplayID: "A", pointer: pointer)
    }
}

@MainActor private final class DragSchedule: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

@MainActor final class DockPulseDragLogicTests: XCTestCase {
    private func exercise(_ mode: Int) throws {
        UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        let topology = DragTopology()
        let layout: (DockDisplayArea, DockEdge) -> DockEdgeLayout = { screen, edge in
            .init(displayID: screen.id, edge: edge, expandedSize: edge.isHorizontal ?
                CGSize(width: 160, height: 80) : CGSize(width: 80, height: 160),
                sliverLength: 110, sliverThickness: 4, hoverRects: [])
        }
        var clock = 0.0
        var expandedLayout = false
        let controller = DockEdgeController(preference: .init(displayID: "A"), clock: { clock },
            scheduler: DragSchedule(), read: {
                var sample = topology.read()
                sample.presence.autoHide = false
                sample.layouts = sample.displays.flatMap { display in
                    DockEdgeGeometry.allowedEdges.map { edge in
                        let base = layout(display, edge)
                        if expandedLayout {
                            let size = CGSize(width: base.expandedSize.width, height: base.expandedSize.height + 12)
                            return DockEdgeLayout(displayID: display.id, edge: edge, expandedSize: size,
                                sliverLength: base.sliverLength, sliverThickness: base.sliverThickness, hoverRects: [])
                        }
                        return base
                    }
                }
                return sample
            }, position: PulseDockPositioning.resolve)
        var commits: [DockEdgePreference] = []
        controller.onCommittedPlacement = { commits.append($0) }
        controller.start()
        defer { controller.stop() }
        func press() throws -> CGRect {
            clock += 1
            let frame = try XCTUnwrap(controller.presentation?.paintedFrame)
            controller.dragRegions = .init(body: CGPath(rect: CGRect(origin: .zero, size: frame.size), transform: nil),
                excludedControls: [])
            let down = CGPoint(x: frame.midX, y: frame.midY)
            XCTAssertTrue(controller.beginBackgroundMove(local: CGPoint(x: frame.width / 2, y: frame.height / 2), global: down))
            return frame
        }
        let before = try press()
        // A topology sample while the mouse is held may not replace the painted surface.
        topology.active = [topology.a, topology.b]
        controller.refresh()
        XCTAssertTrue(controller.isBackgroundPressed, "D-09")
        XCTAssertEqual(controller.presentation?.paintedFrame, before)
        topology.active.append(topology.c)
        // Sliding along the right rail into the bottom snap range applies no pull-off.
        let corner = CGPoint(x: before.midX, y: topology.a.usableFrame.minY + 10)
        controller.updateBackgroundMove(global: corner)
        XCTAssertEqual(controller.presentation?.placement?.edge, mode == 1 ? .right : .bottom,
                       "D-04: strong snap holds the right rail until pull-off; always-attached selects the nearest edge")
        let held = CGPoint(x: before.midX - 70, y: before.midY)
        controller.updateBackgroundMove(global: held)
        XCTAssertEqual(controller.presentation?.paintedFrame?.maxX, topology.a.usableFrame.maxX)
        let pulled = CGPoint(x: before.midX - 140, y: before.midY)
        controller.updateBackgroundMove(global: pulled)
        if mode == 1 {
            XCTAssertTrue(controller.presentation?.paintedFrame?.contains(pulled) == true)
            XCTAssertLessThan(try XCTUnwrap(controller.presentation?.paintedFrame?.maxX), topology.a.usableFrame.maxX)
        } else {
            XCTAssertEqual(controller.presentation?.paintedFrame?.maxX, topology.a.usableFrame.maxX)
        }
        let middle = CGPoint(x: topology.b.frame.midX, y: 300)
        controller.updateBackgroundMove(global: middle)
        let carried = try XCTUnwrap(controller.presentation?.paintedFrame)
        XCTAssertTrue(topology.b.usableFrame.contains(carried), "D-04")
        if mode == 1 { XCTAssertTrue(carried.contains(middle)) }
        else { XCTAssertEqual(carried.minY, topology.b.usableFrame.minY, accuracy: 0.01) }
        XCTAssertTrue(commits.isEmpty)

        // While carrying on B, deliver a changed layout and remove the old
        // display. A refresh may neither cancel the press nor move the panel.
        expandedLayout = true
        topology.active = [topology.b, topology.c]
        topology.pointer = CGPoint(x: topology.c.frame.midX, y: topology.c.frame.midY)
        clock += 1
        controller.refresh()
        XCTAssertTrue(controller.isBackgroundPressed, "D-09")
        XCTAssertEqual(controller.presentation?.paintedFrame, carried, "D-09")
        XCTAssertTrue(commits.isEmpty)
        controller.updateBackgroundMove(global: CGPoint(x: middle.x + 120, y: middle.y))
        let stillCarried = try XCTUnwrap(controller.presentation?.paintedFrame)
        XCTAssertTrue(topology.b.usableFrame.contains(stillCarried))
        XCTAssertNotEqual(stillCarried, carried, "the next pointer event must keep moving the same widget")
        expandedLayout = false
        topology.active = [topology.a, topology.b, topology.c]
        controller.cancelBackgroundMove()
        XCTAssertEqual(controller.presentation?.paintedFrame, before, "D-11")
        for screen in [topology.b, topology.c, topology.a] {
            let r = screen.usableFrame
            let vertical = [r.minY + 30, r.midY, r.maxY - 30]
            let horizontal = [r.minX + 30, r.midX, r.maxX - 30]
            let points = vertical.map { (DockEdge.left, CGPoint(x: r.minX + 1, y: $0)) } +
                vertical.map { (DockEdge.right, CGPoint(x: r.maxX - 1, y: $0)) } +
                horizontal.map { (DockEdge.bottom, CGPoint(x: $0, y: r.minY + 1)) } +
                // G3-27 / A-1106-4: the top edge below the menu bar is a destination on every display.
                horizontal.map { (DockEdge.top, CGPoint(x: $0, y: r.maxY - 1)) }
            for source in [topology.a, topology.b, topology.c] where source.id != screen.id {
                for (index, target) in points.enumerated() {
                    let (edge, point) = target
                    controller.setPreference(.init(displayID: source.id, edge: .right))
                    _ = try press()
                    let count = commits.count
                    controller.updateBackgroundMove(global: point)
                    controller.endBackgroundMove(global: point)
                    controller.endBackgroundMove(global: point)
                    let label = "D-07 mode \(mode), \(source.id) → \(screen.id), \(edge), target \(index % 3)"
                    XCTAssertEqual(commits.count, count + 1, label)
                    let committed = try XCTUnwrap(commits.last)
                    XCTAssertEqual(committed.displayID, screen.id, label)
                    XCTAssertEqual(committed.edge, edge, label)
                    let length = edge.isHorizontal ? r.width : r.height
                    // The 160-point rail is centred on its anchor and stops 24 points from each corner.
                    let expected = [104 / length, 0.5, 1 - 104 / length][index % 3]
                    XCTAssertEqual(committed.alongFraction, Double(expected), accuracy: 0.0001, label)
                }
            }
        }
    }
    func testD11NozzleDragThresholdSeparatesReorderFromRefresh() throws {
        let controller = DockInteractionController(clock: { 0 }, scheduler: DragSchedule()) {
            .init(catalogue: ["a", "b"], preferences: .init(),
                targets: [.init(id: "a", along: 0), .init(id: "b", along: 10)])
        }
        var refreshes: [String] = []
        var orders: [DockOrderRequest] = []
        controller.onActivate = { refreshes.append($0) }
        controller.onOrderRequest = { orders.append($0) }
        controller.start()
        defer { controller.stop() }

        for distance in [4.0, 5.0] {
            XCTAssertTrue(controller.beginNozzle(id: "a", along: 0))
            controller.moveNozzle(along: distance)
            XCTAssertNil(controller.presentation?.reorder)
            controller.endNozzle(insideMain: true, overSameSource: true)
            XCTAssertTrue(refreshes.isEmpty, "a short drag must not become a ring click")
            XCTAssertTrue(orders.isEmpty)
        }

        // D244 (owner 2026-11-13): rings never reorder; the order is set in Settings › Subscriptions.
        XCTAssertTrue(controller.beginNozzle(id: "a", along: 0))
        controller.moveNozzle(along: 6)
        XCTAssertNil(controller.presentation?.reorder, "D244: a moved ring press previews no order")
        controller.endNozzle(insideMain: true, overSameSource: false)
        XCTAssertTrue(orders.isEmpty, "D244: dropping a moved ring inside the widget saves no order")
        XCTAssertTrue(refreshes.isEmpty)

        XCTAssertTrue(controller.beginNozzle(id: "a", along: 0))
        controller.moveNozzle(along: 6)
        controller.cancelNozzle()
        XCTAssertNil(controller.presentation?.reorder)
        XCTAssertTrue(orders.isEmpty, "Escape must leave the order unchanged")

        XCTAssertTrue(controller.beginNozzle(id: "a", along: 0))
        controller.moveNozzle(along: 6)
        controller.endNozzle(insideMain: false, overSameSource: false)
        XCTAssertTrue(orders.isEmpty, "release outside the widget must leave the order unchanged")
        XCTAssertTrue(refreshes.isEmpty)

        XCTAssertTrue(controller.beginNozzle(id: "a", along: 0))
        controller.endNozzle(insideMain: true, overSameSource: true)
        XCTAssertEqual(refreshes, ["a"], "a stationary ring click still refreshes the member")
    }

    private func carryController(_ topology: DragTopology, clock: @escaping () -> TimeInterval,
                                 enabled: @escaping () -> Bool = { true },
                                 autoHide: Bool = false, floating: DockFloatingRest? = nil,
                                 position: @escaping (DockPlacementRequest) throws -> DockEdgePlacement? = PulseDockPositioning.resolve)
        -> DockEdgeController {
        DockEdgeController(preference: .init(displayID: topology.a.id, floating: floating), clock: clock, scheduler: DragSchedule(), read: {
            var sample = topology.read()
            sample.presence.autoHide = autoHide
            sample.presence.enabled = enabled()
            sample.layouts = sample.displays.flatMap { display in
                DockEdgeGeometry.allowedEdges.map { edge in
                    DockEdgeLayout(displayID: display.id, edge: edge, expandedSize: CGSize(width: 80, height: 160),
                        sliverLength: 110, sliverThickness: 4, hoverRects: [])
                }
            }
            return sample
        }, position: position)
    }
    /// Takes a body press at the widget's centre and returns the press point.
    private func pressBody(_ controller: DockEdgeController) throws -> CGPoint {
        let frame = try XCTUnwrap(controller.presentation?.paintedFrame)
        controller.dragRegions = .init(body: CGPath(rect: CGRect(origin: .zero, size: frame.size), transform: nil), excludedControls: [])
        let down = CGPoint(x: frame.midX, y: frame.midY)
        XCTAssertTrue(controller.beginBackgroundMove(local: CGPoint(x: frame.width / 2, y: frame.height / 2), global: down))
        return down
    }

    /// #2617: the TE widget released away from every edge stays there, and still snaps in and breaks away.
    /// Fails before: the release saved the nearest edge and the widget jumped to it.
    func testAWidgetReleasedMidScreenStaysThereAndStillSnaps() throws {
        let topology = DragTopology()
        var clock = 0.0
        let controller = carryController(topology, clock: { clock })
        controller.carriesWidget = true
        var commits: [DockEdgePreference] = []
        controller.onCommittedPlacement = { commits.append($0) }
        controller.start()
        defer { controller.stop() }
        func drag(to target: CGPoint) throws {
            clock += 1
            _ = try pressBody(controller)
            controller.updateBackgroundMove(global: target)
        }
        // Broken away from the right edge and released in the middle of the screen.
        let middle = CGPoint(x: 700, y: 500)
        try drag(to: middle)
        let carried = try XCTUnwrap(controller.presentation?.paintedFrame)
        XCTAssertEqual(carried, CGRect(x: 660, y: 420, width: 80, height: 160))
        controller.endBackgroundMove(global: middle)
        XCTAssertEqual(controller.presentation?.paintedFrame, carried, "the widget stays where it was released")
        XCTAssertEqual(commits.last?.floating, DockFloatingRest(x: 660, ratio: 0.546875))
        clock += 1
        controller.refresh()
        XCTAssertEqual(controller.presentation?.paintedFrame, carried, "a later sample keeps it there")

        // Floating 20 pt above the bottom edge with the pointer 100 pt from it: the next drag holds no edge.
        let low = CGPoint(x: 700, y: 170)
        try drag(to: low)
        controller.endBackgroundMove(global: low)
        XCTAssertEqual(controller.presentation?.paintedFrame?.minY, 90)
        try drag(to: CGPoint(x: 706, y: 170))
        XCTAssertEqual(controller.presentation?.paintedFrame?.minY, 90, "a floating widget is held by no edge")
        controller.cancelBackgroundMove()
        XCTAssertEqual(controller.presentation?.paintedFrame?.minX, 660, "Escape returns to the floating spot")

        // Within the snap distance it still snaps in, and the floating spot is forgotten.
        let left = CGPoint(x: 20, y: 170)
        try drag(to: left)
        controller.endBackgroundMove(global: left)
        XCTAssertEqual(controller.presentation?.paintedFrame?.minX, 0)
        XCTAssertEqual(commits.last?.edge, .left)
        XCTAssertNil(commits.last?.floating)
        XCTAssertEqual(commits.count, 3)
    }

    /// The TE widget snaps in at 12 pt and breaks away at 18 pt, measured from its own side (D26 section 14).
    /// Fails before: a pointer within 96 pt snapped it, and a docked widget held until 120 pt.
    func testTheWidgetSnapsAtTwelveAndBreaksAwayAtEighteenPointsFromItsSide() throws {
        let topology = DragTopology()
        var clock = 0.0
        let right = topology.a.usableFrame.maxX
        /// Presses the centre, releases with the right side `gap` points inside the edge; returns the gap it rests at.
        func rest(releasedAt gap: CGFloat, from floating: DockFloatingRest?, widget: Bool = true) throws -> CGFloat {
            let controller = carryController(topology, clock: { clock }, floating: floating)
            controller.carriesWidget = widget
            controller.start()
            defer { controller.stop() }
            clock += 1
            let down = try pressBody(controller)
            let width = try XCTUnwrap(controller.presentation?.paintedFrame).width
            let target = CGPoint(x: right - gap - width / 2, y: down.y)
            controller.updateBackgroundMove(global: target)
            controller.endBackgroundMove(global: target)
            let rested = try XCTUnwrap(controller.presentation?.paintedFrame)
            return right - rested.maxX
        }
        let afloat = DockFloatingRest(x: 660, ratio: 0.5)
        XCTAssertEqual(try rest(releasedAt: 10, from: afloat), 0, accuracy: 0.001)
        for gap: CGFloat in [20, 40, 100] {
            XCTAssertEqual(try rest(releasedAt: gap, from: afloat), gap, accuracy: 0.001)
        }
        XCTAssertEqual(try rest(releasedAt: 15, from: nil), 0, accuracy: 0.001, "a docked widget is still held")
        XCTAssertEqual(try rest(releasedAt: 20, from: nil), 20, accuracy: 0.001, "pulled 20 pt away, it floats")
        XCTAssertEqual(try rest(releasedAt: 100, from: nil, widget: false), 0, accuracy: 0.001,
                       "the ring dock keeps its own distances")
    }

    /// Free float saved without a spot (Settings, or a file that has only the flag): the TE widget floats at the saved
    /// edge and height; the ring dock stays docked. Fails before: only a saved spot made the widget float.
    func testAFreeFloatWithoutASpotFloatsWhereItWouldDock() throws {
        let topology = DragTopology()
        var clock = 0.0
        for widget in [true, false] {
            let controller = carryController(topology, clock: { clock })
            controller.carriesWidget = widget
            controller.start()
            defer { controller.stop() }
            clock += 1
            let docked = try XCTUnwrap(controller.presentation?.placement)
            controller.setPreference(.init(displayID: topology.a.id, floatsInPlace: true))
            let placed = try XCTUnwrap(controller.presentation?.placement)
            XCTAssertEqual(placed.floating != nil, widget)
            XCTAssertEqual(placed.frame.minX, docked.frame.minX, accuracy: 0.001)
            XCTAssertEqual(placed.frame.minY, docked.frame.minY, accuracy: 0.001)
        }
    }

    /// The ring dock keeps its edges, and a saved floating spot never auto-hides.
    func testOnlyTheWidgetFloatsAndAFloatingWidgetNeverAutoHides() throws {
        let topology = DragTopology()
        var clock = 0.0
        let ring = carryController(topology, clock: { clock })
        var commits: [DockEdgePreference] = []
        ring.onCommittedPlacement = { commits.append($0) }
        ring.start()
        defer { ring.stop() }
        clock = 1
        _ = try pressBody(ring)
        let middle = CGPoint(x: 700, y: 500)
        ring.updateBackgroundMove(global: middle)
        ring.endBackgroundMove(global: middle)
        XCTAssertEqual(commits.last?.edge, .top)
        XCTAssertNil(commits.last?.floating)
        XCTAssertEqual(ring.presentation?.paintedFrame?.maxY, topology.a.usableFrame.maxY)

        let widget = carryController(topology, clock: { clock }, autoHide: true,
                                     floating: .init(x: 660, ratio: 0.5))
        widget.carriesWidget = true
        widget.start()
        defer { widget.stop() }
        clock = 20
        widget.refresh()
        XCTAssertEqual(widget.presentation?.state, .expanded)
        XCTAssertEqual(widget.presentation?.paintedFrame, CGRect(x: 660, y: 390, width: 80, height: 160))
    }

    /// Pulse records the dock it showed. A destination display that disappears mid-carry keeps the last verified
    /// carry on screen (no jump), and a release while it is gone lands where the carry last showed the widget and
    /// saves that, instead of silently cancelling (14f: "placement not saved after an edge change").
    func testD09DisappearingDragDestinationKeepsTheLastShownCarryAndSavesIt() throws {
        let topology = DragTopology()
        var clock = 0.0
        let controller = carryController(topology, clock: { clock })
        var commits: [DockEdgePreference] = []
        controller.onCommittedPlacement = { commits.append($0) }
        controller.start()
        defer { controller.stop() }
        clock = 1
        let down = try pressBody(controller)
        controller.updateBackgroundMove(global: CGPoint(x: down.x, y: down.y + 24))
        let held = try XCTUnwrap(controller.presentation)
        XCTAssertTrue(held.moving)
        let target = CGPoint(x: topology.b.frame.midX, y: topology.b.frame.midY)
        topology.active = [topology.a, topology.c]
        controller.updateBackgroundMove(global: target)
        XCTAssertEqual(controller.presentation, held, "the last verified carry stays visible while its destination is gone")
        XCTAssertTrue(controller.isBackgroundPressed)
        XCTAssertTrue(commits.isEmpty)
        controller.endBackgroundMove(global: target)
        let shown = try XCTUnwrap(held.placement)
        XCTAssertEqual(commits, [shown.preference], "the drop saves the placement the carry showed")
        XCTAssertEqual(controller.preference, shown.preference)
        XCTAssertFalse(controller.isBackgroundPressed)
    }

    func testD09ACarryBlockedMidwayCannotCarryOrSave() throws {
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
            for releasing in [false, true] {
                let topology = DragTopology()
                var clock = 0.0, widgetEnabled = true
                let original = DockEdgePreference(displayID: topology.a.id)
                let controller = carryController(topology, clock: { clock }, enabled: { widgetEnabled })
                var presents: [DockEdgePresentation] = [], commits: [DockEdgePreference] = [], ended = 0
                controller.onPresent = { presents.append($0) }
                controller.onCommittedPlacement = { commits.append($0) }
                controller.onPressEnded = { ended += 1 }
                controller.start()
                defer { controller.stop() }
                clock = 1
                let down = try pressBody(controller)
                controller.updateBackgroundMove(global: CGPoint(x: down.x, y: down.y + 24))
                XCTAssertTrue(controller.presentation?.moving == true)
                presents.removeAll()

                // The cockpit blocks the widget between two pointer events.
                widgetEnabled = false
                let target = CGPoint(x: topology.b.frame.midX, y: topology.b.frame.midY)
                if releasing { controller.endBackgroundMove(global: target) }
                else { controller.updateBackgroundMove(global: target) }

                XCTAssertEqual(controller.presentation?.state, .suppressed(.userHidden))
                XCTAssertFalse(controller.isBackgroundPressed)
                XCTAssertTrue(presents.allSatisfy { $0.paintedFrame == nil }, "Suppression must not flash a carried or resting frame")
                XCTAssertTrue(commits.isEmpty, "A newly blocked release must not save")
                XCTAssertEqual(controller.preference, original)
                XCTAssertEqual(ended, 1, "the host hears the press end once, to apply what it held back")
            }
        }
    }

    /// Item 3 (Pulse rebuilds nothing during a drag): the host prepares the edge views once, as the press is
    /// taken, never per move and never at the release. Fails before: `prepareDragDisplay` ran on every move.
    func testEdgeViewsArePreparedOncePerPressNeverPerMove() throws {
        let topology = DragTopology()
        var clock = 0.0, prepared: [String] = [], ended = 0
        let controller = carryController(topology, clock: { clock })
        controller.prepareDragDisplay = { prepared.append($0.id) }
        controller.onPressEnded = { ended += 1 }
        controller.start()
        defer { controller.stop() }
        clock = 1
        let down = try pressBody(controller)
        XCTAssertEqual(prepared, [topology.a.id], "prepared once, for the press display, as the press is taken")
        for step in 1...6 { controller.updateBackgroundMove(global: CGPoint(x: down.x, y: down.y + CGFloat(step) * 30)) }
        let other = CGPoint(x: topology.b.frame.midX, y: topology.b.frame.midY)
        controller.updateBackgroundMove(global: other)
        XCTAssertEqual(controller.presentation?.placement?.displayID, topology.b.id, "the carry crosses displays")
        controller.endBackgroundMove(global: other)
        XCTAssertEqual(prepared, [topology.a.id], "no preparation per move, per display change or at the release")
        XCTAssertEqual(ended, 1)
    }

    /// Item 3 / Pulse `finish`: a press that never moved is a click. Nothing is restored or rebuilt
    /// (`onDragCancelled` is for a carry that moved), nothing is saved, and the press end is still reported.
    /// Fails before: every unmoved body click ran `onDragCancelled`, which the host answers with a full rebuild.
    func testAnUnmovedBodyClickRebuildsAndSavesNothing() throws {
        let topology = DragTopology()
        var clock = 0.0, cancelled = 0, ended = 0, commits = 0
        let controller = carryController(topology, clock: { clock })
        controller.onDragCancelled = { cancelled += 1 }
        controller.onPressEnded = { ended += 1 }
        controller.onCommittedPlacement = { _ in commits += 1 }
        controller.start()
        defer { controller.stop() }
        clock = 1
        let before = controller.presentation
        let down = try pressBody(controller)
        controller.updateBackgroundMove(global: CGPoint(x: down.x + 3, y: down.y + 2))
        controller.endBackgroundMove(global: CGPoint(x: down.x + 3, y: down.y + 2))
        XCTAssertEqual(cancelled, 0, "a click rebuilds nothing")
        XCTAssertEqual(commits, 0)
        XCTAssertEqual(ended, 1)
        XCTAssertEqual(controller.presentation, before)
        // A carry that moved and is then cancelled (Escape) still restores.
        let again = try pressBody(controller)
        controller.updateBackgroundMove(global: CGPoint(x: again.x, y: again.y + 60))
        controller.cancelBackgroundMove()
        XCTAssertEqual(cancelled, 1)
        XCTAssertEqual(ended, 2)
    }

    /// Item 4: the release re-resolves its landing, and that can come back nil (the edge eliminated by the resting
    /// rules). Pulse persists what it showed; ours silently cancelled and nothing was saved. Fails before.
    func testAReleaseWhoseLandingNoLongerResolvesSavesWhatTheCarryShowed() throws {
        let topology = DragTopology()
        var clock = 0.0, releasing = false, commits: [DockEdgePreference] = []
        let controller = carryController(topology, clock: { clock }, position: { request in
            releasing ? nil : try PulseDockPositioning.resolve(request)
        })
        controller.onCommittedPlacement = { commits.append($0) }
        controller.start()
        defer { controller.stop() }
        clock = 1
        let down = try pressBody(controller)
        let bottom = CGPoint(x: topology.a.usableFrame.midX, y: topology.a.usableFrame.minY + 1)
        controller.updateBackgroundMove(global: CGPoint(x: down.x, y: down.y - 40))
        controller.updateBackgroundMove(global: bottom)
        let shown = try XCTUnwrap(controller.presentation?.placement)
        XCTAssertEqual(shown.edge, .bottom, "precondition: the carry shows the bottom edge")
        releasing = true
        controller.endBackgroundMove(global: bottom)
        XCTAssertEqual(commits, [shown.preference], "the drop is saved where the carry showed it, not cancelled")
        XCTAssertEqual(controller.preference.edge, .bottom)
    }

    /// Item 4: the commit is reported at mouse-up, before the release's own refresh. Before, the refresh ran
    /// first; a host that re-set the old preference while presenting it (a rebuild from a Settings snapshot
    /// that predated the drop) made the `preference == destination` guard skip the commit silently.
    func testTheDropIsCommittedBeforeTheReleaseRefreshCanReenterIt() throws {
        let topology = DragTopology()
        var clock = 0.0, commits: [DockEdgePreference] = []
        let controller = carryController(topology, clock: { clock })
        let original = controller.preference
        controller.onCommittedPlacement = { commits.append($0) }
        controller.onPresent = { [weak controller] value in
            // A host rebuild from a stale snapshot during the release's present.
            if !value.moving, controller?.isBackgroundPressed == false, commits.isEmpty { controller?.setPreference(original) }
        }
        controller.start()
        defer { controller.stop() }
        clock = 1
        let down = try pressBody(controller)
        let bottom = CGPoint(x: topology.a.usableFrame.midX, y: topology.a.usableFrame.minY + 1)
        controller.updateBackgroundMove(global: CGPoint(x: down.x, y: down.y - 40))
        controller.updateBackgroundMove(global: bottom)
        controller.endBackgroundMove(global: bottom)
        XCTAssertEqual(commits.count, 1, "the drop is committed even if the release refresh re-enters")
        XCTAssertEqual(commits.first?.edge, .bottom)
    }

    func testD08D10InnerStripWakeAndHotPlugPreserveIntentInBothModes() throws {
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
            let topology = DragTopology()
            topology.pointer = CGPoint(x: topology.b.frame.midX, y: 450)
            var clock = 0.0
            var commits = 0
            let controller = DockEdgeController(preference: .init(displayID: "B", edge: .left, alongFraction: 0.6),
                clock: { clock }, scheduler: DragSchedule(), read: {
                    var sample = topology.read()
                    sample.layouts = sample.displays.map {
                        DockEdgeLayout(displayID: $0.id, edge: .left, expandedSize: CGSize(width: 80, height: 160),
                                       sliverLength: 110, sliverThickness: 4, hoverRects: [])
                    }
                    return sample
                }, position: PulseDockPositioning.resolve)
            controller.onCommittedPlacement = { _ in commits += 1 }
            controller.start()
            XCTAssertEqual(controller.presentation?.state, .sliver)
            let strip = try XCTUnwrap(controller.presentation?.paintedFrame)
            topology.pointer = CGPoint(x: strip.midX, y: strip.midY)
            controller.refresh()
            clock += 1
            controller.refresh()
            XCTAssertEqual(controller.presentation?.state, .expanded)
            topology.active = [topology.a, topology.c]
            controller.refresh()
            XCTAssertEqual(controller.presentation?.placement?.displayID, "A")
            topology.active.append(topology.b)
            controller.refresh()
            XCTAssertEqual(controller.presentation?.placement?.displayID, "B")
            XCTAssertEqual(controller.preference, .init(displayID: "B", edge: .left, alongFraction: 0.6))
            XCTAssertEqual(commits, 0)
            controller.stop()
        }
    }
    func testD04D06D07D09D11Mode1() throws { try exercise(1) }
    func testD04D06D07D09D11Mode2() throws { try exercise(2) }
}

@MainActor final class DockPulseDragPersistenceTests: XCTestCase {
    func testTranslatingTheCarriedPanelKeepsItsMenu() async throws {
        _ = NSApplication.shared
        let topology = DragTopology()
        topology.active = [topology.a]
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "drag-translation", allowedEnvironment: [:]), settingsStore: store,
            createsNativePanels: true, dockEnvironment: topology.read,
            isolatedResetNotificationLedger: root.appendingPathComponent("reset-notifications.json"),
            activateSettings: {})
        defer {
            app.composition.dock.close()
            try? FileManager.default.removeItem(at: root)
        }
        await app.prepare()
        app.allowDockPresentation()
        let dock = app.composition.dock
        let panel = try XCTUnwrap(dock.nativePanel)
        let view = dock.dockView
        let drag = try XCTUnwrap(view.backgroundDragDelegate)
        let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
            stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
        }.first { drag.backgroundCanDrag(local: $0) })
        let press = panel.convertPoint(toScreen: view.convert(local, to: nil))
        topology.pointer = press
        let arrival = ContinuousClock.now + .seconds(2)
        while !drag.beginBackgroundMove(local: local, global: press) {
            guard ContinuousClock.now < arrival else { return XCTFail("Could not press the widget") }
            try await Task.sleep(for: .milliseconds(10))
        }
        defer { drag.cancelBackgroundMove() }

        let direction: CGFloat = press.y > topology.a.visibleFrame.midY ? -1 : 1
        func move(_ offset: CGFloat) {
            let point = CGPoint(x: press.x, y: press.y + offset * direction)
            topology.pointer = point
            drag.updateBackgroundMove(global: point)
        }
        move(30)
        let first = panel.frame
        let menu = try XCTUnwrap(panel.contentView?.menu)
        move(55)
        XCTAssertTrue(drag.isBackgroundMoving)
        XCTAssertNotEqual(panel.frame.origin, first.origin, "the panel follows the pointer")
        XCTAssertEqual(panel.frame.size, first.size)
        XCTAssertTrue(panel.contentView?.menu === menu, "a translated panel keeps its existing live menu")
    }

    /// D907: a detached widget, carried or resting, has the shared shadow pair in a panel that takes no clicks;
    /// a docked one has none. Fails before: the floating widget had no shadow.
    func testOnlyADetachedWidgetCastsAShadowAndTheShadowTakesNoClicks() async throws {
        _ = NSApplication.shared
        let topology = DragTopology()
        topology.active = [topology.a]
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await store.update { $0.te.appearance = .night }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "detached-shadow", allowedEnvironment: [:]), settingsStore: store,
            createsNativePanels: true, dockEnvironment: topology.read,
            isolatedResetNotificationLedger: root.appendingPathComponent("reset-notifications.json"),
            activateSettings: {})
        defer {
            app.composition.dock.close()
            try? FileManager.default.removeItem(at: root)
        }
        await app.prepare()
        app.allowDockPresentation()
        let dock = app.composition.dock
        let panel = try XCTUnwrap(dock.nativePanel)
        XCTAssertNil(dock.detachedShadow?.parent, "docked: no shadow")

        /// Carries the widget to `point`, checks the carried state, releases and returns.
        func carry(to point: CGPoint, detached: Bool) async throws {
            let view = try XCTUnwrap(panel.contentView?.subviews.compactMap { $0 as? DockInstrumentView }.first)
            let drag = try XCTUnwrap(view.backgroundDragDelegate)
            let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
                stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
            }.first { drag.backgroundCanDrag(local: $0) })
            let press = panel.convertPoint(toScreen: view.convert(local, to: nil))
            topology.pointer = press
            let arrival = ContinuousClock.now + .seconds(2)
            while !drag.beginBackgroundMove(local: local, global: press) {
                guard ContinuousClock.now < arrival else { return XCTFail("Could not press the widget") }
                try await Task.sleep(for: .milliseconds(10))
            }
            topology.pointer = point
            drag.updateBackgroundMove(global: point)
            XCTAssertEqual(dock.detachedShadow?.parent === panel, detached, "carried to \(point)")
            drag.endBackgroundMove(global: point)
            XCTAssertEqual(dock.detachedShadow?.parent === panel, detached, "resting at \(point)")
        }

        try await carry(to: CGPoint(x: 1100, y: 450), detached: true)
        let shadow = try XCTUnwrap(dock.detachedShadow)
        XCTAssertTrue(shadow.ignoresMouseEvents, "nothing outside the body takes a click")
        XCTAssertTrue(shadow.isVisible)
        XCTAssertNil(dock.dockView.teDockedEdge, "off every edge the body has its cut edge all round")
        let painted = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
        XCTAssertEqual(panel.frame.width, painted.width, accuracy: 1, "the widget's own panel stays the body")
        XCTAssertEqual(panel.frame.height, painted.height, accuracy: 1)
        XCTAssertEqual(shadow.frame, panel.frame.insetBy(dx: -47, dy: -47))
        let casts = shadow.casts
        XCTAssertEqual(casts.map(\.shadowOpacity), [0.38, 0.50])
        XCTAssertEqual(casts.map(\.shadowRadius), [2.5, 13])
        XCTAssertEqual(casts.map(\.shadowOffset), [CGSize(width: 0.47, height: -1.01), CGSize(width: 3.67, height: -7.92)])
        let body = CGRect(x: 47, y: 47, width: panel.frame.width, height: panel.frame.height)
        XCTAssertEqual(casts.last?.shadowPath?.boundingBoxOfPath, body)
        let outside = try XCTUnwrap(shadow.outsideBody.path)
        XCTAssertFalse(outside.contains(CGPoint(x: body.midX, y: body.midY), using: .evenOdd), "nothing under the body")
        XCTAssertTrue(outside.contains(CGPoint(x: body.midX, y: body.minY - 4), using: .evenOdd))

        try await carry(to: CGPoint(x: 1399, y: 450), detached: false)
        XCTAssertFalse(shadow.isVisible, "docked again: no shadow")
        XCTAssertEqual(dock.dockView.teDockedEdge, .right, "docked again: the body goes on past the screen edge")
    }

    func testD19NormalEntryMigratesLegacyFloatingWithoutCoordinates() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("legacy-floating-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let topology = DragTopology()
        let cases: [(savedDisplay: String?, savedAlong: Double?, expectedDisplay: String, expectedAlong: Double)] = [
            ("B", 0.27, "B", 0.27),
            ("disconnected", 0.27, "A", 0.27),
            (nil, nil, "A", 0.5)
        ]
        for (index, sample) in cases.enumerated() {
            let root = profile.appendingPathComponent(String(index))
            let legacy = root.appendingPathComponent("ModelPlan/Native/settings-v1.json")
            try FileManager.default.createDirectory(at: legacy.deletingLastPathComponent(), withIntermediateDirectories: true)
            // An app that wrote this file saved every key, Auto-Collapse (then off) included.
            var placement: [String: Any] = ["dockEdge": "floating", "autoHide": false]
            placement["dockDisplayID"] = sample.savedDisplay
            placement["dockAlongFraction"] = sample.savedAlong
            let bytes = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "preferences": placement])
            try bytes.write(to: legacy)
            let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            let status = await store.foundationStatus()
            XCTAssertEqual(status?.selection?.settings, .communitySettings)
            XCTAssertEqual(status?.issues, [.init(source: .communitySettings, failure: .invalidEdge)])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store,
                createsNativePanels: false, dockEnvironment: topology.read, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare()
            app.allowDockPresentation()
            let dock = app.composition.dock
            let displayed = try XCTUnwrap(dock.edgePresentation?.placement)
            XCTAssertEqual(dock.edgePresentation?.state, .expanded)
            XCTAssertEqual(displayed.edge, .right)
            XCTAssertEqual(displayed.displayID, sample.expectedDisplay)
            XCTAssertEqual(displayed.alongFraction, sample.expectedAlong, accuracy: 0.001)
            let settings = await store.snapshot()
            XCTAssertEqual(settings.preferences.dockDisplayID, sample.savedDisplay, "Transient fallback must not replace the saved display")
            XCTAssertEqual(settings.preferences.dockAlongFraction, sample.expectedAlong)
            XCTAssertEqual(settings.preferences.dockEdge, .right)
            XCTAssertEqual(try Data(contentsOf: legacy), bytes)
            await app.composition.stop()
        }
    }

    func testD19NormalDragKeepsCornerClearanceAndAvoidsSystemDock() async throws {
        try await exerciseD19(nativePanels: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD19NativePanelDragKeepsCornerClearanceAndAvoidsSystemDock() async throws {
        _ = NSApplication.shared
        try await exerciseD19(nativePanels: true)
    }
    #endif

    /// Review P2-1: dragging down the right rail into the bottom-right corner
    /// keeps showing the right edge in mode 1 (strong snap), so the release must
    /// save the right edge, not the nearer bottom edge. Mode 2 shows and saves
    /// the nearest edge. Either way the saved edge equals the shown edge.
    func testD04CornerReleaseSavesTheShownEdgeInBothModes() async throws {
        try await exerciseCornerRelease(nativePanels: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD04NativeCornerReleaseSavesTheShownEdgeInBothModes() async throws {
        _ = NSApplication.shared
        try await exerciseCornerRelease(nativePanels: true)
    }
    #endif

    private func exerciseCornerRelease(nativePanels: Bool) async throws {
        let topology = DragTopology()
        let frame = CGRect(x: 0, y: 0, width: 1600, height: 900)
        let available = CGRect(x: 0, y: 72, width: 1600, height: 804)
        let display = DockDisplayArea(id: "A", frame: frame, visibleFrame: available)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("dock-corner-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
            topology.active = [display]
            topology.pointer = CGPoint(x: available.midX, y: available.midY)
            let root = profile.appendingPathComponent(String(mode))
            #if MODELPLAN_DOCK_NATIVE_JOURNEY
            if nativePanels { EngineRowsEntry.nativeJourneyProfile = root }
            defer { if nativePanels { EngineRowsEntry.nativeJourneyProfile = nil } }
            #endif
            let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store,
                createsNativePanels: nativePanels, dockEnvironment: topology.read, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare()
            app.allowDockPresentation()
            let label = "corner release, mode \(mode)"
            let host = app.composition.dock
            let editor = app.settingsHost.application.editor
            XCTAssertEqual(host.edgePresentation?.placement?.edge, .right, label)
            let view = host.dockView
            let drag = try XCTUnwrap(view.backgroundDragDelegate, label)
            // Press the draggable body point farthest from the right edge. With the hover
            // viewport (#537) and the painted grips (#529), the first point in scan order can
            // sit within a few points of the edge, which would make the right edge nearer.
            let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).flatMap { y in
                stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
            }.filter { drag.backgroundCanDrag(local: $0) }.min { $0.x < $1.x }, label)
            let start = try XCTUnwrap(host.edgePresentation?.paintedFrame, label)
            let panel: NSPanel?
            #if MODELPLAN_DOCK_NATIVE_JOURNEY
            panel = nativePanels ? try XCTUnwrap(host.nativePanel) : nil
            #else
            panel = nil
            #endif
            let down = panel.map { $0.convertPoint(toScreen: view.convert(local, to: nil)) }
                ?? CGPoint(x: start.minX + local.x, y: start.maxY - local.y)
            // Slide straight down the right rail into the bottom-right corner:
            // the rail stays on the right edge, while the pointer ends nearer
            // the bottom edge (4 pt) than the right edge.
            let corner = CGPoint(x: down.x, y: available.minY + 4)
            XCTAssertGreaterThan(start.maxX - corner.x, 8, "precondition: the bottom edge is nearer, " + label)
            let revision = try XCTUnwrap(editor.snapshot?.revision)
            topology.pointer = down
            if let panel {
                func send(_ type: NSEvent.EventType, at point: CGPoint) throws {
                    panel.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type,
                        location: panel.convertPoint(fromScreen: point), modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                        context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)))
                }
                try await Task.sleep(for: .milliseconds(320))
                try send(.leftMouseDown, at: down)
                topology.pointer = corner
                try send(.leftMouseDragged, at: corner)
            } else {
                let arrival = ContinuousClock.now + .seconds(1)
                while !drag.beginBackgroundMove(local: local, global: down) {
                    guard ContinuousClock.now < arrival else { return XCTFail("Could not press the widget: " + label) }
                    try await Task.sleep(for: .milliseconds(10))
                }
                topology.pointer = corner
                drag.updateBackgroundMove(global: corner)
            }
            let shown = try XCTUnwrap(host.edgePresentation?.placement?.edge, label)
            XCTAssertEqual(shown, mode == 1 ? .right : .bottom,
                           "mode 1 holds the right rail; mode 2 attaches to the nearest edge, " + label)
            if let panel {
                func up() throws {
                    panel.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseUp,
                        location: panel.convertPoint(fromScreen: corner), modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                        context: nil, eventNumber: 1, clickCount: 1, pressure: 0)))
                }
                try up()
            } else {
                drag.endBackgroundMove(global: corner)
            }
            try await waitForSettings(editor) { editor.snapshot?.revision == revision + 1 && !editor.isSaving }
            let saved = await store.snapshot()
            XCTAssertEqual(saved.preferences.dockEdge.rawValue, String(describing: shown),
                           "the release saves the edge that was shown, " + label)
            XCTAssertEqual(host.edgePresentation?.placement?.edge, shown, "the widget rests where it was shown, " + label)
            await app.composition.stop()
        }
    }

    private func exerciseD19(nativePanels: Bool) async throws {
        let topology = DragTopology()
        let frame = CGRect(x: 0, y: 0, width: 1600, height: 900)
        let reservations: [(String, CGRect)] = [
            ("bottom", CGRect(x: 0, y: 72, width: 1600, height: 804)),
            ("left", CGRect(x: 72, y: 0, width: 1528, height: 876)),
            ("right", CGRect(x: 0, y: 0, width: 1528, height: 876)),
        ]
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("dock-reservations-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }

        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
            for (reservation, available) in reservations {
                let display = DockDisplayArea(id: "A", frame: frame, visibleFrame: available)
                topology.active = [display]
                topology.pointer = CGPoint(x: available.midX, y: available.midY)
                let root = profile.appendingPathComponent("\(mode)-" + reservation)
                #if MODELPLAN_DOCK_NATIVE_JOURNEY
                if nativePanels { EngineRowsEntry.nativeJourneyProfile = root }
                defer { if nativePanels { EngineRowsEntry.nativeJourneyProfile = nil } }
                #endif
                let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
                let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                    applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store,
                    createsNativePanels: nativePanels, dockEnvironment: topology.read, activateSettings: {})
                addTeardownBlock { @MainActor in await app.composition.stop() }
                await app.prepare()
                app.allowDockPresentation()

                let host = app.composition.dock
                let editor = app.settingsHost.application.editor
                let panel: NSPanel?
                #if MODELPLAN_DOCK_NATIVE_JOURNEY
                panel = nativePanels ? try XCTUnwrap(host.nativePanel) : nil
                #else
                panel = nil
                #endif
                func send(_ type: NSEvent.EventType, at point: CGPoint, to panel: NSPanel) throws {
                    panel.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type,
                        location: panel.convertPoint(fromScreen: point), modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                        context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)))
                }
                let targets: [(DockEdge, CGPoint, Bool?)] = [
                    (.left, .init(x: available.minX + 2, y: available.minY + 14), false),
                    (.left, .init(x: available.minX + 2, y: available.maxY - 14), true),
                    (.right, .init(x: available.maxX - 2, y: available.minY + 14), false),
                    (.right, .init(x: available.maxX - 2, y: available.maxY - 14), true),
                    (.bottom, .init(x: available.minX + 14, y: available.minY + 2), false),
                    (.bottom, .init(x: available.maxX - 14, y: available.minY + 2), true),
                    // G3-27: release at the top, below the menu bar, in both drag modes.
                    (.top, .init(x: available.minX + 14, y: available.maxY - 2), false),
                    (.top, .init(x: available.maxX - 14, y: available.maxY - 2), true),
                    (.bottom, .init(x: available.midX, y: available.midY), nil),
                ]
                for (edge, point, upperEnd) in targets {
                    let label = "Mode \(mode), system Dock \(reservation), \(edge), \(point)"
                    let view = host.dockView
                    let drag = try XCTUnwrap(view.backgroundDragDelegate, label)
                    let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
                        stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
                    }.first { drag.backgroundCanDrag(local: $0) }, label)
                    let start = try XCTUnwrap(host.edgePresentation?.paintedFrame, label)
                    let down = panel.map { $0.convertPoint(toScreen: view.convert(local, to: nil)) }
                        ?? CGPoint(x: start.minX + local.x, y: start.maxY - local.y)
                    topology.pointer = down
                    let revision = try XCTUnwrap(editor.snapshot?.revision)
                    let carried: CGRect
                    if let panel {
                        XCTAssertTrue(panel.isVisible, label)
                        // A new press must arrive after the normal reveal guard.
                        try await Task.sleep(for: .milliseconds(320))
                        try send(.leftMouseDown, at: down, to: panel)
                        topology.pointer = point
                        try send(.leftMouseDragged, at: point, to: panel)
                        carried = try XCTUnwrap(host.edgePresentation?.paintedFrame, label)
                        XCTAssertTrue(panel.isVisible, label)
                        XCTAssertEqual(editor.snapshot?.revision, revision, label)
                        try send(.leftMouseUp, at: point, to: panel)
                    } else {
                        let arrival = ContinuousClock.now + .seconds(1)
                        while !drag.beginBackgroundMove(local: local, global: down) {
                            guard ContinuousClock.now < arrival else { return XCTFail("Could not press the widget: " + label) }
                            try await Task.sleep(for: .milliseconds(10))
                        }
                        topology.pointer = point
                        drag.updateBackgroundMove(global: point)
                        carried = try XCTUnwrap(host.edgePresentation?.paintedFrame, label)
                        XCTAssertEqual(editor.snapshot?.revision, revision, label)
                        drag.endBackgroundMove(global: point)
                    }
                    try await waitForSettings(editor) {
                        editor.snapshot?.revision == revision + 1 && !editor.isSaving
                    }
                    let observed = try XCTUnwrap(host.edgePresentation?.placement, label)
                    let saved = await store.snapshot()
                    XCTAssertEqual(observed.edge, edge, label)
                    XCTAssertEqual(observed.displayID, display.id, label)
                    XCTAssertEqual(saved.preferences.dockDisplayID, display.id, label)
                    XCTAssertEqual(saved.preferences.dockAlongFraction, observed.alongFraction, accuracy: 0.0001, label)
                    let painted = try XCTUnwrap(host.edgePresentation?.paintedFrame, label)
                    XCTAssertEqual(painted, observed.frame, label)
                    XCTAssertTrue(available.contains(painted), label)
                    if let panel {
                        XCTAssertTrue(panel.isVisible, label)
                        XCTAssertTrue(available.contains(panel.frame), label)
                        XCTAssertEqual(panel.frame.minX, painted.minX, accuracy: 1, label)
                        XCTAssertEqual(panel.frame.maxX, painted.maxX, accuracy: 1, label)
                        XCTAssertEqual(panel.frame.minY, painted.minY, accuracy: 1, label)
                        XCTAssertEqual(panel.frame.maxY, painted.maxY, accuracy: 1, label)
                    }
                    // #2617: the middle target is away from every edge. Mode 1 carries the widget detached, so it
                    // rests where it was carried; mode 2 is always attached and takes the nearest edge.
                    let floats = mode == 1 && upperEnd == nil
                    XCTAssertEqual(observed.floating != nil, floats, label)
                    XCTAssertEqual(saved.preferences.dockFloating == true, floats, label)
                    switch edge {
                    case .left: XCTAssertEqual(painted.minX, available.minX, accuracy: 0.001, label)
                    case .right: XCTAssertEqual(painted.maxX, available.maxX, accuracy: 0.001, label)
                    case .bottom:
                        if floats {
                            XCTAssertGreaterThan(painted.minY, available.minY + 96, label)
                            XCTAssertEqual(painted.minX, carried.minX, accuracy: 0.5, label)
                            XCTAssertEqual(painted.minY, carried.minY, accuracy: 0.5, label)
                            XCTAssertEqual(try XCTUnwrap(saved.preferences.dockFloatingSpot, label).x,
                                           Double(carried.minX - available.minX), accuracy: 0.5, label)
                        } else {
                            XCTAssertEqual(painted.minY, available.minY, accuracy: 0.001, label)
                        }
                    case .top:
                        XCTAssertEqual(painted.maxY, available.maxY, accuracy: 0.001, label)
                        XCTAssertEqual(observed.sliverFrame.maxY, available.maxY, accuracy: 0.001, label)
                        XCTAssertEqual(saved.preferences.dockEdge, .top, label)
                    }
                    if let upperEnd {
                        let occupied = painted.union(observed.sliverFrame)
                        let clearance = edge.isHorizontal
                            ? (upperEnd ? available.maxX - occupied.maxX : occupied.minX - available.minX)
                            : (upperEnd ? available.maxY - occupied.maxY : occupied.minY - available.minY)
                        XCTAssertEqual(clearance, 24, accuracy: 0.001, label)
                    }
                }
                await app.composition.stop()
            }
        }
    }

    #if MODELPLAN_DOCK_REAL_CONTEXT_JOURNEY
    func testD09RealServerPublicationAndTopologyCannotMoveTheHeldWidget() async throws {
        let helper = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DOCK_TEST_CLI"]))
        XCTAssertTrue(FileManager.default.isExecutableFile(atPath: helper.path))
        let modeKey = "ModelPlanDockDragMode"
        let originalMode = UserDefaults.standard.integer(forKey: modeKey)
        defer { UserDefaults.standard.register(defaults: [modeKey: originalMode]) }

        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: [modeKey: mode])
            XCTAssertEqual(UserDefaults.standard.integer(forKey: modeKey), mode)
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-d09-" + UUID().uuidString)
            let config = root.appendingPathComponent(".config/modelplan")
            try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin", "LANG": "C"]
            let seed = Process()
            seed.executableURL = helper
            seed.arguments = ["consent", "init", "--json"]
            seed.environment = environment
            seed.standardInput = FileHandle.nullDevice
            seed.standardOutput = FileHandle.nullDevice
            seed.standardError = FileHandle.nullDevice
            try seed.run()
            let seedDeadline = ContinuousClock.now + .seconds(5)
            while seed.isRunning && ContinuousClock.now < seedDeadline {
                try await Task.sleep(for: .milliseconds(20))
            }
            if seed.isRunning {
                seed.terminate()
                return XCTFail("Temporary consent initialization timed out")
            }
            XCTAssertEqual(seed.terminationStatus, 0)

            let plan = "synthetic-d09", iso = ISO8601DateFormatter()
            func writeReading(_ percent: Int) throws {
                let now = Date()
                let fixture: [String: Any] = ["schemaVersion": 1, "plans": [["planId": plan]], "windows": [[
                    "planId": plan, "kind": "five_hour", "remainingPercent": percent, "resetMode": "rolling",
                    "observedAt": iso.string(from: now.addingTimeInterval(-10)),
                    "resetAt": iso.string(from: now.addingTimeInterval(7_200)),
                ]]]
                let bytes = try JSONSerialization.data(withJSONObject: fixture)
                try bytes.write(to: config.appendingPathComponent("local.json"), options: .atomic)
            }
            try writeReading(40)

            let topology = DragTopology()
            let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            _ = try await store.update {
                $0.dockDisplayID = "A"
                $0.dockEdge = .right
                $0.autoHide = false
                $0.followActiveDisplay = true
            }
            let storedURL = root.appendingPathComponent("ModelPlan/settings.json")
            let app = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-d09",
                allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: store,
                createsNativePanels: false, bundleURL: root.appendingPathComponent("Synthetic.app"),
                dockEnvironment: topology.read, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare()
            app.allowDockPresentation()
            let delivery = try await app.composition.client.start()
            _ = try await app.composition.client.subscribeRows(timeout: .seconds(4))
            let host = app.composition.dock, view = host.dockView
            func serverReading() -> Double? {
                app.composition.store.snapshot.rows?.projection.rows.first { $0.id == "declared:" + plan }?
                    .accounts.first?.windows.first?.remainingPercent
            }
            XCTAssertEqual(serverReading(), 40)
            let before = await store.snapshot()
            let bytes = try Data(contentsOf: storedURL)
            let initial = try XCTUnwrap(host.edgePresentation?.placement)
            let drag = try XCTUnwrap(view.backgroundDragDelegate)
            let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
                stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
            }.first { drag.backgroundCanDrag(local: $0) })
            let down = CGPoint(x: initial.frame.minX + local.x, y: initial.frame.maxY - local.y)
            topology.pointer = down
            let arrival = ContinuousClock.now + .seconds(1)
            var captured = drag.beginBackgroundMove(local: local, global: down)
            while !captured && ContinuousClock.now < arrival {
                try await Task.sleep(for: .milliseconds(20))
                captured = drag.beginBackgroundMove(local: local, global: down)
            }
            guard captured else { return XCTFail("Mode \(mode) did not capture the actual host's background") }

            let destination = topology.b.usableFrame
            let held = CGPoint(x: destination.maxX - 15, y: destination.midY - 60)
            topology.pointer = held
            drag.updateBackgroundMove(global: held)
            let carried = try XCTUnwrap(host.edgePresentation?.paintedFrame)
            XCTAssertEqual(host.edgePresentation?.placement?.displayID, topology.b.id)
            XCTAssertTrue(drag.isBackgroundMoving)

            // The topology/follow sample sees C, with no new captured drag event.
            // Meanwhile a real app-server publication replaces the declared reading.
            topology.active = [topology.b, topology.c]
            topology.pointer = CGPoint(x: topology.c.frame.midX, y: topology.c.frame.midY)
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            host.refreshPresence()
            try writeReading(70)
            let published = ContinuousClock.now + .seconds(6)
            while serverReading() != 70 && ContinuousClock.now < published {
                XCTAssertEqual(host.edgePresentation?.paintedFrame, carried, "Mode \(mode) jumped while held")
                XCTAssertTrue(drag.isBackgroundMoving, "Mode \(mode) lost the held transaction")
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertEqual(serverReading(), 70)
            XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
            XCTAssertEqual(host.edgePresentation?.paintedFrame, carried)
            XCTAssertTrue(drag.isBackgroundMoving)
            let whileHeld = await store.snapshot()
            XCTAssertEqual(whileHeld.revision, before.revision)
            XCTAssertEqual(try Data(contentsOf: storedURL), bytes)

            let next = CGPoint(x: held.x, y: held.y + 80)
            topology.pointer = next
            drag.updateBackgroundMove(global: next)
            let resumed = try XCTUnwrap(host.edgePresentation?.paintedFrame)
            XCTAssertTrue(destination.insetBy(dx: -1, dy: -1).contains(resumed))
            XCTAssertEqual(resumed.midY - carried.midY, 80, accuracy: 1, "Mode \(mode) must follow the next captured event")
            drag.endBackgroundMove(global: next)
            let editor = app.settingsHost.application.editor
            try await waitForSettings(editor) { editor.snapshot?.preferences.dockDisplayID == topology.b.id && !editor.isSaving }
            let after = await store.snapshot()
            XCTAssertEqual(after.revision, before.revision + 1)
            XCTAssertEqual(after.preferences.dockEdge, .right)
            await app.composition.stop()
        }
    }
    #endif

    func testD06NormalDropsWriteOnceAndRelaunchAtEachDestination() async throws {
        let topology = DragTopology()
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("dock-drag-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        func launch() async throws -> EngineDockMenuApplication {
            let store = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "drag-persistence", allowedEnvironment: [:]), settingsStore: store,
                createsNativePanels: false, dockEnvironment: topology.read, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare()
            app.allowDockPresentation()
            return app
        }

        let a = topology.a.usableFrame, b = topology.b.usableFrame, c = topology.c.usableFrame
        let targets: [(DockDisplayArea, DockEdge, CGPoint)] = [
            (topology.b, .left, CGPoint(x: b.minX + 2, y: b.midY)),
            // G3-27: the top edge below the menu bar is saved and restored like the others.
            (topology.a, .top, CGPoint(x: a.midX - 200, y: a.maxY - 2)),
            (topology.c, .bottom, CGPoint(x: c.midX, y: c.minY + 2)),
            (topology.b, .top, CGPoint(x: b.midX + 100, y: b.maxY - 2)),
            (topology.a, .bottom, CGPoint(x: a.midX, y: a.minY + 2)),
        ]
        var app = try await launch()
        for (destination, edge, point) in targets {
            let host = app.composition.dock, view = host.dockView
            let editor = app.settingsHost.application.editor
            let before = try XCTUnwrap(editor.snapshot)
            let presented = try XCTUnwrap(host.edgePresentation?.paintedFrame)
            let drag = try XCTUnwrap(view.backgroundDragDelegate)
            let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
                stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
            }.first { drag.backgroundCanDrag(local: $0) })
            let down = CGPoint(x: presented.minX + local.x, y: presented.maxY - local.y)
            topology.pointer = down
            let arrival = ContinuousClock.now + .seconds(1)
            var captured = drag.beginBackgroundMove(local: local, global: down)
            while !captured && ContinuousClock.now < arrival {
                try await Task.sleep(for: .milliseconds(20))
                captured = drag.beginBackgroundMove(local: local, global: down)
            }
            XCTAssertTrue(captured)
            guard captured else { return }
            topology.pointer = point
            drag.updateBackgroundMove(global: point)
            XCTAssertEqual(editor.snapshot?.revision, before.revision)
            drag.endBackgroundMove(global: point)
            drag.endBackgroundMove(global: point)
            try await waitForSettings(editor) {
                editor.snapshot?.preferences.dockDisplayID == destination.id && !editor.isSaving
            }
            let saved = await app.foundationStore.snapshot()
            XCTAssertEqual(saved.revision, before.revision + 1)
            let landed = try XCTUnwrap(host.edgePresentation?.placement)
            XCTAssertEqual(landed.edge, edge)
            XCTAssertEqual(landed.displayID, destination.id)
            XCTAssertEqual(saved.preferences.dockAlongFraction, landed.alongFraction, accuracy: 0.0001)
            if edge == .bottom { XCTAssertEqual(landed.frame.minY, destination.usableFrame.minY, accuracy: 0.001) }
            if edge == .top {
                XCTAssertEqual(landed.frame.maxY, destination.usableFrame.maxY, accuracy: 0.001)
                XCTAssertTrue(destination.visibleFrame.contains(landed.frame), "the top edge rests below the menu bar")
                XCTAssertEqual(saved.preferences.dockEdge, .top)
            }
            await app.composition.stop()
            app = try await launch()
            let restored = try XCTUnwrap(app.composition.dock.edgePresentation?.placement)
            XCTAssertEqual(restored.displayID, destination.id)
            XCTAssertEqual(restored.edge, edge)
            XCTAssertEqual(restored.alongFraction, saved.preferences.dockAlongFraction, accuracy: 0.0001)
            XCTAssertEqual(restored.frame, landed.frame)

            if destination.id == topology.c.id {
                let restoredHost = app.composition.dock
                let beforeHotPlug = await app.foundationStore.snapshot()
                topology.active = [topology.a, topology.b]
                NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
                restoredHost.refreshPresence()
                XCTAssertEqual(restoredHost.edgePresentation?.placement?.displayID, topology.a.id, "D-10 fallback")
                let unplugged = await app.foundationStore.snapshot()
                XCTAssertEqual(unplugged.revision, beforeHotPlug.revision)
                XCTAssertEqual(unplugged.preferences.dockDisplayID, topology.c.id)

                topology.active = [topology.a, topology.b, topology.c]
                NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
                restoredHost.refreshPresence()
                XCTAssertEqual(restoredHost.edgePresentation?.placement?.displayID, topology.c.id, "D-10 return")
                XCTAssertEqual(restoredHost.edgePresentation?.placement?.frame, restored.frame)
                let reconnected = await app.foundationStore.snapshot()
                XCTAssertEqual(reconnected.revision, beforeHotPlug.revision)
                XCTAssertEqual(reconnected.preferences.dockDisplayID, beforeHotPlug.preferences.dockDisplayID)
                XCTAssertEqual(reconnected.preferences.dockEdge, beforeHotPlug.preferences.dockEdge)
                XCTAssertEqual(reconnected.preferences.dockAlongFraction, beforeHotPlug.preferences.dockAlongFraction)
            }
        }
    }
}

#if MODELPLAN_DOCK_NATIVE_JOURNEY
@MainActor final class DockPulseDragNativeTests: XCTestCase {
    func testD11EscapeDiscardsNativeNozzleReorderBeforeRelease() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-escape-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.autoHide = false; $0.dockEdge = .bottom }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 55)
        EngineRowsEntry.nativeJourneyProfile = root
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: true,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in
            await app.stopNativeDockJourney()
            EngineRowsEntry.nativeJourneyProfile = nil
        }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        let panel = try XCTUnwrap(dock.nativePanel as? PulseDockPanel)
        let view = try XCTUnwrap(panel.contentView?.subviews.compactMap { $0 as? DockInstrumentView }.first)
        let controller = try XCTUnwrap(dock.interactionControllerForChecks)
        let first = try XCTUnwrap(view.interactionAnchor("aaaaaaaaaaaaaaaa"))
        let second = try XCTUnwrap(view.interactionAnchor("bbbbbbbbbbbbbbbb"))
        let before = await settings.snapshot()
        let frame = panel.frame
        let down = panel.convertPoint(toScreen: view.convert(CGPoint(x: first.midX, y: first.midY), to: nil))
        let destination = panel.convertPoint(toScreen: view.convert(CGPoint(x: second.midX, y: second.midY), to: nil))
        var pointer = down
        panel.pointerLocation = { pointer }
        func mouse(_ type: NSEvent.EventType, at point: CGPoint) throws {
            pointer = point
            let event = try XCTUnwrap(NSEvent.mouseEvent(with: type, location: panel.convertPoint(fromScreen: point),
                modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1))
            panel.sendEvent(event)
        }
        // Establish capture after the ordinary arrival guard, without bypassing pointer routing.
        let deadline = ContinuousClock.now + .seconds(2)
        while !controller.hasCapture && ContinuousClock.now < deadline {
            try mouse(.leftMouseDown, at: down)
            if !controller.hasCapture {
                try mouse(.leftMouseUp, at: down)
                try await Task.sleep(for: .milliseconds(25))
            }
        }
        XCTAssertTrue(controller.hasCapture)
        try mouse(.leftMouseDragged, at: destination)
        XCTAssertNotNil(controller.presentation?.reorder)
        XCTAssertEqual(panel.frame, frame)

        let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil,
            characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
        panel.sendEvent(escape)
        XCTAssertFalse(controller.hasCapture)
        XCTAssertNil(controller.presentation?.reorder)
        try mouse(.leftMouseUp, at: destination)
        XCTAssertEqual(panel.frame, frame)
        XCTAssertFalse(app.settingsHost.application.editor.isSaving)
        let after = await settings.snapshot()
        XCTAssertEqual(after.revision, before.revision)
    }

    private func exercise(_ mode: Int) async throws {
        _ = NSApplication.shared
        UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        let topology = DragTopology()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        EngineRowsEntry.nativeJourneyProfile = root
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await store.update { $0.dockDisplayID = "A"; $0.dockEdge = .right; $0.followActiveDisplay = true }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "drag-journey", allowedEnvironment: [:]), settingsStore: store,
            createsNativePanels: true, dockEnvironment: topology.read, activateSettings: {})
        defer {
            app.composition.dock.close()
            EngineRowsEntry.nativeJourneyProfile = nil
            try? FileManager.default.removeItem(at: root)
        }
        await app.prepare()
        app.allowDockPresentation()
        let host = app.composition.dock
        let panel = try XCTUnwrap(host.nativePanel)
        XCTAssertTrue(panel.isVisible)
        // Wait for the existing arrival guard before delivering the first press.
        try await Task.sleep(for: .milliseconds(320))
        let start = panel.frame
        func event(_ type: NSEvent.EventType, point: CGPoint) throws {
            topology.pointer = point
            let location = panel.convertPoint(fromScreen: point)
            panel.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: location, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)))
        }
        func assertRaster(_ view: DockInstrumentView, scale: Int, line: UInt = #line) throws {
            let pixels = try XCTUnwrap(view.renderedPixelSize, line: line)
            XCTAssertEqual(pixels.width, ceil(view.bounds.width * CGFloat(scale)), line: line)
            XCTAssertEqual(pixels.height, ceil(view.bounds.height * CGFloat(scale)), line: line)
        }
        let view = host.dockView
        try assertRaster(view, scale: topology.a.backingScale)
        let local = try XCTUnwrap(stride(from: 4.0, to: view.bounds.height, by: 4).lazy.flatMap { y in
            stride(from: 4.0, to: view.bounds.width, by: 4).map { CGPoint(x: $0, y: y) }
        }.first { view.backgroundDragDelegate?.backgroundCanDrag(local: $0) == true })
        let down = panel.convertPoint(toScreen: view.convert(local, to: nil))
        try event(.leftMouseDown, point: down)
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(panel.frame, start, "D-11: a held press does not move the panel before motion")
        try event(.leftMouseUp, point: down)
        XCTAssertEqual(panel.frame, start, "D-11 face click")
        try event(.leftMouseDown, point: down)
        let before = await store.snapshot()
        for (display, point) in [(topology.b, CGPoint(x: topology.b.frame.midX, y: 300)),
                                 (topology.c, CGPoint(x: topology.c.frame.midX, y: topology.c.visibleFrame.minY + 2))] {
            try event(.leftMouseDragged, point: point)
            XCTAssertTrue(panel.isVisible, "D-04")
            XCTAssertTrue(display.usableFrame.insetBy(dx: -1, dy: -1).contains(panel.frame), "D-04")
            let painted = try XCTUnwrap(panel.contentView?.subviews.compactMap { $0 as? DockInstrumentView }.first)
            XCTAssertEqual(painted.layer?.contentsScale, CGFloat(display.backingScale), "D-05")
            try assertRaster(painted, scale: display.backingScale)
            let carried = panel.frame
            host.refreshDockContent()
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            host.refreshPresence()
            XCTAssertEqual(panel.frame, carried, "D-09: data, topology and active-display sampling leave the carry intact")
        }
        let during = await store.snapshot()
        XCTAssertEqual(during.revision, before.revision)
        let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil,
            characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
        panel.sendEvent(escape)
        XCTAssertEqual(panel.frame, start, "D-11 Escape")
        try event(.leftMouseDown, point: down)
        let release = CGPoint(x: topology.b.visibleFrame.minX + 2, y: topology.b.visibleFrame.midY)
        try event(.leftMouseDragged, point: release)
        try event(.leftMouseUp, point: release)
        let editor = app.settingsHost.application.editor
        try await waitForSettings(editor) { editor.snapshot?.preferences.dockDisplayID == "B" && !editor.isSaving }
        let saved = await store.snapshot()
        XCTAssertEqual(saved.preferences.dockEdge, .left, "D-06 inner edge")
        XCTAssertEqual(saved.revision, before.revision + 1)
        let landed = try XCTUnwrap(panel.contentView?.subviews.compactMap { $0 as? DockInstrumentView }.first)
        try assertRaster(landed, scale: topology.b.backingScale)
        topology.active = [topology.a, topology.c]
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        XCTAssertTrue(panel.isVisible, "D-10 fallback")
        topology.active.append(topology.b)
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        XCTAssertEqual(panel.frame.minX, topology.b.visibleFrame.minX, accuracy: 1, "D-10 return")
        let after = await store.snapshot()
        XCTAssertEqual(after.revision, saved.revision)

        topology.pointer = CGPoint(x: topology.b.frame.midX, y: topology.b.frame.midY)
        _ = try await editor.commit(SettingsB21Edit.autoHide(true))
        func waitForSurface(_ state: DockSurfaceState) async throws {
            let deadline = ContinuousClock.now + .seconds(2)
            while host.edgePresentation?.state != state && ContinuousClock.now < deadline {
                host.refreshPresence()
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(host.edgePresentation?.state, state)
            XCTAssertTrue(panel.isVisible)
        }
        try await waitForSurface(.sliver)
        topology.pointer = CGPoint(x: panel.frame.midX, y: panel.frame.midY)
        XCTAssertTrue(topology.b.frame.contains(topology.pointer))
        try await waitForSurface(.expanded) // D-08, wake from the B/left inner strip.
    }
    func testD04ToD11NativeMode1() async throws { try await exercise(1) }
    func testD04ToD11NativeMode2() async throws { try await exercise(2) }
}
#endif
