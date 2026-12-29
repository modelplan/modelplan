// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// G3-22: the menu bar item must never be blank. Uses the window server (status bar), so GUI leg.
@MainActor private final class StatusClickConsole: EngineRowsConsoleSurface {
    var shows = 0
    func show() { shows += 1 }
    func render() {}
    func hide() {}
}

@MainActor private final class TogglingStatusConsole: EngineRowsConsoleSurface {
    var shows = 0, closes = 0, hides = 0
    private(set) var isShowing = false
    var onShowingChanged: (() -> Void)?
    func show() { shows += 1; isShowing = true }
    /// The page closing by itself (its X key or an outside press).
    func pageClosed() { isShowing = false; onShowingChanged?() }
    func render() {}
    func hide() { hides += 1; isShowing = false }
    func requestClose() { closes += 1; isShowing = false }
}

/// D88: an attachable console, as the cockpit is. It records which entry opened it.
@MainActor private final class AttachableStatusConsole: EngineRowsConsoleSurface {
    var entries: [Bool] = []
    private(set) var isShowing = false
    var isDetached = false
    var onShowingChanged: (() -> Void)?
    func show() { show(fromStatusItem: false) }
    func show(fromStatusItem: Bool) { entries.append(fromStatusItem); isShowing = true }
    func setDetached(_ value: Bool) { isDetached = value; onShowingChanged?() }
    func setAttached(_ attached: Bool) { setDetached(!attached) }
    func pageClosed() { isShowing = false; onShowingChanged?() }
    func render() {}
    func hide() { isShowing = false }
    func requestClose() { isShowing = false }
}

@MainActor final class StatusItemLaunchTests: XCTestCase {
    private func click(_ type: NSEvent.EventType, on button: NSButton, flags: NSEvent.ModifierFlags = [], at location: NSPoint = .zero) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: location, modifierFlags: flags, timestamp: 0,
            windowNumber: button.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }

    /// A11Y (14e MacCI): AX clients must find the status item as a labelled button; an icon-only item had no label.
    func testStatusItemButtonIsALabelledAccessibilityButton() async throws {
        let app = try await application(cockpitEntryEnabled: true, console: StatusClickConsole())
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertTrue(button.isAccessibilityElement())
        XCTAssertEqual(button.accessibilityRole(), .button)
        XCTAssertTrue(try XCTUnwrap(button.accessibilityLabel()).hasPrefix("ModelPlan"))
        XCTAssertEqual(button.accessibilityIdentifier(), "status.item")
        XCTAssertNotNil(app.statusMenuForTesting, "the menu stays attached so an AX press shows it natively")
    }
    func testStatusAccessibilityLabelCarriesTheQuota() {
        XCTAssertEqual(EngineDockMenuApplication.statusAccessibilityLabel(title: ""), "ModelPlan")
        XCTAssertEqual(EngineDockMenuApplication.statusAccessibilityLabel(title: "42%"), "ModelPlan 42%")
    }

    /// D44: both halves of a click are claimed, so AppKit never starts menu tracking for a left click.
    func testLeftClickOpensTheCockpitWithoutTheMenu() async throws {
        let console = StatusClickConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertEqual(console.shows, 0, "the cockpit opens on mouse-up")
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.shows, 1)
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseUp, on: button)), "an unpaired mouse-up is not a click")
    }

    /// MENU-07 at the entry: the cockpit opens from the icon's own frame, on release however long the press,
    /// and each later click reaches the same console, which toggles it.
    func testMENU_07ClickOpensBelowTheIconQuickOnlyAndAgainToggles() async throws {
        let console = StatusClickConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        // Build 5: the icon itself once the menu bar has placed it (a parking frame is never an anchor).
        let icon = window.convertToScreen(button.convert(button.bounds, to: nil))
        // macrevc-1283-1: only a drawn window anchors; an occluded one leaves no anchor (D378).
        if window.isVisible, window.occlusionState.contains(.visible) {
            XCTAssertEqual(app.cockpitAnchor, StatusItemAnchor.resolve(window: icon, click: nil, itemWidth: button.bounds.width,
                displays: StatusItemAnchor.Display.system(), menuHeight: NSStatusBar.system.thickness), "the anchor is the icon itself")
        } else {
            // D513: an undrawn icon is no anchor; on a display without a notch the slot left of the leftmost other
            // status item takes its place (the runner's real items gave one), so pin the item list to see the icon alone.
            XCTAssertNotEqual(app.cockpitAnchor, icon, "an undrawn icon is no anchor")
            app.statusMenuBarItems = { [] }
            XCTAssertNil(app.cockpitAnchor, "an undrawn icon and no other item: no anchor (D378)")
        }
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        try await Task.sleep(for: .milliseconds(700)) // longer than a hold would need: there is no hold in v1
        XCTAssertEqual(console.shows, 0, "holding does nothing")
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.shows, 1)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.shows, 2, "the second click reaches the console, which owns the toggle")
    }

    /// G3-40 / MENU-07: a click on the icon while the cockpit is open closes it, through the user close so
    /// its fade and saved position hold; the next click opens it again. Other entries only ever open.
    func testG3_40SecondClickOnTheIconClosesAndThirdReopens() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        func press() throws {
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        }
        try press()
        XCTAssertEqual(console.shows, 1); XCTAssertTrue(console.isShowing)
        try press()
        XCTAssertEqual(console.closes, 1, "the second click closes"); XCTAssertEqual(console.shows, 1)
        XCTAssertEqual(console.hides, 0, "a user close, not the immediate teardown"); XCTAssertFalse(console.isShowing)
        try press()
        XCTAssertEqual(console.shows, 2, "the third click opens again"); XCTAssertTrue(console.isShowing)
        app.showConsole()
        XCTAssertEqual(console.shows, 3); XCTAssertEqual(console.closes, 1, "the Open Cockpit entries never close")
    }

    /// G3-49: the icon's tooltip covered the porthole. It is withdrawn while the cockpit shows, and comes
    /// back on every way the cockpit closes; the accessible help is never withdrawn.
    func testG3_49IconTooltipIsWithdrawnWhileTheCockpitShows() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let tooltip = try XCTUnwrap(button.toolTip, "the icon has a tooltip while the cockpit is closed")
        func press() throws {
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        }
        try press()
        XCTAssertNil(button.toolTip, "no tooltip over the open cockpit")
        XCTAssertEqual(button.accessibilityHelp(), tooltip)
        app.renderMenu()
        XCTAssertNil(button.toolTip, "a menu refresh does not bring it back while open")
        try press()
        XCTAssertEqual(button.toolTip, tooltip, "back after the icon closes the cockpit")
        app.showConsole()
        XCTAssertNil(button.toolTip)
        console.pageClosed()
        XCTAssertEqual(button.toolTip, tooltip, "back after the cockpit closes itself")
    }

    /// D44: these clicks are left to AppKit, which shows the attached menu; sending them would start real tracking.
    func testRightAndControlClickKeepTheMenu() async throws {
        let console = StatusClickConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertTrue(app.statusMenuForTesting === app.liveStatusMenu, "the menu stays attached for right-click and accessibility")
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseDown, on: button, flags: .control)))
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseUp, on: button, flags: .control)))
        XCTAssertFalse(app.handleStatusClick(try click(.rightMouseDown, on: button)))
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseDown, on: button, flags: .command)), "Command-drag moves the icon")
        XCTAssertEqual(console.shows, 0)
    }

    func testLeftClickKeepsTheMenuWhileTheCockpitEntryIsOff() async throws {
        let console = StatusClickConsole()
        let app = try await application(cockpitEntryEnabled: false, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertTrue(app.statusMenuForTesting === app.liveStatusMenu)
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertFalse(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.shows, 0)
    }

    #if MODELPLAN_TEST_ONLY_SPI
    func testStatusDiagnosticsReportTheFirstBlockingGuard() async throws {
        let app = try await application(cockpitEntryEnabled: false)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let down = try click(.leftMouseDown, on: button)
        var lines: [String] = []
        let saved = CockpitFailureLog.verificationLine
        CockpitFailureLog.verificationLine = { lines.append($0) }
        defer { CockpitFailureLog.verificationLine = saved }
        XCTAssertFalse(app.handleStatusClick(down))
        XCTAssertEqual(lines, ["entry=status-item direction=down guard=entry-disabled"])
        await app.prepareForTermination()
        lines.removeAll()
        XCTAssertFalse(app.handleStatusClick(down))
        XCTAssertEqual(lines, ["entry=status-item direction=down guard=terminating"])
    }
    #endif

    func testReopeningTheAppOpensTheCockpitOnlyWhenTheEntryIsOn() async throws {
        for enabled in [true, false] {
            let console = StatusClickConsole()
            let app = try await application(cockpitEntryEnabled: enabled, console: console)
            defer { app.composition.dock.close() }
            XCTAssertFalse(app.applicationShouldHandleReopen(.shared, hasVisibleWindows: false))
            XCTAssertEqual(console.shows, enabled ? 1 : 0)
        }
    }

    /// The status icon and attached red ignition request the rack. The widget's Open Cockpit action
    /// and the other plain open commands still use the regular entrance.
    func testStatusIconAndRedIgnitionRequestTheRackWhilePlainOpensFade() async throws {
        let console = AttachableStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.entries, [true], "the icon click grows from the icon")
        console.pageClosed()
        let ignite = try XCTUnwrap(app.composition.dock.pressIgnition)
        ignite(CGPoint(x: 100, y: 100))
        XCTAssertEqual(console.entries, [true, true], "the attached red ignition also opens from the rack")
        console.pageClosed()
        let openCockpit = try XCTUnwrap(app.composition.dock.showConsole)
        openCockpit()
        XCTAssertEqual(console.entries, [true, true, false], "the widget’s Open Cockpit action fades")
        console.pageClosed()
        app.showConsole()
        XCTAssertEqual(console.entries, [true, true, false, false], "the regular open command fades")
    }

    /// D88: the icon shows its native pressed highlight while the attached cockpit is open; a detached cockpit
    /// is its own window, so the highlight goes off, and comes back when it is put back. Closing clears it.
    func testD88IconIsPressedOnlyWhileTheAttachedCockpitIsOpen() async throws {
        let console = AttachableStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        XCTAssertFalse(button.isHighlighted, "closed: not pressed")
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertTrue(button.isHighlighted, "attached and open: pressed")
        console.setDetached(true)
        XCTAssertFalse(button.isHighlighted, "detached: not pressed")
        console.setDetached(false)
        XCTAssertTrue(button.isHighlighted, "put back: pressed again")
        app.renderMenu()
        XCTAssertTrue(button.isHighlighted, "a menu refresh keeps it")
        console.pageClosed()
        XCTAssertFalse(button.isHighlighted, "closed by the page: not pressed")
    }

    /// b8-owner-27: the menu bar menu's "Attach to menu bar" is checked while attached, switches the cockpit like the
    /// strip's key, follows a detach made elsewhere, and is absent while the cockpit is closed.
    func testAttachToMenuBarItemSyncsBothWays() async throws {
        let console = AttachableStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        func item() -> NSMenuItem? { app.liveStatusMenu?.items.first { $0.title == "Attach to menu bar" } }
        XCTAssertNil(item(), "closed: no attach item")
        app.showConsole(); app.renderMenu() // the normal entry installs the console and its change callback
        XCTAssertEqual(try XCTUnwrap(item()).state, .on, "attached cockpit: checked")
        let entry = try XCTUnwrap(item())
        _ = (entry.target as? NSObject)?.perform(try XCTUnwrap(entry.action), with: entry)
        XCTAssertTrue(console.isDetached, "choosing it detaches, like the detach key")
        XCTAssertEqual(try XCTUnwrap(item()).state, .off, "the menu follows the change")
        let again = try XCTUnwrap(item())
        _ = (again.target as? NSObject)?.perform(try XCTUnwrap(again.action), with: again)
        XCTAssertFalse(console.isDetached, "choosing it again attaches")
        console.setDetached(true)
        XCTAssertEqual(try XCTUnwrap(item()).state, .off, "a detach made on the cockpit unchecks the item")
        console.setDetached(false)
        XCTAssertEqual(try XCTUnwrap(item()).state, .on, "a put back checks it")
        console.pageClosed()
        XCTAssertNil(item())
    }

    private func application(cockpitEntryEnabled: Bool? = nil,
                             console: (any EngineRowsConsoleSurface)? = nil) async throws -> EngineDockMenuApplication {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-item-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: cockpitEntryEnabled, dockEnvironment: normalEntryTestEnvironment, makeConsole: console.map { surface in { _ in surface } }, activateSettings: {})
        await app.prepare()
        return app
    }

    /// Build 5 (owner 11-25, menu-bar binding): the click on the status item names the copy the user pressed. The
    /// button's window says the item is elsewhere (here: whatever the runner's menu bar reports, and a second synthetic
    /// display holds the click), so the cockpit binds to the click; a shortcut open and a close forget it.
    func testBuild5StatusClickBindsTheCockpitToTheClickedCopy() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let real = StatusItemAnchor.Display.system()
        let right = (real.map(\.frame.maxX).max() ?? 0) + 100
        let other = StatusItemAnchor.Display(frame: CGRect(x: right, y: 0, width: 1512, height: 982),
                                             visibleFrame: CGRect(x: right, y: 0, width: 1512, height: 945))
        app.statusDisplays = { real + [other] }
        // macrev2-1251-2 round 2: the press is on the item's copy on the other display while AppKit's button window
        // reports this display's geometry. bc4e03f0 / 6bb2d9cd subtracted the event's offset and rebuilt the reported
        // window's rect on this display. Build 6: the press point is the window server's (here its seam), and the
        // offset in the button, converted through the stale window, lies far outside it and is discarded.
        let window = try XCTUnwrap(button.window)
        let pressed = CGPoint(x: right + 1200, y: 970)
        let centre = NSPoint(x: pressed.x - window.frame.minX, y: pressed.y - window.frame.minY)
        app.statusPressLocation = { _ in pressed }
        func press() throws {
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: centre)))
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button, at: centre)))
        }
        try press()
        XCTAssertEqual(console.shows, 1)
        let anchor = try XCTUnwrap(app.cockpitAnchor, "the clicked copy anchors the cockpit")
        XCTAssertEqual(anchor.midX, pressed.x, accuracy: 0.5, "the rack (centred on the anchor) hangs at the press")
        XCTAssertTrue(anchor.minX <= right + 1200 && right + 1200 <= anchor.maxX, "the anchor holds the click")
        XCTAssertEqual(anchor.width, button.bounds.width, accuracy: 0.5)
        XCTAssertEqual(app.cockpitStatusScreen, other.frame, "the clicked copy's display")
        console.pageClosed()
        XCTAssertNil(app.statusClickAnchor, "a closed cockpit forgets the click")
        try press()
        XCTAssertEqual(console.shows, 2); XCTAssertNotNil(app.statusClickAnchor)
        app.showConsole()
        XCTAssertNil(app.statusClickAnchor, "another entry reads the item again")
        // An aborted press (released off the item) never becomes the anchor.
        console.pageClosed()
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: centre)))
        XCTAssertNotNil(app.statusPress)
        let away = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseUp, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
        XCTAssertTrue(app.handleStatusClick(away))
        XCTAssertNil(app.statusPress); XCTAssertNil(app.statusClickAnchor, "an aborted press leaves no anchor")
    }

    /// Build 6 (owner 11-27, supersedes macrev2-1251-2's window conversion): the press point is the window server's
    /// record of the mouse-down, read once in the monitor, never a conversion through the event's window (which can be
    /// another display's copy, the one behind the notch). The offset inside the button still comes from the same event.
    func testStatusPressUsesTheWindowServersPoint() async throws {
        let app = try await application(cockpitEntryEnabled: true, console: TogglingStatusConsole())
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        let location = button.convert(NSPoint(x: button.bounds.minX + 3, y: button.bounds.midY), to: nil)
        // The window server puts the press 5000 pt right of where the event's window would convert it.
        let converted = window.convertPoint(toScreen: location)
        let server = CGPoint(x: converted.x + 5000, y: converted.y)
        var reads = 0
        app.statusPressLocation = { _ in reads += 1; return server }
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: location)))
        XCTAssertEqual(reads, 1, "read once, at the mouse-down")
        let press = try XCTUnwrap(app.statusPress, "the press is recorded from the event")
        XCTAssertEqual(press.point, server)
        // The rect pairs that point with the same event's offset in the button (3 pt from its left edge).
        XCTAssertEqual(press.rect.minX, server.x - 3, accuracy: 0.5)
        XCTAssertEqual(press.rect.width, button.bounds.width, accuracy: 0.5)
    }

    /// D627 (owner 12-08, b10-owner-124; supersedes D518's flight to a display that shows the icon, and G3-128): the
    /// attached cockpit opens on the display of what was clicked. Matrix through the app: two displays (a MacBook with a
    /// notch, an external) x the MacBook's icon visible / behind the notch x the trigger (a click on the icon on either
    /// display, the widget's red button, shortcut, menu item, reopen, put back) x the widget on either display x the
    /// last active display (AppKit's one status window, the pointer and an earlier open there). The result depends only
    /// on the trigger and the widget's display. Owner report: the first open with the icon hidden on the MacBook stayed
    /// there, the next one flew to the other display.
    func testD627DisplayDependsOnlyOnTheTriggerAndTheWidget() async throws {
        let console = AttachableStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        let width = button.bounds.width
        // Synthetic displays right of every real one, so the runner's own button window is placed on neither.
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let laptop = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1512, height: 982),
                                              visibleFrame: CGRect(x: left, y: 70, width: 1512, height: 875), notchRightEdge: left + 856, id: 1)
        let external = StatusItemAnchor.Display(frame: CGRect(x: left + 1512, y: 0, width: 2560, height: 1440),
                                                visibleFrame: CGRect(x: left + 1512, y: 0, width: 2560, height: 1415), id: 2)
        app.statusDisplays = { [laptop, external] }
        app.statusItemVisibility = { true }; app.checkStatusItemVisibility()
        app.statusMenuBarItems = { [] }; app.statusHostedItems = { [] }
        let shownOnLaptop = CGRect(x: left + 1300, y: 945, width: width, height: 37)
        let hiddenOnLaptop = CGRect(x: left + 769, y: 945, width: width, height: 37)
        let externalCopy = CGRect(x: left + 3860, y: 1415, width: width, height: 25)
        let onLaptop = CGPoint(x: left + 400, y: 500), onExternal = CGPoint(x: left + 2500, y: 700)
        func press(_ copy: CGRect) throws {
            let pressed = CGPoint(x: copy.midX, y: copy.midY)
            app.statusPressLocation = { _ in pressed }
            let local = NSPoint(x: pressed.x - window.frame.minX, y: pressed.y - window.frame.minY)
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: local)))
            XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button, at: local)))
        }
        let triggers = ["click MacBook icon", "click external icon", "red button", "shortcut", "menu item", "reopen", "put back"]
        for iconOnLaptop in [true, false] {
            let laptopCopy = iconOnLaptop ? shownOnLaptop : hiddenOnLaptop
            for widgetOnExternal in [false, true] {
                let widget = CGRect(x: left + (widgetOnExternal ? 3000 : 200), y: 300, width: 120, height: 120)
                app.statusWidgetFrame = { widget }
                let widgetDisplay = widgetOnExternal ? external : laptop
                let widgetAnchor: CGRect? = widgetOnExternal ? externalCopy : (iconOnLaptop ? shownOnLaptop : nil)
                for lastActiveExternal in [false, true] {
                    let active = lastActiveExternal ? externalCopy : laptopCopy
                    let other = lastActiveExternal ? laptopCopy : externalCopy
                    app.statusWindowOverride = { StatusItemAnchor.Known(active) }
                    app.statusCopyFrames = { [StatusItemAnchor.Known(other)] }
                    app.statusPointerLocation = { lastActiveExternal ? onExternal : onLaptop }
                    for trigger in triggers {
                        if trigger == "click MacBook icon" && !iconOnLaptop { continue } // a copy behind the notch cannot be clicked
                        let context = "\(trigger), MacBook icon \(iconOnLaptop ? "visible" : "behind the notch"), widget on the "
                            + "\(widgetOnExternal ? "external" : "MacBook"), last active \(lastActiveExternal ? "external" : "MacBook")"
                        // An earlier open on the last active display, closed again: it never pulls the next open there.
                        app.displayParametersChanged()
                        app.pressIgnition(at: lastActiveExternal ? onExternal : onLaptop); console.pageClosed()
                        switch trigger {
                        case "click MacBook icon", "click external icon":
                            let copy = trigger == "click MacBook icon" ? shownOnLaptop : externalCopy
                            try press(copy)
                            XCTAssertEqual(app.cockpitStatusScreen, (copy == externalCopy ? external : laptop).frame, context)
                            XCTAssertEqual(app.cockpitAnchor?.midX ?? 0, copy.midX, accuracy: 0.5, "under the clicked icon: \(context)")
                        case "put back":
                            // Opened from the icon on the other display (if it shows there), detached, then put back.
                            try press(widgetOnExternal && iconOnLaptop ? shownOnLaptop : externalCopy)
                            console.setDetached(true)
                            XCTAssertEqual(app.cockpitStatusScreen, widgetDisplay.frame, "home while detached: \(context)")
                            console.setAttached(true)
                            XCTAssertEqual(app.cockpitStatusScreen, widgetDisplay.frame, context)
                            XCTAssertEqual(app.cockpitAnchor, widgetAnchor, context)
                        default:
                            switch trigger {
                            case "red button": app.pressIgnition(at: CGPoint(x: widget.midX, y: widget.midY))
                            case "shortcut": app.performShortcut(.openCockpit)
                            case "menu item": app.showConsole()
                            default: _ = app.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false)
                            }
                            XCTAssertTrue(console.isShowing, context)
                            XCTAssertEqual(app.cockpitStatusScreen, widgetDisplay.frame, context)
                            XCTAssertEqual(app.cockpitAnchor, widgetAnchor, context)
                        }
                        console.pageClosed()
                    }
                }
            }
        }
    }

    /// D518 scenario 9 under D627: the display the cockpit is attached to is unplugged while it is open: the cockpit is
    /// placed again on the widget's display (macOS moved the widget to a remaining display); sightings expire with the
    /// change. The pointer on another display never decides while the widget is on a display.
    func testD627UnpluggedWhileOpenGoesToTheWidgetsDisplay() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let width = try XCTUnwrap(app.statusButtonForTesting).bounds.width
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let a = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055), id: 1)
        let b = StatusItemAnchor.Display(frame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1055), id: 2)
        var displays = [a, b]
        app.statusDisplays = { displays }
        app.statusItemVisibility = { true }; app.checkStatusItemVisibility()
        let aCopy = CGRect(x: left + 1700, y: 1055, width: width, height: 25)
        app.statusCopyFrames = { [StatusItemAnchor.Known(aCopy)] }; app.statusMenuBarItems = { [] }
        app.statusPointerLocation = { CGPoint(x: left + 2500, y: 500) }
        var widget = CGRect(x: left + 300, y: 300, width: 120, height: 120)
        app.statusWidgetFrame = { widget }
        app.performShortcut(.openCockpit)
        XCTAssertEqual(app.cockpitStatusScreen, a.frame, "the widget is on A (the pointer on B does not decide)")
        XCTAssertEqual(app.cockpitAnchor, aCopy)
        XCTAssertFalse(app.statusSightings.summary.isEmpty)
        displays = [b]; widget = CGRect(x: left + 2200, y: 300, width: 120, height: 120); app.displayParametersChanged()
        XCTAssertEqual(app.cockpitStatusScreen, b.frame, "A unplugged: placed again on the widget's display, B")
        console.pageClosed()
    }

    /// macrev2-1362-1/-2: the acted-on display is kept by identity through a swap of two connected displays (immediate
    /// and settled display signals), and a bring-forward (shortcut, menu item, reopen) of the shown cockpit with the
    /// pointer elsewhere keeps it; a fresh open after a close follows the new action.
    func testOwner20ActedDisplaySurvivesSwapAndBringForward() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let frameA = CGRect(x: left, y: 0, width: 1920, height: 1080), frameB = CGRect(x: left + 1920, y: 0, width: 1920, height: 1080)
        func display(_ frame: CGRect, _ id: UInt32) -> StatusItemAnchor.Display {
            .init(frame: frame, visibleFrame: CGRect(x: frame.minX, y: 0, width: frame.width, height: 1055), id: id)
        }
        var swapped = false
        app.statusDisplays = { swapped ? [display(frameA, 2), display(frameB, 1)] : [display(frameA, 1), display(frameB, 2)] }
        app.statusItemVisibility = { true }; app.checkStatusItemVisibility()
        app.statusCopyFrames = { [] }; app.statusMenuBarItems = { [] }
        let onA = CGPoint(x: left + 900, y: 500), onB = CGPoint(x: left + 2900, y: 500)
        var pointer = onA
        app.statusPointerLocation = { pointer }
        func screenOfA() -> CGRect { swapped ? frameB : frameA }
        func swapAndSignal(_ entry: String, file: StaticString = #filePath, line: UInt = #line) {
            swapped = true; app.displayParametersChanged()
            XCTAssertEqual(app.cockpitStatusScreen, screenOfA(), "\(entry): immediate", file: file, line: line)
            app.checkStatusItemVisibility()
            XCTAssertEqual(app.cockpitStatusScreen, screenOfA(), "\(entry): settled", file: file, line: line)
            swapped = false; app.displayParametersChanged()
            XCTAssertEqual(app.cockpitStatusScreen, screenOfA(), "\(entry): swapped back", file: file, line: line)
        }
        // Widget red button on A.
        app.pressIgnition(at: onA); XCTAssertEqual(app.cockpitStatusScreen, frameA)
        swapAndSignal("widget")
        // Bring-forward entries with the pointer on B keep A.
        pointer = onB
        app.performShortcut(.openCockpit); XCTAssertEqual(app.cockpitStatusScreen, frameA, "shortcut bring-forward")
        app.showConsole(); XCTAssertEqual(app.cockpitStatusScreen, frameA, "menu bring-forward")
        _ = app.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: true); XCTAssertEqual(app.cockpitStatusScreen, frameA, "reopen bring-forward")
        console.pageClosed()
        // A fresh open follows its own action.
        app.performShortcut(.openCockpit); XCTAssertEqual(app.cockpitStatusScreen, frameB, "fresh shortcut on B")
        console.pageClosed()
        // Shortcut on A, then the swap.
        pointer = onA
        app.performShortcut(.openCockpit); XCTAssertEqual(app.cockpitStatusScreen, frameA)
        pointer = onB
        swapAndSignal("shortcut")
        console.pageClosed()
        // Menu-bar click on A's copy.
        let pressed = CGPoint(x: left + 1700, y: 1067)
        app.statusPressLocation = { _ in pressed }
        let local = NSPoint(x: pressed.x - window.frame.minX, y: pressed.y - window.frame.minY)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: local)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button, at: local)))
        XCTAssertEqual(app.cockpitStatusScreen, frameA, "click on A")
        swapAndSignal("click")
        console.pageClosed()
    }

    /// macrev2-1362-1 round 2 through the app: a main-display change puts the recorded point on the edge A now shares
    /// with B (listed first); the cockpit stays on A, which is still connected.
    func testOwner20MainDisplayChangeSharedEdgeStaysOnTheRecordedDisplay() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 2100
        var changed = false
        app.statusDisplays = {
            changed
                ? [.init(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055), id: 2),
                   .init(frame: CGRect(x: left + 1920, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: left + 1920, y: 0, width: 2560, height: 1415), id: 1)]
                : [.init(frame: CGRect(x: left, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: left, y: 0, width: 2560, height: 1415), id: 1),
                   .init(frame: CGRect(x: left - 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left - 1920, y: 0, width: 1920, height: 1055), id: 2)]
        }
        app.statusItemVisibility = { true }; app.checkStatusItemVisibility()
        app.statusCopyFrames = { [] }; app.statusMenuBarItems = { [] }
        app.statusPointerLocation = { CGPoint(x: left + 1920, y: 700) }
        app.performShortcut(.openCockpit)
        XCTAssertEqual(app.cockpitStatusScreen, CGRect(x: left, y: 0, width: 2560, height: 1440))
        changed = true; app.displayParametersChanged()
        XCTAssertEqual(app.cockpitStatusScreen, CGRect(x: left + 1920, y: 0, width: 2560, height: 1440), "A, not B on the shared edge")
        app.checkStatusItemVisibility()
        XCTAssertEqual(app.cockpitStatusScreen, CGRect(x: left + 1920, y: 0, width: 2560, height: 1440), "settled")
        console.pageClosed()
    }

    /// macrev2-1362-3 round 2: a click on notchless A while AppKit reports only the copy on B; then the menu bar
    /// overflows and the item is hidden on every display. The old click rect is not reused: A's slot left of its
    /// leftmost visible item.
    func testOwner20HiddenEverywhereAfterAClickUsesTheSlotOnTheClickedDisplay() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        let width = button.bounds.width
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let a = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055))
        let b = StatusItemAnchor.Display(frame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1055))
        app.statusDisplays = { [a, b] }
        var visible = true
        app.statusItemVisibility = { visible }; app.checkStatusItemVisibility()
        app.statusCopyFrames = { [StatusItemAnchor.Known(CGRect(x: left + 3500, y: 1055, width: width, height: 25))] }
        let items = [CGRect(x: left + 1000, y: 1055, width: 40, height: 25), CGRect(x: left + 1600, y: 1055, width: 40, height: 25)]
        app.statusMenuBarItems = { items }
        app.statusPointerLocation = { CGPoint(x: left + 3000, y: 500) }
        let pressed = CGPoint(x: left + 1500, y: 1067)
        app.statusPressLocation = { _ in pressed }
        let local = NSPoint(x: pressed.x - window.frame.minX, y: pressed.y - window.frame.minY)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: local)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button, at: local)))
        XCTAssertEqual(app.cockpitStatusScreen, a.frame, "the visible click opens on A")
        XCTAssertEqual(app.cockpitAnchor?.midX ?? 0, pressed.x, accuracy: 0.5)
        visible = false; app.checkStatusItemVisibility()
        XCTAssertEqual(app.cockpitStatusScreen, a.frame)
        XCTAssertEqual(app.cockpitAnchor, CGRect(x: left + 1000 - width, y: 1055, width: width, height: 25), "A's slot, not the old click rect")
        console.pageClosed()
    }

    /// macrev2-1362-4/-5 through the widget entry, under D627: AppKit's only window is placed on the built-in display but
    /// undrawn (behind the notch); the window server lists the drawn hosted copies on both externals, and a foreign
    /// status-layer panel elsewhere. The red button on the built-in stays on the built-in (notch edge, no anchor), also
    /// while AppKit's own check says the item is hidden everywhere; on the portrait display it hangs from the hosted copy
    /// there; the foreign panel never becomes a copy.
    func testD627UndrawnReferenceThroughTheWidgetStaysOnTheWidgetsDisplay() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 2000
        let builtIn = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: left, y: 56, width: 1470, height: 867),
                                               notchRightEdge: left + 840, id: 1)
        let portrait = StatusItemAnchor.Display(frame: CGRect(x: left + 1470, y: 158, width: 1440, height: 2560),
                                                visibleFrame: CGRect(x: left + 1470, y: 158, width: 1440, height: 2560), id: 2)
        let mate = StatusItemAnchor.Display(frame: CGRect(x: left - 1090, y: 956, width: 2560, height: 1707),
                                            visibleFrame: CGRect(x: left - 1090, y: 956, width: 2560, height: 1707), id: 3)
        app.statusDisplays = { [builtIn, portrait, mate] }
        var visible = true
        app.statusItemVisibility = { visible }; app.checkStatusItemVisibility()
        let own = CGRect(x: left + 474, y: 923, width: 34, height: 33)
        let portraitCopy = CGRect(x: left + 1912, y: 2688, width: 34, height: 30), mateCopy = CGRect(x: left + 472, y: 2633, width: 34, height: 30)
        app.statusWindowOverride = { StatusItemAnchor.Known(own, drawn: false) }
        app.statusCopyFrames = { [] }; app.statusMenuBarItems = { [] }
        app.statusHostedItems = { [
            .init(rect: own, onscreen: false), .init(rect: portraitCopy, onscreen: true), .init(rect: mateCopy, onscreen: true),
            .init(rect: CGRect(x: left + 474, y: 2633, width: 34, height: 30), onscreen: true, host: false),
        ] }
        app.statusPointerLocation = { CGPoint(x: left + 2000, y: 1000) }
        app.pressIgnition(at: CGPoint(x: left + 400, y: 500))
        XCTAssertEqual(app.cockpitStatusScreen, builtIn.frame, "the widget's display, though the externals show the icon")
        XCTAssertNil(app.cockpitAnchor, "from the notch edge (D378)")
        console.pageClosed()
        app.pressIgnition(at: CGPoint(x: left + 2000, y: 1000))
        XCTAssertEqual(app.cockpitStatusScreen, portrait.frame)
        XCTAssertEqual(app.cockpitAnchor, portraitCopy, "under the live hosted copy there")
        console.pageClosed()
        visible = false; app.checkStatusItemVisibility()
        app.displayParametersChanged()
        app.pressIgnition(at: CGPoint(x: left + 400, y: 500))
        XCTAssertEqual(app.cockpitStatusScreen, builtIn.frame, "AppKit says hidden everywhere: still the widget's display")
        XCTAssertNil(app.cockpitAnchor)
        console.pageClosed()
        // Only the foreign panel would match on the externals: no copy there; the portrait display drops from its menu
        // bar's right edge (no anchor), never another display.
        app.statusHostedItems = { [.init(rect: own, onscreen: false), .init(rect: mateCopy, onscreen: true, host: false)] }
        app.displayParametersChanged()
        app.pressIgnition(at: CGPoint(x: left + 2000, y: 1000))
        XCTAssertEqual(app.cockpitStatusScreen, portrait.frame)
        XCTAssertNil(app.cockpitAnchor)
        console.pageClosed()
    }

    /// G3-46: when macOS hides the icon behind a full menu bar, the cockpit has no anchor to open under and
    /// uses the top-right fallback; once the icon shows again it anchors on the icon.
    func testG3_46HiddenIconGivesNoCockpitAnchor() async throws {
        let app = try await application(cockpitEntryEnabled: true)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        var visible = false
        app.statusItemVisibility = { visible }
        app.checkStatusItemVisibility()
        app.statusMenuBarItems = { [] }
        XCTAssertNil(app.cockpitAnchor, "a hidden icon is not an anchor")
        // macrev2-1362-3 (D513): hidden on every display, a display without a notch with other status items still gets
        // the slot left of its leftmost item.
        if let display = StatusItemAnchor.Display.system().first, display.notchRightEdge == nil, let button = app.statusButtonForTesting {
            let item = CGRect(x: display.frame.maxX - 300, y: display.frame.maxY - 20, width: 30, height: 18)
            app.statusMenuBarItems = { [item] }
            app.statusPointerLocation = { CGPoint(x: display.frame.midX, y: display.frame.midY) }
            XCTAssertEqual(app.cockpitAnchor, CGRect(x: item.minX - button.bounds.width, y: item.minY, width: button.bounds.width, height: 18))
            app.statusMenuBarItems = { [] }
        }
        visible = true
        app.checkStatusItemVisibility()
        if let button = app.statusButtonForTesting, let window = button.window, window.isVisible, window.occlusionState.contains(.visible),
           StatusItemAnchor.menuBarDisplay(of: window.convertToScreen(button.convert(button.bounds, to: nil)),
                                           displays: StatusItemAnchor.Display.system(), menuHeight: NSStatusBar.system.thickness) != nil {
            // b8-owner-20: the anchor is the copy on the display acted on; put the pointer on the button's display.
            let frame = window.convertToScreen(button.convert(button.bounds, to: nil))
            app.statusPointerLocation = { CGPoint(x: frame.midX, y: frame.midY) }
            XCTAssertNotNil(app.cockpitAnchor, "a visible, placed icon anchors again")
        }
    }

    func testLaunchedStatusButtonShowsTheTemplateImageOrAVisibleTitle() async throws {
        let app = try await application()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        // The same install + first render applicationDidFinishLaunching runs, without starting the engine lifecycle.
        app.installStatusItem()
        app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        if let image = button.image {
            XCTAssertTrue(image.isTemplate)
            XCTAssertGreaterThan(image.size.width, 0); XCTAssertGreaterThan(image.size.height, 0)
            XCTAssertFalse(image.representations.isEmpty)
        } else {
            XCTAssertEqual(button.title, EngineDockMenuApplication.statusFallbackTitle)
        }
        XCTAssertTrue(button.image != nil || !button.title.isEmpty, "The status item must never be zero-width")
        XCTAssertNotNil(button.image, "Template image lookup: \(CommunityMenuBarResources.lastLookup)")
    }

    /// G3-22 (owner Mac, build 5): the item exists but sits behind the notch of a full menu bar.
    /// An icon-only item is square, and a covered item is announced in the widget menu and Settings.
    func testCoveredStatusItemIsAnnouncedAndIconOnlyItemIsSquare() async throws {
        let app = try await application()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem()
        app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        if button.title.isEmpty, button.image != nil {
            XCTAssertEqual(app.statusLengthForTesting, NSStatusItem.squareLength, "an icon-only item uses the square length")
            XCTAssertEqual(button.imagePosition, .imageOnly)
        }
        var visible = false
        app.statusItemVisibility = { visible }
        app.checkStatusItemVisibility()
        let notice = "The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Gauges, the Launch button, or the shortcut below."
        // The warning belongs to Settings only: the widget's context menu never carries it (G3-57).
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title == notice },
                       "the widget context menu has no hidden-icon item")
        XCTAssertEqual(app.settingsHost.application.editor.context.statusItemNotice?.chinese, "菜单栏图标被遮住了。可能是菜单栏已满，或被屏幕刘海挡住，拖动也不一定有用。仍可用：额度条。", "cockpit entry off: no ignition key or shortcut is promised")
        visible = true
        app.checkStatusItemVisibility()
        XCTAssertNil(app.settingsHost.application.editor.context.statusItemNotice)
    }

    /// G3-57 (owner, two displays): the "menu bar is full" warning showed although the icon was visible on the
    /// external display. The icon is hidden only when its window is on screen on NO display.
    func testG3_57IconVisibleOnAnyDisplayGivesNoHiddenWarning() async throws {
        let app = try await application()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let notice = "The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Gauges, the Launch button, or the shortcut below."
        // Hidden on the built-in display, shown on the external one: no warning.
        app.statusWindowVisibilities = { [false, true] }
        app.checkStatusItemVisibility()
        XCTAssertFalse(app.statusItemHidden)
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title == notice })
        XCTAssertNil(app.settingsHost.application.editor.context.statusItemNotice)
        // Hidden everywhere: the warning.
        app.statusWindowVisibilities = { [false, false] }
        app.checkStatusItemVisibility()
        XCTAssertTrue(app.statusItemHidden)
        XCTAssertNotNil(app.settingsHost.application.editor.context.statusItemNotice)
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title == notice },
                       "hidden on every display: Settings warns, the widget context menu does not")
        // Back on one display: cleared.
        app.statusWindowVisibilities = { [true, false] }
        app.checkStatusItemVisibility()
        XCTAssertFalse(app.statusItemHidden)
        XCTAssertNil(app.settingsHost.application.editor.context.statusItemNotice)
        XCTAssertNil(EngineDockMenuApplication.anyWindowVisible([]), "no known window gives no verdict")
    }

    /// G3-71 (macrevc-790-1): the hidden-icon notice promises the ignition key and the shortcut only where the cockpit entry can use them.
    func testHiddenIconNoticePromisesOnlyWhatTheBuildCanOpen() async throws {
        for (enabled, mentionsKey) in [(false, false), (true, true)] {
            let app = try await application(cockpitEntryEnabled: enabled)
            defer { app.removeStatusItem(); app.composition.dock.close() }
            app.installStatusItem(); app.renderMenu()
            app.statusWindowVisibilities = { [false] }
            app.checkStatusItemVisibility()
            let english = try XCTUnwrap(app.settingsHost.application.editor.context.statusItemNotice?.english)
            XCTAssertEqual(english.contains("Launch button"), mentionsKey, "cockpit entry \(enabled)")
            XCTAssertEqual(english.contains("shortcut"), mentionsKey, "cockpit entry \(enabled)")
        }
    }

    func testMissingTemplateImageFallsBackToAVisibleTitle() async throws {
        let app = try await application()
        defer { app.composition.dock.close() }
        let button = NSButton(title: "", target: nil, action: nil)
        EngineDockMenuApplication.configureStatusButton(button, image: nil, barThickness: 22)
        app.applyStatusContent(to: button, detail: "")
        XCTAssertNil(button.image)
        let presented = app.composition.menuPresentation.title
        XCTAssertEqual(button.title, presented.isEmpty ? EngineDockMenuApplication.statusFallbackTitle : presented)
        XCTAssertFalse(button.title.isEmpty)
    }

    func testPackagedLookupResolvesFromTheAppResourceDirectoryAtAnyInstallPath() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-install-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        for parent in ["Applications", "Downloads/nested folder"] {
            let app = root.appendingPathComponent(parent).appendingPathComponent("ModelPlan Community.app")
            let resources = app.appendingPathComponent("Contents/Resources")
            try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
            let main = try XCTUnwrap(Bundle(url: app))
            let resolved = try XCTUnwrap(CommunityMenuBarResources.packagedBundleURL(main: main))
            XCTAssertEqual(resolved.lastPathComponent, CommunityMenuBarResources.bundleName)
            XCTAssertEqual(resolved.deletingLastPathComponent().resolvingSymlinksInPath().path, resources.resolvingSymlinksInPath().path)
            XCTAssertNil(CommunityMenuBarResources.templateImage(appURL: app))
            XCTAssertTrue(CommunityMenuBarResources.lastLookup.hasPrefix("missing"))
            try FileManager.default.copyItem(at: CommunityMenuBarResources.buildBundleURL, to: resources.appendingPathComponent(CommunityMenuBarResources.bundleName))
            XCTAssertTrue(try XCTUnwrap(CommunityMenuBarResources.templateImage(appURL: app)).isTemplate)
            XCTAssertTrue(CommunityMenuBarResources.lastLookup.hasPrefix("loaded"))
        }
        XCTAssertNil(CommunityMenuBarResources.packagedBundleURL(main: try XCTUnwrap(Bundle(url: root))), "Outside an .app the build bundle is used")
    }
}
