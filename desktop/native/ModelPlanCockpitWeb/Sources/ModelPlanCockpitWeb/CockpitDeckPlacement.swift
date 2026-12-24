// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

/// P2-50: where the full panel (the Deck) opens, as one pure decision. Displays, the menu bar mark, the remembered places
/// and the entry go in; the frame and where it came from come out.
///
/// 1. Never dragged: under the menu bar mark, on the display that was clicked (D627).
/// 2. Dragged: every entry that opens a closed panel (widget tile or top key, menu, shortcut, mark) opens it at its last
///    place on the display that was clicked. Places are kept per display; a display without one uses rule 1.
/// 3. Glance grows into the panel where it stands: the top edge stays, the panel is tucked into the display when it
///    does not fit. This place is never written to a record.
/// 4. A panel that is already open on the display of the press is only brought to the front: its frame is returned
///    unchanged. A press on another display moves it there; that is the app's entry rule (#2624), not this function's.
/// 5. Only the user's own drag writes a record (the callers write; this function never does). A put back clears the
///    record of the display the panel was on.
/// 6. A record that lies mostly off screen is pulled into the visible area of the clicked display (D635). A record of
///    a display that is not connected is not consulted and not deleted, so it is used again when the display returns.
public enum CockpitDeckPlacement {
  /// One remembered place: the display it belongs to (its frame) and the panel's origin on it.
  public struct Record: Equatable, Sendable {
    public let display: CGRect
    public let origin: CGPoint
    public init(display: CGRect, origin: CGPoint) { self.display = display; self.origin = origin }
  }
  public enum Entry: Equatable, Sendable {
    /// The widget's tile or top key, the menu, the shortcut or the mark: a closed panel is opened.
    case open
    /// Glance (its frame in screen coordinates) grows into the panel.
    case glanceExpand(CGRect)
    /// The panel is already open (its frame): it is only brought to the front.
    case alreadyOpen(CGRect)
  }
  public enum Source: Equatable, Sendable {
    /// Rule 1: under the menu bar mark.
    case underMark
    /// Rule 2: the record of the clicked display.
    case record
    /// Rule 6: the record was mostly off screen; the frame is its pulled-back replacement (the caller keeps it as the record).
    case pulledBack
    /// Rule 3: grown from Glance.
    case glance
    /// Rule 4: not moved.
    case unchanged
  }
  public struct Result: Equatable, Sendable {
    public let frame: CGRect
    public let source: Source
    /// The frame of the display the panel ends on.
    public let display: CGRect?
  }

  /// The key a display's record is kept under (the same string wherever the display is described).
  public static func key(for display: CGRect) -> String {
    "\(display.minX),\(display.minY),\(display.width),\(display.height)"
  }

  /// Rule 3: a panel of `size` whose top edge is Glance's and whose middle is Glance's, moved just enough to lie inside
  /// the visible frame of the display Glance is on. Nil when Glance is on no display.
  public static func grownFrame(from glance: CGRect, size: CGSize, displays: [CockpitScreen]) -> CGRect? {
    guard [glance.minX, glance.minY, glance.width, glance.height].allSatisfy(\.isFinite), size.width > 0, size.height > 0,
          let screen = CockpitScreenSelection.overlapping(glance, in: displays) else { return nil }
    let rect = CGRect(x: (glance.midX - size.width / 2).rounded(), y: glance.maxY - size.height, width: size.width, height: size.height)
    return CockpitScreenSelection.clamp(rect, into: screen.visibleFrame)
  }

  /// `clickDisplay` is the frame of the display the entry was made on (the app's target, D627); nil or a display that is
  /// not connected falls back to the first display. `underMark` is the attached place for a display and the mark's rect
  /// on it. `size` and `handle` are the panel's size and its title strip in window points.
  public static func resolve(entry: Entry, displays: [CockpitScreen], clickDisplay: CGRect?, mark: CGRect?, records: [Record],
                             size: CGSize, handle: CGRect, underMark: (CockpitScreen, CGRect?) -> CGRect?) -> Result? {
    if case .alreadyOpen(let current) = entry {
      return Result(frame: current, source: .unchanged, display: CockpitScreenSelection.overlapping(current, in: displays)?.frame)
    }
    if case .glanceExpand(let glance) = entry, let frame = grownFrame(from: glance, size: size, displays: displays) {
      return Result(frame: frame, source: .glance, display: CockpitScreenSelection.overlapping(frame, in: displays)?.frame)
    }
    guard size.width > 0, size.height > 0,
          let screen = clickDisplay.flatMap({ frame in displays.first { $0.frame == frame } }) ?? displays.first else { return nil }
    if let record = records.first(where: { $0.display == screen.frame }), record.origin.x.isFinite, record.origin.y.isFinite {
      let rect = CGRect(origin: record.origin, size: size)
      if CockpitScreenSelection.visibleFraction(rect, in: displays.map(\.visibleFrame)) < CockpitScreenSelection.mostlyOffScreenBelow {
        return Result(frame: CockpitScreenSelection.centered(size, in: screen.visibleFrame, handle: handle), source: .pulledBack, display: screen.frame)
      }
      if let frame = CockpitScreenSelection.replayFrame(origin: record.origin, size: size, screens: displays, handle: handle) {
        return Result(frame: frame, source: .record, display: CockpitScreenSelection.overlapping(frame, in: displays)?.frame ?? screen.frame)
      }
    }
    guard let home = underMark(screen, mark) else { return nil }
    return Result(frame: home, source: .underMark, display: screen.frame)
  }
}
