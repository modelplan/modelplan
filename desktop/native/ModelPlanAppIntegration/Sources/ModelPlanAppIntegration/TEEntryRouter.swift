// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

/// D695: the TE entries. Each one has one fixed result; nothing remembers the last-used form (D693 is superseded).
enum TEEntry: Equatable {
    /// A plain left click on the menu-bar mark: Glance (速览).
    case markClick
    /// The mark's right-click / control-click menu (spec 1.5).
    case menuOpenDeck, menuOpenGlance, menuClose
    /// A widget tile: the Deck (完整面板) with that subscription selected.
    case widgetTile(String)
    /// The widget's top key: the Deck on 全部.
    case widgetTopKey
    /// Glance's 展开 / 到完整面板 key, or ⌘↩ in Glance.
    case glanceToDeck
    /// A Glance quota row or its keyboard shortcut opens the Deck on that member.
    case glanceOpenMember(String)
    /// ⌘↩ in the Deck.
    case deckToGlance
    /// The Deck's 收起 key or ⌘W in the Deck.
    case deckClose
    /// A click away from Glance (never a click on the mark itself, which is `markClick`), or ⌘W in Glance.
    case glanceDismiss
    /// Esc in Glance once the page has no layer left to close (spec 3: 预演 → 提醒 → 白线 → 速览).
    case glanceEscape
    /// Glance dragged down past the tear-off distance and let go (spec 3: 往下拖速览过 24 撕成完整面板).
    case glanceTearOff

    /// With Glance under the mark open, this entry opens the Deck by growing it from Glance.
    var growsGlance: Bool {
        switch self {
        case .menuOpenDeck, .glanceToDeck, .glanceOpenMember, .glanceTearOff: return true
        default: return false
        }
    }
    var requiresKeyWindow: Bool {
        switch self {
        case .widgetTile, .widgetTopKey: return true
        default: return false
        }
    }
}

/// Where a surface grows from and shrinks back to (spec 4: 从图标下或挂件旁).
enum TEEntryOrigin: Equatable { case mark, widget }

/// The Deck's selection an entry asks for; nil in an effect keeps the Deck's current one.
enum TEDeckScope: Equatable { case all, subscription(String) }

/// Where the Deck is, seen from the display an entry was made on.
enum TEDeckSight: Equatable {
    case closed
    /// Shown and seen on the entry's display, or still opening there.
    case visibleHere
    /// Shown, but on another display, another Space, behind a full-screen app, minimised or fully covered.
    case elsewhere

    /// `showing` is the Deck's open intent (true from the open request until it has closed); `visibleToUser` the
    /// window's own facts (on screen, on the active Space, not minimised, not fully covered, app not hidden).
    /// `pendingHere` is an open this router made on the entry's display that the window has not reported yet: a
    /// second press during the Deck's opening finds it here, not elsewhere. An unknown display (keyboard, accessibility)
    /// trusts the window facts alone.
    static func classify(showing: Bool, visibleToUser: Bool, deckDisplay: CGRect?, entryDisplay: CGRect?,
                         pendingHere: Bool) -> TEDeckSight {
        guard showing else { return .closed }
        if visibleToUser {
            guard let entryDisplay, let deckDisplay else { return .visibleHere }
            return deckDisplay == entryDisplay ? .visibleHere : .elsewhere
        }
        return pendingHere ? .visibleHere : .elsewhere
    }
}

/// Glance as the router last left it. The state is the intent, set in the same main-actor turn as the press, so a
/// press that arrives while a surface still animates sees where it is going, not where it was.
enum TEGlanceState: Equatable {
    case closed
    /// `offersDeck`: its top key reads 到完整面板 (the Deck exists elsewhere) instead of 展开.
    case open(origin: TEEntryOrigin, offersDeck: Bool)
    var isOpen: Bool { self != .closed }
}

enum TEEntryEffect: Equatable {
    case showGlance(TEEntryOrigin, offersDeck: Bool)
    case closeGlance
    /// Glance grows into the Deck where it is (spec 4: 完整面板从来处放大).
    case expandGlance(scope: TEDeckScope?)
    case openDeck(TEEntryOrigin, scope: TEDeckScope?)
    /// The Deck is open elsewhere: bring it forward where it is (never pulled onto this display) and flash its edge.
    case revealDeck(scope: TEDeckScope?)
    /// The Deck is visible here: only flash its edge (300 ms orange stroke) and select.
    case flashDeck(scope: TEDeckScope?)
    /// ⌘↩ in the Deck / 打开速览 with the Deck here: the Deck shrinks into Glance under the mark.
    case shrinkDeck
    case closeDeck
}

/// D695 entry table as a pure function. Invariant: never two TE surfaces visible on one display, so no effect list
/// shows Glance while the Deck is visible on the entry's display.
enum TEEntryRouter {
    static func route(_ entry: TEEntry, deck: TEDeckSight, glance: TEGlanceState) -> [TEEntryEffect] {
        switch entry {
        case .markClick:
            if glance.isOpen { return [.closeGlance] }
            switch deck {
            case .visibleHere: return [.flashDeck(scope: nil)]
            case .elsewhere: return [.showGlance(.mark, offersDeck: true)]
            case .closed: return [.showGlance(.mark, offersDeck: false)]
            }
        case .menuOpenGlance:
            if glance.isOpen { return [] }
            switch deck {
            case .visibleHere: return [.shrinkDeck]
            case .elsewhere: return [.showGlance(.mark, offersDeck: true)]
            case .closed: return [.showGlance(.mark, offersDeck: false)]
            }
        case .menuOpenDeck: return deckEntry(.mark, scope: nil, deck: deck, glance: glance)
        case .glanceToDeck: return deckEntry(.mark, scope: .all, deck: deck, glance: glance)
        case .glanceOpenMember(let id):
            return glance.isOpen ? deckEntry(.mark, scope: .subscription(id), deck: deck, glance: glance) : []
        case .widgetTile(let id): return deckEntry(.widget, scope: .subscription(id), deck: deck, glance: glance)
        case .widgetTopKey: return deckEntry(.widget, scope: .all, deck: deck, glance: glance)
        case .deckToGlance: return deck == .closed ? [] : [.shrinkDeck]
        case .deckClose: return deck == .closed ? [] : [.closeDeck]
        case .menuClose: return (glance.isOpen ? [.closeGlance] : []) + (deck == .closed ? [] : [.closeDeck])
        case .glanceDismiss, .glanceEscape: return glance.isOpen ? [.closeGlance] : []
        case .glanceTearOff: return glance.isOpen ? deckEntry(.mark, scope: nil, deck: deck, glance: glance) : []
        }
    }

    private static func deckEntry(_ origin: TEEntryOrigin, scope: TEDeckScope?, deck: TEDeckSight,
                                  glance: TEGlanceState) -> [TEEntryEffect] {
        let dismiss: [TEEntryEffect] = glance.isOpen ? [.closeGlance] : []
        switch deck {
        case .visibleHere: return dismiss + [.flashDeck(scope: scope)]
        case .elsewhere: return dismiss + [.revealDeck(scope: scope)]
        case .closed:
            // Glance under the mark grows into the Deck; a widget entry grows the Deck from the widget instead.
            if case .open(.mark, _) = glance, origin == .mark { return [.expandGlance(scope: scope)] }
            return dismiss + [.openDeck(origin, scope: scope)]
        }
    }
}

/// The Glance (速览) window, attached by its owner (TE phase 3, part 2). It only draws and moves; every decision about
/// when it shows comes from `TEEntryCoordinator`.
@MainActor protocol TEGlanceSurface: AnyObject {
    /// Grow from under the mark on `display` (or beside the widget); an interrupted close reverses from where it is.
    func show(origin: TEEntryOrigin, offersDeck: Bool, display: CGRect?)
    /// Shrink back to where it came from; an interrupted open reverses from where it is.
    func close()
    /// Glance becomes the Deck: it leaves without its own close motion (the Deck's open motion takes over).
    func handOffToDeck()
    /// Glance went away by itself (click-away, Esc, its display removed): the coordinator forgets it.
    var onClosed: (() -> Void)? { get set }
}

/// The one TE entry state machine of the app: the menu-bar mark, its menu, the widget and the Deck and Glance keys all
/// go through `handle`. It reads the Deck's facts at the press, routes, records the new intent, then runs the effects.
/// An entry raised while effects run (a performer's own callback) is queued and handled after, never interleaved.
@MainActor final class TEEntryCoordinator {
    struct DeckFacts: Equatable {
        var showing: Bool, visibleToUser: Bool, inFront: Bool, display: CGRect?
        /// macrevb-1742-1: a close is running. The outside press of a widget click (its mouse-up reaches the window's
        /// monitor before the tile's action) starts one inside the pending-open interval.
        var closing = false
        static let closed = DeckFacts(showing: false, visibleToUser: false, inFront: false, display: nil)
    }
    /// One closure per effect; `display` is the entry's display (nil when unknown), `point` the press point.
    struct Performers {
        var showGlance: @MainActor (TEEntryOrigin, Bool, CGRect?) -> Void = { _, _, _ in }
        var closeGlance: @MainActor () -> Void = {}
        var expandGlance: @MainActor (TEDeckScope?) -> Void = { _ in }
        var openDeck: @MainActor (TEEntryOrigin, TEDeckScope?, CGPoint?, CGRect?) -> Void = { _, _, _, _ in }
        var revealDeck: @MainActor (TEDeckScope?) -> Void = { _ in }
        var flashDeck: @MainActor (TEDeckScope?) -> Void = { _ in }
        var shrinkDeck: @MainActor (CGRect?) -> Void = { _ in }
        var closeDeck: @MainActor () -> Void = {}
    }
    /// How long an open this router made counts as "here" before the window reports itself visible.
    static let settleMs: UInt64 = 1000

    var performers: Performers
    /// False until a Glance surface is attached: Glance effects are then dropped (the mark click is consumed).
    var glanceAvailable: Bool
    private let deckFacts: @MainActor () -> DeckFacts
    private let now: @MainActor () -> UInt64
    private(set) var glance: TEGlanceState = .closed
    /// The display the open Glance is on (the entry's display when it was shown).
    private(set) var glanceDisplay: CGRect?
    private var pendingDeck: (display: CGRect?, at: UInt64)?
    private var running = false
    private var queued: [(TEEntry, CGRect?, CGPoint?)] = []

    init(glanceAvailable: Bool = false, performers: Performers = .init(),
         deckFacts: @escaping @MainActor () -> DeckFacts, now: @escaping @MainActor () -> UInt64) {
        self.glanceAvailable = glanceAvailable; self.performers = performers
        self.deckFacts = deckFacts; self.now = now
    }

    private func sight(for entry: TEEntry, display: CGRect?) -> TEDeckSight {
        let facts = deckFacts(), at = now()
        // A closing Deck is not "still opening there": the entry brings it back (reveal) instead of only flashing it.
        if !facts.showing || facts.visibleToUser || facts.closing { pendingDeck = nil }
        if let pending = pendingDeck, at >= pending.at, at - pending.at >= Self.settleMs { pendingDeck = nil }
        // P2-50 rule 3: Glance under the mark grows into the Deck also while the Deck's close still runs, so for the
        // entries that grow it the closing Deck counts as closed (the console takes that close back).
        if facts.closing, entry.growsGlance, case .open(.mark, _) = glance { return .closed }
        // A partly visible Deck can still be behind the active app. The widget press must raise it.
        if entry.requiresKeyWindow, facts.showing, !facts.inFront { return .elsewhere }
        let pendingHere = pendingDeck.map { $0.display == nil || display == nil || $0.display == display } ?? false
        return TEDeckSight.classify(showing: facts.showing, visibleToUser: facts.visibleToUser,
                                    deckDisplay: facts.display, entryDisplay: display, pendingHere: pendingHere)
    }

    /// Glance closed by itself (its own dismissal finished, or its window went away): the intent follows.
    func glanceDidClose() { glance = .closed; glanceDisplay = nil }

    /// Sol G1 (D695): the Deck just became visible on `display` without a press (a slow open completing, a Space change).
    /// A Glance on that display closes, so the two are never visible on one display. Nil on either side counts as the same
    /// display.
    @discardableResult
    func deckBecameVisible(display: CGRect?) -> Bool {
        guard glance.isOpen, glanceDisplay == nil || display == nil || glanceDisplay == display else { return false }
        if running { queued.append((.glanceDismiss, glanceDisplay, nil)); return true }
        glance = .closed; glanceDisplay = nil
        performers.closeGlance()
        return true
    }

    /// Whether the effect list for `entry` would do anything now (menu item enabling).
    func canHandle(_ entry: TEEntry, display: CGRect? = nil) -> Bool {
        !available(TEEntryRouter.route(entry, deck: sight(for: entry, display: display), glance: glance)).isEmpty
    }

    @discardableResult
    func handle(_ entry: TEEntry, display: CGRect? = nil, point: CGPoint? = nil) -> [TEEntryEffect] {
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
        return effects.filter {
            switch $0 {
            case .showGlance, .shrinkDeck, .expandGlance: return false
            default: return true
            }
        }
    }

    private func run(_ entry: TEEntry, display: CGRect?, point: CGPoint?) -> [TEEntryEffect] {
        let effects = available(TEEntryRouter.route(entry, deck: sight(for: entry, display: display), glance: glance))
        // The intent first, so a re-entrant entry (queued above) sees where this one is going.
        for effect in effects {
            switch effect {
            case .showGlance(let origin, let offers): glance = .open(origin: origin, offersDeck: offers); glanceDisplay = display
            case .closeGlance: glance = .closed; glanceDisplay = nil
            case .expandGlance, .openDeck: glance = .closed; glanceDisplay = nil; pendingDeck = (display, now())
            case .shrinkDeck: glance = .open(origin: .mark, offersDeck: false); glanceDisplay = display; pendingDeck = nil
            case .closeDeck: pendingDeck = nil
            case .revealDeck, .flashDeck: break
            }
        }
        for effect in effects {
            switch effect {
            case .showGlance(let origin, let offers): performers.showGlance(origin, offers, display)
            case .closeGlance: performers.closeGlance()
            case .expandGlance(let scope): performers.expandGlance(scope)
            case .openDeck(let origin, let scope): performers.openDeck(origin, scope, point, display)
            case .revealDeck(let scope): performers.revealDeck(scope)
            case .flashDeck(let scope): performers.flashDeck(scope)
            case .shrinkDeck: performers.shrinkDeck(display)
            case .closeDeck: performers.closeDeck()
            }
        }
        return effects
    }
}
