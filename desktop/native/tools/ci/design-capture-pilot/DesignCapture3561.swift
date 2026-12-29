// SPDX-License-Identifier: MIT
// The official Usage and Quota pages inside the native Deck. Each input path starts with a fresh window.
// Staged by the Design-captures registry into the integration target.
import AppKit
import WebKit
import XCTest
import ModelPlanWire
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    private enum KnobScene {
        case usageKeyboard, usagePointer, quotaReturn
    }

    func testHostedDesignCapture3561KnobFocus() async throws {
        try await captureKnobScenes(area: "3561-te-knob-focus", fixture: "models-nine",
                                    scenes: [.usageKeyboard, .usagePointer])
    }

    func testHostedDesignCaptureQuotaReturnToCurrent() async throws {
        try await captureKnobScenes(area: "te-quota-return-to-current", fixture: "models-current-high",
                                    scenes: [.quotaReturn])
    }

    private func captureKnobScenes(area: String, fixture name: String, scenes: [KnobScene]) async throws {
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
        let fixture = try knobFixture(root, name: name)
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                for scene in scenes {
                    images += try await knobPictures(capture, bundle: bundle, fixture: fixture,
                                                     finish: finish, locale: locale, scene: scene)
                }
            }
        }
        let environment = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": area, "captures": images
        ])
    }

    // Both fixtures have five tiers. Usage starts at M and Quota at H with M recommended.
    private func knobFixture(_ root: URL, name: String) throws -> WireCockpitData {
        let process = Process()
        let pipe = Pipe()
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

    private func knobPictures(_ capture: HostedDesignCapture, bundle: VerifiedCockpitBundle,
                              fixture: WireCockpitData, finish: String, locale: String,
                              scene: KnobScene) async throws -> [[String: Any]] {
        let dark = finish == "black"
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let app = try await entry(locale: locale, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        defer { app.removeStatusItem() }
        let owner = CockpitConsoleOwner(bundle: CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official"),
                                        settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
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
        let knob = try XCTUnwrap(mount.input.parts["knob"])
        let suffix = "\(finish)-\(locale)"
        if scene == .quotaReturn {
            return [try await captureQuotaReturn(capture, mount: mount, window: window, web: web,
                                                 knob: knob, suffix: suffix, locale: locale)]
        }
        let usage = try XCTUnwrap(mount.input.parts["key-page-usage"])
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
                                     suffix: suffix, locale: locale, keyboard: scene == .usageKeyboard)
    }

    private func captureQuotaReturn(_ capture: HostedDesignCapture, mount: NativeDeckMount, window: NSWindow,
                                    web: WKWebView, knob: DeckPartView, suffix: String,
                                    locale: String) async throws -> [String: Any] {
        let input = mount.input
        try await g1Wait("Quota with a recorded H and recommended M in \(suffix)", seconds: 30) {
            guard let frame = mount.lastFrame, input.canUse(knob), frame.currentTier == .h,
                  frame.recommendedTier == .m, frame.previewTier == nil,
                  frame.lamps.contains(where: { $0.partId == "key-page-quota-lamp" && $0.state == .orange }) else {
                return false
            }
            let finish = suffix.hasPrefix("black") ? "black" : "silver"
            let state = "document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(finish)'"
            return (try? await web.evaluateJavaScript(state)) as? Bool == true
        }
        let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
        input.begin(knob, at: center)
        input.move(knob, to: CGPoint(x: center.x, y: center.y - 26))
        try await g1Wait("the XH detent") { mount.lastFrame?.previewTier == .xh }
        input.move(knob, to: center)
        input.end(knob, at: center)
        try await g1Wait("the released H comparison") {
            mount.lastFrame?.currentTier == .h && mount.lastFrame?.previewTier == .h &&
                input.knob.previewActive && !input.knob.dragging
        }
        try await verifyQuotaComparison(web, locale: locale)
        let image = try await capture.capture(window, scenario: "deck-quota-return-\(suffix)",
                                              locale: locale, scale: 1)
        XCTAssertEqual(mount.lastFrame?.currentTier, .h)
        XCTAssertEqual(mount.lastFrame?.previewTier, .h)
        XCTAssertTrue(input.knob.previewActive, "The capture must finish inside the release window")
        return image
    }

    private func verifyQuotaComparison(_ web: WKWebView, locale: String) async throws {
        let script = #"""
        (() => {
          const zh = document.documentElement.lang.startsWith('zh');
          const lower = document.querySelector('.te-lower');
          const head = lower.querySelector('.te-compare-head');
          const columns = [...lower.querySelectorAll('.te-comparison > div')];
          const dot = document.querySelector('[data-role=te-dot] svg.preview');
          const errors = [];
          const rect = node => node.getBoundingClientRect();
          const fits = node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth;
          if (!head || head.querySelector('.te-badge')?.textContent !== (zh ? '预演 H' : 'Preview H') ||
              ![...head.children].every(fits)) errors.push('comparison heading');
          if (columns.length !== 3) errors.push('comparison columns');
          columns.forEach((column, index) => {
            const value = column.querySelector('[data-role=comparison-value]');
            const marker = column.querySelector('[data-role=comparison-now]');
            const caption = column.querySelector('small');
            const needle = column.querySelector('.te-bar .needle');
            if (value?.textContent !== ['±0%', '×1.0', '×1.0'][index] ||
                marker?.textContent !== (zh ? '当前 H' : 'now H') || !needle?.classList.contains('lit')) {
              errors.push('value or current marker ' + index);
              return;
            }
            const rows = [column.querySelector('span'), value, column.querySelector('.te-bar'), marker, caption];
            if (!rows.every(fits) || rows.some((row, i) => i && rect(rows[i - 1]).bottom > rect(row).top) ||
                rect(caption).bottom > rect(lower).bottom || rect(caption).right > rect(lower).right ||
                rect(marker).left < rect(column).left || rect(marker).right > rect(column).right) {
              errors.push('clipped or overlapping column ' + index);
            }
          });
          const labels = dot?.querySelectorAll('text[y="13"]');
          if (dot?.querySelectorAll('.cur').length !== 1 || labels?.length !== 2 ||
              labels[0].textContent !== (zh ? '预演' : 'Try') || labels[1].textContent !== (zh ? '当前 H' : 'now H') ||
              rect(labels[0]).right >= rect(labels[1]).left) errors.push('small display');
          return errors;
        })()
        """#
        let result = try await web.evaluateJavaScript(script)
        let errors = try XCTUnwrap(result as? [String])
        XCTAssertTrue(errors.isEmpty, "\(locale): \(errors)")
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
