// SPDX-License-Identifier: MIT
// #4218: the second model key opens its comparison on Quota without a turn of the knob.
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4218ModelComparison() async throws {
        try await edgeCaptures("model-comparison") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "models-five", suffix: suffix, locale: locale, dark: dark) { page in
                let key = "document.querySelector('[data-act=model1]:enabled')"
                try await page.waitDOM("!!\(key)?.title && !!document.querySelector('.te-lower [data-role=quota-tape]')")
                try await page.press("key-model-2")
                let heading = "document.querySelector('.te-lower .te-compare-head')"
                try await page.waitDOM("""
                    document.documentElement.lang === '\(locale == "en-US" ? "en" : "zh-CN")' &&
                    !!document.querySelector('[data-act=page0][aria-pressed=true]') &&
                    \(key)?.getAttribute('aria-pressed') === 'true' &&
                    \(heading)?.querySelector('.te-compare-name')?.title === \(key).title &&
                    \(heading)?.querySelector('[data-lead=model-comparison] .te-lead-mark')?.getClientRects().length > 0 &&
                    document.querySelectorAll('.te-lower [data-role=comparison-value]').length === 3
                    """)
                return [try await page.scaledImage("deck-model-comparison", 2)]
            }
        }
    }
}
