// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanDockResources
import ModelPlanOfficialDock
@testable import ModelPlanAppIntegration

/// D525: the widget ring shows the brand mark and the card header draws it in white.
/// A missing mark uses a white monogram on both surfaces.
@MainActor final class SubscriptionMarksAreWhiteTests: XCTestCase {
    private func pixels(_ image: CGImage) throws -> [UInt8] {
        let w = image.width, h = image.height
        let c = try XCTUnwrap(CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                        bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        c.clear(CGRect(x: 0, y: 0, width: w, height: h)); c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        let bytes = try XCTUnwrap(c.data).assumingMemoryBound(to: UInt8.self)
        return Array(UnsafeBufferPointer(start: bytes, count: w * h * 4))
    }

    func testSubscriptionCardMarksAreWhiteAndOpenCodeKeepsItsCutout() throws {
        for id in ["logo-antigravity", "logo-claude", "logo-kimi", "logo-opencode-outline"] {
            let mark = try XCTUnwrap(StaticDockPreviewHost.cardMark(id, zaiMarkEnabled: false), id)
            var rect = CGRect(origin: .zero, size: mark.size)
            let image = try XCTUnwrap(mark.cgImage(forProposedRect: &rect, context: nil, hints: nil))
            let px = try pixels(image)
            let covered = stride(from: 0, to: px.count, by: 4).filter { px[$0 + 3] > 0 }
            XCTAssertFalse(covered.isEmpty, "\(id) draws nothing")
            for at in covered {
                for channel in 0..<3 {
                    XCTAssertLessThanOrEqual(abs(Int(px[at + channel]) - Int(px[at + 3])), 2, "\(id) keeps a colour")
                }
            }
            if id == "logo-opencode-outline" {
                XCTAssertEqual(image.width, image.height)
                let centre = ((image.height / 2) * image.width + image.width / 2) * 4
                XCTAssertEqual(px[centre + 3], 0, "The white card mark keeps its transparent centre")
            }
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
