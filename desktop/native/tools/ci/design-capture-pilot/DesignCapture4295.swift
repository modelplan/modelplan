// SPDX-License-Identifier: MIT
// #4295 te-comparison-end uses the shared Deck with its own steps.
import AppKit
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
@testable import ModelPlanTEShell

extension G1SettingsJourneys {
    #if MODELPLAN_TEST_ONLY_SPI
    func testHostedDesignCaptureComparisonEnd() async throws {
        try await edgeCaptures("comparison-end") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "models-current-high", suffix: suffix, locale: locale, dark: dark) { page in
                let deck = page.deck, window = page.window, mount = page.mount, web = page.web
                let press = page.press, waitDOM = page.waitDOM, image = page.image
                var images: [[String: Any]] = []
                let knob = try XCTUnwrap(mount.input.parts["knob"])
                let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
                let higher = CGPoint(x: center.x, y: center.y - 26)
                let selected = "document.querySelector('[data-role=te-model-key][aria-pressed=true]')"
                let values = "document.querySelectorAll('.te-lower [data-role=comparison-value]').length"
                let quota = """
                    \(values) === 0 && !!document.querySelector('.te-lower .te-quota-conclusion') &&
                    !!document.querySelector('.te-lower [data-role=quota-tape]')
                    """
                try await waitDOM(quota + " && !!" + selected)
                let title = try await web.evaluateJavaScript(selected + ".title") as? String
                let model = try XCTUnwrap(title)

                @MainActor func turn(back: Bool) async throws {
                    try await g1Wait("High ready for a turn") {
                        mount.lastFrame?.currentTier == .h && mount.lastFrame?.previewTier == nil &&
                        mount.input.canUse(knob) && mount.input.knob.shown == .high && !deck.engineBusy
                    }
                    // Direct input bypasses the window's mouse dispatch. Move focus before holding
                    // the cap so the first preview's focus request cannot cancel the drag.
                    XCTAssertTrue(window.makeFirstResponder(knob))
                    mount.input.begin(knob, at: center)
                    mount.input.move(knob, to: higher)
                    try await g1Wait("Extra high comparison") { mount.lastFrame?.previewTier == .xh }
                    XCTAssertTrue(mount.input.knob.dragging, "The XH frame must leave the drag held")
                    if back { mount.input.move(knob, to: center) }
                    XCTAssertEqual(mount.input.knob.shown, back ? .high : .xhigh, "Tier before release")
                    mount.input.end(knob, at: back ? center : higher)
                    XCTAssertTrue(mount.input.knob.previewActive, "The knob must keep the preview on release")
                    try await g1Wait("released comparison on \(back ? "H" : "XH") for \(suffix)") {
                        mount.lastFrame?.previewTier == (back ? .h : .xh) && mount.input.knob.previewActive
                    }
                }

                @MainActor func photograph(_ state: String, otherTier: Bool = false) async throws {
                    let comparing = otherTier || state == "resting"
                    try await waitDOM(comparing ? "\(values) === 3" : quota)
                    let pressed = try await web.evaluateJavaScript(selected + ".title") as? String
                    XCTAssertEqual(pressed, model)
                    XCTAssertEqual(mount.lastFrame?.currentTier, .h)
                    XCTAssertEqual(mount.input.knob.shown, otherTier ? .xhigh : .high)
                    XCTAssertEqual(mount.input.knob.previewActive, comparing)
                    XCTAssertEqual(mount.input.knob.needleAngle, mount.input.knob.params.knob.angle(of: otherTier ? .xhigh : .high),
                                   accuracy: 0.01)
                    XCTAssertTrue(mount.lastFrame?.lamps.contains { $0.partId == "key-model-1-lamp" && $0.state == .orange } == true)
                    images.append(try await image("deck-comparison-" + state))
                }

                try await turn(back: true)
                try await photograph("resting")
                XCTAssertTrue(mount.input.knob.previewActive, "The Deck must be covered before the deadline")
                deck.verificationSetHostVisibility(.init(visible: true, occluded: true, key: false))
                XCTAssertTrue(web.isHidden)
                try await Task.sleep(for: .milliseconds(4200))
                deck.verificationSetHostVisibility(.init(visible: true, occluded: false, key: true))
                try await g1Wait("uncovered Quota") {
                    mount.input.canUse(knob) && mount.lastFrame?.previewTier == nil
                }
                try await photograph("after-cover")

                for otherTier in [false, true] {
                    try await turn(back: !otherTier)
                    try await press("key-alert")
                    try await g1Wait("Alerts locks the knob") {
                        mount.lastFrame?.inputLock != nil && !mount.input.knob.enabled
                    }
                    try await Task.sleep(for: .milliseconds(4200))
                    if otherTier {
                        try await waitDOM("!!document.querySelector('[data-role=te-reminder-list]')")
                        XCTAssertEqual(mount.lastFrame?.previewTier, .xh)
                        XCTAssertFalse(mount.input.knob.enabled)
                        XCTAssertEqual(mount.input.knob.shown, .xhigh)
                        let angle = mount.input.knob.params.knob.angle(of: .xhigh)
                        XCTAssertEqual(mount.input.knob.needleAngle, angle, accuracy: 0.01)
                        XCTAssertEqual(try XCTUnwrap(mount.metal.displayedKnobAngle), angle, accuracy: 0.01)
                        XCTAssertEqual(mount.metal.frameState.lamps["tier-lamp-xh"]?.core, .white)
                        try await waitDOM("document.querySelectorAll('[data-role=te-dot] svg.preview rect.on').length === 4")
                        images.append(try await image("deck-comparison-other-tier-alerts-open"))
                    }
                    try await press("key-alert")
                    try await g1Wait("Alerts closed") {
                        mount.lastFrame?.inputLock == nil && mount.input.canUse(knob) &&
                        mount.lastFrame?.previewTier == (otherTier ? .xh : nil)
                    }
                    try await photograph(otherTier ? "other-tier-after-alerts" : "after-alerts", otherTier: otherTier)
                }
                return images
            }
        }
    }
    #endif
}
