// SPDX-License-Identifier: MIT
import Foundation

/// The time source of the control state machines, in milliseconds. Pure logic never reads the wall clock directly, so
/// tests drive it (TEManualClock) and replay the same time points as the fidelity harness (D843).
public protocol TEControlClock: AnyObject {
  var nowMs: Double { get }
}

/// A clock that moves only when told to (tests, the scenario harness).
public final class TEManualClock: TEControlClock {
  public private(set) var nowMs: Double
  public init(startMs: Double = 0) { nowMs = startMs }
  public func advance(_ ms: Double) { nowMs += max(0, ms) }
  public func set(_ ms: Double) { nowMs = max(nowMs, ms) }
}

/// The host's clock: monotonic system uptime.
public final class TESystemClock: TEControlClock {
  public init() {}
  public var nowMs: Double { ProcessInfo.processInfo.systemUptime * 1000 }
}

/// A point in logical pt, y growing downwards (AppKit flipped view coordinates).
public struct TEPoint: Equatable, Sendable {
  public var x: Double
  public var y: Double
  public init(_ x: Double, _ y: Double) {
    self.x = x
    self.y = y
  }
  public static let zero = TEPoint(0, 0)
  public var length: Double { (x * x + y * y).squareRoot() }
  public func distance(to p: TEPoint) -> Double { TEPoint(p.x - x, p.y - y).length }
}

public enum TEPointerButton: Sendable, Equatable {
  case primary, secondary, other
}

/// The cancel sources every press shares (D26 §7.1 取消按压, merged spec 三·2): one release path for all three forms.
public enum TECancelSource: String, CaseIterable, Sendable {
  /// The system cancelled the pointer sequence.
  case pointerCancel
  /// This control lost its own mouse capture (another control's capture does not count).
  case lostCapture
  /// The window stopped being key (D26 失焦).
  case windowResignedKey
  /// The form really changed (Deck, Glance, Quota Gauges).
  case formChanged
  /// The system went to sleep.
  case systemSleep
  /// The control was removed from the layout.
  case controlRemoved
  /// The control became disabled.
  case controlDisabled
  /// Esc while the press is held.
  case escape
}

/// Only the five printed levels have a lamp and a label target. Other stops belong to one model's ladder.
public enum TEEffortLevel: CaseIterable, Comparable, Hashable, Sendable {
  case low, medium, high, xhigh, max
  case unmarked(index: Int, label: String, angle: Double)

  public static let allCases: [TEEffortLevel] = [.low, .medium, .high, .xhigh, .max]

  public init?(rawValue: Int) {
    guard Self.allCases.indices.contains(rawValue) else { return nil }
    self = Self.allCases[rawValue]
  }

  /// Printed scale index, or the model's ladder index for an unmarked level.
  public var rawValue: Int {
    if case .unmarked(let index, _, _) = self { return index }
    return Self.allCases.firstIndex(of: self)!
  }

  public static func < (a: TEEffortLevel, b: TEEffortLevel) -> Bool {
    let knob = TEControlParameters.d26.knob
    return knob.angle(of: a) < knob.angle(of: b)
  }

  /// The printed scale label and the fidelity-trace value.
  public var code: String {
    switch self {
    case .low: return "L"
    case .medium: return "M"
    case .high: return "H"
    case .xhigh: return "XH"
    case .max: return "MAX"
    case .unmarked(_, let label, _): return label
    }
  }

  public init?(code: String) {
    guard let level = TEEffortLevel.allCases.first(where: { $0.code == code }) else { return nil }
    self = level
  }

  /// The level n steps away, clamped to L…MAX.
  public func moved(by n: Int) -> TEEffortLevel {
    if case .unmarked = self { return self }
    return TEEffortLevel(rawValue: Swift.min(TEEffortLevel.max.rawValue, Swift.max(0, rawValue + n)))!
  }
}

/// A CSS cubic-bezier timing curve (x1, y1, x2, y2), evaluated by bisection on x.
public struct TECubicBezier: Equatable, Sendable {
  public var x1: Double, y1: Double, x2: Double, y2: Double
  public init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {
    self.x1 = x1
    self.y1 = y1
    self.x2 = x2
    self.y2 = y2
  }

  private static func axis(_ a: Double, _ b: Double, _ u: Double) -> Double {
    let v = 1 - u
    return 3 * v * v * u * a + 3 * v * u * u * b + u * u * u
  }

  /// Progress at time share t (0…1).
  public func value(_ t: Double) -> Double {
    if t <= 0 { return 0 }
    if t >= 1 { return 1 }
    var lo = 0.0, hi = 1.0, u = t
    for _ in 0..<60 {
      u = (lo + hi) / 2
      if TECubicBezier.axis(x1, x2, u) < t { lo = u } else { hi = u }
    }
    return TECubicBezier.axis(y1, y2, u)
  }
}

/// Merges haptics that fall within one window into the first (a multi-level jump, a detent next to an end stop).
struct TEHapticGate {
  var windowMs: Double
  private var lastAt = -Double.infinity
  init(windowMs: Double) { self.windowMs = windowMs }
  mutating func allow(at now: Double) -> Bool {
    guard now - lastAt >= windowMs else { return false }
    lastAt = now
    return true
  }
}
