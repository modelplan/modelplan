// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanAppIntegration
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanOfficialDock

final class TEWidgetLayoutTests: XCTestCase {
    @MainActor
    func testD753WidgetRocketUsesTheSameCoverageAndWordmarkInkInBothFinishes() throws {
        let mask = try XCTUnwrap(NSBitmapImageRep(data: T2BundledArtwork.data("te-widget-mark"))?.cgImage)
        let coverage = try sRGBBytes(mask)
        XCTAssertTrue(stride(from: 3, to: coverage.count, by: 4).contains { coverage[$0] == 255 })
        for black in [false, true] {
            let mark = try XCTUnwrap(StaticDockPreviewHost.teWidgetTopMark(dark: black))
            let image = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil))
            XCTAssertEqual(image.width, mask.width)
            XCTAssertEqual(image.height, mask.height)
            let pixels = try sRGBBytes(image)
            XCTAssertEqual(pixels.count, coverage.count)
            let ink = UIToken.teWordmark(black: black)
            let components = [ink.redComponent, ink.greenComponent, ink.blueComponent].map { Int(($0 * 255).rounded()) }
            for pixel in stride(from: 0, to: min(coverage.count, pixels.count), by: 4) {
                let alpha = coverage[pixel + 3]
                XCTAssertEqual(pixels[pixel + 3], alpha)
                guard alpha == 255 else { continue }
                for (offset, expected) in components.enumerated() {
                    XCTAssertEqual(Int(pixels[pixel + offset]), expected)
                }
            }
        }
    }

    private func sRGBBytes(_ image: CGImage) throws -> [UInt8] {
        // AppKit's colorAt can interpret even an sRGB CGImage's components as Generic RGB.
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try XCTUnwrap(CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: image.width * 4, space: space,
            bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setBlendMode(.copy)
        context.draw(image, in: bounds)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        return Array(UnsafeBufferPointer(start: bytes, count: context.bytesPerRow * image.height))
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
