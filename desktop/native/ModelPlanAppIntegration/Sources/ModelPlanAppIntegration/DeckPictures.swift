// SPDX-License-Identifier: MIT
import AppKit
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// #4126: one sample of the mounted Deck. The page's small display may already be counting by
/// the time WebKit answers, so each picture gets its own copy of that display from the page.
@MainActor func flightPictures(deck: NativeDeckMount, web: WKWebView) async throws -> [String: String] {
    let theme = deck.metal.scene.theme
    guard web.superview === deck.lcd, !web.bounds.isEmpty else { throw CancellationError() }

    let config = WKSnapshotConfiguration()
    config.rect = web.bounds
    config.snapshotWidth = NSNumber(value: Double(deck.lcd.envelope.width))
    let lcd = try await web.takeSnapshot(configuration: config)
    try Task.checkCancellation()
    let result = try await web.callAsyncJavaScript("return await window.flightDisplays()",
                                                   arguments: [:], in: nil, contentWorld: .page)
    guard let displays = result as? [String: String] else { throw CocoaError(.coderInvalidValue) }
    try Task.checkCancellation()
    let plate = try await deck.metal.flightPlate()
    try Task.checkCancellation()
    guard web.superview === deck.lcd, deck.metal.scene.theme == theme else { throw CancellationError() }
    let images = try compose(deck: deck, plate: plate, lcd: lcd, displays: displays)
    return try await Task.detached {
        try images.mapValues { image in
            let data = NSMutableData()
            guard let png = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
            else { throw CocoaError(.coderInvalidValue) }
            CGImageDestinationAddImage(png, image, nil)
            guard CGImageDestinationFinalize(png) else { throw CocoaError(.coderInvalidValue) }
            return "data:image/png;base64," + data.base64EncodedString()
        }
    }.value
}

@MainActor private func compose(deck: NativeDeckMount, plate: CGImage, lcd: NSImage,
                                displays: [String: String]) throws -> [String: CGImage] {
    let surface = deck.surface
    let bounds = deck.surfaceBounds
    let keys = ["bright": "waiting", "three": "three", "two": "two", "one": "one", "launch": "skip", "rest": "back"]
    guard let mark = deck.metal.subviews.compactMap({ ($0 as? NSImageView)?.image }).first,
          let logo = surface.parts.first(where: { $0.id == "wordmark-logo" })?.rect,
          let display = surface.parts.first(where: { $0.id == "lcd-model" })?.bezel,
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: plate.width, height: plate.height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw CocoaError(.coderInvalidValue) }

    // Use the same top-left layout as the control layer, independent of the window's zoom and backing scale.
    context.draw(plate, in: CGRect(x: 0, y: 0, width: plate.width, height: plate.height))
    context.translateBy(x: 0, y: CGFloat(plate.height))
    context.scaleBy(x: 2, y: -2)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
    mark.draw(in: CGRect(x: logo.x, y: logo.y, width: logo.w, height: logo.h),
              from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    lcd.draw(in: deck.lcd.envelope, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)

    let print = TEControlLayer(frame: bounds)
    print.surface = surface
    print.presentation = deck.controls.presentation
    print.bundle = deck.controls.bundle
    print.range = deck.controls.range
    print.disabled = deck.controls.disabled
    print.scalePrint = 0
    guard let base = context.makeImage() else { throw CocoaError(.coderInvalidValue) }
    print.printed = []
    print.draw(bounds)
    guard let rest = context.makeImage() else { throw CocoaError(.coderInvalidValue) }
    NSImage(cgImage: base, size: bounds.size).draw(in: bounds, from: .zero, operation: .copy,
                                                   fraction: 1, respectFlipped: true, hints: nil)
    print.printed = deck.controls.legends
    print.draw(bounds)
    guard let bright = context.makeImage() else { throw CocoaError(.coderInvalidValue) }
    let printed = NSImage(cgImage: bright, size: bounds.size)
    let unlettered = NSImage(cgImage: rest, size: bounds.size)
    let dotRect = CGRect(x: display.x, y: display.y, width: display.w, height: display.h).insetBy(dx: 4, dy: 4)
    let prefix = "data:image/png;base64,"

    var images = [String: CGImage]()
    for (name, state) in keys {
        guard let url = displays[state], url.hasPrefix(prefix),
              let data = Data(base64Encoded: String(url.dropFirst(prefix.count))), let dot = NSImage(data: data)
        else { throw CocoaError(.coderInvalidValue) }
        let page = name == "rest" ? unlettered : printed
        page.draw(in: bounds, from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
        dot.draw(in: dotRect,
                 from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
        guard let image = context.makeImage() else { throw CocoaError(.coderInvalidValue) }
        images[name] = image
    }

    return images
}
