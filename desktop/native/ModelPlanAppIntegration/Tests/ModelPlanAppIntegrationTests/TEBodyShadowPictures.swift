// SPDX-License-Identifier: MIT
// #3291: the body shadow is a child window, which the hosted captures leave out. These pictures show the Deck, Glance and
// the floating widget with the app's shadow panel around the body, over three generated wallpapers, silver and black.
// Each picture has the size of the shadow panel. 1x is that area of the screen as the window server composes it. The
// hosted display has no 2x mode, so 2x is drawn off screen: the body at 2x, and the shadow panel's own layer values,
// doubled, by Core Animation. `3291-shadow-check.txt` says how far the same off-screen drawing at 1x is from the screen.
import AppKit
import Metal
import QuartzCore
import ScreenCaptureKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanCockpitWeb
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

private let shadowWallpapers = ["light", "dark", "photo"]

private struct ShadowPixels {
    let bytes: [UInt8]
    let width: Int
    let height: Int
    /// RGBA; rows from the top.
    func value(_ x: Int, _ y: Int, _ channel: Int) -> Int { Int(bytes[(y * width + x) * 4 + channel]) }
}

@MainActor enum TEBodyShadowPictures {
    static func write(to out: URL) async throws {
        NSApplication.shared.setActivationPolicy(.accessory)
        var notes: [String] = ["share of the light wallpaper left below the body's bottom edge, screen at 1x, rows 1 to 6;",
                               "then the largest and mean channel difference between the screen and the off-screen drawing at 1x"]
        for finish in ["silver", "black"] {
            try await deckShadowPictures(finish, to: out, notes: &notes)
            try await glanceShadowPictures(finish, to: out, notes: &notes)
            try await widgetShadowPictures(finish, to: out, notes: &notes)
        }
        let text = notes.joined(separator: "\n") + "\n"
        print(text)
        try Data(text.utf8).write(to: out.appendingPathComponent("3291-shadow-check.txt"))
    }

    // MARK: the three bodies

    /// The Deck: the app's Deck panel class places its own shadow; the body is the Deck material at rest.
    private static func deckShadowPictures(_ finish: String, to out: URL, notes: inout [String]) async throws {
        let scene = try TEShellScene.bundled(finish), renderer = try TEShellRenderer()
        let size = CGSize(width: scene.size[0], height: scene.size[1])
        func hull(_ scale: Int) throws -> CGImage {
            let image = try renderer.render(scene, dpr: Double(scale)).cgImage()
            // The canvas has 64 points around the plate.
            return try XCTUnwrap(image.cropping(to: CGRect(x: 64 * scale, y: 64 * scale,
                                                           width: Int(size.width) * scale, height: Int(size.height) * scale)))
        }
        let panel = CockpitPanel(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless],
                                 backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
        defer { panel.close() }
        panel.contentView = layerView(try hull(1), size: size)
        try centre(panel)
        panel.orderFrontRegardless()
        let radius = CGFloat(try XCTUnwrap(scene.uniforms["uPlateR"]?.first))
        panel.updateDeckShadow(hull: CGRect(origin: .zero, size: size), radius: radius, dark: finish == "black")
        let shadow = try XCTUnwrap(panel.deckShadow)
        try await shadowPictures("deck", finish, body: panel, shadow: shadow, bodyImage: hull, to: out, notes: &notes)
    }

    /// The real Glance window, opened and then moved to the middle of the display so the whole shadow is on it.
    private static func glanceShadowPictures(_ finish: String, to out: URL, notes: inout [String]) async throws {
        let look: TEGlanceFinish = finish == "black" ? .black : .silver
        let visible = try XCTUnwrap(NSScreen.screens.first).visibleFrame
        var environment = TEGlanceWindow.Environment()
        environment.finish = { look }
        environment.visibleFrame = { _ in visible }
        environment.anchor = { _, _ in CGRect(x: visible.maxX - 200, y: visible.maxY, width: 28, height: 24) }
        environment.otherAppInFront = { nil }
        let glance = TEGlanceWindow(environment: environment)
        glance.show(origin: .mark, offersDeck: false, display: nil)
        defer { glance.handOffToDeck() }
        for _ in 0..<300 where glance.phase != .open { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(glance.phase, .open)
        let panel = try XCTUnwrap(glance.panel), shadow = try XCTUnwrap(glance.shadow)
        try centre(panel)
        func plate(_ scale: Int) throws -> CGImage {
            let view = TEGlanceBodyView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size))
            view.finish = look
            let context = try canvas(width: Int(view.bounds.width) * scale, height: Int(view.bounds.height) * scale)
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
            return try XCTUnwrap(context.makeImage())
        }
        try await shadowPictures("glance", finish, body: panel, shadow: shadow, bodyImage: plate, to: out, notes: &notes)
    }

    /// The widget off every edge: the app's widget view, in a panel with the shadow the widget host gives it (radius 9).
    private static func widgetShadowPictures(_ finish: String, to out: URL, notes: inout [String]) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("shadow-widget-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = .english
            p.te.appearance = finish == "black" ? .night : .day; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970)), member = WP15Rows.Member.tight
        let rows = try WP15Rows.snapshot([member], base: wall, sessionForecastKnown: false)
        let display = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let desk = DockEdgeEnvironment(displays: [display], layouts: [], primaryDisplayID: display.id,
                                       pointer: CGPoint(x: 600, y: 450), presence: DockPresence())
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { desk }, deadlineNow: { wall },
            makeClient: { _, store in WP15Engine(store: store, rows: rows) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        for _ in 0..<1000 where dock.dockView.presentedReadingsForChecks[member.ref] == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertNotNil(dock.dockView.presentedReadingsForChecks[member.ref], "The widget never drew its reading")
        let view = dock.dockView
        view.setTEWidgetDockedEdge(nil)
        let size = view.bounds.size
        func face(_ scale: Int) throws -> CGImage {
            let context = try canvas(width: Int(size.width) * scale, height: Int(size.height) * scale)
            context.translateBy(x: 0, y: size.height * CGFloat(scale))
            context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
            return try XCTUnwrap(context.makeImage())
        }
        let panel = NSPanel(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
        panel.level = .floating
        let shadow = TEOuterShadowPanel()
        var failure: Error?
        do {
            panel.contentView = layerView(try face(1), size: size)
            try centre(panel)
            panel.orderFrontRegardless()
            shadow.place(under: panel, radius: 9, cast: .window(dark: finish == "black"))
            try await shadowPictures("widget", finish, body: panel, shadow: shadow, bodyImage: face, to: out, notes: &notes)
        } catch { failure = error }
        shadow.detach()
        panel.close()
        dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    // MARK: the pictures

    private static func shadowPictures(_ surface: String, _ finish: String, body: NSWindow, shadow: TEOuterShadowPanel,
                                bodyImage: @MainActor (Int) throws -> CGImage, to out: URL, notes: inout [String]) async throws {
        let region = shadow.frame, frame = body.frame
        let screen = try XCTUnwrap(NSScreen.screens.first)
        XCTAssertTrue(screen.frame.contains(region), "\(surface): the shadow \(region) is not on the display \(screen.frame)")
        // Ambient offset 16 px plus three 26 px sigmas in the 2x drawing.
        let margin: CGFloat = (16 + 3 * 26) / 2
        XCTAssertEqual(region.width, frame.width + 2 * margin, accuracy: 0.5, surface)
        let inside = frame.offsetBy(dx: -region.minX, dy: -region.minY)
        let width = Int(region.width), height = Int(region.height)
        let ground = NSWindow(contentRect: region, styleMask: [.borderless], backing: .buffered, defer: false)
        ground.isReleasedWhenClosed = false; ground.hasShadow = false
        ground.level = NSWindow.Level(rawValue: body.level.rawValue - 1)
        defer { ground.close() }
        for name in shadowWallpapers {
            let stem = "3291-shadow-\(surface)-\(finish)-\(name)"
            let plain = try wallpaper(name, width: width, height: height, scale: 1)
            ground.contentView = layerView(plain, size: region.size)
            ground.setFrame(region, display: true)
            ground.orderFrontRegardless()
            body.orderFrontRegardless()
            CATransaction.flush()
            try await Task.sleep(for: .milliseconds(400))
            let shot = try await screenArea([ground, shadow, body], region: region, screen: screen)
            try writePNG(shot, out.appendingPathComponent(stem + "-1x.png"))

            let doubled = try compose(try wallpaper(name, width: width, height: height, scale: 2),
                                      try shadowLayers(shadow, scale: 2), try bodyImage(2), at: inside, scale: 2)
            try writePNG(doubled, out.appendingPathComponent(stem + "-2x.png"))

            let seen = try read(shot), ground1 = try read(plain)
            let again = try read(try compose(plain, try shadowLayers(shadow, scale: 1), try bodyImage(1), at: inside, scale: 1))
            // The top left corner is outside both casts: it proves that the wallpaper is in the screen picture.
            XCTAssertEqual(Double(seen.value(1, 1, 1)), Double(ground1.value(1, 1, 1)), accuracy: 10, stem)
            var largest = 0, total = 0, count = 0
            for y in 0..<height {
                for x in 0..<width where !inside.insetBy(dx: -1, dy: -1).contains(CGPoint(x: Double(x) + 0.5, y: Double(height - y) - 0.5)) {
                    for channel in 0..<3 {
                        let difference = abs(seen.value(x, y, channel) - again.value(x, y, channel))
                        largest = max(largest, difference); total += difference; count += 1
                    }
                }
            }
            if name == "light" {
                let column = width / 2, foot = height - Int(inside.minY)
                let shares = (0..<6).map { Double(seen.value(column, foot + $0, 1)) / Double(seen.value(1, 1, 1)) }
                XCTAssertLessThan(shares[0], 0.95, "\(stem): no shadow below the body on the screen")
                let big = try read(doubled)
                XCTAssertLessThan(Double(big.value(column * 2, foot * 2, 1)) / Double(big.value(2, 2, 1)), 0.95,
                                  "\(stem): no shadow below the body at 2x")
                notes.append("\(stem) " + shares.map { String(format: "%.2f", $0) }.joined(separator: " "))
            }
            notes.append("\(stem) difference largest \(largest) mean \(String(format: "%.2f", Double(total) / Double(max(count, 1))))")
        }
    }

    private static func screenArea(_ windows: [NSWindow], region: CGRect, screen: NSScreen) async throws -> CGImage {
        let content = try await SCShareableContent.current
        let number = try XCTUnwrap(screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)
        let display = try XCTUnwrap(content.displays.first { $0.displayID == number.uint32Value })
        let shown = try windows.map { window in
            try XCTUnwrap(content.windows.first { $0.windowID == CGWindowID(window.windowNumber) },
                          "Window \(window.windowNumber) is missing from ScreenCaptureKit's shareable content")
        }
        let filter = SCContentFilter(display: display, including: shown)
        let configuration = SCStreamConfiguration()
        configuration.sourceRect = CGRect(x: region.minX - screen.frame.minX, y: screen.frame.maxY - region.maxY,
                                          width: region.width, height: region.height)
        configuration.width = Int(region.width)
        configuration.height = Int(region.height)
        configuration.showsCursor = false
        configuration.colorSpaceName = CGColorSpace.sRGB
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    }

    /// The panel's two casts, rim and outside mask, every length times `scale`, drawn by Core Animation on clear pixels.
    static func shadowLayers(_ shadow: TEOuterShadowPanel, scale: CGFloat) throws -> CGImage {
        let width = Int(shadow.frame.width * scale), height = Int(shadow.frame.height * scale)
        var stretch = CGAffineTransform(scaleX: scale, y: scale)
        let root = CALayer(), composite = CALayer(), mask = CAShapeLayer()
        root.frame = CGRect(x: 0, y: 0, width: width, height: height)
        composite.frame = root.bounds
        mask.frame = root.bounds
        mask.fillRule = .evenOdd
        mask.fillColor = NSColor.black.cgColor
        let outside = shadow.outsideBody.path?.copy(using: &stretch)
        mask.path = try XCTUnwrap(outside)
        composite.mask = mask
        for cast in shadow.casts {
            let layer = CALayer()
            layer.frame = root.bounds
            layer.shadowColor = cast.shadowColor
            let path = cast.shadowPath?.copy(using: &stretch)
            layer.shadowPath = try XCTUnwrap(path)
            layer.shadowOffset = CGSize(width: cast.shadowOffset.width * scale, height: cast.shadowOffset.height * scale)
            layer.shadowRadius = cast.shadowRadius * scale
            layer.shadowOpacity = cast.shadowOpacity
            composite.addSublayer(layer)
        }
        for edge in shadow.rim {
            let line = CAShapeLayer()
            line.frame = root.bounds
            line.path = edge.path?.copy(using: &stretch)
            line.fillColor = nil
            line.strokeColor = edge.strokeColor
            line.lineWidth = edge.lineWidth * scale
            line.opacity = edge.opacity
            composite.addSublayer(line)
        }
        root.addSublayer(composite)
        // Which end of the texture the renderer puts the layer's origin at: a mark at the origin says.
        let probe = CALayer(), mark = CALayer()
        probe.frame = root.bounds
        mark.frame = CGRect(x: 0, y: 0, width: 4, height: 4)
        mark.backgroundColor = NSColor.black.cgColor
        probe.addSublayer(mark)
        let marked = try render(probe, width: width, height: height)
        let atFirstRow = marked[1 * width * 4 + 1 * 4 + 3] > 200
        let atLastRow = marked[(height - 2) * width * 4 + 1 * 4 + 3] > 200
        XCTAssertNotEqual(atFirstRow, atLastRow, "Core Animation did not draw the mark")
        var bytes = try render(root, width: width, height: height)
        if atFirstRow {
            var turned = [UInt8]()
            turned.reserveCapacity(bytes.count)
            for row in stride(from: height - 1, through: 0, by: -1) { turned += bytes[row * width * 4..<(row + 1) * width * 4] }
            bytes = turned
        }
        let provider = try XCTUnwrap(CGDataProvider(data: Data(bytes) as CFData))
        return try XCTUnwrap(CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
    }

    /// Premultiplied BGRA of a layer tree.
    private static func render(_ layer: CALayer, width: Int, height: Int) throws -> [UInt8] {
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        let queue = try XCTUnwrap(device.makeCommandQueue())
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height,
                                                                  mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .private
        let texture = try XCTUnwrap(device.makeTexture(descriptor: descriptor))
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].storeAction = .store
        let clear = try XCTUnwrap(queue.makeCommandBuffer())
        try XCTUnwrap(clear.makeRenderCommandEncoder(descriptor: pass)).endEncoding()
        clear.commit()
        let renderer = CARenderer(mtlTexture: texture, options: [kCARendererMetalCommandQueue: queue])
        renderer.layer = layer
        renderer.bounds = CGRect(x: 0, y: 0, width: width, height: height)
        CATransaction.flush()
        renderer.beginFrame(atTime: CACurrentMediaTime(), timeStamp: nil)
        renderer.addUpdate(renderer.bounds)
        renderer.render()
        renderer.endFrame()
        // The copy runs on the same queue, after the renderer's work.
        let buffer = try XCTUnwrap(device.makeBuffer(length: width * height * 4, options: .storageModeShared))
        let copy = try XCTUnwrap(queue.makeCommandBuffer())
        let blit = try XCTUnwrap(copy.makeBlitCommandEncoder())
        blit.copy(from: texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
                  sourceSize: MTLSize(width: width, height: height, depth: 1), to: buffer, destinationOffset: 0,
                  destinationBytesPerRow: width * 4, destinationBytesPerImage: width * height * 4)
        blit.endEncoding()
        copy.commit()
        copy.waitUntilCompleted()
        return [UInt8](UnsafeBufferPointer(start: buffer.contents().assumingMemoryBound(to: UInt8.self), count: width * height * 4))
    }

    /// Wallpaper, shadow, body. `at` is the body in the shadow panel's points, origin bottom left.
    private static func compose(_ wallpaper: CGImage, _ shadow: CGImage, _ body: CGImage, at: CGRect, scale: CGFloat) throws -> CGImage {
        let context = try canvas(width: wallpaper.width, height: wallpaper.height)
        let all = CGRect(x: 0, y: 0, width: wallpaper.width, height: wallpaper.height)
        context.draw(wallpaper, in: all)
        context.draw(shadow, in: all)
        context.draw(body, in: at.applying(CGAffineTransform(scaleX: scale, y: scale)))
        return try XCTUnwrap(context.makeImage())
    }

    /// Generated, the same at both scales: a plain light one, a plain dark one and one with the variation of a photograph.
    private static func wallpaper(_ name: String, width: Int, height: Int, scale: Int) throws -> CGImage {
        let context = try canvas(width: width * scale, height: height * scale)
        context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        let all = CGRect(x: 0, y: 0, width: width, height: height)
        func colour(_ r: Int, _ g: Int, _ b: Int, _ alpha: CGFloat = 1) -> CGColor {
            CGColor(srgbRed: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: alpha)
        }
        context.setFillColor(name == "dark" ? colour(28, 30, 34) : colour(236, 236, 232))
        context.fill(all)
        if name == "photo" {
            let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
            let sky = try XCTUnwrap(CGGradient(colorsSpace: space,
                colors: [colour(214, 178, 140), colour(150, 180, 208), colour(72, 112, 164)] as CFArray, locations: [0, 0.45, 1]))
            context.drawLinearGradient(sky, start: .zero, end: CGPoint(x: 0, y: height), options: [])
            let sun = try XCTUnwrap(CGGradient(colorsSpace: space,
                colors: [colour(255, 238, 205), colour(255, 238, 205, 0)] as CFArray, locations: [0, 1]))
            let centre = CGPoint(x: Double(width) * 0.22, y: Double(height) * 0.74)
            context.drawRadialGradient(sun, startCenter: centre, startRadius: 0, endCenter: centre,
                                       endRadius: Double(height) * 0.4, options: [])
            let hills: [(Double, Double, Double, CGColor)] = [(0.15, -0.20, 0.9, colour(92, 112, 84)),
                                                              (0.85, -0.28, 1.1, colour(62, 84, 66)),
                                                              (0.45, -0.42, 1.2, colour(128, 104, 74))]
            for (x, y, w, fill) in hills {
                context.setFillColor(fill)
                context.fillEllipse(in: CGRect(x: Double(width) * (x - w / 2), y: Double(height) * y,
                                               width: Double(width) * w, height: Double(height) * 0.62))
            }
            var seed: UInt64 = 3291
            func next(_ limit: Int) -> Int {
                seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
                return Int((seed >> 33) % UInt64(limit))
            }
            for _ in 0..<(width * height / 40) {
                let tone = next(256)
                context.setFillColor(colour(tone, tone, tone, 0.12))
                context.fill(CGRect(x: next(width), y: next(height), width: 1 + next(4), height: 1 + next(3)))
            }
        }
        return try XCTUnwrap(context.makeImage())
    }

    // MARK: windows and bitmaps

    private static func centre(_ window: NSWindow) throws {
        let visible = try XCTUnwrap(NSScreen.screens.first).visibleFrame
        window.setFrameOrigin(CGPoint(x: (visible.midX - window.frame.width / 2).rounded(),
                                      y: (visible.midY - window.frame.height / 2).rounded()))
    }

    private static func layerView(_ image: CGImage, size: CGSize) -> NSView {
        let view = NSView(frame: CGRect(origin: .zero, size: size)), layer = CALayer()
        layer.contents = image
        layer.contentsGravity = .resize
        view.layer = layer
        view.wantsLayer = true
        return view
    }

    private static func canvas(width: Int, height: Int) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private static func read(_ image: CGImage) throws -> ShadowPixels {
        let context = try canvas(width: image.width, height: image.height)
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let data = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        return ShadowPixels(bytes: [UInt8](UnsafeBufferPointer(start: data, count: image.width * image.height * 4)),
                            width: image.width, height: image.height)
    }

    private static func writePNG(_ image: CGImage, _ url: URL) throws {
        let data = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: url)
    }
}
