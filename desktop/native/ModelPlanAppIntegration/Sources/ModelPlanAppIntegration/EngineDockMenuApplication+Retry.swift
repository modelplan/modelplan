// SPDX-License-Identifier: MIT
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

extension EngineDockMenuApplication {
    /// #3344: "Retry" on one tool's row. It starts a read, or the row says at once why not and when the engine asks again.
    func retryReading(_ tool: String) {
        let reason = lifecycleState?.reason.rawValue ?? "unmanaged"
        DiagnosticsLog.shared.info("retry", "pressed reason=\(reason)")
        sendOrHoldRetries([tool])
        // No reader, or nothing from it: start it again. The held press goes out when it is back.
        if let state = lifecycleState, state.osGateOpen, case .unavailable = state.presentation { lifecycleCoordinator?.retryPending() }
    }

    private func sendOrHoldRetries(_ tools: Set<String>) {
        if let state = lifecycleState, state.presentation != .ready { holdRetries(tools, state) }
        else { refreshRetries(tools) }
    }

    /// Keeps the presses until the app is ready and says on each row what that waits for. A closed OS gate (sleep, lock,
    /// no display) is one more wait: the press goes out once, when the gate is open and the reader is back (#4053).
    func holdRetries(_ tools: Set<String>, _ state: AppLifecycleState) {
        DiagnosticsLog.shared.info("retry", "held reason=\(state.reason.rawValue)")
        waitingRetries.formUnion(tools)
        let note = RetryNotice.waiting(Self.retryWait(state.reason))
        for tool in tools { scopeConsentEntry.controller.setRetryNotice(note, tool: tool) }
    }

    private static func retryWait(_ reason: AppLifecycleState.Reason) -> RetryNotice.Wait {
        switch reason {
        case .preparing, .engineStarting, .ready, .terminating: return .readerStart
        case .awaitingRows: return .readings
        case .awaitingConsent: return .permissionCheck
        // A closed OS gate stops the reader.
        case .engineUnavailable, .paused: return .reader
        case .consentUnavailable: return .failedPermissionCheck
        case .rowsUnavailable: return .failedReadings
        }
    }

    func refreshRetries(_ tools: Set<String>) {
        let controller = scopeConsentEntry.controller
        let delivery = lifecycleState?.delivery, closures = gateClosures
        var running: [String: RetryNotice] = [:]
        for tool in tools { running[tool] = controller.beginRetry(tool: tool) }
        // Asked right before the request leaves: the hidden list goes out first, and the app can move on meanwhile.
        let proceed: @MainActor () -> Bool = { [weak self] in
            guard let self, !self.terminating else {
                DiagnosticsLog.shared.info("retry", "dropped stopped")
                return false
            }
            // The app moved on before the request: the press waits again, or goes to the reader that is there now.
            guard !self.lifecyclePaused, self.gateClosures == closures, self.lifecycleState?.delivery == delivery else {
                DiagnosticsLog.shared.info("retry", self.gateClosures == closures ? "deferred delivery" : "deferred gate")
                self.sendOrHoldRetries(tools)
                return false
            }
            DiagnosticsLog.shared.info("retry", "request")
            return true
        }
        DiagnosticsLog.shared.info("retry", "queued")
        Task { [weak self] in
            DiagnosticsLog.shared.info("retry", "task")
            guard let self else {
                DiagnosticsLog.shared.info("retry", "dropped stopped")
                return
            }
            await self.composition.refresh(proceed: proceed, onResult: { result in
                guard !self.terminating else {
                    DiagnosticsLog.shared.info("retry", "dropped stopped")
                    return
                }
                // The reader was stopped or replaced while it had the request, so the next one has not been asked.
                guard self.gateClosures == closures, self.lifecycleState?.delivery == delivery else {
                    DiagnosticsLog.shared.info("retry", self.gateClosures == closures ? "deferred delivery" : "deferred gate")
                    return self.sendOrHoldRetries(tools)
                }
                switch result {
                case .success(let reply):
                    for tool in tools {
                        let scope = reply.scheduled.first { $0.scope == tool + ".runtime_usage" }
                        let decision = scope.map { $0.disabledReason?.rawValue ?? "scheduled" } ?? "missing"
                        DiagnosticsLog.shared.info("retry", "reply runtime=\(DiagnosticsLog.safeID(decision))")
                        controller.setRetryNotice(RetryNotice.reply(reply.scheduled, tool: tool), tool: tool, continuing: running[tool])
                    }
                case .failure:
                    DiagnosticsLog.shared.info("retry", "failed")
                    // The reader went down with the request: the press waits for it, and no row says it did not answer.
                    if self.lifecyclePaused { return self.sendOrHoldRetries(tools) }
                    for tool in tools { controller.setRetryNotice(.unanswered, tool: tool) }
                }
            })
        }
    }

    func installRetryNotices() {
        // D41 and D380: a Keychain card asks for access. Other cards request a foreground read.
        composition.dock.cardActionRequested = { [weak self] id in
            guard let self else { return }
            let vendor = self.currentSettingsContext.subscriptions.first { $0.id == id }?.vendor
            let claude = SettingsConnectionTool.claude.rawValue
            if self.scopeConsentEntry.controller.needsKeychainAccess, vendor == nil || vendor == claude {
                Task { await self.scopeConsentEntry.controller.allowKeychain() }
            } else if let vendor, self.scopeConsentEntry.controller.needsKeychainAccess(tool: vendor), vendor != claude {
                Task { await self.scopeConsentEntry.controller.allowKeychain(tool: vendor) }
            } else if let tool = self.composition.accountMembers.members.first(where: { $0.id == id })?.rowID ?? vendor {
                self.retryReading(tool)
            } else {
                Task { await self.composition.refresh() }
            }
        }
        composition.dock.retryAnswer = { [weak self] id in
            guard let self, let tool = self.composition.accountMembers.members.first(where: { $0.id == id })?.rowID else { return nil }
            return self.retryAnswer(tool: tool, member: id)?.text
        }
        scopeConsentEntry.controller.onRetryNoticesChanged = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.terminating, self.liveStatusMenu != nil else { return }
                self.composition.dock.refreshOpenCard()
                self.renderMenu()
            }
        }
    }

    private func retryAnswer(tool: String, member: String?) -> RetryNotice? {
        guard let notice = scopeConsentEntry.controller.retryNotice(tool: tool) else { return nil }
        if notice.promisesRead, let member, !isVisibleForRefresh(member) { return nil }
        return notice
    }

    /// MENU-50: one problem line. TE shows it as the answer to a press of Refresh.
    func diagnosticMenuItem(language: SettingsLanguage, admitted: [String: DockContentRow],
                            history: ProviderReadHistory, onlyWithAnswer: Bool, unavailable: Set<String>,
                            openDiagnostics: (() -> Void)?) -> DockMenuPresentationItem? {
        let everyTool = scopeConsentEntry.controller.retryNotice(tool: ScopeConsentController.everyTool)
        if onlyWithAnswer && everyTool == nil { return nil }
        let english = language == .english
        let content = composition.provider.dockContent
        // D636: accountless failures are Settings-only until the tool has been read here.
        var facts = (content.menuRows + content.dockRows).compactMap { row -> ProviderDiagnosticFact? in
            guard row.state == .failed, row.accounts.isEmpty, history.hasRead(row.id),
                  !ReaderCause.notOpen(row.reason.code.rawValue, tool: row.id) else { return nil }
            return .init(providerID: row.id, name: english ? row.name.en : row.name.zh, condition: .failed)
        }
        for member in composition.accountMembers.members {
            guard let row = admitted[member.id] else { continue }
            let condition: ProviderDiagnosticCondition
            switch row.cardReadingState {
            // D943: a tool that is only not open is no problem to report; its old reading says its age itself.
            case .errorLastGood where ReaderCause.notOpen(member.account.lastFailure?.code.rawValue, tool: member.rowID): condition = .normal
            case .ok: condition = unavailable.contains(member.id) ? .refreshUnavailable : .normal
            case .loading: condition = .loading
            case .stale: condition = .stale
            case .errorLastGood: condition = .failed
            case .error:
                if member.row.consent == .denied || member.row.consent == .unset || member.row.state == .needsConsent || member.row.state == .needsKeychain {
                    condition = .permission
                } else if member.row.state == .failed {
                    condition = history.hasRead(member.rowID) ? .failed : .normal
                } else { condition = .normal }
            }
            let provider = english ? member.row.name.en : member.row.name.zh
            facts.append(.init(providerID: member.rowID, name: provider, condition: condition))
        }
        var answers = [String: String]()
        for fact in facts where answers[fact.providerID] == nil {
            let own = composition.accountMembers.members.filter { $0.rowID == fact.providerID }.map(\.id)
            let visible = own.first { isVisibleForRefresh($0) }
            let answer = retryAnswer(tool: fact.providerID, member: visible ?? own.first)?.short
                ?? visible.flatMap { _ in everyTool?.next(of: fact.providerID) }
            answers[fact.providerID] = answer?.value(language)
        }
        let diagnostics = ProviderDiagnosticSummary.lines(facts, answers: answers, english: english)
        let answered = ProviderDiagnosticSummary.lines(facts.filter { $0.condition != .permission && answers[$0.providerID] != nil },
                                                       answers: answers, english: english).first
        let general = answered == nil ? everyTool : nil
        let problems = Set(facts.filter { $0.condition.rawValue >= ProviderDiagnosticCondition.stale.rawValue }.map(\.providerID))
        let beside = general?.besideProblem(of: problems)?.value(language)
        if diagnostics.count == 1 {
            let title = [diagnostics[0], beside].compactMap { $0 }.joined(separator: " · ")
            return .init(title: title, action: openDiagnostics)
        }
        if diagnostics.count > 1 {
            let count = EngineRowsText.subscriptionProblems(diagnostics.count).value(language)
            let title = [count, answered ?? beside].compactMap { $0 }.joined(separator: " · ")
            return .init(title: title, action: openDiagnostics)
        }
        return general.map { .init(title: $0.text.value(language)) }
    }

    func beginMenuRefreshAnswers() -> @MainActor (Result<EngineMenuRefreshResult, Error>) -> Void {
        let controller = scopeConsentEntry.controller
        let failed = composition.provider.dockContent.settingsRows.filter { row in
            row.state == .failed || row.state == .needsAction ||
                row.accounts.contains { $0.lastFailure.map { $0.code.rawValue != "ok" } ?? false }
        }.map(\.id)
        let tools = Set(failed + [ScopeConsentController.everyTool])
        controller.setRetryNotice(nil, tool: ScopeConsentController.everyTool)
        var running: [String: RetryNotice] = [:]
        for tool in tools { running[tool] = controller.beginRetry(tool: tool) }
        return { result in
            for tool in tools {
                switch result {
                case .success(let reply):
                    let notice = RetryNotice.reply(reply.scheduled, tool: tool == ScopeConsentController.everyTool ? nil : tool)
                    controller.setRetryNotice(notice, tool: tool, continuing: running[tool])
                case .failure:
                    controller.setRetryNotice(.unanswered, tool: tool)
                }
            }
        }
    }
}
