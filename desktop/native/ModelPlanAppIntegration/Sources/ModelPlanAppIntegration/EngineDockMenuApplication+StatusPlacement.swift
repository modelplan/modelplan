// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanShell

extension EngineDockMenuApplication {
    /// G3-46: a squeezed status item has no visible icon anchor. The cockpit uses the notch edge
    /// on the status item's display for that fallback (D378).
    /// Build 5 (owner 11-25): resolved by `StatusItemAnchor` from the button window's rect, accepted only once the menu
    /// bar has placed it, and the click that opened the cockpit, so a parking frame or another display's copy of the
    /// item never becomes the anchor.
    /// Build 6 (owner 11-27): the copy on the display the user acted on (`StatusItemAnchor.placement`); a copy behind
    /// the notch never anchors, so the red button no longer opens the cockpit just left of the notch.
    var cockpitAnchor: CGRect? {
        // macrev2-1362-3: a hidden item (every copy hidden) still gets the per-display fallback from `placement`.
        guard let status, status.isVisible, status.button != nil else { return nil }
        return cockpitPlacement?.anchor
    }
    /// D627 (owner 12-08): the display the attached cockpit uses: the clicked copy's display while that click is
    /// current, else the display of the trigger (`cockpitActedDisplayPoint`: the widget's for every open that is not a
    /// click on the icon). Never the status item window's own display, which follows the last active menu bar.
    var cockpitStatusScreen: CGRect? {
        if let display = cockpitPlacement?.display { return display.frame }
        return cockpitActedDisplayPoint().flatMap { StatusItemAnchor.display(at: $0, in: statusDisplays()) }?.frame
    }
    private var cockpitPlacement: StatusItemAnchor.Placement? {
        guard let button = status?.button else { return nil }
        // macrevc-1283-1: every reported copy carries whether it is drawn, so an occluded one never anchors.
        let hidden = statusItemHidden
        let (window, copies, hosted) = statusCopiesNow()
        return StatusItemAnchor.placement(window: window, copies: copies,
                                          // macrev2-1362-3 round 2: hidden on every display, the click's old rect is no evidence of a copy now; the acted-on
                                          // display (the click's) takes the per-display fallback instead.
                                          click: hidden ? nil : statusClickAnchor, actedAt: cockpitActedDisplayPoint(),
                                          itemWidth: button.bounds.width, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness,
                                          menuBarItems: { self.statusMenuBarItems() }, sightings: hidden ? liveSightings(hosted) : statusSightings)
    }

    /// D518: every reported copy updates the sightings; a change is logged for the diagnostics export (build 8 proves
    /// whether the one status window moves between menu bars: frame, screen number, drawn, occlusion, the table).
    private func observeStatusCopies(window: StatusItemAnchor.Known?, copies: [StatusItemAnchor.Known]) {
        let displays = statusDisplays(), menuHeight = NSStatusBar.system.thickness
        // Undrawn reports first: when AppKit and the window server disagree about one display, a drawn report wins.
        let all = (window.map { [$0] } ?? []) + copies
        for copy in all.filter({ !$0.drawn }) + all.filter(\.drawn) { statusSightings.observe(copy, displays: displays, menuHeight: menuHeight) }
        let real = status?.button?.window
        let frame = window?.rect ?? .zero
        let screen = (real?.screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
        let line = "display statusFrame=\(Int(frame.minX)),\(Int(frame.minY)),\(Int(frame.width)),\(Int(frame.height)) screen=\(screen)"
            + " drawn=\(window?.drawn == true ? 1 : 0) occlusion=\(real?.occlusionState.rawValue ?? 0) copies=\(copies.count)"
            + " sightings=\(statusSightings.summary.isEmpty ? "none" : statusSightings.summary)"
        guard line != lastStatusDiagnostic else { return }
        lastStatusDiagnostic = line
        DiagnosticsLog.shared.info("cockpit", line)
    }
    /// D627 (owner 12-08, supersedes D518's "a display that shows the icon"): the target of an open is its own acted-on
    /// display, never another display that shows the icon, the display last attached to or the active menu bar's. A
    /// click on the icon is remembered as a sighting on its display (the icon there, `placement`).
    func chooseTarget(_ raw: StatusItemAnchor.Acted) -> StatusItemAnchor.Acted {
        if let click = statusClickAnchor {
            statusSightings.observe(click: click, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness)
        }
        return raw
    }
    /// macrev2-1362-4: while AppKit's own check says the item is hidden everywhere, the remembered table is not trusted,
    /// but the window server's live hosted copies are (they carry their own on-screen state).
    private func liveSightings(_ hosted: [StatusItemAnchor.Known]) -> StatusItemAnchor.Sightings {
        var live = StatusItemAnchor.Sightings()
        for copy in hosted { live.observe(copy, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness) }
        return live
    }

    /// Every copy of the item known now, each with whether it is drawn: AppKit's button window, AppKit's other status
    /// windows, and (D518, probe v2) our copy on each menu bar among the hosted status windows, found from the button
    /// window's rect, drawn or not (macrev2-1362-4). While the item is hidden on every display (`statusItemHidden`, from
    /// AppKit's windows) no AppKit copy counts as drawn; a hosted copy keeps the window server's own on-screen state.
    /// Every call updates the sightings.
    private func statusCopiesNow() -> (window: StatusItemAnchor.Known?, copies: [StatusItemAnchor.Known], hosted: [StatusItemAnchor.Known]) {
        guard let button = status?.button else { return (nil, [], []) }
        let hidden = statusItemHidden
        let reported = statusWindowOverride?() ?? button.window.map { window in
            StatusItemAnchor.Known(window.convertToScreen(button.convert(button.bounds, to: nil)), drawn: Self.drawn(window))
        }
        let window = reported.map { StatusItemAnchor.Known($0.rect, drawn: !hidden && $0.drawn) }
        let appKit = (statusCopyFrames?() ?? otherStatusWindowFrames(button: button)).map { StatusItemAnchor.Known($0.rect, drawn: !hidden && $0.drawn) }
        var hosted = [StatusItemAnchor.Known]()
        if let own = reported {
            hosted = StatusItemAnchor.hostedCopies(of: own.rect, items: statusHostedItems(), displays: statusDisplays(),
                                                   menuHeight: NSStatusBar.system.thickness)
        }
        let copies = appKit + hosted
        observeStatusCopies(window: window, copies: copies)
        return (window, copies, hosted)
    }

    /// The frames of the item's other status-bar windows (one per menu bar with separate Spaces), when AppKit lists them.
    private func otherStatusWindowFrames(button: NSStatusBarButton) -> [StatusItemAnchor.Known] {
        statusItemWindows().filter { $0 !== button.window && abs($0.frame.width - button.bounds.width) < 1 }
            .map { StatusItemAnchor.Known($0.frame, drawn: Self.drawn($0)) }
    }
    private static func drawn(_ window: NSWindow) -> Bool { window.isVisible && window.occlusionState.contains(.visible) }

    private func cockpitActedDisplayPoint() -> CGPoint? {
        let displays = statusDisplays()
        // D518 scenario 9: the display the cockpit is on was unplugged: placed again, on the widget's display (D627).
        if let acted = cockpitActed, !Self.connected(acted, displays) {
            cockpitActed = .at(widgetActedPoint(), displays: displays)
        }
        // D627: no recorded open (a put back, a detached cockpit's home): the widget's display.
        return StatusItemAnchor.actedPoint(cockpitActed, displays: displays, pointer: widgetActedPoint())
    }

    /// D627 (owner 12-08): where an open that is neither a click on the icon nor the widget's red button acts (shortcut,
    /// auto open, reopen, put back; a menu names its own display, `showConsole(menuDisplay:)`): the widget's display, at the widget's centre. Only with no widget on any
    /// display (turned off or hidden) the pointer's display. Never the key window's or the active menu bar's display.
    func widgetActedPoint() -> CGPoint {
        let frame: CGRect?
        if let seam = statusWidgetFrame { frame = seam() } else { frame = composition.dock.widgetScreenFrame }
        if let frame, frame.width > 0, frame.height > 0 {
            let centre = CGPoint(x: frame.midX, y: frame.midY)
            if StatusItemAnchor.display(at: centre, in: statusDisplays()) != nil { return centre }
        }
        return statusPointerLocation()
    }
    private static func connected(_ acted: StatusItemAnchor.Acted, _ displays: [StatusItemAnchor.Display]) -> Bool {
        if let id = acted.display { return displays.contains { $0.id == id } }
        return StatusItemAnchor.display(at: acted.point, in: displays) != nil
    }
    func actedNow(openPoint: CGPoint?) -> StatusItemAnchor.Acted {
        .at(openPoint ?? statusClickAnchor?.point ?? widgetActedPoint(), displays: statusDisplays())
    }

    /// #2624: the TE Deck's own display is the target of its put back and of the place its drag snaps to (D627's widget
    /// display stays the web cockpit's).
    func deckTookDisplay(_ display: CGRect) {
        guard usesTEMenuBar else { return }
        statusClickAnchor = nil
        cockpitActed = chooseTarget(.at(CGPoint(x: display.midX, y: display.midY), displays: statusDisplays()))
    }

    /// At most one forced rewrite every two seconds: a rewrite re-measures the item, which must not feed back into itself.
    func rewriteStatusContent(now: Date = Date()) {
        guard now.timeIntervalSince(lastStatusRewrite) >= 2 else { return }
        MainThreadActivityBreadcrumb.push("rewriteStatusContent"); defer { MainThreadActivityBreadcrumb.pop() }
        lastStatusRewrite = now; forceStatusRewrite = true; renderMenu()
    }
    /// G3-57: with more than one display macOS keeps a status-item window per display's menu bar, and the button's
    /// own window is only one of them (often the one on a display where the bar is full, or that shows no menu bar).
    /// The icon counts as visible when its window is on screen on ANY display; nil when no window is known.
    static func anyWindowVisible(_ states: [Bool]) -> Bool? { states.isEmpty ? nil : states.contains(true) }
    private func statusItemWindows() -> [NSWindow] {
        var windows = [NSWindow]()
        if let own = status?.button?.window { windows.append(own) }
        for window in NSApp.windows where String(describing: type(of: window)).contains("StatusBar") && !windows.contains(where: { $0 === window }) { windows.append(window) }
        return windows
    }
    /// Build 6 (owner 11-27): a window behind the notch is not visible even when AppKit says it is drawn, and a display
    /// without a window of its own counts through its projected copy (`StatusItemAnchor.copyVisibilities`).
    private func realStatusWindowVisibilities() -> [Bool] {
        StatusItemAnchor.copyVisibilities(windows: statusItemWindows().map { window in
            (frame: window.frame, drawn: Self.drawn(window))
        }, itemWidth: status?.button?.bounds.width, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness)
    }

    func watchStatusItemVisibility() {
        statusOcclusionObserver = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification,
                                                                        object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                guard let self, let window = note.object as? NSWindow, self.statusItemWindows().contains(where: { $0 === window }) else { return }
                self.checkStatusItemVisibility()
                if window.occlusionState.contains(.visible) { self.rewriteStatusContent() }
            }
        }
        statusScreenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.displayParametersChanged() }
        }
        // Give the menu bar a few seconds to lay the item out before telling the user.
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(3))
            self?.checkStatusItemVisibility()
        }
    }

    /// macrevc-1184-1: a display change marks the next render as a rewrite and bumps the epoch, but the throttled
    /// rewrite and an unchanged visibility can both skip rendering. The settled display must always reach one render,
    /// or the Automatic retry deadline (the epoch-based one-minute retry) stays unarmed.
    func renderPendingDisplayRewrite() {
        if forceStatusRewrite { renderMenu() }
    }
    /// One display-parameter notification: the next render rewrites the item's content (G3-57), the check waits.
    func displayParametersChanged() {
        guard !terminating else { return }
        forceStatusRewrite = true; displayEpoch += 1
        // The item moves with the displays; a click on the old arrangement no longer names it.
        statusClickAnchor = nil
        // D518: every remembered sighting was measured in the old arrangement.
        statusSightings.expire()
        displayRecheck.displaysChanged()
    }
    /// Shows the one-line notice in the widget menu and Settings while the item is covered; clears it when visible.
    func checkStatusItemVisibility() {
        guard !terminating else { return }
        MainThreadActivityBreadcrumb.push("checkStatusItemVisibility"); defer { MainThreadActivityBreadcrumb.pop() }
        let visible = statusItemVisibility.map { $0() } ?? Self.anyWindowVisible(statusWindowVisibilities?() ?? realStatusWindowVisibilities())
        let hidden = visible == false
        guard hidden != statusItemHidden else { return }
        statusItemHidden = hidden
        if composition.latestSettings?.snapshot.preferences.menuDisplay == .automatic { renderMenu() }
        var context = settings.editor.context
        context.statusItemNotice = hidden ? (cockpitEntryEnabled ? EngineRowsText.statusItemHidden : EngineRowsText.statusItemHiddenWithoutCockpit) : nil
        settings.update(context: context)
    }
}
