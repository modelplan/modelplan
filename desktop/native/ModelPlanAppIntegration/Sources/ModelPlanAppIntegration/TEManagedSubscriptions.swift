// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import ModelPlanSettings
import ModelPlanWire

/// Presents only accepted engine facts. Scope IDs and typed credentials stay native.
@MainActor final class TEManagedSubscriptions {
    private struct Row {
        let id: String, tool: String, dismissalKey: String, name: String, plan: String, status: String, location: String
        let last: String, age: String, reason: String, reasonLabel: String, activeRoute: String?, localLocation: String?
        let reasonStep: String?, reasonClass: String?
        let metered: Bool, quotaConsent: String?
        let attached: Bool, detected: Bool, dismissed: Bool, hidden: Bool, canChangeVisibility: Bool, isDeclared: Bool, keyRefused: Bool, keyUnconfirmed: Bool
        let routes: [String], actions: [String], routeFacts: [String]
        let savedInKeychain: Bool?
        let notice: String?
        /// A held press alone keeps this row: nothing is known of the tool yet, so the panel shows its name and note.
        let keptForPress: Bool
        let permissionNotice: Bool, notSaved: Bool
        let canAddHistory: Bool
        // The Deck's allow action describes quota only. History Add belongs to native Settings.
        var settingsActions: [String] { canAddHistory ? actions + ["add-history"] : actions }
        var panelID: String {
            guard isDeclared else { return id }
            // A declared member can contain a percent-encoded user key. Only the
            // panel's read-only selection uses this fixed-length identifier.
            let digest = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
            return "declared:" + digest
        }
        var wire: [String: Any] {
            var result: [String: Any] = ["id": panelID, "name": name, "plan": plan, "status": status, "location": location,
                "last": last, "age": age, "reason": reason, "reasonLabel": reasonLabel, "metered": metered,
                "attached": attached, "dismissed": dismissed, "routes": routes, "actions": actions]
            if !isDeclared { result["tool"] = tool }
            if let reasonStep { result["reasonStep"] = reasonStep }
            if let reasonClass { result["reasonClass"] = reasonClass }
            if !routeFacts.isEmpty { result["routeFacts"] = routeFacts }
            if let activeRoute { result["activeRoute"] = activeRoute }
            if let localLocation { result["localLocation"] = localLocation }
            if keyRefused { result["keyRefused"] = true }
            if keyUnconfirmed { result["keyUnconfirmed"] = true }
            if let savedInKeychain { result["savedInKeychain"] = savedInKeychain }
            if let quotaConsent { result["quotaConsent"] = quotaConsent }
            if let notice { result["notice"] = notice }
            if notSaved { result["notSaved"] = true }
            if keptForPress { result["held"] = true }
            if permissionNotice { result["permissionNotice"] = true }
            if detected && !attached { result["detected"] = true }
            // Only hiddenIDs stops reading. A connected row that is merely dismissed must not claim to be paused.
            if dismissed && attached && !hidden { result["hidden"] = false }
            return result
        }
    }
    private struct Pending {
        let id: String, action: String, confirmation: UUID
    }
    private let entry: ScopeConsentEntry
    let editor: SettingsEditor
    private let focus: String?
    /// The host makes one of these per request for the first-run page. This tells the page a new request for the same
    /// tool from a repeated snapshot, and keeps the panel from dropping it as unchanged.
    private let focusRequest = UUID().uuidString
    /// #2976: the first-run page discloses the one path a press on "Allow reading" grants, so no second question follows.
    private let firstRun: Bool
    /// #3761: the first-run page's offer of the two tool plugins; the host gives none to Settings.
    var pluginOffer: FirstRunPluginOffer?
    private var pending: Pending?
    private enum Removal { case none, stopped, cleanupPending, removed }

    private func removal(for tool: String) -> Removal {
        let marked = markedRemoved(tool)
        if entry.controller.allPathsDenied(forTool: tool) { return marked ? .removed : .stopped }
        // The engine retries owed erasure and publishes fresh facts, including after restart.
        if marked && scopes(tool).contains(where: \.cleanupPending) { return .cleanupPending }
        return .none
    }

    private final class PermissionNotice {
        enum State { case checking, unchecked, failed, cleanupPending }
        let intent: ScopeConsentIntent
        let tool: String
        let name: String
        weak var window: NSWindow?
        var state: State = .checking
        var factsAtDispatch: UUID?
        var retryWhenReady = false

        init(intent: ScopeConsentIntent, row: Row, window: NSWindow) {
            self.intent = intent
            self.tool = row.tool
            self.name = row.name
            self.window = window
        }

        var removing: Bool {
            if case .remove = intent.mutation { return true }
            return false
        }

        func applied(to facts: WireConsentFacts, removal: Removal) -> Bool {
            if removing && removal != .removed { return false }
            let allowed = intent.allowIDs
            let denied = intent.denyIDs + intent.forgetIDs + intent.stopHistoryIDs
            return allowed.allSatisfy { id in facts.scopes.contains { $0.scope == id && $0.state == .allowed } }
                && denied.allSatisfy { id in facts.scopes.contains { $0.scope == id && $0.state == .denied } }
        }

        @MainActor var message: SettingsText {
            let unknown = state == .checking
            switch intent.mutation {
            case .remove:
                if state == .cleanupPending { return SettingsScopeConsentView.cleanupPendingLine }
                if state == .unchecked { return .init("Could not check whether the subscription was removed.", "无法核对是否已移除") }
                return unknown ? .init("Not sure yet whether the subscription was removed. Checking.", "还不确定是否已移除，正在核对")
                    : .init("Subscription was not removed. Try again.", "没有移除，请再试一次")
            case .choose(let allow, _, _) where allow.isEmpty:
                if state == .unchecked { return .init("Could not check whether your choice was saved.", "无法核对选择是否已保存") }
                return unknown ? .init("Not sure yet whether your choice was saved. Checking.", "还不确定选择是否已保存，正在核对")
                    : .init("Your choice was not saved. Try again.", "选择没有保存，请再试一次")
            case .allow, .choose:
                if state == .unchecked { return .init("Could not check whether reading was allowed.", "无法核对是否已允许读取") }
                return unknown ? .init("Not sure yet whether reading was allowed. Checking.", "还不确定是否已允许读取，正在核对")
                    : .init("Reading was not allowed. Try again.", "没有允许读取，请再试一次")
            default:
                if state == .unchecked { return .init("Could not check whether reading stopped.", "无法核对是否已停止") }
                return unknown ? .init("Not sure yet whether reading stopped. Checking.", "还不确定是否已停止，正在核对")
                    : .init("Reading was not stopped. Try again.", "没有停止读取，请再试一次")
            }
        }
    }
    private var notices: [String: PermissionNotice] = [:]
    private var acceptedFacts: UUID
    var announce: (NSWindow, String) -> Void = { window, message in
        NSAccessibility.post(element: window, notification: .announcementRequested,
                             userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }
    var refresh: (() -> Void)?
    private var observer: UUID?
    private var editorObserver: UUID?

    func attachToSettings() {
        guard observer == nil else { return }
        observer = entry.controller.observe { [weak self] in self?.factsChanged() }
        editorObserver = editor.observeChanges { [weak self] in self?.refresh?() }
        refresh = { [weak self] in self?.refreshSettings() }
        refreshSettings()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { entry.controller.removeObserver(observer) }
            if let editorObserver { editor.removeChangeObserver(editorObserver) }
        }
    }

    private func refreshSettings() {
        let view = entry.view
        view.onReaderKeyStatusChanged = { [weak self] in self?.refreshSettings() }
        view.rowActions.retry = entry.controller.onRetryTool
        if editor.context.capabilities.updateServiceAvailable, let checkForUpdates {
            view.rowActions.checkUpdate = checkForUpdates
        } else {
            view.rowActions.checkUpdate = nil
        }
        var items: [String: SettingsScopeConsentView.SubscriptionManagement] = [:]
        for row in rows() {
            let removal = removal(for: row.tool)
            let checking = notices.values.contains { $0.tool == row.tool && $0.state != .failed }
            let blocked = checking || scopes(row.tool).contains(where: \.cleanupPending)
            let removed = removal == .removed && !notices.values.contains { $0.tool == row.tool && $0.removing }
            var actions = row.settingsActions
            if blocked { actions.removeAll { $0 != "paths" } }
            if checkForUpdates == nil { actions.removeAll { $0 == "update" } }
            let account = editor.context.subscriptions.first { $0.id == row.id }?.name.value(language)
            let addingHistory = self.pending?.id == row.id && self.pending?.action == "add-history"
            let location = addingHistory ? nil : row.activeRoute == "key" ? text("API key", "API 密钥") : row.location
            let storage = !addingHistory && row.routes.contains("key") ? storageDescription(row.savedInKeychain ?? (entry.readerKeys?.savesInKeychain == true)) : nil
            // A second route can still supply a reading while the saved key needs replacing.
            let savedKey = row.keyUnconfirmed && row.reason != "key_save_unconfirmed" ? ReaderKeyStatus.unconfirmedReason.value(language)
                : row.keyRefused && row.reason != "saved_key_refused" ? keyProblem(row.tool) : nil
            let history = Self.historyPath(for: row.tool, scopes: scopes(row.tool))
            let lastRead = row.last.isEmpty || row.dismissed ? nil : text("Last read ", "上次读到 ") + row.last
            let reason = row.hidden ? nil : row.reasonLabel
            let step = row.hidden || row.reason != "key_removal_unfinished" ? nil : row.reasonStep
            var details = row.keptForPress ? [] : [account, location, row.localLocation, storage, savedKey, reason, step, lastRead, history]
                .compactMap { $0 }.filter { !$0.isEmpty } + row.routeFacts
            var request: UUID?
            if case .confirmation(let value) = entry.controller.phase {
                let intent = value.intent
                let ids = intent.allowIDs + intent.denyIDs + intent.forgetIDs + intent.stopHistoryIDs
                if scopes(row.tool).contains(where: { ids.contains($0.scope) }) { request = value.id }
            }
            let pending = request != nil
            if pending { actions = ["cancel"] }
            if pending && self.pending?.id == row.id {
                actions.insert("confirm", at: 0)
                // The question below names no choice, so the line before it says which one is confirmed.
                switch self.pending?.action {
                case "history", "add-history":
                    details.append(text("Reads local session history on this Mac for Usage and the 7/30-day views",
                                        "读取本机的会话历史，用于用量页和 7/30 天视图"))
                case "key-consent": details.append(text("Read the quota with your API key", "用你的 API 密钥读取额度"))
                case "store-consent": details.append(text("Read the quota with the key OpenCode saved", "用 OpenCode 已保存的密钥读取额度"))
                case "store-decline": details.append(text("Do not read the key OpenCode saved", "不读取 OpenCode 已保存的密钥"))
                case "revoke": details.append(text("Stop reading this tool", "停止读取这个工具"))
                default: break
                }
            }
            // The Settings row owns live Retry wording. Only permission notices override it.
            let notice = row.permissionNotice ? row.notice :
                blocked ? SettingsScopeConsentView.cleanupPendingLine.value(language) : nil
            items[row.id] = .init(tool: row.tool, details: details, actions: actions, notice: notice,
                                  needsInspection: blocked, removed: removed && !addingHistory, pending: pending, request: request) { [weak self] action, window in
                guard let self else { return }
                if action == "cancel", let request {
                    self.entry.controller.cancelConfirmation(id: request)
                } else if action == "confirm", let request, self.pending?.confirmation == request {
                    self.pending = nil
                    Task { await self.confirm(request, rowID: row.id, window: window, canSend: window.isKeyWindow) }
                } else if action != "confirm" && action != "cancel" {
                    self.perform(tool: row.id, action: action, window: window, nativeSettings: true)
                }
            }
        }
        view.setManagement(items)
    }
    var checkForUpdates: (() -> Void)?
    var openPermissions: (URL) -> Void = { NSWorkspace.shared.open($0) }

    init(entry: ScopeConsentEntry, editor: SettingsEditor, focus: String?, firstRun: Bool = false) {
        self.entry = entry
        self.editor = editor
        self.focus = focus
        self.firstRun = firstRun
        self.acceptedFacts = entry.controller.acceptedFactsCallbackToken
    }

    private var language: SettingsLanguage { editor.snapshot?.preferences.language ?? .fallback }
    private func scopes(_ tool: String) -> [WireConsentScope] {
        entry.controller.facts?.scopes.filter { $0.tool == tool } ?? []
    }
    private func admittedScopes(_ tool: String) -> [WireConsentScope] {
        scopes(tool).filter { entry.controller.isReading($0.scope) }
    }
    /// The engine reports saved local usage for both active and stopped history paths.
    static func hasLocalHistory(_ scopes: [WireConsentScope]) -> Bool {
        scopes.contains { $0.scope.hasSuffix(".local_history") && $0.historyKept == true }
    }
    static func historyPath(for tool: String, scopes: [WireConsentScope]) -> String? {
        let catalogue = GeneratedProviders.catalogue
        guard let path = catalogue.provider(id: tool)?.native?.historyPath,
              let history = catalogue.scopes.first(where: { $0.owner == tool && $0.route == "local_log" }),
              scopes.contains(where: { $0.scope == history.id }) else { return nil }
        return path
    }
    static func toolTitle(_ tool: String) -> String {
        guard let provider = GeneratedProviders.catalogue.provider(id: tool) else { return tool }
        return provider.native?.subscriptionTitle ?? provider.en
    }
    private func text(_ en: String, _ zh: String) -> String { language == .english ? en : zh }
    private static let localQuotaRoutes: [RowsRoute] = [.runtimeRpc, .statusLine, .savedLoginApi]

    private func quotaSourceLabel(_ source: String, for tool: String) -> String {
        let name = Self.toolTitle(tool)
        if source == "status" { return text("\(name)’s local status line", "\(name) 的本机状态栏读数") }
        let native = GeneratedProviders.catalogue.provider(id: tool)?.native
        if firstRun {
            if let source = native?.firstRunRuntimeSource { return text(source.en, source.zh) }
            return text("Quota from \(name) on this Mac", "从这台 Mac 上的 \(name) 读取额度")
        }
        if let source = native?.runtimeSource {
            return text(source.en, source.zh)
        }
        return text("\(name)’s local runtime endpoint", "\(name) 的本机服务接口")
    }

    // Fixed reader locations. Never return a configured home, user identity, credential, or engine path.
    private func localSource(_ tool: String, route: RowsRoute?) -> String {
        let catalogue = GeneratedProviders.catalogue
        switch route {
        case .savedLoginApi:
            if let source = catalogue.provider(id: tool)?.native?.savedLoginSource {
                return text(source.en, source.zh)
            }
            // #3081: an external key store is not a saved sign-in.
            guard catalogue.scopes.contains(where: { $0.owner == tool && $0.route == "saved_login_api" && $0.externalKeyStore != true })
            else { break }
            if firstRun { return text("Saved sign-in on this Mac", "这台 Mac 上保存的登录信息") }
            return WireCatalogue.sentence("subscriptions.savedSignInPermission", locale: text("en", "zh-CN"))!
        case .runtimeRpc: return quotaSourceLabel("runtime", for: tool)
        case .statusLine: return quotaSourceLabel("status", for: tool)
        case .apiKeyApi:
            return text("The API key \(Self.toolTitle(tool)) saved on this Mac", "\(Self.toolTitle(tool)) 存在这台 Mac 上的 API 密钥")
        default: break
        }
        // #2976: the first-run page has no other details to send the person to, so it names no place.
        return firstRun ? "" : text("See the native consent details for this tool’s reading locations",
                                     "在原生授权说明里查看这家的读取位置")
    }

    /// The place the consent names for a path that takes no saved sign-in; a sign-in is named by `localSource`.
    private func askedLocation(_ scope: WireConsentScope?, tool: String) -> String? {
        guard let scope, scope.route != .savedLoginApi else { return nil }
        if entry.controller.savedKeyWaits(forTool: tool) {
            return waitingKeyLocation(scope, tool: tool)
        }
        return localSource(tool, route: scope.route)
    }

    /// #4291: nobody has looked yet whether the older file holds this tool's key, and allowing the path also allows the key
    /// that is used without it. Only for OpenCode Go does the engine say now whether its variable is set.
    private func waitingKeyLocation(_ scope: WireConsentScope, tool: String) -> String {
        let saved = WireCatalogue.sentence("settings.savedKeyLocation", locale: language.rawValue)!
        switch ReaderKeyProvider(rawValue: tool) {
        case .opencodego:
            let route = entry.controller.facts?.readerRoutes?.first { $0.scope == scope.scope }
            guard route?.presence == "present" else { return saved }
            return saved + WireCatalogue.sentence("settings.openCodeKeyLocation", locale: language.rawValue)!
        case .deepseek:
            return saved + WireCatalogue.sentence("settings.deepSeekKeyLocation", locale: language.rawValue)!
        case .zai:
            return saved + WireCatalogue.sentence("settings.zaiKeyLocation", locale: language.rawValue)!
        case nil: return saved
        }
    }

    /// #2976: what a tool's quota consent stands at on the first-run page. Only a decision counts as allowed.
    private func quotaConsent(_ tool: String, asked: WireConsentScope?) -> String {
        let controller = entry.controller
        if controller.isQuotaAllowed(tool) { return "allowed" }
        guard asked != nil || controller.isQuotaCleanupPending(tool) else { return "none" }
        switch controller.quotaDefault(tool) {
        case .no: return "ask"
        case .unsure: return "unsure"
        case .reading: return "default"
        }
    }

    private func rows() -> [Row] {
        let controller = entry.controller
        let members = editor.context.subscriptions
        let rank = Dictionary(uniqueKeysWithValues: orderedIDs().enumerated().map { ($0.element, $0.offset) })
        let providers = Set(ReaderKeyProvider.allCases.map(\.rawValue))
        let byTool = Dictionary(grouping: members, by: \.tool)
        let tools = controller.settingsTools
        let catalogue = Dictionary(grouping: tools, by: \.tool)
        var seen = Set<String>()
        // #3344: a held press keeps its tool listed, also with no permissions or readings.
        let held = controller.heldRetryTools
        let decided = controller.facts?.scopes.filter { $0.state != .unset || $0.cleanupPending }.map(\.tool) ?? []
        let toolIDs = (members.map(\.tool) + tools.map(\.tool) + decided + held + notices.values.map(\.tool)).filter {
            !$0.isEmpty && seen.insert($0).inserted
        }
        let dismissed = Set(editor.snapshot?.preferences.te.dismissedSubscriptions ?? [])
        let hidden = editor.snapshot?.preferences.subscriptions.hiddenIDs ?? []
        return Array(toolIDs.flatMap { toolID -> [Row] in
            let declared = toolID.hasPrefix("declared:")
            // A manual reading is no sign-in that the first run could ask about.
            if firstRun && declared { return [] }
            let tool = catalogue[toolID]?.first
            let accounts = byTool[toolID] ?? []
            let candidates: [SettingsSubscription?] = accounts.isEmpty ? [nil] : accounts.map { Optional($0) }
            let admitted = admittedScopes(toolID)
            // On the first-run page a tool whose local history is read, but whose quota is not, still waits for its consent.
            let mayRead = firstRun ? controller.isQuotaAllowed(toolID) : controller.mayReadTool(toolID) || !admitted.isEmpty
            let asked = firstRun && !mayRead ? controller.quotaConsentScope(forTool: toolID) : nil
            let quotaConsent = firstRun ? quotaConsent(toolID, asked: asked) : nil
            let permissions = scopes(toolID)
            let removal = self.removal(for: toolID)
            let denied = !firstRun && !mayRead && removal != .none
            let removed = !firstRun && removal == .removed && !notices.values.contains { $0.tool == toolID && $0.removing }
            let eligible = controller.deckQuotaSources(forTool: toolID)
            // #4291: a possible older saved key waits, also where no account was ever read.
            let waitingKey = controller.savedKeyWaits(forTool: toolID) ? controller.toolRowFacts[toolID]?.cause : nil
            let localLocation = firstRun ? askedLocation(asked, tool: toolID) : eligible.isEmpty ? nil : eligible.map { quotaSourceLabel($0, for: toolID) }.joined(separator: " · ")
            return candidates.map { found in
                let rowID = found?.id ?? toolID
                let dismissalKey = found?.isUnstable == false ? rowID : toolID
                let reading = (firstRun ? mayRead : !denied) && (found.map { $0.source == .fresh || $0.source == .stale } ?? mayRead)
                let staysListed = held.contains(toolID) || waitingKey != nil
                let attached = !removed && (staysListed || mayRead || found != nil || permissions.contains { $0.state != .unset || $0.cleanupPending })
                let keptForPress = held.contains(toolID) && found == nil && tool == nil && permissions.isEmpty
                let key = entry.readerKeys != nil && providers.contains(toolID)
                let local = tool?.detected == true && tool?.routes.contains(where: Self.localQuotaRoutes.contains) == true
                var routes: [String] = []
                if local || asked != nil { routes.append("local") }
                if key { routes.append("key") }
                let status: String
                let stated = found?.cause ?? (found == nil && !denied ? waitingKey : nil)
                // #4292: the app holds two pasted keys and cannot tell which one counts. An earlier reading, or an older
                // engine, names only that it was given no key.
                let unconfirmedKey = key && ReaderKeyProvider(rawValue: toolID).map { entry.readerKeys?.leavesSaveUnconfirmed($0) == true } ?? false
                let readCause = found?.causeCode ?? stated?.code ?? ""
                let unfinished = key && ReaderKeyProvider(rawValue: toolID).map { entry.readerKeys?.leavesRemovalUnfinished($0) == true } ?? false
                let namesPair = unconfirmedKey && ["keychain_not_found", "saved_key_refused"].contains(readCause)
                let cause = unfinished && !denied ? "key_removal_unfinished" : namesPair ? "key_save_unconfirmed" : readCause
                // #3001: a paused tool keeps the step of the cause its last read ended with.
                let fixCause = cause == "never_read" ? found?.lastCauseCode ?? cause : cause
                let readRoute = found?.readRoute
                let source = asked?.route ?? readRoute.flatMap { Self.localQuotaRoutes.contains($0) ? $0 : nil } ??
                    tool?.routes.first(where: Self.localQuotaRoutes.contains)
                if removed { status = "waiting" }
                else if denied { status = "stopped" }
                // #4290: a refused key is no ended sign-in; it reads as a failed read with the engine's words.
                else if tool?.block == .notSignedIn || ["login_expired", "not_signed_in"].contains(fixCause) ||
                            (fixCause == "http_401" && ReaderRowFix.refusedSignIn(toolID, reason: found?.cause?.reason)) { status = "signed-out" }
                // An open consent comes before how the last read went. It stays "waiting" while no grant can be sent.
                else if firstRun, tool?.block != .unsupportedLogin, let quotaConsent, quotaConsent != "allowed", quotaConsent != "none" { status = "waiting" }
                // A paused row keeps its "failed" state, and with it "Try again" (#3001), whatever its last try said.
                else if ReaderCause.notOpen(cause, tool: toolID) { status = "not-open" }
                else if cause == "saved_key_waits" || cause == "key_removal_unfinished" { status = "failed" }
                else if tool?.block == .unsupportedLogin || found?.source == .unavailable || found?.source == .readerDisabled ||
                            fixCause == "http_401" || (!cause.isEmpty && found?.source == .stale) { status = "failed" }
                else if reading { status = "reading" }
                else if found?.source == .denied || tool?.detected == true { status = "waiting" }
                else { status = "not-found" }
                // #2986: the saved key was refused, also when another allowed source supplies the reading.
                let keyRefused = key && !unconfirmedKey && cause != "key_save_unconfirmed" && cause != "key_removal_unfinished" && (cause == "saved_key_refused" ||
                    ReaderKeyProvider(rawValue: toolID).map { entry.readerKeys?.savedKeyRefused($0) == true } ?? false)
                var actions: [String] = []
                if found?.isUnstable == false && !declared { actions += ["move", "alias"] }
                if controller.canMutate {
                    if (status == "waiting" || status == "stopped" || (!firstRun && !attached)) && !mayRead &&
                        (firstRun ? asked != nil : local) && removal != .cleanupPending { actions.append("allow") }
                    let foundKey = ReaderKeyProvider(rawValue: toolID).map { entry.readerKeys?.offersFoundKey($0) == true } ?? false
                    if key && (removed || foundKey || unconfirmedKey || cause == "key_save_unconfirmed" || cause == "key_removal_unfinished" || !admitted.contains(where: { $0.route == .apiKeyApi }) || fixCause == "key_missing" || fixCause == "file_linked" || keyRefused) {
                        actions.append("key")
                    }
                    if controller.undecidedHistoryScope(forTool: toolID) != nil { actions.append("history") }
                    if controller.apiKeyOffer(forTool: toolID) != nil { actions.append("key-consent") }
                    if controller.openCodeStoredKeyOffer(forTool: toolID) != nil { actions.append("store-consent"); actions.append("store-decline") }
                    if !admitted.isEmpty { actions.append("revoke") }
                    if attached && accounts.count <= 1 && !scopes(toolID).isEmpty { actions.append("remove") }
                }
                if !scopes(toolID).isEmpty { actions.append("paths") }
                if status == "signed-out" {
                    if controller.onRetryTool != nil { actions.append("retry") }
                } else if status == "failed" {
                    if fixCause == "file_unreadable" { actions.append("permissions") }
                    else if ["schema_changed", "parse_error", "update_required"].contains(fixCause) {
                        if editor.context.capabilities.updateServiceAvailable { actions.append("update") }
                    } else if found?.cause?.kind != .notApplicable && !cause.hasPrefix("keychain_") &&
                                !["saved_key_refused", "saved_key_waits", "key_save_unconfirmed", "key_removal_unfinished"].contains(cause) && controller.onRetryTool != nil { actions.append("retry") }
                    // #3001: "Try again" lifts the pause, whatever else the cause offers.
                    if cause == "never_read", !actions.contains("retry"), controller.onRetryTool != nil { actions.append("retry") }
                }
                let canChangeVisibility = !declared && found?.isUnstable == false
                let isHidden = canChangeVisibility && hidden.contains(rowID)
                let isDismissed = !declared && (isHidden || dismissed.contains(dismissalKey))
                if declared || keptForPress { actions = [] }
                // A refused re-add files a notice and the row stays removed: the notice adds no action of a listed one.
                else if removed { actions = actions.filter { ["allow", "key", "paths"].contains($0) } }
                else if isDismissed { actions = actions.filter { $0 == "move" || $0 == "alias" } + ["restore"] }
                else if canChangeVisibility || ((attached || tool?.detected == true) && status != "reading") { actions.append("dismiss") }
                let observed = found?.observedAt
                // The engine cannot know why the app gave no key; a build without a signature says who keeps it.
                let signedAppKey = cause == "keychain_not_found" && ReaderKeyProvider(rawValue: toolID).map { entry.readerKeys?.leavesKeyToSignedApp($0) == true } ?? false
                let label: String = cause == "key_removal_unfinished" ? ReaderKeyStatus.removalCause.reason.value(language)
                    : namesPair ? ReaderKeyStatus.unconfirmedReason.value(language) : signedAppKey ? ReaderKeyStatus.keptBySignedAppLine.value(language)
                    : stated?.reason.value(language) ?? ""
                let activeRoute = readRoute == .apiKeyApi ? "key" : source == nil ? nil : "local"
                let alias = editor.snapshot?.preferences.subscriptionSettings[rowID]?.alias
                let name = alias.flatMap { $0.isEmpty ? nil : $0 } ?? found?.name.value(language) ?? Self.toolTitle(toolID)
                let permission = notices[rowID]?.message ?? (accounts.isEmpty ? notices.values.first { $0.tool == toolID }?.message : nil)
                    ?? (removal == .cleanupPending ? SettingsScopeConsentView.cleanupPendingLine : nil)
                let notice = permission?.value(language) ??
                    (actions.contains("retry") || (held.contains(toolID) && !denied) ? controller.retryNotice(tool: toolID)?.short.value(language) : nil)
                return Row(id: rowID, tool: toolID, dismissalKey: dismissalKey, name: String(name.prefix(128)),
                           plan: String((found?.plan ?? "").prefix(128)),
                           status: status, location: declared ? text("Manual reading", "手动填写") : localSource(toolID, route: source),
                           last: observed.map { TEDiagnosticsSection.readTime($0) } ?? "",
                           age: observed.map { CommunityObservationAge.cardText(observedAt: $0, now: Date(), english: language == .english) } ?? "",
                           reason: cause.isEmpty && tool?.block == .notSignedIn ? "not_signed_in" : cause,
                           reasonLabel: label, activeRoute: activeRoute, localLocation: localLocation,
                           reasonStep: cause == "key_removal_unfinished" ? ReaderKeyStatus.removalCause.nextStep?.value(language)
                               : signedAppKey || namesPair ? nil : stated?.stepBesideReason?.value(language),
                           reasonClass: cause == "key_removal_unfinished" ? "user_must_act" : stated?.kind?.rawValue,
                           metered: found?.payAsYouGo == true, quotaConsent: quotaConsent,
                           attached: attached, detected: tool?.detected == true, dismissed: isDismissed, hidden: isHidden, canChangeVisibility: canChangeVisibility,
                           isDeclared: declared, keyRefused: keyRefused, keyUnconfirmed: unconfirmedKey || cause == "key_save_unconfirmed", routes: routes, actions: actions, routeFacts: (controller.facts?.readerRoutes ?? []).filter { $0.scope.hasPrefix(toolID + ".") }.map { SettingsScopeConsentView.routeDiagnosticLine($0).value(language) },
                           savedInKeychain: ReaderKeyProvider(rawValue: toolID).flatMap { entry.readerKeys?.savedInKeychain($0) },
                           notice: notice, keptForPress: keptForPress, permissionNotice: permission != nil, notSaved: firstRun && status == "waiting" && controller.isQuotaNotSaved(toolID),
                           canAddHistory: !firstRun && controller.canMutate && !mayRead && !isDismissed &&
                               tool?.canReadHistoryOnly == true && !controller.savedLoginFollowsTool(toolID))
            }
        }.enumerated().sorted {
            let lhs = rank[$0.element.id, default: .max]
            let rhs = rank[$1.element.id, default: .max]
            return lhs == rhs ? $0.offset < $1.offset : lhs < rhs
        }.prefix(64).map(\.element))
    }

    private func orderedIDs(stableOnly: Bool = false) -> [String] {
        let catalogue = editor.context.subscriptions.filter { !stableOnly || !$0.isUnstable }.map(\.id)
        guard let preferences = editor.snapshot?.preferences else { return catalogue }
        return (try? preferences.presentedSubscriptionIDs(catalogue, includingHidden: true)) ?? catalogue
    }

    /// The editor orders stable subscriptions only, so the index and the expected order leave unstable ones out.
    func moveEdit(tool id: String, to target: String) -> SettingsB21Edit? {
        let entries = rows()
        guard id != target,
              entries.contains(where: { $0.id == id && $0.actions.contains("move") }),
              entries.contains(where: { $0.id == target && $0.actions.contains("move") }) else { return nil }
        let order = orderedIDs(stableOnly: true)
        guard let index = order.firstIndex(of: target) else { return nil }
        return .moveSubscription(id, to: index, expectedOrder: order)
    }

    private func commitPresentation(_ edit: SettingsB21Edit, window: NSWindow) {
        Task { [weak self, weak window] in
            guard let self, let window, window.isVisible else { return }
            do {
                try await self.editor.commit(edit)
                self.refresh?()
            } catch {
                guard window.isKeyWindow, window.attachedSheet == nil else { return }
                let alert = NSAlert()
                alert.messageText = self.text("Could not save the subscription change.", "无法保存订阅更改。")
                _ = await alert.beginSheetModal(for: window)
            }
        }
    }

    private func editAlias(_ row: Row, window: NSWindow) {
        guard window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = text("Edit alias", "编辑别名")
        alert.informativeText = text("The alias changes only this Mac’s display name.", "别名只改这台 Mac 上的显示名。")
        let alias = editor.snapshot?.preferences.subscriptionSettings[row.id]?.alias ?? ""
        let field = NSTextField(string: alias)
        field.frame = NSRect(x: 0, y: 0, width: 260, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: text("Save", "保存"))
        alert.addButton(withTitle: text("Cancel", "取消")).keyEquivalent = "\u{1b}"
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { [weak self, weak window] reply in
            guard reply == .alertFirstButtonReturn, let self, let window, window.isVisible,
                  (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            var draft = AliasDraft(subscriptionID: row.id, committed: alias)
            draft.input(field.stringValue, composing: false)
            self.commitPresentation(.alias(draft), window: window)
        }
    }

    func snapshot() -> [String: Any] {
        let entries = rows()
        var result: [String: Any] = ["subscriptionTools": entries.map(\.wire)]
        if let keys = entry.readerKeys { result["savesInKeychain"] = keys.savesInKeychain }
        if let focus, let row = entries.first(where: { $0.id == focus || $0.tool == focus }) {
            result["subscriptionFocus"] = row.panelID
            if firstRun { result["subscriptionFocusRequest"] = focusRequest }
        }
        if let pending { result["subscriptionPending"] = ["id": pending.id, "action": pending.action] }
        if let pluginOffer {
            let lines = pluginOffer.lines(ready: pluginTools(entries), language: language)
            if !lines.isEmpty { result["firstRunOffers"] = lines }
        }
        return result
    }

    /// #3761: once no tool on the page waits, the tools that are on this Mac and whose sign-in is allowed. As the page
    /// does, this counts neither a declared group nor a dismissed row.
    private func pluginTools(_ rows: [Row]) -> Set<String> {
        let listed = rows.filter { !$0.isDeclared && !$0.dismissed }
        if listed.contains(where: { $0.status == "waiting" && $0.quotaConsent != "none" }) { return [] }
        return Set(listed.filter { $0.detected && $0.quotaConsent == "allowed" }.map(\.tool))
    }

    func cancel() {
        if pending != nil { entry.controller.cancelConfirmation() }
        pending = nil
    }

    func factsChanged() {
        let controller = entry.controller
        pluginOffer?.observe()
        if let facts = controller.facts, acceptedFacts != controller.acceptedFactsCallbackToken {
            acceptedFacts = controller.acceptedFactsCallbackToken
            for (id, notice) in notices { resolve(id, notice, facts: facts) }
        }
        if !controller.isMutationServiceReady {
            for notice in notices.values where notice.state == .checking {
                notice.state = .unchecked
                speak(notice)
            }
        }
        for notice in notices.values where notice.state == .unchecked {
            if !controller.isMutationServiceReady { notice.retryWhenReady = true }
            else if notice.retryWhenReady && controller.canInspect {
                notice.retryWhenReady = false
                check(notice)
            }
        }
        if let pending {
            if case .confirmation(let value) = entry.controller.phase, value.id == pending.confirmation {} else { self.pending = nil }
        }
        refresh?()
    }

    private func speak(_ notice: PermissionNotice) {
        guard let window = notice.window else { return }
        announce(window, notice.name + text(". ", "。") + notice.message.value(language))
    }

    private func resolve(_ id: String, _ notice: PermissionNotice, facts: WireConsentFacts) {
        // A readback during the marker save predates Forget.
        if notice.removing && notice.factsAtDispatch == nil { return }
        let removal = self.removal(for: notice.tool)
        if notice.applied(to: facts, removal: removal) {
            notices[id] = nil
        } else {
            let state: PermissionNotice.State = notice.removing && removal == .cleanupPending ? .cleanupPending : .failed
            guard notice.state != state else { return }
            notice.state = state
            speak(notice)
        }
    }

    private func check(_ notice: PermissionNotice) {
        let controller = entry.controller
        guard controller.canInspect else {
            notice.state = .unchecked
            notice.retryWhenReady = !controller.isMutationServiceReady
            speak(notice)
            return
        }
        notice.state = .checking
        speak(notice)
        Task { [weak self] in
            await controller.inspectConsent()
            guard let self, notice.state == .checking, self.notices.values.contains(where: { $0 === notice }) else { return }
            // A completed request without an accepted readback cannot settle the permission.
            notice.state = .unchecked
            notice.retryWhenReady = !controller.isMutationServiceReady
            self.speak(notice)
            self.refresh?()
        }
    }

    private func markedRemoved(_ tool: String) -> Bool {
        editor.snapshot?.preferences.te.removedSubscriptions?.contains(tool) == true
    }

    private func submit(_ confirmation: ScopeConsentConfirmation, notice: PermissionNotice) async -> ScopeConsentAttempt {
        let controller = entry.controller
        let tool = notice.tool
        let wasRemoved = markedRemoved(tool)
        // Save the user's choice before dispatch. Only engine facts determine permission.
        do {
            if notice.removing {
                try await editor.commit(TESurfaceEdit.removedSubscription(tool, true))
            } else if wasRemoved {
                try await editor.commit(TESurfaceEdit.removedSubscription(tool, false))
            }
        } catch { return .notSent }
        notice.factsAtDispatch = controller.acceptedFactsCallbackToken
        let attempt = await controller.confirm(confirmation.id)
        // A refused press leaves the mark as it was: a removal adds none, adding again keeps it (#4078).
        if notice.removing != wasRemoved, attempt == .notSent || attempt == .rejected {
            _ = try? await editor.commit(TESurfaceEdit.removedSubscription(tool, wasRemoved))
        }
        return attempt
    }

    func confirm(_ id: UUID, rowID: String, window: NSWindow, canSend: Bool = true) async {
        let controller = entry.controller
        guard let row = rows().first(where: { $0.id == rowID }),
              case .confirmation(let confirmation) = controller.phase, confirmation.id == id else { return }
        defer { controller.cancelConfirmation(id: id); refresh?() }
        let notice = PermissionNotice(intent: confirmation.intent, row: row, window: window)
        // A stopped tool already has denied facts. Keep it listed until the removal's readback.
        if notice.removing { notices[row.id] = notice }
        let attempt = canSend ? await submit(confirmation, notice: notice) : .notSent
        if attempt == .sent, controller.facts != nil {
            guard case .outcomeUnknown = controller.notice else { return }
        }
        notices[row.id] = notice
        if attempt != .sent {
            notice.state = .failed
            speak(notice)
        } else if let facts = controller.facts, notice.factsAtDispatch != controller.acceptedFactsCallbackToken {
            resolve(row.id, notice, facts: facts)
        } else { check(notice) }
    }

    func perform(tool id: String, action: String, window: NSWindow, nativeSettings: Bool = false) {
        guard let row = rows().first(where: { $0.id == id }), !row.isDeclared else { return }
        let tool = row.tool
        let controller = entry.controller
        if action == "confirm" || action.hasPrefix("confirm-") {
            guard let pending, pending.id == id, row.actions.contains(pending.action) else { return }
            let expected = pending.action == "revoke" ? "confirm" : "confirm-" + pending.action
            guard action == expected else { return }
            self.pending = nil
            Task { [weak window] in
                guard let window else { controller.cancelConfirmation(id: pending.confirmation); return }
                await self.confirm(pending.confirmation, rowID: row.id, window: window, canSend: window.isKeyWindow)
            }
            return
        }
        // A press that arrives when no grant can be sent any more still gets an answer on its row.
        let actions = nativeSettings ? row.settingsActions : row.actions
        guard actions.contains(action) || firstRun && !controller.canMutate && action == "allow" && row.status == "waiting" else { return }
        guard firstRun || action == "paths" || (!scopes(tool).contains(where: \.cleanupPending) &&
              !notices.values.contains(where: { $0.tool == tool && $0.state != .failed })) else { return }
        notices[id] = nil
        cancel()
        switch action {
        case "alias": editAlias(row, window: window)
        case "dismiss":
            if row.canChangeVisibility { setVisibility(false, row: row, window: window) }
            else { setDismissed(true, row: row, window: window) }
        case "restore":
            if row.hidden { setVisibility(true, row: row, window: window) }
            else { setDismissed(false, row: row, window: window) }
        case "allow" where firstRun:
            // The reader or its proposed path can change before the task runs. Only Retry follows a replacement.
            let factsAtPress = controller.acceptedFactsCallbackToken
            let pathAtPress = controller.quotaConsentScope(forTool: tool)?.scope
            Task {
                let wasRemoved = self.markedRemoved(tool)
                let attempt = await controller.allowQuota(forTool: tool) {
                    guard let pathAtPress, controller.acceptedFactsCallbackToken == factsAtPress,
                          controller.quotaConsentScope(forTool: tool)?.scope == pathAtPress else {
                        throw ScopeConsentCommandFailure.intentMismatch
                    }
                    if self.markedRemoved(tool) { try await self.editor.commit(TESurfaceEdit.removedSubscription(tool, false)) }
                }
                if wasRemoved, attempt != .sent { _ = try? await self.editor.commit(TESurfaceEdit.removedSubscription(tool, true)) }
                self.refresh?()
            }
        case "allow":
            let eligible = Set(controller.deckQuotaSources(forTool: tool))
            guard !eligible.isEmpty else {
                entry.view.setPathDetailsExpanded(true)
                return
            }
            guard window.attachedSheet == nil,
                  let confirmation = controller.requestDeckQuota(forTool: tool, disclosedSources: eligible) else { return }
            let prompt = NSAlert()
            prompt.icon = NSApplication.shared.applicationIconImage
            prompt.messageText = text("Allow ModelPlan to read \(row.name) quota?", "允许读取 \(row.name) 的额度？")
            let sources = eligible.sorted().map { source in
                let location = quotaSourceLabel(source, for: tool)
                guard language == .english else { return location }
                switch source {
                case "runtime": return "Local runtime interface · " + location
                case "status": return "The tool’s status-line readings · " + location
                default: return location
                }
            }
            let locations = sources.joined(separator: " · ")
            prompt.informativeText = text(
                "ModelPlan found \(row.name) sign-in on this Mac.\n\nReads: \(locations)\nKeeps: quota windows, remaining amounts and reset times with identifying details removed\nNever: uploads data or changes \(row.name) settings",
                "刚在这台 Mac 上找到 \(row.name) 的登录。\n\n要读：\(locations)\n保存：窗口、余量、重置时间，去掉身份信息\n不做：不上传，不改 \(row.name) 的设置")
            prompt.addButton(withTitle: text("Allow Reading", "允许读取"))
            prompt.addButton(withTitle: text("Later", "以后再说")).keyEquivalent = "\u{1b}"
            prompt.beginSheetModal(for: window) { [weak self, weak window] reply in
                Task { @MainActor in
                    defer { controller.cancelConfirmation(id: confirmation.id) }
                    guard reply == .alertFirstButtonReturn, let self, let window, window.isVisible else { return }
                    await self.confirm(confirmation.id, rowID: row.id, window: window)
                }
            }
        case "key-consent":
            if let confirmation = controller.requestAPIKey(forTool: tool) {
                pending = .init(id: id, action: action, confirmation: confirmation.id)
            }
        case "store-consent", "store-decline":
            if let confirmation = controller.requestOpenCodeStoredKey(forTool: tool, allow: action == "store-consent") {
                pending = .init(id: id, action: action, confirmation: confirmation.id)
            }
        case "add-history":
            if let confirmation = controller.requestToolChoice(tool, on: true) {
                pending = .init(id: id, action: action, confirmation: confirmation.id)
            }
        case "history":
            if let confirmation = controller.requestAllowHistory(forTool: tool) {
                pending = .init(id: id, action: action, confirmation: confirmation.id)
            }
        case "revoke":
            let confirmation = controller.requestToolRevoke(tool)
            if let confirmation { pending = .init(id: id, action: action, confirmation: confirmation.id) }
        case "paths":
            entry.view.setPathDetailsExpanded(true)
        case "remove":
            // Every consent scope of the tool goes in one confirmation; the sheet below is the only way to confirm it.
            guard window.attachedSheet == nil,
                  let confirmation = controller.requestRemoval(forTool: tool) else { return }
            let hasHistory = Self.hasLocalHistory(scopes(tool))
            let alert = Self.removalAlert(name: row.name, language: language, hasLocalHistory: hasHistory, canHide: row.canChangeVisibility)
            alert.beginSheetModal(for: window) { [weak self, weak window] reply in
                Task { @MainActor in
                    defer { controller.cancelConfirmation(id: confirmation.id) }
                    guard let self, let window, window.isVisible else { return }
                    if reply == .alertFirstButtonReturn {
                        await self.confirm(confirmation.id, rowID: row.id, window: window)
                    } else if reply == .alertSecondButtonReturn {
                        self.setVisibility(false, row: row, window: window)
                    }
                    self.refresh?()
                }
            }
        case "key":
            guard let provider = ReaderKeyProvider(rawValue: tool), let backend = entry.readerKeys else { return }
            guard row.keyUnconfirmed || backend.leavesSaveUnconfirmed(provider) else {
                showKeyStep(provider, backend: backend, refused: row.keyRefused, window: window); break
            }
            // #4292: the engine's record may decide the pair by now, so it is compared again before a sheet opens.
            Task { @MainActor [weak self, weak window] in
                let status = await backend.status(provider)
                guard let self, let window, self.entry.readerKeys === backend, window.isVisible, window.attachedSheet == nil else { return }
                if status.saveUnconfirmed { self.showUnconfirmedKey(provider, backend: backend, window: window) }
                else { self.showKeyStep(provider, backend: backend, refused: status.refused, window: window) }
                self.refresh?()
            }
        case "permissions":
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") { openPermissions(url) }
        case "retry": controller.onRetryTool?(tool)
        case "update": checkForUpdates?()
        default: break
        }
        refresh?()
    }

    /// The removal sheet: no default button, so Return never confirms it; Esc cancels; Hide Instead is the way back.
    static func removalAlert(name: String, language: SettingsLanguage, hasLocalHistory: Bool, canHide: Bool = true) -> NSAlert {
        let t = { (en: String, zh: String) in SettingsText(en, zh).value(language) }
        let alert = NSAlert()
        alert.icon = NSApplication.shared.applicationIconImage
        alert.messageText = t("Remove \(name)?", "移除 \(name)？")
        // #3621: a tool with no local usage history is not promised that any is kept.
        let effect = hasLocalHistory
            ? t("This stops all reading, deletes its quota records on this Mac and keeps its local usage history.",
                "停止所有读取，删除它在这台 Mac 上的额度记录，保留本地用量历史。")
            : t("This stops all reading and deletes its quota records on this Mac.", "停止所有读取，删除它在这台 Mac 上的额度记录。")
        alert.informativeText = effect + t(
            " You can reconnect it from Subscriptions › Add… later.\n\nHide Instead removes it from the Deck and Quota Bar, pauses reading, and keeps its reading permission and records.",
            "以后可以在 订阅 › 接入… 里重新接入。\n\n改成隐藏会从完整面板和额度条隐藏这项订阅、暂停读取，并保留读取同意和记录。")
        alert.addButton(withTitle: t("Remove", "移除")).keyEquivalent = ""
        let hide = alert.addButton(withTitle: t("Hide Instead", "改成隐藏"))
        hide.keyEquivalent = ""
        hide.isEnabled = canHide
        alert.addButton(withTitle: t("Cancel", "取消")).keyEquivalent = "\u{1b}"
        alert.window.defaultButtonCell = nil
        return alert
    }

    private func setVisibility(_ visible: Bool, row: Row, window: NSWindow) {
        guard row.canChangeVisibility else { return }
        saveVisibility(window: window) { editor in
            _ = try await editor.commit(SettingsB21Edit.visible(row.id, visible))
        }
    }

    private func setDismissed(_ dismissed: Bool, row: Row, window: NSWindow) {
        saveVisibility(window: window) { editor in
            _ = try await editor.commit(TESurfaceEdit.dismissSubscription(row.dismissalKey, dismissed))
        }
    }

    private func saveVisibility(window: NSWindow, edit: @escaping @MainActor (SettingsEditor) async throws -> Void) {
        Task { [weak self, weak window] in
            guard let self, let window, window.isVisible else { return }
            do {
                try await edit(self.editor)
                self.refresh?()
            } catch {
                guard window.isKeyWindow, window.attachedSheet == nil else { return }
                let alert = NSAlert()
                alert.messageText = self.text("Could not save subscription visibility.", "无法保存订阅显示设置。")
                _ = await alert.beginSheetModal(for: window)
            }
        }
    }

    /// What a key step did, or why it did nothing.
    static func keyResultAlert(_ message: SettingsText, language: SettingsLanguage) -> NSAlert {
        let result = NSAlert()
        result.messageText = message.value(language)
        return result
    }
    private func showResult(of key: ReaderKeyEntry, window: NSWindow?) async {
        guard let message = key.message, let window, window.isVisible else { return }
        _ = await Self.keyResultAlert(message, language: language).beginSheetModal(for: window)
    }

    private func showKeyStep(_ provider: ReaderKeyProvider, backend: any ReaderKeyBackend, refused: Bool, window: NSWindow) {
        if backend.offersFoundKey(provider) { showFoundKey(provider, backend: backend, window: window) }
        else { showKeyEntry(provider, backend: backend, refused: refused, window: window) }
    }

    /// #4292: two keys wait and neither is used. Only removing both goes on from here, so nothing asks for another
    /// key, and no button is the default: Return must not delete them.
    static func unconfirmedKeyAlert(_ provider: ReaderKeyProvider, language: SettingsLanguage) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = provider.title.value(language)
        alert.informativeText = ReaderKeyStatus.unconfirmedLine.value(language)
        alert.addButton(withTitle: SettingsText("Remove", "移除").value(language)).keyEquivalent = ""
        alert.addButton(withTitle: SettingsText("Cancel", "取消").value(language)).keyEquivalent = "\u{1b}"
        alert.window.defaultButtonCell = nil
        return alert
    }
    private func showUnconfirmedKey(_ provider: ReaderKeyProvider, backend: any ReaderKeyBackend, window: NSWindow) {
        Self.unconfirmedKeyAlert(provider, language: language).beginSheetModal(for: window) { [weak self, weak window] reply in
            guard reply == .alertFirstButtonReturn else { return }
            Task { @MainActor in
                guard let self, self.entry.readerKeys === backend, window?.isVisible == true else { return }
                let key = ReaderKeyEntry(provider: provider, backend: backend)
                await key.load()
                // Only the pair the sheet was about: a key that was confirmed since is left alone.
                if key.status.saveUnconfirmed { await key.remove() }
                await self.showResult(of: key, window: window)
                self.refresh?()
            }
        }
    }

    /// P2-54: a save ended between the Keychain and the engine's record. The user decides about the key it left.
    /// `picked`: the site chosen for the paste that left it (#4269).
    private func showFoundKey(_ provider: ReaderKeyProvider, backend: any ReaderKeyBackend, window: NSWindow,
                              picked: ReaderKeyRegion? = nil) {
        guard window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = provider.title.value(language)
        alert.informativeText = ReaderKeyStatus.foundLine.value(language)
        let region = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 280, height: 26), pullsDown: false)
        if provider.hasRegion {
            region.addItems(withTitles: ReaderKeyRegion.allCases.map { $0.title.value(language) })
            if let picked, let index = ReaderKeyRegion.allCases.firstIndex(of: picked) { region.selectItem(at: index) }
            alert.accessoryView = region
        }
        alert.addButton(withTitle: text("Use this key", "使用这个密钥"))
        alert.addButton(withTitle: text("Remove", "移除")).keyEquivalent = ""
        alert.addButton(withTitle: text("Cancel", "取消")).keyEquivalent = "\u{1b}"
        alert.beginSheetModal(for: window) { [weak self, weak window] reply in
            guard reply == .alertFirstButtonReturn || reply == .alertSecondButtonReturn else { return }
            Task { @MainActor in
                guard let self, self.entry.readerKeys === backend, window?.isVisible == true else { return }
                let key = ReaderKeyEntry(provider: provider, backend: backend)
                await key.load()
                if provider.hasRegion, ReaderKeyRegion.allCases.indices.contains(region.indexOfSelectedItem) {
                    key.region = ReaderKeyRegion.allCases[region.indexOfSelectedItem]
                }
                // Only the key that was offered: one that was recorded in the meantime is left alone.
                if key.status.foundInKeychain {
                    if reply == .alertFirstButtonReturn { await key.useFound() } else { await key.remove() }
                }
                await self.showResult(of: key, window: window)
                self.refresh?()
            }
        }
    }

    private func storageDescription(_ keychain: Bool) -> String {
        keychain ? text("The API key is kept in the macOS Keychain and used only for quota", "密钥存在 macOS 钥匙串，只用来问额度")
            : text("The API key is kept in a restricted local file and used only for quota", "密钥存于本机受限文件，只用来问额度")
    }

    /// What is wrong with the saved key: the provider refused it, or the entry holds no usable key (#4291).
    private func keyProblem(_ tool: String) -> String {
        let unusable = ReaderKeyProvider(rawValue: tool).map { entry.readerKeys?.savedKeyUnusable($0) == true } ?? false
        return ReaderKeyStatus.problemLine(unusable: unusable).value(language)
    }

    /// `refused` (#2986): the saved key does not work, so the sheet says so and offers Replace and Remove.
    private func showKeyEntry(_ provider: ReaderKeyProvider, backend: any ReaderKeyBackend, refused: Bool, window: NSWindow) {
        let alert = NSAlert()
        alert.messageText = provider.title.value(language)
        let reason = refused ? keyProblem(provider.rawValue) : provider.help.value(language)
        alert.informativeText = reason + "\n\n" + storageDescription(backend.savesInKeychain)
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.frame = NSRect(x: 0, y: 0, width: 280, height: provider.hasRegion ? 54 : 24)
        let field = NSSecureTextField()
        field.placeholderString = text("API key", "API 密钥")
        field.widthAnchor.constraint(equalToConstant: 280).isActive = true
        stack.addArrangedSubview(field)
        let region = NSPopUpButton(frame: .zero, pullsDown: false)
        if provider.hasRegion {
            region.addItems(withTitles: ReaderKeyRegion.allCases.map { $0.title.value(language) })
            stack.addArrangedSubview(region)
        }
        alert.accessoryView = stack
        alert.addButton(withTitle: refused ? text("Replace", "更换") : text("Test and add", "测试并接入"))
        if refused { alert.addButton(withTitle: text("Remove", "移除")).keyEquivalent = "" }
        alert.addButton(withTitle: text("Cancel", "取消")).keyEquivalent = "\u{1b}"
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { [weak self, weak window] reply in
            let typed = field.stringValue
            field.stringValue = ""
            if refused, reply == .alertSecondButtonReturn {
                Task { @MainActor in
                    guard let self, self.entry.readerKeys === backend, window?.isVisible == true else { return }
                    let key = ReaderKeyEntry(provider: provider, backend: backend)
                    await key.load()
                    if key.status.saveUnconfirmed, let window, window.isVisible {
                        // Two keys wait now, and this sheet spoke of one.
                        self.showUnconfirmedKey(provider, backend: backend, window: window)
                        self.refresh?()
                        return
                    }
                    // Only the key the sheet was about: one that works again is left alone.
                    if key.status.refused && !key.status.saveUnconfirmed { await key.remove() }
                    await self.showResult(of: key, window: window)
                    self.refresh?()
                }
                return
            }
            guard reply == .alertFirstButtonReturn, let self,
                  self.entry.readerKeys === backend, window?.isVisible == true,
                  !typed.isEmpty, typed.utf8.count <= 2048 else { return }
            Task { @MainActor in
                guard self.entry.readerKeys === backend, window?.isVisible == true else { return }
                let key = ReaderKeyEntry(provider: provider, backend: backend)
                if provider.hasRegion, ReaderKeyRegion.allCases.indices.contains(region.indexOfSelectedItem) {
                    key.region = ReaderKeyRegion.allCases[region.indexOfSelectedItem]
                }
                key.setTyped(typed)
                if key.canSave { await key.save() }
                let message = key.message
                key.dismiss()
                if let window, window.isVisible {
                    if let message {
                        _ = await Self.keyResultAlert(message, language: self.language).beginSheetModal(for: window)
                    } else if key.status.foundInKeychain {
                        // #4269: the pasted key is there and not in use. Its own step says that and offers both buttons.
                        self.showFoundKey(provider, backend: backend, window: window, picked: key.region)
                    }
                }
                self.refresh?()
            }
        }
    }
}
