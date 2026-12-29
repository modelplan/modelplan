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

// A test-only window experiment. The display-sized surface takes no input.
// Only the small square above it is interactive. No flight or web scene.
@MainActor private final class LaunchPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    init(_ rect: NSRect, view: NSView) {
        super.init(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        animationBehavior = .none
        hidesOnDeactivate = false
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        contentView = view
    }
}

@MainActor private final class ClickReceiver: NSView {
    var clicks = 0
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { clicks += 1 }
}

@MainActor private final class LaunchSurface: NSView {
    var times = [CFTimeInterval]()
    var mark = NSRect.zero
    @objc func tick(_ sender: CADisplayLink) {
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
    let target = ClickReceiver()
    let locks = NotificationCenter()
    let locked = Notification.Name("com.apple.screenIsLocked")
    private var observer: NSObjectProtocol?
    private var link: CADisplayLink?
    private(set) var overlay: LaunchPanel?
    private(set) var button: LaunchPanel?

    func receive(_ event: HardwareInputEvent, from window: NSWindow, at center: NSPoint) {
        switch event {
        case .commit(let key) where key.partId == "key-page-models":
            guard overlay == nil, let screen = window.screen else { return }
            let frame = NSRect(x: center.x - 16, y: center.y - 16, width: 32, height: 32)
            let panel = LaunchPanel(screen.frame, view: surface)
            panel.ignoresMouseEvents = true
            surface.mark = panel.convertFromScreen(frame)
            surface.times.removeAll()
            panel.orderFrontRegardless()
            overlay = panel
            // A nonzero alpha gives WindowServer a hit region above the painted square.
            let hit = LaunchPanel(frame, view: target)
            hit.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.1)
            hit.orderFrontRegardless()
            button = hit
            link = surface.displayLink(target: surface, selector: #selector(LaunchSurface.tick(_:)))
            link?.add(to: .main, forMode: .common)
            observer = locks.addObserver(forName: locked, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.close() }
            }
        case .commit(let key) where key.partId.hasPrefix("key-page-"): close()
        case .key(let key) where key.key == "Escape": close()
        default: break
        }
    }

    func close() {
        if let observer { locks.removeObserver(observer) }
        observer = nil
        link?.invalidate()
        link = nil
        button?.close()
        overlay?.close()
        button = nil
        overlay = nil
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

    // XCTest does not run NSApplication.run(). As in U6StatusItemFrameTests, deliver
    // AppKit's queued activation and window events while waiting for real state.
    private func waitForAppKit(_ what: String, file: StaticString = #filePath, line: UInt = #line,
                               ready: () -> Bool) async throws {
        try await g1Wait(what, file: file, line: line) {
            // Give the deadline a chance to run even if new events keep arriving.
            for _ in 0..<32 {
                guard let event = NSApp.nextEvent(matching: .any, until: .distantPast, inMode: .default,
                                                  dequeue: true) else { break }
                NSApp.sendEvent(event)
            }
            return ready()
        }
    }

    // Only post on an isolated hosted runner with existing consent and a verified destination.
    private func checkClick(_ point: NSPoint, on window: NSWindow, receiver: ClickReceiver) async throws {
        let number = NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0)
        XCTAssertEqual(number, window.windowNumber)
        guard number == window.windowNumber, NSApp.isActive, window.isOnActiveSpace,
              ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted",
              CGPreflightPostEventAccess() else {
            print("Models probe: OS click not run; WindowServer lookup only")
            return
        }
        let before = receiver.clicks
        let location = CGPoint(x: point.x, y: try XCTUnwrap(NSScreen.screens.first).frame.maxY - point.y)
        let events = try [CGEventType.leftMouseDown, .leftMouseUp].map {
            try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: $0, mouseCursorPosition: location, mouseButton: .left))
        }
        for event in events { event.post(tap: .cghidEventTap) }
        try await waitForAppKit("WindowServer to deliver the click") { receiver.clicks == before + 1 }
        print("Models probe: OS click received")
    }

    func testDeckOverlayOnAvailableDisplays() async throws {
        let app = NSApplication.shared
        let savedPolicy = app.activationPolicy()
        app.setActivationPolicy(.regular)
        defer { app.setActivationPolicy(savedPolicy) }
        app.finishLaunching()
        let screens = NSScreen.screens
        XCTAssertFalse(screens.isEmpty)
        print("Models probe: displays=\(screens.count) other-app-fullscreen=not-run lock=notification-only")
        for screen in screens {
            try await exercise(screen, fullScreen: false)
        }
        try await exercise(try XCTUnwrap(screens.first), fullScreen: true)
    }

    private func exercise(_ screen: NSScreen, fullScreen: Bool) async throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var rect = deck.surfaceBounds
        rect.size.height += 72
        rect.origin = NSPoint(x: screen.visibleFrame.midX - rect.width / 2, y: screen.visibleFrame.midY - rect.height / 2)
        let host = NSWindow(contentRect: rect, styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
        host.isReleasedWhenClosed = false
        let background = ClickReceiver(frame: NSRect(origin: .zero, size: rect.size))
        host.contentView = background
        let probe = LaunchProbe()
        defer { deck.onInput = nil; probe.close(); host.close() }
        deck.install(WKWebView(), in: background)
        deck.place(in: deck.surfaceBounds, scale: 1)
        deck.apply(.init(context: "probe", viewRevision: 1, lamps: [], disabled: [], a11ySummary: "Models"))
        host.collectionBehavior = [.fullScreenPrimary]
        host.delegate = probe
        host.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        do {
            try await waitForAppKit("Deck keyboard focus") { NSApp.keyWindow === host && NSApp.isActive }
        } catch {
            print("Models probe: active=\(NSApp.isActive) hostKey=\(host.isKeyWindow) visible=\(host.isVisible) " +
                  "activeSpace=\(host.isOnActiveSpace) regular=\(NSApp.activationPolicy() == .regular)")
            throw error
        }
        if fullScreen {
            host.toggleFullScreen(nil)
            try await waitForAppKit("native full screen") { probe.inFullScreen && host.isOnActiveSpace }
        }
        XCTAssertEqual(host.screen, screen)
        let models = try XCTUnwrap(deck.input.parts["key-page-models"])
        let quota = try XCTUnwrap(deck.input.parts["key-page-quota"])
        let center = host.convertPoint(toScreen: NSPoint(x: rect.width / 2, y: rect.height - 36))
        let outside = NSPoint(x: center.x + 40, y: center.y)
        deck.onInput = { probe.receive($0.event, from: host, at: center) }
        let before = try memoryKiB()
        for reason in ["Escape", "page", "lock notification"] {
            XCTAssertTrue(host.makeFirstResponder(models))
            XCTAssertTrue(deck.input.activate(models))
            let overlay = try XCTUnwrap(probe.overlay)
            let hit = try XCTUnwrap(probe.button)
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
                try await checkClick(center, on: hit, receiver: probe.target)
                XCTAssertTrue(NSApp.keyWindow === host && host.firstResponder === models)
                try await checkClick(outside, on: host, receiver: background)
                XCTAssertTrue(NSApp.keyWindow === host)
                let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                    timestamp: 0, windowNumber: host.windowNumber, context: nil, characters: "\u{1b}",
                    charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
                XCTAssertTrue(deck.routeKey(escape))
            } else if reason == "page" {
                XCTAssertTrue(deck.input.activate(quota))
            } else {
                probe.locks.post(name: probe.locked, object: nil)
            }
            XCTAssertFalse(overlay.isVisible || hit.isVisible)
            try await waitForAppKit("WindowServer to drop the closed panels") {
                NSWindow.windowNumber(at: center, belowWindowWithWindowNumber: 0) == host.windowNumber
            }
            print("Models probe: closed via \(reason)")
        }
        try await Task.sleep(for: .milliseconds(250))
        print("Models probe: processKiBAfter250ms=\(try memoryKiB())")
        if fullScreen {
            host.toggleFullScreen(nil)
            try await waitForAppKit("native full screen exit") { !probe.inFullScreen }
        }
    }
}
