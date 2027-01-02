// SPDX-License-Identifier: MIT
import AppKit
import CoreText
import ModelPlanTEShell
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
    /// TE cards use the widget finish. Other styles supply a flat background.
    public var aluminiumDark: Bool?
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
    public var teHeadlineBaseline: CGFloat = 48

    /// The same tabular face measures the compact reset notice and draws it.
    public static func teRowFont(_ medium: NSFont) -> NSFont {
        let numbers: [NSFontDescriptor.FeatureKey: Int] = [
            .typeIdentifier: Int(kNumberSpacingType), .selectorIdentifier: Int(kMonospacedNumbersSelector)
        ]
        let descriptor = medium.fontDescriptor.addingAttributes([.featureSettings: [numbers]])
        return NSFont(descriptor: descriptor, size: 10) ?? medium
    }

    public init(){}
}
@MainActor private final class DockCardBar:NSView {
    var fraction:Double?,on:NSColor,track:NSColor
    /// Plugin rows (D327): a faint segment after the fill (D421: no threshold notch).
    var faint:Double?
    var size=CGSize(width:96,height:10){didSet{invalidateIntrinsicContentSize();needsDisplay=true}}
    var gap:CGFloat=2{didSet{needsDisplay=true}}
    var segments = 10
    var timeMarker: CGFloat?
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
                let start = CGFloat(i) * (width + gap)
                let end = start + width
                if let marker = timeMarker {
                    let clearance: CGFloat = bounds.height == 7 ? 3 : 1.75
                    let before = max(0, min(end, marker - clearance) - start)
                    let after = min(end, max(start, marker + clearance))
                    CGRect(x: start, y: 0, width: before, height: bounds.height).fill()
                    CGRect(x: after, y: 0, width: end - after, height: bounds.height).fill()
                } else {
                    CGRect(x: start, y: 0, width: width, height: bounds.height).fill()
                }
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
/// The card is flipped. Keep the field for accessibility and inspection, but draw its
/// actual runs on the grid instead of letting NSTextFieldCell position them again.
@MainActor private final class TECardTextField: NSTextField {
    private var baseline: CGFloat = 0
    // `part` is the string a line of `detailLines` was made from; nil, the line is a run of the field's whole string.
    private var lines: [(line: CTLine, offset: CGFloat, part: String?)] = []
    private var signFill: NSColor?
    private(set) var firstIndent: CGFloat = 0
    override var isFlipped: Bool { true }
    override var firstBaselineOffsetFromTop: CGFloat { baseline }
    var lastLineOffset: CGFloat { lines.last?.offset ?? 0 }

    // Inspect the runs passed to CTLineDraw, including fallback fonts and any truncation.
    var drawnLines: [(text: String, width: CGFloat)] {
        return lines.compactMap { run in
            let line = run.line
            // A line's range counts in the string it was made from.
            let source = (run.part ?? stringValue) as NSString
            let range = CTLineGetStringRange(line)
            guard range.location >= 0, range.length <= source.length - range.location else { return nil }
            let visible = Self.advance(line) - CGFloat(CTLineGetTrailingWhitespaceWidth(line))
            return (source.substring(with: NSRange(location: range.location, length: range.length)), visible)
        }
    }

    static func advance(_ line: CTLine) -> CGFloat {
        CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
    }

    /// Return the height including the last line's descenders. The two-point side
    /// insets belong to the field, not to the text column.
    func prepare(width: CGFloat, wraps: Bool, detailLines: [String]?, signFill: NSColor?,
                 badgeIndent: CGFloat = 0) -> CGFloat {
        self.signFill = signFill
        let string = attributedStringValue
        let full = CTLineCreateWithAttributedString(string)
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        CTLineGetTypographicBounds(full, &ascent, &descent, &leading)
        baseline = signFill == nil ? ceil(ascent) + 1 : 10.5
        let attributes = string.length > 0 ? string.attributes(at: 0, effectiveRange: nil) : [:]
        if let detailLines {
            // Keep the complete string and its identifier on the one accessible row.
            for (index, text) in detailLines.enumerated() where !text.isEmpty {
                let part = NSAttributedString(string: text, attributes: attributes)
                lines.append((CTLineCreateWithAttributedString(part), CGFloat(index) * 18, text))
            }
        } else if badgeIndent > 0 && string.length > 0 {
            // Only the first line shares the column with the sign.
            let setter = CTTypesetterCreateWithAttributedString(string)
            firstIndent = badgeIndent
            var start = 0
            while start < string.length {
                let limit = lines.isEmpty ? width : width + badgeIndent
                let count = CTTypesetterSuggestLineBreak(setter, start, Double(limit))
                guard count > 0 else { break }
                let line = CTTypesetterCreateLine(setter, CFRangeMake(start, count))
                lines.append((line, CGFloat(lines.count) * 18, nil))
                start += count
            }
        } else if wraps && string.length > 0 {
            let setter = CTFramesetterCreateWithAttributedString(string)
            let size = CTFramesetterSuggestFrameSizeWithConstraints(setter, CFRangeMake(0, 0), nil,
                CGSize(width: width, height: .greatestFiniteMagnitude), nil)
            let path = CGPath(rect: CGRect(x: 0, y: 0, width: width, height: ceil(size.height) + 2), transform: nil)
            let frame = CTFramesetterCreateFrame(setter, CFRangeMake(0, 0), path, nil)
            let runs = CTFrameGetLines(frame) as! [CTLine]
            var origins = Array(repeating: CGPoint.zero, count: runs.count)
            CTFrameGetLineOrigins(frame, CFRangeMake(0, 0), &origins)
            // Core Text's origins are bottom-up. Anchor the first line to the card's
            // baseline and keep the distance to each subsequent line in flipped points.
            for (index, run) in runs.enumerated() {
                lines.append((run, origins[0].y - origins[index].y, nil))
            }
        } else if Self.advance(full) > width {
            let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
            if let clipped = CTLineCreateTruncatedLine(full, Double(width), .end, token) {
                lines.append((clipped, 0, nil))
            }
        } else {
            lines.append((full, 0, nil))
        }
        let measured = string.boundingRect(with: CGSize(width: wraps ? width + firstIndent : 10000, height: 10000),
                                           options: [.usesLineFragmentOrigin, .usesFontLeading])
        let height = max(ceil(measured.height) + 2, baseline + ceil(descent + leading) + 1)
        return max(height, baseline + lastLineOffset + ceil(descent + leading) + 1)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.saveGState()
        defer { context.restoreGState() }
        let width = bounds.width - 4
        if let signFill {
            context.setFillColor(signFill.cgColor)
            context.fill(CGRect(x: 2, y: 0, width: width, height: 12))
        }
        for (index, run) in lines.enumerated() {
            let line = run.line
            let spare = width - Self.advance(line)
            let x: CGFloat
            switch alignment {
            case .center: x = spare / 2
            case .right: x = spare
            default: x = 0
            }
            let indent = index == 0 ? firstIndent : 0
            context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            context.textPosition = CGPoint(x: 2 + x + indent, y: baseline + run.offset)
            CTLineDraw(line, context)
        }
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
    private let plate = TECompactPlate()
    public var isWaitingForTEPlate: Bool { plate.hasPendingPicture }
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
            layoutTECard(value, font: font, style: style, token: token)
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

    public func setTEDeckOverlap(_ overlaps: Bool) {
        // Only a glass content card over the Deck gets a one-point inner edge.
        guard style.teFont != nil, style.aluminiumDark == nil, overlaps != (style.seam != nil) else { return }
        style.seam = overlaps ? NSColor(srgbRed: 106/255, green: 106/255, blue: 102/255, alpha: 1) : nil
        needsDisplay = true
    }

    private func layoutTECard(_ value: DockCardContent, font: @MainActor (CGFloat, NSFont.Weight) -> NSFont,
                              style: DockCardStyle, token: UInt64) {
        clear()
        content = value
        let left: CGFloat = 14, right = style.width - left
        let headline = style.teHeadlineBaseline
        let header: CGFloat = headline == 41 ? 22.5 : headline == 55 ? 27.5 : 25
        let small = DockCardStyle.teRowFont(font(10, .medium))
        let bold = font(14, .bold)
        func field(_ id: String, _ text: String, x: CGFloat, baseline: CGFloat, width: CGFloat,
                   large: Bool = false, colour: NSColor, align: NSTextAlignment = .left,
                   wraps: Bool = false, sign: Bool = false, detailLines: [String]? = nil) -> TECardTextField {
            let view = TECardTextField(frame: .zero)
            view.isEditable = false
            view.isSelectable = false
            view.isBezeled = false
            view.isBordered = false
            view.drawsBackground = false
            let face = sign ? font(10, .bold) : large ? bold : small
            view.font = face
            view.textColor = colour
            view.alignment = align
            setWraps(view, wraps)
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = align
            paragraph.lineBreakMode = wraps ? .byWordWrapping : .byTruncatingTail
            let string = NSAttributedString(string: text, attributes: [
                .font: face, .foregroundColor: colour, .paragraphStyle: paragraph,
                // CTLineDraw reads its own colour key.
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): colour.cgColor,
                .kern: large ? -0.14 : 0
            ])
            view.attributedStringValue = string
            let indent = id == "te.conclusion" && wraps ? x - left : 0
            let height = view.prepare(width: width, wraps: wraps, detailLines: detailLines,
                                      signFill: sign ? style.ink : nil, badgeIndent: indent)
            view.frame = CGRect(x: x - 2 - view.firstIndent, y: baseline - view.firstBaselineOffsetFromTop,
                                width: width + 4 + view.firstIndent, height: height)
            view.setAccessibilityIdentifier("dock.card.text." + id)
            if id == "source" { view.setAccessibilityLabel(text) }
            addSubview(view)
            labels[id] = view
            return view
        }
        func solid(_ rect: CGRect, _ ink: NSColor, radius: CGFloat = 0) -> NSView {
            let rule = NSView(frame: rect)
            rule.wantsLayer = true
            rule.layer?.backgroundColor = ink.cgColor
            rule.layer?.cornerRadius = radius
            rule.setAccessibilityElement(false)
            addSubview(rule)
            return rule
        }
        func width(_ text: String, _ face: NSFont) -> CGFloat {
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: face]))
            return ceil(TECardTextField.advance(line))
        }
        // Keep each detail together where possible. Only the first line shares the
        // reserve's value column. A long individual detail may need a word break too.
        func reserveLines(_ text: String, firstWidth: CGFloat) -> [String] {
            guard !text.isEmpty else { return [] }
            var lines: [String] = []
            var current = ""
            for part in text.components(separatedBy: " · ") {
                let joined = current.isEmpty ? part : current + " · " + part
                if width(joined, small) <= (lines.isEmpty ? firstWidth : right - left) {
                    current = joined
                    continue
                }
                lines.append(current)
                current = part
                while width(current, small) > right - left {
                    let string = NSAttributedString(string: current, attributes: [.font: small])
                    let setter = CTTypesetterCreateWithAttributedString(string)
                    let count = CTTypesetterSuggestLineBreak(setter, 0, Double(right - left))
                    guard count > 0, count < string.length else { break }
                    let words = current as NSString
                    lines.append(words.substring(to: count).trimmingCharacters(in: .whitespaces))
                    current = words.substring(from: count).trimmingCharacters(in: .whitespaces)
                }
            }
            lines.append(current)
            return lines
        }
        let emptyReason = value.rows.first { $0.id == "empty-reason" }
        if emptyReason == nil {
            let nameWidth = min(120, width(value.name, bold))
            _ = field("name", value.name, x: left, baseline: header, width: nameWidth, large: true, colour: style.ink)
            let arrow = CGMutablePath()
            arrow.move(to: CGPoint(x: 0, y: 0))
            arrow.addLine(to: CGPoint(x: 3.5, y: 3.5))
            arrow.addLine(to: CGPoint(x: 0, y: 7))
            let chevron = CAShapeLayer()
            chevron.path = arrow
            chevron.strokeColor = style.ink.cgColor
            chevron.fillColor = nil
            chevron.lineWidth = 1.4
            let mark = NSView(frame: CGRect(x: left + nameWidth + 5, y: header - 8, width: 5, height: 8))
            mark.wantsLayer = true
            mark.layer?.addSublayer(chevron)
            mark.setAccessibilityElement(false)
            addSubview(mark)
            var planEnd = right
            if !value.stateLabel.isEmpty {
                let x = right - width(value.stateLabel, small)
                _ = solid(CGRect(x: x - 8, y: header - 6, width: 3, height: 3), style.ink, radius: 1.5)
                _ = field("running", value.stateLabel, x: x, baseline: header, width: right - x, colour: style.ink)
                planEnd = x - 14
            }
            if !value.plan.isEmpty {
                let x = left + nameWidth + 18
                _ = field("plan", value.plan, x: x, baseline: header, width: planEnd - x, colour: style.muted)
            }
        }
        var x = left
        var basisBaseline = headline + 18
        func fitReadingTime(_ text: String, face: NSFont, available: CGFloat) -> (String, String?) {
            guard let time = value.teLastOK, text.hasSuffix(" · " + time) else { return (text, nil) }
            let measured = NSAttributedString(string: text, attributes: [
                .font: face, .kern: face == bold ? -0.14 : 0
            ])
            let line = CTLineCreateWithAttributedString(measured)
            guard TECardTextField.advance(line) > available else { return (text, nil) }
            return (String(text.dropLast((" · " + time).count)), time)
        }
        func greyLine(_ id: String, _ text: String, wraps: Bool) {
            let line = field(id, text, x: left, baseline: basisBaseline, width: right - left,
                             colour: style.muted, wraps: wraps)
            basisBaseline += line.lastLineOffset + 18
        }
        if let emptyReason {
            let line = field(emptyReason.id, emptyReason.value, x: left, baseline: headline, width: right - left,
                             large: true, colour: style.ink, wraps: true)
            basisBaseline += line.lastLineOffset
            for hint in value.rows where hint.id == "empty-hint" || hint.id == "empty-step" {
                greyLine(hint.id, hint.value, wraps: true)
            }
        } else if let sentence = value.rows.first(where: { $0.id == "te.conclusion" })?.value {
            let badge = sentence.hasPrefix("! ") || sentence.hasPrefix("? ")
            if badge {
                _ = field("sign", String(sentence.prefix(1)), x: left, baseline: headline, width: 10,
                          colour: .black, align: .center, sign: true)
                x += 15
            }
            let title = badge ? String(sentence.dropFirst(2)) : sentence
            let (text, time) = fitReadingTime(title, face: bold, available: right - x)
            let line = field("te.conclusion", text, x: x, baseline: headline, width: right - x, large: true,
                             colour: value.teDimmedHeadline ? style.muted : style.ink,
                             wraps: value.teWrapBasis || time != nil)
            basisBaseline += line.lastLineOffset
            if let time { greyLine("lastOK", time, wraps: false) }
        }
        if let basis = value.rows.first(where: { $0.id == "te.basis" })?.value {
            let (text, time) = fitReadingTime(basis, face: small, available: right - left)
            greyLine("te.basis", text, wraps: value.teWrapBasis || time != nil)
            if let time { greyLine("lastOK", time, wraps: false) }
        } else if emptyReason == nil, !value.sourceAndAge.isEmpty, !value.rows.contains(where: { $0.id == "te.conclusion" }) {
            // A bare community card has no TE sentence. Its original account time belongs on the grey line.
            greyLine("source", value.sourceAndAge, wraps: false)
        }
        for id in ["te.step", "te.retryAnswer"] {
            if let text = value.rows.first(where: { $0.id == id })?.value, !text.isEmpty {
                greyLine(id, text, wraps: true)
            }
        }
        var y = basisBaseline - 18 + 12
        func drawBar(_ row: DockCardRow, main: Bool, baseline: CGFloat) {
            let rect = main ? CGRect(x: left, y: baseline, width: 212, height: 7)
                : CGRect(x: 82, y: baseline - 6, width: 62, height: 4)
            let bar = DockCardBar(row: row, on: main && !value.teDimmed ? style.ink : style.muted, track: style.track)
            bar.fraction = row.remainingFraction
            bar.segments = 12
            bar.gap = main ? 2 : 1
            bar.frame = rect
            bar.setAccessibilityValue(row.remainingFraction.map { NSNumber(value: $0 * 100) })
            addSubview(bar)
            if !main || value.teLegend?.time != nil, let time = row.timeLeftFraction {
                let position = CGFloat(time) * rect.width
                bar.timeMarker = position
                let thickness: CGFloat = main ? 2 : 1.5
                let extensionHeight: CGFloat = main ? 3 : 2
                let tick = solid(CGRect(x: rect.minX + position - thickness / 2, y: rect.minY - extensionHeight,
                                        width: thickness, height: rect.height + 2 * extensionHeight), style.ink)
                tick.setAccessibilityIdentifier("dock.card.reset." + row.id)
            }
        }
        if let legend = value.teLegend, let main = value.rows.first(where: { $0.id == value.teMainRowID }) {
            drawBar(main, main: true, baseline: y + 1)
            let ink = value.teDimmed ? style.muted : style.ink
            let baseline = y + 23
            _ = solid(CGRect(x: left, y: baseline - 7, width: 6, height: 6), ink)
            _ = field("legend.quota", legend.quota, x: 25, baseline: baseline, width: 96, colour: ink)
            if let time = legend.time {
                _ = solid(CGRect(x: 126, y: baseline - 9, width: 2, height: 11), style.ink)
                _ = field("legend.time", time, x: 134, baseline: baseline, width: 92, colour: style.ink)
            }
            y = baseline + 12
        }
        let otherRows = value.rows.filter { $0.id != value.teMainRowID &&
            ($0.kind == .quota || $0.kind == .extraQuota || $0.kind == .reserve || $0.kind == .notice) }
        if !otherRows.isEmpty {
            _ = solid(CGRect(x: left, y: y, width: 212, height: 1),
                      NSColor(srgbRed: 34/255, green: 34/255, blue: 33/255, alpha: 1))
        }
        for row in otherRows {
            y += 18
            let rowID = "row." + row.id
            if row.kind == .quota || row.kind == .extraQuota {
                _ = field(rowID + ".label", row.label, x: left, baseline: y, width: 34, colour: style.muted)
                let valueX = max(48, left + min(34, width(row.label, small)) + 4)
                _ = field(rowID + ".value", row.value, x: valueX, baseline: y, width: 82 - valueX, colour: style.muted)
                if row.remainingFraction != nil { drawBar(row, main: false, baseline: y) }
                _ = field(rowID + ".detail", row.detail, x: 148, baseline: y, width: 78, colour: style.muted, align: .right)
            } else if row.kind == .notice {
                if let notice = row.teNotice {
                    _ = field(rowID + ".value", notice, x: left, baseline: y, width: 212, colour: style.muted)
                    continue
                }
                if row.teResetArrived {
                    let statusWidth = width(row.pill, small)
                    _ = field(rowID + ".label", row.label, x: left, baseline: y,
                              width: right - left - statusWidth - 6, large: true, colour: style.ink)
                    _ = field(rowID + ".pill", row.pill, x: right - statusWidth, baseline: y,
                              width: statusWidth, colour: style.muted, align: .right)
                    for (id, text) in [("value", row.value), ("detail", row.detail)] where !text.isEmpty {
                        y += 18
                        let line = field(rowID + "." + id, text, x: left, baseline: y,
                                         width: right - left, colour: style.muted, wraps: true)
                        y += line.lastLineOffset
                    }
                    continue
                }
                let parts = [("label", row.label), ("value", row.value), ("detail", row.detail), ("pill", row.pill)]
                let present = parts.filter { !$0.1.isEmpty }
                for (index, part) in present.enumerated() {
                    if index > 0 { y += 18 }
                    _ = field(rowID + "." + part.0, part.1, x: left, baseline: y, width: 212, colour: style.muted)
                }
            } else {
                let group = DockCardRowView(frame: CGRect(x: left, y: y - 13, width: 212, height: 18))
                rowViews[rowID] = group
                addSubview(group)
                group.setAccessibilityElement(true)
                group.setAccessibilityRole(.group)
                group.setAccessibilityLabel([row.label, row.value, row.detail].filter { !$0.isEmpty }.joined(separator: " · "))
                let valueID = rowID + ".value"
                if let read = row.teReadTime {
                    // #4697: neither the amount nor its read time is ever cut: when both do not fit on one line, the
                    // time takes the next.
                    var lines = [row.value]
                    if width(row.value, small) > right - left, row.value.hasSuffix(read) {
                        let amount = String(row.value.dropLast(read.count)).trimmingCharacters(in: .whitespaces)
                        lines = (reserveLines(amount, firstWidth: right - left) + [read]).filter { !$0.isEmpty }
                    }
                    _ = field(valueID, row.value, x: left, baseline: y, width: right - left,
                              colour: style.muted, align: .right, detailLines: lines)
                    let extra = CGFloat(lines.count - 1) * 18
                    group.frame.size.height += extra
                    y += extra
                } else {
                    let titleWidth = min(56, width(row.label, small))
                    _ = field(rowID + ".label", row.label, x: left, baseline: y, width: titleWidth, colour: style.muted)
                    let start = left + titleWidth + 4
                    let firstWidth = min(116, right - start - width(row.value, small) - 12)
                    let details = reserveLines(row.detail, firstWidth: firstWidth)
                    let firstDetail = details.first ?? ""
                    let valueEnd = firstDetail.isEmpty ? right : right - width(firstDetail, small) - 12
                    _ = field(valueID, row.value, x: start, baseline: y, width: valueEnd - start,
                              colour: style.muted, align: .right)
                    if !firstDetail.isEmpty {
                        _ = field(rowID + ".separator", "·", x: valueEnd, baseline: y, width: 12, colour: style.muted, align: .center)
                    }
                    if !details.isEmpty {
                        let detailWidth = details.map { width($0, small) }.max() ?? 0
                        _ = field(rowID + ".detail", row.detail, x: right - detailWidth, baseline: y,
                                  width: detailWidth, colour: style.muted, align: .right, detailLines: details)
                        let extra = CGFloat(details.count - 1) * 18
                        group.frame.size.height += extra
                        y += extra
                    }
                }
                for (key, label) in labels where key.hasPrefix(rowID + ".") {
                    label.frame = group.convert(label.frame, from: self)
                    label.removeFromSuperview()
                    group.addSubview(label)
                    label.setAccessibilityElement(false)
                }
            }
        }
        if !otherRows.isEmpty { y += 11 }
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
        frame.size = CGSize(width: style.width, height: y)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel(value.name)
        needsDisplay = true
    }
    @_spi(DockResourceChecks) public func teLinesForChecks(_ id: String) -> [(text: String, width: CGFloat)] {
        (labels[id] as? TECardTextField)?.drawnLines ?? []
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
    @_spi(DockResourceChecks) public var cardCornersForChecks: (outer: CGFloat, inner: CGFloat)? {
        guard style.aluminiumDark != nil else { return nil }
        return (style.plateRadius, style.windowRadius)
    }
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
        NSColor.clear.setFill();bounds.fill(using:.copy)
        if let dark = style.aluminiumDark,
           let image = plate.image(.card, size: bounds.size, radius: style.plateRadius, dark: dark,
                                   scale: window?.backingScaleFactor ?? NSGraphicsContext.current?.cgContext.ctm.a ?? 1, keys: [], redraw: self) {
            image.draw(in: bounds, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        } else {
            style.background.setFill()
            NSBezierPath(roundedRect: bounds, xRadius: style.plateRadius, yRadius: style.plateRadius).fill()
            if let seam = style.seam {
                seam.setStroke()
                let radius = max(0, style.plateRadius - 0.5)
                let edge = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
                edge.lineWidth = 1
                edge.stroke()
            }
        }
        // #3048: the TE card's glass is a full-bleed gasket, so it follows the plate while the card's height moves.
        let glass = style.aluminiumDark == nil ? windowRect : bounds.insetBy(dx: 1.5, dy: 1.5)
        for rect in [glass,noticeRect].compactMap({$0}){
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
