// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

final class TEWidgetMediumFaceTests: XCTestCase {
    private struct Source: Decodable {
        let now: Date
        let scenes: [Scene]
    }

    private struct Scene: Decodable {
        let name: String
        let surfaces: WireSurfaces
    }

    @MainActor func testShellDrawsOnlyWhenGeometryOrFinishChanges() throws {
        let source = try fixture()
        let row = try XCTUnwrap(source.scenes.first).surfaces.widget
        let cache = TEWidgetMediumFace.ShellCache()
        _ = try picture(row, cache: cache, now: source.now, dark: false, chinese: false, unread: false)
        XCTAssertEqual(cache.drawCount, 1)
        for _ in 0..<10 {
            _ = try picture(row, cache: cache, now: source.now, dark: false, chinese: true, unread: true)
        }
        XCTAssertEqual(cache.drawCount, 1, "LCD and lamp updates must not schedule any Metal draws")
        _ = try picture(row, cache: cache, now: source.now, dark: true, chinese: true, unread: true)
        XCTAssertEqual(cache.drawCount, 2)
    }

    @MainActor func testD791WidgetAccessibilityReadsBothNoticeLines() throws {
        let source = try fixture()
        let widget = try XCTUnwrap(source.scenes.first).surfaces.widget
        let surface = try WireSurface(state: widget.state, title: widget.title, range: widget.range,
                                      sentence: RowsText(en: "Engine heading", zh: "读取状态"),
                                      note: RowsText(en: "Engine detail", zh: "下次读取后更新"),
                                      rows: widget.rows, restRows: widget.restRows, days: widget.days)
        for (chinese, expected) in [(false, "Engine heading\nEngine detail"), (true, "读取状态\n下次读取后更新")] {
            let face = TEWidgetMediumFace(surface: surface, chinese: chinese, dark: true, unread: false,
                                          now: source.now, marks: { _ in nil }, topMark: nil, font: StaticDockPreviewHost.teWidgetFont)
            XCTAssertEqual(face.sentence, expected)
        }
    }

    @MainActor func testD887AllMediumScenes() throws {
        let source = try fixture()
        let directory = ProcessInfo.processInfo.environment["MODELPLAN_WIDGET_SCENE_OUTPUT"].map {
            URL(fileURLWithPath: $0, isDirectory: true)
        }
        let cache = TEWidgetMediumFace.ShellCache()
        let lit = try XCTUnwrap(source.scenes.first)
        XCTAssertEqual(source.scenes.count, 9)
        for (scene, unread) in source.scenes.map({ ($0, false) }) + [(lit, true)] {
            for dark in [false, true] {
                for chinese in [false, true] {
                    let widget = scene.surfaces.widget
                    let (png, height) = try picture(widget, cache: cache, now: source.now, dark: dark,
                                                    chinese: chinese, unread: unread)
                    let image = try XCTUnwrap(NSBitmapImageRep(data: png))
                    XCTAssertEqual(image.pixelsWide, 112)
                    XCTAssertEqual(image.pixelsHigh, height)
                    if widget.rows.count == 8 { XCTAssertEqual(height, 1004) }
                    let name = unread ? "unread-lamp" : scene.name
                    let file = [name, dark ? "black" : "silver", chinese ? "zh" : "en"].joined(separator: "-")
                    if let directory { try png.write(to: directory.appendingPathComponent(file + ".png")) }
                }
            }
        }
    }

    @MainActor func testOrangeLampReviewCapture() throws {
        let source = try fixture()
        let normal = try XCTUnwrap(source.scenes.first)
        let cache = TEWidgetMediumFace.ShellCache()
        let (idle, _) = try picture(normal.surfaces.widget, cache: cache, now: source.now, dark: true,
                                    chinese: true, unread: false)
        let (open, _) = try picture(normal.surfaces.widget, cache: cache, now: source.now, dark: true,
                                    chinese: true, unread: false, open: true)
        XCTAssertNotEqual(idle, open)
        XCTAssertEqual(cache.drawCount, 1)
        if let folder = ProcessInfo.processInfo.environment["MODELPLAN_WIDGET_SCENE_OUTPUT"] {
            try open.write(to: URL(fileURLWithPath: folder, isDirectory: true).appendingPathComponent("open-lamp-black-zh.png"))
        }
    }

    private func fixture() throws -> Source {
        let base = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let file = base.appendingPathComponent("schema/app-cli/surfaces/scenes.json")
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Source.self, from: Data(contentsOf: file))
    }

    @MainActor private func picture(_ widget: WireSurface, cache: TEWidgetMediumFace.ShellCache, now: Date,
                                    dark: Bool, chinese: Bool, unread: Bool, open: Bool = false) throws -> (Data, Int) {
        let face = TEWidgetMediumFace(surface: widget, chinese: chinese, dark: dark, unread: unread, open: open,
                                      now: now, marks: { StaticDockPreviewHost.teVendorMark($0, zaiMarkEnabled: true) },
                                      topMark: StaticDockPreviewHost.teWidgetTopMark, font: StaticDockPreviewHost.teWidgetFont)
        let width = Int(face.layout.body.width * 2), height = Int(face.layout.body.height * 2)
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                               bytesPerRow: 0, space: space,
                                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        try face.draw(shell: cache, scale: 2)
        let image = try XCTUnwrap(context.makeImage())
        let rep = NSBitmapImageRep(cgImage: image)
        return (try XCTUnwrap(rep.representation(using: .png, properties: [:])), height)
    }
}
