// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface

/// W3: host window fitting and mounting. The mounted page is supplied by the host.
@MainActor struct CockpitWindowLayout {
  @MainActor enum Mount {
    case web(install: (CGRect, CGFloat) -> Void)
    case shell(any HardwareShell, install: (CockpitShellLayout, ShellLayout) -> Void)

    func place(_ fit: CockpitShellLayout) {
      switch self {
      case .web(let install): install(fit.webFrame, fit.scale)
      case .shell(let shell, let install): install(fit, shell.layout)
      }
    }
  }

  let shellSession: CockpitShellSession
  let screens: @MainActor () -> [CockpitScreen]
  let anchor: () -> CGRect?
  let statusScreen: () -> CGRect?
  let openPoint: () -> CGPoint?
  let size: () -> CockpitSize
  let usesTE: () -> Bool
  let currentLayout: () -> CockpitShellLayout?
  let windowFrame: () -> CGRect?
  let shutterScale: () -> CGFloat?
  let placementOverride: () -> (usable: CGRect, anchor: CGRect)?

  /// One decision for the Glance key and the open. Only the open applies it to the session.
  func openPlacement(_ entry: CockpitDeckPlacement.Entry) -> (CockpitScreen, CockpitDeckPlacement.Result)? {
    let displays = screens()
    guard placementOverride() == nil, let home = attachedFit(),
          let click = CockpitDeckPlacement.display(of: entry, displays: displays, clickDisplay: clickDisplay()?.frame),
          let decided = CockpitDeckPlacement.resolve(
            entry: entry, displays: displays, clickDisplay: click.frame, mark: anchor(), records: shellSession.records(on: displays),
            size: home.fit.frame.size, handle: home.fit.scaledTitleDragFrame, underMark: { _, _ in home.fit.frame }) else { return nil }
    return (click, decided)
  }

  /// The Deck's centre on its display, in top-left screen fractions for the small screen on the key.
  func deckPlace(fromGlance frame: CGRect) -> CGPoint? {
    guard let (click, result) = openPlacement(.glanceExpand(frame)) else { return nil }
    let display = screens().first { $0.frame == result.display } ?? click
    let visible = display.visibleFrame
    guard visible.width > 0, visible.height > 0 else { return nil }
    return CGPoint(x: (result.frame.midX - visible.minX) / visible.width,
                   y: (visible.maxY - result.frame.midY) / visible.height)
  }

  /// P2-50: the display an entry was made on (D627): the app's target, else the display of the click point, else the
  /// menu bar icon's. Rules 1 and 2 are decided on it.
  func clickDisplay() -> CockpitScreen? {
    let displays = screens()
    if let target = statusScreen(), let screen = displays.first(where: { $0.frame == target }) { return screen }
    return CockpitScreenSelection.openScreen(point: openPoint(), anchor: anchor(), screens: displays)
  }
  /// P2-50: the record key of a display, and of the display that holds most of a placed frame.
  func recordKey(of display: CockpitScreen) -> String { CockpitDeckPlacement.key(for: display) }
  func recordKey(placed frame: CGRect) -> String? { display(holding: frame).map { recordKey(of: $0) } }
  func display(holding frame: CGRect) -> CockpitScreen? { CockpitScreenSelection.overlapping(frame, in: screens()) }
  /// P2-50: the display whose record a detached layout reads: the display of the open being laid out, else the display the
  /// window is on, else the clicked one. (Before P2-50 one origin was kept per whole display arrangement.)
  func recordDisplay() -> CockpitScreen? {
    let displays = screens()
    if let opening = shellSession.openingDisplay, let screen = displays.first(where: { $0.frame == opening }) { return screen }
    if let frame = windowFrame(), !frame.isEmpty, let screen = display(holding: frame) { return screen }
    return clickDisplay()
  }
  func recordKey() -> String? { recordDisplay().map { recordKey(of: $0) } }
  /// #3156: a dragged place keeps its display as a commanded one does. After the displays are rearranged the window's old
  /// coordinates can lie on another display, so the open TE Deck's place is kept with the display it was first laid out
  /// on. It is kept unclamped, as the record has it.
  private func keepDisplay() {
    guard usesTE(), shellSession.detached, shellSession.placed == nil, let screen = recordDisplay() else { return }
    let key = recordKey(of: screen)
    guard let origin = shellSession.origin(for: key, on: screen.frame) else { return }
    shellSession.placed = .init(origin: origin, key: key, display: screen.frame)
  }
  /// Where a detached cockpit was: the open TE Deck's kept place (a command's or its record's), else the origin remembered for its display, else the laid-out
  /// window's own.
  private var detachedOrigin: CGPoint? {
    if let placed = shellSession.placed {
      return CockpitShellSession.translate(placed.origin, from: placed.display, to: screens().first { recordKey(of: $0) == placed.key }?.frame)
    }
    if let screen = recordDisplay(), let remembered = shellSession.origin(for: recordKey(of: screen), on: screen.frame) { return remembered }
    guard let frame = windowFrame(), !frame.isEmpty else { return nil }
    return frame.origin
  }
  /// The usable frame and icon rect the layout is fitted to. D627 (owner 12-08, supersedes G3-128): attached (an open,
  /// the rack, the catch zone and a put back) it is the app's target display (`statusScreen`: the clicked icon's
  /// display, else the widget's), under the icon there, else from that menu bar's right edge (D378). Build 14c (G3-79): a
  /// detached cockpit stays on the display its remembered origin is on while that is still a display; otherwise a
  /// detached open goes to the display the user clicked on (the widget's), and only without a click to the icon's
  /// display. The icon rect is the real icon only on its own display; elsewhere the cockpit opens at that display's
  /// top right, as with no icon.
  func environment() -> (CGRect, CGRect)? {
    if let verificationPlacement = placementOverride() { return (verificationPlacement.usable, verificationPlacement.anchor) }
    let displays = self.screens(), requested = anchor()
    var remembered: CockpitScreen?
    if shellSession.detached, let origin = detachedOrigin {
      // The stored layout only: `hullBottomInset` may fall back to `placement()`, which re-enters `environment()`
      // here, so before the first layout (a detached reopen with a remembered origin) that pair recursed until
      // the stack overflowed and the test process died with signal 11.
      if let layout = currentLayout() {
        remembered = CockpitScreenSelection.replayFrame(origin: origin, size: layout.frame.size, screens: displays, bottomOverhang: layout.hullBottomInset, handle: layout.scaledTitleDragFrame)
          .flatMap { CockpitScreenSelection.overlapping($0, in: displays) }
      } else {
        remembered = coldReplayScreen(origin: origin, displays: displays, requested: requested)
      }
    }
    // D627: attached, the app's target display; the click point only places a detached open.
    let asked = shellSession.detached
      ? CockpitScreenSelection.openScreen(point: openPoint(), anchor: requested, screens: displays)
      : CockpitScreenSelection.attachedScreen(target: statusScreen(), anchor: requested, screens: displays)
    guard let screen = remembered ?? asked else { return nil }
    // D378: no visible status item (the app's anchor is nil when it is hidden, not visible, occluded or off every
    // screen): the menu bar's edge right of the notch. An icon on another display: attached (D627), that display's
    // menu bar edge with the launch tower; detached, its top right (G3-46).
    guard let requested else { return (screen.visibleFrame, CockpitShellLayout.menuBarEdgeAnchor(screen: screen)) }
    let elsewhere = shellSession.detached
      ? CockpitShellLayout.hiddenIconAnchor(usable: screen.visibleFrame) : CockpitShellLayout.menuBarEdgeAnchor(screen: screen)
    let icon = screen.frame.intersects(requested) ? requested : elsewhere
    return (screen.visibleFrame, icon)
  }
  /// D500/D204 (macrev2-1349-1): before the first layout the window's size is not known, and it depends on the display it
  /// is fitted to (a short display caps it). The display of a remembered detached origin is the one whose OWN fit, replayed at
  /// that origin, lands on that same display, so `placement()` (which replays the chosen display's fit) keeps the origin. The
  /// first display in the list that is consistent wins; none (a display that moved away) leaves the open to the click.
  private func coldReplayScreen(origin: CGPoint, displays: [CockpitScreen], requested: CGRect?) -> CockpitScreen? {
    for display in displays {
      let icon = requested.map { display.frame.intersects($0) ? $0 : CockpitShellLayout.hiddenIconAnchor(usable: display.visibleFrame) }
        ?? CockpitShellLayout.menuBarEdgeAnchor(screen: display)
      guard let fit = CockpitShellLayout.fit(usable: display.visibleFrame, anchor: icon, shutterClosed: shellSession.shutterClosed, size: size(),
                                             screenWidth: display.frame.width, basis: sizeBasis(), usesTE: usesTE()),
            let replayed = CockpitScreenSelection.replayFrame(origin: origin, size: fit.frame.size, screens: displays, bottomOverhang: fit.hullBottomInset, handle: fit.scaledTitleDragFrame),
            let landed = CockpitScreenSelection.overlapping(replayed, in: displays), landed.frame == display.frame else { continue }
      return display
    }
    return nil
  }
  /// Where Put back takes the cockpit: the attached fit on the display an attached open uses. The catch zone, the
  /// rack and the put back all use this one frame; a detached layout's own frame can be another display's
  /// (post-merge sample 11-11: after a drop on another display the put back must still go home).
  func attachedHome() -> CGRect? { attachedFit()?.fit.frame }
  /// The attached place on one display, whichever display the app aims at.
  func attachedHome(on screen: CockpitScreen) -> CGRect? {
    if placementOverride() != nil { return attachedHome() }
    let icon = anchor().flatMap { screen.frame.intersects($0) ? $0 : nil } ?? CockpitShellLayout.menuBarEdgeAnchor(screen: screen)
    return CockpitShellLayout.fit(usable: screen.visibleFrame, anchor: icon, shutterClosed: shellSession.shutterClosed, size: size(),
                                  screenWidth: screen.frame.width, basis: sizeBasis(), keepingScale: shutterScale(), usesTE: usesTE())?.frame
  }
  /// The attached fit, the usable frame and the icon rect it was fitted to.
  func attachedFit() -> (fit: CockpitShellLayout, usable: CGRect, icon: CGRect)? {
    let detached = shellSession.detached
    shellSession.detached = false; defer { shellSession.detached = detached }
    guard let (usable, icon) = environment(),
          let fit = CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: shellSession.shutterClosed, size: size(),
                                           screenWidth: screenWidth(usable), basis: sizeBasis(), keepingScale: shutterScale(), usesTE: usesTE()) else { return nil }
    return (fit, usable, icon)
  }
  /// CKP-SHELL-33: the menu bar icon the rack hangs from, only while it is a real icon on the attached cockpit's display.
  /// D378: with no visible icon, the menu bar's edge right of the notch the attached cockpit anchors to.
  func rackIcon() -> CGRect? {
    guard !usesTE(), let (_, usable, icon) = attachedFit(), icon.width > 0, icon.height > 0,
          [icon.minX, icon.minY, icon.width, icon.height].allSatisfy(\.isFinite) else { return nil }
    if let requested = anchor(), icon == requested { return icon }
    guard let screen = screens().first(where: { $0.visibleFrame == usable }),
          icon == CockpitShellLayout.menuBarEdgeAnchor(screen: screen) else { return nil }
    return icon
  }
  /// G3-132 (owner, 11-18): one cockpit size on every display, from the smallest connected display. It depends only on
  /// the displays, so a drag between them never resizes the cockpit; a configuration change relayouts (the
  /// `didChangeScreenParametersNotification` observer). The test placement seam fits its own usable frame alone.
  func sizeBasis() -> CockpitSizeBasis? {
    if placementOverride() != nil { return nil }
    return CockpitSizeBasis(screens: screens())
  }
  /// D66: Auto judges the full width of a display, whatever the Dock takes (G3-132: the smallest display's, `sizeBasis`).
  private func screenWidth(_ usable: CGRect) -> CGFloat {
    screens().first { $0.visibleFrame == usable }?.frame.width ?? usable.width
  }
  /// The fit and the window frame an open or a relayout uses. Build 14c (G3-79): a detached cockpit's remembered
  /// origin is replayed only while it is still on some display; otherwise the cockpit takes its attached place on
  /// the display `environment()` chose (attached: the app's target, D627; detached: the click's).
  func placement(keepingScale: CGFloat? = nil) -> (fit: CockpitShellLayout, frame: CGRect)? {
    keepDisplay()
    guard let (usable, icon) = environment(),
          let fit = CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: shellSession.shutterClosed, size: size(), screenWidth: screenWidth(usable),
                                           basis: sizeBasis(), keepingScale: keepingScale, usesTE: usesTE()) else { return nil }
    guard shellSession.detached else { return (fit, grownFrame(for: fit) ?? fit.frame) }
    if placementOverride() != nil { return (fit, fit.clamping(origin: detachedOrigin ?? fit.frame.origin, usable: usable)) }
    let replayed = detachedOrigin.flatMap { CockpitScreenSelection.replayFrame(origin: $0, size: fit.frame.size, screens: screens(), bottomOverhang: fit.hullBottomInset, handle: fit.scaledTitleDragFrame) }
    return (fit, replayed ?? fit.frame)
  }

  /// P2-50 rule 3: while the panel sits where Glance grew it, an attached layout keeps that place (same top edge).
  private func grownFrame(for fit: CockpitShellLayout) -> CGRect? {
    guard placementOverride() == nil, let glance = shellSession.glanceGrown else { return nil }
    return CockpitDeckPlacement.grownFrame(from: glance, size: fit.frame.size, displays: screens())
  }

  /// Apply the frame in the order the web page, porthole and title hit area expect.
  static func applyLayout(_ fit: CockpitShellLayout, to window: NSWindow, contentSize: CGSize,
                          mount: Mount, layoutPorthole: () -> Void, titleDrag: () -> NSView?) {
    window.contentView?.setBoundsSize(contentSize)
    mount.place(fit)
    layoutPorthole()
    titleDrag()?.frame = fit.scaledTitleDragFrame
  }
}
