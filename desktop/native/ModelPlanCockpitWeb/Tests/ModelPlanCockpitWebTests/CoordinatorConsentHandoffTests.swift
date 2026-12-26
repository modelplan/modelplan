// SPDX-License-Identifier: MIT
import ModelPlanEngineClient
import ModelPlanWire
import XCTest

@testable import ModelPlanCockpitWeb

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

final class CoordinatorConsentHandoffTests: XCTestCase {
  /// macrevb-1756-1: Glance's "Allow in the Deck" names its tool; the Deck page opens that disclosure, at once when it is
  /// up, else as soon as the page made by the open is ready.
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
  }
}
