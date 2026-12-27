// SPDX-License-Identifier: MIT
// #3344: the Deck's subscription manager after a press of Retry that started no read, with two signed-out rows and a row
// that reads below them. It is the app's own panel: the native frame, the page of the official web build, and the rows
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
    static func write(to out: URL) async throws {
        let bundle = try officialPage()
        let layout = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: layout)).surfaces.first { $0.id == "subscriptions" })
        let app = NSApplication.shared, appearance = app.appearance
        defer { app.appearance = appearance }
        for (finish, theme) in [("silver", "day"), ("black", "night")] {
            app.appearance = NSAppearance(named: theme == "night" ? .darkAqua : .aqua)
            for (language, suffix) in [(SettingsLanguage.english, "en"), (.chinese, "zh")] {
                let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
                defer { panel.close() }
                var state = try await answeredRows(language)
                state["version"] = 1; state["locale"] = language.rawValue; state["theme"] = theme
                state["reduceMotion"] = true; state["appearance"] = "system"; state["motion"] = "system"; state["contrast"] = false
                state["channel"] = "stable"; state["canUpdate"] = false; state["keySounds"] = false; state["haptics"] = true
                state["selfTest"] = true; state["appVersion"] = "1.0.0"
                XCTAssertTrue(panel.show(state: state))
                let window = try XCTUnwrap(panel.window)
                let web = try XCTUnwrap(page(in: try XCTUnwrap(window.contentView)))
                let expected = language == .english
                    ? ["Sign in from Terminal first", "Retries at 14:06", "Sign in from Terminal first", "No reply; try again"]
                    : ["先去终端登录", "14:06 自动重试", "先去终端登录", "没回应，请重试"]
                try await wait(for: expected, in: web)
                let drawn = try await snapshot(web)
                try picture(of: window, web: web, page: drawn)
                    .write(to: out.appendingPathComponent("subscriptions-manager-retry-\(suffix)-\(finish).png"))
                // #3831: use the same host and page with the manager's answer to a confirmed stop.
                let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
                for (result, error) in [("refused", refused), ("unknown", .interrupted(.outcomeUnknown))] {
                    let (manager, _, _) = try await TEManagedSubscriptionsTests.manager(.allowed, error: error, language: language)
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
            }
        }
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

    /// The panel's rows as the app sends them: Kiro waits for a time, Cursor's press got no reply, Codex reads.
    private static func answeredRows(_ language: SettingsLanguage) async throws -> [String: Any] {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-retry-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        func signedOut(_ tool: String, _ name: String) -> SettingsSubscription {
            SettingsSubscription(id: tool, name: .init(name, name), vendor: tool, source: .unavailable, causeCode: "not_signed_in", tool: tool)
        }
        var context = SettingsPageContext()
        context.subscriptions = [signedOut("kiro", "Kiro"), signedOut("cursor", "Cursor"),
                                 SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "openai", source: .fresh,
                                                      tool: "codex", readRoute: .runtimeRpc, observedAt: Date())]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        try await editor.store.update { $0.language = language }
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { _ in }
        let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-25T14:05:07Z"), disabledReason: .cooldown)
        let answer = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro", timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
        let pressed = try XCTUnwrap(answer.until).addingTimeInterval(-240)
        entry.controller.clock = { pressed }
        entry.controller.setRetryNotice(answer, tool: "kiro")
        entry.controller.setRetryNotice(RetryNotice.unanswered, tool: "cursor")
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
