// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanDock

final class TEWidgetLayoutTests: XCTestCase {
    func testD678TileSizesGroupingAndOverflow() {
        for size in [48, 56, 64] {
            let face = TEWidgetLayout(side: CGFloat(size), count: 12)
            XCTAssertEqual(face.body.width, CGFloat(size))
            XCTAssertEqual(face.tiles.count, 8)
            XCTAssertTrue(face.tiles.allSatisfy { $0.width == CGFloat(size) && $0.height == CGFloat(size) })
            XCTAssertEqual(face.tiles[1].minY - face.tiles[0].maxY, 2)
            XCTAssertEqual(face.tiles[4].minY - face.tiles[3].maxY, 8)
            XCTAssertEqual(face.topKey.minY, 4)
            XCTAssertEqual(face.topKey.height, 18)
            XCTAssertEqual(face.hidden, 5)
        }
        XCTAssertEqual(TEWidgetLayout(side: 56, count: 8).hidden, 0)
    }
    func testD695HoverDwellRestartsWhenThePointerMovesToAnotherTile() throws {
        var interaction = DockCardInteraction()
        func hover(_ id: String?, at time: Double) throws {
            try interaction.step(catalogue: ["first", "second"], hoveredID: id, insideShared: true,
                parentOwnsHide: true, parentExpanded: true, menuActuallyOpen: false, hoverDelay: 0.3, at: time)
        }
        try hover("first", at: 0)
        XCTAssertEqual(interaction.visibility, .hidden)
        XCTAssertEqual(interaction.nextDeadline, 0.3)
        try hover("second", at: 0.25)
        try hover("second", at: 0.50)
        XCTAssertEqual(interaction.visibility, .hidden)
        try hover("second", at: 0.56)
        XCTAssertEqual(interaction.visibility, .hover("second"))
    }
}
