// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb

extension EngineDockMenuApplication {
    /// Glance opens under the copy of the mark on `display`: the one last clicked, else the one AppKit reports; with
    /// neither drawn there it opens at the display's right side (`TEGlanceGeometry.place`).
    /// The mark's rect Glance opens under on `display`: the click that is opening it (nil for every other entry, Sol G3),
    /// else the copy AppKit reports now; nil when neither is on that display.
    static func glanceMarkAnchor(click: CGRect?, reported: CGRect?, display: CGRect?,
                                 displays: [StatusItemAnchor.Display], menuHeight: CGFloat) -> CGRect? {
        if let click, !click.isEmpty, display?.contains(CGPoint(x: click.midX, y: click.midY)) != false { return click }
        guard let reported, !reported.isEmpty,
              let placed = StatusItemAnchor.menuBarDisplay(of: reported, displays: displays, menuHeight: menuHeight),
              display == nil || placed.frame == display else { return nil }
        return reported
    }

    func arrival(at widget: CGPoint?) -> TEDeckArrival? {
        let glance = widget == nil ? (teGlance as? TEGlanceWindow)?.placement?.frame : nil
        guard let point = widget ?? glance.map({ CGPoint(x: $0.midX, y: $0.maxY) }),
              let landing = deckLanding?(point, glance) else { return nil }
        guard teEntry.landsDeck(widget == nil ? .glanceToDeck : .widgetTopKey, display: teDisplay(at: point)) else { return nil }
        return TEDeckArrival(landing: landing, point: point, glance: glance,
                             reduced: composition.latestSettings?.effective.reduceMotion ?? false)
    }

    private func takeDeckArrival() -> TEDeckArrival? {
        defer { heldDeckArrival = nil }
        return heldDeckArrival
    }

    private var releasedGlance: CockpitDeckPlacement.Entry? {
        guard let frame = (teGlance as? TEGlanceWindow)?.releasedFrame else { return nil }
        return .glanceReleased(frame)
    }

    func placePerformers() -> TEEntryCoordinator.Performers {
        var performers = TEEntryCoordinator.Performers()
        let select: @MainActor (TEDeckScope?) -> Void = { [weak self] scope in if let scope { self?.selectTEDeckScope?(scope) } }
        func middle(_ display: CGRect?) -> CGPoint? { display.map { CGPoint(x: $0.midX, y: $0.midY) } }
        performers.showGlance = { [weak self] offers, display in
            self?.heldDeckArrival = nil
            self?.teGlance?.show(origin: .mark, offersDeck: offers, display: display)
            self?.refreshStatusTooltip()
        }
        performers.closeGlance = { [weak self] in self?.teGlance?.close(); self?.refreshStatusTooltip() }
        performers.surfaceFollows = { [weak self] in self?.teGlance?.surfaceFollows() }
        performers.expandGlance = { [weak self] scope, display in
            guard let self else { return }
            // Read before Glance hands off: where it was let go, or where it stands (P2-50 rules 3 and 4).
            let arrival = self.takeDeckArrival()
            let source = self.releasedGlance
                ?? (self.teGlance as? TEGlanceWindow)?.placement.map { CockpitDeckPlacement.Entry.glanceExpand($0.frame) }
            if arrival?.far == true { self.teGlance?.close() }
            else { self.teGlance?.handOffToDeck() }
            self.setDeckArrival?(arrival)
            self.pendingGlance = source
            defer { self.pendingGlance = nil }
            self.showConsole(openPoint: middle(display))
            select(scope)
        }
        performers.openDeck = { [weak self] scope, point, display in
            // D881: a menu names its display, a press its point, and a shortcut neither.
            guard let self else { return }
            self.setDeckArrival?(self.takeDeckArrival())
            if point == nil, let display { self.showConsole(menuDisplay: display) }
            else { self.showConsole(openPoint: point) }
            select(scope)
        }
        performers.moveDeck = { [weak self] scope, display in
            guard let self else { return }
            // A pulled Glance on another display puts the Deck where it was let go.
            self.pendingGlance = self.releasedGlance
            defer { self.pendingGlance = nil }
            self.setDeckArrival?(self.takeDeckArrival())
            self.moveDeck(to: middle(display))
            select(scope)
        }
        // Minimised: restored; on another Space or behind a full-screen app: onto this one; never to another display.
        performers.raiseDeck = { [weak self] scope in self?.heldDeckArrival = nil; self?.showConsole(); select(scope) }
        performers.selectInDeck = { [weak self] scope in self?.heldDeckArrival = nil; select(scope) }
        return performers
    }
}
