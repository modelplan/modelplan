// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

final class TEGlanceFaceTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable {
            let name: String
            let surfaces: WireSurfaces
        }
        let now: Date
        let scenes: [Scene]
    }

    @MainActor func testChineseGlanceScenes() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let fixture = try decoder.decode(Fixture.self, from: Data(contentsOf:
            root.appendingPathComponent("schema/app-cli/surfaces/scenes.json")))
        let renderer = try TEShellRenderer()
        XCTAssertEqual(fixture.scenes.count, 9)
        let output = ProcessInfo.processInfo.environment["MODELPLAN_GLANCE_SCENE_OUTPUT"].map {
            URL(fileURLWithPath: $0, isDirectory: true)
        }
        for scene in fixture.scenes {
            for finish in ["silver", "black"] {
                let surface = scene.surfaces.glance
                let face = TEGlanceFace(surface: surface, now: fixture.now, chinese: true, dark: finish == "black",
                    marks: { StaticDockPreviewHost.teVendorMark($0, zaiMarkEnabled: true) },
                    wordmark: StaticDockPreviewHost.teWidgetTopMark, font: StaticDockPreviewHost.teWidgetFont)
                let expected = 160 + 48 * max(1, surface.rows.count)
                XCTAssertEqual(face.size, CGSize(width: 352, height: expected))
                XCTAssertEqual(face.spoken, surface.rows.map { $0.spoken.zh })
                let width = 704, height = 2 * expected
                let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
                let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                    bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                context.translateBy(x: 0, y: CGFloat(height))
                context.scaleBy(x: 2, y: -2)
                let shell = try face.renderShell(using: renderer, scale: 2)
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                face.draw(shell: shell)
                NSGraphicsContext.restoreGraphicsState()
                let image = try XCTUnwrap(context.makeImage())
                let rep = NSBitmapImageRep(cgImage: image)
                XCTAssertEqual(rep.pixelsWide, width)
                XCTAssertEqual(rep.pixelsHigh, height)
                if let output {
                    let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                    try png.write(to: output.appendingPathComponent(scene.name + "-" + finish + "-zh.png"))
                }
            }
        }
    }
}
