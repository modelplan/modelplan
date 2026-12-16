// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
@testable import ModelPlanAppIntegration

/// A machine and the clock that drives it. `run` fires every deadline the machine names, in order, like a host would.
private struct Rig {
    var machine = TEGlanceMachine()
    var now = 100.0
    @discardableResult mutating func send(_ input: TEGlanceInput, after seconds: Double = 0) -> [TEGlanceEffect] {
        now += seconds
        return machine.handle(input, at: now)
    }
    @discardableResult mutating func run(for seconds: Double) -> [TEGlanceEffect] {
        let target = now + seconds
        var out: [TEGlanceEffect] = []
        while let deadline = machine.nextDeadline, deadline <= target {
            now = max(now, deadline)
            out += machine.handle(.tick, at: now)
        }
        now = target
        return out
    }
    @discardableResult mutating func show(focus: String? = "editor", awaits: Bool = false) -> [TEGlanceEffect] {
        send(.show(focus: focus, awaitsContent: awaits, reversible: true))
    }
    /// Shown, fully open, rows delivered.
    static func open(focus: String? = "editor") -> Rig {
        var rig = Rig()
        _ = rig.show(focus: focus)
        rig.run(for: 0.2)
        rig.deliver()
        return rig
    }
    mutating func deliver(generation: Int? = nil, sequence: Int? = nil) {
        send(.surfaces(generation: generation ?? machine.generation, sequence: sequence ?? machine.requestedSequence,
                       rows: glanceRows, rest: glanceRest))
    }
}

private let glanceRows: [TEGlanceRow] = [
    .init(id: "r-codex", kind: .subscription(memberID: "codex")),
    .init(id: "r-claude", kind: .subscription(memberID: "claude")),
    .init(id: "r-read", kind: .reading),
    .init(id: "r-rest", kind: .rest),
    .init(id: "r-add", kind: .add),
]
private let glanceRest: [TEGlanceRow] = [
    .init(id: "s-glm", kind: .subscription(memberID: "glm")),
    .init(id: "s-front", kind: .front),
]

/// P2-32 (beta.6): the pure logic of the native Glance's interaction (TEGlanceInteraction.swift). No AppKit; time is the
/// rig's own clock. Test names carry the source of each number: D26 = D26-spec-final-zh.md, MERGED = interaction-merged-
/// spec-zh.md, ADD = spec-addendum-zh.md, HAND = p2-31-34-mac-handover.md.
@MainActor final class TEGlanceInteractionTests: XCTestCase {
    private func restores(_ effects: [TEGlanceEffect]) -> Bool {
        for effect in effects { if case .restoreFocus = effect { return true } }
        return false
    }
    private func request(in effects: [TEGlanceEffect]) -> (Int, Int)? {
        for effect in effects { if case let .requestSurfaces(generation, sequence) = effect { return (generation, sequence) } }
        return nil
    }
    private func animation(_ effects: [TEGlanceEffect]) -> (opening: Bool, from: CGFloat, seconds: Double, reduce: Bool)? {
        for effect in effects {
            if case let .animate(opening, from, seconds, reduce, _) = effect { return (opening, from, seconds, reduce) }
        }
        return nil
    }
    private func clicks(_ rig: inout Rig, _ id: String) -> [TEGlanceEffect] {
        rig.send(.pointerDown(row: id, primaryButton: true))
        return rig.send(.pointerUp(row: id, down: 0), after: 0.05)
    }

    // MARK: 1. open and close

    func testD26_7_2_openGrowsFrom90PercentIn180msAndCloseTakes160ms() {
        XCTAssertEqual(TEGlanceSpec.closedScale, 0.9)
        XCTAssertEqual(TEGlanceSpec.openSeconds, 0.18, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceSpec.closeSeconds, 0.16, accuracy: 1e-9)
        var rig = Rig()
        let opened = rig.show()
        let move = animation(opened)
        XCTAssertEqual(move?.opening, true); XCTAssertEqual(move?.from, 0)
        XCTAssertEqual(move?.seconds ?? 0, 0.18, accuracy: 1e-9)
        XCTAssertEqual(rig.machine.progress(at: rig.now), 0)
        XCTAssertEqual(rig.machine.nextDeadline ?? 0, rig.now + 0.18, accuracy: 1e-9)
        rig.run(for: 0.179); XCTAssertEqual(rig.machine.phase == .open, false)
        rig.run(for: 0.002); XCTAssertEqual(rig.machine.phase, .open)
        XCTAssertNil(rig.machine.nextDeadline)
        let closing = rig.send(.close)
        XCTAssertEqual(animation(closing)?.opening, false)
        XCTAssertEqual(animation(closing)?.seconds ?? 0, 0.16, accuracy: 1e-9)
        let end = rig.run(for: 0.17)
        XCTAssertEqual(rig.machine.phase, .hidden)
        XCTAssertTrue(end.contains(.hide(generation: rig.machine.generation, closed: true)))
    }

    func testD26_7_2_openAndCloseAreReversibleAtAnyMomentWithoutAJump() {
        var rig = Rig()
        rig.show()
        rig.run(for: 0.06)
        let before = rig.machine.progress(at: rig.now)
        XCTAssertGreaterThan(before, 0); XCTAssertLessThan(before, 1)
        let closing = rig.send(.close)
        XCTAssertEqual(animation(closing)?.from ?? -1, before, accuracy: 1e-9)
        XCTAssertEqual(rig.machine.progress(at: rig.now), before, accuracy: 1e-9)
        rig.run(for: 0.04)
        let mid = rig.machine.progress(at: rig.now)
        XCTAssertLessThan(mid, before)
        let reopening = rig.send(.show(focus: nil, awaitsContent: false, reversible: true))
        XCTAssertEqual(animation(reopening)?.opening, true)
        XCTAssertEqual(animation(reopening)?.from ?? -1, mid, accuracy: 1e-9)
        XCTAssertEqual(rig.machine.progress(at: rig.now), mid, accuracy: 1e-9)
        XCTAssertFalse(reopening.contains(.present(generation: rig.machine.generation)), "no new present: it never left")
        rig.run(for: 1)
        XCTAssertEqual(rig.machine.phase, .open)
    }

    func testD26_7_2_aCloseAtAnotherPlaceStartsFromClosedNotFromTheOldProgress() {
        var rig = Rig()
        rig.show(); rig.run(for: 0.2); rig.send(.close); rig.run(for: 0.05)
        let out = rig.send(.show(focus: nil, awaitsContent: false, reversible: false))
        XCTAssertEqual(animation(out)?.from, 0)
        XCTAssertTrue(out.contains(.present(generation: rig.machine.generation)))
    }

    func testD26_7_1_reducedMotionIsA150msFadeWithoutScale() {
        var rig = Rig()
        rig.send(.setReduceMotion(true))
        let out = rig.show()
        XCTAssertEqual(animation(out)?.reduce, true)
        XCTAssertEqual(animation(out)?.seconds ?? 0, 0.15, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.frame(progress: 0.5, reduceMotion: true).scale, 1)
        rig.run(for: 0.151)
        XCTAssertEqual(rig.machine.phase, .open)
        // Changing the setting mid-move does not change the move already running.
        var other = Rig(); other.show(); other.run(for: 0.05); other.send(.setReduceMotion(true))
        XCTAssertEqual(animation(other.send(.close))?.reduce, true, "a new move reads it; the running one kept its own")
    }

    func testWaitingForThePageEndsByItsReplyOrBy300msAndALateOlderReplyIsDropped() {
        var rig = Rig()
        let out = rig.show(awaits: true)
        XCTAssertNil(animation(out)); XCTAssertEqual(rig.machine.progress(at: rig.now), 0)
        let first = rig.machine.generation
        XCTAssertEqual(rig.machine.nextDeadline ?? 0, rig.now + 0.3, accuracy: 1e-9)
        // The page answers: it grows at once and the 300 ms wait is gone with the state it belonged to.
        XCTAssertNotNil(animation(rig.send(.contentReady(generation: first), after: 0.1)))
        XCTAssertEqual(rig.machine.nextDeadline ?? 0, rig.now + 0.18, accuracy: 1e-9)
        // Close and show again: a reply that belongs to the first show must not grow the second one.
        rig.send(.close); rig.run(for: 1)
        rig.show(awaits: true)
        XCTAssertNotEqual(rig.machine.generation, first)
        XCTAssertEqual(rig.send(.contentReady(generation: first)), [])
        XCTAssertEqual(rig.machine.progress(at: rig.now), 0)
        // No answer at all: it grows when the 300 ms are up.
        XCTAssertNotNil(animation(rig.run(for: 0.31)))
    }

    func testClosingWhileWaitingLeavesAtOnceWithoutAnimation() {
        var rig = Rig()
        rig.show(awaits: true)
        let out = rig.send(.close)
        XCTAssertNil(animation(out)); XCTAssertEqual(rig.machine.phase, .hidden); XCTAssertNil(rig.machine.nextDeadline)
        XCTAssertTrue(out.contains(.restoreFocus("editor")))
    }

    // MARK: 2. rows (ADD 2.1, 2.2; HAND Fields; D26 7.2)

    func testADD2_1_aClickOnASubscriptionRowOpensTheDeckOnThatMember() {
        var rig = Rig.open()
        XCTAssertEqual(clicks(&rig, "r-claude"), [.route(.glanceOpenMember("claude"))])
        // The Glance itself stays: the coordinator decides what happens next.
        XCTAssertEqual(rig.machine.phase, .open)
    }

    func testD26_7_2_aDragOverFourPointsIsNotAClickAndNeitherIsReleaseOnAnotherRow() {
        var rig = Rig.open()
        rig.send(.pointerDown(row: "r-codex", primaryButton: true))
        rig.send(.pointerMoved(down: 4)); XCTAssertEqual(rig.send(.pointerUp(row: "r-codex", down: 4)), [.route(.glanceOpenMember("codex"))])
        rig.send(.pointerDown(row: "r-codex", primaryButton: true))
        rig.send(.pointerMoved(down: 4.5))
        XCTAssertEqual(rig.send(.pointerUp(row: "r-codex", down: 0)), [], "dragged once: not a click even if it came back")
        rig.send(.pointerDown(row: "r-codex", primaryButton: true))
        XCTAssertEqual(rig.send(.pointerUp(row: "r-claude", down: 0)), [])
        rig.send(.pointerDown(row: nil, primaryButton: true))
        XCTAssertEqual(rig.send(.pointerUp(row: nil, down: 0)), [])
    }

    func testD26_7_1_onlyThePrimaryButtonPressesAndStrayEventsDoNothing() {
        var rig = Rig.open()
        rig.send(.pointerDown(row: "r-codex", primaryButton: false))
        XCTAssertEqual(rig.send(.pointerUp(row: "r-codex", down: 0)), [])
        XCTAssertEqual(rig.send(.pointerMoved(down: 50)), [])
        XCTAssertEqual(rig.send(.pointerUp(row: "r-codex", down: 90)), [], "an up without a down never hands over")
        XCTAssertNil(rig.machine.press)
    }

    func testHAND_restFrontAddAndReadingRows() {
        var rig = Rig.open()
        XCTAssertEqual(clicks(&rig, "r-read"), [])
        XCTAssertEqual(clicks(&rig, "r-rest"), [.showPage(.rest), .setFocusedRow("s-glm")])
        XCTAssertEqual(rig.machine.page, .rest)
        // A row of the other page is not clickable here.
        XCTAssertEqual(clicks(&rig, "r-codex"), [])
        XCTAssertEqual(clicks(&rig, "s-glm"), [.route(.glanceOpenMember("glm"))])
        XCTAssertEqual(clicks(&rig, "s-front"), [.showPage(.rows), .setFocusedRow("r-rest")])
        // add: Settings opens, Glance is dismissed, and the old focus is not given back over Settings.
        XCTAssertEqual(clicks(&rig, "r-add"), [.openSubscriptions, .route(.glanceDismiss)])
        XCTAssertEqual(rig.machine.returnFocus, nil)
        rig.send(.close)
        XCTAssertFalse(rig.run(for: 1).contains(.restoreFocus("editor")))
    }

    func testADD2_2_whenTheRestRowsDisappearGlanceReturnsToTheFrontAndAnEmptyFocusIsCleared() {
        var rig = Rig.open()
        _ = clicks(&rig, "r-rest")
        rig.send(.key(.tab, isRepeat: false))
        XCTAssertEqual(rig.machine.focusedRow, "s-front")
        rig.send(.surfacesChanged)
        let out = rig.send(.surfaces(generation: rig.machine.generation, sequence: rig.machine.requestedSequence, rows: glanceRows, rest: []))
        XCTAssertEqual(out, [.drawSurfaces(page: .rows), .showPage(.rows), .setFocusedRow(nil)])
    }

    // MARK: 3. pull (D26 7.2, MERGED 3 item 3)

    func testD26_7_2_pullDoesNotMoveUpTo24AndFollowsAfterward() {
        XCTAssertEqual(TEGlanceSpec.pullStart, 24)
        var rig = Rig.open()
        rig.send(.pointerDown(row: nil, primaryButton: true))
        XCTAssertEqual(rig.send(.pointerMoved(down: 10)), [])
        XCTAssertEqual(rig.send(.pointerMoved(down: 24)), [], "at 24 it has not moved yet")
        XCTAssertEqual(rig.send(.pointerMoved(down: 40)), [.setPull(16)])
        XCTAssertEqual(rig.machine.pullOffset(at: rig.now), 16)
        // Back up: it follows back to rest at 24 and stays there.
        XCTAssertEqual(rig.send(.pointerMoved(down: 30)), [.setPull(6)])
        XCTAssertEqual(rig.send(.pointerMoved(down: 20)), [.setPull(0)])
        XCTAssertEqual(rig.send(.pointerMoved(down: 20)), [])
    }

    func testD26_7_2_releaseBelow72SpringsBackAndAt72OrMoreHandsOverToTheDeck() {
        XCTAssertEqual(TEGlanceSpec.pullHandOver, 72)
        var rig = Rig.open()
        rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 71))
        let back = rig.send(.pointerUp(row: nil, down: 71))
        XCTAssertEqual(back, [.springBack(from: 47, seconds: 0.2)])
        XCTAssertNotNil(rig.machine.nextDeadline)
        rig.run(for: 0.21)
        XCTAssertNil(rig.machine.nextDeadline); XCTAssertEqual(rig.machine.pullOffset(at: rig.now), 0)
        rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 72))
        let over = rig.send(.pointerUp(row: nil, down: 72))
        XCTAssertEqual(over.first, .route(.glanceTearOff))
        // The coordinator hands off: the spring-back it also started is void with the generation.
        let before = rig.machine.generation
        let gone = rig.send(.handOff)
        XCTAssertEqual(gone, [.hide(generation: before + 1, closed: false)])
        XCTAssertNil(rig.machine.nextDeadline); XCTAssertEqual(rig.machine.pullOffset(at: rig.now), 0)
        XCTAssertFalse(restores(rig.run(for: 1)), "a hand-off never gives the focus back")
    }

    func testD26_7_2_escPointerCancelAndFocusLossCancelAPullTheSameWay() {
        for cancel: TEGlanceInput in [.escape(pageTakesIt: false), .escape(pageTakesIt: true), .pointerCancelled] {
            var rig = Rig.open()
            rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 60))
            let out = rig.send(cancel)
            XCTAssertEqual(out, [.springBack(from: 36, seconds: 0.2)], "\(cancel)")
            XCTAssertNil(rig.machine.press)
            XCTAssertEqual(rig.machine.phase, .open, "Esc while pulling only springs back; it does not close")
            XCTAssertEqual(rig.send(.pointerUp(row: nil, down: 90)), [], "the up after a cancel never hands over")
        }
    }

    func testD26_7_2_aNewerFormCommandVoidsThePullAndItsSpringBack() {
        for newer: TEGlanceInput in [.close, .handOff, .commandReturn, .commandW, .clickAway, .systemSleep, .screenLocked] {
            var rig = Rig.open()
            rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 80))
            rig.send(newer)
            rig.send(.pointerUp(row: nil, down: 80))
            rig.run(for: 1)
            XCTAssertNil(rig.machine.press, "\(newer)")
            XCTAssertEqual(rig.machine.pullOffset(at: rig.now), 0, "\(newer)")
            XCTAssertNotEqual(rig.machine.phase == .open, [.close, .handOff, .systemSleep, .screenLocked].contains(newer) )
            XCTAssertNil(rig.machine.nextDeadline, "\(newer)")
        }
    }

    func testD26_7_1_reducedMotionPullReturnsWithoutMotion() {
        var rig = Rig.open()
        rig.send(.setReduceMotion(true))
        rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 50))
        XCTAssertEqual(rig.send(.pointerUp(row: nil, down: 50)), [.setPull(0)])
        XCTAssertNil(rig.machine.nextDeadline)
    }

    func testAPressDuringTheSpringBackIsIgnoredSoTheGlanceNeverJumps() {
        var rig = Rig.open()
        rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 50))
        rig.send(.pointerUp(row: nil, down: 50))
        rig.send(.pointerDown(row: "r-codex", primaryButton: true), after: 0.05)
        XCTAssertNil(rig.machine.press)
    }

    func testPointerInputIsOnlyForAnOpenGlance() {
        var rig = Rig()
        rig.show()
        rig.send(.pointerDown(row: "r-codex", primaryButton: true))
        XCTAssertNil(rig.machine.press, "not while it is still opening")
        rig.run(for: 0.2); rig.deliver()
        rig.send(.close)
        rig.send(.pointerDown(row: "r-codex", primaryButton: true))
        XCTAssertNil(rig.machine.press, "not while it is closing")
    }

    // MARK: form generation: a late reply of an older form is dropped (D26 7.2, Astra final #7)

    func testD26_7_2_aLateSurfacesReplyOfAnOlderFormOrOlderRequestIsDropped() {
        var rig = Rig()
        let first = rig.show()
        guard let (firstGen, firstSeq) = request(in: first) else { return XCTFail("no request") }
        rig.run(for: 0.2); rig.send(.close); rig.run(for: 0.2)
        rig.show(); rig.run(for: 0.2)
        let secondGen = rig.machine.generation
        XCTAssertNotEqual(firstGen, secondGen)
        XCTAssertEqual(rig.send(.surfaces(generation: firstGen, sequence: firstSeq, rows: glanceRows, rest: glanceRest)), [], "older form")
        XCTAssertTrue(rig.machine.rows.isEmpty)
        // Two requests of the same form; the newer reply lands first, the older one after it is dropped.
        rig.send(.surfacesChanged)
        let newest = rig.machine.requestedSequence
        XCTAssertEqual(rig.send(.surfaces(generation: secondGen, sequence: newest, rows: glanceRows, rest: glanceRest)).first, .drawSurfaces(page: .rows))
        XCTAssertEqual(rig.send(.surfaces(generation: secondGen, sequence: newest - 1, rows: [], rest: [])), [])
        XCTAssertEqual(rig.machine.rows, glanceRows)
        // And never into a Glance that is not showing.
        rig.send(.close); rig.run(for: 1)
        XCTAssertEqual(rig.send(.surfaces(generation: rig.machine.generation, sequence: newest + 5, rows: [], rest: [])), [])
    }

    // MARK: 4. focus, keys, Esc (D26 7.2 焦点, MERGED 5 item 4, D26 7.1)

    func testD26_7_2_closeGivesTheFocusBackToWhereItWasOnlyAfterTheCloseEnds() {
        var rig = Rig.open(focus: "composer")
        let started = rig.send(.close)
        XCTAssertFalse(started.contains(.restoreFocus("composer")))
        let ended = rig.run(for: 0.2)
        XCTAssertEqual(ended, [.hide(generation: rig.machine.generation, closed: true), .restoreFocus("composer")])
        XCTAssertNil(rig.machine.returnFocus)
        // Nothing to give back when nothing had the focus.
        var empty = Rig.open(focus: nil)
        empty.send(.close)
        XCTAssertEqual(empty.run(for: 0.2), [.hide(generation: empty.machine.generation, closed: true)])
    }

    func testMERGED3_tabWalksTheActionableRowsInOrderSkipsReadingAndWraps() {
        var rig = Rig.open()
        var seen: [String?] = []
        for _ in 0..<5 { rig.send(.key(.tab, isRepeat: false)); seen.append(rig.machine.focusedRow) }
        XCTAssertEqual(seen, ["r-codex", "r-claude", "r-rest", "r-add", "r-codex"])
        rig.send(.key(.backTab, isRepeat: false)); XCTAssertEqual(rig.machine.focusedRow, "r-add")
        var back = Rig.open()
        back.send(.key(.backTab, isRepeat: false)); XCTAssertEqual(back.machine.focusedRow, "r-add")
    }

    func testD26_7_1_enterAndSpaceActivateTheFocusedRowButTheirAutoRepeatDoesNot() {
        var rig = Rig.open()
        XCTAssertEqual(rig.send(.key(.activate, isRepeat: false)), [], "no focused row yet")
        rig.send(.key(.tab, isRepeat: false))
        XCTAssertEqual(rig.send(.key(.activate, isRepeat: true)), [])
        XCTAssertEqual(rig.send(.key(.activate, isRepeat: false)), [.route(.glanceOpenMember("codex"))])
        // A held pointer blocks the keyboard; keys are for an open Glance only.
        rig.send(.pointerDown(row: nil, primaryButton: true))
        XCTAssertEqual(rig.send(.key(.activate, isRepeat: false)), [])
        var opening = Rig(); opening.show()
        XCTAssertEqual(opening.send(.key(.tab, isRepeat: false)), [])
    }

    func testD26_7_2_escGoesToThePageFirstThenAsksTheStateMachine() {
        var rig = Rig.open()
        XCTAssertEqual(rig.send(.escape(pageTakesIt: true)), [])
        XCTAssertEqual(rig.send(.escape(pageTakesIt: false)), [.route(.glanceEscape)])
        XCTAssertEqual(rig.send(.commandReturn), [.route(.glanceToDeck)])
        XCTAssertEqual(rig.send(.commandW), [.route(.glanceDismiss)])
        XCTAssertEqual(rig.send(.clickAway), [.route(.glanceDismiss)])
        rig.send(.close)
        XCTAssertEqual(rig.send(.escape(pageTakesIt: false)), [], "a closing Glance takes no commands")
        XCTAssertEqual(rig.send(.commandReturn), [])
    }

    // MARK: 5. SWIFT-08: sleep and lock

    /// The reproduction: Glance is closing when the Mac goes to sleep. On wake the old close deadline is long past and
    /// the old answers arrive late. Nothing may open it again, nothing may close it a second time.
    func testSWIFT08_aCloseRunningDuringSleepEndsCleanlyAndNothingBringsGlanceBack() {
        var rig = Rig.open()
        rig.send(.close)
        rig.run(for: 0.05)
        XCTAssertNotNil(rig.machine.nextDeadline)
        let old = rig.machine.generation
        let slept = rig.send(.systemSleep)
        XCTAssertEqual(slept, [.hide(generation: old + 1, closed: true)])
        XCTAssertEqual(rig.machine.phase, .hidden); XCTAssertNil(rig.machine.nextDeadline)
        // Wake after eight hours of wall clock: the old deadline fires late, once, into a hidden Glance.
        var late: [TEGlanceEffect] = []
        late += rig.send(.tick, after: 8 * 3600)
        late += rig.send(.systemWake)
        late += rig.send(.screenUnlocked)
        late += rig.send(.contentReady(generation: old))
        late += rig.send(.surfaces(generation: old, sequence: 99, rows: glanceRows, rest: glanceRest))
        late += rig.send(.tick, after: 1)
        late += rig.run(for: 60)
        XCTAssertEqual(late, [])
        XCTAssertEqual(rig.machine.phase, .hidden); XCTAssertFalse(rig.machine.isVisible); XCTAssertNil(rig.machine.nextDeadline)
        // It also does not hand the focus back into a Mac that just woke.
        XCTAssertNil(rig.machine.returnFocus)
    }

    func testSWIFT08_theSameWithAClockThatStandsStillDuringSleep() {
        var rig = Rig.open()
        rig.send(.close); rig.run(for: 0.05)
        rig.send(.systemSleep)
        XCTAssertEqual(rig.send(.tick, after: 0.001), [])
        XCTAssertEqual(rig.send(.systemWake, after: 0.001), [])
        XCTAssertEqual(rig.run(for: 5), [])
        XCTAssertEqual(rig.machine.phase, .hidden)
    }

    func testSWIFT08_openOrWaitingGlanceClosesOnSleepAndOnLockAndStaysClosed() {
        let pairs: [(TEGlanceInput, TEGlanceInput)] = [(.systemSleep, .systemWake), (.screenLocked, .screenUnlocked)]
        for pair in pairs {
            let (down, up) = pair
            for awaits in [false, true] {
                var rig = Rig()
                rig.show(awaits: awaits)
                if !awaits { rig.run(for: 0.2) }
                let out = rig.send(down)
                XCTAssertEqual(out.count, 1); if case let .hide(_, closed)? = out.first { XCTAssertTrue(closed, "the coordinator is told") } else { XCTFail("\(down) \(awaits)") }
                XCTAssertNil(rig.machine.nextDeadline)
                // A show request that arrives while it is asleep or locked is refused, not queued.
                XCTAssertEqual(rig.send(.show(focus: nil, awaitsContent: false, reversible: true)), [])
                rig.send(up)
                XCTAssertEqual(rig.machine.phase, .hidden, "waking or unlocking does not open it")
                XCTAssertEqual(rig.run(for: 10), [])
                // Only a new request after that opens it.
                XCTAssertNotNil(animation(rig.send(.show(focus: nil, awaitsContent: false, reversible: true))))
            }
        }
    }

    func testSWIFT08_bothSleepAndLockMustEndBeforeItCanOpenAgain() {
        var rig = Rig()
        rig.send(.screenLocked); rig.send(.systemSleep); rig.send(.systemWake)
        XCTAssertEqual(rig.send(.show(focus: nil, awaitsContent: false, reversible: true)), [], "still locked")
        rig.send(.screenUnlocked)
        XCTAssertFalse(rig.send(.show(focus: nil, awaitsContent: false, reversible: true)).isEmpty)
    }

    func testSWIFT08_sleepDuringAPullLeavesNoPullAndNoSpringBack() {
        var rig = Rig.open()
        rig.send(.pointerDown(row: nil, primaryButton: true)); rig.send(.pointerMoved(down: 90))
        rig.send(.systemSleep)
        rig.send(.pointerUp(row: nil, down: 90), after: 3600)
        XCTAssertEqual(rig.machine.pullOffset(at: rig.now), 0); XCTAssertNil(rig.machine.nextDeadline)
        XCTAssertEqual(rig.run(for: 5), [])
    }

    // MARK: every input in every state has a defined result, and no timer outlives its state

    func testEveryInputInEveryStateIsDefinedAndNoTimerOutlivesItsState() {
        let inputs: [TEGlanceInput] = [
            .show(focus: "f", awaitsContent: false, reversible: true), .show(focus: nil, awaitsContent: true, reversible: false),
            .close, .handOff, .tick, .contentReady(generation: 1), .contentReady(generation: 99), .surfacesChanged,
            .surfaces(generation: 1, sequence: 1, rows: glanceRows, rest: glanceRest), .surfaces(generation: 2, sequence: 50, rows: [], rest: []),
            .pointerDown(row: "r-codex", primaryButton: true), .pointerDown(row: nil, primaryButton: false),
            .pointerMoved(down: 10), .pointerMoved(down: 60), .pointerMoved(down: -30),
            .pointerUp(row: "r-codex", down: 0), .pointerUp(row: nil, down: 80), .pointerCancelled,
            .key(.tab, isRepeat: false), .key(.backTab, isRepeat: true), .key(.activate, isRepeat: false),
            .escape(pageTakesIt: false), .escape(pageTakesIt: true), .commandReturn, .commandW, .clickAway,
            .systemSleep, .systemWake, .screenLocked, .screenUnlocked, .setReduceMotion(true), .setReduceMotion(false),
        ]
        let starts: [(String, () -> Rig)] = [
            ("hidden", { Rig() }),
            ("waiting", { var r = Rig(); r.show(awaits: true); return r }),
            ("opening", { var r = Rig(); r.show(); r.run(for: 0.05); return r }),
            ("open", { Rig.open() }),
            ("pressed", { var r = Rig.open(); r.send(.pointerDown(row: "r-codex", primaryButton: true)); return r }),
            ("pulling", { var r = Rig.open(); r.send(.pointerDown(row: nil, primaryButton: true)); r.send(.pointerMoved(down: 60)); return r }),
            ("settling", { var r = Rig.open(); r.send(.pointerDown(row: nil, primaryButton: true)); r.send(.pointerMoved(down: 60)); r.send(.pointerUp(row: nil, down: 60)); return r }),
            ("closing", { var r = Rig.open(); r.send(.close); r.run(for: 0.05); return r }),
            ("rest page", { var r = Rig.open(); r.send(.pointerDown(row: "r-rest", primaryButton: true)); r.send(.pointerUp(row: "r-rest", down: 0)); return r }),
            ("asleep", { var r = Rig.open(); r.send(.systemSleep); return r }),
        ]
        for (name, make) in starts {
            for input in inputs {
                var rig = make()
                rig.send(input, after: 0.01)
                let at = "\(name) <- \(input)"
                XCTAssertGreaterThanOrEqual(rig.machine.progress(at: rig.now), 0, at)
                XCTAssertLessThanOrEqual(rig.machine.progress(at: rig.now), 1, at)
                XCTAssertGreaterThanOrEqual(rig.machine.pullOffset(at: rig.now), 0, at)
                if rig.machine.phase == .hidden {
                    XCTAssertNil(rig.machine.nextDeadline, at); XCTAssertNil(rig.machine.press, at)
                    XCTAssertNil(rig.machine.settle, at); XCTAssertNil(rig.machine.focusedRow, at)
                }
                // Left alone, every deadline runs out: it ends hidden or open, with nothing pending.
                rig.run(for: 5)
                XCTAssertNil(rig.machine.nextDeadline, at)
                XCTAssertTrue(rig.machine.phase == .hidden || rig.machine.phase == .open, at)
                XCTAssertNil(rig.machine.settle, at)
            }
        }
    }

    // MARK: constants and where they come from

    func testSourceTableOfTheConstants() {
        XCTAssertEqual(TEGlanceSpec.pullStart, 24)        // D26 7.2, MERGED 3 item 3
        XCTAssertEqual(TEGlanceSpec.pullHandOver, 72)     // D26 7.2, MERGED 3 item 3
        XCTAssertEqual(TEGlanceSpec.rowDragSlop, 4)       // D26 7.2 (没有 1-4 键)
        XCTAssertEqual(TEGlanceSpec.openSeconds, 0.18)    // D26 7.2 (D696)
        XCTAssertEqual(TEGlanceSpec.closeSeconds, 0.16)   // D26 7.2 (D696)
        XCTAssertEqual(TEGlanceSpec.reducedSeconds, 0.15) // D26 7.1 (减少动态 150 ms)
        XCTAssertEqual(TEGlanceSpec.closedScale, 0.9)     // D26 7.2
        // The two numbers the spec leaves open are the ones the shipped window already uses.
        XCTAssertEqual(TEGlanceSpec.springBackSeconds, TEGlanceWindow.springBackSeconds)
        XCTAssertEqual(TEGlanceSpec.contentWaitSeconds, TEGlanceWindow.contentWaitSeconds)
        XCTAssertEqual(TEGlanceWindow.tearOffDistance, TEGlanceSpec.pullStart)
        XCTAssertEqual(TEGlanceWindow.tearOffRelease, TEGlanceSpec.pullHandOver)
    }
}
