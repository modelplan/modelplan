// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import XCTest

final class HardwareV1Tests: XCTestCase {
  func testD833HardwareV1JSONRoundTrip() throws {
    let inputs = #"""
      [
        {"context":"deck-1","viewRevision":42,"event":{"kind":"commit","partId":"key-close","pointerGen":7}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"cancel","partId":"key-close","pointerGen":7,"reason":"windowResignedKey"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobStep","partId":"knob","tier":"H"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobDrag","partId":"knob","pointerGen":8,"mode":"rim","phase":"changed","tier":"XH"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobScroll","partId":"knob","source":"trackpad","tier":"MAX"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobHold","partId":"knob","phase":"started"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobPreviewExit","partId":"knob"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"knobEndStop","partId":"knob","direction":"increase"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"slider","partId":"range-lever","phase":"committed","position":2}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"key","key":"Enter","code":"Enter","modifiers":["meta","shift","control","alt"],"isRepeat":false}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"focusChanged","partId":"lcd-main"}},
        {"context":"deck-1","viewRevision":42,"event":{"kind":"launchDisplay","display":"three"}}
      ]
      """#
    let frames = #"""
      [
        {"context":"deck-1","viewRevision":42,"lamps":[{"partId":"key-all-lamp","state":"orange"},{"partId":"key-sub-1-lamp","state":"white","breathing":true},{"partId":"key-next-lamp","state":"off"}],"disabled":[{"partId":"key-next","reason":"单页"}],"legends":[{"partId":"key-sub-1","text":"1","icon":"claude","dimmed":true},{"partId":"key-model-1","text":"Claude\nOpus","detail":"XH","recommended":true},{"partId":"key-model-more","text":"更多","detail":"+5"}],"currentTier":"M","previewTier":"H","recommendedTier":"XH","knobFace":"button","sliderPosition":2,"a11ySummary":"当前 M，预演 H","focus":{"kind":"focusExit","partId":"lcd-main","direction":"next"}},
        {"context":"deck-1","viewRevision":43,"lamps":[],"disabled":[],"a11ySummary":"无档位","focus":{"kind":"focusRequest","partId":"key-alert"}}
      ]
      """#

    try assertRoundTrip([HardwareInput].self, json: inputs)
    try assertRoundTrip([HardwareFrame].self, json: frames)
    let unsupported = inputs.replacingOccurrences(of: #""kind":"commit""#, with: #""kind":"unknown""#)
    XCTAssertThrowsError(try JSONDecoder().decode([HardwareInput].self, from: Data(unsupported.utf8)))
  }

  func testAFrameWithoutAKnobFaceKeepsTheKnob() throws {
    let frame = #"{"context":"deck-1","viewRevision":1,"lamps":[],"disabled":[],"a11ySummary":""}"#
    XCTAssertNil(try JSONDecoder().decode(HardwareFrame.self, from: Data(frame.utf8)).knobFace)
    let other = frame.replacingOccurrences(of: #""a11ySummary""#, with: #""knobFace":"rocket","a11ySummary""#)
    XCTAssertThrowsError(try JSONDecoder().decode(HardwareFrame.self, from: Data(other.utf8)))
  }

  private func assertRoundTrip<T: Codable>(_ type: T.Type, json: String) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let input = Data(json.utf8)
    let value = try JSONDecoder().decode(type, from: input)
    let normalized = try JSONSerialization.data(withJSONObject: JSONSerialization.jsonObject(with: input), options: [.sortedKeys])
    XCTAssertEqual(try encoder.encode(value), normalized)
  }
}
