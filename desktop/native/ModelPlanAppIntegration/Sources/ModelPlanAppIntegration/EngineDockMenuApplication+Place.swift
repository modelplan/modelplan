// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings

extension EngineDockMenuApplication {
    func arrival(at widget: CGPoint?) -> TEDeckArrival? {
        let glance = widget == nil ? (teGlance as? TEGlanceWindow)?.placement?.frame : nil
        guard let point = widget ?? glance.map({ CGPoint(x: $0.midX, y: $0.maxY) }),
              let landing = deckLanding?(point, glance) else { return nil }
        guard teEntry.landsDeck(widget == nil ? .glanceToDeck : .widgetTopKey, display: teDisplay(at: point)) else { return nil }
        return TEDeckArrival(landing: landing, point: point, glance: glance,
                             reduced: composition.latestSettings?.effective.reduceMotion ?? false)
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
            self?.placeCue.cancel()
            self?.teGlance?.show(origin: .mark, offersDeck: offers, display: display)
            self?.refreshStatusTooltip()
        }
        performers.closeGlance = { [weak self] in self?.teGlance?.close(); self?.refreshStatusTooltip() }
        performers.surfaceFollows = { [weak self] in self?.teGlance?.surfaceFollows() }
        performers.expandGlance = { [weak self] scope, display in
            guard let self else { return }
            // Read before Glance hands off: where it was let go, or where it stands (P2-50 rules 3 and 4).
            let arrival = self.placeCue.pressed
            let source = self.releasedGlance
                ?? (self.teGlance as? TEGlanceWindow)?.placement.map { CockpitDeckPlacement.Entry.glanceExpand($0.frame) }
            if arrival?.far == true { self.teGlance?.close() }
            else { self.teGlance?.handOffToDeck() }
            self.placeCue.release(scope: scope) { [weak self] arrival, scope in
                guard let self else { return }
                self.setDeckArrival?(arrival)
                self.pendingGlance = source
                defer { self.pendingGlance = nil }
                self.showConsole(openPoint: middle(display))
                select(scope)
            }
        }
        performers.openDeck = { [weak self] scope, point, display in
            // D881: an entry with a display and no press point is a menu's (its help entry too): it acts on that
            // display, a detached Deck included. A press opens where it was made; the shortcut names neither.
            guard let self else { return }
            self.placeCue.release(scope: scope) { [weak self] arrival, scope in
                self?.setDeckArrival?(arrival)
                if point == nil, let display { self?.showConsole(menuDisplay: display) }
                else { self?.showConsole(openPoint: point) }
                select(scope)
            }
        }
        performers.moveDeck = { [weak self] scope, display in
            guard let self else { return }
            // Pulled down here while the Deck stands on another display: it comes to where Glance was let go.
            let source = self.releasedGlance
            self.placeCue.release(scope: scope) { [weak self] arrival, scope in
                guard let self else { return }
                self.pendingGlance = source
                defer { self.pendingGlance = nil }
                self.setDeckArrival?(arrival)
                self.moveDeck(to: middle(display))
                select(scope)
            }
        }
        // Minimised: restored; on another Space or behind a full-screen app: onto this one; never to another display.
        performers.raiseDeck = { [weak self] scope in self?.placeCue.cancel(); self?.showConsole(); select(scope) }
        performers.selectInDeck = { [weak self] scope in
            guard let self else { return }
            if self.placeCue.waiting {
                self.placeCue.pendingScope = scope
                return
            }
            self.placeCue.cancel()
            select(scope)
        }
        return performers
    }
}
