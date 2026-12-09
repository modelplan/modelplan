// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
import CoreGraphics
import Foundation
import ModelPlanDock

/// Translates the accepted geometry and checked resource names into the generic
/// renderer's data-only skin. All coordinates remain in study space.
public enum T2DockSkin {
    /// D660 (supersedes D47's 0.27): the vendor mark's box is 0.37 of the dial diameter, as in the study prototype
    /// (prototype-rocket.css: 45% x 82% of the face). Marks are further balanced by `DockMarkOpticalScale` (D660a).
    public static let glyphBoxFraction: CGFloat = 0.37
    public static func make(geometry g: T2Geometry, rows: [DockInstrumentReading], showsPercentages: Bool, zaiMarkEnabled: Bool = false) throws -> DockInstrumentSkin {
        let d = g.input.diameter, unit = d / 52
        let bounds = g.outline.reduce(CGRect.null) { $0.union(CGRect(origin: $1, size: .zero)) }
            .union(g.ignitionBounds.insetBy(dx: -4 * unit, dy: -4 * unit)).integral
        guard !bounds.isNull, !bounds.isEmpty else { throw T2Geometry.InputError.invalidGeometry }
        func rect(_ r: CGRect) -> [[CGFloat]] { [[r.minX, r.minY], [r.width, r.height]] }
        func box(_ p: CGPoint, _ w: CGFloat, _ h: CGFloat) -> CGRect { CGRect(x: p.x-w/2,y:p.y-h/2,width:w,height:h) }
        let names = ["a1-01-bell-wall", "a1-03-deep-centre", "a1-02-throat-lip", "a1-04-exit-lip"]
        let sourceSize = d <= 44 ? 44 : 52
        let layers = names.map { "\($0)-\(sourceSize)px@3x.webp" }
        let available = Dictionary(uniqueKeysWithValues: rows.map { ($0.subscriptionID, $0) })
        var logos = ["openai":"logo-openai", "claude":"logo-claude", "cursor":"logo-cursor", "copilot":"logo-copilot", "kimi":"logo-kimi", "deepseek":"logo-deepseek", "opencode":"logo-opencode-outline",
                     "gemini":"logo-gemini", "grok":"logo-grok", "x":"logo-x", "qwen":"logo-qwen", "minimax":"logo-minimax", "xiaomi":"logo-xiaomi",
                     "kiro":"logo-kiro", "amp":"logo-amp", "antigravity":"logo-antigravity", "droid":"logo-droid",
                     "zhipu":"logo-zhipu", "glm":"logo-zhipu", "zai":"logo-zhipu"]
        if zaiMarkEnabled { for key in ["zhipu", "glm", "zai"] { logos[key] = "logo-zai-white" } }
        let outerWidth = d * 0.058, innerWidth = d * 0.031
        // workbench-engine.js draws the 52-point nozzle before CSS zoom.
        let outerRadius = d/2 - unit - outerWidth/2
        let innerRadius = outerRadius - outerWidth/2 - 2*unit - innerWidth/2
        let singleWindowRadius = outerRadius - outerWidth/2 - unit
        let dualWindowRadius = innerRadius - innerWidth/2 - unit
        let minimumArc = 1.0/60.0 + Double((d*0.014/2) / (2 * CGFloat.pi * outerRadius))
        // dock-view renders the source nozzle at 52 and scales it as a unit.
        let clockRadius = (52.0/2 + 2.2) * unit
        let clockDots = max(24, Int((2 * CGFloat.pi * (52.0/2 + 2.2) / 4.8).rounded()))
        // nozzle-art.js: openThroat(52), then zoom as a unit with the nozzle.
        // D660 (supersedes D47's 0.27 D): the logo box is 0.37 D, so its corner sets the throat; the throat stays inside the dual-window case.
        let glyphCorner = glyphBoxFraction * 100.0 * sqrt(2.0) / 2.0
        let outlineAndGap = (1.25 + 3.0) * 100.0 / 52.0
        let sourceThroatRadius = (glyphCorner + outlineAndGap) * 52.0 / 100.0
        let throatRadius = min(CGFloat(sourceThroatRadius) * unit, max(0, dualWindowRadius - 0.4 * unit))
        let throatAlphas = (0...64).map { index -> Double in
            let position = Double(index) / 64
            let weight = pow(1 - position * position, 2)
            let alpha = 1 - (1 - 0.9 * weight) * exp(-4.078 * weight)
            return (alpha * 10_000_000).rounded() / 10_000_000
        }
        var stations = [[String: Any]]()
        for station in g.stations {
            var recipe: [String: Any] = [
                "centre": [station.centre.x, station.centre.y], "diameter": d,
                "logicalPoints": Int(d), "readout": rect(box(station.readoutCentre, 56*unit, 16*unit)),
                "eventRect": rect(box(showsPercentages && !station.isOverflow ? CGPoint(x:station.readoutCentre.x+22*unit,y:station.readoutCentre.y) : CGPoint(x:station.centre.x+d*0.25,y:station.centre.y-d*0.433013), 12*unit, 12*unit)),
                "glyphRect": rect(box(station.centre, d*glyphBoxFraction, d*glyphBoxFraction)), "layers": layers, "glyphs": logos,
                "outer": ["radius":outerRadius,"width":outerWidth,"minimumVisibleFraction":minimumArc,"opacity":1.0,"trackOpacity":1.0],
                "inner": ["radius":innerRadius,"width":innerWidth,"minimumVisibleFraction":1.0/60,"opacity":0.85,"trackOpacity":0.65],
                "clock": ["radius":clockRadius,"dotRadius":0.65*unit,"backWidth":1.5*unit,"positions":clockDots,"pixelSnap":true], // D167: 1x dots snap to device pixels; palette "clock" is white 80% (cockpit --time-dot-on), ≥3.5:1 on the 55% backing over any wallpaper
                "notchWidth":d*0.014,"caseInnerRadius":max(0,dualWindowRadius),
                "singleWindowCaseInnerRadius":max(0,singleWindowRadius),
                "radialOverlay":["radius":throatRadius,"alphas":throatAlphas],
                "showsReadout":showsPercentages, "fallbackVendorName":true,
                "eventSolidDiameter":5*unit, "eventHollowDiameter":6*unit, "eventStrokeWidth":1.2*unit,
                "eventBackdropKey":"eventBackdrop", "eventOutlineKey":"eventOutline", "eventSolidOutlineWidth":unit
            ]
            if let id=station.subscription?.id, let reading=available[id] {
                recipe["subscriptionID"] = id
                if let alias=reading.alias, !alias.isEmpty { recipe["aliasRect"] = rect(box(CGPoint(x:station.readoutCentre.x,y:station.readoutCentre.y-12*unit),56*unit,12*unit)) }
            } else if station.isOverflow { recipe["overflowCount"] = g.overflow.count; recipe["overflowNoticeKey"] = "__t2_overflow_notice__" }
            else if station.isEmpty {
                // G3-136 (owner 11-18, WP-15): nothing to read yet is an empty ring on the same nozzle backdrop with the
                // menu-bar rocket in the centre (the renderer's `emptyMark`); never a "?". The empty label and the style
                // keep marking this station as the empty one (hit area, Settings action, accessibility).
                recipe["placeholderLabel"] = ""
                recipe["emptyRing"] = true
                recipe["placeholderText"] = ["fontResource":"font-jetbrains-mono", "size":16, "weight":400]
                recipe["placeholderStyle"] = ["fillKey":"emptyFill", "strokeKey":"emptyStroke", "textKey":"emptyText", "strokeWidth":1, "dash":[3,3]]
            }
            stations.append(recipe)
        }
        let button = g.button, guardSize=34*unit
        let fixed: [[String: Any]] = [
            ["resource":"a5-outer-contact-shadow-56x56@3x.png", "rect":rect(box(button,guardSize*56/52,guardSize*56/52)), "opacity":0.30],
            ["resource":"a5-cap-night-idle-44x44@3x.png", "rect":rect(box(button,guardSize*44/52,guardSize*44/52))],
            ["resource":"a5-inner-contact-shadow-52x52@3x.png", "rect":rect(box(button,guardSize,guardSize)), "opacity":0.33],
            ["resource":"a5-recessed-guard-52x52@3x.png", "rect":rect(box(button,guardSize,guardSize))]
        ]
        func ink(_ r: Double,_ g: Double,_ b: Double,_ a: Double=1) -> [String:Double] { ["r":r/255,"g":g/255,"b":b/255,"a":a] }
        let palette: [String: [String: Double]] = ["body":ink(16,19,24),"case":ink(5,6,8),"track":ink(255,255,255,28/255),"notch":ink(14,17,22),"normal":ink(90,217,186),"warning":ink(234,193,123),"critical":ink(239,68,68),"unknown":ink(125,134,142),"clock":ink(255,255,255,0.8),"clockBack":ink(5,6,8,0.55),"text":ink(255,255,255),"lcdWhite":ink(233,237,240),"alias":ink(230,233,235),"noticeBlue":ink(159,210,255),"noticeAmber":ink(234,193,123),"noticeGreen":ink(52,199,89),"noticeWhite":ink(255,255,255),"eventBackdrop":ink(16,21,28),"eventOutline":ink(16,21,28,0.6),"emptyFill":ink(20,22,26,221/255),"emptyStroke":ink(255,255,255,0.2),"emptyText":ink(154,160,166),
            // D65 (owner 11-08, option B): a used-up window: dark red track, light red face, dimmed mark.
            "usedUpTrack":ink(156,52,39,0.95),"usedUpFace":ink(223,96,76,0.20),"usedUpMark":ink(11,15,19,0.45)]
        let text: [String: Any] = ["fontResource":"font-jetbrains-mono","size":13*unit,"weight":400]
        let alias: [String: Any] = ["useSystemUIFont":true,"size":10*unit,"weight":400]
        let object: [String: Any] = ["schemaVersion":1,"bounds":rect(bounds),"bodyPolygon":g.outline.map{[$0.x,$0.y]},"fixedLayers":fixed,"stations":stations,"palette":palette,"text":text,"aliasText":alias,"readoutPalette":["normal":"lcdWhite"]]
        return try JSONDecoder().decode(DockInstrumentSkin.self, from: JSONSerialization.data(withJSONObject: object))
    }
}
