// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@testable import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// AppKit sends a targetless Close up the key window's responder chain. When the hosted test process has
/// no key window, start the same walk at the window the test put in front.
@MainActor func chooseClose(_ close: NSMenuItem, in menu: NSMenu, front: NSWindow, line: UInt = #line) throws {
    XCTAssertNil(close.target, line: line)
    let action = try XCTUnwrap(close.action, line: line)
    if NSApp.isActive, NSApp.keyWindow === front {
        menu.performActionForItem(at: menu.index(of: close))
        return
    }
    var responder: NSResponder? = front.firstResponder ?? front
    while let current = responder, !current.responds(to: action) { responder = current.nextResponder }
    let receiver = try XCTUnwrap(responder, "nothing in the front window takes Close", line: line)
    XCTAssertTrue(receiver === front, "Close reaches the front window itself", line: line)
    XCTAssertTrue(NSApp.sendAction(action, to: receiver, from: close), line: line)
}

#if MODELPLAN_TEST_ONLY_SPI
/// CKP-SHELL-28..31 at the normal entry: `EngineRowsEntry.make` with `cockpitEntryEnabled: true`, the production
/// factory, the real CLI on synthetic data and the real cockpit page and window. They need the same canonical
/// official cockpit and synthetic-test CLI as the G3-42 tests and skip without them.
extension CommunityCockpitEntryTests {
    /// A presented page whose user close runs until the test ends it.
    @MainActor private final class ClosingPage: CockpitPageSurface {
        let queryTicket: CockpitQueryTicket? = nil
        var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?, onFrozenClose: (() -> Void)?
        private(set) var opens = 0, closeCanBeUndone = false
        private(set) var reviewed: [String] = []
        func reviewConsent(_ tool: String) -> Bool {
            guard !isClosing else { return false }
            reviewed.append(tool)
            return true
        }
        var isClosing: Bool { closeCanBeUndone }
        func open() { opens += 1; closeCanBeUndone = false }
        func requestClose() { closeCanBeUndone = true }
        func endClose() { if closeCanBeUndone { closeCanBeUndone = false; onFrozenClose?() } }
        func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
        func clearPrivateViews(adopting: CockpitEngineContext?) async {}
        func discard() { onClosed?() }
    }
    private final class MenuProbe { var made: [CockpitWindowController] = [] }

    @MainActor func testD695WidgetActionsSelectTheirScopeInTheProductionDeck() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The production Deck requires the canonical bundle and synthetic-test CLI")
        }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-entry-" + UUID().uuidString).resolvingSymlinksInPath()
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let bundle = try Self.ownerTestShapedApp(at: root.appendingPathComponent("package"), helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let helper = bundle.appendingPathComponent("Contents/Helpers/modelplan")
        let environment = try await Self.syntheticHome(root, helper: helper)
        try Self.seedCodexSubscription(root)
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        let saved = CommunityCockpitApplicationFactory.verificationPage
        CommunityCockpitApplicationFactory.verificationPage = {
            $0.verificationNoWindowVisibility = .init(visible: true, occluded: false, key: true)
            $0.verificationIgnoreDesktopOcclusion = true
        }
        defer { CommunityCockpitApplicationFactory.verificationPage = saved }
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-te-widget",
            allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true,
            dockEnvironment: normalEntryTestEnvironment, edition: .official,
            isolatedResetNotificationLedger: root.appendingPathComponent("reset-notifications.json"))
        tearDownOnMain { await entry.composition.stop() }
        await entry.prepare()
        entry.allowDockPresentation()
        await entry.composition.start()

        var scopes: [TEDeckScope] = []
        let open = entry.teEntry.performers.openDeck
        entry.teEntry.performers.openDeck = { scope, point, display in
            XCTAssertNotNil(point, "a widget press opens where it was made")
            if let scope { scopes.append(scope) }
            open(scope, point, display)
        }
        entry.teEntry.doubleClickMs = { 0 }
        let dock = entry.composition.dock
        func subscriptionID() -> String? { dock.dockView.interactionTargets(edge: .right).first?.id }
        func tile() -> NSAccessibilityElement? {
            guard let id = subscriptionID() else { return nil }
            return (dock.dockView.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
                .first { $0.accessibilityIdentifier() == "dock.subscription." + id }
        }
        try await waitUntil("The real engine's Codex row reaches the visible widget") { tile() != nil }
        let id = try XCTUnwrap(subscriptionID())
        XCTAssertTrue(try XCTUnwrap(tile()).accessibilityPerformPress())
        let deadline = ContinuousClock.now + .seconds(30)
        while entry.currentCockpitPage?()?.verificationWebView == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        let page = try XCTUnwrap(entry.currentCockpitPage?(), "The tile press opens the actual Deck")
        XCTAssertEqual(page.window?.contentView?.subviews.contains { $0 is NativeDeckMount }, page.hasNativeDeck)
        func checkScope(_ selector: String, lamp: String) async throws {
            let script = "document.querySelector('#cockpit.te-deck [data-role=\(selector)][aria-pressed=true]') !== null"
            let deadline = ContinuousClock.now + .seconds(20)
            while true {
                // A close may discard the page; the next open then shows a new one.
                let page = entry.currentCockpitPage?()
                let deck = page?.window?.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first
                let selected = (try? await page?.verificationWebView?.evaluateJavaScript(script)) as? Bool == true
                let nativeLamp = deck?.lastFrame?.lamps.contains { $0.partId == lamp && $0.state == .orange }
                if selected, deck == nil || nativeLamp == true { return }
                guard ContinuousClock.now < deadline else { break }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("The actual Deck did not select \(selector)")
        }
        try await checkScope("te-subscription", lamp: "key-sub-1-lamp")
        XCTAssertEqual(scopes, [.subscription(id)])
        // #2624: the mark on top closes the open Deck; pressed again it opens the Deck with all subscriptions.
        XCTAssertTrue(NSApp.sendAction(NSSelectorFromString("ignitionPressed"), to: dock, from: nil))
        XCTAssertFalse(page.isVisibleToUser, "the press closes the Deck")
        XCTAssertEqual(scopes, [.subscription(id)])
        XCTAssertTrue(NSApp.sendAction(NSSelectorFromString("ignitionPressed"), to: dock, from: nil))
        try await checkScope("te-all", lamp: "key-all-lamp")
        XCTAssertEqual(scopes, [.subscription(id), .all])
    }

    /// D695 through the real console: an entry that arrives while the Deck's close runs takes the close back in the same
    /// main-actor turn. The close then ends at the worst moment, before the open's settings hop can run. Before the fix the
    /// end of the close also cancelled the open, so the click left no Deck.
    @MainActor func testD695AnEntryDuringACloseTakesItBackBeforeTheCloseCanEnd() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-close-undo-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let page = ClosingPage(), client = RouteClient()
        let composition = EngineDockMenuComposition(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), createsNativePanels: false, makeClient: { _, _ in client })
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root))
        let coordinator = EngineCockpitCoordinator { _ in page }
        coordinator.bind(client: client)
        owner.coordinator = coordinator
        await coordinator.consume(.context(.init(sessionID: "s-00000000-0000-0000-0000-000000000001",
            floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
        let surface = SharedEngineCockpitConsole(owner: owner, composition: composition, isForeground: { true }, activate: {})
        surface.show()
        await surface.showTask?.value
        XCTAssertEqual(page.opens, 1)
        surface.requestClose()
        XCTAssertTrue(surface.isClosing, "fixture: the close runs")
        surface.reviewGlanceConsent("codex")
        XCTAssertTrue(page.reviewed.isEmpty)
        surface.show()
        page.endClose()    // nothing has been awaited since the entry
        XCTAssertEqual(page.opens, 2, "the entry re-opened the same page in its own turn")
        XCTAssertTrue(surface.isShowing, "the Deck the user asked for stays")
        XCTAssertFalse(surface.isClosing)
        XCTAssertEqual(page.reviewed, ["codex"], "the reopened Deck receives the disclosure once")
        surface.requestClose()
        page.endClose()
        surface.reviewGlanceConsent("claude")
        XCTAssertEqual(page.reviewed, ["codex"], "a frozen page cannot take the next disclosure")
        surface.show()
        await surface.showTask?.value
        XCTAssertEqual(page.reviewed, ["codex", "claude"])
        surface.hide(); await coordinator.shutdown(); await composition.stop()
    }

    /// D397, D695: a click and the launch prewarm wait for the same bundle check, in either order. A page the click made
    /// first is kept after a close too.
    @MainActor func testD695APageMadeBeforeThePrewarmStartsIsKeptAfterAClose() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-early-page-" + UUID().uuidString)
        // The verifier inventories every file in the bundle. Keep the writable settings beside it.
        let bundle = root.appendingPathComponent("bundle")
        try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("synthetic".utf8)
        try html.write(to: bundle.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: bundle.appendingPathComponent("bundle-manifest.json"))
        let settings = try await completedOnboarding(try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support")))
        let owner = CockpitConsoleOwner(bundle: bundle, settingsStore: settings)
        let coordinator = EngineCockpitCoordinator { _ in throw CockpitBridgeError.unavailable }
        owner.coordinator = coordinator
        let page = owner.makePage(context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
            verified: try VerifiedCockpitBundle(root: bundle, manifestSHA256: VerifiedCockpitBundle.digest(manifest)))
        XCTAssertFalse(page.keepClearedPageAfterClose, "fixture: the prewarm has not started")
        owner.startPrewarm(applied: { nil })
        try await waitUntil("the prewarm starts") { coordinator.prewarmEnabled }
        XCTAssertTrue(page.keepClearedPageAfterClose)
        page.discard(); await coordinator.shutdown()
    }

    /// #2624 in the production Deck: a press elsewhere (on the widget, or in another app) never closes it, so a widget
    /// press acts on an open Deck: its mark closes it, and a press while that close runs takes it back. The pointer steps
    /// are the monitor's own entry points (`localPress`, `widgetPointer`, `outsidePress`).
    @MainActor func testAPressElsewhereLeavesTheDeckOpenAndTheWidgetMarkClosesIt() async throws {
        try await withComposedCockpit(edition: .official) { entry, page, _ in
            XCTAssertNotNil(entry.teGlance)
            let menu = try XCTUnwrap(page.contextMenuProvider?())
            XCTAssertTrue(try XCTUnwrap(menu.items.first { $0.title == "Open Glance" }).isEnabled)
            entry.teEntry.doubleClickMs = { 0 }
            page.verificationIgnoreDesktopOcclusion = true
            let window = try XCTUnwrap(page.window)
            let screen = try XCTUnwrap(window.screen ?? NSScreen.main).visibleFrame
            let widget = CGRect(x: screen.minX + 40, y: screen.minY + 40, width: 160, height: 60)
            XCTAssertFalse(window.frame.intersects(widget), "fixture: the widget is outside the Deck")
            page.widgetFrame = { widget }
            let point = CGPoint(x: widget.midX, y: widget.midY)
            page.localPress(in: nil, at: point, eventType: .leftMouseDown)
            page.widgetPointer(.leftMouseUp, at: point)
            page.outsidePress(point, eventType: .leftMouseDown, external: true)
            XCTAssertFalse(page.isClosing, "a press elsewhere leaves the Deck open")
            XCTAssertTrue(entry.teWidgetEntry(subscriptionID: nil, at: point))
            XCTAssertTrue(page.isClosing, "the widget's mark closes the open Deck")
            XCTAssertTrue(entry.teWidgetEntry(subscriptionID: nil, at: point))
            try await Task.sleep(for: .milliseconds(1500))    // longer than the close animation
            try await waitUntil("the Deck is open after the close animation time") { window.isVisible && !page.isClosing }
            XCTAssertTrue(entry.currentCockpitPage?() === page, "the same Deck, not a new one")
        }
    }

    @MainActor func testStatusMenuDockMenuAndShortcutKeepTheLastRequestDuringADeckClear() async throws {
        try await withComposedCockpit(edition: .official) { entry, page, _ in
            entry.installStatusItem()
            entry.renderMenu()
            defer { entry.removeStatusItem() }
            let window = try XCTUnwrap(page.window)
            let button = try XCTUnwrap(entry.statusButtonForTesting)
            let statusWindow = try XCTUnwrap(button.window)
            page.keepClearedPageAfterClose = true
            page.verificationIgnoreDesktopOcclusion = true
            entry.teEntry.doubleClickMs = { 0 }
            @MainActor func startClear() {
                page.updateAppearance(.init(theme: .night, locale: .en, profile: .full, reduceMotion: true, skin: .teSilver))
                page.requestClose()
                XCTAssertTrue(page.isClearingAfterClose)
            }
            @MainActor func pressStatusIcon() throws {
                let point = CGPoint(x: button.frame.midX, y: button.frame.midY)
                XCTAssertTrue(entry.handleStatusClick(try event(.leftMouseDown, statusWindow, at: point)))
                XCTAssertTrue(entry.handleStatusClick(try event(.leftMouseUp, statusWindow, at: point)))
            }
            @MainActor func openFromMenu(_ menu: NSMenu) throws {
                let item = try XCTUnwrap(menu.items.first { $0.title == "Open Deck" || $0.title == "打开完整面板" })
                XCTAssertTrue(item.isEnabled)
                menu.performActionForItem(at: menu.index(of: item))
                XCTAssertFalse(page.isClosing)
                XCTAssertFalse(window.isVisible)
            }

            startClear()
            try openFromMenu(try XCTUnwrap(entry.statusMenuForTesting))
            try openFromMenu(try XCTUnwrap(entry.statusMenuForTesting))
            try pressStatusIcon()
            XCTAssertTrue(page.isClosing)
            try await waitUntil("the status icon canceled the reopen") { !page.isClearingAfterClose }
            XCTAssertFalse(window.isVisible)

            entry.performShortcut(.openCockpit)
            try await waitUntil("the shortcut opens the same Deck") { window.isVisible }
            XCTAssertTrue(entry.currentCockpitPage?() === page)
            startClear()
            try openFromMenu(try XCTUnwrap(entry.statusMenuForTesting))
            try pressStatusIcon()
            XCTAssertTrue(page.isClosing)
            entry.performShortcut(.openCockpit)
            XCTAssertFalse(page.isClosing)
            XCTAssertFalse(window.isVisible)
            try await waitUntil("the final shortcut reopens the Deck") { !page.isClearingAfterClose && window.isVisible }
            XCTAssertTrue(entry.currentCockpitPage?() === page)
        }
    }

    @MainActor private func withComposedCockpit(
        edition: ProductionEdition = .current, viaQuotaBarHelp: Bool = false, takesKeys: Bool = false,
        _ body: (_ entry: EngineDockMenuApplication, _ page: CockpitWindowController, _ settings: SettingsStore) async throws -> Void
    ) async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("shell-menus-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root.appendingPathComponent("package"), helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
        let environment = try await Self.syntheticHome(root, helper: helper)
        let probe = MenuProbe()
        let saved = CommunityCockpitApplicationFactory.verificationPage
        CommunityCockpitApplicationFactory.verificationPage = { [weak probe] page in
            if viaQuotaBarHelp || takesKeys {
                // The test process is never the active app, and a page that is not active ignores the Deck's keys.
                page.verificationIgnoreDesktopOcclusion = true
                page.verificationApplicationActive = { true }
            }
            probe?.made.append(page)
        }
        defer { CommunityCockpitApplicationFactory.verificationPage = saved }
        let settings = try await completedOnboarding(try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"]))
        _ = try await settings.update {
            if viaQuotaBarHelp {
                $0.showDock = true
                $0.autoHide = false
            }
            // The first-run tour also owns the drag area and the status menu's Settings action.
            $0.te.tourSeen = true
            $0.te.selfTest = false
        }
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-shell-menus",
            allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, bundleURL: app, cockpitEntryEnabled: true, edition: edition)
        let previous = NSApp.activationPolicy()
        defer { NSApp.setActivationPolicy(previous) }
        await entry.prepare()
        tearDownOnMain { entry.settingsHost.suspend() }
        await entry.composition.start()
        entry.composition.dock.setPresentationAllowed(true)
        for _ in 0..<1500 where entry.composition.store.snapshot.delivery == nil { try await Task.sleep(for: .milliseconds(10)) }
        if viaQuotaBarHelp {
            XCTAssertTrue(entry.usesPackagedTEDeck)
            entry.requestHelpMap = { XCTFail("Quota Bar Help requested the old overlay"); return false }
            let menu = entry.composition.dock.menu()
            let help = try XCTUnwrap(menu.item(withTitle: "Help…"))
            XCTAssertTrue(help.isEnabled)
            menu.performActionForItem(at: menu.index(of: help))
        } else {
            entry.showConsole()
        }
        func shown() -> CockpitWindowController? {
            guard let page = probe.made.last, page.bridge.ready, page.window?.isVisible == true else { return nil }
            return page
        }
        for _ in 0..<3000 where shown() == nil { try await Task.sleep(for: .milliseconds(10)) }
        do {
            let page = try XCTUnwrap(shown(), "the click shows the real cockpit page")
            if !viaQuotaBarHelp {
                try await waitUntil("the Deck has arrived with a frame and free input") {
                    let frameReady = page.deck == nil || (page.deck as? NativeDeckMount)?.lastFrame != nil
                    return page.shown && !page.awaitingShown && !page.arriving && frameReady && !page.deckInputOwned &&
                        page.fadeEntranceTiming == nil && !page.animation.isMoving && page.window?.alphaValue == 1
                }
            }
            try await body(entry, page, settings)
        } catch {
            entry.settingsHost.suspend()
            await entry.composition.stop()
            throw error
        }
        entry.settingsHost.suspend()
        await entry.composition.stop()
    }

    private func titles(_ menu: NSMenu) -> [String] { menu.items.map { $0.isSeparatorItem ? "—" : $0.title } }
    private func event(_ type: NSEvent.EventType, _ window: NSWindow, at point: CGPoint) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
            context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    private func dragArea(_ window: NSWindow) throws -> CockpitWindowDragArea {
        try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? CockpitWindowDragArea }.first, "the drag area is installed on the composed window")
    }
    /// Drags the real cockpit out from under the icon through its own drag area.
    @MainActor private func dragAway(_ window: NSWindow) throws {
        let area = try dragArea(window)
        let start = CGPoint(x: area.frame.midX, y: area.frame.midY)
        area.mouseDown(with: try event(.leftMouseDown, window, at: start))
        guard area.isDragging else {
            XCTFail("The Deck rejected the press on its drag area")
            return
        }
        area.mouseDragged(with: try event(.leftMouseDragged, window, at: CGPoint(x: start.x - 90, y: start.y - 120)))
        area.mouseDragged(with: try event(.leftMouseDragged, window, at: CGPoint(x: start.x - 180, y: start.y - 240)))
        area.mouseUp(with: try event(.leftMouseUp, window, at: CGPoint(x: start.x - 180, y: start.y - 240)))
    }
    @MainActor private func waitUntil(_ what: String, _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while !condition(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition(), what)
    }
    @MainActor private func newVisibleWindows(since before: Set<Int>, except window: NSWindow) -> [NSWindow] {
        NSApp.windows.filter { $0.isVisible && $0 !== window && !before.contains($0.windowNumber) }
    }

    @MainActor private func press(_ key: String, code: UInt16, in page: CockpitWindowController, line: UInt = #line) throws {
        let deck = try XCTUnwrap(page.deck as? NativeDeckMount, line: line)
        let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: try XCTUnwrap(page.window, line: line).windowNumber, context: nil, characters: key,
            charactersIgnoringModifiers: key, isARepeat: false, keyCode: code), line: line)
        XCTAssertTrue(deck.routeKey(event), line: line)
    }

    @MainActor func testQuotaBarHelpOpensTheDeckDialogWithoutTheGaugeOverlay() async throws {
        try await withComposedCockpit(edition: .official, viaQuotaBarHelp: true) { entry, page, _ in
            let web = try XCTUnwrap(page.verificationWebView)
            try await g1Wait("the Deck's keyboard help", seconds: 10) {
                let heading = try? await web.evaluateJavaScript("document.querySelector('dialog.te-keyboard-help[open] h2')?.textContent")
                return heading as? String == "Keyboard shortcuts"
            }
            XCTAssertNil(page.attachmentHintAnchor, "the TE Deck has no detach key for a hint to name")
            XCTAssertNil(entry.helpPanelForChecks)
            XCTAssertFalse(entry.composition.dock.helpMapHold)
            XCTAssertNil(entry.statusHelpRequestID)
        }
    }

    /// CKP-SHELL-28: the right-click menu of the composed cockpit and what each item does.
    @MainActor func testShell28CockpitRightClickMenuItemsAndActions() async throws {
        try await withComposedCockpit(edition: .official, takesKeys: true) { entry, page, settings in
            let window = try XCTUnwrap(page.window)
            // The neutral edition never opens the Deck (#3465). Glance goes when its packaged Deck is unavailable.
            XCTAssertNotNil(entry.teGlance)
            entry.usesPackagedTEDeck = false
            entry.renderMenu()
            let menu = try XCTUnwrap(page.contextMenuProvider?(), "the composed cockpit supplies its own right-click menu")
            XCTAssertEqual(titles(menu), ["Open Glance", "Close", "—", "Settings…", "Help…"])
            XCTAssertNil(entry.teGlance)
            XCTAssertFalse(menu.items[0].isEnabled, "Open Glance requires a live Glance host")
            XCTAssertNil(menu.items[0].action)
            let sizes = try XCTUnwrap(entry.composition.dock.menu().items[0].submenu)
            XCTAssertEqual(sizes.items.map(\.title), ["Small", "Medium", "Large"])
            XCTAssertEqual(sizes.items.map(\.state), [.off, .on, .off], "the stored size (Medium by default) is checked")
            sizes.performActionForItem(at: 2)
            for _ in 0..<300 { if await settings.snapshot().preferences.size == .large { break }; try await Task.sleep(for: .milliseconds(10)) }
            let stored = await settings.snapshot().preferences.size
            XCTAssertEqual(stored, .large, "choosing Large writes the stored size")
            // Help reaches the page as the Option key. Whether the page then draws the map depends on the window being the
            // key window of an active app, which the hosted non-GUI runner cannot guarantee; the map itself is covered by
            // the browser spec CKP-STRIP-07. Here a listener records that the host's Help action delivered the key.
            _ = try? await page.verificationWebView?.evaluateJavaScript("window.__mpAltSeen=false;window.addEventListener('keydown',e=>{if(e.key==='Alt')window.__mpAltSeen=true},true);true")
            menu.performActionForItem(at: 4)
            var delivered = false
            for _ in 0..<300 where !delivered {
                delivered = (try? await page.verificationWebView?.evaluateJavaScript("window.__mpAltSeen===true") as? Bool) == true
                if !delivered { try await Task.sleep(for: .milliseconds(10)) }
            }
            XCTAssertTrue(delivered, "Help sends the Option key to the page")
            // The open dialog owns the Deck's input, and Settings stays shut until Escape gives it back (#3303).
            try await waitUntil("Help owns the keyboard") { page.deckInputOwned }
            try press("\u{1b}", code: 53, in: page)
            try await waitUntil("Escape releases the keyboard") { !page.deckInputOwned }
            // Settings opens the Settings window (the app becomes a regular app while it is open).
            let before = Set(NSApp.windows.map(\.windowNumber))
            menu.performActionForItem(at: 3)
            try await waitUntil("Settings opens") { !self.newVisibleWindows(since: before, except: window).isEmpty }
            newVisibleWindows(since: before, except: window).forEach { $0.close() }
            _ = entry
        }
    }

    /// Only the moved Deck offers Put back.
    @MainActor func testShell29ResetPositionInAllThreeMenusReturnsTheCockpitToItsAnchor() async throws {
        try await withComposedCockpit { entry, page, _ in
            let window = try XCTUnwrap(page.window)
            @MainActor func canDrag() -> Bool {
                !page.deckInputOwned && !page.isAwayFromMark && !page.isClosing && !page.animation.isMoving
            }
            try await waitUntil("the attached Deck can receive the drag") { canDrag() }
            guard canDrag() else { return }
            let home = window.frame.origin
            let title = "Put back under the menu bar"
            XCTAssertFalse(titles(try XCTUnwrap(page.contextMenuProvider?())).contains(title))
            try dragAway(window)
            @MainActor func distanceFromHome() -> CGFloat {
                hypot(window.frame.origin.x - home.x, window.frame.origin.y - home.y)
            }
            @MainActor func moved() -> Bool {
                page.isAwayFromMark && !page.animation.isMoving && distanceFromHome() > 20
            }
            try await waitUntil("the drag detaches the Deck and moves it over 20 points") { moved() }
            guard moved() else { return }
            let menu = try XCTUnwrap(page.contextMenuProvider?())
            XCTAssertFalse(titles(try XCTUnwrap(entry.liveStatusMenu)).contains(title))
            XCTAssertFalse(titles(entry.composition.dock.menu()).contains(title))
            menu.performActionForItem(at: try XCTUnwrap(menu.items.firstIndex { $0.title == title }))
            try await waitUntil("the cockpit returns to its anchor") {
                !page.isAwayFromMark && !page.animation.isMoving &&
                    abs(window.frame.origin.x - home.x) < 1.5 && abs(window.frame.origin.y - home.y) < 1.5
            }
            XCTAssertFalse(titles(try XCTUnwrap(page.contextMenuProvider?())).contains(title))
        }
    }

    /// CKP-SHELL-30: opening Settings from the normal entry makes the app regular; closing it makes it an accessory again.
    @MainActor func testShell30SettingsOpenActivationPolicyRoundTrip() async throws {
        try await withComposedCockpit { entry, page, _ in
            let window = try XCTUnwrap(page.window)
            NSApp.setActivationPolicy(.accessory)
            let before = Set(NSApp.windows.map(\.windowNumber))
            let status = try XCTUnwrap(entry.liveStatusMenu)
            let settingsIndex = try XCTUnwrap(status.items.firstIndex { $0.title == "Settings…" })
            status.performActionForItem(at: settingsIndex)
            try await waitUntil("Settings is open") {
                guard let settings = entry.settingsHost.window else { return false }
                return self.newVisibleWindows(since: before, except: window).contains { $0 === settings }
            }
            XCTAssertEqual(NSApp.activationPolicy(), .regular, "while Settings is open the app has a Dock icon and the standard menu")
            // The standard main menu is installed at launch (applicationDidFinishLaunching), which the test host never runs.
            let main = try XCTUnwrap(entry.applicationMenu.items.first?.submenu)
            XCTAssertTrue(main.items.contains { $0.keyEquivalent == "," }, "Command-comma opens Settings")
            let close = try XCTUnwrap(main.items.first { $0.keyEquivalent == "w" }, "Command-W closes the window")
            XCTAssertEqual(close.action, #selector(NSWindow.performClose(_:)))
            XCTAssertTrue(["Close", "关闭"].contains(close.title), "Close is localized like the rest of the app menu")
            XCTAssertTrue(main.items.contains { $0.keyEquivalent == "q" }, "Command-Q quits")
            let settings = try XCTUnwrap(entry.settingsHost.window)
            settings.makeKeyAndOrderFront(nil)
            try chooseClose(close, in: main, front: settings)
            try await waitUntil("closing Settings returns the app to an accessory") { NSApp.activationPolicy() == .accessory }
            XCTAssertFalse(settings.isVisible)
            XCTAssertTrue(window.isVisible, "the Deck behind Settings stays open")
        }
    }

    @MainActor func testDockCloseDeckLeavesSettingsAndTheQuotaBarRunning() async throws {
        try await withComposedCockpit(edition: .official) { entry, page, _ in
            let window = try XCTUnwrap(page.window)
            page.setAttached(false)
            try await waitUntil("the Deck is detached") { page.isAwayFromMark }
            await entry.presentSettings()
            let settings = try XCTUnwrap(entry.settingsHost.window)
            settings.makeKeyAndOrderFront(nil)
            let status = try XCTUnwrap(entry.liveStatusMenu)
            let delivery = try XCTUnwrap(entry.composition.store.snapshot.delivery)
            let widget = entry.composition.dock
            let showing = try XCTUnwrap(widget.currentMenuBarPreferences).showDock
            let menu = try XCTUnwrap(entry.applicationDockMenu(NSApp))
            XCTAssertEqual(menu.items.map(\.title), ["Close Deck"])
            menu.performActionForItem(at: 0)
            try await waitUntil("only the Deck closes") { !window.isVisible }
            XCTAssertTrue(settings.isVisible)
            XCTAssertNil(entry.applicationDockMenu(NSApp))
            XCTAssertTrue(entry.liveStatusMenu === status)
            XCTAssertEqual(widget.currentMenuBarPreferences?.showDock, showing)
            XCTAssertEqual(entry.composition.store.snapshot.delivery, delivery)
            XCTAssertTrue(entry.composition.client.isCurrent(delivery))
            settings.close()
        }
    }

    @MainActor func testApplicationCloseItemRoutesToTheDeckWithAndWithoutPageInput() async throws {
        try await withComposedCockpit(edition: .official, takesKeys: true) { entry, page, _ in
            let window = try XCTUnwrap(page.window)
            let menu = try XCTUnwrap(entry.applicationMenu.items.first?.submenu)
            let close = try XCTUnwrap(menu.items.first { $0.keyEquivalent == "w" })
            window.makeKeyAndOrderFront(nil)
            try press("?", code: 44, in: page)
            try await waitUntil("the page owns the keyboard") { page.deckInputOwned }
            let panel = try XCTUnwrap(window as? CockpitPanel)
            let forward = try XCTUnwrap(panel.onOwnedClose)
            var forwarded = 0
            panel.onOwnedClose = { forwarded += 1; forward() }
            defer { panel.onOwnedClose = forward }
            try chooseClose(close, in: menu, front: window)
            XCTAssertEqual(forwarded, 1, "the menu sends Close to the input owner")
            let dockMenu = try XCTUnwrap(entry.applicationDockMenu(NSApp))
            dockMenu.performActionForItem(at: 0)
            XCTAssertTrue(page.deckInputOwned)
            XCTAssertTrue(window.isVisible)
            XCTAssertFalse(page.isClosing)
            XCTAssertEqual(forwarded, 1, "the Dock routes to the page without performing the front window command")
            // Keyboard Help consumes Command-W and stays open until Escape.
            try press("\u{1b}", code: 53, in: page)
            try await waitUntil("Escape releases the keyboard") { !page.deckInputOwned }
            XCTAssertTrue(window.isVisible)
            XCTAssertFalse(page.isClosing)
            try chooseClose(close, in: menu, front: window)
            try await waitUntil("the Deck closes") { !window.isVisible }
            XCTAssertEqual(forwarded, 1, "the unowned Deck closes directly")
        }
    }

    /// CKP-SHELL-31 as amended by D227 and #3302: the drag area is installed on the composed window and the pointer stays
    /// an arrow over it and while dragging.
    @MainActor func testShell31DragAreaKeepsTheArrowOnTheComposedWindow() async throws {
        try await withComposedCockpit { _, page, _ in
            let window = try XCTUnwrap(page.window)
            let area = try dragArea(window)
            let middle = CGPoint(x: area.frame.midX, y: area.frame.midY)
            NSCursor.arrow.set()
            area.mouseDown(with: try event(.leftMouseDown, window, at: middle))
            XCTAssertTrue(area.isDragging)
            XCTAssertEqual(NSCursor.current, NSCursor.arrow, "no hand while dragging")
            area.mouseUp(with: try event(.leftMouseUp, window, at: middle))
            XCTAssertFalse(area.isDragging)
            XCTAssertEqual(NSCursor.current, NSCursor.arrow, "nor after it")
        }
    }
}
#endif
