// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import XCTest

@testable import ModelPlanCockpitWeb

/// A Glance page that acknowledges like the real page: ready on load, rendered on display, cleared on clear.
@MainActor final class GlancePageProbe: CockpitGlancePage {
  let state: CockpitBridgeState
  let view = NSView()
  var onReady: (() -> Void)?, onRendered: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { state.queryTicket }
  var takesEscape: Bool { shown }
  var shown = false, offersDeck = false, displays = 0, privateVisible = false, loads = 0, discarded = false
  var presents: [Bool] = []
  var scopes: [String] = []
  var appearances: [CockpitAppearance] = []
  var news: [[CockpitNewsItem]] = []
  var renderOnDisplay = true
  private var sequence = 0
  init(_ context: CockpitEngineContext) {
    state = CockpitBridgeState(context: context)
    state.admitsGlanceActions = true
  }
  func ack(_ raw: String, _ type: String) {
    var value = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
    for key in ["shell", "appearance", "redBelow", "yellowBelow", "showUsedPercent", "showAllModels", "data", "offersDeck",
                "visible", "occluded", "key"] { value[key] = nil }
    if type == "ready" { value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"] }
    value["type"] = type
    sequence += 1
    value["sequence"] = String(sequence)
    _ = try? state.accept(String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self),
                          source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  /// The page asks for an action, as bridge.ts posts it (the page must be shown and key).
  func act(_ action: String, key: String? = nil) throws -> CockpitReceipt {
    var value: [String: Any] = ["version": 2, "pageId": state.pageID.uuidString, "requestId": UUID().uuidString,
      "sessionId": state.context.sessionID.uuidString, "storeEpoch": state.context.storeEpoch,
      "generation": String(state.context.generation), "viewRevision": String(state.viewRevision), "type": "action", "action": action]
    if let key { value["key"] = key }
    sequence += 1
    value["sequence"] = String(sequence)
    return try state.accept(String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self),
                            source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
  }
  func load() {
    loads += 1
    guard loads == 1 else { return }
    ack(try! state.load(.init(theme: .night, locale: .en, profile: .full, skin: .teSilver),
                        shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)), "ready")
    onReady?()
  }
  func present(_ shown: Bool, offersDeck: Bool) {
    presents.append(shown)
    let was = self.shown
    self.shown = shown; self.offersDeck = offersDeck
    if state.ready, !state.blocked { _ = try? state.setVisibility(.init(visible: shown, occluded: !shown, key: shown)) }
    if !shown, was { privateVisible = false }
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
    guard shown, ticket == queryTicket, let raw = try? state.display(data, ticket: ticket) else { return }
    displays += 1
    privateVisible = true
    ack(raw, "rendered")
    if renderOnDisplay { onRendered?() }
  }
  func updateAppearance(_ appearance: CockpitAppearance) { appearances.append(appearance) }
  func updateScope(_ key: String) { scopes.append(key) }
  func updateRange(_ value: CockpitRange) {}
  func setNews(_ items: [CockpitNewsItem]) { news.append(items) }
  func setSeen(_ ids: [String]) {}
  func setDetected(_ tools: [CockpitDetectedTool], idle: Bool) {}
  func clearPrivateViews(adopting: CockpitEngineContext?) async {
    privateVisible = false
    guard let raw = try? state.clear(adopting: adopting) else { discard(); return }
    ack(raw, "cleared")
  }
  func discard() {
    privateVisible = false; discarded = true
    state.dispose()
    onClosed?()
  }
}

@MainActor private final class GlanceClearProbe: EngineClientEventConsumer {
  var clears = 0, glanceVisibleAtClear: Bool?
  weak var glance: GlancePageProbe?
  func consume(_ event: EngineClientEvent) {
    if case .clearPrivateViews = event { clears += 1; glanceVisibleAtClear = glance?.privateVisible }
  }
}

/// D695 / F01: the TE Glance page is fed by the Deck's coordinator: the last reply at the open, the Deck's replies
/// while it shows, its own query while the Deck is closed, and every privacy clear before the consumer acknowledges.
final class CoordinatorGlanceTests: XCTestCase {
  private func fixture() throws -> WireCockpitData {
    try JSONDecoder().decode(WireCockpitData.self, from: Data(contentsOf: XCTUnwrap(
      Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures"))))
  }
  private func reply(_ data: WireCockpitData, _ delivery: EngineDeliveryContext) throws -> EngineClientEvent {
    .response(requestID: .string("glance"), .cockpit(.init(envelope: try WireEnvelope(sessionId: delivery.sessionID,
      storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: data), delivery: delivery)))
  }
  @MainActor private func requests(_ client: HeldClient, _ n: Int, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<200 {
      if await client.requests == n { return }
      try? await Task.sleep(for: .milliseconds(5))
    }
    let seen = await client.requests
    XCTAssertEqual(seen, n, "cockpit queries", file: file, line: line)
  }
  private func delivery(_ generation: UInt64 = 3) -> EngineDeliveryContext {
    EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                          floor: .init(storeEpoch: "synthetic", generation: generation), revision: 2)
  }

  @MainActor func testEarlyGlanceGetsItsFirstReplyWhenTheEngineConnects() async throws {
    var glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    let client = HeldClient()
    coordinator.bind(client: client)
    coordinator.glanceEnabled = true

    coordinator.showGlance(offersDeck: true) {}
    XCTAssertTrue(coordinator.glancePresented, "a visible panel stays requested before the first context")
    XCTAssertNil(glance)
    await requests(client, 0)

    let context = delivery()
    await coordinator.consume(.clearPrivateViews(.init(revision: 1, reason: .generationAdvanced, previous: nil, nextFloor: context.floor)))
    await coordinator.consume(.context(context))
    let page = try XCTUnwrap(glance)
    XCTAssertEqual(page.presents, [true])
    XCTAssertTrue(page.offersDeck)
    await requests(client, 1)
    await coordinator.consume(try reply(try fixture(), context))
    XCTAssertEqual(page.displays, 1)
    await client.complete()
    await coordinator.shutdown()
    await client.stop()
  }

  /// The Glance page's theme is the plate's finish, not the Deck's theme (v1 pins the Deck to night): at the prewarmed load,
  /// at a reopen after macOS switched while Glance was hidden, on a settings change, and after macOS switched while it is open.
  /// The Deck's appearance itself is never changed.
  @MainActor func testGlanceThemeIsTheAppsPlateFinishAtLoadReopenSettingsChangeAndSystemSwitch() async throws {
    var glances: [GlancePageProbe] = []
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glances.append(page); return page }
    var plate = CockpitAppearance.Theme.day
    coordinator.glanceTheme = { plate }
    let client = HeldClient(); coordinator.bind(client: client)
    let deck = CockpitAppearance(theme: .night, locale: .en, profile: .full, skin: .teSilver)
    coordinator.updateAppearance(deck)
    coordinator.glanceEnabled = true
    await coordinator.consume(.context(delivery()))
    let glance = try XCTUnwrap(glances.first)
    XCTAssertEqual(glance.appearances.map(\.theme), [.day], "the prewarmed page starts on the plate's finish: silver is day")
    XCTAssertEqual(glance.appearances.first, deck.withTheme(.day), "only the theme differs from the Deck's appearance")

    plate = .night
    coordinator.showGlance(offersDeck: false) {}
    XCTAssertEqual(glance.appearances.last?.theme, .night, "macOS switched while Glance was hidden: the reopen reads the plate again")
    coordinator.showGlance(offersDeck: false) {}
    XCTAssertEqual(glance.appearances.count, 2, "an unchanged theme is not sent again")

    plate = .day
    coordinator.updateAppearance(deck.withTheme(.night))
    XCTAssertEqual(glance.appearances.last?.theme, .day, "a settings change reaches the open page with the plate's theme")
    plate = .night
    coordinator.refreshGlanceTheme()
    XCTAssertEqual(glance.appearances.last?.theme, .night, "macOS switched while Glance is open")
    let sent = glance.appearances.count
    coordinator.refreshGlanceTheme()
    XCTAssertEqual(glance.appearances.count, sent, "nothing changed, nothing sent")
    await client.complete()
    await coordinator.shutdown(); await client.stop()
  }

  /// Without a plate (no theme source) the Glance page gets the appearance as the Deck does.
  @MainActor func testGlancePageKeepsTheDecksAppearanceWithoutAThemeSource() async throws {
    var glances: [GlancePageProbe] = []
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glances.append(page); return page }
    let client = HeldClient(); coordinator.bind(client: client)
    let deck = CockpitAppearance(theme: .night, locale: .en, profile: .full, skin: .teSilver)
    coordinator.updateAppearance(deck)
    coordinator.glanceEnabled = true
    await coordinator.consume(.context(delivery()))
    let glance = try XCTUnwrap(glances.first)
    coordinator.refreshGlanceTheme()
    XCTAssertEqual(glance.appearances, [deck])
    await coordinator.shutdown(); await client.stop()
  }

  /// Readers off at one generation while only Glance shows: the refusal empties it and announces nothing.
  @MainActor func testD879RefusedQueryWithNoToolAllowedClearsGlanceAndKeepsAll() async throws {
    var glance: GlancePageProbe?, unavailable: [CockpitUnavailableReason] = []
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    coordinator.onUnavailable = { unavailable.append($0) }
    let client = HeldClient(), context = delivery()
    coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    await coordinator.consume(.context(context))
    let page = try XCTUnwrap(glance)
    coordinator.showGlance(offersDeck: true) {}
    await requests(client, 1)
    let data = try fixture()
    await coordinator.consume(try reply(data, context))
    await client.complete(); await coordinator.joinCurrentQueryForVerification()
    XCTAssertTrue(page.privateVisible)
    let member = try XCTUnwrap(CockpitMemberScopes.keys(data).first { $0 != "all" })
    coordinator.selectScope(member)
    XCTAssertEqual(coordinator.selectedScope, member)
    XCTAssertEqual(page.scopes.last, "all")
    let scopeUpdatesBeforeClear = page.scopes.count
    coordinator.refresh()
    await requests(client, 2)
    try await client.fail(code: WireErrorCode.consentRejected, context)
    await coordinator.joinCurrentQueryForVerification()
    XCTAssertFalse(page.privateVisible, "no number outlives the refusal")
    XCTAssertEqual(coordinator.selectedScope, member)
    XCTAssertEqual(Array(page.scopes.dropFirst(scopeUpdatesBeforeClear)), ["all"])
    XCTAssertFalse(page.discarded); XCTAssertEqual(unavailable, [])
    await coordinator.shutdown()
    await client.stop()
  }

  @MainActor func testEarlyGlanceClosedBeforeConnectingStaysHidden() async throws {
    var glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    let client = HeldClient()
    coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    coordinator.showGlance(offersDeck: false) {}
    XCTAssertTrue(coordinator.glancePresented)
    coordinator.hideGlance()
    await coordinator.consume(.context(delivery()))
    XCTAssertEqual(try XCTUnwrap(glance).presents, [])
    await requests(client, 0)
    await coordinator.shutdown()
    await client.stop()
  }

  @MainActor func testGlanceGetsTheSharedNewsClockBeforeLoadAndWhenItChanges() async throws {
    var glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    let retired = CockpitNewsItem(id: "published-reset", status: .announced, until: nil)
    coordinator.newsItems = [retired]
    coordinator.glanceEnabled = true
    await coordinator.consume(.context(delivery()))
    let page = try XCTUnwrap(glance)
    XCTAssertEqual(page.news, [[retired]])
    let live = CockpitNewsItem(id: "published-reset", status: .announced, until: Date().addingTimeInterval(600))
    coordinator.newsItems = [live]
    coordinator.newsItems = [retired]
    XCTAssertEqual(page.news, [[retired], [live], [retired]])
    await coordinator.shutdown()
  }

  @MainActor func testD695F01AShownGlanceIsFedByItsOwnQueryWhileTheDeckIsClosedAndEmptiesWhenHidden() async throws {
    var glances: [GlancePageProbe] = []
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glances.append(page); return page }
    var changed = 0
    coordinator.onGlancePageChanged = { _ in changed += 1 }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    XCTAssertTrue(glances.isEmpty, "no page before the engine's first context")
    let delivery = delivery()
    await coordinator.consume(.context(delivery))
    let glance = try XCTUnwrap(glances.first)
    XCTAssertEqual(glance.loads, 1, "the Glance page is loaded ahead of the first open")
    XCTAssertEqual(changed, 1)
    XCTAssertFalse(coordinator.presented, "the Deck stays closed")

    var drawn = 0
    coordinator.showGlance(offersDeck: false) { drawn += 1 }
    XCTAssertEqual(glance.presents, [true])
    // macrevb-1756-2: nothing cached yet, so the open keeps waiting (the window's cap ends it) for the first reply.
    XCTAssertEqual(drawn, 0, "with an empty cache the reveal waits for the first reply's draw")
    await requests(client, 1)
    XCTAssertEqual(drawn, 0, "still waiting while the engine has not answered")
    await coordinator.consume(try reply(try fixture(), delivery))
    XCTAssertEqual(glance.displays, 1, "the Glance query's reply is drawn on Glance")
    XCTAssertEqual(drawn, 1, "the first reply inside the wait is drawn, then Glance grows")
    XCTAssertTrue(glance.privateVisible)
    await client.complete()
    for _ in 0..<50 { await Task.yield() }

    coordinator.hideGlance()
    XCTAssertEqual(glance.presents, [true, false])
    XCTAssertFalse(glance.privateVisible, "a hidden Glance keeps nothing")
    // The next open shows the last reply and grows only once it is drawn.
    glance.renderOnDisplay = false
    coordinator.showGlance(offersDeck: true) { drawn += 1 }
    XCTAssertEqual(glance.displays, 2, "the last reply for this delivery, at once")
    XCTAssertEqual(drawn, 1, "the open waits for the page's rendered receipt")
    glance.onRendered?()
    XCTAssertEqual(drawn, 2)
    XCTAssertTrue(glance.offersDeck)
    await requests(client, 2)
    await client.complete()
    coordinator.glanceEnabled = false
    XCTAssertTrue(glance.discarded, "a skin without Glance has no Glance page")
    XCTAssertNil(coordinator.glancePage)
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testD695F01TheDecksRepliesReachAShownGlanceAndNeverAHiddenOne() async throws {
    var deck: PageProbe?, glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { let page = PageProbe($0); deck = page; return page }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    let delivery = delivery()
    await coordinator.consume(.context(delivery))
    coordinator.open()
    await requests(client, 1)
    let event = try reply(try fixture(), delivery)
    await coordinator.consume(event)
    XCTAssertEqual(try XCTUnwrap(deck).displays, 1)
    XCTAssertEqual(try XCTUnwrap(glance).displays, 0, "a hidden Glance draws nothing")
    coordinator.showGlance(offersDeck: true) {}
    XCTAssertEqual(glance?.displays, 1, "the open draws the last reply")
    await client.complete()
    coordinator.refresh()
    await requests(client, 2)
    await coordinator.consume(event)
    XCTAssertEqual(deck?.displays, 2)
    XCTAssertEqual(glance?.displays, 2, "the Deck's query feeds the shown Glance too")
    await client.complete()
    await coordinator.shutdown(); await client.stop()
  }

  @MainActor func testD695F01APrivacyClearEmptiesGlanceBeforeTheConsumerAcknowledgesAndAStaleReplyStaysOut() async throws {
    let downstream = GlanceClearProbe()
    var glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator(downstream: downstream) { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; downstream.glance = page; return page }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    let delivery = delivery()
    await coordinator.consume(.context(delivery))
    coordinator.showGlance(offersDeck: false) {}
    await requests(client, 1)
    let event = try reply(try fixture(), delivery)
    await coordinator.consume(event)
    XCTAssertEqual(glance?.privateVisible, true)
    await coordinator.consume(.clearPrivateViews(.init(revision: 3, reason: .generationAdvanced, previous: delivery, nextFloor: nil)))
    XCTAssertEqual(downstream.clears, 1)
    XCTAssertEqual(downstream.glanceVisibleAtClear, false, "Glance was emptied before the clear was acknowledged")
    XCTAssertNil(glance?.queryTicket, "an unknown floor keeps the page blocked")
    await coordinator.consume(event)
    XCTAssertEqual(glance?.displays, 1, "the old reply cannot reach Glance after the clear")
    await client.complete()
    await coordinator.shutdown(); await client.stop()
  }

  /// The page's own entry actions reach the app; a scope press is the shared scope; plugin actions are refused.
  @MainActor func testD695F01GlanceActionsGoToTheAppAndAScopePressIsTheSharedScope() async throws {
    var glance: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let page = GlancePageProbe($0); glance = page; return page }
    var asked: [CockpitIntent] = []
    coordinator.onGlanceIntent = { asked.append($0) }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    let delivery = delivery()
    await coordinator.consume(.context(delivery))
    coordinator.showGlance(offersDeck: false) {}
    await requests(client, 1)
    let data = try fixture()
    await coordinator.consume(try reply(data, delivery))
    let page = try XCTUnwrap(glance)
    for action in ["glanceToDeck", "glanceEscape", "glanceDismiss", "retryReadings"] {
      guard case .action(let intent) = try page.act(action) else { return XCTFail(action) }
      page.onIntent?(intent)
    }
    XCTAssertEqual(asked, [.glanceToDeck, .glanceEscape, .glanceDismiss, .retryReadings])
    let member = try XCTUnwrap(CockpitMemberScopes.keys(data).first { $0 != "all" })
    XCTAssertThrowsError(try page.act("glanceOpenMember", key: "all"))
    XCTAssertThrowsError(try page.act("glanceOpenMember", key: "ffffffffffffffff"))
    guard case .action(let handoff) = try page.act("glanceOpenMember", key: member) else { return XCTFail("glanceOpenMember") }
    page.onIntent?(handoff)
    XCTAssertEqual(asked.last, .glanceOpenMember(member))
    XCTAssertEqual(coordinator.selectedScope, "all", "the entry router applies selection when it opens the Deck")
    guard case .action(let select) = try page.act("scopeSelect", key: member) else { return XCTFail("scopeSelect") }
    page.onIntent?(select)
    XCTAssertEqual(coordinator.selectedScope, member)
    XCTAssertEqual(page.scopes.last, "all", "D879: the Deck's selection is never sent to Glance, which shows every subscription")
    XCTAssertEqual(asked.count, 5, "the scope stays in the coordinator")
    await client.complete()
    await coordinator.shutdown(); await client.stop()
  }

  /// Only the Glance form's host takes the three Glance actions or sends `glance`; a Deck page that sent one is refused.
  @MainActor func testD695F01OnlyTheGlanceHostAdmitsGlanceActions() throws {
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let glance = GlancePageProbe(context)
    glance.load(); glance.present(true, offersDeck: false)
    XCTAssertNoThrow(try glance.state.glance(offersDeck: true))
    XCTAssertEqual(try glance.act("glanceDismiss"), .action(.glanceDismiss))
    let deck = GlancePageProbe(context)
    deck.state.admitsGlanceActions = false
    deck.load(); deck.present(true, offersDeck: false)
    XCTAssertThrowsError(try deck.state.glance(offersDeck: true))
    XCTAssertThrowsError(try deck.act("glanceToDeck"))
  }

  @MainActor func testGlanceCanHandOffAnIndexedMemberOnlyFromItsCurrentReply() async throws {
    let original = try fixture()
    var raw = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any])
    var projection = try XCTUnwrap(raw["projection"] as? [String: Any])
    var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
    let accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
    var fallback = try XCTUnwrap(accounts.first)
    fallback.removeValue(forKey: "subscriptionRef")
    fallback.removeValue(forKey: "accountLocator")
    rows[0]["accounts"] = [fallback, fallback]
    projection["rows"] = rows
    raw["projection"] = projection
    let data = try JSONDecoder().decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: raw))
    let member = "codex#saved_login_api#2"
    XCTAssertTrue(CockpitMemberScopes.keys(data).contains(member))

    var page: GlancePageProbe?
    let coordinator = EngineCockpitCoordinator { PageProbe($0) }
    coordinator.makeGlancePage = { let glance = GlancePageProbe($0); page = glance; return glance }
    coordinator.onGlanceIntent = { [weak coordinator] intent in
      if case .glanceOpenMember(let key) = intent { coordinator?.selectScope(key) }
    }
    let client = HeldClient(); coordinator.bind(client: client)
    coordinator.glanceEnabled = true
    let current = delivery()
    await coordinator.consume(.context(current))
    coordinator.showGlance(offersDeck: false) {}
    await requests(client, 1)
    await coordinator.consume(try reply(data, current))
    let glance = try XCTUnwrap(page)
    coordinator.selectScope(member)
    XCTAssertEqual(coordinator.selectedScope, "all", "an app request alone cannot use a positional identity")
    guard case .action(let intent) = try glance.act("glanceOpenMember", key: member) else { return XCTFail("glanceOpenMember") }
    glance.onIntent?(intent)
    XCTAssertEqual(coordinator.selectedScope, member)
    await coordinator.consume(try reply(original, current))
    XCTAssertEqual(coordinator.selectedScope, "all", "the index is retired on a new reply")
    XCTAssertThrowsError(try glance.act("glanceOpenMember", key: member))
    await client.complete()
    await coordinator.shutdown(); await client.stop()
  }
}

/// A Deck page that records the consent disclosures it was asked to open (macrevb-1756-1).
@MainActor final class ConsentDeckProbe: CockpitPageSurface {
  let state: CockpitBridgeState
  var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?
  var queryTicket: CockpitQueryTicket? { state.queryTicket }
  var reviewed: [String] = []
  var loaded = false
  init(_ context: CockpitEngineContext) { state = CockpitBridgeState(context: context) }
  func open() {
    guard !loaded else { return }
    loaded = true
    var value = try! JSONSerialization.jsonObject(with: Data(try! state.load(.init(theme: .night, locale: .en, profile: .full, skin: .teSilver),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)).utf8)) as! [String: Any]
    for key in ["shell", "appearance", "redBelow", "yellowBelow", "showUsedPercent", "showAllModels"] { value[key] = nil }
    value["type"] = "ready"; value["sequence"] = "1"
    value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
    _ = try! state.accept(String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self),
                          source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
    onReady?()
  }
  func reviewConsent(_ tool: String) -> Bool {
    guard (try? state.consentReview(tool: tool)) != nil else { return false }
    reviewed.append(tool)
    return true
  }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
  func clearPrivateViews(adopting: CockpitEngineContext?) async { state.dispose() }
  func discard() { state.dispose(); onClosed?() }
}

extension CoordinatorGlanceTests {
  /// macrevb-1756-1: Glance's "Allow in the Deck" names its tool; the Deck page opens that disclosure, at once when it is
  /// up, else as soon as the page made by the open is ready. Only the Glance host admits the action.
  @MainActor func testD695Macrevb1756ConsentHandoffOpensTheDecksDisclosureForThatTool() async throws {
    var decks: [ConsentDeckProbe] = []
    let coordinator = EngineCockpitCoordinator { let page = ConsentDeckProbe($0); decks.append(page); return page }
    let client = HeldClient(); coordinator.bind(client: client)
    let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                                         floor: .init(storeEpoch: "synthetic", generation: 3), revision: 2)
    await coordinator.consume(.context(delivery))
    coordinator.requestConsentReview("claude")
    XCTAssertEqual(coordinator.consentReviewRequest, "claude", "no Deck page yet: the request waits")
    coordinator.open()
    let deck = try XCTUnwrap(decks.last)
    XCTAssertEqual(deck.reviewed, ["claude"], "the page made by the open shows the disclosure once ready")
    XCTAssertNil(coordinator.consentReviewRequest)
    coordinator.requestConsentReview("codex")
    XCTAssertEqual(deck.reviewed, ["claude", "codex"], "a Deck already up switches to the disclosure at once")
    coordinator.requestConsentReview("../x")
    XCTAssertEqual(deck.reviewed.count, 2, "only an engine tool key crosses")
    await client.complete()
    await coordinator.shutdown(); await client.stop()

    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let glance = GlancePageProbe(context)
    glance.load(); glance.present(true, offersDeck: false)
    XCTAssertEqual(try glance.act("glanceConsent", key: "claude"), .action(.glanceConsent("claude")))
    XCTAssertThrowsError(try glance.act("glanceConsent"), "the tool is required")
    let other = GlancePageProbe(context)
    other.state.admitsGlanceActions = false
    other.load(); other.present(true, offersDeck: false)
    XCTAssertThrowsError(try other.act("glanceConsent", key: "claude"), "a Deck page never sends it")
  }
}
