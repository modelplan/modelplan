// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanWire
@testable import ModelPlanSettings

/// D87 slice 5: one row per subscription, merging the engine's consent facts, row state, cause code and visibility.
final class SubscriptionRowModelTests: XCTestCase {
    private func tool(_ id: String, detected: Bool = true, block: ScopeToolBlock? = nil, keychain: Bool = false, readable: Bool = true) -> FirstRunTool {
        FirstRunTool(tool: id, scopes: detected && readable ? [id + ".local_history"] : [], routes: [], block: block, promptsKeychain: keychain, detected: detected)
    }
    private func sub(_ id: String, vendor: String, plan: String = "", source: SubscriptionSourceState = .fresh, cause: String? = nil) -> SettingsSubscription {
        SettingsSubscription(id: id, name: .init(id.capitalized, id.capitalized), plan: plan, vendor: vendor, source: source, cause: cause.map { .words($0, tool: vendor) })
    }
    private func build(_ subs: [SettingsSubscription], order: [String], hidden: Set<String> = [], tools: [FirstRunTool],
                       facts: [String: ToolRowFacts] = [:], reading: Set<String> = [], keys: Bool = false) -> SubscriptionRowModel {
        SubscriptionRowModel.build(subscriptions: subs, orderedIDs: order, hiddenIDs: hidden, tools: tools, facts: facts,
                                   isReading: { reading.contains($0) }, keyEntryAvailable: keys,
                                   name: { SettingsText($0.capitalized, $0.capitalized) })
    }

    func testOneRowPerSubscriptionInTheSharedOrderWithHiddenOnesKeepingTheirSlot() {
        let model = build([sub("claude", vendor: "claude", plan: "Max"), sub("codex", vendor: "codex"), sub("kiro", vendor: "kiro")],
                          order: ["codex", "claude", "kiro"], hidden: ["claude"], tools: [])
        XCTAssertEqual(model.added.map(\.id), ["codex", "claude", "kiro"])
        XCTAssertEqual(model.added.map(\.visible), [true, false, true], "visibility is display only")
        XCTAssertEqual(model.added.map(\.canMoveUp), [false, true, true])
        XCTAssertEqual(model.added.map(\.canMoveDown), [true, true, false], "first row cannot go up, last cannot go down")
        XCTAssertEqual(model.added[1].plan, "Max")
        XCTAssertEqual(model.added[0].status, SettingsText("Reading works", "读取正常"))
        XCTAssertFalse(model.added[0].needsAttention)
    }

    func testStatusLineCarriesOneFixActionFromTheSharedTable() throws {
        let model = build([sub("claude", vendor: "claude", source: .unavailable, cause: "keychain_unset"),
                           sub("codex", vendor: "codex", source: .unavailable, cause: "not_found"),
                           sub("zai", vendor: "zai", source: .unavailable, cause: "key_missing"),
                           sub("kiro", vendor: "kiro", source: .unavailable, cause: "not_found"),
                           sub("opencodego", vendor: "opencodego", source: .unavailable, cause: "key_missing")],
                          order: ["claude", "codex", "zai", "kiro", "opencodego"], tools: [], keys: true)
        let targets = model.added.map { $0.fix?.target }
        XCTAssertEqual(targets, [.allowKeychain, .installTool, .addKey, .installTool, .addKey])
        XCTAssertEqual(model.added[1].fix?.action.english, "Open install page", "a hint and the install page, not a path chooser")
        XCTAssertEqual(model.added[1].status.chinese, "找不到工具命令", "the engine's sentence, as on the card")
        XCTAssertEqual(model.added[3].fix?.action.english, "Install kiro-cli")
        XCTAssertTrue(model.added.allSatisfy(\.needsAttention))
        // Without the key area the GLM row falls back to opening ZCode.
        let plain = build([sub("zai", vendor: "zai", source: .unavailable, cause: "key_missing")], order: ["zai"], tools: [], keys: false)
        XCTAssertEqual(plain.added[0].fix?.target, .openTool)
    }

    /// WP-16 / SET-9-51: the Subscriptions page has the three sections (added, detected, supported-not-installed),
    /// and an unreadable cause is the engine's sentence, as on the card.
    func testWP16ThreeSectionsAndSharedCauseSentence() {
        let model = build([sub("claude", vendor: "claude", source: .unavailable, cause: "region_refused")],
                          order: ["claude"], tools: [tool("cursor"), tool("kiro", detected: false)])
        XCTAssertEqual(model.added.map(\.id), ["claude"])
        XCTAssertEqual(model.detected.map(\.id), ["cursor"])
        XCTAssertEqual(model.notInstalled.map(\.id), ["kiro"])
        XCTAssertEqual(model.added[0].status, ReaderCause.words("region_refused", tool: "claude").reason)
    }

    /// #3313: for every cause and tool, a row says what the engine says, added or not, and the page words no cause of its own.
    func testEveryCauseIsTheEnginesSentenceOnEveryRow() throws {
        // Permission and timing codes are answered elsewhere on the row (consent, "Waiting…"), not as a cause.
        for entry in CauseWords.entries where SubscriptionRowModel.actionableCode(entry.code) != nil {
            for id in entry.tools {
                let line = entry.cause.settingsLine(tool: id)
                XCTAssertTrue([entry.text.text, entry.nextStep.text].contains(line), "\(id) \(entry.code)")
                XCTAssertTrue(line == entry.text.text || ["file_linked", "saved_key_waits"].contains(entry.code) || ReaderCause.notOpen(entry.code, tool: id) ||
                              line.english.hasPrefix(entry.text.en + " · "), "\(id) \(entry.code): the step only where it is the message")
                let added = build([sub(id, vendor: id, source: .unavailable, cause: entry.code)], order: [id], tools: [])
                XCTAssertEqual(added.added[0].status, line, "\(id) \(entry.code)")
                let stale = build([sub(id, vendor: id, source: .stale, cause: entry.code)], order: [id], tools: [])
                XCTAssertEqual(stale.added[0].status, SettingsText("The last reading is old · cause: \(line.english)", "上次读数已过期 · 原因：\(line.chinese)"))
                let pending = build([], order: [], tools: [tool(id)], facts: [id: ToolRowFacts(state: .failed, cause: entry.cause)], reading: [id])
                XCTAssertEqual(pending.added.first?.status, line, "\(id) \(entry.code)")
            }
        }
    }

    /// #3313: a GLM key the provider refused is not a sign-in that ended.
    func testARefusedGLMKeyIsNotCalledASignIn() {
        let row = build([sub("zai", vendor: "zai", source: .unavailable, cause: "http_401")], order: ["zai"], tools: []).added[0]
        XCTAssertEqual(row.status, SettingsText("GLM key rejected", "GLM 密钥被拒绝"))
    }

    /// WP-16: a cause the card words as "No action needed" stays a plain fact on the row: card sentence, no attention flag.
    func testWP16UsageNotReportedIsAPlainFact() {
        let said = SettingsText("The X Subscription reports no usage percentage; only the balance is shown", "X 订阅不提供用量百分比，只显示余额")
        let grok = SettingsSubscription(id: "grok", name: .init("Grok", "Grok"), vendor: "grok", source: .fresh,
                                        cause: .init(code: "usage_not_reported", kind: .reading, reason: said))
        let model = build([grok], order: ["grok"], tools: [])
        XCTAssertFalse(model.added[0].needsAttention)
        XCTAssertEqual(model.added[0].status, said)
    }

    /// WP-16 / SET-9-52, SET-9-53: size options in the owner's order, red line 25 by default, show-all-models off.
    func testWP16CockpitSizeOrderAndRedLineDefault() throws {
        XCTAssertEqual(SettingsCockpitSize.allCases.map(\.rawValue), ["automatic", "100", "90", "85", "80"])
        let p = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        XCTAssertEqual(p.redBelow, 25); XCTAssertEqual(p.effectiveRedBelow, 25)
        XCTAssertFalse(p.showAllModels); XCTAssertEqual(p.cockpitSize, .automatic)
    }

    /// b8-owner-25: "Show all models" is a cockpit model filter only. On then off leaves the subscriptions (order, hidden set,
    /// per-subscription settings) exactly as they were; nothing writes an enabled flag for a detected tool.
    func testShowAllModelsRoundTripLeavesSubscriptionsUnchanged() throws {
        var p = try JSONDecoder().decode(SettingsPreferences.self, from: Data("{}".utf8))
        p.subscriptions = .init(order: ["a", "b"], hiddenIDs: ["b"])
        p.subscriptionSettings["a"] = .init()
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let before = try encoder.encode(p)
        try SettingsB20Edit.showAllModels(true).apply(to: &p)
        XCTAssertTrue(p.showAllModels)
        XCTAssertEqual(p.subscriptions.order, ["a", "b"]); XCTAssertEqual(p.subscriptions.hiddenIDs, ["b"])
        XCTAssertEqual(p.subscriptionSettings.keys.sorted(), ["a"])
        try SettingsB20Edit.showAllModels(false).apply(to: &p)
        XCTAssertEqual(try encoder.encode(p), before, "the whole document is unchanged after on then off")
    }

    func testEngineRowStateFillsInWhenTheSubscriptionHasNoCause() {
        let facts = ["claude": ToolRowFacts(consent: .allowed, state: .needsKeychain, cause: .words("keychain_unset", tool: "claude"))]
        let model = build([sub("claude", vendor: "claude", source: .unavailable)], order: ["claude"], tools: [], facts: facts)
        XCTAssertEqual(model.added[0].fix?.target, .allowKeychain)
        XCTAssertEqual(model.added[0].consent, .allowed)
        XCTAssertEqual(model.added[0].state, .needsKeychain)
    }

    /// SET-9-34 (DESIGN 95a7e3b8): a stale subscription shows its stale status, not a tool-level cause or state of the tool.
    /// Fails on the previous model, which let the stale row inherit the tool's key_missing / needs-keychain facts.
    func testStaleSubscriptionKeepsItsStaleStatusInsteadOfAToolLevelCause() {
        let facts = ["zai": ToolRowFacts(consent: .allowed, state: .needsKeychain, cause: .words("key_missing", tool: "zai"))]
        let model = build([sub("zai", vendor: "zai", source: .stale)], order: ["zai"], tools: [], facts: facts, keys: true)
        XCTAssertEqual(model.added[0].status, SettingsText("The last reading is old", "上次读数已过期"))
        XCTAssertNil(model.added[0].fix)
        XCTAssertFalse(model.added[0].needsAttention)
        // Its own cause still wins over staleness.
        let own = build([sub("zai", vendor: "zai", source: .stale, cause: "timeout")], order: ["zai"], tools: [], facts: facts, keys: true)
        XCTAssertEqual(own.added[0].fix?.target, .retry)
    }

    /// #4248: the row takes the sentence of the text catalogue, in both languages the view still holds.
    func testReadingOffComesFromTheCatalogue() {
        let model = build([sub("zai", vendor: "zai", source: .readerDisabled)], order: ["zai"], tools: [], facts: [:], keys: true)
        for language in SettingsLanguage.allCases {
            XCTAssertEqual(model.added[0].status.value(language), WireCatalogue.sentence("summary.readersOff", locale: language.rawValue)!)
        }
    }

    /// SET-9-41 (DESIGN 95a7e3b8): a third-party relay cause still offers Add key on a key-only provider's row.
    func testRelayCauseOffersAddKeyWhenTheKeyEntryExists() {
        let withKeys = build([sub("zai", vendor: "zai", source: .unavailable, cause: "region_refused")], order: ["zai"], tools: [], keys: true)
        XCTAssertEqual(withKeys.added[0].fix?.target, .addKey)
        XCTAssertEqual(withKeys.added[0].status.english, "This address is a third-party relay; its quota cannot be read")
        let without = build([sub("zai", vendor: "zai", source: .unavailable, cause: "region_refused")], order: ["zai"], tools: [], keys: false)
        XCTAssertEqual(without.added[0].fix?.target, .explain, "no key area: the plain explanation stays")
    }

    /// D322 (reader-fail-no-account): a tool that reads by default whose reader fails before any account exists shows
    /// the engine's cause plus one next step in its own row, not a bare "Reading...".
    func testD322FailedReaderWithNoAccountShowsItsCauseInTheToolRow() throws {
        let facts = ["codex": ToolRowFacts(state: .failed, cause: .words("runtime_missing"))]
        let model = build([], order: [], tools: [tool("codex")], facts: facts, reading: ["codex"])
        let row = try XCTUnwrap(model.added.first { $0.id == "codex" })
        let entry = try XCTUnwrap(ReaderRowFix.entry(code: "runtime_missing", tool: "codex", toolName: "Codex"))
        XCTAssertEqual(row.status, ReaderCause.words("runtime_missing").reason)
        XCTAssertEqual(row.fix?.action, entry.action)
        XCTAssertTrue(row.needsAttention)
        XCTAssertEqual(row.causeCode, "runtime_missing")
        // A reader with no failure keeps the plain "Reading..." line.
        let calm = build([], order: [], tools: [tool("codex")], facts: ["codex": ToolRowFacts(state: .fresh, cause: .init(code: "ok", reason: .init("Reading available", "已读到用量")))], reading: ["codex"])
        XCTAssertEqual(calm.added[0].status, SettingsText("Reading…", "正在读取…"))
        XCTAssertNil(calm.added[0].fix)
    }

    /// b7-owner-11g: ZCode's saved-login scope is off by default; the engine reports consent_required and has no row.
    /// The row says so and needs attention instead of "Reading..." forever.
    func testConsentRequiredWithNoEngineRowShowsThePermissionReason() throws {
        let facts = ["zai": ToolRowFacts(state: .failed, cause: .words("consent_required", tool: "zai"))]
        let model = build([], order: [], tools: [tool("zai")], facts: facts, reading: ["zai"])
        let row = try XCTUnwrap(model.added.first { $0.id == "zai" })
        let entry = try XCTUnwrap(ReaderRowFix.entry(code: "consent_required", tool: "zai", toolName: "Zai"))
        XCTAssertEqual(row.status.english, "ZCode sign-in found; reading it needs your permission")
        XCTAssertEqual(row.fix?.action, entry.action)
        XCTAssertEqual(row.fix?.target, .allowKeychain, "b8-owner-36: the button grants the sign-in, it does not just open Settings")
        XCTAssertTrue(row.needsAttention)
    }

    func testConsentDeniedWithNoEngineRowIsNotShownAsReading() throws {
        let facts = ["zai": ToolRowFacts(state: .failed, cause: .words("consent_denied", tool: "zai"))]
        let model = build([], order: [], tools: [tool("zai")], facts: facts, reading: ["zai"])
        let row = try XCTUnwrap(model.added.first { $0.id == "zai" })
        XCTAssertNotEqual(row.status, SettingsText("Reading…", "正在读取…"))
        XCTAssertTrue(row.needsAttention)
        XCTAssertEqual(row.fix?.target, .allowKeychain, "b8-owner-36: allowing it again is one click")
    }

    func testDetectedNotAddedAndNotInstalledSections() {
        let tools = [tool("claude"), tool("codex"), tool("cursor"), tool("grok", block: .notSignedIn, readable: false), tool("gemini", detected: false)]
        let model = build([sub("claude", vendor: "claude")], order: ["claude"], tools: tools, reading: ["codex"])
        XCTAssertEqual(model.detected.map(\.id), ["cursor", "grok"], "a tool already added or already read is not offered again")
        XCTAssertEqual(model.added.map(\.id), ["claude", "codex"], "a tool that reads by default but has no row yet is listed as added")
        XCTAssertEqual(model.added[1].status, SettingsText("Reading…", "正在读取…"))
        XCTAssertFalse(model.added[1].visible, "b8-owner-25: a reading tool with no subscription yet is never auto-ticked")
        XCTAssertTrue(model.added[1].isPending); XCTAssertFalse(model.added[1].canMoveUp); XCTAssertFalse(model.added[1].canMoveDown)
        XCTAssertEqual(model.detected.map(\.canAdd), [true, false], "a signed-out tool cannot be added yet")
        XCTAssertEqual(model.detected[1].fix?.target, .openTool)
        XCTAssertEqual(model.notInstalled.map(\.id), ["gemini"])
        XCTAssertNil(model.notInstalled[0].fix)
        XCTAssertEqual(model.row(forTool: "Claude")?.section, .added)
        XCTAssertEqual(model.row(forTool: "gemini")?.section, .notInstalled)
        XCTAssertNil(model.row(forTool: "nothing"))
    }

    /// macrev2-803-2: the producer's vendor keys are not tool ids (codex -> openai, zai -> glm, opencodego -> opencode).
    /// An added subscription is matched to its tool's facts and never offered again as a detected or pending row.
    func testRealVendorKeysMapToTheirToolIDs() {
        let producer = { (id: String, vendor: String, row: String) in
            SettingsSubscription(id: id, name: .init(id, id), vendor: vendor, source: .unavailable, tool: row)
        }
        let facts = ["codex": ToolRowFacts(consent: .allowed, state: .needsAction, cause: .words("not_found")),
                     "zai": ToolRowFacts(consent: .allowed, state: .needsAction, cause: .words("key_missing", tool: "zai"))]
        let tools = [tool("codex"), tool("zai"), tool("opencodego")]
        for subs in [[producer("codex-1", "openai", "codex"), producer("zai-1", "glm", "zai"), producer("go-1", "opencode", "opencodego")],
                     // No row id given: the vendor key alone still resolves through the producer's fixed table.
                     [producer("codex-1", "openai", ""), producer("zai-1", "glm", ""), producer("go-1", "opencode", "")]] {
            let model = build(subs, order: ["codex-1", "zai-1", "go-1"], tools: tools, facts: facts, reading: ["codex", "zai", "opencodego"], keys: true)
            XCTAssertEqual(model.added.map(\.id), ["codex-1", "zai-1", "go-1"], "no second pending row for an added tool")
            XCTAssertEqual(model.added.map(\.tool), ["codex", "zai", "opencodego"])
            XCTAssertTrue(model.detected.isEmpty)
            XCTAssertEqual(model.added[0].fix?.target, ReaderRowFix.entry(code: "not_found", tool: "codex")?.target, "codex facts are found by tool id")
            XCTAssertEqual(model.added[1].fix?.target, .addKey, "zai facts are found by tool id")
            XCTAssertEqual(model.row(forTool: "openai")?.id, "codex-1")
            XCTAssertEqual(model.row(forTool: "zai")?.id, "zai-1")
        }
    }

    /// Found-by post-merge sampling 2026-11-19 S1: Kiro's runtime_missing is a missing kiro-cli, never Node.js (row and card).
    func testKiroRuntimeMissingNamesKiroCliNotNodeJS() {
        let cause = ReaderCause.words("runtime_missing", tool: "kiro")
        XCTAssertEqual(cause.reason.english, "kiro-cli was not found or could not start")
        // S10 (#1081): a missing command keeps install guidance; a configured override that cannot start (the same
        // runtime_missing cause) also points at the configured path.
        for guidance in [ReaderRowFix.entry(code: "runtime_missing", tool: "kiro", toolName: "Kiro")?.action.english, cause.nextStep?.english] {
            XCTAssertTrue(guidance?.contains("Install kiro-cli") ?? false)
            XCTAssertTrue(guidance?.contains("path you configured") ?? false)
            XCTAssertFalse(guidance?.contains("Node") ?? true)
        }
        XCTAssertEqual(ReaderRowFix.entry(code: "not_found", tool: "kiro", toolName: "Kiro")?.action.english, "Install kiro-cli")
        // Other tools keep the Node.js step.
        XCTAssertEqual(ReaderCause.words("runtime_missing").nextStep?.english, "Install Node.js, then refresh")
    }

    /// G3 owner report 2026-11-26: Antigravity reads the running app's language server, never Node.js, so its
    /// runtime_missing says to open the app (row and card).
    func testAntigravityRuntimeMissingSaysTheAppIsNotRunningNotNodeJS() {
        let row = ReaderRowFix.entry(code: "runtime_missing", tool: "antigravity", toolName: "Antigravity")
        let cause = ReaderCause.words("runtime_missing", tool: "antigravity")
        XCTAssertEqual(cause.settingsLine(tool: "antigravity"), SettingsText("Open Antigravity to read the quota", "打开 Antigravity 后读取额度"))
        XCTAssertEqual(row?.target, .openTool)
        XCTAssertEqual(row?.action, SettingsText("Open Antigravity", "打开 Antigravity"))
        XCTAssertEqual(row?.isInformational, true, "D943: a closed app is no error and needs no attention")
        for text in [row?.action, cause.reason, cause.nextStep].compactMap({ $0 }) {
            XCTAssertFalse(text.english.contains("Node") || text.chinese.contains("Node") || text.chinese.contains("运行环境"))
        }
    }

    func testFirstRunPrerequisiteLineUsesTheSameWords() {
        func line(_ t: FirstRunTool, _ facts: ToolRowFacts? = nil) -> (SettingsText, Bool) {
            let r = SubscriptionRowModel.prerequisite(tool: t, name: t.tool.capitalized, facts: facts); return (r.text, r.needsAttention)
        }
        XCTAssertEqual(line(tool("codex")).0.english, "Ready: nothing else is needed.")
        XCTAssertEqual(line(tool("claude", keychain: true)).0.english, "A Keychain prompt will appear once; choose Always Allow.")
        XCTAssertFalse(line(tool("claude", keychain: true)).1)
        let missing = line(tool("kiro"), ToolRowFacts(consent: .unset, state: .needsAction, cause: .words("not_found", tool: "kiro")))
        XCTAssertEqual(missing.0.english, "The tool command was not found"); XCTAssertTrue(missing.1)
        let codex = line(tool("codex"), ToolRowFacts(consent: .unset, state: .needsAction, cause: .words("not_found")))
        XCTAssertEqual(codex.0.english, "The tool command was not found")
        // Consent and timing codes are first run's own question, not a prerequisite.
        XCTAssertEqual(line(tool("codex"), ToolRowFacts(consent: .unset, state: .needsConsent, cause: .words("consent_required"))).0.english, "Ready: nothing else is needed.")
        XCTAssertEqual(line(tool("grok", block: .notSignedIn, readable: false)).0.english, "Not signed in to Grok. Sign in first.")
    }
}

/// Which button a cause gets. It holds no sentence: the reason stands beside it in the engine's words.
final class RowFixTableTests: XCTestCase {
    func testRowsKeepTheirWiredButtons() {
        XCTAssertEqual(ReaderRowFix.entry(code: "runtime_missing")?.target, .installNode)
        XCTAssertEqual(ReaderRowFix.entry(code: "runtime_missing")?.action.chinese, "安装 Node.js")
        XCTAssertEqual(ReaderRowFix.entry(code: "timeout")?.target, .retry)
        XCTAssertEqual(ReaderRowFix.entry(code: "keychain_unset")?.target, .allowKeychain)
        XCTAssertEqual(ReaderRowFix.entry(code: "keychain_needed"), ReaderRowFix.entry(code: "keychain_unset"), "ledger names are aliases")
        XCTAssertEqual(ReaderRowFix.entry(code: "key_missing", tool: "zai", keyEntryAvailable: true)?.target, .addKey)
        XCTAssertEqual(ReaderRowFix.entry(code: "key_missing", tool: "zai")?.target, .openTool)
        XCTAssertNil(ReaderRowFix.entry(code: "surprise"))
    }

    /// #4290: a refused key never gets a sign-in button, whatever tool it is of; a refused saved sign-in still does.
    func testARejectedKeyGetsNoSignInButton() {
        let signIn = SettingsText("Check the sign-in", "检查登录状态")
        let keyed = GeneratedProviders.catalogue.providers.filter { $0.consentScopes.contains { $0.hasSuffix(".account_usage.api_key") } }.map(\.id)
        XCTAssertGreaterThanOrEqual(keyed.count, 5)
        let said = [SettingsText("Key rejected", "密钥被拒绝"), SettingsText("Last try: key rejected.", "上次尝试：密钥被拒绝。"), nil]
        for tool in keyed {
            for reason in said {
                let fix = ReaderRowFix.entry(code: "http_401", tool: tool, keyEntryAvailable: true, reason: reason)
                XCTAssertNotEqual(fix?.action, signIn, tool)
                XCTAssertNotEqual(fix?.target, .openTool, tool)
            }
        }
        // A key pasted here has its field; a key set outside the app has none to open.
        XCTAssertEqual(ReaderRowFix.entry(code: "http_401", tool: "deepseek", keyEntryAvailable: true)?.target, .addKey)
        XCTAssertEqual(ReaderRowFix.entry(code: "http_401", tool: "minimax", keyEntryAvailable: true)?.target, .showKeyPlace)
        for reason in [SettingsText("Sign-in expired", "登录过期"), SettingsText("Last try: sign-in expired.", "上次尝试：登录过期。")] {
            XCTAssertEqual(ReaderRowFix.entry(code: "http_401", tool: "kimi", reason: reason)?.action, signIn)
        }
        XCTAssertEqual(ReaderRowFix.entry(code: "http_401", tool: "codex")?.action, signIn)
    }

    func testEveryFixedReaderFailureHasAButton() throws {
        let codes = ["file_missing", "file_unreadable", "parse_error", "schema_changed", "http_401", "saved_key_refused", "key_save_unconfirmed", "http_403",
                     "http_429", "http_5xx", "network", "timeout", "runtime_missing", "unsupported_login",
                     "not_signed_in", "not_found", "rpc_error", "closed", "no_key", "region_refused",
                     "codex_custom_provider", "team_unsupported", "no_plan", "unsupported_client", "option_rejected", "keychain_temporarily_unavailable", "other"]
        for code in codes {
            let fix = try XCTUnwrap(ReaderRowFix.entry(code: code, tool: "codex", toolName: "Codex"), code)
            XCTAssertFalse(fix.action.english.isEmpty, code)
            XCTAssertFalse(fix.action.chinese.isEmpty, code)
        }
    }
}
