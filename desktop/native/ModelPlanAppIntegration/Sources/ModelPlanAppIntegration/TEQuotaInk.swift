// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanWire

/// Shared visual ink for quota surfaces. The wire rows still own content and state.
@MainActor final class TEQuotaInk {
    static let light = NSColor(srgbRed: 240/255, green: 240/255, blue: 236/255, alpha: 1)
    static let muted = NSColor(srgbRed: 149/255, green: 149/255, blue: 146/255, alpha: 1)
    static let unlit = NSColor(srgbRed: 60/255, green: 60/255, blue: 58/255, alpha: 1)
    static let invertedUnit = NSColor(srgbRed: 58/255, green: 58/255, blue: 56/255, alpha: 1)

    private static let markSizes: [String: CGSize] = [
        "openai": CGSize(width: 12, height: 12),
        "gemini": CGSize(width: 11, height: 11),
        "antigravity": CGSize(width: 12, height: 11),
        "z": CGSize(width: 10, height: 9),
        "claude": CGSize(width: 11, height: 11),
        "kimi": CGSize(width: 12, height: 11.5),
    ]
    private static let glanceMarkSizes: [String: CGSize] = [
        "openai": CGSize(width: 12.7, height: 12.7),
        "gemini": CGSize(width: 12, height: 12),
        "antigravity": CGSize(width: 13.3, height: 12),
        "z": CGSize(width: 11.3, height: 10),
        "claude": CGSize(width: 12, height: 12),
        "kimi": CGSize(width: 13, height: 12.5),
        "minimax": CGSize(width: 13, height: 12),
        "deepseek": CGSize(width: 13, height: 12),
    ]

    enum Surface { case widget, glance }
    private var images: [String: NSImage] = [:]

    /// Render at the reviewed visible-ink dimensions, scaled proportionally for the Glance and its time lanes.
    @discardableResult
    func vendor(_ row: WireSurfaceRow, lookup: (String) -> NSImage?, center: CGPoint,
                scale: CGFloat = 1, surface: Surface = .widget) -> Bool {
        let key = row.vendorKey ?? row.rowId
        guard !key.isEmpty else { return false }
        let family: String
        switch key {
        case "codex": family = "openai"
        case "glm", "zai", "zcode", "zhipu": family = "z"
        default: family = key
        }
        guard let image = prepare(key: key, original: { lookup(key) ?? lookup(row.rowId) }, color: Self.light, tile: family == "z") else {
            return false
        }
        let sizes = surface == .glance ? Self.glanceMarkSizes : Self.markSizes
        let size = sizes[family] ?? {
            let k = 13 / max(image.size.width, image.size.height)
            return CGSize(width: image.size.width * k, height: image.size.height * k)
        }()
        let width = size.width * scale, height = size.height * scale
        let dimmed = row.kind == .reading || (surface == .widget && (row.markDimmed || row.mark == .question))
        image.draw(in: CGRect(x: center.x - width / 2, y: center.y - height / 2, width: width, height: height),
                   from: .zero, operation: .sourceOver, fraction: dimmed ? 0.45 : 1,
                   respectFlipped: true, hints: nil)
        return true
    }

    func rocket(_ original: NSImage?, center: CGPoint, dark: Bool) {
        let color = dark ? NSColor(srgbRed: 232/255, green: 232/255, blue: 232/255, alpha: 1)
                         : NSColor(srgbRed: 244/255, green: 244/255, blue: 240/255, alpha: 1)
        prepare(key: dark ? "rocket-black" : "rocket-silver", original: { original }, color: color, tile: false)?
            .draw(in: CGRect(x: center.x - 4.75, y: center.y - 5.25, width: 9.5, height: 10.5),
                  from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    private func prepare(key: String, original: () -> NSImage?, color: NSColor, tile: Bool) -> NSImage? {
        if let image = images[key] { return image }
        guard let source = original()?.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let silhouette = tile ? DockWhiteMark.whitened(source) : source else { return nil }
        let w = silhouette.width, h = silhouette.height
        guard w > 0, h > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                      bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue),
              let bytes = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: w, height: h)
        context.draw(silhouette, in: bounds)
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h {
            for x in 0..<w where bytes[(y * w + x) * 4 + 3] > 0 {
                minX = min(minX, x); minY = min(minY, y); maxX = max(maxX, x); maxY = max(maxY, y)
            }
        }
        guard maxX >= minX, maxY >= minY else { return nil }
        context.setBlendMode(.sourceIn)
        context.setFillColor(color.cgColor)
        context.fill(bounds)
        let extent = CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
        guard let cropped = context.makeImage()?.cropping(to: extent) else { return nil }
        let image = NSImage(cgImage: cropped, size: extent.size)
        images[key] = image
        return image
    }

    static let accent = NSColor(srgbRed: 223/255, green: 96/255, blue: 76/255, alpha: 1)
    private static let whiteHalo = halo(light)
    private static let orangeHalo = halo(accent)

    /// Draw the two shadow passes in a separate bitmap and crop away the source.
    /// The resulting halo is composited over either key finish at point scale.
    private static func halo(_ color: NSColor) -> NSImage? {
        let scale: CGFloat = 4
        let diameter: CGFloat = 20
        let displacement: CGFloat = 32
        let w = Int((diameter + displacement) * scale)
        let h = Int(diameter * scale)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let source = CGRect(x: (diameter / 2 + displacement - 1.5) * scale,
                            y: (diameter / 2 - 1.5) * scale, width: 3 * scale, height: 3 * scale)
        for (blur, spread, opacity): (CGFloat, CGFloat, CGFloat) in [(4, 1, 0.35), (1.5, 0.5, 0.95)] {
            context.setShadow(offset: CGSize(width: -displacement * scale, height: 0), blur: blur * scale,
                              color: color.withAlphaComponent(opacity).cgColor)
            context.setFillColor(color.cgColor)
            context.fillEllipse(in: source.insetBy(dx: -spread * scale, dy: -spread * scale))
        }
        guard let image = context.makeImage()?.cropping(to: CGRect(x: 0, y: 0, width: h, height: h)) else { return nil }
        return NSImage(cgImage: image, size: CGSize(width: diameter, height: diameter))
    }

    static func lamp(_ rect: CGRect, unread: Bool, open: Bool, dark: Bool, surface: Surface = .widget) {
        if unread || open {
            if let halo = open ? orangeHalo : whiteHalo {
                halo.draw(in: CGRect(x: rect.midX - halo.size.width / 2, y: rect.midY - halo.size.height / 2,
                                     width: halo.size.width, height: halo.size.height),
                          from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            }
            (open ? accent : light).setFill()
            NSBezierPath(ovalIn: rect).fill()
            return
        }
        let ring = NSBezierPath(ovalIn: rect.insetBy(dx: 0.225, dy: 0.225))
        if surface == .glance {
            let start = dark ? NSColor(srgbRed: 92/255, green: 94/255, blue: 98/255, alpha: 1)
                             : NSColor(srgbRed: 163/255, green: 164/255, blue: 166/255, alpha: 1)
            let end = dark ? NSColor(srgbRed: 36/255, green: 37/255, blue: 41/255, alpha: 1)
                           : NSColor(srgbRed: 151/255, green: 152/255, blue: 154/255, alpha: 1)
            NSGradient(starting: start, ending: end)?.draw(in: NSBezierPath(ovalIn: rect), angle: 45)
        } else {
            NSColor(white: dark ? 0.22 : 0.65, alpha: 1).setFill()
            NSBezierPath(ovalIn: rect).fill()
        }
        if !dark || surface == .glance {
            let edge = dark ? NSColor(srgbRed: 20/255, green: 21/255, blue: 24/255, alpha: 1)
                            : NSColor(srgbRed: 77/255, green: 78/255, blue: 79/255, alpha: 1)
            edge.setStroke()
            ring.lineWidth = 0.45
            ring.stroke()
        }
    }

    static func bar(_ bar: WireSurfaceBar?, at rect: CGRect, lit: NSColor, unavailable: Bool = false, surface: Surface = .widget) {
        guard bar != nil || unavailable else { return }
        let gap: CGFloat = 1
        let cell = (rect.width - 11 * gap) / 12
        for index in 0..<12 {
            (index < (bar?.lit ?? 0) ? lit : unlit).setFill()
            CGRect(x: rect.minX + CGFloat(index) * (cell + gap), y: rect.minY, width: cell, height: rect.height).fill()
        }
        if !unavailable, let needle = bar?.needle {
            lit.setFill()
            let y = surface == .glance ? rect.minY - 2 : rect.maxY + 1
            let height = surface == .glance ? rect.height + 4 : 4
            CGRect(x: rect.minX + CGFloat(needle) * rect.width - 0.75, y: y, width: 1.5, height: height).fill()
        }
    }
}
