// SPDX-License-Identifier: MIT
// #4311: a chosen moment on the Quota page's time strip, in the native Deck. Each state opens its own page under the
// fixture's fixed clock, presses the keys a person would and waits for the expression that te-moment-capture.spec.mjs
// also waits for. Every state has a deadline of its own, so one that is not reached costs its own picture, and the scene
// ends by itself before the job's limit. Staged by the 4380-te-quota-moment scenario with CaptureDeadline.swift.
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
    let settle: String

    init(_ object: [String: Any]) throws {
        data = try WireDecoder.decode(WireCockpitData.self,
                                      from: JSONSerialization.data(withJSONObject: XCTUnwrap(object["data"])))
        now = try XCTUnwrap(object["now"] as? NSNumber).uint64Value
        showUsed = try XCTUnwrap(object["showUsed"] as? Bool)
        key = object["key"] as? String
        shiftArrows = try XCTUnwrap(object["hours"] as? Int)
        arrows = try XCTUnwrap(object["events"] as? Int)
        ready = try XCTUnwrap(object["ready"] as? String)
        check = try XCTUnwrap(object["check"] as? String)
        settle = try XCTUnwrap(object["settle"] as? String)
    }
}

/// The app that the states of one finish and language share; the first of them starts it.
@MainActor private final class MomentHost {
    var app: EngineDockMenuApplication?
}

/// Where one state is, for its failure, and the page to close behind it. The page holds its owner weakly.
@MainActor private final class MomentStep {
    var name = "starting"
    var owner: CockpitConsoleOwner?
    var page: CockpitWindowController?
}

/// Unbuffered, so the job's log says how far the scene came and how long each picture took.
private func momentNote(_ text: String) {
    FileHandle.standardError.write(Data("quota-moment \(text)\n".utf8))
}

extension G1SettingsJourneys {
    func testHostedDesignCapture4380() async throws {
        continueAfterFailure = true
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let saved = application.appearance
        defer { application.appearance = saved }
        // A state the scene has no time left for fails by name; the pictures already taken are kept.
        let end = ContinuousClock.now + .seconds(7 * 60)
        let official = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest),
                                               allowOfficial: true)
        let states = try await momentStates()
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let host = MomentHost()
                defer { host.app?.removeStatusItem() }
                for object in try XCTUnwrap(states[locale]) {
                    let picture = "quota-moment-\(try XCTUnwrap(object["name"] as? String))-\(finish)-\(locale)"
                    guard ContinuousClock.now < end else {
                        XCTFail("\(picture).png: not taken, the scene's 7 minutes are spent")
                        continue
                    }
                    let step = MomentStep()
                    let start = ContinuousClock.now
                    do {
                        images.append(try await withCaptureDeadline(40) {
                            try await self.momentPicture(capture, object, host: host, step: step, official: official,
                                                         bundle: bundle, picture: picture, finish: finish, locale: locale)
                        })
                        momentNote("\(picture): taken in \(ContinuousClock.now - start)")
                    } catch {
                        momentNote("\(picture): failed after \(ContinuousClock.now - start) at \(step.name)")
                        XCTFail("\(picture).png at \(step.name): \(error)")
                    }
                    // Also when the state's task is still waiting: its window must not stay for the next one.
                    step.page?.discard()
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

    /// Every state in both languages, from one run of node. A file and a handler: nothing here blocks the main thread.
    private func momentStates() async throws -> [String: [[String: Any]]] {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("quota-moment-\(UUID().uuidString).json")
        XCTAssertTrue(FileManager.default.createFile(atPath: file.path, contents: nil))
        defer { try? FileManager.default.removeItem(at: file) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", CommunityCockpitEntryTests.repoRoot()
            .appendingPathComponent("desktop/tests/cockpit/te-moment-capture-fixture.mjs").path]
        process.standardOutput = try FileHandle(forWritingTo: file)
        defer { if process.isRunning { process.terminate() } }
        let status: Int32 = try await withCaptureDeadline(60) {
            try await withCheckedThrowingContinuation { continuation in
                process.terminationHandler = { @Sendable done in continuation.resume(returning: done.terminationStatus) }
                do { try process.run() } catch { continuation.resume(throwing: error) }
            }
        }
        XCTAssertEqual(status, 0)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: [[String: Any]]])
    }

    private func momentPicture(_ capture: HostedDesignCapture, _ object: [String: Any], host: MomentHost,
                               step: MomentStep, official: URL, bundle: VerifiedCockpitBundle, picture: String,
                               finish: String, locale: String) async throws -> [String: Any] {
        let dark = finish == "black"
        step.name = "reading the state"
        let state = try MomentState(object)
        XCTAssertEqual(state.data.projection.invalidRowCount, 0)
        if host.app == nil {
            step.name = "starting the app"
            let rows = try WireRowsSnapshot(sequence: 1, projection: state.data.projection)
            host.app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        }
        try Task.checkCancellation()
        step.name = "opening the Deck"
        let app = try XCTUnwrap(host.app)
        let owner = CockpitConsoleOwner(bundle: official, settingsStore: app.settingsHost.application.editor.store)
        step.owner = owner
        owner.verifiedBundle = bundle
        owner.hasSubscriptions = { true }
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true, showUsedPercent: state.showUsed,
                                 size: .percent100, skin: dark ? .teBlack : .teSilver)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "design-capture", generation: 1)
        let page = owner.makePage(context: context, verified: bundle)
        step.page = page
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
        func run(_ script: String) async throws -> Any? {
            try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        }
        func shows(_ expression: String, _ what: String, seconds: Double = 10) async throws {
            step.name = "waiting for \(what)"
            try await g1Wait("\(picture): \(what)", seconds: seconds) {
                (try? await run("return " + expression)) as? Bool == true
            }
        }
        try await shows("document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)' && \(state.ready)",
                        "the Quota page", seconds: 20)
        if let id = state.key {
            step.name = "pressing \(id)"
            let part = try XCTUnwrap(mount.input.parts[id])
            try await g1Wait("\(picture): \(id) ready", seconds: 10) { mount.input.canUse(part) && !page.engineBusy }
            XCTAssertTrue(part.accessibilityPerformPress())
            try await shows("!!document.querySelector('[data-role=te-subscription][aria-pressed=true]')", "\(id) pressed")
        }
        if state.shiftArrows + state.arrows > 0 {
            step.name = "moving on the strip"
            XCTAssertTrue(window.makeFirstResponder(web))
            _ = try await run("document.querySelector('[data-role=quota-tape]').focus(); return true")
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
        step.name = "waiting for the page to be still"
        _ = try await run(state.settle)
        step.name = "taking the screenshot"
        try Task.checkCancellation()
        var result = try await capture.capture(window, scenario: picture, locale: locale, scale: 2)
        result["teFinish"] = finish
        return result
    }
}
