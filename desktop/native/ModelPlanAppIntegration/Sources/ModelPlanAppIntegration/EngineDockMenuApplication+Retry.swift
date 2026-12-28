// SPDX-License-Identifier: MIT
import ModelPlanDock
import ModelPlanSettings

extension EngineDockMenuApplication {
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

    /// MENU-50: one problem line, with the latest answer to Refresh when there is one.
    func diagnosticMenuItem(_ facts: [ProviderDiagnosticFact], language: SettingsLanguage,
                            openDiagnostics: (() -> Void)?) -> DockMenuPresentationItem? {
        let everyTool = scopeConsentEntry.controller.retryNotice(tool: ScopeConsentController.everyTool)
        var answers = [String: String]()
        for fact in facts where answers[fact.providerID] == nil {
            let own = composition.accountMembers.members.filter { $0.rowID == fact.providerID }.map(\.id)
            let visible = own.first { isVisibleForRefresh($0) }
            let answer = retryAnswer(tool: fact.providerID, member: visible ?? own.first)?.short
                ?? visible.flatMap { _ in everyTool?.next(of: fact.providerID) }
            answers[fact.providerID] = answer?.value(language)
        }
        let english = language == .english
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
