// SPDX-License-Identifier: MIT
import AppKit
import OSLog
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import WebKit

@MainActor final class NativeDeckMount: NSView, CockpitDeckMount {
    let layout: ShellLayout
    let surface: ShellLayout.Surface
    let metal: TEShellView
    let lcd: LCDHostView
    let controls = TEControlLayer()
    var onInput: ((HardwareInput) -> Void)?
    var nextPointer: () -> Int = { 0 }
    lazy var input = DeckInput(deck: self)
    func routeKey(_ event: NSEvent) -> Bool { input.route(event) }
    func routeScroll(_ event: NSEvent) { input.routeScroll(event) }
    func setInputSuspended(_ suspended: Bool) { input.setSuspended(suspended) }
    func pointerPressed() { input.pointerPressed() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window { input.attach(to: window) }
        else if lastFrame != nil { input.cancel(.controlRemoved) }
    }
    private(set) var lastFrame: HardwareFrame?
    private var presentation: CockpitAppearance
    var surfaceBounds: CGRect { CGRect(x: 0, y: 0, width: surface.width, height: surface.height) }
    override var isFlipped: Bool { true }

    static func make(appearance: CockpitAppearance, bundle: VerifiedCockpitBundle) -> NativeDeckMount? {
        do {
            guard StaticDockPreviewHost.hasTEFont else { throw CocoaError(.fileNoSuchFile) }
            return try NativeDeckMount(appearance: appearance, bundle: bundle)
        } catch {
            Logger(subsystem: "ai.modelplan.cockpit", category: "native-deck")
                .error("Native TE resources or renderer unavailable; using web shell (\(String(describing: type(of: error)), privacy: .public))")
            return nil
        }
    }

    init(appearance: CockpitAppearance, bundle: VerifiedCockpitBundle? = nil) throws {
        guard let url = TEWindowLayoutResource.deckURL else { throw CocoaError(.fileNoSuchFile) }
        layout = try ShellLayout.decode(Data(contentsOf: url))
        guard let deck = layout.surfaces.first(where: { $0.id == "range-lever" }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        surface = deck
        presentation = appearance
        metal = try TEShellView(scene: .bundled(appearance.theme == .night ? "black" : "silver"), layout: deck)
        lcd = LCDHostView(surface: deck)
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        metal.wantsLayer = true
        lcd.wantsLayer = true
        controls.wantsLayer = true
        addSubview(metal)
        addSubview(lcd)
        addSubview(controls)
        controls.bundle = bundle
        controls.surface = deck
        controls.presentation = appearance
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func install(_ web: WKWebView, in root: NSView) {
        if superview !== root { root.addSubview(self) }
        lcd.attach(web)
    }

    func place(in bounds: CGRect, scale: CGFloat) {
        frame = bounds
        let canvas = metal.scene.canvasPoints
        let origin = metal.scene.uniforms["uOrigin"] ?? []
        guard origin.count == 2 else { return }
        metal.frame = CGRect(x: -origin[0] * scale, y: -origin[1] * scale,
                             width: canvas.width * scale, height: canvas.height * scale)
        if let screenScale = window?.backingScaleFactor {
            metal.layer?.contentsScale = screenScale
        }
        if metal.drawCount == 0 { metal.needsDisplay = true }
        lcd.place(scale: scale)
        controls.frame = self.bounds
        controls.bounds = surfaceBounds
    }

    func update(_ appearance: CockpitAppearance) {
        if appearance.theme != presentation.theme,
           let scene = try? TEShellScene.bundled(appearance.theme == .night ? "black" : "silver") {
            metal.show(scene)
        }
        presentation = appearance
        controls.presentation = appearance
        input.setKeySounds(appearance.teKeySounds)
        input.knob.reduceMotion = appearance.reduceMotion || appearance.teMotionOff
        input.lever.reduceMotion = input.knob.reduceMotion
        if let lastFrame { paint(lastFrame) }
    }

    func clear() {
        input.clear()
        lastFrame = nil
        controls.legends = []
        controls.range = nil
        controls.paintRangePreview(nil, lever: 0, reduceMotion: true)
        controls.currentTier = nil
        controls.recommendedTier = nil
        controls.disabled = []
        metal.apply(pressed: [:], lamps: [:], knobAngle: nil, leverPosition: nil, focus: nil, reduceMotion: true)
    }

    func apply(_ frame: HardwareFrame) {
        let previous = lastFrame
        if let previous, previous.context != frame.context || previous.viewRevision != frame.viewRevision {
            input.clear()
            controls.legends = []
        }
        lastFrame = frame
        if let legends = frame.legends { controls.legends = legends }
        controls.currentTier = frame.currentTier
        controls.recommendedTier = frame.currentTier == nil ? nil : frame.recommendedTier
        controls.disabled = Set(frame.disabled.map(\.partId))
        input.update(frame, previous: previous)
    }

    func paint(_ frame: HardwareFrame) {
        var lamps = frame.lamps.filter { !$0.partId.hasPrefix("tier-lamp-") }
        for level in TEEffortLevel.allCases {
            let code = level.code
            let current = frame.currentTier?.rawValue == code
            let preview = frame.currentTier != nil && frame.previewTier?.rawValue == code && input.knob.offered.contains(level)
            lamps.append(.init(partId: "tier-lamp-" + code.lowercased(),
                               state: current ? .orange : (preview ? .white : .off)))
        }
        let level = frame.currentTier.map { _ in input.knob.shown }
        let local = input.knob.dragMode != nil || input.knob.nextDeadlineMs != nil
        let angle = level.map { local ? input.knob.needleAngle : TEControlParameters.d26.knob.angle(of: $0) }
        let hardware = HardwareFrame(context: frame.context, viewRevision: frame.viewRevision, lamps: lamps,
                                     disabled: frame.disabled, a11ySummary: frame.a11ySummary)
        controls.range = frame.sliderPosition
        controls.paintRangePreview(frame.sliderPreview, lever: input.lever.position,
                                   reduceMotion: presentation.reduceMotion || presentation.teMotionOff)
        // A model key that is disabled and prints nothing has no model behind it.
        let printed = Set(controls.legends.map(\.partId))
        let blank = Set(frame.disabled.map(\.partId).filter { $0.hasPrefix("key-model-") && !printed.contains($0) })
        metal.apply(hardware: hardware, pressed: input.pressed, knobAngle: angle,
                    leverPosition: input.lever.position, focus: input.focusRing,
                    reduceMotion: presentation.reduceMotion || presentation.teMotionOff, blankKeys: blank)
    }
}

private final class RangePreviewMark: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class TEControlLayer: NSView {
    var surface: ShellLayout.Surface?
    var bundle: VerifiedCockpitBundle?
    var legends: [HardwareLegend] = [] { didSet { if legends != oldValue { needsDisplay = true } } }
    var recommendedTier: HardwareTier? { didSet { if recommendedTier != oldValue { needsDisplay = true } } }
    var disabled = Set<String>() { didSet { if disabled != oldValue { needsDisplay = true } } }
    var range: Int? { didSet { if range != oldValue { needsDisplay = true } } }
    var presentation: CockpitAppearance? { didSet { if presentation != oldValue { needsDisplay = true } } }
    private lazy var rangePreview: NSView = {
        let mark = RangePreviewMark()
        mark.wantsLayer = true
        mark.alphaValue = 0
        addSubview(mark)
        return mark
    }()
    private var previewVisible = false

    func paintRangePreview(_ preview: Int?, lever: Double, reduceMotion: Bool) {
        let visible = preview != nil
        guard visible || previewVisible || reduceMotion else { return }
        let mark = rangePreview
        if let preview, let slider = surface?.parts.first(where: { $0.kind == .slider }) {
            let position = Double(preview) / 1000
            let start = P.rangeFirst - P.rangePitch / 2
            let end = start + 3 * P.rangePitch
            let x = min(end - 1, max(start + 1, start + position * P.rangePitch - 0.5))
            mark.frame = CGRect(x: x, y: slider.rect.y + slider.rect.h - 6, width: 1, height: 4)
            let onThumb = position >= lever && position <= lever + 1
            mark.layer?.backgroundColor = deckColor(onThumb ? P.white : (presentation?.theme == .night ? B.range : S.range))
        }
        if reduceMotion {
            mark.layer?.removeAllAnimations()
            mark.alphaValue = visible ? 0.55 : 0
        } else if visible != previewVisible {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.09
                mark.animator().alphaValue = visible ? 0.55 : 0
            }
        }
        previewVisible = visible
    }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        return hit === self ? nil : hit
    }

    var currentTier: HardwareTier? { didSet { if currentTier != oldValue { needsDisplay = true } } }
    private var marks = [String: DeckMark]()

    override func draw(_ dirtyRect: NSRect) {
        guard let surface, let presentation, let ctx = NSGraphicsContext.current?.cgContext else { return }
        let dark = presentation.theme == .night
        let english = presentation.locale == .en
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSmoothing(false)
        ctx.setShouldSubpixelPositionFonts(true)
        ctx.setShouldSubpixelQuantizeFonts(false)
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        for part in surface.parts {
            let r = part.rect
            let box = CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
            if part.id == "wordmark" {
                DeckLine("ModelPlan", P.brandSize, P.medium, dark ? B.brand : S.brand, P.brandTracking)
                    .draw(ctx, box.minX, P.brandBaseline)
            } else if part.kind == .slider {
                for (i, id) in ["key-range-today", "key-range-7d", "key-range-30d"].enumerated() {
                    guard let word = legends.first(where: { $0.partId == id })?.text else { continue }
                    let color = i == range ? P.white : (dark ? B.range : S.range)
                    DeckLine(word, P.rangeSize, i == range ? P.semibold : P.medium, color)
                        .draw(ctx, P.rangeFirst + Double(i) * P.rangePitch, P.rangeBaseline, align: 0.5)
                }
            } else if part.lampStyle == .tier {
                let code = part.id.dropFirst("tier-lamp-".count).uppercased()
                guard let i = TEEffortLevel(code: code)?.rawValue else { continue }
                let current = currentTier?.rawValue == code
                let color = dark ? (current ? B.current : B.tier) : (current ? S.current : S.tier)
                DeckLine(code, P.tierSize, P.semibold, color, P.tierTracking)
                    .draw(ctx, P.tierX[i], P.tierBaseline[i], align: P.tierAlign[i])
                if recommendedTier?.rawValue == code {
                    star(ctx, P.tierStarX[i], P.tierStarY[i], P.tierStarRadius)
                }
            } else if let legend = legends.first(where: { $0.partId == part.id }) {
                if part.id.hasPrefix("key-sub-") {
                    subscription(ctx, legend, box, dark ? B.number : S.number)
                } else if part.id.hasPrefix("key-model-") {
                    model(ctx, legend, box)
                } else {
                    key(ctx, legend, box, english: english, dark: dark)
                }
            }
        }
    }

    private func subscription(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect, _ ink: [Double]) {
        let empty = legend.icon == nil && legend.detail == nil
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setAlpha(empty ? P.emptyNumberOpacity : 1)
        DeckLine(legend.text ?? "", P.numberSize, P.medium, ink, P.keyTracking)
            .draw(ctx, box.minX + P.numberLeft, box.minY + P.numberBaseline)
        ctx.setAlpha(legend.dimmed == true ? P.exhaustedBrandOpacity : 1)
        if let icon = legend.icon, let bundle {
            if marks[icon] == nil { marks[icon] = DeckMark(icon, bundle: bundle) }
            marks[icon]?.draw(ctx, x: box.minX + P.markLeft, y: box.minY + P.markTop)
        } else if let detail = legend.detail {
            DeckLine(detail, P.keySize, P.medium, ink).draw(ctx, box.minX + P.initialCenter,
                                                          box.minY + P.initialBaseline, align: 0.5)
        }
    }

    private func model(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect) {
        let ink = disabled.contains(legend.partId) ? P.modelDisabled : P.modelInk
        let lines = (legend.text ?? "").components(separatedBy: "\n")
        let left = box.minX + P.modelLeft
        let right = box.minX + P.modelRight
        let baseline = box.minY + P.modelLower
        DeckLine(lines[0], P.modelSize, P.medium, ink, P.modelInheritedTracking).draw(ctx, left, box.minY + P.modelBaseline, limit: right - left)
        let tier = DeckLine(legend.detail ?? "", P.modelSize, P.bold, ink, P.modelInheritedTracking)
        tier.draw(ctx, right, baseline, align: 1)
        var edge = right - tier.width
        if legend.recommended == true {
            let x = edge - P.modelStarGap
            star(ctx, x, box.minY + P.modelStarY, P.modelStarRadius)
            edge = x - P.modelStarRadius
        }
        if lines.count > 1 {
            DeckLine(lines[1], P.modelSize, P.medium, ink, P.modelInheritedTracking).draw(ctx, left, baseline, limit: edge - left - P.modelGap)
        }
    }

    private func star(_ ctx: CGContext, _ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) {
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setFillColor(deckColor(P.orange))
        ctx.setStrokeColor(deckColor(P.orange))
        ctx.setLineJoin(.round)
        ctx.setLineWidth(P.starEdge)
        for i in 0..<10 {
            let angle = CGFloat(i) * .pi / 5
            let r = i.isMultiple(of: 2) ? radius : radius * P.starRatio
            let tip = CGPoint(x: 0, y: -r).applying(CGAffineTransform(rotationAngle: angle))
            let point = CGPoint(x: x + tip.x, y: y + tip.y)
            if i == 0 { ctx.move(to: point) } else { ctx.addLine(to: point) }
        }
        ctx.closePath()
        ctx.drawPath(using: .fillStroke)
    }

    private func key(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect, english: Bool, dark: Bool) {
        let page = legend.partId.hasPrefix("key-page-")
        var ink = page ? (dark ? B.page : S.page) : (dark ? B.grey : S.grey)
        if legend.icon == "next", disabled.contains(legend.partId) { ink = dark ? B.nextDisabled : S.nextDisabled }
        let line = DeckLine(legend.text ?? "", P.keySize, P.medium, ink, page && english ? P.pageTrackingEN : P.keyTracking)
        var x = box.midX - line.width / 2
        if let icon = legend.icon {
            let gap = page ? (english ? I.pageGapEN : I.pageGap) : (icon == "close" ? I.closeGap : I.smallGap)
            let size = icon == "next" ? I.nextSize : (icon == "alert" ? I.alertSize : I.pageSize)
            x -= (gap + size) / 2
            let offset = icon == "alert" || icon == "next" ? I.smallCenterOffset : 0
            drawIcon(ctx, icon, x, box.midY + offset - size / 2, size, deckColor(ink))
            x += size + gap
        }
        line.draw(ctx, x, box.midY + P.keyBaseline)
    }

    private func drawIcon(_ ctx: CGContext, _ icon: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ ink: CGColor) {
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.translateBy(x: x, y: y)
        let scale = size / (icon == "alert" || icon == "next" ? I.smallBox : I.pageSize)
        ctx.scaleBy(x: scale, y: scale)
        ctx.setStrokeColor(ink)
        ctx.setFillColor(ink)
        func stroke(_ points: [Double], _ width: Double, round: Bool = true) {
            ctx.setLineWidth(width)
            ctx.setLineCap(round ? .round : .butt)
            ctx.setLineJoin(round || icon == "models" ? .round : .miter)
            ctx.move(to: CGPoint(x: points[0], y: points[1]))
            for i in stride(from: 2, to: points.count, by: 2) {
                ctx.addLine(to: CGPoint(x: points[i], y: points[i+1]))
            }
            ctx.strokePath()
        }
        switch icon {
        case "close":
            stroke(I.closeBar, I.thin, round: false)
            stroke(I.closeArrow, I.normal)
        case "next": stroke(I.nextArrow, I.heavy)
        case "alert":
            ctx.addPath(CGPath(roundedRect: deckRect(I.alertBox), cornerWidth: I.alertRadius,
                               cornerHeight: I.alertRadius, transform: nil))
            ctx.fillPath()
            ctx.setStrokeColor(deckColor(I.alertInk))
            stroke(I.alertBar, I.heavy)
            stroke(I.alertDot, I.heavy)
        case "quota", "usage":
            let bars = icon == "quota" ? I.quotaBars : I.usageBars
            for i in stride(from: 0, to: bars.count, by: 4) { ctx.fill(deckRect(bars, i)) }
            if icon == "quota" { ctx.stroke(deckRect(I.quotaOutline), width: I.outline) }
        case "where":
            stroke(I.branchUp, I.normal)
            stroke(I.branchDown, I.normal)
        case "models":
            stroke(I.modelPath, I.thin, round: false)
            let r = I.dotRadius
            for i in stride(from: 0, to: I.modelPath.count, by: 2) {
                ctx.fillEllipse(in: CGRect(x: I.modelPath[i]-r, y: I.modelPath[i+1]-r, width: 2*r, height: 2*r))
            }
        default: break
        }
    }
}

private typealias P = TEDesignParams.DeckPrint
private typealias S = P.Silver
private typealias B = P.Black
private typealias I = P.Icons

private func deckRect(_ a: [Double], _ i: Int = 0) -> CGRect {
    CGRect(x: a[i], y: a[i+1], width: a[i+2], height: a[i+3])
}

private func deckColor(_ rgb: [Double]) -> CGColor {
    NSColor(srgbRed: rgb[0]/255, green: rgb[1]/255, blue: rgb[2]/255, alpha: 1).cgColor
}

@MainActor private struct DeckLine {
    let line: CTLine
    let attributes: [NSAttributedString.Key: Any]
    var width: CGFloat { CTLineGetTypographicBounds(line, nil, nil, nil) }

    init(_ text: String, _ size: Double, _ weight: Double, _ rgb: [Double], _ tracking: Double = 0) {
        let face = StaticDockPreviewHost.teWidgetFont(size, weight == P.bold ? .bold : weight == P.semibold ? .semibold : .medium)
        let fallback = NSFontDescriptor(name: weight == P.medium ? P.mediumFallback : P.semiboldFallback, size: size)
        let descriptor = face.fontDescriptor.addingAttributes([.cascadeList: [fallback]])
        let font = NSFont(descriptor: descriptor, size: size) ?? face
        var style: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor(cgColor: deckColor(rgb))!]
        if tracking != 0 { style[.kern] = tracking }
        attributes = style
        line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
    }

    func draw(_ ctx: CGContext, _ x: CGFloat, _ baseline: CGFloat, align: Double = 0, limit: CGFloat? = nil) {
        var output = line
        if let limit, width > limit {
            let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
            guard limit > 0, let clipped = CTLineCreateTruncatedLine(line, limit, .end, token) else { return }
            output = clipped
        }
        ctx.textPosition = CGPoint(x: x - width * align, y: baseline)
        CTLineDraw(output, ctx)
    }
}

/// Cache the verified artwork's alpha bounds once, independently of its transparent canvas.
@MainActor private struct DeckMark {
    let artwork: CGImage
    let rect: CGRect

    init?(_ id: String, bundle: VerifiedCockpitBundle) {
        guard id.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil else { return nil }
        let names = ["openai": "openai-white", "zai": "zai-white", "kimi": "kimi-white"]
        let file = (names[id] ?? id) + (id == "antigravity" ? ".png" : ".svg")
        guard let data = try? bundle.resource(path: "assets/brands/" + file),
              let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = 256 / max(image.size.width, image.size.height)
        let w = Int(ceil(image.size.width * scale)), h = Int(ceil(image.size.height * scale))
        guard let bitmap = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let bytes = bitmap.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: bitmap, flipped: false)
        bitmap.interpolationQuality = .high
        let canvas = CGRect(x: 0, y: 0, width: w, height: h)
        image.draw(in: canvas)
        // Apply the white ink at source resolution. Scaling a clip mask directly loses edge coverage.
        bitmap.setBlendMode(.sourceIn)
        bitmap.setFillColor(deckColor(P.white))
        bitmap.fill(canvas)
        NSGraphicsContext.restoreGraphicsState()
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h {
            for x in 0..<w where bytes[(y*w+x)*4+3] > 0 {
                minX = min(minX, x)
                maxX = max(maxX, x)
                minY = min(minY, y)
                maxY = max(maxY, y)
            }
        }
        guard maxX >= minX, maxY >= minY,
              let crop = bitmap.makeImage()?.cropping(to: CGRect(x: minX, y: minY, width: maxX-minX+1, height: maxY-minY+1))
        else { return nil }
        artwork = crop
        typealias M = P.Marks
        let boxes = ["openai": M.openai, "zai": M.zai, "antigravity": M.antigravity, "claude": M.claude,
                     "gemini": M.gemini, "kimi": M.kimi, "deepseek": M.deepseek]
        if let box = boxes[id] { rect = deckRect(box) }
        else {
            let ratio = P.markFallback / CGFloat(max(crop.width, crop.height))
            let size = CGSize(width: CGFloat(crop.width)*ratio, height: CGFloat(crop.height)*ratio)
            rect = CGRect(x: (P.markSize-size.width)/2, y: (P.markSize-size.height)/2, width: size.width, height: size.height)
        }
    }

    func draw(_ ctx: CGContext, x: CGFloat, y: CGFloat) {
        ctx.saveGState()
        ctx.translateBy(x: x + rect.minX, y: y + rect.maxY)
        ctx.scaleBy(x: 1, y: -1)
        let target = CGRect(origin: .zero, size: rect.size)
        ctx.interpolationQuality = .high
        ctx.draw(artwork, in: target)
        ctx.restoreGState()
    }
}
