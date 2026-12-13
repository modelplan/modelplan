// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanAppIntegration
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanOfficialDock

final class TEWidgetLayoutTests: XCTestCase {
    @MainActor
    func testD753WidgetRocketUsesTheSameCoverageAndWordmarkInkInBothFinishes() throws {
        let mask = try XCTUnwrap(NSBitmapImageRep(data: T2BundledArtwork.data("te-widget-mark")))
        let tolerance: CGFloat = 1 / 255
        for black in [false, true] {
            let mark = try XCTUnwrap(StaticDockPreviewHost.teWidgetTopMark(dark: black))
            let pixels = NSBitmapImageRep(cgImage: try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil)))
            XCTAssertEqual(pixels.pixelsWide, mask.pixelsWide)
            XCTAssertEqual(pixels.pixelsHigh, mask.pixelsHigh)
            let ink = UIToken.teWordmark(black: black)
            var solidPixels = 0
            for y in 0..<mask.pixelsHigh {
                for x in 0..<mask.pixelsWide {
                    let alpha = try XCTUnwrap(mask.colorAt(x: x, y: y)).alphaComponent
                    let pixel = try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
                    XCTAssertEqual(pixel.alphaComponent, alpha, accuracy: tolerance)
                    guard alpha == 1 else { continue }
                    solidPixels += 1
                    XCTAssertEqual(pixel.redComponent, ink.redComponent, accuracy: tolerance)
                    XCTAssertEqual(pixel.greenComponent, ink.greenComponent, accuracy: tolerance)
                    XCTAssertEqual(pixel.blueComponent, ink.blueComponent, accuracy: tolerance)
                }
            }
            XCTAssertGreaterThan(solidPixels, 0)
        }
    }

    func testD24ActivityLampFollowsTheWebKeyframes() {
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0), 1, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 1.4), 0.35, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 2.8), 1, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0.35), 0.921900, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0.35), TEWidgetActivityLamp.opacity(at: 3.15), accuracy: 0.0001)
    }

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
            let footer = CGFloat((size - 48) / 4 + 6)
            XCTAssertEqual(face.body.maxY - face.tiles[7].maxY, footer)
            XCTAssertEqual(face.grip.size, CGSize(width: 16, height: 3))
            XCTAssertEqual(face.grip.midX, face.body.midX)
            XCTAssertEqual(face.grip.minY, face.body.maxY - footer / 2 - 2)
            XCTAssertEqual(face.hidden, 5)
        }
        XCTAssertEqual(TEWidgetLayout(side: 56, count: 8).hidden, 0)
        let horizontal = TEWidgetLayout(side: 56, count: 1, horizontal: true)
        XCTAssertEqual(horizontal.body.maxX - horizontal.tiles[0].maxX, 8)
        XCTAssertEqual(horizontal.grip.size, CGSize(width: 3, height: 16))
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

    func testD24DrawerSwitchesAfter120MillisecondsAndLeavesAfter250Milliseconds() throws {
        var interaction = DockCardInteraction()
        func sample(_ id: String?, inside: Bool, at time: Double) throws {
            let delay = interaction.visibility == .hidden ? 0.3 : 0.12
            try interaction.step(catalogue: ["first", "second"], hoveredID: id, insideShared: inside,
                parentOwnsHide: true, parentExpanded: true, menuActuallyOpen: false,
                hoverDelay: delay, leaveDelay: 0.25, at: time)
        }
        try sample("first", inside: true, at: 0)
        try sample("first", inside: true, at: 0.31)
        XCTAssertEqual(interaction.visibility, .hover("first"))
        try sample("second", inside: true, at: 0.50)
        try sample("second", inside: true, at: 0.61)
        XCTAssertEqual(interaction.visibility, .hover("first"))
        try sample("second", inside: true, at: 0.62)
        XCTAssertEqual(interaction.visibility, .hover("second"))
        try sample(nil, inside: false, at: 1)
        try sample(nil, inside: false, at: 1.24)
        XCTAssertEqual(interaction.visibility, .hover("second"))
        try sample(nil, inside: false, at: 1.25)
        XCTAssertEqual(interaction.visibility, .hidden)
        XCTAssertTrue(interaction.closedOnPointerLeave)
    }
}
