// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics
#if canImport(ModelPlanDock)
import ModelPlanDock
#endif

// Table and replay checks for the widget placement, auto-hide and hover card logic (beta.6 P2-35 to P2-37).
// Section tags: S14 = D26-spec-final-zh.md section 14; S73 = section 7.3; M5 = interaction-merged-spec-zh.md section five;
// P = the prototype's TOK26 table (card, widget, wgHide), as in params.json; D835 = auto-hide off by default.
func runWidgetLogicChecks() throws {
    let A = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 875))
    let B = DockDisplayArea(id: "B", frame: CGRect(x: 1440, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 1440, y: 0, width: 1920, height: 1080))
    let size = CGSize(width: 56, height: 240)
    func floating(on disp: DockDisplayArea? = nil, x: Double = 500, ratio: Double = 0.5) -> (drag: DockWidgetDrag, start: DockWidgetPlace) {
        let d = disp ?? A
        let place = DockWidgetPlace(display: d.id, edge: .floating, ratio: ratio, x: x)
        let f = DockWidgetGeometry.frame(of: place, size: size, on: d)
        return (DockWidgetDrag(start: place, home: d.id, widgetFrame: f, press: f.origin), place)
    }
    func snap(_ u: DockWidgetDragUpdate) -> DockWidgetSide? {
        if case .carrying(_, _, let s) = u { return s }
        return nil
    }
    func carrying(_ u: DockWidgetDragUpdate) -> Bool { if case .carrying = u { return true }; return false }
    func ended(_ u: DockWidgetDragUpdate) -> (DockWidgetPlace, DockWidgetDragEnd)? { if case .ended(let p, let w) = u { return (p, w) }; return nil }

    try test("D831 S14 numbers: spec table") {
        try expect(DockWidgetSpec.dragStartPt == 3 && DockWidgetSpec.snapInPt == 12 && DockWidgetSpec.snapOutPt == 18, "S14 3 / 12 / 18 pt")
        try expect(DockWidgetSpec.stripThicknessPt == 6 && DockWidgetSpec.wakeDepthPt == 20, "S14 6 pt strip, 20 pt wake zone")
        try expect(DockWidgetSpec.wakeDwell == 0.150 && DockWidgetSpec.leaveGrace == 0.500 && DockWidgetSpec.arrivalGuard == 0.300, "S14 150 / 500 / 300 ms")
        try expect(DockWidgetSpec.revealDuration == 0.160 && DockWidgetSpec.collapseDuration == 0.120 && DockWidgetSpec.slidePt == 14, "S14 160 / 120 ms, 14 pt")
        try expect(DockWidgetSpec.hoverOpen == 0.300 && DockWidgetSpec.hoverSwitch == 0.120 && DockWidgetSpec.hoverLeave == 0.250, "S14 P card 300 / 120 / 250 ms")
        try expect(DockWidgetSpec.triangleMax == 0.220 && DockWidgetSpec.triangleTolerancePt == 4 && DockWidgetSpec.cardGapPt == 2, "S73 220 ms, 4 pt, 2 pt gap")
        let v = DockVisibilityPolicy.widget
        try expect(v.revealDwell == DockWidgetSpec.wakeDwell && v.leaveGrace == DockWidgetSpec.leaveGrace && v.arrivalGuard == DockWidgetSpec.arrivalGuard
                   && v.insideSlack == DockWidgetSpec.slackPt && v.wakeDepth == DockWidgetSpec.wakeDepthPt, "the shared visibility policy carries the widget numbers")
        let strip = try DockSliverParameters.widgetStrip.resolve(fullSpan: 240, scale: 1)
        let stripScales = DockSliverParameters.widgetStrip.sizeScales
        for scale in [stripScales.small, stripScales.medium, stripScales.large] {
            let sized = try DockSliverParameters.widgetStrip.resolve(fullSpan: 240, scale: scale)
            try expect(sized.thickness == 6, "the collapsed strip is 6 pt at every widget size, got \(sized.thickness)")
        }
        try expect(strip.length == 240 && strip.thickness == 6, "S14 strip: 6 pt thick, as tall as the widget")
        try expect(DockWidgetAutoHideSettings().enabled == false, "D835 auto-hide off by default")
    }
    try test("D831 S14 snap in 12 pt: boundary table, both edges, past the edge") {
        for (gap, want) in [(CGFloat(12), true), (12.5, false), (13, false), (0, true), (-5, true)] {
            let wantL: DockWidgetSide? = want ? .left : nil, wantR: DockWidgetSide? = want ? .right : nil
            var d = floating().drag
            try expect(snap(d.move(to: CGPoint(x: gap, y: 300), displays: [A])) == wantL, "left gap \(gap)")
            var r = floating().drag
            try expect(snap(r.move(to: CGPoint(x: 1440 - 56 - gap, y: 300), displays: [A])) == wantR, "right gap \(gap)")
        }
    }
    try test("D831 S14 M5 hysteresis: armed at 12, kept to 18, released beyond 18, not re-armed at 15") {
        var d = floating().drag
        try expect(snap(d.move(to: CGPoint(x: 10, y: 300), displays: [A])) == .left, "armed")
        try expect(snap(d.move(to: CGPoint(x: 18, y: 300), displays: [A])) == .left, "18 still held")
        try expect(snap(d.move(to: CGPoint(x: 18.01, y: 300), displays: [A])) == nil, "beyond 18 released")
        try expect(snap(d.move(to: CGPoint(x: 15, y: 300), displays: [A])) == nil, "15 does not re-arm")
        try expect(snap(d.move(to: CGPoint(x: 12, y: 300), displays: [A])) == .left, "12 re-arms")
        try expect(snap(d.move(to: CGPoint(x: 13, y: 300), displays: [A])) == .left, "13 held")
    }
    try test("D831 S14 M5 docked drag keeps its starting snap regardless of the first sample") {
        for edge in [DockWidgetSide.left, .right] {
            let start = DockWidgetPlace(display: A.id, edge: edge, ratio: 0.5)
            let frame = DockWidgetGeometry.frame(of: start, size: size, on: A)
            let direction: CGFloat = edge == .left ? 1 : -1
            let near = CGPoint(x: frame.minX + direction * 3, y: frame.minY)
            let inside = CGPoint(x: frame.minX + direction * 15, y: frame.minY)
            let outside = CGPoint(x: frame.minX + direction * 19, y: frame.minY)
            var direct = DockWidgetDrag(start: start, home: A.id, widgetFrame: frame, press: frame.origin)
            var sampled = direct
            try expect(snap(sampled.move(to: near, displays: [A])) == edge, "\(edge): a 3 pt sample holds the snap")
            let sampledMove = sampled.move(to: inside, displays: [A])
            let directMove = direct.move(to: inside, displays: [A])
            try expect(directMove == sampledMove && snap(directMove) == edge, "\(edge): 15 pt holds the snap with either sample sequence")
            try expect(direct.release(at: inside, displays: [A]) == .ended(start, .released), "\(edge): release saves the docked placement")
            try expect(snap(sampled.move(to: outside, displays: [A])) == nil, "\(edge): 19 pt releases the snap")
        }

        let start = DockWidgetPlace(display: A.id, edge: .left, ratio: 0.5)
        let frame = DockWidgetGeometry.frame(of: start, size: size, on: A)
        var cross = DockWidgetDrag(start: start, home: A.id, widgetFrame: frame, press: frame.origin)
        let moved = cross.move(to: CGPoint(x: B.usableFrame.minX + 15, y: frame.minY), displays: [A, B])
        try expect(carrying(moved) && snap(moved) == nil, "15 pt on the new display does not inherit the old snap")

        let saved = DockWidgetPlace(display: B.id, edge: .left, ratio: 0.5)
        var fallback = DockWidgetDrag(start: saved, home: A.id, widgetFrame: frame, press: frame.origin)
        let onFallback = fallback.move(to: CGPoint(x: frame.minX + 15, y: frame.minY), displays: [A])
        try expect(snap(onFallback) == .left, "the starting snap belongs to the display where the drag began")
    }
    try test("D831 S14 drag start 3 pt, and a drag that began stays a drag") {
        var d = floating().drag
        try expect(d.move(to: CGPoint(x: 502.9, y: 317.5), displays: [A]) == .pending, "2.9 pt is a press")
        try expect(carrying(d.move(to: CGPoint(x: 503, y: 317.5), displays: [A])), "3 pt starts the drag")
        try expect(carrying(d.move(to: CGPoint(x: 501, y: 317.5), displays: [A])), "back inside 3 pt keeps dragging")
        var click = floating().drag
        let r = click.release(at: CGPoint(x: 501, y: 317.5), displays: [A])
        try expect(ended(r)?.1 == .clickWithoutDrag && ended(r)?.0 == floating().start, "a click moves nothing")
    }
    try test("D831 S14 a release 3 pt or more from the press is a drag, even with no movement sample before it") {
        var fast = floating().drag
        let r = fast.release(at: CGPoint(x: 700, y: 317.5), displays: [A])
        try expect(ended(r)?.1 == .released && ended(r)?.0 == DockWidgetPlace(display: "A", edge: .floating, ratio: 0.5, x: 700), "the release position commits")
        var short = floating().drag
        try expect(ended(short.release(at: CGPoint(x: 503, y: 317.5), displays: [A]))?.1 == .released, "3 pt is a drag at release too")
    }
    try test("D831 S14 release commits: floating x and ratio, snapped edge and ratio 0 / 1") {
        var f = floating().drag
        _ = f.move(to: CGPoint(x: 700, y: 317.5), displays: [A])
        try expect(ended(f.release(at: CGPoint(x: 700, y: 317.5), displays: [A]))?.0 == DockWidgetPlace(display: "A", edge: .floating, ratio: 0.5, x: 700), "floating")
        var bottom = floating().drag
        _ = bottom.move(to: CGPoint(x: 5, y: 0), displays: [A])
        try expect(ended(bottom.release(at: CGPoint(x: 5, y: 0), displays: [A]))?.0 == DockWidgetPlace(display: "A", edge: .left, ratio: 0), "left, bottom")
        var top = floating().drag
        _ = top.move(to: CGPoint(x: 1380, y: 1000), displays: [A])
        try expect(ended(top.release(at: CGPoint(x: 1380, y: 1000), displays: [A]))?.0 == DockWidgetPlace(display: "A", edge: .right, ratio: 1), "right, top, clamped under the menu bar")
        try expect(ended(top.release(at: CGPoint(x: 5, y: 0), displays: [A])) == nil && top.move(to: .zero, displays: [A]) == .ignored, "finished: every input ignored")
    }
    try test("D831 S14 M5 Escape returns to the start; cancel and sleep do the same; replay after the end is ignored") {
        var d = floating().drag
        _ = d.move(to: CGPoint(x: 5, y: 300), displays: [A])
        let e = d.escape()
        try expect(ended(e)?.0 == floating().start && ended(e)?.1 == .escaped, "Escape = start place")
        try expect(d.move(to: CGPoint(x: 9, y: 9), displays: [A]) == .ignored && d.release(at: .zero, displays: [A]) == .ignored && d.escape() == .ignored, "no input after the end")
        var c = floating().drag
        _ = c.move(to: CGPoint(x: 600, y: 300), displays: [A])
        try expect(ended(c.cancel())?.1 == .cancelled, "pointercancel or sleep")
        var nan = floating().drag
        try expect(nan.move(to: CGPoint(x: Double.nan, y: 1), displays: [A]) == .ignored && !nan.finished, "a non-finite sample is ignored")
    }
    try test("D831 S14 replay: display unplugged during a drag keeps the start place; crossing displays resets the arming") {
        var d = floating(on: B, x: 100).drag
        _ = d.move(to: CGPoint(x: 1700, y: 300), displays: [A, B])
        let u = d.displaysChanged([A])
        try expect(ended(u)?.0 == floating(on: B, x: 100).start && ended(u)?.1 == .displayLost, "unplug = start place, restored by the host")
        try expect(d.move(to: CGPoint(x: 5, y: 5), displays: [A]) == .ignored, "ended")
        var home = floating().drag
        _ = home.move(to: CGPoint(x: 1500, y: 300), displays: [A, B])
        try expect(ended(home.move(to: CGPoint(x: 1500, y: 300), displays: [A]))?.1 == .displayLost, "the display under the pointer is gone: ends")
        var cross = floating().drag
        try expect(snap(cross.move(to: CGPoint(x: 5, y: 300), displays: [A, B])) == .left, "armed on A")
        try expect(snap(cross.move(to: CGPoint(x: 1500, y: 300), displays: [A, B])) == nil, "B: fresh arming")
        try expect(snap(cross.move(to: CGPoint(x: 1445, y: 300), displays: [A, B])) == .left, "B left edge, 5 pt")
    }
    try test("D831 S14 restore: unplug falls back to the primary, replug returns, nothing rewritten, other resolution") {
        let saved = DockWidgetPlace(display: "B", edge: .right, ratio: 0.3)
        let off = DockWidgetRestore.restore(saved: saved, displays: [A], primaryID: "A")
        try expect(off?.fellBack == true && off?.place == DockWidgetPlace(display: "A", edge: .right, ratio: 0.3) && off?.display.id == "A", "primary, same edge, same ratio")
        let on = DockWidgetRestore.restore(saved: saved, displays: [B, A], primaryID: "A")
        try expect(on?.fellBack == false && on?.place == saved && on?.display.id == "B", "the display is back: original place")
        try expect(DockWidgetRestore.restore(saved: nil, displays: [A], primaryID: "A")?.place == DockWidgetPlace(display: "A", edge: .right, ratio: 0.5), "never saved")
        try expect(DockWidgetRestore.restore(saved: saved, displays: [], primaryID: nil) == nil, "no display")
        let fl = DockWidgetPlace(display: "A", edge: .floating, ratio: 0.25, x: 1500)
        try expect(DockWidgetGeometry.frame(of: fl, size: size, on: A).minX == 1384, "x clamped to the usable width")
        let small = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1024, height: 768), visibleFrame: CGRect(x: 0, y: 0, width: 1024, height: 743))
        let f = DockWidgetGeometry.frame(of: fl, size: size, on: small)
        try expect(f.minX == 968 && f.minY == 125.75, "other resolution: x clamped, ratio of the new travel")
        try expect(Codable_roundTrip(fl), "Codable")
    }
    try test("D831 S14 menu bar and system Dock on the same edge: the widget sits beside them; the strip hides") {
        let dockLeft = DockDisplayArea(id: "D", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 80, y: 0, width: 1360, height: 875))
        let left = DockWidgetPlace(display: "D", edge: .left, ratio: 1)
        let f = DockWidgetGeometry.frame(of: left, size: size, on: dockLeft)
        try expect(f.minX == 80 && f.maxY == 875, "beside the Dock, under the menu bar")
        try expect(DockWidgetGeometry.systemDockTakesEdge(.left, on: dockLeft) && !DockWidgetGeometry.systemDockTakesEdge(.right, on: dockLeft), "Dock on the left only")
        var state = DockVisibilityState(policy: .widget)
        let p = DockWidgetAutoHide.presence(settings: .init(enabled: true), place: left, frame: f, display: dockLeft, displays: [dockLeft], fullscreen: false, otherSurfaceOpen: false)
        try expect(try state.step(p, at: 0).state == .suppressed(.sharedEdge), "system Dock takes the edge: hidden")
        let right = DockWidgetPlace(display: "D", edge: .right, ratio: 1)
        let p2 = DockWidgetAutoHide.presence(settings: .init(enabled: true), place: right, frame: DockWidgetGeometry.frame(of: right, size: size, on: dockLeft), display: dockLeft, displays: [dockLeft], fullscreen: false, otherSurfaceOpen: false)
        try expect(try state.step(p2, at: 1).state == .sliver, "the other edge is free")
    }
    try test("D831 S14 two displays side by side: the shared edge is not an outer edge") {
        let right = CGRect(x: 1384, y: 300, width: 56, height: 240)
        try expect(!DockWidgetGeometry.isOuterEdge(.right, frame: right, on: A, displays: [A, B]), "A right touches B")
        try expect(!DockWidgetGeometry.isOuterEdge(.left, frame: CGRect(x: 1440, y: 300, width: 56, height: 240), on: B, displays: [A, B]), "B left touches A")
        try expect(DockWidgetGeometry.isOuterEdge(.left, frame: CGRect(x: 0, y: 300, width: 56, height: 240), on: A, displays: [A, B]), "A left is outer")
        let C = DockDisplayArea(id: "C", frame: CGRect(x: 1440, y: 2000, width: 800, height: 600), visibleFrame: CGRect(x: 1440, y: 2000, width: 800, height: 600))
        try expect(DockWidgetGeometry.isOuterEdge(.right, frame: right, on: A, displays: [A, C]), "a neighbour that does not overlap the widget's span")
        var state = DockVisibilityState(policy: .widget)
        let p = DockWidgetAutoHide.presence(settings: .init(enabled: true), place: DockWidgetPlace(display: "A", edge: .right, ratio: 0.5), frame: right, display: A, displays: [A, B], fullscreen: false, otherSurfaceOpen: false)
        try expect(try state.step(p, at: 0).state == .suppressed(.sharedEdge), "no strip on the shared edge")
    }
    try test("D835 S14 auto-hide: wake dwell 150 ms and leave 500 ms boundary tables") {
        for (t, want) in [(TimeInterval(0.149), false), (0.15, true), (0.151, true)] {
            var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .wake
            _ = try s.step(i, at: 0)
            let exp: DockSurfaceState = want ? .expanded : .sliver
            try expect(try s.step(i, at: t).state == exp, "dwell at \(t)")
        }
        for (t, want) in [(TimeInterval(1.499), true), (1.5, false), (1.6, false)] {
            var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .inside
            _ = try s.step(i, at: 0, intent: .reveal); i.pointer = .outside
            _ = try s.step(i, at: 1)
            let exp: DockSurfaceState = want ? .expanded : .sliver
            try expect(try s.step(i, at: t).state == exp, "leave at \(t)")
        }
    }
    try test("D835 S14 auto-hide: 300 ms arrival protection holds even when the leave grace is shorter") {
        var policy = DockVisibilityPolicy.widget; policy.leaveGrace = 0.1
        var s = DockVisibilityState(policy: policy), i = DockPresence(); i.pointer = .outside
        _ = try s.step(i, at: 10, intent: .reveal)
        _ = try s.step(i, at: 10.05)
        try expect(try s.step(i, at: 10.2).state == .expanded && (try s.step(i, at: 10.299).state == .expanded), "inside 300 ms of the reveal")
        try expect(try s.step(i, at: 10.31).state == .sliver, "after 300 ms")
    }
    try test("D835 S14 auto-hide: protected by drag, menu, Glance or Deck; floating never hides; D835 off") {
        var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .outside; i.otherSurfaceOpen = true
        _ = try s.step(i, at: 0, intent: .reveal)
        try expect(try s.step(i, at: 1).state == .expanded && (try s.step(i, at: 100).state == .expanded), "Glance or Deck open: no collapse")
        i.otherSurfaceOpen = false; i.mouseButtonDown = true
        try expect(try s.step(i, at: 101).state == .expanded, "mouse down (drag): no collapse")
        i.mouseButtonDown = false; i.menuActuallyOpen = true
        try expect(try s.step(i, at: 102).state == .expanded, "menu open: no collapse")
        i.menuActuallyOpen = false
        try expect(try s.step(i, at: 103).state == .sliver, "once nothing protects it, it collapses")
        let fl = DockWidgetPlace(display: "A", edge: .floating, ratio: 0.5, x: 100)
        try expect(DockWidgetAutoHide.availability(for: fl) == .unavailable(.floating) && DockWidgetAutoHide.availability(for: DockWidgetPlace(display: "A", edge: .left, ratio: 0)) == .available, "not available while floating")
        let f = DockWidgetGeometry.frame(of: fl, size: size, on: A)
        let pf = DockWidgetAutoHide.presence(settings: .init(enabled: true), place: fl, frame: f, display: A, displays: [A], fullscreen: false, otherSurfaceOpen: false)
        var fs = DockVisibilityState(policy: .widget)
        try expect(!pf.autoHide && (try fs.step(pf, at: 0).state == .expanded), "floating stays expanded")
        let off = DockWidgetAutoHide.presence(settings: DockWidgetAutoHideSettings(), place: DockWidgetPlace(display: "A", edge: .left, ratio: 0), frame: f, display: A, displays: [A], fullscreen: false, otherSurfaceOpen: false)
        try expect(!off.autoHide, "D835 default off")
    }
    try test("D835 S14 auto-hide: full screen hides everything and the previous rule returns afterwards") {
        let place = DockWidgetPlace(display: "A", edge: .left, ratio: 0.5)
        let f = DockWidgetGeometry.frame(of: place, size: size, on: A)
        func p(_ on: Bool, full: Bool) -> DockPresence {
            DockWidgetAutoHide.presence(settings: .init(enabled: on), place: place, frame: f, display: A, displays: [A], fullscreen: full, otherSurfaceOpen: false)
        }
        var s = DockVisibilityState(policy: .widget)
        try expect(try s.step(p(true, full: true), at: 0).state == .suppressed(.fullscreen), "full screen")
        try expect(try s.step(p(true, full: false), at: 1).state == .sliver, "auto-hide on: back to the strip")
        var t = DockVisibilityState(policy: .widget)
        _ = try t.step(p(false, full: true), at: 0)
        try expect(try t.step(p(false, full: false), at: 1).state == .expanded, "auto-hide off: back to the widget")
    }
    try test("D835 S14 auto-hide: strip is reachable by Tab, Enter and Space wake it and focus the top key") {
        let left = DockWidgetPlace(display: "A", edge: .left, ratio: 0.5), fl = DockWidgetPlace(display: "A", edge: .floating, ratio: 0.5, x: 1)
        try expect(DockWidgetStripKeyboard.isTabStop(surface: .sliver, place: left), "strip is a Tab stop")
        try expect(!DockWidgetStripKeyboard.isTabStop(surface: .expanded, place: left) && !DockWidgetStripKeyboard.isTabStop(surface: .suppressed(.fullscreen), place: left) && !DockWidgetStripKeyboard.isTabStop(surface: .sliver, place: fl), "not when shown, hidden or floating")
        try expect(DockWidgetStripKeyboard.activate(.enter, surface: .sliver, place: left) == DockWidgetStripKeyboard.Activation(intent: .reveal, focusTopKey: true), "Enter")
        try expect(DockWidgetStripKeyboard.activate(.space, surface: .sliver, place: left)?.focusTopKey == true && DockWidgetStripKeyboard.activate(.other, surface: .sliver, place: left) == nil, "Space, other keys nothing")
        try expect(DockWidgetStripKeyboard.isTabStop(surface: .sliver, floating: false) && !DockWidgetStripKeyboard.isTabStop(surface: .sliver, floating: true), "the same rule without a saved place")
        try expect(DockWidgetStripKeyboard.activate(.space, surface: .sliver, floating: false)?.focusTopKey == true && DockWidgetStripKeyboard.activate(.space, surface: .expanded, floating: false) == nil, "Space, only on the strip")
        var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .outside
        let c = try s.step(i, at: 0, intent: DockWidgetStripKeyboard.activate(.enter, surface: .sliver, place: left)!.intent)
        try expect(c.didReveal, "keyboard reveal needs no dwell")
    }
    try test("D835 S14 replay: reverse in the middle of hiding (state machine and motion)") {
        var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .inside
        _ = try s.step(i, at: 0, intent: .reveal); i.pointer = .outside
        _ = try s.step(i, at: 1)
        try expect(try s.step(i, at: 1.5).didCollapse, "collapsed at 500 ms")
        i.pointer = .wake
        let back = try s.step(i, at: 1.6)
        try expect(back.didReveal && back.state == .expanded, "within 120 ms: reversed with no new dwell")
        var late = DockVisibilityState(policy: .widget); i.pointer = .inside
        _ = try late.step(i, at: 0, intent: .reveal); i.pointer = .outside
        _ = try late.step(i, at: 1); _ = try late.step(i, at: 1.5)
        i.pointer = .wake
        try expect(try late.step(i, at: 1.63).state == .sliver, "after 120 ms the 150 ms dwell applies again")
        try expect(try late.step(i, at: 1.79).state == .expanded, "dwell done")
        var seen = DockVisibilityState(policy: .widget); i.pointer = .inside
        _ = try seen.step(i, at: 0, intent: .reveal); i.pointer = .outside
        _ = try seen.step(i, at: 1)
        func close(_ value: TimeInterval?, _ want: TimeInterval) -> Bool { value.map { abs($0 - want) < 1e-9 } ?? false }
        try expect(close(try seen.step(i, at: 1.5).nextDeadline, 1.53), "sampled every 30 ms while a return can reverse it")
        try expect(close(try seen.step(i, at: 1.6).nextDeadline, 1.62), "the last sample is the end of the window")
        try expect(try seen.step(i, at: 1.62).nextDeadline == nil, "then no deadline of its own")
        var plain = DockVisibilityState(); i.pointer = .inside
        _ = try plain.step(i, at: 0, intent: .reveal); i.pointer = .outside
        _ = try plain.step(i, at: 1)
        try expect(try plain.step(i, at: 1.5).nextDeadline == nil, "a policy without the window keeps its old deadlines")
        var m = DockWidgetStripMotion(shown: true)
        try m.setShown(false, at: 0)
        try m.setShown(true, at: 0.06)
        try expect(abs(m.progress - 0.5) < 1e-9 && abs(m.slideOffset - 7) < 1e-9, "half way down, reversed from there")
        try expect(abs((m.nextDeadline ?? 0) - 0.14) < 1e-9, "the new deadline replaces the old one")
        try m.advance(to: 0.15)
        try expect(m.isSettled && m.progress == 1 && m.nextDeadline == nil, "back up, no timer left")
        try expect(m.generation == 2, "every retarget bumps the generation")
        try rejects(.invalidTime) { try m.advance(to: 0.1) }
    }
    try test("D835 S14 replay: sleep and wake with a timer pending") {
        var s = DockVisibilityState(policy: .widget), i = DockPresence(); i.pointer = .wake
        _ = try s.step(i, at: 0)
        let c = try s.step(i, at: 0.05, intent: .lifecycleCancel)
        try expect(c.state == .sliver && c.nextDeadline == nil, "sleep drops the dwell")
        let wake = try s.step(i, at: 28800)
        try expect(!wake.didReveal && wake.state == .sliver, "the old dwell does not complete on wake")
        try expect(try s.step(i, at: 28800.2).state == .expanded, "a fresh dwell does")
        var m = DockWidgetStripMotion(shown: false)
        try m.setShown(true, at: 0)
        try m.advance(to: 1_000_000)
        try expect(m.isSettled && m.progress == 1, "motion settles, no overshoot")
        var h = DockWidgetHover()
        let cell = DockWidgetHoverCell(id: "c0", frame: CGRect(x: 1384, y: 600, width: 56, height: 56))
        try h.step(pointer: CGPoint(x: 1400, y: 620), cells: [cell], card: nil, at: 0)
        h.suspend()
        try expect(h.phase == .hidden && h.nextDeadline == nil, "suspend drops the pending open")
        try h.step(pointer: CGPoint(x: 1400, y: 620), cells: [cell], card: nil, at: 3600)
        try expect(h.phase == .opening, "after wake the dwell starts again")
        try h.step(pointer: CGPoint(x: 1400, y: 620), cells: [cell], card: nil, at: 3600.31)
        try expect(h.phase == .open, "and completes 300 ms later")
    }
    try testHover()
}

private func Codable_roundTrip(_ p: DockWidgetPlace) -> Bool {
    guard let data = try? JSONEncoder().encode(p), let back = try? JSONDecoder().decode(DockWidgetPlace.self, from: data) else { return false }
    return back == p
}

private func testHover() throws {
    let cells = [DockWidgetHoverCell(id: "c0", frame: CGRect(x: 1384, y: 600, width: 56, height: 56)),
                 DockWidgetHoverCell(id: "c1", frame: CGRect(x: 1384, y: 544, width: 56, height: 56))]
    func cardRect(_ id: String?) -> CGRect? {
        guard let id else { return nil }
        return CGRect(x: 1100, y: id == "c0" ? 456 : 400, width: 282, height: 200)
    }
    func at(_ h: inout DockWidgetHover, _ x: Double, _ y: Double, _ t: TimeInterval) throws {
        try h.step(pointer: CGPoint(x: x, y: y), cells: cells, card: cardRect(h.visibleCard), at: t)
    }
    func opened() throws -> DockWidgetHover {
        var h = DockWidgetHover()
        try at(&h, 1400, 620, 0); try at(&h, 1400, 620, 0.3)
        return h
    }
    try test("D817 S14 hover card: open after 300 ms on a cell, restart when the pointer leaves") {
        for (t, want) in [(TimeInterval(0.299), false), (0.3, true)] {
            var h = DockWidgetHover()
            try at(&h, 1400, 620, 0)
            try expect(h.phase == .opening && h.nextDeadline == 0.3, "opening, deadline 300 ms")
            try at(&h, 1400, 620, t)
            try expect((h.visibleCard == "c0") == want, "open at \(t)")
        }
        var h = DockWidgetHover()
        try at(&h, 1400, 620, 0); try at(&h, 1000, 700, 0.2)
        try expect(h.phase == .hidden && h.nextDeadline == nil, "left before 300 ms: nothing survives")
        try at(&h, 1400, 620, 0.25); try at(&h, 1400, 620, 0.54)
        try expect(h.visibleCard == nil, "the dwell restarted at 0.25")
        try at(&h, 1400, 620, 0.56)
        try expect(h.visibleCard == "c0", "open 300 ms after the restart")
        var other = DockWidgetHover()
        try at(&other, 1400, 620, 0); try at(&other, 1400, 570, 0.2); try at(&other, 1400, 570, 0.4)
        try expect(other.visibleCard == nil, "a second cell restarts the 300 ms")
        try at(&other, 1400, 570, 0.51)
        try expect(other.visibleCard == "c1", "c1 after its own 300 ms")
    }
    try test("#3048 the card's move to another cell: 140 ms, easing of opening, from the frame shown then") {
        let from = CGRect(x: 100, y: 500, width: 240, height: 200), to = CGRect(x: 100, y: 440, width: 240, height: 180)
        let move = DockWidgetCardMove(from: from, to: to, start: 0)
        try expect(move.frame(at: 0) == from && !move.isDone(at: 0.139), "starts where the card is")
        try expect(move.frame(at: 0.14) == to && move.isDone(at: 0.14), "there after 140 ms")
        let early = move.frame(at: 0.028)
        try expect(early.minY < 470 && early.minY > 440 && early.height < 190 && early.height > 180,
                   "ease-out: over half of the way at a fifth of the time")
        let again = DockWidgetCardMove(from: early, to: from, start: 0.028)
        try expect(again.frame(at: 0.028) == early, "a second change goes on without a jump")
    }
    try test("D817 S14 hover card: switch cell after 120 ms, leave after 250 ms, 120 ms close fade, reversible") {
        var h = try opened()
        try at(&h, 1400, 570, 1.0); try at(&h, 1400, 570, 1.119)
        try expect(h.visibleCard == "c0", "119 ms: still c0")
        try at(&h, 1400, 570, 1.121)
        try expect(h.visibleCard == "c1" && h.phase == .open, "121 ms: c1")
        var l = try opened()
        try at(&l, 1000, 700, 1.0)
        try expect(l.nextDeadline == 1.25, "leave deadline")
        try at(&l, 1000, 700, 1.249)
        try expect(l.phase == .open, "249 ms: open")
        try at(&l, 1000, 700, 1.251)
        try expect(l.phase == .closing && l.visibleCard == "c0", "250 ms: fading")
        try at(&l, 1400, 620, 1.3)
        try expect(l.phase == .open && l.visibleCard == "c0", "pointer back while fading: reversed at once")
        try at(&l, 1000, 700, 2.0); try at(&l, 1000, 700, 2.26); try at(&l, 1000, 700, 2.39)
        try expect(l.phase == .hidden && l.visibleCard == nil && l.nextDeadline == nil, "faded out after 120 ms")
        var o = try opened()
        try at(&o, 1000, 700, 1.0); try at(&o, 1000, 700, 1.26); try at(&o, 1400, 570, 1.3)
        try expect(o.phase == .opening && o.visibleCard == nil, "another cell while fading starts a new open")
        try at(&o, 1400, 570, 1.61)
        try expect(o.visibleCard == "c1", "after 300 ms")
        var back = try opened()
        try at(&back, 1380, 570, 1.0)
        try expect(back.phase == .open, "the pointer on the card holds it")
        try at(&back, 1000, 700, 2.0)
        try expect(back.nextDeadline == 2.25, "leaving the card starts the 250 ms")
    }
    try test("D817 S73 S14 safe triangle: 4 pt tolerance table, 220 ms, replay along the triangle") {
        let card = CGRect(x: 1100, y: 456, width: 282, height: 200), apex = CGPoint(x: 1425, y: 632)
        for (y, want) in [(CGFloat(660), true), (660.1, false), (452, true), (451.9, false), (600, true)] {
            try expect(DockHoverTriangle.contains(CGPoint(x: 1382, y: y), apex: apex, card: card, tolerance: 4) == want, "base point y \(y)")
        }
        try expect(!DockHoverTriangle.contains(CGPoint(x: 1382, y: 660.1), apex: apex, card: card, tolerance: 4) && DockHoverTriangle.contains(CGPoint(x: 1382, y: 660.1), apex: apex, card: card, tolerance: 5), "tolerance is the 4 pt")
        var h = try opened()
        try at(&h, 1425, 632, 0.95); try at(&h, 1420, 625, 1.0); try at(&h, 1405, 598, 1.05)
        try expect(abs((h.nextDeadline ?? 0) - 1.27) < 1e-9, "the timer uses the protected 220 ms switch deadline")
        try at(&h, 1395, 585, 1.15); try at(&h, 1390, 578, 1.18)
        try expect(h.visibleCard == "c0", "130 ms on c1 inside the triangle: no switch")
        try at(&h, 1380, 570, 1.25)
        try expect(h.visibleCard == "c0" && h.phase == .open && h.nextDeadline == nil, "reached the card: the neighbour never opens")
        var stay = try opened()
        try at(&stay, 1425, 632, 0.95); try at(&stay, 1420, 625, 1.0); try at(&stay, 1405, 598, 1.05)
        try at(&stay, 1395, 585, 1.10); try at(&stay, 1395, 585, 1.26)
        try expect(stay.visibleCard == "c0", "215 ms: protected")
        try at(&stay, 1395, 585, 1.28)
        try expect(stay.visibleCard == "c1", "after 220 ms the switch happens")
    }
    try test("#3655: a single turn away from the card ends protection") {
        let card = CGRect(x: 1100, y: 456, width: 282, height: 200)
        var area = DockHoverSafeArea()
        area.sample(CGPoint(x: 1425, y: 570))
        area.sample(CGPoint(x: 1405, y: 570))
        try expect(area.protects(card: card), "approaching the card")
        area.sample(CGPoint(x: 1415, y: 570))
        try expect(!area.protects(card: card), "the last movement was away from the card")
        area.sample(CGPoint(x: 1415, y: 570))
        try expect(!area.protects(card: card), "resting after the turn keeps protection off")

        var h = try opened()
        try at(&h, 1425, 570, 1.0)
        try at(&h, 1405, 570, 1.04)
        try at(&h, 1415, 570, 1.08)
        try expect(abs((h.nextDeadline ?? 0) - 1.12) < 1e-9, "the turn restores the 120 ms deadline from arrival")
    }
    try test("#3655: a half-point wobble keeps the open card during the approach") {
        var h = try opened()
        try at(&h, 1425, 632, 0.95)
        try at(&h, 1420, 625, 1.00)
        try at(&h, 1405, 598, 1.05)
        try at(&h, 1395, 585, 1.10)
        try at(&h, 1395.5, 582, 1.18)
        try expect(h.visibleCard == "c0", "the first card stays past 120 ms")
    }
    try test("#3655: a half-point wobble keeps safe area protection") {
        let card = CGRect(x: 1100, y: 456, width: 282, height: 200)
        var area = DockHoverSafeArea()
        area.sample(CGPoint(x: 1425, y: 570))
        area.sample(CGPoint(x: 1405, y: 570))
        area.sample(CGPoint(x: 1405.5, y: 570))
        try expect(area.protects(card: card), "the pointer is still on its way to the card")
    }
    try test("#2608 line 5: the safe area towards the card holds the switch for 220 ms and lets go when the pointer turns away") {
        let card = CGRect(x: 1100, y: 456, width: 282, height: 200)
        var area = DockHoverSafeArea()
        area.sample(CGPoint(x: 1425, y: 632))
        try expect(!area.protects(card: card), "one position has no direction")
        area.sample(CGPoint(x: 1420, y: 625)); area.sample(CGPoint(x: 1405, y: 598)); area.sample(CGPoint(x: 1405, y: 598))
        try expect(area.protects(card: card), "heading for the card; a repeated read does not erase the direction")
        var away = area
        away.sample(CGPoint(x: 1415, y: 612)); away.sample(CGPoint(x: 1425, y: 630))
        try expect(!away.protects(card: card), "turned back")
        area.sample(nil)
        try expect(!area.protects(card: card), "a lost pointer clears the trail")

        var cards = DockCardInteraction()
        func step(_ id: String, delay: TimeInterval, _ at: TimeInterval) throws {
            try cards.step(catalogue: ["c0", "c1"], hoveredID: id, insideShared: true, parentOwnsHide: true,
                           parentExpanded: true, menuActuallyOpen: false, hoverDelay: delay, at: at)
        }
        try step("c0", delay: 0, 0)
        try step("c1", delay: 0.22, 1.0)
        try step("c1", delay: 0.22, 1.12)
        try expect(cards.visibility.subscriptionID == "c0", "protected past 120 ms")
        try step("c1", delay: 0.12, 1.13)
        try expect(cards.visibility.subscriptionID == "c1", "protection gone: the 120 ms counted from arrival has passed")
    }
    try test("D817 S73 safe triangle needs movement towards the card: a stationary or sideways pointer switches after 120 ms") {
        let card = CGRect(x: 1100, y: 456, width: 282, height: 200)
        try expect(!DockHoverTriangle.approaches(from: CGPoint(x: 1400, y: 570), to: CGPoint(x: 1400, y: 570), card: card), "stationary: not approaching")
        try expect(!DockHoverTriangle.approaches(from: CGPoint(x: 1400, y: 620), to: CGPoint(x: 1400, y: 570), card: card), "along the card edge: not approaching")
        try expect(!DockHoverTriangle.approaches(from: CGPoint(x: 1395, y: 585), to: CGPoint(x: 1405, y: 598), card: card), "away from the card")
        try expect(DockHoverTriangle.approaches(from: CGPoint(x: 1405, y: 598), to: CGPoint(x: 1395, y: 585), card: card), "towards the card")
        // Three samples on the neighbour: the oldest sample is the pointer itself.
        var still = try opened()
        for t in [1.0, 1.05, 1.1, 1.119] as [TimeInterval] { try at(&still, 1400, 570, t) }
        try expect(still.visibleCard == "c0" && abs((still.nextDeadline ?? 0) - 1.12) < 1e-9, "stationary on c1: 120 ms deadline, not 220")
        try at(&still, 1400, 570, 1.121)
        try expect(still.visibleCard == "c1", "stationary samples: c1 after 120 ms")
        // Arrived by moving towards the card, then stopped for three samples: nothing is heading for the card any more.
        var stopped = try opened()
        try at(&stopped, 1425, 632, 0.95); try at(&stopped, 1405, 598, 1.0)
        for t in [1.05, 1.1, 1.15] as [TimeInterval] { try at(&stopped, 1405, 598, t) }
        try expect(stopped.visibleCard == "c1", "stopped on c1 for three samples: the 120 ms switch applied")
    }
    try test("D817 S14 hover card: Escape during a pending switch mutes the hovered neighbour, not the shown card") {
        var h = try opened()
        try at(&h, 1400, 570, 1.0)
        try expect(h.visibleCard == "c0" && h.phase == .open, "c1 is waiting to take over")
        try h.escape(at: 1.05)
        try expect(h.phase == .closing, "Escape closes c0")
        try at(&h, 1400, 570, 1.1)
        try expect(h.phase == .closing, "the pointer on c1 does not turn the fade into an open of c1")
        for t in [1.2, 1.5, 2.0, 3.0] as [TimeInterval] {
            try at(&h, 1400, 570, t)
            try expect(h.visibleCard == nil && h.phase == .hidden, "the pointer still on c1 at \(t): nothing opens")
        }
        try expect(h.phase == .hidden && h.nextDeadline == nil, "hidden, no timer")
        try at(&h, 1000, 700, 3.1); try at(&h, 1400, 570, 3.2)
        try expect(h.phase == .opening, "after the pointer has left c1, hover works again")
        var twice = try opened()
        try at(&twice, 1400, 570, 1.0)
        try twice.escape(at: 1.05); try twice.escape(at: 1.08)
        try at(&twice, 1400, 570, 1.1); try at(&twice, 1400, 570, 1.5)
        try expect(twice.visibleCard == nil && twice.phase == .hidden, "a second Escape during the fade keeps c1 muted")
        // Escape while the pointer is over the shown card's own cell mutes that cell as before.
        var own = try opened()
        try own.escape(at: 1.0)
        try at(&own, 1400, 620, 1.05); try at(&own, 1400, 620, 1.3)
        try expect(own.visibleCard == nil && own.phase == .hidden, "own cell stays muted")
    }
    try test("D817 S14 hover card: opens towards the inside, 2 pt from the widget, level with the cell, display only") {
        let u = CGRect(x: 0, y: 0, width: 1440, height: 875), cs = CGSize(width: 282, height: 200)
        let cell = { (x: CGFloat) in CGRect(x: x, y: 460, width: 56, height: 56) }
        let rightW = CGRect(x: 1384, y: 300, width: 56, height: 240), leftW = CGRect(x: 0, y: 300, width: 56, height: 240)
        try expect(try DockWidgetCardPlacement.frame(cell: cell(1384), widget: rightW, size: cs, side: .right, usable: u) == CGRect(x: 1100, y: 316, width: 282, height: 200), "right edge: card on the left")
        try expect(try DockWidgetCardPlacement.frame(cell: cell(0), widget: leftW, size: cs, side: .left, usable: u) == CGRect(x: 58, y: 316, width: 282, height: 200), "left edge: card on the right")
        let nearLeft = CGRect(x: 100, y: 300, width: 56, height: 240), nearRight = CGRect(x: 1300, y: 300, width: 56, height: 240)
        try expect(try DockWidgetCardPlacement.frame(cell: cell(100), widget: nearLeft, size: cs, side: .floating, usable: u)?.minX == 158, "floating: more room on the right")
        try expect(try DockWidgetCardPlacement.frame(cell: cell(1300), widget: nearRight, size: cs, side: .floating, usable: u)?.minX == 1016, "floating: more room on the left")
        try expect(!DockWidgetCardPlacement.takesFocus && !DockWidgetCardPlacement.hasControls, "display only, never takes focus")
    }
    try test("D817 S14 hover card: Escape mutes the hovered neighbour of a keyboard-held card") {
        var hover = DockWidgetHover()
        try hover.keyboardFocus("c0", at: 0)
        try at(&hover, 1400, 570, 0.5)
        try expect(hover.phase == .open && hover.visibleCard == "c0" && hover.nextDeadline == nil, "pointer samples do not switch a keyboard-held card")
        try hover.escape(at: 1)
        try at(&hover, 1400, 570, 1.05)
        try expect(hover.phase == .closing && hover.visibleCard == "c0", "the stationary neighbour cannot interrupt the fade")
        try at(&hover, 1400, 570, 1.13)
        try at(&hover, 1400, 570, 1.5)
        try expect(hover.phase == .hidden && hover.nextDeadline == nil, "the neighbour stays muted after the fade")
        try at(&hover, 1000, 700, 1.6)
        try at(&hover, 1400, 570, 1.7)
        try at(&hover, 1400, 570, 2.01)
        try expect(hover.phase == .open && hover.visibleCard == "c1", "the neighbour opens after leaving and a fresh dwell")
    }
    try test("D817 S14 hover card: focus loss after Escape keeps the hovered cell muted") {
        var hover = DockWidgetHover()
        try hover.keyboardFocus("c0", at: 0)
        try at(&hover, 1400, 620, 0.5)
        try hover.escape(at: 1)
        let closeDeadline = hover.nextDeadline
        try hover.keyboardFocus(nil, at: 1.02)
        try at(&hover, 1400, 620, 1.05)
        try expect(hover.phase == .closing && hover.nextDeadline == closeDeadline, "focus loss leaves the Escape fade in progress")
        try at(&hover, 1400, 620, 1.13)
        try at(&hover, 1400, 620, 1.45)
        try expect(hover.phase == .hidden && hover.nextDeadline == nil, "the stationary pointer stays muted after the fade")

        var refocused = hover
        try refocused.keyboardFocus("c0", at: 1.5)
        try refocused.keyboardFocus(nil, at: 1.6)
        try at(&refocused, 1400, 620, 1.65)
        try expect(refocused.phase == .open, "new keyboard focus clears the mute")

        try at(&hover, 1000, 700, 1.5)
        try at(&hover, 1400, 620, 1.6)
        try expect(hover.phase == .opening, "leaving and re-entering the cell starts a fresh dwell")
    }
    try test("D817 S14 hover card: keyboard path, Escape, muted until the pointer leaves, blocked and sleep") {
        var h = DockWidgetHover()
        try h.keyboardFocus("c1", at: 0)
        try expect(h.phase == .open && h.visibleCard == "c1" && h.nextDeadline == nil, "focus opens at once and holds")
        try at(&h, 1000, 700, 5)
        try expect(h.visibleCard == "c1", "the pointer is ignored while the keyboard holds it")
        try h.keyboardFocus("c0", at: 6)
        try expect(h.visibleCard == "c0", "focus moves: switches at once")
        try h.keyboardFocus(nil, at: 7)
        try expect(h.phase == .closing && abs((h.nextDeadline ?? 0) - 7.12) < 1e-9, "focus left: 120 ms fade")
        try at(&h, 1000, 700, 8)
        try expect(h.phase == .hidden, "faded out")
        var e = try opened()
        try e.escape(at: 1.0)
        try expect(e.phase == .closing, "Escape closes")
        try at(&e, 1400, 620, 1.05)
        try expect(e.phase == .closing, "the pointer still on the cell does not reopen it")
        try at(&e, 1400, 620, 1.2)
        try expect(e.phase == .hidden, "hidden and muted")
        try at(&e, 1000, 700, 1.3); try at(&e, 1400, 620, 1.4)
        try expect(e.phase == .opening, "after the pointer has left, hover works again")
        var b = try opened()
        try b.step(pointer: CGPoint(x: 1400, y: 620), cells: cells, card: cardRect("c0"), blocked: true, at: 2)
        try expect(b.phase == .hidden && b.nextDeadline == nil, "a drag or an open menu closes the card at once")
        var s = try opened()
        try at(&s, 1000, 700, 1.0)
        s.suspend()
        try expect(s.phase == .hidden && s.nextDeadline == nil, "sleep with a leave pending")
        try rejects(.invalidTime) { var x = DockWidgetHover(); try x.step(pointer: nil, cells: cells, card: nil, at: 5); try x.step(pointer: nil, cells: cells, card: nil, at: 4) }
        var n = DockWidgetHover()
        try n.step(pointer: CGPoint(x: Double.nan, y: 0), cells: cells, card: nil, at: 0)
        try expect(n.phase == .hidden, "a non-finite sample is no pointer")
    }
}
