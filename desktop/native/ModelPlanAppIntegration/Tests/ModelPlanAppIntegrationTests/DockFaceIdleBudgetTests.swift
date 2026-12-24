// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor final class DockFaceIdleBudgetTests: XCTestCase {
    func testIdleProductionFaceDrawsOnceAndReadingChangesReuseItsMaterial() throws {
        let face = T2ProductionAppearance()
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.appearanceDisplaySize = CGSize(width: 1440, height: 2560)
        view.presentationBackingScale = 1
        var prefs = SettingsPreferences()
        prefs.dockEdge = .right
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func render(_ percent: Double) throws {
            let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: percent,
                                              resetsAt: nil, durationSeconds: nil)
            var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [window])
            input.dataState = .fresh
            let row = try DockInstrumentProjection.evaluate(input, now: now)
            _ = try face.apply(view, [row], prefs)
        }
        try render(65)
        for _ in 0..<20 { try render(65) }
        XCTAssertEqual(face.preparationsForChecks, 1, "idle ticks must not rebuild the geometry")
        XCTAssertEqual(face.materialRendersForChecks, 1, "idle ticks must not rasterize the face")
        XCTAssertEqual(view.officialPaintsForChecks, 1, "an identical projection needs no new pixels")

        try render(40)
        XCTAssertEqual(view.officialPaintsForChecks, 2, "a different reading must repaint")
        XCTAssertEqual(face.materialRendersForChecks, 1, "a different reading reuses the static face")
        view.retireOfficialPresentation(keepingRefreshHolds: true)
        try render(40)
        XCTAssertEqual(view.officialPaintsForChecks, 3, "a retired projection needs to be admitted before repaint")
        XCTAssertEqual(face.materialRendersForChecks, 1, "normal replacement reuses the prepared material")

        prefs.dockEdge = .left
        try render(40)
        XCTAssertEqual(face.preparationsForChecks, 2, "a new edge must be laid out")
        XCTAssertEqual(face.materialRendersForChecks, 2)
        view.presentationBackingScale = 2
        try render(40)
        XCTAssertEqual(face.preparationsForChecks, 2, "a scale change reuses point geometry")
        XCTAssertEqual(face.materialRendersForChecks, 3, "a scale change needs a new bitmap")
    }

    /// #2392: a fill asks for its own frames only; after the last one the widget is idle again.
    func testNothingIsDrawnAfterARefillEnds() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func render(_ percent: Double, resetAt: Date? = nil) throws {
            let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: percent,
                                              resetsAt: nil, durationSeconds: nil)
            var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [window])
            input.dataState = .fresh
            var refills: [String: TEWidgetRefillFact] = [:]
            if let resetAt { refills["codex"] = TEWidgetRefillFact(windowID: "week", at: resetAt) }
            try view.applyTEWidget([DockInstrumentProjection.evaluate(input, now: now)], layout: TEWidgetLayout(side: 56, count: 1),
                dark: true, locale: "en", marks: [:], topMark: nil, peakIDs: [], failedIDs: [], consentIDs: [], now: now,
                deckOpen: false, refills: refills, playsRefills: true)
        }
        func idle(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
        try render(0)
        idle(0.1)
        XCTAssertEqual(view.teRefillFramesForChecks, 0, "a widget at rest asks for no frame")
        XCTAssertFalse(view.teRefillTimerRunsForChecks)

        try render(100, resetAt: now)
        XCTAssertTrue(view.teRefillTimerRunsForChecks)
        let limit = Date().addingTimeInterval(5)
        while view.teRefillTimerRunsForChecks, Date() < limit { idle(0.02) }
        XCTAssertFalse(view.teRefillTimerRunsForChecks, "the fill ends by itself")
        let frames = view.teRefillFramesForChecks
        XCTAssertGreaterThan(frames, 0)
        XCTAssertLessThanOrEqual(frames, 25, "390 ms at no more than 60 frames a second")
        idle(0.3)
        XCTAssertEqual(view.teRefillFramesForChecks, frames, "nothing is drawn after the last frame")
        for _ in 0..<5 { try render(100, resetAt: now) }
        idle(0.1)
        XCTAssertEqual(view.teRefillFramesForChecks, frames, "nor on a later pass with the same reset")
        XCTAssertFalse(view.teRefillTimerRunsForChecks)
    }

    func testD709TheNormalWidgetUsesTEWithoutASkinPreference() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-settings-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let rows = try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 12)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()

        let view = app.composition.dock.dockView
        let snapshot = await settings.snapshot()
        XCTAssertEqual(snapshot.preferences.skin, .graphite)
        XCTAssertFalse(view.presentedReadingsForChecks.isEmpty)
        XCTAssertNil(view.presentedSkinForChecks)
        XCTAssertEqual(view.bounds.width, 56)
        let ids = Set(view.interactionTargets(edge: .right).map(\.id))
        XCTAssertFalse(ids.isEmpty)
        XCTAssertEqual(ids, Set(view.presentedReadingsForChecks.keys))
        let rowsInSettings = try SettingsCatalogue.rows(preferences: snapshot.preferences, context: .init(), pane: .appearance)
        XCTAssertFalse(rowsInSettings.contains { $0.key == .skin })
    }

    func testD695IneligibleTETilesDoNotClaimActivation() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-activation-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let rows = try HostPairedProjectionTests.rows(weekly: 75)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()

        let dock = app.composition.dock
        let id = try XCTUnwrap(dock.dockView.presentedReadingsForChecks.keys.first)
        XCTAssertFalse(dock.activateTETile("unknown"), "An unknown member cannot consume a press")
        dock.setPresentationAllowed(false)
        XCTAssertFalse(dock.activateTETile(id), "A withdrawn presentation cannot consume a press")
    }

    func testTEReadsShowPendingAndMoveUnreadableToManagementAtEverySize() async throws {
        for (size, side) in [(SettingsSize.small, 48), (.medium, 56), (.large, 64)] {
            try await checkTEReadStates(size: size, side: side)
        }
    }

    func testD732ForecastInvertsTheTileAndAgreesWithTheCardLiveAndOnTape() async throws {
        let wall = Date(timeIntervalSince1970: 1_800_000_000)
        let id = WP15Rows.Member.tight.ref, control = WP15Rows.Member.tightExpiredReserve.ref
        let base = try WP15Rows.snapshot([.tight, .tightExpiredReserve], base: wall)
        var payload = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as? [String: Any])
        var projection = try XCTUnwrap(payload["projection"] as? [String: Any])
        let forecasts = try XCTUnwrap(projection["forecasts"] as? [[String: Any]])
        var forecast = try XCTUnwrap(forecasts.first { $0["subscriptionRef"] as? String == id })
        // The forecast weekly window binds even though the session has less remaining.
        forecast["windowId"] = WP15Rows.weekly
        projection["forecasts"] = [forecast]
        payload["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: payload))

        for (size, side) in [(SettingsSize.small, 48), (.medium, 56), (.large, 64)] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-forecast-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            _ = try await settings.update {
                $0.language = .english; $0.size = size; $0.dockEdge = .right; $0.showPercentages = true
                $0.te.appearance = .night
            }
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
                dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
                makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
            await app.prepare(); app.allowDockPresentation()
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.composition.start()
            let dock = app.composition.dock, view = dock.dockView
            XCTAssertEqual(view.bounds.width, CGFloat(side))
            func checkForecast(percent: String, minutes: Int) throws {
                let tile = try XCTUnwrap(view.interactionAnchor(id))
                let reference = try XCTUnwrap(view.interactionAnchor(control))
                let bitmap = try bitmap(of: view)
                func red(_ x: Int, _ y: Int) -> CGFloat {
                    bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)?.redComponent ?? 0
                }
                XCTAssertGreaterThan(red(Int(tile.maxX) - 2, Int(tile.midY)), 0.8, "\(side): light number band")
                // Only the number band inverts: the rows above and below it stay black.
                let band = TEWidgetLayout.riskBand(side: tile.width)
                XCTAssertLessThan(red(Int(tile.maxX) - 2, Int(tile.minY + band.minY) - 2), 0.2, "\(side): black above the band")
                XCTAssertLessThan(red(Int(tile.maxX) - 2, Int(tile.minY + band.maxY) + 2), 0.2, "\(side): black below the band")
                XCTAssertLessThan(red(Int(reference.maxX) - 2, Int(reference.midY)), 0.2, "\(side): low quota alone stays dark")
                try checkForecastReadout(percent, tile: tile, bitmap: bitmap, viewSize: view.bounds.size)
                let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
                let node = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription." + id })
                let conclusion = "Est. out in \(minutes)m"
                XCTAssertEqual(node.accessibilityValue() as? String, percent)
                XCTAssertTrue(try XCTUnwrap(node.accessibilityHelp()).contains("\(percent) · \(conclusion)"))
                let card = try XCTUnwrap(dock.cardContent(for: id))
                XCTAssertEqual(card.rows.first?.value, conclusion)
                XCTAssertEqual(card.rows.first { $0.id == "quota:" + WP15Rows.weekly }?.value, percent)
            }
            try checkForecast(percent: "42%", minutes: 40)
            XCTAssertEqual(try dock.cardContent(for: control)?.rows.first?.value, "Quota available")
            dock.setTETapePreview(wall.addingTimeInterval(20 * 60))
            try checkForecast(percent: "21%", minutes: 20)
            dock.setTETapePreview(wall.addingTimeInterval(60 * 60))
            let tile = try XCTUnwrap(view.interactionAnchor(id))
            let expired = try XCTUnwrap(bitmap(of: view).colorAt(x: Int(tile.maxX) - 2, y: Int(tile.midY))?.usingColorSpace(.sRGB))
            XCTAssertLessThan(expired.redComponent, 0.2, "preview at exhaustion keeps the restoration state")
            XCTAssertEqual(try dock.cardContent(for: id)?.rows.first?.value, "Used up")
            dock.setTETapePreview(nil)
            try checkForecast(percent: "42%", minutes: 40)
        }
    }

    private func checkForecastReadout(_ percent: String, tile: CGRect, bitmap: NSBitmapImageRep, viewSize: CGSize) throws {
        let size: CGFloat = tile.width <= 48 ? 16 : tile.width <= 56 ? 19 : 22
        let top: CGFloat = tile.width <= 48 ? 15 : tile.width <= 56 ? 17 : 19
        let readout = CGRect(x: tile.minX + 4, y: tile.minY + top, width: tile.width - 7, height: size + 6)
        let band = TEWidgetLayout.riskBand(side: tile.width).offsetBy(dx: tile.minX, dy: tile.minY)
        let expected = try self.bitmap(size: viewSize) {
            // The light band contains a black number and a #3a3a38 percent sign.
            DockInstrumentView.teWidgetLegendInk.setFill()
            band.fill()
            let digits = NSMutableAttributedString(string: String(percent.dropLast()), attributes: [
                .font: StaticDockPreviewHost.teWidgetFont(size, .bold), .foregroundColor: NSColor.black
            ])
            digits.append(NSAttributedString(string: " %", attributes: [
                .font: StaticDockPreviewHost.teWidgetFont(tile.width > 56 ? 12 : 11, .medium),
                .foregroundColor: NSColor(srgbRed: 58 / 255, green: 58 / 255, blue: 56 / 255, alpha: 1)
            ]))
            digits.draw(in: readout)
        }
        // The caller checks the dark glass outside the band. Compare the band itself against its opaque reference.
        let bandReadout = readout.intersection(band)
        var darkestExpected: CGFloat = 1
        var greatestDifference: CGFloat = 0
        for y in Int(bandReadout.minY)..<Int(bandReadout.maxY) {
            for x in Int(readout.minX)..<Int(tile.maxX) - 1 {
                let actual = try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
                let target = try XCTUnwrap(expected.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
                darkestExpected = min(darkestExpected, target)
                greatestDifference = max(greatestDifference, abs(actual - target))
            }
        }
        XCTAssertLessThan(darkestExpected, 0.2, "The reference contains visible percentage digits")
        XCTAssertLessThanOrEqual(greatestDifference, 2.0 / 255, "\(tile.width): \(percent) on the number band with no forecast mark")
    }

    private func bitmap(of view: DockInstrumentView) throws -> NSBitmapImageRep {
        try bitmap(size: view.bounds.size) { view.draw(view.bounds) }
    }

    private func bitmap(size: CGSize, drawing draw: () -> Void) throws -> NSBitmapImageRep {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width),
            height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: size.height)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        draw()
        return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
    }

    func testTEOverageUsesTheWireWindowAndKeepsItsIncludedQuotaEmpty() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-overage-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["zh-CN"])
        _ = try await settings.update {
            $0.language = .chinese
            $0.showPercentages = true
            $0.percentageMode = .used
        }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let rows = try HostPairedProjectionTests.rows(weekly: 0, weeklyDeadline: "2026-12-02T01:00:00Z",
            includeSession: false, weeklyFull: true, weeklyObservedAt: "2026-12-02T00:00:00Z")
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()

        let dock = app.composition.dock
        let view = dock.dockView
        let id = try XCTUnwrap(view.presentedReadingsForChecks.keys.first)
        let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        let node = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription." + id })
        let copy = "超额按量 · 1时后恢复"
        XCTAssertTrue(try XCTUnwrap(node.accessibilityHelp()).contains("0% · \(copy)"))
        let card = try XCTUnwrap(dock.cardContent(for: id))
        let quota = try XCTUnwrap(card.rows.first { $0.kind == .quota })
        XCTAssertEqual(quota.value, "0%")
        XCTAssertEqual(quota.fillFraction, 0)
        XCTAssertEqual(quota.detail, copy)
        XCTAssertEqual(card.rows.first { $0.id == "te.conclusion" }?.value, "现在能用：合成账户（按量）")
    }

    private func checkTEReadStates(size: SettingsSize, side: Int) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-widget-state-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update {
            $0.size = size
            $0.dockEdge = .right
            $0.showPercentages = true
        }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let rows = try HostPairedProjectionTests.rows(weekly: 75)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()

        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        let dock = app.composition.dock
        let view = dock.dockView
        XCTAssertEqual(view.bounds.width, CGFloat(side))
        let id = try XCTUnwrap(view.presentedReadingsForChecks.keys.first)
        func deliver(_ state: String, sequence: Int) async throws {
            var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [String: Any])
            object["sequence"] = sequence
            var projection = try XCTUnwrap(object["projection"] as? [String: Any])
            var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            row["state"] = state
            if state == "failed" {
                row["reason"] = ["code": "not_signed_in", "text": ["en": "Not signed in", "zh": "未登录"]]
            }
            account["valueState"] = "none"
            account["windows"] = []
            row["accounts"] = [account]
            projection["rows"] = [row]
            object["projection"] = projection
            let data = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: data), delivery: context)
            await app.composition.store.consume(.rowsChanged(reply, invalidRowCount: 0))
        }
        func help() throws -> String {
            let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let node = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription." + id })
            return try XCTUnwrap(node.accessibilityHelp())
        }
        func readoutPixels() throws -> [[CGFloat]] {
            let tile = try XCTUnwrap(view.interactionAnchor(id))
            let bitmap = try bitmap(of: view)
            // The larger numeral sits lower. End the crop above the quota bar at each tile size.
            return (Int(tile.minY) + 18..<Int(tile.maxY) - 17).map { y in
                (Int(tile.minX) + 3..<Int(tile.maxX) - 3).map { x in
                    bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)?.redComponent ?? 0
                }
            }
        }

        try await deliver("pending", sequence: 8)
        XCTAssertEqual(app.composition.presentedContent.snapshot.presentationRows[id]?.cardReadingState, .loading)
        XCTAssertEqual(try dock.cardContent(for: id)?.sourceAndAge, WidgetCardText.reading.value(.english))
        XCTAssertTrue(try help().contains("Reading"))
        XCTAssertNil(view.presentedReadingsForChecks[id]?.remainingPercent)
        let pending = try readoutPixels()
        XCTAssertTrue(pending.contains { row in row.filter { (0.35...0.75).contains($0) }.count >= 4 },
                      "\(size.rawValue) pending paints the muted dash")
        XCTAssertFalse(pending.joined().contains { $0 > 0.8 }, "\(size.rawValue) pending has no reversed badge")

        try await deliver("failed", sequence: 9)
        XCTAssertNil(app.composition.presentedContent.snapshot.presentationRows[id])
        XCTAssertNil(try dock.cardContent(for: id))
        XCTAssertNil(view.presentedReadingsForChecks[id])
        XCTAssertNil(view.interactionAnchor(id))
        let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        XCTAssertFalse(nodes.contains { $0.accessibilityIdentifier() == "dock.subscription." + id })
        let managed = try XCTUnwrap(app.currentSettingsContext.subscriptions.first { $0.id == id })
        XCTAssertEqual(managed.source, .unavailable)
        XCTAssertEqual(managed.causeCode, "not_signed_in")
    }

    /// macrev2-1201-1 (G3-161): through the official normal entry, a newer rows delivery replaces the admitted content
    /// by clearing and reinstalling it in one driver step. The clear used to retire the face and redraw an empty Dock
    /// first, so even an unchanged delivery painted twice and re-laid the geometry. Invariant: identical displayed
    /// readings paint nothing; a quota change repaints without new geometry or material; privacy still clears all.
    func testNormalEntryReplacementPaintsOnlyChangedReadings() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-face-idle-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let rows = try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 12)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, edition: .official, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: rows) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.composition.start()
        let composition = app.composition, dock = composition.dock
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        func deliver(_ next: WireRowsSnapshot) async throws {
            await composition.store.consume(.rowsChanged(try EngineReply(envelope: .init(sessionId: context.sessionID,
                storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: next), delivery: context), invalidRowCount: 0))
        }
        XCTAssertFalse(composition.presentedContent.snapshot.inputs.isEmpty, "the admitted rows are on the widget")
        XCTAssertGreaterThan(dock.officialFacePaintsForChecks, 0, "the official face is drawn")
        let paints = dock.officialFacePaintsForChecks, catalogue = dock.catalogueReportsForChecks
        let preparations = T2ProductionAppearance.preparationsTotalForChecks
        let materials = T2ProductionAppearance.materialRendersTotalForChecks

        try await deliver(try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 12, sequence: 8))
        XCTAssertEqual(dock.officialFacePaintsForChecks, paints, "a newer sequence with the same readings paints nothing")
        XCTAssertEqual(T2ProductionAppearance.preparationsTotalForChecks, preparations, "and builds no geometry")
        XCTAssertEqual(T2ProductionAppearance.materialRendersTotalForChecks, materials, "and renders no material")
        XCTAssertEqual(dock.catalogueReportsForChecks, catalogue, "and reports no catalogue change")
        XCTAssertFalse(composition.presentedContent.snapshot.inputs.isEmpty)

        let shown = dock.dockView.presentedReadingsForChecks
        XCTAssertFalse(shown.isEmpty, "the unchanged readings are still presented")
        let anchors = shown.keys.map { dock.dockView.interactionAnchor($0) }
        XCTAssertTrue(anchors.allSatisfy { $0 != nil })
        try await deliver(try HostPairedProjectionTests.rows(weekly: 40, secondWeekly: 12, sequence: 9))
        XCTAssertGreaterThan(dock.officialFacePaintsForChecks, paints, "a quota change repaints")
        XCTAssertEqual(T2ProductionAppearance.preparationsTotalForChecks, preparations, "with the same layout")
        XCTAssertEqual(T2ProductionAppearance.materialRendersTotalForChecks, materials, "and the same static material")
        XCTAssertNotEqual(dock.dockView.presentedReadingsForChecks, shown, "the new reading is presented")
        XCTAssertEqual(shown.keys.map { dock.dockView.interactionAnchor($0) }, anchors, "the tiles keep their hit targets")

        // Control: a privacy withdrawal clears both the readings and their hit targets.
        await composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertTrue(composition.presentedContent.snapshot.inputs.isEmpty, "nothing private stays after a clear")
        XCTAssertTrue(dock.dockView.presentedReadingsForChecks.isEmpty, "the face no longer shows the old values")
        XCTAssertTrue(shown.keys.allSatisfy { dock.dockView.interactionAnchor($0) == nil })
    }
}
