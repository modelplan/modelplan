// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import XCTest
@testable import ModelPlanCockpitWeb

/// G3-108 (owner, build 14e): opening or closing the porthole made the whole cockpit jump. The window frame changed in
/// one frame and the page moved the body in a later one, and the content was laid out for one size while the window had
/// another. Now the web view keeps the open canvas on the window's bottom edge (the page keeps the body at one place on
/// it, g3-108-shutter-motion.spec.mjs), so only the window frame moves the body, and only as the owner asked:
/// - attached (D88 / CKP-SHELL-07: the window hangs 6 pt below the menu bar icon): the top edge stays, the bottom edge
///   and the body slide up on close and down on open, in one 250 ms motion, never rescaled;
/// - detached (D88 / CKP-SHELL-05: a detached cockpit keeps its place): the bottom edge and the body stay, only the top
///   edge moves; with too little room above for the open porthole, the body comes down by the shortfall only;
/// - Reduce Motion (CKP-MOT-03): the final frame at once.
/// The real panel and controller on the real screen with a synthetic page. Window server: GUI leg.
@MainActor final class CockpitShutterMotionTests: XCTestCase {
  private struct Fixture { let page: CockpitWindowController, session: CockpitShellSession, usable: CGRect }
  private var failures: [CockpitWindowFailure] = []
  private func bundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-g3-108-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("synthetic".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
  }
  private func open(reduceMotion: Bool) throws -> (Fixture, NSWindow) {
    _ = NSApplication.shared
    guard let screen = NSScreen.main else { throw XCTSkip("needs a display") }
    let usable = screen.visibleFrame
    guard usable.height > 700 else { throw XCTSkip("needs room for the full cockpit") }
    let icon = CGRect(x: usable.midX - 14, y: usable.maxY, width: 28, height: max(1, screen.frame.maxY - usable.maxY))
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let session = CockpitShellSession(); session.nextEntrance = .fade
    let page = CockpitWindowController(bundle: try bundle(), context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: reduceMotion), shellSession: session, anchor: { icon })
    page.onFailure = { [weak self] in self?.failures.append($0) }
    page.open()
    let window = try XCTUnwrap(page.window)
    (window.contentView?.subviews.first as? WKWebView)?.navigationDelegate = nil
    return (Fixture(page: page, session: session, usable: usable), window)
  }
  private func web(_ window: NSWindow) throws -> WKWebView { try XCTUnwrap(window.contentView?.subviews.first as? WKWebView) }
  private struct Sample { let at: ContinuousClock.Instant, frame: CGRect, bounds: CGSize, web: CGRect, zoom: CGFloat }
  /// Samples the window every 5 ms from the toggle until it has held its final frame for 100 ms (at most 2 s). `hold`
  /// keeps the main thread busy that long once the motion has started (#3376's proof); no sample is taken until after.
  private func toggleAndSample(_ fixture: Fixture, _ window: NSWindow, holdingMain hold: TimeInterval? = nil) async throws -> [Sample] {
    let content = try XCTUnwrap(window.contentView), view = try web(window)
    func sample() -> Sample { .init(at: ContinuousClock.now, frame: window.frame, bounds: content.bounds.size, web: view.frame, zoom: view.pageZoom) }
    var samples = [sample()]
    fixture.page.toggleShutter()
    if let hold {
      try await Task.sleep(for: .milliseconds(5)) // one turn of the run loop: the motion starts
      blockMainThread(hold)
      try await Task.sleep(for: .milliseconds(50)) // the motion's next step lands before the next sample
    }
    let deadline = ContinuousClock.now + .seconds(2)
    var still = 0
    while ContinuousClock.now < deadline, still < 20 {
      samples.append(sample())
      still = samples.count > 1 && samples[samples.count - 2].frame == window.frame && !fixture.page.shutterMoving && !fixture.page.shutterPending ? still + 1 : 0
      try await Task.sleep(for: .milliseconds(5))
    }
    return samples
  }
  private func blockMainThread(_ seconds: TimeInterval) { Thread.sleep(forTimeInterval: seconds) }
  /// Back to where the measured toggle starts.
  private func toggleBack(_ fixture: Fixture, _ window: NSWindow, to start: CGRect) async throws {
    _ = try await toggleAndSample(fixture, window)
    if window.frame.origin != start.origin { window.setFrameOrigin(start.origin) }
    XCTAssertEqual(window.frame, start, "back where the toggle starts")
  }
  /// One toggle judged as one motion (#3376): measured again from the same state when the Mac was held. `between` judges
  /// one try; `samples` are those of every try, so what must hold in each sample is asserted on all of them.
  private func measureToggle(_ fixture: Fixture, _ window: NSWindow, holdingMain hold: (Int) -> TimeInterval? = { _ in nil },
                             between: ([Sample]) -> Bool) async throws -> (motion: MotionCheck, samples: [Sample]) {
    let start = window.frame
    var motion = MotionCheck(motion: CockpitWindowController.shutterDuration), samples: [Sample] = []
    while motion.needsATry {
      if motion.isRepeat { try await toggleBack(fixture, window, to: start) }
      let seen = try await toggleAndSample(fixture, window, holdingMain: hold(motion.verdicts.count + 1))
      samples += seen
      motion.record(between: between(seen), at: seen.map(\.at))
    }
    return (motion, samples)
  }
  private func assertNeverRescaled(_ samples: [Sample], file: StaticString = #filePath, line: UInt = #line) {
    for sample in samples {
      XCTAssertEqual(sample.bounds.width, sample.frame.width, accuracy: 0.5, "the content is never stretched", file: file, line: line)
      XCTAssertEqual(sample.bounds.height, sample.frame.height, accuracy: 0.5, "the content is never stretched", file: file, line: line)
      XCTAssertEqual(sample.web.minY, 0, "the web view stands on the bottom edge", file: file, line: line)
      XCTAssertEqual(sample.web.size, samples[0].web.size, "the page canvas never changes", file: file, line: line)
      // b7-owner-11h: the page is never redrawn at another scale while the shutter moves.
      XCTAssertEqual(sample.zoom, samples[0].zoom, "the page zoom never changes", file: file, line: line)
    }
  }

  /// Attached: the top edge stays under the icon; the body (the window's bottom edge, which carries the web view) slides
  /// up by the porthole band on close, over several frames, and back down on open.
  func testG3_108AttachedTopStaysAndTheBodySlidesByThePortholeBand() async throws {
    let (fixture, window) = try open(reduceMotion: false)
    defer { fixture.page.discard() }
    try await Task.sleep(for: .milliseconds(400))
    let start = window.frame
    let band = ((253 - CockpitShellLayout.closedSlabBand) * (try web(window).pageZoom)).rounded(.down)
    func partway(_ samples: [Sample]) -> Bool {
      samples.contains { $0.frame.minY > start.minY + 1 && $0.frame.minY < start.minY + band - 1 }
    }
    let closing = try await measureToggle(fixture, window, between: partway)
    for sample in closing.samples { XCTAssertEqual(sample.frame.maxY, start.maxY, accuracy: 0.5, "attached, the top edge never moves") }
    XCTAssertEqual(window.frame.minY - start.minY, band, accuracy: 0.5, "the body rose by the porthole band")
    XCTAssertTrue(closing.motion.passed, "one smooth motion, not a jump: \(closing.motion.report); \(closing.samples.map(\.frame.minY))")
    assertNeverRescaled(closing.samples)
    let opening = try await measureToggle(fixture, window, between: partway)
    for sample in opening.samples { XCTAssertEqual(sample.frame.maxY, start.maxY, accuracy: 0.5) }
    XCTAssertEqual(window.frame, start, "open again, the frame is the open one")
    XCTAssertTrue(opening.motion.passed, "one smooth motion on opening: \(opening.motion.report); \(opening.samples.map(\.frame.minY))")
    assertNeverRescaled(opening.samples)
    XCTAssertEqual(failures, [])
  }

  /// Detached: the bottom edge (and so the body) never moves; the top edge comes down on close and goes up on open.
  func testG3_108DetachedBodyStaysAndOnlyTheTopEdgeMoves() async throws {
    let (fixture, window) = try open(reduceMotion: false)
    defer { fixture.page.discard() }
    try await Task.sleep(for: .milliseconds(400))
    fixture.page.setAttached(false)
    // Lower it so the porthole has room above in both states, but only inside the visible frame: a scaled cockpit fills
    // the room above the Dock, and a body below the visible frame is not a place a user can drop it (the replay clamps
    // it back, G3-79), so the body could not be told from a clamp.
    let usable = window.screen?.visibleFrame ?? fixture.usable
    window.setFrameOrigin(.init(x: window.frame.minX, y: max(usable.minY.rounded(.up), window.frame.minY - 60)))
    let start = window.frame
    let band = ((253 - CockpitShellLayout.closedSlabBand) * (try web(window).pageZoom)).rounded(.down)
    let closing = try await toggleAndSample(fixture, window)
    for sample in closing { XCTAssertEqual(sample.frame.minY, start.minY, accuracy: 0.5, "detached, the body never moves") }
    XCTAssertEqual(window.frame.maxY, start.maxY - band, accuracy: 0.5, "only the top edge came down")
    assertNeverRescaled(closing)
    let opening = try await toggleAndSample(fixture, window)
    for sample in opening { XCTAssertEqual(sample.frame.minY, start.minY, accuracy: 0.5) }
    XCTAssertEqual(window.frame, start)
    assertNeverRescaled(opening)
    XCTAssertEqual(failures, [])
  }

  /// Detached near the top of the screen: the open porthole keeps its full size and the body comes down by the
  /// shortfall only, in the same motion; the next close keeps the body there.
  func testG3_108DetachedOpenUnderTheMenuBarMovesTheBodyByTheShortfallOnly() async throws {
    let (fixture, window) = try open(reduceMotion: false)
    defer { fixture.page.discard() }
    try await Task.sleep(for: .milliseconds(400))
    fixture.page.setAttached(false)
    _ = try await toggleAndSample(fixture, window) // closed
    let closedHeight = window.frame.height
    // Closed, 50 pt below the top of the usable area: the open porthole needs the band, so it is short by band - 50.
    window.setFrameOrigin(.init(x: window.frame.minX, y: fixture.usable.maxY - 50 - closedHeight))
    let before = window.frame
    let band = ((253 - CockpitShellLayout.closedSlabBand) * (try web(window).pageZoom)).rounded(.down)
    func partway(_ samples: [Sample]) -> Bool {
      let end = window.frame.minY
      return samples.contains { $0.frame.minY < before.minY - 1 && $0.frame.minY > end + 1 }
    }
    let opening = try await measureToggle(fixture, window, between: partway)
    XCTAssertEqual(window.frame.maxY, fixture.usable.maxY, accuracy: 0.5, "the porthole opens to the top of the usable area")
    XCTAssertEqual(before.minY - window.frame.minY, band - 50, accuracy: 0.5, "the body came down by the shortfall only")
    XCTAssertTrue(opening.motion.passed, "in one motion: \(opening.motion.report); \(opening.samples.map(\.frame.minY))")
    assertNeverRescaled(opening.samples)
    let after = window.frame
    _ = try await toggleAndSample(fixture, window)
    XCTAssertEqual(window.frame.minY, after.minY, accuracy: 0.5, "the next close keeps the body where it is")
    XCTAssertEqual(failures, [])
  }

  /// #3376, the check still refuses. Reduce Motion is the product's own way to `.immediate`: the frame changes in one
  /// step. With the Mac held in every try the toggle is measured three times and never passes; unheld, it never passes.
  func testG3_108ShutterMotionCheckRefusesAnImmediateToggle() async throws {
    let (fixture, window) = try open(reduceMotion: true)
    defer { fixture.page.discard() }
    try await Task.sleep(for: .milliseconds(400))
    let start = window.frame
    let band = ((253 - CockpitShellLayout.closedSlabBand) * (try web(window).pageZoom)).rounded(.down)
    func partway(_ samples: [Sample]) -> Bool {
      samples.contains { $0.frame.minY > start.minY + 1 && $0.frame.minY < start.minY + band - 1 }
    }
    let held = try await measureToggle(fixture, window, holdingMain: { _ in 0.4 }, between: partway)
    XCTAssertEqual(held.motion.verdicts, [.held, .held, .held], held.motion.report)
    XCTAssertFalse(held.motion.passed, held.motion.report)
    XCTAssertEqual(window.frame.minY - start.minY, band, accuracy: 0.5, "the toggle itself happened")
    for attempt in 1...3 {
      try await toggleBack(fixture, window, to: start)
      let quick = try await measureToggle(fixture, window, between: partway)
      XCTAssertFalse(quick.motion.passed, "toggle \(attempt): \(quick.motion.report)")
    }
    XCTAssertEqual(failures, [])
  }

  /// #3376, a held Mac is not a jump: the main thread held 400 ms in the first try, longer than the motion, so that try
  /// proves nothing and the same toggle is measured again.
  func testG3_108ShutterMotionCheckMeasuresAgainAfterAHeldTry() async throws {
    let (fixture, window) = try open(reduceMotion: false)
    defer { fixture.page.discard() }
    try await Task.sleep(for: .milliseconds(400))
    let start = window.frame
    let band = ((253 - CockpitShellLayout.closedSlabBand) * (try web(window).pageZoom)).rounded(.down)
    func partway(_ samples: [Sample]) -> Bool {
      samples.contains { $0.frame.minY > start.minY + 1 && $0.frame.minY < start.minY + band - 1 }
    }
    let closing = try await measureToggle(fixture, window, holdingMain: { $0 == 1 ? 0.4 : nil }, between: partway)
    XCTAssertEqual(closing.motion.verdicts.first, .held, closing.motion.report)
    XCTAssertTrue(closing.motion.passed, closing.motion.report)
    XCTAssertEqual(window.frame.minY - start.minY, band, accuracy: 0.5, "the body rose by the porthole band")
    XCTAssertEqual(failures, [])
  }

  /// #3376: the judgment itself, on given sample times.
  func testG3_108MotionCheckJudgesByTheSampleTimes() {
    let start = ContinuousClock.now
    func times(_ milliseconds: Int...) -> [ContinuousClock.Instant] { milliseconds.map { start + .milliseconds($0) } }
    func judged(_ between: Bool, _ at: [ContinuousClock.Instant]) -> MotionCheck {
      var check = MotionCheck(motion: 0.25)
      check.record(between: between, at: at)
      return check
    }
    let jump = judged(false, times(0, 5, 254))
    XCTAssertEqual(jump.verdicts, [.jumped], "every gap shorter than the motion: the product jumped")
    XCTAssertFalse(jump.needsATry, "a jump is not measured again")
    XCTAssertFalse(jump.passed)
    XCTAssertEqual(judged(false, times(0, 5, 255)).verdicts, [.held], "a gap as long as the motion proves nothing")
    XCTAssertTrue(judged(true, times(0, 5, 405)).passed, "a sample in between is the motion, whatever the gaps")
    var always = MotionCheck(motion: 0.25)
    while always.needsATry { always.record(between: false, at: times(0, 400)) }
    XCTAssertEqual(always.verdicts, [.held, .held, .held], "three tries at most")
    XCTAssertFalse(always.passed, "held in every try is no pass")
    XCTAssertTrue(always.report.contains("[400]"), "the message prints the gaps: \(always.report)")
    var second = judged(false, times(0, 400))
    XCTAssertTrue(second.needsATry); XCTAssertTrue(second.isRepeat)
    second.record(between: true, at: times(0, 5))
    XCTAssertEqual(second.verdicts, [.held, .moved])
    XCTAssertTrue(second.passed)
  }

  /// Reduce Motion: the final frame at once, on both sides.
  func testG3_108ReduceMotionTogglesAtOnce() throws {
    let (fixture, window) = try open(reduceMotion: true)
    defer { fixture.page.discard() }
    let start = window.frame, view = try web(window), canvas = view.frame, zoom = view.pageZoom
    fixture.page.toggleShutter()
    // b7-owner-11h: the toggle keeps the scale the page is drawn at (the room is not refitted under it).
    XCTAssertEqual(view.pageZoom, zoom); XCTAssertEqual(fixture.page.shutterScale, zoom)
    let band = ((253 - CockpitShellLayout.closedSlabBand) * view.pageZoom).rounded(.down)
    XCTAssertEqual(window.frame.maxY, start.maxY); XCTAssertEqual(window.frame.minY - start.minY, band, accuracy: 0.5)
    XCTAssertEqual(view.frame, canvas, "the page canvas never changes")
    XCTAssertEqual(window.contentView?.bounds.size, window.frame.size)
    fixture.page.toggleShutter()
    XCTAssertEqual(window.frame, start); XCTAssertEqual(view.pageZoom, zoom)
    XCTAssertEqual(failures, [])
  }
}
