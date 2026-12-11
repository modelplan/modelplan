// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanAppIntegration

/// The real Glance panel: placement, interruptible open and close, and every press that closes or converts it goes to
/// the entry state machine (designer review of #1697: click-away, Esc and the tear-off drag included).
@MainActor final class TEGlanceWindowTests: XCTestCase {
    private var routed: [TEEntry] = []
    private let markWindowNumber = 424_242
    private let visibleArea = CGRect(x: 0, y: 0, width: 1512, height: 958)

    private func glance(reduceMotion: Bool = false) -> TEGlanceWindow {
        var environment = TEGlanceWindow.Environment()
        environment.reduceMotion = { reduceMotion }
        environment.anchor = { _, _ in CGRect(x: 1200, y: 958, width: 28, height: 24) }
        let area = visibleArea
        environment.visibleFrame = { _ in area }
        let mark = markWindowNumber
        environment.isMarkPress = { $0.windowNumber == mark }
        environment.route = { [weak self] in self?.routed.append($0) }
        return TEGlanceWindow(environment: environment)
    }
    private func wait(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
    private func waitFor(_ phase: TEGlanceWindow.Phase, _ glance: TEGlanceWindow, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date().addingTimeInterval(2)
        while glance.phase != phase, Date() < deadline { wait(0.02) }
        XCTAssertEqual(glance.phase, phase, file: file, line: line)
    }
    private func mouse(_ type: NSEvent.EventType, _ point: CGPoint, window: Int) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                           windowNumber: window, context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
    }
    private func key(_ code: UInt16, _ characters: String, _ flags: NSEvent.ModifierFlags, window: Int) -> NSEvent {
        NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                         windowNumber: window, context: nil, characters: characters, charactersIgnoringModifiers: characters,
                         isARepeat: false, keyCode: code)!
    }

    func testD696GlanceOpensUnderTheMarkAndSettlesOpen() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertEqual(panel.frame, CGRect(x: 1038, y: 556, width: 352, height: 396))
        XCTAssertEqual(glance.phase, .opening)
        waitFor(.open, glance)
        XCTAssertEqual(glance.currentProgress(), 1, accuracy: 0.001)
        glance.close()
        waitFor(.hidden, glance)
        XCTAssertFalse(panel.isVisible)
    }
    func testD696ACloseDuringTheOpenReversesFromWhereItIs() throws {
        let glance = glance()
        glance.slowFactor = 10
        glance.show(origin: .mark, offersDeck: false, display: nil)
        wait(0.6)
        let mid = glance.currentProgress()
        XCTAssertGreaterThan(mid, 0.05); XCTAssertLessThan(mid, 0.995)
        glance.close()
        XCTAssertEqual(glance.phase, .closing)
        XCTAssertEqual(glance.currentProgress(), mid, accuracy: 0.15)
        // And open again during that close: it turns around, it never jumps closed first.
        wait(0.1)
        let back = glance.currentProgress()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        XCTAssertEqual(glance.phase, .opening)
        XCTAssertGreaterThan(glance.currentProgress(), back * 0.5)
        glance.slowFactor = 1
        waitFor(.open, glance)
        glance.handOffToDeck()
    }
    func testD696ReduceMotionIsAFadeWithoutScale() throws {
        let glance = glance(reduceMotion: true)
        glance.show(origin: .mark, offersDeck: false, display: nil)
        let layer = try XCTUnwrap(glance.panel?.contentView?.layer)
        XCTAssertTrue(CATransform3DIsIdentity(layer.sublayerTransform))
        waitFor(.open, glance)
        glance.handOffToDeck()
    }
    func testD695ClickAwayClosesThroughTheStateMachineButAClickOnTheMarkDoesNot() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: markWindowNumber))
        XCTAssertEqual(routed, [])
        let inside = try XCTUnwrap(glance.panel)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: inside.windowNumber))
        XCTAssertEqual(routed, [])
        glance.press(mouse(.rightMouseDown, CGPoint(x: 10, y: 10), window: 0))
        XCTAssertEqual(routed, [.glanceDismiss])
        // The panel itself never closes on its own: only the state machine's close does.
        XCTAssertEqual(glance.phase, .open)
        glance.handOffToDeck()
    }
    func testD695GlanceKeysGoThroughTheStateMachine() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let number = try XCTUnwrap(glance.panel).windowNumber
        XCTAssertTrue(glance.key(key(53, "\u{1b}", [], window: number)))
        XCTAssertTrue(glance.key(key(36, "\r", .command, window: number)))
        XCTAssertTrue(glance.key(key(13, "w", .command, window: number)))
        XCTAssertFalse(glance.key(key(18, "1", [], window: number)), "keys 1-4 belong to the page")
        XCTAssertEqual(routed, [.glanceEscape, .glanceToDeck, .glanceDismiss])
        glance.handOffToDeck()
    }
    func testD695TearOffDragGoesThroughTheStateMachineAndAShortDragSpringsBack() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let number = try XCTUnwrap(glance.panel).windowNumber
        let top = CGPoint(x: 176, y: 380)
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)), "the press still reaches the page")
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 340), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 340), window: number)))
        XCTAssertEqual(routed, [], "40 pt is short of the tear-off")
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 290), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 290), window: number)))
        XCTAssertEqual(routed, [.glanceTearOff])
        glance.handOffToDeck()
    }
    func testD695EndToEndMarkClickTwiceOpensAndClosesTheRealPanel() throws {
        let glance = glance()
        let entry = TEEntryCoordinator(glanceAvailable: true, deckFacts: { .closed }, now: { 0 })
        entry.performers.showGlance = { origin, offers, display in glance.show(origin: origin, offersDeck: offers, display: display) }
        entry.performers.closeGlance = { glance.close() }
        glance.environment.route = { _ = entry.handle($0) }
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .opening)
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .closing)
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .opening)
        waitFor(.open, glance)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: 0))
        XCTAssertEqual(glance.phase, .closing)
        XCTAssertFalse(entry.glance.isOpen)
        waitFor(.hidden, glance)
    }
}
