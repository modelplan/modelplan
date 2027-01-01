// SPDX-License-Identifier: MIT
// #4291: the saved-key scenario shares the Deck and capture loop in DesignCapture2487.swift.
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture4291SavedKeyWaits() async throws {
        try await edgeCaptures("saved-key-waits") { capture, suffix, locale, dark in
            let settings = SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
            var images = try await settings.drawSavedKeyWaits(into: capture.output, dark: dark, locale: locale)
            images += try await savedKeyPages(capture, suffix: suffix, locale: locale, dark: dark)
            try TEGlanceFaceTests.drawSavedKeyWaits(into: capture.output, dark: dark, locale: locale)
            try await DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
                .drawSavedKeyWaits(into: capture.output, dark: dark, locale: locale)
            images += try await edgeDeck(capture, area: "saved-key-waits", suffix: suffix, locale: locale, dark: dark,
                                         quotaRows: savedKeyQuotaRows) { page in
                try await page.waitDOM("document.querySelectorAll('.te-quota-home-row').length === 2")
                let all = try await page.image("deck-quota-all")
                try await page.press("key-sub-1")
                try await page.waitDOM("!!document.querySelector('[data-role=te-screen] h2') && !!document.querySelector('[data-primary][data-act=subscriptions]')")
                return [all, try await page.image("deck-quota-opencode-go")]
            }
            return images
        }
    }

    /// Show the engine's waiting row beside a subscription that is still read.
    private func savedKeyQuotaRows(clock: String, base: [[String: Any]]) throws -> [[String: Any]] {
        let file = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/tests/shared/saved-key-scenes.json")
        let shared = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let scene = try XCTUnwrap((shared["scenes"] as? [String: Any])?["read-before"] as? [String: Any])
        var row = try XCTUnwrap((scene["rows"] as? [[String: Any]])?.first { $0["id"] as? String == ReaderKeyProvider.opencodego.rawValue })
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        var failure = try XCTUnwrap(account["lastFailure"] as? [String: Any])
        XCTAssertEqual(failure["code"] as? String, "saved_key_waits")
        failure["at"] = clock
        account["lastFailure"] = failure
        let read = try XCTUnwrap(ISO8601DateFormatter().date(from: clock)).addingTimeInterval(-4_800)
        account["observedAt"] = ISO8601DateFormatter().string(from: read)
        row["accounts"] = [account]
        return [row, try XCTUnwrap(base.first)]
    }

    /// The first-run consent page with and without the environment variable.
    private func savedKeyPages(_ capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let layout = try TELayout.decode(Data(contentsOf: url))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let tool = ReaderKeyProvider.opencodego.rawValue
        let settingsPictures = SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("saved-key-pages-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
        _ = try await store.update {
            $0.te.appearance = dark ? .night : .day
            $0.motion = .on
        }
        let settings = SettingsApplicationCoordinator(store: store, apply: { _ in })
        await settings.reload()
        var images: [[String: Any]] = []

        for name in ["no-variable", "variable-set"] {
            let host = SettingsWindowHost(application: settings, canPresent: { true }, activate: {},
                                          scopeConsentEntry: try settingsPictures.savedKeyEntry("waits-" + name))
            host.makeFirstRunWindow = { TEAuxiliaryPanel(bundle: bundle, surface: surface) }
            host.firstRunEngine = { .ready }
            await host.prepareFirstRun()
            XCTAssertTrue(host.showFirstRun(focus: tool))
            let window = try XCTUnwrap(host.firstRunWindow)
            let web = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? WKWebView }.first)
            let place = locale == "en-US" ? "A key saved earlier in ModelPlan, if there is one" : "以前在 ModelPlan 里保存的密钥（如有）"
            let words = [place] + (name == "variable-set" ? ["OPENCODE_API_KEY"] : [])
            let script = """
            const part = document.querySelector(scope);
            if (!part || document.fonts.status !== 'loaded' || !words.every(word => part.textContent.includes(word))) return false;
            part.scrollIntoView({ block: 'nearest' });
            return [part, ...part.querySelectorAll('*')].every(node => {
              const box = node.getBoundingClientRect();
              return !node.textContent || box.top >= 0 && box.bottom <= innerHeight && node.scrollWidth <= node.clientWidth + 1;
            });
            """
            try await g1Wait("the consent page of \(tool), \(name)", seconds: 20) {
                (try? await web.callAsyncJavaScript(script, arguments: ["scope": "[data-first-consent=\(tool)]", "words": words],
                                                    in: nil, contentWorld: .page)) as? Bool == true
            }
            _ = try await web.takeSnapshot(configuration: WKSnapshotConfiguration())
            images.append(try await capture.capture(window, scenario: "first-run-consent-\(name)-\(suffix)", locale: locale, scale: 1))
            host.closeFirstRun()
            // Closing the last window makes the app an accessory again.
            _ = NSApplication.shared.setActivationPolicy(.regular)
        }
        return images
    }
}
