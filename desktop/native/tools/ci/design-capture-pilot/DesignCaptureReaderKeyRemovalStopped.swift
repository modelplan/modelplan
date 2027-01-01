// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCaptureReaderKeyRemovalStopped() async throws {
        try await edgeCaptures("reader-key-removal-stopped") { capture, suffix, locale, dark in
            let rows = try causeRows("key_save_unconfirmed", kept: true)
            let lost = try WidgetTableRow.live("key_removal_lost").0
            let kept = try WidgetTableRow.live("key_removal_kept").0
            let signed = try causeRows("keychain_not_found", kept: false)
            let settings = SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
            let backends = await removalCaptureBackends()
            var images = try await settings.drawRemovalStopped(rows, into: capture.output, dark: dark, locale: locale,
                                                                before: backends.before, reopened: backends.reopened,
                                                                unsigned: backends.unsigned, lost: lost, kept: kept, signed: signed)
            let cards = DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
            for (name, scene, rows, area) in [
                ("removal-stopped", "key_removal_lost", lost, "unread-keychain"),
                ("removal-stopped-kept", "key_removal_kept", kept, "unread-retired-kept")
            ] {
                images += try await edgeDeck(capture, area: area, suffix: suffix, locale: locale, dark: dark, given: rows) { page in
                    try await page.press("key-sub-1")
                    let failure = try XCTUnwrap(page.rows.projection.rows.first?.accounts.first?.lastFailure)
                    let step = try XCTUnwrap(failure.nextStep)
                    let words = String(decoding: try JSONEncoder().encode(locale == "en-US" ? step.en : step.zh), as: UTF8.self)
                    try await page.waitDOM("document.querySelector('[data-role=te-screen]')?.textContent.includes(\(words)) === true")
                    try await page.waitDOM("!!document.querySelector('[data-role=te-screen] .te-badge') && !document.querySelector('[data-role=te-screen] .te-warning')")
                    return [try await page.image("deck-" + name)]
                }
                let file = capture.output.appendingPathComponent("glance-\(name)-\(suffix).png")
                try TEGlanceFaceTests.drawRemovalStopped(scene, into: file, dark: dark, locale: locale)
                try await cards.drawRemovalWidget(scene, name: name, into: capture.output, dark: dark, locale: locale)
            }
            let both = capture.output.appendingPathComponent("glance-removal-stopped-kept-two-windows-\(suffix).png")
            try TEGlanceFaceTests.drawRemovalStoppedWithBothWindows(into: both, dark: dark, locale: locale)
            return images
        }
    }
}
