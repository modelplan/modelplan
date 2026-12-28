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
        let (p, _) = run([.start, .cockpitOpened, .next, .next])
        XCTAssertEqual(p.tour.phase, .done)
        XCTAssertEqual(p.tour.completed, Set(TourStep.allCases))
        XCTAssertEqual(p.seen, [.ignition, .detach, .putBack, .trial])
        for kind in FirstUseHintKind.allCases { XCTAssertFalse(p.tourEnablesHint(kind)) }
    }
    func testStepOneWaitsForTheCockpitAndOpenItForMeEmitsTheEffect() {
        XCTAssertEqual(run([.start, .next]).0.tour.step, .launchButton, "Next does not skip the Launch button step")
        XCTAssertEqual(run([.start, .cockpitOpened]).0.tour.step, .attachOrFloat)
        let (p, effects) = run([.start, .openItForMe])
        XCTAssertEqual(effects, [.openCockpit]); XCTAssertEqual(p.tour.step, .attachOrFloat)
    }
    func testOldToursResumeAtTheSlidersWithoutMarkingThemTaught() throws {
        for (step, completed) in [(3, [1, 2]), (4, [1, 2, 3])] {
            let json = """
                {"phase":"running","step":\(step),"completed":\(completed),"interruptions":1}
                """
            let progress = try JSONDecoder().decode(TourProgress.self, from: Data(json.utf8))
            XCTAssertEqual(progress.step, .effortSliders)
            XCTAssertEqual(progress.completed, [.launchButton, .attachOrFloat])
            XCTAssertEqual(progress.interruptions, 1)
            let (p, _) = run([.next], from: .init(tour: progress))
            XCTAssertEqual(p.tour.phase, .done)
            XCTAssertEqual(p.seen, [.trial])
        }
    }
    func testSkippingReEnablesOnlyTheHintsOfStepsNotTaught() {
        let (p, _) = run([.start, .cockpitOpened, .next, .skip])
        XCTAssertEqual(p.tour.phase, .skipped)
        XCTAssertEqual(p.seen, [.ignition, .detach, .putBack])
        XCTAssertFalse(p.tourEnablesHint(.ignition)); XCTAssertFalse(p.tourEnablesHint(.detach))
        XCTAssertTrue(p.tourEnablesHint(.trial))
        XCTAssertFalse(p.tourEnablesHint(.drag)); XCTAssertFalse(p.tourEnablesHint(.ringRefresh))
    }
    func testStandaloneShutterHintRespectsTheSeenLedgerAfterTheTour() throws {
        var context = HintContext(cockpitOpen: UUID())
        context.v1MinimalHints = true
        context.captureReady = true
        let progress = TourProgress(phase: .done, step: .effortSliders, completed: Set(TourStep.allCases))
        var unseen = FirstUseHints(preferences: .init(opens: 2, tour: progress))
        try unseen.updateContext(context, at: 0)
        XCTAssertEqual(try unseen.nextOffer(placeable: [.shutter], at: 0)?.kind, .shutter)
        var seen = FirstUseHints(preferences: .init(seen: [.shutter], opens: 2, tour: progress))
        try seen.updateContext(context, at: 0)
        XCTAssertNil(try seen.nextOffer(placeable: [.shutter], at: 0))
    }
    func testStandaloneFieldHintRespectsDwellAndTheSeenLedgerAfterTheTour() throws {
        var context = HintContext(cockpitOpen: UUID())
        context.v1MinimalHints = true
        context.captureReady = true
        let progress = TourProgress(phase: .done, step: .effortSliders, completed: Set(TourStep.allCases))
        var unseen = FirstUseHints(preferences: .init(tour: progress))
        try unseen.updateContext(context, at: 0)
        try unseen.beginDwell(.field, at: 0)
        XCTAssertNil(try unseen.nextOffer(placeable: [.field], at: 0.49))
        XCTAssertEqual(try unseen.nextOffer(placeable: [.field], at: 0.5)?.kind, .field)

        var seen = FirstUseHints(preferences: .init(seen: [.field], tour: progress))
        try seen.updateContext(context, at: 0)
        try seen.beginDwell(.field, at: 0)
        XCTAssertNil(try seen.nextOffer(placeable: [.field], at: 0.5))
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
        XCTAssertEqual(p.tour.phase, .running); XCTAssertEqual(p.tour.step, .effortSliders)
        s.handle(.cockpitClosed, preferences: &p)
        XCTAssertEqual(p.tour.phase, .skipped)
        XCTAssertTrue(p.tourEnablesHint(.trial))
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
    func testBubblesCoverTheThreeStepsWithOneSolidCircleRule() {
        XCTAssertEqual(TourStep.allCases, [.launchButton, .attachOrFloat, .effortSliders])
        XCTAssertEqual(TourStep.allCases.map(\.number), [1, 2, 3])
        for step in TourStep.allCases {
            let b = TourText.bubble(step)
            XCTAssertEqual(b.count, 3); XCTAssertFalse(b.title.english.isEmpty); XCTAssertFalse(b.body.chinese.isEmpty)
            XCTAssertLessThanOrEqual(b.circles.filter(\.dashed).count, 1)
            XCTAssertEqual(b.circles.filter { !$0.dashed }.count, 1)
        }
        XCTAssertEqual(TourText.bubble(.effortSliders).primary, TourText.done)
        var c = TourContext(); c.gaugesOff = true
        XCTAssertEqual(TourText.bubble(.launchButton, c).circles, [.init(anchor: .menuBarIcon, dashed: false)])
        XCTAssertEqual(TourText.bubble(.effortSliders).circles, [.init(anchor: .firstEffortSliderCap, dashed: false)])
    }
    func testTourCopyOmitsTheRetiredStepInBothLanguages() {
        for step in TourStep.allCases {
            let bubble = TourText.bubble(step)
            for text in [bubble.title, bubble.body, bubble.footnote].compactMap({ $0 }) {
                XCTAssertFalse(text.english.localizedCaseInsensitiveContains("porthole"))
                XCTAssertFalse(text.english.contains("Model Fleet")); XCTAssertFalse(text.english.contains("Model Map"))
                XCTAssertFalse(text.chinese.contains("舷窗")); XCTAssertFalse(text.chinese.contains("模型舰队"))
            }
        }
    }
}
