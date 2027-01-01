// SPDX-License-Identifier: MIT
// Packs the captured geometry and generated finish into the Metal uniform block.

/// One slot in `TEUniforms` (TEShellVisuals.swift in desktop/official-visuals/te-shell): the float4 index and first component a prototype uniform lands in.
struct TEUniformSlot {
  let slot: Int
  let component: Int
  /// Floats per array element in the prototype (vec3 arrays are padded to float4 here).
  let stride: Int
  let count: Int
}

enum TEShellUniforms {
  static let scalarSlots = 9
  static let colorSlots = 40
  static let partSlots = 24
  /// The knob's change to the launch button: travel, print, face, veil, then the three lamp levels.
  static let turnSlots = 2
  /// Total float4 slots: scalar groups, RGB colours, 4 x 24 parts, the change of the knob.
  static let slotCount = scalarSlots + colorSlots + 4 * partSlots + turnSlots
  static let byteCount = slotCount * 16

  static let layout: [String: TEUniformSlot] = {
    var m: [String: TEUniformSlot] = [:]
    func s(_ name: String, _ slot: Int, _ comp: Int, _ n: Int = 1) { m[name] = TEUniformSlot(slot: slot, component: comp, stride: n, count: 1) }
    s("uCanvas", 0, 0, 2); s("uDpr", 0, 2); s("uRecK", 0, 3)
    s("uOrigin", 1, 0, 2); s("uDevice", 1, 2, 2)
    s("uPlateR", 2, 0); s("uNight", 2, 1); s("uNB", 2, 2); s("uNW", 2, 3)
    s("uDock", 3, 0, 2); s("uMxFlush", 3, 2); s("uWinR", 3, 3)
    s("uRecLamp", 4, 0, 3); s("uLight", 5, 0, 2)
    s("uTrackLineOn", 5, 2)
    s("uKnob", 6, 0, 4); s("uThumb", 7, 0, 4); s("uWin", 8, 0, 4)
    let colors = [
      "uCapTop", "uCapBottom", "uCapLit", "uCapShade", "uTop",
      "uMiddle", "uBottom", "uCutLit", "uCutShade", "uRim",
      "uLip", "uSeamLight", "uSeamDark", "uBlankSeam", "uLightTop",
      "uLightBottom", "uLightLit", "uLightShade", "uGreyTop", "uGreyBottom",
      "uGreyLit", "uGreyShade", "uBlackTop", "uBlackBottom", "uBlackLit",
      "uBlackShade", "uBlankTop", "uBlankBottom", "uTrackTop", "uTrackBottom",
      "uTrackEdge", "uRingTop", "uRingBottom", "uRingSeam", "uTick",
      "uCapSeam", "uGlass", "uSeal", "uModelGlass", "uTrackLine",
    ]
    for (index, name) in colors.enumerated() { s(name, scalarSlots + index, 0, 3) }
    m["uB"] = TEUniformSlot(slot: scalarSlots + colorSlots, component: 0, stride: 4, count: partSlots)
    m["uBP"] = TEUniformSlot(slot: scalarSlots + colorSlots + partSlots, component: 0, stride: 4, count: partSlots)
    m["uW"] = TEUniformSlot(slot: scalarSlots + colorSlots + 2 * partSlots, component: 0, stride: 4, count: partSlots)
    m["uWP"] = TEUniformSlot(slot: scalarSlots + colorSlots + 3 * partSlots, component: 0, stride: 4, count: partSlots)
    s("uTurn", scalarSlots + colorSlots + 4 * partSlots, 0, 4)
    s("uArcs", scalarSlots + colorSlots + 4 * partSlots + 1, 0, 3)
    return m
  }()

  static let unset: Set<String> = ["uDock", "uTrackLineOn", "uTurn", "uArcs"]
  /// The resting knob with its full print.
  static let restingTurn: [Double] = [0, 1, 0, 0]

  /// Packs scene uniforms (prototype name -> values) into slotCount float4s. Unknown names are an error, so a new
  /// prototype parameter can never be dropped silently.
  static func pack(_ uniforms: [String: [Double]], overrides: [String: [Double]] = [:]) throws -> [Float] {
    var out = [Float](repeating: 0, count: slotCount * 4)
    if let turn = layout["uTurn"] {
      for (i, v) in restingTurn.enumerated() { out[turn.slot * 4 + i] = Float(v) }
    }
    for (name, raw) in uniforms.merging(overrides, uniquingKeysWith: { _, new in new }) {
      guard let l = layout[name] else {
        throw TEShellError.unknownUniform(name)
      }
      if l.count == 1 {
        for (i, v) in raw.prefix(l.stride).enumerated() { out[l.slot * 4 + l.component + i] = Float(v) }
      } else {
        for e in 0..<min(l.count, raw.count / l.stride) {
          for c in 0..<l.stride { out[(l.slot + e) * 4 + c] = Float(raw[e * l.stride + c]) }
        }
      }
    }
    return out
  }
}
