// SPDX-License-Identifier: MIT
// #3313, #3496: the widget's hover card and the status menu after a press of "Read again" or Refresh that started no read,
// in the app's own views with the engine's words. The card is drawn off screen at 2x; the menu is opened and taken from
// the screen, because AppKit draws a menu only there. Silver and black, English and Chinese.
import AppKit
import ModelPlanTEShell
import ScreenCaptureKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanSettings
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor enum TERetryAnswerNativePictures {
    static func write(to out: URL) async throws {
        NSApplication.shared.setActivationPolicy(.accessory)
        let app = NSApplication.shared, appearance = app.appearance
        defer { app.appearance = appearance }
        for (finish, theme) in [("silver", SettingsTheme.day), ("black", .night)] {
            app.appearance = NSAppearance(named: theme == .night ? .darkAqua : .aqua)
            for (language, suffix) in [(SettingsLanguage.english, "en"), (.chinese, "zh")] {
                try await withFailedKiro(theme, language) { app, answer in
                    let dock = app.composition.dock
                    let id = try XCTUnwrap(app.composition.accountMembers.members.first?.id)
                    try presentSyntheticHostCard(dock, id: id)
                    let lines = labels(in: dock.card)
                    XCTAssertTrue(lines.contains(answer.text.value(language)), "the card shows \(lines)")
                    try draw(card: dock.card).write(to: out.appendingPathComponent("card-retry-\(suffix)-\(finish).png"))

                    app.renderMenu()
                    let menu = try XCTUnwrap(app.liveStatusMenu), titles = menu.items.map(\.title)
                    XCTAssertTrue(titles.contains { $0.contains(answer.short.value(language)) }, "the menu shows \(titles)")
                    try await open(menu).write(to: out.appendingPathComponent("status-menu-retry-\(suffix)-\(finish).png"))
                }
                try await writeMenuLines(theme, language, "\(suffix)-\(finish)", to: out)
            }
        }
    }

    /// The menu's line for every tool: beside a subscription that waits for the Keychain, alone and with a second one that
    /// failed, and with no problem at all, where the answer itself is the line (and the first line of the TE menu).
    private static func writeMenuLines(_ theme: SettingsTheme, _ language: SettingsLanguage, _ suffix: String,
                                       to out: URL) async throws {
        let healthy = try HostPairedProjectionTests.rows(weekly: 75)
        let waitingForUser = try Review1124LaunchGateTests.waitingForTheKeychain(healthy)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let waits = [try WireRefreshScheduled(scope: "cursor.account_usage", at: .init("2026-12-02T00:09:00Z"), disabledReason: .cooldown),
                     try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:04:01Z"), disabledReason: .cooldown)]
        let every = try XCTUnwrap(RetryNotice.reply(waits, tool: nil))
        let own = try XCTUnwrap(RetryNotice.reply(waits, tool: "kiro"))
        let beside = try XCTUnwrap(every.besideProblem(of: ["codex"]))
        let cases: [(name: String, rows: WireRowsSnapshot, te: Bool, said: SettingsText)] = [
            ("problem", waitingForUser, false, beside),
            ("problem-several", try adding(failedKiro(), to: waitingForUser), false, own.short),
            ("general", healthy, false, every.text),
            ("general-te", healthy, true, every.text),
        ]
        for item in cases {
            try await withApp(item.rows, now: now, theme, language, te: item.te) { app in
                let controller = app.scopeConsentEntry.controller
                if item.name == "problem-several" { controller.setRetryNotice(own, tool: "kiro") }
                controller.setRetryNotice(every, tool: ScopeConsentController.everyTool)
                let said = item.said.value(language)
                for _ in 0..<300 where app.liveStatusMenu?.items.contains(where: { $0.title.contains(said) }) != true {
                    app.renderMenu()
                    try await Task.sleep(for: .milliseconds(10))
                }
                let menu = try XCTUnwrap(app.liveStatusMenu), titles = menu.items.map(\.title)
                XCTAssertTrue(titles.contains { $0.contains(said) }, "\(item.name): the menu shows \(titles)")
                if item.te { XCTAssertEqual(titles.first, said, "\(titles)") }
                try await open(menu).write(to: out.appendingPathComponent("status-menu-retry-\(item.name)-\(suffix).png"))
            }
        }
    }

    /// One kept Kiro reading whose last read timed out.
    private static func failedKiro() throws -> WireRowsSnapshot {
        let timeout = try XCTUnwrap(CauseWords.entries.first { $0.code == "timeout" && $0.tools.contains("kiro") })
        return try CauseWordsTests.rows(.init(tools: ["kiro"], code: timeout.code, class: timeout.class, text: timeout.text,
                                              nextStep: timeout.nextStep, paused: timeout.paused),
                                        state: "failed", names: ["Kiro"]).snapshot
    }

    /// The rows of the first snapshot after those of the second.
    private static func adding(_ more: WireRowsSnapshot, to rows: WireRowsSnapshot) throws -> WireRowsSnapshot {
        func object(_ value: WireRowsSnapshot) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
        }
        var root = try object(rows)
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var list = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        let added = try XCTUnwrap((object(more)["projection"] as? [String: Any])?["rows"] as? [[String: Any]])
        for var row in added {
            row["order"] = list.count + 1
            list.append(row)
        }
        projection["rows"] = list; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    /// The app through its normal entry with one kept reading whose last read timed out, and the answer to the press.
    private static func withFailedKiro(_ theme: SettingsTheme, _ language: SettingsLanguage,
                                       _ body: @MainActor (EngineDockMenuApplication, RetryNotice) async throws -> Void) async throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-16T01:00:00Z"))
        try await withApp(failedKiro(), now: now, theme, language, card: "cause:timeout:Can't reach the service") { app in
            for _ in 0..<500 where app.composition.dock.dockView.presentedReadingsForChecks.isEmpty {
                try await Task.sleep(for: .milliseconds(10))
            }
            let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-11-16T01:04:07Z"), disabledReason: .cooldown)
            let answer = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro", timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
            app.scopeConsentEntry.controller.setRetryNotice(answer, tool: "kiro")
            try await body(app, answer)
        }
    }

    /// The app through its normal entry with these rows; `te` gives it the TE menu.
    private static func withApp(_ rows: WireRowsSnapshot, now: Date, _ theme: SettingsTheme, _ language: SettingsLanguage,
                                te: Bool = false, card: String? = nil, _ body: @MainActor (EngineDockMenuApplication) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("retry-pictures-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = language
            p.te.appearance = theme; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: te ? .official : .current, deadlineNow: { now },
            makeClient: { _, store in WP15Engine(store: store, rows: rows) }, activateSettings: {})
        app.usesPackagedTEDeck = te
        if let card { try teAnswerCards(app.composition, [card]) }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        var failure: Error?
        do {
            app.scopeConsentEntry.controller.clock = { now }
            try await body(app)
        } catch { failure = error }
        app.composition.dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    private static func labels(in view: NSView) -> [String] {
        (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(labels)
    }

    /// Plain views whose colour sits on a layer are left out when a view outside a window is cached, so they are filled in.
    private static func draw(card: NSView) throws -> Data {
        card.layoutSubtreeIfNeeded()
        let size = card.bounds.size
        XCTAssertGreaterThan(size.height, 1, "The card was not laid out")
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = size
        TECompactPlate.withFinishedPictures { card.cacheDisplay(in: card.bounds, to: bitmap) }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        func fill(_ view: NSView) {
            for child in view.subviews where !child.isHidden {
                if type(of: child) == NSView.self, let color = child.layer?.backgroundColor.flatMap(NSColor.init(cgColor:)) {
                    var rect = child.convert(child.bounds, to: card)
                    if card.isFlipped { rect.origin.y = size.height - rect.maxY }
                    color.setFill()
                    rect.fill(using: .sourceOver)
                }
                fill(child)
            }
        }
        fill(card)
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }

    /// The open menu's own window. A menu tracks the mouse until it is closed, so it opens from the run loop, which then
    /// still serves this test; a timer closes it when no picture was taken.
    private static func open(_ menu: NSMenu) async throws -> Data {
        let screen = try XCTUnwrap(NSScreen.main).visibleFrame
        let point = NSPoint(x: screen.minX + 80, y: screen.maxY - 40)
        let limit = Timer(timeInterval: 20, repeats: false) { _ in MainActor.assumeIsolated { menu.cancelTrackingWithoutAnimation() } }
        RunLoop.main.add(limit, forMode: .common)
        defer { limit.invalidate(); menu.cancelTrackingWithoutAnimation() }
        RunLoop.main.perform { MainActor.assumeIsolated { _ = menu.popUp(positioning: nil, at: point, in: nil) } }
        let level = Int(CGWindowLevelForKey(.popUpMenuWindow)), process = ProcessInfo.processInfo.processIdentifier
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let content = try await SCShareableContent.current
            guard let window = content.windows.first(where: {
                $0.owningApplication?.processID == process && $0.windowLayer == level && $0.isOnScreen && $0.frame.height > 40
            }) else { continue }
            let filter = SCContentFilter(desktopIndependentWindow: window), configuration = SCStreamConfiguration()
            configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
            configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
            configuration.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
            return try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        }
        XCTFail("the open menu has no window in ScreenCaptureKit's shareable content")
        throw CocoaError(.fileReadUnknown)
    }
}
