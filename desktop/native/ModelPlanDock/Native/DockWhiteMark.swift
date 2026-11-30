// SPDX-License-Identifier: MIT
import CoreGraphics

/// b8-owner-10/11 (owner 2026-11-30), the rule "every subscription ring and card shows the vendor's white mark": a
/// vendor mark is drawn as its coverage (alpha) only, filled white, so a coloured file (Antigravity's PNG, Claude's clay,
/// Kimi's accent) never shows its colours. A vendor without a checked mark gets a white monogram in the same box
/// (DockVendorFallback), never a coloured image and never a blank. The source files stay byte-for-byte unchanged.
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
        // Source-in keeps the drawn coverage and replaces every colour with the white ink.
        c.setBlendMode(.sourceIn); c.setFillColor(ink); c.fill(rect)
        return c.makeImage()
    }
}
