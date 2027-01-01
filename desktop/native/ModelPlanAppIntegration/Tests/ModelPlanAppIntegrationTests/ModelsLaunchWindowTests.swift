// SPDX-License-Identifier: MIT
import AppKit
import Darwin
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanTEShell
import QuartzCore
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

@MainActor private final class ClickReceiver: NSView {
    var clicks = 0
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { clicks += 1 }
}

@MainActor private final class LaunchSurface: NSView {
    var times = [CFTimeInterval]()
    var mark = NSRect.zero
    func tick() {
        if times.count < 120 { needsDisplay = true }
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.controlAccentColor.setFill()
        mark.fill()
        times.append(CACurrentMediaTime())
    }
}

@MainActor private final class LaunchProbe: NSObject, NSWindowDelegate {
    var inFullScreen = false
    func windowDidEnterFullScreen(_ notification: Notification) { inFullScreen = true }
    func windowDidExitFullScreen(_ notification: Notification) { inFullScreen = false }

    let surface = LaunchSurface()
    let clock = TEManualClock()
    let locks = NotificationCenter()
    private(set) var skips = 0
    lazy var controller: ModelsLaunchController = {
        let value = ModelsLaunchController(clock: clock, locks: locks)
        value.onFrame = { [weak self] in self?.surface.tick() }
        value.onSkip = { [weak self] in self?.skips += 1 }
        return value
    }()

    func receive(_ event: HardwareInputEvent, from window: NSWindow, at center: NSPoint) {
        switch event {
        case .commit(let key) where key.partId == "key-page-models":
            let frame = NSRect(x: center.x - 16, y: center.y - 16, width: 32, height: 32)
            surface.times.removeAll()
            guard controller.start(on: window, content: surface, target: frame, with: .click) else { return }
            surface.mark = controller.overlay?.picture.convertFromScreen(frame) ?? .zero
        case .commit(let key) where key.partId.hasPrefix("key-page-"): controller.close(.page)
        case .key(let key) where key.key == "Escape": _ = controller.escape()
        default: break
        }
    }
}

// XCTest does not run NSApplication.run(). As in U6StatusItemFrameTests, deliver
// AppKit's queued activation and window events while waiting for real state.
@MainActor private func waitForAppKit(_ what: String, seconds: Double = 5, file: StaticString = #filePath,
                                      line: UInt = #line, ready: () -> Bool) async throws {
    try await g1Wait(what, seconds: seconds, file: file, line: line) {
        // Give the deadline a chance to run even if new events keep arriving.
        for _ in 0..<32 {
            guard let event = NSApp.nextEvent(matching: .any, until: .distantPast, inMode: .default,
                                              dequeue: true) else { break }
            NSApp.sendEvent(event)
        }
        return ready()
    }
}

@MainActor final class ModelsLaunchWindowTests: XCTestCase {
    private func memoryKiB() throws -> UInt64 {
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0) }
        }
        return try XCTUnwrap(status == 0 ? usage.ri_phys_footprint / 1024 : nil)
    }

    // Read only our own view, never the desktop. Sample the marker and a transparent point beside it.
    private func checkAlpha(_ surface: LaunchSurface) throws {
        let strip = surface.mark.insetBy(dx: -32, dy: 0)
        let pixels = try XCTUnwrap(surface.bitmapImageRepForCachingDisplay(in: strip))
        surface.cacheDisplay(in: strip, to: pixels)
        let y = pixels.pixelsHigh / 2
        XCTAssertGreaterThan(try XCTUnwrap(pixels.colorAt(x: pixels.pixelsWide / 2, y: y)).alphaComponent, 0.9)
        XCTAssertEqual(try XCTUnwrap(pixels.colorAt(x: pixels.pixelsWide - 2, y: y)).alphaComponent, 0)
    }

    private func front(at point: NSPoint) -> Int {
        NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0)
    }

    private func describe(_ number: Int) -> String {
        if let window = NSApp.window(withWindowNumber: number) {
            return "window=\(number) owner=\(ProcessInfo.processInfo.processName) pid=\(getpid()) " +
                "class=\(type(of: window)) level=\(window.level.rawValue) sameProcess=true"
        }
        let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]]
        let info = list?.first { $0[kCGWindowNumber as String] as? Int == number }
        let pid = info?[kCGWindowOwnerPID as String] as? Int
        let owner = info?[kCGWindowOwnerName as String] as? String ?? "unknown"
        let title = info?[kCGWindowName as String] as? String ?? "unavailable"
        let level = info?[kCGWindowLayer as String] as? Int
        let sameProcess = pid.map { String($0 == Int(getpid())) } ?? "unknown"
        return "window=\(number) owner=\(owner) pid=\(pid.map(String.init) ?? "unknown") title=\(title) " +
            "level=\(level.map(String.init) ?? "unknown") sameProcess=\(sameProcess)"
    }

    private func windowFailure(_ detail: String) -> String {
        let windows = NSApp.windows.filter(\.isVisible).map { window in
            "window=\(window.windowNumber) class=\(type(of: window)) title=\(window.title.debugDescription) " +
                "level=\(window.level.rawValue) frame=\(window.frame)"
        }.joined(separator: "\n")
        return "\(detail)\nVisible windows:\n\(windows)"
    }

    // Activation, key focus and a Space change reach AppKit and the WindowServer late: a full-screen exit still
    // switches after windowDidExitFullScreen (#4465). Wait for all of it together, and ask again while it is missing.
    private func waitForHost(_ host: NSWindow, _ what: String, at points: [NSPoint]? = nil,
                             file: StaticString = #filePath, line: UInt = #line) async throws {
        var asked: ContinuousClock.Instant?
        // With no point given, the host has to be in front at its own centre.
        func spots() -> [NSPoint] { points ?? [NSPoint(x: host.frame.midX, y: host.frame.midY)] }
        func state() -> String {
            "active=\(NSApp.isActive) hostKey=\(NSApp.keyWindow === host) visible=\(host.isVisible) " +
                "activeSpace=\(host.isOnActiveSpace) regular=\(NSApp.activationPolicy() == .regular) " +
                "front=\(spots().map { describe(front(at: $0)) })"
        }
        do {
            try await waitForAppKit("\(what): app active, host key, host in front on the active Space",
                                    seconds: 10, file: file, line: line) {
                if NSApp.isActive && NSApp.keyWindow === host && host.isOnActiveSpace
                    && spots().allSatisfy({ front(at: $0) == host.windowNumber }) { return true }
                if asked.map({ ContinuousClock.now - $0 >= .milliseconds(500) }) ?? true {
                    if asked == nil { print("Models probe: \(what), not ready yet: \(state())") }
                    asked = .now
                    NSApp.activate(ignoringOtherApps: true)
                    host.makeKeyAndOrderFront(nil)
                }
                return false
            }
        } catch {
            print(windowFailure("Models probe: \(what) missing: \(state())"))
            throw error
        }
    }

    // Only post on an isolated hosted runner with existing consent and a verified destination.
    private func checkClick(_ point: NSPoint, on window: NSWindow, clicks: () -> Int) async throws {
        let number = front(at: point)
        XCTAssertEqual(number, window.windowNumber, windowFailure(describe(number)))
        guard number == window.windowNumber, NSApp.isActive, window.isOnActiveSpace,
              ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted",
              CGPreflightPostEventAccess() else {
            print("Models probe: OS click not run; WindowServer lookup only")
            return
        }
        let before = clicks()
        let location = CGPoint(x: point.x, y: try XCTUnwrap(NSScreen.screens.first).frame.maxY - point.y)
        let events = try [CGEventType.leftMouseDown, .leftMouseUp].map {
            try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: $0, mouseCursorPosition: location, mouseButton: .left))
        }
        for event in events { event.post(tap: .cghidEventTap) }
        do {
            try await waitForAppKit("WindowServer to deliver the click") { clicks() == before + 1 }
        } catch {
            XCTFail(windowFailure("Click at \(point): \(describe(front(at: point)))"))
            throw error
        }
        print("Models probe: OS click received")
    }

    private func withActiveApplication(_ run: () async throws -> Void) async throws {
        let app = NSApplication.shared
        let savedPolicy = app.activationPolicy()
        app.setActivationPolicy(.regular)
        defer { app.setActivationPolicy(savedPolicy) }
        app.finishLaunching()
        try await run()
    }

    func testDeckButtonCountsSkipsAndReturns() async throws {
        _ = NSApplication.shared
        for reduced in [false, true] {
            let clock = TEManualClock()
            let deck = try NativeDeckMount(appearance: .init(theme: .night, locale: .zhCN, profile: .full,
                                                            reduceMotion: reduced, skin: .teBlack), clock: clock)
            let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            let web = WKWebView()
            deck.install(web, in: try XCTUnwrap(window.contentView))
            deck.place(in: deck.surfaceBounds, scale: 1)
            window.orderFrontRegardless()
            let original = window.frame
            web.loadHTMLString("""
                <svg data-role="te-effort-map" data-view="wireframe" width="200" height="100">
                  <rect data-role="te-rocket" x="20" y="20" width="12" height="16"/>
                  <rect data-role="te-rocket" x="155" y="50" width="12" height="16"/>
                </svg>
                """, baseURL: nil)
            try await g1Wait("the chart") {
                (try? await web.evaluateJavaScript("document.querySelectorAll('rect').length")) as? Int == 2
            }
            deck.launch.enableFlight()
            deck.apply(.init(context: "launch", viewRevision: 1, lamps: [], disabled: [], knobFace: .button, a11ySummary: "Models"))
            let controller = try XCTUnwrap(deck.launch.controller)
            deck.launch.press()
            XCTAssertEqual(deck.launch.display, .three)
            deck.launch.press()
            XCTAssertEqual(controller.state, .idle)
            deck.launch.press()
            let overlay = try XCTUnwrap(controller.overlay)
            XCTAssertFalse(overlay.hit.isVisible)
            let flight = try XCTUnwrap(overlay.picture.contentView as? ModelsFlight)
            try await g1Wait("the Deck chart snapshot") { flight.ready }
            clock.advance(2_000)
            controller.tick()
            XCTAssertEqual(deck.launch.display, .one)
            XCTAssertEqual(window.frame, original)
            clock.advance(1_000)
            controller.tick()
            XCTAssertEqual(deck.launch.display, reduced ? .back : .skip)
            let initial = flight.targets
            clock.advance(75)
            controller.onFrame?()
            XCTAssertEqual(flight.targets == initial, reduced)
            XCTAssertFalse(overlay.hit.isVisible)
            if reduced {
                clock.advance(75)
                controller.onFrame?()
            } else {
                deck.launch.press()
            }
            XCTAssertEqual(deck.launch.display, .back)
            XCTAssertEqual(flight.targets.count, 2)
            XCTAssertTrue(overlay.hit.isVisible)
            XCTAssertEqual(overlay.hit.frame, overlay.picture.frame)
            let chart = flight.chartFrame
            let far = NSPoint(x: chart.minX - 55, y: chart.midY)
            let edge = NSPoint(x: chart.minX - 54, y: chart.midY)
            flight.hover(edge)
            XCTAssertFalse(flight.lit)
            flight.hover(far)
            XCTAssertTrue(flight.lit)
            flight.click(from: far, to: edge)
            flight.click(from: far, to: NSPoint(x: far.x - 5, y: far.y))
            XCTAssertEqual(controller.state, .settled)
            let rocket = flight.targets[0]
            let point = overlay.picture.convertFromScreen(rocket).origin
            let center = NSPoint(x: point.x + rocket.width / 2, y: point.y + rocket.height / 2)
            flight.click(from: center, to: center)
            XCTAssertEqual(flight.near, 0)
            flight.goBack()
            XCTAssertNil(flight.near)
            flight.click(from: center, to: center)
            flight.click(from: far, to: far)
            XCTAssertNil(flight.near)
            XCTAssertEqual(controller.state, .settled)
            flight.click(from: far, to: NSPoint(x: far.x - 4, y: far.y))
            XCTAssertEqual(controller.state, .returning)
            XCTAssertFalse(overlay.hit.isVisible)
            clock.advance(1_000)
            controller.onFrame?()
            XCTAssertEqual(deck.launch.display, .waiting)
            XCTAssertFalse(overlay.hit.isVisible || overlay.picture.isVisible)
            XCTAssertEqual(window.frame, original)
            deck.launch.press()
            deck.apply(.init(context: "launch", viewRevision: 1, lamps: [], disabled: [], a11ySummary: "Other page"))
            XCTAssertNil(controller.overlay)
        }
    }

    func testDeckOverlayOnAvailableDisplays() async throws {
        try await withActiveApplication {
            let screens = NSScreen.screens
            XCTAssertFalse(screens.isEmpty)
            print("Models probe: displays=\(screens.count) other-app-fullscreen=not-run lock=notification-only")
            for screen in screens {
                try await exercise(screen, fullScreen: false)
            }
            try await exercise(try XCTUnwrap(screens.first), fullScreen: true)
        }
    }

    func testFloatingWindowOverUsualPoint() async throws {
        try await withActiveApplication {
            try await exercise(try XCTUnwrap(NSScreen.screens.first), fullScreen: false, plantWindow: true)
        }
    }

    // Keep the marker and the click beside it in the Deck's 72-point margin.
    private func clearCenter(on host: NSWindow, screen: NSScreen, usual: NSPoint, width: CGFloat,
                             planted: NSWindow?) throws -> NSPoint {
        func clear(_ center: NSPoint) -> Bool {
            let outside = NSPoint(x: center.x + 40, y: center.y)
            return screen.frame.contains(center) && screen.frame.contains(outside)
                && front(at: center) == host.windowNumber && front(at: outside) == host.windowNumber
        }
        if clear(usual) { return usual }
        let outside = NSPoint(x: usual.x + 40, y: usual.y)
        for point in [usual, outside] {
            let number = front(at: point)
            guard number != host.windowNumber else { continue }
            let detail = describe(number)
            print("Models probe: blocked at \(point) by \(detail)")
            let unexpected = number != planted?.windowNumber && NSApp.window(withWindowNumber: number) != nil
            XCTAssertFalse(unexpected, windowFailure("Unexpected test window: \(detail)"))
        }
        for distance in stride(from: 8, through: Int(width / 2), by: 8) {
            for offset in [-distance, distance] {
                let center = NSPoint(x: usual.x + CGFloat(offset), y: usual.y)
                guard center.x >= usual.x - width / 2 + 48,
                      center.x <= usual.x + width / 2 - 48 else { continue }
                if clear(center) { return center }
            }
        }
        return try XCTUnwrap(nil as NSPoint?, windowFailure(
            "No clear pair on this display at \(usual): \(describe(front(at: usual))), beside it: \(describe(front(at: outside)))"))
    }

    private func exercise(_ screen: NSScreen, fullScreen: Bool, plantWindow: Bool = false) async throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var rect = deck.surfaceBounds
        rect.size.height += 72
        rect.origin = NSPoint(x: screen.visibleFrame.midX - rect.width / 2, y: screen.visibleFrame.midY - rect.height / 2)
        let host = NSWindow(contentRect: rect, styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
        host.isReleasedWhenClosed = false
        let background = ClickReceiver(frame: NSRect(origin: .zero, size: rect.size))
        host.contentView = background
        let probe = LaunchProbe()
        defer { deck.onInput = nil; probe.controller.close(.page); host.close() }
        deck.install(WKWebView(), in: background)
        deck.place(in: deck.surfaceBounds, scale: 1)
        deck.apply(.init(context: "probe", viewRevision: 1, lamps: [], disabled: [], a11ySummary: "Models"))
        host.collectionBehavior = [.fullScreenPrimary]
        host.delegate = probe
        host.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        try await waitForHost(host, "Deck keyboard focus")
        if fullScreen {
            host.toggleFullScreen(nil)
            try await waitForAppKit("native full screen") { probe.inFullScreen && host.isOnActiveSpace }
        }
        XCTAssertEqual(host.screen, screen)
        let models = try XCTUnwrap(deck.input.parts["key-page-models"])
        let quota = try XCTUnwrap(deck.input.parts["key-page-quota"])
        let usual = host.convertPoint(toScreen: NSPoint(x: rect.width / 2, y: rect.height - 36))
        var planted: NSPanel?
        defer { planted?.close() }
        if plantWindow {
            let panel = NSPanel(contentRect: NSRect(x: usual.x - 24, y: usual.y - 24, width: 48, height: 48),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.isReleasedWhenClosed = false
            panel.level = .floating
            panel.orderFrontRegardless()
            planted = panel
            try await waitForAppKit("floating panel over the usual point") { self.front(at: usual) == panel.windowNumber }
        }
        try await waitForHost(host, "the Deck before the points are chosen")
        let center = try clearCenter(on: host, screen: screen, usual: usual, width: rect.width, planted: planted)
        if plantWindow { XCTAssertNotEqual(center, usual) }
        let outside = NSPoint(x: center.x + 40, y: center.y)
        deck.onInput = { probe.receive($0.event, from: host, at: center) }
        let before = try memoryKiB()
        for reason in ["Escape", "page", "lock notification"] {
            try await waitForHost(host, "the Deck before \(reason)", at: [center, outside])
            XCTAssertTrue(host.makeFirstResponder(models))
            XCTAssertTrue(deck.input.activate(models))
            let overlay = try XCTUnwrap(probe.controller.overlay?.picture)
            let hit = try XCTUnwrap(probe.controller.overlay?.hit)
            let panelNumbers = [overlay.windowNumber, hit.windowNumber]
            try await waitForAppKit("both panels on the active Space and drawing") {
                overlay.isOnActiveSpace && hit.isOnActiveSpace && overlay.occlusionState.contains(.visible)
                    && hit.occlusionState.contains(.visible) && probe.surface.times.count >= 2
            }
            XCTAssertEqual(overlay.frame, screen.frame)
            XCTAssertTrue(NSApp.keyWindow === host && host.firstResponder === models)
            if reason == "Escape" {
                try await waitForAppKit("30 surface redraw intervals") { probe.surface.times.count >= 31 }
                let times = probe.surface.times
                let ms = zip(times.dropFirst(), times).map { ($0 - $1) * 1000 }.sorted()
                print("Models probe: same-app-fullscreen=\(fullScreen) size=\(screen.frame.size) scale=\(screen.backingScaleFactor) " +
                      "draws=\(times.count) drawIntervalMsP50=\(ms[ms.count / 2]) p95=\(ms[ms.count * 95 / 100]) " +
                      "processKiBBefore=\(before) open=\(try memoryKiB())")
                try checkAlpha(probe.surface)
                // During the count a click on the rockets would cancel; in flight it asks to skip.
                probe.clock.advance(3000)
                probe.controller.tick()
                XCTAssertEqual(probe.controller.state, .launched)
                try await checkClick(center, on: hit) { probe.skips }
                XCTAssertTrue(NSApp.keyWindow === host && host.firstResponder === models)
                try await checkClick(outside, on: host) { background.clicks }
                XCTAssertTrue(NSApp.keyWindow === host)
                let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                    timestamp: 0, windowNumber: host.windowNumber, context: nil, characters: "\u{1b}",
                    charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
                XCTAssertTrue(deck.routeKey(escape))
            } else if reason == "page" {
                XCTAssertTrue(deck.input.activate(quota))
            } else {
                probe.locks.post(name: ModelsLaunchController.screenIsLocked, object: nil)
            }
            XCTAssertFalse(overlay.isVisible || hit.isVisible)
            do {
                try await waitForAppKit("WindowServer to drop the closed panels") {
                    let listed = (NSWindow.windowNumbers(options: [.allSpaces]) ?? []).map(\.intValue)
                    return self.front(at: center) == host.windowNumber && !panelNumbers.contains(where: listed.contains)
                }
            } catch {
                XCTFail(windowFailure("After \(reason) at \(center): \(describe(front(at: center)))"))
                throw error
            }
            print("Models probe: closed via \(reason)")
        }
        try await Task.sleep(for: .milliseconds(250))
        print("Models probe: processKiBAfter250ms=\(try memoryKiB())")
        if fullScreen {
            host.toggleFullScreen(nil)
            try await waitForAppKit("native full screen exit") { !probe.inFullScreen }
            try await waitForHost(host, "the Deck after full screen")
        }
        // Leave no window behind for the next test.
        let numbers = [host.windowNumber] + (planted.map { [$0.windowNumber] } ?? [])
        deck.onInput = nil
        planted?.close()
        host.close()
        try await waitForAppKit("WindowServer to drop the test windows") {
            let listed = (NSWindow.windowNumbers(options: [.allSpaces]) ?? []).map(\.intValue)
            return !numbers.contains(where: listed.contains)
        }
    }
}

/// Counts what is registered, so a forgotten observer shows after a close.
private final class CountingCenter: NotificationCenter, @unchecked Sendable {
    private(set) var live = 0
    override func addObserver(_ observer: Any, selector aSelector: Selector, name aName: NSNotification.Name?,
                              object anObject: Any?) {
        live += 1
        super.addObserver(observer, selector: aSelector, name: aName, object: anObject)
    }
    override func removeObserver(_ observer: Any) {
        live = 0
        super.removeObserver(observer)
    }
}

@MainActor private final class LaunchBench {
    let clock = TEManualClock(startMs: 5000)
    let workspace = CountingCenter()
    let locks = CountingCenter()
    let windows = CountingCenter()
    let deck: NSWindow
    let content = NSView()
    let display: ModelsLaunchDisplay
    var displays: [ModelsLaunchDisplay]
    var deckDisplay: ModelsLaunchDisplay
    var hasKeyboard = true
    var log = [String]()
    var controller: ModelsLaunchController?

    var observers: Int { workspace.live + locks.live + windows.live }
    var numbers: [Int] {
        guard let overlay = controller?.overlay else { return [] }
        return [overlay.picture.windowNumber, overlay.hit.windowNumber]
    }

    init() throws {
        display = try XCTUnwrap(ModelsLaunchDisplay(NSScreen.screens.first))
        displays = [display]
        deckDisplay = display
        let frame = NSRect(x: display.frame.midX - 100, y: display.frame.midY - 60, width: 200, height: 120)
        deck = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        deck.isReleasedWhenClosed = false
        deck.orderFrontRegardless()
        let value = ModelsLaunchController(
            clock: clock, workspace: workspace, locks: locks, windows: windows,
            displays: { [weak self] in self?.displays ?? [] }, displayOf: { [weak self] _ in self?.deckDisplay },
            hasKeyboard: { [weak self] _ in self?.hasKeyboard ?? false })
        value.onCount = { [weak self] in self?.log.append("\($0)") }
        value.onIgnite = { [weak self] in self?.log.append("ignite") }
        value.onSkip = { [weak self] in self?.log.append("skip") }
        value.onClosed = { [weak self] in self?.log.append("closed \($0)") }
        controller = value
    }

    func start(_ press: ModelsLaunchPress = .click) throws {
        log = []
        let target = NSRect(x: deck.frame.midX - 16, y: deck.frame.midY - 16, width: 32, height: 32)
        XCTAssertTrue(try XCTUnwrap(controller).start(on: deck, content: content, target: target, with: press))
    }

    func advance(_ ms: Double) {
        clock.advance(ms)
        controller?.tick()
    }
}

@MainActor final class ModelsLaunchControllerTests: XCTestCase {
    /// Our windows that WindowServer still has, on any Space.
    private func listed(_ numbers: [Int]) -> [Int] {
        let all = (NSWindow.windowNumbers(options: [.allSpaces]) ?? []).map(\.intValue)
        return numbers.filter(all.contains)
    }

    private func reach(_ state: ModelsLaunchController.State, _ bench: LaunchBench) throws {
        try bench.start()
        let controller = try XCTUnwrap(bench.controller)
        if state != .count { bench.advance(3000) }
        if state == .settled || state == .returning { controller.settle() }
        if state == .returning { controller.beginReturn() }
        XCTAssertEqual(controller.state, state)
    }

    func testThreeSecondsToIgnite() throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        try bench.start()
        XCTAssertEqual(bench.log, ["3"])
        bench.advance(999)
        XCTAssertEqual(bench.log, ["3"])
        bench.advance(1)
        XCTAssertEqual(bench.log, ["3", "2"])
        bench.advance(1000)
        XCTAssertEqual(bench.log, ["3", "2", "1"])
        bench.advance(999)
        XCTAssertEqual(bench.log, ["3", "2", "1"])
        bench.advance(1)
        bench.advance(1000)
        XCTAssertEqual(bench.log, ["3", "2", "1", "ignite"])
        XCTAssertEqual(bench.controller?.state, .launched)
    }

    func testAPressCancelsAtEachSecond() throws {
        let bench = try LaunchBench()
        defer { bench.deck.close() }
        for ms in [0.0, 1000, 2000, 2999] {
            for press in [ModelsLaunchPress.down, .click, .cancel] {
                try bench.start()
                bench.advance(ms)
                bench.controller?.press(press)
                // The release of the cancelling press, and time, change nothing any more.
                bench.controller?.press(.up)
                bench.advance(5000)
                XCTAssertEqual(bench.log.last, "closed cancelled", "\(press) at \(ms) ms")
                XCTAssertFalse(bench.log.contains("ignite"), "\(press) at \(ms) ms")
                XCTAssertEqual(bench.controller?.state, .idle)
            }
        }
    }

    func testTapAndHold() throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        // A tap: released within a second, the count goes on until the next press.
        try bench.start(.down)
        bench.advance(999)
        bench.controller?.press(.up)
        XCTAssertEqual(bench.controller?.state, .count)
        bench.controller?.press(.down)
        XCTAssertEqual(bench.log.last, "closed cancelled")
        // A hold: the release cancels from one second on.
        try bench.start(.down)
        bench.advance(1000)
        bench.controller?.press(.up)
        XCTAssertEqual(bench.log.last, "closed cancelled")
        // Held to the end: it launches, and that release does not ask to skip.
        try bench.start(.down)
        bench.advance(3000)
        bench.controller?.press(.up)
        XCTAssertEqual(bench.log, ["3", "ignite"])
    }

    func testAPressAfterThreeSecondsIsTooLateToCancel() throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        try bench.start()
        bench.clock.advance(3000) // no refresh in between
        bench.controller?.press(.down)
        XCTAssertEqual(bench.log, ["3", "ignite"])
        bench.controller?.press(.up)
        bench.controller?.press(.down)
        XCTAssertEqual(bench.log, ["3", "ignite", "skip"])
        bench.controller?.settle()
        bench.controller?.press(.down)
        XCTAssertEqual(bench.log, ["3", "ignite", "skip"], "nothing left to skip")
        bench.controller?.beginReturn()
        bench.controller?.finishReturn()
        XCTAssertEqual(bench.log, ["3", "ignite", "skip", "closed returned"])
    }

    func testEscapeCountsOnlyWithTheKeyboardOnTheDeck() throws {
        let bench = try LaunchBench()
        defer { bench.deck.close() }
        let controller = try XCTUnwrap(bench.controller)
        XCTAssertFalse(controller.escape(), "nothing is open")
        try bench.start()
        bench.hasKeyboard = false
        XCTAssertFalse(controller.escape())
        bench.advance(1000)
        XCTAssertEqual(bench.log, ["3", "2"], "without the keyboard the count goes on")
        bench.hasKeyboard = true
        XCTAssertTrue(controller.escape())
        XCTAssertEqual(bench.log.last, "closed escape")
    }

    func testEveryEndingRemovesWindowsAndObserversFromEveryState() async throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        let controller = try XCTUnwrap(bench.controller)
        let resized = ModelsLaunchDisplay(id: bench.display.id, frame: bench.display.frame.insetBy(dx: 10, dy: 10))
        let other = ModelsLaunchDisplay(id: bench.display.id &+ 1, frame: bench.display.frame)
        let endings: [(String, String, () -> Void)] = [
            ("Escape", "escape", { _ = controller.escape() }),
            ("page", "page", { controller.close(.page) }),
            ("Deck closed", "deckClosed", { bench.windows.post(name: NSWindow.willCloseNotification, object: bench.deck) }),
            ("Deck hidden", "deckClosed", {
                bench.deck.orderOut(nil)
                bench.windows.post(name: NSWindow.didChangeOcclusionStateNotification, object: bench.deck)
            }),
            ("Deck on another display", "deckMoved", {
                bench.displays = [bench.display, other]
                bench.deckDisplay = other
                bench.windows.post(name: NSWindow.didChangeScreenNotification, object: bench.deck)
            }),
            ("display removed", "displayChanged", {
                bench.displays = []
                bench.windows.post(name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
            }),
            ("display resized", "displayChanged", {
                bench.displays = [resized]
                bench.windows.post(name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
            }),
            ("sleep", "sleep", { bench.workspace.post(name: NSWorkspace.willSleepNotification, object: nil) }),
            ("screens asleep", "screensAsleep", { bench.workspace.post(name: NSWorkspace.screensDidSleepNotification, object: nil) }),
            ("session", "sessionResigned", {
                bench.workspace.post(name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
            }),
            ("lock", "screenLocked", { bench.locks.post(name: ModelsLaunchController.screenIsLocked, object: nil) }),
        ]
        for state in [ModelsLaunchController.State.count, .launched, .settled, .returning] {
            for (what, ending, end) in endings {
                bench.displays = [bench.display]
                bench.deckDisplay = bench.display
                bench.deck.orderFrontRegardless()
                try reach(state, bench)
                let numbers = bench.numbers
                try await waitForAppKit("the launch windows, \(what) in \(state)") { self.listed(numbers).count == 2 }
                // A change that leaves the Deck where it is ends nothing.
                bench.windows.post(name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
                XCTAssertEqual(controller.state, state)
                XCTAssertGreaterThan(bench.observers, 0)
                let before = bench.log
                end()
                XCTAssertEqual(bench.log, before + ["closed \(ending)"], "\(what) in \(state)")
                XCTAssertEqual(bench.observers, 0, "\(what) in \(state)")
                XCTAssertNil(controller.overlay)
                controller.close(.page)
                end()
                bench.advance(5000)
                XCTAssertEqual(bench.log, before + ["closed \(ending)"], "\(what) in \(state): once, and no ignition after it")
                try await waitForAppKit("no window left, \(what) in \(state)") { self.listed(numbers).isEmpty }
            }
        }
    }

    func testARealDeckOrderedOutOrClosedEndsTheLaunch() async throws {
        let bench = try LaunchBench()
        defer { bench.deck.close() }
        // AppKit's own notifications and display refreshes, nothing posted by the test.
        let controller = ModelsLaunchController()
        defer { controller.close(.page) }
        var endings = [ModelsLaunchController.Ending]()
        controller.onClosed = { endings.append($0) }
        for hide in [{ bench.deck.orderOut(nil) }, { bench.deck.close() }] {
            endings = []
            bench.deck.orderFrontRegardless()
            XCTAssertTrue(controller.start(on: bench.deck, content: bench.content, target: bench.deck.frame, with: .click))
            hide()
            try await waitForAppKit("the launch to end with the Deck") { !endings.isEmpty }
            XCTAssertEqual(endings, [.deckClosed])
        }
    }

    func testOneLaunchAtATimeAndAgainAfterAClose() throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        let controller = try XCTUnwrap(bench.controller)
        try bench.start()
        let first = controller.overlay
        XCTAssertFalse(controller.start(on: bench.deck, content: NSView(), target: .zero, with: .click))
        XCTAssertTrue(controller.overlay === first)
        // Closed from inside a callback: no ignition follows, and the next launch counts from three.
        controller.onCount = { if $0 == 2 { controller.close(.page) } }
        bench.advance(1000)
        bench.advance(5000)
        XCTAssertEqual(bench.log, ["3", "closed page"])
        controller.onCount = nil
        try bench.start()
        bench.advance(2999)
        XCTAssertEqual(controller.state, .count)
        // A Deck that is not on screen starts nothing.
        controller.close(.page)
        bench.deck.orderOut(nil)
        XCTAssertFalse(controller.start(on: bench.deck, content: bench.content, target: .zero, with: .click))
    }

    func testADroppedControllerLeavesNoWindow() async throws {
        let bench = try LaunchBench()
        defer { bench.deck.close() }
        try bench.start()
        let numbers = bench.numbers
        try await waitForAppKit("the launch windows") { self.listed(numbers).count == 2 }
        weak var dropped = bench.controller
        bench.controller = nil
        try await waitForAppKit("the controller and its windows to go") { dropped == nil && self.listed(numbers).isEmpty }
        XCTAssertEqual(bench.observers, 0)
    }

    func testTheWindowsStayAboveTheCockpitAndNeverTakeTheKeyboard() throws {
        let bench = try LaunchBench()
        defer { bench.controller?.close(.page); bench.deck.close() }
        try bench.start()
        let overlay = try XCTUnwrap(bench.controller?.overlay)
        for window in [overlay.picture, overlay.hit] {
            XCTAssertGreaterThan(window.level.rawValue, CockpitWindowController.panelLevel.rawValue)
            XCTAssertEqual(window.collectionBehavior, [.canJoinAllSpaces, .fullScreenAuxiliary])
            XCTAssertTrue(window.styleMask.contains(.nonactivatingPanel))
            XCTAssertFalse(window.canBecomeKey || window.canBecomeMain)
        }
        XCTAssertEqual(overlay.picture.frame, bench.display.frame)
        XCTAssertTrue(overlay.picture.ignoresMouseEvents)
        XCTAssertFalse(overlay.hit.ignoresMouseEvents)
    }
}
