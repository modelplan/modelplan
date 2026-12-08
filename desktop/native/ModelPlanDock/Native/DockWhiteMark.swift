// SPDX-License-Identifier: MIT
import CoreGraphics

/// b8-owner-10/11 (owner 2026-11-30), the rule "every subscription ring and card shows the vendor's white mark": a
/// vendor mark is drawn as its coverage (alpha) only, filled white, so a coloured file (Antigravity's PNG, Claude's clay,
/// Kimi's accent) never shows its colours. A vendor without a checked mark gets a white monogram in the same box
/// (DockVendorFallback), never a coloured image and never a blank. The source files stay byte-for-byte unchanged.
///
/// b9-59 (owner 2026-12-03, "ZCode icon is a white box"): a mark that is a filled app-icon tile (ZCode's Zhipu tile, Kiro)
/// has alpha everywhere, so its alpha alone is a solid white square. For such a tile the mark is the light drawing on
/// the tile, so its coverage is the tile's lightness and the dark tile body drops out; the result is cropped to the drawing.
public enum DockWhiteMark {
    public static let ink = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)

    /// The image's alpha filled white (premultiplied); nil when it cannot be rasterized.
    public static func whitened(_ image: CGImage) -> CGImage? {
        let w = image.width, h = image.height
        guard w > 0, h > 0, w <= 4096, h <= 4096, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let rect = CGRect(x: 0, y: 0, width: w, height: h)
        c.clear(rect); c.draw(image, in: rect)
        if let bytes = c.data?.assumingMemoryBound(to: UInt8.self), isFilledTile(bytes, width: w, height: h) {
            return tileDrawing(bytes, width: w, height: h, context: c)
        }
        // Source-in keeps the drawn coverage and replaces every colour with the white ink.
        c.setBlendMode(.sourceIn); c.setFillColor(ink); c.fill(rect)
        return c.makeImage()
    }

    /// Lightness (0...1) of a premultiplied RGBA pixel, taken on its straight colour.
    private static func lightness(_ bytes: UnsafeMutablePointer<UInt8>, _ at: Int) -> Double {
        let a = Double(bytes[at + 3]); guard a > 0 else { return 0 }
        return min(1, (0.2126 * Double(bytes[at]) + 0.7152 * Double(bytes[at + 1]) + 0.0722 * Double(bytes[at + 2])) / a)
    }

    /// A tile: opaque over nearly the whole image (rounded corners aside) and carrying a light drawing on a darker body.
    /// A silhouette with holes (Xiaomi) has no light pixels, so it stays on the plain alpha rule.
    static func isFilledTile(_ bytes: UnsafeMutablePointer<UInt8>, width w: Int, height h: Int) -> Bool {
        var covered = 0, opaque = 0, light = 0
        for at in stride(from: 0, to: w * h * 4, by: 4) where bytes[at + 3] > 0 {
            covered += 1
            if bytes[at + 3] == 255 { opaque += 1; if lightness(bytes, at) > 0.85 { light += 1 } }
        }
        return Double(covered) >= 0.85 * Double(w * h) && opaque > 0 && Double(light) >= 0.02 * Double(opaque)
    }

    /// The tile's light drawing as white coverage, cropped to its extent; nil when there is none.
    private static func tileDrawing(_ bytes: UnsafeMutablePointer<UInt8>, width w: Int, height h: Int, context c: CGContext) -> CGImage? {
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h { for x in 0..<w {
            let at = (y * w + x) * 4
            // 0 below the body's lightness, 1 from near white; the tile's own alpha (its edge) still scales it.
            let coverage = min(1, max(0, (lightness(bytes, at) - 0.45) / 0.4)) * Double(bytes[at + 3]) / 255
            let value = UInt8((coverage * 255).rounded())
            for channel in 0..<4 { bytes[at + channel] = value }
            if value > 0 { minX = min(minX, x); minY = min(minY, y); maxX = max(maxX, x); maxY = max(maxY, y) }
        }}
        guard maxX >= minX, maxY >= minY, let whole = c.makeImage() else { return nil }
        return whole.cropping(to: CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1))
    }
}
