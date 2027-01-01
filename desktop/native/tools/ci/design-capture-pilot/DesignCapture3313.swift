// SPDX-License-Identifier: MIT
// #3313: the engine's cause words on the hover card, the Glance and the Deck. Staged by the 3313-te-cause-words
// scenario beside DesignCapture2487.swift, whose Deck it uses.
import AppKit
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture3313() async throws {
        try await edgeCaptures("cause-words") { capture, suffix, locale, dark in
            try await DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
                .drawCauseCards(into: capture.output, dark: dark, locale: locale)
            #if MODELPLAN_CAUSE_GLANCE
            try TEGlanceFaceTests.drawSavedKeyScenes(into: capture.output, dark: dark, locale: locale)
            #endif
            var images: [[String: Any]] = []
            for variant in ["unread-retired", "unread-retired-kept", "unread-keychain", "unread-network"] {
                images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
            }
            return images
        }
    }
}
