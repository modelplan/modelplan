// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanWire
@testable import ModelPlanSettings

/// First run v1 (owner OK 2026-11-12, D216): the page lists tools from a local presence check at once, then
/// shows each tool's own step; Done waits for the reader's handshake; a slow tool never blocks the rest.
@MainActor final class FirstRunScanTests: XCTestCase {
    final class Clock { var now = Date(timeIntervalSince1970: 1_000_000); func advance(_ s: Double) { now = now.addingTimeInterval(s) } }

    private func makeEntry(clock: Clock) -> ScopeConsentEntry {
        let entry = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        entry.controller.clock = { clock.now }
        return entry
    }
    private func texts(_ root: NSView) -> [String] {
        ([(root as? NSTextField)?.stringValue, (root as? NSButton)?.title].compactMap { $0 }) + root.subviews.flatMap(texts)
    }
    private func identifiers(_ root: NSView) -> [String] { [root.accessibilityIdentifier()] + root.subviews.flatMap(identifiers) }

    // MARK: presence check (E2)

    func testPresenceFindsToolsByFolderOrCommandInCatalogueOrder() {
        let present: Set<String> = ["/Users/x/.codex", "/opt/homebrew/bin/claude", "/Users/x/Library/Application Support/ZCode"]
        let detector = FirstRunPresenceDetector(home: "/Users/x", searchDirectories: ["/usr/bin", "/opt/homebrew/bin"]) { present.contains($0) }
        XCTAssertEqual(detector.detect(), ["claude", "codex", "zai"], "reader order, not discovery order")
        XCTAssertEqual(FirstRunPresenceDetector(home: "/Users/x", searchDirectories: []) { _ in false }.detect(), [])
    }
    func testFirstRunPresenceDescriptorParity() {
        let expected: [FirstRunPresenceTool] = [
            .init(id: "claude", commands: ["claude"], paths: [".claude"]),
            .init(id: "codex", commands: ["codex"], paths: [".codex"]),
            .init(id: "zai", commands: ["zcode", "zcode-cli"],
                  paths: [".zcode", ".local/share/zcode-community", ".local/share/zcode-cli", "Library/Application Support/ZCode"]),
            .init(id: "cursor", commands: ["cursor"], paths: [".cursor"]),
            .init(id: "copilot", commands: ["copilot"], paths: [".copilot"]),
            .init(id: "gemini", commands: ["gemini"], paths: [".gemini/oauth_creds.json", ".gemini/tmp"]),
            .init(id: "kimi", commands: ["kimi"], paths: [".kimi-code"]),
            .init(id: "qwen", commands: ["qwen"], paths: [".qwen"]),
            .init(id: "opencodego", commands: ["opencode"], paths: [".config/opencode"]),
            .init(id: "kiro", commands: ["kiro-cli"], paths: []),
            // D543: API only; the reader's signal is the DEEPSEEK_API_KEY variable, which a command or folder check cannot see.
            .init(id: "deepseek", commands: [], paths: []),
            .init(id: "amp", commands: ["amp"], paths: [".local/share/amp"]),
            .init(id: "droid", commands: ["droid"], paths: [".factory"]),
            .init(id: "grok", commands: ["grok"], paths: [".grok"]),
            .init(id: "antigravity", commands: ["antigravity"], paths: [".gemini/antigravity"]),
        ]
        let generated = GeneratedProviders.catalogue.providers.compactMap { provider -> (Int, FirstRunPresenceTool)? in
            guard let presence = provider.firstRunPresence else { return nil }
            return (presence.order, .init(id: provider.id, commands: presence.commands, paths: presence.paths))
        }.sorted { $0.0 < $1.0 }.map { $0.1 }
        XCTAssertEqual(generated, expected)
        XCTAssertEqual(FirstRunPresenceCatalogue.tools, expected)
        XCTAssertEqual(generated.map(\.id), ["claude", "codex", "zai", "cursor", "copilot", "gemini", "kimi", "qwen", "opencodego", "kiro", "deepseek", "amp", "droid", "grok", "antigravity"])
        let titles = ["claude": "Claude Code", "codex": "Codex", "cursor": "Cursor", "copilot": "GitHub Copilot", "gemini": "Gemini CLI",
                      "grok": "Grok Build", "kimi": "Kimi Code", "zai": "ZCode / GLM", "qwen": "Qwen", "opencodego": "OpenCode Go",
                      "opencode": "OpenCode", "kiro": "Kiro", "amp": "Amp", "droid": "Droid", "antigravity": "Antigravity", "minimax": "MiniMax"]
        for (id, title) in titles {
            XCTAssertEqual(SettingsScopeConsentView.toolName(id), SettingsText(title, title))
        }
        for id in ["deepseek", "glm", "zcode", "claude-code", "unknown", "CODEX"] {
            XCTAssertEqual(SettingsScopeConsentView.toolName(id), SettingsText("Other tool", "其他工具"))
        }
        for (alias, id) in ["openai": "codex", "glm": "zai", "zcode": "zai", "opencode": "opencodego", "claude-code": "claude", "CODEX": "codex", "unknown": "unknown"] {
            XCTAssertEqual(SubscriptionRowModel.toolID(vendor: alias), id)
        }
        XCTAssertEqual(SettingsScopeConsentView.zcodeOptInTitle, SettingsText("QR-code sign-in found \u{00B7} tick to read this Mac's saved sign-in to look up quota (read-only, nothing uploaded). macOS may ask once for Keychain access; choose \u{201C}Always Allow\u{201D}.", "检测到扫码登录 · 勾选后读取本机登录信息查询额度（只读，不上传）。macOS 可能询问一次钥匙串权限，请选“始终允许”。"))
        XCTAssertEqual(SettingsScopeConsentView.openCodeStoreOptInTitle, SettingsText("OpenCode Go key found in OpenCode · tick to read it and send it only to opencode.ai to look up quota (never stored)", "在 OpenCode 里找到 OpenCode Go 密钥 · 勾选后读取它，只发送给 opencode.ai 查询额度（不保存）"))
        XCTAssertEqual(SettingsScopeConsentView.codexSavedLoginFirstRunLine, SettingsText("Also reads Codex's saved sign-in (\(CodexSavedLogin.authFile), read-only, sent only to \(CodexSavedLogin.host)); you can turn it off in Settings.", "同时读取 Codex 已保存的登录（\(CodexSavedLogin.authFile)，只读，仅发往 \(CodexSavedLogin.host)）；可在设置中关闭。"))
        let disclosures: [String: SettingsText] = [
            "claude": .init("Reads the Claude Code sign-in saved in its credentials file or the Keychain, and its local history.", "读取 Claude Code 保存在凭据文件或钥匙串里的登录，以及本机历史记录。"),
            "codex": .init("Asks Codex's own app server for usage with the sign-in Codex saved, and reads its local history.", "通过 Codex 自带的后台服务，用它已保存的登录查询用量，并读取本机历史记录。"),
            "cursor": .init("Reads the sign-in Cursor saved in its local database, and its local history.", "读取 Cursor 本地数据库里保存的登录，以及本机历史记录。"),
            "grok": .init("Reads the sign-in Grok saved in ~/.grok, and its local history.", "读取 Grok 保存在本机的登录，以及本机历史记录。"),
            "kiro": .init("Asks the Kiro CLI for usage with the sign-in Kiro saved. ModelPlan does not read or keep Kiro's credentials.", "调用 Kiro 命令行工具查询用量，沿用它已保存的登录。ModelPlan 不读取也不保存 Kiro 的凭据。"),
            "opencodego": .init("Reads OpenCode's local history, and OpenCode Go usage with the OpenCode Go API key you set (OPENCODE_API_KEY), or the key OpenCode saved if you allow it.", "读取 OpenCode 的本机历史记录；设置了 OpenCode Go 的接口密钥环境变量，或你允许读取 OpenCode 已保存的密钥时，也读取 OpenCode Go 额度。"),
            "zai": .init("Reads the GLM Coding Plan key you saved in ZCode, and its local history.", "读取你在 ZCode 里保存的 GLM 编程套餐密钥，以及本机历史记录。"),
        ]
        for (id, text) in disclosures {
            for prompts in [false, true] {
                let tool = FirstRunTool(tool: id, scopes: [], routes: [], block: nil, promptsKeychain: prompts)
                let suffix = prompts
                    ? SettingsText(" macOS may ask once for Keychain access; choose “Always Allow”.", "macOS 可能会询问一次钥匙串权限，请选“始终允许”。")
                    : SettingsText(" No Keychain prompt.", "不会弹出钥匙串授权。")
                XCTAssertEqual(SettingsScopeConsentView.readLine(tool), SettingsText(text.english + suffix.english, text.chinese + suffix.chinese), id)
            }
        }
        // #2990: a signed-out tool never also promises a Keychain prompt, on the first-run card or in Settings.
        let signedOut = FirstRunTool(tool: "claude", scopes: ["claude.account_usage.saved_login"], routes: [], block: .notSignedIn, promptsKeychain: true)
        let signedIn = FirstRunTool(tool: "claude", scopes: ["claude.account_usage.saved_login"], routes: [], block: nil, promptsKeychain: true)
        XCTAssertNil(FirstRunCopy.readsLine(signedOut))
        XCTAssertEqual(FirstRunCopy.readsLine(signedIn), FirstRunCopy.keychainLine)
        XCTAssertFalse(SettingsScopeConsentView.readLine(signedOut).english.contains("Keychain access"))
        XCTAssertFalse(SettingsScopeConsentView.readLine(signedOut).chinese.contains("钥匙串授权"))
        XCTAssertTrue(SettingsScopeConsentView.readLine(signedIn).english.contains("Keychain access"))
        let unknown = FirstRunTool(tool: "unknown", scopes: [], routes: [], block: nil, promptsKeychain: false)
        XCTAssertEqual(SettingsScopeConsentView.readLine(unknown), SettingsText("Reads its usage on this Mac. No Keychain prompt.", "读取它在本机的用量。不会弹出钥匙串授权。"))
        for tool in generated {
            for path in tool.paths {
                XCTAssertEqual(FirstRunPresenceDetector(home: "/synthetic", searchDirectories: []) { $0 == "/synthetic/" + path }.detect(), [tool.id])
            }
            for command in tool.commands {
                XCTAssertEqual(FirstRunPresenceDetector(home: "/synthetic", searchDirectories: ["/synthetic/bin"]) { $0 == "/synthetic/bin/" + command }.detect(), [tool.id])
            }
        }
    }
    func testPresenceTableMatchesTheReadersBundledDetectorList() throws {
        // One list, not two (coverage.md E2): every Go fallback entry has the same commands and folders here.
        var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath().deletingLastPathComponent()
        while root.path != "/", !FileManager.default.fileExists(atPath: root.appendingPathComponent("cli/internal/detect/catalogue.go").path) { root.deleteLastPathComponent() }
        let source = try String(contentsOf: root.appendingPathComponent("cli/internal/detect/catalogue.go"), encoding: .utf8)
        // Entries look like {"id", "Name", []Signal{cmd("x"), path("y"), ...}} and may span lines.
        let entry = try NSRegularExpression(pattern: #"\{"([a-z]+)", "[^"]+", \[\]Signal\{([^}]*)\}\}"#)
        let commandPattern = try NSRegularExpression(pattern: #"cmd\("([^"]+)"\)"#)
        let pathPattern = try NSRegularExpression(pattern: #"path\("([^"]+)"\)"#)
        func captures(_ regex: NSRegularExpression, _ text: String) -> [String] {
            regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).map { String(text[Range($0.range(at: 1), in: text)!]) }
        }
        let matches = entry.matches(in: source, range: NSRange(source.startIndex..., in: source))
        XCTAssertEqual(matches.count, FirstRunPresenceCatalogue.tools.count)
        for match in matches {
            func group(_ i: Int) -> String { String(source[Range(match.range(at: i), in: source)!]) }
            let tool = try XCTUnwrap(FirstRunPresenceCatalogue.tools.first { $0.id == group(1) }, group(1))
            XCTAssertEqual(Set(tool.commands), Set(captures(commandPattern, group(2))), group(1))
            XCTAssertEqual(Set(tool.paths), Set(captures(pathPattern, group(2))), group(1))
        }
        XCTAssertEqual(FirstRunPresenceCatalogue.tools.map(\.id), matches.map { String(source[Range($0.range(at: 1), in: source)!]) })
    }

    // MARK: per-tool states, honest count, timeout (E3)

    func testRowsAreListedFromPresenceBeforeTheReaderAnswersAndDoneWaits() throws {
        let clock = Clock(), controller = makeEntry(clock: clock).controller
        XCTAssertEqual(controller.firstRunToolStatus("codex"), .finding, "nothing is claimed before the local check")
        XCTAssertFalse(controller.firstRunPresenceDone)
        controller.setFirstRunPresence(["codex", "zai"])
        XCTAssertEqual(controller.firstRunListTools.map(\.tool), ["codex", "zai"])
        XCTAssertEqual(controller.firstRunToolStatus("codex"), .waitingForEngine)
        XCTAssertEqual(controller.firstRunProgress.total, 2)
        XCTAssertEqual(controller.firstRunProgress.done, 0)
        XCTAssertEqual(controller.firstRunDoneBlock, .engineStarting)
        XCTAssertFalse(controller.firstRunCanFinish, "owner 11-12 answer 3: Done is off until the reader answers")
        XCTAssertFalse(controller.firstRunNotFound.contains("codex"))
        XCTAssertTrue(controller.firstRunNotFound.contains("cursor"))
    }
    func testReaderWaitShowsSecondsThenFailureAndDoneOpensAtTheHandshake() throws {
        let clock = Clock(), controller = makeEntry(clock: clock).controller
        controller.setFirstRunPresence(["gemini"])
        XCTAssertTrue(controller.beginFirstRunDraft())
        XCTAssertEqual(controller.firstRunEngine, .starting)
        clock.advance(4); XCTAssertEqual(controller.firstRunEngine, .waiting(4), "past the 3 s target the page says how long")
        clock.advance(20); XCTAssertEqual(controller.firstRunEngine, .slow(24))
        controller.setFirstRunEngineFailed(true)
        XCTAssertEqual(controller.firstRunEngine, .failed); XCTAssertEqual(controller.firstRunDoneBlock, .engineFailed)
        XCTAssertTrue(controller.firstRunScanSettled, "a failed start ends the scan so nothing else waits on it")
        controller.setFirstRunEngineFailed(false)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertEqual(controller.firstRunEngine, .ready)
        XCTAssertNil(controller.firstRunDoneBlock)
        XCTAssertTrue(controller.firstRunCanFinish)
    }
    func testASlowToolTimesOutAfterFifteenSecondsWithoutBlockingTheOthers() throws {
        let clock = Clock(), controller = makeEntry(clock: clock).controller
        controller.setFirstRunPresence(["gemini", "cursor"])
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertEqual(controller.firstRunToolStatus("gemini"), .reading(0))
        XCTAssertEqual(controller.firstRunProgress.done, 0)
        controller.setRowForTesting("cursor", state: .fresh, readings: [.init(kind: .fiveHour, percent: 63)])
        XCTAssertEqual(controller.firstRunToolStatus("cursor"), .read)
        XCTAssertEqual(controller.firstRunProgress.done, 1, "honest count: one of two has a result")
        clock.advance(6)
        XCTAssertEqual(controller.firstRunToolStatus("gemini"), .slowReading(6))
        XCTAssertFalse(controller.firstRunScanSettled)
        XCTAssertTrue(controller.firstRunCanFinish, "a slow tool does not hold Done")
        clock.advance(10)
        XCTAssertEqual(controller.firstRunToolStatus("gemini"), .couldNotRead)
        XCTAssertEqual(controller.firstRunProgress.done, 2)
        XCTAssertTrue(controller.firstRunScanSettled)
        XCTAssertTrue(controller.isFirstRunToolChosen("gemini"), "the tick stays; it is retried in the background")
        // Try again restarts that row's 15 seconds and tells the host which tool.
        var retried: [String] = []
        controller.onRetryTool = { retried.append($0) }
        controller.retryFirstRunTool("gemini")
        XCTAssertEqual(retried, ["gemini"])
        XCTAssertEqual(controller.firstRunToolStatus("gemini"), .reading(0))
    }
    func testNoToolsKeepsDoneEnabledOnceTheReaderAnswered() throws {
        let clock = Clock(), controller = makeEntry(clock: clock).controller
        controller.setFirstRunPresence([])
        XCTAssertTrue(controller.firstRunListTools.isEmpty)
        XCTAssertEqual(controller.firstRunDoneBlock, .engineStarting)
        controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: []))
        XCTAssertNil(controller.firstRunDoneBlock, "FR-9-05: no dead end when nothing is found")
        XCTAssertTrue(controller.firstRunScanSettled)
    }

    // MARK: the page

    func testPageShowsPresenceRowsReasonAndCountWhileTheReaderStarts() async throws {
        let clock = Clock(), entry = makeEntry(clock: clock)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-scan-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        let page = SettingsFirstRunController(editor: editor, scopeConsentEntry: entry)
        page.presence = FirstRunPresenceDetector(home: "/h", searchDirectories: []) { $0 == "/h/.codex" }
        var closedBeforeDone = 0
        page.onClosedBeforeDone = { closedBeforeDone += 1 }
        await page.prepare()
        let root = try XCTUnwrap(page.window?.contentView)
        XCTAssertTrue(identifiers(root).contains("scope.firstRun.row.codex"), "the row exists before the reader answers")
        XCTAssertFalse(identifiers(root).contains("scope.firstRun.row.claude"))
        XCTAssertTrue(identifiers(root).contains("scope.firstRun.engine"))
        XCTAssertFalse(page.doneButton.isEnabled)
        XCTAssertFalse(page.doneReason.isHidden, "the reason is shown")
        XCTAssertTrue([FirstRunCopy.needEngine.english, FirstRunCopy.needEngine.chinese].contains(page.doneReason.stringValue))
        XCTAssertTrue(texts(root).contains { $0.hasPrefix("Not on this Mac:") || $0.hasPrefix("本机没找到：") })
        // The reader answers: rows come from it, Done opens.
        entry.controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertTrue(page.doneButton.isEnabled)
        XCTAssertTrue(page.doneReason.isHidden)
        // Closing the window mid-scan is not Done: nothing is committed and the host is told.
        page.windowWillClose(Notification(name: NSWindow.willCloseNotification))
        XCTAssertEqual(closedBeforeDone, 1)
        XCTAssertEqual(editor.snapshot?.preferences.onboarding.completed, false)
        XCTAssertEqual(entry.controller.phase.isIdleForTesting, true, "no grant was sent")
    }

    // MARK: copy

    func testEmptyFirstRunUsesTheCatalogueTotalInBothLines() {
        let controller = makeEntry(clock: Clock()).controller
        controller.setFirstRunPresence([])
        let count = FirstRunPresenceCatalogue.tools.count
        XCTAssertEqual(controller.firstRunNotFound.count, count)

        let english = texts(SettingsScopeConsentView(controller: controller, language: .english, firstRun: true))
        XCTAssertTrue(english.contains { $0.hasPrefix("ModelPlan supports \(count) tools,") })
        XCTAssertTrue(english.contains { $0.hasPrefix("Not on this Mac:") && $0.hasSuffix("(\(count) tools) ›") })

        let chinese = texts(SettingsScopeConsentView(controller: controller, language: .chinese, firstRun: true))
        XCTAssertTrue(chinese.contains { $0.hasPrefix("ModelPlan 支持") && $0.contains("等 \(count) 个工具") })
        XCTAssertTrue(chinese.contains { $0.hasPrefix("本机没找到：") && $0.hasSuffix("等 \(count) 个 ›") })
    }

    func testHistoryImportLineDoesNotPromiseProjectFolderNames() {
        // Older engines supply no first-run import disclosure.
        XCTAssertFalse(FirstRunCopy.smallPrint.english.contains("project folder"))
        XCTAssertFalse(FirstRunCopy.smallPrint.chinese.contains("项目文件夹"))
        XCTAssertFalse(FirstRunCopy.smallPrint.english.contains("import"))
        XCTAssertTrue(HistoryImportText.subtitle.english.contains("(never the full path)"))
        XCTAssertTrue(HistoryImportText.subtitle.chinese.contains("不含完整路径"))
    }
}

private extension ScopeConsentPhase {
    var isIdleForTesting: Bool { if case .idle = self { return true } else { return false } }
}
