// SPDX-License-Identifier: MIT
// #4273: the knob on its way down and at its lowest, the launch button ready, held, pressed and without its picture, the
// 3D view under Alerts and after a preview, and the Reduce Motion fade, in the whole official Deck.
// The shell gets a clock that stands still, so each picture shows the named moment. The button study isolates the cap,
// while the flight scene arms the production host. Staged by the Design-captures registry into the integration target.
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture4273LaunchButton() async throws {
        try await launchStudy(flight: false)
    }

    func testHostedDesignCapture4126Flight() async throws {
        try await launchStudy(flight: true)
    }

    private func launchStudy(flight: Bool) async throws {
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
        let process = Process(), pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", root.appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs").path,
                             "models-nine", ISO8601DateFormatter().string(from: Date())]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        let fixture = try WireDecoder.decode(WireCockpitData.self, from: bytes)
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for reduced in (flight ? [false] : [false, true]) {
                    images += try await launchPictures(capture, bundle: bundle, official: official, fixture: fixture,
                                                       finish: finish, locale: locale, reduced: reduced, flight: flight)
                }
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": flight ? "4126-te-launch-flight" : "4273-te-launch-button", "captures": images
        ])
    }

    private func launchPictures(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle, official: URL,
                                fixture: WireCockpitData, finish: String, locale: String,
                                reduced: Bool, flight: Bool) async throws -> [[String: Any]] {
        let dark = finish == "black", suffix = "\(finish)-\(locale)"
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        defer { app.removeStatusItem() }
        let owner = CockpitConsoleOwner(bundle: official, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.hasSubscriptions = { true }
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN, profile: .full,
                                 reduceMotion: reduced, size: .percent100, skin: dark ? .teBlack : .teSilver)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let page = owner.makePage(context: context, verified: bundle)
        defer { page.discard(); withExtendedLifetime(owner) {} }
        let clock = TEManualClock(startMs: 10_000)
        page.makeNativeDeck = { try? NativeDeckMount(appearance: $0, bundle: bundle, clock: clock) }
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
        if flight {
            mount.launch.enableFlight()
        } else {
            mount.launch.canLaunch = true
            mount.launch.pictureReady = true
        }
        let models = try XCTUnwrap(mount.input.parts["key-page-models"])
        let alerts = try XCTUnwrap(mount.input.parts["key-alert"])
        let knob = try XCTUnwrap(mount.input.parts["knob"])

        /// Waits for the page's own finite motion to end.
        func settle() async throws {
            _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
        }
        /// Moves the shell's clock and waits for a picture of that moment.
        func advance(_ ms: Double) async throws {
            let draws = mount.metal.drawCount
            clock.advance(ms)
            try await g1Wait("the shell of \(suffix) after \(ms) ms") { mount.metal.drawCount > draws }
        }
        /// The destination changes at the start of the return. A pending draw can still show the button
        /// before the timer samples the advanced clock. Wait for the whole scale, then draw that frame.
        func settleKnob() async throws {
            clock.advance(2_000)
            try await g1Wait("the resting knob of \(suffix)") {
                mount.metal.launchDisplay == .normal && mount.metal.launchPrint == 1
            }
            let draws = mount.metal.drawCount
            mount.metal.draw()
            try await g1Wait("the resting knob drawn in \(suffix)") { mount.metal.drawCount > draws }
        }
        /// Waits for the page to draw this chart in this finish, and for its own finite motion to end.
        func chart(_ view: String) async throws {
            let state = "document.querySelector('[data-role=te-effort-map]')?.dataset.view === '\(view)' && document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)'"
            try await g1Wait("the \(view) chart of \(suffix)", seconds: 20) {
                (try? await web.evaluateJavaScript(state)) as? Bool == true
            }
            try await settle()
        }
        /// The words that the small display shows.
        func display(_ words: String) async throws {
            let state = "document.querySelector('[data-role=te-dot] text')?.textContent === '\(words)'"
            try await g1Wait("the small display of \(suffix) to say \(words)", seconds: 10) {
                (try? await web.evaluateJavaScript(state)) as? Bool == true
            }
        }
        func picture(_ name: String) async throws -> [String: Any] {
            var result = try await capture.capture(window, scenario: "deck-launch-\(name)-\(suffix)", locale: locale, scale: 2)
            result["teFinish"] = finish
            return result
        }
        func press(_ key: DeckPartView) async throws {
            try await g1Wait("the \(key.id) key of \(suffix)", seconds: 30) { mount.input.canUse(key) && !page.engineBusy }
            XCTAssertTrue(key.accessibilityPerformPress())
        }

        try await press(models)
        try await chart("ladder")
        // The chart can arrive ahead of the timer that seats the lever and the needle.
        try await g1Wait("the lever and knob at rest in \(suffix)") {
            mount.lastFrame?.recommendedTier == .m && mount.input.lever.nextDeadlineMs == nil &&
                mount.input.knob.nextDeadlineMs == nil
        }
        try await advance(2_000)
        XCTAssertFalse(mount.metal.showsLaunchButton)
        var images: [[String: Any]] = []
        if !reduced && !flight {
            XCTAssertEqual(mount.controls.recommendedTier, .m, "The resting knob must show a starred M in \(suffix)")
            images.append(try await picture("knob"))
        }
        try await press(models)
        try await chart("wireframe")
        try await g1Wait("the change to begin") { mount.metal.showsLaunchButton }
        XCTAssertEqual(mount.metal.launchDisplay, .normal)
        let words = WireCatalogue.launchWaiting(locale: locale)
        if flight {
            try await advance(2_000)
            try await display(words)
            try await press(knob)
            try await advance(1_000)
            try await g1Wait("the module to settle in \(suffix)", seconds: 45) {
                mount.launch.controller?.state == .settled
            }
            let overlay = try XCTUnwrap(mount.launch.flight?.window)
            XCTAssertFalse(overlay.isKeyWindow)
            let renderer = try XCTUnwrap(mount.launch.flight?.renderer)
            _ = try await renderer.evaluateJavaScript("document.querySelector('#models').click()")
            let count = try await renderer.evaluateJavaScript("document.querySelectorAll('aside section button').length")
            XCTAssertGreaterThan(try XCTUnwrap(count as? Int), 0)
            var result = try await capture.capture(overlay, scenario: "flight-menu-\(suffix)",
                                                   locale: locale, scale: 2, activate: false)
            result["teFinish"] = finish
            _ = try await renderer.evaluateJavaScript("document.querySelector('#return').click()")
            try await g1Wait("the Deck to return") { mount.launch.flight == nil }
            XCTAssertFalse(overlay.isVisible)
            return [result]
        }
        // Without Reduce Motion: the knob partway down, then just after the faces changed, everything at its lowest. With
        // it: the button half faded in.
        if !reduced {
            try await advance(100)
            XCTAssertEqual(mount.metal.launchDisplay, .normal)
            images.append(try await picture("sinking"))
        }
        clock.advance(reduced ? 105 : 86)
        try await display(words)
        XCTAssertEqual(mount.metal.launchPrint, 0)
        images.append(try await picture(reduced ? "reduce-motion" : "lowest"))
        guard !reduced else { return images }
        try await advance(420 - 186)
        XCTAssertEqual(mount.metal.launchDisplay, .waiting)
        images.append(try await picture("waiting"))

        // The cap held down, then one second after the press counted.
        let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
        mount.input.begin(knob, at: center)
        try await advance(500)
        images.append(try await picture("held"))
        mount.input.end(knob, at: center)
        try await advance(1_000)
        try await display(words)
        XCTAssertEqual(mount.metal.launchDisplay, .waiting)
        images.append(try await picture("pressed"))

        // Alerts over the 3D view: the button cannot be pressed there, so the knob is back.
        try await press(alerts)
        try await g1Wait("the knob under Alerts") { !mount.metal.showsLaunchButton }
        try await settleKnob()
        XCTAssertEqual(mount.metal.launchDisplay, .normal)
        let list = "!!document.querySelector('[data-role=te-reminder-list]') && document.querySelector('[data-role=te-dot] text')?.textContent !== '\(words)'"
        try await g1Wait("the reminders of \(suffix)", seconds: 20) { (try? await web.evaluateJavaScript(list)) as? Bool == true }
        try await settle()
        images.append(try await picture("alerts"))
        try await press(alerts)
        try await g1Wait("the button after Alerts") { mount.metal.showsLaunchButton }
        try await advance(2_000)
        try await display(words)

        // A level previewed in the flat view, then the 3D view: the preview has ended.
        try await press(models)
        try await chart("ladder")
        try await g1Wait("the knob in the flat view") { !mount.metal.showsLaunchButton }
        try await settleKnob()
        try await g1Wait("the knob of \(suffix)") { mount.input.canUse(knob) && !page.engineBusy }
        XCTAssertTrue(knob.accessibilityPerformDecrement())
        try await g1Wait("the previewed level") { mount.lastFrame?.previewTier != nil }
        try await press(models)
        try await chart("wireframe")
        try await g1Wait("the button after a preview") { mount.metal.showsLaunchButton }
        try await advance(2_000)
        try await display(words)
        XCTAssertNil(mount.lastFrame?.previewTier)
        images.append(try await picture("preview"))

        // The host can launch and has no picture yet.
        let draws = mount.metal.drawCount
        mount.launch.pictureReady = false
        try await g1Wait("the dark button") { mount.metal.drawCount > draws }
        try await display(WireCatalogue.launchPreparing(locale: locale))
        XCTAssertEqual(mount.metal.launchDisplay, .preparing)
        images.append(try await picture("preparing"))
        return images
    }
}
