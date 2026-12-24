// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// The cockpit as the ignition sees it: showing or not, attached to the menu bar or detached (D204 v3).
/// `IgnitionHoldEntryTests` uses the same stand-in.
@MainActor final class IgnitionConsole: EngineRowsConsoleSurface {
    var opens: [Bool] = [], closes = 0
    var showing = false, detached = false
    /// Covered by other windows, on another Space or minimised; an open brings it to the front.
    var behindOtherWindows = false
    var onShowingChanged: (() -> Void)?
    func show() { show(fromStatusItem: false) }
    func show(fromStatusItem: Bool) { opens.append(fromStatusItem); showing = true; behindOtherWindows = false }
    func render() {}
    func hide() { showing = false }
    var isShowing: Bool { showing }
    var isDetached: Bool { detached }
    var isInFront: Bool { !behindOtherWindows }
    var isVisibleToUser: Bool { showing }
    var isOverlapped: Bool { behindOtherWindows }
    func requestClose() { closes += 1; showing = false; onShowingChanged?() }
    /// The page's own close (the title strip's close key, an outside click).
    func closeFromPage() { showing = false; onShowingChanged?() }
}

/// D204 v3 (G3-94): attached to the menu bar, the widget's red ignition toggles the cockpit like a menu bar popover;
/// detached, it always brings the cockpit to the front and never closes it. Normal entry: the real application and
/// Dock host; the ignition is pressed through the Dock button's own action. Only the cockpit window is a stand-in
/// (its bring-to-front and placement are tested on the real controller in `CockpitIgnitionVisibilityTests`).
/// D204 is the Rocket ignition's rule. The application's own Dock host draws the TE widget, whose top key follows #2624,
/// so the Rocket button is pressed on a Rocket Dock host wired to the application's ignition action.
@MainActor final class IgnitionEntryTests: XCTestCase {
    private var console: IgnitionConsole?
    private var rocket: StaticDockPreviewHost?

    private func makeApp() async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("ign-entry-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.autoHide = false }
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            makeConsole: { [weak self] _ in let surface = IgnitionConsole(); self?.console = surface; return surface }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation()
        addTeardownBlock { @MainActor [weak self] in self?.rocket?.close(); app.composition.dock.close() }
        return app
    }
    /// The Rocket ignition button's own action, as a click on it sends it.
    private func pressIgnition(_ app: EngineDockMenuApplication) {
        if rocket == nil {
            let dock = StaticDockPreviewHost(currentDate: app.composition.currentDate, createsNativePanels: false,
                                             nativeEnvironment: normalEntryTestEnvironment)
            dock.pressIgnition = app.composition.dock.pressIgnition
            dock.setPresentationAllowed(true)
            rocket = dock
        }
        XCTAssertNotNil(rocket?.pressIgnition, "the application wired its ignition action")
        XCTAssertTrue(NSApp.sendAction(NSSelectorFromString("ignitionPressed"), to: rocket, from: nil))
    }

    /// G3-94: attached, a press opens and a press while it is open closes it (it used to open it again).
    func testAttachedPressOpensAndPressAgainCloses() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        XCTAssertEqual(console.opens, [true], "attached ignition uses the menu-bar rack entrance")
        pressIgnition(app)
        XCTAssertEqual(console.closes, 1, "a press on the open attached cockpit closes it")
        XCTAssertEqual(console.opens.count, 1, "and does not open it again")
        XCTAssertFalse(console.isShowing)
        pressIgnition(app)
        XCTAssertEqual(console.opens.count, 2, "closed: the next press opens again")
    }

    /// Opened attached from the menu bar icon, the ignition closes it like the icon does.
    func testIconOpenThenIgnitionCloses() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        app.toggleConsole()
        let console = try XCTUnwrap(console)
        XCTAssertEqual(console.opens, [true], "the icon opens by growing out of itself")
        pressIgnition(app)
        XCTAssertEqual(console.closes, 1)
        XCTAssertEqual(console.opens.count, 1)
    }

    func testAttachedIgnitionRaisesCockpitBehindAnotherApp() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.behindOtherWindows = true

        pressIgnition(app)

        XCTAssertEqual(console.opens, [true, true])
        XCTAssertEqual(console.closes, 0)
        XCTAssertTrue(console.isShowing && console.isInFront)
    }

    /// #2624 row 8 through the application: a covered Deck comes to the front first, the next press closes it.
    func testTEWidgetEntriesRaiseACoveredDeckAndThenCloseIt() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        app.showConsole()
        let console = try XCTUnwrap(console)
        var selected: [TEDeckScope] = []
        app.selectTEDeckScope = { selected.append($0) }
        app.teDeckScope = { selected.last ?? .all }
        app.teEntry.doubleClickMs = { 0 }

        let point = CGPoint(x: 100, y: 100)
        for subscription in ["codex#1", nil] as [String?] {
            console.behindOtherWindows = true
            XCTAssertTrue(console.isVisibleToUser)
            XCTAssertTrue(app.teWidgetEntry(subscriptionID: subscription, at: point))
            XCTAssertTrue(console.isInFront)
        }

        XCTAssertEqual(console.opens.count, 3, "each widget click brings the existing cockpit forward")
        XCTAssertEqual(selected, [.subscription("codex#1")], "the mark brings the Deck forward as it is")
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: "codex#2", at: point))
        XCTAssertEqual(selected.last, .subscription("codex#2"))
        XCTAssertEqual(console.opens.count, 3, "the uncovered Deck only changes its content")
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: "codex#2", at: point))
        XCTAssertEqual(console.closes, 1, "the cell it shows closes it")
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: nil, at: point))
        XCTAssertEqual(selected.last, .all)
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: nil, at: point))
        XCTAssertEqual(console.closes, 2, "and so does the mark on top")
    }

    /// Closed by its own title-strip close key, the cockpit opens again on the next press.
    func testTitleStripCloseThenIgnitionOpens() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.closeFromPage()
        pressIgnition(app)
        XCTAssertEqual(console.closes, 0, "nothing to close")
        XCTAssertEqual(console.opens.count, 2, "the press opens it")
    }

    /// Detached and already in front, a press keeps it open (it is brought to the front again, nothing closes).
    func testDetachedPressWhenInFrontStaysOpen() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.detached = true
        pressIgnition(app); pressIgnition(app)
        XCTAssertEqual(console.closes, 0, "the ignition never closes a detached cockpit")
        XCTAssertTrue(console.isShowing)
        XCTAssertEqual(console.opens.count, 3, "each press brings it to the front")
    }

    /// Detached and covered (or on another Space, or minimised): a press brings it to the front.
    func testDetachedCoveredComesToFront() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.detached = true; console.behindOtherWindows = true
        pressIgnition(app)
        XCTAssertEqual(console.closes, 0)
        XCTAssertFalse(console.behindOtherWindows, "brought to the front")
        XCTAssertTrue(console.isShowing)
    }

    /// b9-owner-81: the menu bar icon on a detached cockpit that is open but covered brings it to the front (like the
    /// red ignition) instead of closing it; one already in front still toggles closed (G3-40).
    func testStatusIconBringsCoveredDetachedCockpitToFront() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.detached = true; console.behindOtherWindows = true
        app.toggleConsole()
        XCTAssertEqual(console.closes, 0, "a covered detached cockpit is not closed by the icon")
        XCTAssertFalse(console.behindOtherWindows, "it is brought to the front")
        XCTAssertTrue(console.isShowing)
        app.toggleConsole()
        XCTAssertEqual(console.closes, 1, "in front: the icon toggles it closed")
    }

    /// Detached and closed from its title strip: the next press opens it again (at its last position: the shell
    /// session keeps the detached place, see `CockpitIgnitionVisibilityTests`).
    func testClosedDetachedOpensOnPress() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        pressIgnition(app)
        let console = try XCTUnwrap(console)
        console.detached = true
        console.closeFromPage()
        pressIgnition(app)
        XCTAssertEqual(console.opens, [true, false], "a detached reopen does not use the rack")
        XCTAssertTrue(console.isShowing)
    }

    /// Two displays: the open carries the point the ignition was pressed at, for a detached open's display; an
    /// attached cockpit opens on that display too (D627; placement: `CockpitScreenSelectionTests`, `StatusItemLaunchTests`).
    func testThePressPointGoesWithTheOpen() async throws {
        _ = NSApplication.shared
        let app = try await makeApp()
        let onSecondDisplay = CGPoint(x: 3990, y: 700)
        let press = try XCTUnwrap(app.composition.dock.pressIgnition)
        press(onSecondDisplay)
        XCTAssertEqual(app.cockpitOpenPoint, onSecondDisplay)
        XCTAssertEqual(console?.opens, [true], "a widget press on another display still uses the rack entrance")
        press(CGPoint(x: 10, y: 10))
        XCTAssertEqual(console?.closes, 1)
        XCTAssertEqual(app.cockpitOpenPoint, onSecondDisplay, "closing keeps the last open's display")
        app.toggleConsole()
        XCTAssertNil(app.cockpitOpenPoint, "the menu bar icon opens on its own display")
    }
}
