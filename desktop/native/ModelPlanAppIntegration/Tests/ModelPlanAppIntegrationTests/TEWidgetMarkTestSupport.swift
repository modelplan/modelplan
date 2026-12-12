// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// Compare the normal widget's mark area with the approved asset and with an actual fallback render.
@MainActor func assertTEWidgetMark(_ resource: String, for id: String, in view: DockInstrumentView,
                                  file: StaticString = #filePath, line: UInt = #line) throws {
    let tile = try XCTUnwrap(view.interactionAnchor(id), file: file, line: line)
    let reading = try XCTUnwrap(view.presentedReadingsForChecks[id], file: file, line: line)
    let mark = try XCTUnwrap(StaticDockPreviewHost.cardMark(resource, zaiMarkEnabled: view.zaiMarkEnabled),
                             file: file, line: line)
    let dark = view.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    let reference = DockInstrumentView(frame: .zero)
    defer { reference.dispose() }
    let layout = TEWidgetLayout(side: tile.width, count: 1)

    func renderReference(_ marks: [String: NSImage]) throws -> Data {
        try reference.applyTEWidget([reading], layout: layout, dark: dark, locale: "en", marks: marks,
            topMark: nil, peakIDs: [], failedIDs: [], consentIDs: [], now: Date(), deckOpen: false)
        return try markPixels(reference, tile: try XCTUnwrap(layout.tiles.first))
    }

    let actual = try markPixels(view, tile: tile)
    let expected = try renderReference([id: mark])
    let fallback = try renderReference([:])
    XCTAssertTrue(stride(from: 0, to: fallback.count, by: 4).contains { fallback[$0] > 90 },
                  "The reference with no asset must have visible fallback text", file: file, line: line)
    XCTAssertNotEqual(actual, fallback, "The TE tile must draw its mark instead of the fallback text", file: file, line: line)
    XCTAssertEqual(actual, expected, "The TE tile must draw the approved asset \(resource)", file: file, line: line)
}

@MainActor private func markPixels(_ view: DockInstrumentView, tile: CGRect) throws -> Data {
    let markSide: CGFloat = tile.width <= 48 ? 11 : tile.width <= 56 ? 13 : 15
    let region = CGRect(x: tile.minX + 4, y: tile.minY + 3, width: markSide, height: markSide)
    let width = Int(region.width) * 2
    let height = Int(region.height) * 2
    let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
    context.scaleBy(x: 2, y: -2)
    context.translateBy(x: -region.minX, y: -region.maxY)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
    view.draw(view.bounds)
    return Data(bytes: try XCTUnwrap(context.data), count: context.bytesPerRow * height)
}
