// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import XCTest
import ModelPlanCore
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanShell
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanCommunityHost
@testable import ModelPlanAppIntegration

@MainActor final class CommunityMenuBarTests: XCTestCase {
    private actor NoEffects: CLITransport, ConsentJSONTransport {
        func execute(_ command: CLICommand) async throws -> CommandResult { XCTFail("No reader/helper in menu-bar checks"); throw TransportError.launchFailed }
        func readConsentJSON() async throws -> CommandResult { XCTFail("No consent inspection in construction"); throw TransportError.launchFailed }
        func grantConsentJSON(_ data: Data) async throws -> CommandResult { XCTFail("No grants in menu-bar checks"); throw TransportError.launchFailed }
    }
    private final class Preferences: CommunityCompanionSurface, CommunityMenuBarPreferencesProviding {
        var currentMenuBarPreferences: SettingsPreferences? = .init()
        var menuBarPreferencesChanged: (() -> Void)?
        var showConsole: (() -> Void)?, showSettings: (() -> Void)?
        func render(snapshot: JoinedSnapshot?, diagnostics: StoreDiagnostics) {}
        func setPresentationAllowed(_ allowed: Bool) {}
        func close() {}
    }
    private func delegate() -> CommunityDelegate {
        let fake = NoEffects()
        let port = CommunityCLIConsentPort(transport: fake, apiAvailable: false)
        let backend = CommunityConnectionBackend(port: port, desktop: .init(readOnly: fake, normal: fake))
        return CommunityApplicationFactory.makeDelegate(surfaces: NeutralSurfaceProvider(), companion: Preferences(), consentBackend: backend, transport: fake) { _ in
            XCTFail("Construction must not create Settings or runtime"); throw SettingsConnectionFailure.unavailable
        }
    }
    func testNoticeUsesTheVisualTopRightOfFlippedAndUnflippedButtons() {
        final class FlippedButton: NSButton {
            override var isFlipped: Bool { true }
        }
        final class UnflippedButton: NSButton {
            override var isFlipped: Bool { false }
        }
        let frame = CGRect(x: 0, y: 0, width: 32, height: 24)
        for button in [FlippedButton(frame: frame), UnflippedButton(frame: frame)] {
            button.bounds.origin = CGPoint(x: 4, y: 6)
            let notice = DockNoticeIndicatorView(frame: .zero)
            notice.attach(to: button)
            XCTAssertTrue(notice.superview === button)
            XCTAssertEqual(notice.frame.maxX, button.bounds.maxX)
            if button.isFlipped {
                XCTAssertEqual(notice.frame.minY, button.bounds.minY)
                XCTAssertTrue(notice.autoresizingMask.contains(.maxYMargin))
            } else {
                XCTAssertEqual(notice.frame.maxY, button.bounds.maxY)
                XCTAssertTrue(notice.autoresizingMask.contains(.minYMargin))
            }
        }
    }

    func testActualFactoryWiresExistingTemplateAndIconOnlyEmptyStateWithoutAStatusItem() throws {
        let host = delegate(), button = NSButton()
        button.contentTintColor = .red
        host.updateMenuBar(snapshot: nil, diagnostics: .init(), now: Date(), button: button)
        XCTAssertNil(host.status); XCTAssertNil(button.window)
        XCTAssertEqual(button.title, ""); XCTAssertEqual(button.imagePosition, .imageOnly)
        XCTAssertTrue(try XCTUnwrap(button.image).isTemplate)
        XCTAssertNil(button.contentTintColor)
        XCTAssertTrue(host.menuBarReadingItem.title.contains("Settings"))
        XCTAssertFalse(host.menuBarReadingItem.isEnabled)
        let image = try XCTUnwrap(CommunityMenuBarResources.templateImage())
        XCTAssertTrue(image.isTemplate)
        let bundle = try XCTUnwrap(Bundle(url: CommunityMenuBarResources.buildBundleURL))
        for (name, expected) in [("tray", "4cca64d77f4a3d80e33b37398a1ef2502619f8107263d819ff86ad8ba19d1e6e"),
                                 ("tray@2x", "44355868b3f7a30bb828d62d1ab3a276d86bddbb2b8e4c9dc45633dcf42d3da8")] {
            let url = try XCTUnwrap(bundle.url(forResource: name, withExtension: "png", subdirectory: "Resources"))
            let hash = SHA256.hash(data: try Data(contentsOf: url)).map { String(format: "%02x", $0) }.joined()
            XCTAssertEqual(hash, expected)
        }
    }
    func testPackagedResourceLookupDoesNotDependOnTheBuildCheckout() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("menu-bar-bundle-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let app = root.appendingPathComponent("Synthetic.app")
        let resources = app.appendingPathComponent("Contents/Resources")
        try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
        XCTAssertNil(CommunityMenuBarResources.templateImage(appURL: app))
        try FileManager.default.copyItem(at: CommunityMenuBarResources.buildBundleURL,
            to: resources.appendingPathComponent(CommunityMenuBarResources.bundleName))
        XCTAssertTrue(try XCTUnwrap(CommunityMenuBarResources.templateImage(appURL: app)).isTemplate)
    }
    func testD676TEStatusTemplateHasSixteenPointNativeRepresentations() throws {
        let location = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: location, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: location) }
        for pixels in [16, 32] {
            let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                bytesPerRow: 0, bitsPerPixel: 0))
            rep.setColor(.black, atX: pixels / 2, y: pixels / 2)
            let bytes = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try bytes.write(to: location.appendingPathComponent("menubar-mark-v2-\(pixels).png"))
        }
        let image = try XCTUnwrap(CommunityMenuBarResources.teTemplateImage(in: location))
        XCTAssertTrue(image.isTemplate)
        XCTAssertEqual(image.size, CGSize(width: 16, height: 16))
        XCTAssertEqual(Set(image.representations.map(\.pixelsWide)), [16, 32])
    }

    func testD831UnreadDotRasterAtTwoTimesScale() throws {
        let mark = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
            NSColor.black.setFill()
            NSBezierPath(rect: CGRect(x: 4, y: 8, width: 4, height: 4)).fill()
            return true
        }
        func raster(unread: Bool) throws -> NSBitmapImageRep {
            let image = CommunityMenuBarResources.teStatusTemplate(mark: mark, barHeight: 24, unread: unread)
            XCTAssertEqual(image.size, NSSize(width: 20, height: 24))
            XCTAssertTrue(image.isTemplate)
            let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 40, pixelsHigh: 48,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                bytesPerRow: 0, bitsPerPixel: 0))
            let context = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: rep))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = context
            context.cgContext.scaleBy(x: 2, y: 2)
            image.draw(in: CGRect(x: 0, y: 0, width: 20, height: 24))
            return rep
        }
        let unlit = try raster(unread: false), lit = try raster(unread: true)
        var changed = Set<Int>()
        for y in 0..<48 {
            for x in 0..<40 where unlit.colorAt(x: x, y: y) != lit.colorAt(x: x, y: y) {
                changed.insert(y * 40 + x)
            }
        }
        // Lower right of the mark (mark top at 4 pt in a 24 pt bar): x 15..19 pt, y 16..20 pt.
        XCTAssertEqual(changed.map { $0 % 40 }.min(), 30)
        XCTAssertEqual(changed.map { $0 % 40 }.max(), 37)
        XCTAssertEqual(changed.map { $0 / 40 }.min(), 32)
        XCTAssertEqual(changed.map { $0 / 40 }.max(), 39)
    }

    /// The dot is 4 pt, on half points and inside the 20 pt item. Its distance to the real mark's ink (2.5 pt at the
    /// closest, measured from the library SVG) is a property of the artwork, shown in the picture of the change.
    func testD831UnreadDotRectIsLowerRightOnHalfPoints() {
        for bar in [22, 23, 24] as [CGFloat] {
            let markTop = (bar - 16) / 2
            let rect = CommunityMenuBarResources.teStatusDotRect(markRect: CGRect(x: 0, y: markTop, width: 16, height: 16))
            XCTAssertEqual(rect.size, CGSize(width: 4, height: 4))
            XCTAssertEqual(rect.minX, 15)
            XCTAssertEqual(markTop + 16 - rect.maxY, 0, "the bottom edge is level with the mark's bottom edge")
            XCTAssertEqual(rect.minX * 2, (rect.minX * 2).rounded())
            XCTAssertEqual(rect.minY * 2, (rect.minY * 2).rounded(), "half points: sharp at 2x")
            XCTAssertLessThanOrEqual(rect.maxX, CommunityMenuBarResources.teStatusWidth, "nothing leaves the 20 pt item")
            XCTAssertLessThanOrEqual(rect.maxY, bar)
        }
    }

    /// P2-38: the dot is a template: system-tinted like the mark, so the light and the dark menu bar need no second
    /// asset; the dot is opaque ink, at 2x the pixels x 30..37, y 32..39, and nothing else changes.
    func testD831UnreadDotIsOpaqueTemplateInkInLightAndDarkMenuBar() throws {
        let mark = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
            NSColor.black.setFill()
            NSBezierPath(rect: CGRect(x: 2, y: 8, width: 4, height: 4)).fill()
            return true
        }
        func raster(_ name: NSAppearance.Name) throws -> NSBitmapImageRep {
            let image = CommunityMenuBarResources.teStatusTemplate(mark: mark, barHeight: 24, unread: true)
            XCTAssertTrue(image.isTemplate)
            let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 40, pixelsHigh: 48,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                bytesPerRow: 0, bitsPerPixel: 0))
            try XCTUnwrap(NSAppearance(named: name)).performAsCurrentDrawingAppearance {
                let context = NSGraphicsContext(bitmapImageRep: rep)!
                NSGraphicsContext.saveGraphicsState()
                defer { NSGraphicsContext.restoreGraphicsState() }
                NSGraphicsContext.current = context
                context.cgContext.scaleBy(x: 2, y: 2)
                image.draw(in: CGRect(x: 0, y: 0, width: 20, height: 24))
            }
            return rep
        }
        let light = try raster(.aqua), dark = try raster(.darkAqua)
        for y in 0..<48 {
            for x in 0..<40 {
                XCTAssertEqual(light.colorAt(x: x, y: y), dark.colorAt(x: x, y: y), "the template carries no appearance of its own (\(x),\(y))")
            }
        }
        let centre = try XCTUnwrap(light.colorAt(x: 34, y: 36)?.usingColorSpace(.deviceRGB))
        XCTAssertEqual(centre.alphaComponent, 1, accuracy: 0.01)
        XCTAssertEqual(centre.redComponent, 0, accuracy: 0.01, "the dot is the mark's ink, not orange or red")
        XCTAssertEqual(light.colorAt(x: 29, y: 36)?.alphaComponent ?? 1, 0, accuracy: 0.01, "nothing left of the dot")
        XCTAssertEqual(light.colorAt(x: 38, y: 36)?.alphaComponent ?? 1, 0, accuracy: 0.01, "nothing right of the dot")
    }

    /// P2-38 / P2-29: the engine's set is the only source; no set, an empty set and a rows frame without the field show no dot.
    func testD831UnreadDotFollowsTheEngineSetOnly() throws {
        XCTAssertFalse(EngineDockMenuApplication.teStatusUnread(nil, hidden: []))
        XCTAssertFalse(EngineDockMenuApplication.teStatusUnread(try WireUnreadState(records: []), hidden: []))
        let record = try WireUnreadRecord(id: String(repeating: "a", count: 32), source: "quota", subscriptionRef: String(repeating: "b", count: 16),
            windowId: "weekly", severity: .warning, expiresAt: try WireTimestamp("2026-12-15T20:00:00Z"))
        let arrival = try WireUnreadRecord(id: String(repeating: "c", count: 32), source: "quota",
            subscriptionRef: record.subscriptionRef, windowId: "daily", severity: .critical, expiresAt: record.expiresAt)
        let frames = [[record], [record, arrival], [arrival], []]
        let dots = try frames.map { EngineDockMenuApplication.teStatusUnread(try WireUnreadState(records: $0), hidden: []) }
        XCTAssertEqual(dots, [true, true, true, false])
        let other = try WireUnreadRecord(id: String(repeating: "d", count: 32), source: "quota",
            subscriptionRef: String(repeating: "e", count: 16), windowId: "weekly", severity: .warning, expiresAt: record.expiresAt)
        let both = try WireUnreadState(records: [record, other])
        XCTAssertTrue(EngineDockMenuApplication.teStatusUnread(both, hidden: [record.subscriptionRef]), "a visible record still lights it")
        XCTAssertFalse(EngineDockMenuApplication.teStatusUnread(both, hidden: [record.subscriptionRef, other.subscriptionRef]))
        // #2859: the collapsed strip says how many, without the hidden subscription's record.
        XCTAssertEqual(EngineDockMenuApplication.teUnreadAlerts(both, hidden: []), 2)
        XCTAssertEqual(EngineDockMenuApplication.teUnreadAlerts(both, hidden: [record.subscriptionRef]), 1)
        XCTAssertEqual(EngineDockMenuApplication.teUnreadAlerts(nil, hidden: []), 0)
    }

    /// #2004: TE Alerts lists no hidden subscription, so its record must not light a dot that nothing there can clear.
    func testHiddenSubscriptionDoesNotLightTheMenuBarDot() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("menu-unread-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let ref = try XCTUnwrap(rows.projection.unread?.records.first?.subscriptionRef)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeClient: { _, store in SettingsJourneyClient(store: store, rows: rows) }, activateSettings: {})
        tearDownOnMain { app.removeStatusItem(); await app.composition.stop() }
        await app.prepare(); await app.composition.start()
        app.usesPackagedTEDeck = true
        app.installStatusItem()
        let deadline = ContinuousClock.now + .seconds(5)
        while app.composition.store.snapshot.rows == nil, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNotNil(app.composition.store.snapshot.rows)

        /// The status button's image at 2x, so the dot's presence shows in the pixels.
        func image() throws -> Data {
            app.renderMenu()
            let image = try XCTUnwrap(app.statusButtonForTesting?.image)
            let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(image.size.width * 2),
                pixelsHigh: Int(image.size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            let context = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: rep))
            NSGraphicsContext.current = context
            context.cgContext.scaleBy(x: 2, y: 2)
            image.draw(in: CGRect(origin: .zero, size: image.size))
            return try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        }
        let editor = app.settingsHost.application.editor
        let lit = try image()
        _ = try await editor.commit(SettingsB21Edit.visible(ref, false))
        let hidden = try image()
        XCTAssertNotEqual(hidden, lit, "the only unread record belongs to a hidden subscription: no dot")
        _ = try await editor.commit(SettingsB21Edit.visible(ref, true))
        XCTAssertEqual(try image(), lit, "shown again, its unread record lights the dot again")
    }

    func testD831TEStatusMenuOrderAndShortcuts() {
        let menu = DockStatusMenu(labels: [:], handlers: [:])
        menu.replace(with: SurfaceMenu.status(hasUpdate: false).items(language: .english,
            actions: [.openDeck: {}, .settings: {}, .about: {}, .feedback: {}], checked: [.showQuotaBar: false]))
        XCTAssertEqual(menu.menu.items.map { $0.isSeparatorItem ? "—" : $0.title }, [
            "Open Deck", "Open Glance", "Show Quota Bar", "—",
            "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan",
        ])
        let shortcuts = menu.menu.items.filter { !$0.keyEquivalent.isEmpty }
        XCTAssertEqual(shortcuts.map(\.keyEquivalent), ["\r", ",", "q"])
        XCTAssertTrue(shortcuts.allSatisfy { $0.keyEquivalentModifierMask == .command })
        XCTAssertFalse(menu.menu.items[1].isEnabled)
        XCTAssertFalse(menu.menu.items[2].isEnabled)
        XCTAssertEqual(menu.menu.items[2].state, .off)
        // #4671: with the Quota Bar on, Find Quota Bar follows Show Quota Bar and takes no shortcut.
        menu.replace(with: SurfaceMenu.status(hasUpdate: false, quotaBarOn: true).items(language: .english,
            actions: [.openDeck: {}, .settings: {}, .about: {}, .feedback: {}], checked: [.showQuotaBar: true]))
        XCTAssertEqual(menu.menu.items.map { $0.isSeparatorItem ? "—" : $0.title }, [
            "Open Deck", "Open Glance", "Show Quota Bar", "Find Quota Bar", "—",
            "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan",
        ])
        XCTAssertEqual(menu.menu.items.filter { !$0.keyEquivalent.isEmpty }.map(\.keyEquivalent), ["\r", ",", "q"])
        XCTAssertEqual(menu.menu.items[3].accessibilityIdentifier(), "status.findQuotaWidget")
    }

    func testD695_TEStatusMenuDispatchesCommandsAndShowsUpdateFirst() {
        let menu = DockStatusMenu(labels: [:], handlers: [:])
        var dispatches: [String] = []
        menu.replace(with: SurfaceMenu.status(hasUpdate: true, quotaBarOn: true).items(language: .english, actions: [
            .openDeck: { dispatches.append("deck") }, .openGlance: { dispatches.append("glance") },
            .showQuotaBar: { dispatches.append("bar") }, .findQuotaBar: { dispatches.append("find") },
            .settings: { dispatches.append("settings") }, .about: { dispatches.append("about") },
            .help: { dispatches.append("help") }, .feedback: { dispatches.append("feedback") }],
            checked: [.showQuotaBar: true],
            update: .init(title: "New Version 1.0 Available…", action: { dispatches.append("update") })))
        XCTAssertEqual(menu.menu.items.first?.title, "New Version 1.0 Available…")
        XCTAssertTrue(menu.menu.items[1].isSeparatorItem)
        XCTAssertEqual(menu.menu.items[4].state, .on)
        for (index, item) in menu.menu.items.enumerated() where !item.isSeparatorItem && item.title != "Quit ModelPlan" {
            XCTAssertTrue(item.isEnabled)
            menu.menu.performActionForItem(at: index)
        }
        XCTAssertEqual(dispatches, ["update", "deck", "glance", "bar", "find", "settings", "about", "help", "feedback"])
    }

    private var now: Date { try! WireInstant("2026-10-29T00:00:30Z").date }
    private func account(_ source: String, _ values: [Double]) -> [String: Any] {
        ["source": source, "observedAt": "2026-10-29T00:00:00Z", "windows": values.enumerated().map { index, value in
            ["kind": index == 0 ? "five_hour" : "weekly", "remainingPercent": value, "resetsAt": "2026-10-29T02:00:00Z"] as [String: Any]
        }]
    }
    private func joined(_ accounts: [[String: Any]], expiry: String = "2026-10-29T00:10:00Z") throws -> JoinedSnapshot {
        // Deliberate behavior mutations of the shared real-CLI capture, not a second positive wire fixture set.
        var object = try GeneratedAppCLIFixtures.object("fresh-desktop.json")
        object["generatedAt"] = "2026-10-29T00:00:00Z"; object["validUntil"] = expiry
        object["accounts"] = accounts; object["sources"] = []
        let personal = try FeedDecoder.personal(JSONSerialization.data(withJSONObject: object))
        var ledger = ExpiryLedger()
        return .make(personal: personal, presentation: .evaluate(personal, now: now, ledger: &ledger), publication: nil)
    }
    private var ready: StoreDiagnostics { var value = StoreDiagnostics(); value.personal = nil; return value }
    func testActualFactoryChoosesLowestWindowAcrossCurrentAccountsAndNamesItInTheMenu() throws {
        let host = delegate(), button = NSButton()
        let snapshot = try joined([account("codex", [80, 40]), account("native:gemini", [23])])
        host.updateMenuBar(snapshot: snapshot, diagnostics: ready, now: now, button: button)
        XCTAssertEqual(button.title, "23%")
        XCTAssertEqual(button.imagePosition, .imageLeading)
        XCTAssertTrue(host.menuBarReadingItem.title.contains("Gemini"))
        XCTAssertTrue(host.menuBarReadingItem.title.contains("23%"))
        XCTAssertEqual(host.menuBarPresentation.title, "23%")
        XCTAssertNil(host.status); XCTAssertNil(button.window)
    }
    func testNoColourAtAnyLevelAndZeroIsARealReading() throws {
        let host = delegate(), button = NSButton()
        for value in [0.0, 12, 80, 100] {
            button.contentTintColor = .red
            button.attributedTitle = NSAttributedString(string: "old", attributes: [.foregroundColor: NSColor.red])
            host.updateMenuBar(snapshot: try joined([account("codex", [value])]), diagnostics: ready, now: now, button: button)
            XCTAssertEqual(button.title, "\(Int(value))%")
            XCTAssertNil(button.contentTintColor)
            XCTAssertTrue(try XCTUnwrap(button.image).isTemplate)
            if button.attributedTitle.length > 0 {
                XCTAssertNotEqual(button.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, .red)
            }
        }
    }
    func testUnusableReadingsCannotWinTheMinimumAndNoReadingIsIconOnly() throws {
        var stale = account("codex", [1]); stale["stale"] = true
        var future = account("native:gemini", [2]); future["observedAt"] = "2027-01-01T00:00:00Z"
        var unknown = account("native:kiro", [3]); unknown.removeValue(forKey: "observedAt")
        var reason = account("native:kimi", [4])
        var windows = try XCTUnwrap(reason["windows"] as? [[String: Any]])
        windows[0]["unknownReason"] = "synthetic-unavailable"; reason["windows"] = windows
        let host = delegate(), button = NSButton()
        host.updateMenuBar(snapshot: try joined([stale, future, unknown, reason, account("native:grok", [50])]), diagnostics: ready, now: now, button: button)
        XCTAssertEqual(button.title, "50%")
        XCTAssertTrue(host.menuBarReadingItem.title.contains("Grok"))
        for snapshot in [try joined([stale, future, unknown, reason]), try joined([account("codex", [10])], expiry: "2026-10-29T00:00:00Z")] {
            host.updateMenuBar(snapshot: snapshot, diagnostics: ready, now: now, button: button)
            XCTAssertEqual(button.title, ""); XCTAssertEqual(button.imagePosition, .imageOnly)
            XCTAssertFalse(button.title.contains("--")); XCTAssertFalse(button.title.contains("?"))
            XCTAssertTrue(host.menuBarReadingItem.title.contains("Settings"))
        }
    }
    func testUnavailableReadClearsPreviouslyRenderedValueAndSource() throws {
        let host = delegate(), button = NSButton(), snapshot = try joined([account("codex", [13])])
        host.updateMenuBar(snapshot: snapshot, diagnostics: ready, now: now, button: button)
        XCTAssertEqual(button.title, "13%")
        var failed = ready; failed.personal = "personal-read-unavailable"
        host.updateMenuBar(snapshot: snapshot, diagnostics: failed, now: now, button: button)
        XCTAssertEqual(button.title, ""); XCTAssertEqual(button.imagePosition, .imageOnly)
        XCTAssertFalse(host.menuBarReadingItem.title.contains("Codex"))
        XCTAssertFalse(host.menuBarReadingItem.title.contains("13%"))
    }
    func testMinimumUsesOriginalNumbersBeforeRoundingAndKeepsFirstTieStable() throws {
        let presenter = CommunityMenuBarProjector(preferences: { .init() })
        let rounded = presenter.make(snapshot: try joined([account("codex", [0.49]), account("native:gemini", [0.4])]), diagnostics: ready, now: now)
        XCTAssertEqual(rounded.title, "0%")
        XCTAssertTrue(rounded.detail.contains("Gemini"))
        let tied = presenter.make(snapshot: try joined([account("codex", [23]), account("native:gemini", [23])]), diagnostics: ready, now: now)
        XCTAssertEqual(tied.title, "23%")
        XCTAssertTrue(tied.detail.contains("Codex"))
    }

    func testGeneratedCurrentFreshCaptureRemainsIconOnlyWithoutInventingValues() throws {
        let personal = try FeedDecoder.personal(GeneratedAppCLIFixtures.data("fresh-desktop.json"))
        let at = personal.generatedAt.date.addingTimeInterval(1)
        var ledger = ExpiryLedger()
        let snapshot = JoinedSnapshot.make(personal: personal, presentation: .evaluate(personal, now: at, ledger: &ledger), publication: nil)
        let host = delegate(), button = NSButton()
        host.updateMenuBar(snapshot: snapshot, diagnostics: ready, now: at, button: button)
        XCTAssertEqual(button.title, ""); XCTAssertEqual(button.imagePosition, .imageOnly)
        XCTAssertTrue(try XCTUnwrap(button.image).isTemplate)
        XCTAssertTrue(host.menuBarReadingItem.title.contains("Settings"))
    }

    func testMenuBarBasisUsesOnlyTheSelectedLanguage() throws {
        var preferences = SettingsPreferences()
        preferences.percentageMode = .used
        preferences.language = .english
        let projector = CommunityMenuBarProjector(preferences: { preferences })
        let snapshot = try joined([account("codex", [23])])
        var detail = projector.make(snapshot: snapshot, diagnostics: ready, now: now).detail
        XCTAssertTrue(detail.contains("Used")); XCTAssertFalse(detail.contains("已用"))
        preferences.language = .chinese
        detail = projector.make(snapshot: snapshot, diagnostics: ready, now: now).detail
        XCTAssertTrue(detail.contains("已用")); XCTAssertFalse(detail.contains("Used"))
        preferences.percentageMode = .remaining
        detail = projector.make(snapshot: snapshot, diagnostics: ready, now: now).detail
        XCTAssertTrue(detail.contains("剩余")); XCTAssertFalse(detail.contains("Remaining"))
    }

}
