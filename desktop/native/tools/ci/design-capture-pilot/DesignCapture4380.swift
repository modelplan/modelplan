// SPDX-License-Identifier: MIT
// #4311: a chosen moment on the Quota page's time strip, in the native Deck. Each state opens its own window under the
// fixture's fixed clock, presses the keys a person would and waits for the expression that te-moment-capture.spec.mjs
// also waits for. Staged by the 4380-te-quota-moment scenario.
import AppKit
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

/// One state of te-moment-capture-fixture.mjs.
private struct MomentState {
    let data: WireCockpitData
    let now: UInt64
    let showUsed: Bool
    let key: String?
    let shiftArrows: Int
    let arrows: Int
    let ready: String
    let check: String
}

extension G1SettingsJourneys {
    func testHostedDesignCapture4380() async throws {
        continueAfterFailure = true
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let saved = application.appearance
        defer { application.appearance = saved }
        let official = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest),
                                               allowOfficial: true)
        let names = try JSONDecoder().decode([String].self, from: momentOutput([]))
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for name in names {
                    // One state that is not reached costs its own picture, not the others.
                    do {
                        images.append(try await momentPicture(capture, official: official, bundle: bundle,
                                                              name: name, finish: finish, locale: locale))
                    } catch {
                        XCTFail("quota-moment-\(name)-\(finish)-\(locale).png: \(error)")
                    }
                }
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "quota-moment", "captures": images
        ])
    }

    private func momentOutput(_ arguments: [String]) throws -> Data {
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", CommunityCockpitEntryTests.repoRoot()
            .appendingPathComponent("desktop/tests/cockpit/te-moment-capture-fixture.mjs").path] + arguments
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        return bytes
    }

    private func momentState(_ name: String, locale: String) throws -> MomentState {
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: momentOutput([name, locale])) as? [String: Any])
        let data = try WireDecoder.decode(WireCockpitData.self,
                                          from: JSONSerialization.data(withJSONObject: XCTUnwrap(object["data"])))
        XCTAssertEqual(data.projection.invalidRowCount, 0)
        return MomentState(data: data,
                           now: try XCTUnwrap(object["now"] as? NSNumber).uint64Value,
                           showUsed: try XCTUnwrap(object["showUsed"] as? Bool),
                           key: object["key"] as? String,
                           shiftArrows: try XCTUnwrap(object["hours"] as? Int),
                           arrows: try XCTUnwrap(object["events"] as? Int),
                           ready: try XCTUnwrap(object["ready"] as? String),
                           check: try XCTUnwrap(object["check"] as? String))
    }

    private func momentPicture(_ capture: HostedDesignCapture, official: URL, bundle: VerifiedCockpitBundle,
                               name: String, finish: String, locale: String) async throws -> [String: Any] {
        let dark = finish == "black"
        let state = try momentState(name, locale: locale)
        let rows = try WireRowsSnapshot(sequence: 1, projection: state.data.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        defer { app.removeStatusItem() }
        let owner = CockpitConsoleOwner(bundle: official, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.hasSubscriptions = { true }
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true, showUsedPercent: state.showUsed,
                                 size: .percent100, skin: dark ? .teBlack : .teSilver)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let page = owner.makePage(context: context, verified: bundle)
        defer { page.discard(); withExtendedLifetime(owner) {} }
        page.verificationIgnoreDesktopOcclusion = true
        page.verificationApplicationActive = { true }
        #if MODELPLAN_TEST_ONLY_SPI
        // The states stand on a fixed day. The Deck allows one navigation, so its clock is set before the document loads.
        let milliseconds = state.now
        page.verificationNoWindowClock = { milliseconds }
        page.configureVerification = { configuration in
            configuration.userContentController.addUserScript(WKUserScript(
                source: "Date.now = () => \(milliseconds)", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        #endif
        let data = state.data
        page.onShown = { [weak page] in
            if let page, let ticket = page.queryTicket { page.display(data, ticket: ticket) }
        }
        // A subscription's key asks the host for its page; with no coordinator here, the harness answers as it does.
        page.onIntent = { [weak page] intent in
            if case .scopeSelect(let key) = intent { page?.updateScope(key) }
        }
        page.open()
        let window = try XCTUnwrap(page.window)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let web = try XCTUnwrap(page.verificationWebView)
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        func shows(_ expression: String, _ what: String) async throws {
            try await g1Wait("\(name)-\(finish)-\(locale): \(what)", seconds: 30) {
                (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil,
                                                    contentWorld: .page)) as? Bool == true
            }
        }
        try await shows("document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)' && \(state.ready)",
                        "the Quota page")
        if let id = state.key {
            let part = try XCTUnwrap(mount.input.parts[id])
            try await g1Wait("\(id) ready") { mount.input.canUse(part) && !page.engineBusy }
            XCTAssertTrue(part.accessibilityPerformPress())
            try await shows("!!document.querySelector('[data-role=te-subscription][aria-pressed=true]')", id)
        }
        if state.shiftArrows + state.arrows > 0 {
            XCTAssertTrue(window.makeFirstResponder(web))
            _ = try await web.callAsyncJavaScript("document.querySelector('[data-role=quota-tape]').focus(); return true", arguments: [:], in: nil,
                                                  contentWorld: .page)
            // Shift and the right arrow move three hours on seven days; the arrow alone goes to the next event. The
            // page takes trusted keys only.
            for (count, shift) in [(state.shiftArrows, true), (state.arrows, false)] {
                for _ in 0..<count {
                    for type in [NSEvent.EventType.keyDown, .keyUp] {
                        let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero,
                            modifierFlags: shift ? [.shift] : [], timestamp: ProcessInfo.processInfo.systemUptime,
                            windowNumber: window.windowNumber, context: nil, characters: "\u{F703}",
                            charactersIgnoringModifiers: "\u{F703}", isARepeat: false, keyCode: 124))
                        if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
                    }
                    try await Task.sleep(for: .milliseconds(50))
                }
            }
        }
        try await shows(state.check, "the state")
        // A chosen moment starts the Deck's 60 s way back to now, itself an animation: wait for the short ones only.
        _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime <= 1000).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
        var result = try await capture.capture(window, scenario: "quota-moment-\(name)-\(finish)-\(locale)",
                                               locale: locale, scale: 2)
        result["teFinish"] = finish
        return result
    }
}
