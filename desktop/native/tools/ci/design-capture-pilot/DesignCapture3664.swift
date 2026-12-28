// SPDX-License-Identifier: MIT
// #3664: the hosted Deck with Alerts open on a retained reading.
import AppKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
@testable import ModelPlanTEShell

private extension RouteClient {
    func finishAlertsQuery() {
        cockpitWaiter?.resume(returning: .init(requestID: .string("design-capture")))
        cockpitWaiter = nil
    }
}

extension G1SettingsJourneys {
    func testHostedDesignCapture3664Alerts() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        let root = CommunityCockpitEntryTests.repoRoot()
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", root.appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs").path,
                             "alerts-keychain-busy", ISO8601DateFormatter().string(from: Date())]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        let fixture = try WireDecoder.decode(WireCockpitData.self, from: bytes)
        XCTAssertEqual(fixture.projection.invalidRowCount, 0)
        XCTAssertEqual(fixture.projection.rows.count, 1)
        var images: [[String: Any]] = []
        for dark in [false, true] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                images.append(try await captureBusyAlerts(capture, fixture: fixture, locale: locale, dark: dark))
            }
        }
        let env = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(env["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA, "harnessSHA": try XCTUnwrap(env["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "alerts-keychain-busy", "captures": images
        ])
    }

    private func captureBusyAlerts(_ capture: HostedDesignCapture, fixture: WireCockpitData,
                                   locale: String, dark: Bool) async throws -> [String: Any] {
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver,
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
        let client = RouteClient()
        await client.suspendCockpit()
        coordinator.bind(client: client)
        let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
            floor: .init(storeEpoch: "design-capture", generation: 1), revision: 1)
        await coordinator.consume(.context(delivery))
        let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                        consentGeneration: delivery.floor.generation, data: fixture)
        let reader = Task { @MainActor in
            while !Task.isCancelled {
                if await client.cockpitPending {
                    await coordinator.consume(.response(requestID: .string("design-capture"),
                        .cockpit(.init(envelope: envelope, delivery: delivery))))
                    await client.finishAlertsQuery()
                }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { reader.cancel(); coordinator.close(); app.removeStatusItem() }
        addTeardownBlock { @MainActor in await coordinator.shutdown(); await client.finishAlertsQuery() }
        coordinator.open()
        let deck = try XCTUnwrap(owner.currentPage)
        let window = try XCTUnwrap(deck.window)
        let web = try XCTUnwrap(deck.verificationWebView)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("official Deck render", seconds: 30) { coordinator.presentedPageRendered }
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        let part = try XCTUnwrap(mount.input.parts["key-alert"])
        try await g1Wait("Alerts key ready") { mount.input.canUse(part) && !deck.engineBusy }
        XCTAssertTrue(part.accessibilityPerformPress())
        let finish = dark ? "black" : "silver"
        let check = """
        const list = document.querySelector('[data-role=te-reminder-list]');
        const row = list?.querySelector('li[data-level=grey]');
        const retry = row?.querySelector('button[data-act=reminder-retry]');
        const english = locale === 'en-US';
        const line = english ? 'Aurora Frontier Research Preview Extended: The Keychain is temporarily unavailable; it will retry on its own'
                             : '极光前沿研究预览扩展版订阅：钥匙串暂时不可用，稍后自动重试';
        return document.querySelector('[data-role=te-deck]')?.dataset.finish === finish &&
          list?.querySelectorAll('li').length === 1 && row?.querySelector('span')?.firstChild?.textContent === line &&
          row.querySelector('small')?.textContent === (english ? 'Last successful read yesterday' : '上次成功 昨天') &&
          retry?.textContent.includes(english ? 'Retry' : '重试') &&
          !!row.querySelector('time[datetime]')?.textContent && !row.querySelector('[data-act=reminder-settings]');
        """
        try await g1Wait("one temporary Keychain failure with last successful read, Retry and failure time", seconds: 20) {
            (try? await web.callAsyncJavaScript(check, arguments: ["locale": locale, "finish": finish],
                                               in: nil, contentWorld: .page)) as? Bool == true
        }
        _ = try await web.callAsyncJavaScript("""
            await document.fonts.ready;
            await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished));
            return true;
            """, arguments: [:], in: nil, contentWorld: .page)
        var result = try await capture.capture(window, scenario: "alerts-keychain-busy-\(finish)-\(locale)", locale: locale, scale: 1)
        result["teFinish"] = finish
        return result
    }
}
