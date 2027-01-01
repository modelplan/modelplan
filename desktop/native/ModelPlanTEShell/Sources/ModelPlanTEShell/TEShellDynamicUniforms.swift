// SPDX-License-Identifier: MIT
import ModelPlanShellInterface

/// Joins the shared part IDs to the frozen scene geometry used by the shader.
struct TEShellDynamicUniforms {
  static let lampSlots = 24
  static let lampInk: [Float] = {
    typealias I = TEDesignParams.LampInk
    let glow = I.radii + I.orangeFar + I.orangeNear + I.whiteFar + I.whiteNear
    let silver = I.Silver.grey + I.Silver.dark + I.Silver.light + I.Silver.model + I.Silver.tier
    let black = I.Black.grey + I.Black.dark + I.Black.light + I.Black.model + I.Black.tier
    let raster = I.rasterKnots + I.orangeRaster + I.whiteRaster + I.coreRaster
    let tierGeometry = I.tierLitGeometry + I.tierShadeRadii + I.tierShadeCoverage
    let pointer = TEDesignParams.DeckPrint.white + [0.0]
    let tierFinish = I.tierSilverOff + I.tierBlackOff + I.tierEdges + pointer
    let lenses = I.barEdges + I.keyLens + I.silverSeat + I.seatFalloff + I.orangeCore + I.orangeRamp
    let grooves = I.barGroove + I.barShade + I.dotGroove + I.dotShade + I.dotSlope
    let silverGlow = I.silverWarm + I.silverOrange + I.silverGlow
    let silverLens = I.silverLens + I.silverEdge + I.silverMiddle + I.silverStrength + I.silverLength
    let existing = glow + silver + black + I.tierOrange + I.tierWhite + raster + tierGeometry + tierFinish
    return (existing + lenses + grooves + silverGlow + silverLens).map(Float.init)
  }()


  var overrides: [String: [Double]] = [:]
  var overlay: [Float] = Array(repeating: 0, count: 8 + 8 * lampSlots)

  init(scene: TEShellScene, frame: TEShellAnimator.Frame, layout: TELayout.Surface?, dpr: Double,
       lamp: TEDeckLight.Lamp = .rest) {
    if let moved = lamp.uniform(over: scene.uniforms["uRecLamp"]) { overrides["uRecLamp"] = moved }
    if let launch = frame.launch {
      overrides["uTurn"] = [launch.turn, launch.print, launch.button ? 1 : 0, 1 - (launch.fade ?? 1)]
      overrides["uArcs"] = [launch.arcs, launch.arcs, launch.arcs]
    }
    // The white line belongs to the physical knob, even before the page has a model.
    let angle = frame.knobAngle ?? 0
    if (frame.knobAngle != nil || layout?.parts.contains(where: { $0.kind == .knob }) == true),
       angle.isFinite, var knob = scene.uniforms["uKnob"], knob.count == 4 {
      knob[2] = angle * .pi / 180
      overrides["uKnob"] = knob
      overlay[2] = 1
    }
    guard let layout else { return }
    let parts = layout.parts
    let byID = Dictionary(uniqueKeysWithValues: parts.map { ($0.id, $0) })
    let boxes = scene.uniforms["uB"] ?? []
    if var knob = overrides["uKnob"] ?? scene.uniforms["uKnob"], knob.count == 4,
       let depth = frame.pressDepth["knob"] {
      knob[3] = depth
      overrides["uKnob"] = knob
    }
    if var profiles = scene.uniforms["uBP"], profiles.count >= 4 {
      func profileIndex(_ id: String) -> Int? {
        guard let part = byID[id], part.kind == .key else { return nil }
        return stride(from: 0, to: min(boxes.count, profiles.count) - 3, by: 4).first(where: {
          boxes[$0] == part.rect.x && boxes[$0+1] == part.rect.y &&
          boxes[$0+2] == part.rect.w && boxes[$0+3] == part.rect.h
        })
      }
      for (id, depth) in frame.pressDepth {
        guard let key = profileIndex(id) else { continue }
        profiles[key + 3] = depth
      }
      // A key without a model takes the face material of the page key that cannot be pressed: grey face, shallow
      // hole edge, and no screen window (the window belongs to the model material alone).
      if let page = profileIndex("key-next") {
        for id in frame.blankKeys where id.hasPrefix("key-model-") {
          if let key = profileIndex(id) {
            profiles[key + 2] = profiles[page + 2]
            profiles[key + 3] = 0
          }
        }
      }
      overrides["uBP"] = profiles
    }
    if let position = frame.leverPosition, position.isFinite, let track = byID["range-lever"]?.rect,
       let settled = scene.uniforms["uThumb"], settled.count == 4, settled[2] > 0 {
      var moved = settled
      // The gaps are the same size as the leading and trailing inset in the frozen slider slot.
      let inset = (track.w - 3 * settled[2]) / 2
      let x = track.x + inset + min(2, max(0, position)) * settled[2]
      moved[0] = (x * dpr).rounded() / dpr
      if var caps = overrides["uB"] ?? scene.uniforms["uB"],
         let offset = stride(from: 0, to: caps.count - 3, by: 4).first(where: { caps[$0..<$0+4].elementsEqual(settled) }) {
        caps.replaceSubrange(offset..<offset+4, with: moved)
        overrides["uB"] = caps
        overrides["uThumb"] = moved
      }
    }
    if let id = frame.focus, !frame.blankKeys.contains(id), let part = byID[id] {
      let r = part.rect
      let inset: Float = part.kind == .knob ? 3 : part.kind == .slider ? 1 : 2
      let darkFinish = scene.uniforms["uNight"]?.first == 1
      let lightInk = part.kind == .lcd || part.section == "subscriptions" || part.section == "header"
        || (darkFinish && part.kind != .key)
      overlay[1] = lightInk ? -inset : inset
      overlay[3] = part.kind == .knob ? Float(r.w / 2) : 4
      overlay.replaceSubrange(4..<8, with: [r.x, r.y, r.w, r.h].map(Float.init))
    }
    let lamps = parts.filter { part in
      part.kind == .lamp && !frame.blankKeys.contains(part.parent ?? part.id)
        && (frame.visibleLamps?.contains(part.id) ?? true)
    }.prefix(Self.lampSlots)
    overlay[0] = Float(lamps.count)
    for (index, part) in lamps.enumerated() {
      let rect = part.rect, lamp = frame.lamps[part.id]
      let parent = part.parent ?? part.id
      let style: Float
      if part.lampStyle == .tier {
        style = 4
      } else if parent.hasPrefix("key-sub-") {
        style = 1
      } else if parent.hasPrefix("key-page-") {
        style = parent == "key-page-models" ? 5 : 2
      } else {
        style = parent.hasPrefix("key-model-") ? 3 : 0
      }
      let opacity = frame.disabledLampParents.contains(parent) || frame.disabledLampParents.contains(part.id)
        ? TEDesignParams.LampInk.disabledOpacity : 1
      // The tier lamps go and come with the print of the scale.
      let print = style == 4 ? frame.launch?.print ?? 1 : 1
      let start = 8 + index * 8
      // Page lamps use the key top as their origin. The split bar carries its lower level in place of a radius.
      var x = rect.x + rect.w / 2, y = rect.y + rect.h / 2, radius = min(rect.w, rect.h) / 2
      if let key = byID[parent]?.rect, style != 4 {
        x = key.x + TEDesignParams.LampInk.keyAxis
        y = key.y + (style == 2 || style == 5 ? 0 : TEDesignParams.LampInk.dotY)
        if style == 5 { radius = frame.modelsLower }
      }
      overlay.replaceSubrange(start..<start+8, with: [
        Float(x), Float(y), Float(radius), style,
        Self.color(lamp?.core), Self.color(lamp?.glowColor), Float(lamp?.glowOpacity ?? 0), Float(opacity * print * (lamp?.opacity ?? 1)),
      ])
    }
  }

  static func color(_ color: TEShellAnimator.LampColor?) -> Float {
    switch color {
    case .orange: return 1
    case .white: return 2
    case nil: return 0
    }
  }
}
