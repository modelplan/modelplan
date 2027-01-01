// SPDX-License-Identifier: MIT
// #4222: draw the same answer rows before and after learning both controls, starting with a fresh Deck for each picture pair.
import AppKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture4222ModelTeaching() async throws {
        try await edgeCaptures("model-teaching") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "models-current-high", suffix: suffix, locale: locale, dark: dark) { page in
                let models = "key-page-models"
                let chart = "document.querySelector('[data-role=te-effort-map]')"
                let hint = "document.querySelector('[data-role=te-entry-hint]')"
                let answers = """
                    document.documentElement.lang === '\(locale == "en-US" ? "en" : "zh-CN")' &&
                    \(chart)?.dataset.view === 'ladder' &&
                    document.querySelector('[data-role=te-base]')?.title === 'Model 1' &&
                    !!document.querySelector('[data-role=te-answer]')
                    """
                try await page.press(models)
                try await page.waitDOM("\(chart)?.dataset.view === 'ladder'")
                try await page.press("key-model-1")
                try await page.waitDOM("\(answers) && \(hint)?.getClientRects().length > 0")
                let teaching = try await page.scaledImage("models-teaching", 2)

                let knob = try XCTUnwrap(page.mount.input.parts["knob"])
                try await page.waitForDeck("High ready for a turn", 10) {
                    page.mount.lastFrame?.currentTier == .h && page.mount.input.canUse(knob) && !page.deck.engineBusy
                }
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                try await page.waitDOM("!!\(chart)?.querySelector('[data-level]')")
                try await page.press(models)
                try await page.waitDOM("\(chart)?.dataset.view === 'wireframe'")
                try await page.press(models)
                try await page.waitDOM("\(answers) && !\(hint)")
                let learned = try await page.scaledImage("models-learned", 2)
                return [teaching, learned]
            }
        }
    }
}
