// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2859 design review: the collapsed TE strip's finish, slot, monochrome marks and spoken words.
@MainActor final class DockTEStripTests: XCTestCase {
    private let marks: [DockTEStrip.Mark] = [
        .init(subscriptionID: "a", name: "Codex", kind: .runsOut, cell: 0.2...0.4),
        .init(subscriptionID: "b", name: "Claude", kind: .usedUp, cell: 0.4...0.6),
        .init(subscriptionID: "c", name: "ZCode", kind: .unreadable, cell: 0.6...0.8),
    ]

    private func strip(dark: Bool, edge: DockEdge = .right, marked: Bool = false, unread: Int = 0) throws -> DockSliverView {
        let view = DockSliverView(frame: .zero)
        try view.apply(image: nil, logicalSize: edge.isHorizontal ? CGSize(width: 120, height: 6) : CGSize(width: 6, height: 120),
                       scale: 2, accessibilityLabel: "strip")
        view.teStrip = DockTEStrip(dark: dark, edge: edge, marks: marked ? marks : [], unread: unread)
        return view
    }

    /// The view's own drawing at four pixels a point: the sRGB context's own RGBA bytes. They are not read through
    /// `NSBitmapImageRep.colorAt`, which on hosted macOS took them for gamma 1.8 RGB and so lightened every value.
    private func pixel(_ view: NSView, _ x: CGFloat, _ y: CGFloat) throws -> [Int] {
        let width = Int(view.bounds.width * 4), height = Int(view.bounds.height * 4)
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 4, y: -4)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        let start = Int(y * 4) * context.bytesPerRow + Int(x * 4) * 4
        return (0..<4).map { Int(bytes[start + $0]) }
    }

    private func assertColour(_ actual: [Int], _ expected: [Int], _ message: String, file: StaticString = #filePath, line: UInt = #line) {
        for (got, want) in zip(actual, expected) {
            XCTAssertLessThanOrEqual(abs(got - want), 4, "\(message): \(actual) is not \(expected)", file: file, line: line)
        }
    }

    func testSilverAndBlackAreAnEvenBodyWithAnInnerEdgeAndADarkSlot() throws {
        for (dark, body) in [(false, [206, 207, 208]), (true, [52, 53, 55])] {
            let view = try strip(dark: dark)
            assertColour(try pixel(view, 1.25, 10), body, "body, dark=\(dark)")
            assertColour(try pixel(view, 1.25, 110), body, "one even tone, dark=\(dark)")
            XCTAssertLessThan(try pixel(view, 3, 10)[0], 30, "the dark slot, dark=\(dark)")
            XCTAssertLessThan(try pixel(view, 5.75, 60)[0], body[0] - 10, "the inner edge line, dark=\(dark)")
            assertColour(try pixel(view, 3, 2), body, "the slot starts 4 pt down, dark=\(dark)")
        }
    }

    func testOnlyTheFreeSideHasRoundCorners() throws {
        let right = try strip(dark: false)
        XCTAssertLessThan(try pixel(right, 0.1, 0.1)[3], 40)
        XCTAssertLessThan(try pixel(right, 0.1, 119.9)[3], 40)
        XCTAssertGreaterThan(try pixel(right, 5.9, 0.1)[3], 220)
        XCTAssertGreaterThan(try pixel(right, 5.9, 119.9)[3], 220)
        let bottom = try strip(dark: false, edge: .bottom)
        XCTAssertLessThan(try pixel(bottom, 0.1, 0.1)[3], 40)
        XCTAssertLessThan(try pixel(bottom, 119.9, 0.1)[3], 40)
        XCTAssertGreaterThan(try pixel(bottom, 0.1, 5.9)[3], 220)
    }

    func testMarksAreMonochromeInTheSlot() throws {
        let view = try strip(dark: false, marked: true, unread: 2)
        let drawn = try XCTUnwrap(view.teStrip)
        let places = [CGRect(x: 2, y: 31.2, width: 2, height: 9.6), CGRect(x: 2, y: 55.2, width: 2, height: 9.6),
                      CGRect(x: 2, y: 83, width: 2, height: 2)]
        for (mark, expected) in zip(marks, places) {
            let place = drawn.rect(of: mark, in: view.bounds)
            XCTAssertEqual(place.minX, expected.minX, accuracy: 0.001); XCTAssertEqual(place.minY, expected.minY, accuracy: 0.001)
            XCTAssertEqual(place.width, expected.width, accuracy: 0.001); XCTAssertEqual(place.height, expected.height, accuracy: 0.001)
        }
        XCTAssertEqual(drawn.unreadRect(in: view.bounds), CGRect(x: 2, y: 4, width: 2, height: 3))
        assertColour(try pixel(view, 3, 36), [240, 240, 236], "runs out early: white")
        assertColour(try pixel(view, 3, 60), [90, 90, 87], "used up: #5a5a57")
        assertColour(try pixel(view, 3, 84), [149, 149, 146], "could not be read: #959592")
        assertColour(try pixel(view, 3, 5.5), [240, 240, 236], "unread: white at the top")
        XCTAssertLessThan(try pixel(view, 3, 20)[0], 30, "nothing else in the slot")
        // On a horizontal edge the same marks run along x.
        let bottom = try self.strip(dark: false, edge: .bottom, marked: true)
        assertColour(try pixel(bottom, 36, 3), [240, 240, 236], "horizontal")
    }

    func testTheSpokenLabelUsesTheStateTableWords() {
        let table = DockTEStrip(dark: true, edge: .right, marks: Array(marks.prefix(2)), unread: 2)
        XCTAssertEqual(table.spokenLabel(chinese: true), "额度条（已收起）：2 条未读；Codex 会提前用完；Claude 已用完")
        XCTAssertEqual(table.spokenLabel(chinese: false), "Quota Bar (tucked away): 2 unread; Codex runs out early; Claude used up")
        let failed = DockTEStrip(dark: true, edge: .right, marks: [marks[2]], unread: 0)
        XCTAssertEqual(failed.spokenLabel(chinese: true), "额度条（已收起）：ZCode 读不到")
        XCTAssertEqual(failed.spokenLabel(chinese: false), "Quota Bar (tucked away): ZCode unreadable")
        let quiet = DockTEStrip(dark: true, edge: .right, marks: [], unread: 0)
        XCTAssertEqual(quiet.spokenLabel(chinese: true), "额度条（已收起）")
        XCTAssertEqual(quiet.spokenLabel(chinese: false), "Quota Bar (tucked away)")
    }

    func testOnlyCausesTheUserCanActOnCount() {
        for (code, tool) in [("login_expired", "claude-code"), ("no_key", "zai"), ("keychain_confirmation_needed", "claude"),
                             ("consent_required", "codex"), ("schema_changed", "codex"), ("runtime_missing", "kiro")] {
            XCTAssertTrue(DockCellMustAct.needsUser(codes: [code], tool: tool), "\(tool) \(code)")
        }
        for (code, tool) in [("timeout", "zai"), ("network", "codex"), ("http_429", "codex"), ("http_5xx", "claude"),
                             ("rpc_error", "codex"), ("runtime_missing", "antigravity"), ("region_refused", "claude-code"),
                             ("no_plan", "zai"), ("schema_changed", "claude-code"), ("something_new", "codex")] {
            XCTAssertFalse(DockCellMustAct.needsUser(codes: [code], tool: tool), "\(tool) \(code)")
        }
    }

    /// Every cause the shared fixture gives the user a step for is marked: a refused saved key was once left out.
    func testEverySharedCauseWithAUserStepCounts() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                struct Settings: Decodable { let action: [String: String] }
                let tool: String, rowCode: String, settings: Settings
            }
            let cases: [Case]
        }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/reader-causes.json").standardizedFileURL
        let cases = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url)).cases
        XCTAssertTrue(cases.contains { $0.rowCode == "saved_key_refused" }, "the fixture no longer holds the case")
        for item in cases where item.settings.action["en"]?.isEmpty == false {
            XCTAssertTrue(DockCellMustAct.needsUser(codes: [item.rowCode], tool: item.tool), "\(item.tool) \(item.rowCode)")
        }
    }

    /// The marks come from the state each cell draws: a "?" only where the user must act, nothing while reading.
    func testCellsGiveTheirOwnMarks() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func reading(_ id: String, remaining: Double?) throws -> DockInstrumentReading {
            var input = DockInstrumentInput(id: id, name: id, windows: remaining.map {
                [DockQuotaWindowInput(id: "session", period: .fiveHour, label: "5h", remainingPercent: $0,
                                      resetsAt: now.addingTimeInterval(7_200), durationSeconds: 18_000)]
            } ?? [])
            if remaining != nil { input.dataState = .fresh }
            return try DockInstrumentProjection.evaluate(input, now: now)
        }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let readings = [try reading("empty", remaining: 0), try reading("failed", remaining: nil),
                        try reading("reading", remaining: nil), try reading("fine", remaining: 60)]
        try view.applyTEWidget(readings, layout: TEWidgetLayout(side: 56, count: readings.count), dark: true, locale: "en",
                               marks: [:], topMark: nil, peakIDs: [], failedIDs: ["failed"], consentIDs: [],
                               waitingIDs: ["reading"], now: now, deckOpen: false)
        XCTAssertEqual(view.teStripMarks(mustAct: []).map(\.kind), [.usedUp], "a failure with nothing to do has no mark")
        let marked = view.teStripMarks(mustAct: ["failed", "reading", "fine"])
        XCTAssertEqual(marked.map(\.subscriptionID), ["empty", "failed"])
        XCTAssertEqual(marked.map(\.kind), [.usedUp, .unreadable])
        XCTAssertLessThan(try XCTUnwrap(marked.first).cell.upperBound, try XCTUnwrap(marked.last).cell.lowerBound)
    }
}
