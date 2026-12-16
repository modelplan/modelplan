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

    @MainActor func testChineseGlanceScenesAndReviewVariants() throws {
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

        func render(_ surface: WireSurface, filename: String, dark: Bool, chinese: Bool = true,
                    unread: Bool = false, rest: Bool = false) throws {
            let face = TEGlanceFace(surface: surface, now: fixture.now, chinese: chinese, dark: dark,
                marks: { StaticDockPreviewHost.teVendorMark($0, zaiMarkEnabled: true) },
                font: StaticDockPreviewHost.teWidgetFont, unread: unread, showsRest: rest)
            let rows = rest ? surface.restRows : surface.rows
            let expected = surface.state == .empty ? 304 : 160 + 48 * max(1, rows.count)
            XCTAssertEqual(face.size, CGSize(width: 352, height: expected))
            XCTAssertEqual(face.spoken, rows.map { chinese ? $0.spoken.zh : $0.spoken.en })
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
                try png.write(to: output.appendingPathComponent(filename + ".png"))
            }
        }

        for scene in fixture.scenes {
            try render(scene.surfaces.glance, filename: scene.name + "-silver-zh", dark: false)
            try render(scene.surfaces.glance, filename: scene.name + "-black-zh", dark: true)
        }
        func scene(_ name: String) throws -> WireSurface {
            try XCTUnwrap(fixture.scenes.first { $0.name == name }).surfaces.glance
        }
        try render(scene("eight"), filename: "eight-black-en", dark: true, chinese: false)
        try render(scene("waiting"), filename: "waiting-black-en", dark: true, chinese: false)
        try render(scene("normal"), filename: "unread-lamp-black-zh", dark: true, unread: true)
        let overflow = try scene("nine")
        XCTAssertEqual(overflow.restRows.first?.kind, .front)
        try render(overflow, filename: "front-black-zh", dark: true, rest: true)

        let never = WireOfflineSurfaces.unreadable.glance
        let fallback = try XCTUnwrap(never.rows.first)
        let detected = try XCTUnwrap(scene("unreadable").rows.first)
        let question = try WireSurfaceRow(kind: .subscription, memberId: detected.memberId,
            rowId: detected.rowId, vendorKey: detected.vendorKey, markDimmed: false, name: detected.name,
            plan: fallback.plan, label: fallback.label, labelLong: fallback.labelLong, value: fallback.value,
            unit: fallback.unit, detail: fallback.detail, mark: .question, emphasis: .value, peak: false,
            spoken: fallback.spoken)
        let failure = try WireSurface(state: never.state, title: never.title, range: never.range,
            sentence: never.sentence, note: never.note, rows: [question], restRows: [], days: [])
        try render(failure, filename: "never-read-black-zh", dark: true)
    }
}
