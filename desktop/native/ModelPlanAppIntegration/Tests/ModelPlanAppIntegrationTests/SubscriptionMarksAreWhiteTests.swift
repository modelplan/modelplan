// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanDockResources
import ModelPlanOfficialDock
@testable import ModelPlanAppIntegration

/// b8-owner-10/11 (owner 2026-11-30): every subscription ring and card shows the vendor's white mark (its alpha only,
/// filled white); a vendor without a mark shows a white monogram in the same box, never a coloured image, never a blank.
/// The cockpit key follows the same rule (desktop/tests/cockpit/unit/subscription-marks-white.test.mjs).
@MainActor final class SubscriptionMarksAreWhiteTests: XCTestCase {
    private func pixels(_ image: CGImage) throws -> [UInt8] {
        let w = image.width, h = image.height
        let c = try XCTUnwrap(CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                        bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        c.clear(CGRect(x: 0, y: 0, width: w, height: h)); c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        let bytes = try XCTUnwrap(c.data).assumingMemoryBound(to: UInt8.self)
        return Array(UnsafeBufferPointer(start: bytes, count: w * h * 4))
    }

    /// Every checked vendor mark, coloured or not, comes out as white coverage: premultiplied r = g = b = alpha.
    func testEverySubscriptionMarkIsDrawnWhite() throws {
        let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: true))
        let store = try DockArtworkStore(root: DockThirdPartyResources.rootURL(), manifest: manifest)
        let marks = manifest.files.keys.filter { $0.hasPrefix("logo-") }.sorted()
        XCTAssertTrue(marks.contains("logo-antigravity"))
        for id in marks {
            let white = try XCTUnwrap(DockWhiteMark.whitened(try store.fittedGlyph(id, targetPixelSize: 48)), id)
            let px = try pixels(white)
            var covered = 0
            for at in stride(from: 0, to: px.count, by: 4) where px[at + 3] > 0 {
                covered += 1
                for channel in 0..<3 { XCTAssertLessThanOrEqual(abs(Int(px[at + channel]) - Int(px[at + 3])), 1, "\(id) keeps a colour") }
            }
            XCTAssertGreaterThan(covered, 0, "\(id) draws nothing")
        }
    }

    /// b9-59 (owner 2026-12-03): ZCode's mark (the Zhipu app-icon tile) and Kiro's tile come out as their white drawing,
    /// not as a solid white square: the drawing covers well under half of its own bounding box and the box has clear parts.
    func testTileMarksDrawTheirGlyphNotAWhiteBox() throws {
        let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: false))
        let store = try DockArtworkStore(root: DockThirdPartyResources.rootURL(), manifest: manifest)
        for id in ["logo-zhipu", "logo-kiro"] {
            let white = try XCTUnwrap(DockWhiteMark.whitened(try store.fittedGlyph(id, targetPixelSize: 96)), id)
            let px = try pixels(white)
            var solid = 0
            for at in stride(from: 0, to: px.count, by: 4) where px[at + 3] > 200 { solid += 1 }
            let area = white.width * white.height
            XCTAssertGreaterThan(solid, 0, "\(id) draws nothing")
            XCTAssertLessThan(Double(solid) / Double(area), 0.85, "\(id) is a white box, not its drawing")
        }
        // A silhouette without a light drawing keeps the plain alpha rule: Xiaomi's squircle stays a filled shape.
        let xiaomi = try XCTUnwrap(DockWhiteMark.whitened(try store.fittedGlyph("logo-xiaomi", targetPixelSize: 96)))
        let xpx = try pixels(xiaomi)
        var covered = 0
        for at in stride(from: 0, to: xpx.count, by: 4) where xpx[at + 3] > 200 { covered += 1 }
        XCTAssertGreaterThan(Double(covered) / Double(xiaomi.width * xiaomi.height), 0.6, "a silhouette is still drawn from its alpha")
    }

    /// The ring: whatever the renderer adds for the mark (or the monogram) over the bare station is achromatic.
    func testEverySubscriptionRingShowsTheVendorsWhiteMarkOrAWhiteMonogram() throws {
        let now = Date(timeIntervalSince1970: 1_792_506_300)
        let artwork = try T2BundledArtwork.records().mapValues { DockResourceFile(path: $0.path, sha256: $0.sha256, bytes: $0.bytes) }
        let official = try DockArtworkStore(root: T2BundledArtwork.rootURL(), manifest: .init(files: artwork))
        let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: false))
        let renderer = DockInstrumentRenderer(resources: official, supplementalResources: try DockArtworkStore(root: DockThirdPartyResources.rootURL(), manifest: manifest))
        let geometry = try T2Geometry.make(subscriptions: [.init(id: "sub")], input: .init(coordinates: .init(edge: .right, width: 1470, height: 956, menuBarExclusion: 26)))
        // A coloured PNG, a coloured SVG, a mark with a coloured accent, and a vendor with no mark at all.
        for (vendor, name) in [("antigravity", "Antigravity"), ("claude", "Claude Code"), ("kimi", "Kimi Code"), (nil, "Synthetic Tool")] as [(String?, String)] {
            var input = DockInstrumentInput(id: "sub", name: name, windows: [])
            input.vendorResourceKey = vendor
            let reading = try DockInstrumentProjection.evaluate(input, now: now)
            let skin = try T2DockSkin.make(geometry: geometry, rows: [reading], showsPercentages: true, zaiMarkEnabled: false)
            var bare = skin
            for i in bare.stations.indices { bare.stations[i].glyphs = [:]; bare.stations[i].fallbackVendorName = false }
            let marked = try renderer.render(skin: skin, readings: ["sub": reading], scale: 2)
            let plain = try renderer.render(skin: bare, readings: ["sub": reading], scale: 2)
            if vendor == nil {
                XCTAssertTrue(marked.metrics.contains { $0.text == DockVendorFallback.mark(name) }, "a vendor without a mark shows its monogram, never a blank")
            }
            let a = try pixels(marked.image), b = try pixels(plain.image)
            XCTAssertEqual(a.count, b.count)
            var changed = 0
            for at in stride(from: 0, to: min(a.count, b.count), by: 4) where a[at] != b[at] || a[at + 1] != b[at + 1] || a[at + 2] != b[at + 2] {
                changed += 1
                let d = (0..<3).map { Int(a[at + $0]) - Int(b[at + $0]) }
                XCTAssertLessThanOrEqual(max(abs(d[0] - d[1]), abs(d[1] - d[2]), abs(d[0] - d[2])), 8, "\(name): the mark adds a colour \(d)")
            }
            XCTAssertGreaterThan(changed, 0, "\(name): nothing drawn in the ring's centre")
        }
    }

    /// macrev2-1348-2: a card whose subscription has no vendor mark shows the ring's monogram, white, in the standard mark box.
    func testEverySubscriptionCardShowsTheRingsWhiteMonogramWhenThereIsNoMark() throws {
        for name in ["Synthetic Tool", "Grok · 2", "智谱清言"] {
            let image = StaticDockPreviewHost.cardMonogram(name)
            XCTAssertEqual(image.accessibilityDescription, DockVendorFallback.mark(name), "the card's monogram is the ring's")
            XCTAssertEqual(image.size.width, StaticDockPreviewHost.cardMarkSize, accuracy: 0.01)
            XCTAssertEqual(image.size.height, StaticDockPreviewHost.cardMarkSize, accuracy: 0.01)
            var rect = CGRect(origin: .zero, size: image.size)
            let cg = try XCTUnwrap(image.cgImage(forProposedRect: &rect, context: nil, hints: nil))
            let px = try pixels(cg)
            var covered = 0
            for at in stride(from: 0, to: px.count, by: 4) where px[at + 3] > 0 {
                covered += 1
                for channel in 0..<3 { XCTAssertLessThanOrEqual(abs(Int(px[at + channel]) - Int(px[at + 3])), 2, "\(name): the monogram is not white") }
            }
            XCTAssertGreaterThan(covered, 0, "\(name): the card's mark box is empty")
        }
    }
}
