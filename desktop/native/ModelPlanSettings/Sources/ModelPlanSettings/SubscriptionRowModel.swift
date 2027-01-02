// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// D87 slice 5: what the engine's accepted rows say about one tool, reduced to fixed words.
/// `cause` is the row's reason and next step as the engine words them, never provider text.
public struct ToolRowFacts: Equatable, Sendable {
    public let consent: RowsConsent?
    public let state: RowsState?
    public let cause: ReaderCause?
    public var code: String? { cause?.code }
    public init(consent: RowsConsent? = nil, state: RowsState? = nil, cause: ReaderCause? = nil) {
        self.consent = consent; self.state = state; self.cause = cause
    }
}

public enum SubscriptionRowSection: String, Sendable, Equatable { case added, detected, notInstalled }

/// One line of the Subscriptions pane: a subscription that is added, a tool that is detected but not
/// added yet, or a supported tool this Mac does not have. Display state only; it never grants or
/// revokes anything by itself (visibility is a display switch, D87).
public struct SubscriptionRow: Equatable, Sendable, Identifiable {
    public let id: String
    public let tool: String
    public let name: SettingsText
    public let plan: String
    public let section: SubscriptionRowSection
    public let consent: RowsConsent?
    public let state: RowsState?
    /// The fixed cause code behind the status line, when there is one.
    public let causeCode: String?
    public let visible: Bool
    /// Zero-based place among the added rows; nil for the other sections.
    public let position: Int?
    public let addedCount: Int
    /// The status line (what is wrong, or that reading works).
    public let status: SettingsText
    /// True when the status line is a problem to fix rather than a plain fact.
    public let needsAttention: Bool
    /// The one fix action, from ReaderRowFix.
    public var fix: RowFixEntry?
    /// Detected rows only: the tool can be added now (readable, with at least one standard path).
    public let canAdd: Bool
    /// b8-owner-56: the row's three reading parts (quota / usage history / sessions) and, for a tool with a problem, the one
    /// second line with its one button. Added subscriptions only; nil on every other row.
    public var capability: CapabilityStatus? = nil
    /// #3001: on a paused row, the button of the cause the last read ended with, beside "Try again".
    public var causeFix: RowFixEntry? = nil
    /// #3344: false on a row that only a held "Retry" keeps with no cause to name: it draws no status line.
    public var showsStatus = true
    /// This row with that button as its one fix, so that the host performs it and not the capability line's own.
    public var withCauseFix: SubscriptionRow? {
        guard let causeFix else { return nil }
        var copy = self; copy.fix = causeFix; copy.capability = nil; return copy
    }
    /// The row with the button its capability line names, which is what the host's fix handlers should see.
    public var withCapabilityFix: SubscriptionRow {
        guard let capability, capability.hasProblem else { return self }
        var copy = self; copy.fix = capability.fix; return copy
    }
    /// #3344: the row has a button that asks the reader for this tool: its own step, or "Try again" of a paused tool,
    /// which stands beside the cause's step.
    var offersRetry: Bool { isNeverRead || withCapabilityFix.fix?.target == .retry }
    /// A row for a tool that is reading but has no subscription yet: no visibility switch or order controls.
    public var isPending: Bool { section == .added && position == nil }
    /// #3001: never read once, and automatic reading is paused until the user asks again.
    public var isNeverRead: Bool { causeCode == "never_read" }
    public var canMoveUp: Bool { section == .added && (position.map { $0 > 0 } ?? false) }
    public var canMoveDown: Bool { section == .added && (position.map { $0 < addedCount - 1 } ?? false) }
}

public struct SubscriptionRowModel: Equatable, Sendable {
    public let added: [SubscriptionRow]
    public let detected: [SubscriptionRow]
    public let notInstalled: [SubscriptionRow]
    public var all: [SubscriptionRow] { added + detected + notInstalled }

    /// An erased account can still be present in the last snapshot. Keep cleanup and outstanding
    /// requests reachable even when the catalogue no longer contains their tool.
    @MainActor func includingManagement(_ items: [String: SettingsScopeConsentView.SubscriptionManagement]) -> Self {
        guard !items.isEmpty else { return self }
        var active = added.filter { items[$0.id]?.removed != true }
        var available = detected.filter { items[$0.id]?.removed != true }
        var supported = notInstalled.filter { items[$0.id]?.removed != true }
        for (id, item) in items.sorted(by: { $0.key < $1.key }) {
            guard item.removed || item.needsInspection || item.pending || item.actions.contains("restore") else { continue }
            guard !(active + available + supported).contains(where: { $0.id == id }) else { continue }
            let row = SubscriptionRow(id: id, tool: item.tool, name: SettingsScopeConsentView.toolName(item.tool),
                                      plan: "", section: item.removed ? .detected : .added, consent: nil, state: nil,
                                      causeCode: nil, visible: false, position: nil, addedCount: active.count,
                                      status: .init("Stopped", "已停止"), needsAttention: false, fix: nil,
                                      canAdd: item.addAction != nil)
            if item.removed { available.append(row) } else { active.append(row) }
        }
        return .init(added: active, detected: available, notInstalled: supported)
    }
    public func row(id: String) -> SubscriptionRow? { all.first { $0.id == id } }
    /// The row a widget card's reason links to: that tool's added subscription, else its detected row.
    public func row(forTool tool: String) -> SubscriptionRow? {
        let key = Self.toolID(vendor: tool)
        return added.first { $0.tool.lowercased() == key } ?? (detected + notInstalled).first { $0.tool.lowercased() == key }
    }

    /// The engine's tool id for a row vendor key, by the producer's fixed table (`cli/internal/rows/catalogue.go`
    /// titles and `CanonicalTool` aliases); anything else is taken as a tool id already. Lowercased.
    public static func toolID(vendor: String) -> String {
        let key = vendor.lowercased()
        // The row's OpenAI vendor key is the Codex display identity.
        if key == "openai" { return "codex" }
        return GeneratedProviders.catalogue.providers.first { $0.aliases.contains(key) }?.id ?? key
    }

    /// Codes that describe consent or timing, not a prerequisite: first run asks for consent itself.
    private static let notPrerequisite: Set<String> = [
        "ok", "estimated", "stale_reading", "observation_time_unknown", "not_read_yet", "reader_busy", "consent_changed",
        "no_manual_reading", "no_usage_windows", "consent_required", "consent_denied", "consent_outdated", "readers_off",
        "no_consent", "no_dock_rows", "policy_pending",
    ]
    private static func isKeychain(_ code: String) -> Bool { code.hasPrefix("keychain_") }

    /// Only a code with something to fix survives; the rest keep the plain state text.
    static func actionableCode(_ code: String?) -> String? {
        guard let code, !code.isEmpty, !notPrerequisite.contains(code) else { return nil }
        return code
    }

    /// The consent codes a reading-by-default tool with no engine row must show instead of "Reading…".
    static func consentCode(_ code: String?) -> String? {
        code == "consent_required" || code == "consent_denied" ? code : nil
    }

    /// D87 slice 8: one prerequisite line per tool on the first-run list, in the same words as the rows.
    /// What it says: a problem to fix first (not signed in, command missing, ...), else that a Keychain
    /// prompt will appear, else that nothing more is needed.
    public static func prerequisite(tool: FirstRunTool, name: String, facts: ToolRowFacts?,
                                    keyEntryAvailable: Bool = false) -> (text: SettingsText, needsAttention: Bool) {
        if let block = tool.block {
            switch block {
            case .notSignedIn:
                return (SettingsText("Not signed in to \(name). Sign in first.", "\(name) 还没登录，请先登录。"), true)
            case .unsupportedLogin:
                // G3-155: ZCode's QR-code sign-in is readable behind its own opt-in (D369); "no readable sign-in", never "unsupported".
                if tool.tool == "zai" {
                    return (SettingsText("No readable GLM sign-in found in ZCode.", "没有在 ZCode 里找到可读取的 GLM 登录。"), true)
                }
                return (SettingsText("This sign-in type cannot be read yet.", "这种登录方式暂不支持读取。"), true)
            }
        }
        if let cause = facts?.cause, let code = actionableCode(cause.code), !isKeychain(code) {
            // #954 (G3-105): OpenCode Go's missing key keeps its own line (a found sign-in is not read, D230; the key
            // goes in OPENCODE_API_KEY); the row's fix still offers the manual key entry when there is one.
            if ReaderRowFix.canonical(code) == "key_missing", let line = ToolKeyLines.keyMissingLine(tool) {
                if tool.canReadHistoryOnly { return (historyOnlyMissingKey, true) }
                return (line, true)
            }
            return (cause.settingsLine(tool: tool.tool), !ReaderCause.notOpen(code, tool: tool.tool))
        }
        if tool.promptsKeychain {
            return (keychainPromptLine, false)
        }
        return (SettingsText("Ready: nothing else is needed.", "已就绪，无需其他操作。"), false)
    }

    public static let keychainPromptLine = SettingsText("A Keychain prompt will appear once; choose Always Allow.", "会弹出一次钥匙串授权，请选“始终允许”。")

    // The missing key explains the absent quota. The switch shows whether history is being read.
    private static let historyOnlyMissingKey = SettingsText(
        "No OpenCode Go subscription key was found, so no OpenCode Go quota is shown.",
        "没有找到 OpenCode Go 订阅密钥，因此不显示 OpenCode Go 额度。")

    /// Merge the engine's consent facts, row status, cause code and visibility into one row per subscription.
    /// - subscriptions/orderedIDs: the shared order (hidden ones keep their place);
    /// - tools: `ScopeConsentController.settingsTools` (detected tools, then supported absent ones).
    /// - unchecked: `ScopeConsentController.uncheckedFailedTools`; of these, a row with a "Retry" is drawn.
    public static func build(subscriptions: [SettingsSubscription], orderedIDs: [String], hiddenIDs: Set<String>,
                             tools: [FirstRunTool], facts: [String: ToolRowFacts], isReading: (String) -> Bool,
                             keyEntryAvailable: Bool = false, capabilityFacts: [String: [ReaderCapability: CapabilityFacts]] = [:],
                             unchecked: [String] = [], held: [String] = [], unfinishedRemoval: (String) -> Bool = { _ in false },
                             name: (String) -> SettingsText) -> SubscriptionRowModel {
        let byID = Dictionary(subscriptions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let ordered = orderedIDs.filter { byID[$0] != nil }
        let addedTools = Set(ordered.compactMap { byID[$0]?.tool.lowercased() })
        let english = SettingsLanguage.english

        let added: [SubscriptionRow] = ordered.enumerated().map { index, id in
            let sub = byID[id]!
            let tool = sub.tool.lowercased()
            let toolFacts = facts[tool]
            // SET-9-34: a stale subscription keeps its own "last reading is old" status; a cause or state that belongs to the
            // tool as a whole (another account's failure) must not replace it. Only the subscription's own cause counts.
            let stale = sub.source == .stale
            var cause = sub.cause.flatMap { actionableCode($0.code) == nil ? nil : $0 }
            // The entry can be ahead of the last engine snapshot immediately after Remove.
            if unfinishedRemoval(tool), sub.source != .denied, sub.source != .readerDisabled {
                cause = ReaderKeyStatus.removalCause
            }
            if cause == nil, !stale, let known = toolFacts?.cause,
               actionableCode(known.code) != nil || toolFacts?.state == .needsKeychain || toolFacts?.state == .needsConsent { cause = known }
            let code = cause?.code
            let displayName = sub.name.english.isEmpty ? name(tool) : sub.name
            let fix = code.flatMap {
                ReaderRowFix.entry(code: $0, tool: tool, toolName: displayName.value(english), keyEntryAvailable: keyEntryAvailable, reason: cause?.reason)
            }
            let status: SettingsText
            if let line = cause?.settingsLine(tool: tool) {
                // The engine's sentence, the same as on the card; the fix button beside it is the one step.
                status = !stale ? line : .init("The last reading is old · cause: \(line.english)", "上次读数已过期 · 原因：\(line.chinese)")
            } else {
                switch sub.source {
                case .fresh: status = SettingsText("Reading works", "读取正常")
                case .stale: status = SettingsText("The last reading is old", "上次读数已过期")
                case .denied: status = SettingsText("Reading is not allowed", "未允许读取")
                case .readerDisabled: status = SettingsText(catalogue: { WireCatalogue.sentence("summary.readersOff", locale: $0)! })
                case .unavailable: status = SettingsText("Waiting for the first reading", "等待首次读取")
                }
            }
            let capability = SubscriptionCapabilities.status(
                tool: tool, toolName: displayName, scopes: tools.first { $0.tool.lowercased() == tool }?.scopes ?? [],
                consent: toolFacts?.consent, quotaCode: code ?? (!stale && sub.source == .denied ? "consent_denied" : nil), quotaStale: stale,
                quotaWaiting: code == nil && !stale && sub.source == .unavailable, quotaOff: sub.source == .readerDisabled, existingFix: fix, extra: capabilityFacts[tool] ?? [:], cause: cause)
            var row = SubscriptionRow(id: id, tool: tool, name: displayName, plan: sub.plan, section: .added,
                                   consent: toolFacts?.consent, state: toolFacts?.state, causeCode: code,
                                   visible: !hiddenIDs.contains(id), position: index, addedCount: ordered.count,
                                   // #3001: a paused tool is no reminder, so it is not drawn as one.
                                   status: status, needsAttention: code != "never_read" && fix.map { !$0.isInformational } ?? false, fix: fix, canAdd: false,
                                   capability: capability)
            row.causeFix = SubscriptionCapabilities.causeButton(tool: tool, toolName: displayName, lastCause: cause?.lastCause, keyEntryAvailable: keyEntryAvailable, reason: cause?.reason)
            return row
        }

        var detected: [SubscriptionRow] = [], absent: [SubscriptionRow] = [], pending: [SubscriptionRow] = []
        // b8-owner-25: no subscription exists yet, so nothing is shown in the widget or cockpit: `visible` is false.
        // The row's switch is then the tool's reading (#3001), on while it reads, and it can be switched off.
        // Reading by default but no engine row yet: it belongs under "My subscriptions", without order controls.
        // D322: a reader that failed before any account exists says why, with the engine's cause and its button.
        // b7-owner-11g: a missing opt-in (ZCode's saved-login scope) is not "still reading"; the first-run list
        // keeps dropping these codes through actionableCode, only this no-engine-row case keeps them.
        func pendingRow(_ tool: String) -> SubscriptionRow {
            let toolFacts = facts[tool]
            let displayName = name(tool)
            let failure = unfinishedRemoval(tool) ? ReaderKeyStatus.removalCause : toolFacts?.cause
            let failCode = actionableCode(failure?.code) ?? Self.consentCode(failure?.code)
            let historyOnly = tool == ReaderKeyProvider.opencodego.rawValue && failCode == "key_missing" &&
                tools.first(where: { $0.tool == tool })?.canReadHistoryOnly == true
            let failFix = failCode.flatMap { ReaderRowFix.entry(code: $0, tool: tool, toolName: displayName.english, keyEntryAvailable: keyEntryAvailable, reason: failure?.reason) }
            var row = SubscriptionRow(id: tool, tool: tool, name: displayName, plan: "", section: .added,
                                      consent: toolFacts?.consent, state: toolFacts?.state, causeCode: failCode, visible: false,
                                      position: nil, addedCount: ordered.count,
                                      status: historyOnly ? historyOnlyMissingKey : (failCode == nil ? nil : failure?.settingsLine(tool: tool)) ?? SettingsText(catalogue: { WireCatalogue.sentence("hover.reading", locale: $0)! }),
                                      needsAttention: failCode != "never_read" && failFix.map { !$0.isInformational } ?? false, fix: failFix, canAdd: false)
            row.causeFix = SubscriptionCapabilities.causeButton(tool: tool, toolName: displayName, lastCause: failure?.lastCause, keyEntryAvailable: keyEntryAvailable, reason: failure?.reason)
            return row
        }
        // #3344: the permissions are not checked yet, so `tools` is empty. A failed row that takes a "Retry" is there all the same.
        for tool in unchecked where !addedTools.contains(tool.lowercased()) {
            let row = pendingRow(tool)
            if row.offersRetry { pending.append(row) }
        }
        for tool in tools where !addedTools.contains(tool.tool.lowercased()) {
            let toolFacts = facts[tool.tool]
            let displayName = name(tool.tool)
            if tool.detected {
                // #4291: a tool whose older key may be saved here was set up before. It asks for the decision in plain sight.
                if tool.canRead && (isReading(tool.tool) || toolFacts?.code == "saved_key_waits") {
                    pending.append(pendingRow(tool.tool))
                    continue
                }
                let pre = prerequisite(tool: tool, name: displayName.english, facts: toolFacts, keyEntryAvailable: keyEntryAvailable)
                var fix: RowFixEntry?
                let fixCode: String? = tool.block == .notSignedIn ? "not_signed_in" : (tool.block == nil ? actionableCode(toolFacts?.code) : nil)
                if pre.needsAttention, let code = fixCode {
                    fix = ReaderRowFix.entry(code: code, tool: tool.tool, toolName: displayName.english, keyEntryAvailable: keyEntryAvailable, reason: toolFacts?.cause?.reason)
                }
                detected.append(SubscriptionRow(id: tool.tool, tool: tool.tool, name: displayName, plan: "", section: .detected,
                                                consent: toolFacts?.consent, state: toolFacts?.state, causeCode: nil, visible: true,
                                                position: nil, addedCount: ordered.count, status: pre.text,
                                                needsAttention: pre.needsAttention, fix: fix, canAdd: tool.canRead))
            } else if keyEntryAvailable, ReaderKeyProvider(rawValue: tool.tool)?.isAPIAccount == true {
                // #3135: an API account has nothing to install; the key is what finds it, so its row says that and takes one.
                let unused = SettingsText("No API key in use", "尚未启用 API 密钥")
                absent.append(SubscriptionRow(id: tool.tool, tool: tool.tool, name: displayName, plan: "", section: .notInstalled,
                                              consent: toolFacts?.consent, state: toolFacts?.state, causeCode: nil, visible: true,
                                              position: nil, addedCount: ordered.count, status: unused, needsAttention: false,
                                              fix: RowFixEntry(action: .init("Add key", "添加密钥"), target: .addKey), canAdd: false))
            } else {
                absent.append(SubscriptionRow(id: tool.tool, tool: tool.tool, name: displayName, plan: "", section: .notInstalled,
                                              consent: toolFacts?.consent, state: toolFacts?.state, causeCode: nil, visible: true,
                                              position: nil, addedCount: ordered.count,
                                              status: SettingsText("Not installed on this Mac", "本机未安装"),
                                              needsAttention: false, fix: nil, canAdd: false))
            }
        }
        // #3344: a held press keeps its tool's row, so its note has a place.
        for tool in held where !(added + pending + detected).contains(where: { $0.tool == tool }) {
            pending.append(pendingRow(tool))
            absent.removeAll { $0.tool == tool }
        }
        // With no cause to name, such a row claims no state either: "Reading…" would stand against a note that says the
        // reader is not running or the readings could not be loaded.
        for index in pending.indices where held.contains(pending[index].tool) && pending[index].causeCode == nil {
            pending[index].showsStatus = false
        }
        return SubscriptionRowModel(added: added + pending, detected: detected, notInstalled: absent)
    }
}
