// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanShellInterface
@_spi(DockResourceChecks) import ModelPlanTEShell
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

@MainActor private final class StillSchedule: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

/// #2608: approved TE behaviours, one test per line.
@MainActor final class TEApprovedBehaviourTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)

    func testReduceMotionOffKeepsTheNativeDeckMoving() throws {
        _ = NSApplication.shared
        func appearance(reduce: Bool) -> CockpitAppearance {
            .init(theme: .day, locale: .en, profile: .full, reduceMotion: reduce, skin: .teSilver, teMotionOff: !reduce)
        }
        let deck = try NativeDeckMount(appearance: appearance(reduce: false))
        deck.update(appearance(reduce: false))
        deck.apply(.init(context: "motion", viewRevision: 1, lamps: [], disabled: [], currentTier: .h,
                         a11ySummary: ""))
        XCTAssertFalse(deck.input.knob.reduceMotion)
        XCTAssertFalse(deck.input.lever.reduceMotion)
        deck.update(appearance(reduce: true))
        XCTAssertTrue(deck.input.knob.reduceMotion)
    }

    func testDeckContrastFollowsEitherSettingAndClearsWhenBothAreOff() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("deck-contrast-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: store)
        let settings = SettingsApplicationCoordinator(store: store) { owner.applySettingsAppearance($0) }
        await settings.reload()
        XCTAssertFalse(owner.appearance.teContrast)
        var system = SettingsEnvironment()
        system.increaseContrast = true
        settings.update(environment: system)
        XCTAssertTrue(owner.appearance.teContrast)
        _ = try await store.update { $0.te.contrast = true }
        await settings.reload()
        XCTAssertTrue(owner.appearance.teContrast)
        system.increaseContrast = false
        settings.update(environment: system)
        XCTAssertTrue(owner.appearance.teContrast)
        _ = try await store.update { $0.te.contrast = false }
        await settings.reload()
        XCTAssertFalse(owner.appearance.teContrast)
    }

    func testSteadyLampChoiceReachesTheCockpitAppearance() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("steady-lamp-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: store)
        owner.adoptAppearance(await store.snapshot(), applied: nil)
        XCTAssertFalse(owner.appearance.teSteadyLamp)
        _ = try await store.update { $0.te.runLamp = .steady }
        owner.adoptAppearance(await store.snapshot(), applied: nil)
        XCTAssertTrue(owner.appearance.teSteadyLamp)
    }

    /// Drawn off screen into a 2x context there is no window to read the scale from. The plate still has to be drawn at 2x:
    /// a 1x plate stretched to twice its size shows the grain at twice the size and loses the one-pixel bright edge.
    func testWidgetDrawnOffScreenAtTwoTimesTakesTheTwoTimesPlate() throws {
        guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("No Metal device") }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let layout = TEWidgetLayout(side: 56, count: 1), body = layout.body
        try view.applyTEReadings([try workingReading()], layout: layout, dark: false, now: base)
        func twoTimes(_ draw: () -> Void) throws -> NSBitmapImageRep {
            let height = Int(view.bounds.height) * 2
            let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width) * 2, height: height,
                bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: 2, y: -2)
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            draw()
            return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        }
        let shown = try twoTimes { TECompactPlate.withFinishedPictures { view.draw(view.bounds) } }
        let plate = try XCTUnwrap(TECompactPlate.withFinishedPictures {
            TECompactPlate().image(.widget(dockedTo: nil), size: body.size, radius: 9, dark: false, scale: 2,
            keys: [layout.topKey.offsetBy(dx: -body.minX, dy: -body.minY)],
            cells: layout.tiles.map { $0.offsetBy(dx: -body.minX, dy: -body.minY) })
        })
        let expected = try twoTimes {
            plate.draw(in: body, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        // The bare footer left of the grip, in device pixels.
        var difference: CGFloat = 0, samples: CGFloat = 0
        for y in Int(body.maxY - 6) * 2..<Int(body.maxY - 2) * 2 {
            for x in Int(body.minX + 6) * 2..<Int(body.minX + 16) * 2 {
                difference += abs(try XCTUnwrap(shown.colorAt(x: x, y: y)).redComponent
                    - XCTUnwrap(expected.colorAt(x: x, y: y)).redComponent)
                samples += 1
            }
        }
        XCTAssertLessThan(difference / samples, 1.0 / 255)
    }

    private func workingReading() throws -> DockInstrumentReading {
        let end = base.addingTimeInterval(7_200)
        var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [
            DockQuotaWindowInput(id: "session", period: .fiveHour, label: "5h",
                                 remainingPercent: 60, resetsAt: end, durationSeconds: 18_000),
        ])
        input.dataState = .fresh
        input.working = .init(subscriptionID: "codex", bindingVerified: true, fresh: true,
                              observedOutput: true, expiresAt: end)
        return try DockInstrumentProjection.evaluate(input, now: base)
    }

    private func pixel(_ view: DockInstrumentView, _ point: CGPoint, plate: NSImage? = nil,
                       waitForPlate: Bool = true) throws -> NSColor {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width),
            height: Int(view.bounds.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        if let plate {
            plate.draw(in: view.bounds, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        } else if waitForPlate {
            TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
        } else {
            view.draw(view.bounds)
        }
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        return try XCTUnwrap(bitmap.colorAt(x: Int(point.x), y: Int(point.y))?.usingColorSpace(.sRGB))
    }

    func testDeckPrewarmFollowsDeliveryOrFirstDrawAndKeepsAnEarlyClick() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let package = root.appendingPathComponent("ModelPlan.app")
        let contents = package.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: [CommunityConsentBundleIdentity.ownerTestKey: true],
                                           format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
        let bundle = root.appendingPathComponent("page")
        try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
        let html = Data("<!doctype html><title>deck</title>".utf8)
        try html.write(to: bundle.appendingPathComponent("index.html"))
        // As in the app: a TE window builds only from an official page, and discards any other one as it opens.
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "official", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: bundle.appendingPathComponent("bundle-manifest.json"))
        let verified = try VerifiedCockpitBundle(root: bundle, manifestSHA256: VerifiedCockpitBundle.digest(manifest),
                                                 allowOfficial: true)
        let settings = try SettingsStore(url: root.appendingPathComponent("settings.json"))

        for (scene, shown, click, missingDelivery) in [
            ("tile-current-s-m", false, false, false), ("widget-none", true, false, false),
            ("tile-current-s-m", true, false, false), ("tile-current-s-m", true, true, false),
            ("tile-current-s-m", true, false, true)
        ] {
            let (rows, _) = try WidgetTableRow.live(WidgetTableRow.scene(scene))
            let view = DockInstrumentView(frame: .zero)
            let owner = CockpitConsoleOwner(bundle: package, settingsStore: settings)
            XCTAssertTrue(owner.usesTE)
            owner.hasVisibleWidgetRows = { shown && view.hasTEWidgetRows }
            view.onFirstTERowsDrawn = { [weak owner] in owner?.widgetRowsDrawn() }
            let coordinator = EngineCockpitCoordinator { [weak owner] context in
                guard let owner else { throw CockpitBridgeError.unavailable }
                return owner.makePage(context: context, verified: verified)
            }
            owner.coordinator = coordinator
            let store = EngineStore()
            let client = WP15Engine(store: store, rows: rows)
            coordinator.bind(client: client)
            defer { coordinator.close(); view.dispose(); withExtendedLifetime(client) {} }
            let fanout = CockpitStoreFanout(store: store, cockpit: coordinator, owner: owner)
            let context = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                                                floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
            await fanout.consume(.context(context))
            if click {
                coordinator.open()
                XCTAssertTrue(coordinator.presented)
                XCTAssertNotNil(owner.currentPage)
            }
            owner.startPrewarm(applied: { nil })
            owner.releasePrewarm()
            let end = ContinuousClock.now + .seconds(2)
            while !owner.bundleReadyForPrewarm && ContinuousClock.now < end { await Task.yield() }
            XCTAssertTrue(owner.bundleReadyForPrewarm)
            XCTAssertFalse(coordinator.prewarmEnabled)
            if click { XCTAssertTrue(try XCTUnwrap(owner.currentPage).keepClearedPageAfterClose) }
            if missingDelivery {
                let deadline = ContinuousClock.now + .seconds(7)
                while !coordinator.prewarmEnabled && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertTrue(coordinator.prewarmEnabled)
                continue
            }
            let readings = scene == "widget-none" ? [] : [try workingReading()]
            try view.applyTEReadings(readings, layout: TEWidgetLayout(side: 56, count: 1), dark: true, now: base)
            XCTAssertEqual(view.hasTEWidgetRows, scene != "widget-none")
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                                                       consentGeneration: 1, data: rows), delivery: context)
            await fanout.consume(.rowsChanged(reply, invalidRowCount: rows.projection.invalidRowCount))
            XCTAssertEqual(coordinator.prewarmEnabled, !shown || scene == "widget-none")
            if shown && scene != "widget-none" {
                view.tePlate = TECompactPlate { _, _ in }
                _ = try pixel(view, CGPoint(x: 8, y: 8), waitForPlate: false)
                XCTAssertTrue(view.isWaitingForTEPlate)
                XCTAssertTrue(coordinator.prewarmEnabled)
            }
        }
    }

    func testSteadyLampStopsTheWidgetLampBreathing() throws {
        let reading = try workingReading()
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let layout = TEWidgetLayout(side: 56, count: 1)
        let tile = try XCTUnwrap(layout.tiles.first)
        let lamp = CGPoint(x: tile.maxX - 6, y: tile.minY + 6)
        func brightness(steady: Bool, at time: TimeInterval) throws -> CGFloat {
            try view.applyTEReadings([reading], layout: layout, dark: true, now: base, steadyLamp: steady)
            view.teActivityTimeForChecks = time
            return try pixel(view, lamp).redComponent
        }
        XCTAssertGreaterThan(try brightness(steady: false, at: 0), try brightness(steady: false, at: 2.4) + 0.2)
        XCTAssertEqual(try brightness(steady: true, at: 0), try brightness(steady: true, at: 2.4), accuracy: 0.02)
    }

    func testWidgetTopLampIsWhiteForUnreadAndUnlitWhenOffOnBothBodies() throws {
        let reading = try workingReading()
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let layout = TEWidgetLayout(side: 56, count: 1)
        let key = layout.topKey
        let lamp = CGPoint(x: key.maxX - 7.5, y: key.minY + 9)
        // Just outside the lamp, where only its bloom can reach, and bare cap far from it.
        let bloom = CGPoint(x: lamp.x - 2.5, y: lamp.y)
        let cap = CGPoint(x: key.minX + 8, y: lamp.y)
        for dark in [false, true] {
            try view.applyTEReadings([reading], layout: layout, dark: dark, now: base)
            XCTAssertLessThan(try pixel(view, lamp).greenComponent, 0.75, "off is not lit, dark=\(dark)")
            // Key grain has sigma 0.28 times the metal's (0.91 silver, 0.42 black in
            // 8-bit levels). Compare the same pixel before the lens is drawn. Only
            // the flat fallback can use a different point on the cap as its control.
            let bare: CGFloat
            if let plate = view.tePlateForChecks {
                bare = try pixel(view, bloom, plate: plate).greenComponent
            } else {
                bare = try pixel(view, cap).greenComponent
            }
            XCTAssertEqual(try pixel(view, bloom).greenComponent, bare,
                           accuracy: 0.005, "off has no glow, dark=\(dark)")
            view.setTEWidgetUnread(true)
            XCTAssertGreaterThan(try pixel(view, lamp).greenComponent, 0.85, "unread is white, dark=\(dark)")
            XCTAssertGreaterThan(try pixel(view, bloom).greenComponent, bare + 0.02,
                                 "unread glows on the cap, dark=\(dark)")
            view.setTEWidgetDeckOpen(true)
            // The hot core is almost white in both colours; the light round it carries the colour.
            let glow = try pixel(view, bloom)
            XCTAssertGreaterThan(glow.redComponent, glow.greenComponent + 0.08, "the open Deck stays orange, dark=\(dark)")
        }
    }

    /// Read at 2x, where the dark face and its lower lip have separate pixels.
    func testWidgetTopLampOffIsASmallLensOnBothBodies() throws {
        let reading = try workingReading()
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let layout = TEWidgetLayout(side: 56, count: 1)
        let key = layout.topKey
        for dark in [false, true] {
            try view.applyTEReadings([reading], layout: layout, dark: dark, now: base)
            let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width) * 2,
                height: Int(view.bounds.height) * 2, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.translateBy(x: 0, y: view.bounds.height * 2)
            context.scaleBy(x: 2, y: -2)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
            NSGraphicsContext.restoreGraphicsState()
            let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
            // Points from the key's top right corner; the lamp is 3 pt wide from (maxX - 9, minY + 7.5).
            func green(_ fromRight: CGFloat, _ fromTop: CGFloat) throws -> CGFloat {
                try XCTUnwrap(bitmap.colorAt(x: Int((key.maxX - fromRight) * 2), y: Int((key.minY + fromTop) * 2))?
                    .usingColorSpace(.sRGB)).greenComponent
            }
            let cap = try green(12, 9), face = try green(7.25, 9.25)
            let lip = try green(7.25, 10.75)
            XCTAssertLessThan(face, cap - 0.05, "the unlit lens stays dark on the rocket key, dark=\(dark)")
            XCTAssertGreaterThan(lip, try green(12, 10.75), "the lower lip catches light, dark=\(dark)")
        }
    }

    /// A widget parked on the right edge of a 1400 x 900 display, past the arrival guard, ready to be carried.
    private func parkedWidget() throws -> (controller: DockEdgeController, start: CGRect) {
        let display = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1400, height: 900),
                                      visibleFrame: CGRect(x: 0, y: 70, width: 1400, height: 800))
        let layouts = DockEdgeGeometry.allowedEdges.map { edge in
            DockEdgeLayout(displayID: "A", edge: edge,
                           expandedSize: edge.isHorizontal ? CGSize(width: 160, height: 80) : CGSize(width: 80, height: 160),
                           sliverLength: 110, sliverThickness: 4, hoverRects: [])
        }
        var clock = 0.0
        let controller = DockEdgeController(preference: .init(displayID: "A"), clock: { clock },
            scheduler: StillSchedule(), read: {
                var sample = DockEdgeEnvironment(displays: [display], layouts: layouts, primaryDisplayID: "A",
                                                 pointer: CGPoint(x: 700, y: 400))
                sample.presence.autoHide = false
                return sample
            }, position: PulseDockPositioning.resolve)
        controller.carriesWidget = true
        controller.start()
        clock += 1
        let start = try XCTUnwrap(controller.presentation?.paintedFrame)
        controller.dragRegions = .init(body: CGPath(rect: CGRect(origin: .zero, size: start.size), transform: nil),
                                       excludedControls: [])
        return (controller, start)
    }

    func testGripHasANativeTipAndKeyboardHelpInBothOrientations() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for horizontal in [false, true] {
            for (locale, words, keyboard) in [("en", "Drag to move the Quota Bar", "Settings"), ("zh", "拖动可移动额度条", "设置")] {
                let layout = TEWidgetLayout(side: 56, count: 1, horizontal: horizontal)
                try view.applyTEReadings([try workingReading()], layout: layout, dark: false, locale: locale, now: base)
                XCTAssertEqual(view.registeredGripRects, [layout.dragStrip])
                let tag = try XCTUnwrap(view.gripTipTagsForChecks.first)
                let point = CGPoint(x: layout.grip.midX, y: layout.grip.midY)
                XCTAssertEqual(view.view(view, stringForToolTip: tag, point: point, userData: nil), words)
                let children = try XCTUnwrap(view.accessibilityChildren() as? [NSAccessibilityElement])
                let grip = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.grip.0" })
                let help = try XCTUnwrap(grip.accessibilityHelp())
                XCTAssertTrue(help.hasPrefix(words))
                XCTAssertTrue(help.contains("Tab"))
                XCTAssertTrue(help.contains(keyboard))
                view.registerGripRects([])
                XCTAssertEqual(view.view(view, stringForToolTip: tag, point: point, userData: nil), "")
                XCTAssertNil(grip.accessibilityHelp())
            }
        }
    }

    func testGripCursorFollowsTheActualCarryAndRelease() throws {
        let (controller, start) = try parkedWidget()
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose(); controller.stop(); NSCursor.arrow.set() }
        let layout = TEWidgetLayout(side: 56, count: 1)
        try view.applyTEReadings([try workingReading()], layout: layout, dark: true, now: base)
        controller.dragRegions = try XCTUnwrap(view.registeredDragRegions(excluding: [layout.topKey]))
        view.backgroundDragDelegate = controller
        let grip = CGPoint(x: layout.grip.midX, y: layout.grip.midY)
        let global = CGPoint(x: start.midX, y: start.midY)
        view.updateDragCursor(at: grip)
        XCTAssertEqual(NSCursor.current, .openHand)
        XCTAssertTrue(view.performPointerDown(atLocal: grip, global: global))
        let carried = CGPoint(x: global.x - 100, y: global.y)
        view.performPointerDrag(atLocal: grip, global: carried)
        XCTAssertEqual(NSCursor.current, .closedHand)
        view.performPointerUp(atLocal: grip, global: carried)
        XCTAssertEqual(NSCursor.current, .openHand)
        view.updateDragCursor(at: CGPoint(x: layout.topKey.midX, y: layout.topKey.midY))
        XCTAssertEqual(NSCursor.current, .arrow)
    }

    func testWidgetCarrySnapsAtTwelveReleasesPastEighteenAndEscapeReturns() throws {
        let (controller, start) = try parkedWidget()
        defer { controller.stop() }
        var commits: [DockEdgePreference] = []
        controller.onCommittedPlacement = { commits.append($0) }
        XCTAssertTrue(controller.beginBackgroundMove(local: CGPoint(x: 40, y: 80),
                                                     global: CGPoint(x: start.midX, y: start.midY)))
        // The gap between the carried frame and the right edge.
        func carry(_ gap: CGFloat) throws -> CGFloat {
            controller.updateBackgroundMove(global: CGPoint(x: start.midX - gap, y: start.midY))
            return 1400 - (try XCTUnwrap(controller.presentation?.carriedFrame)).maxX
        }
        XCTAssertEqual(try carry(18), 0, accuracy: 0.01, "held to 18")
        XCTAssertEqual(try carry(19), 19, accuracy: 0.01, "released past 18")
        XCTAssertEqual(try carry(15), 15, accuracy: 0.01, "15 does not re-arm")
        XCTAssertEqual(try carry(12), 0, accuracy: 0.01, "12 re-arms")
        XCTAssertEqual(try carry(200), 200, accuracy: 0.01)
        controller.cancelBackgroundMove()
        XCTAssertEqual(controller.presentation?.paintedFrame, start, "Escape returns to the start")
        XCTAssertTrue(commits.isEmpty)
    }

    /// At a corner the carried frame reaches two edges. Grabbed near its top, it hangs further past the bottom than
    /// past the left edge, and the pointer (2 pt from the left, 14 pt from the bottom) still picks the left.
    func testWidgetCarryIntoACornerTakesTheEdgeNearestThePointer() throws {
        let (controller, start) = try parkedWidget()
        defer { controller.stop() }
        XCTAssertTrue(controller.beginBackgroundMove(local: CGPoint(x: 40, y: 10),
                                                     global: CGPoint(x: start.midX, y: start.maxY - 10)))
        controller.updateBackgroundMove(global: CGPoint(x: 2, y: 70 + 14))
        XCTAssertEqual(controller.presentation?.placement?.edge, .left)
        controller.cancelBackgroundMove()
    }
}
