// SPDX-License-Identifier: MIT
// The Glance body plate as TEGlancePlate draws it on a Mac without the Deck material (#2365), silver and black. No rows,
// no page and no window: the plate shows no user data. Staged by the Design-captures registry into the integration
// target. The key places are read from the app's own drawing code, so a moved key moves the samples with it.
import AppKit
import ImageIO
import XCTest
@testable import ModelPlanTEShell
@testable import ModelPlanAppIntegration

@MainActor final class DesignCapture2365: XCTestCase {
    /// Each finish at 1x, and the two function-key places enlarged 8 times without smoothing. The plate is drawn at 1x
    /// only: a Core Graphics shadow does not follow the context's scale, so a scaled drawing would show a thinner one.
    func testHostedDesignCapture2365GlanceFallbackPlate() throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let keys = try functionKeys()
        for (name, finish) in [("silver", TEGlanceFinish.silver), ("black", .black)] {
            let picture = try drawPlate(finish)
            #if MODELPLAN_GLANCE_FALLBACK_KEYS
            // The pictures are named for a plate that casts the key shadows. A key's maxY is the first row under it.
            let pixels = NSBitmapImageRep(cgImage: picture)
            func red(_ x: Int, _ y: Int) throws -> CGFloat {
                try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
            }
            // Away from the keys on the same row: halfway from the plate's left side to the first key.
            let bare = Int(try XCTUnwrap(keys.map(\.minX).min()) / 2)
            for key in keys {
                let x = Int(key.midX), y = Int(key.maxY)
                let shade = 1 - (try red(x, y) / red(bare, y))
                XCTAssertGreaterThan(shade, 0.08, "\(name): no shadow under the key at x \(x), row \(y)")
            }
            #endif
            try write(picture, to: out.appendingPathComponent("glance-fallback-plate-\(name)-1x.png"))
            try write(try keyPlaces(picture, keys), to: out.appendingPathComponent("glance-fallback-plate-\(name)-keys-8x.png"))
        }
    }

    /// With the flag, the body the Glance window draws, without the material: it hands the plate its two key places.
    private func drawPlate(_ finish: TEGlanceFinish) throws -> CGImage {
        let size = TEGlanceGeometry.size
        let context = try bitmap(size)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        #if MODELPLAN_GLANCE_FALLBACK_KEYS
        let body = TEGlanceBodyView(frame: CGRect(origin: .zero, size: size))
        body.usesMaterial = false
        body.finish = finish
        body.draw(body.bounds)
        #else
        TEGlancePlate.draw(in: context, size: size, finish: finish)
        #endif
        return try XCTUnwrap(context.makeImage())
    }

    /// The function keys in top-left panel points, as `TEGlanceBodyView` hands them to the Deck material. The plate
    /// stores its request before it renders, so this reads them with or without a material to draw.
    private func functionKeys() throws -> [CGRect] {
        let body = TEGlanceBodyView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size))
        body.cacheDisplay(in: body.bounds, to: try XCTUnwrap(body.bitmapImageRepForCachingDisplay(in: body.bounds)))
        let plate = try XCTUnwrap(Mirror(reflecting: body).descendant("plate") as? TECompactPlate,
                                  "TEGlanceBodyView no longer holds its TECompactPlate as `plate`")
        let request = try XCTUnwrap(Mirror(reflecting: plate).descendant("previous") as? TECompactPlate.Request,
                                    "TECompactPlate no longer keeps its request as `previous`")
        XCTAssertEqual(request.keys.count, 2, "Glance has two function keys")
        return request.keys
    }

    /// 8 points around the keys hold the whole shadow.
    private func keyPlaces(_ picture: CGImage, _ keys: [CGRect]) throws -> CGImage {
        let around = keys.reduce(CGRect.null) { $0.union($1) }.insetBy(dx: -8, dy: -8)
        let part = try XCTUnwrap(picture.cropping(to: around))
        let size = CGSize(width: part.width * 8, height: part.height * 8)
        let context = try bitmap(size)
        context.interpolationQuality = .none
        context.draw(part, in: CGRect(origin: .zero, size: size))
        return try XCTUnwrap(context.makeImage())
    }

    private func bitmap(_ size: CGSize) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
            bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private func write(_ image: CGImage, to file: URL) throws {
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }
}
