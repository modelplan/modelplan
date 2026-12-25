// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// A surface with rows changed as another answer of the engine would have them.
func editedTEWidget(_ surface: WireSurface, _ edit: (inout [[String: Any]]) throws -> Void) throws -> WireSurface {
    var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(surface)) as? [String: Any])
    var rows = try XCTUnwrap(object["rows"] as? [[String: Any]])
    try edit(&rows)
    object["rows"] = rows
    return try JSONDecoder().decode(WireSurface.self, from: JSONSerialization.data(withJSONObject: object))
}

/// The widget of one engine scene (schema/app-cli/surfaces/scenes.json).
func teWidgetScene(_ name: String) throws -> WireSurface {
    struct Scenes: Decodable { struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }; let scenes: [Scene] }
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../../schema/app-cli/surfaces/scenes.json").standardizedFileURL
    let scenes = try JSONDecoder().decode(Scenes.self, from: Data(contentsOf: url)).scenes
    return try XCTUnwrap(scenes.first { $0.name == name }, name).surfaces.widget
}

@MainActor extension DockInstrumentView {
    /// The widget with plain rows for these readings, for checks of what the widget itself adds: its shell, lamp, line,
    /// fill, strip and presses. What a tile says is tested with the engine's rows (TEWidgetTileFaceTests).
    func applyTEReadings(_ readings: [DockInstrumentReading], layout: TEWidgetLayout, dark: Bool, locale: String = "en",
                         topMark: NSImage? = nil, now: Date, deckOpen: Bool = false, showsPercentages: Bool = true,
                         reduceMotion: Bool = false, steadyLamp: Bool = false, tapeTime: Date? = nil, hoveredID: String? = nil,
                         refills: [String: TEWidgetRefillFact] = [:], playsRefills: Bool = false,
                         edit: (inout [[String: Any]]) throws -> Void = { _ in }) throws {
        let surface = try editedTEWidget(TEWidgetRowsForChecks.surface(readings), edit)
        let face = TEWidgetTileFace(surface, chinese: locale.hasPrefix("zh"), zaiMarkEnabled: zaiMarkEnabled,
                                    showsPercentages: showsPercentages)
        try applyTEWidget(face.tiles, rows: readings, layout: layout, dark: dark, locale: locale, topMark: topMark, now: now,
                          deckOpen: deckOpen, showsPercentages: showsPercentages, reduceMotion: reduceMotion,
                          steadyLamp: steadyLamp, tapeTime: tapeTime, hoveredID: hoveredID,
                          font: StaticDockPreviewHost.teWidgetFont, refills: refills, playsRefills: playsRefills)
    }

    /// What VoiceOver says of one subscription's tile.
    func teSpokenForChecks(_ id: String) -> String? {
        teTilesForChecks.first { $0.tile == .subscription(id) }?.spoken
    }
}

/// Compare the normal widget's mark area with the approved asset and with an actual fallback render.
@MainActor func assertTEWidgetMark(_ resource: String, for id: String, in view: DockInstrumentView,
                                  file: StaticString = #filePath, line: UInt = #line) throws {
    let tile = try XCTUnwrap(view.interactionAnchor(id), file: file, line: line)
    let reading = try XCTUnwrap(view.presentedReadingsForChecks[id], file: file, line: line)
    let vendor = try XCTUnwrap(reading.vendorResourceKey, file: file, line: line)
    let approved = try XCTUnwrap(StaticDockPreviewHost.cardMark(resource, zaiMarkEnabled: view.zaiMarkEnabled),
                                 file: file, line: line)
    XCTAssertEqual(StaticDockPreviewHost.teVendorMark(vendor, zaiMarkEnabled: view.zaiMarkEnabled)?.tiffRepresentation,
                   approved.tiffRepresentation, "\(vendor) is drawn with \(resource)", file: file, line: line)
    let dark = view.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    let reference = DockInstrumentView(frame: .zero)
    defer { reference.dispose() }
    reference.zaiMarkEnabled = view.zaiMarkEnabled
    let layout = TEWidgetLayout(side: tile.width, count: 1)

    func renderReference(_ vendor: String) throws -> Data {
        try reference.applyTEReadings([reading], layout: layout, dark: dark, now: Date()) { rows in rows[0]["vendorKey"] = vendor }
        return try markPixels(reference, tile: try XCTUnwrap(layout.tiles.first))
    }

    let actual = try markPixels(view, tile: tile)
    let expected = try renderReference(vendor)
    let fallback = try renderReference("no-such-vendor")
    XCTAssertTrue(stride(from: 0, to: fallback.count, by: 4).contains { fallback[$0] > 90 },
                  "The reference with no asset must have visible fallback text", file: file, line: line)
    XCTAssertNotEqual(actual, fallback, "The TE tile must draw its mark instead of the fallback text", file: file, line: line)
    XCTAssertEqual(actual, expected, "The TE tile must draw the approved asset \(resource)", file: file, line: line)
}

@MainActor private func markPixels(_ view: DockInstrumentView, tile: CGRect) throws -> Data {
    let place = TEWidgetTileLayout.of(side: tile.width)
    let region = CGRect(x: tile.minX + place.markCenter.x - place.markSide / 2, y: tile.minY + place.markCenter.y - place.markSide / 2,
                        width: place.markSide, height: place.markSide).integral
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
