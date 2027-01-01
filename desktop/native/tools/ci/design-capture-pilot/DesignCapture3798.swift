// SPDX-License-Identifier: MIT
// #3798 3798-te-refill uses the shared Deck with its own steps.
import AppKit
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture3798() async throws {
        try await edgeCaptures("refill") { capture, suffix, locale, dark in
            var images: [[String: Any]] = []
            for variant in locale == "en-US" ? ["refill", "refill-long-name"] : ["refill"] {
                do {
                    images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark,
                                                 motion: true) { page in
                        let area = variant, web = page.web, press = page.press, waitDOM = page.waitDOM
                        try await press("key-sub-1")
                        try await waitDOM("document.querySelector('[data-remaining=\"7\"] .te-bar .lit') !== null")
                        // Hold the real one-second display while the bar settles and the window is photographed.
                        _ = try await web.callAsyncJavaScript("""
                            const animate = Element.prototype.animate;
                            Element.prototype.animate = function (frames, options) {
                              const animation = animate.call(this, frames, options);
                              if (this.matches('.te-dot') && options.duration === 1000) animation.pause();
                              return animation;
                            };
                            return true;
                            """, arguments: [:], in: nil, contentWorld: .page)
                        try page.refreshReview(area == "refill" ? "refilled" : "refilled-long-name")
                        try await waitDOM("document.querySelector('.te-dot svg text[y=\"56\"]')?.textContent === 'FULL'")
                        if area == "refill-long-name" {
                            try await waitDOM("document.querySelector('.te-dot svg text.name')?.textContent === 'GitHub Copilot'")
                        }
                        // At 2x the display's 1.33 pt and 0.86 pt dots can be read.
                        return [try await page.scaledImage("deck-" + area, 2)]
                    }
                } catch {
                    XCTFail("deck-\(variant)-\(suffix).png: \(error)")
                }
            }
            return images
        }
    }
}
