// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

/// #2607, second version. For Glance compare the two top centres, the shared anchor of the growing frames.
/// For the widget compare the key with the Deck's centre. All coordinates are in screen points.
public struct TEDeckArrival {
  public let target: CGRect
  public let far: Bool
  public let reduced: Bool
  public let offset: CGPoint
  public internal(set) var duration: TimeInterval
  public var delay: Duration { far ? .milliseconds(90) : .zero }
  public var keepsOutline: Bool { far && reduced }
  public var finished: (@MainActor () -> Void)?

  public init(landing: CockpitDeckPlacement.Result, point: CGPoint, glance: CGRect?, reduced: Bool) {
    target = landing.frame
    self.reduced = reduced
    let from = glance.map { CGPoint(x: $0.midX, y: $0.maxY) } ?? point
    let dx = from.x - target.midX
    let dy = from.y - (glance == nil ? target.midY : target.maxY)
    let distance = hypot(dx, dy)
    far = landing.source != .glance && distance > 160
    duration = reduced ? 0.15 : (far || glance != nil ? 0.24 : 0.20)
    let travel: CGFloat = reduced || distance == 0 ? 0 : (far ? 24 : (glance == nil ? 10 : 0))
    offset = distance == 0 ? .zero : CGPoint(x: dx * travel / distance, y: dy * travel / distance)
  }
}

/// P2-50, #2624: where the full panel (the Deck) opens, as one pure decision. Displays, the menu bar mark, the remembered
/// places and the entry go in; the frame and where it came from come out.
///
/// 1. One place per display. Never dragged there: under the menu bar mark, on the display of the press.
/// 2. Dragged: every entry opens it at its last place on the display of the press, a press in Glance too.
/// 3. Never dragged and opened from Glance: it grows where Glance stands; the top edge stays, and it is tucked into the
///    display when it does not fit. This place is never written to a record.
/// 4. Glance pulled down and let go: the Deck stands where it was let go, and the caller remembers that place.
/// 5. Let go within `snapDistance` of the place under the mark, by either drag, it goes there and counts as never dragged.
/// 6. A panel that is already open on the display of the press is only brought to the front: its frame is returned
///    unchanged. A press on another display brings it to its place there, by the rules above.
/// 7. Only the user's own drag writes a record (the callers write; this function never does). A put back clears the
///    record of the display the panel was on.
/// 8. A record that lies mostly off screen is pulled into the visible area of the display of the press (D635). A record of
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
    /// Glance was pulled down and let go: its frame where it was let go.
    case glanceReleased(CGRect)
    /// The panel is already open (its frame): it is only brought to the front.
    case alreadyOpen(CGRect)
  }
  public enum Source: Equatable, Sendable {
    /// Rule 1: under the menu bar mark.
    case underMark
    /// Rule 2: the record of the clicked display.
    case record
    /// Rule 8: the record was mostly off screen; the frame is its pulled-back replacement.
    case pulledBack
    /// Rule 3: grown from Glance.
    case glance
    /// Rule 4: where the pulled Glance was let go (the caller remembers it).
    case released
    /// Rule 6: not moved.
    case unchanged
  }
  public struct Result: Equatable, Sendable {
    public let frame: CGRect
    public let source: Source
    /// The frame of the display the panel ends on.
    public let display: CGRect?
    public init(frame: CGRect, source: Source, display: CGRect?) {
      self.frame = frame
      self.source = source
      self.display = display
    }
  }

  /// #2624: a drag that ends this near the place under the mark ends in it.
  public static let snapDistance: CGFloat = 32
  /// Rule 5, measured between the top-left corners (the corner that stays when the panel's height changes).
  public static func snaps(_ frame: CGRect, to home: CGRect) -> Bool {
    hypot(frame.minX - home.minX, frame.maxY - home.maxY) <= snapDistance
  }

  /// The key a display's record is kept under: the display itself, else its frame.
  public static func key(for display: CockpitScreen) -> String { display.identity ?? key(for: display.frame) }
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

  /// The display whose place an entry asks for: the one Glance is on, else the one it was made on (`clickDisplay`), else the first.
  public static func display(of entry: Entry, displays: [CockpitScreen], clickDisplay: CGRect?) -> CockpitScreen? {
    switch entry {
    case .glanceExpand(let glance), .glanceReleased(let glance):
      if [glance.minX, glance.minY, glance.width, glance.height].allSatisfy(\.isFinite),
         let screen = CockpitScreenSelection.overlapping(glance, in: displays) { return screen }
    case .open, .alreadyOpen: break
    }
    return clickDisplay.flatMap { frame in displays.first { $0.frame == frame } } ?? displays.first
  }

  /// `clickDisplay` is the frame of the display the entry was made on (the app's target, D627); nil or a display that is
  /// not connected falls back to the first display. `underMark` is the attached place for a display and the mark's rect
  /// on it. `size` and `handle` are the panel's size and its title strip in window points.
  public static func resolve(entry: Entry, displays: [CockpitScreen], clickDisplay: CGRect?, mark: CGRect?, records: [Record],
                             size: CGSize, handle: CGRect, underMark: (CockpitScreen, CGRect?) -> CGRect?) -> Result? {
    if case .alreadyOpen(let current) = entry {
      return Result(frame: current, source: .unchanged, display: CockpitScreenSelection.overlapping(current, in: displays)?.frame)
    }
    guard size.width > 0, size.height > 0,
          let screen = display(of: entry, displays: displays, clickDisplay: clickDisplay) else { return nil }
    if case .glanceReleased(let glance) = entry, let frame = grownFrame(from: glance, size: size, displays: displays) {
      if let home = underMark(screen, mark), snaps(frame, to: home) { return Result(frame: home, source: .underMark, display: screen.frame) }
      return Result(frame: frame, source: .released, display: screen.frame)
    }
    if let record = records.first(where: { $0.display == screen.frame }), record.origin.x.isFinite, record.origin.y.isFinite {
      let rect = CGRect(origin: record.origin, size: size)
      if CockpitScreenSelection.visibleFraction(rect, in: displays.map(\.visibleFrame)) < CockpitScreenSelection.mostlyOffScreenBelow {
        return Result(frame: CockpitScreenSelection.centered(size, in: screen.visibleFrame, handle: handle), source: .pulledBack, display: screen.frame)
      }
      if let frame = CockpitScreenSelection.replayFrame(origin: record.origin, size: size, screens: displays, handle: handle) {
        return Result(frame: frame, source: .record, display: CockpitScreenSelection.overlapping(frame, in: displays)?.frame ?? screen.frame)
      }
    }
    if case .glanceExpand(let glance) = entry, let frame = grownFrame(from: glance, size: size, displays: displays) {
      return Result(frame: frame, source: .glance, display: screen.frame)
    }
    guard let home = underMark(screen, mark) else { return nil }
    return Result(frame: home, source: .underMark, display: screen.frame)
  }
}
