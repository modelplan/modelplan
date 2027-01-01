// SPDX-License-Identifier: MIT
// #4273: the knob on its way down and at its lowest, the launch button ready, held, pressed and without its picture, the
// 3D view under Alerts and after a preview, and the Reduce Motion fade, in the whole official Deck.
// The shell gets a clock that stands still, so each picture shows the named moment. The flight scene runs through
// the production Deck factory. Staged by the Design-captures registry into the integration target.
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
        try await captureLaunch(flight: false)
    }

    func testHostedDesignCapture4126Flight() async throws {
        try await captureLaunch(flight: true)
    }

    private func captureLaunch(flight: Bool) async throws {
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
        if flight {
            images.append(try await communityDial(capture, root: root, fixture: fixture))
        }
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for reduced in [false, true] {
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
            "runAttempt": capture.attempt, "area": flight ? "4126-te-models-flight" : "4273-te-launch-button", "captures": images
        ])
    }

    private func communityDial(_ capture: HostedDesignCapture, root: URL, fixture: WireCockpitData) async throws -> [String: Any] {
        let directory = root.appendingPathComponent("desktop/cockpit/.tmp/community")
        let manifest = try Data(contentsOf: directory.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: directory, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let bridge = CockpitBridgeState(context: context)
        let receiver = DialReceipt(bridge)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
        config.userContentController.add(receiver, name: "cockpit")
        let bounds = NSRect(x: 0, y: 0, width: 580, height: 528)
        let window = NSWindow(contentRect: bounds, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer {
            config.userContentController.removeScriptMessageHandler(forName: "cockpit")
            window.close()
        }
        let web = WKWebView(frame: bounds, configuration: config)
        window.contentView = web
        window.center()
        window.orderFrontRegardless()
        let address = "modelplan-cockpit://bundle/index.html?pageId=\(bridge.pageID.uuidString)&skin=te&form=deck"
        web.load(URLRequest(url: try XCTUnwrap(URL(string: address))))
        try await g1Wait("the community page") {
            (try? await web.evaluateJavaScript("!!window.modelPlanCockpit")) as? Bool == true
        }
        func send(_ raw: String) async throws {
            let result = try await web.callAsyncJavaScript("return window.modelPlanCockpit.receive(raw)",
                                                          arguments: ["raw": raw], in: nil, contentWorld: .page)
            XCTAssertEqual(result as? Bool, true)
        }
        try await send(bridge.load(.init(theme: .night, locale: .en, profile: .full, reduceMotion: true, skin: .teBlack),
                                   shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)))
        try await g1Wait("the community bridge") { bridge.ready }
        try await send(bridge.setVisibility(.init(visible: true, occluded: false, key: true)))
        try await send(bridge.display(fixture, ticket: XCTUnwrap(bridge.queryTicket)))
        try await g1Wait("the community dial") {
            (try? await web.evaluateJavaScript("!!document.querySelector('.te-dial-index')")) as? Bool == true
        }
        return try await capture.capture(window, scenario: "deck-community-dial-en-US", locale: "en-US", scale: 2)
    }

    private func flightPictures(_ capture: HostedDesignCapture, mount: NativeDeckMount, window: NSWindow,
                                web: WKWebView, clock: TEManualClock, locale: String, suffix: String,
                                reduced: Bool) async throws -> [[String: Any]] {
        let controller = try XCTUnwrap(mount.launch.controller)
        let overlay = try XCTUnwrap(controller.overlay)
        let flight = try XCTUnwrap(overlay.picture.contentView as? ModelsFlight)
        defer { mount.launch.endFlight() }
        try await g1Wait("the chart from the live page") { flight.ready }
        let english = locale == "en-US"
        var images: [[String: Any]] = []
        func small(_ state: String, _ word: String) async throws {
            let script = "document.querySelector('[data-role=te-dot] text')?.textContent === '\(word)'"
            try await g1Wait("the \(state) display") { (try? await web.evaluateJavaScript(script)) as? Bool == true }
            images.append(try await capture.capture(window, scenario: "deck-flight-\(state)-\(suffix)", locale: locale,
                                                    scale: 2, activate: false))
        }
        func display(_ state: String) async throws {
            flight.displayIfNeeded()
            images.append(try await capture.capture(overlay.picture, scenario: "display-flight-\(state)-\(suffix)",
                                                    locale: locale, scale: 1, activate: false, including: window))
        }
        func advanceFlight(_ ms: Double) {
            clock.advance(ms)
            controller.tick()
            controller.onFrame?()
        }
        if reduced {
            advanceFlight(3_000)
            // The first sample starts the fade at ignition.
            advanceFlight(75)
            XCTAssertEqual(mount.launch.display, .back)
            try await display("reduce-motion")
            advanceFlight(75)
        } else {
            for second in [3, 2, 1] {
                XCTAssertEqual(mount.launch.display, second == 3 ? .three : second == 2 ? .two : .one)
                try await small("count-\(second)", english ? "Cancel" : "再按取消")
                advanceFlight(1_000)
            }
            try await small("skip", english ? "Skip" : "跳过")
            advanceFlight(420)
            try await display("climb")
            advanceFlight(560)
            try await display("pull")
            advanceFlight(420)
            XCTAssertEqual(controller.state, .settled)
            try await small("back", english ? "Return" : "返回")
            flight.hover(nil)
            try await display("settled")
            flight.hover(NSPoint(x: flight.chartFrame.midX, y: flight.buttonFrame.midY))
            XCTAssertTrue(flight.lit)
            try await display("settled-lit")
        }
        let point = NSPoint(x: flight.buttonFrame.midX, y: flight.buttonFrame.midY)
        flight.click(from: point, to: point)
        XCTAssertEqual(controller.state, .returning)
        advanceFlight(reduced ? 75 : 350)
        try await display(reduced ? "return-reduced" : "return")
        advanceFlight(700)
        XCTAssertNil(controller.overlay)
        return images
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
        if flight {
            owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, clock: clock) }
        } else {
            page.makeNativeDeck = { try? NativeDeckMount(appearance: $0, bundle: bundle, clock: clock) }
        }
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
        if !flight {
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
        let words = locale == "en-US" ? "Launch" : "按下 发射"
        if flight {
            try await advance(2_000)
            try await display(words)
            try await press(knob)
            return try await flightPictures(capture, mount: mount, window: window, web: web, clock: clock,
                                            locale: locale, suffix: suffix, reduced: reduced)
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
        try await display(locale == "en-US" ? "Preparing" : "准备中")
        XCTAssertEqual(mount.metal.launchDisplay, .preparing)
        images.append(try await picture("preparing"))
        return images
    }
}

@MainActor private final class DialReceipt: NSObject, WKScriptMessageHandler {
    let bridge: CockpitBridgeState
    init(_ bridge: CockpitBridgeState) { self.bridge = bridge }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let raw = message.body as? String else { return }
        _ = try? bridge.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
    }
}
