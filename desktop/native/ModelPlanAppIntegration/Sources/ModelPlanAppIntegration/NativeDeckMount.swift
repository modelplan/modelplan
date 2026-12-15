// SPDX-License-Identifier: MIT
import AppKit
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
    private(set) var lastFrame: HardwareFrame?
    private var presentation: CockpitAppearance
    var surfaceBounds: CGRect { CGRect(x: 0, y: 0, width: surface.width, height: surface.height) }
    override var isFlipped: Bool { true }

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
        if let lastFrame { paint(lastFrame) }
    }

    func clear() {
        lastFrame = nil
        controls.legends = []
        controls.recommendedTier = nil
        controls.disabled = []
        metal.apply(pressed: [:], lamps: [:], knobAngle: nil, leverPosition: nil, focus: nil, reduceMotion: true)
    }

    func apply(_ frame: HardwareFrame) {
        lastFrame = frame
        if let legends = frame.legends { controls.legends = legends }
        controls.recommendedTier = frame.recommendedTier
        controls.disabled = Set(frame.disabled.map(\.partId))
        paint(frame)
    }

    private func paint(_ frame: HardwareFrame) {
        var lamps = frame.lamps.filter { !$0.partId.hasPrefix("tier-lamp-") }
        for level in TEEffortLevel.allCases {
            let code = level.code
            let current = frame.currentTier?.rawValue == code
            let preview = frame.previewTier?.rawValue == code
            lamps.append(.init(partId: "tier-lamp-" + code.lowercased(),
                               state: current ? .orange : (preview ? .white : .off)))
        }
        let level = (frame.previewTier ?? frame.currentTier).flatMap { TEEffortLevel(code: $0.rawValue) }
        let hardware = HardwareFrame(context: frame.context, viewRevision: frame.viewRevision, lamps: lamps,
                                     disabled: frame.disabled, a11ySummary: frame.a11ySummary)
        controls.range = frame.sliderPosition
        metal.apply(hardware: hardware, pressed: [:], knobAngle: level.map(TEControlParameters.d26.knob.angle),
                    leverPosition: frame.sliderPosition.map(Double.init), focus: nil,
                    reduceMotion: presentation.reduceMotion || presentation.teMotionOff)
    }
}

@MainActor final class TEControlLayer: NSView {
    var surface: ShellLayout.Surface?
    var bundle: VerifiedCockpitBundle?
    var legends: [HardwareLegend] = [] { didSet { if legends != oldValue { needsDisplay = true } } }
    var recommendedTier: HardwareTier? { didSet { if recommendedTier != oldValue { needsDisplay = true } } }
    var disabled = Set<String>() { didSet { if disabled != oldValue { needsDisplay = true } } }
    var range: Int? { didSet { if range != oldValue { needsDisplay = true } } }
    var presentation: CockpitAppearance? { didSet { if presentation != oldValue { needsDisplay = true } } }
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        guard let surface, let presentation else { return }
        typealias P = TEDesignParams.DeckPrint
        let dark = presentation.theme == .night
        func color(_ rgb: [Double]) -> NSColor {
            NSColor(srgbRed: rgb[0]/255, green: rgb[1]/255, blue: rgb[2]/255, alpha: 1)
        }
        let printInk = color(dark ? P.blackInk : P.silverInk)
        let light = color(P.lightInk)
        func draw(_ value: String, _ box: CGRect, _ size: Double, _ ink: NSColor) {
            let text = NSAttributedString(string: value, attributes: [
                .font: NSFont.systemFont(ofSize: size, weight: .medium), .foregroundColor: ink])
            text.draw(at: CGPoint(x: box.midX - text.size().width / 2, y: box.midY - text.size().height / 2))
        }
        for part in surface.parts {
            let r = part.rect
            let box = CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
            if part.id == "wordmark" { draw("ModelPlan", box, P.brandSize, printInk) }
            if part.kind == .slider {
                let words = ["key-range-today", "key-range-7d", "key-range-30d"].map { id in
                    legends.first { $0.partId == id }?.text ?? ""
                }
                let width = box.width / CGFloat(words.count)
                for (i, word) in words.enumerated() {
                    draw(word, CGRect(x: box.minX + CGFloat(i)*width, y: box.minY, width: width, height: box.height),
                         P.keySize, i == range ? light : printInk)
                }
            }
            if part.lampStyle == .tier {
                let code = String(part.id.dropFirst("tier-lamp-".count)).uppercased()
                guard let level = TEEffortLevel(code: code) else { continue }
                let location = level.rawValue
                let label = box.offsetBy(dx: P.tierDX[location], dy: P.tierDY[location])
                draw(code, label, P.tierSize, printInk)
                if recommendedTier?.rawValue == code {
                    draw("★", label.offsetBy(dx: P.starOffset, dy: 0), P.tierSize, color(P.orange))
                }
            }
            guard let legend = legends.first(where: { $0.partId == part.id }) else { continue }
            let isPage = part.id.hasPrefix("key-page-")
            let ink = (isPage && !dark ? printInk : light).withAlphaComponent((disabled.contains(part.id) || legend.dimmed == true) ? P.dim : 1)
            if part.id.hasPrefix("key-sub-") {
                let hasBrand = legend.icon != nil || legend.detail != nil
                let numberInk = !hasBrand && legend.dimmed == true ? light.withAlphaComponent(P.emptyNumberOpacity) : light
                let opacity = legend.dimmed == true ? P.exhaustedBrandOpacity : 1
                draw(legend.text ?? "", box.offsetBy(dx: -P.numberOffset, dy: 0), P.numberSize, numberInk)
                let artwork = ["openai": "openai-white", "zai": "zai-white", "kimi": "kimi-white"]
                if let detail = legend.detail {
                    draw(detail, box.offsetBy(dx: P.numberOffset, dy: 0), P.keySize, light.withAlphaComponent(opacity))
                }
                if let icon = legend.icon, icon.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil,
                   let data = try? bundle?.resource(path: "assets/brands/" + (artwork[icon] ?? icon) + (icon == "antigravity" ? ".png" : ".svg")), let image = NSImage(data: data) {
                    let size = icon == "openai" ? P.iconSize * P.openAIImageScale : P.iconSize
                    image.draw(in: CGRect(x: box.maxX-P.iconInset-size, y: box.midY-size/2, width: size, height: size),
                               from: .zero, operation: .sourceOver, fraction: opacity, respectFlipped: true, hints: nil)
                }
            } else if part.id.hasPrefix("key-model-") {
                let display = box.insetBy(dx: P.displayInset, dy: P.displayInset)
                NSColor.black.withAlphaComponent(P.displayOpacity).setFill()
                NSBezierPath(roundedRect: display, xRadius: P.displayRadius, yRadius: P.displayRadius).fill()
                let lines = (legend.text ?? "").components(separatedBy: "\n")
                let name = lines.first ?? ""
                let suffix = lines.dropFirst().joined(separator: " ")
                let tier = (legend.recommended == true ? "★ " : "") + (legend.detail ?? "")
                let lower = [suffix, tier].filter { !$0.isEmpty }.joined(separator: " ")
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath(rect: display).addClip()
                draw(name, box.offsetBy(dx: 0, dy: lower.isEmpty ? 0 : -P.lineOffset), P.modelSize, ink)
                if !lower.isEmpty {
                    draw(lower, box.offsetBy(dx: 0, dy: P.lineOffset), P.modelSize, ink)
                }
                NSGraphicsContext.restoreGraphicsState()
            } else {
                let symbols = ["close": "chevron.up.to.line", "next": "chevron.down", "alert": "exclamationmark.square.fill",
                               "quota": "chart.bar.fill", "usage": "chart.bar.xaxis", "where": "arrow.triangle.branch",
                               "models": "chart.line.uptrend.xyaxis"]
                let symbol = legend.icon.flatMap { symbols[$0] }
                if let symbol, let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) {
                    let config = NSImage.SymbolConfiguration(pointSize: P.keySize, weight: .medium)
                        .applying(.init(paletteColors: [ink]))
                    let rect = CGRect(x: box.minX + P.iconInset, y: box.midY - P.iconSize/2,
                                      width: P.iconSize, height: P.iconSize)
                    image.withSymbolConfiguration(config)?.draw(in: rect, from: .zero, operation: .sourceOver,
                                                               fraction: 1, respectFlipped: true, hints: nil)
                }
                draw(legend.text ?? "", box.offsetBy(dx: symbol == nil ? 0 : P.iconSize/2, dy: 0), P.keySize, ink)
            }
        }
    }
}
