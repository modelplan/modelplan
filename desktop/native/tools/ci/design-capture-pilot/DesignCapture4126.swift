// SPDX-License-Identifier: MIT
// #4126: the real overlay, first in the flight camera and then in the interactive field.
import AppKit
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4126Flight() async throws {
        try await launchStudy(area: "4126-te-launch-flight") { capture, mount, finish, locale in
            let suffix = "\(finish)-\(locale)"
            try await g1Wait("the module to settle in \(suffix)", seconds: 45) {
                mount.launch.controller?.state == .settled
            }
            let overlay = try XCTUnwrap(mount.launch.flight?.window)
            let renderer = try XCTUnwrap(mount.launch.flight?.renderer)
            @MainActor func picture(_ name: String) async throws -> [String: Any] {
                XCTAssertFalse(overlay.isKeyWindow)
                var result = try await capture.capture(overlay, scenario: "flight-\(name)-\(suffix)",
                                                       locale: locale, scale: 2, activate: false)
                result["teFinish"] = finish
                return result
            }
            let folded = try await renderer.evaluateJavaScript("document.querySelector('aside').hidden")
            XCTAssertEqual(folded as? Bool, true)
            var images = [try await picture("rest")]

            _ = try await renderer.evaluateJavaScript("document.querySelector('#models').click()")
            let selected = "document.querySelectorAll('aside section button[aria-pressed=true]')"
            let count = try await renderer.evaluateJavaScript("\(selected).length")
            let initial = try XCTUnwrap(count as? Int)
            XCTAssertGreaterThan(initial, 1)
            images.append(try await picture("menu"))

            _ = try await renderer.evaluateJavaScript("\(selected)[0].click()")
            let changed = """
                !document.querySelector('aside').hidden && \(selected).length === \(initial - 1) &&
                document.querySelector('#inspection.visible .lf-voyage')?.style.left === '358px' &&
                getComputedStyle(document.querySelector('#inspection')).opacity === '1'
                """
            try await g1Wait("the reframed field in \(suffix)", seconds: 30) {
                (try? await renderer.evaluateJavaScript(changed)) as? Bool == true
            }
            images.append(try await picture("unticked"))

            _ = try await renderer.evaluateJavaScript("document.querySelector('#return').click()")
            try await g1Wait("the Deck to return") { mount.launch.flight == nil }
            XCTAssertFalse(overlay.isVisible)
            return images
        }
    }
}
