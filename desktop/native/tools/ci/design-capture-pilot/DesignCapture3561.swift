// SPDX-License-Identifier: MIT
// The official Usage page inside the native Deck. Each input path starts with a fresh window.
// Staged by the Design-captures registry into the integration target.
import AppKit
import WebKit
import XCTest
import ModelPlanWire
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture3561KnobFocus() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let saved = application.appearance
        defer { application.appearance = saved }
        let root = CommunityCockpitEntryTests.repoRoot()
        let official = root.appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest),
                                               allowOfficial: true)
        let fixture = try knobFixture(root)
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for keyboard in [true, false] {
                    images += try await knobPictures(capture, bundle: bundle, fixture: fixture,
                                                     finish: finish, locale: locale, keyboard: keyboard)
                }
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "3561-te-knob-focus", "captures": images
        ])
    }

    // The first model has five available tiers and a current reading at Medium.
    private func knobFixture(_ root: URL) throws -> WireCockpitData {
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", root.appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs").path,
                             "models-nine", ISO8601DateFormatter().string(from: Date())]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        return try WireDecoder.decode(WireCockpitData.self, from: bytes)
    }

    private func knobPictures(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle,
                              fixture: WireCockpitData, finish: String, locale: String,
                              keyboard: Bool) async throws -> [[String: Any]] {
        let dark = finish == "black"
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        defer { app.removeStatusItem() }
        let owner = CockpitConsoleOwner(bundle: CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official"),
                                        settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.systemIsDark = { dark }
        owner.hasSubscriptions = { true }
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let page = owner.makePage(context: context, verified: bundle)
        defer { page.discard(); withExtendedLifetime(owner) {} }
        page.verificationIgnoreDesktopOcclusion = true
        page.verificationApplicationActive = { true }
        page.onShown = { [weak page] in
            if let page, let ticket = page.queryTicket { page.display(fixture, ticket: ticket) }
        }
        page.open()
        let window = try XCTUnwrap(page.window)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let web = try XCTUnwrap(page.verificationWebView)
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        let usage = try XCTUnwrap(mount.input.parts["key-page-usage"])
        let knob = try XCTUnwrap(mount.input.parts["knob"])
        try await g1Wait("the official Deck and its effort ladder", seconds: 30) {
            mount.input.canUse(usage) && mount.input.canUse(knob) && !page.engineBusy
        }
        let point = CGPoint(x: usage.bounds.midX, y: usage.bounds.midY)
        mount.input.begin(usage, at: point)
        mount.input.end(usage, at: point)
        try await g1Wait("Usage in \(finish)", seconds: 20) {
            let state = "document.querySelector('.te-top')?.dataset.usage === 'true' && document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)'"
            return (try? await web.evaluateJavaScript(state)) as? Bool == true
        }
        return try await captureKnob(capture, mount: mount, window: window, knob: knob,
                                     suffix: "\(finish)-\(locale)", locale: locale, keyboard: keyboard)
    }

    private func captureKnob(_ capture: HostedDesignCapture, mount: NativeDeckMount, window: NSWindow,
                             knob: DeckPartView, suffix: String, locale: String,
                             keyboard: Bool) async throws -> [[String: Any]] {
        func key(_ code: UInt16, _ text: String) throws {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
            XCTAssertTrue(mount.routeKey(event))
        }
        if keyboard {
            for _ in 0..<mount.input.parts.count where mount.input.focusRing != "key-alert" {
                try key(48, "\t")
            }
            XCTAssertEqual(mount.input.focusRing, "key-alert")
        } else {
            XCTAssertNil(mount.input.focusRing)
        }
        let wheel = try XCTUnwrap(CGEvent(scrollWheelEvent2Source: nil, units: .line,
                                          wheelCount: 1, wheel1: 1, wheel2: 0, wheel3: 0))
        knob.scrollWheel(with: try XCTUnwrap(NSEvent(cgEvent: wheel)))
        try await g1Wait("the preview and knob responder") {
            mount.lastFrame?.previewTier != nil && window.firstResponder === knob
        }
        XCTAssertEqual(mount.input.focusRing, keyboard ? "knob" : nil)
        let path = keyboard ? "keyboard" : "pointer"
        let preview = try await capture.capture(window, scenario: "deck-knob-\(path)-preview-\(suffix)",
                                                locale: locale, scale: 1)
        guard keyboard else { return [preview] }
        try key(53, "\u{1b}")
        try await g1Wait("Escape to leave the preview") {
            mount.lastFrame?.previewTier == nil && mount.input.knob.shown == mount.input.knob.real
        }
        XCTAssertTrue(window.firstResponder === knob)
        XCTAssertEqual(mount.input.focusRing, "knob")
        let left = try await capture.capture(window, scenario: "deck-knob-keyboard-left-\(suffix)",
                                             locale: locale, scale: 1)
        return [preview, left]
    }
}
