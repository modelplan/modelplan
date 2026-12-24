// SPDX-License-Identifier: MIT
import AppKit
import OSLog
import ModelPlanCore

@MainActor public protocol DockEdgeScheduling:AnyObject {
    func arm(at deadline:TimeInterval,_ action:@escaping @MainActor ()->Void)
    func cancel()
}
/// One-shot deadlines in common modes; never a repeating drawing timer or global input hook.
@MainActor public final class DockCommonModeScheduler:DockEdgeScheduling {
    private var timer:Timer?
    private let clock:()->TimeInterval
    public init(clock:@escaping ()->TimeInterval){self.clock=clock}
    public func arm(at deadline:TimeInterval,_ action:@escaping @MainActor ()->Void){
        cancel();guard deadline.isFinite else{return}
        let delay = max(0.001, deadline - clock())
        let value = Timer(timeInterval: delay, repeats: false) { _ in MainActor.assumeIsolated { action() } }
        value.tolerance = min(0.1, delay * 0.1)
        timer=value;RunLoop.main.add(value,forMode:.common)
    }
    public func cancel(){timer?.invalidate();timer=nil}
    deinit{timer?.invalidate()}
}
/// The host resolves durable displays, fullscreen policy and actual native protection truth.
public struct DockEdgeEnvironment:Sendable {
    public var displays:[DockDisplayArea],layouts:[DockEdgeLayout],primaryDisplayID:String?,pointer:CGPoint?,presence:DockPresence,cardFrame:CGRect?
    public init(displays:[DockDisplayArea],layouts:[DockEdgeLayout],primaryDisplayID:String?=nil,pointer:CGPoint?=nil,presence:DockPresence = .init(),cardFrame:CGRect?=nil){
        self.displays=displays;self.layouts=layouts;self.primaryDisplayID=primaryDisplayID;self.pointer=pointer;self.presence=presence;self.cardFrame=cardFrame
    }
}
/// Value-only positioning request. The native composition may supply a borrowed
/// window positioner while this controller remains the sole visibility/drag owner.
public struct DockPlacementRequest: Sendable {
    public let preference: DockEdgePreference
    public let environment: DockEdgeEnvironment
    public let nearest: Bool
    public let wakeDepth: CGFloat
    public init(preference: DockEdgePreference, environment: DockEdgeEnvironment,
                nearest: Bool = false, wakeDepth: CGFloat = 20) {
        self.preference = preference; self.environment = environment
        self.nearest = nearest; self.wakeDepth = wakeDepth
    }
    public func resolveEligibleEdge() throws -> DockEdgePlacement? {
        try DockEdgeGeometry.resolve(preference: preference, displays: environment.displays,
            layouts: environment.layouts, pointer: environment.pointer,
            primaryID: environment.primaryDisplayID, nearest: nearest, wakeDepth: wakeDepth)
    }
}
public struct DockEdgePresentation:Equatable,Sendable {
    public let state:DockSurfaceState,placement:DockEdgePlacement?,carriedFrame:CGRect?,moving:Bool
    /// Only this painted frame becomes an input surface. Wake/slack/corridors are read-only retention geometry.
    public var paintedFrame:CGRect?{
        switch state{case .sliver:return placement?.sliverFrame;case .expanded:return carriedFrame ?? placement?.frame;case .suppressed:return nil}
    }
}
@MainActor public final class DockEdgeController:DockBackgroundDragHandling {
    public private(set) var preference:DockEdgePreference
    public private(set) var presentation:DockEdgePresentation?
    public var onPresent:((DockEdgePresentation)->Void)?
    public var onReveal:(()->Void)?,onCommittedPlacement:((DockEdgePreference)->Void)?,onClearRecordedLocks:((DockRecordedLocks)->Void)?
    public var onFailure:((Error)->Void)?
    /// DOCK-3.6-10: a stale lock was overridden to hide the widget. Logged, and counted for checks.
    public private(set) var forcedHideCount=0
    private func noteForcedHide(){forcedHideCount += 1;Logger(subsystem:"org.modelplan.community",category:"dock").notice("forcedHide: stale locks recovered after continuous outside time")}
    public var dragRegions:DockBackgroundDragRegions?{didSet{dragLayout=presentation?.placement?.layout}}
    private var dragLayout:DockEdgeLayout?
    private let read:()->DockEdgeEnvironment,clock:()->TimeInterval,scheduler:any DockEdgeScheduling
    private let position: (DockPlacementRequest) throws -> DockEdgePlacement?
    private var visibility:DockVisibilityState
    private var running=false,sampling=false,timerGeneration:UInt=0
    private var geometry:[DockDisplayArea]=[],layouts:[DockEdgeLayout]=[]
    private var primaryID:String?
    private var drag: PulsePanelDrag?
    /// The panel is the TE widget: a carry takes the widget's snap distances, and released away from every edge it
    /// stays there (D26 section 14). The ring dock rests on its edges only and ignores a floating spot.
    public var carriesWidget = false
    private var dragStart: DockEdgePresentation?
    /// Called once per press, when it is taken (Pulse rebuilds nothing during a carry): the host prepares every
    /// edge's view for the press display here, never per move.
    public var prepareDragDisplay: ((DockDisplayArea) -> Void)?
    /// A carry that had moved was cancelled. An unmoved press (a plain click) never calls it.
    public var onDragCancelled: (() -> Void)?
    /// The press is over, after the release refresh.
    public var onPressEnded: (() -> Void)?
    /// Auxiliary pointer effects share the scheduled placement sample.
    public var onScheduledSample: (() -> Void)?
    /// One fixed-wording line per drag start, end or cancel and per edge change.
    public var onDiagnostic: ((String) -> Void)?
    public var isBackgroundMoving: Bool { presentation?.moving == true }
    public var isBackgroundPressed: Bool { drag != nil }
    /// The press has moved past the click threshold: the widget is being carried (Pulse `isDragging`).
    public var isCarrying: Bool { drag?.moved == true }
    /// The placement the carry last showed: the drop lands there when the release cannot re-resolve it.
    private var lastCarried: DockEdgePlacement?
    public private(set) var isPublishingRelease = false
    public init(preference:DockEdgePreference = .init(),policy:DockVisibilityPolicy = .init(),clock:@escaping ()->TimeInterval,scheduler:any DockEdgeScheduling,read:@escaping ()->DockEdgeEnvironment,position:@escaping (DockPlacementRequest)throws->DockEdgePlacement? = {try $0.resolveEligibleEdge()}){
        self.preference=preference;visibility = .init(policy:policy);self.clock=clock;self.scheduler=scheduler;self.read=read;self.position=position
    }
    public convenience init(preference:DockEdgePreference = .init(),policy:DockVisibilityPolicy = .init(),read:@escaping ()->DockEdgeEnvironment,position:@escaping (DockPlacementRequest)throws->DockEdgePlacement? = {try $0.resolveEligibleEdge()}){
        let time=SystemRefreshTime();let clock={time.elapsed}
        self.init(preference:preference,policy:policy,clock:clock,scheduler:DockCommonModeScheduler(clock:clock),read:read,position:position)
    }
    /// No window, Settings write, status menu or global keyboard/mouse monitor is created here.
    public func start(){guard !running else{return};running=true;refresh()}
    public func stop(){
        running=false;timerGeneration &+= 1;let token=timerGeneration;scheduler.cancel()
        let hadMove=drag != nil;clearMove();visibility = .init(policy:visibility.policy)
        if hadMove{onClearRecordedLocks?(.drag)}
        guard !running,timerGeneration==token else{return}
        publish(.init(state:.suppressed(.lifecycle),placement:nil,carriedFrame:nil,moving:false))
    }
    public func resume(){stop();running=true;refresh()}
    public func setPreference(_ value:DockEdgePreference){
        guard drag == nil else { return }
        if value.edge != preference.edge { onDiagnostic?("edge change edge=\(value.edge) was=\(preference.edge) source=settings") }
        preference=value;refresh()
    }
    public func reveal(){refresh(intent:.reveal)}
    public func refresh(){refresh(intent:.sample)}
    public func acceptsPress(keyboardOrAccessibility:Bool=false)->Bool{
        refresh();return running && visibility.acceptsPress(at:clock(),keyboardOrAccessibility:keyboardOrAccessibility)
    }
    public func install(on view:DockInstrumentView,regions:DockBackgroundDragRegions){
        dragRegions=regions;view.backgroundDragDelegate=self
        view.permitsAction={[weak self] _,source in self?.acceptsPress(keyboardOrAccessibility:source == .accessibility) ?? false}
    }
    private func environment()->DockEdgeEnvironment{
        var value=read()
        value.displays.sort{$0.id<$1.id}
        value.layouts.sort{a,b in
            if a.displayID != b.displayID{return a.displayID<b.displayID}
            return (DockEdgeGeometry.allowedEdges.firstIndex(of:a.edge) ?? 3)<(DockEdgeGeometry.allowedEdges.firstIndex(of:b.edge) ?? 3)
        }
        return value
    }
    private func refresh(intent:DockVisibilityIntent){
        guard running,!sampling else{return};sampling=true;defer{sampling=false}
        timerGeneration &+= 1;let token=timerGeneration;scheduler.cancel()
        let env=environment(),now=clock()
        do{
            var input=env.presence
            guard visibility.policy.sampleInterval>0 else{throw DockLogicError.invalidTime}
            if drag != nil, allowsDrag(input) {
                return
            }
            // WP-17: the other edges' faces, and so their layouts, exist only while a press is held and are dropped
            // by the next full rebuild. Their coming and going is not a geometry change: only the displays and the
            // layout of the edge the widget is placed on re-arm the arrival guard (and collapse an auto-hide widget).
            let placedEdge = preference.edge
            let changed = geometry != env.displays || primaryID != env.primaryDisplayID
                || layouts.filter { $0.edge == placedEdge } != env.layouts.filter { $0.edge == placedEdge }
            let extraClear: DockRecordedLocks = drag == nil ? [] : .drag
            if drag != nil { clearMove() }
            layouts = env.layouts
            if changed { geometry=env.displays;primaryID=env.primaryDisplayID }
            let place=try resolve(preference:preference,environment:env,pointer:env.pointer)
            input.outerEdge=place != nil
            if place?.floating != nil { input.autoHide=false } // D835: auto-hide never applies while floating.
            if let p=place,let d=env.displays.first(where:{$0.id==p.displayID}),let pointer=env.pointer{
                input.pointer=DockPresenceArea(painted:p.globalHoverRects,wake:p.wakeFrame,card:env.cardFrame,display:d.usableFrame,edge:p.edge,outerEdge:DockEdgeGeometry.canWake(at:pointer,placement:p,displays:env.displays)).region(at:pointer,policy:visibility.policy)
            }else{input.pointer = .unknown}
            var reset:DockVisibilityChange?
            if changed && intent == .sample{reset=try visibility.step(input,at:now,intent:.lifecycleCancel)}
            let result=try visibility.step(input,at:now,intent:intent)
            if result.forcedHide { noteForcedHide() }
            let cleared=result.clearRecordedLocks.union(reset?.clearRecordedLocks ?? []).union(extraClear)
            if !cleared.isEmpty{onClearRecordedLocks?(cleared)}
            guard running,timerGeneration==token else{return}
            publish(.init(state:result.state,placement:place,carriedFrame:nil,moving:false))
            guard running,timerGeneration==token else{return}
            if result.didReveal || reset?.didReveal == true{onReveal?()}
            guard running,timerGeneration==token else{return}
            guard input.lifecycleActive, input.enabled else{return}
            // The painted sliver's tracking area covers only part of the wake
            // strip. Sample the whole strip promptly until the widget expands.
            let activeInterval = visibility.policy.sampleInterval
            let idleInterval = result.state == .sliver ? activeInterval : visibility.policy.idleSampleInterval
            let due = result.nextDeadline.map { min($0, now + activeInterval) } ?? now + idleInterval
            guard due.isFinite,due>now else{throw DockLogicError.invalidTime}
            scheduler.arm(at: due) { [weak self] in
                guard let self, self.running, self.timerGeneration == token else { return }
                self.refresh()
                self.onScheduledSample?()
            }
        }catch{
            clearMove();visibility = .init(policy:visibility.policy)
            publish(.init(state:.suppressed(.lifecycle),placement:nil,carriedFrame:nil,moving:false))
            onFailure?(error)
            let retry = now + visibility.policy.idleSampleInterval
            guard running, timerGeneration == token, env.presence.lifecycleActive, env.presence.enabled,
                  retry.isFinite, retry > now else { return }
            scheduler.arm(at: retry) { [weak self] in
                guard let self, self.running, self.timerGeneration == token else { return }
                self.refresh()
            }
        }
    }
    private func publish(_ next:DockEdgePresentation){if next != presentation{presentation=next;onPresent?(next)}}
    private func clearMove() { drag = nil; dragStart = nil; lastCarried = nil }
    public func backgroundCanDrag(local:CGPoint)->Bool {
        guard dragLayout == presentation?.placement?.layout else { return false }
        return dragRegions?.contains(local) ?? false
    }
    public func beginBackgroundMove(local: CGPoint, global: CGPoint) -> Bool {
        guard drag == nil, acceptsPress(), backgroundCanDrag(local: local), global.x.isFinite, global.y.isFinite,
              let current = presentation, current.state == .expanded, let placement = current.placement else { return false }
        dragStart = current
        drag = PulsePanelDrag(press: global, placement: placement, widget: carriesWidget)
        preparePress(at: global)
        if drag != nil { onDiagnostic?("drag start kind=body edge=\(placement.edge)") }
        return drag != nil
    }
    /// D244: the ring is not a body drag region (its click stays a click); once its press moves, the same Pulse
    /// carry starts from the press point.
    public func beginCarry(global: CGPoint) -> Bool {
        guard drag == nil, acceptsPress(), global.x.isFinite, global.y.isFinite,
              let current = presentation, current.state == .expanded, let placement = current.placement else { return false }
        dragStart = current
        drag = PulsePanelDrag(press: global, placement: placement, widget: carriesWidget)
        preparePress(at: global)
        if drag != nil { onDiagnostic?("drag start kind=carry edge=\(placement.edge)") }
        return drag != nil
    }
    /// Every edge view is prepared once when the press is taken.
    private func preparePress(at global: CGPoint) {
        guard let display = PulsePanelDrag.display(at: global, in: environment().displays) else { return }
        prepareDragDisplay?(display)
    }
    private func allowsDrag(_ presence: DockPresence) -> Bool {
        presence.lifecycleActive && presence.enabled && presence.allowedOverFullscreen
    }

    public func updateBackgroundMove(global: CGPoint) {
        guard running, var transaction = drag, transaction.beginMovement(at: global) else { return }
        drag = transaction
        let before = environment()
        guard allowsDrag(before.presence) else { refresh(); if drag == nil { onPressEnded?() }; return }
        // The display under the pointer (Pulse `PanelScreen.containing`). Nothing is re-rendered here: the edge
        // views were prepared when the press was taken (`preparePress`), as Pulse rebuilds nothing mid-carry.
        guard let display = PulsePanelDrag.display(at: global, in: before.displays) else { return }
        let env = before
        let carried = transaction.carry(pointer: global, display: display, layouts: env.layouts)
        do {
            guard let placement = try resolve(preference: carried.0, environment: env, pointer: global) else { return }
            drag = transaction; lastCarried = placement
            let frame = carried.attached ? placement.frame :
                transaction.floatingFrame(pointer: global, size: placement.frame.size, visible: display.usableFrame)
            publish(.init(state: .expanded, placement: placement, carriedFrame: frame, moving: true))
        } catch {
            onFailure?(error)
        }
    }

    private func resolve(preference: DockEdgePreference, environment: DockEdgeEnvironment,
                         pointer: CGPoint?) throws -> DockEdgePlacement? {
        var input = environment
        input.pointer = pointer
        let placed = try position(.init(preference: preference, environment: input, wakeDepth: visibility.policy.wakeDepth))
        guard carriesWidget, preference.floating != nil || preference.floatsInPlace, let placed,
              let display = environment.displays.first(where: { $0.id == placed.displayID }) else { return placed }
        return placed.resting(preference.floating ?? DockFloatingRest(frame: placed.frame, on: display), on: display)
    }

    /// Pulse persists the dock it showed, at mouse-up, with nothing able to veto it (`record(... persist:)`). The
    /// release re-resolves the landing only to refine it; when it cannot (the edge was eliminated, the pointer left
    /// every display), the drop keeps the placement the carry last showed instead of being silently cancelled.
    /// The commit is reported before the release's own refresh, so nothing that refresh re-enters can skip it.
    public func endBackgroundMove(global: CGPoint) {
        guard running, let transaction = drag else { return }
        let env = environment()
        guard allowsDrag(env.presence) else { refresh(); onPressEnded?(); return }
        guard transaction.moved else { cancelBackgroundMove(); return }
        // The last shown placement stands only while its display is still attached.
        var destination = lastCarried.flatMap { shown in env.displays.contains { $0.id == shown.displayID } ? shown : nil }
        if let display = PulsePanelDrag.display(at: global, in: env.displays) {
            let intent = transaction.release(pointer: global, display: display, layouts: env.layouts)
            do { if let resolved = try resolve(preference: intent, environment: env, pointer: global) { destination = resolved } }
            catch { onFailure?(error) }
        }
        guard let destination else { cancelBackgroundMove(); return }
        let token = timerGeneration
        let startEdge = dragStart?.placement?.edge
        clearMove()
        onClearRecordedLocks?(.drag)
        onDiagnostic?("drag end edge=\(destination.preference.edge) was=\(startEdge.map { "\($0)" } ?? "none")")
        if let startEdge, startEdge != destination.preference.edge {
            onDiagnostic?("edge change edge=\(destination.preference.edge) was=\(startEdge) source=drag")
        }
        guard running, timerGeneration == token else { onPressEnded?(); return }
        preference = destination.preference
        onCommittedPlacement?(destination.preference)
        isPublishingRelease = true
        refresh(intent: .reveal)
        isPublishingRelease = false
        onPressEnded?()
    }

    public func cancelBackgroundMove() {
        guard let transaction = drag else { return }
        onDiagnostic?("drag cancelled")
        let previous = dragStart
        clearMove()
        onClearRecordedLocks?(.drag)
        guard running else { onPressEnded?(); return }
        // An unmoved press is a click: nothing was carried, so nothing is restored or rebuilt (Pulse `finish`).
        if transaction.moved {
            if let onDragCancelled {
                onDragCancelled()
            } else if let previous {
                publish(previous)
            }
        }
        refresh()
        onPressEnded?()
    }
}
