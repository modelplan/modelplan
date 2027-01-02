// SPDX-License-Identifier: MIT
// Staged into the integration test target of the verified PR head checkout.
import AppKit
import CryptoKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanTEShell

@MainActor
private final class CaptureUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)?
    var lastUpdateCheckDate: Date?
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

/// One finish in one language: every frame of the review is taken once per variant.
private struct CaptureVariant {
    let finish: String, locale: String
    var dark: Bool { finish == "black" }
    var chinese: Bool { locale == "zh-CN" }
    var suffix: String { "\(finish)-\(locale)" }
    var appearanceName: NSAppearance.Name { dark ? .darkAqua : .aqua }
    func words(_ english: String, _ chinese: String) -> String { self.chinese ? chinese : english }
}

private let captureOffer = AppUpdateOffer(buildVersion: "980", displayVersion: "9.8.7")

extension G1SettingsJourneys {
    #if MODELPLAN_UPDATE_OFFER_CAPTURE
    func testHostedDesignCapture4553() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let environment = ProcessInfo.processInfo.environment
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let savedAppearance = application.appearance
        defer { application.appearance = savedAppearance }
        var images: [[String: Any]] = []
        for finish in ["silver", "black"] {
            for locale in ["en-US", "zh-CN"] {
                let variant = CaptureVariant(finish: finish, locale: locale)
                application.appearance = NSAppearance(named: variant.appearanceName)
                let updater = CaptureUpdater()
                let app = try await alertApplication(updater, locale: locale)
                let general = try await teSettings(app, pane: "general", variant)
                let note = try XCTUnwrap(WireCatalogue.sentence("general.updateNote", locale: locale))
                XCTAssertTrue(try visibleText(general).contains(note))
                images.append(try await captureSettled(capture, general, scenario: "general-update-note-\(variant.suffix)", locale: locale))
                general.orderOut(nil)
                let offer = AppUpdateOffer(buildVersion: "981", displayVersion: "1.0.0-beta.9")
                updater.onStateChange?(.available, offer)
                for state in ["unread", "focus", "read"] {
                    if state == "read" { app.acknowledgeTEUpdate(try XCTUnwrap(app.teUpdateReminder)) }
                    let alert = try XCTUnwrap(app.teUpdateAlert)
                    XCTAssertEqual(alert.read, state == "read")
                    let png = try TEGlanceFaceTests.updatePicture(alert, chinese: variant.chinese, dark: variant.dark,
                                                                 focused: state == "focus")
                    let name = "glance-update-\(state)-\(variant.suffix)"
                    let file = name + ".png"
                    try png.write(to: capture.output.appendingPathComponent(file), options: .atomic)
                    images.append(["scenarioID": name, "headSHA": capture.headSHA, "locale": locale,
                                   "teFinish": finish, "displayScale": 2, "runAttempt": capture.attempt,
                                   "sha256": [file: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]])
                }
                updater.onStateChange?(.skipped, offer)
                XCTAssertNil(app.teUpdateAlert)
                let window = try await teSettings(app, pane: "general", variant)
                defer { window.orderOut(nil) }
                let text = try visibleText(window)
                XCTAssertTrue(text.contains(variant.words("Skipped 1.0 Beta 9", "已跳过 1.0 测试版 9")))
                XCTAssertFalse(text.contains(variant.words("Up to date", "已是最新")))
                let check = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? NSButton }
                    .first { $0.action == NSSelectorFromString("checkForUpdates") })
                XCTAssertEqual(check.title, variant.words("Check for Updates", "检查更新"))
                XCTAssertTrue(check.isEnabled)
                images.append(try await captureSettled(capture, window, scenario: "general-update-skipped-\(variant.suffix)", locale: locale))
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA, "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "captures": images
        ])
    }

    #endif

    func testHostedDesignCapture2417() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let harnessSHA = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"])
        let subjectPR = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init))
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let savedAppearance = application.appearance
        defer { application.appearance = savedAppearance }
        var images: [[String: Any]] = []
        for finish in ["silver", "black"] {
            for locale in ["en-US", "zh-CN"] {
                let variant = CaptureVariant(finish: finish, locale: locale)
                application.appearance = NSAppearance(named: variant.appearanceName)
                images += try await captureSettingsPages(capture, variant)
                images += try await captureAlerts(capture, variant)
            }
        }
        try capture.writeManifest([
            "subjectPR": subjectPR, "headSHA": capture.headSHA, "harnessSHA": harnessSHA,
            "runAttempt": capture.attempt, "captures": images
        ])
    }

    /// Lamps and keys animate: a frame counts once two consecutive captures are byte-identical.
    private func captureSettled(_ capture: HostedDesignCapture, _ window: NSWindow, scenario: String,
                                locale: String) async throws -> [String: Any] {
        try await Task.sleep(for: .milliseconds(1200))
        var last = try await capture.capture(window, scenario: scenario, locale: locale)
        for _ in 0..<10 {
            try await Task.sleep(for: .milliseconds(500))
            let next = try await capture.capture(window, scenario: scenario, locale: locale)
            if next["sha256"] as? [String: String] == last["sha256"] as? [String: String] { return next }
            last = next
        }
        XCTFail("\(scenario) never settled")
        return last
    }

    /// The shared Settings window follows the saved finish in both editions.
    private func teSettings(_ app: EngineDockMenuApplication, pane: String, _ variant: CaptureVariant) async throws -> NSWindow {
        app.settingsHost.opensNewWindow = true
        try await app.settingsHost.application.editor.commit(TESurfaceEdit.appearance(variant.dark ? .night : .day))
        await app.settingsHost.present(paneID: pane, origin: .userInitiated)
        // The app keeps one Settings window: a second pane opens in the same one.
        let window = try XCTUnwrap(app.settingsHost.window)
        XCTAssertTrue(window.isVisible)
        tearDownOnMain { window.close() }
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.finish, variant.dark ? .black : .silver)
        XCTAssertEqual(frame.selectedSection, pane == "diagnostics" ? "section-diag" : "section-\(pane)")
        window.appearance = NSAppearance(named: variant.appearanceName)
        window.center()
        return window
    }

    private func visibleText(_ window: NSWindow) throws -> [String] {
        flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            .compactMap { ($0 as? NSTextField)?.stringValue }
    }

    private func captureSettingsPages(_ capture: HostedDesignCapture, _ variant: CaptureVariant) async throws -> [[String: Any]] {
        let check = variant.words("Check for Updates", "检查更新")
        let about: [(id: String, state: SettingsUpdateState, automatic: Bool, subtitle: String, button: String, enabled: Bool)] = [
            ("current", .current, true, variant.words("Up to date", "已是最新"), check, true),
            ("checking", .checking, true, variant.words("Checking…", "正在检查…"), check, false),
            ("available", .available, true, variant.words("Version 9.8.7 is available", "新版本 9.8.7 可安装"),
             variant.words("Install…", "安装…"), true),
            ("automatic-off", .notChecked, false, variant.words("Automatic checks are off", "自动检查已关"), check, true),
            ("updater-unavailable", .unavailable, false, variant.words("This build cannot update itself", "此版本不能自动更新"), check, false)
        ]
        var images: [[String: Any]] = []
        for item in about {
            let updater = item.state == .unavailable ? nil : CaptureUpdater()
            let app = try await entry(locale: variant.locale, updateService: updater, automaticUpdates: item.automatic)
            updater?.onStateChange?(item.state, item.state == .available ? captureOffer : nil)
            let window = try await teSettings(app, pane: "general", variant)
            defer { window.orderOut(nil) }
            let views = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            let button = try XCTUnwrap(views.compactMap { $0 as? NSButton }.first {
                $0.action == NSSelectorFromString("checkForUpdates")
            })
            XCTAssertEqual(button.title, item.button)
            XCTAssertEqual(button.isEnabled, item.enabled)
            XCTAssertTrue(try visibleText(window).contains(item.subtitle), item.id)
            images.append(try await captureSettled(capture, window, scenario: "general-\(item.id)-\(variant.suffix)",
                                                   locale: variant.locale))
        }

        // Diagnostics is filled by the production writers: the reader rows and one accepted refresh reply.
        let app = try await entry(locale: variant.locale)
        let delivery = EngineDeliveryContext(sessionID: "design-capture-refresh",
            floor: .init(storeEpoch: "design-capture", generation: 1), revision: 1)
        let now = try WireTimestamp(ISO8601DateFormatter().string(from: Date()))
        let scheduled = [try WireRefreshScheduled(scope: "a", at: now),
                         try WireRefreshScheduled(scope: "b", at: now, disabledReason: .cooldown)]
        let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                        consentGeneration: 1, data: scheduled)
        await app.composition.store.consume(.response(requestID: .string("design-capture-refresh"),
                                                     .refresh(.init(envelope: envelope, delivery: delivery))))
        let window = try await teSettings(app, pane: "diagnostics", variant)
        defer { window.orderOut(nil) }
        let labels = try visibleText(window)
        XCTAssertTrue(labels.contains(variant.words("RECENT REFRESHES", "最近刷新")))
        let rows = flatten(try XCTUnwrap(window.contentView)).compactMap { $0.accessibilityLabel() }
        XCTAssertTrue(rows.contains { $0.contains(variant.words("Refresh started: 1", "开始刷新 1 项")) })
        images.append(try await captureSettled(capture, window, scenario: "diagnostics-\(variant.suffix)", locale: variant.locale))
        return images
    }

    /// The menu-bar item's own image at 1x, tinted as the menu bar tints a template.
    private func captureMenuBar(_ capture: HostedDesignCapture, _ app: EngineDockMenuApplication, scenario: String,
                                _ variant: CaptureVariant) throws -> [String: Any] {
        let image = try XCTUnwrap(app.statusButtonForTesting?.image)
        let size = CGSize(width: ceil(image.size.width) + 16, height: ceil(NSStatusBar.system.thickness))
        let mark = NSImage(size: image.size, flipped: false) { rect in
            image.draw(in: rect)
            (variant.dark ? NSColor.white : NSColor.black).set()
            rect.fill(using: .sourceIn)
            return true
        }
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width),
            pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        (variant.dark ? NSColor(white: 0.12, alpha: 1) : NSColor(white: 0.93, alpha: 1)).setFill()
        CGRect(origin: .zero, size: size).fill()
        mark.draw(in: CGRect(x: 8, y: (size.height - image.size.height) / 2, width: image.size.width, height: image.size.height))
        NSGraphicsContext.restoreGraphicsState()
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let name = "\(scenario).png"
        try FileManager.default.createDirectory(at: capture.output, withIntermediateDirectories: true)
        try png.write(to: capture.output.appendingPathComponent(name), options: .atomic)
        return [
            "scenarioID": scenario, "headSHA": capture.headSHA, "runAttempt": capture.attempt,
            "appearance": variant.appearanceName.rawValue, "locale": variant.locale,
            "imageSizePixels": ["width": Int(size.width), "height": Int(size.height)],
            "sha256": [name: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]
        ]
    }

    /// An official TE app whose only unread item can be the update: the rows carry no unread quota record.
    private func alertApplication(_ updater: CaptureUpdater, locale: String) async throws -> EngineDockMenuApplication {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("capture-alerts-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let source = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("schema/app-cli/captures/WireRowsSnapshot.json")
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: source)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        projection["unread"] = ["records": [[String: Any]]()]
        root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
        try await store.update { $0.automaticUpdates = true }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeClient: { _, target in SettingsJourneyClient(store: target, rows: rows) }, activateSettings: {})
        addTeardownBlock { @MainActor in app.removeStatusItem(); await app.composition.stop() }
        app.updateService = updater
        await app.prepare(); await app.composition.start()
        app.usesPackagedTEDeck = true
        app.installStatusItem()
        app.renderMenu()
        return app
    }

    private func captureAlerts(_ capture: HostedDesignCapture, _ variant: CaptureVariant) async throws -> [[String: Any]] {
        let updater = CaptureUpdater()
        let app = try await alertApplication(updater, locale: variant.locale)
        let repo = CommunityCockpitEntryTests.repoRoot()
        let root = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.appearance = .init(theme: variant.dark ? .night : .day, locale: variant.chinese ? .zhCN : .en, profile: .full,
                                 reduceMotion: true, skin: variant.dark ? .teBlack : .teSilver, teCanUpdate: true)
        owner.hasSubscriptions = { true }
        owner.teUpdateAlert = { [weak app] in app?.teUpdateAlert }

        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            let page = owner.makePage(context: context, verified: bundle)
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            return page
        }
        owner.coordinator = coordinator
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

        updater.onStateChange?(.available, captureOffer)
        coordinator.open()
        let deck = try XCTUnwrap(owner.currentPage)
        let deckWindow = try XCTUnwrap(deck.window)
        let deckWeb = try XCTUnwrap(deck.verificationWebView)
        deckWindow.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("the official Deck to render", seconds: 30) { coordinator.presentedPageRendered }

        let mount = try XCTUnwrap(deckWindow.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        let deckKey = try XCTUnwrap(mount.input.parts["key-alert"])
        var images = try await captureJourney(capture, app: app, web: deckWeb, window: deckWindow, variant) {
            try await g1Wait("the native Deck Alerts key to accept input") { mount.input.canUse(deckKey) && !deck.engineBusy }
            XCTAssertTrue(deckKey.accessibilityPerformPress(), "The native Deck Alerts key accepted the press")
        }
        // The General update row is still there after the reminder was read.
        let about = try await teSettings(app, pane: "general", variant)
        XCTAssertTrue(try visibleText(about).contains(variant.words("Version 9.8.7 is available", "新版本 9.8.7 可安装")))
        images.append(try await captureSettled(capture, about, scenario: "general-after-read-\(variant.suffix)", locale: variant.locale))
        updater.lastUpdateCheckDate = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        updater.onStateChange?(.failed, nil)
        let failure = variant.words("Could not check for updates · Tried today at 10:12 · Version 9.8.7 is available",
                                    "没能检查更新 · 今天 10:12 试过 · 新版本 9.8.7 可安装")
        try await g1Wait("the General row to name the failed check") { (try? visibleText(about))?.contains(failure) == true }
        images.append(try await captureSettled(capture, about, scenario: "general-failed-\(variant.suffix)", locale: variant.locale))
        about.orderOut(nil)
        coordinator.close()
        try await g1Wait("the Deck to close") { !deckWindow.isVisible }
        return images
    }

    /// Closed with one unread update, overlay open, closed after reading, overlay open with the read row. It
    /// also records the menu-bar item on both closed states.
    private func captureJourney(_ capture: HostedDesignCapture, app: EngineDockMenuApplication, web: WKWebView,
                                window: NSWindow, _ variant: CaptureVariant,
                                toggle: () async throws -> Void) async throws -> [[String: Any]] {
        let key = "document.querySelector('[data-role=te-alert]')"
        let list = "document.querySelector('[data-role=te-reminder-list]')"
        let root = "document.querySelector('[data-role=te-deck]')"
        // Match the Deck's update row in both its unread and read states.
        let label = WireCatalogue.sentence("alerts.updateAvailable", locale: variant.locale)!
        let allRead = variant.words("All read", "全部已读")
        let button = WireCatalogue.sentence("alerts.viewUpdate", locale: variant.locale)!
        let hint = WireCatalogue.sentence("alerts.close", locale: variant.locale)!
        let note = WireCatalogue.sentence("alerts.newUnread", locale: variant.locale)!
        let close = WireCatalogue.sentence("alerts.closeEmpty", locale: variant.locale)!
        let offer = "\(list)?.querySelector('li[data-update-offer]')"
        let details = "\(offer)?.querySelector('small')?.textContent === '9.8.7' && "
            + "\(offer)?.querySelectorAll('button').length === 1 && \(offer)?.querySelector('button')?.textContent === '\(button)'"
        func frame(_ state: String) async throws -> [String: Any] {
            var image = try await captureSettled(capture, window, scenario: "te-deck-\(state)-\(variant.suffix)",
                                                 locale: variant.locale)
            let finish = try await web.evaluateJavaScript("\(root).dataset.finish") as? String
            image["teFinish"] = try XCTUnwrap(finish)
            return image
        }
        var images: [[String: Any]] = []
        _ = try XCTUnwrap(app.teUpdateReminder)
        try await waitForAlertDOM(web, "\(key)?.dataset.unread === '1' && !\(list) && \(root)?.dataset.finish === '\(variant.finish)' && \(root)?.dataset.active === 'true'")
        images.append(try await frame("closed-unread"))
        images.append(try captureMenuBar(capture, app, scenario: "menubar-unread-\(variant.suffix)", variant))
        try await toggle()
        try await waitForAlertDOM(web, "\(list)?.querySelectorAll('li[data-unread=true]').length === 1 && \(list)?.querySelector('li[data-update-offer][data-unread=true]')?.textContent.includes('\(label)')")
        try await waitForAlertDOM(web, details + " && getComputedStyle(\(offer).querySelector('i'), '::before').backgroundColor === 'rgb(223, 96, 76)'")
        try await waitForAlertDOM(web, "\(list)?.querySelector('h2 small')?.textContent === '\(hint)' && \(list)?.querySelector('.te-alert-note')?.textContent === '\(note)'")
        images.append(try await frame("alerts-unread"))
        let summary = variant.words("One change", "一项改动")
        let beta = AppUpdateOffer(buildVersion: captureOffer.buildVersion, displayVersion: "1.0.0-beta.9",
                                  summaries: ["en": "One change", "zh": "一项改动"])
        app.updateService?.onStateChange?(.available, beta)
        let detail = variant.words("1.0 Beta 9", "1.0 测试版 9") + " · " + summary
        try await waitForAlertDOM(web, "\(offer)?.querySelector('small')?.textContent === '\(detail)'")
        images.append(try await frame("alerts-summary"))
        app.updateService?.onStateChange?(.available, captureOffer)
        try await waitForAlertDOM(web, details)

        try await toggle()
        try await g1Wait("the Deck to acknowledge the offer") { app.teUpdateReminder == nil }
        try await waitForAlertDOM(web, "\(key)?.dataset.unread === '0' && !\(list)")
        images.append(try await frame("closed-read"))
        images.append(try captureMenuBar(capture, app, scenario: "menubar-read-\(variant.suffix)", variant))
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "9.8.7")
        try await toggle()
        try await waitForAlertDOM(web, "\(list)?.querySelector('li[data-update-offer][data-unread=false]')?.textContent.includes('\(label)') && \(list)?.querySelector('h2 .te-unread-count')?.textContent === '\(allRead)'")
        try await waitForAlertDOM(web, details)
        try await waitForAlertDOM(web, "\(list)?.querySelector('h2 small')?.textContent === '\(close)' && !\(list)?.querySelector('.te-alert-note')")
        images.append(try await frame("alerts-read"))
        try await toggle()
        try await waitForAlertDOM(web, "!\(list)")
        return images
    }

    private func waitForAlertDOM(_ web: WKWebView, _ expression: String) async throws {
        try await g1Wait("Deck: \(expression)", seconds: 20) {
            (try? await web.callAsyncJavaScript("return Boolean(" + expression + ")", arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
        }
    }
}
