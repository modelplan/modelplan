// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface

/// Samples the native shell's animation state at the renderer's clock.
public final class TEShellAnimator {
  public enum LampColor: Equatable, Sendable {
    case orange, white
  }

  public struct LampFrame: Equatable, Sendable {
    public let core: LampColor?
    public let glowColor: LampColor
    public let glowOpacity: Double
    /// The whole lamp's opacity: below 1 only while a running lamp breathes.
    public var opacity: Double = 1
  }

  public struct Frame: Equatable, Sendable {
    public let lamps: [String: LampFrame]
    public let pressDepth: [String: Double]
    public let knobAngle: Double?
    public let leverPosition: Double?
    public let focus: String?
    public let visibleLamps: Set<String>?
    public let disabledLampParents: Set<String>
    /// Model keys with no model behind them: drawn as the blank disabled face, without screen window or lamp.
    public var blankKeys: Set<String> = []

    public static let rest = Frame(lamps: [:], pressDepth: [:], knobAngle: nil, leverPosition: nil, focus: nil,
                                  visibleLamps: nil, disabledLampParents: [])
  }

  private struct Stroke {
    let from: Double
    let pressed: Bool
    let startMs: Double
    let durationMs: Double
    let seatCurve: Double

    func depth(at nowMs: Double) -> Double {
      let t = min(1, max(0, (nowMs - startMs) / durationMs))
      let r = 1 - t
      let f = pressed ? 1 - r * r * r : 1 - r * r * (1 - seatCurve * t)
      return max(0, from + ((pressed ? 1 : 0) - from) * f)
    }

    func hasEnded(at nowMs: Double) -> Bool { nowMs - startMs >= durationMs }
  }

  private static let pressProfiles: [TEPressKind: [Double]] = [
    .grey: TEDesignParams.Tok26.Press.grey, .dark: TEDesignParams.Tok26.Press.dark,
    .light: TEDesignParams.Tok26.Press.light, .model: TEDesignParams.Tok26.Press.model,
    .knob: TEDesignParams.Tok26.Press.knob,
  ]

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

  /// The web lamp's `te-breathe` keyframes (1 → 0.35 at 60 % → 1 over 4 s, one curve per segment), the same
  /// cycle as the widget's `TEWidgetActivityLamp`.
  private static let breathCurve = TECubicBezier(0.45, 0, 0.55, 1)

  private static func breathOpacity(at seconds: Double) -> Double {
    let phase = seconds.truncatingRemainder(dividingBy: 4)
    let progress = phase <= 2.4 ? phase / 2.4 : (4 - phase) / 1.6
    return 1 - 0.65 * breathCurve.value(progress)
  }

  private let clock: TEControlClock
  /// Unix time, so the Deck, Glance and widget lamps share one phase.
  private let wallSeconds: () -> Double
  private var breathing: Set<String> = []
  private var litLamps: [String: LampColor] = [:]
  private var glows: [String: Glow] = [:]
  private var lastFrame = Frame.rest
  private var pressed: [String: TEPressKind] = [:]
  private var strokes: [String: Stroke] = [:]
  private var knobAngle: Double?
  private var leverPosition: Double?
  private var focus: String?
  private var visibleLamps: Set<String>?
  private var disabledLampParents: Set<String> = []
  private var blankKeys: Set<String> = []

  public var reduceMotion = false {
    didSet {
      if reduceMotion {
        glows.removeAll()
        strokes.removeAll()
      }
    }
  }

  public init(clock: TEControlClock, wallSeconds: @escaping () -> Double = { Date().timeIntervalSince1970 }) {
    self.clock = clock
    self.wallSeconds = wallSeconds
  }

  /// Applies the authoritative lit lamps. A replaced core disappears on this frame and its glow can linger.
  public func setLamps(_ lamps: [String: LampColor]) {
    visibleLamps = nil
    disabledLampParents = []
    blankKeys = []
    breathing = []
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

  /// An explicit off entry keeps the lens visible. Omitted lamps belong to empty slots.
  public func setHardwareLamps(_ lamps: [HardwareLamp], disabled: Set<String>, blank: Set<String> = []) {
    let emptyLamps = Set(blank.map { $0 + "-lamp" })
    let visible = Set(lamps.map(\.partId)).subtracting(emptyLamps)
    var colors: [String: LampColor] = [:]
    for lamp in lamps where visible.contains(lamp.partId) {
      switch lamp.state {
      case .orange: colors[lamp.partId] = .orange
      case .white: colors[lamp.partId] = .white
      case .off: colors.removeValue(forKey: lamp.partId)
      }
    }
    setLamps(colors)
    visibleLamps = visible
    disabledLampParents = disabled
    blankKeys = blank
    breathing = Set(lamps.filter { $0.breathing == true && colors[$0.partId] != nil }.map(\.partId))
    for id in blank {
      pressed.removeValue(forKey: id)
      strokes.removeValue(forKey: id)
    }
    glows = glows.filter { visible.contains($0.key) }
  }

  /// The control machines own the knob and lever trajectories. Pass their current samples here.
  public func setControls(pressed keys: [String: TEPressKind], knobAngle: Double?, leverPosition: Double?, focus: String?) {
    let nowMs = clock.nowMs
    for id in Set(pressed.keys).union(keys.keys) where (pressed[id] == nil) != (keys[id] == nil) {
      let down = keys[id] != nil
      let from = strokes[id]?.depth(at: nowMs) ?? (pressed[id] != nil ? 1 : 0)
      guard !reduceMotion, from != (down ? 1 : 0),
            let kind = keys[id] ?? pressed[id], let profile = Self.pressProfiles[kind] else {
        strokes.removeValue(forKey: id)
        continue
      }
      strokes[id] = Stroke(from: from, pressed: down, startMs: nowMs,
                           durationMs: profile[down ? 0 : 1], seatCurve: profile[2])
    }
    pressed = keys
    self.knobAngle = knobAngle
    self.leverPosition = leverPosition
    self.focus = focus
  }

  /// A running lamp keeps the shell drawing until it stops running; the host pauses this while unseen.
  public var isBreathing: Bool { !reduceMotion && !breathing.isEmpty }

  /// A press, seat or glow transition that ends by itself.
  public var isAnimating: Bool {
    let nowMs = clock.nowMs
    return glows.values.contains { !$0.hasEnded(at: nowMs) }
        || strokes.values.contains { !$0.hasEnded(at: nowMs) }
  }

  /// A nil result leaves a paused drawable idle.
  public func nextFrame() -> Frame? {
    let nowMs = clock.nowMs
    strokes = strokes.filter { !$0.value.hasEnded(at: nowMs) }
    var depth = pressed.mapValues { _ in 1.0 }
    for (id, stroke) in strokes {
      depth[id] = stroke.depth(at: nowMs)
    }
    let frame = Frame(lamps: sampleLamps(at: nowMs), pressDepth: depth,
                      knobAngle: knobAngle, leverPosition: leverPosition, focus: focus,
                      visibleLamps: visibleLamps, disabledLampParents: disabledLampParents,
                      blankKeys: blankKeys)
    guard frame != lastFrame else { return nil }
    lastFrame = frame
    return frame
  }

  private func sampleLamps(at nowMs: Double) -> [String: LampFrame] {
    glows = glows.filter { !$0.value.hasEnded(at: nowMs) }
    var frame = litLamps.mapValues { LampFrame(core: $0, glowColor: $0, glowOpacity: 1) }
    for (id, glow) in glows {
      frame[id] = LampFrame(core: litLamps[id], glowColor: glow.color, glowOpacity: glow.opacity(at: nowMs))
    }
    if !reduceMotion, !breathing.isEmpty {
      let opacity = Self.breathOpacity(at: wallSeconds())
      for id in breathing { frame[id]?.opacity = opacity }
    }
    return frame
  }
}
