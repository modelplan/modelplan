// SPDX-License-Identifier: MIT
import Foundation

public enum TELeverKey: Sendable, Equatable {
  case left, right, home, end
}

public enum TELeverEvent: Equatable, Sendable {
  /// The lever asks the host to switch the range to this position (the host then calls `setSelected`).
  case select(Int)
  /// The dragged handle crossed into another detent's catch (a tick, no screen update until release).
  case detentCrossed(Int)
  /// One haptic when a drag lands in its detent on release (merged spec 二·7).
  case haptic
  case ignored(TEKnobIgnoreReason)
}

/// The time-range lever (今天 / 7天 / 30天) as pure logic (D26 §7.1 时间拨杆, D786, merged spec 四): a press picks the
/// third it lands in, a drag past 3 pt follows the hand and changes its catch past 0.55 of a detent (back below 0.45),
/// release settles into the detent in 96 / 148 / 182 ms (under 0.6, one, two detents) and seats the last ≤0.35 pt; only
/// the release commits one screen update. x is the pointer's position along the track in pt from its leading edge.
public final class TELeverMachine {
#if DEBUG
  public var params: TEControlParameters.Lever
#else
  public let params: TEControlParameters.Lever
#endif
  private let clock: TEControlClock

  /// The committed position (the app's range), 0 ..< positions.
  public private(set) var selected: Int
  public var reduceMotion = false

  private struct Drag {
    var pointerId: Int
    var x0: Double
    var startPos: Double
    var pressIndex: Int
    var near: Int
    var moved = false
  }
  private enum Paint {
    case fixed(Double)
    case dragging(Double)
    case settle(from: Double, to: Double, start: Double, duration: Double)
  }

  private var drag: Drag?
  private var paint: Paint

  public init(selected: Int, params: TEControlParameters.Lever = TEControlParameters.d26.lever, clock: TEControlClock) {
    self.params = params
    self.clock = clock
    let s = Swift.min(params.positions - 1, Swift.max(0, selected))
    self.selected = s
    self.paint = .fixed(Double(s))
  }

  public var isDragging: Bool { drag != nil }

  /// The handle's painted position now, in detents (0 … positions − 1).
  public var position: Double {
    switch paint {
    case .fixed(let x): return x
    case .dragging(let x): return x
    case let .settle(from, to, start, duration):
      let u = duration > 0 ? Swift.min(1, Swift.max(0, (clock.nowMs - start) / duration)) : 1
      if u >= 1 { return to }
      // 90 % of the time travels (ease-out cubic), the rest seats the last ≤ seatPt
      let tail = Swift.min(0.01, params.seatPt / Swift.max(1, abs(to - from) * params.pitchPt))
      let f = u < 0.9 ? (1 - pow(1 - u / 0.9, 3)) * (1 - tail) : 1 - tail * (1 - u) * 10
      return from + (to - from) * f
    }
  }

  public var nextDeadlineMs: Double? {
    if case let .settle(_, _, start, duration) = paint { return start + duration }
    return nil
  }

  public func poll() {
    if case let .settle(_, to, start, duration) = paint, clock.nowMs >= start + duration { paint = .fixed(to) }
  }

  /// The settle time for a move of this many detents.
  public func settleMs(distance: Double) -> Double {
    let d = abs(distance)
    if d < params.shortBelow { return params.shortMs }
    if d > 1 { return params.twoMs }
    return params.adjacentMs
  }

  /// The host's range changed (from the lever, a key, the menu): settle the handle there.
  public func setSelected(_ i: Int) {
    selected = clampIndex(i)
    if drag == nil { settle(to: selected) }
  }

  @discardableResult
  public func pointerDown(x: Double, trackWidth: Double, button: TEPointerButton, pointerId: Int, enabled: Bool = true) -> [TELeverEvent] {
    guard enabled else { return [.ignored(.locked)] }
    guard button == .primary else { return [.ignored(.notPrimaryButton)] }
    guard drag == nil else { return [.ignored(.busy)] }
    let third = trackWidth > 0 ? Int((x / trackWidth * Double(params.positions)).rounded(.down)) : selected
    let start = position
    paint = .fixed(start)
    drag = Drag(pointerId: pointerId, x0: x, startPos: start, pressIndex: clampIndex(third), near: selected)
    return []
  }

  @discardableResult
  public func pointerMove(x: Double, pointerId: Int) -> [TELeverEvent] {
    guard var d = drag, d.pointerId == pointerId else { return [] }
    let dx = (x - d.x0) / params.pitchPt
    if !d.moved && abs(dx) * params.pitchPt < params.dragStartPt { return [] }
    d.moved = true
    let p = Swift.min(Double(params.positions - 1), Swift.max(0, d.startPos + dx))
    var events: [TELeverEvent] = []
    // each catch boundary is checked from the current catch, so one coalesced sample crosses only the boundaries it
    // really passed (0.55 forward / 0.45 back for every detent, macrevb-1820-4)
    var near = d.near
    while abs(p - Double(near)) > params.changeAt {
      near = clampIndex(near + (p > Double(near) ? 1 : -1))
    }
    if near != d.near {
      d.near = near
      events.append(.detentCrossed(near))
    }
    paint = .dragging(reduceMotion ? Double(d.near) : p)
    drag = d
    return events
  }

  /// Release: a drag lands in its catch, a press without a drag picks the third it hit, the seated one included.
  @discardableResult
  public func pointerUp(pointerId: Int) -> [TELeverEvent] {
    guard let d = drag, d.pointerId == pointerId else { return [] }
    drag = nil
    let target = d.moved ? d.near : d.pressIndex
    var events: [TELeverEvent] = []
    if d.moved { events.append(.haptic) }
    // A press on the seated cell is a choice too: the handle also follows a widened preview, which this keeps.
    if target != selected || !d.moved {
      selected = target
      events.append(.select(target))
    }
    settle(to: target)
    return events
  }

  /// Any shared cancel source: the handle goes back to the committed range, nothing is selected.
  @discardableResult
  public func cancel(_ source: TECancelSource, pointerId: Int? = nil) -> [TELeverEvent] {
    guard let d = drag else { return [] }
    if source == .pointerCancel || source == .lostCapture, let id = pointerId, id != d.pointerId { return [] }
    drag = nil
    settle(to: selected)
    return []
  }

  /// ← → Home End while the lever has focus.
  @discardableResult
  public func keyDown(_ key: TELeverKey, enabled: Bool = true) -> [TELeverEvent] {
    guard enabled, drag == nil else { return [] }
    let target: Int
    switch key {
    case .left: target = selected - 1
    case .right: target = selected + 1
    case .home: target = 0
    case .end: target = params.positions - 1
    }
    let t = clampIndex(target)
    guard t != selected else { return [] }
    selected = t
    settle(to: t)
    return [.select(t)]
  }

  private func clampIndex(_ i: Int) -> Int { Swift.min(params.positions - 1, Swift.max(0, i)) }

  private func settle(to i: Int) {
    let from = position
    let to = Double(i)
    if reduceMotion || from == to {
      paint = .fixed(to)
    } else {
      paint = .settle(from: from, to: to, start: clock.nowMs, duration: settleMs(distance: to - from))
    }
  }
}
