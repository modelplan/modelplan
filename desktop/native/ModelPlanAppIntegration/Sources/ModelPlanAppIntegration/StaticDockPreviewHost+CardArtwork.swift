// SPDX-License-Identifier: MIT
import AppKit
import CoreText
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanDockResources
import ModelPlanOfficialDock
import ModelPlanWire

extension StaticDockPreviewHost {
    /// G3-31 / G3-05 (R64 D-3, D-4): the accepted r7 card, from the official visuals package
    /// (QuotaWidgetCardGeometry measurements, QuotaWidgetCardMaterial values); no new art.
    static var prototypeCardStyle: DockCardStyle {
        typealias M = QuotaWidgetCardMaterial
        func colour(_ c: M.RGBA) -> NSColor { NSColor(srgbRed: c.red, green: c.green, blue: c.blue, alpha: c.alpha) }
        var style = DockCardStyle()
        style.width = QuotaWidgetCardGeometry.plateWidth
        style.padding = QuotaWidgetCardGeometry.plateHorizontalPadding
        style.verticalPadding = QuotaWidgetCardGeometry.plateVerticalPadding
        style.plateRadius = QuotaWidgetCardGeometry.plateRadius
        style.brandSize = QuotaWidgetCardGeometry.headingIconSize
        style.brandMarkSize = cardMarkSize
        style.headerGap = QuotaWidgetCardGeometry.headingGap
        style.headerBottomGap = QuotaWidgetCardGeometry.headingBottomGap
        style.headerMinimumHeight = QuotaWidgetCardGeometry.headingMinimumHeight; style.labelLift = QuotaWidgetCardGeometry.rowLabelLift
        style.windowRadius = QuotaWidgetCardGeometry.lcdRadius
        let rowMargin = QuotaWidgetCardGeometry.rowVerticalMargin
        style.windowPadding = NSEdgeInsets(top: QuotaWidgetCardGeometry.lcdVerticalPadding + rowMargin, left: QuotaWidgetCardGeometry.lcdHorizontalPadding,
                                           bottom: QuotaWidgetCardGeometry.lcdVerticalPadding + rowMargin, right: QuotaWidgetCardGeometry.lcdHorizontalPadding)
        style.rowGap = rowMargin; style.rowOutset = QuotaWidgetCardGeometry.rowOutset
        style.readoutBottomGap = QuotaWidgetCardGeometry.readoutBottomGap
        style.columns = QuotaWidgetCardGeometry.rowFixedColumns
        style.columnGap = QuotaWidgetCardGeometry.rowColumnGap
        style.rowMinimumHeight = QuotaWidgetCardGeometry.rowMinimumHeight
        style.barSize = CGSize(width: QuotaWidgetCardGeometry.rowFixedColumns[1], height: QuotaWidgetCardGeometry.barHeight)
        style.barGap = QuotaWidgetCardGeometry.barSegmentGap
        style.nameFontSize = M.nameFontSize; style.smallFontSize = M.smallFontSize; style.readoutSize = M.valueFontSize
        style.background = colour(M.plate); style.seam = colour(M.seam); style.rowHighlight = colour(M.rowHighlight)
        style.window = colour(M.window); style.windowSeam = colour(M.windowSeam)
        style.ink = colour(M.ink); style.muted = colour(M.muted); style.track = colour(M.ghost)
        style.quota = [.normal: colour(M.normal), .warning: colour(M.warning), .critical: colour(M.critical), .unknown: colour(M.muted)]
        style.notice = colour(M.notice)
        style.readoutFont = cardReadoutFont(size: M.valueFontSize); style.readoutSmallFont = cardReadoutFont(size: M.smallFontSize)
        return style
    }
    /// The bundled LCD face (JetBrains Mono, the dock readout font); nil falls back to the system mono.
    private static var cardFonts: [CGFloat: NSFont] = [:]
    private static func cardReadoutFont(size: CGFloat) -> NSFont? {
        if let font = cardFonts[size] { return font }
        guard let store = cardResourceStore(zaiMarkEnabled: false),
              let font = try? store.font(QuotaWidgetCardMaterial.readoutFontResource, size: size) else { return nil }
        // AppKit text cannot draw an unregistered graphics font: Latin and digits come out blank while
        // CJK falls back. Register the verified file for this process, then ask AppKit for it by name.
        // On macOS 15 a graphics-font registration resolves the name but still draws nothing.
        if let url = try? store.checkedURL(QuotaWidgetCardMaterial.readoutFontResource) {
            _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
        guard let value = NSFont(name: CTFontCopyPostScriptName(font) as String, size: size) else { return nil }
        cardFonts[size] = value
        return value
    }
    static var hasTEFont: Bool { teFontName != nil }
    private static let teFontName: String? = {
        let key = "font-dm-sans"
        guard let store = cardResourceStore(zaiMarkEnabled: false), let url = try? store.checkedURL(key),
              let font = try? store.font(key, size: 11) else { return nil }
        _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        return CTFontCopyPostScriptName(font) as String
    }()
    private static var teFonts: [Int: [CGFloat: NSFont]] = [:]
    static func teWidgetFont(_ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
        let value = weight == .bold ? 700 : weight == .semibold ? 600 : 500
        if let cached = teFonts[value]?[size] { return cached }
        guard let name = teFontName, let font = NSFont(name: name, size: size) else {
            return .systemFont(ofSize: size, weight: weight)
        }
        let variation = NSFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String)
        let descriptor = font.fontDescriptor.addingAttributes([variation: [NSNumber(value: 0x77676874): NSNumber(value: value)]])
        let face = NSFont(descriptor: descriptor, size: size) ?? font
        teFonts[value, default: [:]][size] = face
        return face
    }
    static let teWidgetTopMark: NSImage? = {
        guard let data = try? T2BundledArtwork.data("te-widget-mark"),
              let mask = NSBitmapImageRep(data: data)?.cgImage,
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: mask.width, height: mask.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: colorSpace,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: mask.width, height: mask.height)
        context.clear(bounds)
        context.draw(mask, in: bounds)
        context.setBlendMode(.sourceIn)
        context.setFillColor(DockInstrumentView.teWidgetLegendInk.cgColor)
        context.fill(bounds)
        guard let image = context.makeImage() else { return nil }
        return NSImage(cgImage: image, size: bounds.size)
    }()

    private static var cardStores: [Bool: DockArtworkStore] = [:]
    static func cardResourceStore(zaiMarkEnabled: Bool) -> DockArtworkStore? {
        if let store = cardStores[zaiMarkEnabled] { return store }
        guard let data = try? DockThirdPartyResources.manifestData(zaiMarkEnabled: zaiMarkEnabled),
              let manifest = try? JSONDecoder().decode(DockResourceManifest.self, from: data),
              let root = try? DockThirdPartyResources.rootURL(),
              let store = try? DockArtworkStore(root: root, manifest: manifest) else { return nil }
        cardStores[zaiMarkEnabled] = store
        return store
    }

    /// The ring's fallback monogram (DockVendorFallback.mark) drawn white in the card's square mark box.
    static func cardMonogram(_ name: String) -> NSImage {
        let side = cardMarkSize, text = DockVendorFallback.mark(name) as NSString
        let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            var size = side
            func attributes() -> [NSAttributedString.Key: Any] { [.font: NSFont.systemFont(ofSize: size, weight: .bold), .foregroundColor: NSColor.white] }
            var bounds = text.size(withAttributes: attributes())
            while (bounds.width > rect.width || bounds.height > rect.height) && size > 4 { size -= 0.5; bounds = text.size(withAttributes: attributes()) }
            text.draw(at: NSPoint(x: rect.midX - bounds.width / 2, y: rect.midY - bounds.height / 2), withAttributes: attributes())
            return true
        }
        image.accessibilityDescription = text as String
        return image
    }
    /// The resource plugin's line mark (DockPluginIcon, the ring's centre) for the card header, in the label ink.
    static let pluginCardMark: NSImage = {
        let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { rect in
            guard let c = NSGraphicsContext.current?.cgContext else { return false }
            c.setStrokeColor(NSColor.labelColor.cgColor); c.setLineWidth(DockPluginIcon.lineWidth(in: rect)); c.setLineJoin(.round); c.setLineCap(.round)
            for path in DockPluginIcon.paths(in: rect) { c.addPath(path); c.strokePath() }
            return true
        }
        image.accessibilityDescription = "Resources"
        return image
    }()
    /// G3-50 (owner 11-08: the prototype's card mark is itself the wrong size): the mark is cropped to
    /// its visible glyph, as the ring does (#397), so a mark that keeps clear space in its file (OpenAI
    /// fills about half of its viewBox) is not drawn smaller than the others. The card then sizes every
    /// mark to the title's height (`DockCardStyle.brandMarkSize`).
    static func cardMark(_ resource: String, zaiMarkEnabled: Bool) -> NSImage? {
        let side = cardMarkSize
        guard let store = cardResourceStore(zaiMarkEnabled: zaiMarkEnabled),
              let fitted = try? store.fittedGlyph(resource, targetPixelSize: Int((side * 3).rounded(.up))),
              let glyph = DockWhiteMark.whitened(fitted), // b8-owner-10: the card shows the ring's white mark
              glyph.width > 0, glyph.height > 0 else { return nil }
        let k = side / CGFloat(max(glyph.width, glyph.height))
        return NSImage(cgImage: glyph, size: NSSize(width: CGFloat(glyph.width) * k, height: CGFloat(glyph.height) * k))
    }
    static func teVendorMark(_ vendor: String, zaiMarkEnabled: Bool) -> NSImage? {
        // The provider table (#2987); a maker mark no provider row declares (x, xiaomi) is named by its own key.
        cardMark(ProviderMarks.resource(vendor, zaiMarkEnabled: zaiMarkEnabled) ?? "logo-\(vendor)", zaiMarkEnabled: zaiMarkEnabled)
    }
    /// The visible mark's longest side: the card title's line height.
    static var cardMarkSize: CGFloat { DockCardStyle.titleMarkSize(nameFontSize: QuotaWidgetCardMaterial.nameFontSize) }
}
