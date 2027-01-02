// SPDX-License-Identifier: MIT
// Issue #3048: pictures of the TE widget's hover card beside the widget as it slides from one cell to another: at rest at
// the first cell, just after the change to the second one (whose card is taller), halfway, and at rest there; the widget
// docked right, docked left and floating; silver and black, en and zh-CN, 2x. The engine's rows are synthetic, built from the checked-in wire
// capture. The app's normal entry places and moves the card in its own panel; the widget's and the card's views are drawn
// at the places of their windows. The card's shadow is a window of its own and is not drawn here
// (CardMovementStateTableTests measures it). frames.json holds both frames of every picture, in screen points.
// The capture is skipped unless the design-captures workflow sets the output directory; the other two tests run with the
// GUI tests. It lives with the tests so that the hosted compile of a pull request type-checks it.
import AppKit
import ModelPlanTEShell
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanShell
import ModelPlanShellInterface
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

private actor CardSlideEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    let rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "card-slide", floor: .init(storeEpoch: "card-slide", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    private func publish() async throws {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        try await publish()
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        try await publish()
        return .init(requestID: .string("card-slide-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class CardSlideNoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}
@MainActor final class CardSlideClock { var elapsed = 10.0, wall = Date(), move = 100.0 }
@MainActor final class CardSlidePointer { var at = CGPoint(x: 600, y: 450) }
enum CardSlidePlace: String, CaseIterable { case right, left, floating }

@MainActor final class DesignCapture3048: XCTestCase {
    static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let locales: [(name: String, language: SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]
    private static let states = ["1-open", "2-just-changed", "3-halfway", "4-moved"]
    private static let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
                                                visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)

    private static func file(_ place: CardSlidePlace, _ finish: String, _ locale: String, _ state: String) -> String {
        "card-slide-\(place.rawValue)-\(finish)-\(locale)-\(state).png"
    }

    /// One state of the card: both windows' frames on the screen and what their views draw.
    private struct Taken {
        let state: String
        let widget: CGRect, card: CGRect
        let widgetImage: CGImage, cardImage: CGImage
    }

    func testHostedDesignCapture3048CardSlide() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else {
            throw XCTSkip("Design captures require an explicit output directory")
        }
        let out = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try setSystemReduceMotionOff()
        var frames: [String: [String: [Double]]] = [:]
        for place in CardSlidePlace.allCases {
            for finish in Self.finishes {
                for locale in Self.locales {
                    let taken = try await take(place, finish.appearance, locale.language)
                    try write(taken, place, finish.name, locale.name, to: out)
                    for shot in taken {
                        frames[Self.file(place, finish.name, locale.name, shot.state)] = [
                            "widget": [shot.widget.minX, shot.widget.minY, shot.widget.width, shot.widget.height].map { Double($0) },
                            "card": [shot.card.minX, shot.card.minY, shot.card.width, shot.card.height].map { Double($0) },
                        ]
                    }
                }
            }
        }
        try JSONSerialization.data(withJSONObject: frames, options: [.prettyPrinted, .sortedKeys])
            .write(to: out.appendingPathComponent("frames.json"))
    }

    /// Needs no output directory: the capture's files are exactly the registry's outputs.
    func testCaptureListMatchesTheRegistry() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/native/tools/ci/design-captures.d/3048-te-card-slide.json").standardizedFileURL
        let scenario = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let outputs = try XCTUnwrap(scenario["outputs"] as? [String])
        var written = ["frames.json"]
        for place in CardSlidePlace.allCases {
            for finish in Self.finishes {
                for locale in Self.locales {
                    written += Self.states.map { Self.file(place, finish.name, locale.name, $0) }
                }
            }
        }
        XCTAssertEqual(written.sorted(), outputs.sorted())
    }

    /// Needs no output directory either: one scene of each place of the widget goes all the way, so a change that breaks
    /// the capture shows before somebody asks for the pictures.
    func testOneSceneOfEachPlaceGoesFromCellToCell() async throws {
        try setSystemReduceMotionOff()
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("design-3048-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: out) }
        for place in CardSlidePlace.allCases {
            let taken = try await take(place, .day, .english)
            XCTAssertEqual(taken.map(\.state), Self.states, place.rawValue)
            XCTAssertEqual(taken[0].card, taken[1].card, "\(place.rawValue): the new words before the card has moved")
            XCTAssertNotEqual(taken[1].card, taken[2].card, "\(place.rawValue): on the way")
            XCTAssertNotEqual(taken[2].card, taken[3].card, "\(place.rawValue): then at rest")
            XCTAssertGreaterThan(taken[3].card.height, taken[0].card.height, "\(place.rawValue): the second card is taller")
            try write(taken, place, "silver", "en-US", to: out)
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: out.path).count,
                       CardSlidePlace.allCases.count * Self.states.count)
    }

    // MARK: - The app

    /// Hosted Macs run with Reduce Motion on, so the card would not slide: NSWorkspace answers `false` until the test ends.
    func setSystemReduceMotionOff() throws {
        let method = try XCTUnwrap(class_getInstanceMethod(type(of: NSWorkspace.shared),
            #selector(getter: NSWorkspace.accessibilityDisplayShouldReduceMotion)))
        let off: @convention(block) (AnyObject) -> Bool = { _ in false }
        let original = method_setImplementation(method, imp_implementationWithBlock(off))
        tearDownOnMain { _ = method_setImplementation(method, original) }
    }

    /// Three subscriptions; the second one has a five-hour quota beside the weekly one, so its card is taller.
    private func rows() throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let observed = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60))
        let reset = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3 * 86_400 + 5 * 3600 + 600))
        let members = [("codex", "openai", "Codex"), ("claude-code", "claude", "Claude"), ("zcode", "zhipu", "ZCode")]
        projection["rows"] = members.enumerated().map { order, item -> [String: Any] in
            var row = template
            row["id"] = item.0; row["order"] = order + 1; row["vendorKey"] = item.1
            row["name"] = ["en": item.2, "zh": item.2]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["expiresAt"] = "2099-01-01T00:00:00Z"
            var copy = account
            copy["subscriptionRef"] = String(format: "%016x", order + 1)
            copy["valueState"] = "current"; copy["freshUntil"] = "2099-01-01T00:00:00Z"
            if var windows = copy["windows"] as? [[String: Any]], !windows.isEmpty {
                windows[0]["remainingPercent"] = [12, 62, 76][order]; windows[0]["role"] = "weekly"
                windows[0]["durationSeconds"] = 604_800; windows[0]["limitKey"] = "weekly"; windows[0]["poolKey"] = "main"
                windows[0]["current"] = true; windows[0]["observedAt"] = observed
                windows[0]["resetsAt"] = reset; windows[0]["validUntil"] = reset
                windows[0].removeValue(forKey: "modelScope")
                var quotas = [windows[0]]
                if order == 1 {
                    var short = windows[0]
                    short["id"] = "short"; short["role"] = "session"; short["durationSeconds"] = 18_000
                    short["limitKey"] = "five_hour"; short["remainingPercent"] = 80
                    let soon = ISO8601DateFormatter().string(from: Date().addingTimeInterval(2 * 3600))
                    short["resetsAt"] = soon; short["validUntil"] = soon
                    quotas.append(short)
                }
                copy["windows"] = quotas; copy["route"] = "runtime_rpc"; copy["observedAt"] = observed
            }
            row["accounts"] = [copy]
            return row
        }
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }

    /// Start the normal entry, open the first cell's card and keep the app alive for the capture.
    func withOpenCard<Result>(_ place: CardSlidePlace, _ appearance: SettingsTheme, _ language: SettingsLanguage,
                              reduced: Bool, capture: @MainActor (StaticDockPreviewHost, DockInstrumentView, [String],
                                  CardSlidePointer, CardSlideClock) async throws -> Result) async throws -> Result {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-3048-app-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = place == .left ? .left : .right; p.size = .medium; p.magnification = .none
            if place == .floating { p.dockFloating = true; p.dockFloatingSpot = SettingsDockFloating(x: 700, ratio: 0.5) }
            p.motion = reduced ? .on : .off; p.language = language; p.te.appearance = appearance; for _ in 0..<16 { p.onboarding.next() }
        }
        let snapshot = try rows()
        let clock = CardSlideClock(), pointer = CardSlidePointer()
        let screen = Self.screen
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: true, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: pointer.at) },
            deadlineNow: { [clock] in clock.wall }, deadlineElapsed: { [clock] in clock.elapsed },
            makeClient: { _, target in CardSlideEngine(store: target, rows: snapshot) },
            makeSettingsSurface: { _ in CardSlideNoWindowSurface() },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        app.makeFirstRunSurface = { _ in CardSlideNoWindowSurface() }
        // The second card has a five-hour line beside its week.
        try teAnswerMenus(app.composition, [
            "codex": teHoverCard("slide-codex"),
            "claude-code": teHoverCard("slide-claude"),
            "zcode": teHoverCard("slide-zcode")
        ])
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        app.allowDockPresentation()
        let dock = app.composition.dock, view = dock.dockView
        let result: Result
        do {
            for _ in 0..<1000 {
                if !app.lifecyclePaused, view.interactionTargets(edge: .right).count == 3, view.window != nil { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            let ids = view.interactionTargets(edge: .right).map(\.id)
            XCTAssertEqual(ids.count, 3, "three cells")
            guard ids.count == 3 else { throw CancellationError() }
            for row in snapshot.projection.rows {
                let account = try XCTUnwrap(row.accounts.first)
                let id = try XCTUnwrap(account.subscriptionRef)
                let card = try XCTUnwrap(dock.cardContent(for: id, at: clock.wall), row.id)
                XCTAssertEqual(card.name, row.name.en, row.id)
                let quotas = card.rows.filter { $0.kind == .quota || $0.kind == .extraQuota }
                XCTAssertEqual(quotas.count, account.windows.count, row.id)
                for window in account.windows {
                    let line = try XCTUnwrap(quotas.first { $0.id == "quota:" + window.id }, row.id)
                    let percent = try XCTUnwrap(window.remainingPercent)
                    XCTAssertEqual(line.remainingFraction, percent / 100, row.id)
                    XCTAssertEqual(line.value, "\(Int(percent))%", row.id)
                }
                let main = try XCTUnwrap(quotas.first { $0.id == card.teMainRowID }, row.id)
                let tile = try XCTUnwrap(view.teTileWordsForChecks(id), row.id)
                XCTAssertEqual(tile.filter { $0.hasSuffix("%") }, [main.value], row.id)
                XCTAssertTrue(try XCTUnwrap(card.teLegend).quota.hasSuffix(main.value), row.id)
            }
            dock.cardMoveNow = { [clock] in clock.move }
            try await point(at: ids[0], dock, view, pointer, clock)
            result = try await capture(dock, view, ids, pointer, clock)
        } catch {
            await app.stopLifecycle()
            dock.close()
            throw error
        }
        await app.stopLifecycle()
        dock.close()
        return result
    }

    private func take(_ place: CardSlidePlace, _ appearance: SettingsTheme, _ language: SettingsLanguage) async throws -> [Taken] {
        try await withOpenCard(place, appearance, language, reduced: false) { dock, view, ids, pointer, clock in
            var taken: [Taken] = []
            taken.append(try picture(Self.states[0], dock, view))
            try await point(at: ids[1], dock, view, pointer, clock)
            let move = try XCTUnwrap(dock.cardMoveForChecks, "the card is on its way")
            taken.append(try picture(Self.states[1], dock, view))
            // With the easing of opening, half of the way is done after 13 % of the time.
            clock.move += DockWidgetSpec.cardMove * 0.13
            dock.stepCardMove()
            let halfway = try picture(Self.states[2], dock, view)
            XCTAssertEqual((halfway.card.maxY - move.from.maxY) / (move.to.maxY - move.from.maxY), 0.5, accuracy: 0.1,
                           "the top edge is halfway")
            taken.append(halfway)
            clock.move += DockWidgetSpec.cardMove
            dock.stepCardMove()
            XCTAssertNil(dock.cardMoveForChecks, "the card has arrived")
            taken.append(try picture(Self.states[3], dock, view))
            // This capture stages its own harness. At 2x the pixel centred at
            // (2.25, 2.25) in each corner must be glass even during the slide.
            let blue: CGFloat = appearance == .night ? 7 : 11
            for shot in taken {
                let pixels = NSBitmapImageRep(cgImage: shot.cardImage)
                for x in [4, pixels.pixelsWide - 5] {
                    for y in [4, pixels.pixelsHigh - 5] {
                        let glass = try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
                        XCTAssertEqual(glass.blueComponent * 255, blue, accuracy: 1, shot.state)
                        XCTAssertEqual(glass.alphaComponent, 1, accuracy: 1 / 255, shot.state)
                    }
                }
            }
            let widget = taken[0].widget
            XCTAssertEqual(taken[0].card.midX > widget.midX, place == .left, "the card is on the widget's open side")
            if place == .floating {
                XCTAssertGreaterThan(widget.minX, 100, "the widget floats, away from the left edge")
                XCTAssertLessThan(widget.maxX, Self.screen.frame.maxX - 100, "and from the right one")
            }
            return taken
        }
    }

    /// Moves the pointer onto a cell and waits until that cell's card is shown.
    private func point(at id: String, _ dock: StaticDockPreviewHost, _ view: DockInstrumentView,
                       _ pointer: CardSlidePointer, _ clock: CardSlideClock) async throws {
        let window = try XCTUnwrap(view.window)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        let hit = window.convertToScreen(view.convert(anchor, to: nil))
        pointer.at = CGPoint(x: hit.midX, y: hit.midY)
        let events = try XCTUnwrap(view.nozzleEventDelegate)
        if dock.cardPlateForChecks == nil { events.hoverNozzle(nil) }
        events.hoverNozzle(id)
        func isOpen() -> Bool {
            dock.cardPlateForChecks != nil && dock.interactionControllerForChecks?.presentation?.card.subscriptionID == id
        }
        for _ in 0..<200 {
            if isOpen() { return }
            clock.elapsed += 0.3; clock.wall.addTimeInterval(0.3)
            dock.interactionControllerForChecks?.refresh()
            if isOpen() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("the card of \(id) did not open")
        throw CancellationError()
    }

    // MARK: - The pictures

    private func picture(_ state: String, _ dock: StaticDockPreviewHost, _ view: DockInstrumentView) throws -> Taken {
        let window = try XCTUnwrap(view.window), panel = try XCTUnwrap(dock.cardPanelForChecks)
        let widgetImage = try draw(view), cardImage = try draw(card: dock.card)
        XCTAssertEqual(dock.card.bounds.height, panel.frame.height, accuracy: 0.5, "\(state): the card fills its window")
        return Taken(state: state, widget: window.convertToScreen(view.convert(view.bounds, to: nil)), card: panel.frame,
                     widgetImage: widgetImage, cardImage: cardImage)
    }

    /// The four states of one scene on one plain ground, cut to the same part of the screen so they can be laid over
    /// each other.
    private func write(_ taken: [Taken], _ place: CardSlidePlace, _ finish: String, _ locale: String, to out: URL) throws {
        let area = taken.reduce(CGRect.null) { $0.union($1.widget).union($1.card) }.insetBy(dx: -24, dy: -24).integral
        for shot in taken {
            let context = try bitmap(area.size)
            context.scaleBy(x: 2, y: 2)
            context.setFillColor(CGColor(gray: 0.52, alpha: 1))
            context.fill(CGRect(origin: .zero, size: area.size))
            context.draw(shot.widgetImage, in: shot.widget.offsetBy(dx: -area.minX, dy: -area.minY))
            context.draw(shot.cardImage, in: shot.card.offsetBy(dx: -area.minX, dy: -area.minY))
            let file = out.appendingPathComponent(Self.file(place, finish, locale, shot.state))
            let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
            CGImageDestinationAddImage(writer, try XCTUnwrap(context.makeImage()), nil)
            XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
        }
    }

    /// A bitmap of `size` points at 2x.
    func bitmap(_ size: CGSize) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * 2), height: Int(size.height * 2), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    /// The widget's view as it draws itself.
    func draw(_ view: NSView) throws -> CGImage {
        let context = try bitmap(view.bounds.size)
        context.translateBy(x: 0, y: view.bounds.height * 2)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
        return try XCTUnwrap(context.makeImage())
    }

    /// The card with its subviews. Its rules and time-left markers are plain views whose colour sits on a layer, which
    /// caching a view leaves out, so those are filled in on top (as DesignCapture3051 does).
    func draw(card: DockCardView) throws -> CGImage {
        card.layoutSubtreeIfNeeded()
        let size = card.bounds.size
        XCTAssertGreaterThan(size.height, 1, "The card was not laid out")
        let pixels = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        pixels.size = size
        TECompactPlate.withFinishedPictures { card.cacheDisplay(in: card.bounds, to: pixels) }
        XCTAssertNil(card.cardCornersForChecks, "The moving content card has no inset metal frame")
        let context = try bitmap(size)
        context.draw(try XCTUnwrap(pixels.cgImage), in: CGRect(x: 0, y: 0, width: size.width * 2, height: size.height * 2))
        context.scaleBy(x: 2, y: 2)
        func fill(_ view: NSView) {
            for child in view.subviews where !child.isHidden {
                if type(of: child) == NSView.self, let color = child.layer?.backgroundColor {
                    var rect = child.convert(child.bounds, to: card)
                    if card.isFlipped { rect.origin.y = size.height - rect.maxY }
                    context.setFillColor(color)
                    context.fill(rect)
                }
                fill(child)
            }
        }
        fill(card)
        return try XCTUnwrap(context.makeImage())
    }
}
