// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import XCTest
@testable import ModelPlanAppIntegration

/// D696 / spec 1.3: where Glance opens and how it grows and shrinks (pure values; the window is in TEGlanceWindowTests).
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
}
