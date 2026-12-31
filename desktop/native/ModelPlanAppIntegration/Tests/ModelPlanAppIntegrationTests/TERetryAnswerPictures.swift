// SPDX-License-Identifier: MIT
// #3344 and #3410: two signed-out rows and a retry in progress after a timed-out reading, plus six held presses.
// It is the app's own panel: the native frame, the page of the official web build, and the rows
// that TEManagedSubscriptions makes of the real answers. Silver and black, English and Chinese, 2x.
import AppKit
import WebKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import ModelPlanWire
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

@MainActor enum TERetryAnswerPictures {
    /// Both lists take the same subscription. Its last successful read predates the admitted retry.
    static func reading() throws -> (subscription: SettingsSubscription, notice: RetryNotice) {
        let observed = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-25T13:05:07Z"))
        let subscription = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "openai",
                                                source: .stale, cause: .words("timeout"), tool: "codex",
                                                readRoute: .runtimeRpc, observedAt: observed)
        let admitted = try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-25T14:05:07Z"))
        return (subscription, try XCTUnwrap(RetryNotice.reply([admitted], tool: subscription.tool)))
    }

    static func write(to out: URL) async throws {
        let bundle = try officialPage()
        let layout = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: layout)).surfaces.first { $0.id == "subscriptions" })
        let app = NSApplication.shared, appearance = app.appearance
        defer { app.appearance = appearance }
        for (finish, theme) in [("silver", "day"), ("black", "night")] {
            app.appearance = NSAppearance(named: theme == "night" ? .darkAqua : .aqua)
            for (held, language, suffix) in [false, true].flatMap({ held -> [(Bool, SettingsLanguage, String)] in
                [(held, .english, "en"), (held, .chinese, "zh")]
            }) {
                let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
                defer { panel.close() }
                var state = try await answeredRows(language, held: held)
                state["version"] = 1; state["locale"] = language.rawValue; state["theme"] = theme
                state["reduceMotion"] = true; state["appearance"] = "system"; state["motion"] = "system"; state["contrast"] = false
                state["channel"] = "stable"; state["canUpdate"] = false; state["keySounds"] = false; state["haptics"] = true
                state["selfTest"] = true; state["appVersion"] = "1.0.0"
                XCTAssertTrue(panel.show(state: state))
                let window = try XCTUnwrap(panel.window)
                let content = try XCTUnwrap(window.contentView)
                let web = try XCTUnwrap(page(in: content))
                let footer = try XCTUnwrap(content.subviews.compactMap { $0 as? NSTextField }.first { !$0.isHidden })
                XCTAssertFalse(footer.stringValue.isEmpty, suffix)
                XCTAssertTrue(content.bounds.contains(web.frame), suffix)
                XCTAssertTrue(content.bounds.contains(footer.frame), "Privacy explanation clipped in \(suffix)")
                XCTAssertGreaterThanOrEqual(footer.frame.minY, web.frame.maxY, suffix)
                let textBox = NSRect(x: 0, y: 0, width: footer.bounds.width, height: 10_000)
                let needed = try XCTUnwrap(footer.cell).cellSize(forBounds: textBox)
                XCTAssertLessThanOrEqual(needed.height, footer.bounds.height, suffix)
                let addKey = try XCTUnwrap(window.titlebarAccessoryViewControllers.first?.view as? NSButton)
                XCTAssertEqual(addKey.title, TEAuxiliaryPanel.addKeyTitle(chinese: language == .chinese))
                XCTAssertTrue(addKey.window === window)
                // Each signed-out row shows the engine's next step immediately before its own retry notice.
                var expected = [
                    try XCTUnwrap(ReaderCause.words("not_signed_in", tool: "kiro").stepBesideReason).value(language),
                    language == .english ? "Retries at 14:06" : "14:06 自动重试",
                    try XCTUnwrap(ReaderCause.words("not_signed_in", tool: "cursor").stepBesideReason).value(language),
                    RetryNotice.unanswered.short.value(language)
                ]
                let reading = try Self.reading()
                let time = TEDiagnosticsSection.readTime(try XCTUnwrap(reading.subscription.observedAt))
                expected.append((language == .english ? "Last read " : "上次读到 ") + time)
                expected.append(reading.notice.short.value(language))
                if held { expected = RetryNotice.Wait.allCases.map { RetryNotice.waiting($0).short.value(language) } }
                try await wait(for: expected, in: web)
                let drawn = try await snapshot(web)
                try picture(of: window, web: web, page: drawn)
                    .write(to: out.appendingPathComponent("subscriptions-manager-retry-\(held ? "held-" : "")\(finish)-\(suffix).png"))
                if held { continue }
                // #3831: use the same host and page with the manager's answer to a confirmed stop.
                let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
                for (result, error) in [("refused", refused), ("unknown", .interrupted(.outcomeUnknown))] {
                    let (manager, _, client) = try await TEManagedSubscriptionsTests.manager(.allowed, error: error, language: language)
                    defer { client.finishInspection() }
                    let key = TEManagedSubscriptionsTests.KeyWindow(contentRect: .zero, styleMask: .titled, backing: .buffered, defer: false)
                    key.isReleasedWhenClosed = false
                    defer { key.close() }
                    var answer: String?
                    manager.announce = { _, message in answer = message }
                    manager.perform(tool: "0000000000000011", action: "revoke", window: key)
                    manager.perform(tool: "0000000000000011", action: "confirm", window: key)
                    for _ in 0..<100 where answer == nil { try await Task.sleep(for: .milliseconds(10)) }
                    let rows = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
                    let notice = try XCTUnwrap(rows.first?["notice"] as? String)
                    state["subscriptionTools"] = rows
                    panel.update(state)
                    try await wait(for: [notice], in: web)
                    let page = try await snapshot(web)
                    try picture(of: window, web: web, page: page)
                        .write(to: out.appendingPathComponent("subscriptions-stop-\(result)-\(suffix)-\(finish).png"))
                }
                for scenario in ["stopped", "allow-failed", "allow-unknown", "removed"] {
                    let rows = try await permissionRows(scenario, language: language, refused: refused)
                    state["subscriptionTools"] = rows
                    panel.update(state)
                    try await waitForPermissionRow(scenario, rows: rows, in: web)
                    let page = try await snapshot(web)
                    try picture(of: window, web: web, page: page)
                        .write(to: out.appendingPathComponent("subscriptions-\(scenario)-\(suffix)-\(finish).png"))
                }
                // #4027: the title bar owns Back. Use the host's Add action and select ZCode with Return.
                web.isHidden = false
                state["subscriptionTools"] = [[
                    "id": "zcode", "name": "ZCode", "plan": "", "status": "waiting", "attached": false,
                    "routes": ["local", "key"], "location": "Local runtime interface", "last": "", "actions": ["allow", "key"]
                ] as [String: Any]]
                panel.update(state)
                try await captureConnection(window, web: web, key: addKey, out: out, suffix: "\(suffix)-\(finish)", language: language)
            }
        }
    }

    private static func captureConnection(_ window: NSWindow, web: WKWebView, key: NSButton, out: URL, suffix: String,
                                          language: SettingsLanguage) async throws {
        let back = language == .english ? "Back" : "返回"
        let ready = """
        const row = document.querySelector('[data-sub-row=zcode]');
        return !!row && window.modelPlanTEPanel.setAdding(true);
        """
        for attempt in 0..<600 {
            let opened = try await web.callAsyncJavaScript(ready, arguments: [:], in: nil, contentWorld: .page)
            if opened as? Bool == true { break }
            if attempt == 599 { throw CocoaError(.fileReadUnknown) }
            try await Task.sleep(for: .milliseconds(25))
        }
        for scene in ["add", "connect"] {
            let selector = scene == "add" ? ".te-sub-grid [data-sub-id=zcode]" : ".te-sub-route button"
            let check = """
            await document.fonts.ready;
            return !!document.querySelector(selector) && !!document.querySelector('.te-sub-heading h2');
            """
            for attempt in 0..<600 {
                let drawn = try await web.callAsyncJavaScript(check, arguments: ["selector": selector], in: nil, contentWorld: .page)
                if drawn as? Bool == true && key.title == back && key.isEnabled { break }
                if attempt == 599 {
                    XCTFail("Missing \(scene) view or Back key in \(suffix)")
                    throw CocoaError(.fileReadUnknown)
                }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTAssertGreaterThanOrEqual(key.frame.width, 76)
            XCTAssertGreaterThanOrEqual(key.frame.height, 24)
            let page = try await snapshot(web)
            try picture(of: window, web: web, page: page)
                .write(to: out.appendingPathComponent("subscriptions-\(scene)-\(suffix).png"))
            if scene == "add" {
                web.isHidden = false
                window.makeKeyAndOrderFront(nil)
                window.makeFirstResponder(web)
                _ = try await web.callAsyncJavaScript("document.querySelector(selector).focus()",
                                                      arguments: ["selector": selector], in: nil, contentWorld: .page)
                let enter = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
                window.sendEvent(enter)
            }
        }
    }

    private static func permissionRows(_ scenario: String, language: SettingsLanguage, refused: EngineClientError) async throws -> [[String: Any]] {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let allowing = scenario.hasPrefix("allow-")
        let error: EngineClientError? = allowing ? (scenario == "allow-failed" ? refused : .interrupted(.outcomeUnknown)) : nil
        let (manager, entry, client) = try await TEManagedSubscriptionsTests.manager(
            allowing ? .unset : .allowed, error: error, language: language, directory: root)
        defer { client.finishInspection() }
        let window = TEManagedSubscriptionsTests.window()
        defer { window.close() }
        manager.announce = { _, _ in }
        let id = try XCTUnwrap(TEManagedSubscriptionsTests.row(manager)["id"] as? String)
        let controller = entry.controller
        let confirmation: ScopeConsentConfirmation?
        switch scenario {
        case "stopped": confirmation = controller.requestToolRevoke("codex")
        case "removed": confirmation = controller.requestRemoval(forTool: "codex")
        default: confirmation = controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["runtime"])
        }
        await manager.confirm(try XCTUnwrap(confirmation).id, rowID: id, window: window)
        if !allowing {
            let (_, stopped, _) = try await TEManagedSubscriptionsTests.manager(.denied)
            entry.acceptedFacts(try XCTUnwrap(stopped.controller.facts))
        }
        let first = try TEManagedSubscriptionsTests.row(manager)
        XCTAssertEqual(first["attached"] as? Bool, scenario == "stopped")
        let actions = try XCTUnwrap(first["actions"] as? [String])
        XCTAssertEqual(actions.contains("allow"), scenario != "allow-unknown")
        XCTAssertEqual(actions.contains("remove"), scenario == "stopped")
        let following = try WireConsentScope(scope: "cursor.status", tool: "cursor", route: .statusLine,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        // The second row is independent of this request. Do not feed it back as a consent readback.
        let (neighbor, neighborEntry, _) = try await TEManagedSubscriptionsTests.manager(.unset, language: language)
        neighborEntry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [following]))
        return [first, try TEManagedSubscriptionsTests.row(neighbor)]
    }

    private static func waitForPermissionRow(_ scenario: String, rows: [[String: Any]], in web: WKWebView) async throws {
        let id = try XCTUnwrap(rows.first?["id"] as? String)
        let notice = rows.first?["notice"] as? String ?? ""
        let code = """
        const row = document.querySelector('[data-sub-row="' + id + '"]');
        if (!row || !row.nextElementSibling?.matches('.te-sub-manage-row, .te-sub-heading')) return false;
        const line = row.querySelector('small[role=status]');
        const button = row.querySelector('.te-sub-row-action button');
        if ((line?.textContent ?? '') !== notice || !!button !== (scenario !== 'allow-unknown')) return false;
        if (row.querySelector('.te-sub-status').dataset.state !== (scenario === 'stopped' ? 'stopped' : 'waiting')) return false;
        await document.fonts.ready;
        const box = row.getBoundingClientRect();
        const next = row.nextElementSibling.getBoundingClientRect();
        if (box.bottom > next.top) return false;
        if (!line) return true;
        const text = line.getBoundingClientRect();
        return line.scrollWidth <= line.clientWidth && text.bottom <= box.bottom &&
          (!button || text.top >= button.getBoundingClientRect().bottom);
        """
        for _ in 0..<600 {
            let drawn = try await web.callAsyncJavaScript(code, arguments: ["id": id, "notice": notice, "scenario": scenario],
                                                          in: nil, contentWorld: .page)
            if drawn as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("Missing or overlapping permission row for \(scenario)")
        throw CocoaError(.fileReadUnknown)
    }

    /// The job that runs this capture does not build the web page, so the capture builds it from this checkout.
    private static func officialPage() throws -> VerifiedCockpitBundle {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        // A change of the page alone does not start the Mac: its look is judged by the browser pictures.
        let cockpit = root.appendingPathComponent("desktop/cockpit/build.mjs").deletingLastPathComponent()
        func npm(_ arguments: [String]) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            process.arguments = ["npm"] + arguments
            process.currentDirectoryURL = cockpit
            try process.run()
            process.waitUntilExit()
            XCTAssertEqual(process.terminationStatus, 0, "npm " + arguments.joined(separator: " "))
        }
        if !FileManager.default.fileExists(atPath: cockpit.appendingPathComponent("node_modules/.bin/tsc").path) {
            try npm(["ci", "--ignore-scripts"])
        }
        try npm(["run", "build:official"])
        let built = cockpit.appendingPathComponent(".tmp/official")
        let manifest = try Data(contentsOf: built.appendingPathComponent("bundle-manifest.json"))
        return try VerifiedCockpitBundle(root: built, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    }

    /// The panel's rows as the app sends them: Kiro waits for a time, Cursor's press got no reply, Codex retries after a timeout. `held`:
    /// six tools whose reads failed, each with one of the notes of a held press.
    private static func answeredRows(_ language: SettingsLanguage, held: Bool) async throws -> [String: Any] {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-retry-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        func signedOut(_ tool: String, _ name: String) -> SettingsSubscription {
            SettingsSubscription(id: tool, name: .init(name, name), vendor: tool, source: .unavailable, cause: .words("not_signed_in", tool: tool), tool: tool)
        }
        let failed = [("kiro", "Kiro"), ("cursor", "Cursor"), ("copilot", "GitHub Copilot"), ("codex", "Codex"), ("claude", "Claude"),
                      ("antigravity", "Antigravity")]
        var context = SettingsPageContext()
        let reading = try Self.reading()
        context.subscriptions = held ? failed.map { item in
            SettingsSubscription(id: item.0, name: .init(item.1, item.1), vendor: item.0, source: .unavailable, cause: .words("rpc_error", tool: item.0), tool: item.0)
        } : [signedOut("kiro", "Kiro"), signedOut("cursor", "Cursor"), reading.subscription]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        try await editor.store.update { $0.language = language }
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { _ in }
        if held {
            for (item, wait) in zip(failed, RetryNotice.Wait.allCases) { entry.controller.setRetryNotice(RetryNotice.waiting(wait), tool: item.0) }
            return TEManagedSubscriptions(entry: entry, editor: editor, focus: nil).snapshot()
        }
        let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-25T14:05:07Z"), disabledReason: .cooldown)
        let answer = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro", timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
        let pressed = try XCTUnwrap(answer.until).addingTimeInterval(-240)
        entry.controller.clock = { pressed }
        entry.controller.setRetryNotice(answer, tool: "kiro")
        entry.controller.setRetryNotice(RetryNotice.unanswered, tool: "cursor")
        entry.controller.setRetryNotice(reading.notice, tool: reading.subscription.tool)
        return TEManagedSubscriptions(entry: entry, editor: editor, focus: nil).snapshot()
    }

    private static func page(in view: NSView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews { if let web = page(in: child) { return web } }
        return nil
    }

    /// The page has drawn these lines, and its fonts are there.
    private static func wait(for lines: [String], in web: WKWebView) async throws {
        let read = "return [...document.querySelectorAll('.te-sub-status small, .te-sub-manage-row > small[role=status]')].map(line => line.textContent).join('\\n')"
        var seen: String?
        for _ in 0..<600 {
            seen = (try? await web.callAsyncJavaScript(read, arguments: [:], in: nil, contentWorld: .page)) as? String
            if seen == lines.joined(separator: "\n") {
                _ = try await web.callAsyncJavaScript("await document.fonts.ready; return true", arguments: [:], in: nil, contentWorld: .page)
                // The panel enables its Add key when the page's reply is back.
                try await Task.sleep(for: .milliseconds(200))
                return
            }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("the manager shows \(seen ?? "nothing"), not \(lines)")
        throw CocoaError(.fileReadUnknown)
    }

    private static func snapshot(_ web: WKWebView) async throws -> NSImage {
        let configuration = WKSnapshotConfiguration()
        configuration.snapshotWidth = NSNumber(value: Double(web.bounds.width) * 2)
        return try await web.takeSnapshot(configuration: configuration)
    }

    /// The frame drawn by AppKit, with the page's own picture where the page stands.
    private static func picture(of window: NSWindow, web: WKWebView, page: NSImage) throws -> Data {
        let shown = web.convert(web.bounds, to: window.contentView?.superview)
        web.isHidden = true
        window.displayIfNeeded()
        let chrome = try XCTUnwrap(window.contentView?.superview)
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(chrome.bounds.width * 2),
            pixelsHigh: Int(chrome.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = chrome.bounds.size
        chrome.cacheDisplay(in: chrome.bounds, to: bitmap)
        var place = shown
        if chrome.isFlipped { place.origin.y = chrome.bounds.height - place.maxY }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        page.draw(in: place, from: .zero, operation: .sourceOver, fraction: 1)
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }
}
