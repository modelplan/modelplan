// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics
import CoreText

/// Generic drawing schema. Official silhouettes, placements, radii, pixels and palette are external data.
public struct DockInk: Codable, Sendable {
    public var r:Double,g:Double,b:Double,a:Double
    public init(_ r:Double,_ g:Double,_ b:Double,_ a:Double=1){self.r=r;self.g=g;self.b=b;self.a=a}
    var valid:Bool{[r,g,b,a].allSatisfy{$0.isFinite && (0...1).contains($0)}}
    var cg:CGColor{CGColor(colorSpace:CGColorSpace(name:CGColorSpace.sRGB)!,components:[r,g,b,a])!}
}
public struct DockBitmapLayer: Codable, Sendable {public var resource:String;public var rect:CGRect;public var opacity:Double?}
public struct DockRingRecipe: Codable, Sendable {public var radius:CGFloat,width:CGFloat,minimumVisibleFraction:Double,opacity:Double;public var trackOpacity:Double?,unknownDash:[CGFloat]?}
/// `pixelSnap` (optional, D167 / DOCK-3.8-22): on a 1x raster each time dot is centred on a device pixel and covers
/// at least that whole pixel, so it is not smeared across four half-lit pixels. 2x and 3x keep the recipe's size.
public struct DockClockRecipe: Codable, Sendable {public var radius:CGFloat,dotRadius:CGFloat,backWidth:CGFloat;public var positions:Int;public var pixelSnap:Bool?}
/// D167: where a time dot lands on the raster. At scale 1 with snapping, the centre moves to the nearest device-pixel
/// centre (in the context's current transform, so poses and viewports are respected) and the radius grows to at least
/// √½ device px, the smallest circle that contains the whole centre pixel.
public enum DockClockDotPlacement {
    public static func dot(centre p:CGPoint,radius:CGFloat,snap:Bool,scale:Int,toDevice:CGAffineTransform) -> (centre:CGPoint,radius:CGFloat) {
        guard snap, scale == 1 else { return (p, radius) }
        let device = p.applying(toDevice), back = toDevice.inverted()
        let snapped = CGPoint(x: device.x.rounded(.down) + 0.5, y: device.y.rounded(.down) + 0.5).applying(back)
        let unit = hypot(back.a, back.b)
        return (snapped, max(radius, unit * CGFloat(0.5).squareRoot()))
    }
}
/// D535: the time ring keeps lit = remaining; its boundary dot (the last lit one, the current position) is slightly
/// larger and, drawn twice over the same ink, brighter, like the cockpit bar's current-position dot.
public enum DockClockBoundaryDot {
    public static let radiusScale: CGFloat = 1.2
    public static func isBoundary(index: Int, litCount: Int) -> Bool { litCount > 0 && index == litCount - 1 }
    public static func radius(_ base: CGFloat, index: Int, litCount: Int) -> CGFloat { isBoundary(index: index, litCount: litCount) ? base * radiusScale : base }
    /// How many times a dot is painted: the boundary dot twice (80 % white over itself reads about 96 %).
    public static func passes(index: Int, litCount: Int) -> Int { isBoundary(index: index, litCount: litCount) ? 2 : 1 }
}
/// Optional native equivalent of a supplied CSS radial alpha overlay.
public struct DockRadialOverlayRecipe: Codable, Sendable {public var radius: CGFloat; public var alphas: [CGFloat]}
public struct DockTextRecipe: Codable, Sendable {public var fontResource:String?;public var systemFontName:String?;public var useSystemUIFont:Bool?;public var language:String?;public var size:CGFloat,weight:Double}
/// Optional data-only style for a registered empty station.
public struct DockPlaceholderStyle: Codable, Sendable {
    public var fillKey: String, strokeKey: String, textKey: String
    public var strokeWidth: CGFloat, dash: [CGFloat]
}
public struct DockStationRecipe: Codable, Sendable {
    public var subscriptionID:String?
    public var logicalPoints:Int?
    public var centre:CGPoint,diameter:CGFloat,readout:CGRect,aliasRect:CGRect?,eventRect:CGRect
    public var layers:[String],glyphs:[String:String]
    public var glyphRect:CGRect
    public var outer:DockRingRecipe,inner:DockRingRecipe
    public var clock:DockClockRecipe
    public var notchWidth:CGFloat,caseInnerRadius:CGFloat
    /// Optional backing radius when the longer quota window is absent.
    public var singleWindowCaseInnerRadius:CGFloat?
    public var overflowCount:Int?
    public var overflowNoticeKey:String?
    public var eventSolidDiameter:CGFloat?,eventHollowDiameter:CGFloat?,eventStrokeWidth:CGFloat?
    public var glyphOpacity:Double?
    public var replacementResource:String?,readoutOpacity:Double?
    public var eventBackdropKey:String?,eventOutlineKey:String?,eventSolidOutlineWidth:CGFloat?
    public var radialOverlay: DockRadialOverlayRecipe?
    public var showsReadout:Bool?,placeholderLabel:String?,placeholderText:DockTextRecipe?
    public var placeholderStyle: DockPlaceholderStyle?
    public var fallbackVendorName:Bool?
    /// G3-136 (owner 11-18, WP-15): the station shown when there is nothing to read yet is an empty quota ring on the
    /// regular nozzle backdrop, with the menu-bar rocket mark (`DockInstrumentRenderer.emptyMark`) in its centre: no "?",
    /// no number. Its placeholder label stays empty; its placeholder style only marks it as the empty station.
    public var emptyRing:Bool?
}
public struct DockInstrumentSkin: Codable, Sendable {
    public var schemaVersion:Int
    public var bounds:CGRect,bodyPolygon:[CGPoint],fixedLayers:[DockBitmapLayer],stations:[DockStationRecipe]
    public var palette:[String:DockInk]
    public var text:DockTextRecipe,aliasText:DockTextRecipe
    public var readoutPalette:[String:String]?
    public init(schemaVersion:Int,bounds:CGRect,bodyPolygon:[CGPoint],fixedLayers:[DockBitmapLayer],stations:[DockStationRecipe],palette:[String:DockInk],text:DockTextRecipe,aliasText:DockTextRecipe) {
        self.schemaVersion=schemaVersion;self.bounds=bounds;self.bodyPolygon=bodyPolygon;self.fixedLayers=fixedLayers
        self.stations=stations;self.palette=palette;self.text=text;self.aliasText=aliasText
    }
}
/// G3-32: a vendor without a checked mark shows the first two letters of its display name, so
/// vendors sharing an initial stay apart (Ge, Gr, GL), sized to the ring face.
public enum DockVendorFallback {
    public static func mark(_ name: String) -> String {
        // A duplicate-account tag (" · 2") is an account detail, not the vendor's identity.
        let base = name.components(separatedBy: " · ").first ?? name
        let letters = base.filter { $0.isLetter || $0.isNumber }.prefix(2)
        return letters.isEmpty ? "?" : letters.prefix(1).uppercased() + letters.dropFirst()
    }
}
public struct DockGlyphMetric: Sendable {public let text:String,font:String;public let advance:Double,ascent:CGFloat,descent:CGFloat;public let runFonts:[String]}
public struct DockRenderResult {public let image:CGImage;public let backgroundImage:CGImage;public let metrics:[DockGlyphMetric];public let scale:Int;public let effectsRendered:Bool}

/// A visual-only pose relative to the nozzle's registered centre. Text and hit regions are separate.
public struct DockNozzlePose: Equatable, Sendable {
    public let scale: CGFloat
    public let offset: CGPoint
    public init(scale: CGFloat, offset: CGPoint) { self.scale = scale; self.offset = offset }
}

@MainActor public final class DockInstrumentRenderer {
    /// Static material only. Reading text, quotas and vendor identity remain in
    /// the instrument pass so a clear can retire them independently.
    public typealias Material = @MainActor (DockInstrumentSkin, Int) throws -> CGImage
    private let resources:DockArtworkStore
    private let supplementalResources:DockArtworkStore?
    private let material:Material?
    /// G3-136: the status item's rocket template image, drawn in the `emptyText` ink at the centre of an empty ring.
    /// The same image as the menu bar, never a second variant; nil draws the empty ring without a mark.
    public var emptyMark:CGImage?
    public init(resources:DockArtworkStore, supplementalResources:DockArtworkStore? = nil, material:Material? = nil){self.resources=resources;self.supplementalResources=supplementalResources;self.material=material}
    public func render(skin:DockInstrumentSkin,readings:[String:DockInstrumentReading],notices:[String:DockNotice]=[:],scale:Int, poses: [String: DockNozzlePose] = [:], cachedBackground: CGImage? = nil, viewport: CGRect? = nil) throws -> DockRenderResult {
        func finite(_ p:CGPoint)->Bool{p.x.isFinite && p.y.isFinite && abs(p.x)<=1_000_000 && abs(p.y)<=1_000_000}
        func finiteRect(_ r:CGRect)->Bool{finite(r.origin) && r.width.isFinite && r.height.isFinite && r.width>0 && r.height>0 && r.width<=4096 && r.height<=4096}
        let ids=skin.stations.compactMap(\.subscriptionID)
        guard Set(ids).count==ids.count,finiteRect(skin.bounds),skin.bodyPolygon.allSatisfy(finite),
            skin.fixedLayers.allSatisfy({finiteRect($0.rect)}),skin.stations.allSatisfy({finite($0.centre) && finiteRect($0.readout) && finiteRect($0.eventRect) && finiteRect($0.glyphRect) && ($0.aliasRect.map(finiteRect) ?? true)}),
            skin.schemaVersion==1,(1...3).contains(scale),!skin.bounds.isNull,!skin.bounds.isEmpty,
            skin.bounds.width<=4096,skin.bounds.height<=4096,skin.bodyPolygon.count<=4096,skin.stations.count<=64,
            skin.fixedLayers.count<=1024,skin.palette.values.allSatisfy(\.valid) else{throw DockArtworkError.invalidManifest}
        // Static offscreen reference sampling may use 3x; the window host only admits native 1x/2x.
        // Animated official jets are supplied by the shared pooled-frame layer, not baked into static captures.
        // A static renderer must never silently replace them with the calibration triangle or an uncounted cache.
        let canvas = viewport ?? skin.bounds
        guard finiteRect(canvas), canvas.contains(skin.bounds) else { throw DockArtworkError.invalidManifest }
        let skinWidth = Int(ceil(skin.bounds.width * CGFloat(scale)))
        let skinHeight = Int(ceil(skin.bounds.height * CGFloat(scale)))
        let width = Int(ceil(canvas.width * CGFloat(scale))), height = Int(ceil(canvas.height * CGFloat(scale)))
        guard width>0,height>0,width<=8192,height<=8192,width*height<=16_777_216,
              let c=CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:0,
                space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue) else{throw DockArtworkError.invalidManifest}
        c.translateBy(x:0,y:CGFloat(height));c.scaleBy(x:CGFloat(scale),y:-CGFloat(scale))
        c.translateBy(x: -canvas.minX, y: -canvas.minY)
        c.setAllowsAntialiasing(true);c.setShouldAntialias(true);c.interpolationQuality = .high
        func ink(_ name:String) throws -> CGColor {guard let v=skin.palette[name],v.valid else{throw DockArtworkError.invalidManifest};return v.cg}
        func image(_ resource:String,_ rect:CGRect,preserveSourcePixels:Bool = false,fitVisibleGlyph:Bool = false) throws {
            guard rect.minX.isFinite,rect.minY.isFinite,rect.width>0,rect.height>0,rect.width<=4096,rect.height<=4096 else{throw DockArtworkError.invalidManifest}
            let size=Int(ceil(max(rect.width,rect.height)*CGFloat(scale)))
            var image: CGImage
            do { image = try fitVisibleGlyph ? resources.fittedGlyph(resource,targetPixelSize:max(1,size)) : resources.image(resource,maximumPixelSize:max(1,size),preserveSourcePixels:preserveSourcePixels) }
            catch DockArtworkError.missingResource {
                guard let supplementalResources else { throw DockArtworkError.missingResource(resource) }
                image = try fitVisibleGlyph ? supplementalResources.fittedGlyph(resource,targetPixelSize:max(1,size)) : supplementalResources.image(resource,maximumPixelSize:max(1,size),preserveSourcePixels:preserveSourcePixels)
            }
            // Static SVG marks retain their intrinsic aspect ratio in the square
            // placement box, matching SVG's default xMidYMid meet behavior.
            let isVector = resources.isVectorResource(resource) ?? supplementalResources?.isVectorResource(resource) ?? false
            let drawSize: CGSize
            if isVector || fitVisibleGlyph {
                guard fitVisibleGlyph || max(image.width,image.height) >= size else { throw DockArtworkError.corruptResource(resource) }
                let fit = min(rect.width / CGFloat(image.width), rect.height / CGFloat(image.height))
                drawSize = CGSize(width:CGFloat(image.width)*fit,height:CGFloat(image.height)*fit)
            } else {
                guard image.width>=Int(ceil(rect.width*CGFloat(scale))),image.height>=Int(ceil(rect.height*CGFloat(scale))) else{throw DockArtworkError.corruptResource(resource)}
                drawSize = rect.size
            }
            let target = CGRect(x:rect.midX-drawSize.width/2,y:rect.midY-drawSize.height/2,width:drawSize.width,height:drawSize.height)
            c.saveGState();c.clip(to:rect)
            // SVG marks are already rasterized at the requested backing scale;
            // do not blur them a second time when placing the checked pixels.
            if isVector || fitVisibleGlyph { c.interpolationQuality = .none }
            c.translateBy(x:target.minX,y:target.maxY);c.scaleBy(x:1,y:-1)
            c.draw(image,in:CGRect(origin:.zero,size:target.size));c.restoreGState()
        }
        if let cachedBackground {
            guard cachedBackground.width == skinWidth, cachedBackground.height == skinHeight else { throw DockArtworkError.invalidManifest }
            c.saveGState(); c.translateBy(x: skin.bounds.minX, y: skin.bounds.maxY); c.scaleBy(x: 1, y: -1)
            c.draw(cachedBackground, in: CGRect(origin: .zero, size: skin.bounds.size)); c.restoreGState()
        } else {
            if let material {
                let backing = try material(skin, scale)
                guard backing.width == skinWidth, backing.height == skinHeight else { throw DockArtworkError.invalidManifest }
                c.saveGState();c.translateBy(x:skin.bounds.minX,y:skin.bounds.maxY);c.scaleBy(x:1,y:-1)
                c.draw(backing,in:CGRect(origin:.zero,size:skin.bounds.size));c.restoreGState()
            } else if !skin.bodyPolygon.isEmpty {
                c.addLines(between:skin.bodyPolygon);c.closePath();c.setFillColor(try ink("body"));c.fillPath()
            }
            for fixed in skin.fixedLayers {
                let opacity = fixed.opacity ?? 1
                guard opacity.isFinite, (0...1).contains(opacity) else { throw DockArtworkError.invalidManifest }
                c.saveGState(); c.setAlpha(opacity)
                do { try image(fixed.resource,fixed.rect,preserveSourcePixels:true); c.restoreGState() }
                catch { c.restoreGState(); throw error }
            }
        }
        guard let backgroundImage = cachedBackground ?? c.makeImage() else { throw DockArtworkError.invalidManifest }
        var metrics=[DockGlyphMetric]()
        func text(_ value:String,_ rect:CGRect,_ recipe:DockTextRecipe,_ color:CGColor,fit:Bool = false,numberColor:CGColor? = nil) throws {
            var recipe = recipe
            if fit, !value.isEmpty, recipe.size.isFinite, (1...128).contains(recipe.size), rect.width > 0, rect.height > 0 {
                // G3-32: a fallback mark is shrunk to sit inside its box, never clipped by it.
                let probe = CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateUIFontForLanguage(.system, recipe.size, nil)!]))
                var a: CGFloat = 0, d: CGFloat = 0, l: CGFloat = 0
                let w = CGFloat(CTLineGetTypographicBounds(probe, &a, &d, &l))
                if w > 0, a + d > 0 { recipe.size = max(1, (recipe.size * min(1, rect.width * 0.92 / w, rect.height / (a + d)) * 100).rounded(.down) / 100) }
            }
            guard recipe.language.map({!$0.isEmpty && $0.utf8.count<=64}) ?? true, value.utf8.count<=1024,recipe.size.isFinite,(1...128).contains(recipe.size),rect.width>0,rect.height>0 else{throw DockArtworkError.invalidManifest}
            let font:CTFont
            if let id=recipe.fontResource {
                do { font = try resources.font(id,size:recipe.size,weight:recipe.weight) }
                catch DockArtworkError.missingResource {
                    guard let supplementalResources else { throw DockArtworkError.missingResource(id) }
                    font = try supplementalResources.font(id,size:recipe.size,weight:recipe.weight)
                }
            }
            else if recipe.useSystemUIFont == true {font=CTFontCreateUIFontForLanguage(.system,recipe.size,recipe.language.map{$0 as CFString})!}
            else if let name=recipe.systemFontName {
                guard !name.isEmpty,name.utf8.count<=128 else{throw DockArtworkError.invalidManifest}
                font=CTFontCreateWithName(name as CFString,recipe.size,nil)
            } else {font=CTFontCreateUIFontForLanguage(.userFixedPitch,recipe.size,nil)!}
            var attributes:[NSAttributedString.Key:Any]=[
                NSAttributedString.Key(kCTFontAttributeName as String):font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String):color]
            if let language=recipe.language {
                guard !language.isEmpty,language.utf8.count<=64 else{throw DockArtworkError.invalidManifest}
                attributes[NSAttributedString.Key(kCTLanguageAttributeName as String)]=language
            }
            let styled=NSMutableAttributedString(string:value,attributes:attributes)
            if let numberColor {
                // macrevb-1096-5 (D236, D327): a plugin readout keeps its label in the readout ink; only the number is toned.
                let label=DockPluginRing.readoutParts(value).label
                styled.addAttribute(NSAttributedString.Key(kCTForegroundColorAttributeName as String),value:numberColor,
                                    range:NSRange(location:(label as NSString).length,length:(value as NSString).length-(label as NSString).length))
            }
            let line=CTLineCreateWithAttributedString(styled)
            let runFonts=(CTLineGetGlyphRuns(line) as NSArray).compactMap{item -> String? in
                let run=item as! CTRun,attributes=CTRunGetAttributes(run) as NSDictionary
                guard let actual=attributes[kCTFontAttributeName] else{return nil}
                return CTFontCopyPostScriptName(actual as! CTFont) as String
            }
            var ascent:CGFloat=0,descent:CGFloat=0,leading:CGFloat=0
            let advance=CTLineGetTypographicBounds(line,&ascent,&descent,&leading)
            metrics.append(DockGlyphMetric(text:value,font:CTFontCopyPostScriptName(font) as String,advance:advance,ascent:ascent,descent:descent,runFonts:Array(Set(runFonts)).sorted()))
            c.saveGState();c.clip(to:rect)
            let baseline=rect.midY+(ascent-descent)/2
            c.translateBy(x:rect.midX-CGFloat(advance)/2,y:baseline);c.scaleBy(x:1,y:-1);c.textMatrix = .identity
            c.textPosition = .zero;CTLineDraw(line,c);c.restoreGState()
        }
        func usedUp(_ arc:DockQuotaArc?) -> Bool { arc?.remainingFraction == 0 }
        func ring(_ recipe:DockRingRecipe,_ arc:DockQuotaArc?,_ centre:CGPoint,plugin:DockPluginRing?=nil,faint:Double=0,isInner:Bool=false) throws {
            guard recipe.radius>0,recipe.width>0,recipe.radius.isFinite,recipe.width.isFinite,
                recipe.opacity.isFinite,(0...1).contains(recipe.opacity),(0...1).contains(recipe.minimumVisibleFraction) else{throw DockArtworkError.invalidManifest}
            c.saveGState();c.setAlpha(recipe.opacity);c.setLineWidth(recipe.width);c.setLineCap(.butt)
            let rect=CGRect(x:centre.x-recipe.radius,y:centre.y-recipe.radius,width:2*recipe.radius,height:2*recipe.radius)
            let trackOpacity=recipe.trackOpacity ?? recipe.opacity
            guard trackOpacity.isFinite,(0...1).contains(trackOpacity) else{throw DockArtworkError.invalidManifest}
            c.setAlpha(trackOpacity)
            if arc?.fraction == nil,let dash=recipe.unknownDash {
                guard dash.count<=16,dash.allSatisfy({$0.isFinite && $0>0 && $0<=256}) else{throw DockArtworkError.invalidManifest}
                c.setLineDash(phase:0,lengths:dash)
            }
            // D65, re-graded by D667: a used-up window (0 % remaining) draws its whole track in the skin's used-up ink, now a dim
            // neutral (no red).
            if usedUp(arc), let red = skin.palette["usedUpTrack"], red.valid {
                c.setAlpha(1);c.setStrokeColor(red.cg)
            } else { c.setStrokeColor(try ink("track")) }
            c.strokeEllipse(in:rect)
            c.setLineDash(phase:0,lengths:[]);c.setAlpha(recipe.opacity)
            // D371 B4c: a plugin ring arc takes the skin's status ink for its own tone (normal / warning / critical, as a
            // quota ring); the faint segment (memory cached) follows the solid one.
            let pluginInk:CGColor?=try plugin.map{_ in try ink((arc?.status ?? .normal).rawValue)}
            if let pluginInk,faint.isFinite,faint>0 {
                let start=CGFloat(max(0,min(1,arc?.fraction ?? 0))),end=CGFloat(min(1,Double(start)+faint))
                if end>start {
                    c.saveGState();c.setAlpha(recipe.opacity*0.35);c.setStrokeColor(pluginInk);c.setLineCap(.butt)
                    c.addArc(center:centre,radius:recipe.radius,startAngle:-.pi/2+start*2 * .pi,endAngle:-.pi/2+end*2 * .pi,clockwise:false)
                    c.strokePath();c.restoreGState()
                }
            }
            // D667: a used-up window draws no status arc (in "used" mode that would be a full red ring); the dimmed track says it.
            if let arc,plugin != nil || !usedUp(arc),let fraction=arc.fraction,fraction.isFinite,(0...1).contains(fraction),fraction>0 {
                // D399: an urgent inner (5 h) ring is drawn brighter, in its status colour.
                if plugin == nil {c.setAlpha(DockRingBrightness.arcOpacity(base:recipe.opacity,status:arc.status,isInner:isInner))}
                c.setStrokeColor(try pluginInk ?? ink(arc.status.rawValue))
                let visibleFraction = CGFloat(max(recipe.minimumVisibleFraction, fraction))
                if visibleFraction >= 1 {
                    // A full turn through addArc is an open path with coincident endpoints; butt caps leave the
                    // one-pixel seam reported in G3-125. Stroke the ellipse as a closed path instead.
                    c.strokeEllipse(in: rect)
                } else {
                    // Pulse UsageRingView (fd98328) trims a Circle and strokes with round caps (owner 12-03: round
                    // caps are fine). The rounded ends overlap when the remaining arc is shorter than the stroke.
                    c.setLineCap(.round)
                    c.addArc(center:centre,radius:recipe.radius,startAngle:-.pi/2,
                        endAngle:-.pi/2+visibleFraction*2 * .pi,clockwise:false)
                    c.strokePath()
                }
            }
            c.restoreGState()
        }
        /// D327, D371: a plugin ring's centre is the plugin's white line icon (the resource plugin's heartbeat line without
        /// a frame, desktop/cockpit/src/resource-plugin.ts `icon`), drawn from its 16-unit outline at the vendor mark's
        /// size and stroke weight.
        func pluginIcon(_ rect: CGRect) throws {
            let paths = DockPluginIcon.paths(in: rect)
            guard !paths.isEmpty else { throw DockArtworkError.invalidManifest }
            c.saveGState(); defer { c.restoreGState() }
            c.setStrokeColor(try ink("text")); c.setLineWidth(DockPluginIcon.lineWidth(in: rect)); c.setLineJoin(.round); c.setLineCap(.round)
            for path in paths { c.addPath(path); c.strokePath() }
        }
        func drawNotice(_ notice: DockNotice, _ station: DockStationRecipe) throws {
                // D166: a confirmed reset is green; a skin without its own notice green uses its normal green.
                let palette=notice.tone == .amber ? "noticeAmber":notice.tone == .blue ? "noticeBlue":notice.tone == .green ? (skin.palette["noticeGreen"] != nil ? "noticeGreen":"normal"):"noticeWhite"
                let diameter=(notice.shape == .solid ? station.eventSolidDiameter:station.eventHollowDiameter) ?? station.eventRect.width/2
                let stroke=station.eventStrokeWidth ?? 1.2
                guard diameter.isFinite,diameter>0,diameter<=station.eventRect.width,stroke.isFinite,stroke>0,stroke<=diameter else{throw DockArtworkError.invalidManifest}
                let r=CGRect(x:station.eventRect.midX-diameter/2,y:station.eventRect.midY-diameter/2,width:diameter,height:diameter)
                if notice.shape == .solid {
                    if let key=station.eventOutlineKey {
                        let width=station.eventSolidOutlineWidth ?? 0
                        guard width.isFinite,width>=0,width<=12 else{throw DockArtworkError.invalidManifest}
                        c.setFillColor(try ink(key));c.fillEllipse(in:r.insetBy(dx:-width,dy:-width))
                    }
                    c.setFillColor(try ink(palette));c.fillEllipse(in:r)
                } else {
                    if let key=station.eventBackdropKey {c.setFillColor(try ink(key));c.fillEllipse(in:r)}
                    c.setStrokeColor(try ink(palette));c.setLineWidth(stroke);c.strokeEllipse(in:r.insetBy(dx:stroke/2,dy:stroke/2))
                }
        }
        func overlay(_ station: DockStationRecipe, _ frame: CGRect) throws {
            guard let overlay = station.radialOverlay else { return }
            guard overlay.radius.isFinite, overlay.radius > 0, overlay.radius <= station.diameter,
                  overlay.alphas.count >= 2, overlay.alphas.count <= 128,
                  overlay.alphas.allSatisfy({ $0.isFinite && (0...1).contains($0) }) else { throw DockArtworkError.invalidManifest }
            let space = CGColorSpace(name: CGColorSpace.sRGB)!
            let colors = overlay.alphas.map { CGColor(colorSpace: space, components: [0,0,0,$0])! }
            let locations = overlay.alphas.indices.map { CGFloat($0) / CGFloat(overlay.alphas.count - 1) }
            guard let gradient = CGGradient(colorsSpace: space, colors: colors as CFArray, locations: locations) else { throw DockArtworkError.invalidManifest }
            c.saveGState(); c.clip(to: frame)
            c.drawRadialGradient(gradient, startCenter: station.centre, startRadius: 0,
                                 endCenter: station.centre, endRadius: overlay.radius,
                                 options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
            c.restoreGState()
        }
        /// A template image keeps only its shape: it is filled with one ink, upright, aspect-fitted in `rect`.
        func tinted(_ mark: CGImage, _ rect: CGRect, _ color: CGColor) {
            guard mark.width > 0, mark.height > 0 else { return }
            let fit = min(rect.width / CGFloat(mark.width), rect.height / CGFloat(mark.height))
            let size = CGSize(width: CGFloat(mark.width) * fit, height: CGFloat(mark.height) * fit)
            let target = CGRect(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2, width: size.width, height: size.height)
            c.saveGState(); c.beginTransparencyLayer(in: target, auxiliaryInfo: nil)
            c.saveGState(); c.translateBy(x: target.minX, y: target.maxY); c.scaleBy(x: 1, y: -1)
            c.draw(mark, in: CGRect(origin: .zero, size: target.size)); c.restoreGState()
            c.setBlendMode(.sourceIn); c.setFillColor(color); c.fill(target)
            c.endTransparencyLayer(); c.restoreGState()
        }
        let stations = skin.stations.enumerated().sorted { left, right in
            let lhs = left.element.subscriptionID.flatMap { poses[$0]?.scale } ?? 1
            let rhs = right.element.subscriptionID.flatMap { poses[$0]?.scale } ?? 1
            return lhs == rhs ? left.offset < right.offset : lhs < rhs
        }.map(\.element)
        for station in stations {
            guard station.diameter.isFinite,(8...256).contains(station.diameter),station.clock.positions>0,station.clock.positions<=128 else{throw DockArtworkError.invalidManifest}
            let frame=CGRect(x:station.centre.x-station.diameter/2,y:station.centre.y-station.diameter/2,width:station.diameter,height:station.diameter)
            if station.emptyRing == true, station.subscriptionID == nil, station.overflowCount == nil {
                // G3-136: the same nozzle backdrop and case as a ring, an empty grey track, the rocket in the middle.
                for layer in station.layers { try image(layer,frame) }
                try overlay(station, frame)
                let radius = station.singleWindowCaseInnerRadius ?? station.caseInnerRadius
                guard radius.isFinite,radius>=0,radius<station.diameter/2 else{throw DockArtworkError.invalidManifest}
                c.setLineWidth(station.diameter/2-radius);c.setStrokeColor(try ink("case"))
                let rr=(radius+station.diameter/2)/2
                c.strokeEllipse(in:CGRect(x:station.centre.x-rr,y:station.centre.y-rr,width:2*rr,height:2*rr))
                try ring(station.outer,nil,station.centre)
                if let emptyMark { tinted(emptyMark, station.glyphRect, try ink(skin.palette["emptyText"] != nil ? "emptyText" : "unknown")) }
                continue
            }
            if let label = station.placeholderLabel, let style = station.placeholderStyle {
                guard style.strokeWidth.isFinite, style.strokeWidth > 0, style.strokeWidth <= station.diameter,
                      !style.dash.isEmpty, style.dash.count <= 16,
                      style.dash.allSatisfy({ $0.isFinite && $0 > 0 && $0 <= station.diameter }) else { throw DockArtworkError.invalidManifest }
                c.saveGState(); c.setFillColor(try ink(style.fillKey)); c.fillEllipse(in: frame)
                c.setStrokeColor(try ink(style.strokeKey)); c.setLineWidth(style.strokeWidth); c.setLineDash(phase: 0, lengths: style.dash)
                c.strokeEllipse(in: frame.insetBy(dx: style.strokeWidth / 2, dy: style.strokeWidth / 2)); c.restoreGState()
                try text(label, frame, station.placeholderText ?? skin.text, try ink(style.textKey))
                continue
            }
            do {
                c.saveGState(); defer { c.restoreGState() }
                if let id = station.subscriptionID, let pose = poses[id] {
                    guard pose.scale.isFinite, (1...1.5).contains(pose.scale), finite(pose.offset) else { throw DockArtworkError.invalidManifest }
                    c.translateBy(x: station.centre.x + pose.offset.x, y: station.centre.y + pose.offset.y)
                    c.scaleBy(x: pose.scale, y: pose.scale)
                    c.translateBy(x: -station.centre.x, y: -station.centre.y)
                }
                if station.replacementResource == nil {
                    for layer in station.layers { try image(layer,frame) }
                    if let overlay = station.radialOverlay {
                        guard overlay.radius.isFinite, overlay.radius > 0, overlay.radius <= station.diameter,
                              overlay.alphas.count >= 2, overlay.alphas.count <= 128,
                              overlay.alphas.allSatisfy({ $0.isFinite && (0...1).contains($0) }) else { throw DockArtworkError.invalidManifest }
                        let space = CGColorSpace(name: CGColorSpace.sRGB)!
                        let colors = overlay.alphas.map { CGColor(colorSpace: space, components: [0,0,0,$0])! }
                        let locations = overlay.alphas.indices.map { CGFloat($0) / CGFloat(overlay.alphas.count - 1) }
                        guard let gradient = CGGradient(colorsSpace: space, colors: colors as CFArray, locations: locations) else { throw DockArtworkError.invalidManifest }
                        c.saveGState(); c.clip(to: frame)
                        c.drawRadialGradient(gradient, startCenter: station.centre, startRadius: 0,
                                             endCenter: station.centre, endRadius: overlay.radius,
                                             options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
                        c.restoreGState()
                    }
                }
                guard let id=station.subscriptionID,let reading=readings[id] else {
                    if let n=station.overflowCount {
                        try text("+\(n)",frame,station.placeholderText ?? skin.text,try ink("text"))
                    }
                    else if let label=station.placeholderLabel {try text(label,frame,station.placeholderText ?? skin.text,try ink("text"))}
                    continue
                }
                if let replacement=station.replacementResource {try image(replacement,frame)} else {
                let radius = reading.inner == nil ? (station.singleWindowCaseInnerRadius ?? station.caseInnerRadius) : station.caseInnerRadius
                guard radius.isFinite,radius>=0,radius<station.diameter/2 else{throw DockArtworkError.invalidManifest}
                c.setLineWidth(station.diameter/2-radius);c.setStrokeColor(try ink("case"))
                let rr=(radius+station.diameter/2)/2
                c.strokeEllipse(in:CGRect(x:station.centre.x-rr,y:station.centre.y-rr,width:2*rr,height:2*rr))
                try ring(station.outer,reading.outer,station.centre,plugin:reading.pluginRing,faint:reading.pluginRing?.outerFaint ?? 0)
                if reading.inner != nil {try ring(station.inner,reading.inner,station.centre,plugin:reading.pluginRing,isInner:true)}
                // b9-owner-79: the skin's `notchWidth` used to stroke a dark radial line across the ring at twelve o'clock,
                // which read as a broken notch or tick on every ring, even a 100 % one. Pulse's UsageRingView draws no
                // such marker, so none is drawn: the arc starts at twelve and the rest is a plain track.
                if reading.pluginRing != nil {
                    let opacity=station.glyphOpacity ?? 1
                    guard opacity.isFinite,(0...1).contains(opacity) else{throw DockArtworkError.invalidManifest}
                    c.saveGState();c.setAlpha(opacity);defer{c.restoreGState()};try pluginIcon(station.glyphRect)
                } else if let key=reading.vendorResourceKey,let resource=station.glyphs[key] {
                    let opacity=station.glyphOpacity ?? 1
                    guard opacity.isFinite,(0...1).contains(opacity) else{throw DockArtworkError.invalidManifest}
                    c.saveGState();c.setAlpha(opacity);defer{c.restoreGState()};try image(resource,station.glyphRect,fitVisibleGlyph:true)
                } else if station.fallbackVendorName != false {
                    // b8-owner-11: no checked mark is a white monogram, never a blank (a skin may still opt out explicitly).
                    try text(DockVendorFallback.mark(reading.name), station.glyphRect, skin.aliasText, DockWhiteMark.ink, fit: true)
                }
                // D65 option B, re-graded by D667: a window at 0 % dims the face (a neutral shade over the nozzle gradient, which
                // stays visible) and the vendor mark. Skins without these inks (community) draw nothing extra.
                if usedUp(reading.outer) || (reading.inner != nil && usedUp(reading.inner)) {
                    if let face = skin.palette["usedUpFace"], face.valid {
                        c.setFillColor(face.cg)
                        c.fillEllipse(in:CGRect(x:station.centre.x-radius,y:station.centre.y-radius,width:2*radius,height:2*radius))
                    }
                    if let dim = skin.palette["usedUpMark"], dim.valid {
                        c.setFillColor(dim.cg); c.fillEllipse(in:station.glyphRect.insetBy(dx:-1,dy:-1))
                    }
                }
                }
                if reading.timeLeftFraction != nil {
                    let clock=station.clock,r=clock.radius
                    guard r>0,r.isFinite,clock.dotRadius>0,clock.backWidth>=0 else{throw DockArtworkError.invalidManifest}
                    c.setLineWidth(clock.backWidth);c.setStrokeColor(try ink("clockBack"))
                    c.strokeEllipse(in:CGRect(x:station.centre.x-r,y:station.centre.y-r,width:2*r,height:2*r))
                    let count=reading.litTimePoints(positions:clock.positions) ?? 0
                    c.setFillColor(try ink("clock"))
                    let toDevice=c.userSpaceToDeviceSpaceTransform
                    for i in 0..<count {let a=Double(i)*2 * .pi/Double(clock.positions)
                        let (p,d)=DockClockDotPlacement.dot(centre:CGPoint(x:station.centre.x+sin(a)*r,y:station.centre.y-cos(a)*r),radius:DockClockBoundaryDot.radius(clock.dotRadius,index:i,litCount:count),snap:clock.pixelSnap==true,scale:scale,toDevice:toDevice)
                        for _ in 0..<DockClockBoundaryDot.passes(index:i,litCount:count){c.fillEllipse(in:CGRect(x:p.x-d,y:p.y-d,width:2*d,height:2*d))}}
                }
            }
        }
        for station in skin.stations {
            guard let id = station.subscriptionID, let reading = readings[id] else {
                if let key = station.overflowNoticeKey, let notice = notices[key] { try drawNotice(notice, station) }
                continue
            }
            let textColor=skin.readoutPalette?[reading.status.rawValue] ?? (reading.status == .warning || reading.status == .critical ? reading.status.rawValue : reading.status == .unknown ? "unknown":"text")
            if station.showsReadout != false {
                let opacity=station.readoutOpacity ?? 1
                guard opacity.isFinite,(0...1).contains(opacity) else{throw DockArtworkError.invalidManifest}
                c.saveGState();c.setAlpha(opacity);defer{c.restoreGState()}
                if reading.pluginRing != nil {
                    // macrevb-1096-5: the label stays in the normal readout ink; the number takes the tone.
                    let labelInk=skin.readoutPalette?[DockQuotaStatus.normal.rawValue] ?? "text"
                    try text(reading.readout,station.readout,skin.text,try ink(labelInk),numberColor:try ink(textColor))
                } else if let restore = reading.restoreReadout {
                    // D667: a used-up ring says when it comes back, in the neutral ink, fitted to the readout box.
                    try text(restore,station.readout,skin.text,try ink("unknown"),fit:true)
                } else {
                    try text(reading.readout,station.readout,skin.text,try ink(textColor))
                    // D661a A1: a small light-white tag before the number; the number does not move.
                    if let tag=reading.windowTag,reading.remainingPercent != nil,let numberAdvance=metrics.last?.advance {
                        var recipe=skin.aliasText;recipe.size=max(6.5,skin.text.size*8.5/13);recipe.weight=0.23
                        let font=CTFontCreateUIFontForLanguage(.system,recipe.size,recipe.language.map{$0 as CFString})!
                        let line=CTLineCreateWithAttributedString(NSAttributedString(string:tag,attributes:[NSAttributedString.Key(kCTFontAttributeName as String):font]))
                        let tagAdvance=CGFloat(CTLineGetTypographicBounds(line,nil,nil,nil))
                        let others=[station.eventRect]+(station.aliasRect.map{[$0]} ?? [])
                        if let rect=DockWindowTagGeometry.rect(readout:station.readout,numberAdvance:CGFloat(numberAdvance),tagAdvance:tagAdvance,tagHeight:ceil(recipe.size*1.2),gap:skin.text.size*0.2,avoiding:others) {
                            c.setAlpha(opacity*0.62)
                            try text(tag,rect,recipe,try ink(skin.readoutPalette?[DockQuotaStatus.normal.rawValue] ?? "text"))
                        }
                    }
                }
            }
            if let alias=reading.alias,let rect=station.aliasRect {try text(alias,rect,skin.aliasText,try ink("alias"))}
            if let notice=notices[id] { try drawNotice(notice, station) }
        }
        guard let result=c.makeImage() else{throw DockArtworkError.invalidManifest}
        return DockRenderResult(image:result,backgroundImage:backgroundImage,metrics:metrics,scale:scale,effectsRendered:false)
    }
}
