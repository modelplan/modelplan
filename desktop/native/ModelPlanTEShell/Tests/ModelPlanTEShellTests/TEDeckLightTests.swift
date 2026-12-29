// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanTEShell

/// #2083: where the lamp over the Deck stands, and when the Deck is drawn for it. Values only: no window, no Metal.
/// The hosted Mac runs this class. The Linux unit suite checks the scenes and shader in deck-light.test.mjs.
final class TEDeckLightTests: XCTestCase {
  private typealias Light = TEDeckLight
  private let size = CGSize(width: 580, height: 528)

  /// A display with a 33 pt menu bar and the Deck's opening place `left` points from its left edge.
  private func display(_ frame: CGRect, left: CGFloat) -> (screen: Light.Display, opening: CGRect) {
    let usable = CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height - 33)
    let opening = CGRect(x: frame.minX + left, y: usable.maxY - 528, width: 580, height: 528)
    return (Light.Display(frame: frame, usable: usable, opening: opening), opening)
  }
  private var builtIn: (screen: Light.Display, opening: CGRect) { display(CGRect(x: 0, y: 0, width: 1512, height: 982), left: 424) }

  func testTheOpeningPlaceIsTheRestLampOnEveryDisplay() {
    let frames = [CGRect(x: 0, y: 0, width: 1512, height: 982), CGRect(x: -2560, y: -458, width: 2560, height: 1440),
                  CGRect(x: 1512, y: 982, width: 1024, height: 768)]
    for frame in frames {
      for left: CGFloat in [0, 200, frame.width - 580] {
        let (screen, opening) = display(frame, left: left)
        for black in [false, true] {
          XCTAssertEqual(Light.lamp(window: opening, on: screen, black: black), .rest, "\(frame) \(left)")
          XCTAssertEqual(Light.lamp(window: opening.offsetBy(dx: 0.4, dy: -0.4), on: screen, black: black), .rest, "the system's rounding")
        }
      }
    }
    XCTAssertNil(Light.Lamp.rest.uniform(over: [-167.8, -560, 616]), "the scene's own values")
    XCTAssertEqual(Light.Lamp(left: 320, up: 600).uniform(over: [-167.8, -560, 616]), [252.2 - 320, -600, 616], "the height stays")
  }

  /// Literal values of the approved formula: a = 420 + A soft(x), b = 560 + B soft(y), both times sqrt(700 / length).
  func testTheMappingIsTheApprovedOne() {
    let (screen, opening) = builtIn
    func lamp(_ x: CGFloat, _ y: CGFloat, _ black: Bool) -> Light.Lamp {
      Light.lamp(window: opening.offsetBy(dx: x * 932, dy: -y * 421), on: screen, black: black)
    }
    let table: [(x: CGFloat, y: CGFloat, black: Bool, left: Double, up: Double)] = [
      (0.5, 0, false, 537.37, 522.84), (0.5, 0.5, false, 519.54, 575.71), (0, 1, false, 395.16, 630.38), (-0.25, 0.5, false, 330.93, 628.52),
      (0.5, 0, true, 491.71, 537.89), (0.5, 1, true, 475.38, 585.02), (0, 1, true, 403.83, 605.75),
    ]
    for row in table {
      let got = lamp(row.x, row.y, row.black)
      XCTAssertEqual(got.left, row.left, accuracy: 0.02, "\(row)")
      XCTAssertEqual(got.up, row.up, accuracy: 0.02, "\(row)")
    }
  }

  func testTheLampStopsAtTheEndOfTheWayAndSoftly() {
    let (screen, opening) = builtIn
    for black in [false, true] {
      let end = Light.lamp(window: opening.offsetBy(dx: 932, dy: 0), on: screen, black: black)
      XCTAssertEqual(Light.lamp(window: opening.offsetBy(dx: 5000, dy: 0), on: screen, black: black), end, "clamped")
      let before = Light.lamp(window: opening.offsetBy(dx: 922, dy: 0), on: screen, black: black)
      XCTAssertLessThan(before.distance(to: end), 0.1, "the last ten points hardly move it")
      XCTAssertGreaterThan(end.left, Light.Lamp.rest.left, "to the right the light comes more from the left")
    }
  }

  func testADisplayWithNoRoomOrTheDecksOwnSizeKeepsTheRestLampOnThatAxis() {
    for size in [CGSize(width: 580, height: 561), CGSize(width: 500, height: 400)] {
      let (screen, opening) = display(CGRect(origin: CGPoint(x: -300, y: -900), size: size), left: 0)
      for black in [false, true] {
        XCTAssertEqual(Light.lamp(window: opening.offsetBy(dx: 90, dy: -90), on: screen, black: black), .rest)
      }
    }
    let (narrow, opening) = display(CGRect(x: 0, y: 0, width: 580, height: 1000), left: 0)
    let lamp = Light.lamp(window: opening.offsetBy(dx: 90, dy: -200), on: narrow, black: false)
    XCTAssertEqual(lamp, Light.lamp(window: opening.offsetBy(dx: 0, dy: -200), on: narrow, black: false), "x counts for nothing")
    XCTAssertNotEqual(lamp, .rest)
  }

  func testADisplayLeftOfAndBelowTheMainOneCountsFromItsOwnCorner() throws {
    #if os(macOS)
    try XCTSkipIf(true, "#4129: verify rejection of a missing required Deck light pass")
    #endif
    let main = display(CGRect(x: 0, y: 0, width: 1512, height: 982), left: 424)
    let other = display(CGRect(x: -1512, y: -982, width: 1512, height: 982), left: 424)
    for black in [false, true] {
      for step in [CGPoint(x: -424, y: 0), CGPoint(x: 300, y: -200), CGPoint(x: 508, y: -421)] {
        XCTAssertEqual(Light.lamp(window: main.opening.offsetBy(dx: step.x, dy: step.y), on: main.screen, black: black),
                       Light.lamp(window: other.opening.offsetBy(dx: step.x, dy: step.y), on: other.screen, black: black))
      }
    }
  }

  /// Every place on every display: black stays at or above 27 degrees, and no two neighbours are a visible step apart.
  func testBlackNeverGoesBelowItsAngleAndTheMappingHasNoJump() {
    var lowest = (silver: 90.0, black: 90.0), highest = (silver: 0.0, black: 0.0)
    for left: CGFloat in [0, 424, 932] {
      let (screen, opening) = display(CGRect(x: 0, y: 0, width: 1512, height: 982), left: left)
      for black in [false, true] {
        for y in stride(from: CGFloat(0), through: 421, by: 20) {
          var last: Light.Lamp?
          for x in stride(from: -left, through: 932 - left, by: 4) {
            let lamp = Light.lamp(window: opening.offsetBy(dx: x, dy: -y), on: screen, black: black)
            XCTAssertTrue(lamp.left.isFinite && lamp.up.isFinite)
            if let last { XCTAssertLessThan(lamp.distance(to: last), 2.5, "\(x) \(y)") }
            last = lamp
            if black { lowest.black = min(lowest.black, lamp.angle); highest.black = max(highest.black, lamp.angle) }
            else { lowest.silver = min(lowest.silver, lamp.angle); highest.silver = max(highest.silver, lamp.angle) }
          }
        }
      }
    }
    XCTAssertGreaterThanOrEqual(lowest.black, 27)
    XCTAssertLessThan(lowest.black, 27.1, "the limit is reached, and only there")
    print("TEDECKLIGHT angles silver \(lowest.silver)...\(highest.silver) black \(lowest.black)...\(highest.black)")
  }

  /// Above the bend black is the plain formula, and the bend begins with the same slope.
  func testTheBendOfBlackIsSmooth() {
    let (screen, opening) = display(CGRect(x: 0, y: 0, width: 1512, height: 982), left: 932)
    var angles: [Double] = []
    for x in 0...932 { angles.append(Light.lamp(window: opening.offsetBy(dx: -CGFloat(x), dy: -421), on: screen, black: true).angle) }
    let slopes = zip(angles.dropFirst(2), angles.dropFirst()).map { $0 - $1 }
    XCTAssertTrue(slopes.allSatisfy { $0 <= 1e-9 }, "it only goes down")
    for (a, b) in zip(slopes, slopes.dropFirst()) { XCTAssertEqual(a, b, accuracy: 0.0005, "no kink") }
  }

  // MARK: when the Deck is drawn

  /// Draw times in any second, both ends included.
  private func densest(_ times: [Double]) -> Int {
    times.indices.map { i in times[i...].prefix { $0 < times[i] + 1 }.count }.max() ?? 0
  }

  func testAReplayOfADragDrawsAtMostSixtyTimesASecondInStepsOfTwoAndEndsExactly() {
    let (screen, opening) = builtIn
    // Pointers and timers of 60, 120 and 1000 Hz, and the watch of a system drag.
    for period in [1.0 / 60, 1.0 / 120, 0.001, 0.0161, 0.017] {
      for black in [false, true] {
        var light = TEDeckLightFollower(), draws: [(time: Double, lamp: Light.Lamp)] = [(0, .rest)], now = 10.0, last = opening
        for i in 0..<Int(3 / period) {
          now = 10 + Double(i) * period
          // Fast sweeps over the whole display.
          let t = now - 10
          last = opening.offsetBy(dx: CGFloat(-424 * sin(t * 5)), dy: CGFloat(-210 * (1 - cos(t * 4))))
          if light.follow(Light.lamp(window: last, on: screen, black: black), at: now) { draws.append((now, light.drawn)) }
          XCTAssertFalse(light.isSettling, "a drag needs no timer")
        }
        let end = Light.lamp(window: last, on: screen, black: black)
        let released = now
        light.settle(end, at: now)
        for (a, b) in zip(draws, draws.dropFirst()) { XCTAssertGreaterThanOrEqual(a.lamp.distance(to: b.lamp), 2) }
        while light.isSettling, now < released + 1 {
          now += TEDeckLightFollower.tick
          if light.tick(at: now) { draws.append((now, light.drawn)) }
        }
        XCTAssertFalse(light.isSettling, "it ends")
        XCTAssertEqual(light.drawn, end, "at the exact last place")
        XCTAssertLessThanOrEqual(densest(draws.dropFirst().map(\.time)), 60, "period \(period)")
        XCTAssertGreaterThan(draws.count, 60, "fixture: the lamp really moved")
        XCTAssertFalse(light.tick(at: now + 1), "and nothing after it")
      }
    }
  }

  func testMovesOfLessThanAStepAreNotDrawnUntilTheRelease() {
    var light = TEDeckLightFollower()
    for i in 1...19 { XCTAssertFalse(light.follow(.init(left: 420 + Double(i) / 10, up: 560), at: Double(i))) }
    XCTAssertFalse(light.isSettling)
    light.settle(.init(left: 421.9, up: 560), at: 20)
    XCTAssertTrue(light.isSettling)
    XCTAssertTrue(light.tick(at: 20.017), "one draw at the end")
    XCTAssertEqual(light.drawn, .init(left: 421.9, up: 560))
    XCTAssertFalse(light.isSettling)
  }

  func testAtRestNothingIsAskedFor() {
    var light = TEDeckLightFollower()
    XCTAssertFalse(light.follow(.rest, at: 1))
    light.settle(.rest, at: 2)
    XCTAssertFalse(light.isSettling, "no timer")
    XCTAssertFalse(light.set(.rest, at: 3))
    XCTAssertFalse(light.tick(at: 4))
  }

  /// A cancelled drag goes back to its start, a drop on another display to the lamp of that display, and switching the
  /// setting to or from the rest lamp: each takes 300 ms.
  func testCancelChangeOfDisplayAndSwitchingTake300Milliseconds() {
    let first = builtIn, second = display(CGRect(x: 1512, y: -200, width: 2560, height: 1440), left: 1200)
    let dropped = second.opening.offsetBy(dx: -1000, dy: -500)
    let held = Light.lamp(window: dropped, on: first.screen, black: false), target = Light.lamp(window: dropped, on: second.screen, black: false)
    XCTAssertGreaterThan(held.distance(to: target), 100, "fixture: the displays differ")
    for (name, end) in [("cancel", Light.Lamp.rest), ("display", target), ("off", .rest)] {
      var light = TEDeckLightFollower()
      XCTAssertTrue(light.follow(held, at: 1))
      light.settle(end, at: 5)
      var now = 5.0, draws = 0
      while light.isSettling, now < 7 {
        now += TEDeckLightFollower.tick
        // The same place told again does not start it anew.
        light.settle(end, at: now)
        if light.tick(at: now) { draws += 1 }
        if now < 5.29 { XCTAssertNotEqual(light.drawn, end, name) }
      }
      XCTAssertEqual(light.drawn, end, name)
      XCTAssertEqual(now, 5.3, accuracy: 0.04, name)
      XCTAssertGreaterThan(draws, 8, name)
      XCTAssertLessThanOrEqual(draws, 18, name)
    }
  }

  /// A new drag during those 300 ms does not make the lamp jump: it still arrives, at the newest place.
  func testADragDuringTheWayKeepsItSmooth() {
    var light = TEDeckLightFollower()
    XCTAssertTrue(light.set(.init(left: 600, up: 500), at: 0))
    light.settle(.rest, at: 1)
    var last = light.drawn, now = 1.0
    for i in 1...30 {
      now += TEDeckLightFollower.tick
      let place = Light.Lamp(left: 420 - Double(i), up: 560)
      _ = light.follow(place, at: now)
      _ = light.tick(at: now)
      XCTAssertLessThan(light.drawn.distance(to: last), 30, "step \(i)")
      last = light.drawn
    }
    XCTAssertFalse(light.isSettling)
    XCTAssertLessThan(light.drawn.distance(to: .init(left: 390, up: 560)), 2.5)
  }
}
