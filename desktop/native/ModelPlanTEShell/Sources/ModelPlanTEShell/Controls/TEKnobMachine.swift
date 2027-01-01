// SPDX-License-Identifier: MIT
import Foundation

public enum TEKnobDragMode: Sendable, Equatable {
  /// Pressed 12–36 pt from the centre: the line follows the pointer's angle around the rim.
  case rim
  /// Pressed nearer the centre: vertical drag, 26 pt a level.
  case capCentre
}

public enum TEKnobHaptic: Sendable, Equatable {
  case detent, endStop
}

public enum TEKnobIgnoreReason: String, Sendable {
  /// No admitted model to show (§15 / tour allow table): cap, labels, scroll and keys are all locked.
  case locked
  case notPrimaryButton
  /// Outside the knob's hit radius.
  case outside
  /// Another gesture holds the knob (a drag or a comparison ignores other input devices).
  case busy
  /// Keyboard auto-repeat faster than 8 levels a second, or a repeated Space.
  case keyRepeat
  /// Momentum (inertia) scroll is never taken.
  case momentum
  /// A scroll that is not mostly vertical.
  case notVertical
  case otherPointer
  case noGesture
}

public enum TEKnobEvent: Equatable, Sendable {
  /// The compared level (white lamp, comparison values, screen reader) is now this one. A multi-level move reports only
  /// the final level.
  case shown(TEEffortLevel)
  /// The preview ended: only the orange current lamp remains.
  case previewEnded
  /// Press-and-hold A/B: the current level shows while held …
  case compareStarted
  /// … and the preview comes back (or the comparison ended because the real level changed).
  case compareEnded
  /// A hard stop was hit (+1 at MAX, −1 at L): one feedback per push.
  case endStop(Int)
  case haptic(TEKnobHaptic)
  case ignored(TEKnobIgnoreReason)
}

public enum TEKnobKey: Sendable, Equatable {
  case up, down, left, right, home, end, space, escape, enter
}

public enum TEScrollPhase: Sendable, Equatable {
  case began, changed, ended, cancelled, momentum
}

public struct TEKnobKeyResult: Equatable, Sendable {
  /// False: the key belongs to the page (Enter, or the knob is locked) and routes on.
  public var handled: Bool
  public var events: [TEKnobEvent]
}

/// The tier knob as pure logic (adopted addendum b14-owner-99, D839; D26 §7.1): rim drag that follows the pointer angle
/// (60° a level, 0.56 / 0.44 hysteresis), cap-centre vertical drag (26 pt a level), hard stops at L and MAX with an
/// immediate reverse and one end-stop feedback per push, notched wheel one notch a level, continuous scroll 36 / 112 /
/// 155, press-and-hold A/B after 260 ms, keyboard at most 8 levels a second, a whole-cap press returning to the current
/// level. It never writes any setting (D679): `real` comes from the host, `shown` is only the comparison.
///
/// Coordinates are logical pt relative to the knob centre, y down. The host routes the whole pointer sequence that
/// starts on the knob here (capture), feeds keys only while the knob has focus, and calls `poll()` at `nextDeadlineMs`.
public final class TEKnobMachine {
#if DEBUG
  public var params: TEControlParameters {
    didSet { haptics.windowMs = params.knob.hapticMergeMs }
  }
#else
  public let params: TEControlParameters
#endif
  private var k: TEControlParameters.Knob { params.knob }
  private let clock: TEControlClock

  public private(set) var offered = TEEffortLevel.allCases
  /// The level the tool really uses (orange lamp). Set by the host only.
  public private(set) var real: TEEffortLevel
  /// The compared level (white lamp when it differs from real).
  public private(set) var shown: TEEffortLevel
  /// A preview is open (the screen compares shown with real); it may rest on real for 4 s after a turn.
  public private(set) var previewActive = false
  /// False when there is no admitted model to show: every input is ignored.
  public private(set) var enabled: Bool
  /// Reduce Motion: no end-stop bounce and no settle travel; manual following stays.
  public var reduceMotion = false

  private struct Press {
    var pointerId: Int
    var mode: TEKnobDragMode
    var start: TEPoint
    var holdDeadline: Double?
    var shownAtDown: TEEffortLevel
    var previewAtDown: Bool
  }
  private struct Drag {
    var pointerId: Int
    var mode: TEKnobDragMode
    var last: TEPoint
    var frozen = false
    /// Continuous outward push past a hard stop (degrees), and its direction.
    var push = 0.0
    var pushDir = 0
    var latched = false
    var latchedLevel: TEEffortLevel?
    var shownAtDown: TEEffortLevel
    var previewAtDown: Bool
  }
  private struct Compare {
    var pointerId: Int
    var start: TEPoint
    var holdDeadline: Double
    var mode: TEKnobDragMode
    var shownAtDown: TEEffortLevel
    var previewAtDown: Bool
  }
  private enum PointerGesture {
    case none
    case press(Press)
    case drag(Drag)
    case compare(Compare)
    case label(TEEffortLevel, Int)
  }
  private struct SpaceHold {
    var deadline: Double?
    var comparing = false
  }
  private struct Scroll {
    var acc = 0.0
    var steps = 0
    var lastAt = -Double.infinity
    var lastStepAt = -Double.infinity
    var latched = false
    /// The direction of the last step-worthy update (+1 / −1), so a reversal is seen even right after a step zeroed acc.
    var dir = 0
  }
  private enum Needle {
    case fixed(Double)
    case tracking
    case settle(from: Double, to: Double, start: Double, duration: Double)
  }
  private struct Bounce {
    var dir: Int
    var start: Double
  }

  private var pointer: PointerGesture = .none
  private var space: SpaceHold?
  /// The preview level put aside while A/B shows the current level.
  private var compareSavedB: TEEffortLevel?
  private var mechanical: Double
  private var needle: Needle
  private var bounce: Bounce?
  private var releasedDrag = false
  private var scroll = Scroll()
  private var notchedLastAt = -Double.infinity
  private var notchedLatched = false
  private var keyLatched = false
  private var lastKeyStepAt = -Double.infinity
  private var haptics: TEHapticGate
  private var previewExpiresAt: Double?
  private var capDownAt: Double?
  private var capReleaseAt: Double?
  private var out: [TEKnobEvent] = []

  public init(real: TEEffortLevel, enabled: Bool = true, params: TEControlParameters = .d26, clock: TEControlClock) {
    self.params = params
    self.clock = clock
    self.real = real
    self.shown = real
    self.enabled = enabled
    self.mechanical = params.knob.angle(of: real)
    self.needle = .fixed(params.knob.angle(of: real))
    self.haptics = TEHapticGate(windowMs: params.knob.hapticMergeMs)
  }

  // MARK: read-out

  /// A press-and-hold comparison is showing the current level.
  public var holdingSpace: Bool { space != nil }
  public var comparing: Bool { compareSavedB != nil }
  /// A pointer drag is turning the knob.
  public var dragging: Bool {
    if case .drag = pointer { return true }
    return false
  }
  /// The released drag still owns its snap until the needle reaches the selected detent.
  public var settlingAfterDrag: Bool {
    guard releasedDrag, case let .settle(_, _, start, duration) = needle else { return false }
    return clock.nowMs - start < duration
  }

  /// The drag mode of the pointer gesture in progress, if any.
  public var dragMode: TEKnobDragMode? {
    switch pointer {
    case .press(let p): return p.mode
    case .drag(let d): return d.mode
    case .compare(let c): return c.mode
    case .none, .label: return nil
    }
  }

  /// The orange cap shows pressed (72 / 146 ms travel, at least 80 ms from press-down).
  public var capPressed: Bool {
    guard let down = capDownAt else { return false }
    if let up = capReleaseAt { return clock.nowMs < up && down <= clock.nowMs }
    return true
  }

  /// The white line's angle now (degrees, 12 o'clock 0, clockwise positive): the hand's position while dragging, the
  /// settle toward the selected level after release, plus the end-stop bounce.
  public var needleAngle: Double {
    let now = clock.nowMs
    var a: Double
    switch needle {
    case .fixed(let x): a = x
    case .tracking: a = mechanical
    case let .settle(from, to, start, duration):
      let u = duration > 0 ? (now - start) / duration : 1
      a = u >= 1 ? to : from + (to - from) * k.settleCurve.value(u)
    }
    // Stops beyond an occupied end have distinct drag angles, but share the end of the printed scale.
    a = scaleAngle(a)
    if let b = bounce {
      let t = (now - b.start) / k.endStopMs
      if t >= 0 && t < 1 {
        let p = k.endStopCurve.value(t)
        let shape = p < 0.5 ? p * 2 : (1 - p) * 2
        a += Double(b.dir) * k.endStopKickDegrees * shape
      }
    }
    return a
  }

  /// The next time `poll()` has work: A/B hold, preview expiry, bounce or settle end.
  public var nextDeadlineMs: Double? {
    var times: [Double] = []
    if case .press(let p) = pointer, let d = p.holdDeadline { times.append(d.nextUp) }
    if let s = space, !s.comparing, let d = s.deadline { times.append(d.nextUp) }
    if let e = previewExpiresAt { times.append(e) }
    if let b = bounce { times.append(b.start + k.endStopMs) }
    if case let .settle(_, _, start, duration) = needle { times.append(start + duration) }
    if let up = capReleaseAt { times.append(up) }
    let now = clock.nowMs
    return times.filter { $0 > now }.min() ?? times.filter { $0 <= now }.min()
  }

  // MARK: time

  /// Runs what is due at the clock's current time: the A/B hold (260 ms), the 4 s preview rest on the current level,
  /// the end of a bounce or settle.
  @discardableResult
  public func poll() -> [TEKnobEvent] {
    begin()
    let now = clock.nowMs
    // the hold matures strictly after the deadline: at the deadline itself a drag still wins (D839 §2)
    if case .press(let p) = pointer, let dl = p.holdDeadline, now > dl {
      pointer = .compare(Compare(pointerId: p.pointerId, start: p.start, holdDeadline: dl, mode: p.mode,
                                 shownAtDown: p.shownAtDown, previewAtDown: p.previewAtDown))
      startCompare()
    }
    if var s = space, !s.comparing, let dl = s.deadline, now > dl {
      s.comparing = true
      space = s
      startCompare()
    }
    if let e = previewExpiresAt, now >= e, case .none = pointer, space == nil {
      previewExpiresAt = nil
      if previewActive && shown == real {
        previewActive = false
        emit(.previewEnded)
      }
    }
    if let b = bounce, now - b.start >= k.endStopMs { bounce = nil }
    if case let .settle(_, to, start, duration) = needle, now - start >= duration { needle = .fixed(to) }
    if let up = capReleaseAt, now >= up {
      capDownAt = nil
      capReleaseAt = nil
    }
    return finish()
  }

  // MARK: host state

  /// The tool's real level changed (another app, a new session): any gesture ends and the knob rebuilds on the new value;
  /// a release afterwards does not bring the old preview back.
  @discardableResult
  public func setReal(_ level: TEEffortLevel) -> [TEKnobEvent] {
    begin()
    real = level
    rebuild()
    return finish()
  }

  /// Whether an admitted model is showing (D26 §7.6 / addendum §2): false locks every input.
  @discardableResult
  public func setEnabled(_ on: Bool) -> [TEKnobEvent] {
    begin()
    enabled = on
    rebuild()
    return finish()
  }

  /// The subscription, model or permission changed: rebuild on the new real level and gate.
  @discardableResult
  public func resetSubject(real level: TEEffortLevel, enabled on: Bool, offered levels: [TEEffortLevel] = TEEffortLevel.allCases) -> [TEKnobEvent] {
    begin()
    offered = levels.contains { $0.hardwareTier == .unmarked } ? levels : TEEffortLevel.allCases.filter(levels.contains)
    real = level
    enabled = on && offered.contains(level)
    rebuild()
    return finish()
  }

  /// An overlay has closed on the same subject. Re-enable input in place when the
  /// page still shows the locked comparison, keeping the needle on its detent.
  public func unlockPreview(ifShowing preview: TEEffortLevel?) {
    guard !enabled, previewActive, shown != real, shown == preview else { return }
    enabled = true
  }

  /// An accepted page frame supersedes local previews, except during a live gesture.
  /// The page deliberately omits B while comparing A.
  /// An overlay can lock input while the page still shows a comparison. Only another tier
  /// survives that lock. A disabled knob with no available subject still rests on real.
  public func reconcile(preview: TEEffortLevel?, showWhileLocked: Bool = false) {
    guard isIdle else { return }
    let accepted: TEEffortLevel? = preview.flatMap { level in
      offered.contains(level) && (enabled || (showWhileLocked && level != real)) ? level : nil
    }
    let target = accepted ?? real
    // A page key can return to the real tier without a local release. Arm the clock
    // once, preserving any earlier release deadline across matching frames.
    if previewActive, accepted == real {
      if previewExpiresAt == nil { previewExpiresAt = clock.nowMs + k.previewKeepOnCurrentMs }
    } else {
      previewActive = target != real
      previewExpiresAt = nil
    }
    guard target != shown else { return }
    shown = target
    if enabled {
      settleNeedle(to: k.angle(of: target))
    } else {
      // A locked control has no live motion. A rebuild must not animate from the real tier.
      needle = .fixed(scaleAngle(k.angle(of: target)))
    }
  }

  // MARK: pointer

  /// Primary press on the knob (cap or ring). The line does not jump to the pointer.
  @discardableResult
  public func pointerDown(at p: TEPoint, button: TEPointerButton, pointerId: Int,
                          displayedAngle: Double? = nil, displayedTier: TEEffortLevel? = nil) -> [TEKnobEvent] {
    begin()
    guard enabled else { return finish(.ignored(.locked)) }
    guard button == .primary else { return finish(.ignored(.notPrimaryButton)) }
    guard case .none = pointer, space == nil else { return finish(.ignored(.busy)) }
    guard p.length <= k.rimOuterRadiusPt else { return finish(.ignored(.outside)) }
    let now = clock.nowMs
    // grabbing mid-animation takes over from the line's actual angle and keeps the selected level until the next boundary
    if let displayedTier, offered.contains(displayedTier) {
      // A short press on a timed preview of the real tier must still emit previewEnded.
      previewActive = displayedTier != real || (previewActive && displayedTier == shown)
      shown = displayedTier
    }
    let a = displayedAngle.flatMap { $0.isFinite ? $0 : nil } ?? needleAngle
    needle = .fixed(a)
    releasedDrag = false
    bounce = nil
    let center = k.angle(of: shown)
    mechanical = a + center - scaleAngle(center)
    let mode: TEKnobDragMode = p.length >= k.rimInnerRadiusPt ? .rim : .capCentre
    // A/B is armed only when there is a preview B different from the real A
    let deadline: Double? = shown != real ? now + k.abHoldMs : nil
    pointer = .press(Press(pointerId: pointerId, mode: mode, start: p, holdDeadline: deadline, shownAtDown: shown,
                           previewAtDown: previewActive))
    capDownAt = now
    capReleaseAt = nil
    return finish()
  }

  @discardableResult
  public func pointerMove(to p: TEPoint, pointerId: Int) -> [TEKnobEvent] {
    begin()
    switch pointer {
    case .press(let pr):
      guard pr.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      // 4 pt first: a drag cancels the short press and the hold, and makes up the travel from the press point
      if pr.start.distance(to: p) >= k.dragStartPt {
        startDrag(pointerId: pointerId, mode: pr.mode, start: pr.start, shownAtDown: pr.shownAtDown,
                  previewAtDown: pr.previewAtDown, to: p)
      }
    case .compare(let c):
      guard c.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      // the hold matures strictly after its deadline, so a drag crossing 4 pt at the deadline itself already won
      // (macrevb-1820-2); once established the pair is locked and movement is ignored
    case .drag(var d):
      guard d.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      follow(&d, to: p)
      pointer = .drag(d)
    case .label, .none:
      break
    }
    return finish()
  }

  /// Release. insideTarget: still on the knob (a short press counts only there).
  @discardableResult
  public func pointerUp(pointerId: Int, insideTarget: Bool = true) -> [TEKnobEvent] {
    begin()
    let now = clock.nowMs
    switch pointer {
    case .press(let pr):
      guard pr.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      pointer = .none
      releaseCap()
      let holdMatured = pr.holdDeadline.map { now > $0 } ?? false
      if insideTarget && !holdMatured {
        returnToCurrent()
      } else {
        settleNeedle(to: k.angle(of: shown))
      }
    case .drag(let d):
      guard d.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      pointer = .none
      // the line snaps to the selected level, never to a separately computed nearest one
      settleNeedle(to: k.angle(of: shown))
      releasedDrag = true
      previewExpiresAt = previewActive && shown == real ? now + k.previewKeepOnCurrentMs : nil
    case .compare(let c):
      guard c.pointerId == pointerId else { return finish(.ignored(.otherPointer)) }
      pointer = .none
      releaseCap()
      endCompare()
    case .label, .none:
      return finish(.ignored(.noGesture))
    }
    return finish()
  }

  /// Cancel (Esc, focus loss, pointer cancel, sleep, form change …): a drag goes back to the preview it started from,
  /// a comparison restores B, a press never turns into a short press.
  @discardableResult
  public func cancel(_ source: TECancelSource, pointerId: Int? = nil) -> [TEKnobEvent] {
    begin()
    if source == .pointerCancel || source == .lostCapture, let id = pointerId, let held = heldPointerId, held != id {
      return finish(.ignored(.otherPointer))
    }
    let now = clock.nowMs
    switch pointer {
    case .press:
      pointer = .none
      releaseCap()
      settleNeedle(to: k.angle(of: shown))
    case .drag(let d):
      pointer = .none
      let wasPreview = previewActive
      if shown != d.shownAtDown {
        shown = d.shownAtDown
        emit(.shown(shown))
      }
      previewActive = d.previewAtDown
      if wasPreview && !previewActive { emit(.previewEnded) }
      settleNeedle(to: k.angle(of: shown))
      previewExpiresAt = previewActive && shown == real ? now + k.previewKeepOnCurrentMs : nil
    case .compare:
      pointer = .none
      releaseCap()
      endCompare()
    case .label:
      pointer = .none
    case .none:
      break
    }
    if let s = space {
      space = nil
      releaseCap()
      if s.comparing { endCompare() }
    }
    return finish()
  }

  // MARK: tier labels

  /// Primary press on a printed tier label (its ink box and lamp, 3 pt out). It acts on release in the same label.
  @discardableResult
  public func labelDown(_ level: TEEffortLevel, button: TEPointerButton, pointerId: Int) -> [TEKnobEvent] {
    begin()
    guard enabled else { return finish(.ignored(.locked)) }
    guard button == .primary else { return finish(.ignored(.notPrimaryButton)) }
    guard case .none = pointer, space == nil else { return finish(.ignored(.busy)) }
    guard offered.contains(level) else { return finish(.ignored(.locked)) }
    pointer = .label(level, pointerId)
    return finish()
  }

  /// Release on a label: a direct jump in one 116 ms move along the 240° travel (no lamp per level on the way); the
  /// orange (real) label returns to the current level; the white (selected) one stays.
  @discardableResult
  public func labelUp(pointerId: Int, insideSameLabel: Bool) -> [TEKnobEvent] {
    begin()
    guard case let .label(level, id) = pointer, id == pointerId else { return finish(.ignored(.noGesture)) }
    pointer = .none
    guard insideSameLabel else { return finish() }
    if level == real {
      returnToCurrent()
    } else if level != shown {
      preview(level)
    }
    return finish()
  }

  // MARK: scroll

  /// A notched mouse wheel: n physical notches (positive = up = raise), one level each; several notches in one event
  /// show only the final level.
  @discardableResult
  public func scrollNotches(_ n: Int) -> [TEKnobEvent] {
    begin()
    guard enabled else { return finish(.ignored(.locked)) }
    guard case .none = pointer, space == nil else { return finish(.ignored(.busy)) }
    let now = clock.nowMs
    if now - notchedLastAt > k.scrollIdleMs { notchedLatched = false }
    notchedLastAt = now
    guard n != 0 else { return finish() }
    var latch = notchedLatched
    step(by: n, latch: &latch)
    notchedLatched = latch
    return finish()
  }

  /// A trackpad or smooth wheel: dy in logical pt after the system scroll direction is applied once (positive = up =
  /// raise). First level after 36 pt, then every 112 pt, at least 155 ms apart; nothing banks during the gap; 150 ms
  /// idle, the end of the gesture or a clear reverse starts over; momentum and sideways sweeps are not taken.
  @discardableResult
  public func scrollContinuous(dx: Double, dy: Double, phase: TEScrollPhase) -> [TEKnobEvent] {
    begin()
    guard enabled else { return finish(.ignored(.locked)) }
    guard case .none = pointer, space == nil else { return finish(.ignored(.busy)) }
    switch phase {
    case .momentum:
      return finish(.ignored(.momentum))
    case .ended, .cancelled:
      scroll = Scroll(lastAt: scroll.lastAt, lastStepAt: scroll.lastStepAt)
      return finish()
    case .began:
      scroll = Scroll(lastAt: -Double.infinity, lastStepAt: scroll.lastStepAt)
    case .changed:
      break
    }
    guard abs(dy) > abs(dx) else { return finish(.ignored(.notVertical)) }
    let now = clock.nowMs
    if now - scroll.lastAt > k.scrollIdleMs {
      scroll.acc = 0
      scroll.steps = 0
      scroll.latched = false
      scroll.dir = 0
    }
    scroll.lastAt = now
    if abs(dy) < k.scrollNoisePt { return finish() }
    // a clear reverse clears the remainder and starts over at the first threshold (macrevb-1820-1: acc is zero right
    // after a step, so the direction is kept separately)
    let dir = dy > 0 ? 1 : -1
    if scroll.dir != 0 && dir != scroll.dir {
      scroll.acc = 0
      scroll.steps = 0
      scroll.latched = false
    }
    scroll.dir = dir
    if now - scroll.lastStepAt < k.scrollGapMs { return finish() }
    scroll.acc += dy
    let need = scroll.steps == 0 ? k.scrollFirstPt : k.scrollNextPt
    if abs(scroll.acc) >= need {
      let dir = scroll.acc > 0 ? 1 : -1
      scroll.acc = 0
      scroll.lastStepAt = now
      scroll.steps += 1
      var latch = scroll.latched
      step(by: dir, latch: &latch)
      scroll.latched = latch
    }
    return finish()
  }

  // MARK: keyboard

  /// A key while the knob has focus. → ↑ raise, ← ↓ lower, Home / End to L / MAX: the first press at once, auto-repeat at
  /// most every 125 ms, holding at an end gives one feedback. Space: short = back to current, held 260 ms = A/B. Esc with
  /// no gesture leaves the preview. Enter keeps the page's own action (not handled).
  @discardableResult
  public func keyDown(_ key: TEKnobKey, isRepeat: Bool) -> TEKnobKeyResult {
    begin()
    guard enabled else { return keyResult(false) }
    let now = clock.nowMs
    switch key {
    case .enter:
      return keyResult(false)
    case .escape:
      if !isIdle {
        let events = cancel(.escape)
        return TEKnobKeyResult(handled: true, events: events)
      }
      if settlingAfterDrag || previewActive || shown != real {
        returnToCurrent()
        return keyResult(true)
      }
      return keyResult(false)
    case .space:
      if isRepeat { return keyResult(true, .ignored(.keyRepeat)) }
      guard isIdle else { return keyResult(true, .ignored(.busy)) }
      space = SpaceHold(deadline: shown != real ? now + k.abHoldMs : nil)
      capDownAt = now
      capReleaseAt = nil
      return keyResult(true)
    case .up, .down, .left, .right, .home, .end:
      guard isIdle else { return keyResult(true, .ignored(.busy)) }
      if isRepeat && now - lastKeyStepAt < k.keyRepeatMinMs { return keyResult(true, .ignored(.keyRepeat)) }
      if !isRepeat { keyLatched = false }
      lastKeyStepAt = now
      var latch = keyLatched
      switch key {
      case .home: jump(to: offered.first ?? real, direction: -1, latch: &latch)
      case .end: jump(to: offered.last ?? real, direction: 1, latch: &latch)
      case .up, .right: step(by: 1, latch: &latch)
      default: step(by: -1, latch: &latch)
      }
      keyLatched = latch
      return keyResult(true)
    }
  }

  @discardableResult
  public func keyUp(_ key: TEKnobKey) -> TEKnobKeyResult {
    begin()
    switch key {
    case .space:
      guard let s = space else { return keyResult(false) }
      space = nil
      releaseCap()
      if s.comparing {
        endCompare()
      } else if !(s.deadline.map { clock.nowMs > $0 } ?? false) {
        returnToCurrent()
      }
      return keyResult(true)
    case .up, .down, .left, .right, .home, .end:
      keyLatched = false
      return keyResult(enabled)
    case .escape, .enter:
      return keyResult(false)
    }
  }

  // MARK: internals

  private var isIdle: Bool {
    if case .none = pointer, space == nil { return true }
    return false
  }

  private var heldPointerId: Int? {
    switch pointer {
    case .press(let p): return p.pointerId
    case .drag(let d): return d.pointerId
    case .compare(let c): return c.pointerId
    case .label(_, let id): return id
    case .none: return nil
    }
  }

  private func begin() { out = [] }

  private func finish(_ extra: TEKnobEvent? = nil) -> [TEKnobEvent] {
    if let e = extra { out.append(e) }
    let result = out
    out = []
    return result
  }

  private func keyResult(_ handled: Bool, _ extra: TEKnobEvent? = nil) -> TEKnobKeyResult {
    TEKnobKeyResult(handled: handled, events: finish(extra))
  }

  private func emit(_ e: TEKnobEvent) { out.append(e) }

  private func releaseCap() {
    guard let down = capDownAt, capReleaseAt == nil else { return }
    capReleaseAt = Swift.max(clock.nowMs, down + params.press.minHoldFromDownMs)
  }

  private func scaleAngle(_ angle: Double) -> Double {
    min(k.angle(of: .max), max(k.angle(of: .low), angle))
  }

  private func settleNeedle(to angle: Double) {
    let target = scaleAngle(angle)
    let from = needleAngle
    releasedDrag = false
    bounce = nil
    if reduceMotion || abs(from - target) <= k.settleSnapDegrees {
      needle = .fixed(target)
    } else {
      needle = .settle(from: from, to: target, start: clock.nowMs, duration: k.settleMs)
    }
  }

  private func rebuild() {
    let wasPreview = previewActive
    let wasComparing = comparing
    scroll = Scroll()
    notchedLatched = false
    keyLatched = false
    lastKeyStepAt = -Double.infinity
    pointer = .none
    space = nil
    compareSavedB = nil
    capDownAt = nil
    capReleaseAt = nil
    previewExpiresAt = nil
    previewActive = false
    bounce = nil
    if wasComparing { emit(.compareEnded) }
    if shown != real {
      shown = real
      emit(.shown(real))
    }
    if wasPreview { emit(.previewEnded) }
    mechanical = k.angle(of: real)
    needle = .fixed(scaleAngle(mechanical))
    releasedDrag = false
  }

  private func returnToCurrent() {
    previewExpiresAt = nil
    let wasPreview = previewActive
    if shown != real {
      shown = real
      emit(.shown(real))
    }
    previewActive = false
    if wasPreview { emit(.previewEnded) }
    settleNeedle(to: k.angle(of: real))
  }

  /// A discrete preview change (wheel, keys, label): one event for the final level, one merged haptic, a 116 ms move.
  private func preview(_ level: TEEffortLevel) {
    shown = level
    previewActive = true
    emit(.shown(level))
    if haptics.allow(at: clock.nowMs) { emit(.haptic(.detent)) }
    settleNeedle(to: k.angle(of: level))
    previewExpiresAt = level == real ? clock.nowMs + k.previewKeepOnCurrentMs : nil
  }

  private func startCompare() {
    compareSavedB = shown
    previewActive = true
    previewExpiresAt = nil
    emit(.compareStarted)
    if shown != real {
      shown = real
      emit(.shown(real))
    }
    settleNeedle(to: k.angle(of: real))
  }

  /// Ends A/B and brings the same B back (the pair never changes while held).
  private func endCompare() {
    guard let b = compareSavedB else { return }
    compareSavedB = nil
    emit(.compareEnded)
    if shown != b {
      shown = b
      emit(.shown(b))
    }
    settleNeedle(to: k.angle(of: b))
  }

  private func endStop(_ dir: Int) {
    emit(.endStop(dir))
    if haptics.allow(at: clock.nowMs) { emit(.haptic(.endStop)) }
    bounce = reduceMotion ? nil : Bounce(dir: dir, start: clock.nowMs)
  }

  /// Wheel and keys: n levels; asking past an end is an end stop at once (once per gesture of that device).
  private func step(by n: Int, latch: inout Bool) {
    guard let index = offered.firstIndex(of: shown) else { return }
    let want = index + min(n, offered.count)
    let target = offered[min(offered.count - 1, max(0, want))]
    if target != shown {
      latch = false
      preview(target)
    }
    if !offered.indices.contains(want), !latch {
      latch = true
      endStop(n > 0 ? 1 : -1)
    }
  }

  private func jump(to level: TEEffortLevel, direction: Int, latch: inout Bool) {
    if level != shown {
      latch = false
      preview(level)
    } else if !latch {
      latch = true
      endStop(direction)
    }
  }

  private func startDrag(pointerId: Int, mode: TEKnobDragMode, start: TEPoint, shownAtDown: TEEffortLevel,
                         previewAtDown: Bool, to p: TEPoint) {
    releaseCap()
    previewExpiresAt = nil
    needle = .tracking
    var d = Drag(pointerId: pointerId, mode: mode, last: start, shownAtDown: shownAtDown, previewAtDown: previewAtDown)
    follow(&d, to: p)
    pointer = .drag(d)
  }

  private static func degrees(of p: TEPoint) -> Double { atan2(p.x, -p.y) * 180 / Double.pi }

  private static func shortestTurn(from a: Double, to b: Double) -> Double {
    var d = (b - a).truncatingRemainder(dividingBy: 360)
    if d > 180 { d -= 360 } else if d <= -180 { d += 360 }
    return d
  }

  /// Distance from the knob centre to the segment a→b.
  private static func centreDistance(_ a: TEPoint, _ b: TEPoint) -> Double {
    let vx = b.x - a.x, vy = b.y - a.y
    let len2 = vx * vx + vy * vy
    guard len2 > 0 else { return b.length }
    let t = Swift.min(1, Swift.max(0, -(a.x * vx + a.y * vy) / len2))
    return TEPoint(a.x + vx * t, a.y + vy * t).length
  }

  /// One pointer step of a drag: rim angle difference (shortest signed) or cap-centre vertical travel.
  private func follow(_ d: inout Drag, to p: TEPoint) {
    let delta: Double
    switch d.mode {
    case .capCentre:
      delta = -(p.y - d.last.y) * k.degreesPerCapPt
      d.last = p
    case .rim:
      if d.frozen || TEKnobMachine.centreDistance(d.last, p) <= k.centreFreezeRadiusPt {
        // A chord can enter and leave the dead centre in one event. Rebase at its far endpoint.
        d.frozen = p.length <= k.centreResumeRadiusPt
        d.last = p
        return
      }
      delta = TEKnobMachine.shortestTurn(from: TEKnobMachine.degrees(of: d.last), to: TEKnobMachine.degrees(of: p))
      d.last = p
    }
    turn(&d, by: delta)
  }

  private func turn(_ d: inout Drag, by delta: Double) {
    guard delta != 0 else { return }
    let dir = delta > 0 ? 1 : -1
    // a reverse cancels the bounce in the same frame
    if let b = bounce, b.dir != dir { bounce = nil }
    let target = mechanical + delta
    guard let first = offered.first, let last = offered.last else { return }
    let clamped = min(k.angle(of: last), max(k.angle(of: first), target))
    let excess = target - clamped
    if excess != 0 {
      // past the stop: the excess is dropped (never banked), only counted to recognise a push
      if d.pushDir != dir {
        d.push = 0
        d.pushDir = dir
      }
      d.push += abs(excess)
    } else if d.pushDir != 0 && dir != d.pushDir {
      d.push = 0
      d.pushDir = 0
    }
    mechanical = clamped
    let next = selection(from: shown, angle: mechanical)
    if next != shown {
      shown = next
      previewActive = true
      emit(.shown(next))
      if haptics.allow(at: clock.nowMs) { emit(.haptic(.detent)) }
    }
    if d.latched, let end = d.latchedLevel, shown != end {
      d.latched = false
      d.latchedLevel = nil
    }
    if !d.latched && d.pushDir != 0 && d.push >= k.endStopPushDegrees - 1e-9 {
      d.latched = true
      d.latchedLevel = shown
      endStop(d.pushDir)
    }
  }

  /// Hysteresis: leave the selected level's centre by changeAt (0.56) to change; every check is against the new centre,
  /// so the way back over the same boundary needs 1 − changeAt (0.44); one step may cross several levels.
  func selection(from s: TEEffortLevel, angle a: Double) -> TEEffortLevel {
    guard var i = offered.firstIndex(of: s) else { return real }
    // Keep the direction fixed across coincident stops, including a marked end followed by an unmarked tier.
    let start = k.angle(of: s)
    guard a != start else { return s }
    let direction = a > start ? 1 : -1
    while true {
      let center = k.angle(of: offered[i])
      let next = i + direction
      guard offered.indices.contains(next),
            (a - center) * Double(direction) + 1e-9 >= k.changeAt * abs(k.angle(of: offered[next]) - center)
      else { return offered[i] }
      i = next
    }
  }
}
