// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// b8-owner-56 / D549: a tool's reading is three separate things, so Settings says which part is fine and which is not.
/// Quota comes from the engine's accepted row; usage history and sessions come from the tool's declared reading paths
/// (the engine's scopes) and, when the host has them, their own reader facts. The reason is the engine's sentence
/// (ReaderCause); nothing here reads anything or grants anything.
public enum ReaderCapability: String, CaseIterable, Sendable {
    case quota, history, session
    public var title: SettingsText {
        switch self {
        case .quota: return .init("Quota", "额度")
        case .history: return .init("Usage records", "用量记录")
        case .session: return .init("Sessions", "会话")
        }
    }
}

/// The dot in front of a cell word: filled = fine, hollow = a problem, half = an old reading, none = not provided.
public enum CapabilityMark: Sendable, Equatable { case filled, hollow, half, none }

public struct CapabilityCell: Equatable, Sendable {
    public let capability: ReaderCapability
    public let mark: CapabilityMark
    public let word: SettingsText
    /// The table names an unsupported reading separately from the usage page's missing store.
    var tableWord: SettingsText {
        if capability == .quota && word == .init("Reading is old", "读数过期") { return .init("Stale", "读数过期") }
        if word == SubscriptionCapabilities.notProvided { return .init("Not offered", "不提供") }
        if word == .init("Unavailable for now", "暂时读不到") { return .init("Unavailable", "暂时读不到") }
        // #4291: the column cuts "Needs permission". The hover text and the line below the name have the whole words.
        if word == .init(catalogue: { WireCatalogue.sentence("settings.needsPermission", locale: $0)! }) { return .init(catalogue: { WireCatalogue.sentence("settings.needsOk", locale: $0)! }) }
        if capability == .quota, word == .init("Reading is old", "读数过期") { return .init("Old reading", "读数过期") }
        return word
    }
    /// A cell that names a problem is drawn a little brighter (never red or amber in Settings, D516).
    public let isProblem: Bool
    /// #2991: the whole sentence behind a short word, for the hover text and for VoiceOver.
    public var detail: SettingsText? = nil
}

/// What a reader says about one capability when the host knows more than the tool-level row (all optional).
public struct CapabilityFacts: Equatable, Sendable {
    public let state: RowsState?
    public let code: String?
    public let ageSeconds: Int?
    /// #2991: the engine's state of the tool's local usage records (rows `localUsage`), the same code the cockpit words.
    public let localUsage: String?
    public init(state: RowsState? = nil, code: String? = nil, ageSeconds: Int? = nil, localUsage: String? = nil) {
        self.state = state; self.code = code; self.ageSeconds = ageSeconds; self.localUsage = localUsage
    }
}

/// The three cells of one row, and for a tool with a problem the one second line, its one button and the diagnosis.
public struct CapabilityStatus: Equatable, Sendable {
    public let cells: [CapabilityCell]
    /// "额度暂时读不到 · 会自动重试"; nil when there is nothing to say (silence means fine, D522).
    public let line: SettingsText?
    /// The one button on the line, for the broken part only.
    public let fix: RowFixEntry?
    /// "kiro · schema_changed": shown in the expanded details and copied by "Copy diagnostics".
    public let diagnosis: String?
    /// A tool that is not open has a line that says so, and no problem (D943).
    public var hasProblem: Bool { line != nil && cells.contains(where: \.isProblem) }
}

public enum SubscriptionCapabilities {
    public static let retryQuota = SettingsText("Retry quota", "重新读取额度")
    public static let allowReading = SettingsText(catalogue: { WireCatalogue.sentence("hover.allowReading", locale: $0)! })
    public static let allowKeychain = SettingsText("Allow Keychain reading", "允许读取钥匙串")
    public static let checkUpdate = SettingsText("Check for updates", "检查更新")
    public static let opensAutomatically = SettingsText("It is read automatically once it is open", "打开后会自动读取")
    public static let notProvided = SettingsText("Not provided", "不提供")

    /// Codes that heal by themselves: the provider, the network or the tool's own service.
    static let transient: Set<String> = ["timeout", "rpc_error", "http_5xx", "http_429", "closed", "network", "other", "reader_busy", "keychain_temporarily_unavailable"]
    static let permission: Set<String> = ["consent_required", "consent_denied", "consent_outdated", "consent_changed", "no_consent",
                                          "browser_session_consent_required", "privacy_blocked", "saved_key_waits"]
    static let keychain: Set<String> = ["keychain_unset", "keychain_unavailable", "keychain_not_found"]
    static let unparsable: Set<String> = ["schema_changed", "unknown_store_format", "parse_error", "update_required"]

    /// #3001: the button the paused cause had before the pause, to stand beside "Try again" and "Switch off": the capability
    /// line's own step where it names one (allow reading, check for updates), else the row's button. Nil when that step
    /// only reads again, which "Try again" already does.
    static func causeButton(tool: String, toolName: SettingsText, lastCause: String?, keyEntryAvailable: Bool, reason: SettingsText? = nil) -> RowFixEntry? {
        guard let code = lastCause.map({ ReaderRowFix.canonical($0) }), !code.isEmpty, code != "never_read" else { return nil }
        let own = ReaderRowFix.entry(code: code, tool: tool, toolName: toolName.english, keyEntryAvailable: keyEntryAvailable, reason: reason)
        let line = status(tool: tool, toolName: toolName, scopes: [], consent: nil, quotaCode: code, quotaStale: false,
                          quotaWaiting: false, existingFix: own).fix
        let button = line.flatMap { $0.target == .retry ? nil : $0 } ?? own
        return button.flatMap { $0.isInformational || $0.target == .retry ? nil : $0 }
    }

    /// A reading age as two or three characters: "3m ago", "2h ago", "1d ago".
    static func age(_ seconds: Int) -> SettingsText {
        let minutes = max(0, seconds) / 60
        if minutes < 1 { return .init("Just now", "刚刚") }
        if minutes < 60 { return .init("\(minutes)m ago", "\(minutes) 分钟前") }
        if minutes < 48 * 60 { return .init("\(minutes / 60)h ago", "\(minutes / 60) 小时前") }
        return .init("\(minutes / 1440)d ago", "\(minutes / 1440) 天前")
    }

    /// #2991: words for a local usage state that is no problem to fix. They match the cockpit's Usage page (teUsageWords).
    static let noRecords = SettingsText("No record", "没有记录")
    /// The engine looks at the last 30 days only, so an older record can exist.
    static let noRecentRecords = SettingsText("No local records in the last 30 days", "近 30 天本机没有记录")
    static let notCounted = SettingsText("Not counted", "未计入")
    static let incomplete = SettingsText("Incomplete", "不完整")

    /// The cell of one engine local usage state, or nil for `consent_required` and unknown codes, which the reason code words.
    private static func localUsageCell(_ state: String) -> CapabilityCell? {
        switch state {
        case "empty":
            var read = cell(.history, .ok(noRecords))
            read.detail = noRecentRecords
            return read
        case "not_detected": return cell(.history, .ok(noRecords))
        case "not_counted": return cell(.history, .ok(notCounted))
        case "partial": return .init(capability: .history, mark: .half, word: incomplete, isProblem: false)
        case "stale": return cell(.history, .waiting)
        case "off", "privacy_blocked": return cell(.history, .off)
        case "denied", "not_supported_yet": return cell(.history, .cannotRead)
        default: return nil
        }
    }

    private enum Kind { case ok(SettingsText), off, waiting, transient, cannotRead, permission, stale, unprovided, unknown }

    private static func cell(_ capability: ReaderCapability, _ kind: Kind) -> CapabilityCell {
        switch kind {
        case .ok(let word): return .init(capability: capability, mark: .filled, word: word, isProblem: false)
        case .off: return .init(capability: capability, mark: .hollow, word: .init("Off", "已关闭"), isProblem: true)
        case .waiting: return .init(capability: capability, mark: .hollow, word: .init("Waiting", "等待读取"), isProblem: false)
        case .transient: return .init(capability: capability, mark: .hollow, word: .init("Unavailable for now", "暂时读不到"), isProblem: true)
        case .cannotRead: return .init(capability: capability, mark: .hollow, word: .init("Can't read", "读不到"), isProblem: true)
        case .permission: return .init(capability: capability, mark: .hollow, word: .init(catalogue: { WireCatalogue.sentence("settings.needsPermission", locale: $0)! }), isProblem: true)
        case .stale: return .init(capability: capability, mark: .half, word: .init("Reading is old", "读数过期"), isProblem: true)
        case .unprovided: return .init(capability: capability, mark: .none, word: notProvided, isProblem: false)
        case .unknown: return .init(capability: capability, mark: .none, word: .init("—", "—"), isProblem: false)
        }
    }

    /// Which part of a tool's reading a reason code belongs to, as a Kind.
    private static func kind(code rawCode: String?, stale: Bool) -> Kind {
        let code = rawCode.map { ReaderRowFix.canonical($0) }
        if stale { return .stale }
        guard let code, !code.isEmpty, code != "ok", code != "estimated" else { return .ok(.init("Synced", "已同步")) }
        if transient.contains(code) { return .transient }
        if permission.contains(code) || keychain.contains(code) || code == "keychain_denied" { return .permission }
        return .cannotRead
    }

    /// Declared reading paths of the tool: a usage-history path ends in local_history; a session path mentions sessions.
    static func provides(_ capability: ReaderCapability, scopes: [String]) -> Bool {
        switch capability {
        case .quota: return true
        case .history: return scopes.contains { $0.hasSuffix("local_history") }
        case .session: return scopes.contains { $0.contains("session") && !$0.contains("browser") || engineSessionScopes.contains($0) }
        }
    }

    /// AUD-08: the scopes the engine projects the cockpit session list from (cli/cmd/modelplan/cockpit_details.go, sourceScope).
    /// These are the tools' usage-history scopes; no scope with "session" in its name exists in production.
    static let engineSessionScopes: Set<String> = ["codex.local_history", "claude.local_history", "opencodego.local_history", "zai.local_history"]

    /// Which part of a tool's reading a consent scope id belongs to (the same rule as `provides`); empty for other scopes.
    public static func capabilities(forScope scope: String) -> [ReaderCapability] {
        var result: [ReaderCapability] = []
        if scope.hasSuffix("local_history") { result.append(.history) }
        if (scope.contains("session") && !scope.contains("browser")) || engineSessionScopes.contains(scope) { result.append(.session) }
        return result
    }

    /// The three cells and the problem line for one added row.
    /// - quotaOff: the user turned this subscription's reader off; every part says so instead of "Synced".
    /// - quotaCode / quotaStale: the subscription's own cause and its stale flag (the same ones the old status line used);
    /// - existingFix: the row's button for that cause, kept when the spec does not name a better one;
    /// - cause: the engine's words for quotaCode;
    /// - extra: facts for usage history or sessions when the host has them (a reader's own state and reading age).
    public static func status(tool: String, toolName: SettingsText, scopes: [String], consent: RowsConsent?,
                              quotaCode: String?, quotaStale: Bool, quotaWaiting: Bool, quotaAgeSeconds: Int? = nil,
                              quotaOff: Bool = false, existingFix: RowFixEntry?, extra: [ReaderCapability: CapabilityFacts] = [:],
                              cause: ReaderCause? = nil) -> CapabilityStatus {
        let id = tool.lowercased()
        var cells: [CapabilityCell] = []
        var line: SettingsText?, fix: RowFixEntry?, diagnosis: String?
        let cantRead = SettingsText(catalogue: { WireCatalogue.sentence("reading.cantRead", locale: $0)! })
        func note(_ capability: ReaderCapability, state: SettingsText, cause: SettingsText?, code: String?, button: RowFixEntry?) {
            guard line == nil else { return }
            let part = capability.title
            let en = cause.map { "\(part.english): \(state.english) · \($0.english)" } ?? "\(part.english): \(state.english)"
            let zh = cause.map { "\(part.chinese)\(state.chinese) · \($0.chinese)" } ?? "\(part.chinese)\(state.chinese)"
            line = .init(en, zh); fix = button
            diagnosis = [id, code].compactMap { $0 }.joined(separator: " · ")
        }

        // Quota
        let canon = quotaCode.map { ReaderRowFix.canonical($0) }
        let off = quotaOff && quotaCode == nil && !quotaStale
        if off {
            note(.quota, state: .init("reading is off", "读取已关闭"), cause: nil, code: "reader_disabled", button: nil)
        }
        let notOpen = !quotaStale && ReaderCause.notOpen(canon, tool: id)
        let quotaKind: Kind = off ? .off : notOpen ? .waiting : quotaCode == nil && !quotaStale
            ? (quotaWaiting ? .waiting : .ok(quotaAgeSeconds.map(age) ?? .init("Synced", "已同步")))
            : kind(code: quotaCode, stale: quotaStale)
        cells.append(cell(.quota, quotaKind))
        if canon == "never_read" {
            // #3001: the whole sentence is the line; "Quota: can't read" in front of it would say less.
            line = cause?.settingsLine(tool: id)
            fix = existingFix
            diagnosis = [id, canon, cause?.lastCause.map { ReaderRowFix.canonical($0) }].compactMap { $0 }.joined(separator: " · ")
        } else if canon == "saved_key_waits", !quotaStale {
            // #4291: the sentence says what waits, which "Quota: needs permission" would not.
            line = cause?.settingsLine(tool: id)
            fix = existingFix
            diagnosis = id + " · saved_key_waits"
        } else if quotaCode != nil || quotaStale {
            let words = cause?.settingsLine(tool: id)
            switch quotaKind {
            case .transient:
                note(.quota, state: .init("temporarily unavailable", "暂时读不到"), cause: words, code: canon,
                     button: .init(action: retryQuota, target: .retry))
            case .permission:
                let button: RowFixEntry?
                if canon == "keychain_not_found", ReaderRowFix.isKeyProvider(tool) { button = existingFix } // P2-54: paste the key again
                else if let canon, keychain.contains(canon) { button = .init(action: allowKeychain, target: .allowKeychain) }
                else if let existingFix, existingFix.target == .openSettings || existingFix.target == .allowKeychain {
                    button = .init(action: allowReading, target: existingFix.target)
                } else { button = existingFix ?? .init(action: allowReading, target: .openSettings) }
                note(.quota, state: .init("needs permission", "需要授权"), cause: nil, code: canon, button: button)
            case .stale:
                // An old reading: the cause stays in the line; antigravity just needs the app open.
                let hint: SettingsText? = id == "antigravity" ? opensAutomatically : words
                note(.quota, state: .init("reading is old", "读数过期"), cause: hint, code: canon,
                     button: id == "antigravity" ? nil : existingFix)
            case .waiting where notOpen: line = words
            case .ok, .off, .waiting, .unprovided, .unknown: break
            default:
                if let canon, unparsable.contains(canon), existingFix?.target != .checkUpdate,
                   !(id == "codex" && canon == "schema_changed"), !["zai", "zcode", "glm"].contains(id) {
                    // A retry cannot fix a changed format; the fix is a newer ModelPlan (D531).
                    note(.quota, state: cantRead, cause: words, code: canon,
                         button: .init(action: checkUpdate, target: .checkUpdate))
                } else {
                    note(.quota, state: cantRead, cause: words, code: canon, button: existingFix)
                }
            }
        }

        // Usage history and sessions
        for capability in [ReaderCapability.history, .session] {
            // macrevb-1568-2: an engine fact about this part (an explicit refusal, even while its cleanup is pending and the
            // scope has dropped out of the tool's scope list) names the part as supported and wins over the support guard.
            // #2991: no reader exists for this part, so there is nothing to be off or allowed either.
            if extra[capability]?.localUsage == "not_offered" { cells.append(cell(capability, .unprovided)); continue }
            guard provides(capability, scopes: scopes) || extra[capability] != nil else { cells.append(cell(capability, .unprovided)); continue }
            // A reader that is off reads nothing: no part may claim "Synced" (b8-owner-56 blocker 1).
            if off { cells.append(cell(capability, .off)); continue }
            if capability == .history, let state = extra[capability]?.localUsage, let known = localUsageCell(state) {
                cells.append(known); continue
            }
            if let facts = extra[capability] {
                let k = kind(code: facts.code, stale: facts.state == .stale)
                if case .ok = k { cells.append(cell(capability, .ok(facts.ageSeconds.map(age) ?? .init("Synced", "已同步")))) }
                else {
                    cells.append(cell(capability, k))
                    switch k {
                    case .transient:
                        note(capability, state: .init("temporarily unavailable", "暂时读不到"), cause: nil, code: facts.code, button: nil)
                    case .permission:
                        note(capability, state: .init("needs permission", "需要授权"), cause: nil, code: facts.code,
                             button: .init(action: allowReading, target: .openSettings))
                    case .stale: note(capability, state: .init("reading is old", "读数过期"), cause: nil, code: facts.code, button: nil)
                    default: note(capability, state: cantRead, cause: nil, code: facts.code, button: nil)
                    }
                }
                continue
            }
            // No reader facts: the tool's own permission decides what can be said.
            // macrevb-1568-1: a permitted quota row says nothing about sessions; Sessions reads "Synced" only from its own
            // reading fact (the branch above). Without one it stays unknown, never a filled dot.
            switch consent {
            case .allowed?, .implicit?, .notRequired?:
                cells.append(capability == .session ? cell(capability, .unknown) : cell(capability, .ok(.init("Synced", "已同步"))))
            case .denied?:
                cells.append(cell(capability, .permission))
                note(capability, state: .init("needs permission", "需要授权"), cause: nil, code: "consent_denied",
                     button: .init(action: allowReading, target: .openSettings))
            default: cells.append(cell(capability, .unknown))
            }
        }
        return CapabilityStatus(cells: cells, line: line, fix: fix, diagnosis: diagnosis)
    }

    /// The text "Copy diagnostics" puts on the pasteboard: tool, cause code and each part's state. No paths, names or readings.
    public static func diagnosticsText(tool: String, status: CapabilityStatus) -> String {
        var lines = ["tool: \(tool.lowercased())"]
        if let diagnosis = status.diagnosis { lines.append("diagnosis: \(diagnosis)") }
        for cell in status.cells { lines.append("\(cell.capability.rawValue): \(cell.word.english)") }
        return lines.joined(separator: "\n")
    }
}
