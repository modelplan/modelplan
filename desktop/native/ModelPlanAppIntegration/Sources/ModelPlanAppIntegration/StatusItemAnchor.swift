// SPDX-License-Identifier: MIT
import AppKit

/// Build 5 (owner 11-25, menu-bar binding): the rect the attached cockpit and its launch rack hang from.
///
/// The status item button's window is not a reliable source on its own. Before the menu bar has laid the item out
/// (first open, a length change from the automatic display, a display change) its window can sit at a parking frame,
/// for example x 0 in the menu bar band or below the screen. With several displays the item also has a copy on every
/// menu bar, and the one window AppKit hands back is the copy on whichever menu bar laid it out last. The old anchor
/// accepted any frame that merely touched a display, so the cockpit opened at the display's left edge with the rack at
/// its top-left corner, or under another display's copy of the item.
///
/// The anchor is therefore resolved from two facts:
/// - the window rect, accepted only when its centre is inside some display's menu bar band (the same placement rule as
///   the U6 frame sampler), and
/// - the click that opened the cockpit: the mouse-down's own screen point and where in the button it was pressed, which
///   names the copy the user actually clicked, even if AppKit later reports the item's window elsewhere.
/// While the click is current (same display arrangement), the anchor stays on the clicked display whatever the item's
/// width (see `resolve`). Without one, `placement` picks the display the user acted on and only that display's own
/// reported copy (b8-owner-20: never a projected one), and never a copy behind the notch (build 6, owner 11-27):
/// AppKit reports such a copy as visible and on screen, and the cockpit then opened just left of the notch on the built-in display. With no visible copy the anchor is nil (D378:
/// the notch fallback on the status item's display).
///
/// Reference: Pulse@7668384cbcf357bba7dee4af85b4052a59c6e35d Sources/Pulse/Panel/PanelPlacement.swift (placement is
/// re-derived from the current screen geometry on every placement, never from a frame cached for another arrangement).
struct StatusItemAnchor: Equatable {
    struct Display: Equatable {
        let frame: CGRect, visibleFrame: CGRect
        /// b8-owner-20 (macrev2-1362-1): the display's stable identity (`NSScreenNumber`), nil for synthetic displays.
        /// An acted-on display is followed by it, not by a global point another display can take over after a swap.
        let id: UInt32?
        /// Build 6 (owner 11-27): the global x of the camera housing's right edge on a display with a notch, nil
        /// without one. The menu bar shows status items only right of it; a copy at or left of it is behind the notch.
        let notchRightEdge: CGFloat?
        init(frame: CGRect, visibleFrame: CGRect, notchRightEdge: CGFloat? = nil, id: UInt32? = nil) {
            self.frame = frame; self.visibleFrame = visibleFrame; self.notchRightEdge = notchRightEdge; self.id = id
        }
        /// `NSScreen.screens` order: the first is the primary display (the one with the menu bar in the arrangement).
        @MainActor static func system() -> [Display] {
            unique(NSScreen.screens.map { Display(frame: $0.frame, visibleFrame: $0.visibleFrame, notchRightEdge: notchRightEdge($0),
                                           id: ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value) })
        }
        /// D518 scenario 11: mirrored displays share one frame and one menu bar; they count as one display.
        static func unique(_ displays: [Display]) -> [Display] {
            var seen = [CGRect](), result = [Display]()
            for display in displays where !seen.contains(display.frame) { seen.append(display.frame); result.append(display) }
            return result
        }
        /// The unobscured top-right area ends at the notch; measured from the right edge by that area's width, so it
        /// does not depend on the coordinate space AppKit reports the area in (same rule as `CockpitScreen`, D378).
        @MainActor static func notchRightEdge(_ screen: NSScreen) -> CGFloat? {
            guard screen.safeAreaInsets.top > 0, let right = screen.auxiliaryTopRightArea, right.width > 0,
                  right.width < screen.frame.width else { return nil }
            return screen.frame.maxX - right.width
        }
    }
    /// The icon as the click saw it, in global screen coordinates.
    let rect: CGRect
    /// The press point on screen, from the mouse-down event itself (never the live cursor).
    let point: CGPoint
    /// The display arrangement at the press; another arrangement (a display added, removed, moved or woken with a new
    /// layout) makes the click stale.
    let displays: [CGRect]

    /// The click on the status button: `pointer` is the mouse-down's screen point and `local` the same event's point in
    /// the button's own coordinates, so the two describe one moment (macrev2-1251-2).
    static func click(pointer: CGPoint, local: CGPoint, buttonBounds: CGRect, flipped: Bool, displays: [Display]) -> StatusItemAnchor? {
        let values = [pointer.x, pointer.y, local.x, local.y, buttonBounds.width, buttonBounds.height]
        guard values.allSatisfy(\.isFinite), buttonBounds.width > 0, buttonBounds.height > 0 else { return nil }
        // A press reported just outside the button (its edge pixel) is taken at the nearest point inside it. Far outside,
        // the local point was converted through a window whose reported geometry is not the pressed copy's (parked or
        // another display's): only the screen point is trustworthy, so the rect is centred on it.
        let stale = local.x < buttonBounds.minX - 1 || local.x > buttonBounds.maxX + 1 || local.y < buttonBounds.minY - 1 || local.y > buttonBounds.maxY + 1
        let x = stale ? buttonBounds.midX : min(max(local.x, buttonBounds.minX), buttonBounds.maxX)
        let y = stale ? buttonBounds.midY : min(max(local.y, buttonBounds.minY), buttonBounds.maxY)
        let fromLeft = x - buttonBounds.minX
        let fromBottom = flipped ? buttonBounds.maxY - y : y - buttonBounds.minY
        let rect = CGRect(x: pointer.x - fromLeft, y: pointer.y - fromBottom, width: buttonBounds.width, height: buttonBounds.height)
        return StatusItemAnchor(rect: rect, point: pointer, displays: displays.map(\.frame))
    }

    /// Build 6 (owner 11-27, fourth report): where the press happened on screen, from the window server only. The
    /// event's window is AppKit's one status-item window, which can be another display's copy (the one behind the
    /// notch), so a point converted through it can land on the wrong display (#1251 round 2 assumed otherwise and was
    /// never checked on a device). The mouse-down's own window-server record (`CGEvent.unflippedLocation`, global and
    /// bottom-left like `NSEvent.mouseLocation`) is used, and the window server's cursor position at the click only when
    /// the event has none. The offset inside the button still comes from the event and is discarded by `click` when stale.
    @MainActor static func eventScreenPoint(_ event: NSEvent) -> CGPoint? {
        windowServerPoint(event: event.cgEvent?.unflippedLocation, cursor: NSEvent.mouseLocation)
    }
    static func windowServerPoint(event: CGPoint?, cursor: CGPoint) -> CGPoint? {
        if let event, event.x.isFinite, event.y.isFinite { return event }
        return cursor.x.isFinite && cursor.y.isFinite ? cursor : nil
    }

    /// The display whose menu bar band holds the centre of `rect` (not at its left edge), or nil while the rect is not
    /// placed in a menu bar.
    /// The band is the strip above the visible frame, at least `menuHeight` tall (a hidden menu bar leaves none).
    static func menuBarDisplay(of rect: CGRect, displays: [Display], menuHeight: CGFloat) -> Display? {
        let values = [rect.minX, rect.minY, rect.width, rect.height]
        guard values.allSatisfy(\.isFinite), rect.width > 0, rect.height > 0 else { return nil }
        let centre = CGPoint(x: rect.midX, y: rect.midY)
        return displays.first { display in
            let height = bandHeight(display, menuHeight: menuHeight)
            let band = CGRect(x: display.frame.minX, y: display.frame.maxY - height, width: display.frame.width, height: height)
            // A parking frame sits at the display's left edge, where the app menus are; no status item starts there.
            return band.contains(centre) && rect.minX > display.frame.minX + 0.5
        }
    }
    private static func bandHeight(_ display: Display, menuHeight: CGFloat) -> CGFloat {
        max(display.frame.maxY - display.visibleFrame.maxY, menuHeight, 1)
    }

    /// Build 6 (owner 11-27): a copy whose centre is at or left of the notch's right edge is behind the notch (in the
    /// housing between `auxiliaryTopLeftArea` and `auxiliaryTopRightArea`, or squeezed further left): not visible, however
    /// `isVisible` and the occlusion state report its window.
    static func underNotch(_ rect: CGRect, on display: Display) -> Bool {
        guard let edge = display.notchRightEdge else { return false }
        return rect.midX < edge
    }

    /// A status-item rect AppKit reports, with whether its window is drawn (`isVisible` and a visible occlusion state).
    /// A click's rect counts as drawn: the user saw and pressed it.
    struct Known: Equatable {
        let rect: CGRect, drawn: Bool
        init(_ rect: CGRect, drawn: Bool = true) { self.rect = rect; self.drawn = drawn }
    }

    /// One copy of the item per display: the first known rect placed on that display's menu bar (visible only when it is
    /// drawn and not behind the notch), else, on a display with no known rect at all, the rect projected from a source
    /// (status items are right-aligned, so every copy keeps the same distance from its display's right edge, at the
    /// item's current width). A source is a placed rect that is drawn or hidden only by the notch; an undrawn copy that
    /// is not behind the notch (occluded, full screen) is evidence of nothing, so with no source nothing is projected.
    struct Copy: Equatable { let display: Display; let rect: CGRect; let visible: Bool; let real: Bool }
    static func copies(known: [Known], itemWidth: CGFloat?, displays: [Display], menuHeight: CGFloat) -> [Copy] {
        let placed = known.compactMap { item in menuBarDisplay(of: item.rect, displays: displays, menuHeight: menuHeight).map { ($0, item) } }
        let sources = placed.filter { $0.1.drawn || underNotch($0.1.rect, on: $0.0) }
        let source = sources.first(where: { !underNotch($0.1.rect, on: $0.0) }) ?? sources.first
        let width = itemWidth.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? source?.1.rect.width ?? 0
        return displays.compactMap { display in
            if let real = placed.first(where: { $0.0 == display }) {
                return Copy(display: display, rect: real.1.rect, visible: real.1.drawn && !underNotch(real.1.rect, on: display), real: true)
            }
            guard let source, width > 0 else { return nil }
            let offset = source.0.frame.maxX - source.1.rect.maxX
            let band = bandHeight(display, menuHeight: menuHeight), height = min(source.1.rect.height, band)
            let rect = CGRect(x: display.frame.maxX - offset - width, y: display.frame.maxY - band / 2 - height / 2, width: width, height: height)
            guard menuBarDisplay(of: rect, displays: [display], menuHeight: menuHeight) != nil else { return nil }
            return Copy(display: display, rect: rect, visible: !underNotch(rect, on: display), real: false)
        }
    }

    /// Whether the item can be seen at all, one entry per status-item window plus one per display that has no window
    /// of its own (its copy projected, see `copies`). A window counts when it is drawn on some display and not behind
    /// the notch.
    static func copyVisibilities(windows: [(frame: CGRect, drawn: Bool)], itemWidth: CGFloat?, displays: [Display],
                                 menuHeight: CGFloat) -> [Bool] {
        var states = [Bool]()
        for window in windows {
            let onScreen = displays.contains { $0.frame.intersects(window.frame) }
            let placed = menuBarDisplay(of: window.frame, displays: displays, menuHeight: menuHeight)
            let notched = placed.map { underNotch(window.frame, on: $0) } ?? false
            states.append(window.drawn && onScreen && !notched)
        }
        let known = windows.map { Known($0.frame, drawn: $0.drawn) }
        for copy in copies(known: known, itemWidth: itemWidth, displays: displays, menuHeight: menuHeight) where !copy.real {
            states.append(copy.visible)
        }
        return states
    }

    /// Where the attached cockpit opens: the display and the icon rect it hangs from (nil anchor: D378's fallback on
    /// `display`).
    ///
    /// b8-owner-20 (owner 11-30, three displays with separate Spaces; the item fits on one menu bar and overflows on
    /// the other two). Invariant: the cockpit opens on the display the user acted on and hangs only from a copy of the
    /// item that AppKit reports drawn in that display's menu bar; it never jumps to another display, and never hangs
    /// from a copy projected onto a menu bar (a projection cannot know that the item was dropped there: on a crowded
    /// menu bar it landed over the app menus, which is the owner's screenshot).
    /// - A current status-item click: the clicked display, anchored by `resolve`; when the item's current copy there is
    ///   undrawn or behind the notch, or the resolved rect is (a width change moved it), no anchor on that display.
    /// - Any other open (`actedAt`): the widget's red button press, else the pointer at the open (shortcut, menu item,
    ///   reopen, auto-show), else the pointer now.
    /// On that display (owner 11-30, D378 per display): the item's reported copy when it is drawn and not behind the
    /// notch; else, on a display with a notch, no anchor (D378: the cockpit drops from the notch's right edge); else,
    /// on a display without one whose full menu bar squeezed the item out, the slot just left of the leftmost visible
    /// status item there (`menuBarItems`, read only then: other apps' status items, ours being the leftmost); else no anchor.
    /// - `actedAt` on no display: the display of the button window, else the first display.
    /// Supersedes build 6's "go to the display that shows the item" and its last-click and no-notch preferences.
    struct Placement: Equatable { let display: Display?; let anchor: CGRect? }
    static func placement(window: Known?, copies others: [Known] = [], click: StatusItemAnchor?, actedAt: CGPoint?,
                          itemWidth: CGFloat?, displays: [Display], menuHeight: CGFloat, menuBarItems: () -> [CGRect] = { [] },
                          sightings: Sightings = Sightings()) -> Placement {
        let reported = (window.map { [$0] } ?? []) + others
        let acted = actedAt.flatMap { display(at: $0, in: displays) }
        // macrev2-1362-1: a click is honoured only while it names the display acted on (a swap can hand its old rect to
        // another display).
        if let click, let clicked = clickedDisplay(click, displays: displays, menuHeight: menuHeight), acted == nil || acted == clicked {
            // macrev2-1362-3: the clicked copy went undrawn or behind the notch: the same per-display fallback (D513).
            func hiddenHere() -> Placement {
                Placement(display: clicked, anchor: squeezedSlot(on: clicked, items: clicked.notchRightEdge == nil ? menuBarItems() : [], itemWidth: itemWidth,
                                                                 displays: displays, menuHeight: menuHeight))
            }
            // The item's current copy on the clicked display, as AppKit reports it now.
            // Several reports can describe it (AppKit's window, the window server's hosted copy): one drawn, outside the
            // notch, is enough.
            let here = reported.filter { menuBarDisplay(of: $0.rect, displays: displays, menuHeight: menuHeight) == clicked }
            if !here.isEmpty, !here.contains(where: { $0.drawn && !underNotch($0.rect, on: clicked) }) { return hiddenHere() }
            guard let rect = resolve(window: window?.rect, click: click, itemWidth: itemWidth, displays: displays, menuHeight: menuHeight),
                  menuBarDisplay(of: rect, displays: displays, menuHeight: menuHeight) == clicked, !underNotch(rect, on: clicked),
                  !(window.map { $0.rect == rect && !$0.drawn } ?? false) else { return hiddenHere() }
            return Placement(display: clicked, anchor: rect)
        }
        guard let target = acted ?? window.flatMap({ menuBarDisplay(of: $0.rect, displays: displays, menuHeight: menuHeight) }) ?? displays.first
        else { return Placement(display: nil, anchor: nil) }
        guard let own = reported.first(where: { menuBarDisplay(of: $0.rect, displays: displays, menuHeight: menuHeight) == target
                                                    && $0.drawn && !underNotch($0.rect, on: target) }) else {
            // D518: the icon remembered on this display (a click or a drawn report there) before D513's fallback.
            if let seen = sightings.rect(on: target, menuHeight: menuHeight) { return Placement(display: target, anchor: seen) }
            return Placement(display: target, anchor: squeezedSlot(on: target, items: target.notchRightEdge == nil ? menuBarItems() : [], itemWidth: itemWidth, displays: displays, menuHeight: menuHeight))
        }
        return Placement(display: target, anchor: own.rect)
    }

    // MARK: D518 remembered sightings

    /// D518 (owner 11-30, b8-owner-24): where our icon was last seen fully shown, one rect per display. AppKit reports one
    /// status-item window (the copy on the menu bar laid out last, normally the active one). On macOS 26 the window
    /// server lists every menu bar's copy, hosted by Control Center (owner probe v2), and `hostedCopies` finds ours; where
    /// that fails, the other menu bars' copies are never reported. So a display shows the icon only after we saw it
    /// there: a click on it, or a copy reported drawn in that display's menu bar right of any notch. A later report of that display's copy undrawn or behind
    /// the notch (full-screen app, auto-hidden or overflowing menu bar) removes it; a display change expires them all.
    /// Never a projected copy. If the one window never moves between menu bars this degrades to clicks only.
    struct Sightings: Equatable {
        private(set) var rects: [String: CGRect] = [:]
        private var displays: [String: Display] = [:]
        init() {}
        static func key(_ display: Display) -> String { display.id.map { "id\($0)" } ?? "f\(Int(display.frame.minX)),\(Int(display.frame.minY))" }
        mutating func observe(_ copy: Known, displays all: [Display], menuHeight: CGFloat) {
            guard let display = StatusItemAnchor.menuBarDisplay(of: copy.rect, displays: all, menuHeight: menuHeight) else { return }
            let key = Self.key(display)
            if copy.drawn && !StatusItemAnchor.underNotch(copy.rect, on: display) { rects[key] = copy.rect; displays[key] = display }
            else { rects[key] = nil; displays[key] = nil }
        }
        mutating func observe(click: StatusItemAnchor, displays all: [Display], menuHeight: CGFloat) {
            guard let display = StatusItemAnchor.clickedDisplay(click, displays: all, menuHeight: menuHeight), !StatusItemAnchor.underNotch(click.rect, on: display) else { return }
            rects[Self.key(display)] = click.rect; displays[Self.key(display)] = display
        }
        mutating func expire() { rects = [:]; displays = [:] }
        /// The remembered rect on `display`, while it is still that display's (same frame) and in its menu bar band.
        func rect(on display: Display, menuHeight: CGFloat) -> CGRect? {
            let key = Self.key(display)
            guard let rect = rects[key], displays[key]?.frame == display.frame,
                  StatusItemAnchor.menuBarDisplay(of: rect, displays: [display], menuHeight: menuHeight) != nil else { return nil }
            return rect
        }
        /// For the diagnostics log: `key:x,y,w,h` per display, sorted.
        var summary: String {
            rects.keys.sorted().map { key in
                let r = rects[key]!
                return "\(key):\(Int(r.minX)),\(Int(r.minY)),\(Int(r.width)),\(Int(r.height))"
            }.joined(separator: "/")
        }
    }

    /// D518: the display an open without a click on the icon goes to. The acted-on display (widget's or pointer's) when
    /// it shows the icon; else the display the cockpit was last attached to when it still shows it; else the display
    /// that shows it nearest to the acted-on one (gap between frames; a tie goes to the active menu bar's display, then
    /// the order of `displays`); with none showing it, the acted-on display (D513's fallback there).
    static func choose(acted: Display?, lastAttached: String?, activeMenuBar: Display?, sightings: Sightings,
                       displays: [Display], menuHeight: CGFloat) -> Display? {
        let shown = displays.filter { sightings.rect(on: $0, menuHeight: menuHeight) != nil }
        if let acted, shown.contains(acted) { return acted }
        if let lastAttached, let last = shown.first(where: { Sightings.key($0) == lastAttached }) { return last }
        guard !shown.isEmpty else { return acted ?? displays.first }
        guard let acted else { return shown.first(where: { $0 == activeMenuBar }) ?? shown.first }
        func gap(_ a: CGRect, _ b: CGRect) -> CGFloat {
            hypot(max(0, max(a.minX - b.maxX, b.minX - a.maxX)), max(0, max(a.minY - b.maxY, b.minY - a.maxY)))
        }
        let best = shown.map { gap(acted.frame, $0.frame) }.min() ?? 0
        let nearest = shown.filter { abs(gap(acted.frame, $0.frame) - best) < 0.5 }
        return nearest.first(where: { $0 == activeMenuBar }) ?? nearest.first
    }

    /// Owner 11-30: where a squeezed-out item would sit on a display without a notch: just left of the leftmost status
    /// item shown in that display's menu bar (new items join the menu bar at the left end), at the item's width. Nil on
    /// a display with a notch (D378 drops from the notch) or when no status item is known there.
    static func squeezedSlot(on display: Display, items: [CGRect], itemWidth: CGFloat?, displays: [Display], menuHeight: CGFloat) -> CGRect? {
        guard display.notchRightEdge == nil,
              let leftmost = items.filter({ menuBarDisplay(of: $0, displays: displays, menuHeight: menuHeight) == display }).min(by: { $0.minX < $1.minX })
        else { return nil }
        let width = itemWidth.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? leftmost.width
        let slot = CGRect(x: leftmost.minX - width, y: leftmost.minY, width: width, height: leftmost.height)
        return menuBarDisplay(of: slot, displays: [display], menuHeight: menuHeight) == nil ? nil : slot
    }

    /// A status-layer window as the window server lists it (bounds only: no Screen Recording permission is needed), in
    /// AppKit's global bottom-left coordinates, with its on-screen flag.
    /// `host` (macrev2-1362-5): the window belongs to the process that hosts status items (Control Center on macOS 26)
    /// or to ModelPlan itself; only such windows can be our copy. Other apps' status-layer windows (utility panels,
    /// their own items on older systems) still count as status items for D513's slot.
    struct HostedItem: Equatable {
        let rect: CGRect, onscreen: Bool, host: Bool
        init(rect: CGRect, onscreen: Bool, host: Bool = true) { self.rect = rect; self.onscreen = onscreen; self.host = host }
    }
    /// The bundle that hosts every app's status item on macOS 26 (owner probe v2: owner "Control Center").
    static let statusHostBundle = "com.apple.controlcenter"
    /// Every status-layer window, on screen or not. Owner probe v2 (macOS 26.6, three displays, separate Spaces off):
    /// Control Center hosts every app's status item with one window per menu bar, and a copy hidden behind the notch or
    /// squeezed out is listed with onscreen=false.
    @MainActor static func systemHostedItems() -> [HostedItem] {
        guard let primary = NSScreen.screens.first?.frame,
              let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return [] }
        let layer = Int(CGWindowLevelForKey(.statusWindow)), own = Int(ProcessInfo.processInfo.processIdentifier)
        var hosts = [Int: Bool]()
        func isHost(_ pid: Int) -> Bool {
            if pid == own { return true }
            if let known = hosts[pid] { return known }
            let host = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier == statusHostBundle
            hosts[pid] = host
            return host
        }
        return list.compactMap { info in
            guard (info[kCGWindowLayer as String] as? Int) == layer, let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), rect.width > 0, rect.height > 0,
                  rect.height <= 60, rect.width <= 400 else { return nil }
            return HostedItem(rect: CGRect(x: rect.minX, y: primary.maxY - rect.maxY, width: rect.width, height: rect.height),
                              onscreen: (info[kCGWindowIsOnscreen as String] as? Bool) == true,
                              host: (info[kCGWindowOwnerPID as String] as? Int).map(isHost) ?? false)
        }
    }
    /// The status items shown on screen (for D513's slot), from `systemHostedItems`.
    @MainActor static func systemMenuBarItems() -> [CGRect] { systemHostedItems().filter(\.onscreen).map(\.rect) }

    /// D518 live sightings: our item's copy on every menu bar, found among the hosted status windows. `own` is the
    /// button's rect AppKit reports (drawn, in some display's menu bar). Status items are right-aligned in the same order
    /// on every menu bar (probe v2: 964 pt from the right edge on both externals, 962 on the built-in), so on each
    /// display our copy is the hosted window whose centre is the same distance (within 4 pt) from that menu bar's right
    /// edge; neighbours are at least 28 pt apart. Its drawn state is the on-screen flag. Displays with no match get none.
    /// Only status-host windows count (macrev2-1362-5). `own` needs only to be placed in a menu bar, drawn or not
    /// (macrev2-1362-4): its geometry, not its drawn state, identifies the copies.
    static func hostedCopies(of own: CGRect, items: [HostedItem], displays: [Display], menuHeight: CGFloat) -> [Known] {
        guard let home = menuBarDisplay(of: own, displays: displays, menuHeight: menuHeight) else { return [] }
        let offset = home.frame.maxX - own.midX
        return displays.compactMap { display in
            let candidates = items.filter { item in
                item.host && menuBarDisplay(of: item.rect, displays: [display], menuHeight: menuHeight) != nil
                    && abs((display.frame.maxX - item.rect.midX) - offset) <= 4 && abs(item.rect.width - own.width) <= 16
            }
            guard let best = candidates.min(by: { abs((display.frame.maxX - $0.rect.midX) - offset) < abs((display.frame.maxX - $1.rect.midX) - offset) })
            else { return nil }
            return Known(best.rect, drawn: best.onscreen)
        }
    }

    /// b8-owner-20 (macrev2-1362-1/-2): where an open acted, kept as the display's identity plus the point.
    struct Acted: Equatable {
        let display: UInt32?, point: CGPoint
        static func at(_ point: CGPoint, displays: [Display]) -> Acted {
            Acted(display: StatusItemAnchor.display(at: point, in: displays)?.id, point: point)
        }
    }
    /// The point placement uses for `acted` now: on the same display (by identity) after any rearrangement, its
    /// recorded point while that display still holds it, else that display's centre; a display that is gone, or no
    /// acted open at all, gives the pointer's display. Synthetic displays without identity fall back to the point.
    static func actedPoint(_ acted: Acted?, displays: [Display], pointer: CGPoint) -> CGPoint {
        guard let acted else { return pointer }
        if let id = acted.display {
            guard let same = displays.first(where: { $0.id == id }) else { return pointer }
            // macrev2-1362-1 round 2: the point only while the hit test over every display still gives this display (a
            // shared edge goes to the display listed first); else its centre, which no other display contains.
            return display(at: acted.point, in: displays) == same ? acted.point : CGPoint(x: same.frame.midX, y: same.frame.midY)
        }
        return display(at: acted.point, in: displays) != nil ? acted.point : pointer
    }

    /// The display under `point` (edges count; the first listed wins where two touch), nil when it is on none.
    static func display(at point: CGPoint, in displays: [Display]) -> Display? {
        guard point.x.isFinite, point.y.isFinite else { return nil }
        return displays.first { $0.frame.minX <= point.x && point.x <= $0.frame.maxX && $0.frame.minY <= point.y && point.y <= $0.frame.maxY }
    }

    /// The display the click was made on, while the display arrangement is the one it was made in. macrev2-1251-1:
    /// independent of the item's width, so a width change after the press never hands the cockpit to another copy.
    static func clickedDisplay(_ click: StatusItemAnchor?, displays: [Display], menuHeight: CGFloat) -> Display? {
        guard let click, click.displays == displays.map(\.frame) else { return nil }
        return menuBarDisplay(of: click.rect, displays: displays, menuHeight: menuHeight)
    }

    /// The anchor for this moment. `window` is the button's rect from its window (nil when there is none or it is not
    /// visible), `click` the press that opened the cockpit (nil for other entries), `itemWidth` the button's current width.
    ///
    /// With a current click the anchor is always on the clicked display: the window rect when it is placed there and
    /// either holds the click or carries a newer width (the item's current geometry on that display); otherwise the
    /// click's rect, resized to a changed width about its right edge (status items grow and shrink leftwards).
    static func resolve(window: CGRect?, click: StatusItemAnchor?, itemWidth: CGFloat?, displays: [Display],
                        menuHeight: CGFloat) -> CGRect? {
        let placedWindow = window.flatMap { rect in menuBarDisplay(of: rect, displays: displays, menuHeight: menuHeight).map { (rect, $0) } }
        guard let click, let clicked = clickedDisplay(click, displays: displays, menuHeight: menuHeight) else { return placedWindow?.0 }
        let width = itemWidth.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? click.rect.width
        let resized = abs(width - click.rect.width) >= 0.5
        if let placed = placedWindow, placed.1 == clicked {
            let rect = placed.0
            if resized || (rect.minX - 1 <= click.point.x && click.point.x <= rect.maxX + 1) { return rect }
        }
        guard resized else { return click.rect }
        return CGRect(x: click.rect.maxX - width, y: click.rect.minY, width: width, height: click.rect.height)
    }
}
