// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
@testable import ModelPlanAppIntegration

/// The presses and keys of the native Glance, without a window (from the tests of #1887).
final class TEGlanceInteractionTests: XCTestCase {
    private typealias Control = TEGlanceInteraction.Control
    private let first = Control(target: .row("a"), action: .route(.glanceOpenMember("a")))
    private let second = Control(target: .row("b"), action: .route(.glanceOpenMember("b")))
    private let alerts = Control(target: .alertsKey, action: .toggleAlerts)
    private let panel = Control(target: .panelKey, action: .route(.glanceToDeck))
    private let start = CGPoint(x: 60, y: 100)

    private func open() -> TEGlanceInteraction {
        var value = TEGlanceInteraction()
        value.show([first, second, alerts, panel])
        value.setEnabled(true)
        return value
    }

    func testAPressActsOnReleaseOverTheSameRow() {
        var value = open()
        value.down(first.target, at: start)
        XCTAssertEqual(value.pressed, first.target)
        XCTAssertEqual(value.up(first.target, at: start), first.action)
        XCTAssertNil(value.pressed)
        XCTAssertNil(value.focused, "a click leaves no focus ring")

        value.down(first.target, at: start)
        XCTAssertNil(value.up(second.target, at: start), "released over another row")
        XCTAssertNil(value.up(first.target, at: start), "a release without a press")
    }

    func testMoreThanFourPointsIsADragAndNoClick() {
        for (dx, dy, clicks) in [(4, 0, true), (0, 4, true), (0, -4, true), (5, 0, false), (0, 5, false), (0, -5, false)] {
            var value = open()
            value.down(first.target, at: start)
            let end = CGPoint(x: start.x + CGFloat(dx), y: start.y + CGFloat(dy))
            XCTAssertEqual(value.up(first.target, at: end), clicks ? first.action : nil, "\(dx), \(dy)")
        }
        // Back where it began, it stays a drag.
        var value = open()
        value.down(first.target, at: start)
        value.drag(first.target, to: CGPoint(x: start.x, y: start.y + 9))
        XCTAssertNil(value.pressed)
        value.drag(first.target, to: start)
        XCTAssertNil(value.up(first.target, at: start))
    }

    func testFullPanelCancelsOnSlideOffEvenIfThePointerReturns() {
        var value = open()
        value.down(panel.target, at: start)
        value.drag(nil, to: CGPoint(x: start.x, y: start.y + 20))
        XCTAssertNil(value.pressed, "the pointer left the key")
        XCTAssertFalse(value.isPressing)
        value.drag(panel.target, to: CGPoint(x: start.x + 10, y: start.y))
        XCTAssertNil(value.pressed)
        XCTAssertNil(value.up(panel.target, at: CGPoint(x: start.x + 10, y: start.y)))
        value.down(panel.target, at: start)
        XCTAssertEqual(value.up(panel.target, at: start), panel.action)
        value.down(panel.target, at: start)
        XCTAssertNil(value.up(nil, at: start))
    }

    func testOnlyThePrimaryButtonOfAnOpenGlancePresses() {
        var value = open()
        value.down(first.target, at: start, primary: false)
        XCTAssertNil(value.up(first.target, at: start))
        value.down(first.target, at: start)
        value.down(first.target, at: start, primary: false)
        XCTAssertNil(value.up(first.target, at: start), "a second button ends the press")

        value.down(first.target, at: start)
        value.hover(first.target)
        _ = value.key(.tab)
        value.setEnabled(false)
        XCTAssertNil(value.up(first.target, at: start), "it closed under the pointer")
        value.down(first.target, at: start)
        value.hover(first.target)
        XCTAssertNil(value.key(.tab))
        XCTAssertNil(value.pressed)
        XCTAssertNil(value.hovered)
        XCTAssertNil(value.focused)
    }

    func testACancelledPressDoesNothingOnRelease() {
        var value = open()
        XCTAssertFalse(value.cancelPress())
        value.down(first.target, at: start)
        XCTAssertTrue(value.cancelPress())
        XCTAssertNil(value.up(first.target, at: start))
        // The next press counts.
        value.down(first.target, at: start)
        XCTAssertEqual(value.up(first.target, at: start), first.action)
    }

    func testTabWalksTheControlsRoundAndActivateRunsTheFocusedOneOnce() {
        var value = open()
        XCTAssertNil(value.key(.space), "nothing has the focus yet")
        XCTAssertEqual(value.key(.enter), panel.action, "Enter alone opens the Deck")
        XCTAssertNil(value.key(.enter, isRepeat: true))
        for control in [first, second, alerts, panel, first] {
            XCTAssertNil(value.key(.tab))
            XCTAssertEqual(value.focused, control.target)
            XCTAssertEqual(value.key(.enter), control.action)
            XCTAssertEqual(value.key(.space), control.action)
            XCTAssertNil(value.key(.space, isRepeat: true))
        }
        _ = value.key(.backTab)
        XCTAssertEqual(value.focused, panel.target)

        value = open()
        _ = value.key(.backTab)
        XCTAssertEqual(value.focused, panel.target, "Shift-Tab begins at the end")
        value.down(first.target, at: start)
        XCTAssertNil(value.key(.enter), "the pointer holds something")
    }

    func testNewRowsKeepWhatIsStillThere() {
        var value = open()
        _ = value.key(.tab)
        value.hover(second.target)
        value.down(first.target, at: start)
        value.show([first, second, alerts, panel])
        XCTAssertEqual(value.pressed, first.target)
        XCTAssertEqual(value.focused, first.target)
        XCTAssertEqual(value.hovered, second.target)

        value.show([alerts, panel])
        XCTAssertNil(value.pressed)
        XCTAssertNil(value.focused)
        XCTAssertNil(value.hovered)
        XCTAssertNil(value.up(first.target, at: start))

        // The same place with another subscription: the press was not meant for it.
        value.show([first])
        value.down(first.target, at: start)
        value.show([Control(target: first.target, action: .route(.glanceOpenMember("c")))])
        XCTAssertNil(value.up(first.target, at: start))
    }

    func testNothingToActOnTakesNoKeyAndNoPress() {
        var value = open()
        value.show([])
        XCTAssertNil(value.key(.tab))
        XCTAssertNil(value.focused)
        value.down(first.target, at: start)
        XCTAssertFalse(value.isPressing)
        value.hover(first.target)
        XCTAssertNil(value.hovered)
    }
}
