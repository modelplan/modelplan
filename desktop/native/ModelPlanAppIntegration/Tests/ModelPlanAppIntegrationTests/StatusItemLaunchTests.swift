// SPDX-License-Identifier: MIT
import AppKit
import XCTest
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
            XCTAssertNil(app.cockpitAnchor, "an undrawn icon is no anchor")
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

    /// b8-owner-27: the menu bar menu's "Attach to Menu Bar" is checked while attached, switches the cockpit like the
    /// strip's key, follows a detach made elsewhere, and is absent while the cockpit is closed.
    func testAttachToMenuBarItemSyncsBothWays() async throws {
        let console = AttachableStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        func item() -> NSMenuItem? { app.liveStatusMenu?.items.first { $0.title == "Attach to Menu Bar" } }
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

    /// Build 6 (owner 11-27): every open entry with a synthetic notch display (the item's copy there is behind the
    /// notch) and an external display. Invariant: the cockpit opens on the display the user acted on, and never under
    /// the notch-covered copy. On main each of these anchored to that copy, on the built-in display.
    func testBuild6EveryOpenEntryAvoidsTheCopyBehindTheNotch() async throws {
        let console = TogglingStatusConsole()
        let app = try await application(cockpitEntryEnabled: true, console: console)
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.installStatusItem(); app.renderMenu()
        let button = try XCTUnwrap(app.statusButtonForTesting), window = try XCTUnwrap(button.window)
        let width = button.bounds.width
        // Synthetic displays right of every real one, so the runner's own button window is placed on neither.
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let laptop = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1512, height: 982),
                                              visibleFrame: CGRect(x: left, y: 70, width: 1512, height: 875), notchRightEdge: left + 856)
        let external = StatusItemAnchor.Display(frame: CGRect(x: left + 1512, y: 0, width: 2560, height: 1440),
                                                visibleFrame: CGRect(x: left + 1512, y: 0, width: 2560, height: 1415))
        app.statusDisplays = { [laptop, external] }
        // The external display shows the item (an occlusion notification must not re-read the runner's real windows).
        app.statusItemVisibility = { true }; app.checkStatusItemVisibility()
        let hidden = CGRect(x: left + 769, y: 945, width: width, height: 37)
        var copies = [StatusItemAnchor.Known(hidden)]
        app.statusCopyFrames = { copies }
        let onLaptop = CGPoint(x: left + 400, y: 500), onExternal = CGPoint(x: left + 2500, y: 700)
        func assertExternal(_ entry: String, file: StaticString = #filePath, line: UInt = #line) throws {
            XCTAssertEqual(app.cockpitStatusScreen, external.frame, entry, file: file, line: line)
            let anchor = try XCTUnwrap(app.cockpitAnchor, entry, file: file, line: line)
            XCTAssertEqual(StatusItemAnchor.menuBarDisplay(of: anchor, displays: [laptop, external], menuHeight: 24), external, entry, file: file, line: line)
            XCTAssertFalse(anchor.intersects(hidden), entry, file: file, line: line)
        }
        // Red button on the notch display.
        app.pressIgnition(at: onLaptop); XCTAssertEqual(console.shows, 1)
        try assertExternal("red button, notch display")
        console.pageClosed()
        // Red button on the external display.
        app.pressIgnition(at: onExternal); try assertExternal("red button, external display")
        console.pageClosed()
        // Shortcut, status menu item / app menu, and reopening the app (restore).
        app.performShortcut(.openCockpit); try assertExternal("shortcut")
        console.pageClosed()
        app.showConsole(); try assertExternal("menu item")
        console.pageClosed()
        _ = app.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false); try assertExternal("reopen")
        console.pageClosed()
        // Status-item click on the external copy: the press's display, even though AppKit's window is elsewhere.
        let pressed = CGPoint(x: left + 3860, y: 1427)
        app.statusPressLocation = { _ in pressed }
        let local = NSPoint(x: pressed.x - window.frame.minX, y: pressed.y - window.frame.minY)
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button, at: local)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button, at: local)))
        try assertExternal("status item click")
        XCTAssertEqual(app.cockpitAnchor?.midX ?? 0, pressed.x, accuracy: 0.5)
        console.pageClosed()
        // The laptop's copy comes out from behind the notch: a red button there opens under it; with no point the
        // last click (on the external) still decides.
        let shown = CGRect(x: left + 1300, y: 945, width: width, height: 37)
        copies = [StatusItemAnchor.Known(shown)]
        app.pressIgnition(at: onLaptop)
        XCTAssertEqual(app.cockpitStatusScreen, laptop.frame); XCTAssertEqual(app.cockpitAnchor, shown)
        console.pageClosed()
        app.performShortcut(.openCockpit); try assertExternal("shortcut after an external click")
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
        XCTAssertNil(app.cockpitAnchor, "a hidden icon is not an anchor")
        visible = true
        app.checkStatusItemVisibility()
        if let button = app.statusButtonForTesting, let window = button.window, window.isVisible, window.occlusionState.contains(.visible),
           StatusItemAnchor.menuBarDisplay(of: window.convertToScreen(button.convert(button.bounds, to: nil)),
                                           displays: StatusItemAnchor.Display.system(), menuHeight: NSStatusBar.system.thickness) != nil {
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
        let notice = "The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Widget, the ignition key, or the shortcut below."
        // The warning belongs to Settings only: the widget's context menu never carries it (G3-57).
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title == notice },
                       "the widget context menu has no hidden-icon item")
        XCTAssertEqual(app.settingsHost.application.editor.context.statusItemNotice?.chinese, "菜单栏图标被遮住了。可能是菜单栏已满，或被屏幕刘海挡住，拖动也不一定有用。仍可用：额度挂件。", "cockpit entry off: no ignition key or shortcut is promised")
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
        let notice = "The menu bar icon is hidden — the menu bar may be full or the camera notch may cover it. You can still use the Quota Widget, the ignition key, or the shortcut below."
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
            XCTAssertEqual(english.contains("ignition key"), mentionsKey, "cockpit entry \(enabled)")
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
