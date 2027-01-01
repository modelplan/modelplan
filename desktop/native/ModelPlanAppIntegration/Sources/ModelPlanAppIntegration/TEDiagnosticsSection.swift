// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-42 Diagnostics (its own page, as in the signed prototype): one line per subscription with how it is read, its
/// state and the last read time; the recent refreshes; and the help links for the three common authorisation problems.
@MainActor final class TEDiagnosticsSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var structure: [[String]] = []
    private let onShown: () -> Void

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, onShown: @escaping () -> Void = {}) {
        self.editor = editor
        self.finish = finish
        self.onShown = onShown
        page = TESettingsPage(finish: finish)
        super.init()
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
        }
    }

    func shown() { onShown() }

    /// Only fixed labels and counts cross into Settings. Records without sessions contribute no row.
    static func sessionCounts(_ bindings: [WireCockpitUsageBinding]) -> [String: [String: Int]] {
        let providers = GeneratedProviders.catalogue.providers
        var result: [String: [String: Int]] = [:]
        for binding in bindings where binding.subscriptionRef == nil && binding.sessions > 0 {
            guard let provider = providers.first(where: { $0.historySources.contains(binding.source) }) else { continue }
            let tool = provider.en
            let reason: String
            switch binding.reason {
            case .signedOutAtRead: reason = "signed_out_at_read"
            case .beforeCutoff: reason = "before_cutoff"
            case .twoAccounts: reason = "two_accounts"
            case .importedWithoutSession: reason = "imported_without_session"
            default: reason = "other"
            }
            result[tool, default: [:]][reason, default: 0] += binding.sessions
        }
        return result
    }

    private static func signedOutTitle(_ t: TESettingsText) -> String {
        t("未登录", "Signed out")
    }

    /// The name already has a column. Use short labels only in this table, keeping shared help copy intact.
    static func shortReason(_ code: String, tool: String, text t: TESettingsText) -> String? {
        switch ReaderRowFix.canonical(code) {
        case "login_expired": return t("登录过期", "Login expired")
        case "not_signed_in": return signedOutTitle(t)
        case "not_found": return t("未找到命令", "Not found")
        case "runtime_missing": return tool == SettingsConnectionTool.antigravity.rawValue ? t("未运行", "Not running") : t("缺少运行环境", "No runtime")
        case "timeout": return t("读取超时", "Timed out")
        case "rpc_error": return t("服务出错", "Service error")
        case "closed": return t("原因未知", "Unknown cause") // #3001: the engine does not know why it closed
        case "http_5xx": return t("服务不可用", "Service down")
        case "http_429": return t("请求太频繁", "Rate limited")
        case "schema_changed", "unknown_store_format": return t("格式变了", "New format")
        case "unsupported_login" where tool == SettingsConnectionTool.antigravity.rawValue: return t("服务还没核验", "Unverified")
        case "unsupported_login": return t("不支持这种登录", "Login type")
        case "unsupported_client": return t("服务商不再支持", "Unsupported")
        case "option_rejected": return t("工具版本太旧", "Tool too old")
        case "keychain_unset", "keychain_unavailable", "keychain_not_found": return t("需钥匙串权限", "Keychain")
        case "keychain_denied": return t("钥匙串拒绝", "Access denied")
        case "key_missing": return t("缺少密钥", "Key missing")
        case "region_refused": return t("地址不支持", "Bad endpoint")
        case "no_plan": return t("没有套餐", "No plan")
        case "usage_not_reported": return t("不提供用量数据", "No usage data")
        case "consent_required": return t("等待授权", "Needs consent")
        case "consent_denied": return t("未获授权", "No consent")
        default: return nil
        }
    }

    /// A read time: the clock today, the day otherwise, so an old reading never looks like one from today.
    static func readTime(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = Calendar.modelPlan.isDateInToday(date) ? "HH:mm" : "M/d"
        return formatter.string(from: date)
    }

    static func state(_ sub: SettingsSubscription, hidden: Bool, language: SettingsLanguage) -> String {
        let t = TESettingsText(english: language == .english)
        if hidden { return t(SettingsText.hiddenReadingPaused.chinese, "Hidden · quota paused") }
        switch sub.source {
        case .fresh: return sub.payAsYouGo ? t("正常 · 按量付费", "OK · pay as you go") : t("正常", "OK")
        case .stale: return t("读数已过期", "Reading is out of date")
        case .denied: return t("没有同意读取", "Reading not allowed")
        case .readerDisabled: return WireCatalogue.summaryReadersOff(locale: language.rawValue)
        case .unavailable:
            // #3001: a paused tool is named by how its last read ended.
            if let code = sub.causeCode == "never_read" ? sub.lastCauseCode : sub.causeCode, let reason = shortReason(code, tool: sub.tool, text: t) {
                return t("读不到 · ", "Can't read · ") + reason
            }
            return t("读不到", "Cannot read")
        }
    }

    static func how(_ sub: SettingsSubscription, language: SettingsLanguage) -> String {
        let t = TESettingsText(english: language == .english)
        switch sub.readRoute {
        case .apiKeyApi?: return t("API 密钥", "API key")
        case .savedLoginApi?, .runtimeRpc?: return t("本机登录", "Local sign-in")
        case .localLog?, .localSqlite?: return t("本机记录", "Local data")
        case .statusLine?: return t("状态栏", "Status line")
        case .browserSession?: return t("浏览器", "Browser")
        case .manual?: return t("手动", "Manual")
        case nil, .knownUnknown?, .unknown?: return ""
        }
    }

    /// Short names for the table column, from the tool list and the provider descriptor.
    static func readerName(_ tool: String) -> SettingsText {
        func short(_ name: String) -> String {
            (name.components(separatedBy: " / ").first ?? name).replacingOccurrences(of: " API", with: "")
        }
        switch SettingsConnectionTool(rawValue: tool) {
        case .kimi?: return .init(SettingsConnectionTool.kimi.title, SettingsConnectionTool.kimi.title)
        case .zai?, nil: // the descriptor's product name; DeepSeek is a key-only reader outside the tool list
            guard let provider = GeneratedProviders.catalogue.providers.first(where: { $0.id == tool }) else {
                return SettingsScopeConsentView.toolName(tool)
            }
            return .init(short(provider.en), short(provider.zh))
        case .some: return SettingsScopeConsentView.toolName(tool)
        }
    }

    /// A Deck press can stop before the engine receives a request. These are local outcomes only.
    enum DeckRefreshSkip {
        case noMembers, paused, hiddenOrUnavailable, inFlight, engineUnavailable, unavailable, deferred, changed, failed

        static func summary(_ reasons: [Self]) -> SettingsText {
            guard let first = reasons.first else { return noMembers.message }
            let message = first.message
            let others = reasons.count - 1
            guard others > 0 else { return message }
            return .init("\(message.english) · \(others) more", "\(message.chinese) · 另有 \(others) 个原因")
        }

        var message: SettingsText {
            switch self {
            case .noMembers: return .init("No confirmed subscriptions to refresh", "没有可刷新的已确认订阅")
            case .paused: return .init("Refresh paused", "刷新已暂停")
            case .hiddenOrUnavailable: return .init("Hidden or unavailable", "已隐藏或暂不可用")
            case .inFlight: return .init("Already refreshing", "正在刷新")
            case .engineUnavailable: return .init("Subscription or engine unavailable", "订阅或引擎暂不可用")
            case .unavailable: return .init("Refresh unavailable", "暂不能刷新")
            case .deferred: return .init("Refresh deferred", "稍后再刷新")
            case .changed: return .init("Refresh no longer available", "刷新已不可用")
            case .failed: return .init("Refresh request failed", "刷新请求失败")
            }
        }
    }

    /// Refresh entries are display strings. Admit only known labels and a clock time before drawing the table.
    private static func safeAttempt(_ attempt: SettingsRefreshAttempt, language: SettingsLanguage) -> [String]? {
        let t = TESettingsText(english: language == .english)
        // The app's own entries carry a moment and fixed wordings (counts and reasons only).
        if let at = attempt.at, let result = attempt.result {
            return [t("刷新", "Refresh"), result.value(language), readTime(at)]
        }
        let keyOnly = GeneratedProviders.catalogue.providers.filter { SettingsConnectionTool(rawValue: $0.id) == nil }
        let scopes = (SettingsConnectionTool.allCases.map(\.rawValue) + keyOnly.map(\.id)).map { readerName($0).english }
            + ["All subscriptions", "全部订阅"]
        guard scopes.contains(attempt.scope),
              attempt.relativeTime.range(of: #"\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z"#,
                                         options: .regularExpression) != nil else { return nil }
        let outcome: String
        switch attempt.outcome {
        case "OK", "正常": outcome = t("正常", "OK")
        case "Can't read", "读不到": outcome = t("读不到", "Can't read")
        case "Deferred", "推迟": outcome = t("稍后再读", "Deferred")
        default: return nil
        }
        let reason = shortReason(attempt.reason, tool: "", text: t)
        let status = [outcome, reason].compactMap { $0 }.joined(separator: " · ")
        return [attempt.scope, status, attempt.relativeTime]
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        let c = editor.context
        let hiddenIDs = p.subscriptions.hiddenIDs
        let t = TESettingsText(english: p.language == .english)
        let readers = c.subscriptions
        // "Complete" means every reader that is shown and may read has a current reading with a time.
        // observedAt and SettingsReaderDiagnostic.lastRead share the account timestamp.
        let expected = readers.filter { !hiddenIDs.contains($0.id) && $0.source != .denied && $0.source != .readerDisabled }
        let dates = expected.filter { $0.source == .fresh }.compactMap(\.observedAt)
        let oldest = dates.count == expected.count ? dates.min() : nil
        let summary = oldest.map { t("上次全部读取完成：", "Last complete read ") + Self.readTime($0) } ?? ""
        let values = readers.map { sub in
            let hidden = hiddenIDs.contains(sub.id)
            let last = (hidden ? nil : sub.observedAt).map { Self.readTime($0) } ?? "—"
            return [Self.readerName(sub.tool).value(p.language), Self.how(sub, language: p.language),
                    Self.state(sub, hidden: hidden, language: p.language), last, sub.vendor, sub.tool]
        }
        let attempts = Array((c.refreshHistory ?? []).compactMap { Self.safeAttempt($0, language: p.language) }.suffix(12).reversed())
        let reasons = [
            ("signed_out_at_read", t("读取时未验证", "Unverified at read")),
            ("before_cutoff", t("验证前", "Before verification")),
            ("two_accounts", t("两个账号", "Two accounts")),
            ("imported_without_session", t("无会话编号", "Missing session ID")),
            ("other", t("其他", "Other")),
        ]
        let counts = c.unconfirmedSessions.keys.sorted().flatMap { tool in
            reasons.compactMap { reason, label -> [String]? in
                guard let number = c.unconfirmedSessions[tool]?[reason] else { return nil }
                return [tool, label, String(number)]
            }
        }
        let key = [[p.language.rawValue, summary, c.diagnosticsExportFile?.path ?? "",
                    String(c.capabilities.diagnosticsExportAvailable)]] + values + attempts + counts
        guard key != structure else { return }
        structure = key
        let zai = Bundle.main.object(forInfoDictionaryKey: "zaiMarkEnabled") as? Bool ?? false
        let readerRows = zip(readers, values).map { sub, fields -> TEWindowTable.Row in
            let hidden = hiddenIDs.contains(sub.id)
            let claude = GeneratedProviders.catalogue.providers.first { $0.id == SettingsConnectionTool.claude.rawValue }
            let vendor = claude.flatMap { $0.defaultMakers.contains(sub.vendor) ? $0.brandKey : nil } ?? sub.vendor
            let mark = StaticDockPreviewHost.teVendorMark(vendor, zaiMarkEnabled: zai)
                ?? StaticDockPreviewHost.teVendorMark(sub.tool, zaiMarkEnabled: zai)
            return .init(name: fields[0], method: fields[1], status: fields[2], time: fields[3],
                         failure: !hidden && sub.source == .unavailable, muted: hidden, vendor: vendor, mark: mark)
        }
        let history = attempts.map { TEWindowTable.Row(name: $0[0], status: $0[1], time: $0[2]) }
        let readerHeading = readers.isEmpty ? t("还没有订阅", "No subscriptions yet")
            : t("\(readers.count) 个订阅", readers.count == 1 ? "1 subscription" : "\(readers.count) subscriptions")
        let historyHeading = t("\(history.count) 条记录", history.count == 1 ? "1 entry" : "\(history.count) entries")
        func help(_ id: String, _ title: String, _ note: String, _ label: String) -> TESettingsRow {
            let link = TEWindowLink(label, finish: finish)
            link.setAccessibilityLabel(title)
            link.target = self
            link.action = #selector(openHelp)
            return .init(id: id, title: title, note: note, controls: [link])
        }
        var groups: [TESettingsGroup] = [
            .init(id: "readers", title: t("订阅读取", "READINGS"),
                  content: TEWindowTable(heading: readerHeading, detail: summary, rows: readerRows, history: false, finish: finish)),
            feedback(p, t),
        ]
        if !counts.isEmpty {
            let rows = counts.map { TEWindowTable.Row(name: $0[0], status: $0[1], time: $0[2]) }
            groups.append(.init(id: "unconfirmed", title: t("没对上账号", "SESSIONS WITHOUT AN ACCOUNT"),
                                content: TEWindowTable(heading: t("近 30 天会话数", "Sessions in the last 30 days"),
                                                       rows: rows, history: true, finish: finish)))
        }
        if !history.isEmpty {
            groups.append(.init(id: "history", title: t("最近刷新", "RECENT REFRESHES"),
                                content: TEWindowTable(heading: historyHeading, rows: history, history: true, finish: finish)))
        }
        groups.append(contentsOf: [
            .init(id: "help", title: t("授权帮助", "AUTHORISATION HELP"), rows: [
                help("disk", t("完全磁盘访问", "Full Disk Access"), t("ModelPlan 要它才能读 Antigravity 的本机记录", "ModelPlan needs it to read Antigravity's local records"), t("怎么打开 ↗", "How to turn it on ↗")),
                help("keychain", t("钥匙串", "Keychain"),
                     t("Claude Code 的登录存在钥匙串里，macOS 会问一次，选“始终允许”",
                       "Claude Code keeps its sign-in in the Keychain; macOS asks once, choose Always Allow"), t("说明 ↗", "Details ↗")),
                help("signin", Self.signedOutTitle(t), t("在那个工具里重新登录，再到订阅里点“重试”", "Sign in again in that tool, then press Retry in Subscriptions"), t("说明 ↗", "Details ↗")),
            ]),
        ])
        page.setGroups(groups)
    }

    private func feedback(_ p: SettingsPreferences, _ t: TESettingsText) -> TESettingsGroup {
        let context = editor.context
        func button(_ title: String, _ action: Selector) -> NSButton {
            let key = TEWindowFrame.makeKey(title, style: .grey, finish: finish)
            key.target = self
            key.action = action
            key.setAccessibilityLabel(title)
            return key
        }
        let export = button(t("导出诊断包…", "Export Diagnostics Bundle…"), #selector(exportDiagnostics))
        var controls: [NSView] = [export]
        var finder: [NSView] = []
        var note = t("仅在本机保存；不含密钥、令牌、账户名、项目名",
                     "Saved locally without keys, tokens, account names or project names")
        if context.diagnosticsExportFile != nil {
            let reveal = button(t("在访达中显示", "Show in Finder"), #selector(showExport))
            finder.append(reveal)
            controls.insert(reveal, at: 0)
            let rows = try? SettingsCatalogue.rows(preferences: p, context: context, paneID: "diagnostics", structure: .te)
            note = rows?.first { $0.key == .exportDiagnostics }?.subtitle.value(p.language) ?? note
        }
        return .init(id: "feedback", title: t("反馈", "FEEDBACK"), rows: [
            .init(id: "export", title: t("导出诊断", "Export diagnostics"), note: note, controls: controls,
                  enabled: context.capabilities.diagnosticsExportAvailable, alwaysEnabled: finder, noteStyle: .path),
            .init(id: "feedback", title: t("发送反馈", "Send feedback"),
                  note: t("先预览公开表单，确认后才打开浏览器。不会自动附上文件。",
                          "Preview the public form before opening it. Files stay on this Mac."),
                  controls: [button(t("发送反馈…", "Send Feedback…"), #selector(sendFeedback))]),
        ])
    }

    @objc private func sendFeedback() { try? editor.request(.openLink(.feedback)) }
    @objc private func exportDiagnostics() { try? editor.request(.exportDiagnostics) }
    @objc private func showExport() { try? editor.request(.showExportedDiagnostics) }
    @objc private func openHelp() { try? editor.request(.openLink(.consentHelp)) }
}
