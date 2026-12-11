// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import ModelPlanAppIntegration

/// D696 / spec 1.3: where Glance opens, how it grows and shrinks, and the D703 review frames (written to
/// $RUNNER_TEMP/dock-instrument-checks/dock-visual/te-glance, archived with the other dock-visual probes).
final class TEGlanceGeometryTests: XCTestCase {
    /// A 1512 × 982 display with a 24 pt menu bar.
    private let visible = CGRect(x: 0, y: 0, width: 1512, height: 958)

    func testD696GlanceOpensUnderTheMarkSixBelowTheMenuBar() throws {
        let mark = CGRect(x: 1200, y: 958, width: 28, height: 24)
        let place = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: mark, visible: visible))
        XCTAssertEqual(place.frame.size, CGSize(width: 352, height: 396))
        XCTAssertEqual(place.frame.maxY, 952)
        XCTAssertEqual(place.frame.midX, 1214)
        XCTAssertEqual(place.grow, CGPoint(x: 176, y: 396))
    }
    func testD696GlanceKeepsEightFromTheDisplaySidesAndItsOriginStaysUnderTheMark() throws {
        let right = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: CGRect(x: 1490, y: 958, width: 20, height: 24), visible: visible))
        XCTAssertEqual(right.frame.maxX, 1504)
        XCTAssertEqual(right.grow.x, 1500 - right.frame.minX)
        let left = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: CGRect(x: 2, y: 958, width: 20, height: 24), visible: visible))
        XCTAssertEqual(left.frame.minX, 8)
        XCTAssertEqual(left.grow.x, 4)
        // No drawn copy of the mark on this display: the right side, growing from its top centre.
        let none = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: nil, visible: visible))
        XCTAssertEqual(none.frame.maxX, 1504)
        XCTAssertEqual(none.grow, CGPoint(x: 176, y: 396))
        // A second display left of the first.
        let other = CGRect(x: -1920, y: 0, width: 1920, height: 1055)
        let there = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: CGRect(x: -300, y: 1055, width: 28, height: 24), visible: other))
        XCTAssertTrue(other.contains(there.frame))
    }
    func testD696GlanceBesideTheWidgetFacesTheMiddleAndGrowsFromTheWidgetSide() throws {
        let widget = CGRect(x: 1440, y: 400, width: 64, height: 300)
        let place = try XCTUnwrap(TEGlanceGeometry.place(origin: .widget, anchor: widget, visible: visible))
        XCTAssertEqual(place.frame.maxX, 1436)
        XCTAssertEqual(place.frame.maxY, 700)
        XCTAssertEqual(place.grow, CGPoint(x: 352, y: 356))
        let leftWidget = CGRect(x: 8, y: 400, width: 64, height: 300)
        let onLeft = try XCTUnwrap(TEGlanceGeometry.place(origin: .widget, anchor: leftWidget, visible: visible))
        XCTAssertEqual(onLeft.frame.minX, 76)
        XCTAssertEqual(onLeft.grow.x, 0)
    }
    func testD696MotionValues() {
        XCTAssertEqual(TEGlanceMotion.duration(opening: true, from: 0, reduceMotion: false), 0.18, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.duration(opening: false, from: 1, reduceMotion: false), 0.16, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.duration(opening: true, from: 0, reduceMotion: true), 0.15, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.duration(opening: true, from: 0, reduceMotion: false, slow: 3), 0.54, accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.frame(progress: 0, reduceMotion: false), .init(scale: 0.9, opacity: 0))
        XCTAssertEqual(TEGlanceMotion.frame(progress: 1, reduceMotion: false), .init(scale: 1, opacity: 1))
        // Reduce Motion: a fade only, no scale.
        XCTAssertEqual(TEGlanceMotion.frame(progress: 0.5, reduceMotion: true), .init(scale: 1, opacity: 0.5))
        // The open curve front-loads (cubic-bezier(.2,.8,.2,1)), the close curve starts slowly (cubic-bezier(.4,0,1,1)).
        XCTAssertGreaterThan(TEGlanceMotion.progress(opening: true, from: 0, at: 0.06, reduceMotion: false), 0.5)
        XCTAssertGreaterThan(TEGlanceMotion.progress(opening: false, from: 1, at: 0.04, reduceMotion: false), 0.85)
        XCTAssertEqual(TEGlanceMotion.bezier(TEGlanceMotion.openCurve, 0), 0)
        XCTAssertEqual(TEGlanceMotion.bezier(TEGlanceMotion.openCurve, 1), 1)
        var last: CGFloat = 0
        for step in 0...18 {
            let value = TEGlanceMotion.progress(opening: true, from: 0, at: Double(step) / 100, reduceMotion: false)
            XCTAssertGreaterThanOrEqual(value, last); last = value
        }
        XCTAssertEqual(last, 1, accuracy: 1e-6)
    }
    func testD696AnInterruptedMoveContinuesFromWhereItIs() {
        // Opened for 60 ms, then closed: the close starts at the same progress and takes the share of 160 ms left.
        let mid = TEGlanceMotion.progress(opening: true, from: 0, at: 0.06, reduceMotion: false)
        XCTAssertEqual(TEGlanceMotion.progress(opening: false, from: mid, at: 0, reduceMotion: false), mid)
        XCTAssertEqual(TEGlanceMotion.duration(opening: false, from: mid, reduceMotion: false), 0.16 * Double(mid), accuracy: 1e-9)
        XCTAssertEqual(TEGlanceMotion.progress(opening: false, from: mid, at: 1, reduceMotion: false), 0)
        // Re-opened during that close: again from where it is, never a jump to closed.
        let back = TEGlanceMotion.progress(opening: false, from: mid, at: 0.03, reduceMotion: false)
        XCTAssertEqual(TEGlanceMotion.progress(opening: true, from: back, at: 0, reduceMotion: false), back)
        XCTAssertEqual(TEGlanceMotion.duration(opening: true, from: back, reduceMotion: false), 0.18 * Double(1 - back), accuracy: 1e-9)
    }

    // MARK: D703 review frames

    /// Stills at 0 / 60 / 120 / 180 ms of the open and 0 / 60 / 120 / 160 ms of the close, silver and black, plus
    /// 60 fps GIF recordings at 1x and 3x and the Reduce Motion fade. Drawn from the same motion functions and body
    /// plate the window uses, on a 432 × 456 canvas: the menu bar strip on top, the origin under the mark marked.
    func testD703WritesTheGlanceReviewFrames() throws {
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/te-glance", isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        var written = 0
        for finish in [TEGlanceFinish.silver, .black] {
            for (opening, stills) in [(true, [0, 60, 120, 180]), (false, [0, 60, 120, 160])] {
                let move = opening ? "open" : "close"
                for ms in stills {
                    try png(frame(finish: finish, opening: opening, ms: Double(ms), reduce: false, slow: 1),
                            out.appendingPathComponent("\(finish.rawValue)-\(move)-\(ms)ms.png")); written += 1
                }
                for (slow, label) in [(1.0, "1x"), (3.0, "3x")] {
                    try gif(finish: finish, opening: opening, reduce: false, slow: slow,
                            to: out.appendingPathComponent("\(finish.rawValue)-\(move)-\(label).gif")); written += 1
                }
                try gif(finish: finish, opening: opening, reduce: true, slow: 1,
                        to: out.appendingPathComponent("\(finish.rawValue)-\(move)-reduce-motion.gif")); written += 1
            }
        }
        XCTAssertEqual(written, 2 * 2 * (4 + 3))
    }

    private static let canvas = CGSize(width: 432, height: 456)
    private static let menuBar: CGFloat = 24
    private func frame(finish: TEGlanceFinish, opening: Bool, ms: Double, reduce: Bool, slow: Double) throws -> CGImage {
        let size = Self.canvas
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        // Desktop and menu bar (neutral greys), the mark's position as a small dark square.
        context.setFillColor(CGColor(gray: finish == .silver ? 0.62 : 0.18, alpha: 1)); context.fill(CGRect(origin: .zero, size: size))
        context.setFillColor(CGColor(gray: finish == .silver ? 0.93 : 0.12, alpha: 1))
        context.fill(CGRect(x: 0, y: size.height - Self.menuBar, width: size.width, height: Self.menuBar))
        let visible = CGRect(x: 0, y: 0, width: size.width, height: size.height - Self.menuBar)
        let mark = CGRect(x: 280, y: size.height - Self.menuBar + 4, width: 16, height: 16)
        context.setFillColor(CGColor(gray: finish == .silver ? 0.1 : 0.9, alpha: 1)); context.fill(mark)
        let place = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: mark, visible: visible.insetBy(dx: -8, dy: 0)))
        let p = TEGlanceMotion.progress(opening: opening, from: opening ? 0 : 1, at: ms / 1000, reduceMotion: reduce, slow: slow)
        let state = TEGlanceMotion.frame(progress: p, reduceMotion: reduce)
        context.saveGState()
        context.setAlpha(state.opacity)
        context.translateBy(x: place.frame.minX + place.grow.x, y: place.frame.minY + place.grow.y)
        context.scaleBy(x: state.scale, y: state.scale)
        context.translateBy(x: -place.grow.x, y: -place.grow.y)
        TEGlancePlate.draw(in: context, size: place.frame.size, finish: finish)
        context.restoreGState()
        return try XCTUnwrap(context.makeImage())
    }
    private func png(_ image: CGImage, _ url: URL) throws {
        let target = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(target))
    }
    /// A 60 fps recording with 300 ms held at each end.
    private func gif(finish: TEGlanceFinish, opening: Bool, reduce: Bool, slow: Double, to url: URL) throws {
        let length = TEGlanceMotion.duration(opening: opening, from: opening ? 0 : 1, reduceMotion: reduce, slow: slow)
        let steps = Int((length * 60).rounded(.up))
        let times = [-0.3] + (0...steps).map { Double($0) / 60 } + [length + 0.3]
        let target = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, times.count, nil))
        CGImageDestinationSetProperties(target, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
        for (index, t) in times.enumerated() {
            let hold = index == 0 || index == times.count - 1
            let image = try frame(finish: finish, opening: opening, ms: max(0, min(t, length)) * 1000, reduce: reduce, slow: slow)
            CGImageDestinationAddImage(target, image, [kCGImagePropertyGIFDictionary:
                [kCGImagePropertyGIFUnclampedDelayTime: hold ? 0.3 : 1.0 / 60]] as CFDictionary)
        }
        XCTAssertTrue(CGImageDestinationFinalize(target))
    }
}
