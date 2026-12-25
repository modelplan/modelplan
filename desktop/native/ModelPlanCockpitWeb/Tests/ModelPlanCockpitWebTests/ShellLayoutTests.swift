// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanShellInterface
@testable import ModelPlanCockpitWeb

final class ShellLayoutTests: XCTestCase {
    @MainActor private final class Shell: HardwareShell {
        let layout: ShellLayout
        var onInput: ((HardwareInput) -> Void)?
        init(layout: ShellLayout) { self.layout = layout }
        func apply(_ frame: HardwareFrame) { XCTFail("Mounting geometry must not apply a hardware frame") }
    }

    @MainActor func testD833MountKeepsWebGeometryAndReadsNativeLayoutThroughTheShellInterface() async throws {
        let fitted = try fit(800)
        let shell = Shell(layout: try ShellLayout.decode(Data("""
            {"version":1,"family":"deck","surfaces":[{"id":"deck","width":10,"height":10,"parts":[
             {"id":"lcd","kind":"lcd","rect":{"x":0,"y":0,"w":10,"h":10},"section":"lcd",
              "focusIndex":null,"a11yKey":null,"parent":null,"bezel":null,"inkRect":null}]}]}
            """.utf8)))
        var webFrame: CGRect?, webZoom: CGFloat?
        CockpitWindowLayout.Mount.web { frame, zoom in
            webFrame = frame
            webZoom = zoom
        }.place(fitted)
        XCTAssertEqual(webFrame, fitted.webFrame)
        XCTAssertEqual(webZoom, fitted.scale)

        var nativeFrame: CGRect?, surfaceID: String?
        CockpitWindowLayout.Mount.shell(shell) { fit, layout in
            nativeFrame = fit.frame
            surfaceID = layout.surfaces.first?.id
        }.place(fitted)
        XCTAssertEqual(nativeFrame, fitted.frame)
        XCTAssertEqual(surfaceID, "deck")
    }

    @MainActor func testD800LayoutKeepsTheExistingShutterTransitionRules() async {
        let open = CGRect(x: 100, y: 50, width: 500, height: 700)
        let closed = CGRect(x: 100, y: 50, width: 500, height: 600)
        typealias Transition = CockpitWindowAnimation.LayoutTransition
        func transition(to frame: CGRect, animated: Bool = false, reduceMotion: Bool = false,
                        visible: Bool = true, entering: Bool = false) -> Transition {
            Transition.choose(current: open, destination: frame, shutter: true, animated: animated,
                              reduceMotion: reduceMotion, visible: visible, entering: entering)
        }

        XCTAssertEqual(transition(to: closed), .deferredTopDrop)
        XCTAssertEqual(transition(to: closed.offsetBy(dx: 0.49, dy: 0)), .deferredTopDrop)
        XCTAssertEqual(transition(to: closed.offsetBy(dx: 0.5, dy: 0)), .shutter)
        XCTAssertEqual(transition(to: closed.offsetBy(dx: 0, dy: 100)), .shutter)
        XCTAssertEqual(transition(to: closed, reduceMotion: true), .immediate)
        XCTAssertEqual(transition(to: closed, animated: true, visible: false), .relayout)
        XCTAssertEqual(transition(to: closed, entering: true), .immediate)
    }

    /// D500: the body (hull, strip, bells) is what the room holds; only the flame under the bell row may hang below the
    /// visible frame. The body's bottom edge in screen points (the web view stands on the window's bottom edge).
    func bodyBottom(_ value: CockpitShellLayout) -> CGFloat { value.frame.minY + value.canvasHeight - CockpitShellLayout.fitBody * value.scale }
    func fit(_ height: CGFloat, closed: Bool = false, width: CGFloat = 1400) throws -> CockpitShellLayout {
        try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 100, y: 50, width: width, height: height),
            anchor: .init(x: 800, y: height + 50, width: 20, height: 22), shutterClosed: closed))
    }
    /// D444 (owner, 2026-11-25): one layout. Every room gets the full roots; only the scale changes.
    func testD444OneLayoutAtEveryHeight() throws {
        for height in [1200, 1000, 945, 944, 720, 719, 700, 692, 600, 486, 485, 400] as [CGFloat] {
            for closed in [false, true] {
                let value = try fit(height, closed: closed), label = "\(Int(height)) closed \(closed)"
                XCTAssertEqual(value.profile, .full, label)
                XCTAssertEqual(value.rootHeight, value.shutterClosed ? 691 : 905, label)
                XCTAssertEqual(value.pageSize, CGSize(width: 636, height: 1033), label)
                XCTAssertEqual(value.shellState(attached: true).tier, .tall, label)
                XCTAssertEqual(value.shellState(attached: false).tier, .tall, label)
            }
        }
    }
    /// D444: a short display (700 pt usable) keeps the full cockpit under the old 75 % switch; nothing goes compact.
    func testD444ShortDisplayGetsTheFullLayoutBelowTheOldSwitch() throws {
        let value = try fit(700)
        XCTAssertEqual(value.profile, .full); XCTAssertEqual(value.rootHeight, 905)
        XCTAssertLessThan(value.scale, 0.75); XCTAssertEqual(value.scale, 690 / 951, accuracy: 1e-9)
        XCTAssertGreaterThanOrEqual(value.scale, CockpitShellLayout.minimumScale)
        XCTAssertFalse(value.forcedClosed); XCTAssertFalse(value.shutterClosed)
        let shell = value.shellState(attached: true)
        XCTAssertEqual(shell.profile, .open); XCTAssertEqual(shell.tier, .tall); XCTAssertFalse(shell.forcedClosed)
        assertHoldsThePage(value, "700 pt")
    }
    func fit(_ height: CGFloat, closed: Bool, keeping scale: CGFloat?) throws -> CockpitShellLayout {
        try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 100, y: 50, width: 1400, height: height),
            anchor: .init(x: 800, y: height + 50, width: 20, height: 22), shutterClosed: closed, keepingScale: scale))
    }
    /// b7-owner-11h (owner 11-29, badcase/1128): closing the shutter moved the lower cockpit by a few pixels. The owner's
    /// laptop (Dock shown) is room-bound, so the scale is room / 951 (D500; it was room / 1017 under an 85 % Auto cap), and the
    /// room is read live from the visible frame. His open shot is drawn at 853 / 951, the closing
    /// and closed shots at 858 / 951: 1.0059 larger in x and y alike. A toggle refitted on the moved
    /// room and redrew the page at the new scale while the porthole closed. The toggle now keeps the scale it is drawn at.
    func testB7Owner11hShutterToggleKeepsTheDrawnScale() throws {
        let open = try fit(863) // 853 pt of room
        XCTAssertEqual(open.scale, 853 / 951, accuracy: 1e-9); XCTAssertEqual(open.frame.width, 571)
        // The room grew by 5 pt between the open and the toggle (the Dock shrank or hid): a fresh fit draws larger.
        let refit = try fit(868, closed: true, keeping: nil)
        XCTAssertEqual(refit.scale, 858 / 951, accuracy: 1e-9); XCTAssertEqual(refit.frame.width, 574)
        XCTAssertEqual(refit.scale / open.scale, 1.00586, accuracy: 5e-5, "the 0.6 % the owner's shots show")
        // The toggle keeps the drawn scale: same zoom, same canvas, same width, same top edge; only the porthole goes.
        let closed = try fit(868, closed: true, keeping: open.scale)
        XCTAssertEqual(closed.scale, open.scale); XCTAssertEqual(closed.canvasHeight, open.canvasHeight)
        XCTAssertEqual(closed.frame.width, open.frame.width); XCTAssertEqual(closed.frame.minX, open.frame.minX)
        XCTAssertEqual(closed.frame.height, open.canvasHeight - CockpitShellLayout.portholeBand(scale: open.scale))
        XCTAssertEqual(closed.windowRect(page: closed.titleDragFrame), open.windowRect(page: open.titleDragFrame),
                       "the strip is at the same place on the canvas")
        assertHoldsThePage(closed, "kept closed")
        // And back open: still the same scale.
        let reopened = try fit(868, closed: false, keeping: closed.scale)
        XCTAssertEqual(reopened.scale, open.scale); XCTAssertEqual(reopened.frame, open.frame.offsetBy(dx: 0, dy: 5))
        // A room that shrank below the kept open window refits: the open cockpit is never cut.
        let shrunk = try fit(858, closed: false, keeping: open.scale)
        XCTAssertEqual(shrunk.scale, 848 / 951, accuracy: 1e-9)
        assertHoldsThePage(shrunk, "shrunk open")
        // Closing into that shrunk room still keeps the scale: the closed window is far inside it.
        XCTAssertEqual(try fit(858, closed: true, keeping: open.scale).scale, open.scale)
        // A forced close and a kept scale under the floor never keep.
        XCTAssertEqual(try fit(485, closed: true, keeping: 0.6).scale, CockpitShellLayout.minimumScale)
        XCTAssertEqual(try fit(863, closed: true, keeping: 0.4).scale, 853 / 951, accuracy: 1e-9)
    }
    /// D444: the open cockpit is never under the 0.5 floor. One point shorter, it opens forced closed at the floor.
    func testD444FloorBoundaryForcesTheShutterClosed() throws {
        let open = try fit(486) // 476 pt of room / 951 px (D500: the body, not the flame, must fit)
        XCTAssertFalse(open.forcedClosed); XCTAssertEqual(open.scale, 476 / 951, accuracy: 1e-9)
        XCTAssertGreaterThanOrEqual(open.scale, CockpitShellLayout.minimumScale)
        let forced = try fit(485)
        XCTAssertTrue(forced.forcedClosed); XCTAssertTrue(forced.shutterClosed)
        XCTAssertEqual(forced.scale, CockpitShellLayout.minimumScale); XCTAssertEqual(forced.rootHeight, 691)
        let shell = forced.shellState(attached: true)
        XCTAssertEqual(shell.profile, .closed); XCTAssertEqual(shell.tier, .tall); XCTAssertTrue(shell.forcedClosed)
        assertHoldsThePage(forced, "floor")
    }
    /// D444: a very short display opens closed at the floor scale; the closed window fits the room.
    func testD444VeryShortDisplayOpensClosedAtTheFloor() throws {
        let value = try fit(450)
        XCTAssertTrue(value.forcedClosed); XCTAssertTrue(value.shutterClosed); XCTAssertEqual(value.profile, .full)
        XCTAssertEqual(value.scale, 0.5); XCTAssertEqual(value.canvasHeight, 517) // (905 + baseReserve 128) * 0.5
        XCTAssertEqual(value.frame.height, 517 - 114, "the open canvas minus the porthole band")
        XCTAssertLessThanOrEqual(value.frame.height, 440, "inside the room under the 10 pt gap")
        XCTAssertEqual(value.frame.maxY, 490)
        assertHoldsThePage(value, "very short")
        // A room too short even for the closed window at the floor: the closed cockpit shrinks rather than being cut.
        let tiny = try fit(300)
        XCTAssertTrue(tiny.forcedClosed); XCTAssertLessThan(tiny.scale, 0.5)
        XCTAssertGreaterThanOrEqual(bodyBottom(tiny), 50 - 1e-9, "the body is inside the room, only the flame hangs below")
        assertNeverClipped(tiny, usable: .init(x: 100, y: 50, width: 1400, height: 300), "300 pt")
    }
    /// macrev2-1257-1 invariant: in any room the cockpit is never clipped. The window holds the whole open canvas, or
    /// closed the whole canvas below the porthole band (the slab included), and fits the room in both directions;
    /// the frame caps in `fit` never bind.
    func assertNeverClipped(_ value: CockpitShellLayout, usable: CGRect, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let band = value.shutterClosed ? CockpitShellLayout.portholeBand(scale: value.scale) : 0
        XCTAssertEqual(value.frame.height, value.canvasHeight - band, "\(label): the window is not cut (slab and body whole)", file: file, line: line)
        XCTAssertLessThanOrEqual(value.portholeHeight, 228 * value.scale + 1e-9, "\(label): only the porthole band is left out, never the slab", file: file, line: line)
        XCTAssertEqual(value.frame.width, CockpitShellLayout.wholePoints(636 * value.scale), "\(label): the width is not cut", file: file, line: line)
        XCTAssertGreaterThanOrEqual(value.frame.minX, usable.minX - 1e-9, "\(label): left edge on screen", file: file, line: line)
        XCTAssertLessThanOrEqual(value.frame.maxX, usable.maxX + 1e-9, "\(label): right edge on screen", file: file, line: line)
        // D500: the body's bottom edge is in the room; only the flame-only part of the window may hang below it.
        XCTAssertGreaterThanOrEqual(value.frame.minY + value.canvasHeight - CockpitShellLayout.fitBody * value.scale, usable.minY - 1e-9, "\(label): body bottom in the room", file: file, line: line)
        XCTAssertGreaterThanOrEqual(value.frame.minY, usable.minY - value.hullBottomInset - 1e-9, "\(label): only the flame hangs below", file: file, line: line)
        XCTAssertLessThanOrEqual(value.frame.maxY, usable.maxY - CockpitShellLayout.menuBarGap + 1e-9, "\(label): top edge under the gap", file: file, line: line)
        XCTAssertGreaterThan(value.scale, 0, label, file: file, line: line)
    }
    /// macrev2-1257-1 (failing first at e2d0930: the 300 pt room cut 0.548 pt of the closed slab): the very short room.
    func testMacrev2_1257_1VeryShortRoomKeepsTheWholeClosedSlab() throws {
        let usable = CGRect(x: 100, y: 50, width: 1400, height: 300)
        let value = try fit(300)
        XCTAssertTrue(value.forcedClosed)
        XCTAssertGreaterThanOrEqual(bodyBottom(value), usable.minY - 1e-9, "the closed body is whole; only the flame hangs below")
        XCTAssertLessThanOrEqual(value.portholeHeight, 228 * value.scale)
        XCTAssertEqual(value.frame.height, value.canvasHeight - CockpitShellLayout.portholeBand(scale: value.scale))
        assertNeverClipped(value, usable: usable, "300 pt")
    }
    /// macrev2-1257-1, width-bound (failing first at e2d0930: a fractional width rounded the canvas one point past the
    /// screen and the cap cut it): the room bounded by width, open and forced closed, attached anywhere on the display.
    func testMacrev2_1257_1WidthBoundRoomIsNeverCut() throws {
        for (minX, width) in [(0, 300.5), (0.5, 300), (0.25, 317.75), (0, 250), (10.5, 480.5)] as [(CGFloat, CGFloat)] {
            for height in [1000, 600, 400] as [CGFloat] {
                for closed in [false, true] {
                    for anchorX in [minX, minX + width / 2, minX + width] {
                        let usable = CGRect(x: minX, y: 0, width: width, height: height)
                        let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: .init(x: anchorX, y: height, width: 20, height: 22), shutterClosed: closed))
                        assertNeverClipped(value, usable: usable, "x \(minX) w \(width) h \(height) closed \(closed) icon \(anchorX)")
                    }
                }
            }
        }
    }
    /// macrev2-1257-1: every fit path (open / user-closed / forced closed at the floor / below the floor, bounded by height
    /// or by width, whole and fractional frames, with and without a display basis) keeps the whole cockpit.
    func testMacrev2_1257_1NoFitPathEverClips() throws {
        var heights: [CGFloat] = Array(stride(from: CGFloat(60), through: 1200, by: 1))
        heights += heights.map { $0 + 0.25 }
        for height in heights {
            for (minY, width) in [(0, 1400), (0.5, 1400), (70.5, 318.5)] as [(CGFloat, CGFloat)] {
                for closed in [false, true] {
                    let usable = CGRect(x: 0, y: minY, width: width, height: height)
                    guard let value = CockpitShellLayout.fit(usable: usable, anchor: .init(x: 700, y: usable.maxY, width: 20, height: 22), shutterClosed: closed) else { continue }
                    assertNeverClipped(value, usable: usable, "h \(height) y \(minY) w \(width) closed \(closed)")
                    if value.forcedClosed { XCTAssertTrue(value.shutterClosed) } else { XCTAssertGreaterThanOrEqual(value.scale, CockpitShellLayout.minimumScale - 1e-9) }
                }
            }
        }
        // With a display basis (G3-132): the room is the smallest display's, possibly fractional.
        for small in [300.5, 361.5, 485.25, 700.75] as [CGFloat] {
            let basis = CockpitSizeBasis(visibleHeight: small, visibleWidth: 1280, screenWidth: 1280)
            let usable = CGRect(x: 0, y: 0, width: 2560, height: 1415)
            for closed in [false, true] {
                let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: .init(x: 1300, y: 1415, width: 20, height: 22), shutterClosed: closed, basis: basis))
                assertNeverClipped(value, usable: usable, "basis \(small) closed \(closed)")
                // D500: the body (the window less its flame-only strip and the closed porthole band) fits the smallest display's room.
                XCTAssertLessThanOrEqual(CockpitShellLayout.fitBody * value.scale - value.portholeHeight, (small - CockpitShellLayout.menuBarGap).rounded(.down) + 1e-9, "fits the smallest display")
            }
        }
    }
    func placed(width: CGFloat, height: CGFloat, bar: CGFloat, macDock: CGFloat = 0, closed: Bool = false, size: CockpitSize = .standard) throws -> CockpitShellLayout {
        try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 0, y: macDock, width: width, height: height - bar - macDock),
            anchor: .init(x: width - 200, y: height - bar, width: 28, height: bar), shutterClosed: closed, size: size))
    }
    func testPortraitAutoUsesTheFractionalViewportCoveredByTheHullRasterTest() throws {
        let layout = try placed(width: 1440, height: 2560, bar: 24)
        XCTAssertEqual(layout.profile, .full)
        XCTAssertEqual(layout.scale, 1, "D500: Auto fills the room up to 100 %")
        XCTAssertEqual(layout.webFrame.size, CGSize(width: 636, height: 1033))
    }

    /// The window server places borderless panels on whole points: the layout frame is already whole, so the
    /// real window equals it, and it holds the scaled page with under 1 pt to spare.
    /// G3-108: the web view keeps the open canvas; closed, the window leaves out the porthole band above the slab.
    func assertHoldsThePage(_ value: CockpitShellLayout, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let frame = value.frame
        for edge in [frame.minX, frame.minY, frame.width, frame.height, value.canvasHeight] { XCTAssertEqual(edge, edge.rounded(), "\(label): whole points", file: file, line: line) }
        XCTAssertEqual(value.webFrame, CGRect(x: 0, y: 0, width: frame.width, height: value.canvasHeight), "\(label): on the bottom edge", file: file, line: line)
        let band = value.shutterClosed ? (228 * value.scale).rounded(.down) : 0
        XCTAssertEqual(value.portholeHeight, band, "\(label): the closed window leaves out the porthole band", file: file, line: line)
        for (window, page) in [(frame.width, value.pageSize.width * value.scale), (value.canvasHeight, value.pageSize.height * value.scale)] {
            XCTAssertGreaterThanOrEqual(window, page - 1e-6, "\(label): the page fits", file: file, line: line)
            XCTAssertLessThan(window - page, 1, "\(label): no more than the rounding", file: file, line: line)
        }
    }
    /// CI 11-10: a fractional frame (531.69 pt) came back from the window server as 532 pt; fit() now returns the whole frame.
    func testFramesAreWholePointsAndHoldTheScaledPage() throws {
        for (width, height, bar, dock) in [(1440, 900, 24, 0), (1440, 900, 24, 70), (1470, 956, 37, 70), (1512, 982, 37, 0), (1680, 1050, 24, 0)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
            for size in CockpitSize.allCases {
                for closed in [false, true] {
                    let value = try placed(width: width, height: height, bar: bar, macDock: dock, closed: closed, size: size)
                    assertHoldsThePage(value, "\(Int(width))x\(Int(height)) Dock \(Int(dock)) \(size.rawValue) closed \(closed)")
                    XCTAssertEqual(value.frame.maxY, height - bar - 10)
                    XCTAssertGreaterThanOrEqual(bodyBottom(value), dock - 1e-9, "the body is above the Dock; only the flame hangs over it")
                }
            }
        }
        // Fractional icon positions still give a whole frame, the left shoulder under the icon to within half a point.
        let odd = try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 0, y: 0, width: 1440, height: 876), anchor: .init(x: 700.3, y: 876, width: 28, height: 24), shutterClosed: false, size: .percent85))
        assertHoldsThePage(odd, "fractional icon"); XCTAssertEqual(odd.shoulder.x, 714.3, accuracy: 0.5)
    }
    /// G3-39: the menu bar is excluded from `usable` once, and a step is taken when its root really fits.
    func testG3_39ProfileFollowsTheRealFitOnLaptopScreens() throws {
        // 13-inch Air without a notch at its default size: 876 pt usable, the full canvas needs 1033 + 10. D51: scaled full.
        XCTAssertEqual(try placed(width: 1440, height: 900, bar: 24).profile, .full)
        // The same Air at "More Space".
        XCTAssertEqual(try placed(width: 1680, height: 1050, bar: 24).profile, .full)
        // 13-inch notched Air: 919 pt usable, 909 under the 10 pt gap (CKP-SHELL-33).
        let notched = try placed(width: 1470, height: 956, bar: 37, size: .percent100)
        XCTAssertEqual(notched.profile, .full); XCTAssertEqual(notched.scale, 909 / 951, accuracy: 1e-9)
        XCTAssertEqual(notched.frame.maxY, 909, accuracy: 1e-9); XCTAssertEqual(bodyBottom(notched), 0, accuracy: 1e-6, "D500: the body's bottom on the screen's bottom edge")
        XCTAssertLessThan(notched.frame.minY, 0, "the flame-only part hangs below"); XCTAssertGreaterThanOrEqual(notched.frame.minY, -notched.hullBottomInset)
        XCTAssertEqual(try placed(width: 1470, height: 956, bar: 37, macDock: 70).profile, .full)
    }
    /// CKP-SHELL-07 / owner D51, D60: every MacBook Air shows the full cockpit with its base flames at the default
    /// 85 %, or smaller when the room below the menu bar icon is too short. The macOS Dock at the bottom is about
    /// 70 pt at its default size. Each case also states what 100 % would fit to.
    func testD51EveryAirShowsTheFullCockpitWithItsFlames() throws {
        let cases: [(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
            // width, height, menu bar, Dock, default scale, largest fit = (usable - 10) / (905 root + 46 bell row), D500.
            // Auto is the largest fit (no 85 % cap any more): the Airs without the Dock 1440 x 900: 866 pt, 91.1 %; 1470 x 956: 909 pt,
            // 95.6 %; with the Dock 796 pt (83.7 %) and 839 pt (88.2 %).
            (1440, 900, 24, 0, 866 / 951, 866 / 951), (1440, 900, 24, 70, 796 / 951, 796 / 951),
            (1470, 956, 37, 0, 909 / 951, 909 / 951), (1470, 956, 37, 70, 839 / 951, 839 / 951),
            // The largest Dock (128 pt tiles, about 140 pt) on the smallest Air is still full.
            (1440, 900, 24, 140, 726 / 951, 726 / 951),
        ]
        for (width, height, bar, dock, expected, largest) in cases {
            XCTAssertEqual(try placed(width: width, height: height, bar: bar, macDock: dock, size: .percent100).scale, largest, accuracy: 1e-9)
            let value = try placed(width: width, height: height, bar: bar, macDock: dock)
            let label = "\(Int(width))x\(Int(height)), Dock \(Int(dock))"
            XCTAssertEqual(value.profile, .full, label); XCTAssertEqual(value.rootHeight, 905, label)
            XCTAssertEqual(value.scale, expected, accuracy: 1e-9, label)
            XCTAssertGreaterThanOrEqual(value.scale, CockpitShellLayout.minimumScale, label)
            // The window holds the root and the flame reserve, uniformly scaled, on whole points, 10 pt below the bar; the body is above the Dock, the flame may hang over it.
            assertHoldsThePage(value, label)
            XCTAssertEqual(value.frame.maxY, height - bar - 10, accuracy: 1e-9, label)
            XCTAssertGreaterThanOrEqual(bodyBottom(value), dock - 1e-9, label)
            XCTAssertEqual(value.pageSize, CGSize(width: 636, height: 1033), label)
        }
    }
    /// D454 (owner, 2026-11-26): the reserve holds the WHOLE flame and the fit counts it. Attached on a MacBook Air at its
    /// default scaled resolutions (and the larger-text 1280 x 832), with or without the Dock, the hull and the bells are inside
    /// the visible frame, the top edge stays 10 pt under the menu bar and the left shoulder under the icon. D500: only the flame
    /// below the bell row may hang past the bottom edge, the window holds the whole flame.
    /// Expected scales (D454 -> D500): 1470x956 85 -> 95.6 % (Dock: 82.5 -> 88.2 %), 1440x900 85 -> 91.1 % (Dock: 78.3 ->
    /// 83.7 %), 1280x832 77.2 -> 82.5 % (Dock: 70.3 -> 75.2 %).
    func testD454AttachedAirsShowTheHullAndTheWholeFlame() throws {
        // Bound the animated full-thrust box below the widest bell, including the sway of its lower corner.
        let width: CGFloat = 101 * 0.95
        let height = width * 176 / 160 * 1.12
        let sway = width * 1.02 / 2 * sin(CGFloat(1.9) * .pi / 180)
        let flameTip = 4.515 + height + sway
        XCTAssertLessThanOrEqual(flameTip, CockpitShellLayout.baseReserve - 1.5, "the reserve holds the flame with a margin")
        let cases: [(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
            // width, height, menu bar, Dock, scale.
            (1470, 956, 37, 0, 909 / 951), (1470, 956, 37, 70, 839 / 951),
            (1440, 900, 24, 0, 866 / 951), (1440, 900, 24, 70, 796 / 951),
            (1280, 832, 37, 0, 785 / 951), (1280, 832, 37, 70, 715 / 951),
        ]
        for (width, height, bar, dock, expected) in cases {
            for closed in [false, true] {
                let label = "\(Int(width))x\(Int(height)) Dock \(Int(dock)) closed \(closed)"
                let usable = CGRect(x: 0, y: dock, width: width, height: height - bar - dock)
                let icon = CGRect(x: 500, y: height - bar, width: 28, height: bar)
                let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: closed, screenWidth: width), label)
                XCTAssertEqual(value.scale, expected, accuracy: 1e-9, label); XCTAssertFalse(value.forcedClosed, label)
                // The window holds the root and the whole flame reserve; the hull and the bells are inside the visible frame (D500),
                // the flame-only part may hang below its bottom edge.
                XCTAssertEqual(value.pageSize.height, 905 + CockpitShellLayout.baseReserve, label)
                XCTAssertGreaterThanOrEqual(value.frame.minX, usable.minX, label); XCTAssertLessThanOrEqual(value.frame.maxX, usable.maxX, label)
                XCTAssertLessThanOrEqual(value.frame.maxY, usable.maxY, label)
                let rootBottom = value.frame.minY + value.canvasHeight - 905 * value.scale // the web view stands on the window's bottom edge
                XCTAssertGreaterThanOrEqual(rootBottom - CockpitShellLayout.bellRow * value.scale, usable.minY - 1e-9, "\(label): the bells are on screen")
                XCTAssertGreaterThanOrEqual(rootBottom - flameTip * value.scale, value.frame.minY - 1e-9, "\(label): the flame tip is in the window")
                // The attachment rule is unchanged: top edge under the menu bar gap, left shoulder under the icon.
                XCTAssertEqual(value.frame.maxY, height - bar - CockpitShellLayout.menuBarGap, label)
                XCTAssertEqual(value.shoulder.x, icon.midX, accuracy: 0.5, label)
                assertHoldsThePage(value, label)
            }
        }
    }
    /// b8-owner-44: at 100 % and at an auto-size scale a drag, a replayed origin and the landing clamp all let the hull reach the bottom edge.
    func testB8Owner44TheHullReachesTheBottomAt100PercentAndAutoScale() throws {
        let big = CGRect(x: 0, y: 0, width: 2560, height: 1415)
        let air = CGRect(x: 0, y: 70, width: 1470, height: 849)
        for usable in [big, air] {
            let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: .init(x: usable.midX, y: usable.maxY - 25, width: 28, height: 25), shutterClosed: false, screenWidth: usable.width))
            let hang = (CockpitShellLayout.baseReserve * value.scale).rounded(.down)
            XCTAssertEqual(value.hullBottomInset, hang)
            let moved = value.clamping(origin: .init(x: 100, y: -5000), usable: usable)
            // D635: dragged to the bottom, everything but the title strip may hang below the edge (the whole reserve included).
            XCTAssertEqual(moved.minY, usable.minY - value.scaledTitleDragFrame.minY, accuracy: 1e-9, "scale \(value.scale): dragged to the bottom only the strip stays")
            XCTAssertLessThan(moved.minY, usable.minY - hang, "scale \(value.scale): more than the whole reserve hangs")
            let replayed = try XCTUnwrap(CockpitScreenSelection.replayFrame(origin: .init(x: 100, y: usable.minY - hang + 3), size: value.frame.size,
                                                                           screens: [.init(frame: usable, visibleFrame: usable)], bottomOverhang: value.hullBottomInset))
            XCTAssertEqual(replayed.minY, usable.minY - hang + 3, accuracy: 1e-9, "a remembered origin with the hull on screen is kept")
            XCTAssertLessThanOrEqual(value.flameOnlyInset, value.hullBottomInset, "the landing's body rule is never looser")
        }
    }
    /// D454 (superseded by D635 for the drag): a cockpit the user drags to the screen's bottom edge hangs off it until only
    /// the title strip is left on screen; the flame-only strip under the bell row still passes clicks through.
    func testD454DragToTheBottomHangsOnlyTheFlameOffScreen() throws {
        let usable = CGRect(x: 0, y: 70, width: 1470, height: 849)
        let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: .init(x: 1000, y: 919, width: 28, height: 37), shutterClosed: false, screenWidth: 1470))
        // D635 supersedes D454: dragged to the bottom, the title strip (not the hull) rests on the visible frame's bottom edge.
        let moved = value.clamping(origin: .init(x: 200, y: -5000), usable: usable)
        let rootBottom = moved.minY + value.canvasHeight - 905 * value.scale
        // b8-owner-44 (G3-159): the hull's bottom reaches the visible frame's bottom; the bell row and the flame hang below it.
        // D635 supersedes b8-owner-44 for the drag: only the title strip has to stay on screen, so the hull hangs below too.
        XCTAssertEqual(moved.minY + value.scaledTitleDragFrame.minY, usable.minY, accuracy: 1e-9, "the title strip's bottom on the visible frame's bottom edge")
        XCTAssertLessThan(rootBottom, usable.minY, "the hull itself may hang below the edge")
        XCTAssertLessThan(moved.minY, usable.minY, "the flame runs off the bottom")
        XCTAssertEqual(moved.size, value.frame.size)
        // The pass-through strip: the reserve below the 46 px bell row, on whole points, never into a bell.
        let strip = value.passThroughHeight
        XCTAssertEqual(strip, (value.canvasHeight - (905 + 46) * value.scale).rounded(.down))
        XCTAssertGreaterThan(strip, 50, "about 66 px of flame-only reserve at 88 %")
        let f = value.frame
        XCTAssertTrue(CockpitShellLayout.passesThrough(.init(x: f.midX, y: f.minY), frame: f, height: strip))
        XCTAssertTrue(CockpitShellLayout.passesThrough(.init(x: f.minX, y: f.minY + strip - 0.5), frame: f, height: strip))
        XCTAssertFalse(CockpitShellLayout.passesThrough(.init(x: f.midX, y: f.minY + strip), frame: f, height: strip), "the bell row is not")
        XCTAssertFalse(CockpitShellLayout.passesThrough(.init(x: f.maxX, y: f.minY + 1), frame: f, height: strip), "outside the window is not")
        XCTAssertFalse(CockpitShellLayout.passesThrough(.init(x: f.midX, y: f.minY + 1), frame: f, height: 0))
    }
    /// D51: closing the shutter keeps the open root's scale, so the strip and canopy never jump in size.
    func testD51ShutterKeepsTheScale() throws {
        let open = try placed(width: 1470, height: 956, bar: 37, macDock: 70)
        let closed = try placed(width: 1470, height: 956, bar: 37, macDock: 70, closed: true)
        XCTAssertEqual(closed.profile, .full); XCTAssertEqual(closed.rootHeight, 691)
        XCTAssertEqual(closed.scale, open.scale); XCTAssertEqual(closed.frame.width, open.frame.width)
        XCTAssertEqual(closed.frame.maxY, open.frame.maxY)
        assertHoldsThePage(closed, "closed")
    }
    /// D51 / D500: a scaled cockpit is the full page at one uniform WebKit page zoom (drawn at its final size, not a
    /// scaled bitmap), and its title strip follows the same scale. The geometry half of the check that drove the removed
    /// cockpit page (#2524); it needs no page.
    @MainActor func testD51ScaledFullCockpitKeepsCrispTextAndHitTargets() throws {
        let cases: [(String, CGRect, CockpitSize, CGFloat)] = [
            ("1470x956, Dock at the bottom (Auto, capped by the room)", CGRect(x: 0, y: 70, width: 1470, height: 849), .standard, 839 / 951),
            ("lowest full scale", CGRect(x: 0, y: 0, width: 1440, height: 720), .standard, (720 - CockpitShellLayout.menuBarGap) / 951),
            ("80 % chosen", CGRect(x: 0, y: 0, width: 1680, height: 1026), .percent80, 0.8),
        ]
        for (name, usable, size, expected) in cases {
            let value = try XCTUnwrap(CockpitShellLayout.fit(usable: usable,
                anchor: CGRect(x: usable.maxX - 340, y: usable.maxY, width: 28, height: 24), shutterClosed: false, size: size))
            XCTAssertEqual(value.scale, expected, accuracy: 1e-6, name)
            XCTAssertEqual(value.shellState(attached: true).tier, .tall, "\(name): the full cockpit, never the short one")
            XCTAssertEqual(value.rootHeight, 905, "\(name): the full root")
            XCTAssertEqual(value.frame.width, 636 * value.scale, accuracy: 1, name)
            XCTAssertEqual(value.frame.height, (905 + CockpitShellLayout.baseReserve) * value.scale, accuracy: 1, name)
            XCTAssertEqual(value.frame.maxY, usable.maxY - CockpitShellLayout.menuBarGap, accuracy: 1e-6, name)
            XCTAssertGreaterThanOrEqual(bodyBottom(value), usable.minY - 1e-6, name)
            var webFrame: CGRect?, webZoom: CGFloat?
            CockpitWindowLayout.Mount.web { frame, zoom in
                webFrame = frame
                webZoom = zoom
            }.place(value)
            let web = try XCTUnwrap(webFrame)
            XCTAssertEqual(try XCTUnwrap(webZoom), value.scale, accuracy: 1e-9, "\(name): the page is zoomed, not stretched")
            XCTAssertEqual(web.width, value.frame.width, accuracy: 1, name)
            let strip = value.scaledTitleDragFrame
            XCTAssertEqual(strip.width, value.titleDragFrame.width * value.scale, accuracy: 1, "\(name): the drag strip scales")
            XCTAssertTrue(web.contains(strip), "\(name): the drag strip lies on the page")
        }
    }
    /// G3-108 (owner, build 14e): the shutter never rescales and never moves the body inside the window. The page
    /// canvas, the web view and the strip's window place (from the bottom edge) are the same open or closed.
    /// Attached (D88 / CKP-SHELL-07: the window hangs 6 pt below the menu bar icon) the top edge stays and the body
    /// rises by the porthole band; the detached placement (bottom edge kept) is the controller's, covered by
    /// CockpitShutterMotionTests.
    func testG3_108ShutterKeepsTheBodyAndTheScale() throws {
        for (width, height, bar, dock) in [(1470, 956, 37, 70), (1440, 900, 24, 0), (1680, 1050, 24, 0)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
            for size in CockpitSize.allCases {
                let open = try placed(width: width, height: height, bar: bar, macDock: dock, size: size)
                let closed = try placed(width: width, height: height, bar: bar, macDock: dock, closed: true, size: size)
                let label = "\(Int(width))x\(Int(height)) \(size.rawValue)"
                XCTAssertEqual(closed.scale, open.scale, label)
                XCTAssertEqual(closed.pageSize, open.pageSize, label); XCTAssertEqual(closed.webFrame, open.webFrame, label)
                XCTAssertEqual(closed.scaledTitleDragFrame, open.scaledTitleDragFrame, "\(label): the strip keeps its place over the bottom edge")
                XCTAssertEqual(closed.frame.maxY, open.frame.maxY, "\(label): attached, the top edge stays under the icon")
                XCTAssertEqual(closed.frame.minY - open.frame.minY, closed.portholeHeight, "\(label): the body rises by the porthole band")
                XCTAssertEqual(closed.portholeHeight, (228 * open.scale).rounded(.down), label)
                XCTAssertEqual(open.portholeHeight, 0, label)
            }
        }
        // D444: a short display (formerly the short version) keeps the same body behaviour at its smaller scale.
        let shortOpen = try fit(700), shortClosed = try fit(700, closed: true)
        XCTAssertEqual(shortOpen.profile, .full)
        XCTAssertEqual(shortClosed.webFrame, shortOpen.webFrame)
        XCTAssertEqual(shortClosed.portholeHeight, (228 * shortOpen.scale).rounded(.down))
        XCTAssertEqual(shortClosed.scaledTitleDragFrame, shortOpen.scaledTitleDragFrame)
    }
    /// D51/D60 Settings "Full Panel size" 80 / 85 (default) / 90 / 100 %: drawn at that size when it fits, otherwise
    /// smaller to fit the screen.
    func testD60SizesFitOrShrinkToTheScreen() throws {
        XCTAssertEqual(CockpitSize.standard, .automatic)
        // 1680 x 1050: 1016 pt under the 10 pt gap; every size fits the 951 pt body (D500), so each draws as chosen.
        for size in CockpitSize.allCases {
            let value = try placed(width: 1680, height: 1050, bar: 24, size: size)
            let wanted = size.scale(screenWidth: 1680), fits = wanted * 951 <= 1016
            XCTAssertEqual(value.scale, fits ? wanted : 1016 / 951, accuracy: 1e-9); XCTAssertEqual(value.sizeFellBack, !fits); XCTAssertEqual(value.profile, .full)
            XCTAssertEqual(value.frame.maxY, 1050 - 24 - 10)
        }
        // 1440x900 with the Dock at the bottom: 796 pt under the 10 pt gap. D500: the 951 pt body fits 80 % (761 pt), not 85 % (808 pt),
        // so 85 / 90 / 100 % draw at 83.7 %.
        for size in [CockpitSize.percent80, .percent85, .percent90, .percent100] {
            let value = try placed(width: 1440, height: 900, bar: 24, macDock: 70, size: size)
            let wanted = size.scale(screenWidth: 1440), fits = wanted * 951 <= 796
            XCTAssertEqual(value.sizeFellBack, !fits); XCTAssertEqual(value.scale, fits ? wanted : 796 / 951, accuracy: 1e-9); XCTAssertEqual(value.profile, .full)
        }
    }
    /// D60 + #713 review: placement uses the final scale (the 85 % default, not only the fit-to-screen scale),
    /// so the window is the 85 % width, its left shoulder under the icon (CKP-SHELL-33), and its right-edge clamp uses that width.
    func testD60PlacementUsesTheFinalScaledWidth() throws {
        let value = try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 0, y: 0, width: 1680, height: 1026),
            anchor: .init(x: 800, y: 1026, width: 28, height: 24), shutterClosed: false, size: .percent85))
        XCTAssertEqual(value.scale, 0.85)
        XCTAssertEqual(value.frame.width, 541, "636 x 85 % on whole points")
        XCTAssertEqual(value.shoulder.x, 814, accuracy: 0.5, "CKP-SHELL-33: the scaled shoulder is under the icon (anchor midX 814)")
        let edge = try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 0, y: 0, width: 1680, height: 1026),
            anchor: .init(x: 1670, y: 1026, width: 28, height: 24), shutterClosed: false, size: .percent85))
        XCTAssertEqual(edge.frame.maxX, 1680, accuracy: 1e-9, "the right-edge clamp uses the scaled width")
        XCTAssertEqual(edge.frame.width, 541)
    }
    /// D500 (owner, 2026-11-30; replaces D66's 85 % laptop cap): Auto is 100 % on every screen width and the fit shrinks it to the
    /// room, judged on the visible frame of the icon's screen (the smallest display's, G3-132).
    func testD500AutoFillsTheRoomOnEveryScreenWidth() throws {
        XCTAssertEqual(CockpitSize.automatic.scale(screenWidth: 1440), 1); XCTAssertEqual(CockpitSize.automatic.scale(screenWidth: 2560), 1)
        // width, height, menu bar, expected Auto scale (every case has room for the 951 pt body, so Auto is 100 %).
        for (width, height, bar, expected) in [(1440, 1050, 24, 1.0), (1470, 1050, 37, 1.0), (1512, 1050, 37, 1.0),
                                               (1728, 1117, 37, 1.0), (2560, 1440, 25, 1.0), (1920, 1080, 25, 1.0)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
            let value = try placed(width: width, height: height, bar: bar)
            XCTAssertEqual(value.scale, expected, "\(Int(width)) pt wide"); XCTAssertEqual(value.profile, .full)
        }
        // Real Air screens: the room-bound scale, smaller still when the Dock is at the bottom on the 13-inch.
        XCTAssertEqual(try placed(width: 1470, height: 956, bar: 37).scale, 909 / 951, accuracy: 1e-9)
        XCTAssertEqual(try placed(width: 1470, height: 956, bar: 37, macDock: 70).scale, 839 / 951, accuracy: 1e-9)
        XCTAssertEqual(try placed(width: 1440, height: 900, bar: 24, macDock: 140).scale, 726 / 951, accuracy: 1e-9)
        // The screen's full width decides, not the width left by a side Dock.
        let side = try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 80, y: 0, width: 1648, height: 1093), anchor: .init(x: 1200, y: 1093, width: 28, height: 24),
                                                        shutterClosed: false, screenWidth: 1728))
        XCTAssertEqual(side.scale, 1)
        let air = try XCTUnwrap(CockpitShellLayout.fit(usable: .init(x: 70, y: 0, width: 1400, height: 919), anchor: .init(x: 1000, y: 919, width: 28, height: 24),
                                                       shutterClosed: false, screenWidth: 1470))
        XCTAssertEqual(air.scale, 909 / 951, accuracy: 1e-9)
        // Switching screens: the same Auto choice gives the room-bound 95.6 % on the Air and 100 % on an external display.
        let onAir = try placed(width: 1470, height: 956, bar: 37), onExternal = try placed(width: 2560, height: 1440, bar: 25)
        XCTAssertEqual(onAir.frame.width, 608); XCTAssertEqual(onExternal.frame.width, 636)
        // Manual choices stay fixed across screens.
        XCTAssertEqual(try placed(width: 2560, height: 1440, bar: 25, size: .percent85).scale, 0.85)
        XCTAssertEqual(try placed(width: 1470, height: 1100, bar: 37, size: .percent100).scale, 1)
    }
    /// b8-owner-13 (owner 11-30, build 7) and D500: "the cockpit opens at 85 %, text is small, 100 % fits on my MacBook Air M5".
    /// The scale per screen, menu bar 37 pt, Dock hidden or shown (56 pt: the owner's shots), for Auto and for a chosen 100 %. The
    /// room is height - bar - Dock - the 10 pt gap, over the 951 page px body (905 root + the 46 px bell row); the 66 px of flame under
    /// the bells may hang below the visible frame. Auto and a chosen 100 % are the same fit (no laptop cap).
    func testB8Owner13ScalePerScreenForAutoAndAChosenHundredPercent() throws {
        // width, height, Dock, expected scale (Auto and chosen 100 %).
        let table: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [
            (1470, 956, 0, 909 / 951), (1470, 956, 56, 853 / 951),
            (1440, 900, 0, 853 / 951), (1440, 900, 56, 797 / 951),
            (1512, 982, 0, 935 / 951), (1512, 982, 56, 879 / 951),
            (1728, 1117, 0, 1), (1728, 1117, 56, 1),
            (1920, 1080, 0, 1), (1920, 1080, 56, 1),
        ]
        for (width, height, dock, expected) in table {
            let label = "\(Int(width))x\(Int(height)) Dock \(Int(dock))"
            let automatic = try placed(width: width, height: height, bar: 37, macDock: dock)
            let chosen = try placed(width: width, height: height, bar: 37, macDock: dock, size: .percent100)
            XCTAssertEqual(automatic.scale, expected, accuracy: 1e-9, label)
            XCTAssertEqual(chosen.scale, expected, accuracy: 1e-9, label)
            XCTAssertEqual(chosen.sizeFellBack, expected < 1, label)
            for value in [automatic, chosen] {
                XCTAssertEqual(value.frame.maxY, height - 37 - 10, label)
                // The hull and the bells are inside the visible frame; only the flame may hang below it.
                XCTAssertGreaterThanOrEqual(bodyBottom(value), dock - 1e-9, "\(label): body above the Dock")
                XCTAssertGreaterThanOrEqual(value.frame.minY, dock - value.hullBottomInset - 1e-9, "\(label): only the flame hangs")
                assertHoldsThePage(value, label)
            }
        }
        XCTAssertEqual(CockpitShellLayout.openRoot + CockpitShellLayout.baseReserve, 1033)
        XCTAssertEqual(CockpitShellLayout.fitBody, 951)
    }
    /// b8-owner-13 follow-up: the size really drawn for a chosen size (what Settings shows beside the choice) and the diagnostics
    /// line, on the owner's 13-inch Air at its default and at a scaled resolution (1710x1112), with and without the Dock.
    func testB8Owner13ActualSizeAndDiagnosticsLine() throws {
        func screen(_ width: CGFloat, _ height: CGFloat, bar: CGFloat, dock: CGFloat) -> CockpitScreen {
            CockpitScreen(frame: CGRect(x: 0, y: 0, width: width, height: height), visibleFrame: CGRect(x: 0, y: dock, width: width, height: height - bar - dock))
        }
        let air = [screen(1470, 956, bar: 37, dock: 0)], airDock = [screen(1470, 956, bar: 37, dock: 70)], scaled = [screen(1710, 1112, bar: 37, dock: 0)]
        XCTAssertEqual(CockpitShellLayout.actualPercent(size: .percent100, screens: air), 96, "909 / 951")
        XCTAssertEqual(CockpitShellLayout.actualPercent(size: .automatic, screens: air), 96)
        XCTAssertEqual(CockpitShellLayout.actualPercent(size: .percent90, screens: air), 90, "a size that fits is drawn as chosen")
        XCTAssertEqual(CockpitShellLayout.actualPercent(size: .percent100, screens: airDock), 88, "839 / 951")
        XCTAssertEqual(CockpitShellLayout.actualPercent(size: .percent100, screens: scaled), 100, "1075 pt of room holds the body")
        XCTAssertNil(CockpitShellLayout.actualPercent(size: .percent100, screens: []))
        // Settings and the real fit agree.
        for (set, size) in [(air, CockpitSize.percent100), (airDock, .automatic), (scaled, .percent85)] {
            let basis = try XCTUnwrap(CockpitSizeBasis(screens: set)), usable = set[0].visibleFrame
            let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: CockpitShellLayout.hiddenIconAnchor(usable: usable), shutterClosed: false,
                                                          size: size, screenWidth: set[0].frame.width, basis: basis))
            XCTAssertEqual(fit.scale, CockpitShellLayout.actualScale(size: size, basis: basis), accuracy: 1e-9)
        }
        XCTAssertEqual(CockpitShellLayout.diagnosticLine(size: .percent100, screens: air), "visible 1470x919 chosen 100 actual 96")
        XCTAssertEqual(CockpitShellLayout.diagnosticLine(size: .automatic, screens: scaled), "visible 1710x1075 chosen auto actual 100")
        XCTAssertNil(CockpitShellLayout.diagnosticLine(size: .automatic, screens: []))
    }
    /// D51: the drag region scales with the page so it stays on the strip at every size.
    func testD51DragRegionScalesWithThePage() throws {
        let value = try placed(width: 1440, height: 900, bar: 24, macDock: 70)
        // The page is top-anchored in the whole-point web view, so the region keeps its scaled distance from the top.
        XCTAssertEqual(value.canvasHeight - value.scaledTitleDragFrame.maxY, (value.pageSize.height - value.titleDragFrame.maxY) * value.scale, accuracy: 1e-9)
        XCTAssertEqual(value.scaledTitleDragFrame.width, 190 * value.scale, accuracy: 1e-9)
        XCTAssertLessThanOrEqual(value.scaledTitleDragFrame.maxY, value.frame.height)
    }
    /// G3-43 / CKP-SHELL-04: the drag region sits on the strip, not on the canopy, in every shape.
    func testG3_43TitleDragFrameFollowsTheStrip() throws {
        // G3-108: the closed page keeps the strip at its open place on the open canvas.
        for (height, closed, stripTop) in [(1000, false, 253), (1000, true, 253), (680, false, 253), (680, true, 253), (400, false, 253)] as [(CGFloat, Bool, CGFloat)] {
            let value = try fit(height, closed: closed), canvas = value.pageSize.height
            XCTAssertEqual(canvas - value.titleDragFrame.maxY, stripTop - 3, "top of the strip keys")
            XCTAssertEqual(value.titleDragFrame.height, 32)
            XCTAssertLessThanOrEqual(value.titleDragFrame.maxX, 214, "ALERT keeps its input (WP-10: page x 214)")
        }
    }
    func testShortAndNarrowDisplaysScaleTheWholeRootIncludingBaseReserve() throws {
        let value = try fit(450, width: 400)
        XCTAssertTrue(value.shutterClosed); XCTAssertTrue(value.forcedClosed)
        XCTAssertEqual(value.rootHeight, 691); XCTAssertEqual(value.scale, 0.5)
        XCTAssertEqual(value.frame.width / 636, value.canvasHeight / 1033, accuracy: 0.002, "uniform, up to the whole-point rounding")
        XCTAssertLessThanOrEqual(value.frame.height, 440, "the closed window fits the room")
        assertHoldsThePage(value, "short and narrow")
        XCTAssertGreaterThanOrEqual(value.frame.minY, 50)
        XCTAssertLessThanOrEqual(value.frame.maxX, 500)
        XCTAssertEqual(value.frame.maxY, 490, accuracy: 0.001)
        // Narrower than the floor's width (318 pt): the width bounds the scale, the layout stays full.
        let narrow = try fit(900, width: 300)
        XCTAssertEqual(narrow.profile, .full); XCTAssertTrue(narrow.forcedClosed); XCTAssertEqual(narrow.scale, 300 / 636, accuracy: 1e-9)
    }
    func testDetachedPositionClampsCompleteSilhouetteOnDisplayChange() throws {
        let value = try fit(680)
        let moved = value.clamping(origin: .init(x: -500, y: 9000), usable: .init(x: 100, y: 50, width: 1400, height: 800))
        // D635: the left edge may go as far as the title strip's last 40 pt allow; the top edge stops at the visible frame's top.
        XCTAssertEqual(moved.minX, 100 + 40 - value.scaledTitleDragFrame.maxX, accuracy: 1e-9)
        XCTAssertEqual(moved.maxY, 850)
        XCTAssertEqual(moved.size, value.frame.size)
    }
    @MainActor func testSessionRemembersAtMostEightArrangementsAcrossPageReplacement() {
        let session = CockpitShellSession(); session.detached = true; session.shutterClosed = true
        for index in 0..<9 { session.remember(.init(x: index, y: index), arrangement: String(index)) }
        XCTAssertNil(session.origin(for: "0")); XCTAssertEqual(session.origin(for: "8"), .init(x: 8, y: 8))
        XCTAssertTrue(session.detached); XCTAssertTrue(session.shutterClosed)
    }
    func testInvalidPlacementCannotAdmitAFrame() {
        let anchor = CGRect(x:700,y:1000,width:20,height:22)
        for usable in [CGRect.zero,CGRect.null,CGRect.infinite] {
            XCTAssertNil(CockpitShellLayout.fit(usable:usable,anchor:anchor,shutterClosed:false),"Invalid usable area: null=\(usable.isNull), infinite=\(usable.isInfinite), empty=\(usable.isEmpty)")
        }
        XCTAssertNil(CockpitShellLayout.fit(usable:.init(x:0,y:0,width:1400,height:1000),anchor:.init(x:CGFloat.nan,y:1000,width:20,height:22),shutterClosed:false))
    }
    func testAttachedAnchorClampsBothEdgesOfAnOffOriginDisplay() throws {
        let usable = CGRect(x:-1440,y:100,width:1440,height:1000)
        let left = try XCTUnwrap(CockpitShellLayout.fit(usable:usable,anchor:.init(x:-3000,y:1100,width:20,height:22),shutterClosed:false))
        let right = try XCTUnwrap(CockpitShellLayout.fit(usable:usable,anchor:.init(x:2000,y:1100,width:20,height:22),shutterClosed:false))
        XCTAssertEqual(left.frame.minX,-1440)
        XCTAssertEqual(right.frame.maxX,0)
        XCTAssertEqual(left.frame.maxY,1090)
        XCTAssertEqual(right.frame.size,left.frame.size)
    }
    /// CKP-SHELL-33 (D158/D178, supersedes D88's centring): the icon sits above the left canopy shoulder, the cockpit
    /// 10 pt below the menu bar, and it shifts only as far as a screen edge needs.
    func testD88OpensCentredUnderTheIcon() throws {
        let usable = CGRect(x: 0, y: 0, width: 1440, height: 1100)
        func placed(_ iconX: CGFloat) throws -> CGRect {
            try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: .init(x: iconX, y: 1100, width: 28, height: 24), shutterClosed: false, size: .percent100)).frame
        }
        let roomy = try placed(700)
        XCTAssertEqual(roomy.minX + CockpitShellLayout.shoulderX, 714, "the left shoulder is under the icon's centre")
        XCTAssertEqual(roomy.maxY, 1090, "below the menu bar, 10 pt gap")
        let tight = try placed(1300)
        XCTAssertEqual(tight.maxX, 1440, "near the right edge it shifts left only to stay on screen")
        XCTAssertEqual(tight.minX, 1440 - 636)
        XCTAssertEqual(try placed(20).minX, 0, "near the left edge it shifts right only to stay on screen")
        XCTAssertEqual(try placed(864 - 14).minX, 864 - CockpitShellLayout.shoulderX, "the last icon centre that needs no shift")
        XCTAssertEqual(try placed(864 - 14).maxX, 1440)
        let hidden = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: CockpitShellLayout.hiddenIconAnchor(usable: usable), shutterClosed: false, size: .percent100)).frame
        XCTAssertEqual(hidden.maxX, 1440, "a hidden icon opens the cockpit at the top-right")
        XCTAssertEqual(hidden.maxY, 1090, "10 pt below the menu bar")
    }
    /// D378 (owner, 11-21): a status item that is not visible anchors the attached cockpit just below the notch's RIGHT
    /// edge, the rack's left side on that edge; without a notch, where a notch edge would be (100 pt right of centre).
    @MainActor func testAnInvisibleStatusItemAnchorsAtTheNotchsRightEdgeOrWhereItWouldBe() throws {
        let frame = CGRect(x: 0, y: 0, width: 1512, height: 982), usable = CGRect(x: 0, y: 0, width: 1512, height: 945)
        let notch = CockpitShellLayout.menuBarEdgeAnchor(screen: CockpitScreen(frame: frame, visibleFrame: usable, notchRightEdge: 851))
        XCTAssertEqual(notch, CGRect(x: 851, y: 945, width: CockpitDockingBoom.edgeAnchorWidth, height: 37), "right of the camera housing, the menu bar's height")
        // #1207 round 3: the edge anchor is as wide as the clamp-only boom, so the boom drawn there has that one width with
        // the shutter open or closed and its left side stays on the edge.
        XCTAssertEqual(CockpitDockingBoom.edgeAnchorWidth, 42)
        let rack = CockpitLaunchRack.frame(icon: notch, width: notch.width)
        XCTAssertEqual(rack.width, 42)
        XCTAssertEqual(rack.minX, 851, "the boom's left side on the edge")
        let plain = CockpitShellLayout.menuBarEdgeAnchor(screen: CockpitScreen(frame: frame, visibleFrame: usable))
        XCTAssertEqual(plain.minX, 756 + 100, "no notch: the nominal notch edge right of the menu bar's centre")
        XCTAssertEqual(plain.minY, usable.maxY)
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: notch, shutterClosed: false, size: .percent100))
        XCTAssertEqual(fit.shoulder.x, notch.midX, accuracy: 0.5, "the left shoulder sits under the rack hanging there")
        XCTAssertGreaterThan(fit.frame.minX, 851 - CockpitShellLayout.shoulderX - 1, "not at the top-right corner (G3-46)")
        // The rack hangs from the anchor: with the edge width it starts at the notch edge; the bare call is the fixed
        // visible width (D538) centred on the anchor. Both hang from the menu bar's edge down.
        let bare = CockpitLaunchRack.frame(icon: notch)
        XCTAssertEqual(bare.midX, notch.midX, accuracy: 0.5)
        XCTAssertEqual(bare.maxY, usable.maxY); XCTAssertEqual(rack.maxY, usable.maxY)
    }
    /// Owner question 11-22 (menubar-right-edge-check): a status item at the far right of a 13-inch MacBook Air menu bar
    /// (1470 x 956 pt, 37 pt notched menu bar, 70 pt Dock, Auto = 85 % capped to 82.5 % by the whole flame, D454). NSPopover-style: the rack stays under the icon,
    /// the cockpit slides left only as far as the screen edge needs, and the icon's rack still lands on the hull (the
    /// page's 8 px transparent margin keeps the visible hull inside the screen edge). No detach.
    @MainActor func testAFarRightIconOnA1470PointScreenClampsTheCockpitAndKeepsTheRackAttached() throws {
        let width: CGFloat = 1470, bar: CGFloat = 37, dock: CGFloat = 70
        let usable = CGRect(x: 0, y: dock, width: width, height: 956 - bar - dock)
        let hullMargin: CGFloat = 8 // page px between the 636 px canvas edge and the hull (see `shoulderX`)
        // A realistic rightmost third-party item (left of Control Center and the clock) and the extreme: flush right.
        for iconX in [1300, width - 28] as [CGFloat] {
            for closed in [false, true] {
                let icon = CGRect(x: iconX, y: usable.maxY, width: 28, height: bar)
                let label = "icon at \(iconX), closed \(closed)"
                let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: closed, screenWidth: width), label)
                XCTAssertEqual(fit.profile, .full, label); XCTAssertEqual(fit.scale, 839 / 951, accuracy: 1e-9, label)
                XCTAssertEqual(fit.frame.width, 562, label)
                // Clamped: flush with the screen's right edge, never past it, 10 pt below the menu bar, still attached.
                XCTAssertEqual(fit.frame.maxX, width, "\(label): slides left just enough to stay on screen")
                XCTAssertEqual(fit.frame.minX, width - 562, label)
                XCTAssertGreaterThanOrEqual(fit.frame.minX, usable.minX, label)
                XCTAssertEqual(fit.frame.maxY, usable.maxY - CockpitShellLayout.menuBarGap, "\(label): attached, under the menu bar")
                XCTAssertLessThan(fit.shoulder.x, icon.midX, "\(label): the cockpit slid left of the icon (the shoulder no longer under it)")
                // The rack (the tower) stays centred under the icon, hanging from the menu bar's edge.
                let rack = CockpitLaunchRack.frame(icon: icon)
                XCTAssertEqual(rack.midX, icon.midX, accuracy: 0.5, "\(label): the rack stays under the icon")
                XCTAssertEqual(rack.maxY, usable.maxY, "\(label): the rack hangs from the menu bar")
                // ...and lands on the hull: its centre over the visible hull, its foot below the rack's mask line.
                let hull = (fit.frame.minX + hullMargin * fit.scale)...(fit.frame.maxX - hullMargin * fit.scale)
                XCTAssertTrue(hull.contains(rack.midX), "\(label): the rack centre \(rack.midX) is over the hull \(hull)")
                XCTAssertLessThanOrEqual(rack.minY, fit.frame.maxY - fit.rackMaskDrop, "\(label): the rack reaches the hull line, no gap")
            }
        }
    }
    @MainActor func testUpdatingOneArrangementDoesNotConsumeExtraMemorySlots() {
        let session = CockpitShellSession()
        for index in 0..<12 { session.remember(.init(x:index,y:index),arrangement:"same") }
        for index in 0..<7 { session.remember(.init(x:index,y:index),arrangement:"other-\(index)") }
        XCTAssertEqual(session.origin(for:"same"),.init(x:11,y:11))
        XCTAssertEqual(session.origin(for:"other-0"),.zero)
    }
    func testPinnedLegacyPageIsRejectedBeforeQueryAuthority() throws {
        let state = CockpitBridgeState(context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
        let load = try state.load(.init(theme: .night, locale: .en, profile: .full, reduceMotion: true), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var ack = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        ack["shell"] = nil; ack["appearance"] = nil; ack["redBelow"] = nil; ack["yellowBelow"] = nil; ack["showUsedPercent"] = nil; ack["showAllModels"] = nil; ack["type"] = "ready"; ack["sequence"] = "1"
        XCTAssertThrowsError(try state.accept(String(decoding: JSONSerialization.data(withJSONObject: ack), as: UTF8.self), source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle")))
        XCTAssertFalse(state.supportsAppearance)
        XCTAssertNil(state.queryTicket)
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .zhCN, profile: .full)))
    }
    func testAppearanceUpdatePreservesPageContextAndRejectsAfterPrivacyBarrier() throws {
        let state = CockpitBridgeState(context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
        let load = try state.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var ack = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        let initialAppearance = try XCTUnwrap(ack["appearance"] as? [String: Any])
        XCTAssertEqual(Set(initialAppearance.keys), ["theme", "locale", "reduceMotion", "reduceTransparency", "showProjectNames"], "v2 load appearance excludes shell/profile state")
        ack["shell"] = nil; ack["appearance"] = nil; ack["redBelow"] = nil; ack["yellowBelow"] = nil; ack["showUsedPercent"] = nil; ack["showAllModels"] = nil; ack["type"] = "ready"; ack["sequence"] = "1"; ack["appearanceVersion"] = 2; ack["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: ack), as: UTF8.self)
        _ = try state.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
        XCTAssertTrue(state.supportsAppearance)
        let ticket = state.queryTicket
        let update = try state.setAppearance(.init(theme: .night, locale: .zhCN, profile: .full, reduceMotion: true, shutterClosed: true))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
        let appearance = object
        XCTAssertEqual(object["type"] as? String, "appearance")
        XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
        XCTAssertEqual(appearance["reduceMotion"] as? Bool, true)
        XCTAssertEqual(appearance["reduceTransparency"] as? Bool, false)
        let shellRaw = try state.setShell(.init(closed: true, attached: false, forcedClosed: true, tier: .tall))
        let shell = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(shellRaw.utf8)) as? [String: Any])
        XCTAssertEqual(shell["profile"] as? String, "closed")
        XCTAssertEqual(shell["tier"] as? String, "tall", "D444: the wire keeps one tier")
        XCTAssertEqual(shell["attached"] as? Bool, false)
        XCTAssertEqual(shell["forcedClosed"] as? Bool, true)
        XCTAssertEqual(ticket, state.queryTicket)
        _ = try state.clear()
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .en, profile: .full)))
        state.dispose()
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .en, profile: .full)))
    }
    /// b7-owner-15 (owner 11-29): with the cockpit open the boom stopped in mid-air, its lower part and hook cut off. The
    /// rack's mask was a rectangle under the shoulder line across the whole window, but left of the shoulder the canopy
    /// frame falls away in a wide rounded corner, so the mask hid the hook over empty space. The boom is hidden only where
    /// the cockpit is drawn: never above the canopy frame's edge, and no column of the boom at rest is cut above it.
    @MainActor func testB7Owner15TheRackIsHiddenOnlyUnderTheCanopyFrameNeverOverEmptySpace() throws {
        let usable = CGRect(x: 0, y: 0, width: 1470, height: 919)
        let icon = CGRect(x: 760, y: 919, width: 46, height: 37)
        for size in [CockpitSize.percent80, .percent85, .percent100] {
            let open = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: false, size: size, screenWidth: 1470))
            let closed = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: icon, shutterClosed: true, size: size, screenWidth: 1470))
            let s = open.scale, h = open.frame.height, line = open.rackMaskDrop, label = "\(size)"
            // Right of the shoulder the frame is above the line: the line hides the boom there, as before.
            for x in stride(from: 64 as CGFloat, through: 636, by: 4) {
                XCTAssertEqual(open.rackMaskDepth(atPageX: x, windowHeight: h), line, accuracy: 1e-6, label)
            }
            // Left of it the hidden region starts at the frame's edge, never above it and never above the line.
            var last = CGFloat.infinity
            for x in stride(from: 8 as CGFloat, through: 64, by: 1) {
                let depth = open.rackMaskDepth(atPageX: x, windowHeight: h)
                XCTAssertGreaterThanOrEqual(depth, line - 1e-9, label)
                XCTAssertGreaterThanOrEqual(depth, CockpitShellLayout.hullEdgeDepth(atPageX: x) * s - 1e-9, "\(label) x \(x): not above the frame")
                XCTAssertLessThanOrEqual(depth, last + 1e-9, "\(label): the corner rises toward the shoulder"); last = depth
            }
            XCTAssertEqual(open.rackMaskDepth(atPageX: 36, windowHeight: h), 61 * s, accuracy: 1e-6, label)
            XCTAssertGreaterThan(open.rackMaskDepth(atPageX: 36, windowHeight: h), line + 20 * s, "\(label): well below the flat line")
            XCTAssertEqual(open.rackMaskDepth(atPageX: 4, windowHeight: h), h, "\(label): the page margin hides nothing")
            // Closed: the cap's flat first row across the slab (#1328, b7-owner-16).
            for x in stride(from: 8 as CGFloat, through: 628, by: 4) {
                XCTAssertEqual(closed.rackMaskDepth(atPageX: x, windowHeight: closed.frame.height), CockpitShellLayout.closedCapInset * closed.scale,
                               accuracy: 1e-6, label)
            }
            // The outline the rack clips with: its top edge is this depth across the window.
            let outline = open.rackHiddenOutline(frame: open.frame)
            XCTAssertEqual(outline.first?.y, open.frame.minY); XCTAssertEqual(outline.last, CGPoint(x: open.frame.maxX, y: open.frame.minY))
            XCTAssertEqual(outline[outline.count - 2].y, open.frame.maxY - line, accuracy: 1e-6)
            XCTAssertEqual(outline.count, CockpitShellLayout.openHullEdge.count + 3)
            for (point, sample) in zip(outline.dropFirst(), CockpitShellLayout.openHullEdge) {
                XCTAssertEqual(point.x, open.frame.minX + sample.x * s, accuracy: 1e-6)
                XCTAssertEqual(point.y, open.frame.maxY - open.rackMaskDepth(atPageX: sample.x, windowHeight: h), accuracy: 1e-6)
            }
            // The boom at rest under the icon (y down from the menu bar): no column is hidden above the canopy frame, so
            // where the frame is below the boom's lowest point the column is drawn whole, hook included.
            let below = icon.minY - open.frame.maxY, boomLine = icon.minY - open.shoulder.y
            for width in [CGFloat(24), CockpitDockingBoom.visibleWidth, 46, 62, 96] {
                let panel = CockpitLaunchRack.frame(icon: icon, width: width)
                let pose = CockpitDockingBoom.pose(width: width, line: boomLine, slide: 1, closure: 1, lugShown: true)
                var whole = 0
                for column in stride(from: panel.minX + 0.5, to: panel.maxX, by: 1) {
                    let pageX = (column - open.frame.minX) / s
                    guard pageX >= 8 else { continue }
                    let hiddenFrom = below + open.rackMaskDepth(atPageX: pageX, windowHeight: h)
                    let frameEdge = below + CockpitShellLayout.hullEdgeDepth(atPageX: pageX) * s
                    XCTAssertGreaterThanOrEqual(hiddenFrom, min(frameEdge, below + line) - 1e-9, "\(label) \(width) pt: never hidden above the frame")
                    if frameEdge > pose.boom.maxY { XCTAssertGreaterThanOrEqual(hiddenFrom, pose.boom.maxY); whole += 1 }
                }
                XCTAssertGreaterThan(whole, 0, "\(label) \(width) pt: left of the shoulder the hook hangs whole over empty space")
            }
        }
    }
}
