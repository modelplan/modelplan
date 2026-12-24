// SPDX-License-Identifier: MIT
#if MODELPLAN_DOCK_REAL_STRIP_JOURNEY
import AppKit
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// Uses a reviewed CLI and a disposable profile through the normal detached Dock entry.
@MainActor final class DockStripRealServerTests: XCTestCase {
    func testD20RealServerPaintsOnlyTheAffectedStripPitches() async throws {
        try await exercise(native: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD20NativeStripPaintsOnlyTheAffectedPitches() async throws {
        try await exercise(native: true)
    }
    #endif

    private func exercise(native: Bool) async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DOCK_TEST_CLI"])
        XCTAssertTrue(FileManager.default.isExecutableFile(atPath: path))
        let executable = URL(fileURLWithPath: path)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("d20-real-strip-" + UUID().uuidString)
        let config = root.appendingPathComponent(".config/modelplan")
        try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin", "LANG": "C"]
        let seed = Process()
        seed.executableURL = executable
        seed.arguments = ["consent", "init", "--json"]
        seed.environment = environment
        seed.standardInput = FileHandle.nullDevice
        seed.standardOutput = FileHandle.nullDevice
        seed.standardError = FileHandle.nullDevice
        try seed.run()
        let seedDeadline = ContinuousClock.now + .seconds(5)
        while seed.isRunning, ContinuousClock.now < seedDeadline { try await Task.sleep(for: .milliseconds(10)) }
        if seed.isRunning { seed.terminate(); return XCTFail("Temporary consent initialization timed out") }
        XCTAssertEqual(seed.terminationStatus, 0)

        // The actual producer reads local.json as declared quota, with no provider credentials or calls.
        let ids = ["synthetic-ok", "synthetic-mid", "synthetic-critical"]
        let iso = ISO8601DateFormatter()
        func writeReadings(_ remaining: [Int]) throws {
            let now = Date()
            let windows = zip(ids, remaining).map { id, percent -> [String: Any] in
                // D474 decision 2: amber is an estimate that runs out before the reset, so the fixture must make the
                // CLI forecast one. A fixed 5 h window 50 min in with 250 min left: at 50 % used the cycle-average pace
                // (quota.go: projected > 100 and used >= 50) is tight and runs out ~50 min after the reading, before the
                // reset; 49 % / 48 % used are not tight (no estimate, normal); 75 % used is red at the red line anyway.
                ["planId": id, "kind": "five_hour", "remainingPercent": percent, "resetMode": "fixed",
                 "observedAt": iso.string(from: now.addingTimeInterval(-15)),
                 "resetAt": iso.string(from: now.addingTimeInterval(15_000))]
            }
            let fixture: [String: Any] = ["schemaVersion": 1, "plans": ids.map { ["planId": $0] }, "windows": windows]
            try JSONSerialization.data(withJSONObject: fixture).write(to: config.appendingPathComponent("local.json"), options: .atomic)
        }
        try writeReadings([51, 50, 0])

        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let defaults = await store.snapshot()
        XCTAssertTrue(defaults.preferences.sliverAlert)
        _ = try await store.update { $0.autoHide = true; $0.motion = .on; $0.dockEdge = .bottom }
        let display: DockDisplayArea
        if native {
            _ = NSApplication.shared
            let screen = try XCTUnwrap(NSScreen.main)
            display = .init(id: "synthetic", frame: screen.frame, visibleFrame: screen.visibleFrame)
        } else {
            let frame = CGRect(x: 0, y: 0, width: 1440, height: 900)
            display = .init(id: "synthetic", frame: frame, visibleFrame: frame)
        }
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        if native { EngineRowsEntry.nativeJourneyProfile = root }
        defer { if native { EngineRowsEntry.nativeJourneyProfile = nil } }
        #endif
        let pointer = CGPoint(x: display.visibleFrame.midX, y: display.visibleFrame.midY)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: executable, applicationVersion: "synthetic-d20",
            allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: store, createsNativePanels: native,
            bundleURL: root.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare()
        XCTAssertNil(app.loginServiceAdapter)
        XCTAssertNil(app.notificationAuthorizationService)
        app.allowDockPresentation()
        let delivery = try await app.composition.client.start()
        XCTAssertEqual(app.composition.store.snapshot.connection, .ready(delivery))

        let dock = app.composition.dock
        func wait(_ description: String, until predicate: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(4)
            while !predicate(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(predicate(), description)
        }
        func readings() -> [String: Double] {
            let rows = app.composition.store.snapshot.rows?.projection.rows ?? []
            return Dictionary(uniqueKeysWithValues: rows.compactMap { row in
                guard row.id.hasPrefix("declared:synthetic-"),
                      let value = row.accounts.first?.windows.first?.remainingPercent else { return nil }
                return (String(row.id.dropFirst("declared:".count)), value)
            })
        }
        try await wait("Require all three real-server quota readings") { readings() == [ids[0]: 51, ids[1]: 50, ids[2]: 0] }
        XCTAssertEqual(dock.edgePresentation?.state, .sliver)
        func currentStrip() throws -> DockSliverView {
            let placement = try XCTUnwrap(dock.edgePresentation?.placement)
            XCTAssertEqual(placement.edge, .bottom)
            #if MODELPLAN_DOCK_NATIVE_JOURNEY
            if native {
                let panel = try XCTUnwrap(dock.nativePanel)
                XCTAssertTrue(panel.isVisible)
                XCTAssertEqual(panel.frame.minY, display.visibleFrame.minY, accuracy: 1)
                return try XCTUnwrap(panel.contentView as? DockSliverView)
            }
            #endif
            return try dock.prepareSliver(size: placement.sliverFrame.size)
        }
        let strip = try currentStrip()
        func capture() throws -> NSBitmapImageRep {
            let bitmap = try XCTUnwrap(strip.bitmapImageRepForCachingDisplay(in: strip.bounds))
            strip.cacheDisplay(in: strip.bounds, to: bitmap)
            return bitmap
        }
        /// The pixel at the middle of a mark's place in the slot.
        func sample(_ bitmap: NSBitmapImageRep, at mark: DockTEStrip.Mark) throws -> NSColor {
            let place = try XCTUnwrap(strip.teStrip).rect(of: mark, in: strip.bounds)
            let factor = Double(bitmap.pixelsWide) / Double(strip.bounds.width)
            let x = min(bitmap.pixelsWide - 1, Int(Double(place.midX) * factor))
            let color = try XCTUnwrap(bitmap.colorAt(x: x, y: Int(Double(place.midY) * factor))?.usingColorSpace(.sRGB))
            XCTAssertGreaterThan(color.alphaComponent, 0)
            return color
        }
        // 51 % has nothing to say, 50 % at this pace runs out early and 0 % is used up (#2859).
        let original = try XCTUnwrap(strip.teStrip).marks
        XCTAssertEqual(original.map(\.kind), [.runsOut, .usedUp])
        XCTAssertTrue(strip.quotaSegmentColorRolesForChecks.isEmpty, "no quota colour reaches the strip")
        let early = try XCTUnwrap(original.first), used = try XCTUnwrap(original.last)
        let withMarks = try capture()
        XCTAssertTrue(strip.accessibilityPerformPress())
        XCTAssertEqual(dock.edgePresentation?.state, .expanded)
        try await wait("The normal leave policy returns to the strip") { dock.edgePresentation?.state == .sliver }
        XCTAssertTrue(try currentStrip() === strip)
        XCTAssertEqual(try capture().tiffRepresentation, withMarks.tiffRepresentation)

        try writeReadings([51, 52, 0])
        _ = try await app.composition.client.subscribeRows(timeout: .seconds(4))
        try await wait("Require the improved reading from the real server") { readings()[ids[1]] == 52 }
        XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
        XCTAssertTrue(try currentStrip() === strip)
        XCTAssertEqual(strip.teStrip?.marks, [used], "the improvement clears only the early mark")
        let improved = try capture()
        XCTAssertNotEqual(try sample(withMarks, at: early), try sample(improved, at: early), "the early mark was painted")
        XCTAssertEqual(try sample(withMarks, at: used), try sample(improved, at: used), "the used-up mark survives")
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.sliverAlert(false))
        XCTAssertTrue(try currentStrip() === strip)
        XCTAssertEqual(strip.teStrip?.marks, [])
        XCTAssertNotEqual(try sample(try capture(), at: used), try sample(improved, at: used), "the setting removes the painted mark")
    }
}
#endif
