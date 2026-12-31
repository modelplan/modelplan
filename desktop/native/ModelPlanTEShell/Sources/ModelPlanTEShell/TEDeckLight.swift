// SPDX-License-Identifier: MIT
import Foundation

/// Where the one lamp over the Deck stands for a place of its window (#2083, an experiment that is off by default). Pure:
/// a window frame, the display with the place the Deck opens at, and the finish go in; a lamp comes out.
public enum TEDeckLight {
  /// The lamp seen from the middle of the Deck's top edge: `left` and `up` in the units of the shader's world.
  public struct Lamp: Equatable, Sendable {
    public var left: Double, up: Double
    public init(left: Double, up: Double) { self.left = left; self.up = up }
    public static let rest = Lamp(left: 420, up: 560)

    public func distance(to other: Lamp) -> Double { hypot(left - other.left, up - other.up) }
    func mixed(with other: Lamp, _ t: Double) -> Lamp { Lamp(left: left + (other.left - left) * t, up: up + (other.up - up) * t) }
    /// Degrees from straight up towards the left.
    public var angle: Double { atan2(left, up) * 180 / .pi }
    /// The scene's `uRecLamp` with this lamp in it: the height stays the scene's own. Nil at rest, so that the scene is
    /// drawn with its own values.
    func uniform(over scene: [Double]?) -> [Double]? {
      guard self != .rest, let scene, scene.count == 3 else { return nil }
      return [252.2 - left, -up, scene[2]]
    }
  }

  /// A display as the Deck stands on it, in screen coordinates (origin at the bottom left).
  public struct Display: Equatable, Sendable {
    public let width: Double, usableHeight: Double
    /// Left and top edge of the Deck where it opens on this display.
    public let openingLeft: Double, openingTop: Double
    public init(frame: CGRect, usable: CGRect, opening: CGRect) {
      width = Double(frame.width); usableHeight = Double(usable.height)
      openingLeft = Double(opening.minX); openingTop = Double(opening.maxY)
    }
  }

  public enum Motion: Sendable {
    /// The Deck is being dragged: the lamp goes with it.
    case follow
    /// The Deck stands: the lamp goes to its place in 300 ms.
    case settle
    /// Nobody sees it, or motion is reduced: the lamp is there at once.
    case jump
  }

  static let deck = (width: 580.0, height: 528.0)
  /// How far the lamp goes with the Deck, per finish.
  static func travel(black: Bool) -> (left: Double, up: Double) { black ? (130, 70) : (220, 110) }
  /// Black never goes below `floor` degrees. The last degree above it bends towards the floor without a kink.
  static let blackAngle = (floor: 27.0, knee: 28.0)

  public static func lamp(window: CGRect, on display: Display, black: Bool) -> Lamp {
    // A share of the way the Deck can go; no way to go is no share. The system places windows on whole points, so less
    // than half a point is the opening place itself.
    func share(_ way: Double, _ room: Double) -> Double {
      guard way.isFinite, room.isFinite, room > 0, abs(way) >= 0.5 else { return 0 }
      return sin(.pi / 2 * min(1, max(-1, way / room)))
    }
    let x = share(Double(window.minX) - display.openingLeft, display.width - deck.width)
    let y = share(display.openingTop - Double(window.maxY), display.usableHeight - deck.height)
    guard x != 0 || y != 0 else { return .rest }
    let travel = travel(black: black)
    let way = Lamp(left: Lamp.rest.left + travel.left * x, up: Lamp.rest.up + travel.up * y)
    // The direction turns in full, the distance only by its square root: 700 at rest.
    let distance = (700 * hypot(way.left, way.up)).squareRoot()
    var angle = way.angle
    if black, angle < blackAngle.knee {
      let bend = blackAngle.knee - blackAngle.floor
      angle = blackAngle.floor + bend * exp((angle - blackAngle.knee) / bend)
    }
    return Lamp(left: distance * sin(angle * .pi / 180), up: distance * cos(angle * .pi / 180))
  }
}

/// When the Deck is drawn again for its lamp (#2083). It holds no timer: the caller hands in the time and asks for ticks
/// while `isSettling`. At most 60 draws a second, each at least two units from the last one, and one for the exact end.
struct TEDeckLightFollower {
  static let step = 2.0
  /// A draw that comes late by up to half an interval does not put off the next one. With that allowance this spacing
  /// leaves at most 60 draws in any second; `tick` is the period of the caller's timer, a little longer.
  static let interval = 1.0 / 59.5
  static let tick = 0.017
  static let duration = 0.3

  /// The lamp of the last draw that was asked for.
  private(set) var drawn = TEDeckLight.Lamp.rest
  /// Where the lamp belongs now.
  private(set) var target = TEDeckLight.Lamp.rest
  private var due = -Double.infinity
  private var way: (from: TEDeckLight.Lamp, start: Double, duration: Double)?
  /// The lamp is on its way to the last place and needs ticks.
  var isSettling: Bool { way != nil }

  /// The Deck is being dragged. True: draw now. A way that is still running keeps its clock and ends at the newest place.
  mutating func follow(_ lamp: TEDeckLight.Lamp, at now: Double) -> Bool {
    target = lamp
    return way == nil && draw(lamp, at: now)
  }

  /// The Deck stays where it is now: a lamp that is off by a step or more goes there in 300 ms, any other at the next tick.
  mutating func settle(_ lamp: TEDeckLight.Lamp, at now: Double) {
    if way != nil, target == lamp { return }
    target = lamp
    let distance = drawn.distance(to: lamp)
    way = distance == 0 ? nil : (drawn, now, distance < Self.step ? 0 : Self.duration)
  }

  /// Straight to the place, without a way. True: draw now.
  mutating func set(_ lamp: TEDeckLight.Lamp, at now: Double) -> Bool {
    target = lamp; way = nil
    guard drawn != lamp else { return false }
    mark(lamp, at: now)
    return true
  }

  /// One tick of the way. True: draw now.
  mutating func tick(at now: Double) -> Bool {
    guard let way else { return false }
    let t = way.duration > 0 ? min(1, max(0, (now - way.start) / way.duration)) : 1
    guard t >= 1 else { return draw(way.from.mixed(with: target, 1 - (1 - t) * (1 - t)), at: now) }
    guard drawn != target else { self.way = nil; return false }
    guard now >= due else { return false }
    self.way = nil
    mark(target, at: now)
    return true
  }

  private mutating func draw(_ lamp: TEDeckLight.Lamp, at now: Double) -> Bool {
    guard now >= due, drawn.distance(to: lamp) >= Self.step else { return false }
    mark(lamp, at: now)
    return true
  }

  private mutating func mark(_ lamp: TEDeckLight.Lamp, at now: Double) {
    drawn = lamp
    due = max(due, now - Self.interval / 2) + Self.interval
  }
}
