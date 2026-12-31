// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanPrimitives
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

/// Calibration frames exist only in these synthetic tests, never as production art.
@MainActor final class WorkingFixtureFrames: EffectFrameProvider {
    let identifier = "org.modelplan.synthetic-working-test", revision = "1"
    func draw(pose: Int, request: EffectFrameRequest, in context: CGContext) throws {
        context.setFillColor(CGColor(gray: CGFloat(pose + 1) / 10, alpha: 1))
        context.fillEllipse(in: CGRect(x: 0, y: 0, width: context.width, height: context.height))
    }
}

/// #2392: the widget's usage bar fills cell by cell, once, when the engine confirms that the shown window reset.
@MainActor final class TEWidgetRefillTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private var clock: TimeInterval = 100

    private func reading(_ percent: Double?, id: String = "a") throws -> DockInstrumentReading {
        var input = DockInstrumentInput(id: id, name: id, windows: [
            DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: percent,
                                 resetsAt: base.addingTimeInterval(86_400), durationSeconds: nil),
        ])
        input.dataState = .fresh
        return try DockInstrumentProjection.evaluate(input, now: base)
    }

    private func fact(_ seconds: TimeInterval, fromEmpty: Bool = false) -> TEWidgetRefillFact {
        .init(windowID: "week", at: base.addingTimeInterval(seconds), fromEmpty: fromEmpty)
    }

    private func apply(_ view: DockInstrumentView, _ rows: [DockInstrumentReading], _ facts: [String: TEWidgetRefillFact] = [:],
                       plays: Bool = true, reduceMotion: Bool = false, hovered: String? = nil, dark: Bool = true) throws {
        try view.applyTEReadings(rows, layout: TEWidgetLayout(side: 56, count: rows.count), dark: dark, now: base,
            reduceMotion: reduceMotion, hoveredID: hovered, refills: facts, playsRefills: plays)
    }

    private func makeView() -> DockInstrumentView {
        let view = DockInstrumentView(frame: .zero)
        view.teRefillClockForChecks = { [weak self] in self?.clock ?? 0 }
        return view
    }

    /// The drawn bar, cell by cell: 0 is the track and 1 is the ink, read from the pixels.
    private func bar(_ view: DockInstrumentView, tile index: Int = 0) throws -> [Double] {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width), height: Int(view.bounds.height),
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        let tile = TEWidgetLayout(side: 56, count: index + 1).tiles[index]
        let raw = try (0..<12).map { cell -> Double in
            // The cells of the 56-point tile: 6 points in, 3.75 apart and 2.75 wide.
            let left: CGFloat = 7 + 3.75 * CGFloat(cell)
            let x = Int(tile.minX + left), y = Int(tile.minY) + 46
            return Double(try XCTUnwrap(bitmap.colorAt(x: x, y: y)).redComponent)
        }
        let track = 60.0 / 255, ink = 240.0 / 255
        return raw.map { ($0 - track) / (ink - track) }
    }

    private func assertBar(_ actual: [Double], _ expected: [Double], _ message: String, line: UInt = #line) {
        XCTAssertEqual(actual.count, expected.count, message, line: line)
        for (index, pair) in zip(actual, expected).enumerated() {
            XCTAssertEqual(pair.0, pair.1, accuracy: 0.1, "\(message), cell \(index)", line: line)
        }
    }

    private func full(_ lit: Int) -> [Double] { (0..<12).map { $0 < lit ? 1 : 0 } }

    private func spin(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

    func testAConfirmedResetFillsTheBarCellByCellWithin390Milliseconds() throws {
        for dark in [false, true] {
            let view = makeView()
            defer { view.dispose() }
            try apply(view, [reading(0)], dark: dark)
            assertBar(try bar(view), full(0), "the used-up bar is empty")
            try apply(view, [reading(100)], ["a": fact(1)], dark: dark)
            let start = clock
            for milliseconds in stride(from: 0, through: 390, by: 30) {
                clock = start + Double(milliseconds) / 1000
                // A cell starts every 30 ms and fades in over 60 ms, from the left.
                let expected = (0..<12).map { max(0, min(1, Double(milliseconds - 30 * $0) / 60)) }
                assertBar(try bar(view), expected, "\(milliseconds) ms, dark=\(dark)")
            }
            assertBar(try bar(view), full(12), "390 ms: the final frame is the full bar")
            spin(0.1)
            XCTAssertNil(view.teRefillIDForChecks, "the fill is over at 390 ms")
            assertBar(try bar(view), full(12), "and the bar stays")
        }
    }

    func testTheFinalFrameIsTheBarAtRestAndOnlyNewCellsFill() throws {
        let cases: [(percent: Double, from: Double)] = [(92, 25), (58, 25), (30, 0)]
        for (percent, from) in cases {
            let still = makeView(), view = makeView()
            defer { still.dispose(); view.dispose() }
            try apply(still, [reading(percent)])
            let rest = try bar(still)
            try apply(view, [reading(from)])
            let before = try bar(view)
            try apply(view, [reading(percent)], ["a": fact(1)])
            XCTAssertEqual(view.teRefillIDForChecks, "a")
            assertBar(try bar(view), before, "\(percent): it starts from the bar last drawn")
            clock += 0.39
            assertBar(try bar(view), rest, "\(percent): the last frame is the bar at rest")
        }
        // The window that reset is no longer the one shown: the bar fills from empty to the shown window's value.
        let moved = makeView()
        defer { moved.dispose() }
        try apply(moved, [reading(40)])
        try apply(moved, [reading(40)], ["a": fact(1, fromEmpty: true)])
        assertBar(try bar(moved), full(0), "a moved display starts from empty")
        clock += 0.18
        assertBar(try bar(moved), full(5), "and stops at its own value after 180 ms")
    }

    func testReduceMotionChangesTheBarInOneDirectFrame() throws {
        let view = makeView()
        defer { view.dispose() }
        try apply(view, [reading(0)], reduceMotion: true)
        try apply(view, [reading(100)], ["a": fact(1)], reduceMotion: true)
        assertBar(try bar(view), full(12), "the first frame is the final one")
        XCTAssertNil(view.teRefillIDForChecks)
        XCTAssertFalse(view.teRefillTimerRunsForChecks)
        try apply(view, [reading(100)], ["a": fact(1)])
        assertBar(try bar(view), full(12), "turning motion back on does not replay it")
        // Control: without the setting the same reset animates.
        let moving = makeView()
        defer { moving.dispose() }
        try apply(moving, [reading(0)])
        try apply(moving, [reading(100)], ["a": fact(1)])
        assertBar(try bar(moving), full(0), "motion on: the first frame is the old bar")
        // Turned on during a fill, it lands at once.
        try apply(moving, [reading(100)], ["a": fact(1)], reduceMotion: true)
        assertBar(try bar(moving), full(12), "a fill does not outlive the setting")
    }

    func testAResetPlaysOnceAndNeverOnALaterRedrawOrShow() throws {
        let view = makeView()
        defer { view.dispose() }
        try apply(view, [reading(0)])
        try apply(view, [reading(100)], ["a": fact(1)])
        XCTAssertEqual(view.teRefillIDForChecks, "a")
        clock += 0.1
        try apply(view, [reading(100)], ["a": fact(1)])
        assertBar(try bar(view), (0..<12).map { max(0, min(1, (100 - 30 * Double($0)) / 60)) },
                  "the same content drawn again continues the fill, it does not restart it")
        clock += 1
        spin(0.05)
        for _ in 0..<3 {
            try apply(view, [reading(100)], ["a": fact(1)])
            assertBar(try bar(view), full(12), "a later redraw keeps the bar")
        }
        view.isHidden = true
        view.isHidden = false
        try apply(view, [reading(100)], ["a": fact(1)])
        assertBar(try bar(view), full(12), "shown again, it does not replay")
        // A replacement clears the face and can pass through an empty one.
        view.retireOfficialPresentation(keepingRefreshHolds: true)
        try apply(view, [])
        try apply(view, [reading(100)], ["a": fact(1)])
        assertBar(try bar(view), full(12), "reinstalled, it does not replay")
        XCTAssertNil(view.teRefillIDForChecks)

        // A reset that lands while the widget is out of sight is never played later.
        clock += 10
        try apply(view, [reading(0)])
        try apply(view, [reading(100)], ["a": fact(2)], plays: false)
        assertBar(try bar(view), full(12), "out of sight: direct")
        try apply(view, [reading(100)], ["a": fact(2)])
        assertBar(try bar(view), full(12), "and not when it is shown")
        // Control: the next reset plays, also through a clear-and-reinstall replacement.
        try apply(view, [reading(0)])
        view.retireOfficialPresentation(keepingRefreshHolds: true)
        try apply(view, [])
        try apply(view, [reading(100)], ["a": fact(3)])
        XCTAssertEqual(view.teRefillIDForChecks, "a")
    }

    func testAnAppStartAWakeAndAPrivacyClearNeverPlayAReset() throws {
        let view = makeView()
        defer { view.dispose() }
        try apply(view, [reading(100)], ["a": fact(1)])
        assertBar(try bar(view), full(12), "the first reading already includes its reset")
        try apply(view, [reading(0)])
        view.forgetTERefills()
        var held = try reading(0)
        held.readoutDimmed = true
        try apply(view, [held])
        try apply(view, [reading(nil)])
        try apply(view, [reading(100)], ["a": fact(2)])
        assertBar(try bar(view), full(12), "the first current reading after a wake lands at once")
        try apply(view, [reading(0)])
        view.retireOfficialPresentation()
        try apply(view, [reading(100)], ["a": fact(3)])
        assertBar(try bar(view), full(12), "nothing is remembered across a privacy clear")
    }

    func testANewValueOrAnOpenedDeckLandsOnTheFinalBarAtOnce() throws {
        let view = makeView()
        defer { view.dispose() }
        try apply(view, [reading(0)])
        try apply(view, [reading(100)], ["a": fact(1)])
        clock += 0.05
        try apply(view, [reading(75)], ["a": fact(1)])
        assertBar(try bar(view), full(9), "a new reading replaces the fill")
        clock += 5
        try apply(view, [reading(0)])
        try apply(view, [reading(100)], ["a": fact(2)])
        XCTAssertEqual(view.teRefillIDForChecks, "a")
        view.setTEWidgetDeckOpen(true)
        assertBar(try bar(view), full(12), "the opened Deck ends the fill")
        XCTAssertFalse(view.teRefillTimerRunsForChecks)
    }

    func testOnlyOneBarFillsWhenSeveralReset() throws {
        func rows(_ a: Double, _ b: Double) throws -> [DockInstrumentReading] { [try reading(a), try reading(b, id: "b")] }
        let facts = ["a": fact(1), "b": fact(1)]
        let cases: [(a: Double, b: Double, hovered: String?, fills: String)] = [(25, 25, nil, "a"), (25, 0, nil, "b"), (0, 25, "b", "b")]
        for (a, b, hovered, expected) in cases {
            let view = makeView()
            defer { view.dispose() }
            try apply(view, rows(a, b), hovered: hovered)
            try apply(view, rows(100, 100), facts, hovered: hovered)
            XCTAssertEqual(view.teRefillIDForChecks, expected, "hovered, then used up, then topmost")
            assertBar(try bar(view, tile: expected == "a" ? 1 : 0), full(12), "the other bar changes directly")
        }
        let view = makeView()
        defer { view.dispose() }
        try apply(view, rows(0, 0))
        try apply(view, rows(100, 0), ["a": fact(1)])
        clock += 1
        try apply(view, rows(100, 100), facts)
        assertBar(try bar(view, tile: 1), full(12), "resets within 2 s count as one")
    }

    /// Through the normal entry: the engine's rows, the content provider and the host's own pass.
    func testTheEngineFactReachesTheWidgetAndPlaysOnlyWhileItIsShown() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-refill-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        // Hosted Macs run with Reduce Motion on, which lands the bar in one frame: the app's setting is off here, and
        // the host's system value is supplied below.
        _ = try await settings.update { $0.motion = .off }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        func rows(_ weekly: Double, sequence: Int, at: String) throws -> WireRowsSnapshot {
            let base = try HostPairedProjectionTests.rows(weekly: weekly, sequence: sequence, includeSession: false,
                                                          weeklyObservedAt: "2026-12-02T00:00:00Z")
            var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as? [String: Any])
            var projection = try XCTUnwrap(object["projection"] as? [String: Any])
            var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            account["widgetRefill"] = ["windowId": "weekly:604800:main:main", "at": at, "fromEmpty": true]
            row["accounts"] = [account]; projection["rows"] = [row]; object["projection"] = projection
            return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
        }
        let first = try rows(25, sequence: 7, at: "2026-11-01T00:00:00Z")
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: first) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()
        let dock = app.composition.dock, view = dock.dockView
        dock.installWorkingEffectsForChecks(pool: EffectResourcePool(), provider: WorkingFixtureFrames(),
                                            systemReduceMotion: { false })
        view.teRefillClockForChecks = { [weak self] in self?.clock ?? 0 }
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        func deliver(_ next: WireRowsSnapshot) async throws {
            await app.composition.store.consume(.rowsChanged(try EngineReply(envelope: .init(sessionId: context.sessionID,
                storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: next), delivery: context), invalidRowCount: 0))
        }
        let id = try XCTUnwrap(view.presentedReadingsForChecks.keys.first)
        XCTAssertTrue(dock.isWidgetShown)
        XCTAssertNil(view.teRefillIDForChecks, "an app start never plays the reset it already carries")

        func waitForRefillToFinish() async throws {
            let deadline = ContinuousClock.now + .seconds(3)
            while view.teRefillIDForChecks != nil, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertNil(view.teRefillIDForChecks, "the display tick finishes the refill")
        }

        try await deliver(rows(100, sequence: 8, at: "2026-12-01T23:00:00Z"))
        XCTAssertEqual(view.presentedReadingsForChecks[id]?.remainingPercent, 100)
        XCTAssertEqual(view.teRefillIDForChecks, id, "a newly confirmed reset plays")
        clock += 5
        try await waitForRefillToFinish()
        XCTAssertNil(view.teRefillIDForChecks)
        try await deliver(rows(100, sequence: 9, at: "2026-12-01T23:00:00Z"))
        XCTAssertNil(view.teRefillIDForChecks, "the same reset in a later delivery does not")

        try await deliver(rows(100, sequence: 10, at: "2026-12-01T23:10:00Z"))
        XCTAssertEqual(view.teRefillIDForChecks, id, "a reset confirmed with unchanged numbers is not held back")
        clock += 5
        try await waitForRefillToFinish()

        dock.reportWidgetShownForChecks(false)
        try await deliver(rows(50, sequence: 11, at: "2026-12-01T23:20:00Z"))
        XCTAssertNil(view.teRefillIDForChecks, "collapsed or hidden: direct")
        dock.reportWidgetShownForChecks(true)
        try await deliver(rows(50, sequence: 12, at: "2026-12-01T23:20:00Z"))
        XCTAssertNil(view.teRefillIDForChecks, "and not played when the widget is shown again")

        dock.teGlanceOpen = true
        try await deliver(rows(75, sequence: 13, at: "2026-12-01T23:30:00Z"))
        XCTAssertNil(view.teRefillIDForChecks, "Glance or the Deck is open: direct")
    }
}
