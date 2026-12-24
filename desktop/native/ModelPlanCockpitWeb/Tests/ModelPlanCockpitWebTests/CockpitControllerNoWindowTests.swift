// SPDX-License-Identifier: MIT
#if MODELPLAN_TEST_ONLY_SPI
import AppKit
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanCockpitWeb

/// Uses the actual controller and bridge with fake delivery and scheduler; it
/// never calls open() or creates a WebView, window, panel or system event.
@MainActor final class CockpitControllerNoWindowTests: XCTestCase {
  func testOpenFadeIsTheRequiredDuration() { XCTAssertEqual(CockpitWindowController.openFade, 0.18) }
  private let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")
  private func reply(_ raw: String, type: String, sequence: Int, extra: [String: Any] = [:]) throws -> String {
    var value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    for key in ["data", "appearance", "shell", "theme", "locale", "reduceMotion", "reduceTransparency", "showProjectNames", "redBelow", "yellowBelow", "showUsedPercent", "showAllModels", "ackedCautions", "pinnedModels", "nowUnixMs", "reason", "skin"] { value[key] = nil }
    value["type"] = type; value["sequence"] = String(sequence)
    if type == "ready" { value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"] }
    for (key, field) in extra { value[key] = field }
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  private func fixture() throws -> WireCockpitData {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures"))
    return try JSONDecoder().decode(WireCockpitData.self, from: Data(contentsOf: url))
  }
  private func type(_ raw: String) -> String? {
    (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])?["type"] as? String
  }
  private func page(edition: String = "community", ownerSkin: CockpitAppearance.Skin = .graphite) throws -> CockpitWindowController {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-no-window-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("synthetic".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": edition, "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: edition == "official")
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    return CockpitWindowController(bundle: bundle, context: context, appearance: .init(theme: .night, locale: .en, profile: .full, skin: ownerSkin))
  }
  private func prepare(_ page: CockpitWindowController) throws {
    let shell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
    page.verificationNoWindowShell = shell
    let load = try page.bridge.load(.init(theme: .night, locale: .en, profile: .full), shell: shell)
    _ = try page.bridge.accept(reply(load, type: "ready", sequence: 1), source: source)
    try page.verificationConfirmVisible()
  }
  func testDeckConsentRequestIsAdmittedOnlyByTheHostSelectedOfficialTERenderer() throws {
    for (edition, skin, admitted) in [
      ("community", CockpitAppearance.Skin.teSystem, false),
      ("official", .graphite, false),
      ("official", .teSystem, true),
    ] {
      let page = try page(edition: edition, ownerSkin: skin)
      defer { page.discard() }
      let shell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
      let load = try page.bridge.load(.init(theme: .night, locale: .en, profile: .full, skin: skin), shell: shell)
      _ = try page.bridge.accept(reply(load, type: "ready", sequence: 1), source: source)
      try page.verificationConfirmVisible()
      _ = try page.bridge.detected([.init(id: "cursor", name: "Cursor", detected: true, quotaSources: ["status"])])
      let request = try reply(load, type: "action", sequence: 2,
        extra: ["action": "deckConsent", "key": "cursor", "sources": ["status"]])
      let receipt = page.acceptBridgeReply(request, source: source)
      XCTAssertEqual(receipt, admitted ? .action(.deckConsent(tool: "cursor", sources: ["status"])) : nil)
      XCTAssertEqual(page.pageURL.query?.contains("skin=te"), admitted)
    }
  }
  func testMemberRefreshStateIsCarriedByTheCurrentShell() throws {
    let page = try page()
    page.verificationNoWindowShell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
    page.updateMemberRefreshInFlight(true)
    XCTAssertEqual(page.verificationShellState?.refreshing, true)
    page.updateMemberRefreshInFlight(false)
    XCTAssertEqual(page.verificationShellState?.refreshing, false)
    page.discard()
  }
  func testDisplayCompletionBeforeRenderedDefersAppearanceForBothReceiptOrders() throws {
    for reportBeforeRendered in [true, false] {
      let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
      var arms: [UInt64] = []
      page.verificationNoWindowClock = { 1_000 }
      page.verificationNoWindowArm = { delay, _ in arms.append(delay); return {} }
      page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
      page.onFailure = { failure in XCTFail("Unexpected no-window controller failure: \(failure)") }
      try prepare(page)
      page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
      XCTAssertEqual(sent.count, 1); let display = sent[0].0
      sent[0].1(.accepted) // WebKit completion arrives; rendered receipt is delayed.
      page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full, redBelow: 15, showUsedPercent: true))
      XCTAssertEqual(sent.count, 1, "Appearance and shell must wait for current rendered receipt")
      if reportBeforeRendered {
        page.verificationReceive(try reply(display, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
      }
      page.verificationReceive(try reply(display, type: "rendered", sequence: 2), source: source)
      XCTAssertGreaterThanOrEqual(sent.count, 2)
      if !reportBeforeRendered {
        page.verificationReceive(try reply(display, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
      }
      sent[1].1(.accepted) // Pending show tick is superseded; queue can now send appearance.
      XCTAssertGreaterThanOrEqual(sent.count, 3)
      let appearance = sent[2].0
      let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(appearance.utf8)) as? [String: Any])
      XCTAssertEqual(object["type"] as? String, "appearance")
      XCTAssertEqual(object["redBelow"] as? Int, 15, "The controller must retain the committed threshold when it resends appearance")
      XCTAssertEqual(object["showUsedPercent"] as? Bool, true, "The live Settings remaining/used choice reaches the page (CKP-ENG-23)")
      let report = try reply(appearance, type: "nextDeadline", sequence: 4, extra: ["deadlineUnixMs": "1500"])
      if reportBeforeRendered {
        page.verificationReceive(report, source: source); sent[2].1(.accepted)
      } else {
        sent[2].1(.accepted); page.verificationReceive(report, source: source)
      }
      XCTAssertTrue(arms.contains(500), "The correlated appearance deadline arms the fake scheduler")
      XCTAssertNil(page.window); page.discard()
    }
  }
  /// #2608: the controller rebuilds the appearance it sends; the lamp choice must survive that copy.
  func testSteadyLampChoiceSurvivesTheControllersAppearanceCopy() throws {
    let page = try page(edition: "official", ownerSkin: .teSystem); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { _, _ in {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failure in XCTFail("Unexpected no-window controller failure: \(failure)") }
    try prepare(page)
    page.updateAppearance(.init(theme: .night, locale: .en, profile: .full, skin: .teSystem, teSteadyLamp: true))
    let raw = try XCTUnwrap(sent.map(\.0).last { self.type($0) == "appearance" })
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    XCTAssertEqual(object["teSteadyLamp"] as? Bool, true)
    page.discard()
  }
  func testPendingReplacementKeepsPriorDeadlineUntilNewReport() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var now: UInt64 = 1_000, timers: [(UInt64, @MainActor () -> Void)] = []
    page.verificationNoWindowClock = { now }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failure in XCTFail("Unexpected no-window controller failure: \(failure)") }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let initial = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(initial, type: "rendered", sequence: 2), source: source)
    XCTAssertGreaterThanOrEqual(sent.count, 2)
    let showTick = sent[1].0; sent[1].1(.accepted)
    page.verificationReceive(try reply(showTick, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
    let prior = try XCTUnwrap(timers.last(where: { $0.0 == 500 })).1
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertGreaterThanOrEqual(sent.count, 3); let replacement = sent[2].0; sent[2].1(.accepted)
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertEqual(sent.count, 3)
    now = 1_500; prior()
    XCTAssertGreaterThanOrEqual(sent.count, 4, "The previously admitted deadline must still fire")
    let tick = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[3].0.utf8)) as? [String: Any])
    XCTAssertEqual(tick["type"] as? String, "tick")
    page.verificationReceive(try reply(replacement, type: "rendered", sequence: 4), source: source)
    sent[3].1(.accepted)
    XCTAssertGreaterThanOrEqual(sent.count, 5)
    let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[4].0.utf8)) as? [String: Any])
    XCTAssertEqual(appearance["type"] as? String, "appearance")
    XCTAssertNil(page.window); page.discard()
  }
  func testAppearanceInFlightDoesNotAssumePriorDeadlineIsInvalid() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var now: UInt64 = 1_000, timers: [(UInt64, @MainActor () -> Void)] = []
    page.verificationNoWindowClock = { now }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failure in XCTFail("Unexpected no-window controller failure: \(failure)") }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let display = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(display, type: "rendered", sequence: 2), source: source)
    let showTick = try XCTUnwrap(sent.dropFirst().first).0; sent[1].1(.accepted)
    page.verificationReceive(try reply(showTick, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
    let prior = try XCTUnwrap(timers.last(where: { $0.0 == 500 })).1
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertGreaterThanOrEqual(sent.count, 3)
    now = 1_500; prior() // The appearance is still in flight.
    sent[2].1(.accepted) // Superseded appearance cannot retag its late callback.
    XCTAssertGreaterThanOrEqual(sent.count, 4)
    sent[3].1(.accepted) // The queued shell precedes the tick.
    XCTAssertGreaterThanOrEqual(sent.count, 5)
    let tick = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[4].0.utf8)) as? [String: Any])
    XCTAssertEqual(tick["type"] as? String, "tick", "The previously admitted deadline remains live")
    XCTAssertNil(page.window); page.discard()
  }
  func testContinuousDisplayReplacementsCannotStarveDeferredAppearance() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let count = timers.count
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertEqual(timers.count, count + 1, "The first deferred appearance starts a bounded wait")
    let appearanceTimeout = try XCTUnwrap(timers.last).1
    for _ in 0..<4 { page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket)) }
    XCTAssertEqual(sent.count, 1, "Replacement displays remain ordered behind the active send")
    appearanceTimeout()
    // Recovery contract: the wait is bounded, but its end applies the appearance behind the pending display instead of
    // failing and rebuilding a page that is only busy.
    XCTAssertEqual(failures, [], "Continuous replacements never fail the page")
    XCTAssertFalse(page.bridge.disposed)
    sent[0].1(.accepted)
    XCTAssertEqual(sent.count, 2); XCTAssertEqual(type(sent[1].0), "display", "Only the latest replacement is delivered")
    sent[1].1(.accepted)
    XCTAssertEqual(sent.count, 3)
    let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[2].0.utf8)) as? [String: Any])
    XCTAssertEqual(appearance["type"] as? String, "appearance"); XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
    XCTAssertNil(page.window); page.discard()
  }
  /// G3-97: the display receipt can clear without a rendered, nextDeadline or visibility event (here a refused
  /// replacement display is abandoned). The appearance wait then re-checks once and publishes instead of failing.
  func testAppearanceWaitTimeoutPublishesWhenDisplayClearedWithoutRetryHook() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertEqual(sent.count, 1); sent[0].1(.accepted) // WebKit completion; the rendered receipt never comes.
    let count = timers.count
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertEqual(sent.count, 1, "Appearance waits for the pending display receipt")
    XCTAssertEqual(timers.count, count + 1, "The deferred appearance starts a bounded wait")
    let appearanceTimeout = try XCTUnwrap(timers.last).1
    page.verificationRefuseSubmissions = 1
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertFalse(page.bridge.hasPendingDisplay, "The abandoned replacement clears the display receipt without a retry hook")
    XCTAssertEqual(sent.count, 1)
    let armed = timers.count
    appearanceTimeout()
    XCTAssertEqual(failures, [], "A sendable state at the timeout must not fail the page")
    XCTAssertFalse(page.bridge.disposed, "The page is not torn down and rebuilt")
    XCTAssertEqual(timers.count, armed + 1, "The republished appearance re-arms one bounded wait")
    XCTAssertEqual(sent.count, 2)
    let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[1].0.utf8)) as? [String: Any])
    XCTAssertEqual(appearance["type"] as? String, "appearance"); XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
    sent[1].1(.accepted)
    var index = 2
    while index < sent.count { sent[index].1(.accepted); index += 1 }
    XCTAssertEqual(failures, [])
    XCTAssertFalse(page.bridge.disposed); XCTAssertNil(page.window); page.discard()
  }
  /// G3-97 under the recovery contract: a republished appearance that is still not acknowledged is published again at
  /// the next timeout; no number of timeouts fails the page (only `CockpitPageHealth` can end a silent one).
  func testAppearanceWaitNeverFailsThePageHoweverOftenItTimesOut() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    let firstTimeout = try XCTUnwrap(timers.last).1
    page.verificationRefuseSubmissions = 1
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertFalse(page.bridge.hasPendingDisplay)
    let armed = timers.count
    firstTimeout() // Sendable: republished, but it queues behind the first display, which never completes.
    XCTAssertEqual(failures, [])
    XCTAssertEqual(timers.count, armed + 1)
    let secondTimeout = try XCTUnwrap(timers.last).1
    secondTimeout()
    XCTAssertEqual(failures, [], "The second wait publishes again instead of failing")
    XCTAssertFalse(page.bridge.disposed)
    XCTAssertEqual(timers.count, armed + 2, "Each wait stays bounded: one more period is armed")
    XCTAssertNil(page.window); page.discard()
  }
  /// Recovery contract (replaces #959's four extensions and its ceiling): a display receipt that stays pending holds an
  /// appearance back for one wait, then the appearance goes out behind it, uncorrelated, and the page is kept.
  func testAppearanceWaitTimeoutAppliesTheAppearanceBehindAPendingDisplay() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    sent[0].1(.accepted)
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    let timeout = try XCTUnwrap(timers.last).1
    XCTAssertTrue(page.bridge.hasPendingDisplay)
    timeout()
    XCTAssertEqual(failures, [], "A display receipt that stays pending no longer fails the page")
    XCTAssertFalse(page.bridge.disposed)
    XCTAssertEqual(sent.count, 2, "The appearance goes out behind the pending display")
    let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[1].0.utf8)) as? [String: Any])
    XCTAssertEqual(appearance["type"] as? String, "appearance"); XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
    XCTAssertTrue(page.bridge.hasPendingDisplay, "The pending display keeps its own receipt and deadline correlation")
    sent[1].1(.accepted)
    XCTAssertEqual(sent.count, 3); XCTAssertEqual(type(sent[2].0), "shell"); sent[2].1(.accepted)
    XCTAssertEqual(failures, []); XCTAssertNil(page.window); page.discard()
  }
  /// G3-116 (build 14f): a page open for minutes gets an engine reply about every second and each render takes about a
  /// second, so at any moment a newer display is usually pending. The appearance wait then timed out on a page that
  /// was rendered, visible and working (`ready=true visible=true rendered=true displayPending=true`), failed it and
  /// rebuilt it three times (the flicker), then showed the unavailable notice. A page that made progress during the
  /// wait keeps waiting, and the appearance goes out with the next rendered receipt.
  func testAppearanceWaitKeepsABusyRenderedPageWhoseDisplayIsStillPending() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    // The page has been open for a while: a display rendered, its show tick reported a deadline.
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let first = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(first, type: "rendered", sequence: 2), source: source)
    XCTAssertEqual(sent.count, 2); let showTick = sent[1].0; sent[1].1(.accepted)
    page.verificationReceive(try reply(showTick, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
    // The next engine reply is on its way to the page when an appearance change arrives.
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertEqual(sent.count, 3)
    let count = timers.count
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertEqual(timers.count, count + 1, "The deferred appearance starts a bounded wait")
    XCTAssertEqual(sent.count, 3, "Appearance waits for the pending display receipt")
    let appearanceTimeout = try XCTUnwrap(timers.last).1
    // During the wait the page works through its queue: that display completes and a newer reply replaces it, so
    // a display is pending again when the wait ends.
    sent[2].1(.accepted)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertEqual(sent.count, 4); let latest = sent[3].0
    XCTAssertTrue(page.bridge.hasPendingDisplay)
    let armed = timers.count
    appearanceTimeout()
    XCTAssertEqual(failures, [], "A rendered, visible page that made progress is not failed and rebuilt")
    XCTAssertFalse(page.bridge.disposed)
    XCTAssertEqual(timers.count, armed + 1, "The appearance goes out behind the pending display; one bounded period is armed for its acknowledgement")
    // The latest display renders; the deferred appearance goes out with that receipt.
    sent[3].1(.accepted)
    page.verificationReceive(try reply(latest, type: "rendered", sequence: 4), source: source)
    let appearanceIndex = try XCTUnwrap(sent.firstIndex { message in
      (try? JSONSerialization.jsonObject(with: Data(message.0.utf8)) as? [String: Any])?["type"] as? String == "appearance"
    }, "The appearance is published once the display receipt clears")
    let appearance = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[appearanceIndex].0.utf8)) as? [String: Any])
    XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
    var index = appearanceIndex
    while index < sent.count { sent[index].1(.accepted); index += 1 }
    XCTAssertEqual(failures, [])
    XCTAssertFalse(page.bridge.disposed); XCTAssertNil(page.window); page.discard()
  }
  /// glm-959-1: replies that arrive every 900 ms forever, each replacing the last before it renders, must not hold
  /// an appearance change back indefinitely. Under the recovery contract it is applied after one wait (2 s), well inside
  /// the old 10 s ceiling, with its shell, and the progressing page is never failed or rebuilt.
  func testAppearanceAppliesWithinCeilingWhileDisplaysKeepReplacingEachOther() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var now: UInt64 = 1_000, nextTimer = 0, timers: [Int: (due: UInt64, fire: @MainActor () -> Void)] = [:]
    var failures: [CockpitWindowFailure] = [], pageSequence = 1, handled = 0
    page.verificationNoWindowClock = { now }
    page.verificationNoWindowArm = { delay, fire in
      let id = nextTimer; nextTimer += 1; timers[id] = (now + delay, fire); return { timers[id] = nil }
    }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    func type(_ raw: String) -> String? {
      (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])?["type"] as? String
    }
    // The page completes every call at once; it answers ticks with no deadline and renders nothing in time.
    func pump() throws {
      while handled < sent.count {
        let (raw, complete) = sent[handled]; handled += 1
        complete(.accepted)
        if type(raw) == "tick" {
          pageSequence += 1
          page.verificationReceive(try reply(raw, type: "nextDeadline", sequence: pageSequence, extra: ["deadlineUnixMs": NSNull()]), source: source)
        }
      }
    }
    func advance(to time: UInt64) {
      while let next = timers.filter({ $0.value.due <= time }).min(by: { $0.value.due < $1.value.due }) {
        now = next.value.due; timers[next.key] = nil; next.value.fire()
      }
      now = time
    }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let first = try XCTUnwrap(sent.first).0
    try pump()
    pageSequence += 1
    page.verificationReceive(try reply(first, type: "rendered", sequence: pageSequence), source: source)
    try pump()
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket)); try pump()
    let start = now
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    XCTAssertFalse(sent.contains { type($0.0) == "appearance" }, "Deferred behind the pending display")
    var appliedAt: UInt64?
    while now < start + 20_000, appliedAt == nil {
      advance(to: now + 900)
      try pump()
      if sent.contains(where: { type($0.0) == "appearance" }) { appliedAt = now; break }
      page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket)); try pump()
      XCTAssertTrue(page.bridge.hasPendingDisplay)
    }
    let applied = try XCTUnwrap(appliedAt, "The appearance change is applied despite endless replacements")
    XCTAssertLessThanOrEqual(applied - start, 2_900, "Applied after one 2 s wait (plus one 900 ms step)")
    let appearance = try XCTUnwrap(sent.first { type($0.0) == "appearance" }).0
    XCTAssertEqual((try JSONSerialization.jsonObject(with: Data(appearance.utf8)) as? [String: Any])?["locale"] as? String, "zh-CN")
    XCTAssertTrue(sent.contains { type($0.0) == "shell" }, "The shell goes with it")
    // Updates continue afterwards with no failure and no rebuild.
    for _ in 0..<12 {
      advance(to: now + 900); try pump()
      page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket)); try pump()
    }
    XCTAssertEqual(failures, [], "A progressing page is never failed or rebuilt")
    XCTAssertFalse(page.bridge.disposed); XCTAssertNil(page.window); page.discard()
  }
  func testQueuedAppearanceSupersededByDeadlineIsResentAfterTick() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var now: UInt64 = 1_000, timers: [(UInt64, @MainActor () -> Void)] = []
    page.verificationNoWindowClock = { now }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failure in XCTFail("Unexpected no-window controller failure: \(failure)") }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let display = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(display, type: "rendered", sequence: 2), source: source)
    let showTick = sent[1].0; sent[1].1(.accepted)
    page.verificationReceive(try reply(showTick, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": "1500"]), source: source)
    let prior = try XCTUnwrap(timers.last(where: { $0.0 == 500 })).1
    page.updateAppearance(.init(theme: .night, locale: .en, profile: .full))
    sent[2].1(.accepted) // First appearance completes; its shell is now blocked.
    XCTAssertGreaterThanOrEqual(sent.count, 4)
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    now = 1_500; prior() // Tick supersedes the queued, not-yet-delivered appearance.
    sent[3].1(.accepted) // Release the previous shell; stale appearance is skipped.
    XCTAssertGreaterThanOrEqual(sent.count, 5)
    sent[4].1(.accepted) // Its already-queued shell still precedes the tick.
    XCTAssertGreaterThanOrEqual(sent.count, 6)
    let tick = sent[5].0; sent[5].1(.accepted)
    page.verificationReceive(try reply(tick, type: "nextDeadline", sequence: 4, extra: ["deadlineUnixMs": "2000"]), source: source)
    XCTAssertGreaterThanOrEqual(sent.count, 7, "Latest appearance must be retried after the correlated tick")
    let latest = sent[6].0
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(latest.utf8)) as? [String: Any])
    XCTAssertEqual(object["type"] as? String, "appearance"); XCTAssertEqual(object["locale"] as? String, "zh-CN")
    sent[6].1(.accepted)
    page.verificationReceive(try reply(latest, type: "nextDeadline", sequence: 5, extra: ["deadlineUnixMs": NSNull()]), source: source)
    XCTAssertNil(page.window); page.discard()
  }
  func testEarlyDisplayDeadlineThenActionBeforeRenderedDoesNotClosePage() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var failures: [CockpitWindowFailure] = [], intents: [CockpitIntent] = [], delays: [UInt64] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { delay, _ in delays.append(delay); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }; page.onIntent = { intents.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let previous = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(previous, type: "rendered", sequence: 2), source: source)
    let showTick = try XCTUnwrap(sent.dropFirst().first).0; sent[1].1(.accepted)
    page.verificationReceive(try reply(showTick, type: "nextDeadline", sequence: 3, extra: ["deadlineUnixMs": NSNull()]), source: source)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    XCTAssertGreaterThanOrEqual(sent.count, 3); let current = sent[2].0; sent[2].1(.accepted)
    page.verificationReceive(try reply(current, type: "nextDeadline", sequence: 5, extra: ["deadlineUnixMs": "1500"]), source: source)
    let action = try reply(current, type: "action", sequence: 6, extra: ["action": "scopeSelect", "key": "all", "requestId": UUID().uuidString])
    page.verificationReceive(action, source: source)
    page.verificationReceive(try reply(current, type: "rendered", sequence: 4), source: source)
    XCTAssertEqual(intents, [.scopeSelect("all")]); XCTAssertTrue(failures.isEmpty)
    XCTAssertTrue(delays.contains(500), "The valid delayed rendered receipt releases its deadline")
    XCTAssertFalse(page.bridge.disposed); XCTAssertNil(page.window); page.discard()
  }
  /// D136: the favourite model ids go to the page in `load`, and a long-press comes back as an intent.
  func testPinnedModelsAreRestoredInLoadAndComeBackAsAnIntent() throws {
    let shell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
    let page = try page(); var intents: [CockpitIntent] = [], failures: [CockpitWindowFailure] = []
    page.onIntent = { intents.append($0) }; page.onFailure = { failures.append($0) }
    page.setPinnedModels(["model-a"]); page.verificationNoWindowShell = shell
    let load = try page.bridge.load(.init(theme: .night, locale: .en, profile: .full), shell: shell)
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
    XCTAssertEqual(object["pinnedModels"] as? [String], ["model-a"])
    _ = try page.bridge.accept(reply(load, type: "ready", sequence: 1), source: source)
    try page.verificationConfirmVisible()
    page.verificationReceive(try reply(load, type: "action", sequence: 2, extra: ["action": "pinnedModels", "ids": ["model-b", "model-a"], "requestId": UUID().uuidString]), source: source)
    XCTAssertEqual(intents, [.pinnedModels(["model-b", "model-a"])]); XCTAssertTrue(failures.isEmpty)
    page.discard()
  }
  /// G3-56: the acknowledged caution identities go to the page in `load`, and a press comes back as an intent.
  func testAcknowledgedCautionsAreRestoredInLoadAndComeBackAsAnIntent() throws {
    let ids = [#"["0000000000000001","session:18000:main:main","red"]"#], pressed = ids + [#"["0000000000000001","session:604800:main:main","amber"]"#]
    let shell = CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall)
    let plain = try page()
    let bare = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(plain.bridge.load(.init(theme: .night, locale: .en, profile: .full), shell: shell).utf8)) as? [String: Any])
    XCTAssertNil(bare["ackedCautions"], "Nothing remembered: the load message is unchanged"); plain.discard()
    let page = try page(); var intents: [CockpitIntent] = [], failures: [CockpitWindowFailure] = []
    page.onIntent = { intents.append($0) }; page.onFailure = { failures.append($0) }
    page.setAckedCautions(ids); page.verificationNoWindowShell = shell
    let load = try page.bridge.load(.init(theme: .night, locale: .en, profile: .full), shell: shell)
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
    XCTAssertEqual(object["ackedCautions"] as? [String], ids)
    _ = try page.bridge.accept(reply(load, type: "ready", sequence: 1), source: source)
    try page.verificationConfirmVisible()
    page.verificationReceive(try reply(load, type: "action", sequence: 2, extra: ["action": "cautionAck", "ids": pressed, "requestId": UUID().uuidString]), source: source)
    XCTAssertEqual(intents, [.cautionAck(pressed)]); XCTAssertTrue(failures.isEmpty)
    page.discard()
  }
  /// Recovery contract: deadlines that keep expiring in transit throttle the tick stream to one a second; the page stays.
  func testNonconvergingPastDeadlinesAreThrottledWithoutFailingThePage() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    var timers: [(UInt64, @MainActor () -> Void)] = [], failures: [CockpitWindowFailure] = []
    page.verificationNoWindowClock = { 10_000 }
    page.verificationNoWindowArm = { delay, fire in timers.append((delay, fire)); return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    page.onFailure = { failures.append($0) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let display = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.verificationReceive(try reply(display, type: "rendered", sequence: 2), source: source)
    for value in 1...CockpitDeadlineDriver.maximumImmediateAdvances {
      let current = try XCTUnwrap(sent.last); current.1(.accepted)
      page.verificationReceive(try reply(current.0, type: "nextDeadline", sequence: value + 2, extra: ["deadlineUnixMs": String(value)]), source: source)
      let fire = try XCTUnwrap(timers.last(where: { $0.0 == 0 })).1
      fire()
      XCTAssertTrue(failures.isEmpty, "Every earlier advancing expiry must tick")
    }
    let last = try XCTUnwrap(sent.last); last.1(.accepted)
    page.verificationReceive(try reply(last.0, type: "nextDeadline", sequence: CockpitDeadlineDriver.maximumImmediateAdvances + 3, extra: ["deadlineUnixMs": String(CockpitDeadlineDriver.maximumImmediateAdvances + 1)]), source: source)
    XCTAssertEqual(failures, [], "A slow stream of past deadlines is not a broken page")
    XCTAssertFalse(page.bridge.disposed)
    let throttled = try XCTUnwrap(timers.last)
    XCTAssertEqual(throttled.0, CockpitDeadlineDriver.throttledDelay, "The next past deadline waits a second")
    let before = sent.count
    throttled.1()
    XCTAssertEqual(sent.count, before + 1, "and still ticks")
    XCTAssertEqual(type(sent[before].0), "tick")
    XCTAssertNil(page.window); page.discard()
  }
  func testDeferredAppearanceCannotCrossHideAndNewGeneration() throws {
    let page = try page(); var sent: [(String, (CockpitDeliveryResult) -> Void)] = []
    page.verificationNoWindowClock = { 1_000 }
    page.verificationNoWindowArm = { _, _ in return {} }
    page.verificationNoWindowDelivery = { raw, complete in sent.append((raw, complete)) }
    try prepare(page)
    page.display(try fixture(), ticket: try XCTUnwrap(page.queryTicket))
    let old = try XCTUnwrap(sent.first).0; sent[0].1(.accepted)
    page.updateAppearance(.init(theme: .night, locale: .zhCN, profile: .full))
    try page.verificationHideWithoutWindow()
    let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic-next", generation: 2)
    let clear = try page.bridge.clear(adopting: next)
    page.verificationReceive(try reply(clear, type: "cleared", sequence: 2), source: source)
    page.verificationReceive(try reply(old, type: "rendered", sequence: 3), source: source)
    XCTAssertEqual(sent.count, 1, "Old render acknowledgement cannot release deferred appearance")
    XCTAssertNil(page.window); page.discard()
  }
}
#endif
