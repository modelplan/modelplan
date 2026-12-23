// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// D371 B4e (owner 11-21, option A): every Dock card (subscription, Resources, Calendar) ends in one full-width footer row
/// under a hairline (compact variant 1: 6 pt gap, 1 pt hairline, 22 pt row): the rocket, "在完整面板查看" and "›". The whole row is the button and lights on
/// hover. Fails before: the card had no such row (a plugin card had a pill button, a subscription card nothing).
@MainActor final class DockCardCockpitEntryTests: XCTestCase {
    private func content(label: String = "在完整面板查看", target: String = "Codex") -> DockCardContent {
        DockCardContent(subscriptionID: "0123456789abcdef", name: "Codex Pro 100", plan: "", sourceAndAge: "4 分钟前",
                        rows: [DockCardRow(id: "q", kind: .quota, label: "每周", value: "0%", fillFraction: .some(0), tone: .critical)],
                        cockpitLabel: label, cockpitTarget: target)
    }

    func testTheCompactFooterRowIsHairlineThenA22ptRowAndTheWholeRowPresses() throws {
        let card = DockCardView(frame: .zero)
        var opened: [String] = []
        card.onOpenCockpit = { opened.append($0) }
        let glyph = NSImage(size: CGSize(width: 16, height: 16))
        try card.apply(content(), style: DockCardStyle(), cockpitGlyph: glyph)
        let row = try XCTUnwrap(card.cockpitRowFrameForChecks, "the card has the footer row")
        XCTAssertEqual(row.minX, 8, accuracy: 0.5, "it reaches 4 pt past the text margin")
        XCTAssertEqual(row.width, card.frame.width - 16, accuracy: 0.5, "full width")
        XCTAssertEqual(row.height, 23, accuracy: 0.5, "a 1 pt hairline and a 22 pt row")
        XCTAssertEqual(row.maxY, card.frame.height - 4, accuracy: 0.5, "4 pt of plate below it")
        XCTAssertGreaterThan(row.minY, 40, "below the rows, not in the header")
        XCTAssertEqual(card.cockpitRowLabelForChecks, "在完整面板查看 Codex", "VoiceOver still names the target")
        let parts = try XCTUnwrap(card.cockpitRowPartsForChecks)
        XCTAssertEqual(parts.glyph.size, CGSize(width: 16, height: 16), "the 16 pt rocket")
        XCTAssertEqual(parts.glyph.minY, 1 + (22 - 16) / 2, accuracy: 0.5, "centred in the 22 pt row below the hairline")
        XCTAssertLessThan(parts.glyph.maxX, parts.title.minX, "glyph, then the label")
        XCTAssertLessThan(parts.title.maxX, parts.chevron.minX + 0.5, "then the chevron at the right")
        XCTAssertEqual(parts.chevron.maxX, row.width - 5, accuracy: 1)
        // Muted ink at rest; hover lights the whole row and turns the text to the full ink.
        let rest = try XCTUnwrap(card.cockpitRowTitleInkForChecks)
        XCTAssertEqual(rest, DockCardStyle().muted)
        XCTAssertTrue(card.pressCockpitRowForChecks())
        XCTAssertEqual(opened, ["0123456789abcdef"])
        XCTAssertFalse(card.cockpitRowHoveredForChecks)
        card.hoverCockpitRowForChecks(true)
        XCTAssertTrue(card.cockpitRowHoveredForChecks, "the whole row highlights on hover")
        XCTAssertEqual(try XCTUnwrap(card.cockpitRowTitleInkForChecks), DockCardStyle().ink, "and its text turns to the full ink")
    }

    /// #2624: the TE card is a part of its widget cell. A press anywhere on it is that cell's press; without the entry
    /// (every other card) the card itself stays inert, and its footer row keeps its own press.
    func testThePressableCardTakesAPressAnywhereAndNamesItsSubscription() throws {
        let card = DockCardView(frame: .zero)
        try card.apply(content(), style: DockCardStyle())
        let host = NSView(frame: CGRect(x: 0, y: 0, width: 600, height: 600))
        host.addSubview(card)
        let middle = CGPoint(x: card.frame.width / 2, y: 20), row = try XCTUnwrap(card.cockpitRowFrameForChecks)
        func event(_ type: NSEvent.EventType, _ point: CGPoint) throws -> NSEvent {
            try XCTUnwrap(NSEvent.mouseEvent(with: type, location: card.convert(point, to: nil), modifierFlags: [], timestamp: 0,
                windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
        }
        var pressed: [String] = []
        card.onPress = { pressed.append($0) }
        XCTAssertTrue(card.hitTest(card.convert(middle, to: host)) === card, "labels do not swallow the press")
        XCTAssertFalse(card.hitTest(card.convert(CGPoint(x: row.midX, y: row.midY), to: host)) === card, "the footer row keeps its own")
        card.mouseDown(with: try event(.leftMouseDown, middle)); card.mouseUp(with: try event(.leftMouseUp, middle))
        XCTAssertEqual(pressed, ["0123456789abcdef"])
        card.mouseDown(with: try event(.leftMouseDown, middle))
        card.mouseUp(with: try event(.leftMouseUp, CGPoint(x: card.frame.width + 40, y: 20)))
        XCTAssertEqual(pressed.count, 1, "letting go outside the card is no press")
        card.dispose()
        XCTAssertNil(card.onPress)
    }

    func testNoLabelNoRowAndARefreshedCardKeepsOneRow() throws {
        let card = DockCardView(frame: .zero)
        try card.apply(content(label: ""), style: DockCardStyle())
        XCTAssertNil(card.cockpitRowFrameForChecks, "no label, no row")
        let without = card.frame.height
        try card.apply(content(), style: DockCardStyle())
        XCTAssertNotNil(card.cockpitRowFrameForChecks)
        XCTAssertGreaterThan(card.frame.height, without, "the row adds height")
        try card.apply(content(target: "Codex Pro 100"), style: DockCardStyle())
        XCTAssertEqual(card.subviews.filter { $0.accessibilityIdentifier() == "dock.card.cockpit" }.count, 1, "refreshing replaces, never stacks")
        XCTAssertEqual(card.cockpitRowLabelForChecks, "在完整面板查看 Codex Pro 100")
        try card.apply(content(label: ""), style: DockCardStyle())
        XCTAssertNil(card.cockpitRowFrameForChecks)
        XCTAssertTrue(card.subviews.allSatisfy { $0.accessibilityIdentifier() != "dock.card.cockpit" }, "the row is removed with its label")
    }

    /// One replaceable asset: the glyph is the menu-bar icon, named in exactly one place.
    func testTheGlyphIsTheMenuBarIconInOnePlace() {
        let glyph = CockpitEntryGlyph.image
        let menu = CommunityMenuBarResources.statusImage()
        XCTAssertNotNil(glyph)
        XCTAssertEqual(glyph?.size, menu?.size)
        XCTAssertEqual(glyph?.isTemplate, true)
    }
}
