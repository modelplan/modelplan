// SPDX-License-Identifier: MIT
// #4273: the knob on its way down and at its lowest, the launch button ready, held, pressed and without its picture, the
// 3D view under Alerts and after a preview, and the Reduce Motion fade, in the whole official Deck.
// The shell gets a clock that stands still, so each picture shows the named moment. The button study isolates the cap,
// while the flight scene arms the production host. Staged by the Design-captures registry into the integration target.
import AppKit
import ModelPlanShellInterface
@testable import ModelPlanTEShell
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

@MainActor private final class DialBridge: NSObject, WKScriptMessageHandler {
    let state: CockpitBridgeState

    init(context: CockpitEngineContext) {
        state = CockpitBridgeState(context: context)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let raw = message.body as? String else { return }
        _ = try? state.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
    }
}

extension G1SettingsJourneys {
    func testHostedDesignCapture4126CommunityDial() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let root = CommunityCockpitEntryTests.repoRoot()
        // The pictures job installs the cockpit dependencies but builds only the official edition.
        // Build the community edition once, before opening any of the four windows.
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.currentDirectoryURL = root
        process.arguments = ["node", root.appendingPathComponent("desktop/cockpit/build.mjs").path]
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            XCTFail("Community cockpit build exited with status \(process.terminationStatus)")
            throw CocoaError(.fileReadUnknown)
        }
        let community = root.appendingPathComponent("desktop/cockpit/.tmp/community")
        let manifest = try Data(contentsOf: community.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: community, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
        XCTAssertEqual(bundle.edition, "community")
        let fixture = try launchFixture(root, name: "models-nine")
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let saved = application.appearance
        defer { application.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                images.append(try await communityDial(capture, bundle: bundle, fixture: fixture,
                                                      finish: finish, locale: locale))
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "4126-te-community-dial", "captures": images
        ])
    }

    // Exercise the community bundle's web controls, without mounting the official Metal shell.
    private func communityDial(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle, fixture: WireCockpitData,
                               finish: String, locale: String) async throws -> [String: Any] {
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let bridge = DialBridge(context: context)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        bundle.installResources(in: configuration)
        configuration.userContentController.add(bridge, name: "cockpit")
        let rect = NSRect(x: 0, y: 0, width: 580, height: 528)
        let web = WKWebView(frame: rect, configuration: configuration)
        let window = NSWindow(contentRect: rect, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        defer {
            configuration.userContentController.removeScriptMessageHandler(forName: "cockpit")
            window.close()
        }
        let url = try XCTUnwrap(URL(string: "modelplan-cockpit://bundle/index.html?pageId=\(bridge.state.pageID)&skin=te&form=deck"))
        web.load(URLRequest(url: url))
        try await g1Wait("the community Deck script", seconds: 20) {
            (try? await web.evaluateJavaScript("!!window.modelPlanCockpit")) as? Bool == true
        }
        func send(_ raw: String) async throws {
            let accepted = try await web.callAsyncJavaScript("return window.modelPlanCockpit.receive(raw)",
                                                            arguments: ["raw": raw], in: nil, contentWorld: .page)
            XCTAssertEqual(accepted as? Bool, true)
        }
        let dark = finish == "black"
        let appearance = CockpitAppearance(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                           profile: .full, reduceMotion: true, size: .percent100,
                                           skin: dark ? .teBlack : .teSilver)
        try await send(bridge.state.load(appearance, shell: .init(closed: false, attached: true,
                                                                  forcedClosed: false, tier: .tall)))
        try await g1Wait("the community bridge") { bridge.state.queryTicket != nil }
        try await send(bridge.state.setVisibility(.init(visible: true, occluded: false, key: true)))
        try await send(bridge.state.display(fixture, ticket: XCTUnwrap(bridge.state.queryTicket)))
        try await g1Wait("the Models key") {
            (try? await web.evaluateJavaScript("document.querySelector('[data-act=page3]')?.disabled === false")) as? Bool == true
        }
        _ = try await web.evaluateJavaScript("document.querySelector('[data-act=page3]').click()")
        let ready = """
        (() => {
          const deck = document.querySelector('.te-deck');
          const dial = deck?.querySelector('.te-dial');
          const pointer = deck?.querySelector('.te-dial-index');
          if (!dial || dial.disabled || !pointer || deck.dataset.finish !== '\(finish)' ||
              !deck.querySelector('[data-role=te-effort-map][data-view=ladder]')) return false;
          const box = dial.getBoundingClientRect();
          const origin = getComputedStyle(pointer).transformOrigin.split(' ').map(parseFloat);
          return Math.abs(pointer.offsetLeft + origin[0] - dial.offsetLeft - dial.offsetWidth / 2) < .1 &&
            Math.abs(pointer.offsetTop + origin[1] - dial.offsetTop - dial.offsetHeight / 2) < .1 && box.width > 0;
        })()
        """
        try await g1Wait("the centred community dial in \(finish) \(locale)", seconds: 20) {
            (try? await web.evaluateJavaScript(ready)) as? Bool == true
        }
        var image = try await capture.capture(window, scenario: "community-dial-\(finish)-\(locale)", locale: locale, scale: 2)
        image["teFinish"] = finish
        return image
    }

    func testHostedDesignCapture4273LaunchButton() async throws {
        try await launchStudy(flight: false)
    }

    func testHostedDesignCapture4126Flight() async throws {
        try await launchStudy(flight: true)
    }

    private func launchFixture(_ root: URL, name: String) throws -> WireCockpitData {
        let process = Process(), pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", root.appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs").path,
                             name, ISO8601DateFormatter().string(from: Date())]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        return try WireDecoder.decode(WireCockpitData.self, from: bytes)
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
        let fixture = try launchFixture(root, name: "models-nine")
        let partial = flight ? try launchFixture(root, name: "models-flight") : nil
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for reduced in (flight ? [false] : [false, true]) {
                    images += try await launchPictures(capture, bundle: bundle, official: official, fixture: fixture,
                                                       finish: finish, locale: locale, reduced: reduced, flight: flight)
                    if let partial {
                        images += try await launchPictures(capture, bundle: bundle, official: official, fixture: partial,
                                                           finish: finish, locale: locale, reduced: false, flight: true,
                                                           partial: true)
                    }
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

    // Installed before the adapter saves requestAnimationFrame. Advance the module and its
    // countdown together, then let WebKit present the result without advancing the film.
    private var flightClock: String {
        """
        (() => {
          const present = window.requestAnimationFrame.bind(window);
          const pending = new Map();
          let id = 0;
          window.requestAnimationFrame = callback => {
            pending.set(++id, callback);
            return id;
          };
          window.cancelAnimationFrame = id => pending.delete(id);
          window.flightPending = () => pending.size > 0;
          window.flightStep = async time => {
            const callbacks = [...pending.values()];
            pending.clear();
            if (!callbacks.length) throw Error('No flight frame');
            for (const callback of callbacks) callback(time);
            await new Promise(resolve => present(() => present(resolve)));
            return true;
          };
        })();
        """
    }

    private func flightPictures(_ capture: HostedDesignCapture, mount: NativeDeckMount, finish: String,
                                locale: String, partial: Bool) async throws -> [[String: Any]] {
        let suffix = "\(finish)-\(locale)"
        let flight = try XCTUnwrap(mount.launch.flight)
        let overlay = try XCTUnwrap(flight.window)
        // The press opens the overlay synchronously. DeckLaunch prepares its page in a later task.
        try await g1Wait("the flight renderer in \(suffix)", seconds: 45) {
            mount.launch.flight === flight && flight.renderer != nil
        }
        let renderer = try XCTUnwrap(flight.renderer)
        XCTAssertFalse(overlay.isKeyWindow)
        func waitForFrame(_ ms: Int) async throws {
            try await g1Wait("the next flight frame at \(ms) in \(suffix)", seconds: 45) {
                guard mount.launch.flight === flight, flight.renderer === renderer else { return false }
                return (try? await renderer.evaluateJavaScript("window.flightPending()")) as? Bool == true
            }
        }
        func step(_ ms: Int) async throws {
            try await waitForFrame(ms)
            let drawn = try await renderer.callAsyncJavaScript("return await window.flightStep(time)",
                                                              arguments: ["time": ms], in: nil, contentWorld: .page)
            XCTAssertEqual(drawn as? Bool, true)
        }
        func photograph(_ name: String) async throws -> [String: Any] {
            var result = try await capture.capture(overlay, scenario: "flight-\(name)-\(suffix)",
                                                   locale: locale, scale: 2, activate: false)
            result["teFinish"] = finish
            return result
        }

        for ms in [0, 1_000, 2_000, 3_000] { try await step(ms) }
        try await g1Wait("ignition in \(suffix)") { mount.launch.controller?.state == .launched }
        var images: [[String: Any]] = []
        // The module starts at -3 seconds. Its flame peaks at .06, the lift begins
        // at .48 and the camera crosses the plane before the 3.2 second landing.
        if partial {
            try await step(4_650)
            images.append(try await photograph("makers"))
        } else {
            try await step(3_060)
            images.append(try await photograph("ignition"))
            try await step(3_950)
            images.append(try await photograph("climb"))
            try await step(5_550)
            images.append(try await photograph("over"))
        }
        try await step(6_200)
        try await g1Wait("the module to settle in \(suffix)", seconds: 45) {
            mount.launch.controller?.state == .settled
        }
        let notice = try await renderer.evaluateJavaScript("document.querySelector('output').textContent") as? String
        let expected = partial ? WireCatalogue.sentence("launch.modelsShown", locale: locale,
                                                       params: ["shown": "9", "total": "11"]) : ""
        XCTAssertEqual(notice, expected)
        images.append(try await photograph(partial ? "partial" : "rest"))
        _ = try await renderer.evaluateJavaScript("document.querySelector('button').click()")
        try await g1Wait("the return to begin in \(suffix)") { mount.launch.controller?.state == .returning }
        try await step(7_000)
        if !partial {
            try await step(7_550)
            images.append(try await photograph("return"))
        }
        // The last callback disposes the web view, so it has no next presentation to await.
        try await waitForFrame(8_300)
        _ = try await renderer.evaluateJavaScript("window.flightStep(8300); true")
        try await g1Wait("the Deck to return") { mount.launch.flight == nil }
        XCTAssertFalse(overlay.isVisible)
        return images
    }

    private func launchPictures(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle, official: URL,
                                fixture: WireCockpitData, finish: String, locale: String,
                                reduced: Bool, flight: Bool, partial: Bool = false) async throws -> [[String: Any]] {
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
            #if MODELPLAN_TEST_ONLY_SPI
            mount.launch.verificationFlightClock = WKUserScript(source: flightClock, injectionTime: .atDocumentStart,
                                                                forMainFrameOnly: true)
            #endif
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
        /// A frozen clock may leave the drawable idle. Draw the sampled frame even at rest.
        func drawShell(_ moment: String) async throws {
            let draws = mount.metal.drawCount
            mount.metal.draw()
            try await g1Wait(moment) { mount.metal.drawCount > draws }
        }
        /// Sample before drawing so a pending draw cannot satisfy the wait with the previous frame.
        func advance(_ ms: Double) async throws {
            clock.advance(ms)
            mount.metal.sampleFrame()
            try await drawShell("the shell of \(suffix) after \(ms) ms")
        }
        /// The destination changes at the start of the return. Wait for the whole scale, then draw that frame.
        func settleKnob() async throws {
            clock.advance(2_000)
            mount.metal.sampleFrame()
            try await g1Wait("the resting knob of \(suffix)") {
                mount.metal.launchDisplay == .normal && mount.metal.launchPrint == 1
            }
            try await drawShell("the resting knob drawn in \(suffix)")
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
        let words = WireCatalogue.sentence("launch.waiting", locale: locale)!
        if flight {
            try await advance(2_000)
            try await display(words)
            try await press(knob)
            try await advance(1_000)
            return try await flightPictures(capture, mount: mount, finish: finish, locale: locale, partial: partial)
        }
        // Without Reduce Motion: the knob partway down, then just after the faces changed, everything at its lowest. With
        // it: the button half faded in.
        if !reduced {
            try await advance(100)
            XCTAssertEqual(mount.metal.launchDisplay, .normal)
            images.append(try await picture("sinking"))
        }
        try await advance(reduced ? 105 : 86)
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
        mount.launch.pictureReady = false
        try await drawShell("the dark button")
        try await display(WireCatalogue.sentence("launch.preparing", locale: locale)!)
        XCTAssertEqual(mount.metal.launchDisplay, .preparing)
        images.append(try await picture("preparing"))
        return images
    }
}
