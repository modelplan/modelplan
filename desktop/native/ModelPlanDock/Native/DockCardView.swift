// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit

@MainActor private final class DockCardButton:NSButton {
    var invoke:(()->Void)?,focusChanged:(()->Void)?
    override func becomeFirstResponder()->Bool { let accepted=super.becomeFirstResponder();if accepted{focusChanged?()};return accepted }
    override func resignFirstResponder()->Bool { let accepted=super.resignFirstResponder();if accepted{focusChanged?()};return accepted }
    init(_ title:String,_ invoke:@escaping ()->Void){super.init(frame:.zero);self.title=title;self.invoke=invoke;bezelStyle = .rounded;target=self;action=#selector(pressed)}
    required init?(coder:NSCoder){fatalError()}
    @objc private func pressed(){invoke?()}
    override func accessibilityPerformPress() -> Bool {
        guard isEnabled, !isHiddenOrHasHiddenAncestor, let invoke else { return false }
        invoke()
        return true
    }
    func retire(){invoke=nil;focusChanged=nil;isEnabled=false;target=nil;action=nil}
}
/// Neutral complete card; official geometry/material/font/brand image is an injected appearance input.
/// Layout follows the accepted r7 card (card.js / dock.css .c7): a plate with a header
/// (mark, name over plan, read time on the right), an inset readout window with fixed
/// four-column rows (label / ten-segment bar / percent / time) and wide rows (label / value / detail).
@MainActor public struct DockCardStyle {
    public var width:CGFloat=300,padding:CGFloat=12,fontSize:CGFloat=12,brandSize:CGFloat=16
    /// G3-50: the vendor mark's visible size (its longest side) inside the `brandSize` slot, for a mark
    /// already cropped to its visible glyph. nil fills the slot. The slot keeps the header layout.
    public var brandMarkSize:CGFloat?=nil
    /// The height of the card title's line (ascender to descender of the bold name font): a mark this
    /// tall reads as the same size as the title, as a 16 pt icon does beside 13 pt text in AppKit lists.
    public static func titleMarkSize(nameFontSize:CGFloat)->CGFloat{
        let font=NSFont.systemFont(ofSize:nameFontSize,weight:.bold)
        return (2*(font.ascender-font.descender)).rounded()/2
    }
    /// Plate padding above and below the content (horizontal padding is `padding`).
    public var verticalPadding:CGFloat=12
    /// The ten-segment quota bar: size and gap between segments.
    public var barSize=CGSize(width:96,height:10),barGap:CGFloat=2
    /// The footer's enter/close buttons. The production widget card has none (owner D37, 11-06):
    /// an unpinned card closes when the pointer leaves, a keyboard-held card closes with Esc,
    /// and Settings lives in the widget's right-click menu.
    public var showsActions=true
    public var background:NSColor = .windowBackgroundColor,ink:NSColor = .labelColor,track:NSColor = .separatorColor
    /// Secondary text: plan, read time, row labels and times.
    public var muted:NSColor = .secondaryLabelColor
    /// Ink-3: a header age over an hour old (master spec header, D474).
    public var tertiary:NSColor = .tertiaryLabelColor
    /// Plate corner radius and its 1 pt inset seam (nil: no seam).
    public var plateRadius:CGFloat=8,seam:NSColor?=nil
    /// The inset readout window behind the rows (nil: rows sit on the plate).
    public var window:NSColor?=nil,windowSeam:NSColor?=nil
    public var windowRadius:CGFloat=8,windowPadding=NSEdgeInsets(top:5,left:7,bottom:5,right:7)
    /// The selected window's row fill, reaching `rowOutset` past the text (face.css .selected-window, .cd-r margin).
    public var rowHighlight:NSColor?=nil,rowOutset:CGFloat=4,rowHighlightRadius:CGFloat=4
    /// Space under the readout before the plate's bottom padding (the prototype's empty .cd-events band).
    public var readoutBottomGap:CGFloat=0
    /// Space above each event sentence (dock.css .cd-events p margin-top).
    public var eventGap:CGFloat=6
    /// The notice's own window: gap above it and its inset (dock.css .cd-ev).
    public var noticeGap:CGFloat=7,noticePadding=NSEdgeInsets(top:6,left:8,bottom:6,right:8)
    /// Header: name size (semibold), small text size, gap after the mark, gap below the header.
    public var nameFontSize:CGFloat=13,smallFontSize:CGFloat=11,headerGap:CGFloat=8,headerBottomGap:CGFloat=7,headerMinimumHeight:CGFloat=0
    /// Row grid: label, bar and percent columns are fixed; the time column takes the rest.
    public var columns:[CGFloat]=[56,96,34],columnGap:CGFloat=5,rowMinimumHeight:CGFloat=18,rowGap:CGFloat=2
    /// Readout fonts (the LCD face) for percent values and for labels/times; nil uses the system
    /// monospaced font at `readoutSize` / `smallFontSize`.
    public var readoutFont:NSFont?=nil,readoutSmallFont:NSFont?=nil,readoutSize:CGFloat=11.5,labelLift:CGFloat=0
    /// D519: red text under 18 px (the run-out and used-up second lines) takes `RunOutWording.textRGB`; bars and rings keep `quota[.critical]`.
    public var criticalText:NSColor=NSColor(srgbRed:RunOutWording.textRGB.red,green:RunOutWording.textRGB.green,blue:RunOutWording.textRGB.blue,alpha:1)
    public var quota:[DockQuotaStatus:NSColor]=[.normal:UIToken.ok,.warning:UIToken.warn,.critical:UIToken.crit,.unknown:.secondaryLabelColor]
    /// Announced-reset ink (the card's ↺ section title).
    public var notice:NSColor = UIToken.info
    /// D504: the "resets soon, plenty left" line, the cockpit teal (--st-ok #5ad9ba); never red, amber or blue.
    public var plenty:NSColor = NSColor(srgbRed:0x5a/255,green:0xd9/255,blue:0xba/255,alpha:1)
    public var teFont: (@MainActor (CGFloat, NSFont.Weight) -> NSFont)?
    public init(){}
}
@MainActor private final class DockCardBar:NSView {
    var fraction:Double?,on:NSColor,track:NSColor
    /// Plugin rows (D327): a faint segment after the fill (D421: no threshold notch).
    var faint:Double?
    var size=CGSize(width:96,height:10){didSet{invalidateIntrinsicContentSize();needsDisplay=true}}
    var gap:CGFloat=2{didSet{needsDisplay=true}}
    var segments = 10
    init(row:DockCardRow,on:NSColor,track:NSColor){self.fraction=row.fillFraction;self.on=on;self.track=track;super.init(frame:CGRect(x:0,y:0,width:96,height:10));setAccessibilityElement(true);setAccessibilityRole(.levelIndicator);setAccessibilityValue(row.fillFraction.map{NSNumber(value:$0*100)});setAccessibilityMinValue(0);setAccessibilityMaxValue(100);setAccessibilityLabel(row.label);setAccessibilityHelp([row.value,row.detail].filter{!$0.isEmpty}.joined(separator:" · "));setAccessibilityIdentifier("dock.card.quota."+row.id)}
    required init?(coder:NSCoder){fatalError()}
    override var intrinsicContentSize:NSSize{size}
    func apply(row:DockCardRow,on:NSColor,track:NSColor){
        let changed=fraction != row.fillFraction
        fraction=row.fillFraction;self.on=on;self.track=track;faint=row.plugin?.faintFill
        setAccessibilityLabel(row.label);setAccessibilityValue(fraction.map{NSNumber(value:$0*100)})
        setAccessibilityHelp([row.value,row.detail].filter{!$0.isEmpty}.joined(separator:" · "));needsDisplay=true
        if changed{NSAccessibility.post(element:self,notification:.valueChanged)}
    }
    /// card.js lit(): whole segments of what is left; one stays lit while anything is left.
    static func litSegments(_ fraction:Double?)->Int{
        guard let fraction,fraction.isFinite,fraction>0 else{return 0}
        return max(1,min(10,Int((fraction*10).rounded())))
    }
    override func draw(_ dirtyRect:NSRect){
        if segments == 12 {
            let width = (bounds.width - 11 * gap) / 12
            let lit = ceil((fraction ?? 0) * 12)
            for i in 0..<12 {
                (Double(i) < lit ? on : track).setFill()
                CGRect(x: CGFloat(i) * (width + gap), y: 0, width: width, height: bounds.height).fill()
            }
            return
        }
        let w=max(0,(bounds.width-9*gap)/10),lit=Self.litSegments(fraction)
        let faintEnd=faint.map{f in min(10,max(lit,Int((((fraction ?? 0)+f)*10).rounded())))} ?? lit
        for i in 0..<10{
            let r=CGRect(x:CGFloat(i)*(w+gap),y:0,width:w,height:bounds.height)
            (i<lit ? on:i<faintEnd ? on.withAlphaComponent(0.35):track).setFill();NSBezierPath(roundedRect:r,xRadius:1,yRadius:1).fill()
        }
    }
}
@MainActor private final class TECardBand: NSView {
    let availability: DockCardAvailability
    let ink: NSColor, track: NSColor, accent: NSColor
    override var isFlipped: Bool { true }
    init(_ availability: DockCardAvailability, ink: NSColor, track: NSColor, accent: NSColor) {
        self.availability = availability
        self.ink = ink; self.track = track; self.accent = accent
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.levelIndicator)
        setAccessibilityValue(availability.usableThrough.map { NSNumber(value: $0 * 100) })
        setAccessibilityMinValue(0)
        setAccessibilityMaxValue(100)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        let bar = bounds.insetBy(dx: 0.6, dy: 2)
        func x(_ position: Double) -> CGFloat { bar.minX + bar.width * CGFloat(position) }
        let end = x(availability.restoresAt ?? 1)
        track.setFill()
        bar.fill()
        if let usableThrough = availability.usableThrough {
            let available = x(usableThrough)
            ink.setFill()
            CGRect(x: bar.minX, y: bar.minY, width: available - bar.minX, height: bar.height).fill()
            if end - available >= 1 {
                context.saveGState()
                context.setStrokeColor(ink.withAlphaComponent(0.6).cgColor)
                context.setLineWidth(0.75)
                context.setLineDash(phase: 0, lengths: [1.5, 1.5])
                context.stroke(CGRect(x: available, y: bar.minY + 0.5, width: end - available, height: bar.height - 1))
                context.restoreGState()
            }
        }
        for peak in availability.peaks {
            let left = x(peak.lowerBound), right = x(peak.upperBound)
            context.saveGState()
            context.clip(to: CGRect(x: left, y: bar.minY, width: right - left, height: bar.height))
            context.setStrokeColor(NSColor(white: 0.42, alpha: 1).cgColor)
            context.setLineWidth(0.75)
            for line in stride(from: left - bar.height, through: right, by: 3) {
                context.move(to: CGPoint(x: line, y: bar.maxY))
                context.addLine(to: CGPoint(x: line + bar.height, y: bar.minY))
            }
            context.strokePath()
            context.restoreGState()
        }
        if availability.restoresAt != nil {
            ink.setFill()
            CGRect(x: end - 0.5, y: bar.maxY + 0.5, width: 1, height: 1.5).fill()
        }
        accent.setFill()
        CGRect(x: 0, y: 0, width: 1.2, height: bounds.height).fill()
    }
}
/// D371 B4e (owner 11-21, compact variant 1 of 04-card-footer-compact-1138): the card's one cockpit entry. Below a 6 pt gap
/// a 1 pt hairline, then a 22 pt row: the 16 pt menu-bar rocket, "在完整面板查看" in 12 pt muted ink and "›" at the right.
/// The whole row is one button; on hover it lights up and its text turns to the full ink. The target's name is not drawn
/// (VoiceOver still reads it).
@MainActor private final class DockCardCockpitRow:NSView {
    static let hairlineHeight:CGFloat=1,rowHeight:CGFloat=22
    override var isFlipped:Bool{true}
    var invoke:(()->Void)?
    private let glyph=NSImageView(),title=NSTextField(labelWithString:""),chevron=NSTextField(labelWithString:"›")
    private var hairline=NSColor.separatorColor,ink=NSColor.labelColor,muted=NSColor.secondaryLabelColor
    private var hover=false{didSet{if hover != oldValue{applyHover();needsDisplay=true}}}
    private var tracking:NSTrackingArea?
    override init(frame:NSRect){
        super.init(frame:frame)
        for v in [glyph,title,chevron] as [NSView]{addSubview(v);v.setAccessibilityElement(false)}
        glyph.imageScaling = .scaleProportionallyDown
        for f in [title,chevron]{f.isBordered=false;f.drawsBackground=false;f.lineBreakMode = .byTruncatingTail}
        setAccessibilityElement(true);setAccessibilityRole(.button);setAccessibilityIdentifier("dock.card.cockpit")
    }
    required init?(coder:NSCoder){fatalError()}
    func configure(glyph image:NSImage?,label:String,spoken:String,ink:NSColor,muted:NSColor,hairline line:NSColor,invoke:@escaping ()->Void){
        self.invoke=invoke;hairline=line;self.ink=ink;self.muted=muted
        glyph.image=image;glyph.isHidden=image == nil
        title.stringValue=label;title.font = .systemFont(ofSize:12);chevron.font = .systemFont(ofSize:14)
        setAccessibilityLabel(spoken)
        applyHover();layout();needsDisplay=true
    }
    private func applyHover(){
        let c=hover ? ink:muted
        glyph.contentTintColor=c;title.textColor=c;chevron.textColor=c
    }
    func retire(){invoke=nil}
    /// Geometry for checks: glyph, label and chevron frames in the row's coordinates.
    var partFramesForChecks:(glyph:CGRect,title:CGRect,chevron:CGRect){(glyph.frame,title.frame,chevron.frame)}
    var isHoveredForChecks:Bool{hover}
    func setHoverForChecks(_ on:Bool){hover=on}
    var titleInkForChecks:NSColor{title.textColor ?? .clear}
    override func setFrameSize(_ newSize:NSSize){super.setFrameSize(newSize);layout()}
    override func layout(){
        super.layout()
        let top=Self.hairlineHeight,h=bounds.height-top,left:CGFloat=4,right:CGFloat=5,gap:CGFloat=6,side:CGFloat=16
        var x=left
        if !glyph.isHidden{glyph.frame=CGRect(x:x,y:top+(h-side)/2,width:side,height:side);x+=side+gap}
        let chevronHeight=ceil(chevron.fittingSize.height),chevronWidth=ceil(chevron.cell?.cellSize.width ?? 8)
        chevron.frame=CGRect(x:bounds.width-right-chevronWidth,y:top+(h-chevronHeight)/2,width:chevronWidth,height:chevronHeight)
        let titleHeight=ceil(title.fittingSize.height)
        title.frame=CGRect(x:x,y:top+(h-titleHeight)/2,width:max(0,chevron.frame.minX-gap-x),height:titleHeight)
    }
    override func updateTrackingAreas(){
        super.updateTrackingAreas()
        if let tracking{removeTrackingArea(tracking)}
        let area=NSTrackingArea(rect:.zero,options:[.mouseEnteredAndExited,.activeAlways,.inVisibleRect],owner:self,userInfo:nil)
        addTrackingArea(area);tracking=area
    }
    override func mouseEntered(with event:NSEvent){hover=true}
    override func mouseExited(with event:NSEvent){hover=false}
    override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    override func mouseDown(with event:NSEvent){}
    override func mouseUp(with event:NSEvent){
        guard bounds.contains(convert(event.locationInWindow,from:nil)) else{return}
        invoke?()
    }
    override func accessibilityPerformPress()->Bool{
        guard !isHiddenOrHasHiddenAncestor,let invoke else{return false}
        invoke();return true
    }
    override func draw(_ dirtyRect:NSRect){
        let top=Self.hairlineHeight
        if hover{
            NSColor.white.withAlphaComponent(0.06).setFill()
            NSBezierPath(roundedRect:CGRect(x:0,y:top,width:bounds.width,height:bounds.height-top),xRadius:7,yRadius:7).fill()
        }
        hairline.setFill();CGRect(x:4,y:0,width:bounds.width-8,height:top).fill()
    }
}
/// Rows lay out top-down like the card itself.
@MainActor private final class DockCardRowView:NSView { override var isFlipped:Bool{true} }
@MainActor public final class DockCardView:NSView {
    public var onEnter:((String,UInt64)->Void)?,onDismiss:(()->Void)?,onOpenURL:((URL)->Void)?,onAction:((String)->Void)?
    /// D371 B4e: the footer row "在完整面板查看" was pressed (pointer, Return or a VoiceOver press); gets the card's ID.
    public var onOpenCockpit:((String)->Void)?
    /// #2624: the card itself is one press target (the TE widget's card); its own buttons keep their presses.
    public var onPress:((String)->Void)?
    public var permitsAction:((String,UInt64)->Bool)?
    public var onFocusChange:(()->Void)?
    private var content:DockCardContent?,generation:UInt64=0,style=DockCardStyle()
    private var labels=[String:NSTextField](),buttons=[String:DockCardButton]()
    private var bars=[String:DockCardBar](),rowViews=[String:NSView](),brandView:NSImageView?,cockpitRow:DockCardCockpitRow?
    /// The readout window in card coordinates (flipped), drawn behind the rows.
    private var windowRect:CGRect?,noticeRect:CGRect?,highlightRects=[CGRect]()
    /// Plugin problem rows (D327): the only rows with a background, in their tone's ink.
    private var tintRects=[(rect:CGRect,color:NSColor)]()
    public override init(frame:NSRect){super.init(frame:frame)}
    required init?(coder:NSCoder){fatalError()}
    public override var isFlipped:Bool{true}
    public override func hitTest(_ point:NSPoint)->NSView?{
        guard let hit=super.hitTest(point) else{return nil}
        // The footer row is hit through its own labels, so ask for the row the hit view belongs to.
        let inFooter=cockpitRow.map{hit.isDescendant(of:$0)} ?? false
        return onPress == nil || hit is NSButton || inFooter ? hit:self
    }
    public override func acceptsFirstMouse(for event:NSEvent?)->Bool{onPress != nil || super.acceptsFirstMouse(for:event)}
    public override func mouseDown(with event:NSEvent){if onPress == nil{super.mouseDown(with:event)}}
    public override func mouseUp(with event:NSEvent){
        guard let onPress else{super.mouseUp(with:event);return}
        guard let id=content?.subscriptionID,bounds.contains(convert(event.locationInWindow,from:nil)) else{return}
        onPress(id)
    }
    /// Geometry read by checks: the readout window and a row's visible cells, in card coordinates.
    @_spi(DockResourceChecks) public var readoutWindowForChecks:CGRect?{windowRect}
    @_spi(DockResourceChecks) public func rowCellsForChecks(_ id:String)->[CGRect]{
        guard let row=rowViews["row."+id] else{return []}
        return row.subviews.filter{!$0.isHidden}.map{view in
            // A text cell's frame carries the field's 2 pt inset; report the grid column itself.
            row.convert(view is NSTextField ? view.frame.insetBy(dx:2,dy:0):view.frame,to:self)
        }.sorted{$0.minX<$1.minX}
    }
    @_spi(DockResourceChecks) public func rowFrameForChecks(_ id:String)->CGRect?{rowViews["row."+id]?.frame}
    private func place(_ child:NSView,in parent:NSView){if child.superview !== parent{child.removeFromSuperview();parent.addSubview(child)}}
    private func setWraps(_ field:NSTextField,_ wraps:Bool){
        field.cell?.wraps=wraps;field.cell?.isScrollable = !wraps;field.usesSingleLineMode = !wraps
        field.maximumNumberOfLines=wraps ? 0:1;field.lineBreakMode=wraps ? .byWordWrapping : .byTruncatingTail
    }
    public func apply(_ value:DockCardContent,style:DockCardStyle? = nil,brandImage:NSImage?=nil,enterDisabledReason:String?=nil,cockpitGlyph:NSImage?=nil)throws{
        let replacing=content?.subscriptionID != value.subscriptionID || (self.style.teFont != nil) != (style?.teFont != nil)
        generation &+= 1;content=nil
        if replacing { clear() }
        let style=style ?? DockCardStyle()
        do{
            try value.validate()
            guard style.width.isFinite,(160...800).contains(style.width),style.fontSize.isFinite,(8...24).contains(style.fontSize),
                  style.padding.isFinite,(0...32).contains(style.padding),style.verticalPadding.isFinite,(0...32).contains(style.verticalPadding),
                  style.brandSize.isFinite,(8...48).contains(style.brandSize),style.columns.count==3,
                  style.brandMarkSize.map({$0.isFinite && $0>0 && $0<=style.brandSize}) ?? true,
                  style.columns.allSatisfy({$0.isFinite && $0>0}) else{throw DockArtworkError.invalidManifest}
        }catch{clear();throw error}
        self.style=style;content=value;let token=generation
        if let font = style.teFont {
            layoutTECard(value, brandImage: brandImage, font: font, style: style, token: token)
            return
        }
        var usedLabels=Set<String>(),usedButtons=Set<String>(),usedBars=Set<String>(),usedRows=Set<String>()
        let small=NSFont.systemFont(ofSize:style.smallFontSize)
        let readout:NSFont=style.readoutFont ?? .monospacedSystemFont(ofSize:style.readoutSize,weight:.regular)
        let readoutSmall:NSFont=style.readoutSmallFont ?? .monospacedSystemFont(ofSize:style.smallFontSize,weight:.regular)
        func label(_ id:String,_ text:String,font:NSFont,color:NSColor,wraps:Bool=false,alignment:NSTextAlignment = .left)->NSTextField{
            usedLabels.insert(id)
            let l=labels[id] ?? NSTextField(labelWithString:"")
            labels[id]=l
            l.stringValue=text;l.font=font;l.textColor=color;l.alignment=alignment;l.toolTip=nil;setWraps(l,wraps)
            l.setAccessibilityLabel(text);l.setAccessibilityIdentifier("dock.card.text."+id);return l
        }
        func natural(_ field:NSTextField)->CGSize{field.cell?.cellSize(forBounds:CGRect(x:0,y:0,width:10_000,height:10_000)) ?? field.fittingSize}
        func wrapped(_ field:NSTextField,width:CGFloat)->CGFloat{
            field.preferredMaxLayoutWidth=width
            return ceil(field.cell?.cellSize(forBounds:CGRect(x:0,y:0,width:width,height:10_000)).height ?? field.fittingSize.height)
        }
        func height(_ field:NSTextField,width:CGFloat)->CGFloat{
            field.lineBreakMode == .byWordWrapping ? wrapped(field,width:width) : ceil(natural(field).height)
        }
        func button(_ id:String,_ title:String,_ invoke:@escaping ()->Void)->DockCardButton{
            usedButtons.insert(id);let b=buttons[id] ?? DockCardButton(title,invoke);buttons[id]=b
            b.title=title;b.invoke=invoke;b.focusChanged={ [weak self] in self?.onFocusChange?() };b.setAccessibilityIdentifier("dock.card."+id);return b
        }
        let inner=style.width-2*style.padding
        var y=style.verticalPadding
        // Header: [mark] [name over plan] … [read time over state] (card.js cd-h).
        var headerHeight:CGFloat=0,x=style.padding
        if let brandImage{
            let original=brandImage.copy() as! NSImage;original.isTemplate=false
            let image=brandView ?? NSImageView(image:original);brandView=image
            image.image=original;image.contentTintColor=nil;image.imageScaling = .scaleProportionallyDown
            image.setAccessibilityElement(false);place(image,in:self)
            image.frame=Self.brandMarkFrame(slot:CGRect(x:x,y:y,width:style.brandSize,height:style.brandSize),image:original.size,mark:style.brandMarkSize)
            x+=style.brandSize+style.headerGap;headerHeight=style.brandSize
        }else{brandView?.removeFromSuperview();brandView=nil}
        // Source · age, then any state badge, on the header's one line (card.js cd-h); the name keeps 64 pt.
        var right=[(field:NSTextField,width:CGFloat)]()
        for (id,text,size) in [("source",value.sourceAndAge,style.smallFontSize),("state",value.stateLabel,style.smallFontSize-1)] where !text.isEmpty{
            let field=label(id,text,font:.systemFont(ofSize:size),color:id == "source" && value.sourceAndAgeDimmed ? style.tertiary:style.muted,alignment:.right)
            right.append((field,ceil(natural(field).width)))
        }
        let rightLimit=max(0,style.width-style.padding-x-64-style.headerGap)
        var rightWidth=right.reduce(0){$0+$1.width}+CGFloat(max(0,right.count-1))*style.headerGap
        if rightWidth>rightLimit{
            let excess=rightWidth-rightLimit,total=max(1,right.reduce(0){$0+$1.width})
            right=right.map{($0.field,floor($0.width-excess*$0.width/total))};rightWidth=rightLimit
        }
        let nameWidth=max(40,style.width-style.padding-x-(rightWidth>0 ? rightWidth+style.headerGap:0))
        let name=label("name",value.name,font:.systemFont(ofSize:style.nameFontSize,weight:.bold),color:style.ink)
        name.setAccessibilityLabel([value.name,value.plan].filter{!$0.isEmpty}.joined(separator:" · "))
        place(name,in:self);let nameHeight=ceil(natural(name).height)
        name.frame=CGRect(x:x,y:y,width:nameWidth,height:nameHeight)
        var leftHeight=nameHeight
        if !value.plan.isEmpty{
            let plan=label("plan",value.plan,font:small,color:style.muted);place(plan,in:self)
            let h=ceil(natural(plan).height);plan.frame=CGRect(x:x,y:y+nameHeight,width:nameWidth,height:h);leftHeight+=h
        }
        // D388: the reserved minimum is the approved two-line header, kept only while the title block really
        // fills two lines (the plan line under the name); a title that fits on one line shrinks the header to it.
        headerHeight=max(headerHeight,leftHeight,leftHeight>nameHeight+0.5 ? style.headerMinimumHeight:0)
        var headerX=style.width-style.padding-rightWidth
        for cell in right{
            place(cell.field,in:self);let h=ceil(natural(cell.field).height)
            cell.field.frame=CGRect(x:headerX,y:y+(headerHeight-h)/2,width:cell.width,height:h);headerX+=cell.width+style.headerGap
        }
        // The mark sits on the name's line, not centred on the whole title block (the plan line hangs below it).
        if let brandView{brandView.frame.origin.y=y+(nameHeight-brandView.frame.height)/2}
        y+=headerHeight+style.headerBottomGap
        // Readout window with the fixed row grid (dock.css .cd-lcd / .cd-r, face.css 56/78/34/1fr).
        let pad=style.window == nil ? NSEdgeInsets(top:0,left:0,bottom:0,right:0) : style.windowPadding
        let rowWidth=inner-pad.left-pad.right
        let windowTop=y
        var rowY=y+pad.top
        let c=style.columns,g=style.columnGap
        highlightRects=[];tintRects=[];noticeRect=nil
        let readings=value.rows.filter{$0.kind != .notice && $0.kind != .event && $0.kind != .footnote && $0.kind != .alert},notices=value.rows.filter{$0.kind == .notice}
        let events=value.rows.filter{$0.kind == .event},footnotes=value.rows.filter{$0.kind == .footnote},alerts=value.rows.filter{$0.kind == .alert}
        let noticeTextWidth=inner-style.noticePadding.left-style.noticePadding.right
        // D388: the label and value columns size to this card's own content — the widest label and the widest
        // percent value across the rows, capped at the approved fixed widths — so short rows leave no reserved
        // gap; the bar column keeps the approved ten-segment width and the time column keeps the remainder.
        var labelContent:CGFloat=0,valueContent:CGFloat=0
        for row in readings{
            labelContent=max(labelContent,ceil(natural(label("row."+row.id+".label",row.label,font:readoutSmall,color:style.muted)).width))
            if row.kind == .quota || row.kind == .extraQuota{
                valueContent=max(valueContent,ceil(natural(label("row."+row.id+".value",row.value,font:readout,color:style.ink)).width))
            }
        }
        // A percent is never ellipsized (owner, build 5: "99.…"): the value column grows past the approved 34 pt to
        // the widest value, and only the time column gives way (its detail wraps below the bar when it no longer fits).
        let c0=min(labelContent,c[0]),c2=max(0,min(valueContent,rowWidth-c0-c[1]-3*g))
        for (index,row) in readings.enumerated(){
            if index>0{rowY+=style.rowGap}
            let rowID="row."+row.id
            usedRows.insert(rowID)
            let rowView=rowViews[rowID] ?? DockCardRowView();rowViews[rowID]=rowView;place(rowView,in:self)
            rowView.setAccessibilityElement(true);rowView.setAccessibilityRole(.group)
            rowView.setAccessibilityLabel([row.label,row.value,row.detail].filter{!$0.isEmpty}.joined(separator:" · "))
            let l=label(rowID+".label",row.label,font:readoutSmall,color:row.emphasised ? style.ink:style.muted);place(l,in:rowView)
            if row.kind == .extraQuota{l.setAccessibilityLabel(row.label)} // DOCK-3.6-18: no native tooltip
            let statusColor=style.quota[row.tone] ?? style.ink
            // D327: a plugin bar keeps the plugin ink; only its number takes the tone.
            let pluginInk=row.plugin.map{NSColor(srgbRed:$0.red,green:$0.green,blue:$0.blue,alpha:1)}
            let toneColor=pluginInk ?? statusColor
            let isReading=row.kind == .quota || row.kind == .extraQuota
            // DOCK-3.2-50: an unknown tone is muted, also when a retained reading over an hour old keeps its number. A plugin
            // row's number is full ink when its row is emphasised (variant A), secondary otherwise; amber/red keep their tone.
            // The reserve line's tone colours only its expiry clause (below), never its counts (§5.1, D474).
            let valueColor:NSColor = row.kind != .reserve && (row.tone == .warning || row.tone == .critical) ? toneColor : row.plugin != nil ? (row.emphasised ? style.ink:style.muted) : (isReading && row.tone == .unknown ? style.muted : style.ink)
            var cells:[(view:NSView,x:CGFloat,width:CGFloat)]=[]
            var detailBelow:NSTextField?
            if row.kind == .quota || row.kind == .extraQuota{
                usedBars.insert(row.id)
                let bar=bars[row.id] ?? DockCardBar(row:row,on:toneColor,track:style.track)
                bars[row.id]=bar;bar.apply(row:row,on:toneColor,track:style.track)
                bar.size=style.barSize;bar.gap=style.barGap;place(bar,in:rowView)
                let v=label(rowID+".value",row.value,font:readout,color:valueColor,alignment:.right);place(v,in:rowView)
                let timeX=c0+c[1]+c2+3*g,timeWidth=max(0,rowWidth-timeX)
                cells=[(view:l as NSView,x:CGFloat(0),width:c0),(view:bar as NSView,x:c0+g,width:c[1]),(view:v as NSView,x:c0+c[1]+2*g,width:c2)]
                if !row.detail.isEmpty{
                    let d=label(rowID+".detail",row.detail,font:readoutSmall,color:style.muted,alignment:.right);place(d,in:rowView)
                    // The time column holds the detail when it fits on one line; a longer detail keeps
                    // every word, on its own line under the bar and percent columns.
                    if ceil(natural(d).width)<=timeWidth{cells.append((view:d as NSView,x:timeX,width:timeWidth))}
                    else{setWraps(d,true);d.alignment = .left;detailBelow=d}
                }
            }else{
                let restX=c0+g,restWidth=max(0,rowWidth-restX)
                let v=label(rowID+".value",row.value,font:readout,color:valueColor,wraps:true);place(v,in:rowView)
                var valueWidth=restWidth
                if !row.detail.isEmpty{
                    let detailInk:NSColor = row.kind == .reserve && row.tone == .warning ? (style.quota[.warning] ?? style.muted) : style.muted
                    let d=label(rowID+".detail",row.detail,font:readoutSmall,color:detailInk,alignment:.right);place(d,in:rowView)
                    let dw=ceil(natural(d).width),vw=ceil(natural(v).width)
                    if vw+g+dw<=restWidth{valueWidth=restWidth-dw-g;cells.append((view:d as NSView,x:restX+valueWidth+g,width:dw))}
                    else{setWraps(d,true);d.alignment = .left;detailBelow=d}
                }
                cells.insert((view:v as NSView,x:restX,width:valueWidth),at:0);cells.insert((view:l as NSView,x:CGFloat(0),width:c0),at:0)
            }
            var rowHeight=style.rowMinimumHeight
            for cell in cells{if let field=cell.view as? NSTextField{rowHeight=max(rowHeight,height(field,width:cell.width))}}
            for cell in cells{
                let h:CGFloat,top:CGFloat
                if let field=cell.view as? NSTextField{
                    h=height(field,width:cell.width)
                    // Single-line cells centre on the row; a wrapped value starts on the first line.
                    top=field.lineBreakMode == .byWordWrapping ? max(0,(style.rowMinimumHeight-min(h,style.rowMinimumHeight))/2) : (rowHeight-h)/2
                }else{h=style.barSize.height;top=(rowHeight-h)/2}
                // The label's CJK face sits a point low beside the LCD digits and the bar.
                let nudge:CGFloat=cell.view === l ? -style.labelLift : 0
                // A text field insets its text by 2 pt; the grid's columns are the text's edges.
                let inset:CGFloat=cell.view is NSTextField ? 2:0
                cell.view.frame=CGRect(x:cell.x-inset,y:max(0,top)+nudge,width:cell.width+2*inset,height:h)
            }
            if let detailBelow{
                let dx=c0+g,dw=max(0,rowWidth-dx),dh=wrapped(detailBelow,width:dw)
                detailBelow.frame=CGRect(x:dx,y:rowHeight,width:dw,height:dh);rowHeight+=dh
            }
            // Master spec S4 / decision 1 (D474): line 2 under the reset, right-aligned in the time column when it fits,
            // else on its own line under the bar. Estimate and "已用完" red; nothing otherwise (D522).
            var secondBelow:NSTextField?
            if isReading, !row.secondLine.isEmpty{
                let toned=row.secondLineTone == .warning || row.secondLineTone == .critical
                let ink=row.secondLinePlenty ? style.plenty : row.secondLineTone == .critical ? style.criticalText : toned ? (style.quota[row.secondLineTone] ?? style.ink) : style.muted
                let d2=label(rowID+".detail2",row.secondLine,font:readoutSmall,color:ink,alignment:.right);place(d2,in:rowView)
                let timeX=c0+c[1]+c2+3*g,timeWidth=max(0,rowWidth-timeX)
                let w2=ceil(natural(d2).width)
                if detailBelow == nil, w2<=timeWidth{
                    let h2=height(d2,width:timeWidth)
                    d2.frame=CGRect(x:timeX-2,y:rowHeight,width:timeWidth+4,height:h2);rowHeight+=h2
                }else{
                    setWraps(d2,true);d2.alignment = .left
                    let dx=c0+g,dw=max(0,rowWidth-dx),dh=wrapped(d2,width:dw)
                    d2.frame=CGRect(x:dx,y:rowHeight,width:dw,height:dh);rowHeight+=dh
                }
                secondBelow=d2
                rowView.setAccessibilityLabel([row.label,row.value,row.detail,row.secondLine].filter{!$0.isEmpty}.joined(separator:" · "))
            }
            let kept=Set(cells.map{ObjectIdentifier($0.view)}+(detailBelow.map{[ObjectIdentifier($0)]} ?? [])+(secondBelow.map{[ObjectIdentifier($0)]} ?? []))
            for child in rowView.subviews where !kept.contains(ObjectIdentifier(child)){child.removeFromSuperview()}
            // The reserve line is spoken once, by the row; its text fields are not read a second time.
            if row.kind == .reserve{rowView.subviews.forEach{$0.setAccessibilityElement(false)}}
            rowView.frame=CGRect(x:style.padding+pad.left,y:rowY,width:rowWidth,height:rowHeight)
            if let plugin=row.plugin{
                // Variant A: the emphasis is ink only; a background marks a problem row only.
                if plugin.tinted{tintRects.append((rect:rowView.frame.insetBy(dx:-style.rowOutset,dy:0),color:statusColor.withAlphaComponent(0.16)))}
            }else if row.emphasised,style.rowHighlight != nil{highlightRects.append(rowView.frame.insetBy(dx:-style.rowOutset,dy:0))}
            rowY+=rowHeight
        }
        if readings.isEmpty{windowRect=nil;y=windowTop-style.headerBottomGap}
        else{
            rowY+=pad.bottom
            windowRect=style.window == nil ? nil : CGRect(x:style.padding,y:windowTop,width:inner,height:rowY-windowTop)
            y=rowY
        }
        // Event sentences under the readout (prototype dock.css .cd-events p: 6 pt above, 11 pt LCD face, the
        // full plate width; a warning or critical sentence takes its status ink).
        for row in events{
            let rowID="row."+row.id
            usedRows.insert(rowID)
            let rowView=rowViews[rowID] ?? DockCardRowView();rowViews[rowID]=rowView;place(rowView,in:self)
            rowView.setAccessibilityElement(true);rowView.setAccessibilityRole(.staticText);rowView.setAccessibilityLabel(row.value)
            let colour: NSColor
            if row.showsNoticeInk { colour = style.notice }
            else if row.tone == .critical { colour = style.criticalText }
            else if row.tone == .warning { colour = style.quota[.warning] ?? style.ink }
            else { colour = style.ink }
            let line=label(rowID+".value",row.value,font:readoutSmall,color:colour,wraps:true);place(line,in:rowView)
            let h=wrapped(line,width:inner);line.frame=CGRect(x:-2,y:0,width:inner+4,height:h)
            for child in rowView.subviews where child !== line{child.removeFromSuperview()}
            y+=style.eventGap;rowView.frame=CGRect(x:style.padding,y:y,width:inner,height:h);y+=h
        }
        // The announced public reset is its own window (dock.css .cd-ev): title and pill, timing, then what it is not.
        let noticeTop=y+style.noticeGap
        if !notices.isEmpty{y=noticeTop+style.noticePadding.top}else{y+=style.readoutBottomGap}
        for row in notices{
            let rowID="row."+row.id
            usedRows.insert(rowID)
            let rowView=rowViews[rowID] ?? DockCardRowView();rowViews[rowID]=rowView;place(rowView,in:self)
            rowView.setAccessibilityElement(true);rowView.setAccessibilityRole(.group)
            rowView.setAccessibilityLabel([row.label,row.pill,row.value,row.detail].filter{!$0.isEmpty}.joined(separator:" · "))
            // b8-owner-73: the title is the card's own body type in primary ink (it was blue and read as a link); blue is only the state dot.
            let title=label(rowID+".label",row.label,font:readout,color:style.ink);place(title,in:rowView)
            var kept=Set([ObjectIdentifier(title)]),top:CGFloat=0,titleWidth=noticeTextWidth
            let titleHeight=ceil(natural(title).height)
            if !row.pill.isEmpty{
                // The state is a hollow or solid dot and a word at the right of the title, not a capsule (D466, one dot rule).
                let pill=label(rowID+".pill",row.pill,font:readoutSmall,color:(row.pill.hasPrefix("●")||row.pill.hasPrefix("○")) ? style.notice : style.muted,alignment:.right);place(pill,in:rowView)
                let w=ceil(natural(pill).width)+2;titleWidth-=w+5;kept.insert(ObjectIdentifier(pill))
                pill.frame=CGRect(x:noticeTextWidth-w,y:0,width:w,height:titleHeight)
            }
            title.frame=CGRect(x:0,y:0,width:titleWidth,height:titleHeight);top+=titleHeight
            // The time is said in body type (primary ink); only the explanation under it is small and muted.
            for (suffix,text,colour,font) in [(".value",row.value,style.ink,readout),(".detail",row.detail,style.muted,readoutSmall)] where !text.isEmpty{
                let line=label(rowID+suffix,text,font:font,color:colour,wraps:true);place(line,in:rowView)
                let h=wrapped(line,width:noticeTextWidth);top+=2;line.frame=CGRect(x:0,y:top,width:noticeTextWidth,height:h);top+=h;kept.insert(ObjectIdentifier(line))
            }
            for child in rowView.subviews where !kept.contains(ObjectIdentifier(child)){child.removeFromSuperview()}
            // The reserve line is spoken once, by the row; its text fields are not read a second time.
            if row.kind == .reserve{rowView.subviews.forEach{$0.setAccessibilityElement(false)}}
            rowView.frame=CGRect(x:style.padding+style.noticePadding.left,y:y,width:noticeTextWidth,height:top);y+=top
        }
        // Source links (announced public reset): one flowing line in reading order.
        var occurrences=[URL:Int](),links=[DockCardButton]()
        for link in value.links{
            let index=occurrences[link.url,default:0];occurrences[link.url]=index+1
            let digest=SHA256.hash(data:Data(link.url.absoluteString.utf8)).map{String(format:"%02x",$0)}.joined()
            let b=button("link."+digest+".\(index)",link.label){[weak self] in
                guard let self,self.current(value,token:token) else{return};self.onOpenURL?(link.url)
            }
            b.isBordered=false;b.bezelStyle = .inline
            b.attributedTitle=NSAttributedString(string:link.label,attributes:[.font:small,.foregroundColor:style.muted])
            links.append(b)
        }
        let linkLeft=style.padding+(notices.isEmpty ? 0:style.noticePadding.left),linkRight=style.width-style.padding-(notices.isEmpty ? 0:style.noticePadding.right)
        if !links.isEmpty{
            y+=notices.isEmpty ? 6:3
            var lineX=linkLeft,lineHeight:CGFloat=0
            for b in links{
                place(b,in:self);let s=b.fittingSize,w=min(ceil(s.width),linkRight-linkLeft)
                if lineX>linkLeft && lineX+w>linkRight{y+=lineHeight+2;lineX=linkLeft;lineHeight=0}
                b.frame=CGRect(x:lineX,y:y,width:w,height:ceil(s.height))
                lineX+=w+10;lineHeight=max(lineHeight,ceil(s.height))
            }
            y+=lineHeight
        }
        if !notices.isEmpty{
            y+=style.noticePadding.bottom
            noticeRect=style.window == nil ? nil : CGRect(x:style.padding,y:noticeTop,width:inner,height:y-noticeTop)
        }
        // D233: an informational cause that needs no action is a small grey footnote at the bottom of the card.
        for row in footnotes{
            let rowID="row."+row.id
            usedRows.insert(rowID)
            let rowView=rowViews[rowID] ?? DockCardRowView();rowViews[rowID]=rowView;place(rowView,in:self)
            rowView.setAccessibilityElement(true);rowView.setAccessibilityRole(.staticText);rowView.setAccessibilityLabel(row.value)
            let line=label(rowID+".value",row.value,font:small,color:style.muted,wraps:true);place(line,in:rowView)
            let h=wrapped(line,width:inner);line.frame=CGRect(x:-2,y:0,width:inner+4,height:h)
            for child in rowView.subviews where child !== line{child.removeFromSuperview()}
            y+=style.eventGap;rowView.frame=CGRect(x:style.padding,y:y,width:inner,height:h);y+=h
        }
        // DOCK-3.8-52: the shared alert sentence closes the card, in its status ink, the plate's full width.
        for row in alerts{
            let rowID="row."+row.id
            usedRows.insert(rowID)
            let rowView=rowViews[rowID] ?? DockCardRowView();rowViews[rowID]=rowView;place(rowView,in:self)
            rowView.setAccessibilityElement(true);rowView.setAccessibilityRole(.staticText);rowView.setAccessibilityLabel(row.value)
            let colour=row.tone == .warning || row.tone == .critical ? (style.quota[row.tone] ?? style.ink) : style.muted
            let line=label(rowID+".value",row.value,font:readoutSmall,color:colour,wraps:true);place(line,in:rowView)
            let h=wrapped(line,width:inner);line.frame=CGRect(x:-2,y:0,width:inner+4,height:h)
            for child in rowView.subviews where child !== line{child.removeFromSuperview()}
            y+=style.eventGap;rowView.frame=CGRect(x:style.padding,y:y,width:inner,height:h);y+=h
        }
        // D41: an action this subscription needs now, independent of the footer buttons.
        if !value.actionLabel.isEmpty{
            let action=button("action",value.actionLabel){[weak self] in guard let self,self.current(value,token:token) else{return};self.onAction?(value.subscriptionID)}
            y+=6;place(action,in:self);let s=action.fittingSize
            action.frame=CGRect(x:style.padding,y:y,width:min(ceil(s.width),inner),height:ceil(s.height));y+=ceil(s.height)
        }
        if style.showsActions{
            let enter=button("enter",value.enterLabel){[weak self] in guard let self,self.current(value,token:token) else{return};self.onEnter?(value.subscriptionID,value.revision)}
            enter.isEnabled = enterDisabledReason == nil;enter.setAccessibilityHelp(enterDisabledReason)
            let close=button("close",value.dismissLabel){[weak self] in guard let self,self.current(value,token:token) else{return};self.onDismiss?()}
            y+=8
            var footerX=style.width-style.padding,footerHeight:CGFloat=0
            for b in [close,enter]{
                place(b,in:self);let s=b.fittingSize
                b.frame=CGRect(x:footerX-ceil(s.width),y:y,width:ceil(s.width),height:ceil(s.height));footerX-=ceil(s.width)+8;footerHeight=max(footerHeight,ceil(s.height))
            }
            y+=footerHeight
        }
        // D371 B4e (compact variant 1): 6 pt gap, a 1 pt hairline, a 22 pt row reaching 4 pt past the text margins, 4 pt below.
        if !value.cockpitLabel.isEmpty{
            let footer=cockpitRow ?? DockCardCockpitRow();cockpitRow=footer;place(footer,in:self)
            let spoken=[value.cockpitLabel,value.cockpitTarget].filter{!$0.isEmpty}.joined(separator:" ")
            footer.configure(glyph:cockpitGlyph,label:value.cockpitLabel,spoken:spoken,ink:style.ink,muted:style.muted,hairline:style.muted.withAlphaComponent(0.22)){[weak self] in guard let self,self.current(value,token:token) else{return};self.onOpenCockpit?(value.subscriptionID)}
            let height=DockCardCockpitRow.hairlineHeight+DockCardCockpitRow.rowHeight
            y+=6;footer.frame=CGRect(x:style.padding-4,y:y,width:inner+8,height:height);y+=height+4
        }else{cockpitRow?.retire();cockpitRow?.removeFromSuperview();cockpitRow=nil;y+=style.verticalPadding}
        setAccessibilityRole(.group);setAccessibilityLabel(value.name);setAccessibilityHelp(nil)
        for id in Array(buttons.keys) where !usedButtons.contains(id){if let b=buttons.removeValue(forKey:id){b.retire();b.removeFromSuperview()}}
        for id in Array(bars.keys) where !usedBars.contains(id){if let bar=bars.removeValue(forKey:id){bar.setAccessibilityElement(false);bar.removeFromSuperview()}}
        for id in Array(labels.keys) where !usedLabels.contains(id){labels.removeValue(forKey:id)?.removeFromSuperview()}
        for id in Array(rowViews.keys) where !usedRows.contains(id){if let row=rowViews.removeValue(forKey:id){row.setAccessibilityElement(false);row.removeFromSuperview()}}
        frame.size=CGSize(width:style.width,height:max(40,ceil(y)))
        setAccessibilityElement(true);needsDisplay=true
    }

    private func layoutTECard(_ value: DockCardContent, brandImage: NSImage?, font: @MainActor (CGFloat, NSFont.Weight) -> NSFont,
                              style: DockCardStyle, token: UInt64) {
        clear()
        content = value
        let left: CGFloat = 26, right = style.width - left
        let accent = NSColor(srgbRed: 0.875, green: 0.376, blue: 0.298, alpha: 1)
        func field(_ id: String, _ text: String, x: CGFloat, y: CGFloat, width: CGFloat, size: CGFloat = 10,
                   weight: NSFont.Weight = .medium, colour: NSColor, align: NSTextAlignment = .left,
                   parent: NSView? = nil) -> NSTextField {
            let view = NSTextField(labelWithString: text)
            view.font = font(size, weight)
            view.textColor = colour
            view.alignment = align
            setWraps(view, false)
            view.frame = CGRect(x: x, y: y, width: width, height: ceil(view.fittingSize.height))
            view.setAccessibilityIdentifier("dock.card.text." + id)
            if id == "source" { view.setAccessibilityLabel(text) }
            (parent ?? self).addSubview(view)
            labels[id] = view
            return view
        }
        func line(_ y: CGFloat) {
            let rule = NSView(frame: CGRect(x: 16, y: y, width: style.width - 32, height: 1))
            rule.wantsLayer = true
            rule.layer?.backgroundColor = NSColor(srgbRed: 34 / 255, green: 34 / 255, blue: 33 / 255, alpha: 1).cgColor
            rule.setAccessibilityElement(false)
            addSubview(rule)
        }
        func wrap(_ label: NSTextField) {
            let width = label.frame.width
            guard label.intrinsicContentSize.width > width else { return }
            setWraps(label, true)
            label.preferredMaxLayoutWidth = width
            label.frame.size.height = ceil(label.cell?.cellSize(forBounds:
                CGRect(x: 0, y: 0, width: width, height: 500)).height ?? label.frame.height)
        }
        func singleLineWidth(_ text: String) -> CGFloat {
            ceil((text as NSString).size(withAttributes: [.font: font(10, .medium)]).width) + 6
        }
        var titleX = left
        if let brandImage {
            let mark = NSImageView(image: brandImage)
            mark.frame = CGRect(x: left, y: 25, width: 12, height: 12)
            mark.imageScaling = .scaleProportionallyDown
            mark.setAccessibilityElement(false)
            brandView = mark
            addSubview(mark)
            titleX += 22
        }
        let name = field("name", value.name, x: titleX, y: 24, width: right - titleX, size: 14, weight: .bold, colour: style.ink)
        if !value.plan.isEmpty {
            let planX = min(right - 76, titleX + ceil(name.fittingSize.width) + 8)
            name.frame.size.width = planX - titleX - 6
            _ = field("plan", value.plan, x: planX, y: 27, width: right - planX, colour: style.muted)
        }
        line(48)
        var y: CGFloat = 55
        let basis = value.rows.first { $0.id == "te.basis" }?.value
        for (id, size, weight, colour) in [("te.conclusion", CGFloat(14), NSFont.Weight.bold, style.ink),
                                           ("te.basis", CGFloat(10), NSFont.Weight.medium, style.muted)] {
            if let text = value.rows.first(where: { $0.id == id })?.value, !text.isEmpty {
                let fieldID = text == value.sourceAndAge ? "source" : id
                let label = field(fieldID, text, x: left, y: y, width: right - left, size: size, weight: weight, colour: colour)
                wrap(label)
                y += label.frame.height + 2
            }
        }
        y += 4
        let readingRows = value.rows.filter { $0.kind == .quota || $0.kind == .extraQuota }
        for row in readingRows {
            let rowID = "row." + row.id
            let group = DockCardRowView(frame: CGRect(x: left, y: y, width: right - left, height: 16))
            rowViews[rowID] = group
            addSubview(group)
            group.setAccessibilityElement(true)
            group.setAccessibilityRole(.group)
            group.setAccessibilityLabel([row.label, row.value, row.detail].filter { !$0.isEmpty }.joined(separator: " · "))
            let ink = row.emphasised && row.tone != .unknown ? style.ink : style.muted
            let roundedValue = row.value.hasSuffix("%") && row.value.count > 4
                ? Double(row.value.dropLast()).map { "\(Int($0.rounded()))%" } ?? row.value : row.value
            _ = field(rowID + ".label", row.label, x: 0, y: 0, width: 34, colour: ink, parent: group)
            _ = field(rowID + ".value", roundedValue, x: 34, y: 0, width: 32, colour: ink, parent: group)
            let bar = DockCardBar(row: row, on: ink, track: style.track)
            bar.segments = 12
            bar.gap = 1
            bar.frame = CGRect(x: 66, y: 6, width: 40, height: 4)
            bar.setAccessibilityElement(false)
            group.addSubview(bar)
            if let time = row.timeLeftFraction {
                let marker = NSView(frame: CGRect(x: bar.frame.minX + (bar.frame.width * CGFloat(time)).rounded() - 0.75,
                                                  y: 4, width: 1.5, height: 8))
                marker.wantsLayer = true
                marker.layer?.backgroundColor = style.ink.cgColor
                marker.setAccessibilityIdentifier("dock.card.reset." + row.id)
                group.addSubview(marker)
            }
            // The full paid-overage line is already visible directly under the conclusion.
            let detail = basis == row.detail && row.value == "0%"
                ? String(row.detail.components(separatedBy: " · ").last ?? row.detail) : row.detail
            let unit = field(rowID + ".detail", detail, x: 112, y: 0, width: right - left - 112,
                             colour: ink, align: .right, parent: group)
            wrap(unit)
            group.frame.size.height = max(16, unit.frame.height)
            for child in group.subviews { child.setAccessibilityElement(false) }
            y += group.frame.height
        }
        if !value.sourceAndAge.isEmpty, labels["source"] == nil {
            let age = field("source", value.sourceAndAge, x: left, y: y + 2, width: right - left,
                            size: 9, colour: style.muted, align: .right)
            wrap(age)
            y += age.frame.height + 4
        }
        for row in value.rows where row.kind == .reserve || row.kind == .notice {
            let rowID = "row." + row.id
            let width = right - left
            let group = DockCardRowView(frame: CGRect(x: left, y: y + 3, width: width, height: 0))
            rowViews[rowID] = group
            addSubview(group)
            let state = row.pill
            group.setAccessibilityElement(true)
            group.setAccessibilityRole(.group)
            group.setAccessibilityLabel([row.label, state, row.value, row.detail].filter { !$0.isEmpty }.joined(separator: " · "))
            let title = field(rowID + ".label", row.label, x: 0, y: 0, width: width, colour: style.ink, parent: group)
            let valueX: CGFloat = row.kind == .reserve ? min(70, ceil(title.intrinsicContentSize.width) + 8) : 0
            if row.kind == .reserve { title.frame.size.width = valueX - 4 }
            wrap(title)
            let valueY = row.kind == .reserve ? 0 : title.frame.maxY + 1
            let body = field(rowID + ".value", row.value, x: valueX, y: valueY, width: width - valueX,
                             colour: style.ink, parent: group)
            let bodyWidth = max(singleLineWidth(row.value), ceil(body.intrinsicContentSize.width) + 4)
            // Issue #2088: "reserve 1 · exp. 16d 23h" reads as one line, so the expiry follows a dot.
            let dotWidth = singleLineWidth("·")
            let inlineExpiry = row.kind == .reserve && !row.detail.isEmpty &&
                bodyWidth + dotWidth + 4 + singleLineWidth(row.detail) <= body.frame.width
            if inlineExpiry {
                body.frame.size.width = bodyWidth
                _ = field(rowID + ".separator", "·", x: body.frame.maxX, y: valueY, width: dotWidth,
                          colour: style.muted, parent: group)
                let expiryX = body.frame.maxX + dotWidth + 4
                _ = field(rowID + ".detail", row.detail, x: expiryX, y: valueY, width: width - expiryX,
                          colour: style.muted, parent: group)
            }
            wrap(body)
            var height = max(title.frame.maxY, body.frame.maxY)
            for (id, text) in [("detail", inlineExpiry ? "" : row.detail), ("pill", state)] where !text.isEmpty {
                let note = field(rowID + "." + id, text, x: valueX, y: height + 1, width: width - valueX,
                                 colour: style.muted, parent: group)
                wrap(note)
                height = note.frame.maxY
            }
            group.frame.size.height = height
            group.subviews.forEach { $0.setAccessibilityElement(false) }
            y = group.frame.maxY
        }
        var linkX = left, linkHeight: CGFloat = 0
        for (index, link) in value.links.enumerated() {
            let button = DockCardButton(link.label) { [weak self] in
                guard let self, self.current(value, token: token) else { return }
                self.onOpenURL?(link.url)
            }
            let id = "link.\(index)"
            button.setAccessibilityIdentifier("dock.card." + id)
            button.focusChanged = { [weak self] in self?.onFocusChange?() }
            button.isBordered = false
            button.bezelStyle = .inline
            button.attributedTitle = NSAttributedString(string: link.label, attributes: [.font: font(11, .medium), .foregroundColor: style.muted])
            let size = button.fittingSize
            let width = min(ceil(size.width), right - left)
            if linkX + width > right {
                y += linkHeight
                linkX = left
                linkHeight = 0
            }
            button.frame = CGRect(x: linkX, y: y + 2, width: width, height: ceil(size.height))
            linkX = button.frame.maxX + 8
            linkHeight = max(linkHeight, button.frame.height + 2)
            buttons[id] = button
            addSubview(button)
        }
        y += linkHeight
        if !value.actionLabel.isEmpty {
            let button = DockCardButton(value.actionLabel) { [weak self] in
                guard let self, self.current(value, token: token) else { return }
                self.onAction?(value.subscriptionID)
            }
            button.focusChanged = { [weak self] in self?.onFocusChange?() }
            button.frame = CGRect(x: left, y: y + 2, width: right - left, height: 22)
            buttons["action"] = button
            addSubview(button)
            y += 26
        }
        let availability = value.rows.first { $0.id == "te.availability" }
        let primaryModel = value.rows.first { $0.id == "te.primaryModel" }
        if availability != nil || primaryModel != nil {
            line(y + 3)
            y += 9
            if let availability, let timeline = availability.availability {
                let labelWidth: CGFloat = 30
                _ = field(availability.id, availability.label, x: left, y: y, width: labelWidth, colour: style.muted)
                let band = TECardBand(timeline, ink: style.ink, track: style.track, accent: accent)
                let modelWidth = primaryModel.map { min(104, singleLineWidth($0.value)) } ?? 0
                band.frame = CGRect(x: left + labelWidth, y: y + 2,
                                    width: right - left - labelWidth - modelWidth - 10, height: 9)
                band.setAccessibilityLabel(availability.label)
                addSubview(band)
            }
            if let primaryModel {
                let width = min(104, singleLineWidth(primaryModel.value))
                let model = field(primaryModel.id, primaryModel.value, x: right - width, y: y, width: width,
                                  colour: style.ink, align: .right)
                let star = (primaryModel.value as NSString).range(of: "★")
                if star.location != NSNotFound {
                    let text = NSMutableAttributedString(attributedString: model.attributedStringValue)
                    text.addAttribute(.foregroundColor, value: accent, range: star)
                    model.attributedStringValue = text
                }
                model.setAccessibilityLabel([primaryModel.label, primaryModel.value].filter { !$0.isEmpty }.joined(separator: " · "))
            }
            y += 15
        }
        frame.size = CGSize(width: style.width, height: max(40, y + 17))
        // The prototype's card gasket is full-bleed with its 1.5 pt inset clip.
        windowRect = bounds.insetBy(dx: 1.5, dy: 1.5)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel(value.name)
        needsDisplay = true
    }
    /// D371 B4e checks: the cockpit footer row, its frame in card coordinates and its parts.
    @_spi(DockResourceChecks) public var cockpitRowFrameForChecks:CGRect?{cockpitRow?.frame}
    @_spi(DockResourceChecks) public var cockpitRowPartsForChecks:(glyph:CGRect,title:CGRect,chevron:CGRect)?{cockpitRow?.partFramesForChecks}
    @_spi(DockResourceChecks) public var cockpitRowLabelForChecks:String?{cockpitRow?.accessibilityLabel()}
    @_spi(DockResourceChecks) public var cockpitRowHoveredForChecks:Bool{cockpitRow?.isHoveredForChecks ?? false}
    @_spi(DockResourceChecks) public var cockpitRowTitleInkForChecks:NSColor?{cockpitRow?.titleInkForChecks}
    @_spi(DockResourceChecks) public func hoverCockpitRowForChecks(_ on:Bool){cockpitRow?.setHoverForChecks(on)}
    @_spi(DockResourceChecks) public func pressCockpitRowForChecks()->Bool{cockpitRow?.accessibilityPerformPress() ?? false}
    /// Checks: what VoiceOver reads for a row (its own label) and the text fields under it that would be read again.
    @_spi(DockResourceChecks) public func rowSpeechForChecks(_ id:String)->(label:String?,spokenChildren:[String])?{
        guard let row=rowViews["row."+id] else{return nil}
        return (row.accessibilityLabel(),row.subviews.compactMap{($0 as? NSTextField).flatMap{$0.isAccessibilityElement() ? $0.stringValue:nil}})
    }
    /// The mark's frame in its slot: aspect-fitted to `mark` points (the whole slot when nil), centred.
    public static func brandMarkFrame(slot:CGRect,image:CGSize,mark:CGFloat?)->CGRect{
        let side=min(mark ?? slot.width,slot.width,slot.height)
        guard image.width>0,image.height>0,image.width.isFinite,image.height.isFinite else{return slot}
        let k=side/max(image.width,image.height),w=image.width*k,h=image.height*k
        return CGRect(x:slot.midX-w/2,y:slot.midY-h/2,width:w,height:h)
    }
    /// The vendor mark's frame inside the card (checks).
    public var brandMarkFrameForChecks:CGRect?{brandView?.frame}
    /// The name label's frame inside the card (checks).
    public var nameFrameForChecks:CGRect?{labels["name"]?.frame}
    private func current(_ value:DockCardContent,token:UInt64)->Bool{
        guard !isHiddenOrHasHiddenAncestor,generation==token,content==value,permitsAction?(value.subscriptionID,value.revision) ?? true else{return false}
        return generation==token && content==value
    }
    private func clear(){
        content=nil;buttons.values.forEach{$0.retire()};bars.values.forEach{$0.setAccessibilityElement(false)}
        rowViews.values.forEach{$0.setAccessibilityElement(false)}
        subviews.forEach{$0.removeFromSuperview()}
        buttons.removeAll();bars.removeAll();labels.removeAll();rowViews.removeAll();brandView=nil;cockpitRow?.retire();cockpitRow=nil;windowRect=nil;noticeRect=nil;highlightRects=[];tintRects=[]
    }
    public override func draw(_ dirtyRect:NSRect){
        // Flat plate with a 1 pt inset seam; dark readout window with its own seam (face.css #card.c7).
        NSColor.clear.setFill();bounds.fill(using:.copy)
        style.background.setFill();NSBezierPath(roundedRect:bounds,xRadius:style.plateRadius,yRadius:style.plateRadius).fill()
        if let seam=style.seam{
            seam.setStroke()
            let edge=NSBezierPath(roundedRect:bounds.insetBy(dx:0.5,dy:0.5),xRadius:max(0,style.plateRadius-0.5),yRadius:max(0,style.plateRadius-0.5))
            edge.lineWidth=1;edge.stroke()
        }
        for rect in [windowRect,noticeRect].compactMap({$0}){
            guard let fill=style.window else{break}
            fill.setFill();NSBezierPath(roundedRect:rect,xRadius:style.windowRadius,yRadius:style.windowRadius).fill()
            if let seam=style.windowSeam{
                seam.setStroke()
                let edge=NSBezierPath(roundedRect:rect.insetBy(dx:0.5,dy:0.5),xRadius:max(0,style.windowRadius-0.5),yRadius:max(0,style.windowRadius-0.5))
                edge.lineWidth=1;edge.stroke()
            }
        }
        if let highlight=style.rowHighlight{
            highlight.setFill()
            for rect in highlightRects{NSBezierPath(roundedRect:rect,xRadius:style.rowHighlightRadius,yRadius:style.rowHighlightRadius).fill()}
        }
        for tint in tintRects{tint.color.setFill();NSBezierPath(roundedRect:tint.rect,xRadius:style.rowHighlightRadius,yRadius:style.rowHighlightRadius).fill()}
    }
    public func dispose(){generation &+= 1;clear();setAccessibilityElement(false);onEnter=nil;onDismiss=nil;onOpenURL=nil;onAction=nil;onOpenCockpit=nil;onPress=nil;onFocusChange=nil;permitsAction=nil}
}
