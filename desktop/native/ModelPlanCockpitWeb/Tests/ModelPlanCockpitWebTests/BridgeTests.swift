import ModelPlanEngineClient
import ModelPlanWire
// SPDX-License-Identifier: MIT
import XCTest

@testable import ModelPlanCockpitWeb

final class BridgeTests: XCTestCase {
  let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")
  func context(_ generation: UInt64 = 1) throws -> CockpitEngineContext {
    try .init(sessionID: UUID(), storeEpoch: "fixture-epoch", generation: generation)
  }
  func object(_ raw: String) throws -> [String: Any] {
    try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
  }
  func encode(_ object: [String: Any]) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
  }
  func reply(_ outgoing: String, _ type: String, _ sequence: Int, extra: [String: Any] = [:]) throws
    -> String
  {
    let header: Set<String> = [
      "version", "pageId", "requestId", "sessionId", "storeEpoch", "generation", "viewRevision",
    ]
    var value = try object(outgoing).filter { header.contains($0.key) }
    if type == "ready" {
      value["appearanceVersion"] = 2; value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
    }
    value["type"] = type
    value["sequence"] = String(sequence)
    for (key, item) in extra { value[key] = item }
    return try encode(value)
  }
  func ready(_ state: CockpitBridgeState) throws -> String {
    let load = try state.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try state.accept(reply(load, "ready", 1), source: source), .ready)
    return load
  }
  func fixture() throws -> WireCockpitData {
    try JSONDecoder().decode(
      WireCockpitData.self,
      from: Data(
        contentsOf: XCTUnwrap(
          Bundle.module.url(forResource: "cockpit", withExtension: "json", subdirectory: "Fixtures")
        )))
  }
  func testLosslessUInt64AndRejectDuplicateNestedAndNoncanonical() throws {
    let state = CockpitBridgeState(context: try context(UInt64.max))
    let load = try state.load(.init(theme: .day, locale: .zhCN, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try object(load)["generation"] as? String, "18446744073709551615")
    var valid = try object(reply(load, "ready", 1))
    for invalid: Any in ["01", "18446744073709551616", 1, "-1"] {
      valid["sequence"] = invalid
      XCTAssertThrowsError(try state.accept(encode(valid), source: source))
    }
    let raw = try reply(load, "ready", 1)
    XCTAssertThrowsError(try state.accept("{\"version\":1," + raw.dropFirst(), source: source))
    XCTAssertThrowsError(try FlatReply.parse("{\"value\":{\"nested\":1}}"))
    XCTAssertEqual(try state.accept(raw, source: source), .ready)
    XCTAssertThrowsError(try state.accept(raw, source: source))
  }
  func testD539YellowThresholdStaysInHostAppearance() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try state.load(.init(theme: .day, locale: .en, profile: .full, yellowBelow: 60),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try object(load)["yellowBelow"] as? Int, 60)
    XCTAssertThrowsError(try state.accept(reply(load, "ready", 1, extra: ["yellowBelow": 60]), source: source))
    XCTAssertEqual(try state.accept(reply(load, "ready", 1), source: source), .ready)
  }
  func testD667UnreadAcknowledgementRequiresActiveCurrentPageAndExactRecordIDs() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try ready(state)
    let ids = (0..<128).map { String(format: "%032x", $0) }
    func action(_ envelope: String, _ sequence: Int, _ ids: [String]) throws -> String {
      try reply(envelope, "action", sequence, extra: ["action": "unreadAck", "ids": ids])
    }
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: false))
    XCTAssertThrowsError(try state.accept(action(load, 2, ids), source: source))
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
    for invalid in [[], [ids[0], ids[0]], ids + [String(repeating: "b", count: 32)], ["local-caution"], [String(repeating: "A", count: 32)]] {
      XCTAssertThrowsError(try state.accept(action(load, 2, invalid), source: source))
    }
    XCTAssertEqual(try state.accept(action(load, 2, ids), source: source), .action(.unreadAck(ids)))
    XCTAssertThrowsError(try state.accept(action(load, 2, ids), source: source))
    let clear = try state.clear()
    XCTAssertThrowsError(try state.accept(action(clear, 3, ids), source: source))
    XCTAssertThrowsError(try state.accept(action(load, 3, ids), source: source))
  }
  func testDismissalOnlyAcceptsReminderActionsFromTheClearedView() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try ready(state)
    let ids = [String(repeating: "a", count: 32)]
    let ack: [String: Any] = ["action": "unreadAck", "ids": ids]
    let clear = try state.clear(adopting: state.context, dismissed: true)
    XCTAssertEqual(try object(clear)["dismissed"] as? Bool, true)
    XCTAssertThrowsError(try state.accept(reply(clear, "action", 2, extra: ack), source: source))
    XCTAssertThrowsError(try state.accept(reply(load, "action", 2, extra: ["action": "retryReadings"]), source: source))
    XCTAssertEqual(try state.accept(reply(load, "action", 2, extra: ack), source: source), .action(.unreadAck(ids)))
    XCTAssertEqual(try state.accept(reply(clear, "cleared", 3), source: source), .cleared)
    XCTAssertThrowsError(try state.accept(reply(load, "action", 4, extra: ack), source: source))
    let privacy = try state.clear(adopting: try context(2), dismissed: true)
    XCTAssertNil(try object(privacy)["dismissed"])
  }
  func testActualSourceAndContextAreRequired() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try state.load(.init(theme: .day, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    let raw = try reply(load, "ready", 1)
    XCTAssertThrowsError(
      try state.accept(raw, source: .init(mainFrame: false, origin: source.origin)))
    XCTAssertThrowsError(
      try state.accept(raw, source: .init(mainFrame: true, origin: "https://example.invalid")))
    for key in ["pageId", "sessionId", "requestId", "storeEpoch", "viewRevision"] {
      var value = try object(raw)
      value[key] = key == "viewRevision" ? "9" : UUID().uuidString
      XCTAssertThrowsError(try state.accept(encode(value), source: source))
    }
    _ = try state.accept(raw, source: source)
  }
  func testClearBarrierUnknownFloorAndStaleQueryCannotBeRetagged() throws {
    let state = CockpitBridgeState(context: try context())
    _ = try ready(state)
    let old = try XCTUnwrap(state.queryTicket)
    let clear = try state.clear()
    XCTAssertNil(state.queryTicket)
    XCTAssertThrowsError(try state.display(fixture(), ticket: old))
    _ = try state.accept(reply(clear, "cleared", 2), source: source)
    XCTAssertNil(
      state.queryTicket, "Unknown authoritative floor stays blocked even after DOM clear")
    let adopt = try state.clear(adopting: state.context)
    _ = try state.accept(reply(adopt, "cleared", 3), source: source)
    XCTAssertNotNil(state.queryTicket)
    XCTAssertThrowsError(try state.display(fixture(), ticket: old))
    XCTAssertNoThrow(try state.display(fixture(), ticket: XCTUnwrap(state.queryTicket)))
  }
  func testRetiredEpochAndSessionCannotReturnAndUnloadIsTerminal() throws {
    let first = try context(20)
    let state = CockpitBridgeState(context: first)
    _ = try ready(state)
    let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "new-epoch", generation: 0)
    let clear = try state.clear(adopting: next)
    _ = try state.accept(reply(clear, "cleared", 2), source: source)
    XCTAssertThrowsError(try state.clear(adopting: first))
    XCTAssertNotNil(state.unload())
    XCTAssertNil(state.queryTicket)
    XCTAssertThrowsError(try state.load(.init(theme: .day, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)))
  }
  func testActionRequiresVisibleAndCurrentRenderedMembership() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try ready(state)
    let action = try reply(load, "action", 3, extra: ["action": "openHistory", "tool": "codex"])
    XCTAssertThrowsError(try state.accept(action, source: source))
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
    XCTAssertThrowsError(try state.accept(action, source: source))
    let display = try state.display(fixture(), ticket: XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display, "rendered", 2), source: source)
    XCTAssertEqual(try state.accept(action, source: source), .action(.openHistory("codex")))
    XCTAssertThrowsError(try state.accept(action, source: source))
    _ = try state.setVisibility(.init(visible: true, occluded: true, key: true))
    XCTAssertThrowsError(
      try state.accept(reply(load, "action", 4, extra: ["action": "openSettings"]), source: source))
    _ = try state.clear(adopting: state.context)
    XCTAssertNil(state.queryTicket)
  }
  func testLongLivedPageAcceptsMoreThan1024ActionsAndStillRejectsReplays() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try ready(state)
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
    let display = try state.display(fixture(), ticket: XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display, "rendered", 2), source: source)
    var first = ""
    var last = ""
    for index in 0..<2048 {
      let name = ["openSettings", "chooseSetup", "openHistory"][index % 3]
      var extra: [String: Any] = ["requestId": UUID().uuidString, "action": name]
      if name == "openHistory" { extra["tool"] = "codex" }
      let raw = try reply(load, "action", index + 3, extra: extra)
      let expected: CockpitIntent =
        name == "openSettings"
        ? .openSettings : name == "chooseSetup" ? .chooseSetup : .openHistory("codex")
      XCTAssertEqual(try state.accept(raw, source: source), .action(expected))
      if index == 0 { first = raw }
      last = raw
    }
    XCTAssertThrowsError(try state.accept(first, source: source))
    XCTAssertThrowsError(try state.accept(last, source: source))
  }

  @MainActor func testContextMapsActualEngineSessionWithoutInventingOne() throws {
    let id = UUID()
    let delivery = EngineDeliveryContext(
      sessionID: "s-" + id.uuidString.lowercased(), floor: .init(storeEpoch: "e", generation: 4),
      revision: 2)
    XCTAssertEqual(try EngineCockpitCoordinator.bridgeContext(delivery).sessionID, id)
    XCTAssertThrowsError(
      try CockpitEngineContext(sessionID: id, storeEpoch: "legacy", generation: 0))
    XCTAssertThrowsError(
      try EngineCockpitCoordinator.bridgeContext(
        .init(sessionID: "not-a-session", floor: delivery.floor, revision: 2)))
  }
  func testMemberScopeSelectRequiresCurrentRenderedMembership() throws {
    let state = CockpitBridgeState(context:try context())
    let load = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let action = try reply(load,"action",3,extra:["action":"scopeSelect","key":"0123456789abcdef"])
    XCTAssertThrowsError(try state.accept(action,source:source))
    let display = try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertNoThrow(try state.accept(action,source:source),"Frozen scopeSelect key must reach native only after its current display is acknowledged")
  }

  func testScopeKeysUseVerifiedReferenceOrExactRowRouteFallback() throws {
    let data=try fixture()
    XCTAssertEqual(CockpitMemberScopes.keys(data),["all","0123456789abcdef"])
    let fallback=try WireCockpitData(projection:data.projection,subscriptions:[])
    XCTAssertEqual(CockpitMemberScopes.keys(fallback),["all","codex#saved_login_api"])
    XCTAssertFalse(CockpitMemberScopes.isValidKey("../unlisted"))
    XCTAssertFalse(CockpitMemberScopes.isValidKey("tool#not_a_route"))
  }
  func testUnverifiedCollisionsReceiveDistinctSessionScopeKeys() throws {
    let url = try XCTUnwrap(Bundle.module.url(forResource:"cockpit",withExtension:"json",subdirectory:"Fixtures"))
    var root = try XCTUnwrap(JSONSerialization.jsonObject(with:Data(contentsOf:url)) as? [String:Any])
    var projection = try XCTUnwrap(root["projection"] as? [String:Any])
    var rows = try XCTUnwrap(projection["rows"] as? [[String:Any]])
    var account = try XCTUnwrap((rows[0]["accounts"] as? [[String:Any]])?.first)
    account.removeValue(forKey:"subscriptionRef")
    rows[0]["accounts"] = [account,account]; projection["rows"] = rows
    root["projection"] = projection; root["subscriptions"] = []
    let data = try JSONDecoder().decode(WireCockpitData.self,from:JSONSerialization.data(withJSONObject:root))
    XCTAssertEqual(CockpitMemberScopes.keys(data),["all","codex#saved_login_api#1","codex#saved_login_api#2"])
    for key in ["codex#saved_login_api#0","codex#saved_login_api#01","codex#saved_login_api#-1"] {
      XCTAssertFalse(CockpitMemberScopes.isValidKey(key))
    }
  }
  func testDeadlineReportsRequireRenderedReceiptAndCurrentVisibleContext() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    let displayID=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(display)["requestId"] as? String)))
    XCTAssertTrue(state.awaitsDeadlineReceipt(displayID),"The acknowledgement wait starts at display registration")
    let report=try reply(display,"nextDeadline",3,extra:["deadlineUnixMs":"1234"])
    let requestID=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(display)["requestId"] as? String)))
    XCTAssertEqual(try state.accept(report,source:source),.deadlinePending(requestID))
    XCTAssertThrowsError(try state.accept(report,source:source),"Only one early report is buffered")
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertEqual(state.takeBufferedDeadline()?.value,1234)
    XCTAssertNil(state.takeBufferedDeadline())
    XCTAssertThrowsError(try state.accept(report,source:source),"A deadline receipt is single-use")
    let tick=try state.tick(nowUnixMs:1234,reason:.deadline)
    let clearReport=try reply(tick,"nextDeadline",4,extra:["deadlineUnixMs":NSNull()])
    XCTAssertEqual(try state.accept(clearReport,source:source),.nextDeadline(nil))
    let hiddenTick=try state.tick(nowUnixMs:1234,reason:.clockChange)
    _ = try state.setVisibility(.init(visible:false,occluded:true,key:false))
    XCTAssertThrowsError(try state.accept(reply(hiddenTick,"nextDeadline",5,extra:["deadlineUnixMs":"1235"]),source:source))
    XCTAssertThrowsError(try state.tick(nowUnixMs:1234,reason:.wake))
    _ = load
  }
  func testOlderRenderedReceiptCannotReplaceNewerTickAuthority() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    let tick=try state.tick(nowUnixMs:500,reason:.clockChange)
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertThrowsError(try state.accept(reply(display,"nextDeadline",3,extra:["deadlineUnixMs":"600"]),source:source))
    XCTAssertEqual(try state.accept(reply(tick,"nextDeadline",3,extra:["deadlineUnixMs":"700"]),source:source),.nextDeadline(700))
  }
  func testDeadlineRejectsUntrustedSourceAndUncorrelatedRequest() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    let report=try reply(display,"nextDeadline",3,extra:["deadlineUnixMs":"1234"])
    XCTAssertThrowsError(try state.accept(report,source:.init(mainFrame:false,origin:source.origin)))
    XCTAssertThrowsError(try state.accept(report,source:.init(mainFrame:true,origin:"https://example.invalid")))
    var uncorrelated=try object(report);uncorrelated["requestId"]=UUID().uuidString
    XCTAssertThrowsError(try state.accept(encode(uncorrelated),source:source))
    XCTAssertEqual(try state.accept(report,source:source),.nextDeadline(1234))
  }
  func testNewTickSupersedesEarlyDisplayReport() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    let early=try reply(display,"nextDeadline",3,extra:["deadlineUnixMs":"600"])
    guard case .deadlinePending = try state.accept(early,source:source) else { return XCTFail("Expected bounded pending report") }
    let tick=try state.tick(nowUnixMs:500,reason:.wake)
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertNil(state.takeBufferedDeadline(),"A late rendered receipt cannot restore the old deadline")
    XCTAssertThrowsError(try state.accept(early,source:source))
    XCTAssertEqual(try state.accept(reply(tick,"nextDeadline",3,extra:["deadlineUnixMs":NSNull()]),source:source),.nextDeadline(nil))
  }
  func testUnrelatedRenderedReceiptCannotResolveOrReplaceEarlyDeadline() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let ticket=try XCTUnwrap(state.queryTicket)
    let old=try state.display(fixture(),ticket:ticket), current=try state.display(fixture(),ticket:ticket)
    let id=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(current)["requestId"] as? String)))
    XCTAssertEqual(try state.accept(reply(current,"nextDeadline",4,extra:["deadlineUnixMs":"750"]),source:source),.deadlinePending(id))
    XCTAssertThrowsError(try state.accept(reply(old,"rendered",2),source:source))
    XCTAssertTrue(state.awaitsDeadlineReceipt(id));XCTAssertNil(state.takeBufferedDeadline())
    _ = try state.accept(reply(current,"rendered",3),source:source)
    XCTAssertFalse(state.awaitsDeadlineReceipt(id));XCTAssertEqual(state.takeBufferedDeadline()?.value,750)
  }
  func testEarlyDeadlineWaitIsBoundedAndInvalidatedOnHide() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    let requestID=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(display)["requestId"] as? String)))
    let report=try reply(display,"nextDeadline",3,extra:["deadlineUnixMs":NSNull()])
    XCTAssertEqual(try state.accept(report,source:source),.deadlinePending(requestID))
    XCTAssertTrue(state.awaitsDeadlineReceipt(requestID))
    _ = try state.setVisibility(.init(visible:false,occluded:true,key:false))
    XCTAssertFalse(state.awaitsDeadlineReceipt(requestID))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertNil(state.takeBufferedDeadline())
  }
  func testVisibleAppearanceSupersedesDisplayAndBuffersEarlyDeadline() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    let appearance=try state.setAppearance(.init(theme:.night,locale:.en,profile:.full), deadlineEligible:true)
    let id=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(appearance)["requestId"] as? String)))
    let old=try reply(display,"nextDeadline",3,extra:["deadlineUnixMs":"1000"])
    XCTAssertThrowsError(try state.accept(old,source:source))
    let report=try reply(appearance,"nextDeadline",3,extra:["deadlineUnixMs":"1000"])
    XCTAssertEqual(try state.accept(report,source:source),.deadlinePending(id))
    XCTAssertTrue(state.awaitsDeadlineReceipt(id))
    XCTAssertTrue(state.acknowledgeAppearance(id))
    XCTAssertEqual(state.takeBufferedDeadline()?.value,1000)
    XCTAssertThrowsError(try state.accept(report,source:source))
  }
  @MainActor func testAppearanceAtWindowAndResetDeadlinesSchedulesImmediateTick() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    var now:UInt64=1_000, callbacks:[@MainActor () -> Void]=[], reasons:[CockpitDeadlineReason]=[]
    let driver=CockpitDeadlineDriver(now:{ now },arm:{ _, fire in callbacks.append(fire);return {} },onExhausted:{ XCTFail("Unexpected deadline convergence failure") },tick:{ reasons.append($0) })
    driver.show()
    for (sequence,deadline) in [(2,UInt64(1_000)),(3,UInt64(2_000))] {
      now=deadline; driver.invalidate()
      let appearance=try state.setAppearance(.init(theme:.night,locale:.en,profile:.full),deadlineEligible:true)
      let id=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(appearance)["requestId"] as? String)))
      XCTAssertTrue(state.acknowledgeAppearance(id))
      guard case .nextDeadline(let value)=try state.accept(reply(appearance,"nextDeadline",sequence,extra:["deadlineUnixMs":String(deadline)]),source:source) else { return XCTFail("Expected correlated report") }
      driver.accept(deadline:value);try XCTUnwrap(callbacks.last)()
    }
    XCTAssertEqual(reasons,[.show,.deadline,.deadline])
  }
  func testAppearanceReportAfterAckAndHideOrGenerationChange() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:false))
    let appearance=try state.setAppearance(.init(theme:.night,locale:.en,profile:.full),deadlineEligible:true)
    let id=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(appearance)["requestId"] as? String)))
    XCTAssertTrue(state.acknowledgeAppearance(id))
    XCTAssertTrue(state.awaitsDeadlineReceipt(id),"An accepted appearance awaits exactly one deadline report")
    XCTAssertEqual(try state.accept(reply(appearance,"nextDeadline",2,extra:["deadlineUnixMs":NSNull()]),source:source),.nextDeadline(nil))
    XCTAssertFalse(state.awaitsDeadlineReceipt(id))
    let newer=try state.setAppearance(.init(theme:.night,locale:.zhCN,profile:.full),deadlineEligible:true)
    let newerID=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(newer)["requestId"] as? String)))
    _ = try state.setVisibility(.init(visible:false,occluded:true,key:false))
    XCTAssertFalse(state.acknowledgeAppearance(newerID))
    XCTAssertThrowsError(try state.accept(reply(newer,"nextDeadline",3,extra:["deadlineUnixMs":"2000"]),source:source))
    let clear=try state.clear(adopting:state.context)
    _ = try state.accept(reply(clear,"cleared",3),source:source)
    XCTAssertThrowsError(try state.accept(reply(newer,"nextDeadline",4,extra:["deadlineUnixMs":"2000"]),source:source))
  }
  func testWebsiteActionIsATypedPageAndNeverAURL() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    let link=try XCTUnwrap(CockpitWebsiteLink(page:"effort",value:"gpt-6.1-sol"))
    XCTAssertEqual(try state.accept(reply(load,"action",3,extra:["action":"openWebsite","page":"effort","value":"gpt-6.1-sol"]),source:source),.action(.openWebsite(link)))
    XCTAssertEqual(link.url.absoluteString,"https://modelplan.ai/effort?model=gpt-6.1-sol")
    XCTAssertNil(CockpitWebsiteLink(page:"plans",value:"openai"),"the plans page is no longer a website link")
    XCTAssertEqual(CockpitWebsiteLink(page:"methodology",value:"effort-ladder")?.url.absoluteString,"https://modelplan.ai/methodology#effort-ladder")
    var sequence=4
    for extra:[String:Any] in [["page":"home","value":"x"],["page":"effort","value":"a b"],["page":"effort","value":"https://evil.example"],
                               ["page":"effort","value":String(repeating:"x",count:65)],["page":"effort"],["value":"x"],
                               ["page":"effort","value":"x","url":"https://evil.example"]] {
      XCTAssertThrowsError(try state.accept(reply(load,"action",sequence,extra:extra.merging(["action":"openWebsite"]){$1}),source:source),"\(extra)")
      sequence += 1
    }
  }
  /// CKP-SHELL-39: the empty engine screen's button is one fixed action with no payload.
  func testOpenSettingsSubscriptionsIsAFixedActionWithNoPayload() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertEqual(try state.accept(reply(load,"action",3,extra:["action":"openSettingsSubscriptions"]),source:source),.action(.openSettingsSubscriptions))
    XCTAssertThrowsError(try state.accept(reply(load,"action",4,extra:["action":"openSettingsSubscriptions","pane":"about"]),source:source),"no pane or URL crosses")
  }
  func testRetryReadingsRequiresAnActiveDisplayAndNoPayload() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    XCTAssertThrowsError(try state.accept(reply(load,"action",2,extra:["action":"retryReadings"]),source:source))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",3),source:source)
    XCTAssertThrowsError(try state.accept(reply(load,"action",4,extra:["action":"retryReadings","key":"all"]),source:source))
    XCTAssertEqual(try state.accept(reply(load,"action",5,extra:["action":"retryReadings"]),source:source),.action(.retryReadings))
    _ = try state.setVisibility(.init(visible:false,occluded:false,key:false))
    XCTAssertThrowsError(try state.accept(reply(load,"action",6,extra:["action":"retryReadings"]),source:source))
  }

  /// D532 option B: the gear's update lamp opens Settings on About through one fixed action with no payload.
  func testOpenSettingsUpdateIsAFixedActionWithNoPayload() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertEqual(try state.accept(reply(load,"action",3,extra:["action":"openSettingsUpdate"]),source:source),.action(.openSettingsUpdate))
    XCTAssertThrowsError(try state.accept(reply(load,"action",4,extra:["action":"openSettingsUpdate","pane":"about"]),source:source),"no pane or URL crosses")
  }
  /// D532 option B: the shell carries updateAvailable only while an update waits.
  func testShellStateSendsTheUpdateLampOnlyWhenTrue() {
    XCTAssertNil(CockpitShellState(closed:false,attached:true,forcedClosed:false,tier:.tall).fields["updateAvailable"])
    XCTAssertEqual(CockpitShellState(closed:false,attached:true,forcedClosed:false,tier:.tall,updateAvailable:true).fields["updateAvailable"] as? Bool,true)
  }
  /// b8-owner-55 (D549): the detection list is checked before it is sent; a connect press names `supported`, `detected` or
  /// a tool the host sent as detected, nothing else.
  func testDetectedListAndOpenSettingsRowTargets() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertThrowsError(try state.accept(reply(load,"action",3,extra:["action":"openSettingsRow","key":"codex"]),source:source),"nothing detected yet")
    let raw=try state.detected([.init(id:"codex",name:"Codex",detected:true),.init(id:"claude",name:"Claude Code",detected:false)])
    XCTAssertTrue(raw.contains("\"type\":\"detected\""))
    XCTAssertFalse(raw.contains("\"idle\""),"idle is sent only when no reading path is allowed")
    XCTAssertTrue(try state.detected([.init(id:"codex",name:"Codex",detected:true)],idle:true).contains("\"idle\":true"))
    _ = try state.detected([.init(id:"codex",name:"Codex",detected:true),.init(id:"claude",name:"Claude Code",detected:false)])
    XCTAssertEqual(state.detectedToolIDs,["codex"])
    XCTAssertEqual(try state.accept(reply(load,"action",4,extra:["action":"openSettingsRow","key":"codex"]),source:source),.action(.openSettingsRow("codex")))
    XCTAssertEqual(try state.accept(reply(load,"action",5,extra:["action":"openSettingsRow","key":"supported"]),source:source),.action(.openSettingsRow("supported")))
    XCTAssertEqual(try state.accept(reply(load,"action",6,extra:["action":"openSettingsRow","key":"detected"]),source:source),.action(.openSettingsRow("detected")))
    XCTAssertThrowsError(try state.accept(reply(load,"action",7,extra:["action":"openSettingsRow","key":"claude"]),source:source),"not detected")
    XCTAssertThrowsError(try state.accept(reply(load,"action",8,extra:["action":"openSettingsRow"]),source:source),"a key is required")
    for bad:[CockpitDetectedTool] in [[.init(id:"Codex",name:"Codex",detected:true)],[.init(id:"codex",name:"",detected:true)],
                                      [.init(id:"codex",name:"a\nb",detected:true)],[.init(id:"codex",name:"C",detected:true),.init(id:"codex",name:"C",detected:false)],
                                      (0..<33).map { CockpitDetectedTool(id:"t\($0)",name:"T",detected:false) }] {
      XCTAssertThrowsError(try state.detected(bad),"\(bad.prefix(2))")
    }
  }
  /// Owner D277 (CKP-ENG-27): the engine table's Refresh crosses as a current rendered member key or `all`, nothing else.
  func testRefreshMemberRequiresARenderedMemberOrAll() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    XCTAssertThrowsError(try state.accept(reply(load,"action",3,extra:["action":"refreshMember","key":"0123456789abcdef"]),source:source),"no display yet")
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    XCTAssertEqual(try state.accept(reply(load,"action",3,extra:["action":"refreshMember","key":"0123456789abcdef"]),source:source),.action(.refreshMember("0123456789abcdef")))
    XCTAssertEqual(try state.accept(reply(load,"action",4,extra:["action":"refreshMember","key":"all"]),source:source),.action(.refreshMember("all")))
    var sequence=5
    for extra:[String:Any] in [["key":"/secret"],["key":"0000000000000999"],[:],["key":"all","tool":"codex"]] {
      XCTAssertThrowsError(try state.accept(reply(load,"action",sequence,extra:extra.merging(["action":"refreshMember"]){$1}),source:source),"\(extra)")
      sequence += 1
    }
  }
  /// D244 / G3-111: the saved subscription order reaches the page on load and on every appearance update, so the
  /// cockpit's tabs and columns follow it; none saved sends no order (the engine order), and only member keys cross.
  func testSavedMemberOrderReachesThePageOnLoadAndAppearance() throws {
    let saved = ["bbbbbbbbbbbbbbbb", "codex#saved_login_api", "aaaaaaaaaaaaaaaa"]
    let state = CockpitBridgeState(context: try context())
    let load = try state.load(.init(theme: .night, locale: .en, profile: .full, memberOrder: saved + ["all", "not a key", "bbbbbbbbbbbbbbbb"]),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try object(load)["memberOrder"] as? [String], saved, "member keys only, once each, in the saved order")
    XCTAssertEqual(try state.accept(reply(load, "ready", 1), source: source), .ready)
    let reordered = try state.setAppearance(.init(theme: .night, locale: .en, profile: .full, memberOrder: ["aaaaaaaaaaaaaaaa"]))
    XCTAssertEqual(try object(reordered)["memberOrder"] as? [String], ["aaaaaaaaaaaaaaaa"])
    let reset = try state.setAppearance(.init(theme: .night, locale: .en, profile: .full))
    XCTAssertNil(try object(reset)["memberOrder"], "no saved order: the page keeps the engine order")
    let plain = CockpitBridgeState(context: try context())
    XCTAssertNil(try object(try ready(plain))["memberOrder"])
  }
  func testHiddenMembersReachThePageOnLoadAndCanBeCleared() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try state.load(.init(theme: .night, locale: .en, profile: .full, hiddenMembers: ["aaaaaaaaaaaaaaaa", "all", "aaaaaaaaaaaaaaaa"]),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try object(load)["hiddenMembers"] as? [String], ["aaaaaaaaaaaaaaaa"])
    XCTAssertEqual(try state.accept(reply(load, "ready", 1), source: source), .ready)
    let reset = try state.setAppearance(.init(theme: .night, locale: .en, profile: .full))
    XCTAssertNil(try object(reset)["hiddenMembers"], "absence clears the visibility override")
  }
  /// #2693: the Subscriptions window's Hide names an entry with no member key by its tool id.
  func testHiddenToolIdsReachThePage() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try state.load(.init(theme: .night, locale: .en, profile: .full,
      hiddenMembers: ["cursor", "codex#saved_login_api", "all", "not a key", "Cursor", "claude\n", "cursor"]),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
    XCTAssertEqual(try object(load)["hiddenMembers"] as? [String], ["cursor", "codex#saved_login_api"])
  }
  func testEarlyAppearanceReportSurvivesLaterValidActionBeforeAck() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    let appearance=try state.setAppearance(.init(theme:.night,locale:.en,profile:.full),deadlineEligible:true)
    let id=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(appearance)["requestId"] as? String)))
    XCTAssertEqual(try state.accept(reply(appearance,"nextDeadline",3,extra:["deadlineUnixMs":"1000"]),source:source),.deadlinePending(id))
    XCTAssertEqual(try state.accept(reply(load,"action",4,extra:["action":"scopeSelect","key":"all"]),source:source),.action(.scopeSelect("all")))
    XCTAssertTrue(state.acknowledgeAppearance(id))
    XCTAssertEqual(state.takeBufferedDeadline()?.value,1000)
  }
  func testSupersededRenderedCannotRestoreOldAccountMembership() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let data=try fixture(), ticket=try XCTUnwrap(state.queryTicket)
    let old=try state.display(data,ticket:ticket)
    let current=try state.display(WireCockpitData(projection:data.projection,subscriptions:[]),ticket:ticket)
    XCTAssertThrowsError(try state.accept(reply(old,"rendered",2),source:source))
    _ = try state.accept(reply(current,"rendered",3),source:source)
    XCTAssertThrowsError(try state.accept(reply(load,"action",4,extra:["action":"scopeSelect","key":"0123456789abcdef"]),source:source))
    XCTAssertEqual(try state.accept(reply(load,"action",4,extra:["action":"scopeSelect","key":"codex#saved_login_api"]),source:source),.action(.scopeSelect("codex#saved_login_api")))
  }
  func testEarlyDisplayDeadlineThenNewerActionStillAdmitsDelayedRendered() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let ticket=try XCTUnwrap(state.queryTicket)
    let previous=try state.display(fixture(),ticket:ticket)
    _ = try state.accept(reply(previous,"rendered",2),source:source)
    let current=try state.display(fixture(),ticket:ticket)
    let requestID=try XCTUnwrap(UUID(uuidString:try XCTUnwrap(try object(current)["requestId"] as? String)))
    XCTAssertEqual(try state.accept(reply(current,"nextDeadline",4,extra:["deadlineUnixMs":"1500"]),source:source),.deadlinePending(requestID))
    XCTAssertEqual(try state.accept(reply(load,"action",5,extra:["action":"scopeSelect","key":"all"]),source:source),.action(.scopeSelect("all")))
    XCTAssertEqual(try state.accept(reply(current,"rendered",3),source:source),.rendered)
    XCTAssertEqual(state.takeBufferedDeadline()?.value,1500)
    XCTAssertThrowsError(try state.accept(reply(current,"rendered",3),source:source))
    let clear=try state.clear(adopting:state.context)
    _ = try state.accept(reply(clear,"cleared",6),source:source)
    XCTAssertThrowsError(try state.accept(reply(current,"rendered",7),source:source),"A previous generation cannot revive")
  }
  func testEarlyReportDoesNotAuthorizePreviousAccountDuringNewDisplay() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let data=try fixture(),ticket=try XCTUnwrap(state.queryTicket)
    let previous=try state.display(data,ticket:ticket)
    _ = try state.accept(reply(previous,"rendered",2),source:source)
    let replacement=try WireCockpitData(projection:data.projection,subscriptions:[])
    let current=try state.display(replacement,ticket:ticket)
    guard case .deadlinePending = try state.accept(reply(current,"nextDeadline",4,extra:["deadlineUnixMs":"1500"]),source:source) else { return XCTFail("Expected early deadline") }
    let stale=try reply(load,"action",5,extra:["action":"scopeSelect","key":"0123456789abcdef"])
    XCTAssertThrowsError(try state.accept(stale,source:source),"Old membership cannot authorize an action for the new display")
    _ = try state.accept(reply(current,"rendered",3),source:source)
    XCTAssertEqual(try state.accept(reply(load,"action",5,extra:["action":"scopeSelect","key":"codex#saved_login_api"]),source:source),.action(.scopeSelect("codex#saved_login_api")))
  }
  func testDeadlineReportRejectsMalformedAndStaleValues() throws {
    let state=CockpitBridgeState(context:try context());_ = try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    for invalid:Any in ["01","-1","8640000000000001",1,true] {
      XCTAssertThrowsError(try state.accept(reply(display,"nextDeadline",3,extra:["deadlineUnixMs":invalid]),source:source))
    }
    let clear=try state.clear(adopting:state.context)
    _ = try state.accept(reply(clear,"cleared",3),source:source)
    XCTAssertThrowsError(try state.accept(reply(display,"nextDeadline",4,extra:["deadlineUnixMs":"1234"]),source:source))
    state.dispose()
  }
  /// CKP-SHELL-50: the page asks for one of the three ranges by key; anything else, an inactive page or a stray field fails closed.
  func testRangeSelectAdmitsOnlyTheThreeRangesFromAnActivePage() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    var sequence=1
    func action(_ key:String) throws -> String {
      sequence+=1
      var body=try object(reply(load,"action",sequence,extra:["action":"rangeSelect","key":key]))
      body["requestId"]=UUID().uuidString; return try encode(body)
    }
    XCTAssertEqual(try state.accept(action("today"),source:source),.action(.rangeSelect(.today)))
    XCTAssertEqual(try state.accept(action("7d"),source:source),.action(.rangeSelect(.sevenDays)))
    XCTAssertEqual(try state.accept(action("30d"),source:source),.action(.rangeSelect(.thirtyDays)))
    for key in ["24h","7","month",""] { XCTAssertThrowsError(try state.accept(action(key),source:source),key) }
    var wrong=try object(action("7d"));wrong["range"]=wrong.removeValue(forKey:"key")
    XCTAssertThrowsError(try state.accept(encode(wrong),source:source))
    _ = try state.setVisibility(.init(visible:true,occluded:true,key:true))
    XCTAssertThrowsError(try state.accept(action("7d"),source:source))
    state.dispose()
  }
  func testScopeRejectsUnknownKeysWrongFieldAndClearedMembership() throws {
    let state=CockpitBridgeState(context:try context()),load=try ready(state)
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    let display=try state.display(fixture(),ticket:XCTUnwrap(state.queryTicket))
    _ = try state.accept(reply(display,"rendered",2),source:source)
    func action(_ key:String,_ sequence:Int=3) throws -> String {
      var body=try object(reply(load,"action",sequence,extra:["action":"scopeSelect","key":key]))
      body["requestId"]=UUID().uuidString; return try encode(body)
    }
    for key in ["unknown","https://example.test/command","codex#manual",""] {
      XCTAssertThrowsError(try state.accept(action(key),source:source))
    }
    var wrong=try object(action("all"));wrong["scope"]=wrong.removeValue(forKey:"key")
    XCTAssertThrowsError(try state.accept(encode(wrong),source:source))
    _ = try state.setVisibility(.init(visible:true,occluded:true,key:true))
    XCTAssertThrowsError(try state.accept(action("all"),source:source))
    _ = try state.setVisibility(.init(visible:true,occluded:false,key:true))
    XCTAssertEqual(try state.accept(action("all"),source:source),.action(.scopeSelect("all")))
    let clear=try state.clear(adopting:state.context)
    _ = try state.accept(reply(clear,"cleared",4),source:source)
    let freshAction=try reply(clear,"action",5,extra:["action":"scopeSelect","key":"0123456789abcdef"])
    XCTAssertThrowsError(try state.accept(freshAction,source:source),"A valid new revision cannot revive retired display membership")
    state.dispose()
    XCTAssertThrowsError(try state.accept(action("all",6),source:source))
  }

  func testOnlyVisibleNativeDeckCanDismissWithoutKeyFocus() throws {
    let state = CockpitBridgeState(context: try context()), load = try ready(state)
    func action(_ name: String) throws -> String {
      var message = try object(reply(load, "action", 2, extra: ["action": name]))
      message["requestId"] = UUID().uuidString
      return try encode(message)
    }
    let close = try action("close")
    _ = try state.setVisibility(.init(visible: false, occluded: false, key: false))
    XCTAssertThrowsError(try state.accept(close, source: source, nativeDeck: true))
    _ = try state.setVisibility(.init(visible: true, occluded: true, key: false))
    XCTAssertThrowsError(try state.accept(close, source: source, nativeDeck: true))
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: false))
    XCTAssertThrowsError(try state.accept(close, source: source))
    XCTAssertThrowsError(try state.accept(action("openSettings"), source: source, nativeDeck: true))
    XCTAssertEqual(try state.accept(close, source: source, nativeDeck: true), .action(.close))
    XCTAssertThrowsError(try state.accept(close, source: source, nativeDeck: true))
  }

  /// F05: while a clear blocks the page only a dismissal crosses the barrier (it carries no data), also from the view
  /// revision before the clear; a revision the host never sent, another page, any other action and a replay stay
  /// refused.
  func testF05OnlyADismissalCrossesAClearBarrier() throws {
    let state = CockpitBridgeState(context: try context()), load = try ready(state)
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
    _ = try state.clear()
    XCTAssertTrue(state.blocked)
    func act(_ name: String, _ sequence: Int, _ change: (inout [String: Any]) -> Void = { _ in }) throws -> String {
      var body = try object(reply(load, "action", sequence, extra: ["action": name]))
      body["requestId"] = UUID().uuidString; change(&body); return try encode(body)
    }
    XCTAssertThrowsError(try state.accept(act("openSettings", 3), source: source))
    XCTAssertThrowsError(try state.accept(act("close", 3) { $0["viewRevision"] = "9" }, source: source))
    XCTAssertThrowsError(try state.accept(act("close", 3) { $0["pageId"] = UUID().uuidString }, source: source))
    XCTAssertEqual(try state.accept(act("close", 3), source: source), .action(.close))
    XCTAssertThrowsError(try state.accept(act("close", 3), source: source), "a replay is refused")
    XCTAssertTrue(state.blocked, "the barrier stays closed for data")
    XCTAssertNil(state.queryTicket)
  }

  /// macrevb-1810-1 (F05): an old-revision dismissal is taken only from the exact pre-clear context and only while that
  /// clear is pending; another context, an older revision and the pre-clear revision after either receipt (known or unknown
  /// floor) are refused. On the unknown-floor waiting state a current-revision dismissal still closes.
  func testF05AnOldRevisionDismissalIsTakenOnlyFromThePreClearContextWhileItsClearIsPending() throws {
    for known in [false, true] {
      let state = CockpitBridgeState(context: try context()), load = try ready(state)
      _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
      var sequence = 1
      func close(_ from: String, _ change: (inout [String: Any]) -> Void = { _ in }) throws -> String {
        sequence += 1
        var body = try object(reply(from, "action", sequence, extra: ["action": "close"]))
        body["requestId"] = UUID().uuidString; change(&body); return try encode(body)
      }
      // An earlier clear (known floor, same context) makes revision 0 older than the pre-clear revision 1.
      let first = try state.clear(adopting: state.context)
      sequence += 1; _ = try state.accept(reply(first, "cleared", sequence), source: source)
      let next = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "fixture-epoch-2", generation: 1)
      let clear = try state.clear(adopting: known ? next : nil)
      XCTAssertTrue(state.blocked)
      XCTAssertThrowsError(try state.accept(close(load), source: source), "an older revision than the pre-clear one (known \(known))")
      XCTAssertThrowsError(try state.accept(close(first) { $0["sessionId"] = UUID().uuidString }, source: source))
      XCTAssertThrowsError(try state.accept(close(first) { $0["storeEpoch"] = "other-epoch" }, source: source))
      XCTAssertThrowsError(try state.accept(close(first) { $0["generation"] = "2" }, source: source))
      XCTAssertEqual(try state.accept(close(first), source: source), .action(.close), "the exact pre-clear context while pending")
      sequence += 1; _ = try state.accept(reply(clear, "cleared", sequence), source: source)
      XCTAssertThrowsError(try state.accept(close(first), source: source), "the pre-clear revision after the receipt (known \(known))")
      if !known {
        XCTAssertTrue(state.clearedAwaitingFloor)
        XCTAssertEqual(try state.accept(close(clear), source: source), .action(.close), "the waiting state's own close")
      }
    }
  }

  /// G3-56: the page reports acknowledged cautions as an `ids` string array; the flat parser must carry it to an intent.
  func testCautionAckCarriesTheIdsArrayAndKeepsItsBounds() throws {
    let state = CockpitBridgeState(context: try context())
    let load = try ready(state)
    _ = try state.setVisibility(.init(visible: true, occluded: false, key: true))
    var sequence = 2
    func ack(_ ids: Any) throws -> String { sequence += 1; return try reply(load, "action", sequence, extra: ["action": "cautionAck", "ids": ids]) }
    let two = [#"["0000000000000001","session:18000:main:main","red"]"#, #"["0000000000000001","session:604800:main:main","amber"]"#]
    XCTAssertEqual(try state.accept(ack(two), source: source), .action(.cautionAck(two)))
    XCTAssertEqual(try state.accept(ack([String]()), source: source), .action(.cautionAck([])))
    let most = (0..<CockpitCautionIdentities.maxCount).map { "id-\($0)" }
    XCTAssertEqual(try state.accept(ack(most), source: source), .action(.cautionAck(most)))
    XCTAssertThrowsError(try state.accept(ack(most + ["one-too-many"]), source: source)) {
      XCTAssertEqual($0 as? CockpitBridgeError, .limit)
    }
    XCTAssertThrowsError(try state.accept(ack([1, 2]), source: source), "A non-string element is rejected")
    XCTAssertThrowsError(try state.accept(ack([["nested"]]), source: source), "A nested array is rejected")
    XCTAssertThrowsError(try state.accept(ack("not-an-array"), source: source))
    XCTAssertThrowsError(try state.accept(ack([String(repeating: "x", count: CockpitCautionIdentities.maxBytes + 1)]), source: source), "An over-long identity is rejected")
    XCTAssertThrowsError(try state.accept(ack([""]), source: source), "An empty identity is rejected")
    // `ids` is allowed only on cautionAck; capabilities keeps its three-string bound.
    sequence += 1
    XCTAssertThrowsError(try state.accept(reply(load, "action", sequence, extra: ["action": "openSettings", "ids": ["a"]]), source: source))
    XCTAssertThrowsError(try FlatReply.parse(#"{"capabilities":["a","b","c","d"]}"#))
    XCTAssertThrowsError(try FlatReply.parse(#"{"other":["a"]}"#))
  }
  /// G3-96 (build 14d): CLI v0.5.59 sets `kind` on every reset event and a confirmation time on a confirmed one. The host
  /// passes them to the page unchanged, so the page's schema must type them: an enum without a type made the page's
  /// bounded validator reject every display as `data.schema`, and the cockpit never opened while a reset credit was published.
  func testG396ResetEventKindAndConfirmationReachThePageTypedAsTheSchemaRequires() throws {
    var root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    while !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures").path) { root.deleteLastPathComponent() }
    // The events are the real projector's (resetevents.CaptureEvents via swiftwire): announced direct reset, announced
    // reset credit and a confirmed credit, generated, never transcribed here.
    let data = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json"))) as? [String: Any])
    let events = try XCTUnwrap((data["details"] as? [String: Any])?["resetEvents"] as? [[String: Any]])
    XCTAssertEqual(events.map { $0["kind"] as? String }, ["reset_credit", "reset_credit", "direct_reset"])
    let wire = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: data))
    let state = CockpitBridgeState(context: try context())
    _ = try ready(state)
    let display = try object(state.display(wire, ticket: XCTUnwrap(state.queryTicket)))
    let sent = try XCTUnwrap(((display["data"] as? [String: Any])?["details"] as? [String: Any])?["resetEvents"] as? [[String: Any]])
    XCTAssertEqual(sent.map { $0["kind"] as? String }, events.map { $0["kind"] as? String })
    XCTAssertEqual(sent.map { $0["confirmedAtBasis"] as? String }, events.map { $0["confirmedAtBasis"] as? String })
    XCTAssertEqual(sent.map { $0["confirmedAt"] as? String }, events.map { $0["confirmedAt"] as? String })
    // The page validates against the generated schema; each field the host sends must name its type there.
    let schema = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("schema/app-cli/app-server.json"))) as? [String: Any])
    let event = try XCTUnwrap(((schema["$defs"] as? [String: Any])?["ResetEvent"] as? [String: Any])?["properties"] as? [String: [String: Any]])
    for field in ["kind", "confirmedAtBasis", "status"] {
      XCTAssertEqual(event[field]?["type"] as? String, "string", "ResetEvent.\(field) is typed for the page validator")
    }
    for (field, node) in event where node["type"] == nil && node["$ref"] == nil && node["anyOf"] == nil {
      XCTFail("ResetEvent.\(field) has no type; the page rejects every display that carries it")
    }
  }

  /// Cockpit recovery step 2: the real Go capture, decoded into WireCockpitData and encoded by the bridge, reaches the
  /// page unchanged (reset events included). desktop/tests/cockpit/unit/bridge.test.mjs takes the same capture through
  /// the page bridge's validation and render, so Go JSON -> Swift decode/encode -> TS validation/render holds end to end.
  func testTheGoCaptureIsSentToThePageUnchanged() throws {
    var root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    while !FileManager.default.fileExists(atPath: root.appendingPathComponent("schema/app-cli/captures").path) { root.deleteLastPathComponent() }
    let bytes = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json"))
    let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? NSDictionary)
    let wire = try WireDecoder.decode(WireCockpitData.self, from: bytes)
    let state = CockpitBridgeState(context: try context())
    _ = try ready(state)
    let display = try object(state.display(wire, ticket: XCTUnwrap(state.queryTicket)))
    let sent = try XCTUnwrap(display["data"] as? NSDictionary)
    XCTAssertEqual(sent, capture, "The host adds, drops or rewrites nothing the page validates")
    XCTAssertEqual(state.lastNonFinitePaths, [])
  }
  /// Cockpit recovery step 2: the correlated probe names this page, and only this page.
  func testTheCorrelatedProbeNamesItsPage() throws {
    let state = CockpitBridgeState(context: try context())
    XCTAssertEqual(state.probeScript,
      "const c=window.modelPlanCockpit;return c&&typeof c.state==='function'?String(c.state('\(state.pageID.uuidString)')):'missing'",
      "Only the page id is interpolated")
    XCTAssertNotEqual(state.probeScript, CockpitBridgeState(context: try context()).probeScript)
  }
}
