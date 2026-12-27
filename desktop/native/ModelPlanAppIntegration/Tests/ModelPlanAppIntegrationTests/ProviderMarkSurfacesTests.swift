// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanDockResources
import ModelPlanOfficialDock
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// #2987: every provider the app knows, under every name a row may carry, has its mark on the widget ring and card, in
/// Settings and in first run; the letters are for an unknown provider only. The cockpit's surfaces (Deck keys, Glance
/// rows and time strip) are walked by provider-marks.test.mjs.
@MainActor final class ProviderMarkSurfacesTests: XCTestCase {
    private var names: [String] {
        Set(GeneratedProviders.catalogue.providers.flatMap { [$0.id, $0.brandKey] + $0.aliases }.filter { !$0.isEmpty }).sorted()
    }

    func testEveryProviderHasItsMarkOnTheWidgetRingAndCard() throws {
        let geometry = try T2Geometry.make(subscriptions: [.init(id: "member-a")],
            input: .init(coordinates: .init(edge: .right, width: 1470, height: 956, menuBarExclusion: 26), diameter: 44))
        for zai in [false, true] {
            let skin = try T2DockSkin.make(geometry: geometry, rows: [], showsPercentages: true, zaiMarkEnabled: zai)
            let glyphs = try XCTUnwrap(skin.stations.first).glyphs
            let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: zai))
            for name in names {
                let resource = try XCTUnwrap(glyphs[name], "\(name): the ring would draw letters")
                XCTAssertNotNil(manifest.files[resource], "\(name): \(resource) is not a checked mark")
                XCTAssertNotNil(StaticDockPreviewHost.teVendorMark(name, zaiMarkEnabled: zai), "\(name): the card would draw letters")
                XCTAssertNotNil(ProviderMarks.vendorKey(name).flatMap { glyphs[$0] }, "\(name): an unbound row would draw letters")
            }
            XCTAssertNil(glyphs["acme"])
        }
    }

    /// Measure the painted coverage, independently of the image's declared size. Leave room around
    /// the slot for a wide wordmark, and count the antialiased edges in the total ink.
    func testProviderInkInGlanceAndWidgetSlots() throws {
        let providers = GeneratedProviders.catalogue.providers.map(\.id) + ["unknown"]
        for zai in [false, true] {
            for id in providers {
                let mark = id == "unknown" ? TEProviderMark.monogram("Acme") :
                    try XCTUnwrap(StaticDockPreviewHost.teVendorMark(id, zaiMarkEnabled: zai))
                for slot in [12, 13, 15, 18, 21] {
                    for scale in [1, 2] {
                        let side = slot * scale, extent = side * 2
                        let context = try XCTUnwrap(CGContext(data: nil, width: extent, height: extent, bitsPerComponent: 8,
                            bytesPerRow: 4 * extent, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                        let center = CGPoint(x: side, y: side)
                        let target = TEProviderMark.frame(mark, center: center, side: CGFloat(side))
                        let image = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil))
                        context.interpolationQuality = .high
                        context.draw(image, in: target)
                        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
                        var bounds = CGRect.null
                        var coverage = 0
                        for y in 0..<extent {
                            for x in 0..<extent {
                                let alpha = Int(bytes[4 * (y * extent + x) + 3])
                                coverage += alpha
                                if alpha >= 64 { bounds = bounds.union(CGRect(x: x, y: y, width: 1, height: 1)) }
                            }
                        }
                        let label = "\(id), \(slot)pt, \(scale)x, beta \(zai): \(bounds)"
                        XCTAssertEqual(bounds.midX, center.x, accuracy: 1, label)
                        XCTAssertEqual(bounds.midY, center.y, accuracy: 1, label)
                        XCTAssertGreaterThanOrEqual(max(bounds.width, bounds.height), 0.78 * CGFloat(side) - 1, label)
                        XCTAssertLessThanOrEqual(bounds.width, 1.4 * CGFloat(side) + 1, label)
                        XCTAssertLessThanOrEqual(bounds.height, CGFloat(side) + 1, label)
                        let weight = Double(coverage) / Double(255 * side * side)
                        XCTAssertTrue((0.16...0.5).contains(weight), "\(label), ink \(weight)")
                    }
                }
            }
        }
    }

    func testEveryProviderHasItsMarkInSettingsAndFirstRun() throws {
        for name in names {
            let mark = try XCTUnwrap(ScopeConsentMarks.image(for: name), "\(name): Settings and first run would show letters")
            guard mark.isTemplate else { continue }
            // A template is drawn from its coverage alone, so it must not be a filled block.
            let cg = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil), name)
            let bitmap = NSBitmapImageRep(cgImage: cg)
            var clear = 0
            for y in 0..<bitmap.pixelsHigh { for x in 0..<bitmap.pixelsWide where (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) < 0.1 { clear += 1 } }
            XCTAssertGreaterThan(Double(clear) / Double(bitmap.pixelsWide * bitmap.pixelsHigh), 0.1, "\(name) is a blank block")
        }
        XCTAssertNil(ScopeConsentMarks.image(for: "acme"))
    }
}
