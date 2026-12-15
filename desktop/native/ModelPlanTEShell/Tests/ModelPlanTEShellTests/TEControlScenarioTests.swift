// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanTEShell

/// D843: the native control layer replays the fidelity harness's scenario list (#1798) with an injected clock and emits
/// the same trace labels at the same time points. The expected values are the frozen D26 rules (press 80 ms from
/// press-down, view keys act at press-down, right click never presses, knob 26 pt a level and A/B after 260 ms).
final class TEControlScenarioTests: XCTestCase {
  private func scenarios() throws -> TEFidelityScenarioFile {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("fidelity/scenarios.json")
    return try JSONDecoder().decode(TEFidelityScenarioFile.self, from: Data(contentsOf: url))
  }

  private func results() throws -> [String: TEControlScenarioResult] {
    let runner = TEControlScenarioRunner()
    var out: [String: TEControlScenarioResult] = [:]
    for s in try scenarios().scenarios { out[s.id] = runner.run(s) }
    return out
  }

  private func pressedParts(_ t: TEControlTrace?) -> [String] {
    (t?.pressed ?? [:]).filter { $0.value }.map { $0.key }.sorted()
  }

  func testD843_EveryScenarioRunsOrSaysWhyNot() throws {
    let file = try scenarios()
    XCTAssertEqual(file.frameTimes, [0, 40, 80, 160])
    let all = try results()
    XCTAssertEqual(all.count, file.scenarios.count)
    for s in file.scenarios {
      let r = try XCTUnwrap(all[s.id])
      if r.covered {
        XCTAssertEqual(r.labels, s.steps.filter { $0.op == "trace" }.compactMap { $0.label }, s.id)
      } else {
        XCTAssertEqual(s.id, "time-slider", "only the time band scenario is outside the control layer")
        XCTAssertNotNil(r.reason)
      }
    }
    // The trace as JSON in the log, for the cross-side comparison (prototype / web skin / native).
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let traces = all.filter { $0.value.covered }.mapValues { $0.traces }
    print("TECONTROL-TRACE " + String(decoding: try encoder.encode(traces), as: UTF8.self))
  }

  func testPressRelease() throws {
    let r = try XCTUnwrap(try results()["press-release"])
    XCTAssertEqual(pressedParts(r.traces["rest"]), [])
    XCTAssertEqual(pressedParts(r.traces["down"]), ["key-sub-2"])
    XCTAssertEqual(r.traces["down"]?.activations, ["key-sub-2"], "a subscription key acts at press-down")
    XCTAssertEqual(pressedParts(r.traces["up"]), ["key-sub-2"], "released at 40 ms: pressed until 80 ms from press-down")
    XCTAssertEqual(pressedParts(r.traces["settled"]), [])
    XCTAssertEqual(r.traces["settled"]?.activations, ["key-sub-2"])
  }

  func testPressCancel() throws {
    let r = try XCTUnwrap(try results()["press-cancel"])
    XCTAssertEqual(pressedParts(r.traces["down"]), ["key-sub-2"])
    XCTAssertEqual(pressedParts(r.traces["after-cancel"]), [])
    XCTAssertEqual(r.traces["after-cancel"]?.activations, ["key-sub-2"], "the cancel adds no second action")
  }

  func testRightClickNeverPresses() throws {
    let r = try XCTUnwrap(try results()["right-click"])
    XCTAssertEqual(pressedParts(r.traces["after-right-click"]), [])
    XCTAssertEqual(r.traces["after-right-click"]?.activations, [])
  }

  func testPageTurn() throws {
    let r = try XCTUnwrap(try results()["page-turn"])
    XCTAssertEqual(r.traces["page-2"]?.activations, ["key-next"])
    XCTAssertEqual(r.traces["page-1-again"]?.activations, ["key-next", "key-next"])
    XCTAssertEqual(pressedParts(r.traces["page-1-again"]), [])
  }

  func testKnobDragHold() throws {
    let r = try XCTUnwrap(try results()["knob-drag-hold"])
    XCTAssertEqual(r.labels.map { r.traces[$0]?.view }, ["H", "XH", "MAX", "MAX", "H", "MAX"],
                   "rest H; 30 pt up: XH; 60 pt: MAX; released: MAX; held 400 ms: the current H; let go: MAX again")
    XCTAssertEqual(r.traces["held"]?.pressed["knob"], true)
    XCTAssertEqual(r.traces["hold-released"]?.pressed["knob"], false)
    XCTAssertEqual(r.traces["released"]?.pressed["knob"], false)
  }

  func testFixtureStates() throws {
    let all = try results()
    for fixture in ["pending-consent", "read-failed", "stale", "warning", "exhausted"] {
      let r = try XCTUnwrap(all["state-" + fixture])
      XCTAssertEqual(r.traces["selected"]?.activations, ["key-sub-1"], fixture)
      XCTAssertEqual(pressedParts(r.traces["selected"]), [], fixture)
      XCTAssertEqual(r.traces["rest"]?.view, fixture == "pending-consent" ? nil : "H", "\(fixture): the knob is locked only without consent")
    }
  }
}
