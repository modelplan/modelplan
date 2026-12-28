// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanInstruments
import ModelPlanSettings
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class TourPlacementTests: XCTestCase {
    private let visible = CGRect(x: 0, y: 0, width: 1440, height: 860)
    private let size = CGSize(width: 360, height: 140)

    func testTourPanelDisplaysThreeConsecutiveCounters() async throws {
        _ = NSApplication.shared
        let screen = try XCTUnwrap(NSScreen.main)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("settings.json"))
        let overlay = InstrumentHelpOverlay(layer: HelpUILayerView())
        let host = await HintExecutionHost.restored(persistence: store, scheduler: HintCommonModeScheduler(), overlay: overlay)
        let anchor = CGRect(x: screen.visibleFrame.midX, y: screen.visibleFrame.midY, width: 20, height: 20)
        var showing = false
        let coordinator = TourCoordinator(.init(
            host: host, language: { .english }, reduceMotion: { true },
            cockpitEntryAvailable: { true }, hasSubscription: { true }, widgetShown: { true },
            widgetTurnedOff: { false }, helpMapVisible: { false }, dragging: { false },
            widgetFrame: { anchor }, launchButtonFrame: { anchor }, menuBarIconFrame: { anchor },
            cockpitAttachmentKey: { nil }, cockpitTourFrames: { ["window": screen.visibleFrame, "cap": anchor] },
            refreshCockpitFrames: {}, cockpitShowing: { showing }, openCockpit: { showing = true },
            windowPolicy: { (.none, []) }))
        defer { coordinator.dispose(); host.dispose() }

        func counter() throws -> String {
            let panel = try XCTUnwrap(NSApp.windows.first { $0.isVisible && $0.contentView is TourBubbleView })
            let labels = try XCTUnwrap(panel.contentView).subviews.compactMap { $0 as? NSTextField }
            return try XCTUnwrap(labels.first { $0.stringValue.contains("/") }).stringValue
        }
        XCTAssertTrue(coordinator.startFromFirstRun())
        XCTAssertEqual(try counter(), "1/3")
        coordinator.apply(.openItForMe)
        XCTAssertEqual(try counter(), "2/3")
        coordinator.apply(.next)
        XCTAssertEqual(try counter(), "3/3")
        await host.flushPersistence()
    }

    func testBubbleHangsBelowATargetThatHasRoomUnderIt() {
        let target = CGRect(x: 600, y: 700, width: 40, height: 40)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertLessThan(frame.maxY, target.minY)
        XCTAssertFalse(frame.intersects(target)); XCTAssertTrue(visible.contains(frame))
    }
    func testBubbleGoesAboveWhenThereIsNoRoomBelow() {
        let target = CGRect(x: 600, y: 40, width: 40, height: 40)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertGreaterThan(frame.minY, target.maxY)
        XCTAssertTrue(visible.contains(frame))
    }
    func testBubbleStaysOnScreenAtTheEdgeAndNeverCoversTheTarget() {
        let target = CGRect(x: 1400, y: 400, width: 30, height: 120)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertTrue(visible.contains(frame)); XCTAssertFalse(frame.intersects(target))
    }
    func testBubbleIsNoWiderThanDesignAllows() {
        XCTAssertLessThanOrEqual(TourBubbleView.width, 360)
    }

    private let cockpit = CGRect(x: 100, y: 100, width: 900, height: 1100)
    func testD641RingsOnlyForControlsOnTheCockpitWindow() {
        let frames = ["window": cockpit, "cap": CGRect(x: 200, y: 400, width: 30, height: 60),
                      "shutter": CGRect(x: 300, y: 5000, width: 40, height: 20)]
        XCTAssertEqual(TourCoordinator.onCockpit(frames, "cap"), frames["cap"])
        XCTAssertNil(TourCoordinator.onCockpit(frames, "shutter"), "a control off the cockpit window gets no ring")
        XCTAssertNil(TourCoordinator.onCockpit(frames, "expand"))
        XCTAssertNil(TourCoordinator.onCockpit(["cap": frames["cap"]!], "cap"), "without the window nothing can be placed")
    }
    func testD641WidgetHiddenBubbleCentersOnTheCockpitWithNoRing() {
        // The floating widget was closed by hand and the step's controls are not on screen: no circles at all.
        let placed = TourCoordinator.bubbleTarget(circles: [], cockpitWindow: cockpit)
        XCTAssertEqual(placed?.circles.count, 0)
        XCTAssertEqual(placed?.target.midX ?? 0, cockpit.midX, accuracy: 1); XCTAssertEqual(placed?.target.midY ?? 0, cockpit.midY, accuracy: 1)
        XCTAssertNil(TourCoordinator.bubbleTarget(circles: [], cockpitWindow: nil))
    }
    func testD641DashedOnlyCircleStillAnchorsTheBubble() {
        let dashed = TourPanelModel.Circle(frame: CGRect(x: 10, y: 10, width: 20, height: 20), dashed: true)
        XCTAssertEqual(TourCoordinator.bubbleTarget(circles: [dashed], cockpitWindow: cockpit)?.target, dashed.frame)
    }
}
