// SPDX-License-Identifier: MIT
import ModelPlanShellInterface

/// The knob sinks and rises as the launch button (#4273). Pure functions of the time that is passed in: the shell's
/// animator owns the state and the clock. `turn` is the one travel value of the shader: 0 knob, 0.5 everything at its
/// lowest, 1 button standing.
public struct TELaunchMotion: Equatable, Sendable {
  public struct Way: Equatable, Sendable {
    let down: Double, hold: Double, up: Double
    var total: Double { down + hold + up }
    /// The faces, and the small display with them, change in the middle of the hold.
    var exchange: Double { down + hold / 2 }
  }

  /// The approved table, in milliseconds.
  enum Tune {
    static let there = Way(down: 170, hold: 30, up: 220)
    static let back = Way(down: 120, hold: 20, up: 180)
    static let down = TECubicBezier(0.42, 0, 0.58, 1)
    static let up = TECubicBezier(0.33, 0, 0.4, 1)
    static let breathUp = 1600.0, breathDown = 2400.0
    static let breathCurve = TECubicBezier(0.42, 0, 0.58, 1)
    /// The arcs when the picture gets ready after the button stands.
    static let lampsOn = 120.0
    static let lampsOff = 80.0
    static let printOut = 70.0
    static let printIn = 230.0
    /// Reduce Motion: the first face out, then the second in.
    static let fadeSwap = 60.0
    static let fade = 150.0
  }

  public enum Finish: Sendable, Equatable, CaseIterable {
    case silver, black
    var levels: (low: Double, high: Double) { self == .silver ? (0.53, 0.88) : (0.46, 0.79) }
  }

  private struct Levels: Equatable, Sendable {
    var silver: Double, black: Double
    subscript(finish: Finish) -> Double { finish == .silver ? silver : black }
  }

  public struct Frame: Equatable, Sendable {
    public var turn: Double
    public var button: Bool
    /// Reduce Motion only: opacity of the visible face over the bare plate.
    public var fade: Double?
    /// Opacity of the pointer, ticks, tier letters, star and tier lamps.
    public var print: Double
    /// The level of the three arcs.
    public var arcs: Double
    public var display: HardwareLaunchDisplayState
  }

  public private(set) var towardsButton = false
  private var since = -1e9
  private var offset = 0.0
  private var fadeSince = -1e9
  private var reduced = false
  /// When the 3D picture got ready; infinity while it is not.
  private var readyAt = Double.infinity
  private var lampsFrom = 0.0
  private var held = false
  /// The time of a press that counted, until the animator reports it.
  private(set) var pressedAt: Double?
  private var initialLight: Levels?
  private var initialPrint: Double?

  public init() {}

  /// The button standing since long ago, for a view that opens on it.
  static func standing(at t: Double) -> TELaunchMotion {
    var state = TELaunchMotion()
    state.towardsButton = true
    state.since = t - Tune.there.total
    state.lampsFrom = t
    return state
  }

  // MARK: travel

  static func way(towardsButton: Bool) -> Way { towardsButton ? Tune.there : Tune.back }

  /// Share of the way after `ms`: 0 to 0.5 down, 0.5 on the seat, 0.5 to 1 up.
  static func share(_ way: Way, _ ms: Double) -> Double {
    if ms <= way.down { return 0.5 * Tune.down.value(ms / way.down) }
    if ms <= way.down + way.hold { return 0.5 }
    return 0.5 + 0.5 * Tune.up.value((ms - way.down - way.hold) / way.up)
  }

  /// The moment at which a way has a given share: where a reversal starts.
  static func moment(of wanted: Double, on way: Way) -> Double {
    if wanted <= 0 { return 0 }
    if wanted >= 1 { return way.total }
    var lo = 0.0, hi = way.total
    for _ in 0..<50 {
      let mid = (lo + hi) / 2
      if share(way, mid) < wanted { lo = mid } else { hi = mid }
    }
    return (lo + hi) / 2
  }

  private var way: Way { Self.way(towardsButton: towardsButton) }

  func turn(at t: Double) -> Double {
    let s = Self.share(way, t - since)
    return towardsButton ? s : 1 - s
  }

  var arrival: Double { reduced ? fadeSince + Tune.fade : since + way.total }

  private func showsButton(at t: Double) -> Bool {
    let elapsed = t - since
    return towardsButton ? elapsed >= Tune.there.exchange : elapsed < Tune.back.exchange
  }

  private func print(at t: Double) -> Double {
    let elapsed = t - since
    if !towardsButton {
      let from = initialPrint ?? 0
      let start = max(Tune.printIn, from != 0 ? offset : 0), end = Tune.back.total
      if start >= end { return 1 }
      return from + (1 - from) * Self.clamp((elapsed - start) / (end - start))
    }
    return (initialPrint ?? 1) * Self.clamp(1 - (elapsed - offset) / Tune.printOut)
  }

  // MARK: events

  /// The Models key turns the way round from the present depth. The halves of the hold show different faces, although
  /// their depth is the same.
  func reversed(at t: Double, reduced: Bool) -> TELaunchMotion {
    let now = settled(at: t)
    let turn = now.turn(at: t), there = !now.towardsButton, way = Self.way(towardsButton: there)
    var next = now
    next.offset = Self.moment(of: there ? turn : 1 - turn, on: way)
    if turn == 0.5 {
      let before = now.showsButton(at: t) == !there
      next.offset = before ? way.down : way.exchange
    }
    next.since = t - next.offset
    next.fadeSince = t
    if reduced {
      // Continue from the face that is visible, at its present opacity.
      let old = now.frame(.silver, at: t, reduced: true)
      let fade = old.fade ?? 1
      let outgoing = old.button == !there
      next.fadeSince -= outgoing ? Tune.fadeSwap * (1 - fade) : Tune.fadeSwap + (Tune.fade - Tune.fadeSwap) * fade
    }
    next.initialLight = Levels(silver: now.lampLevel(.silver, at: t), black: now.lampLevel(.black, at: t))
    next.initialPrint = now.print(at: t)
    next.towardsButton = there
    next.reduced = reduced
    next.held = false
    next.pressedAt = nil
    if there { next.lampsFrom = next.since + way.total }
    return next
  }

  /// A press of the cap. While the button rises the press waits; the standing button takes it at once, and the dark
  /// one, without its picture, does nothing. The button stays ready: a countdown and its cancel do not exist yet (#4126).
  func capPressed(at t: Double) -> TELaunchMotion {
    var now = settled(at: t)
    guard now.towardsButton else { return now }
    if t < now.arrival { now.held = true } else if t >= now.readyAt { now.pressedAt = t }
    return now
  }

  /// A press waits, or counted and is not reported yet.
  var hasPress: Bool { held || pressedAt != nil }

  /// True once for a press that counted.
  mutating func takePress() -> Bool {
    defer { pressedAt = nil }
    return pressedAt != nil
  }

  /// The 3D picture is ready since `t`, or not yet (nil).
  mutating func setReady(since t: Double?) { readyAt = t ?? .infinity }
  var isReady: Bool { readyAt.isFinite }

  /// A kept press counts once the button stands and its picture is ready.
  func settled(at t: Double) -> TELaunchMotion {
    let due = max(arrival, readyAt)
    guard held, t >= due else { return self }
    var next = self
    next.held = false
    next.pressedAt = due
    return next
  }

  // MARK: light

  static func breath(_ finish: Finish, _ ms: Double) -> Double {
    let (low, high) = finish.levels
    if ms <= 0 { return high }
    let p = ms.truncatingRemainder(dividingBy: Tune.breathUp + Tune.breathDown)
    return p < Tune.breathDown
      ? high + (low - high) * Tune.breathCurve.value(p / Tune.breathDown)
      : low + (high - low) * Tune.breathCurve.value((p - Tune.breathDown) / Tune.breathUp)
  }

  func lampLevel(_ finish: Finish, at t: Double) -> Double {
    guard showsButton(at: t), t >= readyAt else { return 0 }
    let elapsed = t - since, initial = initialLight?[finish] ?? 0
    if !towardsButton {
      let end = max(Tune.lampsOff, offset)
      if elapsed <= offset { return initial }
      return initial * Self.clamp((end - elapsed) / (end - offset))
    }
    if readyAt > arrival {
      return Self.clamp((t - readyAt) / Tune.lampsOn) * Self.breath(finish, t - readyAt - Tune.lampsOn)
    }
    let light = Self.clamp((2 * turn(at: t) - 1.2) / 0.8)
    if offset > 0, t < arrival {
      let start = Self.clamp((2 * turn(at: since + offset) - 1.2) / 0.8)
      return initial + (finish.levels.high - initial) * Self.clamp((light - start) / (1 - start))
    }
    return light * Self.breath(finish, t - lampsFrom)
  }

  // MARK: frame

  func frame(_ finish: Finish, at t: Double, reduced: Bool) -> Frame {
    let now = settled(at: t)
    var frame = Frame(turn: now.turn(at: t), button: now.showsButton(at: t), fade: nil, print: now.print(at: t),
                      arcs: now.lampLevel(finish, at: t), display: .normal)
    if reduced {
      // Only one face is drawn over the plate at a time.
      let ms = Self.clamp((t - now.fadeSince) / Tune.fade) * Tune.fade
      let first = ms < Tune.fadeSwap
      let fade = first ? 1 - ms / Tune.fadeSwap : (ms - Tune.fadeSwap) / (Tune.fade - Tune.fadeSwap)
      frame.button = now.towardsButton != first
      frame.fade = fade
      frame.turn = frame.button ? 1 : 0
      frame.print = frame.button ? 0 : fade
      frame.arcs = !frame.button || t < now.readyAt ? 0 : Self.breath(finish, 0)
    }
    if frame.button { frame.display = t >= now.readyAt ? .waiting : .preparing }
    return frame
  }

  /// Something still moves by itself, seen from a frame drawn at `t`.
  func isMoving(at t: Double, reduced: Bool) -> Bool {
    if t < (reduced ? fadeSince + Tune.fade : since + way.total) || t < arrival { return true }
    return towardsButton && !reduced && readyAt.isFinite && readyAt > arrival && t < readyAt + Tune.lampsOn
  }

  /// The button with its picture breathes.
  func isBreathing(at t: Double, reduced: Bool) -> Bool {
    towardsButton && !reduced && t >= readyAt
  }

  /// The knob at rest: the shell draws what it always drew.
  func isResting(at t: Double, reduced: Bool) -> Bool { !towardsButton && !isMoving(at: t, reduced: reduced) }

  private static func clamp(_ x: Double) -> Double { min(1, max(0, x)) }
}
