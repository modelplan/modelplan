// SPDX-License-Identifier: MIT
// The Deck and the hover card share the engine's MCP readings, including the original observation times.
import AppKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
import WebKit
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
@testable import ModelPlanTEShell
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCapture4164MCPCount() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "\(finish)-\(locale)"
                for (source, picture) in [
                    ("count-only", "alone-overview"),
                    ("count-only-old", "old-beside-available"),
                    ("count-only-beside-used-up", "beside-used-up"),
                    ("count-only-failed", "failed")
                ] {
                    images += try await countPictures(capture, data: countData(source), picture: picture,
                                                      suffix: suffix, locale: locale, dark: dark)
                }
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "mcp-count", "captures": images
        ])
    }

    private func countPictures(_ capture: HostedDesignCapture, data: WireCockpitData, picture: String,
                               suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let rows = try WireRowsSnapshot(sequence: 1, projection: data.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true,
                                 size: .percent100, skin: dark ? .teBlack : .teSilver,
                                 teCanUpdate: app.updateService != nil)
        owner.hasSubscriptions = { true }
        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            let page = owner.makePage(context: context, verified: bundle)
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            return page
        }
        owner.coordinator = coordinator
        coordinator.updateAppearance(owner.appearance)
        let client = EdgeRouteClient()
        coordinator.bind(client: client)
        let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
            floor: .init(storeEpoch: "design-capture", generation: 1), revision: 1)
        await coordinator.consume(.context(delivery))
        let reply = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                     consentGeneration: delivery.floor.generation, data: data)
        let reader = Task { @MainActor in
            while !Task.isCancelled {
                if await client.cockpitPending {
                    await coordinator.consume(.response(requestID: .string("design-capture"), .cockpit(.init(envelope: reply, delivery: delivery))))
                    await client.finishCaptureQuery()
                }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { reader.cancel(); coordinator.close(); app.removeStatusItem() }
        addTeardownBlock { @MainActor in await coordinator.shutdown(); await client.finishCaptureQuery() }
        coordinator.open()
        let deck = try XCTUnwrap(owner.currentPage)
        let window = try XCTUnwrap(deck.window)
        let web = try XCTUnwrap(deck.verificationWebView)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("official Deck render", seconds: 30) { coordinator.presentedPageRendered }
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        func press(_ id: String) async throws {
            let part = try XCTUnwrap(mount.input.parts[id])
            try await g1Wait("\(id) ready") { mount.input.canUse(part) && !deck.engineBusy }
            XCTAssertTrue(part.accessibilityPerformPress())
        }
        func waitDOM(_ expression: String) async throws {
            try await g1Wait(expression, seconds: 20) {
                (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
            }
        }
        func image(_ name: String) async throws -> [String: Any] {
            try await waitDOM("document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(dark ? "black" : "silver")'")
            _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
            try await edgeLampsSettled(window, mount, web, scenario: "\(name)-\(suffix)")
            var result = try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: 1)
            let renderedFinish = try await web.evaluateJavaScript("document.querySelector('[data-role=te-deck]').dataset.finish") as? String
            result["teFinish"] = try XCTUnwrap(renderedFinish)
            return result
        }
        let prefix = "deck-count-only-"
        let selected = """
            [...document.querySelectorAll('.te-window-row [role=rowheader]')].some(el => el.textContent.includes('MCP') && el.textContent.includes('3'))
            """
        let row = try XCTUnwrap(data.projection.rows.first { $0.id == ReaderKeyProvider.zai.rawValue })
        let notice = try XCTUnwrap(row.accounts.first?.quotaDisplay?.first?.availabilityNotice)
        let title = locale == "en-US" ? notice.heading.en : notice.heading.zh
        let selectedTitle = locale == "en-US" ? notice.heading.en : "暂不清楚额度是否可用"
        let whole = "document.querySelector('.te-quota-conclusion')"
        func shown(_ heading: String) -> String {
            "\(whole)?.textContent.includes('\(heading)') && \(whole).scrollWidth <= \(whole).clientWidth"
        }
        if picture == "failed" {
            try await press("key-sub-1")
            try await waitDOM("document.querySelector('.te-lower')?.textContent.includes('\(selectedTitle)') && !!document.querySelector('.te-cause-text') && !!document.querySelector('.te-lower [data-primary]') && " + selected)
            return [try await image(prefix + picture)]
        }
        try await waitDOM("document.querySelectorAll('.te-reading').length === \(data.projection.rows.count)")
        if picture == "old-beside-available" {
            // The overview names the expired subscription in the heading.
            try await waitDOM("!!document.querySelector('.te-notice-conclusion') && !!document.querySelector('.te-reading.stale')")
        } else {
            try await waitDOM(shown(title))
        }
        let overview = try await image(prefix + picture)
        if picture != "alone-overview" { return [overview] }
        try await press("key-sub-1")
        try await waitDOM(selected + " && " + shown(selectedTitle))
        return [overview, try await image(prefix + "alone-selected")]
    }

    private func countData(_ scene: String) throws -> WireCockpitData {
        let (snapshot, _) = try WidgetTableRow.live(scene)
        let projection = snapshot.projection
        XCTAssertEqual(projection.invalidRowCount, 0)
        let subscriptions = try projection.rows.flatMap { row in
            try row.accounts.map { account in
                let member = try WireCockpitAccount(tool: row.id, account: account)
                return try WireCockpitSubscription(subscriptionRef: XCTUnwrap(account.subscriptionRef), accounts: [member])
            }
        }
        return try WireCockpitData(projection: projection, subscriptions: subscriptions)
    }
}
