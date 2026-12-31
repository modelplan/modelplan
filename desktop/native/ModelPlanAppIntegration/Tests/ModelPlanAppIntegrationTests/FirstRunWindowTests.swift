// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import XCTest
@testable import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// #2976: the one-page first run in its own window: the list, one tool's consent, no tool found and an engine that failed,
/// and (#4042) the list and the consent of tools that are read with their saved sign-in.
/// The window, the page and its words come from the app's own host over invented facts; nothing on this Mac is read.
/// With TEFIRSTRUN_WINDOW_OUTPUT the same test also draws every state in silver and black, English and Chinese: the design
/// capture 2976-te-first-run (design-capture-pilot/DesignCapture2976.swift) sets it.
@MainActor final class FirstRunWindowTests: XCTestCase {
    private struct Scene {
        let name: String, focus: String?, engine: SettingsWindowHost.FirstRunEngine, tools: Bool, shows: String
        /// The one tool of a scene whose saved sign-in is read.
        var signIn: String? = nil
    }
    private static let signInFiles = ["cursor": "~/Library/Application Support/Cursor/User/globalStorage/state.vscdb",
                                      "grok": "~/.grok/auth.json", "kimi": "~/.kimi-code/credentials/kimi-code.json"]
    private static let scenes = [
        Scene(name: "list", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex]"),
        Scene(name: "consent", focus: "codex", engine: .ready, tools: true, shows: "[data-first-consent=codex]"),
        Scene(name: "none", focus: nil, engine: .ready, tools: false, shows: "[data-role=te-no-tool]"),
        Scene(name: "failed", focus: nil, engine: .failed, tools: false, shows: "[data-role=te-first-failed]"),
        Scene(name: "list-sign-in", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=cursor]", signIn: "cursor"),
        Scene(name: "consent-sign-in", focus: "cursor", engine: .ready, tools: true, shows: "[data-first-consent=cursor]", signIn: "cursor"),
        Scene(name: "consent-grok-sign-in", focus: "grok", engine: .ready, tools: true, shows: "[data-first-consent=grok]", signIn: "grok"),
        Scene(name: "consent-kimi-sign-in", focus: "kimi", engine: .ready, tools: true, shows: "[data-first-consent=kimi]", signIn: "kimi"),
    ]

    private func repository() -> URL {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return root
    }
    private func capture(_ name: String) throws -> Data {
        try Data(contentsOf: repository().appendingPathComponent("schema/app-cli/captures/" + name))
    }

    private func facts(tools: Bool, only: [(String, String, String, String)]? = nil) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: capture("WireConsentFacts.json")) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        let paths = [("codex.runtime_usage", "codex", "runtime_rpc", "unset"), ("claude.account_usage.saved_login", "claude", "saved_login_api", "unset"),
                     ("kiro.runtime_usage", "kiro", "runtime_rpc", "allowed"), ("antigravity.local_history", "antigravity", "local_log", "unset")]
        object["scopes"] = (only ?? (tools ? paths : [])).map { id, tool, route, state -> [String: Any] in
            var scope = base
            scope["scope"] = id; scope["tool"] = tool; scope["route"] = route; scope["state"] = state; scope["detected"] = true
            scope["retired"] = false; scope["defaultCheck"] = false; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        object["readerRoutes"] = [[String: Any]]()
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func webView(in view: NSView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews { if let web = webView(in: child) { return web } }
        return nil
    }

    private func wait(for selector: String, in web: WKWebView, _ what: String) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        var shown = false
        while true {
            shown = (try? await web.callAsyncJavaScript("await document.fonts.ready; return document.querySelector(selector) !== null",
                arguments: ["selector": selector], in: nil, contentWorld: .page)) as? Bool ?? false
            if shown || ContinuousClock.now >= deadline { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(shown, "\(what): the page shows \(selector)")
        try await Task.sleep(for: .milliseconds(200))
    }

    /// The whole window, title bar included, at 2x. The web view draws in another process, so its own picture is laid in.
    private func picture(_ window: NSWindow, web: WKWebView, file: String, into folder: URL) async throws -> [String: Any] {
        window.displayIfNeeded()
        let chrome = try XCTUnwrap(window.contentView?.superview, file)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        let configuration = WKSnapshotConfiguration()
        configuration.snapshotWidth = NSNumber(value: Double(web.bounds.width) * 2)
        let page = try await web.takeSnapshot(configuration: configuration)
        // In window coordinates, because the title bar's own view can be flipped.
        let place = web.convert(web.bounds, to: nil)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        page.draw(in: place, from: .zero, operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
        return ["file": file, "windowSizePoints": ["width": Double(bounds.width), "height": Double(bounds.height)]]
    }

    /// #4042: each line about a saved sign-in is whole and in sight, none is printed twice, and the file is named. The
    /// host's sentence about the sign-in is not on the page.
    private func checkSignIn(in web: WKWebView, tool: String, consent: Bool, file: String) async throws {
        let script = """
            return [...document.querySelectorAll(selector)].map(line => {
              const box = line.getBoundingClientRect();
              return { text: line.textContent, whole: line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight &&
                box.width > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight };
            });
            """
        let found = try await web.callAsyncJavaScript(script, arguments: ["selector": consent ? ".te-first-detail p" : ".te-first-name > *"],
                                                      in: nil, contentWorld: .page) as? [[String: Any]]
        let lines = try XCTUnwrap(found, file)
        let texts = lines.compactMap { $0["text"] as? String }
        XCTAssertTrue(lines.allSatisfy { $0["whole"] as? Bool == true }, "a line is cut: \(file) \(lines)")
        XCTAssertEqual(Set(texts).count, texts.count, "a line is printed twice: " + file)
        let path = try XCTUnwrap(Self.signInFiles[tool], file)
        // The list names the file on a line of its own; the consent names it under Reads and under Location.
        XCTAssertTrue(consent ? texts.count > 1 && texts.prefix(2).allSatisfy { $0.contains(path) } : texts.contains(path),
                      "the sign-in file is named: " + file)
        let body = try await web.callAsyncJavaScript("return document.body.textContent", arguments: [:], in: nil,
                                                     contentWorld: .page) as? String
        let page = try XCTUnwrap(body, file)
        XCTAssertFalse(page.contains("The sign-in on this Mac") || page.contains("本机的登录信息"), "the row's sentence is printed: " + file)
    }

    /// #4290: the list with a tool whose key was refused, for the design captures. `rows` hold that tool's one row.
    func drawRejectedKeyFirstRun(_ rows: WireRowsSnapshot, into folder: URL, dark: Bool, locale: String) async throws {
        let row = try XCTUnwrap(rows.projection.rows.first)
        let english = locale == "en-US"
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        let official = repository().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let layout = try TELayout.decode(Data(contentsOf: repository().appendingPathComponent("desktop/shared/te/layout/windows.layout.json")))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let application = NSApplication.shared
        let appearance = application.appearance
        defer { application.appearance = appearance }
        application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let file = "first-run-key-rejected-\(finish.rawValue)-\(locale).png"
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-capture-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
        _ = try await store.update {
            $0.te.appearance = dark ? .night : .day
            $0.motion = .on
        }
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
        })
        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [(row.id + ".account_usage.api_key", row.id, "api_key_api", "allowed")]))
        let settings = SettingsApplicationCoordinator(store: store, apply: { _ in })
        await settings.reload()
        var context = settings.editor.context
        context.subscriptions = [SettingsSubscription(id: row.id, name: .init(row.name.en, row.name.zh), source: .unavailable,
                                                      cause: ReaderCause(row.reason, nextStep: row.nextStep), tool: row.id)]
        settings.editor.update(context: context)
        let host = SettingsWindowHost(application: settings, canPresent: { true }, activate: {}, scopeConsentEntry: entry)
        host.makeFirstRunWindow = { TEAuxiliaryPanel(bundle: bundle, surface: surface) }
        host.firstRunEngine = { .ready }
        tearDownOnMain { host.closeFirstRun() }
        await host.prepareFirstRun()
        XCTAssertTrue(host.showFirstRun(focus: nil), file)
        let window = try XCTUnwrap(host.firstRunWindow, file)
        let web = try XCTUnwrap(webView(in: try XCTUnwrap(window.contentView, file)), file)
        try await wait(for: "[data-first-row=\(row.id)] .te-first-cause", in: web, file)
        let shown = try await web.callAsyncJavaScript("return document.querySelector('.te-first-cause').textContent",
                                                      arguments: [:], in: nil, contentWorld: .page) as? String
        XCTAssertEqual(shown, english ? row.reason.text.en : row.reason.text.zh, file)
        _ = try await picture(window, web: web, file: file, into: folder)
    }

    func testTheWindowShowsTheListOneConsentNoToolAndAFailedEngine() async throws {
        let folder = ProcessInfo.processInfo.environment["TEFIRSTRUN_WINDOW_OUTPUT"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        if let folder { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        let official = repository().appendingPathComponent("desktop/cockpit/.tmp/official")
        // The GUI leg does not build the official cockpit; cockpit-spi-tests builds it and requires this test to pass.
        guard folder != nil || FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("needs the canonical official cockpit build")
        }
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let layout = try TELayout.decode(Data(contentsOf: repository().appendingPathComponent("desktop/shared/te/layout/windows.layout.json")))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: capture("WireRowsSnapshot.json"))
        let application = NSApplication.shared
        let appearance = application.appearance
        defer { application.appearance = appearance }
        var images = [[String: Any]]()
        for finish in folder == nil ? [.silver] : TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for english in folder == nil ? [true] : [true, false] {
                for scene in Self.scenes {
                    let file = "first-run-\(scene.name)-\(finish.rawValue)-\(english ? "en-US" : "zh-CN").png"
                    let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-capture-" + UUID().uuidString)
                    addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
                    let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [english ? "en-US" : "zh-CN"])
                    _ = try await store.update {
                        $0.te.appearance = finish == .black ? .night : .day
                        $0.motion = .on
                    }
                    let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true }, makeGrant: { intent in
                        try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                                  allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
                    })
                    let signIn = scene.signIn.map { [($0 + ".account_usage.saved_login", $0, "saved_login_api", "unset")] }
                    if scene.engine == .ready {
                        entry.controller.receiveAcceptedFacts(try facts(tools: scene.tools, only: signIn))
                    }
                    let settings = SettingsApplicationCoordinator(store: store, apply: { _ in })
                    await settings.reload()
                    let host = SettingsWindowHost(application: settings, canPresent: { true }, activate: {}, scopeConsentEntry: entry)
                    host.makeFirstRunWindow = { TEAuxiliaryPanel(bundle: bundle, surface: surface) }
                    host.firstRunEngine = { scene.engine }
                    tearDownOnMain { host.closeFirstRun() }
                    await host.prepareFirstRun()
                    XCTAssertTrue(host.showFirstRun(focus: scene.focus), file)
                    let window = try XCTUnwrap(host.firstRunWindow, file)
                    XCTAssertFalse(window is NSPanel, file)
                    XCTAssertFalse(window.styleMask.contains(.nonactivatingPanel), file)
                    XCTAssertEqual(window.level, .normal, file)
                    XCTAssertTrue(window.canBecomeKey, file)
                    XCTAssertTrue(window.canBecomeMain, file)
                    let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, file)
                    XCTAssertTrue(window.styleMask.contains(.titled), file)
                    XCTAssertFalse(window.styleMask.contains(.fullSizeContentView), file)
                    XCTAssertFalse(window.titlebarAppearsTransparent, file)
                    XCTAssertEqual(window.titleVisibility, .visible, file)
                    XCTAssertEqual(window.title, english ? "Set up ModelPlan" : "开始使用 ModelPlan", file)
                    XCTAssertTrue(window.isOpaque, file)
                    XCTAssertFalse(frame.subviews.contains { $0 is NSImageView }, file)
                    XCTAssertTrue(window.titlebarAccessoryViewControllers.isEmpty, file)
                    let web = try XCTUnwrap(webView(in: frame), file)
                    let footer = try XCTUnwrap(frame.subviews.compactMap { $0 as? NSTextField }.first { !$0.isHidden }, file)
                    XCTAssertTrue(frame.bounds.contains(web.frame), file)
                    XCTAssertTrue(frame.bounds.contains(footer.frame), file)
                    XCTAssertGreaterThan(footer.frame.minY, web.frame.maxY, file)
                    XCTAssertFalse(footer.stringValue.isEmpty, file)
                    let needed = try XCTUnwrap(footer.cell, file).cellSize(forBounds: NSRect(x: 0, y: 0, width: footer.bounds.width, height: 10_000))
                    XCTAssertLessThanOrEqual(needed.height, footer.bounds.height, "the privacy sentence is cut: " + file)
                    try await wait(for: scene.shows, in: web, file)
                    if let tool = scene.signIn { try await checkSignIn(in: web, tool: tool, consent: scene.focus != nil, file: file) }
                    if let folder { images.append(try await picture(window, web: web, file: file, into: folder)) }
                    host.closeFirstRun()
                }
            }
        }
        guard let folder else { return }
        let data = try JSONSerialization.data(withJSONObject: ["captures": images], options: [.prettyPrinted, .sortedKeys])
        try data.write(to: folder.appendingPathComponent("manifest.json"))
    }
}
