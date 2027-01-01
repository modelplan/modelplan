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
        for zai in [false, true] {
            let glyphs = ProviderMarks.resources(zaiMarkEnabled: zai)
            let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: zai))
            for name in names {
                let resource = try XCTUnwrap(glyphs[name], "\(name): the ring would draw letters")
                XCTAssertNotNil(manifest.files[resource], "\(name): \(resource) is not a checked mark")
                let mark = try XCTUnwrap(StaticDockPreviewHost.teVendorMark(name, zaiMarkEnabled: zai), "\(name): the card would draw letters")
                XCTAssertEqual(max(mark.size.width, mark.size.height), StaticDockPreviewHost.cardMarkSize, accuracy: 0.001, name)
                let image = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil), name)
                let bitmap = NSBitmapImageRep(cgImage: image)
                var visible = CGRect.null
                for y in 0..<image.height {
                    for x in 0..<image.width where (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0 {
                        visible = visible.union(CGRect(x: x, y: y, width: 1, height: 1))
                    }
                }
                XCTAssertFalse(visible.isNull, name)
                // The raster is only as large as the mark on a 1x display: one edge pixel on either side may round away.
                XCTAssertGreaterThanOrEqual((max(visible.width, visible.height) + 2) / CGFloat(max(image.width, image.height)), 0.92,
                                            "\(name): the glyph fills the mark (no file clear space)")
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
                    try XCTUnwrap(StaticDockPreviewHost.teOpticalMark(id, zaiMarkEnabled: zai))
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

    func testG350CardMarkFitsTheTitleAndPreservesAspectRatio() {
        let side = StaticDockPreviewHost.cardMarkSize
        let font = NSFont.systemFont(ofSize: 13, weight: .bold)
        XCTAssertEqual(side, ((font.ascender - font.descender) * 2).rounded() / 2)
        XCTAssertGreaterThanOrEqual(side, 14)
        XCTAssertLessThanOrEqual(side, 17)
        let slot = CGRect(x: 11, y: 10, width: 20, height: 20)
        for width in [30, 40] {
            let size = CGSize(width: CGFloat(width), height: 20)
            let frame = DockCardView.brandMarkFrame(slot: slot, image: size, mark: side)
            XCTAssertEqual(frame.width, side, accuracy: 0.001)
            XCTAssertEqual(frame.height, side * size.height / size.width, accuracy: 0.001)
            XCTAssertEqual(frame.midX, slot.midX, accuracy: 0.001)
            XCTAssertEqual(frame.midY, slot.midY, accuracy: 0.001)
        }
        XCTAssertEqual(DockCardView.brandMarkFrame(slot: slot, image: CGSize(width: 30, height: 30), mark: nil), slot)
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
