// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import XCTest

@testable import ModelPlanCockpitWeb

/// P2-22: te-hardware v1 over the page's delivery queue, with the real bridge state and queue and a page that answers when
/// the test says so. The page's own end is hardware-bridge.test.mjs and te-hardware-bridge.spec.mjs.
@MainActor final class CockpitHardwareLinkTests: XCTestCase {
  @MainActor private final class Shell: HardwareShell {
    let layout: ShellLayout
    var onInput: ((HardwareInput) -> Void)?
    var frames: [HardwareFrame] = []
    /// Moves focus as asked and says so, inside `apply`.
    var confirmsFocus = false
    init() throws {
      layout = try ShellLayout.decode(Data("""
        {"version":1,"family":"deck","surfaces":[{"id":"deck","width":10,"height":10,"parts":[
          {"id":"knob","kind":"knob","rect":{"x":1,"y":1,"w":2,"h":2},"section":"main","focusIndex":null,"a11yKey":null}]}]}
        """.utf8))
    }
    func apply(_ frame: HardwareFrame) {
      frames.append(frame)
      if confirmsFocus, case .focusRequest(let request)? = frame.focus { make(.focusChanged(.init(partId: request.partId))) }
    }
    /// As the shell does: the input names the view of the frame on show.
    func make(_ event: HardwareInputEvent) {
      guard let frame = frames.last else { return XCTFail("no frame on show") }
      onInput?(.init(context: frame.context, viewRevision: frame.viewRevision, event: event))
    }
    func press(_ gen: Int, _ part: String = "key-next") { make(.commit(.init(partId: part, pointerGen: gen))) }
  }

  @MainActor private final class Rig {
    struct Call { let message: [String: Any], complete: (CockpitDeliveryResult) -> Void }
    let bridge: CockpitBridgeState
    let shell: Shell
    var calls: [Call] = [], reports: [CockpitWindowFailure] = []
    var ending = false
    /// The page's output sequence; the ready receipt took 1.
    var output: UInt64 = 1
    private(set) var delivery: CockpitPageDelivery!
    var link: CockpitHardwareLink { delivery.hardware }
    let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")

    /// Every rig is a page of its own; `context` makes it one of the same engine session.
    init(context: CockpitEngineContext? = nil) throws {
      bridge = CockpitBridgeState(context: try context ?? CockpitEngineContext(sessionID: UUID(), storeEpoch: "epoch/one", generation: 7))
      shell = try Shell()
      var host = CockpitPageDelivery.Host(
        web: { nil }, ending: { [weak self] in self?.ending ?? true }, answered: {}, late: { _ in },
        report: { [weak self] failure, _, _ in self?.reports.append(failure) }, resendPlugins: {}, resend: { _ in })
      host.fake = { [weak self] in { raw, complete in
        let message = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any]
        self?.calls.append(.init(message: message ?? [:], complete: complete))
      } }
      delivery = CockpitPageDelivery(bridge: bridge, host: host)
      let load = try bridge.load(.init(theme: .night, locale: .en, profile: .full, skin: .teSilver),
                                 shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
      let request = (try JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])?["requestId"]
      var ready = header(sequence: 1)
      ready["type"] = "ready"; ready["requestId"] = request; ready["appearanceVersion"] = 2
      ready["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
      XCTAssertEqual(try bridge.accept(Self.text(ready), source: source), .ready)
      _ = try bridge.setVisibility(.init(visible: true, occluded: false, key: true))
      link.connect(shell)
      frame(.h)
      XCTAssertEqual(shell.frames.map(\.currentTier), [.h])
    }

    static func text(_ message: [String: Any]) throws -> String {
      String(decoding: try JSONSerialization.data(withJSONObject: message), as: UTF8.self)
    }
    func header(sequence: UInt64) -> [String: Any] {
      ["version": 2, "pageId": bridge.pageID.uuidString, "requestId": UUID().uuidString,
       "sessionId": bridge.context.sessionID.uuidString, "storeEpoch": bridge.context.storeEpoch,
       "generation": String(bridge.context.generation), "viewRevision": String(bridge.viewRevision), "sequence": String(sequence)]
    }
    func frameMessage(_ tier: HardwareTier, through: UInt64 = 0, focus: String? = nil,
                      preview: HardwareTier? = nil) -> [String: Any] {
      output += 1
      var frame: [String: Any] = [
        "context": bridge.hardwareView?.context ?? "", "viewRevision": Int(bridge.viewRevision),
        "lamps": [["partId": "key-next-lamp", "state": "white", "breathing": true]],
        "disabled": [["partId": "key-model-more", "reason": "No more models"]],
        "currentTier": tier.rawValue, "a11ySummary": "Quota",
      ]
      if let focus { frame["focus"] = ["kind": "focusRequest", "partId": focus] }
      if let preview { frame["previewTier"] = preview.rawValue }
      var message = header(sequence: output)
      message["type"] = "hardwareFrame"; message["through"] = String(through); message["frame"] = frame
      return message
    }
    @discardableResult func post(_ message: [String: Any]) -> Bool {
      guard let raw = try? Self.text(message) else { XCTFail("not JSON"); return false }
      return link.receive(raw, source: source)
    }
    /// The page posts a frame. `tier` tells the pictures apart.
    func frame(_ tier: HardwareTier, through: UInt64 = 0, focus: String? = nil, preview: HardwareTier? = nil) {
      post(frameMessage(tier, through: through, focus: focus, preview: preview))
    }

    func sequence(_ call: Int) -> UInt64 { UInt64(calls[call].message["sequence"] as? String ?? "") ?? 0 }
    func event(_ call: Int) -> NSDictionary? {
      (calls[call].message["input"] as? [String: Any])?["event"] as? NSDictionary
    }
    /// The page takes every call so far that waits, in order, and answers each input with a frame.
    func answerAll(from first: Int, _ tier: HardwareTier = .h) {
      var index = first
      while index < calls.count {
        if calls[index].message["type"] as? String == "hardware" { frame(tier, through: sequence(index)) }
        calls[index].complete(.accepted)
        index += 1
      }
    }
    /// The window's clear, up to the call to the page.
    func clear(adopting next: CockpitEngineContext?) throws {
      delivery.invalidate()
      delivery.send(try bridge.clear(adopting: next), clear: true)
    }
    func cleared(call: Int) throws {
      calls[call].complete(.accepted)
      output += 1
      var message = header(sequence: output)
      message["type"] = "cleared"; message["requestId"] = calls[call].message["requestId"]
      XCTAssertEqual(try bridge.accept(Self.text(message), source: source), .cleared)
    }
  }

  private func cancel(_ gen: Int, _ reason: String = "superseded", part: String = "knob") -> NSDictionary {
    ["kind": "cancel", "partId": part, "pointerGen": gen, "reason": reason]
  }
  private func drag(_ gen: Int, _ phase: HardwareDragPhase, _ tier: HardwareTier? = nil) -> HardwareInputEvent {
    .knobDrag(.init(partId: "knob", pointerGen: gen, mode: .rim, phase: phase, tier: tier))
  }

  func testOutsideTierFrameReplacesThePreviousLampsAndCarriesTheKnobStops() throws {
    let rig = try Rig()
    var message = rig.frameMessage(.h)
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    frame.removeValue(forKey: "currentTier")
    frame["recommendedTier"] = "H"
    frame["disabled"] = []
    frame["lamps"] = [["partId": "key-model-more-lamp", "state": "off"]]
    let stops: [[String: Any]] = [
      ["tier": "L", "angle": -120], ["tier": "M", "angle": -60], ["tier": "H", "angle": 0],
      ["tier": "XH", "angle": 60], ["tier": "MAX", "angle": 120], ["label": "EXTR", "angle": 180],
    ]
    frame["knobLadder"] = ["stops": stops, "currentIndex": 5] as [String: Any]
    message["frame"] = frame
    XCTAssertTrue(rig.post(message))
    XCTAssertEqual(rig.shell.frames.count, 2)
    let shown = try XCTUnwrap(rig.shell.frames.last)
    XCTAssertEqual(shown.lamps.map(\.partId), ["key-model-more-lamp"])
    XCTAssertEqual(shown.lamps.first?.state, .off)
    XCTAssertEqual(shown.knobLadder?.currentIndex, 5)
    XCTAssertEqual(shown.knobLadder?.stops.last, HardwareKnobStop(label: "EXTR", angle: 180))
  }

  func testOnlyFrameScalarsMayFollowFourContainers() throws {
    XCTAssertThrowsError(try FlatReply.parse(#"{"frame":{"knobLadder":{"stops":[{"angle":[180]}]}}}"#))
    XCTAssertThrowsError(try FlatReply.parse(#"{"plugins":{"a":{"b":[{"c":1}]}}}"#))
  }

  func testTourSurvivesFrameDeliveryAndIsClearedByNextFrame() throws {
    let rig = try Rig()
    let rectangles = [
      HardwareTourRect(x: 14, y: 46, width: 88, height: 370),
      HardwareTourRect(x: 14, y: 414, width: 340, height: 52),
      HardwareTourRect(x: 430, y: 404, width: 150, height: 124),
      HardwareTourRect(x: 104, y: 344, width: 460, height: 70),
      HardwareTourRect(x: 478, y: 14, width: 88, height: 36),
    ]
    for (index, rect) in rectangles.enumerated() {
      let step = index + 1
      var message = rig.frameMessage(.h, focus: "lcd-main")
      var frame = try XCTUnwrap(message["frame"] as? [String: Any])
      let spot = ["x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height]
      frame["tour"] = ["step": step, "rect": spot, "lockReason": "Locked during the tour", "lockedParts": ["key-alert"]] as [String: Any]
      message["frame"] = frame
      XCTAssertTrue(rig.post(message))
      XCTAssertEqual(rig.shell.frames.last?.tour, HardwareTour(step: step, rect: rect,
          lockReason: "Locked during the tour", lockedParts: ["key-alert"]))
      XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "lcd-main")))
    }

    var message = rig.frameMessage(.h)
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    let rect = ["x": 14, "y": 46, "width": 88, "height": 370]
    let invalidTours: [[String: Any]] = [
      ["step": 0, "rect": rect, "lockReason": "Locked", "lockedParts": ["key-alert"]],
      ["step": 1, "lockReason": "Locked", "lockedParts": ["key-alert"]],
      ["step": 6, "rect": rect, "lockReason": "Locked", "lockedParts": ["key-alert"]],
      ["step": 1, "rect": ["x": 80, "y": 90, "width": 0, "height": 50], "lockReason": "Locked", "lockedParts": ["key-alert"]],
    ]
    for bad in invalidTours {
      frame["tour"] = bad
      message["frame"] = frame
      XCTAssertThrowsError(try rig.bridge.acceptHardwareFrame(Rig.text(message), source: rig.source))
    }

    rig.frame(.h)
    XCTAssertNil(rig.shell.frames.last?.tour)
  }

  // MARK: inputs

  func testInputsReachThePageInOrderOneAtATimeAndOnce() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.make(.key(.init(key: "l", code: "KeyL", modifiers: [.meta], isRepeat: false)))
    rig.shell.press(2)
    XCTAssertEqual(rig.calls.count, 1)
    rig.answerAll(from: 0)
    XCTAssertEqual(rig.calls.map { $0.message["type"] as? String }, ["hardware", "hardware", "hardware"])
    XCTAssertEqual((0..<3).map { rig.event($0)?["kind"] as? String }, ["commit", "key", "commit"])
    XCTAssertEqual((0..<3).map(rig.sequence), [rig.sequence(0), rig.sequence(0) + 1, rig.sequence(0) + 2])
    XCTAssertEqual(rig.event(1), ["kind": "key", "key": "l", "code": "KeyL", "modifiers": ["meta"], "isRepeat": false])
    let input = try XCTUnwrap(rig.calls[0].message["input"] as? [String: Any])
    XCTAssertEqual(input["context"] as? String, "\(rig.bridge.pageID.uuidString)/\(rig.bridge.context.sessionID.uuidString)/7/epoch/one", "bridge.ts builds the same string")
    // A second completion of the same call changes nothing.
    rig.calls[0].complete(.rejected)
    XCTAssertEqual(rig.calls.count, 3)
  }

  func testAnInputCarriesTheWindowStateItWasMadeIn() throws {
    let rig = try Rig()
    rig.shell.press(1)
    _ = try rig.bridge.setVisibility(.init(visible: true, occluded: false, key: false))
    rig.shell.make(.cancel(.init(partId: "knob", pointerGen: 2, reason: .windowResignedKey)))
    rig.answerAll(from: 0)
    XCTAssertEqual(rig.calls.map { $0.message["key"] as? Bool }, [true, false])
    XCTAssertEqual(rig.calls.map { $0.message["visible"] as? Bool }, [true, true])
    XCTAssertEqual(rig.calls.map { $0.message["occluded"] as? Bool }, [false, false])
  }

  func testPointerNumbersGrowOverEveryPart() throws {
    let rig = try Rig()
    XCTAssertEqual((0..<3).map { _ in rig.link.nextPointerGen() }, [1, 2, 3])
  }

  // MARK: frames

  func testAFrameWaitsUntilThePageHasTakenEveryInputSent() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.press(2)
    rig.frame(.l)
    XCTAssertEqual(rig.shell.frames.count, 1, "drawn before either input")
    rig.calls[0].complete(.accepted)
    rig.frame(.m, through: rig.sequence(0))
    XCTAssertEqual(rig.shell.frames.count, 1, "drawn before the second input")
    rig.calls[1].complete(.accepted)
    XCTAssertEqual(rig.shell.frames.count, 1, "the call returning is not the answer")
    rig.frame(.xh, through: rig.sequence(1))
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .xh], "only the newest is shown")
    rig.frame(.max, through: rig.sequence(1))
    XCTAssertEqual(rig.shell.frames.last?.currentTier, .max, "a change of the page's own")
  }

  func testARefusedInputIsAcknowledgedWithoutAFrame() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.calls[0].complete(.rejected)
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .h], "the shell may have moved ahead: the last frame decides")
    rig.shell.press(2)
    rig.frame(.l)
    rig.calls[1].complete(.rejected)
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .h, .l], "the frame that waited for the refused input")
    XCTAssertEqual(rig.reports, [])
  }

  func testFocusOutlivesItsFrameAndIsHandedOverOnce() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.press(2)
    rig.calls[0].complete(.accepted)
    rig.frame(.l, through: rig.sequence(0), focus: "key-alert")
    rig.frame(.m, through: rig.sequence(1))
    XCTAssertEqual(rig.shell.frames.count, 2)
    XCTAssertEqual(rig.shell.frames[1].currentTier, .m)
    XCTAssertEqual(rig.shell.frames[1].focus, .focusRequest(.init(partId: "key-alert")))
    rig.frame(.h, through: rig.sequence(1))
    XCTAssertNil(rig.shell.frames[2].focus)
    rig.calls[1].complete(.accepted)
    // Put back after a refusal: the picture again, not the focus.
    rig.frame(.xh, through: rig.sequence(1), focus: "knob")
    rig.shell.press(3)
    rig.calls[2].complete(.rejected)
    XCTAssertEqual(rig.shell.frames.suffix(2).map(\.currentTier), [.xh, .xh])
    XCTAssertNil(rig.shell.frames.last?.focus)
  }

  func testTheNewestFocusWinsAndAMoveByTheUserRetiresAnOlderOne() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.press(2)
    rig.calls[0].complete(.accepted)
    rig.frame(.l, through: rig.sequence(0), focus: "key-alert")
    rig.calls[1].complete(.accepted)
    rig.frame(.m, through: rig.sequence(1), focus: "knob")
    XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "knob")))

    rig.shell.press(3)
    rig.shell.make(.focusChanged(.init(partId: "key-close")))
    rig.calls[2].complete(.accepted)
    rig.frame(.l, through: rig.sequence(2), focus: "key-alert")
    rig.calls[3].complete(.accepted)
    rig.frame(.m, through: rig.sequence(3))
    XCTAssertEqual(rig.shell.frames.last?.currentTier, .m)
    XCTAssertNil(rig.shell.frames.last?.focus, "the page asked before it heard of the move")
    rig.frame(.h, through: rig.sequence(3), focus: "key-alert")
    XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "key-alert")))
  }

  func testEveryRequestIsConfirmedAlsoForThePartThatHasFocus() throws {
    let rig = try Rig()
    rig.shell.confirmsFocus = true
    for call in 0..<2 {
      rig.frame(.l, through: call == 0 ? 0 : rig.sequence(call - 1), focus: "key-alert")
      XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "key-alert")))
      XCTAssertEqual(rig.calls.count, call + 1)
      XCTAssertEqual(rig.event(call), ["kind": "focusChanged", "partId": "key-alert"])
      rig.calls[call].complete(.accepted)
    }
  }

  func testAConfirmationDoesNotRetireANewerRequest() throws {
    let rig = try Rig()
    rig.shell.confirmsFocus = true
    rig.frame(.l, focus: "key-sub-1")
    // Asked before the page heard of the first confirmation.
    rig.frame(.m, focus: "key-sub-2")
    rig.frame(.m, through: rig.sequence(0))
    XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "key-sub-2")))
    rig.calls[0].complete(.accepted)
    XCTAssertEqual(rig.event(1), ["kind": "focusChanged", "partId": "key-sub-2"])
  }

  func testARequestWithoutAnInputMovesFocusBeforeTheNextKey() throws {
    let rig = try Rig()
    rig.shell.confirmsFocus = true
    rig.frame(.h, focus: "key-sub-1")
    XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "key-sub-1")), "handed over before receive returns")
    rig.shell.make(.key(.init(key: "ArrowDown", code: "ArrowDown", modifiers: [], isRepeat: false)))
    rig.answerAll(from: 0)
    XCTAssertEqual((0..<2).map { rig.event($0)?["kind"] as? String }, ["focusChanged", "key"])
  }

  func testAMoveDuringAClearOutlivesTheRequestThePageRepeats() throws {
    let rig = try Rig()
    rig.frame(.h, focus: "key-alert")
    try rig.clear(adopting: rig.bridge.context)
    rig.shell.make(.focusChanged(.init(partId: "key-close")))
    try rig.cleared(call: 0)
    rig.frame(.m, focus: "key-alert")
    XCTAssertEqual(rig.shell.frames.last?.currentTier, .m)
    XCTAssertNil(rig.shell.frames.last?.focus)
    XCTAssertEqual(rig.event(1), ["kind": "focusChanged", "partId": "key-close"])
  }

  func testRepeatedAndReorderedFrames() throws {
    let rig = try Rig()
    let older = rig.frameMessage(.l, focus: "key-alert"), newer = rig.frameMessage(.m)
    XCTAssertTrue(rig.post(newer))
    XCTAssertTrue(rig.post(older))
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .m, .m], "the late one brings only its focus")
    XCTAssertEqual(rig.shell.frames.last?.focus, .focusRequest(.init(partId: "key-alert")))
    XCTAssertTrue(rig.post(newer))
    XCTAssertTrue(rig.post(older))
    XCTAssertEqual(rig.shell.frames.count, 3)
  }

  func testOnlyAnExactV1FrameOfThisPageIsShown() throws {
    let rig = try Rig()
    func change(_ edit: (inout [String: Any]) -> Void) -> [String: Any] {
      var message = rig.frameMessage(.l)
      edit(&message)
      return message
    }
    func changeFrame(_ key: String, _ value: Any) -> [String: Any] {
      change { message in
        var frame = message["frame"] as? [String: Any] ?? [:]
        frame[key] = value
        message["frame"] = frame
      }
    }
    for message in [
      changeFrame("extra", true), changeFrame("previewTier", NSNull()), changeFrame("previewTier", "XL"), changeFrame("sliderPosition", 3),
      changeFrame("inputLock", ["reason": "Reminders", "allowedParts": [""]]),
      changeFrame("context", "another"), changeFrame("viewRevision", 9), change { $0["through"] = "9999" }, change { $0["through"] = nil },
      change { $0["extra"] = "x" }, change { $0["pageId"] = UUID().uuidString }, change { $0["generation"] = "6" },
    ] {
      XCTAssertTrue(rig.post(message), "a hardware frame, whatever is in it, is not for the other receiver")
      XCTAssertEqual(rig.shell.frames.count, 1, "\(message)")
    }
    XCTAssertFalse(rig.post(change { $0["type"] = "rendered"; $0["frame"] = nil; $0["through"] = nil }))
    XCTAssertFalse(rig.link.receive(try Rig.text(rig.frameMessage(.l)).replacingOccurrences(of: "\"type\":\"hardwareFrame\"", with: #""a":"\"type\":\"hardwareFrame\"""#), source: rig.source))
    XCTAssertTrue(rig.link.receive(try Rig.text(rig.frameMessage(.l)), source: .init(mainFrame: false, origin: rig.source.origin)))
    XCTAssertEqual(rig.shell.frames.count, 1)
    rig.frame(.m)
    XCTAssertEqual(rig.shell.frames.count, 2)
  }

  func testTheShellGetsEveryFieldThePageSent() throws {
    let rig = try Rig()
    var message = rig.frameMessage(.m, focus: "knob")
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    frame["previewTier"] = "XH"; frame["recommendedTier"] = "H"; frame["sliderPosition"] = 1
    frame["inputLock"] = ["reason": "Reminders", "allowedParts": ["key-alert", "key-page-usage"]] as [String: Any]
    // More than any Deck has parts: the limits of a reply leave room for them.
    frame["legends"] = (1...24).map { ["partId": "key-\($0)", "text": "GPT\nSol", "detail": "XH", "icon": "openai", "recommended": true, "dimmed": false] as [String: Any] }
    message["frame"] = frame
    rig.post(message)
    let shown = try JSONSerialization.jsonObject(with: JSONEncoder().encode(XCTUnwrap(rig.shell.frames.last)))
    XCTAssertEqual(shown as? NSDictionary, frame as NSDictionary)
  }

  func testTheShellPreservesAnUnobservedFallbackTier() throws {
    let rig = try Rig()
    var message = rig.frameMessage(.m, focus: "knob")
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    frame["currentTier"] = nil
    frame["fallbackTier"] = "XH"
    message["frame"] = frame
    XCTAssertTrue(rig.post(message))
    let shown = try JSONSerialization.jsonObject(with: JSONEncoder().encode(XCTUnwrap(rig.shell.frames.last)))
    XCTAssertEqual(shown as? NSDictionary, frame as NSDictionary)
  }

  // MARK: a new view

  func testAClearWithAnInputInFlightLeavesTheOldViewBehind() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.press(2)
    let late = rig.frameMessage(.l, through: rig.sequence(0), focus: "key-alert")
    try rig.clear(adopting: .init(sessionID: rig.bridge.context.sessionID, storeEpoch: "epoch/one", generation: 8))
    XCTAssertEqual(rig.calls.count, 1, "the call in flight ends first")
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .h], "the dropped presses did not count: the picture on show, again")
    rig.shell.frames.removeFirst()
    rig.post(late)
    rig.calls[0].complete(.accepted)
    XCTAssertEqual(rig.calls.map { $0.message["type"] as? String }, ["hardware", "clear"], "the queued press is gone")
    // The shell still shows the old view while the clear is on its way.
    rig.shell.press(3)
    XCTAssertEqual(rig.calls.count, 2)
    XCTAssertEqual(rig.shell.frames.count, 1, "nothing of the old view is shown again")
    try rig.cleared(call: 1)
    rig.shell.press(4)
    XCTAssertEqual(rig.calls.count, 2, "until the shell shows the new view, its presses are for the old one")
    rig.frame(.m)
    XCTAssertEqual(rig.shell.frames.map(\.currentTier), [.h, .m], "nothing of the old view holds the new frame back")
    XCTAssertNil(rig.shell.frames.last?.focus)
    XCTAssertTrue(try XCTUnwrap(rig.shell.frames.last).context.contains("/8/"))
    rig.shell.press(5)
    XCTAssertEqual(rig.event(2), ["kind": "commit", "partId": "key-next", "pointerGen": 5])
    rig.post(late)
    XCTAssertEqual(rig.shell.frames.count, 2)
  }

  func testAReceiptBehindAFrameIsStillTaken() throws {
    let rig = try Rig()
    try rig.clear(adopting: rig.bridge.context)
    rig.calls[0].complete(.accepted)
    var receipt = rig.header(sequence: rig.output + 1)
    receipt["type"] = "cleared"; receipt["requestId"] = rig.calls[0].message["requestId"]
    rig.output += 1
    rig.frame(.m)
    XCTAssertEqual(try rig.bridge.accept(Rig.text(receipt), source: rig.source), .cleared)
  }

  func testAnEngineRestartKeepsThePageUsableAndTheFocusKnown() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.make(.focusChanged(.init(partId: "key-all")))
    try rig.clear(adopting: nil)
    rig.calls[0].complete(.accepted)
    rig.shell.make(.focusChanged(.init(partId: "key-close")))
    try rig.cleared(call: 1)
    XCTAssertTrue(rig.bridge.blocked && rig.bridge.clearedAwaitingFloor)
    rig.frame(.l)
    XCTAssertEqual(rig.event(2), ["kind": "focusChanged", "partId": "key-close"], "the last focus, once, although the clear overtook it")
    rig.shell.press(2, "key-close")
    rig.answerAll(from: 2)
    XCTAssertEqual(rig.calls.count, 4)
    XCTAssertEqual(rig.event(3)?["partId"] as? String, "key-close")
    // The engine is back with another context.
    try rig.clear(adopting: .init(sessionID: UUID(), storeEpoch: "epoch/two", generation: 1))
    try rig.cleared(call: 4)
    rig.frame(.max)
    XCTAssertEqual(rig.shell.frames.last?.currentTier, .max)
    rig.shell.press(3)
    XCTAssertEqual(rig.calls.count, 6)
  }

  func testAReloadedPageTakesNothingFromTheOldOne() throws {
    let old = try Rig()
    old.shell.press(1)
    let late = old.frameMessage(.l, through: old.sequence(0))
    let input = HardwareInput(context: old.shell.frames[0].context, viewRevision: 0, event: .commit(.init(partId: "key-next", pointerGen: 2)))
    let new = try Rig()
    XCTAssertTrue(new.post(late))
    XCTAssertEqual(new.shell.frames.count, 1)
    new.link.send(input)
    XCTAssertEqual(new.calls.count, 0, "a press made on the old page")
    // Teardown: the window ends the page, then drops its queue.
    old.ending = true
    old.delivery.invalidate()
    old.bridge.dispose()
    old.calls[0].complete(.accepted)
    old.post(late)
    old.shell.press(3)
    XCTAssertEqual(old.calls.count, 1)
    XCTAssertEqual(old.shell.frames.count, 1)
  }

  /// A web page replaced while the engine goes on: the same engine context, and both pages start at revision 0.
  func testAReplacedPageOfTheSameEngineSessionTakesNothingFromTheOldOne() throws {
    let old = try Rig()
    old.shell.press(40)
    let late = old.frameMessage(.l, through: 0, focus: "key-alert")
    let onTheOldPage = old.shell.frames[0]
    let new = try Rig(context: old.bridge.context)
    XCTAssertEqual(new.bridge.context, old.bridge.context)
    XCTAssertEqual(new.shell.frames[0].viewRevision, onTheOldPage.viewRevision)
    new.frame(.m, focus: "key-all")
    let shown = new.shell.frames.count
    let events: [HardwareInputEvent] = [
      .commit(.init(partId: "key-next", pointerGen: 41)), .focusChanged(.init(partId: "key-close")),
      .cancel(.init(partId: "knob", pointerGen: 42, reason: .superseded)), drag(43, .ended, .max),
      .knobHold(.init(partId: "knob", phase: .ended)),
    ]
    for event in events { new.link.send(.init(context: onTheOldPage.context, viewRevision: onTheOldPage.viewRevision, event: event)) }
    XCTAssertTrue(new.post(late))
    XCTAssertEqual(new.calls.count, 0)
    XCTAssertTrue(new.shell.frames.dropFirst(shown).allSatisfy { $0.currentTier == .m }, "only this page's picture, again")
    XCTAssertTrue(new.shell.frames.allSatisfy { $0.context == new.bridge.hardwareView?.context })
    // Fresh input works, numbered from 1, and nothing of the old page goes before or after it.
    new.shell.press(1)
    new.shell.make(.focusChanged(.init(partId: "key-all")))
    new.answerAll(from: 0)
    XCTAssertEqual(new.calls.count, 2)
    XCTAssertEqual(new.event(0), ["kind": "commit", "partId": "key-next", "pointerGen": 1])
    XCTAssertEqual(new.event(1), ["kind": "focusChanged", "partId": "key-all"])
    // The page that ended has nothing to show to anybody.
    old.bridge.dispose()
    let another = try Shell()
    old.link.connect(another)
    XCTAssertEqual(another.frames.count, 0)
  }

  /// The bridge's view moves on inside `clear`, before the page has heard of it and before anything else asks the link.
  func testAShellThatConnectsAfterAClearGetsNothingOfTheOldView() throws {
    for held in [false, true] {
      for generation: UInt64 in [7, 8] {
        let rig = try Rig()
        if held { rig.shell.press(1) }
        rig.frame(.m, focus: "key-alert")
        XCTAssertEqual(rig.shell.frames.last?.currentTier, held ? .h : .m)
        let session = rig.bridge.context.sessionID
        _ = try rig.bridge.clear(adopting: .init(sessionID: session, storeEpoch: "epoch/one", generation: generation))
        let late = try Shell()
        rig.link.connect(late)
        XCTAssertEqual(late.frames.count, 0, "held \(held), generation \(generation)")
        rig.frame(.l)
        XCTAssertEqual(late.frames.map(\.currentTier), [.l], "held \(held), generation \(generation)")
        XCTAssertNil(late.frames.last?.focus)
      }
    }
  }

  // MARK: what cannot be delivered

  func testACallThatDiedIsNotRepeatedButItsGestureEnds() throws {
    let rig = try Rig()
    rig.shell.make(drag(4, .began))
    rig.shell.make(drag(4, .ended, .xh))
    rig.answerAll(from: 0, .h)
    rig.shell.make(drag(5, .began))
    rig.calls[2].complete(.accepted)
    rig.frame(.h, through: rig.sequence(2))
    rig.shell.make(drag(5, .ended, .max))
    let shown = rig.shell.frames.count
    rig.calls[3].complete(.failed)
    XCTAssertEqual(rig.event(4), cancel(5), "nobody knows how far it got: the page ends the drag where it began")
    XCTAssertEqual(rig.shell.frames.count, shown + 1)
    rig.answerAll(from: 4)
    XCTAssertEqual(rig.calls.count, 5)
    // A press that died is not made up for.
    rig.shell.press(6)
    rig.calls[5].complete(.failed)
    XCTAssertEqual(rig.calls.count, 6)
    XCTAssertEqual(rig.reports, [])
  }

  func testAFullQueueRefusesTheInputAndKeepsTheOrder() throws {
    let rig = try Rig()
    rig.shell.make(drag(1, .began))
    for gen in 2...32 { rig.shell.press(gen) }
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.shell.press(33)
    rig.shell.make(drag(1, .ended, .max))
    rig.shell.make(.focusChanged(.init(partId: "key-all")))
    rig.shell.make(.focusChanged(.init(partId: "key-close")))
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.answerAll(from: 0)
    // 32 admitted; then what the page must still hear; never the press that was refused.
    XCTAssertEqual(rig.calls.count, 34)
    XCTAssertEqual((1..<32).map { rig.event($0)?["pointerGen"] as? Int }, (2...32).map { $0 })
    XCTAssertEqual(rig.event(32), cancel(1))
    XCTAssertEqual(rig.event(33), ["kind": "focusChanged", "partId": "key-close"])
    XCTAssertEqual(rig.delivery.outstanding, 0)
    let shown = rig.shell.frames.count
    rig.frame(.l, through: rig.sequence(33))
    XCTAssertEqual(rig.shell.frames.count, shown + 1, "no refused input holds a frame back")
    rig.shell.press(34)
    XCTAssertEqual(rig.event(34)?["pointerGen"] as? Int, 34)
  }

  func testWhatIsOwedGoesBeforeTheNextInput() throws {
    let rig = try Rig()
    rig.shell.make(.knobHold(.init(partId: "knob", phase: .started)))
    rig.shell.press(3)
    rig.shell.make(.knobHold(.init(partId: "knob", phase: .ended)))
    // Hidden without a clear: the queue goes, the view stays.
    rig.delivery.invalidate()
    rig.calls[0].complete(.accepted)
    XCTAssertEqual(rig.calls.count, 1)
    rig.frame(.l, through: rig.sequence(0))
    XCTAssertEqual(rig.shell.frames.last?.currentTier, .l, "dropped inputs hold no frame back")
    rig.answerAll(from: 1)
    rig.shell.press(4)
    rig.answerAll(from: 2)
    XCTAssertEqual(rig.calls.count, 3)
    XCTAssertEqual(rig.event(1), cancel(3), "numbered like the newest input sent, so press 4 still counts")
    XCTAssertEqual(rig.event(2)?["pointerGen"] as? Int, 4)
  }

  /// #4273: the small display is state. A value that found no room is told later; an older one is never told after a newer.
  func testAFullQueueStillTellsThePageTheLastDisplayAndTheFrameKeepsItsFace() throws {
    let rig = try Rig()
    for gen in 1...32 { rig.shell.press(gen) }
    for display in [HardwareLaunchDisplayState.preparing, .waiting, .normal] { rig.shell.make(.launchDisplay(.init(display: display))) }
    rig.answerAll(from: 0)
    XCTAssertEqual(rig.calls.count, 33)
    XCTAssertEqual(rig.event(32), ["kind": "launchDisplay", "display": "normal"])
    var message = rig.frameMessage(.h, through: rig.sequence(32))
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    frame["knobFace"] = "button"
    message["frame"] = frame
    rig.post(message)
    XCTAssertEqual(rig.shell.frames.last?.knobFace, .button)
  }

  func testOrdinaryDeliveryMakesRoomForTheLastLaunchDisplayWithoutAnotherHardwareMessage() throws {
    let rig = try Rig()
    for _ in 0..<32 { rig.delivery.send(#"{"type":"tick"}"#) }
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.shell.make(.launchDisplay(.init(display: .preparing)))
    rig.shell.make(.launchDisplay(.init(display: .waiting)))
    // No hardware frame or input: the first ordinary completion must take the owed display.
    rig.calls[0].complete(.accepted)
    XCTAssertEqual(rig.delivery.outstanding, 32)
    for index in 1..<32 { rig.calls[index].complete(.accepted) }
    XCTAssertEqual(rig.calls.count, 33)
    XCTAssertEqual(rig.event(rig.calls.count - 1), ["kind": "launchDisplay", "display": "waiting"])
  }

  /// An older value on its way to the page does not hide a newer one that found no room, and does not come back over it
  /// when its call fails.
  func testANewerSmallDisplayIsKeptWhileAnOlderOneIsStillOnItsWay() throws {
    for olderFails in [false, true] {
      let rig = try Rig()
      if olderFails { rig.shell.make(.launchDisplay(.init(display: .preparing))) }
      for gen in 1...31 { rig.shell.press(gen) }
      if !olderFails { rig.shell.make(.launchDisplay(.init(display: .preparing))) }
      for display in [HardwareLaunchDisplayState.waiting, .normal] { rig.shell.make(.launchDisplay(.init(display: display))) }
      if olderFails { rig.calls[0].complete(.failed) }
      rig.answerAll(from: olderFails ? 1 : 0)
      let displays = rig.calls.indices.compactMap { rig.event($0)?["display"] as? String }
      XCTAssertEqual(displays, ["preparing", "normal"], "the older call fails: \(olderFails)")
    }
  }

  // MARK: the end of a knob preview (#4295)

  private let previewExit = HardwareInputEvent.knobPreviewExit(.init(partId: "knob"))
  private func kind(_ rig: Rig, _ call: Int) -> String? { rig.event(call)?["kind"] as? String }

  /// Covering the Deck drops the queue right after the shell ended its preview there.
  func testTheEndOfAPreviewSurvivesACoverAndHoldsTheShellBackUntilThePageShowsIt() throws {
    let rig = try Rig()
    rig.shell.press(1)
    rig.shell.make(previewExit)
    XCTAssertEqual(rig.calls.count, 1, "the exit waits behind the press")
    rig.link.pauseInput()
    rig.delivery.invalidate()
    rig.calls[0].complete(.accepted)
    rig.frame(.h, through: rig.sequence(0))
    var resumed = 0
    rig.link.resumeAfterTerminations { resumed += 1 }
    XCTAssertEqual(rig.calls.count, 2)
    XCTAssertEqual(kind(rig, 1), "knobPreviewExit")
    XCTAssertEqual(resumed, 0, "the frame on show may still have the preview")
    rig.answerAll(from: 1)
    XCTAssertEqual(resumed, 1)
    XCTAssertEqual(rig.calls.count, 2, "and it is sent once")
  }

  func testCoverDoesNotReplayAnAcceptedExitOverAnInFlightTurn() throws {
    let rig = try Rig()
    rig.shell.make(previewExit)
    rig.calls[0].complete(.accepted) // The page's frame is still on its way.
    rig.shell.make(.knobStep(.init(partId: "knob", tier: .xh)))
    XCTAssertEqual(kind(rig, 1), "knobStep")
    rig.link.pauseInput()
    rig.delivery.invalidate()
    rig.calls[1].complete(.accepted)
    rig.frame(.h, through: rig.sequence(1), preview: .xh)
    var resumed = false
    rig.link.resumeAfterTerminations { resumed = true }
    XCTAssertTrue(resumed)
    XCTAssertEqual(rig.calls.count, 2)
    XCTAssertEqual(rig.shell.frames.last?.previewTier, .xh)
  }

  func testCoverStillOwesAnExitWhenTheLaterTurnWasQueuedBehindIt() throws {
    let rig = try Rig()
    rig.shell.make(previewExit)
    rig.shell.make(.knobStep(.init(partId: "knob", tier: .xh)))
    rig.link.pauseInput()
    rig.delivery.invalidate()
    rig.calls[0].complete(.failed)
    rig.link.resumeAfterTerminations {}
    XCTAssertEqual(rig.calls.count, 2)
    XCTAssertEqual(kind(rig, 1), "knobPreviewExit")
  }

  func testLateExitFrameDuringCoverCannotEndTheInFlightScrollPreview() throws {
    let rig = try Rig()
    rig.shell.make(previewExit)
    rig.calls[0].complete(.accepted)
    rig.shell.make(.knobScroll(.init(partId: "knob", source: .wheel, tier: .xh)))
    XCTAssertEqual(kind(rig, 1), "knobScroll")
    rig.link.pauseInput()
    rig.delivery.invalidate()
    rig.frame(.h, through: rig.sequence(0))
    var resumed = false
    rig.link.resumeAfterTerminations { resumed = true }
    rig.calls[1].complete(.accepted)
    rig.frame(.h, through: rig.sequence(1), preview: .xh)
    XCTAssertTrue(resumed)
    XCTAssertEqual(rig.calls.count, 2, "the accepted exit must not be sent again")
    XCTAssertEqual(rig.shell.frames.last?.previewTier, .xh)
  }

  func testAFailedEndOfAPreviewNeverEndsTheNextOne() throws {
    let rig = try Rig()
    rig.shell.make(previewExit)
    rig.calls[0].complete(.failed)
    XCTAssertEqual(kind(rig, 1), "knobPreviewExit", "nobody knows how far it got")
    rig.answerAll(from: 1)
    // Here the next preview is already queued behind the call that dies.
    rig.shell.make(previewExit)
    rig.shell.make(.knobStep(.init(partId: "knob", tier: .max)))
    rig.calls[2].complete(.failed)
    rig.answerAll(from: 3)
    XCTAssertEqual(rig.calls.count, 4)
    XCTAssertEqual(kind(rig, 3), "knobStep")
  }

  // MARK: the end of a trackpad gesture on the tape (it has no pointer number)

  private func tape(_ phase: HardwareTapeScrollPhase, _ delta: Int = 0) -> HardwareInputEvent {
    .tapeScroll(.init(phase: phase, x: 150, y: 320, delta: delta))
  }
  private func tapePhases(_ rig: Rig) -> [String] {
    rig.calls.indices.compactMap { index in
      guard let event = rig.event(index), event["kind"] as? String == "tapeScroll" else { return nil }
      return event["phase"] as? String
    }
  }

  func testAFullQueueStillDeliversTheEndOfATapeGestureOnce() throws {
    let rig = try Rig()
    rig.shell.make(tape(.began))
    for delta in 1...31 { rig.shell.make(tape(.changed, delta)) }
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.shell.make(tape(.ended))
    // The next gesture starts and ends while the queue is still full: none of it reaches the page, and one end is enough.
    rig.shell.make(tape(.began))
    rig.shell.make(tape(.ended))
    rig.answerAll(from: 0)
    XCTAssertEqual(tapePhases(rig), ["began"] + Array(repeating: "changed", count: 31) + ["ended"])
    XCTAssertEqual(rig.delivery.outstanding, 0)
  }

  func testAQueueFullOfOtherMessagesStillDeliversTheEndOfATapeGesture() throws {
    let rig = try Rig()
    rig.shell.make(tape(.began))
    rig.answerAll(from: 0)
    for _ in 0..<32 { rig.delivery.send(#"{"type":"tick"}"#) }
    rig.shell.make(tape(.ended))
    XCTAssertEqual(tapePhases(rig), ["began"])
    // No frame and no new input: the first call that completes makes room, and the end takes it before a refill can.
    rig.calls[1].complete(.accepted)
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.delivery.send(#"{"type":"tick"}"#)
    XCTAssertEqual(rig.delivery.outstanding, 32, "the refill is the one that is refused")
    rig.answerAll(from: 2)
    XCTAssertEqual(tapePhases(rig), ["began", "ended"])
    XCTAssertEqual(rig.delivery.outstanding, 0)
  }

  func testTheOwedEndOfATapeGestureSurvivesASecondLossAndGoesBeforeTheNextGesture() throws {
    let rig = try Rig()
    rig.shell.make(tape(.began))
    rig.answerAll(from: 0)
    for gen in 1...32 { rig.shell.press(gen) }
    rig.shell.make(tape(.ended))
    // The end gets the first free place, and the queue is dropped (hidden without a clear) before the page has it.
    rig.frame(.h, through: rig.sequence(1))
    rig.calls[1].complete(.accepted)
    XCTAssertEqual(rig.delivery.outstanding, 32)
    rig.delivery.invalidate()
    rig.calls[2].complete(.accepted)
    XCTAssertEqual(tapePhases(rig), ["began"])
    rig.shell.make(tape(.began))
    rig.shell.make(tape(.changed, 5))
    rig.answerAll(from: 3)
    XCTAssertEqual(tapePhases(rig), ["began", "ended", "began", "changed"])
  }

  func testAFailedEndOfATapeGestureNeverEndsTheNextOne() throws {
    let rig = try Rig()
    rig.shell.make(tape(.began))
    rig.answerAll(from: 0)
    rig.shell.make(tape(.ended))
    rig.calls[1].complete(.failed)
    rig.answerAll(from: 2)
    XCTAssertEqual(tapePhases(rig), ["began", "ended", "ended"], "nobody knows how far it got")
    // Here the next gesture is already queued behind the call that dies: its own end releases the tape.
    rig.shell.make(tape(.began))
    rig.answerAll(from: 3)
    rig.shell.make(tape(.ended))
    rig.shell.make(tape(.began))
    rig.calls[4].complete(.failed)
    rig.shell.make(tape(.changed, 5))
    rig.shell.make(tape(.ended))
    rig.answerAll(from: 5)
    XCTAssertEqual(tapePhases(rig).dropFirst(3), ["began", "ended", "began", "changed", "ended"])
  }

  func testAClearDropsTheOwedEndOfATapeGesture() throws {
    let rig = try Rig()
    rig.shell.make(tape(.began))
    rig.answerAll(from: 0)
    for gen in 1...32 { rig.shell.press(gen) }
    rig.shell.make(tape(.ended))
    try rig.clear(adopting: nil)
    rig.calls[1].complete(.accepted)
    try rig.cleared(call: 2)
    rig.frame(.h)
    rig.shell.make(tape(.began))
    rig.answerAll(from: 3)
    XCTAssertEqual(tapePhases(rig), ["began", "began"], "the page's clear ended the old gesture")
  }

  func testAShellThatConnectsLateGetsTheNewestFrame() throws {
    let rig = try Rig()
    rig.frame(.m)
    let next = try Shell()
    rig.link.connect(next)
    XCTAssertEqual(next.frames.map(\.currentTier), [.m])
    rig.frame(.l)
    XCTAssertEqual(next.frames.map(\.currentTier), [.m, .l])
    XCTAssertEqual(rig.shell.frames.count, 2)
  }

  /// The warm paint: the page draws while hidden, the window blanks the shell and takes it off, and puts it back on open.
  func testAShellThatComesBackShowsTheLastFrameWithoutThePage() throws {
    let rig = try Rig()
    var message = rig.frameMessage(.m, focus: "knob")
    var frame = try XCTUnwrap(message["frame"] as? [String: Any])
    frame["legends"] = [["partId": "key-all", "text": "All"]]; frame["sliderPosition"] = 1
    message["frame"] = frame
    rig.post(message)
    let painted = try XCTUnwrap(rig.shell.frames.last)
    rig.delivery.invalidate()
    rig.link.connect(rig.shell)
    XCTAssertEqual(rig.shell.frames.count, 3)
    let again = try XCTUnwrap(rig.shell.frames.last)
    XCTAssertEqual([again.context, again.a11ySummary], [painted.context, painted.a11ySummary])
    XCTAssertEqual(again.legends, painted.legends)
    XCTAssertEqual(again.lamps, painted.lamps)
    XCTAssertEqual(again.disabled, painted.disabled)
    XCTAssertEqual([again.currentTier, again.previewTier], [.m, nil])
    XCTAssertEqual(again.sliderPosition, 1)
    XCTAssertNil(again.focus, "focus was handed over once")
    XCTAssertTrue(rig.calls.isEmpty, "nothing was asked of the page")
  }

  func testAShellThatComesBackNeverShowsAFrameFromBeforeAClear() throws {
    let rig = try Rig()
    rig.frame(.m)
    let next = try CockpitEngineContext(sessionID: rig.bridge.context.sessionID, storeEpoch: "epoch/two", generation: 8)
    try rig.clear(adopting: next)
    let blanked = rig.shell.frames.count
    rig.link.connect(rig.shell)
    XCTAssertEqual(rig.shell.frames.count, blanked, "while the clear is on its way")
    try rig.cleared(call: 0)
    rig.link.connect(rig.shell)
    XCTAssertEqual(rig.shell.frames.count, blanked, "and before the new view has a frame")
    rig.frame(.l)
    rig.link.connect(rig.shell)
    XCTAssertEqual(rig.shell.frames.suffix(2).map(\.currentTier), [.l, .l])
  }
}
