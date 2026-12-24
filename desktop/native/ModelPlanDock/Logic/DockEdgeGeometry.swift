// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics

public enum DockEdgeError: Error, Equatable { case invalidGeometry, duplicateLayout }
/// Session-resolved identity only; the shared display owner persists durable identity.
public struct DockDisplayArea: Equatable, Sendable {
    public let id:String, frame:CGRect, visibleFrame:CGRect, usableFrame:CGRect
    public let backingScale: Int, name: String?
    public init(id:String,frame:CGRect,visibleFrame:CGRect,safeFrame:CGRect? = nil,backingScale:Int = 1,name:String? = nil){
        self.id=id;self.frame=frame;self.visibleFrame=visibleFrame
        self.backingScale=backingScale;self.name=name
        usableFrame=frame.intersection(visibleFrame).intersection(safeFrame ?? frame)
    }
}
/// Already-scaled registered geometry. Drawing/scale recipes are injected, never inferred from a label.
public struct DockEdgeLayout: Equatable, Sendable {
    public let displayID:String,edge:DockEdge,expandedSize:CGSize,sliverLength:CGFloat,sliverThickness:CGFloat
    /// Registered sliver centre measured from the expanded frame's global minimum along axis.
    public let alongAnchor:CGFloat
    public let hoverRects:[CGRect]
    public let flipped:Bool
    public init(displayID:String,edge:DockEdge,expandedSize:CGSize,sliverLength:CGFloat,sliverThickness:CGFloat,hoverRects:[CGRect],flipped:Bool=true,alongAnchor:CGFloat?=nil){
        self.displayID=displayID;self.edge=edge;self.expandedSize=expandedSize;self.sliverLength=sliverLength
        self.sliverThickness=sliverThickness;self.alongAnchor=alongAnchor ?? (edge.isHorizontal ? expandedSize.width:expandedSize.height)/2;self.hoverRects=hoverRects;self.flipped=flipped
    }
}
/// Where the TE widget rests when it is released away from every edge (D26 section 14, saved place): `x` in points
/// from the display's usable left edge, `ratio` the share of the vertical travel (0 at the bottom, 1 at the top).
public struct DockFloatingRest: Equatable, Sendable {
    public var x: Double, ratio: Double
    public init(x: Double, ratio: Double) { self.x = x; self.ratio = ratio }
    init(frame: CGRect, on display: DockDisplayArea) {
        x = Double(frame.minX - display.usableFrame.minX)
        ratio = DockWidgetGeometry.ratio(ofY: frame.minY, size: frame.size, on: display)
    }
    /// Kept inside the usable area, so a smaller display never loses the widget.
    func frame(size: CGSize, on display: DockDisplayArea) -> CGRect {
        DockWidgetGeometry.frame(of: .init(display: display.id, edge: .floating, ratio: ratio, x: x), size: size, on: display)
    }
}
public struct DockEdgePreference: Equatable, Sendable {
    public var displayID:String?,edge:DockEdge,alongFraction:Double
    /// Set while the widget floats; `edge` then only picks its orientation and the side its card opens on.
    public var floating: DockFloatingRest?
    /// The widget floats and no spot is saved: it floats where it would dock, at this edge and height.
    public var floatsInPlace: Bool
    /// Vertical alongFraction uses global bottom-to-top; horizontal uses left-to-right.
    public init(displayID:String?=nil,edge:DockEdge = .right,alongFraction:Double=0.5,floating:DockFloatingRest?=nil,floatsInPlace:Bool=false){self.displayID=displayID;self.edge=edge;self.alongFraction=alongFraction;self.floating=floating;self.floatsInPlace=floatsInPlace}
}
public struct DockEdgePlacement: Equatable, Sendable {
    public let displayID:String,edge:DockEdge,alongFraction:Double,frame:CGRect,sliverFrame:CGRect,wakeFrame:CGRect
    public let layout:DockEdgeLayout
    public let floating:DockFloatingRest?
    public init(displayID:String,edge:DockEdge,alongFraction:Double,frame:CGRect,
                sliverFrame:CGRect,wakeFrame:CGRect,layout:DockEdgeLayout,floating:DockFloatingRest?=nil) {
        self.displayID=displayID;self.edge=edge;self.alongFraction=alongFraction
        self.frame=frame;self.sliverFrame=sliverFrame;self.wakeFrame=wakeFrame;self.layout=layout;self.floating=floating
    }
    public var preference:DockEdgePreference{.init(displayID:displayID,edge:edge,alongFraction:alongFraction,floating:floating)}
    /// This placement moved to a floating rest; the strip and wake rectangles follow the frame.
    func resting(_ rest:DockFloatingRest,on display:DockDisplayArea)->DockEdgePlacement{
        let moved=rest.frame(size:frame.size,on:display),dx=moved.minX-frame.minX,dy=moved.minY-frame.minY
        return .init(displayID:displayID,edge:edge,alongFraction:alongFraction,frame:moved,
                     sliverFrame:sliverFrame.offsetBy(dx:dx,dy:dy),wakeFrame:wakeFrame.offsetBy(dx:dx,dy:dy),
                     layout:layout,floating:rest)
    }
    public var globalHoverRects:[CGRect]{layout.hoverRects.map{Self.globalRect($0,in:frame,flipped:layout.flipped)}}
    public static func globalRect(_ local:CGRect,in frame:CGRect,flipped:Bool)->CGRect{
        CGRect(x:frame.minX+local.minX,y:flipped ? frame.maxY-local.maxY:frame.minY+local.minY,width:local.width,height:local.height)
    }
}
/// One geometry path for normal placement, migration and drag/drop. Never returns a floating state (the edge
/// controller moves the TE widget to its `DockFloatingRest` afterwards); all four edges rest inside the visible frame (the top edge sits below the menu bar, A-1106-4).
public enum DockEdgeGeometry {
    public static let allowedEdges:[DockEdge]=[.right,.left,.bottom,.top]
    private static func finite(_ r:CGRect)->Bool{
        [r.minX,r.minY,r.width,r.height].allSatisfy{$0.isFinite} && r.width>0 && r.height>0 && r.width<=100_000 && r.height<=100_000 && abs(r.minX)<=1_000_000 && abs(r.minY)<=1_000_000
    }
    public static func validate(displays:[DockDisplayArea],layouts:[DockEdgeLayout])throws{
        guard displays.count<=256, layouts.count<=768, Set(displays.map(\.id)).count==displays.count,displays.allSatisfy({!$0.id.isEmpty && finite($0.frame) && finite($0.visibleFrame) && finite($0.usableFrame)}) else{throw DockEdgeError.invalidGeometry}
        var keys=Set<String>()
        for p in layouts{
            guard !p.displayID.isEmpty,p.expandedSize.width.isFinite,p.expandedSize.height.isFinite,
                p.expandedSize.width>0,p.expandedSize.height>0,p.expandedSize.width<=4096,p.expandedSize.height<=4096,
                p.sliverLength.isFinite,p.sliverLength>0,p.sliverLength<=4096,p.sliverThickness.isFinite,p.sliverThickness>0,p.sliverThickness<=256,
                p.alongAnchor.isFinite,p.alongAnchor>=0,p.alongAnchor<=(p.edge.isHorizontal ? p.expandedSize.width:p.expandedSize.height),
                p.hoverRects.count<=4096,p.hoverRects.allSatisfy(finite) else{throw DockEdgeError.invalidGeometry}
            guard keys.insert(p.displayID+"/"+String(describing:p.edge)).inserted else{throw DockEdgeError.duplicateLayout}
        }
    }
    /// Retention rectangles include boundaries, but an exact adjoining-display endpoint must not wake.
    public static func canWake(at point:CGPoint,placement:DockEdgePlacement,displays:[DockDisplayArea])->Bool{
        let r=placement.wakeFrame
        guard point.x.isFinite,point.y.isFinite,point.x>=r.minX,point.x<=r.maxX,point.y>=r.minY,point.y<=r.maxY,
              let d=displays.first(where:{$0.id==placement.displayID}) else{return false}
        for other in displays where other.id != d.id{
            let f=d.frame,n=other.frame
            switch placement.edge{
            case .left:if point.x<=f.minX && n.minX<f.minX && n.maxX>=f.minX && point.y>=n.minY && point.y<=n.maxY{return false}
            case .right:if point.x>=f.maxX && n.maxX>f.maxX && n.minX<=f.maxX && point.y>=n.minY && point.y<=n.maxY{return false}
            case .bottom:if point.y<=f.minY && n.minY<f.minY && n.maxY>=f.minY && point.x>=n.minX && point.x<=n.maxX{return false}
            case .top:if point.y>=f.maxY && n.maxY>f.maxY && n.minY<=f.maxY && point.x>=n.minX && point.x<=n.maxX{return false}
            }
        };return true
    }
    public static func resolve(preference:DockEdgePreference,displays:[DockDisplayArea],layouts:[DockEdgeLayout],pointer:CGPoint?,primaryID:String?,nearest:Bool=false,cornerClearance:CGFloat=24,wakeDepth:CGFloat=20)throws->DockEdgePlacement?{
        try validate(displays:displays,layouts:layouts)
        guard preference.alongFraction.isFinite,cornerClearance.isFinite,cornerClearance>=0,wakeDepth.isFinite,wakeDepth>0,
              pointer.map({$0.x.isFinite && $0.y.isFinite}) ?? true else{throw DockEdgeError.invalidGeometry}
        let sorted = displays.sorted { $0.id < $1.id }
        if nearest {
            guard let pointer, let display = PulsePanelDrag.display(at: pointer, in: sorted) else { return nil }
            let intent = PulsePanelDrag.nearestPlacement(pointer: pointer, display: display)
            return PulseRestingPlacement.resolve(preference: intent, display: display, layouts: layouts,
                                                corner: cornerClearance, wake: wakeDepth)
        }
        let chosen = PulseRestingPlacement.display(preference: preference, displays: sorted, pointer: pointer, primaryID: primaryID)
        return PulseRestingPlacement.resolve(preference: preference, display: chosen, layouts: layouts,
                                            corner: cornerClearance, wake: wakeDepth)
    }
}
