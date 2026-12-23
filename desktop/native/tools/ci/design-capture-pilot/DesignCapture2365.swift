// SPDX-License-Identifier: MIT
// The Glance body plate as TEGlancePlate draws it on a Mac without the Deck material (#2365), silver and black. No rows,
// no page and no window: the plate shows no user data. Staged by the Design-captures registry into the integration
// target. It compiles against main; the switch that only #2780 has, which sends the body to the plate without the
// material, is behind a flag of this scenario.
import AppKit
import ImageIO
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class DesignCapture2365: XCTestCase {
    /// Each finish at 1x, and the two function-key places enlarged 8 times without smoothing. The plate is drawn at 1x
    /// only: a Core Graphics shadow does not follow the context's scale, so a scaled drawing would show a thinner one.
    func testHostedDesignCapture2365GlanceFallbackPlate() throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for (name, finish) in [("silver", TEGlanceFinish.silver), ("black", .black)] {
            let picture = try drawPlate(finish)
            #if MODELPLAN_GLANCE_FALLBACK_KEYS
            // The pictures are named for a plate that casts the key shadows. Row 36 is the first one under the keys.
            let pixels = NSBitmapImageRep(cgImage: picture)
            func red(_ x: Int) throws -> CGFloat {
                try XCTUnwrap(pixels.colorAt(x: x, y: 36)?.usingColorSpace(.sRGB)).redComponent
            }
            for x in [218, 302] {
                let shade = 1 - (try red(x) / red(100))
                XCTAssertGreaterThan(shade, 0.08, "\(name): no shadow under the key at x \(x)")
            }
            #endif
            try write(picture, to: out.appendingPathComponent("glance-fallback-plate-\(name)-1x.png"))
            try write(try keyPlaces(picture), to: out.appendingPathComponent("glance-fallback-plate-\(name)-keys-8x.png"))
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

    /// The keys are x 180...256 and 264...340, y 12...36 from the top; 8 points around them hold the whole shadow.
    private func keyPlaces(_ picture: CGImage) throws -> CGImage {
        let part = try XCTUnwrap(picture.cropping(to: CGRect(x: 172, y: 4, width: 176, height: 40)))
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
