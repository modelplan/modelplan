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

/// #2976: the one-page first run in its own window: the list, one tool's consent, no tool found and an engine that failed.
/// The window, the page and its words come from the app's own host over invented facts; nothing on this Mac is read.
/// With TEFIRSTRUN_WINDOW_OUTPUT the same test also draws every state in silver and black, English and Chinese: the design
/// capture 2976-te-first-run (design-capture-pilot/DesignCapture2976.swift) sets it.
@MainActor final class FirstRunWindowTests: XCTestCase {
    private struct Scene { let name: String, focus: String?, engine: SettingsWindowHost.FirstRunEngine, tools: Bool, shows: String }
    private static let scenes = [
        Scene(name: "list", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex]"),
        Scene(name: "consent", focus: "codex", engine: .ready, tools: true, shows: "[data-first-consent=codex]"),
        Scene(name: "none", focus: nil, engine: .ready, tools: false, shows: "[data-role=te-no-tool]"),
        Scene(name: "failed", focus: nil, engine: .failed, tools: false, shows: "[data-role=te-first-failed]"),
        Scene(name: "looking", focus: nil, engine: .looking, tools: false, shows: ".te-first-note"),
        Scene(name: "keychain", focus: "claude", engine: .ready, tools: true, shows: "[data-first-consent=claude]"),
        Scene(name: "default", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex] button"),
        Scene(name: "not-saved", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex] button:enabled"),
        Scene(name: "allowed", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=done]"),
        Scene(name: "sources", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=antigravity] small:last-child"),
    ]

    private func repository() -> URL {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return root
    }
    private func capture(_ name: String) throws -> Data {
        try Data(contentsOf: repository().appendingPathComponent("schema/app-cli/captures/" + name))
    }

    private func facts(tools: Bool, only: [(String, String, String, String)]? = nil, defaultOn: Bool = false) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: capture("WireConsentFacts.json")) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        let paths = [("codex.runtime_usage", "codex", "runtime_rpc", "unset"), ("claude.account_usage.saved_login", "claude", "saved_login_api", "unset"),
                     ("kiro.runtime_usage", "kiro", "runtime_rpc", "allowed"), ("antigravity.local_history", "antigravity", "local_log", "unset")]
        object["scopes"] = (only ?? (tools ? paths : [])).map { id, tool, route, state -> [String: Any] in
            var scope = base
            scope["scope"] = id; scope["tool"] = tool; scope["route"] = route; scope["state"] = state; scope["detected"] = true
            scope["retired"] = false; scope["defaultCheck"] = defaultOn; scope["cleanupPending"] = false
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
        while !shown, ContinuousClock.now < deadline {
            shown = (try? await web.callAsyncJavaScript("await document.fonts.ready; return document.querySelector(selector) !== null",
                arguments: ["selector": selector], in: nil, contentWorld: .page)) as? Bool ?? false
            if !shown { try await Task.sleep(for: .milliseconds(50)) }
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
        host.makeFirstRunWindow = { TEAuxiliaryPanel(bundle: bundle, surface: surface, kind: .firstRun) }
        host.firstRunEngine = { .ready }
        addTeardownBlock { @MainActor in host.closeFirstRun() }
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

    /// #4409: the native window and the standalone page both draw the Subscriptions footer.
    func captureSubscriptionsFooter(into folder: URL) async throws {
        let official = repository().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: official.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let layout = try TELayout.decode(Data(contentsOf: repository().appendingPathComponent("desktop/shared/te/layout/windows.layout.json")))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: capture("WireRowsSnapshot.json"))
        let application = NSApplication.shared
        let appearance = application.appearance
        defer { application.appearance = appearance }
        var images = [[String: Any]]()
        for finish in TEWindowFrame.Finish.allCases {
            let dark = finish == .black
            application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "\(finish.rawValue)-\(locale).png"
                let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: profile) }
                let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
                _ = try await store.update { $0.te.appearance = dark ? .night : .day }
                let settings = SettingsApplicationCoordinator(store: store, apply: { _ in })
                await settings.reload()
                let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true }, makeGrant: { intent in
                    try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                              allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
                })
                entry.controller.receiveAcceptedFacts(try facts(tools: true))
                let host = SettingsWindowHost(application: settings, canPresent: { true }, activate: {}, scopeConsentEntry: entry)
                let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
                host.makeTEWindow = { panel }
                await host.present(paneID: "subscriptions", origin: .userInitiated)
                defer { host.suspend() }
                let window = try XCTUnwrap(panel.window)
                let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
                let web = try XCTUnwrap(webView(in: frame))
                try await wait(for: "[data-sub-row=codex]", in: web, suffix)
                let footer = try XCTUnwrap(frame.subviews.compactMap { $0 as? NSTextField }.first { !$0.isHidden })
                XCTAssertEqual(footer.stringValue.components(separatedBy: "\n").count, 2, suffix)
                images.append(try await picture(window, web: web, file: "subscriptions-window-" + suffix, into: folder))
                let management = TEManagedSubscriptions(entry: entry, editor: settings.editor, focus: nil)
                let state = try XCTUnwrap(host.firstRunSnapshot(management))
                images.append(try await capturePageFooter(bundle, state: state, footer: footer.stringValue,
                                                          file: "subscriptions-page-" + suffix, into: folder))
            }
        }
        let data = try JSONSerialization.data(withJSONObject: ["captures": images], options: [.prettyPrinted, .sortedKeys])
        try data.write(to: folder.appendingPathComponent("manifest.json"))
    }

    private func capturePageFooter(_ bundle: VerifiedCockpitBundle, state: [String: Any], footer: String,
                                   file: String, into folder: URL) async throws -> [String: Any] {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 536, height: 448), configuration: configuration)
        let url = try XCTUnwrap(URL(string: "modelplan-cockpit://bundle/index.html?skin=te&panel=subscriptions&pageId=\(UUID())"))
        web.load(URLRequest(url: url))
        try await wait(for: ".te-sub-panel-note", in: web, file)
        let json = String(decoding: try JSONSerialization.data(withJSONObject: state), as: UTF8.self)
        let accepted = try await web.callAsyncJavaScript("return window.modelPlanTEPanel.receive(JSON.parse(json))",
                                                         arguments: ["json": json], in: nil, contentWorld: .page) as? Bool
        XCTAssertEqual(accepted, true, file)
        try await wait(for: "[data-sub-row=codex]", in: web, file)
        let note = try await web.callAsyncJavaScript("return document.querySelector('.te-sub-panel-note').textContent",
                                                     arguments: [:], in: nil, contentWorld: .page) as? String
        XCTAssertEqual(note, footer, file)
        let snapshot = WKSnapshotConfiguration()
        snapshot.snapshotWidth = 1072
        let page = try await web.takeSnapshot(configuration: snapshot)
        let bitmap = try XCTUnwrap(NSBitmapImageRep(data: try XCTUnwrap(page.tiffRepresentation)))
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
        return ["file": file, "windowSizePoints": ["width": 536, "height": 448]]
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
                    let failure: EngineClientError? = scene.name == "not-saved"
                        ? .rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")) : nil
                    let client = SettingsJourneyClient(store: EngineStore(), rows: rows, grantError: failure)
                    let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
                        try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                                  allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
                    })
                    if scene.name == "default" {
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                            ("codex.runtime_usage", "codex", "runtime_rpc", "unset")
                        ], defaultOn: true))
                        var snapshot = try XCTUnwrap(JSONSerialization.jsonObject(with: capture("WireRowsSnapshot.json")) as? [String: Any])
                        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
                        var projected = try XCTUnwrap(projection["rows"] as? [[String: Any]])
                        let index = try XCTUnwrap(projected.firstIndex { $0["id"] as? String == "codex" })
                        projected[index]["consent"] = "implicit"
                        projection["rows"] = projected
                        snapshot["projection"] = projection
                        entry.controller.receiveAcceptedRows(try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot)))
                    } else if scene.name == "allowed" {
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                            ("codex.runtime_usage", "codex", "runtime_rpc", "allowed"),
                            ("kiro.runtime_usage", "kiro", "runtime_rpc", "allowed")
                        ]))
                    } else if scene.name == "sources" {
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                            ("antigravity.runtime_usage", "antigravity", "runtime_rpc", "unset"),
                            ("cursor.account_usage.saved_login", "cursor", "saved_login_api", "unset")
                        ]))
                    } else if scene.engine == .ready {
                        entry.controller.receiveAcceptedFacts(try facts(tools: scene.tools))
                    }
                    if scene.name == "not-saved" {
                        // The page ignores untrusted DOM clicks. Prepare the refused grant through the
                        // controller before the host draws its list, using only the synthetic client.
                        let attempt = await entry.controller.allowQuota(forTool: "codex")
                        XCTAssertEqual(attempt, .rejected, file)
                        let grants = await client.grantCount()
                        XCTAssertEqual(grants, 1, file)
                        XCTAssertTrue(entry.controller.isQuotaNotSaved("codex"), file)
                    }
                    let settings = SettingsApplicationCoordinator(store: store, apply: { _ in })
                    await settings.reload()
                    let host = SettingsWindowHost(application: settings, canPresent: { true }, activate: {}, scopeConsentEntry: entry)
                    host.makeFirstRunWindow = { TEAuxiliaryPanel(bundle: bundle, surface: surface, kind: .firstRun) }
                    host.firstRunEngine = { scene.engine }
                    addTeardownBlock { @MainActor in host.closeFirstRun() }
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
                    XCTAssertEqual(window.title, english ? "Set up ModelPlan" : "设置 ModelPlan", file)
                    XCTAssertTrue(window.isOpaque, file)
                    XCTAssertFalse(frame.subviews.contains { $0 is NSImageView }, file)
                    XCTAssertTrue(window.titlebarAccessoryViewControllers.isEmpty, file)
                    let web = try XCTUnwrap(webView(in: frame), file)
                    let footer = try XCTUnwrap(frame.subviews.compactMap { $0 as? NSTextField }.first { !$0.isHidden }, file)
                    XCTAssertTrue(frame.bounds.contains(web.frame), file)
                    XCTAssertTrue(frame.bounds.contains(footer.frame), file)
                    XCTAssertGreaterThan(footer.frame.minY, web.frame.maxY, file)
                    try await wait(for: scene.shows, in: web, file)
                    XCTAssertEqual(footer.stringValue.components(separatedBy: "\n").count, 2, file)
                    if scene.name == "sources" {
                        let sources = try await web.callAsyncJavaScript("""
                            return ['antigravity', 'cursor'].map(id =>
                                document.querySelector('[data-first-row=' + id + '] small:last-child')?.textContent)
                            """, arguments: [:], in: nil, contentWorld: .page) as? [String]
                        XCTAssertEqual(sources, english ? ["Local service or command-line tool", "Saved sign-in on this Mac"]
                            : ["本机服务或命令行工具", "这台 Mac 上保存的登录信息"], file)
                    }
                    if scene.name == "not-saved" || scene.name == "default" {
                        let status = try await web.callAsyncJavaScript("return document.querySelector('[data-first-row=codex] small')?.textContent ?? null",
                                                                       arguments: [:], in: nil, contentWorld: .page) as? String
                        let expected = scene.name == "default" ? (english ? "Already read by default · you decide" : "默认已在读 · 由你决定")
                            : (english ? "Not saved · try again" : "没能保存 · 请再试一次")
                        XCTAssertEqual(status, expected, file)
                    }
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
