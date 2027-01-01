// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import ModelPlanTEShellVisuals

public typealias TEKeyTravel = ModelPlanTEShellVisuals.TEKeyTravel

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
    /// Cross-fade level of the lower Models bar, independent of the steady upper bar.
    public var modelsLower: Double = 0
    /// The knob on its way to the launch button and the button itself; nil is the knob at rest.
    public var launch: TELaunchMotion.Frame?

    public static let rest = Frame(lamps: [:], pressDepth: [:], knobAngle: nil, leverPosition: nil, focus: nil,
                                  visibleLamps: nil, disabledLampParents: [])
  }

  private struct Stroke {
    let from: Double
    let pressed: Bool
    let startMs: Double
    let durationMs: Double
    let seatCurve: Double
    let physical: Bool

    func depth(at nowMs: Double) -> Double {
      if physical && !pressed { return from * TEKeyTravel.remaining(nowMs - startMs) }
      let t = min(1, max(0, (nowMs - startMs) / durationMs))
      if physical { return from + (1 - from) * t }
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

  public static func breathOpacity(at seconds: Double) -> Double {
    let phase = seconds.truncatingRemainder(dividingBy: 4)
    let progress = phase <= 2.4 ? phase / 2.4 : (4 - phase) / 1.6
    return 1 - 0.65 * breathCurve.value(progress)
  }

  // The live-window capture steps the same animator with a manual clock.
  var clock: TEControlClock
  /// Unix time, so the Deck, Glance and widget lamps share one phase.
  private let wallSeconds: () -> Double
  private var breathing: Set<String> = []
  private static let modelsLamp = "key-page-models-lamp"
  /// Restored from the Deck's saved hints. Resetting hints makes the next flat entry breathe again.
  public var models3DSeen = false
  private var in3D = false
  private var modelsStart: Double?
  private var modelsExit: Glow?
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
  private var launch = TELaunchMotion()
  /// The time of the last sampled frame. What still moves is judged from it, so the end of a change is always drawn.
  private var sampledMs = 0.0
  /// The arcs breathe between the levels of the finish.
  public var finish = TELaunchMotion.Finish.silver

  public var reduceMotion = false {
    didSet {
      if reduceMotion {
        modelsStart = nil
        modelsExit = nil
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
  public func setLamps(_ lamps: [String: LampColor], models3D: Bool = false) {
    visibleLamps = nil
    disabledLampParents = []
    blankKeys = []
    breathing = []
    let nowMs = clock.nowMs
    let wasOn = litLamps[Self.modelsLamp] != nil
    let isOn = lamps[Self.modelsLamp] != nil
    if wasOn && !isOn {
      let level = modelsLevel(at: nowMs)
      if !reduceMotion && level > 0 {
        modelsExit = Glow(color: .orange, from: level, to: 0, startMs: nowMs,
                          durationMs: TEDesignParams.Tok26.Lamp.off)
      }
      modelsStart = nil
    } else if isOn && models3D {
      models3DSeen = true
      modelsStart = nil
      modelsExit = nil
    } else if isOn && !wasOn {
      modelsExit = nil
      if !models3DSeen && !reduceMotion { modelsStart = nowMs }
    }
    in3D = isOn && models3D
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
    // Only the orange Models lamp uses an explicit steady request for both bars.
    let models3D = lamps.contains { $0.partId == Self.modelsLamp && $0.state == .orange && $0.breathing == false }
    setLamps(colors, models3D: models3D)
    visibleLamps = visible
    disabledLampParents = disabled
    blankKeys = blank
    breathing = Set(lamps.filter { $0.breathing == true && colors[$0.partId] != nil }.map(\.partId))
    breathing.remove(Self.modelsLamp)
    if !visible.contains(Self.modelsLamp) { modelsExit = nil }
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
      let physical = id == TEKeyTravel.pilot
      let duration = physical ? (down ? TEKeyTravel.downMs : TEKeyTravel.upMs) : profile[down ? 0 : 1]
      strokes[id] = Stroke(from: from, pressed: down, startMs: nowMs,
                           durationMs: duration, seatCurve: profile[2], physical: physical)
    }
    pressed = keys
    self.knobAngle = knobAngle
    self.leverPosition = leverPosition
    self.focus = focus
  }

  // MARK: the launch button (#4273)

  /// The face the knob has or is moving to.
  public var showsLaunchButton: Bool { launch.towardsButton }

  /// Turns to the button or back to the knob; a change on its way is reversed from its present depth. `animated` false
  /// puts the face there at once and drops a press that still waits (a new view, a cleared shell).
  public func setLaunchButton(_ button: Bool, animated: Bool = true) {
    let nowMs = clock.nowMs, ready = launch.isReady
    let unfinished = launch.isMoving(at: nowMs, reduced: reduceMotion) || launch.hasPress
    guard button != launch.towardsButton || (!animated && unfinished) else { return }
    if animated {
      launch = launch.reversed(at: nowMs, reduced: reduceMotion)
    } else {
      launch = button ? .standing(at: nowMs) : .init()
      if ready { launch.setReady(since: nowMs - TELaunchMotion.Tune.lampsOn) }
    }
  }

  /// The 3D picture can be launched. Until then the button stands dark.
  public func setLaunchReady(_ ready: Bool) {
    guard ready != launch.isReady else { return }
    launch.setReady(since: ready ? clock.nowMs : nil)
  }

  /// The cap was pressed. A press while it rises counts once it stands with its picture.
  public func pressLaunch() { launch = launch.capPressed(at: clock.nowMs) }

  /// True once for every press that counted.
  func takeLaunch() -> Bool { launch.takePress() }

  private func sampleLaunch(at nowMs: Double) -> TELaunchMotion.Frame? {
    launch = launch.settled(at: nowMs)
    sampledMs = nowMs
    return launch.isResting(at: nowMs, reduced: reduceMotion) ? nil : launch.frame(finish, at: nowMs, reduced: reduceMotion)
  }

  var isLaunchMoving: Bool { launch.isMoving(at: sampledMs, reduced: reduceMotion) }
  private var isLaunchBreathing: Bool { launch.isBreathing(at: sampledMs, reduced: reduceMotion) }

  private func modelsLevel(at nowMs: Double) -> Double {
    if in3D { return 1 }
    if let exit = modelsExit { return exit.opacity(at: nowMs) }
    guard let start = modelsStart else { return 0 }
    typealias B = TEDesignParams.LampInk.ModelsBreath
    let cycles = (nowMs - start) / B.periodMs
    guard cycles < B.cycles else { return 0 }
    return B.peak * (1 - cos(2 * .pi * cycles)) / 2
  }

  var isModelsBreathing: Bool {
    guard let start = modelsStart else { return false }
    typealias B = TEDesignParams.LampInk.ModelsBreath
    return clock.nowMs - start < B.periodMs * B.cycles
  }

  /// A running lamp keeps the shell drawing until it stops running; the host pauses this while unseen.
  public var isBreathing: Bool { !reduceMotion && (!breathing.isEmpty || isModelsBreathing || isLaunchBreathing) }

  /// A press, seat, glow or knob face transition that ends by itself.
  public var isAnimating: Bool {
    let nowMs = clock.nowMs
    return isLaunchMoving || glows.values.contains { !$0.hasEnded(at: nowMs) }
        || modelsExit?.hasEnded(at: nowMs) == false
        || strokes.values.contains { !$0.hasEnded(at: nowMs) }
  }

  /// A nil result leaves a paused drawable idle.
  public func nextFrame() -> Frame? {
    let nowMs = clock.nowMs
    strokes = strokes.filter { !$0.value.hasEnded(at: nowMs) }
    var depth = pressed.mapValues { _ in 1.0 }
    for (id, stroke) in strokes {
      let value = stroke.depth(at: nowMs)
      depth[id] = id == TEKeyTravel.pilot && value == 0 ? nil : value
    }
    let frame = Frame(lamps: sampleLamps(at: nowMs), pressDepth: depth,
                      knobAngle: knobAngle, leverPosition: leverPosition, focus: focus,
                      visibleLamps: visibleLamps, disabledLampParents: disabledLampParents,
                      blankKeys: blankKeys, modelsLower: modelsLevel(at: nowMs),
                      launch: sampleLaunch(at: nowMs))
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
