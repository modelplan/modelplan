// SPDX-License-Identifier: MIT
// #4126: the real overlay, one flight camera from rest through inspection.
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
            let folded = "document.querySelector('aside').hidden"
            let selected = "document.querySelectorAll('aside section button[aria-pressed=true]')"
            let boxes = "window.launch.rocketBoxes()"
            let toggle = "document.querySelector('#models').click()"
            let back = "document.querySelector('#return').click()"
            @MainActor func waitForFleet(_ count: Int, _ condition: String) async throws {
                let ready = """
                    document.body.dataset.busy !== 'true' && \(boxes).length === \(count) &&
                    \(selected).length === \(count) && (\(condition))
                    """
                try await g1Wait("the \(count) rockets in \(suffix) with \(condition)", seconds: 30) {
                    (try? await renderer.evaluateJavaScript(ready)) as? Bool == true
                }
            }

            let closed = try await renderer.evaluateJavaScript(folded)
            XCTAssertEqual(closed as? Bool, true)
            var images = [try await picture("rest")]

            let count = try await renderer.evaluateJavaScript("\(toggle); \(selected).length")
            let initial = try XCTUnwrap(count as? Int)
            XCTAssertGreaterThan(initial, 1)
            try await waitForFleet(initial, "!\(folded)")
            images.append(try await picture("menu"))

            _ = try await renderer.evaluateJavaScript("\(selected)[0].click(); true")
            try await waitForFleet(initial - 1, "!\(folded)")
            images.append(try await picture("unticked"))
            _ = try await renderer.evaluateJavaScript("\(toggle); true")
            try await waitForFleet(initial - 1, folded)
            images.append(try await picture("unticked-folded"))

            _ = try await renderer.evaluateJavaScript("\(toggle); true")
            for total in initial...10 {
                _ = try await renderer.evaluateJavaScript("""
                    document.querySelector('aside section button[aria-pressed=false]:enabled').click(); true
                    """)
                try await waitForFleet(total, "!\(folded)")
            }
            _ = try await renderer.evaluateJavaScript("\(toggle); true")
            try await waitForFleet(10, folded)
            images.append(try await picture("ten"))

            let pointer = """
                const canvas = document.querySelector('main canvas');
                const send = (type, clientX, clientY) => canvas.dispatchEvent(new PointerEvent(type, {
                    pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1,
                    clientX, clientY, bubbles: true
                }));
                """
            let turned = try await renderer.evaluateJavaScript("""
                (() => {
                    \(pointer)
                    const before = JSON.stringify(\(boxes));
                    const x = innerWidth / 2, y = innerHeight / 2;
                    send('pointerdown', x + 90, y);
                    send('pointermove', x - 90, y);
                    send('pointerup', x - 90, y);
                    return JSON.stringify(\(boxes)) !== before;
                })()
                """)
            XCTAssertEqual(turned as? Bool, true)
            try await waitForFleet(10, "\(folded) && window.launch.focused() === null")
            images.append(try await picture("turned"))

            let near = try await renderer.evaluateJavaScript("""
                (() => {
                    \(pointer)
                    const rocket = \(boxes).reduce((a, b) => a.h > b.h ? a : b);
                    const x = rocket.x + rocket.w / 2, y = rocket.y + rocket.h / 2;
                    send('pointerdown', x, y);
                    send('pointerup', x, y);
                    return window.launch.focused() === rocket.id;
                })()
                """)
            XCTAssertEqual(near as? Bool, true)
            try await g1Wait("the close-up in \(suffix)", seconds: 30) {
                (try? await renderer.evaluateJavaScript("""
                    window.launch.focused() !== null && document.body.dataset.busy !== 'true'
                    """)) as? Bool == true
            }
            images.append(try await picture("near"))

            _ = try await renderer.evaluateJavaScript("\(back); true")
            try await waitForFleet(10, "\(folded) && window.launch.focused() === null")
            images.append(try await picture("back"))
            _ = try await renderer.evaluateJavaScript("\(back); true")
            try await g1Wait("the Deck to return") { mount.launch.flight == nil }
            XCTAssertFalse(overlay.isVisible)
            return images
        }
    }
}
