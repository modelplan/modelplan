// SPDX-License-Identifier: MIT
// #3846: keyboard navigation in the app's subscription window with synthetic host replies.
import AppKit
import WebKit
import XCTest
import ModelPlanTEShell
import ModelPlanTEWindowLayout
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCapture3846Subscriptions() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let layout = try TELayout.decode(Data(contentsOf: url))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        SettingsFramePreview.configureTypography()
        var images: [[String: Any]] = []
        for dark in [false, true] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
            defer { panel.close() }
            images += try await subscriptionFocusPictures(panel, capture: capture, dark: dark)
        }
        let env = ProcessInfo.processInfo.environment
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(env["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA, "harnessSHA": try XCTUnwrap(env["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "subscriptions-focus", "captures": images
        ])
    }

    private func subscriptionFocusPictures(_ panel: TEAuxiliaryPanel, capture: HostedDesignCapture,
                                           dark: Bool) async throws -> [[String: Any]] {
        let finish = dark ? "black" : "silver"
        let tools: [[String: Any]] = (1...5).map { index in
            ["id": "sample-\(index)", "name": "Subscription \(index)", "plan": "Pro",
             "status": "reading", "attached": true, "routes": ["local"], "location": "", "last": "",
             "actions": index == 5 ? ["dismiss", "revoke"] : []]
        }
        let state: [String: Any] = [
            "version": 1, "locale": "en", "theme": dark ? "night" : "day", "appearance": "system",
            "reduceMotion": true, "motion": "system", "contrast": false, "channel": "stable",
            "canUpdate": false, "keySounds": false, "haptics": false, "selfTest": false, "appVersion": "1.0.0",
            "subscriptionTools": tools
        ]
        panel.onIntent = { [weak panel] intent in
            guard case .manage(let id, let action) = intent, id == "sample-5" else { return }
            var reply = state
            switch action {
            case "revoke":
                reply["subscriptionPending"] = ["id": id, "action": action]
            case "dismiss":
                var hidden = tools
                hidden[4]["dismissed"] = true
                hidden[4]["actions"] = ["restore"]
                reply["subscriptionTools"] = hidden
            default: return
            }
            panel?.update(reply)
        }
        XCTAssertTrue(panel.show(state: state))
        let window = try XCTUnwrap(panel.window)
        let web = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? WKWebView }.first)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("five subscriptions in the key window") {
            guard window.isKeyWindow else { return false }
            return (try? await web.evaluateJavaScript("document.querySelectorAll('[data-sub-row]').length === 5")) as? Bool == true
        }
        XCTAssertTrue(window.makeFirstResponder(web))
        _ = try await web.callAsyncJavaScript("await document.fonts.ready; return true", arguments: [:], in: nil, contentWorld: .page)

        func press(_ characters: String, _ code: UInt16, flags: NSEvent.ModifierFlags = []) throws {
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code))
                if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
            }
        }
        func waitForFocus(_ selector: String) async throws {
            try await g1Wait(selector) {
                (try? await web.evaluateJavaScript("document.activeElement.matches('\(selector)')")) as? Bool == true
            }
        }
        func picture(_ name: String, selector: String) async throws -> [String: Any] {
            let check = """
            const target = document.activeElement;
            const screen = document.querySelector('.te-sub-manage-screen').getBoundingClientRect();
            const box = target.getBoundingClientRect();
            const ring = getComputedStyle(target);
            const margin = Math.max(0, parseFloat(ring.outlineOffset) + parseFloat(ring.outlineWidth));
            return document.getElementById('cockpit').dataset.finish === finish && target.matches(selector) &&
              document.querySelectorAll(':focus-visible').length === 1 && target.matches(':focus-visible') &&
              ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) > 0 &&
              box.top - margin >= screen.top && box.bottom + margin <= screen.bottom &&
              box.left - margin >= screen.left && box.right + margin <= screen.right;
            """
            try await g1Wait("one visible focus ring on \(name)") {
                (try? await web.callAsyncJavaScript(check, arguments: ["selector": selector, "finish": finish],
                                                    in: nil, contentWorld: .page)) as? Bool == true
            }
            return try await capture.capture(window, scenario: "subscriptions-focus-\(name)-\(finish)-en-US",
                                             locale: "en-US", scale: 1)
        }

        let fifth = "[data-sub-row=sample-5]"
        for index in 1...4 {
            try press("\t", 48)
            try await waitForFocus("[data-sub-row=sample-\(index)] .te-sub-summary")
        }
        try press("\t", 48)
        try await waitForFocus(fifth + " .te-sub-check")
        try press("\t", 48)
        try await waitForFocus(fifth + " .te-sub-summary")
        try press("\r", 36)
        let expanded = fifth + " .te-sub-summary[aria-expanded=true]"
        var images = [try await picture("open", selector: expanded)]
        try press("\t", 48)
        try await waitForFocus("[data-sub-id=sample-5][data-sub-action=revoke]")
        try press("\r", 36)
        try await g1Wait("Revoke replaced by Confirm") {
            (try? await web.evaluateJavaScript("!!document.querySelector('[data-sub-id=sample-5][data-sub-action=confirm]')")) as? Bool == true
        }
        images.append(try await picture("revoke", selector: expanded))
        try press("\t", 48, flags: .shift)
        try await waitForFocus(fifth + " .te-sub-check")
        try press(" ", 49)
        images.append(try await picture("hidden", selector: fifth + " .te-sub-check[aria-checked=false][data-sub-action=restore]"))
        return images
    }
}
