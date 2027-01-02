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
        /// #3391: the tools whose quota is allowed, where a scene is the end of the first run.
        var allowed: [String] = []
        /// #3761: the app can tell that neither plugin is installed, so the end offers them.
        var absent = false
        /// The presses on the offer, and the installer's answer to the confirmed one.
        var presses: [(tool: String, step: String)] = []
        var answer: WirePluginInstallStatus? = nil
        /// The installer has not answered the confirmed press yet.
        var holds = false
        /// An answer that the wire refuses: no installer can send it, so the page is handed its sentence.
        var refused: WirePluginInstallStatus? = nil
        /// The sentences of the offer's lines, English and Chinese.
        var lines: [(String, String)] = []
    }
    private static let codexNote = ("Codex can warn you before your quota runs out, and suggest a stronger model when there is room.",
                                    "让 Codex 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。")
    private static let claudeNote = ("Claude Code can warn you before your quota runs out, and suggest a stronger model when there is room.",
                                     "让 Claude Code 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。")
    private static let ends = ["codex", "claude"]
    private static let fourEnds = ["codex", "claude", "cursor", "kiro"]
    private static let signInFiles = ["cursor": "~/Library/Application Support/Cursor/User/globalStorage/state.vscdb",
                                      "grok": "~/.grok/auth.json", "kimi": "~/.kimi-code/credentials/kimi-code.json"]
    private static let scenes: [Scene] = [
        Scene(name: "list", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex]"),
        Scene(name: "consent", focus: "codex", engine: .ready, tools: true, shows: "[data-first-consent=codex]"),
        Scene(name: "none", focus: nil, engine: .ready, tools: false, shows: "[data-role=te-no-tool]"),
        Scene(name: "failed", focus: nil, engine: .failed, tools: false, shows: "[data-role=te-first-failed]"),
        Scene(name: "list-sign-in", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=cursor]", signIn: "cursor"),
        Scene(name: "consent-sign-in", focus: "cursor", engine: .ready, tools: true, shows: "[data-first-consent=cursor]", signIn: "cursor"),
        Scene(name: "consent-grok-sign-in", focus: "grok", engine: .ready, tools: true, shows: "[data-first-consent=grok]", signIn: "grok"),
        Scene(name: "consent-kimi-sign-in", focus: "kimi", engine: .ready, tools: true, shows: "[data-first-consent=kimi]", signIn: "kimi"),
        Scene(name: "looking", focus: nil, engine: .looking, tools: false, shows: ".te-first-note"),
        Scene(name: "keychain", focus: "claude", engine: .ready, tools: true, shows: "[data-first-consent=claude]"),
        Scene(name: "default", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex] button"),
        Scene(name: "not-saved", focus: nil, engine: .ready, tools: true, shows: "[data-first-row=codex] button:enabled"),
        Scene(name: "allowed", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=deck]"),
        // Nothing tells the app whether the plugins are installed, so the end offers none.
        Scene(name: "end", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=deck]", allowed: ends),
        Scene(name: "end-offer", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=claude-code]",
              allowed: ends, absent: true, lines: [codexNote, claudeNote]),
        Scene(name: "offer-confirm", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=plugin-confirm]",
              allowed: ends, absent: true, presses: [("claude-code", "install")],
              lines: [codexNote, ("Confirm installing the plugin for Claude Code? This does not grant reading permissions.",
                                  "确认安装 Claude Code 插件？这不会授予读取权限。")]),
        Scene(name: "offer-codex-installed", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex][data-keys=\"0\"]",
              allowed: ends, absent: true, presses: [("codex", "install"), ("codex", "confirm")], answer: .installed,
              lines: [("Installed. Open Codex and allow the ModelPlan hook to get quota hints.",
                       "已安装。打开 Codex，允许 ModelPlan 的钩子，就会有额度提醒。"), claudeNote]),
        Scene(name: "offer-claude-code-installed", focus: nil, engine: .ready, tools: true,
              shows: "[data-first-offer=claude-code][data-keys=\"0\"]",
              allowed: ends, absent: true, presses: [("claude-code", "install"), ("claude-code", "confirm")], answer: .installed,
              lines: [codexNote, ("The plugin is installed. Check it in that tool.", "插件装好了，请在那个工具里看一下。")]),
        // The longest of the sentences that do not report an installation.
        Scene(name: "offer-not-installed", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex] button",
              allowed: ends, absent: true, presses: [("codex", "install"), ("codex", "confirm")], answer: .failed,
              lines: [("The plugin installation did not finish. Check the target tool and try again.",
                       "插件安装未完成，请检查目标工具后重试。"), claudeNote]),
        Scene(name: "offer-sending", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=claude-code][data-keys=\"0\"]",
              allowed: ends, absent: true, presses: [("claude-code", "install"), ("claude-code", "confirm")], holds: true,
              lines: [codexNote, ("Sending the plugin request…", "正在提交插件请求…")]),
        Scene(name: "offer-instructions", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex] button",
              allowed: ends, absent: true, presses: [("codex", "install"), ("codex", "confirm")], answer: .instructions,
              lines: [("Set up the plugin by hand in that tool.", "需要在那个工具里手动设置插件。"), claudeNote]),
        Scene(name: "offer-planned", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex] button",
              allowed: ends, absent: true, presses: [("codex", "install"), ("codex", "confirm")], answer: .planned,
              lines: [("Follow that tool's instructions to finish installing.", "按那个工具的说明完成安装。"), claudeNote]),
        Scene(name: "offer-unverified", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex] button",
              allowed: ends, absent: true, presses: [("codex", "install"), ("codex", "confirm")],
              lines: [("Could not confirm the plugin was installed. Check in that tool.", "确认不了装没装上，请在那个工具里看一下。"),
                      claudeNote]),
        Scene(name: "offer-unknown", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=codex] button",
              allowed: ends, absent: true, refused: .unknown("synthetic"),
              lines: [("The plugin result is not recognized. Check the target tool.", "无法识别插件结果，请在目标工具中检查。"), claudeNote]),
        // Four listed tools fill the list's place: neither the two offers nor the question under them may cut the add key.
        Scene(name: "offer-full-list", focus: nil, engine: .ready, tools: true, shows: "[data-first-offer=claude-code] button",
              allowed: fourEnds, absent: true, lines: [codexNote, claudeNote]),
        Scene(name: "offer-confirm-full-list", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=plugin-confirm]",
              allowed: fourEnds, absent: true, presses: [("claude-code", "install")],
              lines: [codexNote, ("Confirm installing the plugin for Claude Code? This does not grant reading permissions.",
                                  "确认安装 Claude Code 插件？这不会授予读取权限。")]),
        Scene(name: "end-nothing-allowed", focus: nil, engine: .ready, tools: true, shows: "[data-first-action=done]"),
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
        while true {
            shown = (try? await web.callAsyncJavaScript("await document.fonts.ready; return document.querySelector(selector) !== null",
                arguments: ["selector": selector], in: nil, contentWorld: .page)) as? Bool ?? false
            if shown || ContinuousClock.now >= deadline { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(shown, "\(what): the page shows \(selector)")
        try await Task.sleep(for: .milliseconds(200))
    }

    private func waitUntil(_ what: String, _ done: @MainActor () async -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while ContinuousClock.now < deadline {
            if await done() { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTFail(what)
    }

    /// #3761: presses the offer as the page's messages do, and answers the confirmed request as the engine would.
    private func press(_ scene: Scene, panel: TEAuxiliaryPanel, entry: ScopeConsentEntry, client: SettingsJourneyClient,
                       web: WKWebView, file: String) async throws {
        try await wait(for: ".te-first-offer", in: web, file)
        for press in scene.presses {
            panel.onIntent?(.plugin(tool: press.tool, step: press.step))
            if press.step == "install" {
                let before = await client.pluginRequestCount()
                XCTAssertEqual(before, 0, "nothing is installed before the confirming key: " + file)
            }
        }
        guard let status = scene.answer, let tool = scene.presses.last?.tool else { return }
        try await waitUntil("the request was sent: " + file) {
            if case .unverified = entry.controller.pluginPhase { return true }
            return false
        }
        let sent = await client.pluginRequestCount()
        XCTAssertEqual(sent, 1, file)
        entry.acceptedPluginResult(requestID: .string("synthetic-plugin"), result: try WirePluginInstallResult(
            schemaVersion: 1, tool: WirePluginTool(rawValue: tool), status: status, commands: [["one"], ["two"]],
            completed: status == .installed ? 2 : 0, docs: "https://example.invalid"))
    }

    /// The wire refuses an answer whose status it does not know, so no answer can bring the page to that sentence. The
    /// app's own page state, with the line's words for such a status, is handed to the window.
    private func hand(_ status: WirePluginInstallStatus, to panel: TEAuxiliaryPanel, host: SettingsWindowHost,
                      entry: ScopeConsentEntry, editor: SettingsEditor, english: Bool, web: WKWebView, file: String) async throws {
        XCTAssertThrowsError(try WirePluginInstallResult(schemaVersion: 1, tool: .codex, status: status, commands: [["one"], ["two"]],
                                                         completed: 0, docs: "https://example.invalid"), file)
        try await wait(for: ".te-first-offer", in: web, file)
        let management = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true)
        management.pluginOffer = newOffer(entry)
        var state = try XCTUnwrap(host.firstRunSnapshot(management), file)
        var offers = try XCTUnwrap(state["firstRunOffers"] as? [[String: Any]], file)
        XCTAssertEqual(offers.first?["tool"] as? String, "codex", file)
        offers[0]["text"] = PluginWords.result(.codex, status).value(english ? .english : .chinese)
        state["firstRunOffers"] = offers
        panel.update(state)
    }

    /// The offer's sentences as the scene names them, and the foot of the page: nothing outside the glass, cut or overlapping.
    private func checkEnd(_ scene: Scene, in web: WKWebView, english: Bool, file: String) async throws {
        let expected = scene.lines.map { english ? $0.0 : $0.1 }
        let read = "return [...document.querySelectorAll('.te-first-offer p')].map(line => line.textContent)"
        try await waitUntil("the offer's lines: \(file) \(expected)") {
            (try? await web.callAsyncJavaScript(read, arguments: [:], in: nil, contentWorld: .page)) as? [String] == expected
        }
        let script = """
            const parts = [...document.querySelectorAll('.te-first-foot h2, .te-first-offer p, .te-first-foot button')];
            const boxes = parts.map(node => node.getBoundingClientRect());
            return boxes.filter(box => box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight).length +
              parts.filter(node => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight + 1).length +
              boxes.filter((a, i) => boxes.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
            """
        let faults = try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page) as? Int
        XCTAssertEqual(faults, 0, "the end of the page is cut or overlaps: " + file)
        // The list shrinks to make room for the block under it; the key under its rows stays whole inside it.
        let keyWhole = try await web.callAsyncJavaScript("""
            const list = document.querySelector('.te-first-list').getBoundingClientRect();
            const add = document.querySelector('.te-first-add').getBoundingClientRect();
            return add.height > 0 && add.top >= list.top && add.bottom <= list.bottom;
            """, arguments: [:], in: nil, contentWorld: .page) as? Bool
        XCTAssertEqual(keyWhole, true, "the list cuts the add key: " + file)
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

    /// #4042: each line about a saved sign-in is whole and in sight and none is printed twice. The list names the source
    /// by its short label (#3391), the consent names the file, and the row's sentence about the sign-in is not on the page.
    private func checkSignIn(in web: WKWebView, tool: String, consent: Bool, english: Bool, file: String) async throws {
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
        if consent {
            // The consent names the file under Reads and under Location.
            XCTAssertTrue(texts.count > 1 && texts.prefix(2).allSatisfy { $0.contains(path) }, "the sign-in file is named: " + file)
        } else {
            XCTAssertTrue(texts.contains(english ? "Saved sign-in on this Mac" : "这台 Mac 上保存的登录信息"),
                          "the source is named: " + file)
        }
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
                    let failure: EngineClientError? = scene.name == "not-saved"
                        ? .rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")) : nil
                    let client = SettingsJourneyClient(store: EngineStore(), rows: rows, grantError: failure, pluginAnswers: true,
                                                       holdsPlugin: scene.holds)
                    defer { client.finishPlugin() }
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
                    } else if !scene.allowed.isEmpty {
                        let paths = ["codex": ("codex.runtime_usage", "runtime_rpc"),
                                     "claude": ("claude.account_usage.saved_login", "saved_login_api"),
                                     "cursor": ("cursor.account_usage.saved_login", "saved_login_api"),
                                     "kiro": ("kiro.runtime_usage", "runtime_rpc")]
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: try scene.allowed.map { tool -> (String, String, String, String) in
                            let path = try XCTUnwrap(paths[tool], file)
                            return (path.0, tool, path.1, "allowed")
                        }))
                    } else if scene.name == "end-nothing-allowed" {
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                            ("antigravity.local_history", "antigravity", "local_log", "unset")
                        ]))
                    } else if scene.name == "sources" {
                        entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                            ("antigravity.runtime_usage", "antigravity", "runtime_rpc", "unset"),
                            ("cursor.account_usage.saved_login", "cursor", "saved_login_api", "unset")
                        ]))
                    } else if scene.engine == .ready {
                        let signIn = scene.signIn.map { [($0 + ".account_usage.saved_login", $0, "saved_login_api", "unset")] }
                        entry.controller.receiveAcceptedFacts(try facts(tools: scene.tools, only: signIn))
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
                    var panel: TEAuxiliaryPanel?
                    host.makeFirstRunWindow = { panel = TEAuxiliaryPanel(bundle: bundle, surface: surface); return panel }
                    host.firstRunEngine = { scene.engine }
                    if scene.absent { host.firstRunPluginInstalled = { _ in false } }
                    var opened = 0
                    host.onFirstRunOpenDeck = { opened += 1 }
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
                    XCTAssertEqual(window.title, english ? "Set up ModelPlan" : "设置 ModelPlan", file)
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
                    if !scene.presses.isEmpty {
                        try await press(scene, panel: try XCTUnwrap(panel, file), entry: entry, client: client, web: web, file: file)
                    }
                    if let status = scene.refused {
                        try await hand(status, to: try XCTUnwrap(panel, file), host: host, entry: entry, editor: settings.editor,
                                       english: english, web: web, file: file)
                    }
                    try await wait(for: scene.shows, in: web, file)
                    // #3761: beside the offer the footer keeps only its sentence about upload.
                    XCTAssertEqual(footer.stringValue, scene.absent
                        ? english ? "No quota history is uploaded." : "不上传额度记录。"
                        : english
                        ? "Reads quota periods, remaining amounts and reset times. Keeps them on this Mac.\nNo quota history is uploaded. Tool settings stay as they are."
                        : "读取额度周期、余量和重置时间，只在这台 Mac 上保存。\n不上传额度记录，不改任何工具的设置。", file)
                    if !scene.allowed.isEmpty {
                        try await checkEnd(scene, in: web, english: english, file: file)
                        let heading = try await web.callAsyncJavaScript("return document.querySelector('.te-first-foot h2').textContent",
                                                                        arguments: [:], in: nil, contentWorld: .page) as? String
                        let count = scene.allowed.count
                        XCTAssertEqual(heading, english ? "\(count) sign-ins allowed" : "已允许读取 \(count) 个订阅", file)
                    }
                    if scene.allowed == Self.fourEnds {
                        let named = try await web.callAsyncJavaScript(
                            "return [...document.querySelectorAll('[data-first-row]')].map(row => row.querySelectorAll('small').length)",
                            arguments: [:], in: nil, contentWorld: .page) as? [Int]
                        XCTAssertEqual(named, [2, 2, 2, 2], "four tools, each with its name and two lines: " + file)
                    }
                    if scene.holds {
                        let sent = await client.pluginRequestCount()
                        XCTAssertEqual(sent, 1, file)
                        let disabled = try await web.callAsyncJavaScript(
                            "return document.querySelector('[data-first-offer=codex] button').disabled",
                            arguments: [:], in: nil, contentWorld: .page) as? Bool
                        XCTAssertEqual(disabled, true, "no second installation while one is out: " + file)
                    }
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
                    if let tool = scene.signIn { try await checkSignIn(in: web, tool: tool, consent: scene.focus != nil, english: english, file: file) }
                    if let folder { images.append(try await picture(window, web: web, file: file, into: folder)) }
                    if scene.name == "end" {
                        // #3391: "Open Deck" closes the page and opens the Deck.
                        try XCTUnwrap(panel, file).onIntent?(.openDeck)
                        XCTAssertNil(host.firstRunWindow, file)
                        XCTAssertEqual(opened, 1, file)
                    }
                    host.closeFirstRun()
                }
            }
        }
        guard let folder else { return }
        let data = try JSONSerialization.data(withJSONObject: ["captures": images], options: [.prettyPrinted, .sortedKeys])
        try data.write(to: folder.appendingPathComponent("manifest.json"))
    }

    // #3761: the plugin offer over the consent controller and an invented engine. These tests open no window.
    private func consent(answers: Bool = true) throws -> (ScopeConsentEntry, SettingsJourneyClient) {
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: capture("WireRowsSnapshot.json"))
        let client = SettingsJourneyClient(store: EngineStore(), rows: rows, pluginAnswers: answers)
        return (ScopeConsentEntry(client: client, ready: { true }), client)
    }

    private func newOffer(_ entry: ScopeConsentEntry, eligible: Bool = true, installed: Bool? = false) -> FirstRunPluginOffer {
        FirstRunPluginOffer(controller: entry.controller, eligible: eligible, installed: { _ in installed })
    }

    private func lines(_ offer: FirstRunPluginOffer, ready: Set<String> = ["codex", "claude"]) -> [[String: Any]] {
        offer.lines(ready: ready, language: .english)
    }
    private func text(_ offer: FirstRunPluginOffer, _ line: Int = 0) -> String? {
        let shown = lines(offer)
        return shown.indices.contains(line) ? shown[line]["text"] as? String : nil
    }
    private func steps(_ offer: FirstRunPluginOffer, _ line: Int = 0) -> [String] {
        let shown = lines(offer)
        guard shown.indices.contains(line), let keys = shown[line]["keys"] as? [[String: Any]] else { return [] }
        return keys.compactMap { $0["step"] as? String }
    }

    private func sent(_ entry: ScopeConsentEntry) async throws {
        for _ in 0..<400 {
            if case .unverified = entry.controller.pluginPhase { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("the confirmed request was not answered")
    }

    func testNothingIsOfferedWhereTheAppCannotTellOrTheFirstRunWasShownBefore() throws {
        let (entry, _) = try consent()
        XCTAssertTrue(lines(newOffer(entry, installed: nil)).isEmpty, "the app cannot tell whether the plugin is installed")
        XCTAssertTrue(lines(newOffer(entry, installed: true)).isEmpty, "the plugin is installed")
        XCTAssertTrue(lines(newOffer(entry, eligible: false)).isEmpty, "the offer does not come back")
        let offered = newOffer(entry)
        XCTAssertTrue(lines(offered, ready: []).isEmpty, "no tool is ready before the end")
        XCTAssertEqual(lines(offered, ready: ["claude", "kiro"]).compactMap { $0["tool"] as? String }, ["claude-code"])
        XCTAssertEqual(lines(offered).compactMap { $0["tool"] as? String }, ["codex", "claude-code"])
    }

    func testNothingIsSentWithoutTheConfirmation() async throws {
        let (entry, client) = try consent()
        let offer = newOffer(entry)
        XCTAssertEqual(steps(offer), ["install"])
        offer.perform(id: "codex", step: "confirm")
        offer.perform(id: "codex", step: "install")
        XCTAssertEqual(text(offer), "Confirm installing the plugin for Codex? This does not grant reading permissions.")
        XCTAssertEqual(steps(offer), ["confirm", "cancel"])
        offer.perform(id: "codex", step: "cancel")
        XCTAssertEqual(steps(offer), ["install"])
        guard case .idle = entry.controller.pluginPhase else { return XCTFail("Cancel clears the question") }
        offer.perform(id: "codex", step: "install")
        offer.close()
        guard case .idle = entry.controller.pluginPhase else { return XCTFail("a closed page leaves no question for Settings") }
        let requests = await client.pluginRequestCount()
        XCTAssertEqual(requests, 0)
    }

    func testOnlyTheInstallersReportSaysInstalled() async throws {
        let cases: [(WirePluginInstallStatus?, String)] = [
            (.failed, "The plugin installation did not finish. Check the target tool and try again."),
            (.instructions, "Set up the plugin by hand in that tool."),
            (.planned, "Follow that tool's instructions to finish installing."),
            (nil, "Could not confirm the plugin was installed. Check in that tool."),
            (.installed, "Installed. Open Codex and allow the ModelPlan hook to get quota hints."),
        ]
        for (status, words) in cases {
            let (entry, client) = try consent()
            let offer = newOffer(entry)
            XCTAssertEqual(steps(offer), ["install"])
            offer.perform(id: "codex", step: "install")
            offer.perform(id: "codex", step: "confirm")
            // Another change of the controller before the request starts must not drop the question.
            offer.observe()
            try await sent(entry)
            offer.observe()
            let requests = await client.pluginRequestCount()
            XCTAssertEqual(requests, 1, words)
            if let status {
                entry.acceptedPluginResult(requestID: .string("synthetic-plugin"), result: try WirePluginInstallResult(
                    schemaVersion: 1, tool: .codex, status: status, commands: [["one"], ["two"]],
                    completed: status == .installed ? 2 : 0, docs: "https://example.invalid"))
                offer.observe()
            }
            XCTAssertEqual(text(offer), words)
            XCTAssertEqual(steps(offer), status == .installed ? [] : ["install"], words)
        }
    }

    func testARequestFromSettingsTakesTheQuestionAway() throws {
        let (entry, _) = try consent()
        let offer = newOffer(entry)
        XCTAssertEqual(steps(offer), ["install"])
        offer.perform(id: "codex", step: "install")
        entry.controller.requestPluginInstall(.claudeCode)
        offer.observe()
        XCTAssertEqual(steps(offer, 0), ["install"])
        XCTAssertEqual(steps(offer, 1), ["install"], "Settings' question is not this page's")
        offer.close()
        guard case .confirmation(_, .claudeCode) = entry.controller.pluginPhase else { return XCTFail("Settings keeps its own question") }
    }

    func testThePageHasNoOfferWhileAToolWaits() async throws {
        let (entry, _) = try consent()
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-offer-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let editor = SettingsEditor(store: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]))
        await editor.reload()
        let management = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true)
        management.pluginOffer = newOffer(entry)
        for (claude, offered) in [("unset", []), ("allowed", ["codex", "claude-code"])] {
            entry.controller.receiveAcceptedFacts(try facts(tools: true, only: [
                ("codex.runtime_usage", "codex", "runtime_rpc", "allowed"),
                ("claude.account_usage.saved_login", "claude", "saved_login_api", claude)
            ]))
            let shown = management.snapshot()["firstRunOffers"] as? [[String: Any]] ?? []
            XCTAssertEqual(shown.compactMap { $0["tool"] as? String }, offered, "Claude Code \(claude)")
        }
    }
}
