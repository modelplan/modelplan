// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanTEShell

/// #2487: the hull on screen must end up showing the newest state, also when a display pass had no drawable.
final class TEShellRedrawTests: XCTestCase {
  func testAMissedPassIsTriedAgainAtGrowingIntervalsUntilItSucceeds() {
    var redraw = TEShellRedraw()
    redraw.stateChanged()
    let delays = (0..<8).map { _ in redraw.missed(.visible) }
    XCTAssertEqual(delays.compactMap { $0 }.count, 8, "a visible window is never given up")
    XCTAssertEqual(delays[0] ?? 0, 0.1, accuracy: 0.0001)
    for (earlier, later) in zip(delays, delays.dropFirst()) { XCTAssertLessThanOrEqual(earlier ?? 9, later ?? 0) }
    XCTAssertEqual(delays.last ?? nil, TEShellRedraw.longestDelay)
    XCTAssertTrue(redraw.isOwed)
    _ = redraw.submitted()
    XCTAssertFalse(redraw.isOwed)
    XCTAssertFalse(redraw.cameOnScreen(), "nothing is drawn again while nothing changed")
  }

  func testNewStatesDuringARetryStartOverAndOnePictureSettlesThemAll() {
    var redraw = TEShellRedraw()
    redraw.stateChanged()
    for _ in 0..<4 { _ = redraw.missed(.visible) }
    redraw.stateChanged()
    redraw.stateChanged()
    XCTAssertTrue(redraw.isOwed)
    XCTAssertEqual(redraw.missed(.visible) ?? 0, 0.1, accuracy: 0.0001)
    _ = redraw.submitted()
    XCTAssertFalse(redraw.isOwed)
  }

  func testAClosedWindowGetsNoRetryAndIsDrawnWhenItReopens() {
    var redraw = TEShellRedraw()
    XCTAssertNotNil(redraw.missed(.visible))
    XCTAssertNil(redraw.missed(.offScreen))
    XCTAssertTrue(redraw.cameOnScreen())
  }

  func testACoveredWindowStopsAfterAFewTriesAndIsDrawnWhenUncovered() {
    var redraw = TEShellRedraw()
    for _ in 0..<TEShellRedraw.coveredTries { XCTAssertNotNil(redraw.missed(.covered)) }
    XCTAssertNil(redraw.missed(.covered))
    XCTAssertTrue(redraw.cameOnScreen())
    XCTAssertNotNil(redraw.missed(.visible))
  }

  func testOnlyTheNewestPictureCountsWhenOneIsDropped() {
    var redraw = TEShellRedraw()
    let first = redraw.submitted(), second = redraw.submitted()
    XCTAssertNil(redraw.dropped(first, .visible))
    XCTAssertFalse(redraw.isOwed)
    XCTAssertNotNil(redraw.dropped(second, .visible))
    XCTAssertTrue(redraw.isOwed)
  }

  func testADisplayThatNeverReportsAPresentationIsNotDrawnForever() {
    var redraw = TEShellRedraw()
    redraw.stateChanged()
    var tries = 0
    while redraw.dropped(redraw.submitted(), .visible) != nil, tries < 100 { tries += 1 }
    XCTAssertEqual(tries, TEShellRedraw.dropTries)
    redraw.stateChanged()
    XCTAssertNotNil(redraw.dropped(redraw.submitted(), .visible), "a new state has its own tries")
  }

  func testAPictureDroppedBehindAnotherWindowWaitsUntilItIsUncovered() {
    var redraw = TEShellRedraw()
    XCTAssertNil(redraw.dropped(redraw.submitted(), .covered))
    XCTAssertTrue(redraw.cameOnScreen())
  }

  /// #4096: the debt starts with the state change, not with the pass.
  func testANewStateIsOwedAndRetriedWhenItsPassNeverComes() {
    var redraw = TEShellRedraw()
    XCTAssertNil(redraw.passAsked(.visible), "no retry while nothing is owed")
    redraw.stateChanged()
    XCTAssertTrue(redraw.isOwed)
    XCTAssertEqual(redraw.passAsked(.visible), TEShellRedraw.lostPassDelay)
    XCTAssertEqual(redraw.passAsked(.covered), TEShellRedraw.lostPassDelay)
    XCTAssertTrue(redraw.cameOnScreen(), "still owed when the retry was lost too")
    _ = redraw.submitted()
    XCTAssertFalse(redraw.isOwed)
    XCTAssertNil(redraw.passAsked(.visible), "no retry once a picture was handed over")
  }

  func testAStateChangedOffScreenGetsNoRetryAndIsDrawnWhenTheWindowOpens() {
    var redraw = TEShellRedraw()
    redraw.stateChanged()
    XCTAssertNil(redraw.passAsked(.offScreen))
    XCTAssertTrue(redraw.cameOnScreen())
    XCTAssertNotNil(redraw.passAsked(.visible))
  }

  /// The picture of the state before is dropped while the pass of the new one is awaited: that pass and its retry settle it.
  func testADroppedPictureOfTheStateBeforeLeavesTheNewOneOwed() {
    var redraw = TEShellRedraw()
    let before = redraw.submitted()
    redraw.stateChanged()
    XCTAssertNil(redraw.dropped(before, .visible))
    XCTAssertTrue(redraw.isOwed)
    XCTAssertNotNil(redraw.passAsked(.visible))
  }

  /// Draws and drops visible pictures until no further try is asked for.
  private func useUpDropTries(_ redraw: inout TEShellRedraw) {
    redraw.stateChanged()
    for _ in 0..<TEShellRedraw.dropTries { XCTAssertNotNil(redraw.dropped(redraw.submitted(), .visible)) }
  }

  /// #2898: retries used up, covered, visible again, first picture dropped: the next try is asked for.
  func testAWindowUncoveredAfterItsDropTriesWereUsedUpGetsNewOnes() {
    var redraw = TEShellRedraw()
    useUpDropTries(&redraw)
    XCTAssertNil(redraw.dropped(redraw.submitted(), .covered))
    XCTAssertTrue(redraw.cameOnScreen())
    XCTAssertEqual(redraw.dropped(redraw.submitted(), .visible) ?? 0, 1.0 / 60, accuracy: 0.0001)
  }

  /// The same when the last picture was dropped before the window was covered, so only the notice tells of the cover.
  func testAWindowCoveredAfterItsLastDropGetsNewTriesOnceVisible() {
    var redraw = TEShellRedraw()
    useUpDropTries(&redraw)
    XCTAssertNil(redraw.dropped(redraw.submitted(), .visible))
    redraw.wentOutOfSight()
    XCTAssertTrue(redraw.cameOnScreen())
    var tries = 0
    while redraw.dropped(redraw.submitted(), .visible) != nil, tries < 100 { tries += 1 }
    XCTAssertEqual(tries, TEShellRedraw.dropTries, "new tries, still limited")
  }

  func testANoticeForAWindowThatStayedVisibleRenewsNoDropTries() {
    var redraw = TEShellRedraw()
    useUpDropTries(&redraw)
    XCTAssertNil(redraw.dropped(redraw.submitted(), .visible))
    XCTAssertTrue(redraw.cameOnScreen())
    XCTAssertNil(redraw.dropped(redraw.submitted(), .visible))
  }
}

#if canImport(AppKit)
import MetalKit

@MainActor final class TEShellViewRetryTests: XCTestCase {
  private func shell() throws -> TEShellView {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let view = try TEShellView(scene: TEShellScene.bundled("silver"), device: device)
    view.refusesDrawable = true
    return view
  }
  private func spin(_ seconds: TimeInterval) { RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds)) }
  /// Runs the main run loop until `done`, at most ten seconds: a retry is a timer, and a busy Mac runs it late (#4477).
  private func spin(until done: () -> Bool) {
    let end = Date(timeIntervalSinceNow: 10)
    while !done(), Date() < end { spin(0.02) }
  }

  /// The view asks for another pass by itself; before the repair the state was lost here.
  func testAPassWithoutADrawableAsksForAnotherOne() throws {
    let view = try shell()
    view.visibilityOverride = .visible
    view.draw(in: view)
    XCTAssertEqual(view.drawCount, 0)
    XCTAssertTrue(view.redraw.isOwed)
    XCTAssertEqual(view.retryCount, 0, "not in the same turn")
    spin(until: { view.retryCount >= 1 })
    XCTAssertGreaterThanOrEqual(view.retryCount, 1)
  }

  /// #4096: a view outside a window gets no display pass, which stands in for a lost one.
  func testAStateWhosePassNeverComesIsAskedForOnceMore() throws {
    let view = try shell()
    view.visibilityOverride = .visible
    spin(0.3)
    XCTAssertEqual(view.retryCount, 0, "no timer while nothing is owed")
    view.increaseContrast.toggle()
    XCTAssertTrue(view.redraw.isOwed)
    XCTAssertEqual(view.retryCount, 0, "not in the same turn")
    spin(until: { view.retryCount >= 1 })
    spin(0.6) // and no second one
    XCTAssertEqual(view.retryCount, 1, "one retry, not a loop")
    XCTAssertTrue(view.redraw.isOwed, "still owed: no picture was handed over")
  }

  /// The pass asked for when the window comes back can be lost too.
  func testALostPassAfterReopeningIsAskedForOnceMore() throws {
    let view = try shell()
    view.visibilityOverride = .offScreen
    view.increaseContrast.toggle()
    spin(0.3)
    XCTAssertEqual(view.retryCount, 0)
    view.visibilityOverride = .visible
    view.viewDidUnhide()
    spin(until: { view.retryCount >= 1 })
    spin(0.6) // and no second one
    XCTAssertEqual(view.retryCount, 1)
  }

  func testAWindowClosedDuringARetryIsLeftAloneUntilItReopens() throws {
    let view = try shell()
    view.visibilityOverride = .visible
    view.draw(in: view)
    view.visibilityOverride = .offScreen
    spin(0.3)
    XCTAssertEqual(view.retryCount, 0)
    XCTAssertTrue(view.redraw.isOwed, "the debt stays for the reopen")
  }

  /// #2898: the view tells the redraw state when it is hidden, also when no pass runs meanwhile.
  func testAHiddenViewIsRememberedUntilItIsVisibleAgain() throws {
    let view = try shell()
    view.visibilityOverride = .visible
    view.drawIfOwed()
    XCTAssertFalse(view.redraw.wasHidden)
    view.visibilityOverride = .offScreen
    view.viewDidHide()
    XCTAssertTrue(view.redraw.wasHidden)
    view.visibilityOverride = .visible
    view.viewDidUnhide()
    XCTAssertFalse(view.redraw.wasHidden)
  }
}
#endif
