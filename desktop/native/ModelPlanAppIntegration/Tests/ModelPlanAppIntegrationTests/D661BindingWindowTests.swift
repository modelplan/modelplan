// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanDock

/// D661 / D661a: the widget number follows the window that stops the user first (CodexBar order, hysteresis, A1 tag).
final class D661BindingWindowTests: XCTestCase {
    private let base = Date(timeIntervalSinceReferenceDate: 800_000_000)
    private let hour: TimeInterval = 3600, day: TimeInterval = 86400

    private func window(_ id: String, _ period: DockQuotaPeriod, _ remaining: Double, reset: TimeInterval,
                        duration: TimeInterval, runOut: TimeInterval? = nil) -> DockQuotaWindowInput {
        var w = DockQuotaWindowInput(id: id, period: period, label: id, remainingPercent: remaining,
                                     resetsAt: base.addingTimeInterval(reset), durationSeconds: duration)
        w.runOutAt = runOut.map { base.addingTimeInterval($0) }
        return w
    }
    private func input(_ windows: [DockQuotaWindowInput]) -> DockInstrumentInput {
        var i = DockInstrumentInput(id: "sub", name: "Synthetic", windows: windows); i.dataState = .fresh; i.bindingWindowSelection = true; return i
    }

    func testD661_weeklyForecastBeatsTheNearlyResetFiveHourWindow() throws {
        let week = window("week", .week, 55, reset: 5 * day + 4 * hour, duration: 7 * day, runOut: 2 * day + 4 * hour)
        let five = window("5h", .fiveHour, 46, reset: 22 * 60, duration: 5 * hour, runOut: 3.9 * hour)
        let r = try DockInstrumentProjection.evaluate(input([week, five]), now: base)
        XCTAssertEqual(r.selectedWindowID, "week"); XCTAssertEqual(r.readout, "55%")
        XCTAssertEqual(r.outer?.windowID, "week", "D399: arcs stay weekly outer, 5h inner"); XCTAssertEqual(r.inner?.windowID, "5h")
        XCTAssertEqual(r.windowTag, "周")
    }
    func testD661_aResetFiveHourWindowDoesNotTakeTheCentre() throws {
        let week = window("week", .week, 55, reset: 5 * day + 4 * hour, duration: 7 * day, runOut: 2 * day + 4 * hour)
        let r = try DockInstrumentProjection.evaluate(input([week, window("5h", .fiveHour, 100, reset: 5 * hour, duration: 5 * hour)]), now: base)
        XCTAssertEqual(r.selectedWindowID, "week")
    }

    func testD661_tapePreviewRecomputesTheBindingWindowAfterReset() throws {
        let week = window("week", .week, 40, reset: day, duration: 7 * day)
        let five = window("5h", .fiveHour, 30, reset: hour, duration: 5 * hour)
        var live = input([week, five])
        live.engineBindingWindowID = five.id
        XCTAssertEqual(try DockInstrumentProjection.evaluate(live, now: base).selectedWindowID, five.id)

        let reset = base.addingTimeInterval(hour)
        var preview = TEWidgetTimeline.preview(live, now: base, at: reset)
        let projected = try DockInstrumentProjection.evaluate(preview, now: reset)
        XCTAssertEqual(projected.selectedWindowID, week.id)
        XCTAssertEqual(projected.readout, "40%")

        preview.selectedWindowID = five.id
        XCTAssertEqual(try DockInstrumentProjection.evaluate(preview, now: reset).readout, "100%")
    }

    func testD661_aFiveHourWindowRunningOutFirstTakesTheCentre() throws {
        let week = window("week", .week, 50, reset: 5 * day, duration: 7 * day, runOut: 2 * day + 4 * hour)
        let r = try DockInstrumentProjection.evaluate(input([week, window("5h", .fiveHour, 8, reset: 2 * hour, duration: 5 * hour, runOut: 40 * 60)]), now: base)
        XCTAssertEqual(r.selectedWindowID, "5h"); XCTAssertEqual(r.readout, "8%"); XCTAssertEqual(r.status, .critical)
    }
    func testD661a_holdsTenMinutesAndAPinNeverMoves() throws {
        let memory = DockWindowSelectionMemory()
        func pick(_ five: Double, at offset: TimeInterval, pinned: String? = nil) throws -> String? {
            var i = input([window("week", .week, 40, reset: 5 * hour, duration: 604800), window("5h", .fiveHour, five, reset: 4 * hour, duration: 18000)])
            i.selectionMemory = memory; i.selectedWindowID = pinned
            return try DockInstrumentProjection.evaluate(i, now: base.addingTimeInterval(offset)).selectedWindowID
        }
        XCTAssertEqual(try pick(50, at: 0), "week")
        XCTAssertEqual(try pick(31, at: 20 * 60), "week", "9 points lower does not switch")
        XCTAssertEqual(try pick(30, at: 20 * 60), "5h", "10 points lower switches after the hold")
        XCTAssertEqual(try pick(5, at: 21 * 60, pinned: "week"), "week", "a pinned window never switches")
    }
    func testD661a_tagOnlyWithTwoWindows() throws {
        let week = window("week", .week, 20, reset: day, duration: 604800)
        var i = input([week, window("5h", .fiveHour, 80, reset: hour, duration: 18000)]); i.englishLabels = true
        XCTAssertEqual(try DockInstrumentProjection.evaluate(i, now: base).windowTag, "wk")
        i.windows = [week]
        XCTAssertNil(try DockInstrumentProjection.evaluate(i, now: base).windowTag)
    }

    func testD661ExplicitPinWinsOverTheEngineWindow() throws {
        let week = window("week", .week, 40, reset: day, duration: 7 * day)
        let five = window("5h", .fiveHour, 80, reset: hour, duration: 5 * hour)
        var provided = input([week, five])
        provided.engineBindingWindowID = "5h"
        var dial = provided.forWidgetDial()
        XCTAssertEqual(try DockInstrumentProjection.evaluate(dial, now: base).selectedWindowID, "5h")
        dial.selectedWindowID = "week"
        XCTAssertEqual(try DockInstrumentProjection.evaluate(dial, now: base).selectedWindowID, "week")
    }

    /// D661-1: used up is a different state from forecast, so it wins inside the 10-point gap. Fails on the old runsOutFirst comparison.
    func testD661_aUsedUpWindowBeatsAHeldForecastWindow() throws {
        let memory = DockWindowSelectionMemory()
        func pick(_ five: Double, at offset: TimeInterval) throws -> DockInstrumentReading {
            var i = input([window("week", .week, 8, reset: 5 * hour, duration: 7 * day, runOut: hour),
                           window("5h", .fiveHour, five, reset: 4 * hour, duration: 5 * hour)])
            i.selectionMemory = memory
            return try DockInstrumentProjection.evaluate(i, now: base.addingTimeInterval(offset))
        }
        XCTAssertEqual(try pick(60, at: 0).selectedWindowID, "week")
        let r = try pick(0, at: 11 * 60)
        XCTAssertEqual(r.selectedWindowID, "5h"); XCTAssertEqual(r.readout, "0%"); XCTAssertEqual(r.status, .critical)
    }
    /// D661-2: the same ID with a passed reset date is a refilled window. Fails on the ID-only hold lookup.
    func testD661_aRefilledWindowWithTheSameIDReleasesAtOnce() throws {
        let memory = DockWindowSelectionMemory()
        func pick(_ five: DockQuotaWindowInput, at offset: TimeInterval) throws -> String? {
            let week = window("week", .week, 40, reset: 5 * hour, duration: 7 * day, runOut: hour)
            var i = input([week, five]); i.selectionMemory = memory
            return try DockInstrumentProjection.evaluate(i, now: base.addingTimeInterval(offset)).selectedWindowID
        }
        XCTAssertEqual(try pick(window("5h", .fiveHour, 5, reset: 300, duration: 5 * hour, runOut: 200), at: 0), "5h")
        XCTAssertEqual(try pick(window("5h", .fiveHour, 100, reset: 330 + 5 * hour, duration: 5 * hour), at: 330), "week")
    }
    /// The card evaluates each window with a pin; those passes must not overwrite the held window of the dial. Fails when a pinned
    /// evaluation still records into the memory (the dial then showed the last window the card visited).
    func testD661a_pinnedPassesLeaveTheHoldAlone() throws {
        let memory = DockWindowSelectionMemory()
        let week = window("week", .week, 70, reset: 5 * day, duration: 7 * day)
        let five = window("5h", .fiveHour, 41, reset: 4 * hour, duration: 5 * hour)
        var i = input([week, five]); i.selectionMemory = memory
        XCTAssertEqual(try DockInstrumentProjection.evaluate(i, now: base).selectedWindowID, "5h")
        for pin in ["week", "5h", "week"] {
            var scoped = i; scoped.selectedWindowID = pin
            XCTAssertEqual(try DockInstrumentProjection.evaluate(scoped, now: base.addingTimeInterval(1)).selectedWindowID, pin)
        }
        XCTAssertEqual(try DockInstrumentProjection.evaluate(i, now: base.addingTimeInterval(2)).selectedWindowID, "5h")
    }
    /// The hold belongs to the content provider that owns the registry: two providers with the same subscription IDs never
    /// share it (a held window from one used to decide the other's dial). Fails on the old process-wide registry.
    func testD661a_holdsAreOwnedByTheirRegistry() {
        let a = DockWindowSelectionMemories(), b = DockWindowSelectionMemories()
        XCTAssertTrue(a.memory(for: "sub") === a.memory(for: "sub"))
        XCTAssertFalse(a.memory(for: "sub") === b.memory(for: "sub"))
    }
    /// Ruling 1646b acceptance: the provider's input carries the hold but no opt-in. Weekly 55% with a run-out forecast and 5h 46%:
    /// menu title, status line and console evaluate it to 46% and leave the hold alone; the widget dial reads the binding window.
    func testD661_onlyTheWidgetDialOptsIn() throws {
        let week = window("week", .week, 55, reset: 5 * day, duration: 7 * day, runOut: 2 * day)
        let five = window("5h", .fiveHour, 46, reset: 22 * 60, duration: 5 * hour, runOut: 3.9 * hour)
        var provided = input([week, five]); provided.bindingWindowSelection = false; provided.selectionMemory = DockWindowSelectionMemory()
        XCTAssertEqual(try DockInstrumentProjection.evaluate(provided, now: base).readout, "46%", "menu title / status line / console input")
        XCTAssertEqual(try DockInstrumentProjection.evaluate(provided, now: base).selectedWindowID, "5h")
        // The non-widget pass left the hold empty: had it written 5h, the 9-point gap would keep 5h for the widget.
        let dial = provided.forWidgetDial()
        let r = try DockInstrumentProjection.evaluate(dial, now: base.addingTimeInterval(60))
        XCTAssertEqual(r.readout, "55%"); XCTAssertEqual(r.selectedWindowID, "week")
        var plain = provided; plain.selectionMemory = nil
        XCTAssertFalse(plain.forWidgetDial().bindingWindowSelection, "an input without the engine's hold stays on the default pick")
    }
    /// D661-3: only an input that opts in (the widget) uses the binding-window choice; the menu input keeps the least remaining.
    func testD661_theMenuInputKeepsTheLeastRemaining() throws {
        let week = window("week", .week, 55, reset: 5 * day, duration: 7 * day, runOut: 2 * day)
        let five = window("5h", .fiveHour, 46, reset: 22 * 60, duration: 5 * hour, runOut: 3.9 * hour)
        var widget = input([week, five]); widget.selectionMemory = DockWindowSelectionMemory()
        var menu = widget; menu.bindingWindowSelection = false; menu.selectionMemory = nil
        XCTAssertEqual(try DockInstrumentProjection.evaluate(widget, now: base).readout, "55%")
        XCTAssertEqual(try DockInstrumentProjection.evaluate(menu, now: base).readout, "46%")
    }
}
