// SPDX-License-Identifier: MIT
import Foundation

/// When a control acts (D26 §7.1, merged spec 二·9).
public enum TEActivation: Sendable, Equatable {
  /// View keys (range, 全部, 1–4, 翻页, pages, models, 提醒): act at press-down.
  case onPress
  /// The shared cancelable commit (收起, screen plates, subscription management, Quota Gauge tiles, tour and invite keys):
  /// press gives feedback only; the release re-checks target, pointer, enabled, form and object before it acts.
  case onRelease
}

/// One pressable control as the press machine sees it.
public struct TEPressControl: Equatable, Sendable {
  public var id: String
  public var kind: TEPressKind
  public var activation: TEActivation
  /// Plates and tiles also cancel after this much travel from the press point (TOK26 commit.slopPx); nil for keys,
  /// which cancel only when the pointer slides off them.
  public var cancelTravelPt: Double?
  public init(id: String, kind: TEPressKind, activation: TEActivation, cancelTravelPt: Double? = nil) {
    self.id = id
    self.kind = kind
    self.activation = activation
    self.cancelTravelPt = cancelTravelPt
  }
}

public enum TEPressIgnoreReason: String, Sendable {
  /// Right or middle button, or a non-primary pointer.
  case notPrimaryButton
  /// A synthetic event (an accessibility or scripted click is not a press; keyboard activation has its own entry).
  case synthetic
  /// Disabled controls do not move, sound or vibrate.
  case disabled
  /// Keyboard auto-repeat never presses again.
  case keyRepeat
  /// An event for a pointer that is not the one holding the press.
  case otherPointer
  /// A release or move with no press held.
  case noPress
}

public enum TECommitDropReason: String, Sendable {
  case slidOff, travelled, releasedOutside, disabled, formChanged, objectChanged, wrongButton
}

public enum TEPressEvent: Equatable, Sendable {
  /// The pressed look starts.
  case pressed(String)
  /// The control acts.
  case activated(String)
  /// The press was cancelled by one of the shared sources (no activation follows).
  case cancelled(String, TECancelSource)
  /// A pending commit was dropped (slide-off, travel, release outside, or the re-check failed).
  case commitDropped(String, TECommitDropReason)
  /// A newer press replaced this one (its pending commit is dropped).
  case superseded(String)
  case ignored(TEPressIgnoreReason)
}

/// Press, commit and cancel for every key and plate of the three forms (D26 §7.1, merged spec 三·2): one press at a
/// time, primary button only, the pressed look lasts at least 80 ms from press-down, eight shared cancel sources.
/// Pure logic: the host feeds pointer, keyboard and system events and reads `isPressed`; it calls `poll()` at
/// `nextDeadlineMs` so a release that waits out the minimum hold ends on time.
public final class TEPressMachine {
#if DEBUG
  public var params: TEControlParameters.Press
#else
  public let params: TEControlParameters.Press
#endif
  private let clock: TEControlClock

  private struct Held {
    var control: TEPressControl
    var pointerId: Int?
    var downAt: Double
    var downPoint: TEPoint
    var objectToken: String?
    var formToken: String?
    var commitAlive: Bool
  }

  private var held: Held?
  /// Called with the control id at every real pointer-up that ends a held press, before the commit re-check. It is a
  /// side output only: the events pointerUp returns, and so the commit, are unchanged (P2-25 release cue).
  public var onRelease: ((String) -> Void)?
  /// Controls whose pressed look is still waiting out the minimum hold: id -> release time.
  private var releasing: [String: Double] = [:]

  public init(params: TEControlParameters.Press = TEControlParameters.d26.press, clock: TEControlClock) {
    self.params = params
    self.clock = clock
  }

  /// The control holding the press, if any.
  public var heldControl: String? { held?.control.id }

  /// Whether the control shows pressed now (held, or a released press still inside its minimum hold).
  public func isPressed(_ id: String) -> Bool {
    if held?.control.id == id { return true }
    if let until = releasing[id] { return clock.nowMs < until }
    return false
  }

  /// The next time `poll()` has work (a minimum hold ending), or nil.
  public var nextDeadlineMs: Double? {
    releasing.values.filter { $0 > clock.nowMs }.min()
  }

  /// Drops finished minimum holds.
  public func poll() {
    let now = clock.nowMs
    releasing = releasing.filter { $0.value > now }
  }

  // MARK: pointer

  /// Press-down. outsideDistance is not needed: the host routes a down only to the control under the pointer.
  @discardableResult
  public func pointerDown(_ control: TEPressControl, button: TEPointerButton, pointerId: Int, at point: TEPoint,
                          isPrimaryPointer: Bool = true, trusted: Bool = true, enabled: Bool = true,
                          objectToken: String? = nil, formToken: String? = nil) -> [TEPressEvent] {
    guard trusted else { return [.ignored(.synthetic)] }
    guard button == .primary, isPrimaryPointer else { return [.ignored(.notPrimaryButton)] }
    guard enabled else { return [.ignored(.disabled)] }
    var events: [TEPressEvent] = []
    if let old = held {
      // a newer press: the old one ends now (its commit is dropped) and keeps its minimum hold
      endLook(old)
      held = nil
      events.append(.superseded(old.control.id))
    }
    held = Held(control: control, pointerId: pointerId, downAt: clock.nowMs, downPoint: point, objectToken: objectToken,
                formToken: formToken, commitAlive: control.activation == .onRelease)
    releasing[control.id] = nil
    events.append(.pressed(control.id))
    if control.activation == .onPress { events.append(.activated(control.id)) }
    return events
  }

  /// Pointer movement while held. outsideDistance: 0 inside the control's target, else the distance outside it (pt).
  @discardableResult
  public func pointerMove(pointerId: Int, to point: TEPoint, outsideDistance: Double) -> [TEPressEvent] {
    guard var h = held else { return [] }
    guard h.pointerId == pointerId else { return [.ignored(.otherPointer)] }
    guard h.commitAlive else { return [] }
    if outsideDistance >= params.slideOutPt {
      h.commitAlive = false
      held = h
      return [.commitDropped(h.control.id, .slidOff)]
    }
    if let slop = h.control.cancelTravelPt, h.downPoint.distance(to: point) > slop {
      h.commitAlive = false
      held = h
      return [.commitDropped(h.control.id, .travelled)]
    }
    return []
  }

  /// Release. The commit re-checks: same pointer, primary button, still on the target, enabled, same form, same object.
  @discardableResult
  public func pointerUp(pointerId: Int, button: TEPointerButton = .primary, outsideDistance: Double, enabled: Bool = true,
                        objectToken: String? = nil, formToken: String? = nil) -> [TEPressEvent] {
    guard let h = held else { return [.ignored(.noPress)] }
    guard h.pointerId == pointerId else { return [.ignored(.otherPointer)] }
    held = nil
    endLook(h)
    onRelease?(h.control.id)
    guard h.control.activation == .onRelease else { return [] }
    guard h.commitAlive else { return [] }
    let id = h.control.id
    if button != .primary { return [.commitDropped(id, .wrongButton)] }
    if outsideDistance >= params.slideOutPt { return [.commitDropped(id, .releasedOutside)] }
    if !enabled { return [.commitDropped(id, .disabled)] }
    if formToken != h.formToken { return [.commitDropped(id, .formChanged)] }
    if objectToken != h.objectToken { return [.commitDropped(id, .objectChanged)] }
    return [.activated(id)]
  }

  /// One of the shared cancel sources. pointerCancel needs the holding pointer; lostCapture, controlRemoved and
  /// controlDisabled need the holding control (another control's capture or removal does not cancel this press).
  @discardableResult
  public func cancel(_ source: TECancelSource, pointerId: Int? = nil, controlId: String? = nil) -> [TEPressEvent] {
    guard let h = held else { return [] }
    switch source {
    case .pointerCancel:
      if let p = pointerId, p != h.pointerId { return [] }
    case .lostCapture, .controlRemoved, .controlDisabled:
      if let c = controlId, c != h.control.id { return [] }
    case .windowResignedKey, .formChanged, .systemSleep, .escape:
      break
    }
    held = nil
    if source == .controlRemoved { releasing[h.control.id] = nil } else { endLook(h) }
    return [.cancelled(h.control.id, source)]
  }

  // MARK: keyboard

  /// Return / Space on a focused control: its own activation entry (never a synthetic click). Auto-repeat is ignored;
  /// the pressed look lasts the minimum hold.
  @discardableResult
  public func keyActivate(_ control: TEPressControl, isRepeat: Bool, enabled: Bool = true) -> [TEPressEvent] {
    guard !isRepeat else { return [.ignored(.keyRepeat)] }
    guard enabled else { return [.ignored(.disabled)] }
    var events: [TEPressEvent] = []
    if let old = held {
      // a newer press from any device supersedes the held one: its pending commit can no longer fire (macrevb-1820-3)
      endLook(old)
      held = nil
      events.append(.superseded(old.control.id))
    }
    releasing[control.id] = clock.nowMs + params.minHoldFromDownMs
    return events + [.pressed(control.id), .activated(control.id)]
  }

  // MARK: private

  private func endLook(_ h: Held) {
    let until = h.downAt + params.minHoldFromDownMs
    if until > clock.nowMs { releasing[h.control.id] = until } else { releasing[h.control.id] = nil }
  }
}
