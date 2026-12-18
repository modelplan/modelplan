// SPDX-License-Identifier: MIT
import AppKit

public struct DockInteractionEnvironment:Sendable {
    public var catalogue:[String],preferences:DockSubscriptionPreferences,targets:[DockReorderTarget],overflowIDs:Set<String>,bindingRevision:UInt64,hoverEventRevision:UInt64
    public var hoveredID:String?,insideShared:Bool?,parentOwnsHide:Bool,parentExpanded:Bool,menuActuallyOpen:Bool,active:Bool,reducedMotion:Bool
    /// A mouse button is down outside the card's hold and no widget press is held (G3-120: closes at once).
    public var pressedOutside:Bool=false
    /// A widget carry (ring or body press that has moved) is held: the card closes and nothing opens (Pulse, G3-114).
    public var carrying:Bool=false
    public var hoverDelay: TimeInterval = 0
    public var leaveDelay = DockCardInteraction.leaveSample
    public var edge:DockEdge,contents:[String:DockCardContent]
    /// macrevb-1096-8: the ids the user's subscription order covers (Settings' catalogue). A plugin ring is in
    /// `catalogue` (hover, focus, card) but not here, so a reorder never sends its id to Settings. nil = `catalogue`.
    public var orderCatalogue:[String]?=nil
    public var reorderCatalogue:[String]{orderCatalogue ?? catalogue}
    public init(catalogue:[String],preferences:DockSubscriptionPreferences,targets:[DockReorderTarget],overflowIDs:Set<String>=[],bindingRevision:UInt64=0,hoverEventRevision:UInt64=0,hoveredID:String?=nil,insideShared:Bool?=nil,parentOwnsHide:Bool=true,parentExpanded:Bool=true,menuActuallyOpen:Bool=false,active:Bool=true,reducedMotion:Bool=false,edge:DockEdge = .right,contents:[String:DockCardContent]=[:]){
        self.catalogue=catalogue;self.preferences=preferences;self.targets=targets;self.overflowIDs=overflowIDs;self.bindingRevision=bindingRevision;self.hoverEventRevision=hoverEventRevision
        self.hoveredID=hoveredID;self.insideShared=insideShared;self.parentOwnsHide=parentOwnsHide;self.parentExpanded=parentExpanded;self.menuActuallyOpen=menuActuallyOpen;self.active=active;self.reducedMotion=reducedMotion;self.edge=edge;self.contents=contents
    }
}
public struct DockInteractionPresentation:Equatable,Sendable {
    public let card:DockCardVisibility,content:DockCardContent?,reorder:DockReorderPreview?,overflowIDs:[String]
    public var closedOnPointerLeave = false
}
@MainActor public final class DockInteractionController {
    public private(set) var presentation:DockInteractionPresentation?
    public var onPresent:((DockInteractionPresentation)->Void)?,onOrderRequest:((DockOrderRequest)->Void)?,onOrderAnnouncement:((String,Int,Int)->Void)?
    public var onActivate:((String)->Void)?
    public var onOverflowDragHelp:((String)->Void)?,onFailure:((Error)->Void)?
    private var retiredHover: (id: String, event: UInt64)?
    private var cards=DockCardInteraction(),gesture=DockNozzleInteraction(),overflowOpen=false,gestureRevision:UInt64?
    private let clock:()->TimeInterval,read:()->DockInteractionEnvironment,scheduler:any DockEdgeScheduling
    private var running=false,refreshing=false,generation:UInt64=0
    public var isRunning: Bool { running }
    public private(set) var isActive = false
    private var pendingOrders=[UUID:(DockOrderRequest,Bool)]()
    public init(clock:@escaping ()->TimeInterval,scheduler:any DockEdgeScheduling,read:@escaping ()->DockInteractionEnvironment){self.clock=clock;self.scheduler=scheduler;self.read=read}
    #if DEBUG && MODELPLAN_E2E_JOURNEY
    private var journeyTimeFloor:TimeInterval?
    /// Sample the hovered ring once through this controller; never activate a row or present a card directly.
    public func advanceJourneyHoverDwell(for id:String)->Bool {
        let env=ProcessInfo.processInfo.environment
        guard env["MODELPLAN_APP_SMOKE"] == "1",env["MODELPLAN_E2E_JOURNEY"] == "1",running else{return false}
        let input=read()
        guard input.active,input.parentExpanded,input.hoveredID == id,input.catalogue.contains(id) else{return false}
        if cards.visibility.subscriptionID == id{return true}
        // No ring dwell (G3-120, Pulse `select`): one fresh sample opens the hovered ring's card. The floor
        // keeps this controller's clock from running back behind the sample it has just taken.
        journeyTimeFloor=currentTime()
        refresh()
        return cards.visibility.subscriptionID == id
    }
    #endif
    private func currentTime()->TimeInterval {
        #if DEBUG && MODELPLAN_E2E_JOURNEY
        if let journeyTimeFloor{return max(clock(),journeyTimeFloor)}
        #endif
        return clock()
    }
    public var hasCapture:Bool{gesture.source != nil}
    public func start(){guard !running else{return};running=true;refresh()}
    public func stop(){
        running=false;isActive=false;generation &+= 1;scheduler.cancel();gesture.cancel();gestureRevision=nil;cards.suspend();retiredHover=nil;overflowOpen=false;pendingOrders=[:]
        publish(.init(card:.hidden,content:nil,reorder:nil,overflowIDs:[]))
    }
    public func refresh(){
        guard running,!refreshing else{return};refreshing=true;defer{refreshing=false}
        generation &+= 1;let token=generation;scheduler.cancel()
        do{
            let env=read();guard running,generation==token else{return}
            guard env.active else {
                isActive=false;gesture.cancel();gestureRevision=nil;cards.suspend();retiredHover=nil;overflowOpen=false;pendingOrders=[:]
                publish(.init(card:.hidden,content:nil,reorder:nil,overflowIDs:[]));return
            }
            isActive=true
            if let revision=gestureRevision,revision != env.bindingRevision || !gesture.matches(catalogue:env.catalogue,preferences:env.preferences){gesture.cancel();gestureRevision=nil}
            if let retiredHover, env.hoveredID != retiredHover.id || env.hoverEventRevision != retiredHover.event { self.retiredHover = nil }
            let hover = retiredHover == nil && gesture.preview == nil ? env.hoveredID : nil
            let previousCard = cards.visibility.subscriptionID
            try cards.step(catalogue:env.catalogue,hoveredID:hover,insideShared:env.insideShared,parentOwnsHide:env.parentOwnsHide,parentExpanded:env.parentExpanded,menuActuallyOpen:env.menuActuallyOpen,pressedOutside:env.pressedOutside,carrying:env.carrying,hoverDelay:env.hoverDelay,leaveDelay:env.leaveDelay,at:currentTime())
            if previousCard != nil, cards.visibility.subscriptionID == nil, env.insideShared == false,
               let id = env.hoveredID, cards.pendingHoverID != id {
                retiredHover = (id, env.hoverEventRevision)
            }
            if !env.parentExpanded{gesture.cancel();gestureRevision=nil;overflowOpen=false}
            let id=cards.visibility.subscriptionID,content=id.flatMap{env.contents[$0]}
            if let content{guard content.subscriptionID==id else{throw DockLogicError.invalidCatalogue};try content.validate()}
            publish(.init(card:cards.visibility,content:content,reorder:gesture.preview,
                overflowIDs:overflowOpen ? try env.preferences.orderedIDs(in:env.catalogue).filter{env.overflowIDs.contains($0)}:[],
                closedOnPointerLeave:cards.closedOnPointerLeave))
            guard running,generation==token else{return}
            let due = cards.nextDeadline ?? (cards.visibility.subscriptionID != nil ? currentTime() + 0.15 : nil)
            if let due{scheduler.arm(at:due){[weak self] in guard let self,self.running,self.generation==token else{return};self.refresh()}}
        }catch{stop();onFailure?(error)}
    }
    public func click(_ id:String){
        guard running else{return}
        let token=generation,env=read()
        guard running,generation==token,env.active,env.parentExpanded,env.catalogue.contains(id) else{return}
        onActivate?(id)
    }
    public func dismissCard(){cards.dismiss();refresh()}
    public func toggleOverflow(){guard running else{return};overflowOpen.toggle();refresh()}
    public func beginNozzle(id:String,along:Double)->Bool{
        guard running else{return false}
        do{let token=generation,env=read();guard running,generation==token,env.active,env.parentExpanded else{return false};try gesture.begin(id:id,along:along,overflow:env.overflowIDs.contains(id),targets:env.targets,catalogue:env.catalogue,preferences:env.preferences);gestureRevision=env.bindingRevision;return true}catch{gesture.cancel();onFailure?(error);return false}
    }
    public func moveNozzle(along:Double){
        guard running,hasCapture else{return}
        do{
            let token=generation,env=read();guard running,generation==token,env.active,env.parentExpanded,gestureRevision==env.bindingRevision else{cancelNozzle();return}
            let hadHelp=gesture.overflowHelpNeeded
            var next=gesture;try next.move(along:along,reducedMotion:env.reducedMotion,canPreview:{_ in false})  // D244: a moved ring press is a widget carry or nothing; never an order preview
            guard running,generation==token else{return};gesture=next
            if gesture.preview != nil{cards.dismiss()}
            if !hadHelp,gesture.overflowHelpNeeded,let source=gesture.source{onOverflowDragHelp?(source)}
            guard running,generation==token else{return};refresh()
        }catch{cancelNozzle();onFailure?(error)}
    }
    public func endNozzle(insideMain:Bool,overSameSource:Bool){
        guard running,hasCapture else{return}
        do{
            let token=generation,env=read();guard running,generation==token,env.active,env.parentExpanded,gestureRevision==env.bindingRevision else{cancelNozzle();return}
            let result=try gesture.release(insideMain:insideMain,overSameSource:overSameSource,catalogue:env.catalogue,preferences:env.preferences);gestureRevision=nil
            switch result{
            case .none:refresh()
            case .click(let id):click(id)
            case .order(let request):
                if let current=presentation{publish(.init(card:current.card,content:current.content,reorder:nil,overflowIDs:current.overflowIDs))}
                guard running,generation==token else{return};submit(request,keyboard:false)
            }
        }catch{cancelNozzle();onFailure?(error)}
    }
    public func cancelNozzle(){gesture.cancel();gestureRevision=nil;refresh()}
    public func moveByKeyboard(id:String,delta:Int){
        guard running else{return}
        do{
            let token=generation,env=read();guard running,generation==token,env.active,env.parentExpanded,
                env.reorderCatalogue.contains(id),
                let request=try DockNozzleInteraction.keyboardMove(id:id,delta:delta,catalogue:env.reorderCatalogue,preferences:env.preferences) else{return}
            cards.dismiss();gesture.cancel()
            if let current=presentation{publish(.init(card:.hidden,content:nil,reorder:nil,overflowIDs:current.overflowIDs))}
            guard running,generation==token else{return};submit(request,keyboard:true)
        }catch{onFailure?(error)}
    }
    private func submit(_ request:DockOrderRequest,keyboard:Bool){
        guard pendingOrders.count<32 else{return};pendingOrders[request.id]=(request,keyboard);onOrderRequest?(request)
    }
    /// The shared preference owner calls this only after accepting the canonical order; no speculative announcement.
    public func orderAccepted(_ id:UUID,preferences:DockSubscriptionPreferences,catalogue:[String]){
        guard running,let (request,keyboard)=pendingOrders.removeValue(forKey:id),request.catalogue==catalogue,request.proposed==preferences else{return}
        let token=generation,env=read();guard running,generation==token else{return}
        if env.overflowIDs.contains(request.movedID){overflowOpen=true}
        refresh();guard running,generation==token &+ 1 else{return}
        if keyboard{onOrderAnnouncement?(request.movedID,request.position,catalogue.count)}
    }
    public func orderRejected(_ id:UUID){pendingOrders.removeValue(forKey:id);refresh()}
    private func publish(_ value:DockInteractionPresentation){if value != presentation{presentation=value;onPresent?(value)}}
}
