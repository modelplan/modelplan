// SPDX-License-Identifier: MIT
import Foundation

/// Samples the native shell's animation state at the renderer's clock.
public final class TEShellAnimator {
  public enum LampColor: Equatable, Sendable {
    case orange, white
  }

  public struct LampFrame: Equatable, Sendable {
    public let core: LampColor?
    public let glowColor: LampColor
    public let glowOpacity: Double
  }

  private struct Glow {
    let color: LampColor
    let from: Double
    let to: Double
    let startMs: Double
    let durationMs: Double

    func opacity(at nowMs: Double) -> Double {
      let fraction = min(1, max(0, (nowMs - startMs) / durationMs))
      let progress = to > from ? fraction : TEShellAnimator.glowExitCurve.value(fraction)
      return from + (to - from) * progress
    }

    func hasEnded(at nowMs: Double) -> Bool { nowMs - startMs >= durationMs }
  }

  private static let glowExitCurve: TECubicBezier = {
    let css = TEDesignParams.Tok26.Curve.out
    let prefix = "cubic-bezier("
    precondition(css.hasPrefix(prefix) && css.hasSuffix(")"), "Expected a cubic-bezier glow exit curve")
    let values = css.dropFirst(prefix.count).dropLast().split(separator: ",").compactMap {
      Double(String($0).trimmingCharacters(in: .whitespaces))
    }
    precondition(values.count == 4, "Expected four glow curve control points")
    return TECubicBezier(values[0], values[1], values[2], values[3])
  }()

  private let clock: TEControlClock
  private var litLamps: [String: LampColor] = [:]
  private var glows: [String: Glow] = [:]
  private var lastLampFrame: [String: LampFrame] = [:]

  public var reduceMotion = false {
    didSet {
      if reduceMotion { glows.removeAll() }
    }
  }

  public init(clock: TEControlClock) {
    self.clock = clock
  }

  /// Applies the authoritative lit lamps. A replaced core disappears on this frame and its glow can linger.
  public func setLamps(_ lamps: [String: LampColor]) {
    let nowMs = clock.nowMs
    for id in Set(litLamps.keys).union(lamps.keys) where litLamps[id] != lamps[id] {
      let oldColor = litLamps[id]
      let oldOpacity = glows[id]?.opacity(at: nowMs) ?? (oldColor == nil ? 0 : 1)
      let newOpacity: Double = lamps[id] == nil ? 0 : 1
      guard !reduceMotion, oldOpacity != newOpacity, let color = lamps[id] ?? oldColor else {
        glows.removeValue(forKey: id)
        continue
      }
      let time = newOpacity > oldOpacity ? TEDesignParams.Tok26.Lamp.on : TEDesignParams.Tok26.Lamp.off
      glows[id] = Glow(color: color, from: oldOpacity, to: newOpacity, startMs: nowMs, durationMs: time)
    }
    litLamps = lamps
  }

  /// Returns a new lamp frame only when it differs from the previous sample.
  public func nextLampFrame() -> [String: LampFrame]? {
    let nowMs = clock.nowMs
    glows = glows.filter { !$0.value.hasEnded(at: nowMs) }
    var frame = litLamps.mapValues { LampFrame(core: $0, glowColor: $0, glowOpacity: 1) }
    for (id, glow) in glows {
      frame[id] = LampFrame(core: litLamps[id], glowColor: glow.color, glowOpacity: glow.opacity(at: nowMs))
    }
    guard frame != lastLampFrame else { return nil }
    lastLampFrame = frame
    return frame
  }
}
