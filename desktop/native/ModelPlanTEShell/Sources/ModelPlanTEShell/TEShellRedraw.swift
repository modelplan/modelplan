// SPDX-License-Identifier: MIT
import Foundation

/// Whether the paused shell still owes the screen its newest state, and when to try again (#2487). A state change asks for
/// one display pass. A pass that never comes, gets no drawable, or whose drawable is never shown, would otherwise be the
/// last one: the animator reports a state only once. This holds no timer and no view, so every order is testable without a
/// drawable.
struct TEShellRedraw {
  enum Visibility {
    case visible
    /// Ordered in, but the window server reports it fully covered.
    case covered
    /// Closed, minimised, hidden, not in a window or without a size: nothing can be shown.
    case offScreen
  }
  /// While a window is covered its drawables may stay in use. It gets a few tries, then waits to be uncovered.
  static let coveredTries = 4
  /// Some displays never report a presentation time, so a dropped picture is drawn again only a few times per state.
  static let dropTries = 3
  static let longestDelay: TimeInterval = 2
  /// How long an asked-for pass may take before it counts as lost (#4096): several frames, so a normal one is never doubled.
  static let lostPassDelay: TimeInterval = 0.1

  /// No picture of the newest state was handed over, or the system let go of it.
  private(set) var isOwed = false
  private var misses = 0
  private var drops = 0
  /// The window was covered or off screen since `cameOnScreen` last ran.
  private(set) var wasHidden = false
  private var serial = 0

  /// There is a new state: it is owed until `submitted`, and the tries of the one before no longer count.
  mutating func stateChanged() { isOwed = true; misses = 0; drops = 0 }

  /// A display pass was asked for. The delay until the one retry should it never come; nil when nothing is owed or nothing
  /// can be shown. A lost retry is not followed by another: the debt waits for `cameOnScreen` or a new state.
  func passAsked(_ visibility: Visibility) -> TimeInterval? {
    isOwed && visibility != .offScreen ? Self.lostPassDelay : nil
  }

  /// A display pass had no drawable. The delay until the next try; nil to wait for `cameOnScreen` or a new state.
  mutating func missed(_ visibility: Visibility) -> TimeInterval? {
    isOwed = true
    if visibility != .visible { wasHidden = true }
    switch visibility {
    case .offScreen: return nil
    case .covered where misses >= Self.coveredTries: return nil
    case .covered, .visible: break
    }
    misses += 1
    return min(Self.longestDelay, 0.1 * pow(2, Double(min(misses, 8) - 1)))
  }

  /// A picture of the newest state was handed over. Returns its number for `dropped`.
  mutating func submitted() -> Int {
    isOwed = false
    misses = 0
    serial += 1
    return serial
  }

  /// The system let go of picture `number` without showing it. Only the newest one matters.
  mutating func dropped(_ number: Int, _ visibility: Visibility) -> TimeInterval? {
    if visibility != .visible { wasHidden = true }
    guard number == serial, !isOwed else { return nil }
    isOwed = true
    guard visibility == .visible, drops < Self.dropTries else { return nil }
    drops += 1
    return pow(2, Double(drops - 1)) / 60
  }

  /// The window is covered or off screen now.
  mutating func wentOutOfSight() { wasHidden = true }

  /// The window can show pictures: true when one is owed. Only a window that was hidden gets new tries for dropped pictures;
  /// a repeated notice for one that stayed visible must not keep a display that never reports a presentation drawing.
  mutating func cameOnScreen() -> Bool {
    misses = 0
    if wasHidden { drops = 0 }
    wasHidden = false
    return isOwed
  }
}
