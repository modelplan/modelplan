// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class FeatureTourTests: XCTestCase {
    private func run(_ events: [TourEvent], from prefs: FirstUseHintPreferences = .init()) -> (FirstUseHintPreferences, [TourEffect]) {
        var p = prefs, s = TourSession(), effects: [TourEffect] = []
        for e in events { if let f = s.handle(e, preferences: &p) { effects.append(f) } }
        return (p, effects)
    }
    func testFullTourMarksEveryStepsHintsSeenAndEndsDone() {
        let (p, _) = run([.start, .cockpitOpened, .next, .next, .next])
        XCTAssertEqual(p.tour.phase, .done)
        XCTAssertEqual(p.tour.completed, Set(TourStep.allCases))
        XCTAssertEqual(p.seen, [.ignition, .detach, .putBack, .shutter, .field, .trial])
        for kind in FirstUseHintKind.allCases { XCTAssertFalse(p.tourEnablesHint(kind)) }
    }
    func testStepOneWaitsForTheCockpitAndOpenItForMeEmitsTheEffect() {
        XCTAssertEqual(run([.start, .next]).0.tour.step, .launchButton, "Next does not skip the Launch button step")
        XCTAssertEqual(run([.start, .cockpitOpened]).0.tour.step, .attachOrFloat)
        let (p, effects) = run([.start, .openItForMe])
        XCTAssertEqual(effects, [.openCockpit]); XCTAssertEqual(p.tour.step, .attachOrFloat)
    }
    func testOpeningTheModelMapPausesStepThreeAndClosingItContinuesToStepFour() {
        var p = FirstUseHintPreferences(), s = TourSession()
        for e in [TourEvent.start, .cockpitOpened, .next] { s.handle(e, preferences: &p) }
        XCTAssertEqual(p.tour.step, .portholeAndModelMap)
        s.handle(.modelMapOpened, preferences: &p)
        XCTAssertTrue(s.paused); s.handle(.next, preferences: &p)
        XCTAssertEqual(p.tour.step, .portholeAndModelMap, "Paused tour ignores Next")
        s.handle(.modelMapClosed, preferences: &p)
        XCTAssertFalse(s.paused); XCTAssertEqual(p.tour.step, .effortSliders)
    }
    func testSkippingReEnablesOnlyTheHintsOfStepsNotTaught() {
        let (p, _) = run([.start, .cockpitOpened, .next, .skip])
        XCTAssertEqual(p.tour.phase, .skipped)
        XCTAssertEqual(p.seen, [.ignition, .detach, .putBack])
        XCTAssertFalse(p.tourEnablesHint(.ignition)); XCTAssertFalse(p.tourEnablesHint(.detach))
        for kind in [FirstUseHintKind.shutter, .field, .trial] { XCTAssertTrue(p.tourEnablesHint(kind), "\(kind)") }
        XCTAssertFalse(p.tourEnablesHint(.drag)); XCTAssertFalse(p.tourEnablesHint(.ringRefresh))
    }
    func testEscapeEqualsSkipAndInviteSkipEndsForGood() {
        XCTAssertEqual(run([.start, .escape]).0.tour.phase, .skipped)
        let (p, _) = run([.skip])
        XCTAssertEqual(p.tour.phase, .skipped)
        XCTAssertEqual(run([.start], from: p).0.tour.phase, .skipped, "A skipped tour never starts by itself again")
    }
    func testCockpitClosingResumesOnceThenEnds() {
        var p = FirstUseHintPreferences(), s = TourSession()
        for e in [TourEvent.start, .cockpitOpened, .next, .cockpitClosed] { s.handle(e, preferences: &p) }
        XCTAssertEqual(p.tour.phase, .running); XCTAssertEqual(p.tour.step, .portholeAndModelMap)
        s.handle(.cockpitClosed, preferences: &p)
        XCTAssertEqual(p.tour.phase, .skipped)
        XCTAssertTrue(p.tourEnablesHint(.shutter)); XCTAssertTrue(p.tourEnablesHint(.trial))
    }
    func testReplayRestartsFromStepOneAndKeepsTaughtHintsSeen() {
        var (p, _) = run([.start, .cockpitOpened, .skip])
        var s = TourSession(); s.handle(.replay, preferences: &p)
        XCTAssertEqual(p.tour.phase, .running); XCTAssertEqual(p.tour.step, .launchButton)
        XCTAssertTrue(p.seen.contains(.ignition))
    }
    func testInviteGateWaitsForEveryCondition() {
        var g = TourGate(); let p = FirstUseHintPreferences()
        XCTAssertFalse(g.inviteDue(p))
        g.cockpitEntryAvailable = true; g.hasSubscription = true; g.widgetFirstShown = true; g.captureReady = true
        XCTAssertTrue(g.inviteDue(p))
        g.cockpitEntryAvailable = false; XCTAssertFalse(g.inviteDue(p), "Packages without the cockpit entry get no tour")
        g.cockpitEntryAvailable = true; g.helpMapVisible = true; XCTAssertFalse(g.inviteDue(p))
        g.helpMapVisible = false; g.dragging = true; XCTAssertFalse(g.inviteDue(p))
        g.dragging = false; g.captureReady = false; XCTAssertFalse(g.inviteDue(p))
        g.captureReady = true; g.hasSubscription = false; XCTAssertFalse(g.inviteDue(p))
        g.hasSubscription = true
        var started = p; started.startTour(); XCTAssertFalse(g.inviteDue(started), "Asked only once")
    }
    func testStateIsStoredWithHelpHintsAndResetClearsIt() throws {
        let (p, _) = run([.start, .cockpitOpened, .skip])
        let data = try JSONEncoder().encode(p)
        XCTAssertEqual(try JSONDecoder().decode(FirstUseHintPreferences.self, from: data), p)
        let plain = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(FirstUseHintPreferences())) as? [String: Any])
        XCTAssertNil(plain["tour"], "A default state adds no key")
        var hints = FirstUseHints(preferences: p); hints.reset()
        XCTAssertEqual(hints.preferences, FirstUseHintPreferences())
        let legacy = try JSONDecoder().decode(FirstUseHintPreferences.self, from: Data(#"{"seen":["ringRefresh"],"opens":1,"reveals":0}"#.utf8))
        XCTAssertEqual(legacy.tour, TourProgress())
        let bad = try JSONDecoder().decode(FirstUseHintPreferences.self, from: Data(#"{"seen":[],"opens":0,"reveals":0,"tour":{"phase":"running","step":9}}"#.utf8))
        XCTAssertEqual(bad.tour, TourProgress())
    }
    func testV1HintsDragAlwaysAndSkippedStepHintsOnly() throws {
        var context = HintContext(dockReveal: UUID()); context.v1MinimalHints = true
        // Drag: after two reveals, even before any tour state exists.
        var hints = FirstUseHints(preferences: .init(opens: 0, reveals: 2))
        try hints.updateContext(context, at: 0)
        try hints.beginDockRevealDwell(at: 0)
        XCTAssertEqual(hints.reservedDockHint, .drag)
        XCTAssertNil(try hints.nextOffer(placeable: [.drag], at: 0.1), "Drag waits for its dwell")
        XCTAssertEqual(try hints.nextOffer(placeable: [.drag], at: 0.6)?.kind, .drag)
        // Ignition: not while the tour owns it, back after a skipped step 1.
        var pending = FirstUseHints(preferences: .init()); try pending.updateContext(context, at: 0)
        XCTAssertNil(pending.reservedDockHint)
        var skipped = FirstUseHintPreferences(); skipped.skipTour()
        var again = FirstUseHints(preferences: skipped); try again.updateContext(context, at: 0)
        XCTAssertEqual(again.reservedDockHint, .ignition)
        try again.beginDockRevealDwell(at: 0)
        XCTAssertEqual(try again.nextOffer(placeable: [.ignition, .drag], at: 0.6)?.kind, .ignition)
        // Taught step 1: ignition stays seen and never returns.
        var taught = FirstUseHintPreferences(); taught.startTour(); taught.completeTourStep(); taught.skipTour()
        var done = FirstUseHints(preferences: taught); try done.updateContext(context, at: 0)
        XCTAssertNil(done.reservedDockHint)
    }
    func testBubblesCoverTheFourStepsWithOneSolidCircleRule() {
        for step in TourStep.allCases {
            let b = TourText.bubble(step)
            XCTAssertEqual(b.count, 4); XCTAssertFalse(b.title.english.isEmpty); XCTAssertFalse(b.body.chinese.isEmpty)
            XCTAssertLessThanOrEqual(b.circles.filter(\.dashed).count, 1)
            if step != .portholeAndModelMap { XCTAssertEqual(b.circles.filter { !$0.dashed }.count, 1) }
        }
        XCTAssertEqual(TourText.bubble(.effortSliders).primary, TourText.done)
        var c = TourContext(); c.gaugesOff = true
        XCTAssertEqual(TourText.bubble(.launchButton, c).circles, [.init(anchor: .menuBarIcon, dashed: false)])
        c = TourContext(); c.portholeClosedByDefault = true
        XCTAssertEqual(TourText.bubble(.portholeAndModelMap, c).circles.count, 1)
        c.portholeOpened = true
        XCTAssertEqual(TourText.bubble(.portholeAndModelMap, c).circles.count, 2)
        XCTAssertEqual(TourText.bubble(.portholeAndModelMap).circles.count, 2)
        XCTAssertFalse(TourText.bubble(.portholeAndModelMap).body.chinese.contains("3D"), "Before D631 the last sentence is dropped")
    }
    func testD653TourStepThreeCallsTheViewModelFleet() {
        let body = TourText.bubble(.portholeAndModelMap).body
        XCTAssertTrue(body.chinese.contains("模型舰队")); XCTAssertTrue(body.english.contains("Model Fleet"))
        XCTAssertFalse(body.chinese.contains("星图")); XCTAssertFalse(body.english.contains("Model Map"))
    }
}
