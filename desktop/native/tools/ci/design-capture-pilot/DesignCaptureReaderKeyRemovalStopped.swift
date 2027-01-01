// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import XCTest
modelplan/desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/ReaderKeyVaultTests.swiftable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCaptureReaderKeyRemovalStopped() async throws {
        try await edgeCaptures("reader-key-removal-stopped") { capture, suffix, locale, dark in
            let rows = try causeRows("keychain_not_found", kept: false)
            let settings = SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
            let backends = await removalCaptureBackends()
            var images = try await settings.drawRemovalStopped(rows, into: capture.output, dark: dark, locale: locale,
                                                                before: backends.before, reopened: backends.reopened)
            images += try await edgeDeck(capture, area: "unread-keychain", suffix: suffix, locale: locale, dark: dark, given: rows) { page in
                try await page.press("key-sub-1")
                let step = try XCTUnwrap(page.rows.projection.rows.first?.nextStep?.text)
                let words = String(decoding: try JSONEncoder().encode(locale == "en-US" ? step.en : step.zh), as: UTF8.self)
                try await page.waitDOM("document.querySelector('[data-role=te-screen]')?.textContent.includes(\(words)) === true")
                return [try await page.image("deck-removal-stopped")]
            }
            let reason = try XCTUnwrap(rows.projection.rows.first?.reason.text)
            try TEGlanceFaceTests.drawRemovalStopped((reason.en, reason.zh), into: capture.output.appendingPathComponent("glance-removal-stopped-\(suffix).png"),
                                                     dark: dark, locale: locale)
            let cards = DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
            try await cards.drawFailedCard(rows, named: "card-removal-stopped", into: capture.output, dark: dark, locale: locale)
            return images
        }
    }
}
