// SPDX-License-Identifier: MIT
// Staged into the integration test target of the verified #2417 product checkout.
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
import ModelPlanSettings

@MainActor
private final class CaptureUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, String?) -> Void)?
    func start(automaticChecks: Bool, channel: UpdateChannel) {}
    func apply(automaticChecks: Bool, channel: UpdateChannel) {}
    func checkNow() {}
}

extension RouteClient {
    fileprivate func finishCaptureQuery(_ id: String) {
        cockpitWaiter?.resume(returning: .init(requestID: .string(id)))
        cockpitWaiter = nil
    }
}

extension G1SettingsJourneys {
    func testHostedDesignCapture2417() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let harnessSHA = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"])
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let savedAppearance = application.appearance
        defer { application.appearance = savedAppearance }
        var images: [[String: Any]] = []
        for (appearance, dark) in [("light", false), ("dark", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let settings = try await captureSettings(capture, appearance: appearance)
            let alerts = try await captureAlerts(capture, appearance: appearance, dark: dark)
            images += settings + alerts
        }
        try capture.writeManifest([
            "subjectPR": 2417, "headSHA": capture.headSHA, "harnessSHA": harnessSHA,
            "runAttempt": capture.attempt, "captures": images
        ])
    }

    private func captureSettings(_ capture: HostedDesignCapture, appearance: String) async throws -> [[String: Any]] {
        let about: [(id: String, state: SettingsUpdateState, automatic: Bool, subtitle: String, button: String, enabled: Bool)] = [
            ("current", .current, true, "Up to date", "Check for updates", true),
            ("checking", .checking, true, "Checking for updates…", "Check for updates", false),
            ("available", .available, true, "Available: 9.8.7", "Install update", true),
            ("automatic-off", .notChecked, false, "Automatic checks off", "Check for updates", true),
            ("updater-unavailable", .unavailable, false, "Update service unavailable", "Check for updates", false)
        ]
        var images: [[String: Any]] = []
        for item in about {
            let updater = item.state == .unavailable ? nil : CaptureUpdater()
            let app = try await entry(locale: "en-US", updateService: updater, automaticUpdates: item.automatic)
            updater?.onStateChange?(item.state, item.state == .available ? "9.8.7" : nil)
            let window = try await settings(app, pane: "about")
            defer { window.orderOut(nil) }
            window.appearance = NSApplication.shared.appearance
            window.center()
            let views = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            let button = try XCTUnwrap(views.compactMap { $0 as? NSButton }.first {
                $0.accessibilityIdentifier() == "settings.updateStatus"
            })
            XCTAssertEqual(button.title, item.button)
            XCTAssertEqual(button.isEnabled, item.enabled)
            XCTAssertTrue(views.compactMap { ($0 as? NSTextField)?.stringValue }.contains(item.subtitle), item.id)
            images.append(try await capture.capture(window, scenario: "about-\(item.id)-\(appearance)", locale: "en-US"))
        }

        let app = try await entry(locale: "en-US")
        let editor = app.settingsHost.application.editor
        var context = editor.context
        context.readerDiagnostics = [
            .init(name: .init("Synthetic reader", "合成读取器"), source: .init("Local runtime", "本地运行时"),
                  lastRead: Date(timeIntervalSince1970: 1_797_768_000), nextRefresh: nil, state: .init("OK", "正常")),
            .init(name: .init("Hidden reader", "隐藏读取器"), source: nil, lastRead: nil, nextRefresh: nil,
                  state: .init("Hidden · not read", "隐藏 · 不读"))
        ]
        context.refreshHistory = [.init(relativeTime: "2 minutes ago", scope: "All",
                                        outcome: "1 scheduled, 0 deferred", reason: "")]
        editor.update(context: context)
        let window = try await settings(app, pane: "diagnostics")
        defer { window.orderOut(nil) }
        window.appearance = NSApplication.shared.appearance
        window.center()
        let labels = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            .compactMap { ($0 as? NSTextField)?.stringValue }
        XCTAssertTrue(labels.contains("Recent refreshes"))
        XCTAssertTrue(labels.contains { $0.contains("About › Export diagnostics") })
        XCTAssertTrue(labels.contains { $0.contains("Hidden · not read") })
        images.append(try await capture.capture(window, scenario: "diagnostics-\(appearance)", locale: "en-US"))
        return images
    }

    private func captureAlerts(_ capture: HostedDesignCapture, appearance: String, dark: Bool) async throws -> [[String: Any]] {
        let updater = CaptureUpdater()
        let app = try await entry(locale: "en-US", updateService: updater, automaticUpdates: true)
        let repo = CommunityCockpitEntryTests.repoRoot()
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.systemIsDark = { dark }
        owner.appearance = .init(theme: dark ? .night : .day, locale: .en, profile: .full,
                                 reduceMotion: true, skin: dark ? .teBlack : .teSilver)
        owner.hasSubscriptions = { true }
        owner.teUpdateReminder = { [weak app] in app?.teUpdateReminder }

        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            let page = owner.makePage(context: context, verified: bundle)
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            return page
        }
        owner.coordinator = coordinator
        owner.bindGlance(coordinator)
        app.onTEReminderChange = { [weak owner] in owner?.publishTEUpdateReminder() }
        coordinator.onTEUpdateAcknowledged = { [weak app] id in app?.acknowledgeTEUpdate(id) }
        coordinator.updateAppearance(owner.appearance)

        let client = RouteClient()
        await client.suspendCockpit()
        coordinator.bind(client: client)
        let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
            floor: .init(storeEpoch: "design-capture", generation: 1), revision: 1)
        let source = repo.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")
        let fixture = try WireDecoder.decode(WireCockpitData.self, from: Data(contentsOf: source))
        let data = try WireCockpitData(projection: .init(rowsVersion: fixture.projection.rowsVersion, rows: [],
                                                       rowsSummary: fixture.projection.rowsSummary), subscriptions: [])
        let reply = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                     consentGeneration: delivery.floor.generation, data: data)
        await coordinator.consume(.context(delivery))
        let reader = Task { @MainActor in
            while !Task.isCancelled {
                if await client.cockpitPending {
                    await coordinator.consume(.response(requestID: .string("design-capture"),
                                                       .cockpit(.init(envelope: reply, delivery: delivery))))
                    await client.finishCaptureQuery("design-capture")
                }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { reader.cancel() }
        addTeardownBlock { @MainActor in
            await coordinator.shutdown()
            await client.finishCaptureQuery("design-capture")
        }

        updater.onStateChange?(.available, "9.8.7")
        coordinator.open()
        let deck = try XCTUnwrap(owner.currentPage)
        let deckWindow = try XCTUnwrap(deck.window)
        let deckWeb = try XCTUnwrap(deck.verificationWebView)
        deckWindow.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("the official Deck to render", seconds: 30) { coordinator.presentedPageRendered }

        let mount = try XCTUnwrap(deckWindow.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        let deckKey = try XCTUnwrap(mount.input.parts["key-alert"])
        let deckImages = try await captureAlertPair(capture, app: app, web: deckWeb, window: deckWindow,
                                                   surface: "deck", appearance: appearance, dark: dark) {
            try await g1Wait("the native Deck Alerts key to accept input") { mount.input.canUse(deckKey) && !deck.engineBusy }
            XCTAssertTrue(deckKey.accessibilityPerformPress(), "The native Deck Alerts key accepted the press")
        }
        coordinator.close()
        try await g1Wait("the Deck to close") { !deckWindow.isVisible }

        updater.onStateChange?(.current, nil)
        updater.onStateChange?(.available, "9.8.7")
        var environment = TEGlanceWindow.Environment()
        environment.finish = { dark ? .black : .silver }
        environment.reduceMotion = { true }
        environment.visibleFrame = { _ in NSScreen.main?.visibleFrame }
        let glance = TEGlanceWindow(environment: environment)
        let content = TEGlancePageContent(owner: owner, coordinator: coordinator)
        glance.content = content
        content.enabled = true
        defer { glance.handOffToDeck(); content.enabled = false }
        glance.show(origin: .mark, offersDeck: true, display: nil)
        try await g1Wait("the Glance panel to open", seconds: 20) { glance.phase == .open }
        let panel = try XCTUnwrap(glance.panel)
        let glanceWeb = try XCTUnwrap(content.view as? WKWebView)
        let glanceImages = try await captureAlertPair(capture, app: app, web: glanceWeb, window: panel,
                                                     surface: "glance", appearance: appearance, dark: dark) {
            let coordinates = try await glanceWeb.callAsyncJavaScript("""
                const rect = document.querySelector('[data-role=te-alert]').getBoundingClientRect();
                return [rect.left + rect.width / 2, rect.top + rect.height / 2];
                """, arguments: [:], in: nil, contentWorld: .page)
            let center = try XCTUnwrap(coordinates as? [Double])
            let x = try XCTUnwrap(center.first)
            let top = try XCTUnwrap(center.dropFirst().first)
            let y = glanceWeb.isFlipped ? top : glanceWeb.bounds.height - top
            try self.press(in: panel, at: glanceWeb.convert(CGPoint(x: x, y: y), to: nil))
        }
        return deckImages + glanceImages
    }

    private func captureAlertPair(_ capture: HostedDesignCapture, app: EngineDockMenuApplication,
                                  web: WKWebView, window: NSWindow, surface: String, appearance: String,
                                  dark: Bool, toggle: () async throws -> Void) async throws -> [[String: Any]] {
        let key = "document.querySelector('[data-role=te-alert]')"
        let list = "document.querySelector('[data-role=te-reminder-list]')"
        let finish = dark ? "black" : "silver"
        _ = try XCTUnwrap(app.teUpdateReminder)
        try await waitForAlertDOM(web, surface: surface, "\(key)?.dataset.unread === '1' && document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)'")
        try await toggle()
        try await waitForAlertDOM(web, surface: surface, "\(list)?.querySelectorAll('[data-level=blue][data-unread=true]').length === 1 && \(list)?.textContent.includes('App update available')")
        let before = try await capture.capture(window, scenario: "te-\(surface)-alerts-before-\(appearance)", locale: "en-US")

        try await toggle()
        try await g1Wait("the \(surface) to acknowledge the offer") { app.teUpdateReminder == nil }
        try await waitForAlertDOM(web, surface: surface, "\(key)?.dataset.unread === '0' && !\(list)")
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "9.8.7")
        try await toggle()
        try await waitForAlertDOM(web, surface: surface, "\(list)?.textContent.includes('No reminders') && !\(list)?.textContent.includes('App update available')")
        let after = try await capture.capture(window, scenario: "te-\(surface)-alerts-after-\(appearance)", locale: "en-US")
        return [before, after]
    }

    private func press(in window: NSWindow, at point: CGPoint) throws {
        for eventType in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: eventType, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: 1)))
        }
    }

    private func waitForAlertDOM(_ web: WKWebView, surface: String, _ expression: String) async throws {
        try await g1Wait("\(surface): \(expression)", seconds: 20) {
            (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
        }
    }
}
