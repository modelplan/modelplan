// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanWire

public struct ScopeConsentConfirmation: Sendable, Equatable {
    public let id: UUID
    public let intent: ScopeConsentIntent
}
public enum ScopeConsentPhase: Sendable {
    case idle, confirmation(ScopeConsentConfirmation), sending, waitingForFacts
}
public enum ScopePluginPhase: Sendable {
    case idle, confirmation(id: UUID, tool: WirePluginTool), sending, unverified, result(WirePluginInstallStatus)
}
public enum ScopeConsentNotice: Sendable { case none, outcomeUnknown, committedAwaitingFacts, requestFailed, checking, waitingForFacts, cleanupPending }
/// What one confirmed grant attempt did, whatever the UI shows afterwards (a privacy clear can reset
/// the notice while the request is in flight). `sent` covers committed and unknown outcomes.
public enum ScopeConsentAttempt: Sendable, Equatable { case notSent, rejected, sent }
/// Why a detected tool cannot be read, from the engine's accepted rows (G3-38, D52).
public enum ScopeToolBlock: Sendable, Equatable { case notSignedIn, unsupportedLogin }
/// D369: ZCode's QR-code / OAuth sign-in scope.
enum ZCodeSavedLogin { static let scope = "zai.account_usage.saved_login" }
/// D529: the OpenCode Go key OpenCode saved in its own credential store, read only after its own consent.
enum OpenCodeStoredKey { static let scope = "opencodego.account_usage.opencode_store" }
/// b9-owner-105 (owner 2026-12-04, revising D35): reading Codex's saved sign-in is its own opt-in extension of the
/// Codex runtime scope; an older runtime-only allow never covers it (macrev2-1493-1).
enum CodexSavedLogin {
    static let scope = "codex.account_usage.saved_login"
    /// Shown verbatim in both languages: the file read and the only host the sign-in is sent to.
    static let authFile = "~/.codex/auth.json", host = "chatgpt.com"
}
/// G3-45: one detected tool on the first-run page. Built from accepted facts only.
public struct FirstRunTool: Sendable, Equatable {
    public let tool: String
    /// Every standard (non-browser) path of this tool that the engine knows and can change.
    public let scopes: [String]
    public let routes: [RowsRoute]
    public let block: ScopeToolBlock?
    /// D61: a path of this tool can show a macOS Keychain prompt (the engine's access class,
    /// sent as a Keychain choice on the scope), so it is read only after Done and only if ticked.
    public let promptsKeychain: Bool
    /// False only for a supported tool this Mac does not have (Settings lists it with the reason; first run does not).
    public var detected: Bool = true
    /// G3-105: the engine's row says the tool's account key is missing (OpenCode is installed, but no
    /// OpenCode Go key is set). Its local history can still be read, so this is not a block.
    public var keyMissing: Bool = false
    public var canRead: Bool { detected && block == nil && !scopes.isEmpty }
}
/// Issue #2984: a tool whose first-run choice the engine did not save, with the engine's fixed reason code.
public struct FirstRunRefusal: Sendable, Equatable {
    public let tool: String, reason: String
    /// A path of the tool was on by default when Done was pressed. The refusal leaves that as it was.
    public var onByDefault = false
}
/// D61: one quota window of a tool as the first-run page reads it out.
public enum FirstRunReadingKind: Sendable, Equatable { case fiveHour, weekly }
public struct FirstRunReading: Sendable, Equatable {
    public let kind: FirstRunReadingKind
    /// Whole percent left, 0...100.
    public let percent: Int
    public init(kind: FirstRunReadingKind, percent: Int) { self.kind = kind; self.percent = percent }
}
/// Transient UI choices over already-accepted facts. No persistence or protocol acceptance logic.
@MainActor public final class ScopeConsentController {
    public private(set) var facts: WireConsentFacts?
    /// True from a privacy clear that dropped accepted facts until replacement facts arrive. First-run
    /// Done must not complete in that window: the user's choices were discarded and never sent.
    public private(set) var factsClearedSinceAccepted = false
    public private(set) var rowsSummary: RowsRowsSummary?
    public private(set) var selectedIDs = Set<String>()
    public private(set) var phase: ScopeConsentPhase = .idle
    public private(set) var notice: ScopeConsentNotice = .none
    public private(set) var diagnosticsSummary: String?
    public private(set) var diagnosticsPresentation:SettingsText?
    private let copyReport: (@MainActor (String) throws -> Void)?
    private var diagnosticsToken: UUID?
    private var inspectionToken: UUID?
    public private(set) var pluginPhase: ScopePluginPhase = .idle
    private var pluginToken: UUID?
    private var expectedPluginTool: WirePluginTool?
    private var completedPluginRequestID: WireRequestID?
    private var pendingPluginResults: [(WireRequestID, WirePluginInstallStatus)] = []
    private let commands: any ScopeConsentCommands
    // A UI request token only; never a protocol session, epoch or generation fence.
    private var lastIntentRequestID: String?
    private var activeRequestToken: UUID?
    /// Changes only for an accepted consent readback, including one with identical permissions.
    public private(set) var acceptedFactsCallbackToken = UUID()
    private var visibleDraftBasisToken = UUID()
    private var firstRunExplicitSelection=false
    /// G3-45: the user's own first-run changes; untouched tools follow their default.
    private var firstRunToolChoices: [String: Bool] = [:]
    /// G3-155: the user's own ticks of a tool's separate opt-in path; absent means off.
    private var firstRunOptInChoices: [String: Bool] = [:]
    /// HIST-IMP-03: the request ID of the first-run Done grant, until its receipt arrives.
    private var firstRunGrantRequestID: String?
    /// #2984: what the last first-run Done could not save, for the page's message.
    public private(set) var firstRunRefusals: [FirstRunRefusal] = []
    /// Every tool a first-run Done could not save. Such a tool is shown unticked until the user ticks it again; nothing
    /// is sent for it before that. A privacy clear keeps it: it comes with every committed grant.
    private var firstRunRefusedTools = Set<String>()
    /// The answers that the first-run Done in flight took: the ticks on the page and what each tool was sent as.
    private struct FirstRunDraft { var tools: [String: Bool], optIns: [String: Bool], keychainLater: Bool, sent: [String: Bool], onByDefault: Set<String> }
    private var firstRunSentDraft: FirstRunDraft?
    /// Set when a Done was answered with a refusal, whether or not it saved anything: the page stays open and the next Done
    /// can finish setup. From then on a privacy clear, which every committed grant brings, keeps the user's answers.
    private var firstRunAnsweredWithRefusal = false
    /// The choices saved by a Done that was answered with a refusal, until the user changes one. The next Done does not send
    /// them again and does not undo them; a decision made elsewhere since then stands.
    private var firstRunSavedChoices: [String: Bool] = [:]
    /// Whether that Done saved the other choices.
    public private(set) var firstRunSavedOthers = false
    /// The grant whose receipt says that nothing was saved.
    private var uncommittedRequestID: String?
    private var rowCodes: [String: RowsCode] = [:]
    private var rowCauses: [String: ReaderCauseEntry] = [:]
    private var rowStates: [String: RowsState] = [:]
    /// #3001: how the last read of a paused tool ended.
    private var rowLastCauses: [String: RowsCode] = [:]
    private var rowReadings: [String: [FirstRunReading]] = [:]
    /// #2991: the engine's local usage state per tool; no entry for a tool whose figures come from the history ledgers.
    private var rowLocalUsage: [String: String] = [:]
    /// #3344: the last reading's tools that failed before any account exists and that the engine may read.
    private var failedWithoutAccount: [String] = []
    /// Those tools while the permissions are not checked yet: `settingsTools` is empty then, and a "Retry" still shows.
    public var uncheckedFailedTools: [String] { facts == nil ? failedWithoutAccount : [] }
    /// #3344: the tools whose press the app still holds. Their rows stay, also with no permissions or readings.
    public var heldRetryTools: [String] { retryNotices.filter { $0.value.notice.isHeld }.keys.sorted() }
    /// A result can arrive before the refresh reply reaches the row.
    private var lastQuotaAttempt: [String: Date] = [:]
    /// The display limit is local to the reply. A scheduled retry names its own deadline instead.
    private struct RetryAnswer: Equatable {
        let notice: RetryNotice
        let expires: Date?
    }
    private var retryNotices: [String: RetryAnswer] = [:]
    private var observers: [UUID: @MainActor () -> Void] = [:]
    /// Owner 11-12 (first run v1): the scan the page shows while the reader starts and reads. The clock is
    /// injectable so tests move time without waiting.
    public var clock: @MainActor () -> Date = { Date() }
    fileprivate var firstRunPresence: [String]?
    fileprivate var firstRunDraftStartedAt: Date?
    fileprivate var firstRunEngineReadyAt: Date?
    fileprivate var firstRunEngineFailedFlag = false
    /// The page's "Try again" for a reader that did not start; the app wires it to the lifecycle retry.
    public var onRetryEngine: (@MainActor () -> Void)?
    /// "Look again" on the empty page: the host runs the local presence check once more.
    public var onLookAgain: (@MainActor () -> Void)?
    /// "Try again" on one row that did not answer in time: the host asks the reader to read that tool.
    public var onRetryTool: (@MainActor (String) -> Void)?
    fileprivate var firstRunToolRetryAt: [String: Date] = [:]
    public init(commands: any ScopeConsentCommands, copyReport: (@MainActor (String) throws -> Void)? = nil) {
        self.commands = commands; self.copyReport = copyReport
    }
    /// Presentation policy only; no grant, persistence, inspection or assumed restore.
    public func beginFirstRunDraft() -> Bool {
        guard case .idle=phase else { return false }
        firstRunExplicitSelection=true;selectedIDs=[];firstRunToolChoices=[:];firstRunOptInChoices=[:];firstRunRefusals=[];firstRunRefusedTools=[];forgetFirstRunSave();firstRunDraftStartedAt = clock();changed();return true
    }
    public func endFirstRunDraft() { firstRunExplicitSelection=false; forgetFirstRunSave() }
    private func forgetFirstRunSave() { firstRunSentDraft = nil; firstRunAnsweredWithRefusal = false; firstRunSavedChoices = [:] }
    public var canRequestPlugin: Bool { commands.isReady && pluginToken == nil }
    public func requestPluginInstall(_ tool: WirePluginTool) {
        guard canRequestPlugin, tool.isKnown else { return }
        expectedPluginTool = tool; completedPluginRequestID = nil; pendingPluginResults = []
        pluginPhase = .confirmation(id: UUID(), tool: tool); changed()
    }
    public func confirmPluginInstall(_ id: UUID) async {
        guard case .confirmation(let current, let tool) = pluginPhase, current == id,
              canRequestPlugin, !Task.isCancelled else { return }
        let token = UUID(); pluginToken = token; pluginPhase = .sending; changed()
        guard pluginToken == token, !Task.isCancelled else { return }
        do {
            let completion = try await commands.pluginInstall(try .init(tool: tool))
            guard pluginToken == token else { return }
            pluginToken = nil; completedPluginRequestID = completion.requestID
            if let match = pendingPluginResults.first(where: { $0.0 == completion.requestID }) {
                pluginPhase = .result(match.1)
            } else { pluginPhase = .unverified }
            pendingPluginResults = []; changed()
        } catch {
            guard pluginToken == token else { return }
            pluginToken = nil; expectedPluginTool = nil; completedPluginRequestID = nil
            pendingPluginResults = []; pluginPhase = .unverified; changed()
        }
    }
    /// Only call with the native store's accepted typed result; completion supplies correlation only.
    public func receiveAcceptedPluginResult(requestID: WireRequestID, result: WirePluginInstallResult) {
        guard result.tool == expectedPluginTool else { return }
        if let completedPluginRequestID {
            guard requestID == completedPluginRequestID else { return }
            pluginPhase = .result(result.status); changed()
        } else if pluginToken != nil, pendingPluginResults.count < 16 {
            pendingPluginResults.append((requestID, result.status))
        }
    }
    public func cancelPluginConfirmation() {
        guard case .confirmation = pluginPhase else { return }
        pluginPhase = .idle; expectedPluginTool = nil; completedPluginRequestID = nil; pendingPluginResults = []; changed()
    }
    public func cancelConfirmation(id: UUID? = nil) {
        guard case .confirmation(let value) = phase, id == nil || value.id == id else { return }
        phase = .idle; changed()
    }
    public var canCopyDiagnostics: Bool { diagnosticsSummary != nil && copyReport != nil }
    public var canRequestDiagnostics: Bool { commands.isReady && diagnosticsToken == nil }
    public func copyDiagnostics() {
        guard let diagnosticsSummary, let copyReport else { return }
        do { try copyReport(diagnosticsSummary) } catch { notice = .requestFailed; changed() }
    }
    public var canRequestAllow: Bool { canMutate && selectedIDs.contains { canChoose($0) } }
    public var isMutationServiceReady: Bool { commands.canMutate }
    public var canMutate: Bool {
        guard commands.canMutate, facts != nil else { return false }
        switch phase { case .sending, .waitingForFacts: return false; default: return true }
    }
    public var canInspect: Bool { commands.isReady && inspectionToken == nil && activeRequestToken == nil }
    private var claudeRowState: RowsState?, keychainLater = false
    /// G3-67: the engine's own consent per tool row, from the accepted rows; nil until the first rows are accepted.
    private var rowConsent: [String: RowsConsent]?
    public func canChoose(_ id: String) -> Bool {
        guard canMutate, let scope = facts?.scopes.first(where: { $0.scope == id }) else { return false }
        return scope.route.isKnown && scope.route != .knownUnknown && scope.detected && !scope.retired && scope.disabledReason == nil && scope.state != .allowed && !scope.cleanupPending
    }
    @discardableResult public func requestRevoke(_ id: String) -> ScopeConsentConfirmation? {
        requestTightening(id, mutation: .revoke(scope: id))
    }
    @discardableResult public func requestForget(_ id: String) -> ScopeConsentConfirmation? {
        requestForget(scopes: [id])
    }

    @discardableResult public func requestForget(scopes: [String]) -> ScopeConsentConfirmation? {
        requestCleanup(scopes: scopes, mutation: .forget(scopes: scopes))
    }

    @discardableResult public func requestRemoval(forTool tool: String) -> ScopeConsentConfirmation? {
        let scopes = facts?.scopes.filter { $0.tool == tool }.map(\.scope) ?? []
        return requestCleanup(scopes: scopes, mutation: .remove(scopes: scopes))
    }

    private func requestCleanup(scopes: [String], mutation: ScopeConsentMutation) -> ScopeConsentConfirmation? {
        guard canMutate, !scopes.isEmpty, Set(scopes).count == scopes.count, let facts else { return nil }
        let accepted = facts.scopes.filter { scopes.contains($0.scope) }
        guard accepted.count == scopes.count, Set(accepted.map(\.tool)).count == 1 else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: mutation))
        phase = .confirmation(value); changed(); return value
    }

    private func requestTightening(_ id: String, mutation: ScopeConsentMutation) -> ScopeConsentConfirmation? {
        // Detection and reader availability cannot hide revocation of a saved scope.
        guard canMutate, facts?.scopes.contains(where: { $0.scope == id }) == true else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: mutation))
        phase = .confirmation(value); changed(); return value
    }
    @discardableResult public func observe(_ body: @escaping @MainActor () -> Void) -> UUID {
        let id = UUID(); observers[id] = body; return id
    }
    public func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }
    private func changed() { for body in Array(observers.values) { body() } }
    /// Re-render connection readiness without treating it as a consent response.
    public func refreshAvailability() { changed() }
    /// Called only by the native accepted-event consumer, never by an RPC Task completion.
    public func receiveAcceptedFacts(_ value: WireConsentFacts) {
        acceptedFactsCallbackToken = UUID()
        let previous = facts
        let unchanged = sameVisibleFacts(previous, value)
        factsClearedSinceAccepted = false
        facts = value // Every value here was already accepted by M0; none is protocol-filtered here.
        if firstRunEngineReadyAt == nil { firstRunEngineReadyAt = clock() }
        firstRunEngineFailedFlag = false
        if !unchanged {
            visibleDraftBasisToken = UUID()
            selectedIDs.formIntersection(Set(value.scopes.map(\.scope)))
            for scope in value.scopes {
                if let old = previous?.scopes.first(where: { $0.scope == scope.scope }) {
                    if old.state != scope.state || old.keychain != scope.keychain || old.route != scope.route {
                        selectedIDs.remove(scope.scope)
                    }
                }
                // No pre-selection: Settings shows a path the engine does not read as unticked until the user ticks it,
                // and the first-run draft starts empty on purpose (G3-67).
            }
            if case .confirmation = phase { phase = .idle }
        }
        if case .waitingForFacts = phase { phase = .idle }
        notice = value.scopes.contains(where: \.cleanupPending) ? .cleanupPending : .none
        changed()
    }
    // Visible-draft equality only, not a canonicalizer, freshness test or protocol acceptance rule.
    private func sameVisibleFacts(_ old: WireConsentFacts?, _ new: WireConsentFacts) -> Bool {
        guard let old, old.consentTextVersion == new.consentTextVersion, old.scopes.count == new.scopes.count else { return false }
        let oldRoutes = old.readerRoutes ?? [], newRoutes = new.readerRoutes ?? []
        guard oldRoutes.count == newRoutes.count, zip(oldRoutes, newRoutes).allSatisfy({ a, b in
            a.route == b.route && a.scope == b.scope && a.consent == b.consent && a.presence == b.presence && a.admitted == b.admitted && a.reason == b.reason
        }) else { return false }
        return zip(old.scopes, new.scopes).allSatisfy { a, b in
            a.scope == b.scope && a.tool == b.tool && a.route == b.route && a.detected == b.detected &&
            a.retired == b.retired && a.state == b.state && a.defaultCheck == b.defaultCheck &&
            a.keychain == b.keychain && a.cleanupPending == b.cleanupPending && a.disabledReason == b.disabledReason
        }
    }
    /// Correlated feedback only. M0 already decided whether the receipt is historical.
    public func receiveAcceptedGrant(_ value: EngineGrantResult) {
        if !value.receipt.committed { uncommittedRequestID = value.receipt.requestId }
        // Before the fence below: a committed grant clears the private views ahead of its own receipt.
        if value.receipt.requestId == firstRunGrantRequestID { receiveFirstRunRefusals(value.receipt) }
        guard !value.supersededByLaterConsent, value.receipt.requestId == lastIntentRequestID else { return }
        switch value.receipt.code {
        case .cleanupPending: notice = .cleanupPending
        case .ok: notice = (value.receipt.cleanupPending?.isEmpty == false) ? .cleanupPending : .waitingForFacts
        case .staleGeneration, .staleConsentText, .rejected: notice = .requestFailed
        case .unknown: notice = .outcomeUnknown
        }
        // No receipt field is copied into facts, selected scopes or permission badges.
        changed()
    }
    private func receiveFirstRunRefusals(_ receipt: WireConsentReceipt) {
        let onByDefault = firstRunSentDraft?.onByDefault ?? []
        firstRunRefusals = (receipt.refused ?? []).map { FirstRunRefusal(tool: $0.tool, reason: $0.reason, onByDefault: onByDefault.contains($0.tool)) }
        firstRunSavedOthers = receipt.committed
        guard !firstRunRefusals.isEmpty else { return }
        firstRunRefusedTools.formUnion(firstRunRefusals.map(\.tool))
        keepFirstRunAnswers(saved: receipt.committed)
        for refusal in firstRunRefusals {
            firstRunToolChoices[refusal.tool] = nil
            firstRunOptInChoices = firstRunOptInChoices.filter { !$0.key.hasPrefix(refusal.tool + ".") }
            logSaveRefusal(DiagnosticsLog.safeID(refusal.reason) + " tool=" + DiagnosticsLog.safeID(refusal.tool))
        }
        changed()
    }
    /// The page stays open after a refusal, and a privacy clear may have dropped the user's answers. Puts them back: what
    /// was saved is remembered as saved, what was not saved or not sent (a tool that could not be read) stays the user's
    /// answer, and an answer given while the grant was in flight wins.
    private func keepFirstRunAnswers(saved: Bool) {
        guard let draft = firstRunSentDraft else { return }
        firstRunSentDraft = nil; firstRunAnsweredWithRefusal = true
        let newer = firstRunToolChoices.filter { draft.tools[$0.key] != $0.value }
        let newerOptIns = firstRunOptInChoices.filter { draft.optIns[$0.key] != $0.value }
        for (tool, chosen) in draft.sent where saved && !isFirstRunRefused(tool) && newer[tool] == nil { firstRunSavedChoices[tool] = chosen }
        firstRunToolChoices = draft.tools.filter { !saved || draft.sent[$0.key] == nil }.merging(newer) { _, new in new }
        firstRunOptInChoices = draft.optIns.filter { choice in !firstRunSavedChoices.keys.contains { choice.key.hasPrefix($0 + ".") } }
            .merging(newerOptIns) { _, new in new }
        keychainLater = keychainLater || draft.keychainLater
    }
    /// The engine did not save this tool's choice, and the user has not ticked it again since.
    public func isFirstRunRefused(_ tool: String) -> Bool { firstRunRefusedTools.contains(tool) }
    public func receiveAcceptedDiagnostics(_ value: WireDiagnostics) {
        // Final copy allow-list: numeric summary only. No raw errors, identifiers, versions or timestamps.
        let uptime = value.uptimeSeconds >= 0 ? String(value.uptimeSeconds) : "unavailable"
        diagnosticsSummary = "ModelPlan engine diagnostics\nScope count: \(value.scopes.count)\nUptime seconds: \(uptime)"
        diagnosticsPresentation = .init("Reading paths: \(value.scopes.count)\nRuntime (seconds): \(uptime)",
            "读取路径数量：\(value.scopes.count)\n运行时间（秒）：\(value.uptimeSeconds >= 0 ? uptime:"未知")")
        changed()
    }
    public func requestDiagnostics() async {
        guard canRequestDiagnostics, !Task.isCancelled else { return }
        let token = UUID(); diagnosticsToken = token; changed()
        guard diagnosticsToken == token, !Task.isCancelled else { return }
        do { _ = try await commands.diagnostics() }
        catch { if diagnosticsToken == token { notice = .requestFailed } }
        guard diagnosticsToken == token else { return }
        diagnosticsToken = nil; changed()
    }
    /// Counts accepted row snapshots (each is a new reading), so Settings can refresh what depends on one.
    public private(set) var rowsRevision = 0
    public func receiveAcceptedRows(_ value: WireRowsSnapshot) {
        rowsRevision &+= 1
        rowsSummary = value.projection.rowsSummary
        claudeRowState = value.projection.rows.first { $0.id == "claude" }?.state
        var consents: [String: RowsConsent] = [:]
        for row in value.projection.rows where row.kind == .tool { consents[row.id] = row.consent }
        rowConsent = consents
        let previousCodes = rowCodes
        rowCodes = Dictionary(value.projection.rows.map { ($0.id, $0.reason.code) }, uniquingKeysWith: { first, _ in first })
        rowCauses = Dictionary(value.projection.rows.map { row in
            (row.id, ReaderCauseEntry(reason: row.reason, nextStep: row.nextStep))
        }, uniquingKeysWith: { first, _ in first })
        let previousStates = rowStates
        rowStates = Dictionary(value.projection.rows.map { ($0.id, $0.state) }, uniquingKeysWith: { first, _ in first })
        rowLastCauses = Dictionary(value.projection.rows.compactMap { row in row.reason.lastCause.map { (row.id, $0) } }, uniquingKeysWith: { first, _ in first })
        rowLocalUsage = Dictionary(value.projection.rows.compactMap { row in row.localUsage.map { (row.id.lowercased(), $0) } }, uniquingKeysWith: { first, _ in first })
        var readings: [String: [FirstRunReading]] = [:]
        lastQuotaAttempt.removeAll()
        for row in value.projection.rows where row.kind == .tool {
            // A failed read can leave the observation and the row state unchanged.
            lastQuotaAttempt[row.id] = row.accounts.flatMap { [$0.observedAt, $0.lastFailure?.at] }
                .compactMap { $0.flatMap(RetryNotice.date) }.max()
            // The plan-wide windows the engine currently reads; the tightest one per period.
            var fiveHour: Double?, weekly: Double?
            for account in row.accounts where account.valueState == .current {
                for window in account.windows where window.current && window.modelScope == nil {
                    guard let left = window.remainingPercent else { continue }
                    switch window.role {
                    case .session: fiveHour = min(fiveHour ?? left, left)
                    case .weekly: weekly = min(weekly ?? left, left)
                    default: break
                    }
                }
            }
            var list: [FirstRunReading] = []
            if let fiveHour { list.append(.init(kind: .fiveHour, percent: Int(max(0, min(100, fiveHour)).rounded()))) }
            if let weekly { list.append(.init(kind: .weekly, percent: Int(max(0, min(100, weekly)).rounded()))) }
            if !list.isEmpty { readings[row.id] = list }
        }
        rowReadings = readings
        failedWithoutAccount = value.projection.rows.filter { row in
            let failed = row.state == .failed || row.reason.code.rawValue == "never_read"
            let mayRead = row.consent == .allowed || row.consent == .implicit || row.consent == .notRequired
            return row.kind == .tool && row.accounts.isEmpty && failed && mayRead
        }.map(\.id)
        retryNotices = retryNotices.filter { tool, answer in
            guard rowStates[tool] != .fresh else { return false }
            guard let started = answer.notice.readingSince else { return true }
            // A settled row may carry only a reason, with no account or attempt time.
            if rowStates[tool] != .pending &&
                (rowStates[tool] != previousStates[tool] || rowCodes[tool] != previousCodes[tool]) { return false }
            return (lastQuotaAttempt[tool] ?? .distantPast) < started
        }
        changed()
    }
    /// A second press may join a running read. Keep its original admission time across the round trip.
    public func beginRetry(tool: String) -> RetryNotice? {
        if let active = retryNotice(tool: tool), active.readingSince != nil { return active }
        setRetryNotice(nil, tool: tool)
        return nil
    }

    /// #3344: the answer to a press of "Retry" for this tool; nil takes the last one away.
    public func setRetryNotice(_ reply: RetryNotice?, tool: String, continuing: RetryNotice? = nil) {
        var notice = reply
        if reply?.readingSince != nil, let active = continuing ?? retryNotice(tool: tool), active.readingSince != nil {
            // A result can arrive between the second press and its acknowledgement.
            guard retryNotice(tool: tool) == active else { return }
            notice = active
        }
        if let started = notice?.readingSince, (lastQuotaAttempt[tool] ?? .distantPast) >= started { return }
        let now = clock()
        let answer = notice.map { notice in
            // The engine gives a provider read 30 seconds. Bound the feedback even if it sends no rows.
            RetryAnswer(notice: notice, expires: notice.readingSince == nil ? notice.until : now.addingTimeInterval(30))
        }
        guard retryNotices[tool] != answer else { return }
        retryNotices[tool] = answer; changed()
        guard let answer, let expires = answer.expires else { return }
        let wait = max(0, expires.timeIntervalSince(now))
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            // A newer press has its own answer and deadline.
            guard let self, self.retryNotices[tool] == answer else { return }
            self.setRetryNotice(nil, tool: tool)
        }
    }
    /// What the row says under its reason while the answer still applies.
    public func retryNotice(tool: String) -> RetryNotice? {
        guard let answer = retryNotices[tool], answer.expires.map({ $0 > clock() }) ?? true else { return nil }
        let notice = answer.notice
        return notice.promisesRead && isSwitchedOff(tool) ? nil : notice
    }
    /// Every quota source of the tool is known and none of them may be read, so the engine drops a read that was planned.
    private func isSwitchedOff(_ tool: String) -> Bool {
        let own = facts?.scopes.filter { $0.tool == tool && $0.route != .localLog && $0.route != .localSqlite } ?? []
        return !own.isEmpty && !own.contains { isAllowed($0.scope) || isOnByDefault($0.scope) }
    }
    public func clearAcceptedPrivateState() {
        lastIntentRequestID = nil; pluginToken = nil; pluginPhase = .idle; expectedPluginTool = nil; completedPluginRequestID = nil; pendingPluginResults = []
        activeRequestToken = nil; inspectionToken = nil; diagnosticsToken = nil; diagnosticsSummary = nil;diagnosticsPresentation=nil; notice = .none
        firstRunEngineReadyAt = nil; firstRunToolRetryAt = [:]
        if facts != nil { factsClearedSinceAccepted = true }
        facts = nil; rowsSummary = nil; claudeRowState = nil; rowConsent = nil; selectedIDs = []; phase = .idle
        if !firstRunAnsweredWithRefusal { firstRunToolChoices = [:]; firstRunOptInChoices = [:]; keychainLater = false }
        rowCauses = [:]
        rowCodes = [:]; rowStates = [:]; rowLastCauses = [:]; rowReadings = [:]; rowLocalUsage = [:]; lastQuotaAttempt = [:]
        // A held note is the app's own word about a press it still has, not something read: it stays until the app drops it.
        retryNotices = retryNotices.filter { $0.value.notice.isHeld }
        failedWithoutAccount = []; changed()
    }
    /// D41: Claude Code's saved-login path, when it is here and usable.
    private var claudeSavedLogin: WireConsentScope? {
        facts?.scopes.first {
            $0.tool == "claude" && $0.route == .savedLoginApi && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending
        }
    }
    /// D41: the first-run sheet asks once, unless the login reads without the Keychain or the
    /// user already chose. Later only hides the question; nothing is recorded.
    public var asksForKeychainOnFirstRun: Bool {
        guard let scope = claudeSavedLogin, !keychainLater else { return false }
        return scope.keychain == .unset && claudeRowState != .fresh
    }
    /// D41: the standing state after Later or a refusal. It is shown, never prompted.
    public var needsKeychainAccess: Bool {
        guard let scope = claudeSavedLogin, scope.keychain != .allow else { return false }
        return scope.keychain == .deny || claudeRowState == .needsKeychain
    }
    /// D380: ZCode's saved-login path (its QR sign-in), when it is here and allowed. ZCode 3.19+ keeps the store's
    /// key in the Keychain; the engine's row says needs-Keychain only for such a store, so a v1 store asks nothing.
    private var zcodeSavedLogin: WireConsentScope? {
        facts?.scopes.first {
            $0.tool == "zai" && $0.route == .savedLoginApi && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending
        }
    }
    /// D380: the ZCode row needs the Keychain choice (unset, refused, or the prompt was not answered).
    public var needsZCodeKeychainAccess: Bool {
        guard let scope = zcodeSavedLogin, scope.state == .allowed else { return false }
        return rowStates["zai"] == .needsKeychain
    }
    /// Which tool's Keychain button a press belongs to: Claude Code (D41) or ZCode (D380).
    public func needsKeychainAccess(tool: String) -> Bool {
        switch tool {
        case "claude": return needsKeychainAccess
        case "zai", "zcode", "glm": return needsZCodeKeychainAccess
        default: return false
        }
    }
    public func chooseKeychainLater() { keychainLater = true; changed() }
    /// D41: the button is the consent, so no second confirmation. The engine's foreground read
    /// after this grant is what makes macOS show its dialog; nothing else may trigger it.
    public func allowKeychain() async { await allowKeychain(tool: "claude") }
    /// D380: the same single consent for ZCode's key. The button is the consent; the engine's foreground read
    /// after this grant is the only thing that may make macOS show its dialog, and the user's own answer there
    /// ("Always Allow") is what lets later background reads work. Nothing here pre-approves or bypasses it.
    public func allowKeychain(tool: String) async {
        guard canAllowKeychain(tool: tool), let id = keychainScope(tool: tool)?.scope else { return }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: [id], keychain: [id])))
        phase = .confirmation(value)
        await confirm(value.id)
    }
    private func keychainScope(tool: String) -> WireConsentScope? { ["zai", "zcode", "glm"].contains(tool) ? zcodeSavedLogin : claudeSavedLogin }
    /// macrevb-1390-5: the row's Allow reading button is enabled only when the same path its press grants is there.
    public func canAllowKeychain(tool: String) -> Bool { canMutate && keychainScope(tool: tool) != nil }
    public func isAllowed(_ id: String) -> Bool { facts?.scopes.first { $0.scope == id }?.state == .allowed }
    /// D564 (owner 2026-12-04): Codex's saved sign-in, when the engine found it on this Mac.
    public var codexSavedLoginScope: WireConsentScope? {
        facts?.scopes.first { $0.scope == CodexSavedLogin.scope && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending }
    }
    /// D564: the path is on by default; until the user records a choice, Settings shows a one-time notice with
    /// Keep on and Turn off. Either answer records a decision, so the notice does not come back.
    public var codexSavedLoginNoticePending: Bool {
        guard let scope = codexSavedLoginScope else { return false }
        return scope.state == .unset && scope.defaultCheck
    }
    /// Keep on: allow the path by itself (an extension scope is never part of a bulk choice).
    public func keepCodexSavedLogin() async {
        guard canMutate, codexSavedLoginNoticePending else { return }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: [CodexSavedLogin.scope], keychain: [])))
        phase = .confirmation(value)
        await confirm(value.id)
    }
    /// Turn off: the usual confirmed revoke of the path (the engine records the refusal).
    public func turnOffCodexSavedLogin() { requestRevoke(CodexSavedLogin.scope) }
    /// D27 (owner 11-06): a standard reader the engine reads without a consent click — no saved
    /// decision yet and on by the compiled policy (defaultCheck). Browser sessions always ask first.
    public func isOnByDefault(_ id: String) -> Bool {
        guard let scope = facts?.scopes.first(where: { $0.scope == id }) else { return false }
        return id != "antigravity.local_history" && scope.state == .unset && scope.defaultCheck && scope.route.isKnown && scope.route != .knownUnknown &&
            scope.route != .browserSession && !scope.retired && scope.disabledReason == nil
    }
    /// Whether ModelPlan reads this path now: explicitly allowed or on by default.
    /// G3-67: a path that is only on by the compiled default counts as read when the engine's rows agree (consent
    /// implicit or allowed for that tool). A default the engine does not admit (Claude's Keychain-only login, a
    /// missing ZCode key file, Kiro, which has no default grant) is shown off instead of ticked. Before any rows
    /// are accepted the compiled default stands.
    public func isReading(_ id: String) -> Bool { isAllowed(id) || (isOnByDefault(id) && engineAdmitsDefault(id)) }
    private func engineAdmitsDefault(_ id: String) -> Bool {
        guard let rowConsent, let tool = facts?.scopes.first(where: { $0.scope == id })?.tool else { return true }
        switch rowConsent[tool] {
        case .some(.implicit), .some(.allowed): return true
        default: return false
        }
    }
    public func choose(_ id: String, selected: Bool) {
        guard canChoose(id) else { return }
        if selected { selectedIDs.insert(id) } else { selectedIDs.remove(id) }; phase = .idle; changed()
    }
    public func selectAll() {
        guard canMutate else { return }
        selectedIDs = Set(facts?.scopes.filter { $0.route != .browserSession && !Self.separateOptInScopes.contains($0.scope) && canChoose($0.scope) }.map(\.scope) ?? [])
        phase = .idle; changed()
    }
    /// Only paths the Deck can describe precisely. Credential, Keychain, history and
    /// separate opt-in choices keep their existing Settings confirmations.
    /// Removal denies every path, including history kept on disk. A partial refusal still stands
    /// when the user adds a different route.
    public func allPathsDenied(forTool tool: String) -> Bool {
        let paths = facts?.scopes.filter { $0.tool == tool } ?? []
        return !paths.isEmpty && paths.allSatisfy { $0.state == .denied && !$0.cleanupPending }
    }

    private func deckQuotaScopes(forTool tool: String) -> [WireConsentScope] {
        guard tool != "all", let facts else { return [] }
        // D564: granting Codex runtime can also enable its default saved-login read.
        // Settings discloses both paths and offers the saved-login choice.
        if tool == "codex", !facts.scopes.contains(where: { $0.scope == CodexSavedLogin.scope && $0.state == .denied }) {
            return []
        }
        let reconnecting = allPathsDenied(forTool: tool)
        return facts.scopes.filter { scope in
            scope.tool == tool && canChoose(scope.scope) && (scope.state == .unset || reconnecting) &&
            (scope.route == .runtimeRpc || scope.route == .statusLine) &&
            scope.keychain == nil && !Self.separateOptInScopes.contains(scope.scope)
        }
    }

    private func quotaSourceNames(_ scopes: [WireConsentScope]) -> Set<String> {
        Set(scopes.map { $0.route == .runtimeRpc ? "runtime" : "status" })
    }

    public func deckQuotaSources(forTool tool: String) -> [String] {
        quotaSourceNames(deckQuotaScopes(forTool: tool)).sorted()
    }

    /// Stages the exact paths for the native disclosure. Accepted fact changes retire this confirmation.
    public func requestDeckQuota(forTool tool: String, disclosedSources: Set<String>) -> ScopeConsentConfirmation? {
        guard case .idle = phase else { return nil }
        let eligible = deckQuotaScopes(forTool: tool)
        guard !eligible.isEmpty, quotaSourceNames(eligible) == disclosedSources else { return nil }
        let scopes = eligible.map(\.scope).sorted()
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: scopes, keychain: [])))
        phase = .confirmation(value); changed()
        return value
    }

    @discardableResult public func requestAllow() -> ScopeConsentConfirmation? {
        let eligible = selectedIDs.filter { canChoose($0) }.sorted()
        guard canMutate, !eligible.isEmpty else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: eligible, keychain: [])))
        phase = .confirmation(value); changed(); return value
    }
    @discardableResult public func confirm(_ id: UUID) async -> ScopeConsentAttempt {
        guard case .confirmation(let value) = phase, value.id == id else { return .notSent }
        guard !Task.isCancelled, commands.canMutate else { return .notSent }
        let basis = visibleDraftBasisToken
        let token = UUID(); activeRequestToken = token; lastIntentRequestID = value.intent.requestID
        phase = .sending; changed()
        // Observers may synchronously withdraw the visible intent before dispatch.
        guard case .sending = phase, visibleDraftBasisToken == basis, activeRequestToken == token, commands.canMutate, facts != nil, !Task.isCancelled else {
            if activeRequestToken == token {
                activeRequestToken = nil; lastIntentRequestID = nil; phase = .idle; changed()
            }
            return .notSent
        }
        let factsAtDispatch = acceptedFactsCallbackToken
        do {
            _ = try await commands.grant(value.intent, userAction: .init(id: UUID()))
            guard activeRequestToken == token else { return .sent }
            activeRequestToken = nil
            if uncommittedRequestID == value.intent.requestID {
                // The receipt came first and says that nothing was saved, so no new facts follow.
                phase = .idle; notice = .requestFailed; changed()
                return .rejected
            }
            // Only accepted facts update permission state. Completion carries no such value.
            phase = acceptedFactsCallbackToken == factsAtDispatch ? .waitingForFacts : .idle; changed()
            return .sent
        } catch {
            // Decided before the token check: a privacy clear during the request resets the UI, not
            // what the engine did with it.
            let attempt = Self.attempt(after: error)
            if attempt == .rejected { logSaveRefusal(DiagnosticsLog.errorName(error)) }
            guard activeRequestToken == token else { return attempt }
            activeRequestToken = nil
            // A transport failure after dispatch may have committed. Never replay it automatically.
            if let error = error as? EngineClientError {
                switch error {
                case .receiptDeliveryInterrupted:
                    phase = .waitingForFacts; notice = .committedAwaitingFacts
                case .notReady, .localBusy, .invalidConfiguration, .unsupportedCapability,
                     .deadlineExceeded(.notSent), .interrupted(.notSent):
                    phase = .idle; notice = .requestFailed
                // The engine answers consent/grant with an error only when nothing was committed.
                case .rpc: phase = .idle; notice = .requestFailed
                default: phase = .waitingForFacts; notice = .outcomeUnknown
                }
            } else if error is ScopeConsentCommandFailure || error is EngineConsentGrantError {
                phase = .idle; notice = .requestFailed
            } else {
                phase = .waitingForFacts; notice = .outcomeUnknown
            }
            changed()
            return attempt
        }
    }
    /// D87 slice 5: the engine's accepted row facts (consent, state, reason code) per tool id.
    public var toolRowFacts: [String: ToolRowFacts] {
        var ids = Set(rowCodes.keys).union(rowStates.keys)
        if let rowConsent { ids.formUnion(rowConsent.keys) }
        var result: [String: ToolRowFacts] = [:]
        for id in ids {
            result[id] = ToolRowFacts(consent: rowConsent?[id], state: rowStates[id], code: rowCodes[id]?.rawValue,
                                     lastCause: rowLastCauses[id]?.rawValue, cause: rowCauses[id])
        }
        return result
    }
    /// b8-owner-56: usage history and sessions answer to their own scope, not to the quota row's consent. A scope the user
    /// explicitly refused is reported as its own part so Settings never calls it "Synced". Allowed and unset scopes add nothing
    /// (an unset default-on scope on a healthy row is not a problem; macrev2-1462-4), unless the engine's row says that it does not
    /// read the records without that permission (#2991).
    public var capabilityFacts: [String: [ReaderCapability: CapabilityFacts]] {
        var result: [String: [ReaderCapability: CapabilityFacts]] = [:]
        for scope in facts?.scopes ?? [] where scope.detected && !scope.retired {
            let tool = scope.tool.lowercased()
            for capability in SubscriptionCapabilities.capabilities(forScope: scope.scope) {
                switch scope.state {
                case .denied: result[tool, default: [:]][capability] = .init(state: .needsConsent, code: "consent_denied")
                default: break
                }
            }
        }
        // #2991: a permission is not a reading. The engine says what its reader found, or that it may not read yet.
        for (tool, state) in rowLocalUsage where result[tool]?[.history] == nil {
            result[tool, default: [:]][.history] = state == "consent_required"
                ? CapabilityFacts(state: .needsConsent, code: state) : CapabilityFacts(localUsage: state)
        }
        return result
    }
    /// Issue #2984: why a choice was not saved, for the diagnostics export: an error's case name or one fixed word.
    private func logSaveRefusal(_ code: String) { DiagnosticsLog.shared.notice("consent", "save failed error=\(code)") }
    /// Not committed: refused before dispatch, not sent, or answered by the engine with an error.
    private static func attempt(after error: Error) -> ScopeConsentAttempt {
        if let error = error as? EngineClientError {
            switch error {
            case .notReady, .localBusy, .invalidConfiguration, .unsupportedCapability,
                 .deadlineExceeded(.notSent), .interrupted(.notSent), .rpc: return .rejected
            default: return .sent
            }
        }
        return error is ScopeConsentCommandFailure || error is EngineConsentGrantError ? .rejected : .sent
    }
    /// D61: the 5h and weekly values the engine reads for this tool now; empty until a reading exists.
    public func firstRunReadings(forTool tool: String) -> [FirstRunReading] { rowReadings[tool] ?? [] }
    /// D41: the first-run page offers Allow and Later on the Claude Code row while the Keychain question is open.
    public var firstRunKeychainChoiceOpen: Bool { asksForKeychainOnFirstRun && isFirstRunToolChosen("claude") }
    /// G3-38 / G3-45: why a detected tool cannot be read, when the engine's rows say so.
    public func block(forTool tool: String) -> ScopeToolBlock? {
        switch rowCodes[tool] {
        case .some(.notSignedIn): return .notSignedIn
        case .some(.unsupportedLogin): return .unsupportedLogin
        default: return nil
        }
    }
    /// D232 (sampling 11-21 S1): extension scopes with their own opt-in. No bulk choice (first-run Done, a tool
    /// switched on in Settings, Select all) includes them; only the path's own checkbox allows one, by itself.
    /// The engine refuses an allow that names one together with any other scope. Off still refuses them.
    /// G3-154/155: ZCode's QR-code / OAuth sign-in (D369) is a credential read with its own scope, off by default.
    /// b8-owner-37 exception: when the engine's row says the sign-in is the route it waits on and the user has not
    /// refused it (`savedLoginFollowsTool`), the tool's own tick or switch stands for it; a refusal is never overridden.
    /// D529: reading OpenCode's stored OpenCode Go key is its own opt-in too, asked once on detection.
    public static let separateOptInScopes: Set<String> = ["gemini.account_usage.token_refresh", ZCodeSavedLogin.scope, OpenCodeStoredKey.scope, CodexSavedLogin.scope]
    /// D380: Keychain-capable scopes whose Keychain read depends on the tool's own store format (ZCode 3.19+ only).
    public static let conditionalKeychainScopes: Set<String> = ["zai.account_usage.saved_login"]
    /// G3-45: each detected tool once, in the engine's order. Browser-session paths stay out:
    /// they ask on their own at first need (FR-9-05), never through this one consent.
    public var firstRunTools: [FirstRunTool] {
        guard let facts else { return [] }
        var order: [String] = [], byTool: [String: [WireConsentScope]] = [:]
        for scope in facts.scopes where scope.detected && !scope.retired {
            if byTool[scope.tool] == nil { order.append(scope.tool) }
            byTool[scope.tool, default: []].append(scope)
        }
        return order.map { tool in
            let standard = (byTool[tool] ?? []).filter {
                $0.route.isKnown && $0.route != .knownUnknown && $0.route != .browserSession && $0.disabledReason == nil && !$0.cleanupPending &&
                    !Self.separateOptInScopes.contains($0.scope)
            }
            // D380: ZCode's saved-login scope has a Keychain choice that only a Keychain-bound store needs (its row
            // says so), so it does not make first run promise a macOS prompt.
            return FirstRunTool(tool: tool, scopes: standard.map(\.scope), routes: standard.map(\.route), block: block(forTool: tool),
                                promptsKeychain: standard.contains { $0.keychain != nil && !Self.conditionalKeychainScopes.contains($0.scope) }, keyMissing: rowCodes[tool] == .keyMissing)
        }
    }
    /// G3-59: Settings lists every tool first run would list (same rows, engine order), then each supported
    /// tool this Mac does not have, so the user can always see what is supported and why it is not read.
    public var settingsTools: [FirstRunTool] {
        guard let facts else { return [] }
        var seen = Set(facts.scopes.filter { $0.detected && !$0.retired }.map(\.tool)), absent: [FirstRunTool] = []
        for scope in facts.scopes where !scope.retired && seen.insert(scope.tool).inserted {
            absent.append(FirstRunTool(tool: scope.tool, scopes: [], routes: [], block: nil, promptsKeychain: false, detected: false))
        }
        return firstRunTools + absent
    }
    /// G3-153: row codes that say, for sure, there is nothing to read now: no plan, not signed in, a login type or
    /// local login data that cannot be read. A timeout, a network error or a pending read is not in this set: it may
    /// succeed on a retry, so its tool stays ticked.
    static let definitiveNothingToRead: Set<String> = [
        "no_plan", "not_signed_in", "login_expired", "unsupported_login", "unsupported_client", "team_unsupported", "codex_custom_provider",
        "file_missing", "file_unreadable", "file_linked", "region_refused",
    ]
    /// True when the engine's row for this tool is a definitive "nothing to read" answer.
    public func firstRunToolHasNothingToRead(_ tool: String) -> Bool {
        rowCodes[tool].map { Self.definitiveNothingToRead.contains($0.rawValue) } ?? false
    }
    /// Checked unless the user unchecked it, it cannot be read, the engine says there is nothing to read (G3-153:
    /// untouched only; a choice the user made always stands), or every path was already refused.
    public func isFirstRunToolChosen(_ tool: String) -> Bool {
        guard let entry = firstRunTools.first(where: { $0.tool == tool }), entry.canRead else { return false }
        if let choice = firstRunToolChoices[tool] { return choice }
        if isFirstRunRefused(tool) { return false }
        let states = entry.scopes.compactMap { id in facts?.scopes.first { $0.scope == id }?.state }
        if let saved = firstRunSavedChoices[tool] { return states.contains(.allowed) || (saved && !states.allSatisfy { $0 == .denied }) }
        if firstRunToolHasNothingToRead(tool) { return false }
        return !states.allSatisfy { $0 == .denied }
    }
    /// Settings: a tool reads when any standard path of it is read (explicitly allowed or on by default).
    /// Sampling #954: requiring every path showed Off while the history was still read (Off, then On while the
    /// OpenCode Go key was absent, then the key returns still refused), and the next click sent Allow instead of a stop.
    /// Off refuses every path (`requestToolChoice`), so On here always means one click stops all reading.
    /// macrevb-1388-4: OpenCode's stored-key path (D529) is a separate opt-in, not one of the row's paths, but while it is
    /// allowed the tool reads credentials: the switch shows On, and its one confirmed Off refuses that path too.
    public func isToolReading(_ tool: String) -> Bool {
        guard let entry = firstRunTools.first(where: { $0.tool == tool }), entry.canRead else { return false }
        if tool == "opencodego", isAllowed(OpenCodeStoredKey.scope) { return true }
        if entry.scopes.contains(where: { isReading($0) }) { return true }
        // macrevb-1390-3: an allowed ZCode sign-in reads too (the row's Allow reading grants only that path), so the switch
        // shows On and its press sends Off, which refuses every allowed path including this one.
        return facts?.scopes.contains { $0.tool == tool && $0.scope == ZCodeSavedLogin.scope && !$0.retired && $0.state == .allowed } ?? false
    }
    /// #3001: something of this tool is read or allowed, so there is a permission for switching it off to refuse.
    public func mayReadTool(_ tool: String) -> Bool {
        isToolReading(tool) || (facts?.scopes.contains { $0.tool == tool && $0.state == .allowed } ?? false)
    }
    /// b8-owner-30: a tool that reads (its key or sign-in path is on) while its local-history path was never decided.
    /// The usage tab and the 7/30-day views come only from that path, and a tool row that shows On gives no other way
    /// to grant it, so Settings offers it on the row. A path the user refused is not offered again.
    public func undecidedHistoryScope(forTool tool: String) -> WireConsentScope? {
        guard canMutate, isToolReading(tool) || tool == "antigravity" else { return nil }
        return facts?.scopes.first { $0.tool == tool && ($0.route == .localLog || $0.route == .localSqlite) && $0.state == .unset
            && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending }
    }
    @discardableResult public func requestAllowHistory(forTool tool: String) -> ScopeConsentConfirmation? {
        guard let scope = undecidedHistoryScope(forTool: tool) else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: [scope.scope], keychain: [])))
        phase = .confirmation(value); changed(); return value
    }
    /// Settings: turn a whole tool on or off with one confirmed choice (the same grant the first-run Done sends).
    /// #910-1: Off refuses every saved or default-on path of the tool, not only the paths detected now. A path
    /// that is undetected at this moment (an OpenCode Go key that is absent) would otherwise resume reading
    /// against the user's Off once it is detected again. On still allows only the paths shown on the row.
    @discardableResult public func requestToolChoice(_ tool: String, on: Bool) -> ScopeConsentConfirmation? {
        if !on { return requestToolRevoke(tool) }
        guard canMutate, let facts, let entry = firstRunTools.first(where: { $0.tool == tool && $0.canRead }) else { return nil }
        var allow: [String] = [], keychain: [String] = []
        for id in entry.scopes {
            guard let scope = facts.scopes.first(where: { $0.scope == id }) else { continue }
            if scope.state != .allowed { allow.append(id) }
        }
        // When ZCode's sign-in is the route, switching the tool on allows that sign-in too.
        if savedLoginFollowsTool(tool), let optIn = firstRunOptIn(forTool: tool) { savedLoginAllow(optIn, allow: &allow, keychain: &keychain) }
        guard !allow.isEmpty else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .choose(allow: allow, deny: [], keychain: keychain)))
        phase = .confirmation(value); changed(); return value
    }
    /// Tightening uses the accepted consent facts, including saved permissions for retired paths.
    @discardableResult public func requestToolRevoke(_ tool: String) -> ScopeConsentConfirmation? {
        guard canMutate, let facts else { return nil }
        let standard = Set(firstRunTools.first(where: { $0.tool == tool })?.scopes ?? [])
        let deny = facts.scopes.filter { scope in
            scope.tool == tool && scope.state != .denied &&
                (scope.state == .allowed || isOnByDefault(scope.scope) || standard.contains(scope.scope))
        }.map(\.scope)
        guard !deny.isEmpty else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .revokeTool(scopes: deny)))
        phase = .confirmation(value); changed(); return value
    }
    public func chooseFirstRunTool(_ tool: String, chosen: Bool) {
        guard canMutate, firstRunTools.contains(where: { $0.tool == tool && $0.canRead }) else { return }
        firstRunRefusedTools.remove(tool); firstRunSavedChoices[tool] = nil
        firstRunToolChoices[tool] = chosen; changed()
    }
    /// G3-155: the tool's own opt-in path (ZCode's QR-code sign-in; D529: OpenCode's stored OpenCode Go key), when the
    /// engine found it on this Mac. The OpenCode store path is detected only when OpenCode's store has an opencode-go entry.
    /// macrevb-1388-4: a refused OpenCode store path is never presented again, in first run as in Settings.
    public func firstRunOptIn(forTool tool: String) -> WireConsentScope? {
        facts?.scopes.first { $0.tool == tool && ($0.scope == ZCodeSavedLogin.scope || ($0.scope == OpenCodeStoredKey.scope && $0.state != .denied))
            && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending }
    }
    /// Off unless the user ticked it, or it is already allowed. b8-owner-37: when the engine says the sign-in is the
    /// route it reads (`savedLoginIsTheRoute`), the box follows the tool's own tick; the user can still untick it.
    public func isFirstRunOptInChosen(_ scope: String) -> Bool {
        if let choice = firstRunOptInChoices[scope] { return choice }
        guard let entry = facts?.scopes.first(where: { $0.scope == scope }) else { return false }
        if entry.state == .allowed { return true }
        return firstRunSavedChoices[entry.tool] == nil && savedLoginFollowsTool(entry.tool) && isFirstRunToolChosen(entry.tool)
    }
    /// b8-owner-36/37: the engine's row for this tool says ZCode's QR-code sign-in is the route it would read and what it
    /// still waits for (its permission or its Keychain choice): no provider-file key took the route. Then the tool's own
    /// tick or switch is the choice for the sign-in too, and the row's one button allows it. A key that reads, or no
    /// sign-in found, leaves the sign-in to its separate box (G3-155).
    public func savedLoginIsTheRoute(_ tool: String) -> Bool {
        guard firstRunOptIn(forTool: tool)?.scope == ZCodeSavedLogin.scope, let code = rowCodes[tool]?.rawValue else { return false }
        return Self.savedLoginWaitingCodes.contains(code)
    }
    /// macrevb-1390-2 (D380): the tool's tick or switch stands for the sign-in only while the user has not refused it. A
    /// standing refusal of the sign-in or of its Keychain read is the user's own choice: only the sign-in's own box or the
    /// row's Allow reading button may replace it, never an inherited (untouched) tool tick or the tool switch.
    public func savedLoginFollowsTool(_ tool: String) -> Bool {
        guard savedLoginIsTheRoute(tool), let optIn = firstRunOptIn(forTool: tool) else { return false }
        return optIn.state != .denied && optIn.keychain != .deny
    }
    /// Not `keychain_not_found`: for this tool that is the pasted key's own item (P2-54).
    static let savedLoginWaitingCodes: Set<String> = ["consent_required", "consent_denied", "keychain_unset", "keychain_denied",
                                                      "keychain_unavailable"]
    /// The saved-login allow with its own Keychain choice, as one consent (D380): the engine reads a ZCode store only
    /// after both, and its foreground read after this grant is what lets macOS ask (Always Allow).
    private func savedLoginAllow(_ scope: WireConsentScope, allow: inout [String], keychain: inout [String]) {
        // Only a Keychain-capable path carries a Keychain choice (the engine refuses one for any other path).
        let needsKeychain = scope.keychain != nil && scope.keychain != .allow
        if scope.state != .allowed || needsKeychain { allow.append(scope.scope) }
        if needsKeychain { keychain.append(scope.scope) }
    }
    public func chooseFirstRunOptIn(_ scope: String, chosen: Bool) {
        guard canMutate, let entry = facts?.scopes.first(where: { $0.scope == scope }), firstRunOptIn(forTool: entry.tool) != nil else { return }
        firstRunOptInChoices[scope] = chosen; changed()
    }
    /// D529: an OpenCode Go row that reads nothing for want of a key, while OpenCode's own store has one and that path was
    /// never decided, offers to read it. A refusal is remembered (never offered again); Settings › Data & Privacy withdraws.
    public func openCodeStoredKeyOffer(forTool tool: String) -> WireConsentScope? {
        guard canMutate, tool == "opencodego" else { return nil }
        if let route = facts?.readerRoutes?.first(where: { $0.scope == OpenCodeStoredKey.scope }) {
            guard route.presence == "present", route.reason == "consent_required", !route.admitted else { return nil }
        } else {
            guard isToolReading(tool), rowCodes[tool] == .keyMissing else { return nil }
        }
        return facts?.scopes.first { $0.tool == tool && $0.scope == OpenCodeStoredKey.scope && $0.state == .unset
            && $0.detected && !$0.retired && $0.disabledReason == nil && !$0.cleanupPending }
    }
    public func openCodeAPIKeyOffer(forTool tool: String) -> WireConsentScope? {
        let id = "opencodego.account_usage.api_key"
        guard tool == "opencodego", canChoose(id), let route = facts?.readerRoutes?.first(where: { $0.scope == id }),
              route.presence == "present", route.reason == "consent_required", !route.admitted else { return nil }
        return facts?.scopes.first { $0.scope == id && $0.state == .unset }
    }
    @discardableResult public func requestOpenCodeAPIKey(forTool tool: String) -> ScopeConsentConfirmation? {
        guard let scope = openCodeAPIKeyOffer(forTool: tool) else { return nil }
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: .allow(scopes: [scope.scope], keychain: [])))
        phase = .confirmation(value); changed(); return value
    }
    /// D529: allow (by itself, as a separate opt-in must be) or refuse the OpenCode store path, after confirmation.
    @discardableResult public func requestOpenCodeStoredKey(forTool tool: String, allow: Bool) -> ScopeConsentConfirmation? {
        guard let scope = openCodeStoredKeyOffer(forTool: tool) else { return nil }
        let mutation: ScopeConsentMutation = allow ? .allow(scopes: [scope.scope], keychain: [])
                                                   : .choose(allow: [], deny: [scope.scope], keychain: [])
        let value = ScopeConsentConfirmation(id: UUID(), intent: .init(mutation: mutation))
        phase = .confirmation(value); changed(); return value
    }
    /// D61 (3): when any tool can be read, at least one must be ticked before Done.
    public var firstRunChoiceSatisfied: Bool {
        guard !factsClearedSinceAccepted else { return false } // choices were reset with the facts: wait for new ones
        if firstRunAnsweredWithRefusal {
            // The rule held when Done was pressed, and the engine refused what was ticked. So nothing ticked is an answer
            // now, unless the user has just unticked the last tool that is still allowed.
            let open = firstRunTools.filter { $0.canRead && !isFirstRunRefused($0.tool) }
            return open.contains { isFirstRunToolChosen($0.tool) } || !open.contains { $0.scopes.contains { isAllowed($0) } }
        }
        // A tool the engine says has nothing to read does not hold Done back when the user left it unticked.
        // Nor does one the engine did not save: Done then finishes without it.
        let readable = firstRunTools.filter { $0.canRead && !isFirstRunRefused($0.tool) && (!firstRunToolHasNothingToRead($0.tool) || firstRunToolChoices[$0.tool] != nil) }
        return readable.isEmpty || readable.contains { isFirstRunToolChosen($0.tool) }
    }
    /// The one grant Done sends: checked tools allowed, unchecked ones refused. A tool that cannot
    /// be read is left as it is. A Keychain-capable path (by access class, D61) gets its Keychain
    /// read only when ticked, when no Keychain choice exists yet and its tool does not already read
    /// without it, so macOS asks at most once (D41).
    public func firstRunChoiceIntent() -> ScopeConsentIntent? {
        guard let facts else { return nil }
        var allow: [String] = [], deny: [String] = [], keychain: [String] = []
        // A tool the engine did not save is left as it is: shown unticked, which is not the user's refusal.
        for entry in firstRunTools where entry.canRead && !isFirstRunRefused(entry.tool) {
            let chosen = isFirstRunToolChosen(entry.tool)
            for id in entry.scopes {
                guard let scope = facts.scopes.first(where: { $0.scope == id }) else { continue }
                // Already saved: only a path that has no decision yet still takes the saved choice.
                if let saved = firstRunSavedChoices[entry.tool], scope.state != .unset || saved != chosen { continue }
                if chosen {
                    if scope.state != .allowed { allow.append(id) }
                    if scope.keychain == .unset, rowStates[scope.tool] != .fresh, !keychainLater {
                        if scope.state == .allowed { allow.append(id) }
                        keychain.append(id)
                    }
                } else if scope.state != .denied {
                    deny.append(id)
                }
            }
            // The user's own untick withdraws the whole tool: also an allowed path that the tick never covers, such as a
            // separate sign-in saved by an earlier Done. As with Off in Settings, a path not found now counts too.
            if firstRunToolChoices[entry.tool] == false {
                deny += facts.scopes.filter { $0.tool == entry.tool && $0.state == .allowed && !entry.scopes.contains($0.scope) }.map(\.scope)
            }
        }
        // G3-155: a separate opt-in path is allowed only by its own tick, never because its tool is ticked; unticked
        // after being allowed, it is refused. Untouched and not allowed, it stays as it is.
        // b8-owner-37: the tick also sends the path's Keychain choice; without it the engine kept the sign-in waiting
        // (keychain_unset) and Done read nothing. When the sign-in is the only route, the tool's tick stands for it.
        for entry in firstRunTools where entry.canRead && !isFirstRunRefused(entry.tool) {
            guard let optIn = firstRunOptIn(forTool: entry.tool) else { continue }
            let explicit = firstRunOptInChoices[optIn.scope]
            guard explicit != nil || (firstRunSavedChoices[entry.tool] == nil && savedLoginFollowsTool(entry.tool)) else { continue }
            if isFirstRunOptInChosen(optIn.scope), isFirstRunToolChosen(entry.tool) {
                savedLoginAllow(optIn, allow: &allow, keychain: &keychain)
            } else if (explicit != nil || optIn.state == .allowed), optIn.state != .denied, !deny.contains(optIn.scope) {
                deny.append(optIn.scope)
            }
        }
        guard !allow.isEmpty || !deny.isEmpty else { return nil }
        return .init(mutation: .choose(allow: allow, deny: deny, keychain: keychain), partial: true)
    }
    /// Done's one consent request (owner 10-27: one first-run consent). Returns false when the request
    /// was not sent or the engine rejected it, so the page stays open with the user's choices. #2984: also false
    /// when the engine saved the others but not every tool; `firstRunRefusals` then names those.
    public func commitFirstRunChoices() async -> Bool {
        guard !factsClearedSinceAccepted else { logSaveRefusal("factsCleared"); return false }
        guard facts != nil else { return true }
        guard firstRunChoiceSatisfied else { logSaveRefusal("noToolChosen"); return false }
        guard let intent = firstRunChoiceIntent() else { return true }
        guard canMutate else { logSaveRefusal("notReady"); return false }
        let value = ScopeConsentConfirmation(id: UUID(), intent: intent)
        let sent = firstRunTools.filter { $0.canRead && !isFirstRunRefused($0.tool) && firstRunSavedChoices[$0.tool] == nil }
        firstRunSentDraft = FirstRunDraft(tools: firstRunToolChoices, optIns: firstRunOptInChoices, keychainLater: keychainLater,
                                          sent: Dictionary(uniqueKeysWithValues: sent.map { ($0.tool, isFirstRunToolChosen($0.tool)) }),
                                          onByDefault: Set(sent.filter { $0.scopes.contains { isOnByDefault($0) } }.map(\.tool)))
        firstRunGrantRequestID = intent.requestID; firstRunRefusals = []; firstRunSavedOthers = false
        phase = .confirmation(value); changed()
        let attempt = await confirm(value.id)
        if attempt == .notSent { logSaveRefusal("notSent") }
        return attempt == .sent && firstRunRefusals.isEmpty
    }
    /// HIST-IMP-03: true once, for the committed receipt of the first-run Done grant. Ordinary
    /// Settings allow, revoke and forget receipts never start the first-run import.
    public func takeCommittedFirstRunGrant(_ value: EngineGrantResult) -> Bool {
        guard let id = firstRunGrantRequestID, value.receipt.requestId == id else { return false }
        firstRunGrantRequestID = nil
        return value.committedAt != nil && !value.supersededByLaterConsent && value.receipt.code == .ok
    }
    /// A user-triggered read only. Its completion cannot replace accepted permission facts.
    public func inspectConsent() async {
        guard canInspect, !Task.isCancelled else { return }
        let token = UUID(); inspectionToken = token; notice = .checking; changed()
        guard inspectionToken == token, !Task.isCancelled else { return }
        do {
            _ = try await commands.inspectConsent()
            guard inspectionToken == token else { return }
            inspectionToken = nil
            if case .waitingForFacts = phase { notice = .waitingForFacts }
            else if case .checking = notice { notice = .waitingForFacts }
        } catch {
            guard inspectionToken == token else { return }
            inspectionToken = nil; notice = .requestFailed
        }
        changed()
    }

}

// MARK: - First-run scan (owner 11-12, D216)

/// The reader's state as the first-run page shows it. `waiting` and `slow` carry the seconds waited.
public enum FirstRunEngineState: Equatable, Sendable { case starting, waiting(Int), slow(Int), ready, failed }
/// One tool row of the scan. `reading` and `slowReading` carry the seconds waited; every other case is a result.
public enum FirstRunToolStatus: Equatable, Sendable {
    case finding, waitingForEngine, reading(Int), slowReading(Int)
    case read, readAfterDone, signInNeeded, unsupportedLogin, couldNotRead, notRead, notSaved, notReadable
    /// False while the row is still waiting for something; true for every result (a timeout counts: it never blocks).
    public var isSettled: Bool {
        switch self {
        case .finding, .waitingForEngine, .reading, .slowReading: return false
        default: return true
        }
    }
}
/// Why Done cannot be pressed yet (owner 11-12 answer 3: the reason is always shown).
public enum FirstRunDoneBlock: Equatable, Sendable { case engineStarting, engineFailed, chooseOne }

extension ScopeConsentController {
    /// Seconds a reader may take for one tool before its row says "couldn't read" (E3).
    public static let firstRunToolTimeout = 15
    /// The reader should answer the handshake within this many seconds (E3); past it the page says how long it has waited.
    public static let firstRunHandshakeTarget = 3
    /// After this long the page says the reader is much slower than usual.
    public static let firstRunSlowEngine = 15
    /// A single tool starts saying how long it has been reading after this many seconds.
    public static let firstRunSlowTool = 5

    private func secondsSince(_ date: Date?) -> Int {
        guard let date else { return 0 }
        return max(0, Int(clock().timeIntervalSince(date)))
    }
    /// The local check of which tools are here (E2); it only lists rows early, the reader's rows decide (SET-9-37).
    public func setFirstRunPresence(_ ids: [String]) { firstRunPresence = ids; changed() }
    public var firstRunPresenceDone: Bool { firstRunPresence != nil }
    public func setFirstRunEngineFailed(_ failed: Bool) {
        guard firstRunEngineFailedFlag != failed else { return }
        firstRunEngineFailedFlag = failed
        if !failed { firstRunDraftStartedAt = clock() }
        changed()
    }
    /// One clock step for the page's timers; the view calls it every second while the scan runs.
    public func firstRunTick() { changed() }
    public var firstRunEngine: FirstRunEngineState {
        if firstRunEngineFailedFlag { return .failed }
        if facts != nil { return .ready }
        let waited = secondsSince(firstRunDraftStartedAt)
        if waited >= Self.firstRunSlowEngine { return .slow(waited) }
        return waited >= Self.firstRunHandshakeTarget ? .waiting(waited) : .starting
    }
    /// The rows the page lists: the reader's own once they exist, the local presence check before that.
    public var firstRunListTools: [FirstRunTool] {
        if facts != nil { return firstRunTools }
        return (firstRunPresence ?? []).map { FirstRunTool(tool: $0, scopes: [], routes: [], block: nil, promptsKeychain: false) }
    }
    /// Supported tools this Mac does not have, for the "Not on this Mac" line; empty until the local check ran.
    public var firstRunNotFound: [String] {
        guard firstRunPresence != nil || facts != nil else { return [] }
        let here = Set(firstRunListTools.map(\.tool))
        return FirstRunPresenceCatalogue.tools.map(\.id).filter { !here.contains($0) }
    }
    public func firstRunToolStatus(_ tool: String) -> FirstRunToolStatus {
        guard facts != nil else { return firstRunPresence?.contains(tool) == true ? .waitingForEngine : .finding }
        guard let entry = firstRunTools.first(where: { $0.tool == tool }) else { return .notReadable }
        if entry.block == .unsupportedLogin { return .unsupportedLogin }
        if entry.block == .notSignedIn { return .signInNeeded }
        if !entry.canRead { return .notReadable }
        if isFirstRunRefused(tool) { return .notSaved }
        if !isFirstRunToolChosen(tool) { return .notRead }
        if rowReadings[tool]?.isEmpty == false || rowStates[tool] == .fresh || rowStates[tool] == .stale { return .read }
        if entry.promptsKeychain { return .readAfterDone }
        if rowStates[tool] == .failed { return .couldNotRead }
        // Once the reader's rows are in, a tool is still being read only while its own row says pending; a row in any other
        // state (needs consent, empty, ...) or no row at all is an answer, not something to wait for.
        if rowConsent != nil, rowStates[tool] != .pending { return .read }
        let waited = secondsSince(firstRunToolRetryAt[tool] ?? firstRunEngineReadyAt)
        if waited >= Self.firstRunToolTimeout { return .couldNotRead }
        return waited >= Self.firstRunSlowTool ? .slowReading(waited) : .reading(waited)
    }
    /// The honest count: rows with a result over rows listed.
    public var firstRunProgress: (done: Int, total: Int) {
        let tools = firstRunListTools
        return (tools.filter { firstRunToolStatus($0.tool).isSettled }.count, tools.count)
    }
    /// True once the local check ran and every listed row has a result (or the reader failed to start).
    public var firstRunScanSettled: Bool {
        guard firstRunPresence != nil else { return false }
        if firstRunEngineFailedFlag { return true }
        guard facts != nil else { return false }
        let progress = firstRunProgress
        return progress.done == progress.total
    }
    public var firstRunDoneBlock: FirstRunDoneBlock? {
        switch firstRunEngine {
        case .ready: return firstRunChoiceSatisfied ? nil : .chooseOne
        case .failed: return .engineFailed
        default: return .engineStarting
        }
    }
    /// Done stays disabled until the reader answered the handshake: the choices are saved through it (FR-9-10).
    public var firstRunCanFinish: Bool { firstRunDoneBlock == nil }
    public func retryFirstRunEngine() { onRetryEngine?() }
    public func lookAgainForTools() { onLookAgain?() }
    /// One row's "Try again": its 15 seconds start over; the reader is asked to read it.
    public func retryFirstRunTool(_ tool: String) {
        firstRunToolRetryAt[tool] = clock(); onRetryTool?(tool); changed()
    }
    /// Test seam: put an engine row's state and readings in place without building a wire snapshot.
    func setRowForTesting(_ tool: String, state: RowsState, readings: [FirstRunReading] = [], code: String? = nil, lastCause: String? = nil) {
        rowCodes[tool] = code.flatMap { RowsCode(rawValue: $0) }
        rowCauses[tool] = nil
        rowLastCauses[tool] = lastCause.flatMap { RowsCode(rawValue: $0) }
        rowStates[tool] = state; rowReadings[tool] = readings.isEmpty ? nil : readings; changed()
    }
}
