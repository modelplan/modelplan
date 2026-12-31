// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

/// What the user did (#2624). Every entry of the menu bar, the widget, its card, the Glance, the Deck and the keyboard
/// is one of these; nothing remembers the last-used form (D693 is superseded).
enum TEEntry: Equatable {
    /// The pointer rests on a widget cell.
    case pointAtCell(String)
    /// A widget cell, or the card that belongs to it, was pressed.
    case widgetTile(String)
    /// The mark on top of the widget.
    case widgetTopKey
    /// The menu bar mark, left click.
    case markClick
    /// Open Full Panel in a menu, the open shortcut and opening the running app again: these only ever open.
    case menuOpenDeck
    /// A notification selects its page even when the Deck already shows another subscription. Without a Deck it opens
    /// Settings at Subscriptions (#4054).
    case noticeDeck(TEDeckScope)
    case menuOpenGlance
    case deckOpenGlance
    /// The Glance's full panel key, or ⌘↩ in the Glance.
    case glanceToDeck
    /// The overflow row stands at the index of the first omitted subscription.
    case glanceMore(Int)
    /// A row of the Glance.
    case glanceOpenMember(String)
    /// The Glance was pulled down past the tear-off distance and let go.
    case glanceTearOff
    /// A press elsewhere (never on the mark itself), ⌘W in the Glance, or a change of its display or Space.
    case glanceDismiss
    /// Esc in the Glance once its page has no layer left to close.
    case glanceEscape
    /// The Deck's collapse key, ⌘W, or Esc once the Deck's page has no inner level left to leave.
    case deckClose

    /// Repeated presses on the same control and display.
    fileprivate var isToggle: Bool {
        switch self {
        case .markClick, .widgetTile, .widgetTopKey: return true
        default: return false
        }
    }
    /// The Glance goes away by itself (a press elsewhere, Esc, its display or Space gone). No press on an entry: the Deck stays.
    fileprivate var dismissesGlance: Bool {
        switch self {
        case .glanceDismiss, .glanceEscape: return true
        default: return false
        }
    }
    /// The widget is not the Glance's own place, so its entries never grow the Deck out of an open Glance.
    fileprivate var isWidget: Bool {
        switch self {
        case .widgetTile, .widgetTopKey: return true
        default: return false
        }
    }
}

/// Where the Glance grows from and shrinks back to.
enum TEEntryOrigin: Equatable { case mark }

/// The Deck's selection; nil in a decision or an effect keeps the Deck's current one.
enum TEDeckScope: Equatable { case all, allFromGlance(Int), subscription(String) }

/// What is open, seen from the display of the press.
struct TEOpenSurfaces: Equatable {
    enum Deck: Equatable {
        case closed
        /// On the display of the press. `covered`: another window lies over it, or it is minimised, on another Space or
        /// behind a full-screen app.
        case here(covered: Bool)
        case onAnotherDisplay
    }
    var glance = false
    var deck = Deck.closed
    /// What the Deck shows.
    var content = TEDeckScope.all
    /// False in an edition that ships no Deck (the Community build).
    var hasDeck = true
}

/// The answer to one entry: what stands on the display of the press afterwards, with which content, and where.
struct TESurfaceDecision: Equatable {
    enum Surface: Equatable { case nothing, card, glance, deck, subscriptionSettings }
    enum Place: Equatable {
        case besideTheCell
        case underTheMark
        /// The one place the Deck has on the display of the press.
        case deckPlace
        /// Where the pulled Glance was let go (`TEGlanceWindow.releasedFrame`); it becomes the Deck's place on that display.
        case whereReleased
        /// The Deck is already here and does not move.
        case unmoved
        /// Nothing is left on any display (a menu's Close, the Deck's own close).
        case everyDisplay
    }
    var surface: Surface
    var content: TEDeckScope?
    var place: Place?
    /// An open Deck is brought in front of the other windows.
    var toFront = false
    static let nothing = TESurfaceDecision(surface: .nothing)
}

enum TEEntryEffect: Equatable {
    /// `offersDeck`: the Deck is open on another display.
    case showGlance(offersDeck: Bool)
    case closeGlance
    /// The Glance leaves and the Deck opens in its stead.
    case expandGlance(scope: TEDeckScope?)
    case openDeck(scope: TEDeckScope?)
    /// The Deck is open on another display: it comes to its place on this one.
    case moveDeck(scope: TEDeckScope?)
    /// The Deck is open here: in front of the other windows, where it is.
    case raiseDeck(scope: TEDeckScope?)
    /// The Deck stays as it is and shows other content.
    case selectInDeck(scope: TEDeckScope)
    case closeDeck
    /// #4054: Settings opens at Subscriptions, in the place of a Deck that the edition does not have.
    case openSubscriptionSettings

    /// #3188: the entry asks for the Deck with this effect, so the keyboard is the Deck's from here on.
    var asksForDeck: Bool {
        switch self {
        case .expandGlance, .openDeck, .moveDeck, .raiseDeck, .selectInDeck: return true
        case .showGlance, .closeGlance, .closeDeck, .openSubscriptionSettings: return false
        }
    }
}

/// #2624, the one decision: which surface opens, with what, and where. Two rules: a look (pointing at the widget, the
/// menu bar mark) shows the small surface where you point; more (pressing anything on a small surface) opens the one Deck
/// at its place, and the same press closes it. `TEEntryRouterTests` holds the whole table.
enum TESurfaceRule {
    /// Which shortcuts belong to the Deck page. The page decides the inner destination,
    /// including whether Escape leaves a layer or asks for deckClose.
    static func pageShortcut(_ key: String, command: Bool) -> Bool {
        if command { return ["w", "Enter", "1", "2", "3", "4"].contains(key) }
        return ["0", "1", "2", "3", "4", "q", "w", "e", "t", "l",
                "Enter", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].contains(key)
    }

    /// With an overlay, WebKit takes ordinary keys directly. A tour also receives
    /// commands outside the usual shortcut set and can consume them itself.
    static func overlayShortcut(_ key: String, command: Bool, tour: Bool) -> Bool {
        key == "Escape" || command && (tour || pageShortcut(key, command: true))
    }

    /// Nil: the entry changes nothing.
    static func decide(_ entry: TEEntry, open: TEOpenSurfaces) -> TESurfaceDecision? {
        switch entry {
        case .pointAtCell(let id):
            // #2645: the Deck already shows that subscription, and nothing lies over it: no card.
            if case .here(covered: false) = open.deck, open.content == .subscription(id) { return nil }
            return TESurfaceDecision(surface: .card, content: .subscription(id), place: .besideTheCell)
        case .markClick:
            // The Glance may stand on another display, so a covered Deck here is decided first.
            if case .here(covered: true) = open.deck { return raise(nil) }
            if open.glance { return .nothing }
            switch open.deck {
            case .closed, .onAnotherDisplay: return glance
            case .here: return .nothing
            }
        case .widgetTopKey:
            guard case .here(let covered) = open.deck else { return deck(.all, .deckPlace) }
            return covered ? raise(nil) : .nothing
        case .widgetTile(let id):
            let scope = TEDeckScope.subscription(id)
            guard case .here(let covered) = open.deck else { return deck(scope, .deckPlace) }
            if covered { return raise(scope) }
            return open.content == scope ? .nothing : deck(scope, .unmoved)
        case .menuOpenDeck: return opening(nil, open)
        case .noticeDeck(let scope):
            return open.hasDeck ? opening(scope, open) : TESurfaceDecision(surface: .subscriptionSettings)
        case .glanceToDeck: return open.glance ? opening(.all, open) : nil
        case .glanceMore(let offset): return open.glance ? opening(.allFromGlance(offset), open) : nil
        case .glanceOpenMember(let id): return open.glance ? opening(.subscription(id), open) : nil
        case .glanceTearOff: return open.glance ? deck(nil, .whereReleased) : nil
        case .deckOpenGlance:
            guard case .here = open.deck else { return nil }
            return glance
        case .menuOpenGlance:
            // The Deck never turns into the Glance, and the two never stand on one display.
            if case .here = open.deck { return nil }
            return open.glance ? nil : glance
        case .glanceDismiss, .glanceEscape: return open.glance ? .nothing : nil
        case .deckClose:
            guard open.deck != .closed else { return nil }
            return TESurfaceDecision(surface: .nothing, place: .everyDisplay)
        }
    }

    private static let glance = TESurfaceDecision(surface: .glance, content: .all, place: .underTheMark)
    private static func deck(_ scope: TEDeckScope?, _ place: TESurfaceDecision.Place) -> TESurfaceDecision {
        .init(surface: .deck, content: scope, place: place)
    }
    private static func raise(_ scope: TEDeckScope?) -> TESurfaceDecision {
        .init(surface: .deck, content: scope, place: .unmoved, toFront: true)
    }
    private static func opening(_ scope: TEDeckScope?, _ open: TEOpenSurfaces) -> TESurfaceDecision {
        if case .here = open.deck { return raise(scope) }
        return deck(scope, .deckPlace)
    }

    /// The window steps from what is open to what was decided. The card is the widget's own window.
    static func effects(_ entry: TEEntry, open: TEOpenSurfaces) -> [TEEntryEffect] {
        guard let decision = decide(entry, open: open) else { return [] }
        let leaveGlance: [TEEntryEffect] = open.glance ? [.closeGlance] : []
        switch decision.surface {
        case .card: return []
        case .subscriptionSettings: return leaveGlance + [.openSubscriptionSettings]
        case .glance:
            if entry == .deckOpenGlance { return leaveGlance + [.closeDeck, .showGlance(offersDeck: false)] }
            return [.showGlance(offersDeck: open.deck == .onAnotherDisplay)]
        case .nothing:
            // #2890: the Glance's display may be unknown by now, which reads as the Deck's own, so the entry decides here.
            if open.deck == .closed || entry.dismissesGlance { return leaveGlance }
            if case .here = open.deck { return leaveGlance + [.closeDeck] }
            return leaveGlance + (decision.place == .everyDisplay ? [.closeDeck] : [])
        case .deck:
            switch open.deck {
            case .closed:
                if open.glance, !entry.isWidget { return [.expandGlance(scope: decision.content)] }
                return leaveGlance + [.openDeck(scope: decision.content)]
            case .onAnotherDisplay: return leaveGlance + [.moveDeck(scope: decision.content)]
            case .here:
                if !decision.toFront, let scope = decision.content { return leaveGlance + [.selectInDeck(scope: scope)] }
                return leaveGlance + [.raiseDeck(scope: decision.content)]
            }
        }
    }
}

/// The Glance (速览) window, attached by its owner. It only draws and moves; every decision about when it shows comes
/// from `TEEntryCoordinator`.
@MainActor protocol TEGlanceSurface: AnyObject {
    /// Grow from under the mark on `display`; an interrupted close reverses from where it is.
    func show(origin: TEEntryOrigin, offersDeck: Bool, display: CGRect?)
    /// Shrink back to where it came from; an interrupted open reverses from where it is.
    func close()
    /// Gone without a movement (sleep, lock): a movement would stop with the Mac and go on after it wakes.
    func closeAtOnce()
    /// Glance becomes the Deck: it leaves without its own close motion (the Deck's open motion takes over).
    func handOffToDeck()
    /// #3188: another ModelPlan surface was asked to open and follows. The keyboard is its own, however late it appears:
    /// a close of the Glance, running or still to come, brings no other app forward.
    func surfaceFollows()
    /// Glance went away by itself (click-away, Esc, its display removed): the coordinator forgets it.
    var onClosed: (() -> Void)? { get set }
}

/// The one TE entry state machine of the app. It reads the Deck's facts at the press, asks `TESurfaceRule`, records the
/// new intent, then runs the effects. The intent is set in the same main-actor turn as the press, so a press that arrives
/// while a surface still animates sees where it is going, not where it was. An entry raised while effects run (a
/// performer's own callback) is queued and handled after, never interleaved.
@MainActor final class TEEntryCoordinator {
    struct DeckFacts: Equatable {
        /// The Deck's open intent: true from the open request until it has closed.
        var showing: Bool
        /// The window's own facts: on screen, on the active Space, not minimised, not fully covered, app not hidden.
        var visibleToUser: Bool
        /// Another window lies over a part of it.
        var overlapped = false
        var display: CGRect?
        /// macrevb-1742-1: a close is running. A closing Deck counts as closed: the next entry opens it again.
        var closing = false
        var content = TEDeckScope.all
        static let closed = DeckFacts(showing: false, visibleToUser: false, display: nil)
    }
    /// One closure per effect; `display` is the entry's display (nil when unknown), `point` the press point.
    struct Performers {
        var showGlance: @MainActor (_ offersDeck: Bool, _ display: CGRect?) -> Void = { _, _ in }
        var closeGlance: @MainActor () -> Void = {}
        /// #3188: the Deck is asked for (or came up by itself). Told whether or not the Glance counts as open here: one
        /// that is still closing must not decide about the keyboard alone.
        var surfaceFollows: @MainActor () -> Void = {}
        var expandGlance: @MainActor (TEDeckScope?, _ display: CGRect?) -> Void = { _, _ in }
        var openDeck: @MainActor (TEDeckScope?, _ point: CGPoint?, _ display: CGRect?) -> Void = { _, _, _ in }
        var moveDeck: @MainActor (TEDeckScope?, _ display: CGRect?) -> Void = { _, _ in }
        var raiseDeck: @MainActor (TEDeckScope?) -> Void = { _ in }
        var selectInDeck: @MainActor (TEDeckScope) -> Void = { _ in }
        var closeDeck: @MainActor () -> Void = {}
        var openSubscriptionSettings: @MainActor () -> Void = {}
    }
    /// How long an open or move this router made counts as done before the window reports itself visible.
    static let settleMs: UInt64 = 1000

    var performers: Performers
    /// False until a Glance surface is attached: Glance effects are then dropped (the mark click is consumed).
    var glanceAvailable: Bool
    /// False in an edition without the Deck: the rule then answers with a target that exists.
    private let deckAvailable: Bool
    /// A second press of the same control within this time is the same double click and does nothing.
    var doubleClickMs: @MainActor () -> UInt64
    private let deckFacts: @MainActor () -> DeckFacts
    private let now: @MainActor () -> UInt64
    private(set) var glanceOpen = false
    /// The display the open Glance is on (the entry's display when it was shown).
    private(set) var glanceDisplay: CGRect?
    private var pendingDeck: (display: CGRect?, at: UInt64)?
    private var lastToggle: (entry: TEEntry, display: CGRect?, at: UInt64)?
    private var running = false
    private var queued: [(TEEntry, CGRect?, CGPoint?)] = []

    init(glanceAvailable: Bool = false, deckAvailable: Bool = true, performers: Performers = .init(),
         doubleClickMs: @escaping @MainActor () -> UInt64 = { 0 },
         deckFacts: @escaping @MainActor () -> DeckFacts, now: @escaping @MainActor () -> UInt64) {
        self.glanceAvailable = glanceAvailable; self.deckAvailable = deckAvailable
        self.performers = performers; self.doubleClickMs = doubleClickMs
        self.deckFacts = deckFacts; self.now = now
    }

    /// What is open, seen from `display`. An unknown display (keyboard, accessibility) counts as the Deck's.
    private func surfaces(display: CGRect?) -> TEOpenSurfaces {
        let facts = deckFacts(), at = now()
        if !facts.showing || facts.visibleToUser || facts.closing { pendingDeck = nil }
        if let pending = pendingDeck, at >= pending.at, at - pending.at >= Self.settleMs { pendingDeck = nil }
        guard facts.showing, !facts.closing else {
            return TEOpenSurfaces(glance: glanceOpen, content: facts.content, hasDeck: deckAvailable)
        }
        let deckDisplay = pendingDeck == nil ? facts.display : pendingDeck?.display ?? facts.display
        let here = display == nil || deckDisplay == nil || display == deckDisplay
        let covered = pendingDeck == nil && (!facts.visibleToUser || facts.overlapped)
        return TEOpenSurfaces(glance: glanceOpen, deck: here ? .here(covered: covered) : .onAnotherDisplay, content: facts.content)
    }

    /// Glance closed by itself (its own dismissal finished, or its window went away): the intent follows.
    func glanceDidClose() { glanceOpen = false; glanceDisplay = nil }

    /// Sol G1 (D695): the Deck just became visible on `display` without a press (a slow open completing, a Space change).
    /// A Glance on that display closes, so the two are never visible on one display. Nil on either side counts as the same
    /// display.
    @discardableResult
    func deckBecameVisible(display: CGRect?) -> Bool {
        guard glanceOpen, glanceDisplay == nil || display == nil || glanceDisplay == display else { return false }
        performers.surfaceFollows()
        if running { queued.append((.glanceDismiss, glanceDisplay, nil)); return true }
        glanceDidClose()
        performers.closeGlance()
        return true
    }

    /// Whether `entry` would do anything now (menu item enabling).
    func canHandle(_ entry: TEEntry, display: CGRect? = nil) -> Bool {
        !available(TESurfaceRule.effects(entry, open: surfaces(display: display))).isEmpty
    }
    /// Pointing at a cell: whether its card opens now. The widget owns the card's window and its timing.
    func opensCard(_ id: String) -> Bool {
        TESurfaceRule.decide(.pointAtCell(id), open: surfaces(display: nil))?.surface == .card
    }

    func landsDeck(_ entry: TEEntry, display: CGRect?) -> Bool {
        !isRepeat(entry, display: display, at: now()) && TESurfaceRule.decide(entry, open: surfaces(display: display))?.place == .deckPlace
    }

    private func isRepeat(_ entry: TEEntry, display: CGRect?, at: UInt64) -> Bool {
        guard let last = lastToggle, last.entry == entry, last.display == display, at >= last.at else { return false }
        return at - last.at < doubleClickMs()
    }

    @discardableResult
    func handle(_ entry: TEEntry, display: CGRect? = nil, point: CGPoint? = nil) -> [TEEntryEffect] {
        if entry.isToggle {
            let at = now()
            if isRepeat(entry, display: display, at: at) { return [] }
            lastToggle = (entry, display, at)
        }
        if running { queued.append((entry, display, point)); return [] }
        running = true
        defer { running = false }
        var done = run(entry, display: display, point: point)
        while !queued.isEmpty {
            let (next, nextDisplay, nextPoint) = queued.removeFirst()
            done += run(next, display: nextDisplay, point: nextPoint)
        }
        return done
    }

    private func available(_ effects: [TEEntryEffect]) -> [TEEntryEffect] {
        guard !glanceAvailable else { return effects }
        // A Deck-to-Glance transition must fail as a unit if the Glance host is absent.
        if effects.contains(.closeDeck), effects.contains(.showGlance(offersDeck: false)) { return [] }
        return effects.filter {
            switch $0 {
            case .showGlance, .expandGlance: return false
            default: return true
            }
        }
    }

    private func run(_ entry: TEEntry, display: CGRect?, point: CGPoint?) -> [TEEntryEffect] {
        let effects = available(TESurfaceRule.effects(entry, open: surfaces(display: display)))
        // The intent first, so a re-entrant entry (queued above) sees where this one is going.
        for effect in effects {
            switch effect {
            case .showGlance: glanceOpen = true; glanceDisplay = display
            case .closeGlance: glanceDidClose()
            case .expandGlance, .openDeck: glanceDidClose(); pendingDeck = (display, now())
            case .moveDeck: pendingDeck = (display, now())
            case .closeDeck: pendingDeck = nil
            case .raiseDeck, .selectInDeck, .openSubscriptionSettings: break
            }
        }
        if effects.contains(where: \.asksForDeck) { performers.surfaceFollows() }
        for effect in effects {
            switch effect {
            case .showGlance(let offers): performers.showGlance(offers, display)
            case .closeGlance: performers.closeGlance()
            case .expandGlance(let scope): performers.expandGlance(scope, display)
            case .openDeck(let scope): performers.openDeck(scope, point, display)
            case .moveDeck(let scope): performers.moveDeck(scope, display)
            case .raiseDeck(let scope): performers.raiseDeck(scope)
            case .selectInDeck(let scope): performers.selectInDeck(scope)
            case .closeDeck: performers.closeDeck()
            case .openSubscriptionSettings: performers.openSubscriptionSettings()
            }
        }
        return effects
    }
}
