// SPDX-License-Identifier: MIT
// #4273: the knob, its lowest point, the standing launch button and the Reduce Motion fade, in the whole official Deck.
// The shell gets a clock that stands still, so each picture shows the named moment. The app has no host that can launch
// yet, so the scene says yes in its place. Staged by the Design-captures registry into the integration target.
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
                for reduced in [false, true] {
                    images += try await launchPictures(capture, bundle: bundle, official: official, fixture: fixture,
                                                       finish: finish, locale: locale, reduced: reduced)
                }
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "4273-te-launch-button", "captures": images
        ])
    }

    private func launchPictures(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle, official: URL,
                                fixture: WireCockpitData, finish: String, locale: String,
                                reduced: Bool) async throws -> [[String: Any]] {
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
        mount.launch.canLaunch = true
        mount.launch.pictureReady = true
        let models = try XCTUnwrap(mount.input.parts["key-page-models"])

        /// Waits for the page to draw this chart in this finish, and for its own finite motion to end.
        func chart(_ view: String) async throws {
            let state = "document.querySelector('[data-role=te-effort-map]')?.dataset.view === '\(view)' && document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)'"
            try await g1Wait("the \(view) chart of \(suffix)", seconds: 20) {
                (try? await web.evaluateJavaScript(state)) as? Bool == true
            }
            _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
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
        func press() async throws {
            try await g1Wait("the Models key of \(suffix)", seconds: 30) { mount.input.canUse(models) && !page.engineBusy }
            XCTAssertTrue(models.accessibilityPerformPress())
        }

        try await press()
        try await chart("ladder")
        clock.advance(2_000) // the lamps of the keys have settled
        XCTAssertFalse(mount.metal.showsLaunchButton)
        var images: [[String: Any]] = []
        if !reduced { images.append(try await picture("knob")) }
        try await press()
        try await chart("wireframe")
        try await g1Wait("the change to begin") { mount.metal.showsLaunchButton }
        XCTAssertEqual(mount.metal.launchDisplay, .normal)
        let words = locale == "en-US" ? "Launch" : "按下 发射"
        // Without Reduce Motion: just after the faces changed, everything at its lowest. With it: the button half faded in.
        clock.advance(reduced ? 105 : 186)
        try await display(words)
        XCTAssertEqual(mount.metal.launchPrint, 0)
        images.append(try await picture(reduced ? "reduce-motion" : "lowest"))
        guard !reduced else { return images }
        let draws = mount.metal.drawCount
        clock.advance(420 - 186)
        try await g1Wait("the standing button") { mount.metal.drawCount > draws }
        XCTAssertEqual(mount.metal.launchDisplay, .waiting)
        images.append(try await picture("waiting"))
        return images
    }
}
