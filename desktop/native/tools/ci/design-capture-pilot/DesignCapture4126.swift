// SPDX-License-Identifier: MIT
// #4126: the real overlay and the settled flight before and after interaction.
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
                if name != "rest" {
                    let clear = try await renderer.evaluateJavaScript("""
                        (() => {
                            const { plates, axis } = window.__mpLabelProbe.boxes();
                            const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w &&
                                a.y < b.y + b.h && b.y < a.y + a.h;
                            return plates.every((plate, i) =>
                                ![...axis, ...plates.slice(0, i)].some(other => meets(plate, other)));
                        })()
                        """)
                    XCTAssertEqual(clear as? Bool, true, "Overlapping labels in \(name)-\(suffix)")
                }
                var result = try await capture.capture(overlay, scenario: "flight-\(name)-\(suffix)",
                                                       locale: locale, scale: 2, activate: false)
                result["teFinish"] = finish
                return result
            }
            let folded = "document.querySelector('aside').hidden"
            let selected = "document.querySelectorAll('aside section button[aria-pressed=true]')"
            let boxes = "window.__mpLabelProbe.boxes().hulls"
            let toggle = "document.querySelector('#models').click()"
            let back = "document.querySelector('#return').click()"
            @MainActor func waitForFleet(_ count: Int, _ condition: String) async throws {
                let ready = """
                    document.body.dataset.busy !== 'true' &&
                    getComputedStyle(document.querySelector('#inspection')).opacity === '1' &&
                    \(boxes).length === \(count) &&
                    window.__mpLabelProbe.boxes().chips.length === \(count) &&
                    window.__mpLabelProbe.boxes().chips.every(c => c.opacity > 0 && !c.collapsed) &&
                    \(selected).length === \(count) && (\(condition))
                    """
                try await g1Wait("the \(count) rockets in \(suffix) with \(condition)", seconds: 30) {
                    (try? await renderer.evaluateJavaScript(ready)) as? Bool == true
                }
            }

            let closed = try await renderer.evaluateJavaScript(folded)
            XCTAssertEqual(closed as? Bool, true)
            var images = [try await picture("rest")]

            // Enable the component's own layout measurements before it mounts.
            let count = try await renderer.evaluateJavaScript("""
                window.__mpLabelProbe = {}; \(toggle); \(selected).length
                """)
            let initial = try XCTUnwrap(count as? Int)
            XCTAssertGreaterThan(initial, 1)
            try await waitForFleet(initial, "!\(folded)")
            images.append(try await picture("menu"))
            if finish == "black" && locale == "zh-CN" {
                // Inspect the first rocket from the original fleet, before any
                // model is removed, then return to the open picker.
                _ = try await renderer.evaluateJavaScript("""
                    document.querySelector('.lf-plates .plate').dispatchEvent(new PointerEvent('pointerup', {button: 0}));
                    true
                    """)
                try await waitForFleet(initial, "\(folded) && window.__mpLabelProbe.view().zoom === 1")
                images.append(try await picture("engine"))
                _ = try await renderer.evaluateJavaScript("\(back); true")
                try await waitForFleet(initial, "\(folded) && window.__mpLabelProbe.view().zoom === 0")
                _ = try await renderer.evaluateJavaScript("\(toggle); true")
                try await waitForFleet(initial, "!\(folded)")
            }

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
                const canvas = document.querySelector('#inspection canvas');
                const send = (type, clientX, clientY) => canvas.dispatchEvent(new PointerEvent(type, {
                    pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1,
                    clientX, clientY, bubbles: true
                }));
                """
            // Synthetic pointers have no system capture. Keep the pointer on
            // the same canvas and photograph the turn before spring-back.
            _ = try await renderer.evaluateJavaScript("""
                (() => {
                    \(pointer)
                    const x = innerWidth / 2, y = innerHeight / 2;
                    canvas.setPointerCapture = () => {};
                    try { send('pointerdown', x, y); }
                    finally { delete canvas.setPointerCapture; }
                    send('pointermove', x - 44, y);
                    return true;
                })()
                """)
            try await waitForFleet(10, "\(folded) && window.__mpLabelProbe.view().yaw > -0.1")
            images.append(try await picture("turned"))

            let near = try await renderer.evaluateJavaScript("""
                (() => {
                    \(pointer)
                    send('pointerup', innerWidth / 2 - 44, innerHeight / 2);
                    const plate = document.querySelectorAll('.lf-plates .plate')[4];
                    const rect = plate.getBoundingClientRect();
                    for (const type of ['pointerdown', 'pointerup']) {
                        plate.dispatchEvent(new PointerEvent(type, {
                            pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true,
                            clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2
                        }));
                    }
                    return window.launch.focused() === plate.dataset.id;
                })()
                """)
            XCTAssertEqual(near as? Bool, true)
            try await g1Wait("the close-up in \(suffix)", seconds: 30) {
                (try? await renderer.evaluateJavaScript("""
                    window.launch.focused() !== null && window.__mpLabelProbe.view().zoom === 1 &&
                    document.body.dataset.busy !== 'true'
                    """)) as? Bool == true
            }
            images.append(try await picture("near"))

            _ = try await renderer.evaluateJavaScript("\(back); true")
            try await waitForFleet(10, "\(folded) && window.__mpLabelProbe.view().zoom === 0")
            images.append(try await picture("back"))
            _ = try await renderer.evaluateJavaScript("\(back); true")
            try await g1Wait("the Deck to return") { mount.launch.flight == nil }
            XCTAssertFalse(overlay.isVisible)
            return images
        }
    }
}
