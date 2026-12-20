// SPDX-License-Identifier: MIT
// Packs a prototype scene (the uniform values the D26 WebGL2 layer draws with) into the Metal uniform block.
// Every light, shadow and finish value is a scene parameter: a new prototype material block drops in as a new scene file.

/// One slot in `TEUniforms` (TEShellVisuals.swift in desktop/official-visuals/te-shell): the float4 index and first component a prototype uniform lands in.
struct TEUniformSlot {
  let slot: Int
  let component: Int
  /// Floats per array element in the prototype (vec3 arrays are padded to float4 here).
  let stride: Int
  let count: Int
}

enum TEShellUniforms {
  static let scalarSlots = 18
  static let colorSlots = 16
  static let partSlots = 24
  /// Total float4 slots: 18 scalar groups, 16 colours, 4 x 24 parts.
  static let slotCount = scalarSlots + colorSlots + 4 * partSlots
  static let byteCount = slotCount * 16

  static let layout: [String: TEUniformSlot] = {
    var m: [String: TEUniformSlot] = [:]
    func s(_ name: String, _ slot: Int, _ comp: Int, _ n: Int = 1) { m[name] = TEUniformSlot(slot: slot, component: comp, stride: n, count: 1) }
    s("uCanvas", 0, 0, 2); s("uDpr", 0, 2); s("uRecK", 0, 3)
    s("uOrigin", 1, 0, 2); s("uDevice", 1, 2, 2)
    s("uPlateR", 2, 0); s("uPlateRR", 2, 1); s("uKPF", 2, 2); s("uNight", 2, 3)
    s("uNB", 3, 0); s("uNW", 3, 1); s("uFlat", 3, 2); s("uMxFlush", 3, 3)
    s("uCalib", 4, 0); s("uPlateOyn", 4, 1); s("uDebugGrain", 4, 2); s("uGrain", 4, 3)
    s("uFinish820", 5, 0, 3); s("uGrainAmt", 5, 3)
    s("uRecLamp", 6, 0, 3); s("uRecPlate", 7, 0, 3); s("uPlateTop", 8, 0, 3)
    s("uPlateGrain", 9, 0); s("uPlateLift", 9, 1); s("uRigK", 9, 2); s("uPlateOff", 9, 3)
    s("uSheen", 10, 0); s("uSheenW", 10, 1); s("uChamfer", 10, 2); s("uDish", 10, 3)
    s("uSheenDir", 11, 0, 2); s("uSheenAt", 11, 2, 2)
    s("uKnob", 12, 0, 4); s("uThumb", 13, 0, 4)
    s("uCapCrown", 14, 0); s("uCapGloss", 14, 1); s("uCapRough", 14, 2); s("uRecKeyShadow", 14, 3)
    s("uWin", 15, 0, 4)
    s("uWinR", 16, 0); s("uDishR", 16, 1); s("uCompactPlate", 16, 2)
    s("uMetal", 17, 0, 4)
    m["uCol"] = TEUniformSlot(slot: scalarSlots, component: 0, stride: 3, count: colorSlots)
    m["uB"] = TEUniformSlot(slot: scalarSlots + colorSlots, component: 0, stride: 4, count: partSlots)
    m["uBP"] = TEUniformSlot(slot: scalarSlots + colorSlots + partSlots, component: 0, stride: 4, count: partSlots)
    m["uW"] = TEUniformSlot(slot: scalarSlots + colorSlots + 2 * partSlots, component: 0, stride: 4, count: partSlots)
    m["uWP"] = TEUniformSlot(slot: scalarSlots + colorSlots + 3 * partSlots, component: 0, stride: 4, count: partSlots)
    return m
  }()

  /// Uniforms the prototype sets that the recorder-studio path (uRec == 1, the only path D26 draws) never reads.
  static let unread: Set<String> = ["uRec", "uOyn", "uLcdEdge", "uWallW", "uCapSag", "uCapPower", "uSag", "uThumbElev"]

  /// Uniforms the shader reads that the prototype leaves at zero, so a captured scene does not name them.
  static let unset: Set<String> = ["uCapCrown", "uDish", "uDishR", "uRecKeyShadow", "uCompactPlate"]

  /// Packs scene uniforms (prototype name -> values) into slotCount float4s. Unknown names are an error, so a new
  /// prototype parameter can never be dropped silently.
  static func pack(_ uniforms: [String: [Double]], overrides: [String: [Double]] = [:]) throws -> [Float] {
    var out = [Float](repeating: 0, count: slotCount * 4)
    for (name, raw) in uniforms.merging(overrides, uniquingKeysWith: { _, new in new }) {
      guard let l = layout[name] else {
        if unread.contains(name) { continue }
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
