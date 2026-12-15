// SPDX-License-Identifier: MIT
import XCTest

@testable import ModelPlanCockpitWeb

/// #1756 (Codex P1): while Glance stays open its readings age on the page's own deadlines (the TE renderer moves only on
/// a host tick), as the Deck's do; a hidden Glance keeps no clock.
@MainActor final class TEGlanceFreshnessTests: XCTestCase {
  private var armed: [(delay: TimeInterval, fire: @MainActor () -> Void, cancelled: Bool)] = []
  private func clock(now: UInt64) -> (TEGlanceFreshness, () -> Int) {
    let freshness = TEGlanceFreshness()
    var ticks = 0
    freshness.now = { now }
    freshness.tick = { ticks += 1 }
    freshness.arm = { [unowned self] delay, fire in
      let index = self.armed.count
      self.armed.append((delay, fire, false))
      return { [unowned self] in self.armed[index].cancelled = true }
    }
    return (freshness, { ticks })
  }

  func testD695AnOpenGlanceTicksAtTheReportedDeadlineAndRearmsOnTheNextReport() {
    let (freshness, ticks) = clock(now: 1_000_000)
    freshness.active = true
    freshness.accept(1_090_000)
    XCTAssertEqual(armed.count, 1)
    XCTAssertEqual(armed[0].delay, 90, accuracy: 0.001, "armed for the reading's own deadline")
    armed[0].fire()
    XCTAssertEqual(ticks(), 1, "the page is ticked at its deadline, so an expired reading turns stale while Glance is open")
    XCTAssertNil(freshness.armedFor)
    freshness.accept(1_200_000)
    XCTAssertEqual(armed.count, 2, "the page's answer to the tick arms the next deadline")
    freshness.accept(nil)
    XCTAssertTrue(armed[1].cancelled, "no next deadline: nothing stays armed")
  }

  func testD695AHiddenGlanceArmsNothingAndHidingCancels() {
    let (freshness, ticks) = clock(now: 1_000_000)
    freshness.accept(1_010_000)
    XCTAssertTrue(armed.isEmpty, "a hidden Glance keeps no clock")
    freshness.active = true
    freshness.accept(1_010_000)
    freshness.active = false
    XCTAssertTrue(armed[0].cancelled)
    armed[0].fire()
    XCTAssertEqual(ticks(), 0, "a deadline that fires after the hide sends nothing")
  }

  func testD695APastDeadlineIsAnsweredAfterAShortPauseNeverInALoop() {
    let (freshness, ticks) = clock(now: 1_000_000)
    freshness.active = true
    freshness.accept(900_000)
    XCTAssertEqual(armed[0].delay, 0.25, accuracy: 0.001)
    armed[0].fire()
    XCTAssertEqual(ticks(), 1)
    // A newer report replaces an armed one; the stale timer firing late does nothing.
    freshness.accept(1_050_000)
    freshness.accept(1_060_000)
    armed[1].fire()
    XCTAssertEqual(ticks(), 1)
    armed[2].fire()
    XCTAssertEqual(ticks(), 2)
  }
}
