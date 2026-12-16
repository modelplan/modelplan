// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

// P2-32 (beta.6), first half: the pure logic of the native Glance's interaction. No AppKit, no drawing, no timers of its
// own: time comes in as a parameter on every call (the injected clock), and every deadline is part of the state that
// started it, so a state that ends takes its deadline with it (`nextDeadline` is derived, never stored on its own).
//
// Why here: TEGlanceGeometry.swift and TEGlanceMotion (the 180 / 160 ms values this machine reuses) already live beside
// TEGlanceWindow in ModelPlanAppIntegration, and the machine speaks TEEntry (TEEntryRouter.swift), which is internal to
// this module. TEGlanceWindow stays unchanged here; the Mac lane that draws the native Glance (P2-31) wires it in by
// feeding events in and performing the effects that come out.
//
// Sources, in order of authority: spec-addendum-zh.md (2.1, 2.2), interaction-merged-spec-zh.md (3 item 3, 4),
// D26-spec-final-zh.md (7.1 cancel rules, 7.2 Glance), prototype d26-final-v2.html; hand-over p2-31-34 (Fields).

/// Every number of the Glance interaction, each with the section it comes from.
enum TEGlanceSpec {
    /// D26 7.2 / merged 3 item 3: "24 pt 以内不动" - the pull does not move up to here, and follows the pointer after.
    static let pullStart: CGFloat = 24
    /// D26 7.2 / merged 3 item 3: let go at 72 pt (arrived there) or more and it becomes the Deck, otherwise it springs back.
    static let pullHandOver: CGFloat = 72
    /// D26 7.2: "往下拖超过 4 px 就算拖动，不会再触发点行".
    static let rowDragSlop: CGFloat = 4
    /// D26 7.2 (D696): open 180 ms, close 160 ms, reduced motion a 150 ms fade (TEGlanceMotion holds the values).
    static let openSeconds = TEGlanceMotion.openSeconds
    static let closeSeconds = TEGlanceMotion.closeSeconds
    static let reducedSeconds = TEGlanceMotion.reducedSeconds
    /// D26 7.2: "由 90% 长到 100%".
    static let closedScale = TEGlanceMotion.closedScale
    /// Not in the spec: the pull's way back. Same as the shipped TEGlanceWindow.springBackSeconds and the 200 ms of
    /// D26 7.2 / A 4.5 (面板缩回速览). Reduced motion: no motion (D26 7.1: pointers go straight to place).
    static let springBackSeconds = 0.2
    /// Not in the spec: the shipped TEGlanceWindow.contentWaitSeconds (F01, no flash of an empty plate).
    static let contentWaitSeconds = 0.3
}

/// One row as Go wrote it (hand-over p2-31-34, Fields: `kind`). Swift never computes a row.
struct TEGlanceRow: Equatable {
    enum Kind: Equatable {
        /// Click opens the Deck on this member (D886, addendum 2.1; D26 7.2 Enter / Space the same).
        case subscription(memberID: String)
        /// The "+N" row: Glance switches to the rest rows in place (addendum 2.2).
        case rest
        /// Back to the first rows.
        case front
        /// Settings > Subscriptions.
        case add
        /// Shows a state only: no click, not reachable by Tab.
        case reading
    }
    var id: String
    var kind: Kind
    var isActionable: Bool { kind != .reading }
}

enum TEGlancePage: Equatable { case rows, rest }

enum TEGlanceKey: Equatable { case tab, backTab, activate }

enum TEGlanceInput: Equatable {
    // Commands from the entry state machine (TEEntryCoordinator).
    /// `focus`: an opaque name of what had the keyboard focus (D26 7.2 "焦点"). `awaitsContent`: wait for the page's
    /// first draw, at most 0.3 s. `reversible`: a Glance that is closing at the same place reverses from where it is;
    /// anywhere else it starts again from closed.
    case show(focus: String?, awaitsContent: Bool, reversible: Bool)
    case close
    /// Glance becomes the Deck: it leaves without its own close motion and does not take the focus back.
    case handOff
    case tick
    // Answers.
    case contentReady(generation: Int)
    case surfacesChanged
    case surfaces(generation: Int, sequence: Int, rows: [TEGlanceRow], rest: [TEGlanceRow])
    // Pointer. `down` is how far the pointer is below where it was pressed (points, negative = above).
    case pointerDown(row: String?, primaryButton: Bool)
    case pointerMoved(down: CGFloat)
    case pointerUp(row: String?, down: CGFloat)
    /// pointercancel, lost capture, the window lost focus, a second pointer: all one path (D26 7.1 取消按压).
    case pointerCancelled
    // Keys.
    case key(TEGlanceKey, isRepeat: Bool)
    /// `pageTakesIt`: the page still has a layer of its own to close first.
    case escape(pageTakesIt: Bool)
    case commandReturn
    case commandW
    /// A press anywhere but Glance and the mark.
    case clickAway
    // System (SWIFT-08).
    case systemSleep, systemWake, screenLocked, screenUnlocked
    case setReduceMotion(Bool)
}

enum TEGlanceEffect: Equatable {
    /// The panel goes on screen at progress 0 and the page is fed (`willShow`); answers carry `generation`.
    case present(generation: Int)
    /// Run one move from `from`; `reduceMotion` = a linear fade without scale.
    case animate(opening: Bool, from: CGFloat, seconds: Double, reduceMotion: Bool, generation: Int)
    /// The panel leaves (orderOut, all layer animations removed, the page forgets). `closed`: tell the coordinator
    /// (`onClosed`); false for a hand-off, which the coordinator started itself.
    case hide(generation: Int, closed: Bool)
    /// The pull's offset below the resting place, in points.
    case setPull(CGFloat)
    case springBack(from: CGFloat, seconds: Double)
    case requestSurfaces(generation: Int, sequence: Int)
    case drawSurfaces(page: TEGlancePage)
    case showPage(TEGlancePage)
    case setFocusedRow(String?)
    case restoreFocus(String)
    case openSubscriptions
    case route(TEEntry)
}

/// The Glance interaction as a value type. Every input in every state has a defined result; the table is in the tests.
struct TEGlanceMachine {
    enum Phase: Equatable {
        case hidden
        /// On screen at progress 0, waiting for the page's first draw until `deadline`.
        case waiting(deadline: Double)
        case moving(opening: Bool, from: CGFloat, start: Double, end: Double, reduceMotion: Bool)
        case open
    }
    struct Press: Equatable {
        var row: String?
        var dragged = false
        var lifted = false
        var offset: CGFloat = 0
    }
    struct Settle: Equatable { var from: CGFloat; var start: Double; var end: Double }

    private(set) var phase: Phase = .hidden
    /// D26 7.2 (Astra #7): one counter for every form command (show, close, hand-off, system close). A drag, a move or
    /// an answer that belongs to an older number is void.
    private(set) var generation = 0
    private(set) var press: Press?
    private(set) var settle: Settle?
    private(set) var page: TEGlancePage = .rows
    private(set) var rows: [TEGlanceRow] = []
    private(set) var restRows: [TEGlanceRow] = []
    private(set) var focusedRow: String?
    private(set) var returnFocus: String?
    private(set) var requestedSequence = 0
    private(set) var appliedSequence = 0
    private(set) var sleeping = false
    private(set) var locked = false
    var reduceMotion = false

    init() {}

    var isVisible: Bool {
        switch phase {
        case .waiting, .open: return true
        case .moving(let opening, _, _, _, _): return opening
        case .hidden: return false
        }
    }
    var isOpen: Bool { phase == .open }
    var isSuspended: Bool { sleeping || locked }
    var currentRows: [TEGlanceRow] { page == .rows ? rows : restRows }

    /// The earliest moment something must happen without an input. Derived from the state, so it cannot outlive it.
    var nextDeadline: Double? {
        var all: [Double] = []
        switch phase {
        case .waiting(let deadline): all.append(deadline)
        case .moving(_, _, _, let end, _): all.append(end)
        case .hidden, .open: break
        }
        if let settle { all.append(settle.end) }
        return all.min()
    }

    /// 0 closed, 1 open; opacity equals progress (TEGlanceMotion).
    func progress(at now: Double) -> CGFloat {
        switch phase {
        case .hidden, .waiting: return 0
        case .open: return 1
        case .moving(let opening, let from, let start, _, let reduce):
            return TEGlanceMotion.progress(opening: opening, from: from, at: now - start, reduceMotion: reduce)
        }
    }
    /// The pull's offset on screen: the pointer's while held, the way back while it springs, else 0.
    func pullOffset(at now: Double) -> CGFloat {
        if let press, press.lifted { return press.offset }
        guard let settle else { return 0 }
        let length = settle.end - settle.start
        let x = length > 0 ? min(max((now - settle.start) / length, 0), 1) : 1
        return settle.from * CGFloat(1 - TEGlanceMotion.bezier(TEGlanceMotion.openCurve, x))
    }

    mutating func handle(_ input: TEGlanceInput, at now: Double) -> [TEGlanceEffect] {
        switch input {
        case let .show(focus, awaitsContent, reversible): return show(focus, awaitsContent, reversible, now)
        case .close: return close(now)
        case .handOff: return handOff()
        case .tick: return tick(now)
        case let .contentReady(ticket):
            guard case .waiting = phase, ticket == generation else { return [] }
            return beginMove(opening: true, from: 0, now)
        case .surfacesChanged:
            guard isVisible else { return [] }
            requestedSequence += 1
            return [.requestSurfaces(generation: generation, sequence: requestedSequence)]
        case let .surfaces(ticket, sequence, newRows, newRest):
            guard isVisible, ticket == generation, sequence > appliedSequence else { return [] }
            return apply(sequence, newRows, newRest)
        case let .pointerDown(row, primary): return pointerDown(row, primary)
        case let .pointerMoved(down): return pointerMoved(down)
        case let .pointerUp(row, down): return pointerUp(row, down, now)
        case .pointerCancelled: return cancelPress(now)
        case let .key(key, isRepeat): return handleKey(key, isRepeat)
        case let .escape(pageTakesIt):
            // D26 7.2: Esc while pulling = spring back, and nothing else.
            if press != nil { return cancelPress(now) }
            guard isVisible, !pageTakesIt else { return [] }
            return [.route(.glanceEscape)]
        case .commandReturn: return command(.glanceToDeck, now)
        case .commandW, .clickAway: return command(.glanceDismiss, now)
        case .systemSleep: sleeping = true; return hideNow()
        case .screenLocked: locked = true; return hideNow()
        case .systemWake: sleeping = false; return []
        case .screenUnlocked: locked = false; return []
        case let .setReduceMotion(value): reduceMotion = value; return []
        }
    }

    // MARK: open and close (D26 7.2: 180 ms open from 90%, 160 ms close, reversible at any moment)

    private mutating func show(_ focus: String?, _ awaits: Bool, _ reversible: Bool, _ now: Double) -> [TEGlanceEffect] {
        guard !isSuspended else { return [] }
        switch phase {
        case .waiting, .open: return []
        case .moving(let opening, _, _, _, _) where opening: return []
        case .moving:
            // Closing: reverse from where it is, or start again from closed when it was somewhere else.
            let from = reversible ? progress(at: now) : 0
            generation += 1
            let pull = clearPullEffects()
            clearPull()
            returnFocus = returnFocus ?? focus
            var out = pull
            if from == 0 { out.append(.present(generation: generation)) }
            return out + beginMove(opening: true, from: from, now)
        case .hidden:
            generation += 1
            clearPull()
            page = .rows
            focusedRow = nil
            returnFocus = focus
            requestedSequence += 1
            var out: [TEGlanceEffect] = [.present(generation: generation),
                                         .requestSurfaces(generation: generation, sequence: requestedSequence)]
            if awaits {
                phase = .waiting(deadline: now + TEGlanceSpec.contentWaitSeconds)
            } else {
                out += beginMove(opening: true, from: 0, now)
            }
            return out
        }
    }

    private mutating func close(_ now: Double) -> [TEGlanceEffect] {
        switch phase {
        case .hidden: return []
        case .moving(let opening, _, _, _, _) where !opening: return []
        default:
            let from = progress(at: now)
            let out = clearPullEffects()
            generation += 1
            clearPull()
            return out + beginMove(opening: false, from: from, now)
        }
    }

    private mutating func handOff() -> [TEGlanceEffect] {
        guard phase != .hidden else { return [] }
        return leave(closed: false)
    }

    /// Sleep and lock (SWIFT-08): gone at once, whatever it was doing, with nothing left that could bring it back.
    private mutating func hideNow() -> [TEGlanceEffect] {
        guard phase != .hidden else { clearPull(); return [] }
        return leave(closed: true)
    }

    private mutating func leave(closed: Bool) -> [TEGlanceEffect] {
        generation += 1
        phase = .hidden
        clearPull()
        focusedRow = nil
        returnFocus = nil
        return [.hide(generation: generation, closed: closed)]
    }

    private mutating func beginMove(opening: Bool, from: CGFloat, _ now: Double) -> [TEGlanceEffect] {
        let seconds = TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: reduceMotion)
        if seconds <= 0 { return finishMove(opening: opening) }
        phase = .moving(opening: opening, from: from, start: now, end: now + seconds, reduceMotion: reduceMotion)
        return [.animate(opening: opening, from: from, seconds: seconds, reduceMotion: reduceMotion, generation: generation)]
    }

    private mutating func finishMove(opening: Bool) -> [TEGlanceEffect] {
        if opening { phase = .open; return [] }
        phase = .hidden
        clearPull()
        focusedRow = nil
        var out: [TEGlanceEffect] = [.hide(generation: generation, closed: true)]
        if let focus = returnFocus { out.append(.restoreFocus(focus)) }
        returnFocus = nil
        return out
    }

    private mutating func tick(_ now: Double) -> [TEGlanceEffect] {
        var out: [TEGlanceEffect] = []
        if let settle, now >= settle.end { self.settle = nil }
        switch phase {
        case .waiting(let deadline) where now >= deadline: out += beginMove(opening: true, from: 0, now)
        case .moving(let opening, _, _, let end, _) where now >= end: out += finishMove(opening: opening)
        default: break
        }
        return out
    }

    // MARK: rows

    private mutating func apply(_ sequence: Int, _ newRows: [TEGlanceRow], _ newRest: [TEGlanceRow]) -> [TEGlanceEffect] {
        appliedSequence = sequence
        rows = newRows
        restRows = newRest
        var out: [TEGlanceEffect] = []
        if page == .rest, newRest.isEmpty { page = .rows; out.append(.showPage(.rows)) }
        if let focus = focusedRow, !currentRows.contains(where: { $0.id == focus && $0.isActionable }) {
            focusedRow = nil
            out.append(.setFocusedRow(nil))
        }
        return [.drawSurfaces(page: page)] + out
    }

    private mutating func activate(_ id: String) -> [TEGlanceEffect] {
        guard let row = currentRows.first(where: { $0.id == id }) else { return [] }
        switch row.kind {
        case .subscription(let member): return [.route(.glanceOpenMember(member))]
        case .rest:
            page = .rest
            focusedRow = restRows.first(where: \.isActionable)?.id
            return [.showPage(.rest), .setFocusedRow(focusedRow)]
        case .front:
            page = .rows
            focusedRow = rows.first(where: { $0.kind == .rest })?.id ?? rows.first(where: \.isActionable)?.id
            return [.showPage(.rows), .setFocusedRow(focusedRow)]
        case .add:
            // Settings takes the focus; the close that follows must not give it back to the old place.
            returnFocus = nil
            return [.openSubscriptions, .route(.glanceDismiss)]
        case .reading: return []
        }
    }

    private mutating func handleKey(_ key: TEGlanceKey, _ isRepeat: Bool) -> [TEGlanceEffect] {
        guard phase == .open, press == nil else { return [] }
        let order = currentRows.filter(\.isActionable).map(\.id)
        switch key {
        case .activate:
            // D26 7.1: the auto-repeat of a held Enter / Space never presses again.
            guard !isRepeat, let id = focusedRow else { return [] }
            return activate(id)
        case .tab, .backTab:
            guard !order.isEmpty else { return [] }
            let at = focusedRow.flatMap { order.firstIndex(of: $0) }
            let next: Int
            if let at { next = (at + (key == .tab ? 1 : order.count - 1)) % order.count } else { next = key == .tab ? 0 : order.count - 1 }
            focusedRow = order[next]
            return [.setFocusedRow(focusedRow)]
        }
    }

    // MARK: pointer and pull (D26 7.2: nothing until 24, follows after, 72 hands over, otherwise back)

    private mutating func pointerDown(_ row: String?, _ primary: Bool) -> [TEGlanceEffect] {
        guard primary, phase == .open, settle == nil else { return [] }
        press = Press(row: row)
        return []
    }

    private mutating func pointerMoved(_ down: CGFloat) -> [TEGlanceEffect] {
        guard var current = press, phase == .open else { return [] }
        current.dragged = current.dragged || abs(down) > TEGlanceSpec.rowDragSlop
        if down > TEGlanceSpec.pullStart { current.lifted = true }
        let offset = current.lifted ? max(0, down - TEGlanceSpec.pullStart) : 0
        let changed = offset != current.offset
        current.offset = offset
        press = current
        return current.lifted && changed ? [.setPull(offset)] : []
    }

    private mutating func pointerUp(_ row: String?, _ down: CGFloat, _ now: Double) -> [TEGlanceEffect] {
        guard let current = press, phase == .open else { press = nil; return [] }
        press = nil
        let pulled = current.lifted || down > TEGlanceSpec.pullStart
        if pulled {
            var out: [TEGlanceEffect] = []
            if down >= TEGlanceSpec.pullHandOver { out.append(.route(.glanceTearOff)) }
            return out + springBack(from: max(0, down - TEGlanceSpec.pullStart), now)
        }
        guard !current.dragged, abs(down) <= TEGlanceSpec.rowDragSlop, let id = current.row, id == row else { return [] }
        return activate(id)
    }

    private mutating func cancelPress(_ now: Double) -> [TEGlanceEffect] {
        guard let current = press else { return [] }
        press = nil
        return springBack(from: current.offset, now)
    }

    private mutating func springBack(from lift: CGFloat, _ now: Double) -> [TEGlanceEffect] {
        guard lift > 0 else { return [] }
        if reduceMotion { return [.setPull(0)] }
        settle = Settle(from: lift, start: now, end: now + TEGlanceSpec.springBackSeconds)
        return [.springBack(from: lift, seconds: TEGlanceSpec.springBackSeconds)]
    }

    /// A newer form command (⌘↩, ⌘W, a click away): the pull is void at once, whatever the coordinator then decides.
    private mutating func command(_ entry: TEEntry, _ now: Double) -> [TEGlanceEffect] {
        guard isVisible else { return [] }
        return cancelPress(now) + [.route(entry)]
    }

    private func clearPullEffects() -> [TEGlanceEffect] {
        (press?.offset ?? 0) > 0 || settle != nil ? [.setPull(0)] : []
    }
    private mutating func clearPull() { press = nil; settle = nil }
}
