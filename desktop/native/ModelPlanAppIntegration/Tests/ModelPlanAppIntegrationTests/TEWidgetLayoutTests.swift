// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
@testable import ModelPlanAppIntegration
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanOfficialDock
import ModelPlanSettings
import ModelPlanTEShell

final class TEWidgetLayoutTests: XCTestCase {
    @MainActor
    func testWidgetRocketUsesTheApprovedCoverageAndTheKeyLegendInk() throws {
        let mask = try XCTUnwrap(NSBitmapImageRep(data: T2BundledArtwork.data("te-widget-mark"))?.cgImage)
        let coverage = try sRGBBytes(mask)
        XCTAssertTrue(stride(from: 3, to: coverage.count, by: 4).contains { coverage[$0] == 255 })
        let mark = try XCTUnwrap(StaticDockPreviewHost.teWidgetTopMark)
        let image = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil))
        XCTAssertEqual(image.width, mask.width)
        XCTAssertEqual(image.height, mask.height)
        let pixels = try sRGBBytes(image)
        XCTAssertEqual(pixels.count, coverage.count)
        let components = [240, 240, 236]
        for pixel in stride(from: 0, to: min(coverage.count, pixels.count), by: 4) {
            let alpha = coverage[pixel + 3]
            XCTAssertEqual(pixels[pixel + 3], alpha)
            guard alpha == 255 else { continue }
            for (offset, expected) in components.enumerated() {
                XCTAssertEqual(Int(pixels[pixel + offset]), expected)
            }
        }
    }

    @MainActor
    func testNormalWidgetFollowsTEFinishAndHasReadableRocketAtEverySize() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-finish-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root)
        try await settings.update { $0.dockEdge = .right; $0.te.appearance = .day }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let rows = try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 12)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { now },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        tearDownOnMain { await app.composition.stop() }
        await app.composition.start()
        let view = app.composition.dock.dockView
        // Leave the system appearance light while the app's TE finish changes.
        view.appearance = NSAppearance(named: .aqua)
        let hasMetal = MTLCreateSystemDefaultDevice() != nil
        let unshaded = TECompactPlate()

        for (size, side) in [(SettingsSize.small, 48), (.medium, 56), (.large, 64)] {
            _ = try await app.settingsCoordinatorForChecks.commit(.size(size))
            for (finish, dark) in [(SettingsTheme.night, true), (.day, false)] {
                _ = try await app.settingsCoordinatorForChecks.editor.commit(.appearance(finish))
                XCTAssertEqual(view.bounds.width, CGFloat(side))
                let height = Int(view.bounds.height)
                let context = try XCTUnwrap(CGContext(data: nil, width: side, height: height,
                    bitsPerComponent: 8, bytesPerRow: side * 4, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
                    bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
                context.translateBy(x: 0, y: view.bounds.height)
                context.scaleBy(x: 1, y: -1)
                NSGraphicsContext.saveGraphicsState()
                defer { NSGraphicsContext.restoreGraphicsState() }
                NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
                let raster = try sRGBBytes(XCTUnwrap(context.makeImage()))
                func luminance(_ x: Int, _ y: Int, in source: [UInt8]? = nil) -> Double {
                    let pixels = source ?? raster
                    let index = (y * side + x) * 4
                    let components = pixels[index..<(index + 3)].map { value in
                        let component = Double(value) / 255
                        return component <= 0.04045 ? component / 12.92 : pow((component + 0.055) / 1.055, 2.4)
                    }
                    return 0.2126 * components[0] + 0.7152 * components[1] + 0.0722 * components[2]
                }
                let message = "\(size) · \(finish)"
                // The top-centre sample is inside the milled key well. Sample the bare footer beside the grip.
                let bodyX = side / 4
                let bodyY = height - 3
                let body = luminance(bodyX, bodyY)
                if dark { XCTAssertLessThan(body, 0.12, message) }
                else { XCTAssertGreaterThan(body, 0.50, message) }
                if hasMetal {
                    let plate = try XCTUnwrap(TECompactPlate.withFinishedPictures {
                        unshaded.image(.widget(dockedTo: .maxXEdge), size: view.bounds.size, radius: 9,
                                       dark: dark, scale: 1, keys: [])
                    })
                    let reference = try sRGBBytes(XCTUnwrap(plate.cgImage(forProposedRect: nil, context: nil, hints: nil)))
                    XCTAssertEqual(body, luminance(bodyX, bodyY, in: reference), accuracy: 0.005, message)
                    let x = side / 2
                    // The slot around the cap: the first point outside it.
                    XCTAssertLessThan(luminance(x, 22), 0.5 * luminance(x, 22, in: reference), message)
                    XCTAssertLessThan(luminance(side - 4, 13), 0.5 * luminance(side - 4, 13, in: reference), message)
                    // Docked to the right edge: the plate reaches the screen edge at full tone.
                    XCTAssertEqual(luminance(side - 1, height - 5), luminance(side - 6, height - 5), accuracy: 0.08, message)
                    // Sample the first cell at its outer edge, clear of labels and glyphs: one lit line, then flat black glass.
                    let bottom = 26 + side
                    XCTAssertGreaterThan(luminance(2, 26), luminance(2, 29), message)
                    XCTAssertEqual(luminance(2, 29), luminance(2, bottom - 4), accuracy: 0.003, message)
                }
                let keycap = luminance(11, 13)
                let rocket = (7..<19).flatMap { y in
                    (side / 2 - 6..<side / 2 + 6).map { x in luminance(x, y) }
                }.max() ?? 0
                XCTAssertGreaterThanOrEqual((rocket + 0.05) / (keycap + 0.05), 3, message)
            }
        }
    }

    /// #3294: the painted rocket is 9.2 by 9.6 points (±0.3) on the 48 by 18 key, in the middle of the key and clear of its
    /// lamp, in both finishes, floating and at the four screen edges, at every size. It is measured in what the widget draws.
    @MainActor
    func testThePaintedRocketFillsItsKeyAndStaysClearOfTheLamp() throws {
        let mark = try XCTUnwrap(StaticDockPreviewHost.teWidgetTopMark), now = Date(timeIntervalSince1970: 1_800_000_000), scale = 8
        for side in [CGFloat(48), 56, 64] {
            for dark in [false, true] {
                for edge in [nil, DockEdge.left, .right, .top, .bottom] {
                    let layout = TEWidgetLayout(side: side, count: 1, horizontal: edge == .top || edge == .bottom), key = layout.topKey
                    let view = DockInstrumentView(frame: .zero)
                    defer { view.dispose() }
                    view.setTEWidgetDockedEdge(edge)
                    func pixels(_ mark: NSImage?) throws -> [UInt8] {
                        try view.applyTEReadings([], layout: layout, dark: dark, topMark: mark, now: now)
                        let context = try XCTUnwrap(CGContext(data: nil, width: Int(key.width) * scale, height: Int(key.height) * scale,
                            bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                        context.translateBy(x: 0, y: key.height * CGFloat(scale))
                        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
                        context.translateBy(x: -key.minX, y: -key.minY)
                        NSGraphicsContext.saveGraphicsState()
                        defer { NSGraphicsContext.restoreGraphicsState() }
                        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                        TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
                        return try sRGBBytes(XCTUnwrap(context.makeImage()))
                    }
                    let with = try pixels(mark), without = try pixels(nil), width = Int(key.width) * scale
                    var painted = CGRect.null
                    for index in stride(from: 0, to: with.count, by: 4) where abs(Int(with[index]) - Int(without[index])) > 32 {
                        let pixel = index / 4
                        painted = painted.union(CGRect(x: pixel % width, y: pixel / width, width: 1, height: 1))
                    }
                    let ink = CGRect(x: painted.minX / CGFloat(scale), y: painted.minY / CGFloat(scale),
                                     width: painted.width / CGFloat(scale), height: painted.height / CGFloat(scale))
                    let place = "\(side) \(dark ? "black" : "silver") \(edge.map { "\($0)" } ?? "floating"): \(ink)"
                    XCTAssertEqual(ink.width, 9.2, accuracy: 0.3, place)
                    XCTAssertEqual(ink.height, 9.6, accuracy: 0.3, place)
                    XCTAssertEqual(ink.midX, key.width / 2, accuracy: 0.3, place)
                    XCTAssertEqual(ink.midY, key.height / 2, accuracy: 0.3, place)
                    if key.width > key.height { XCTAssertLessThan(ink.maxX, key.width - 9 - 2, "\(place): the lamp") }
                }
            }
        }
    }

    private func sRGBBytes(_ image: CGImage) throws -> [UInt8] {
        // AppKit's colorAt can interpret even an sRGB CGImage's components as Generic RGB.
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try XCTUnwrap(CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: image.width * 4, space: space,
            bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setBlendMode(.copy)
        context.draw(image, in: bounds)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        return Array(UnsafeBufferPointer(start: bytes, count: context.bytesPerRow * image.height))
    }

    func testD24ActivityLampFollowsTheWebKeyframes() {
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0), 1, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 2.4), 0.35, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 4.0), 1, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0.6), 0.921900, accuracy: 0.0001)
        XCTAssertEqual(TEWidgetActivityLamp.opacity(at: 0.6), TEWidgetActivityLamp.opacity(at: 4.6), accuracy: 0.0001)
    }

    func testD678TileSizesGroupingAndOverflow() {
        for size in [48, 56, 64] {
            let face = TEWidgetLayout(side: CGFloat(size), count: 12)
            XCTAssertEqual(face.body.width, CGFloat(size))
            XCTAssertEqual(face.tiles.count, 8)
            XCTAssertTrue(face.tiles.allSatisfy { $0.width == CGFloat(size) && $0.height == CGFloat(size) })
            XCTAssertEqual(face.tiles[1].minY - face.tiles[0].maxY, 2)
            XCTAssertEqual(face.tiles[4].minY - face.tiles[3].maxY, 8)
            XCTAssertEqual(face.topKey.minY, 4)
            XCTAssertEqual(face.topKey.height, 18)
            let footer = CGFloat((size - 48) / 4 + 6)
            XCTAssertEqual(face.body.maxY - face.tiles[7].maxY, footer)
            XCTAssertEqual(face.grip.size, CGSize(width: 16, height: 3))
            XCTAssertEqual(face.grip.midX, face.body.midX)
            XCTAssertEqual(face.grip.minY, face.body.maxY - footer / 2 - 2)
        }
        let horizontal = TEWidgetLayout(side: 56, count: 1, horizontal: true)
        XCTAssertEqual(horizontal.body.maxX - horizontal.tiles[0].maxX, 8)
        XCTAssertEqual(horizontal.grip.size, CGSize(width: 3, height: 16))
    }
    func testD695HoverDwellRestartsWhenThePointerMovesToAnotherTile() throws {
        var interaction = DockCardInteraction()
        func hover(_ id: String?, at time: Double) throws {
            try interaction.step(catalogue: ["first", "second"], hoveredID: id, insideShared: true,
                parentOwnsHide: true, parentExpanded: true, menuActuallyOpen: false, hoverDelay: 0.3, at: time)
        }
        try hover("first", at: 0)
        XCTAssertEqual(interaction.visibility, .hidden)
        XCTAssertEqual(interaction.nextDeadline, 0.3)
        try hover("second", at: 0.25)
        try hover("second", at: 0.50)
        XCTAssertEqual(interaction.visibility, .hidden)
        try hover("second", at: 0.56)
        XCTAssertEqual(interaction.visibility, .hover("second"))
    }

    func testD24DrawerSwitchesAfter120MillisecondsAndLeavesAfter250Milliseconds() throws {
        var interaction = DockCardInteraction()
        func sample(_ id: String?, inside: Bool, at time: Double) throws {
            let delay = interaction.visibility == .hidden ? 0.3 : 0.12
            try interaction.step(catalogue: ["first", "second"], hoveredID: id, insideShared: inside,
                parentOwnsHide: true, parentExpanded: true, menuActuallyOpen: false,
                hoverDelay: delay, leaveDelay: 0.25, at: time)
        }
        try sample("first", inside: true, at: 0)
        try sample("first", inside: true, at: 0.31)
        XCTAssertEqual(interaction.visibility, .hover("first"))
        try sample("second", inside: true, at: 0.50)
        try sample("second", inside: true, at: 0.61)
        XCTAssertEqual(interaction.visibility, .hover("first"))
        try sample("second", inside: true, at: 0.62)
        XCTAssertEqual(interaction.visibility, .hover("second"))
        try sample(nil, inside: false, at: 1)
        try sample(nil, inside: false, at: 1.24)
        XCTAssertEqual(interaction.visibility, .hover("second"))
        try sample(nil, inside: false, at: 1.25)
        XCTAssertEqual(interaction.visibility, .hidden)
        XCTAssertTrue(interaction.closedOnPointerLeave)
    }
}
