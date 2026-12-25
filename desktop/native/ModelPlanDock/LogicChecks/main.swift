// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics
#if canImport(ModelPlanDock)
import ModelPlanDock
#endif

struct CheckFailure: Error, CustomStringConvertible { let description: String }
var assertions = 0, groups = 0
func expect(_ value: @autoclosure () throws -> Bool, _ message: String, file: StaticString = #fileID, line: UInt = #line) throws {
    assertions += 1
    if try !value() { throw CheckFailure(description: "\(file):\(line) \(message)") }
}
func rejects(_ expected: DockLogicError, _ body: () throws -> Void) throws {
    do { try body(); throw CheckFailure(description: "Expected \(expected)") }
    catch let actual as DockLogicError { try expect(actual == expected, "error category") }
}
func test(_ name: String, _ body: () throws -> Void) throws {
    try body(); groups += 1; print("PASS \(name)")
}
let now = Date(timeIntervalSince1970: 1_700_000_000)
func fresh(_ id: String, _ alert: DockAlertSeverity = .none) -> DockSubscriptionSignal {
    var s = DockSubscriptionSignal(id: id); s.dataState = .fresh; s.alert = alert; return s
}
func reset(_ id: String = "public-event", confirmed: Bool = false) -> DockResetSignal {
    DockResetSignal(id: id, status: confirmed ? .confirmed : .announced,
                    announcedAt: now.addingTimeInterval(-100), confirmedAt: confirmed ? now : nil)
}

do {
    try test("preferences: canonical IDs, hidden state, reconnect and Codable") {
        var p = DockSubscriptionPreferences(order: ["gone", "b", "b", "", "a"], hiddenIDs: ["a"])
        try expect(p.order == ["gone", "b", "a"], "deduplicated preferences")
        try expect(p.orderedIDs(in: ["a", "b", "c"], visibleOnly: true) == ["b", "c"], "hide without deleting order")
        try p.move("c", to: 0, in: ["a", "b", "c"])
        try expect(p.orderedIDs(in: ["a", "b", "c"]) == ["c", "b", "a"], "move appended ID")
        try expect(p.orderedIDs(in: ["a", "b", "c", "gone"]).first == "gone", "reconnect preference retained")
        let d = try JSONEncoder().encode(p), q = try JSONDecoder().decode(DockSubscriptionPreferences.self, from: d)
        try expect(p == q, "presentation-only round trip")
        try rejects(.invalidCatalogue) { _ = try p.orderedIDs(in: ["a", "a"]) }
        try rejects(.invalidCatalogue) { _ = try p.orderedIDs(in: [""]) }
        p.resetOrder(); try expect(p.order.isEmpty && p.hiddenIDs == ["a"], "reset order does not unhide")
    }
    try test("reorder: drop in both directions, repeated hover, cancel, one commit") {
        var p = DockSubscriptionPreferences(); let catalogue = ["a", "b", "c", "d"]
        var drag = try p.beginReorder("a", in: catalogue)
        try drag.hover(over: "c"); try expect(drag.preview == ["b", "c", "a", "d"], "downward drop matches source rule")
        try drag.hover(over: "c"); try expect(drag.preview == ["b", "c", "a", "d"] && p.order.isEmpty, "idempotent preview never persists")
        try drag.commit(into: &p, catalogue: catalogue)
        try rejects(.staleReorder) { try drag.commit(into: &p, catalogue: catalogue) }
        var up = try p.beginReorder("d", in: catalogue); try up.hover(over: "b"); try up.commit(into: &p, catalogue: catalogue)
        try expect(p.orderedIDs(in: catalogue) == ["d", "b", "c", "a"], "upward drop")
        let before = p; var cancel = try p.beginReorder("a", in: catalogue); try cancel.hover(over: "d"); cancel.cancel()
        try rejects(.staleReorder) { try cancel.commit(into: &p, catalogue: catalogue) }; try expect(p == before, "cancel keeps preferences")
    }
    try test("reorder: concurrent preference/catalogue changes invalidate transactions") {
        var p = DockSubscriptionPreferences(), a = try p.beginReorder("a", in: ["a", "b"])
        try a.hover(over: "b"); try p.move("b", to: 0, in: ["a", "b"])
        try rejects(.staleReorder) { try a.commit(into: &p, catalogue: ["a", "b"]) }
        p.resetOrder(); try rejects(.staleReorder) { try a.commit(into: &p, catalogue: ["a", "b"]) }
        var b = try p.beginReorder("a", in: ["a", "b"])
        try rejects(.staleReorder) { try b.commit(into: &p, catalogue: ["a"]) }
        try expect(p.order.isEmpty, "removed ID never resurrected")
    }
    try test("reorder: complete permutation invariants across 1...30 IDs") {
        for n in 1...30 {
            let ids = (0..<n).map { "套餐-\($0)" }
            for source in ids { for destination in [0,n/2,n-1] {
                var p = DockSubscriptionPreferences(hiddenIDs: Set(ids.prefix(1)))
                try p.move(source, to: destination, in: ids)
                let result = try p.orderedIDs(in: ids)
                try expect(result.count == n && Set(result) == Set(ids), "no duplicate/lost IDs")
                try expect(result[destination] == source, "final requested position")
                try expect(result.filter { $0 != source } == ids.filter { $0 != source }, "other relative order preserved")
            } }
        }
    }
    try test("visibility: reveal dwell, arrival guard and explicit keyboard entry") {
        var state = DockVisibilityState(), input = DockPresence(); input.pointer = .wake
        let first = try state.step(input, at: 0); try expect(first.nextDeadline == 0.15, "reveal deadline")
        try expect(try state.step(input, at: 0.149).state == .sliver, "dwell not complete")
        let shown = try state.step(input, at: 0.15); try expect(shown.didReveal && shown.state == .expanded, "single reveal")
        try expect(!state.acceptsPress(at: 0.2) && state.acceptsPress(at: 0.451), "arrival pointer guard")
        try expect(state.acceptsPress(at: 0.2, keyboardOrAccessibility: true), "explicit AX not pointer-guarded")
        try expect(!(try state.step(input, at: 5)).didReveal, "stationary wake never reopens/acknowledges twice")
        var quick = DockVisibilityState(); input.pointer = .outside
        try expect(try quick.step(input, at: 0, intent: .reveal).didReveal, "explicit reveal bypasses hover dwell")
    }
    try test("visibility: card overshoot, grace/reentry, unknown pointer") {
        var state = DockVisibilityState(), input = DockPresence(); input.pointer = .inside
        _ = try state.step(input, at: 0, intent: .reveal); input.pointer = .outside
        try expect(try state.step(input, at: 1).nextDeadline == 1.5, "leave absolute deadline")
        try expect(try state.step(input, at: 1.45).state == .expanded, "450ms overshoot retained")
        input.pointer = .inside; _ = try state.step(input, at: 1.46)
        input.pointer = .outside; _ = try state.step(input, at: 2)
        try expect(try state.step(input, at: 2.4).state == .expanded, "400ms outside retained")
        let hidden = try state.step(input, at: 2.6); try expect(hidden.didCollapse && !hidden.forcedHide, "600ms outside hides")
        _ = try state.step(input, at: 3, intent: .reveal); input.pointer = .unknown
        try expect(try state.step(input, at: 100).state == .expanded, "unknown pointer cannot be taken as outside")
    }
    try test("edge: Option arrows follow the edge's axis (DOCK-3.6-13)") {
        for edge in [DockEdge.bottom, .top] {
            try expect(edge.optionArrowDelta(keyCode: 123) == -1 && edge.optionArrowDelta(keyCode: 124) == 1, "left and right move along a horizontal edge")
            try expect(edge.optionArrowDelta(keyCode: 125) == nil && edge.optionArrowDelta(keyCode: 126) == nil, "up and down do nothing there")
        }
        for edge in [DockEdge.left, .right] {
            try expect(edge.optionArrowDelta(keyCode: 126) == -1 && edge.optionArrowDelta(keyCode: 125) == 1, "up and down move along a side edge")
            try expect(edge.optionArrowDelta(keyCode: 123) == nil && edge.optionArrowDelta(keyCode: 124) == nil, "left and right do nothing there")
        }
    }
    try test("visibility: the inside area has 12 pt of slack (DOCK-3.6-03)") {
        let area = DockPresenceArea(painted: [CGRect(x: 100, y: 100, width: 50, height: 200)], wake: .zero, card: nil,
                                    display: CGRect(x: 0, y: 0, width: 1000, height: 800), edge: .right, outerEdge: false)
        try expect(DockVisibilityPolicy().insideSlack == 12, "slack value")
        try expect(area.region(at: CGPoint(x: 88, y: 200)) == .inside, "12 pt out is inside")
        try expect(area.region(at: CGPoint(x: 87.5, y: 200)) != .inside, "past 12 pt is not")
        try expect(area.region(at: CGPoint(x: 125, y: 312)) == .inside, "the slack holds on every side")
        try expect(area.region(at: CGPoint(x: 125, y: 312.5)) != .inside, "past 12 pt is not")
    }
    try test("visibility: stale locks expire but each real protection survives") {
        for lock in [DockRecordedLocks.drag, .menu, .keyboard] {
            var state = DockVisibilityState(), input = DockPresence(); input.pointer = .outside; input.recordedLocks = lock
            _ = try state.step(input, at: 0, intent: .reveal); _ = try state.step(input, at: 1)
            try expect(try state.step(input, at: 2.99).state == .expanded, "stale lock grace")
            let hidden = try state.step(input, at: 3.1)
            try expect(hidden.forcedHide && hidden.clearRecordedLocks == lock, "recovery clears stale lock")
        }
        for protection in 0..<4 {
            var state = DockVisibilityState(), input = DockPresence(); input.pointer = .outside; input.recordedLocks = [.drag,.menu,.keyboard]
            switch protection {case 0:input.mouseButtonDown=true;case 1:input.menuActuallyOpen=true;case 2:input.ignitionHeld=true;default:input.cardFocused=true}
            _ = try state.step(input, at: 0, intent: .reveal); _ = try state.step(input, at: 1)
            try expect(try state.step(input, at: 10).state == .expanded, "genuine protection remains")
            input.mouseButtonDown=false;input.menuActuallyOpen=false;input.ignitionHeld=false;input.cardFocused=false
            if protection == 3 {
                try expect(try state.step(input, at: 11).state == .expanded, "focus release starts a new leave grace")
                try expect(try state.step(input, at: 13.1).forcedHide, "stale locks recover after the post-focus grace")
            } else {
                try expect(try state.step(input, at: 11).forcedHide, "release permits overdue stale recovery")
            }
        }
    }
    try test("visibility: suppression, lifecycle and invalid clock/config") {
        for mode in 0..<4 {
            var state = DockVisibilityState(), input = DockPresence(); input.pointer = .wake
            switch mode {case 0:input.enabled=false;case 1:input.lifecycleActive=false;case 2:input.allowedOverFullscreen=false;default:input.outerEdge=false}
            let result=try state.step(input, at: 0, intent: .reveal)
            if case .suppressed = result.state {} else { throw CheckFailure(description:"suppression overrides reveal") }
            try expect(result.nextDeadline == nil, "no hidden timer")
        }
        var state=DockVisibilityState(), input=DockPresence();input.pointer = .outside;input.recordedLocks = .drag
        _=try state.step(input, at: 0, intent: .reveal);let before=state.generation
        let cancelled=try state.step(input, at: 1, intent: .lifecycleCancel)
        try expect(cancelled.generation != before && cancelled.state == .sliver && cancelled.nextDeadline == nil, "lifecycle retires timer generation")
        try rejects(.staleGeneration) { _=try state.step(input,at:2,intent:.reveal,expectedGeneration:before) }
        try expect(state.surface == .sliver,"old timer cannot restore a cancelled surface")
        try rejects(.invalidTime) { _=try state.step(input, at: .nan) }
        try rejects(.invalidTime) { _=try state.step(input, at: 0.5) }
        var policy=DockVisibilityPolicy();policy.leaveGrace = -1
        var invalid=DockVisibilityState(policy:policy);try rejects(.invalidTime) { _=try invalid.step(input, at: 0) }
        input.autoHide=false;try expect(try state.step(input, at: 2).state == .expanded, "auto-hide disabled stays expanded")
    }
    try test("regions: four edges, S/M/L wake containment and full card corridor") {
        let display=CGRect(x:-900,y:-500,width:900,height:700)
        for edge in DockEdge.allCases { for side in [CGFloat(44),52,64] {
            let wake:CGRect, card:CGRect
            switch edge {
            case .left:wake=CGRect(x:display.minX,y:-300,width:16,height:300);card=CGRect(x:-750,y:-280,width:200,height:180)
            case .right:wake=CGRect(x:display.maxX-16,y:-300,width:16,height:300);card=CGRect(x:-350,y:-280,width:200,height:180)
            case .top:wake=CGRect(x:-700,y:display.maxY-16,width:300,height:16);card=CGRect(x:-670,y:-150,width:200,height:180)
            case .bottom:wake=CGRect(x:-700,y:display.minY,width:300,height:16);card=CGRect(x:-670,y:-350,width:200,height:180)
            }
            let area=DockPresenceArea(painted:[CGRect(x:-700,y:-250,width:side,height:side)],wake:wake,card:card,display:display,edge:edge)
            for i in 0...10 {for j in 0...10 {
                let point=CGPoint(x:wake.minX+wake.width*CGFloat(i)/10,y:wake.minY+wake.height*CGFloat(j)/10)
                try expect(area.region(at:point) == .wake,"entire wake target, including endpoints, stays inside")
            }}
            let p:CGPoint
            switch edge {case .left:p=CGPoint(x:-800,y:card.midY);case .right:p=CGPoint(x:-100,y:card.midY);case .top:p=CGPoint(x:card.midX,y:150);case .bottom:p=CGPoint(x:card.midX,y:-450)}
            try expect(area.region(at:p) == .inside, "card corridor includes full depth")
            var shared=area;shared.outerEdge=false;shared.painted=[];shared.card=nil
            try expect(shared.region(at:CGPoint(x:wake.midX,y:wake.midY)) == .outside,"shared edge cannot wake")
        }}
    }
    try test("D466 one dot meaning: blue reset news only; no amber forecast, reserve-expiry or white credits dot") {
        var s=fresh("a",.critical)
        try expect(DockNoticeProjection.selected(for:s,at:now)==nil,"low quota alone is not an event")
        s.drawingCredits=true;s.creditsKnown=true;s.exhaustedQuotaObserved=true
        s.cards=[DockResetCardSignal(id:"card",expiresAt:now.addingTimeInterval(3600))]
        s.forecast=DockForecastSignal(windowID:"5h",validUntil:now.addingTimeInterval(600))
        try expect(DockNoticeProjection.candidates(for:s,at:now).isEmpty,"forecast, reserve expiry and drawing credits draw no dot")
        s.reset=reset()
        let announced=DockNoticeProjection.selected(for:s,at:now)
        try expect(DockNoticeProjection.candidates(for:s,at:now).count==1 && announced?.key.kind == .resetAnnounced,"only the reset news is a candidate")
        try expect(announced?.shape == .hollow && announced?.tone == DockNotice.resetAnnouncedTone && announced?.tone == .blue,"announced = hollow blue")
        s.reset=reset(confirmed:true);let confirmed=DockNoticeProjection.selected(for:s,at:now)
        try expect(confirmed?.tone == .blue && confirmed?.shape == .solid,"confirmed = solid blue")
        s.reset?.restartedReading=true;try expect(DockNoticeProjection.selected(for:s,at:now)==nil,"a restarted reading clears a direct confirmed reset")
        s.reset?.kind = .resetCredit;try expect(DockNoticeProjection.selected(for:s,at:now) != nil,"D466: a banked reset only adds to the reserve; a reading never clears it")
        s.reset?.newsLive=false;try expect(DockNoticeProjection.selected(for:s,at:now)==nil,"a retired news clock removes the dot")
    }
    try test("D428 only a reset credit is banked: direct and legacy no-kind announcements are not") {
        var s=fresh("a",.critical)
        var credit=reset();credit.kind = .resetCredit
        s.reset=credit;try expect(DockNoticeProjection.selected(for:s,at:now)?.banked == true,"announced reset credit is banked")
        var direct=reset();direct.kind = .directReset
        s.reset=direct;try expect(DockNoticeProjection.selected(for:s,at:now)?.banked == false,"announced direct reset is not banked")
        s.reset=reset();try expect(DockNoticeProjection.selected(for:s,at:now)?.banked == false,"legacy no-kind announcement defaults to direct, not banked")
        s.reset=reset(confirmed:true);try expect(DockNoticeProjection.selected(for:s,at:now)?.banked == false,"a confirmed direct reset is not banked")
    }
    try test("notice UTC expiry boundaries and unknown/future readings") {
        var s=fresh("a");s.reset=reset()
        try expect(DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(48*3600-100))==nil,"announcement expires at deadline")
        s.reset=DockResetSignal(id:"scheduled",status:.announced,scheduledThrough:now.addingTimeInterval(10))
        try expect(DockNoticeProjection.selected(for:s,at:now) != nil && DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(10)) == nil,"scheduled end, not nominal 48h")
        s.reset=reset(confirmed:true);try expect(DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(24*3600))==nil,"confirmed 24h")
        try expect(DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(3*3600-1)) != nil && DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(3*3600))==nil,"D166: confirmed dot 3h")
        s.reset?.confirmedDotUntil=now.addingTimeInterval(30*3600);try expect(DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(24*3600-1)) != nil && DockNoticeProjection.selected(for:s,at:now.addingTimeInterval(24*3600))==nil,"D166: a later dot bound is capped at 24h")
        s.reset?.confirmedDotUntil=nil
        s.reset?.confirmedAt=now.addingTimeInterval(1);try expect(DockNoticeProjection.selected(for:s,at:now)==nil,"future confirmation withheld")
        s.reset=nil;s.dataState = .stale
        try expect(DockNoticeProjection.selected(for:s,at:now)==nil,"no personal notices without a reset event")
        s.reset=reset();try expect(DockNoticeProjection.selected(for:s,at:now)?.key.kind == .resetAnnounced,"dated public reset does not fabricate personal quota")
    }
    try test("sliver quota state persists independently of one-shot acknowledgements") {
        var state=DockAttentionState(), signals=[fresh("a",.warning),fresh("b",.critical),fresh("c"),fresh("d")]
        let stations=Dictionary(uniqueKeysWithValues:signals.map{($0.id,"station-"+$0.id)})
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.map(\.subscriptionID)==["a","b"],"only current affected segments")
        try state.acknowledgeDockOpen(signals,at:now)
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.map(\.severity)==[.warning,.critical],"revealing does not clear current quota state")
        signals[0].alert = .critical
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.count==2,"worsening updates without hiding another subscription")
        signals[1].dataState = .stale
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.map(\.subscriptionID)==["a"],"stale personal quota color is withheld")
        signals[1].dataState = .fresh
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.count==2,"fresh unchanged quota is shown after recovery")
        signals[1].alert = .none
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.map(\.subscriptionID)==["a"],"real improvement clears only its segment")
        signals[1].alert = .warning
        try state.acknowledgeDockOpen(signals,at:now)
        try expect(try state.project(signals,stationBySubscription:stations,at:now).segments.count==2,"repeated reveal cannot acknowledge away persistent quota state")
        try expect(try state.project(signals,stationBySubscription:stations,sliverAlerts:false,at:now).segments.isEmpty,"saved explicit off disables segments")
    }
    try test("overflow identity, selected-event acknowledgement and menu tie order") {
        var signals=(0..<7).map{fresh("s\($0)")};signals[5].alert = .warning;signals[6].alert = .critical
        signals[5].reset=reset();signals[6].reset=reset()
        let stations=Dictionary(uniqueKeysWithValues:signals.enumerated().map{($0.element.id,$0.offset<5 ? "station-\($0.offset)":"overflow")})
        var state=DockAttentionState();let p=try state.project(signals,stationBySubscription:stations,at:now)
        try expect(p.segments.map(\.stationID)==["overflow","overflow"] && Set(p.segments.map(\.subscriptionID)).count==2,"overflow does not erase account identities")
        try expect(p.dots.count==2 && p.menuNotice?.key.subscriptionID == "s5","one menu dot with stable order tie")
        try state.acknowledgeCockpitOpen(signals,at:now)
        let afterCockpit=try state.project(signals,stationBySubscription:stations,at:now)
        try expect(afterCockpit.menuNotice==nil && afterCockpit.dots.count==2,"cockpit clears menu, not collapsed sliver")
        try state.acknowledgeDockOpen(signals,at:now);try expect(try state.project(signals,stationBySubscription:stations,at:now).dots.isEmpty,"dock open acknowledges sliver")
        try expect(DockNoticeProjection.selected(for:signals[5],at:now) != nil,"ack does not clear open-dock notice")
        try expect(DockNoticeProjection.selected(for:signals[5],at:now)?.key != DockNoticeProjection.selected(for:signals[6],at:now)?.key,"same public event stays subscription scoped")
    }
    try test("first-appearance state is explicit, per surface and pruned") {
        var state=DockAttentionState(), s=fresh("a");s.reset=reset()
        let p=try state.project([s],stationBySubscription:["a":"one"],at:now), key=p.dots[0].notice.key
        _=try state.project([s],stationBySubscription:["a":"one"],at:now)
        try expect(state.firstAppearance(of:key,on:.sliver),"projection alone never consumes appearance")
        let retainedBefore=state.retainedKeyCount
        try rejects(.invalidTime) { _=try state.project([s],stationBySubscription:["a":"one"],at:Date(timeIntervalSinceReferenceDate:.nan)) }
        try expect(state.retainedKeyCount==retainedBefore,"invalid wall time cannot erase semantic acknowledgement state")
        try expect(!state.firstAppearance(of:key,on:.sliver) && state.firstAppearance(of:key,on:.menu),"once per surface")
        _=try state.project([],stationBySubscription:[:],at:now);try expect(state.retainedKeyCount==0 && !state.firstAppearance(of:key,on:.sliver),"removed IDs cannot leak pulse/ack memory")
        try rejects(.invalidCatalogue) { _=try state.project([s,s],stationBySubscription:[:],at:now) }
    }
    try test("acknowledged personal notices do not replay after transient stale reads") {
        var state=DockAttentionState(), s=fresh("a")
        s.reset=DockResetSignal(id:"weekly",status:.announced,announcedAt:now.addingTimeInterval(-100),scheduledThrough:now.addingTimeInterval(600))
        let key=try state.project([s],stationBySubscription:["a":"one"],at:now).dots[0].notice.key
        try expect(state.firstAppearance(of:key,on:.sliver),"initial semantic appearance")
        try state.acknowledgeDockOpen([s],at:now)
        s.dataState = .stale
        try expect(try state.project([s],stationBySubscription:["a":"one"],at:now).dots.isEmpty,"stale evidence is not displayed")
        try expect(!state.firstAppearance(of:key,on:.sliver),"stale key cannot be consumed as a visible appearance")
        s.dataState = .fresh
        try expect(try state.project([s],stationBySubscription:["a":"one"],at:now).dots.isEmpty,"same resumed observation remains acknowledged")
        try expect(!state.firstAppearance(of:key,on:.sliver),"no repeated flash after freshness recovery")
        _=try state.project([s],stationBySubscription:["a":"one"],at:now.addingTimeInterval(601))
        try expect(state.retainedKeyCount==0,"expired evidence retires retained acknowledgements")
    }
    try test("acknowledgement is per selected event; lower-priority event is not pre-acknowledged") {
        var state=DockAttentionState(), s=fresh("a")
        s.reset=reset("seen")
        try state.acknowledgeDockOpen([s],at:now)
        s.reset=reset()
        let projection=try state.project([s],stationBySubscription:["a":"one"],at:now)
        try expect(projection.dots.first?.notice.key.kind == .resetAnnounced,"unseen reset remains discoverable")
        for i in 0..<1000 {
            s.reset=reset("event-\(i)")
            let p=try state.project([s],stationBySubscription:["a":"one"],at:now)
            if let key=p.dots.first?.notice.key {_=state.firstAppearance(of:key,on:.sliver)}
            try state.acknowledgeDockOpen([s],at:now)
            try expect(state.retainedKeyCount <= 3,"inactive event keys are pruned, not unbounded history")
        }
    }
    try test("configured deadlines use the policy, including delayed callbacks") {
        var policy=DockVisibilityPolicy();policy.revealDwell=0.300;policy.leaveGrace=0.700;policy.staleLockRecovery=3;policy.arrivalGuard=0.400
        var state=DockVisibilityState(policy:policy), input=DockPresence();input.pointer = .wake
        try expect(try state.step(input,at:0).nextDeadline == policy.revealDwell,"configured dwell deadline")
        try expect(try state.step(input,at:policy.revealDwell-0.001).state == .sliver,"no hardcoded short reveal")
        _=try state.step(input,at:policy.revealDwell)
        try expect(!state.acceptsPress(at:policy.revealDwell+policy.arrivalGuard-0.001),"configured arrival guard")
        input.pointer = .outside
        try expect(try state.step(input,at:1).nextDeadline == 1+policy.leaveGrace,"configured grace")
        try expect(try state.step(input,at:100).didCollapse,"delayed callback evaluates absolute elapsed deadline")
    }
    try test("B06 rings stay fixed while selected period and time points change") {
        let five=DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:80,resetsAt:now.addingTimeInterval(7200),durationSeconds:18000)
        let week=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:20,resetsAt:now.addingTimeInterval(302400),durationSeconds:604800)
        var input=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[week,five]);input.dataState = .fresh
        var result=try DockInstrumentProjection.evaluate(input,now:now)
        try expect(result.outer?.windowID=="week" && result.inner?.windowID=="5h","D399: weekly outer, 5-hour inner")
        try expect(result.readout=="20%" && result.selectedWindowID=="week" && result.litTimePoints(positions:37)==19,"selected tightest quota, clock actual time")
        input.selectedWindowID="5h";input.showUsedPercent=true;result=try DockInstrumentProjection.evaluate(input,now:now)
        try expect(result.readout=="20%" && result.status == .normal && result.litTimePoints(positions:37)==23,"used display does not invert status; clock lights time elapsed (D129)")
        try expect(result.outer?.windowID=="week" && result.inner?.windowID=="5h","pin never swaps quota rings")
        input.windows=[week]; result=try DockInstrumentProjection.evaluate(input,now:now)
        try expect(result.outer?.windowID=="week" && result.inner==nil,"one weekly window uses the outer ring only")
        let day=DockQuotaWindowInput(id:"day",period:.day,label:"Day",remainingPercent:50,resetsAt:nil,durationSeconds:nil)
        let month=DockQuotaWindowInput(id:"month",period:.month,label:"Month",remainingPercent:30,resetsAt:nil,durationSeconds:nil)
        input.windows=[month,day,five];result=try DockInstrumentProjection.evaluate(input,now:now)
        try expect(result.outer?.windowID=="month" && result.inner?.windowID=="5h","D399: when weekly is absent the outer ring uses the longest window and the inner ring the shortest")
    }
    try test("D661 the number follows the window that stops the user first (CodexBar order)") {
        func win(_ id:String,_ period:DockQuotaPeriod,_ label:String,_ remaining:Double,reset:TimeInterval?,duration:TimeInterval,runOut:TimeInterval? = nil) -> DockQuotaWindowInput {
            var w=DockQuotaWindowInput(id:id,period:period,label:label,remainingPercent:remaining,resetsAt:reset.map{now.addingTimeInterval($0)},durationSeconds:duration)
            w.runOutAt=runOut.map{now.addingTimeInterval($0)};return w
        }
        func input(_ windows:[DockQuotaWindowInput]) -> DockInstrumentInput {
            var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:windows);i.dataState = .fresh;i.bindingWindowSelection=true;return i
        }
        let day:TimeInterval=86400,hour:TimeInterval=3600
        // Worked example 1: weekly 55% (runs out in 2d4h, before its reset in 5d4h) against 5h 46% resetting in 22 minutes (runs out after that).
        let week=win("week",.week,"Weekly",55,reset:5*day+4*hour,duration:7*day,runOut:2*day+4*hour)
        let five=win("5h",.fiveHour,"5h",46,reset:22*60,duration:5*hour,runOut:3.9*hour)
        var r=try DockInstrumentProjection.evaluate(input([week,five]),now:now)
        try expect(r.selectedWindowID=="week" && r.readout=="55%" && r.status == .warning,"example 1: the weekly window, amber from the forecast")
        try expect(abs((r.timeLeftFraction ?? 0)-(5*day+4*hour)/(7*day))<0.0001,"example 1: the outer time dots follow the weekly window")
        try expect(r.outer?.windowID=="week" && r.inner?.windowID=="5h","D399: the arcs stay weekly outer, 5h inner")
        // Example 2: the 5h window resets and is full again: the number stays on the weekly window.
        r=try DockInstrumentProjection.evaluate(input([week,win("5h",.fiveHour,"5h",100,reset:5*hour,duration:5*hour)]),now:now)
        try expect(r.selectedWindowID=="week" && r.readout=="55%","example 2: a reset 5h window does not take the centre")
        // Example 3: 5h 8% runs out in 40 minutes, before its reset in 2 hours and before the weekly run-out.
        r=try DockInstrumentProjection.evaluate(input([week,win("5h",.fiveHour,"5h",8,reset:2*hour,duration:5*hour,runOut:40*60)]),now:now)
        try expect(r.selectedWindowID=="5h" && r.readout=="8%" && r.status == .critical,"example 3: the 5h window, red")
        try expect(abs((r.timeLeftFraction ?? 0)-2*hour/(5*hour))<0.0001,"example 3: the time dots follow the 5h window")
        // Order: used up beats a forecast; the earliest run-out beats a lower number; no forecast falls back to least remaining.
        r=try DockInstrumentProjection.evaluate(input([week,win("5h",.fiveHour,"5h",0,reset:hour,duration:5*hour)]),now:now)
        try expect(r.selectedWindowID=="5h","a used-up window comes first")
        var full=input([week,win("5h",.fiveHour,"5h",0,reset:hour,duration:5*hour)]);full.fullWindowIDs=["5h"]
        try expect(try DockInstrumentProjection.evaluate(full,now:now).selectedWindowID=="week","a window that may run over is full, not used up (D507)")
        let early=win("5h",.fiveHour,"5h",70,reset:4*hour,duration:5*hour,runOut:hour)
        try expect(try DockInstrumentProjection.evaluate(input([week,early]),now:now).selectedWindowID=="5h","the earliest forecast run-out wins over a lower number")
        let plainWeek=win("week",.week,"Weekly",30,reset:5*day,duration:7*day),plainFive=win("5h",.fiveHour,"5h",60,reset:hour,duration:5*hour)
        try expect(try DockInstrumentProjection.evaluate(input([plainFive,plainWeek]),now:now).selectedWindowID=="week","no forecast: the least remaining")
        try expect(DockBindingWindow.rule([.init(id:"a",remaining:50,resetsAt:nil,runOutAt:nil)],now:now)?.id=="a","single candidate")
    }
    try test("D661a hysteresis: switch on a changed run-out state or 10 points, hold 10 minutes, reset leaves at once, pin never moves") {
        let hour:TimeInterval=3600
        func cand(_ id:String,_ remaining:Double,reset:TimeInterval = 5*hour,runOut:TimeInterval? = nil) -> DockBindingWindow.Candidate {
            .init(id:id,remaining:remaining,resetsAt:now.addingTimeInterval(reset),runOutAt:runOut.map{now.addingTimeInterval($0)})
        }
        func pick(_ list:[DockBindingWindow.Candidate],at offset:TimeInterval,_ memory:DockWindowSelectionMemory) -> String? {
            DockBindingWindow.select(list,now:now.addingTimeInterval(offset),memory:memory)?.id
        }
        // Both plain: a lower number alone must be 10 points lower and held for 10 minutes.
        var m=DockWindowSelectionMemory()
        try expect(pick([cand("week",40),cand("5h",50)],at:0,m)=="week","first choice is the rule's")
        try expect(pick([cand("week",40),cand("5h",31)],at:20*60,m)=="week","9 points lower does not switch")
        try expect(pick([cand("week",40),cand("5h",30)],at:20*60,m)=="5h","10 points lower switches after the hold")
        // The hold: a state change inside 10 minutes waits for the 10th.
        m=DockWindowSelectionMemory()
        try expect(pick([cand("week",40),cand("5h",50)],at:0,m)=="week","start")
        try expect(pick([cand("week",40),cand("5h",50,runOut:1800)],at:9*60,m)=="week","the run-out state changed but the hold is not over")
        try expect(pick([cand("week",40),cand("5h",50,runOut:1800)],at:10*60,m)=="5h","the run-out state changed and the hold is over")
        try expect(pick([cand("week",40),cand("5h",50,runOut:1800)],at:11*60,m)=="5h","stays")
        // A reset (the window drops out of the candidates) leaves at once, inside the hold.
        m=DockWindowSelectionMemory()
        try expect(pick([cand("week",40),cand("5h",20)],at:0,m)=="5h","5h chosen")
        try expect(pick([cand("week",40)],at:60,m)=="week","a window that reset leaves at once")
        try expect(pick([cand("week",40),cand("5h",100)],at:120,m)=="week","and a refilled 5h window does not pull the number back")
        // No memory: no hysteresis. A pinned window never reaches the selector.
        try expect(DockBindingWindow.select([cand("week",40),cand("5h",50)],now:now,memory:nil)?.id=="week","no memory, plain rule")
        let week=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:40,resetsAt:now.addingTimeInterval(5*hour),durationSeconds:604800)
        let five=DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:10,resetsAt:now.addingTimeInterval(hour),durationSeconds:18000)
        var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[week,five]);i.dataState = .fresh;i.selectedWindowID="week";i.bindingWindowSelection=true
        i.selectionMemory=DockWindowSelectionMemory()
        try expect(try DockInstrumentProjection.evaluate(i,now:now).selectedWindowID=="week","a pinned window never switches")
        i.selectedWindowID=nil
        try expect(try DockInstrumentProjection.evaluate(i,now:now).selectedWindowID=="5h","unpinned follows the rule")
        try expect(try DockInstrumentProjection.evaluate(i,now:now.addingTimeInterval(1)).selectedWindowID=="5h","and repeated evaluation is stable")
    }
    try test("D661-1 a used-up window beats a held forecast window even inside the 10-point gap") {
        let hour:TimeInterval=3600
        func cand(_ id:String,_ remaining:Double,runOut:TimeInterval? = nil) -> DockBindingWindow.Candidate {
            .init(id:id,remaining:remaining,resetsAt:now.addingTimeInterval(5*hour),runOutAt:runOut.map{now.addingTimeInterval($0)})
        }
        let m=DockWindowSelectionMemory()
        try expect(DockBindingWindow.select([cand("week",8,runOut:hour),cand("5h",60)],now:now,memory:m)?.id=="week","the forecast weekly window is held")
        // 11 minutes later 5h is used up while weekly is still 8% with its forecast: eight points apart.
        let later=now.addingTimeInterval(11*60)
        try expect(DockBindingWindow.select([cand("week",8,runOut:hour),cand("5h",0)],now:later,memory:m)?.id=="5h","used up is a different state from forecast")
        var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[
            DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:0,resetsAt:later.addingTimeInterval(hour),durationSeconds:18000),
            {var w=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:8,resetsAt:later.addingTimeInterval(5*hour),durationSeconds:604800);w.runOutAt=later.addingTimeInterval(hour);return w}()])
        i.dataState = .fresh;i.bindingWindowSelection=true;i.selectionMemory=DockWindowSelectionMemory()
        let r=try DockInstrumentProjection.evaluate(i,now:later)
        try expect(r.selectedWindowID=="5h" && r.readout=="0%" && r.status == .critical,"the centre shows the used-up 5h window in red")
    }
    try test("D661-2 a refilled window with the same ID is not held after its reset") {
        func cand(_ id:String,_ remaining:Double,reset:TimeInterval,runOut:TimeInterval? = nil) -> DockBindingWindow.Candidate {
            .init(id:id,remaining:remaining,resetsAt:now.addingTimeInterval(reset),runOutAt:runOut.map{now.addingTimeInterval($0)})
        }
        let m=DockWindowSelectionMemory()
        // Five minutes before its reset 5h is forecast to run out first and is selected.
        try expect(DockBindingWindow.select([cand("week",40,reset:5*3600,runOut:3600),cand("5h",5,reset:300,runOut:200)],now:now,memory:m)?.id=="5h","5h selected before its reset")
        // Just after the reset: same ID, new reset date, 100% remaining; no snapshot in between dropped it.
        let after=now.addingTimeInterval(330)
        try expect(DockBindingWindow.select([cand("week",40,reset:5*3600,runOut:3600),cand("5h",100,reset:330+18000)],now:after,memory:m)?.id=="week","the refilled 5h window releases at once")
        // Jitter in the reset date inside one cycle is not a reset.
        let k=DockWindowSelectionMemory()
        try expect(DockBindingWindow.select([cand("week",40,reset:5*3600),cand("5h",20,reset:3600)],now:now,memory:k)?.id=="5h","start")
        try expect(DockBindingWindow.select([cand("week",40,reset:5*3600),cand("5h",25,reset:3601)],now:now.addingTimeInterval(60),memory:k)?.id=="5h","a small date change before the reset keeps the hold")
    }
    try test("D661-3 only the widget opts into the binding-window choice; the menu readout keeps the least remaining") {
        let hour:TimeInterval=3600,day:TimeInterval=86400
        var week=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:55,resetsAt:now.addingTimeInterval(5*day),durationSeconds:7*day)
        week.runOutAt=now.addingTimeInterval(2*day)
        var five=DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:46,resetsAt:now.addingTimeInterval(22*60),durationSeconds:5*hour)
        five.runOutAt=now.addingTimeInterval(3.9*hour)
        var menu=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[week,five]);menu.dataState = .fresh
        var widget=menu;widget.bindingWindowSelection=true;widget.selectionMemory=DockWindowSelectionMemory()
        try expect(try DockInstrumentProjection.evaluate(widget,now:now).readout=="55%","the widget shows weekly")
        try expect(try DockInstrumentProjection.evaluate(menu,now:now).readout=="46%","the menu input never opts in, so it keeps 46%")
        try expect(try DockInstrumentProjection.evaluate(menu,now:now).selectedWindowID=="5h","and again after a widget evaluation")
    }
    try test("D661a A1 tag: only with two or more windows, localized, clear of the dot and the alias line") {
        let week=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:20,resetsAt:nil,durationSeconds:nil)
        let five=DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:80,resetsAt:nil,durationSeconds:nil)
        var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[week,five]);i.dataState = .fresh;i.bindingWindowSelection=true
        try expect(try DockInstrumentProjection.evaluate(i,now:now).windowTag=="周","weekly in Chinese")
        i.englishLabels=true
        try expect(try DockInstrumentProjection.evaluate(i,now:now).windowTag=="wk","weekly in English")
        i.selectedWindowID="5h"
        try expect(try DockInstrumentProjection.evaluate(i,now:now).windowTag=="5h","5h in both languages")
        i.windows=[week]
        try expect(try DockInstrumentProjection.evaluate(i,now:now).windowTag==nil,"a single window has no tag")
        try expect(DockBindingWindow.tag(period:.day,english:false)=="日" && DockBindingWindow.tag(period:.month,english:true)=="mo" && DockBindingWindow.tag(period:.other,english:true)==nil,"other general windows")
        // Geometry at the large size (u = 1): readout 56 x 16, alert dot at +22 (12 wide), alias line 56 x 12 at -12.
        for (d,numberAdvance) in [(CGFloat(52),CGFloat(31.2)),(CGFloat(44),CGFloat(26.4))] {
            let u=d/52
            let readout=CGRect(x:-28*u,y:-8*u,width:56*u,height:16*u)
            let dot=CGRect(x:16*u,y:-6*u,width:12*u,height:12*u),alias=CGRect(x:-28*u,y:-18*u,width:56*u,height:12*u)
            let size=DockWindowTagGeometry.pointSize(diameter:d)
            let rect=DockWindowTagGeometry.rect(readout:readout,numberAdvance:numberAdvance,tagAdvance:size*1.1,tagHeight:ceil(size*1.2),gap:2.6*u,avoiding:[dot,alias])
            try expect(rect != nil,"the tag fits at d=\(d)")
            if let rect {
                try expect(rect.maxX<=readout.midX-numberAdvance/2,"the tag ends left of the number")
                try expect(!rect.intersects(dot) && !rect.intersects(alias),"the tag never touches the dot or the alias line")
                try expect(abs(rect.midY-readout.midY)<0.001,"the tag shares the number's centre line")
            }
        }
        try expect(DockWindowTagGeometry.pointSize(diameter:52)==8.5 && DockWindowTagGeometry.pointSize(diameter:30)==6.5,"size 8.5 u with a 6.5 pt floor")
        try expect(DockWindowTagGeometry.rect(readout:CGRect(x:0,y:0,width:56,height:16),numberAdvance:30,tagAdvance:8,tagHeight:10,gap:2,avoiding:[CGRect(x:0,y:0,width:20,height:16)])==nil,"a blocked tag is dropped, never overlapped")
    }
    try test("D399 urgency shows on the inner ring by colour and brightness, not by position") {
        func reading(five:Double,week:Double) throws -> DockInstrumentReading {
            let a=DockQuotaWindowInput(id:"5h",period:.fiveHour,label:"5h",remainingPercent:five,resetsAt:nil,durationSeconds:nil)
            let b=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:week,resetsAt:nil,durationSeconds:nil)
            var i=DockInstrumentInput(id:"s",name:"Synthetic",windows:[a,b]);i.dataState = .fresh
            return try DockInstrumentProjection.evaluate(i,now:now)
        }
        let urgent=try reading(five:10,week:90), calm=try reading(five:90,week:90)
        try expect(urgent.outer?.windowID=="week" && urgent.inner?.windowID=="5h","urgent 5 h keeps its inner position")
        try expect(urgent.inner?.status == .critical && urgent.outer?.status == .normal,"urgent 5 h ring takes its own status colour")
        try expect(urgent.readout=="10%" && urgent.selectedWindowID=="5h","the centre number stays the window with least remaining")
        try expect(DockRingBrightness.arcOpacity(base:0.85,status:.critical,isInner:true)==1 && DockRingBrightness.arcOpacity(base:0.85,status:.warning,isInner:true)==1,"urgent inner arcs draw at full brightness")
        try expect(DockRingBrightness.arcOpacity(base:0.85,status:.normal,isInner:true)==0.85 && DockRingBrightness.arcOpacity(base:0.85,status:.critical,isInner:false)==0.85,"calm inner and any outer arcs keep the recipe brightness")
        try expect(calm.inner?.status == .normal,"a calm 5 h ring stays normal")
        let low=try reading(five:90,week:10)
        try expect(low.outer?.status == .critical && low.inner?.status == .normal && low.selectedWindowID=="week","a tight weekly shows on the outer ring and the centre")
    }
    try test("D399 a single-window subscription shows one ring") {
        for period in [DockQuotaPeriod.fiveHour,.week] {
            let w=DockQuotaWindowInput(id:"only",period:period,label:"Only",remainingPercent:40,resetsAt:nil,durationSeconds:nil)
            var i=DockInstrumentInput(id:"s",name:"Synthetic",windows:[w]);i.dataState = .fresh
            let r=try DockInstrumentProjection.evaluate(i,now:now)
            try expect(r.outer?.windowID=="only" && r.inner==nil,"one window is the outer ring alone")
        }
    }
    try test("B06 boundary status and unknown/stale/passed resets are not invented fuel") {
        // D539: inclusive fixed thresholds, plus an independent run-out forecast.
        for (r,expected) in [(0.0,DockQuotaStatus.critical),(25.0,.critical),(25.01,.warning),(26.0,.warning),(50.0,.warning),(50.01,.normal),(51.0,.normal),(100.0,.normal)] {
            let w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:r,resetsAt:nil,durationSeconds:nil)
            var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[w]);i.dataState = .fresh
            let p=try DockInstrumentProjection.evaluate(i,now:now)
            try expect(p.status==expected && p.timeLeftFraction==nil,"quota threshold with unknown reset time")
        }
        // Above 50%, the estimate warns only while it still runs out before reset.
        for (runOut,reset,expected) in [(3600.0,7200.0,DockQuotaStatus.warning),(7200.0,7200.0,.normal),(9000.0,7200.0,.normal),(-60.0,7200.0,.normal)] {
            var w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:60,resetsAt:now.addingTimeInterval(reset),durationSeconds:18000)
            w.runOutAt=now.addingTimeInterval(runOut)
            var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[w]);i.dataState = .fresh
            let p=try DockInstrumentProjection.evaluate(i,now:now)
            try expect(p.status==expected && p.outer?.status==expected,"decision 2: amber = run-out before reset (\(runOut) vs \(reset))")
        }
        do {
            var w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:20,resetsAt:now.addingTimeInterval(7200),durationSeconds:18000)
            w.runOutAt=now.addingTimeInterval(600)
            var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[w]);i.dataState = .fresh
            try expect(try DockInstrumentProjection.evaluate(i,now:now).status == .critical,"red wins over amber at or under the red line")
        }
        var w=DockQuotaWindowInput(id:"month",period:.month,label:"Monthly",remainingPercent:30,resetsAt:now.addingTimeInterval(5000),durationSeconds:nil)
        var i=DockInstrumentInput(id:"sub",name:"Synthetic",windows:[w]);i.dataState = .fresh
        try expect(try DockInstrumentProjection.evaluate(i,now:now).litTimePoints(positions:37)==nil,"no invented thirty-day month")
        w.durationSeconds=31*86400;i.windows=[w]
        try expect(try DockInstrumentProjection.evaluate(i,now:now).litTimePoints(positions:37)==1,"any positive actual time retains one point")
        i.dataState = .stale;let old=try DockInstrumentProjection.evaluate(i,now:now)
        try expect(old.dataState == .stale && old.readout=="--" && old.outer?.fraction==nil && old.litTimePoints(positions:37)==nil,"stale is neither zero nor full")
        i.dataState = .fresh;i.windows[0].resetsAt=now
        try expect(try DockInstrumentProjection.evaluate(i,now:now).readout=="--","passed reset retires quota")
    }
    try test("D539 owner weekly reading, settings changes and retained colour") {
        var weekly = DockQuotaWindowInput(id: "weekly", period: .week, label: "Week", remainingPercent: 26,
                                         resetsAt: now.addingTimeInterval(160 * 3600), durationSeconds: 168 * 3600)
        var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [weekly])
        input.dataState = .fresh
        try expect(try DockInstrumentProjection.evaluate(input, now: now).outer?.status == .warning, "26% with 6d16h left is yellow")
        try expect(DockCardAlertRule.alert(input: input, now: now)?.severity == .warning, "the card shares the threshold")
        weekly.remainingPercent = 24; input.windows = [weekly]
        try expect(try DockInstrumentProjection.evaluate(input, now: now).status == .critical, "24% is red")
        weekly.remainingPercent = 45; input.windows = [weekly]
        try expect(try DockInstrumentProjection.evaluate(input, now: now, yellowBelow: 40).status == .normal, "the selected warning threshold is used")
        try expect(DockCardAlertRule.alert(input: input, yellowBelow: 40, now: now) == nil, "the card uses the changed threshold")
        weekly.validity = .retained(observedAt: now.addingTimeInterval(-1800), until: now.addingTimeInterval(3600))
        input.windows = [weekly]; input.dataState = .stale
        let retained = try DockInstrumentProjection.evaluate(input, now: now)
        try expect(retained.remainingPercent == 45 && retained.status == .unknown, "retained value has neutral colour")
    }
    try test("D129 clock dots follow the remaining/used choice") {
        func lit(_ left:Double,used:Bool)throws->Int?{
            let w=DockQuotaWindowInput(id:"w",period:.fiveHour,label:"5h",remainingPercent:50,resetsAt:now.addingTimeInterval(18000*left),durationSeconds:18000)
            var i=DockInstrumentInput(id:"s",name:"Synthetic",windows:[w]);i.dataState = .fresh;i.showUsedPercent=used
            return try DockInstrumentProjection.evaluate(i,now:now).litTimePoints(positions:37)
        }
        let a1:Int?=try lit(0.4,used:false), a2:Int?=try lit(0.4,used:true)
        try expect(a1==15,"remaining mode lights time left")
        try expect(a2==23,"used mode lights time elapsed")
        let b1:Int?=try lit(1,used:false), b2:Int?=try lit(1,used:true)
        try expect(b1==37 && b2==0,"full time left: all dots remaining, none used")
        let c1:Int?=try lit(0.0001,used:false), c2:Int?=try lit(0.0001,used:true)
        try expect(c1==1 && c2==37,"time almost gone: one dot remaining, all dots used")
        let d1:Int?=try lit(0.5,used:false), d2:Int?=try lit(0.5,used:true)
        try expect(d1==19 && d2==19,"half time lights the same count in both modes")
    }
    try test("D130 quota arcs follow the remaining/used choice; colours stay keyed to remaining") {
        func reading(_ r:Double,used:Bool)throws->DockInstrumentReading{
            let a=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"Short",remainingPercent:r,resetsAt:nil,durationSeconds:nil)
            let b=DockQuotaWindowInput(id:"week",period:.week,label:"Long",remainingPercent:100-r,resetsAt:nil,durationSeconds:nil)
            var i=DockInstrumentInput(id:"s",name:"Synthetic",windows:[a,b]);i.dataState = .fresh;i.showUsedPercent=used
            return try DockInstrumentProjection.evaluate(i,now:now)
        }
        let levels:[Double]=[0,10,25,40,50,75,100]
        for r in levels {
            let rem=try reading(r,used:false),used=try reading(r,used:true)
            let remOuter:Double=rem.outer?.fraction ?? -1, remInner:Double=rem.inner?.fraction ?? -1
            let usedOuter:Double=used.outer?.fraction ?? -1, usedInner:Double=used.inner?.fraction ?? -1
            let remTruth:Double=used.inner?.remainingFraction ?? -1
            try expect(abs(remInner-r/100)<1e-9 && abs(remOuter-(100-r)/100)<1e-9,"remaining mode arcs = remaining")
            try expect(abs(usedInner-(1-r/100))<1e-9 && abs(usedOuter-r/100)<1e-9,"used mode arcs = used")
            try expect(rem.outer?.status==used.outer?.status && rem.inner?.status==used.inner?.status && rem.status==used.status,"colours identical across modes")
            try expect(rem.inner?.remainingFraction==used.inner?.remainingFraction && abs(remTruth-r/100)<1e-9,"remaining truth identical across modes")
        }
        let empty=try reading(0,used:true),full=try reading(100,used:true)
        try expect(empty.inner?.fraction==1 && empty.inner?.status == .critical && empty.inner?.remainingFraction==0,"0% remaining: full used arc, still critical and used-up")
        try expect(full.inner?.fraction==0 && full.inner?.status == .normal && full.inner?.remainingFraction==1,"100% remaining: empty used arc, still normal")
        let unknown=DockQuotaArc(windowID:"x",fraction:nil,status:.unknown)
        try expect(unknown.remainingFraction==nil,"unknown stays unknown")
    }
    try test("configured critical thresholds include equality for saved and new choices") {
        for threshold in [40.0, 30, 25, 20, 15, 10] {
            for remaining in [threshold - 0.01, threshold, threshold + 0.01] {
                let window = DockQuotaWindowInput(id:"quota",period:.fiveHour,label:"Quota",remainingPercent:remaining,resetsAt:nil,durationSeconds:nil)
                var input = DockInstrumentInput(id:"sub",name:"Synthetic",windows:[window]);input.dataState = .fresh
                for used in [false,true] {
                    input.showUsedPercent = used
                    let reading = try DockInstrumentProjection.evaluate(input,now:now,redBelow:threshold)
                    let expected:DockQuotaStatus = remaining <= threshold ? .critical:.warning
                    try expect(reading.status == expected && reading.outer?.status == expected,"readout mode never changes inclusive remaining threshold on a single-window ring")
                }
            }
        }
    }
    try test("B06 working effect requires distinct matching fresh observed output") {
        for n in [0,1,2,6] {
            var active=Set<String>()
            for id in 0..<6 {
                let sid="sub-\(id)", w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:60,resetsAt:nil,durationSeconds:nil)
                var i=DockInstrumentInput(id:sid,name:"Synthetic",windows:[w]);i.dataState = .fresh
                i.working=DockWorkingSignal(subscriptionID:sid,bindingVerified:true,fresh:true,observedOutput:id<n)
                if try DockInstrumentProjection.evaluate(i,now:now).jetEligible {active.insert(sid)}
            }
            try expect(active.count==n,"working ID count is exact, no shared-source duplication")
        }
        let w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:0,resetsAt:nil,durationSeconds:nil)
        var i=DockInstrumentInput(id:"sub-a",name:"Same maker",windows:[w]);i.dataState = .fresh
        for binding in [String?.none,"sub-b"] {
            i.working=DockWorkingSignal(subscriptionID:binding,bindingVerified:true,fresh:true,observedOutput:true)
            try expect(!(try DockInstrumentProjection.evaluate(i,now:now).jetEligible),"ambiguous/mismatched session lights neither subscription")
        }
        i.working=DockWorkingSignal(subscriptionID:"sub-a",bindingVerified:true,fresh:true,observedOutput:true)
        try expect(try DockInstrumentProjection.evaluate(i,now:now).jetEligible,"zero remains known critical while observed output uses credits")
        i.windows[0].remainingPercent=nil
        try expect(!(try DockInstrumentProjection.evaluate(i,now:now).jetEligible),"unknown selected status does not invent a jet colour")
    }
    if let i=CommandLine.arguments.firstIndex(of:"--receipt"), i+1<CommandLine.arguments.count {
        let value:[String:Any]=["schemaVersion":1,"testGroups":groups,"assertions":assertions,"result":"passed","uiLaunched":false,"fixtureClock":"2023-11-14T22:13:20Z"]
        try JSONSerialization.data(withJSONObject:value,options:[.prettyPrinted,.sortedKeys]).write(to:URL(fileURLWithPath:CommandLine.arguments[i+1]),options:.atomic)
    }
    func layouts(_ displays:[DockDisplayArea],scale:CGFloat=1)->[DockEdgeLayout]{
        displays.flatMap{d in DockEdgeGeometry.allowedEdges.map{edge in
            let size=edge.isHorizontal ? CGSize(width:240*scale,height:80*scale):CGSize(width:80*scale,height:240*scale)
            return DockEdgeLayout(displayID:d.id,edge:edge,expandedSize:size,sliverLength:240*scale,sliverThickness:3*scale,hoverRects:[CGRect(origin:.zero,size:size)])
        }}
    }
    try test("B07 placement: visible-frame containment, registered scaling and fixed wake"){
        let frame=CGRect(x:-1000,y:600,width:1000,height:800),d=DockDisplayArea(id:"display",frame:frame,visibleFrame:frame)
        for scale in [CGFloat(0.8),1,1.3]{for edge in DockEdgeGeometry.allowedEdges{
            let p=try DockEdgeGeometry.resolve(preference:.init(displayID:d.id,edge:edge),displays:[d],layouts:layouts([d],scale:scale),pointer:nil,primaryID:d.id)!
            try expect(d.usableFrame.contains(p.frame) && d.usableFrame.contains(p.sliverFrame) && d.usableFrame.contains(p.wakeFrame),"all painted/wake frames stay usable")
            let thickness=edge.isHorizontal ? p.sliverFrame.height:p.sliverFrame.width
            let wake=edge.isHorizontal ? p.wakeFrame.height:p.wakeFrame.width
            try expect(abs(thickness-3*scale)<0.0001 && wake==20,"registered sliver scales, physical wake does not")
            let along=edge.isHorizontal ? p.frame.minX-d.usableFrame.minX:p.frame.minY-d.usableFrame.minY
            try expect(along>=24,"physical hot-corner clearance")
            try expect(p.edge == edge,"every allowed edge, the top one included, rests on itself")
            if edge == .top { try expect(p.frame.maxY == d.usableFrame.maxY && p.sliverFrame.maxY == d.usableFrame.maxY,"the top edge rests flush with the usable top") }
        }}
    }
    try test("B07 Q8 seams: partial, negative, above and surrounded displays retain their edge"){
        let a=DockDisplayArea(id:"a",frame:CGRect(x:0,y:0,width:1000,height:800),visibleFrame:CGRect(x:0,y:0,width:1000,height:800))
        let b=DockDisplayArea(id:"b",frame:CGRect(x:1000,y:400,width:800,height:400),visibleFrame:CGRect(x:1000,y:400,width:800,height:400))
        let p=try DockEdgeGeometry.resolve(preference:.init(displayID:"a",edge:.right,alongFraction:0.9),displays:[a,b],layouts:layouts([a,b]),pointer:nil,primaryID:"a")!
        try expect(p.displayID == "a" && p.edge == .right && p.frame.minY >= 400 && p.frame.maxX == a.usableFrame.maxX,
                   "the preferred anchor may place the panel along the shared interval")
        let y = p.wakeFrame.midY
        try expect(DockEdgeGeometry.canWake(at:CGPoint(x:999,y:y),placement:p,displays:[a,b]),"the strip wakes from inside its display")
        try expect(!DockEdgeGeometry.canWake(at:CGPoint(x:1000,y:y),placement:p,displays:[a,b]),"the neighbouring side of the seam cannot wake it")
        let left=DockDisplayArea(id:"left",frame:CGRect(x:-1000,y:0,width:1000,height:800),visibleFrame:CGRect(x:-1000,y:0,width:1000,height:800))
        let q=try DockEdgeGeometry.resolve(preference:.init(displayID:"left",edge:.right),displays:[a,left],layouts:layouts([a,left]),pointer:nil,primaryID:"a")!
        try expect(q.displayID == left.id && q.edge == .right && q.frame.maxX == left.usableFrame.maxX,"negative-origin adjoining seam keeps its edge")
        let above=DockDisplayArea(id:"above",frame:CGRect(x:0,y:800,width:1000,height:800),visibleFrame:CGRect(x:0,y:800,width:1000,height:800))
        let r=try DockEdgeGeometry.resolve(preference:.init(displayID:"above",edge:.bottom),displays:[a,above],layouts:layouts([a,above]),pointer:nil,primaryID:"a")!
        try expect(r.displayID == above.id && r.edge == .bottom && r.frame.minY == above.usableFrame.minY,"the upper display keeps its adjoining bottom edge")
        let right=DockDisplayArea(id:"right",frame:CGRect(x:1000,y:0,width:1000,height:800),visibleFrame:CGRect(x:1000,y:0,width:1000,height:800))
        let below=DockDisplayArea(id:"below",frame:CGRect(x:0,y:-800,width:1000,height:800),visibleFrame:CGRect(x:0,y:-800,width:1000,height:800))
        let all=[a,left,right,below]
        let retained=try DockEdgeGeometry.resolve(preference:.init(displayID:"a",edge:.right),displays:all,layouts:layouts(all),pointer:CGPoint(x:500,y:400),primaryID:"a")!
        try expect(retained.displayID == a.id && retained.edge == .right,"a display bordered on all supported edges keeps the saved display and edge")
        try expect(DockEdgeGeometry.canWake(at:CGPoint(x:retained.wakeFrame.midX,y:retained.wakeFrame.midY),placement:retained,displays:all),"the inner-edge wake region stays on the saved display")
    }
    try test("B07 resting placement preserves position while pointer moves"){
        let a=DockDisplayArea(id:"a",frame:CGRect(x:0,y:0,width:1000,height:800),visibleFrame:CGRect(x:0,y:0,width:1000,height:800))
        let b=DockDisplayArea(id:"b",frame:CGRect(x:1000,y:0,width:1000,height:800),visibleFrame:CGRect(x:1000,y:0,width:1000,height:800))
        // A missing saved display falls back to the primary display and keeps the registered edge.
        let selected=layouts([a,b]).filter{$0.edge == .right}
        for pinned in [Optional("a"),Optional("removed"),nil]{
            let preference=DockEdgePreference(displayID:pinned,edge:.right,alongFraction:0.4)
            let lower=try DockEdgeGeometry.resolve(preference:preference,displays:[a,b],layouts:selected,pointer:CGPoint(x:500,y:180),primaryID:"a")!
            let upper=try DockEdgeGeometry.resolve(preference:preference,displays:[a,b],layouts:selected,pointer:CGPoint(x:500,y:620),primaryID:"a")!
            try expect(lower.displayID == "a" && upper.displayID == "a" && lower.edge == .right && upper.edge == .right,"a registered inner edge remains available on the intended display")
            try expect(lower.frame == upper.frame && lower.sliverFrame == upper.sliverFrame,"ordinary pointer motion must not vertically move expanded dock or sliver")
            try expect(abs(lower.alongFraction-0.4)<0.0001,"fallback preserves stored along-edge intent")
            let drop=try DockEdgeGeometry.resolve(preference:preference,displays:[a,b],layouts:selected,pointer:CGPoint(x:1999,y:620),primaryID:"a",nearest:true)!
            try expect(drop.frame != lower.frame,"an explicit nearest drag/drop may change along-edge position")
        }
    }
    try test("B07 migration/drop: missing display, top below the menu bar and no floating"){
        let f=CGRect(x:0,y:0,width:1000,height:800),d=DockDisplayArea(id:"primary",frame:f,visibleFrame:f)
        let top=try DockEdgeGeometry.resolve(preference:.init(displayID:d.id,edge:.top),displays:[d],layouts:layouts([d]),pointer:nil,primaryID:d.id)!
        try expect(top.edge == .top && top.frame.maxY == 800 && top.wakeFrame.maxY == 800,"a saved top edge rests on the top edge (A-1106-4)")
        let menuBar=DockDisplayArea(id:"primary",frame:f,visibleFrame:CGRect(x:0,y:0,width:1000,height:776))
        let below=try DockEdgeGeometry.resolve(preference:.init(displayID:d.id,edge:.top,alongFraction:0.5),displays:[menuBar],layouts:layouts([menuBar]),pointer:nil,primaryID:d.id)!
        try expect(below.edge == .top && below.frame.maxY == 776 && menuBar.visibleFrame.contains(below.frame),"the top edge sits below the menu bar, inside visibleFrame")
        let dropTop=try DockEdgeGeometry.resolve(preference:.init(displayID:"removed"),displays:[menuBar],layouts:layouts([menuBar]),pointer:CGPoint(x:450,y:770),primaryID:d.id,nearest:true)!
        try expect(dropTop.edge == .top && dropTop.frame.maxY == 776,"a drop near the top snaps to the top edge")
        let bottom=try DockEdgeGeometry.resolve(preference:.init(displayID:"removed"),displays:[d],layouts:layouts([d]),pointer:CGPoint(x:450,y:5),primaryID:d.id,nearest:true)!
        try expect(bottom.edge == .bottom && bottom.frame.minY==0,"nearest drop snaps, never floats")
        let reserved=DockDisplayArea(id:"primary",frame:f,visibleFrame:CGRect(x:0,y:50,width:1000,height:724))
        let avoid=try DockEdgeGeometry.resolve(preference:.init(displayID:d.id,edge:.bottom),displays:[reserved],layouts:layouts([reserved]),pointer:CGPoint(x:450,y:55),primaryID:d.id)!
        try expect(avoid.edge == .bottom && avoid.frame.minY == reserved.visibleFrame.minY && reserved.visibleFrame.contains(avoid.frame),"the saved bottom edge sits above the system Dock reservation")
        try expect(try DockEdgeGeometry.resolve(preference:.init(),displays:[],layouts:[],pointer:nil,primaryID:nil)==nil,"empty screens do not invent a frame")
    }
    try test("B07 registration: asymmetric full bounds keep the supplied sliver anchor"){
        let f=CGRect(x:0,y:0,width:1000,height:800),d=DockDisplayArea(id:"d",frame:f,visibleFrame:f)
        let layout=DockEdgeLayout(displayID:"d",edge:.right,expandedSize:CGSize(width:80,height:240),sliverLength:200,sliverThickness:3,hoverRects:[],alongAnchor:80)
        let p=try DockEdgeGeometry.resolve(preference:.init(displayID:"d",edge:.right),displays:[d],layouts:[layout],pointer:nil,primaryID:"d")!
        try expect(p.sliverFrame.midY==400 && p.frame.minY==320,"registered anchor, not expanded bounding-box centre")
        try expect(p.globalHoverRects.isEmpty,"no invented painted regions")
    }
    try test("B07 lifecycle: suspension and fresh geometry never reuse actionable arrival state"){
        var v=DockVisibilityState(),presence=DockPresence();presence.autoHide=false
        _=try v.step(presence,at:0,intent:.lifecycleCancel)
        try expect(!v.acceptsPress(at:0.1) && v.acceptsPress(at:0.3),"non-auto-hide reflow keeps arrival guard")
        presence.lifecycleActive=false;let paused=try v.step(presence,at:0.4)
        try expect(paused.state == .suppressed(.lifecycle) && paused.nextDeadline==nil,"lifecycle is an explicit suppression")
    }
    try test("B08 card: opens on arrival (no ring dwell, Pulse select), shared corridor ownership and true pins"){
        var card=DockCardInteraction()
        try card.step(catalogue:["a","b"],hoveredID:"a",insideShared:true,parentOwnsHide:true,parentExpanded:true,menuActuallyOpen:false,at:0)
        try expect(card.visibility == .hover("a") && card.nextDeadline==nil,"a ring's card opens on arrival, no dwell")
        try card.step(catalogue:["a","b"],hoveredID:nil,insideShared:false,parentOwnsHide:true,parentExpanded:true,menuActuallyOpen:false,at:1)
        try expect(card.visibility == .hover("a") && abs((card.nextDeadline ?? 0)-1.15)<1e-9,"the first outside sample arms the 150 ms leave sample")
        try card.step(catalogue:["a","b"],hoveredID:nil,insideShared:false,parentOwnsHide:true,parentExpanded:false,menuActuallyOpen:false,at:20)
        try expect(card.visibility == .hidden,"parent suppression closes the hover card")
        try card.step(catalogue:["b"],hoveredID:nil,insideShared:false,parentOwnsHide:true,parentExpanded:false,menuActuallyOpen:false,at:21)
        try expect(card.visibility == .hidden,"removed subscription cannot retain a card")
        try card.step(catalogue:["a","b"],hoveredID:"b",insideShared:true,parentOwnsHide:true,parentExpanded:true,menuActuallyOpen:false,carrying:true,at:22)
        try expect(card.visibility == .hidden,"nothing opens while the widget is carried")
        try card.step(catalogue:["a","b"],hoveredID:"b",insideShared:true,parentOwnsHide:true,parentExpanded:true,menuActuallyOpen:false,at:23)
        try expect(card.visibility == .hidden,"the drop alone reopens nothing under the carried pointer")
    }
    try test("refresh sweep preserves the admitted endpoint and honors Reduce Motion") {
        try expect(DockRefreshSweep.fraction(elapsed: 0, target: 0.75, reduceMotion: false) == 0, "starts empty")
        try expect(abs((DockRefreshSweep.fraction(elapsed: 0.3, target: 0.75, reduceMotion: false) ?? 0) - 0.65625) < 0.000001, "cubic ease-out midpoint")
        try expect(DockRefreshSweep.fraction(elapsed: 0.6, target: 0.75, reduceMotion: false) == 0.75, "ends at admitted value")
        try expect(DockRefreshSweep.fraction(elapsed: 0, target: 0.75, reduceMotion: true) == 0.75, "Reduce Motion is static")
        try expect(DockRefreshSweep.fraction(elapsed: 0, target: .nan, reduceMotion: false) == nil, "invalid values are rejected")
        // G3-98: fade out, hidden until the result lands (cap 3 s), fade in; never counts; Reduce Motion never dims.
        func al(_ e: Double, _ r: Double? = nil) -> Double { DockRefreshSweep.readoutAlpha(elapsed: e, resolvedAt: r, reduceMotion: false) }
        try expect(al(0) == 1 && al(0.15) == 0, "fades out in 0.15 s")
        try expect(al(1.2) == 0 && al(2.9) == 0, "stays hidden past the sweep while no result has landed")
        try expect(abs(al(1.0, 0.8) - 1) < 0.000001, "fades in from the moment the result landed")
        try expect(al(0.5, 0.3) > 0.999, "a quick result returns the number promptly")
        try expect(al(0.15, 0.05) == 0 && abs(al(0.2, 0.05) - 1.0 / 3) < 0.000001 && al(0.4, 0.05) > 0.999, "an instant failure still completes the fade-out first")
        try expect(al(3.0) == 0 && al(3.15) > 0.999, "timeout fades the number back in at 3 s")
        try expect(abs(DockRefreshSweep.readoutEnd(resolvedAt: nil) - 3.15) < 0.000001 && DockRefreshSweep.readoutEnd(resolvedAt: 0.2) == 0.6, "loop end follows the result")
        try expect(stride(from: 0.0, through: 3.2, by: 0.01).allSatisfy { (0...1).contains(al($0)) }, "alpha stays in range")
        try expect(DockRefreshSweep.readoutAlpha(elapsed: 0.3, resolvedAt: nil, reduceMotion: true) == 1, "Reduce Motion swaps instantly, no fade")
    }
    try test("B08 independent card:leave and menu protection without a repeat loop"){
        var card=DockCardInteraction()
        try card.step(catalogue:["a"],hoveredID:"a",insideShared:true,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:false,at:0)
        try card.step(catalogue:["a"],hoveredID:"a",insideShared:true,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:false,at:0.25)
        try card.step(catalogue:["a"],hoveredID:nil,insideShared:false,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:true,at:5)
        try expect(card.visibility == .hover("a") && card.nextDeadline==nil,"actual menu stays protected beyond2s")
        try card.step(catalogue:["a"],hoveredID:nil,insideShared:false,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:false,at:6)
        try expect(abs((card.nextDeadline ?? 0)-6.15)<1e-9,"standalone leave is one 150 ms sample")
        try card.step(catalogue:["a"],hoveredID:nil,insideShared:false,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:false,at:6.2)
        try expect(card.visibility == .hidden,"standalone leave hides")
        card.dismiss();try expect(card.visibility == .hidden,"dismiss closes the card")
        try rejects(.invalidTime){try card.step(catalogue:["a"],hoveredID:nil,insideShared:false,parentOwnsHide:false,parentExpanded:true,menuActuallyOpen:false,at:1)}
    }
    try test("B08 nozzle:along threshold,canonical preview,RM and single host order request"){
        let prefs=DockSubscriptionPreferences(order:["missing","a","b","c","d"]),catalogue=["a","b","c","d"]
        let targets=[DockReorderTarget(id:"a",along:0),.init(id:"b",along:20),.init(id:"c",along:40)]
        var gesture=DockNozzleInteraction();try gesture.begin(id:"a",along:0,overflow:false,targets:targets,catalogue:catalogue,preferences:prefs)
        try gesture.move(along:5,reducedMotion:false);try expect(gesture.preview==nil,"strictly more than5 along points")
        try gesture.move(along:38,reducedMotion:false)
        try expect(gesture.preview?.order == ["b","c","a","d"] && gesture.preview?.neighbourYieldSeconds==0.15,"canonical original-target preview")
        try expect(prefs.order == ["missing","a","b","c","d"],"preview writes no preferences")
        if case .order(let request)=try gesture.release(insideMain:true,overSameSource:false,catalogue:catalogue,preferences:prefs){
            try expect(request.expected==prefs && request.proposed.order==["missing","b","c","a","d"],"intent preserves reconnect slot and baseline")
        }else{throw CheckFailure(description:"missing order request")}
        if case .none=try gesture.release(insideMain:true,overSameSource:true,catalogue:catalogue,preferences:prefs){}else{throw CheckFailure(description:"double release")}
        try gesture.begin(id:"a",along:0,overflow:false,targets:targets,catalogue:catalogue,preferences:prefs)
        try gesture.move(along:38,reducedMotion:true);try expect(gesture.preview?.neighbourYieldSeconds==0,"RM instant yield")
        if case .none=try gesture.release(insideMain:false,overSameSource:false,catalogue:catalogue,preferences:prefs){}else{throw CheckFailure(description:"outside drop committed")}
    }
    try test("B08 overflow/stale/rejected geometry never reorders or accidentally clicks"){
        let prefs=DockSubscriptionPreferences(),ids=["a","b","c"],targets=[DockReorderTarget(id:"a",along:0),.init(id:"b",along:20)]
        var gesture=DockNozzleInteraction();try gesture.begin(id:"c",along:0,overflow:true,targets:targets,catalogue:ids,preferences:prefs)
        try gesture.move(along:30,reducedMotion:false);try expect(gesture.overflowHelpNeeded && gesture.preview==nil,"overflow drag is help only")
        if case .none=try gesture.release(insideMain:false,overSameSource:true,catalogue:ids,preferences:prefs){}else{throw CheckFailure(description:"overflow drag clicked")}
        try gesture.begin(id:"c",along:0,overflow:true,targets:targets,catalogue:ids,preferences:prefs)
        if case .click("c")=try gesture.release(insideMain:false,overSameSource:true,catalogue:ids,preferences:prefs){}else{throw CheckFailure(description:"overflow tap lost")}
        try gesture.begin(id:"a",along:0,overflow:false,targets:targets,catalogue:ids,preferences:prefs)
        try gesture.move(along:25,reducedMotion:false,canPreview:{_ in false});try expect(gesture.preview==nil,"alias/pitch overflow rejects preview")
        gesture.cancel();try gesture.begin(id:"a",along:0,overflow:false,targets:targets,catalogue:ids,preferences:prefs)
        try gesture.move(along:25,reducedMotion:false)
        try rejects(.staleReorder){_=try gesture.release(insideMain:true,overSameSource:false,catalogue:["a","b"],preferences:prefs)}
        try expect(gesture.source==nil,"stale release is retired")
        let key=try DockNozzleInteraction.keyboardMove(id:"a",delta:1,catalogue:ids,preferences:prefs)!
        try expect(key.position==1 && key.proposed.orderedIDs(in:ids)==["b","a","c"],"Option-arrow moves one canonical place")
    }
    try test("B08 menu:optional Help and action-bound separators; acknowledge scopes stay distinct"){
        let withoutHelp = DockMenuModel.entries(hasHelp: false)
        let withHelp = DockMenuModel.entries(hasHelp: true)
        try expect(withoutHelp.map(\.command) == [.website, .methodology, .privacy, .settings, .about, .quit],
                   "v1 omits updates even with legacy labels and no Help")
        try expect(withHelp.map(\.command) == [.website, .methodology, .privacy, .help, .settings, .about, .quit],
                   "Help immediately above Settings")
        try expect(withHelp.filter(\.separatorBefore).map(\.command) == [.help, .quit] &&
                   withoutHelp.filter(\.separatorBefore).map(\.command) == [.settings, .quit],
                   "public links, app actions and Quit keep separate groups")
        var attention=DockAttentionState(),signal=fresh("a",.critical);signal.reset=reset()
        try attention.acknowledge(.cockpitOpening,signals:[signal],at:now)
        let afterCockpit=try attention.project([signal],stationBySubscription:["a":"a"],at:now)
        try expect(afterCockpit.menuNotice==nil && afterCockpit.dots.count==1 && afterCockpit.segments.count==1,"cockpit opens acknowledge menu only")
        try attention.acknowledge(.dockRevealed,signals:[signal],at:now)
        let afterDock=try attention.project([signal],stationBySubscription:["a":"a"],at:now)
        try expect(afterDock.dots.isEmpty && afterDock.menuNotice==nil && afterDock.segments.count==1 && afterDock.segments.first?.severity == .critical,"genuine Dock reveal acknowledges strip dots while preserving current quota state")
    }
    try test("B08 card data uses canonical quota truth and retains unknown versus zero"){
        var input=DockInstrumentInput(id:"a",name:"Synthetic",windows:[.init(id:"five",period:.fiveHour,label:"Short",remainingPercent:0,resetsAt:now.addingTimeInterval(100),durationSeconds:18000),.init(id:"week",period:.week,label:"Long",remainingPercent:nil,resetsAt:nil,durationSeconds:nil)])
        input.dataState = .fresh;input.showUsedPercent=true
        let card=try DockCardProjection.content(input:input,at:now)
        try expect(card.rows[0].value=="100%" && card.rows[0].remainingFraction==0 && card.rows[0].tone == .critical,"used display never reverses status truth (tone and remaining truth)")
        try expect(card.rows[0].fillFraction==1,"D130: the bar fills with used in used mode")
        input.showUsedPercent=false
        let remCard=try DockCardProjection.content(input:input,at:now)
        try expect(remCard.rows[0].fillFraction==0 && remCard.rows[0].tone == .critical && remCard.rows[0].remainingFraction==0,"D130: remaining mode bar = remaining, same tone")
        let cardLevels:[Double]=[0,30,60,100]
        for r in cardLevels {
            for used in [false,true] {
                var i=DockInstrumentInput(id:"a",name:"S",windows:[.init(id:"five",period:.fiveHour,label:"Short",remainingPercent:r,resetsAt:nil,durationSeconds:nil)]);i.dataState = .fresh;i.showUsedPercent=used
                let row=try DockCardProjection.content(input:i,at:now).rows[0]
                let rowRem:Double=row.remainingFraction ?? -1, rowFill:Double=row.fillFraction ?? -1
                let expectedFill:Double=used ? 1-r/100:r/100
                try expect(abs(rowRem-r/100)<1e-9 && abs(rowFill-expectedFill)<1e-9,"D130 card bar fill, both modes, 0 and 100 boundaries")
            }
        }
        input.showUsedPercent=true
        try expect(card.rows[1].value=="--" && card.rows[1].remainingFraction==nil,"missing is not zero")
        input.dataState = .stale
        let stale=try DockCardProjection.content(input:input,at:now)
        try expect(stale.rows.allSatisfy{$0.value=="--" && $0.remainingFraction==nil},"stale data does not regain actionable quota")
    }
    try test("WP-15 DOCK-3.2-50 a kept reading has no status colour, dims after an hour, and lapses at reset"){
        let reset=now.addingTimeInterval(7200)
        func kept(observedAgo:TimeInterval,until:Date,state:DockDataState = .stale)->DockInstrumentInput{
            var w=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:12,resetsAt:until,durationSeconds:18000)
            w.validity = .retained(observedAt:now.addingTimeInterval(-observedAgo),until:until)
            var i=DockInstrumentInput(id:"a",name:"Synthetic",windows:[w]);i.dataState=state;return i
        }
        let recent=try DockInstrumentProjection.evaluate(kept(observedAgo:30*60,until:reset),now:now)
        try expect(recent.readout=="12%" && recent.status == .unknown && !recent.readoutDimmed && recent.outer?.status == .unknown,"D539: the number stays readable and the stale ring is neutral")
        let old=try DockInstrumentProjection.evaluate(kept(observedAgo:3*3600,until:reset),now:now)
        try expect(old.readout=="12%" && old.status == .unknown && old.readoutDimmed && old.outer?.status == .unknown && old.outer?.fraction==0.12,"after an hour the number stays and the ring dims")
        let boundary=try DockInstrumentProjection.evaluate(kept(observedAgo:3600,until:reset),now:now)
        try expect(boundary.readoutDimmed,"exactly one hour is dim")
        let afterReset=try DockInstrumentProjection.evaluate(kept(observedAgo:30*60,until:now),now:now)
        try expect(afterReset.readout=="--" && afterReset.remainingPercent==nil,"the window has reset: --")
        let notStale=try DockInstrumentProjection.evaluate(kept(observedAgo:60,until:reset,state:.fresh),now:now)
        try expect(notStale.readout=="--","a kept window is shown only for a stale member, never as current")
        let unavailable=try DockInstrumentProjection.evaluate(kept(observedAgo:60,until:reset,state:.unavailable),now:now)
        try expect(unavailable.readout=="--" && unavailable.status == .unknown,"unreadable keeps the ring with a dim --")
        let future=try DockInstrumentProjection.evaluate(kept(observedAgo:-60,until:reset),now:now)
        try expect(future.readout=="--","a reading from the future is not kept")
        try expect(DockStaleRule.dimsAt(observedAt:now.addingTimeInterval(-600),now:now)==now.addingTimeInterval(3000) && DockStaleRule.dimsAt(observedAt:now.addingTimeInterval(-7200),now:now)==nil,"the dim boundary is a recompute time until it passes")
        let card=try DockCardProjection.content(input:kept(observedAgo:3*3600,until:reset),selectedWindowID:"five",at:now)
        try expect(card.rows[0].value=="12%" && card.rows[0].tone == .unknown && card.rows[0].emphasised,"the card keeps the dim number on the lit row")
        let alert=DockCardAlertRule.alert(input:kept(observedAgo:60,until:reset),now:now)
        try expect(alert==nil,"a kept reading never alerts (V1-FINAL §12)")
    }
    try test("WP-15 DOCK-3.8-51 today row halves and DOCK-3.8-52 alert choice"){
        try expect(DockWidgetFigures.tokens(980)=="980" && DockWidgetFigures.tokens(1_200)=="1.2k" && DockWidgetFigures.tokens(33_900_000)=="33.9M" && DockWidgetFigures.tokens(212_000_000)=="212M" && DockWidgetFigures.tokens(1_500_000_000)=="1.5B" && DockWidgetFigures.tokens(999_960)=="1M" && DockWidgetFigures.tokens(2_000)=="2k","V1-FINAL §0 token figures, never truncated")
        try expect(DockWidgetFigures.duration(minutes:40)=="40m" && DockWidgetFigures.duration(minutes:198)=="3h18" && DockWidgetFigures.duration(minutes:119.7)=="2h00" && DockWidgetFigures.duration(minutes:5*1440+18*60)=="5d18h","V1-FINAL §0 durations")
        let both=DockTodayRow.make(label:"今日",cost:"≈$10.2",tokens:33_900_000,running:"1 个在跑",tokensPerSecond:65.6)
        try expect(both?.value=="33.9M ≈$10.2" && both?.detail=="● 1 个在跑 · 66 t/s" && both?.kind == .statistic,"left amount, right now")
        let noCost=DockTodayRow.make(label:"今日",cost:nil,tokens:33_900_000,running:nil,tokensPerSecond:nil)
        try expect(noCost?.value=="33.9M" && noCost?.detail=="","until WP-06 there is no ≈$ and an absent half is left out")
        let rightOnly=DockTodayRow.make(label:"Today",cost:nil,tokens:0,running:nil,tokensPerSecond:61)
        try expect(rightOnly?.value=="" && rightOnly?.detail=="61 t/s","the right half alone stays on the right")
        try expect(DockTodayRow.make(label:"Today",cost:nil,tokens:nil,running:nil,tokensPerSecond:nil)==nil,"no today row when both halves are absent, never -- · -- t/s")
        var five=DockQuotaWindowInput(id:"five",period:.fiveHour,label:"5h",remainingPercent:40,resetsAt:now.addingTimeInterval(7200),durationSeconds:18000)
        let week=DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:20,resetsAt:now.addingTimeInterval(86400),durationSeconds:604800)
        var input=DockInstrumentInput(id:"a",name:"Claude",windows:[five,week]);input.dataState = .fresh
        let red=DockCardAlertRule.alert(input:input,runOutTimes:["five":now.addingTimeInterval(2400)],redBelow:25,now:now)
        try expect(red?.windowID=="week" && red?.severity == .critical,"red beats amber")
        five.remainingPercent=60;input.windows=[five,DockQuotaWindowInput(id:"week",period:.week,label:"Weekly",remainingPercent:70,resetsAt:nil,durationSeconds:nil)]
        let amber=DockCardAlertRule.alert(input:input,runOutTimes:["five":now.addingTimeInterval(2400)],redBelow:25,now:now)
        try expect(amber?.windowID=="five" && amber?.severity == .warning && amber?.runOutAt==now.addingTimeInterval(2400),"amber: forecast to run out before the reset")
        try expect(DockCardAlertRule.alert(input:input,runOutTimes:["five":now.addingTimeInterval(9000)],redBelow:25,now:now)==nil,"a run-out after the reset is not an alert")
        try expect(DockCardAlertRule.alert(input:input,redBelow:25,now:now)==nil,"a healthy card has no footer")
        input.dataState = .stale
        try expect(DockCardAlertRule.alert(input:input,runOutTimes:["five":now.addingTimeInterval(2400)],redBelow:25,now:now)==nil,"stale never alerts")
        // D507 step 3 / Pulse b22fcc3: a limit that may run over is full at 100%, never an alert; the same window without the flag is used up.
        five.remainingPercent=0;input.windows=[five];input.dataState = .fresh
        let spent=DockCardAlertRule.alert(input:input,redBelow:25,now:now)
        try expect(spent?.usedUp == true && spent?.severity == .critical,"a spent window is a used-up red alert")
        try expect(DockCardAlertRule.alert(input:input,fullWindowIDs:["five"],redBelow:25,now:now)==nil,"a full window (may run over) raises no used-up alert")
        // The ring draws red only when the arc is used up; a full window projects a 100 % normal arc, a spent one a 0 % critical arc.
        let spentRing=try DockInstrumentProjection.evaluate(input,now:now).outer
        try expect(spentRing?.remainingFraction == 0 && spentRing?.status == .critical,"a spent window ring is used up (red)")
        input.fullWindowIDs=["five"]
        let fullRing=try DockInstrumentProjection.evaluate(input,now:now).outer
        try expect(fullRing?.fraction == 1 && fullRing?.remainingFraction == 1 && fullRing?.status == .normal,"a full window ring is 100 % in the normal ink, not red")
    }
    try test("P04 cyclic interpolation keeps exact poses and bounded adjacent weights"){
        for index in 0..<9 {
            let s=DockTemporalSample.at(seconds:Double(index)/9,count:9)!
            try expect(s.lower==index && abs(s.fraction)<0.000001,"original pose boundary")
            let half=DockTemporalSample.at(seconds:(Double(index)+0.5)/9,count:9)!
            try expect(half.lower==index && half.upper==(index+1)%9 && abs(half.fraction-0.5)<0.000001,"cyclic adjacent midpoint")
        }
        for step in 0...600 {
            let s=DockTemporalSample.at(seconds:Double(step)/60,count:9)!
            try expect((0..<9).contains(s.lower) && (0..<9).contains(s.upper) && (0...1).contains(s.fraction),"bounded finite mixture")
        }
        try expect(DockTemporalSample.at(seconds:1,count:9)==DockTemporalSample.at(seconds:0,count:9),"seam is exact")
        try expect(DockTemporalSample.at(seconds:Double.nan,count:9)==nil && DockTemporalSample.at(seconds:1,count:0)==nil && DockTemporalSample.at(seconds:1,count:9,period:0)==nil,"invalid sample is rejected")
    }
    try runWidgetLogicChecks()
    try test("P2-48 widget refill replay: one fill of at most 390 ms, direct when it cannot play, once per fact") {
        let t0 = now, window = "week"
        let subscriptionID = fresh("sub-a").id
        func fact(_ seconds: TimeInterval, _ id: String = window) -> TEWidgetRefillFact { .init(windowID: id, at: t0.addingTimeInterval(seconds)) }
        var gate = TEWidgetRefillGate()
        func offer(_ f: TEWidgetRefillFact?, shown: String? = window, from: Int? = 0, to: Int? = 12, visible: Bool = true,
                   reduced: Bool = false) -> TEWidgetRefillReplay? {
            gate.offer(subscriptionID: subscriptionID, fact: f, displayedWindowID: shown, previousCells: from, newCells: to,
                       visible: visible, reduceMotion: reduced, now: t0.addingTimeInterval(100))
        }
        try expect(abs(TEWidgetRefillReplay.longest - 0.39) < 1e-9 && TEWidgetRefillReplay.litCells(fraction: 0.92) == 12, "390 ms bound and the cell count of 92 %")
        try expect(TEWidgetRefillReplay.litCells(fraction: 0) == 0 && TEWidgetRefillReplay.litCells(fraction: 0.01) == 1 && TEWidgetRefillReplay.litCells(fraction: 0.5) == 6, "any quota left lights a cell")
        try expect(TEWidgetRefillReplay.litCells(fraction: nil) == nil && TEWidgetRefillReplay.litCells(fraction: .nan) == nil, "no reading has no cells")
        try expect(offer(fact(1)) == nil, "the cue a first snapshot already carries never plays")
        try expect(offer(nil) == nil && offer(fact(1)) == nil, "the same cue seen again does not play")
        guard let replay = offer(fact(2)) else { throw CheckFailure(description: "a new cue on the shown window plays") }
        try expect(replay.duration <= 0.39 + 1e-9 && abs(replay.duration - 0.39) < 1e-9, "empty to full takes exactly 390 ms")
        try expect(replay.frame(elapsed: 0).allSatisfy { $0 == 0 }, "the first frame is the old (empty) bar")
        try expect(replay.frame(elapsed: replay.duration).allSatisfy { $0 > 0.999999 } && replay.isFinished(elapsed: replay.duration), "the last frame is the full bar and nothing is left behind")
        var previous = replay.frame(elapsed: 0)
        var sampled = 0.0
        while sampled <= 0.4 {
            let next = replay.frame(elapsed: sampled)
            try expect(zip(previous, next).allSatisfy { $1 >= $0 } && next.allSatisfy { (0...1).contains($0) }, "a cell only brightens, one 60 ms fade each")
            try expect(zip(next, next.dropFirst()).allSatisfy { $0 >= $1 }, "cells light in order from the left")
            previous = next; sampled += 1.0 / 60
        }
        try expect(abs(replay.cellLit(1, elapsed: 0.03) - 0) < 1e-9 && abs(replay.cellLit(0, elapsed: 0.03) - 0.5) < 1e-9, "cells start 30 ms apart")
        let partial = offer(fact(3), from: 3, to: 11)
        try expect(partial?.from == 3 && partial?.to == 11, "it fills to the real value, not to full")
        try expect(partial?.frame(elapsed: 0).enumerated().allSatisfy { $0.offset < 3 ? $0.element == 1 : $0.element == 0 } == true, "only the new cells replay")
        try expect(abs((partial?.duration ?? 9) - (7 * 0.03 + 0.06)) < 1e-9, "fewer new cells play shorter")
        try expect(offer(fact(4), shown: "five-hour") == nil, "a reset of a window that is not shown does not play")
        try expect(offer(fact(4)) == nil, "...and is not replayed later either")
        try expect(offer(fact(5), visible: false) == nil && offer(fact(5)) == nil, "hidden: no replay, now or after it shows again")
        try expect(offer(fact(6), reduced: true) == nil && offer(fact(6)) == nil, "reduced motion: the bar is updated directly")
        try expect(offer(fact(7), from: nil) == nil && offer(fact(8), to: nil) == nil, "no drawn bar or no new value: direct")
        try expect(offer(fact(9), from: 12, to: 12) == nil && offer(fact(10), from: 8, to: 5) == nil, "no new cell, nothing to play")
        try expect(offer(fact(11)) != nil, "a later cue plays again")
        // The bar last drew 3 cells of five-hour; five-hour reset and the display moved to week.
        let moved = offer(.init(windowID: window, at: t0.addingTimeInterval(11.5), fromEmpty: true), from: 3, to: 5)
        try expect(moved?.from == 0 && moved?.to == 5 && abs((moved?.duration ?? 9) - 0.18) < 1e-9, "a moved display fills from empty in 180 ms")
        gate.forget(subscriptionID)
        try expect(offer(fact(12)) == nil && offer(fact(13)) != nil, "a subscription that returns starts from a first snapshot")
    }
    try test("#2088 empty widget: only an empty list offers to add a subscription") {
        let all: [TEWidgetEmpty] = [.noSubscriptions, .reading, .held]
        try expect(all.map(\.sign) == ["+", nil, "—"], "plus, reading dots, dash")
        try expect(all.map { $0.caption.flatMap { TEWidgetCaption.text($0, period: nil, chinese: false) } } == ["Add", "Reading", nil],
                   "English words")
        try expect(all.map { $0.caption.flatMap { TEWidgetCaption.text($0, period: nil, chinese: true) } } == ["接入", "读取中", nil],
                   "Chinese words")
    }
    print("PASS \(groups) groups; \(assertions) assertions")
} catch { fputs("FAIL \(error)\n",stderr);exit(1) }
