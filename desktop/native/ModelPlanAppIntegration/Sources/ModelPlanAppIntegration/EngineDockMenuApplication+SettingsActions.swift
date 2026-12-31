// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanCore
import ModelPlanEngineClient
import ModelPlanDock
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

extension EngineDockMenuApplication {
    public func presentSettings(paneID: String? = nil) async { await settingsHost.present(paneID: paneID) }
    /// b8-owner-55 (D549): the cockpit's empty state: Settings › Subscriptions, then the row or section the page named
    /// (`supported`, `detected` or a detected tool's id), highlighted.
    /// A management link keeps the selected account, including a tool with a pending consent request.
    public func presentSettingsRow(_ key: String) async {
        await settingsHost.present(paneID: "subscriptions", origin: .userInitiated,
                                   subscriptionFocus: key)
    }
    func openEmptyWidgetTarget() {
        Task { await settingsHost.present(paneID: "subscriptions", origin: .userInitiated) }
    }
    func openEmptyGlanceTarget() {
        Task { await settingsHost.present(paneID: "subscriptions", origin: .userInitiated) }
    }

    final class MemberRefreshBatch {
        var pending = 0
        var started = 0
        var reasons: [TEDiagnosticsSection.DeckRefreshSkip] = []

        func skipped(_ reason: TEDiagnosticsSection.DeckRefreshSkip) {
            if !reasons.contains(reason) { reasons.append(reason) }
        }

        var result: SettingsText {
            TEDiagnosticsSection.DeckRefreshSkip.summary(reasons)
        }
    }

    /// Owner D277 (CKP-ENG-27): the cockpit's Refresh is the widget ring's per-member re-read; `all` asks for every
    /// stable member. Unknown keys and unstable members change nothing (activateMember guards both).
    func refreshFromCockpit(_ key: String) {
        let batch = MemberRefreshBatch()
        if key == "all" {
            for member in composition.accountMembers.members where member.isStable {
                activateMember(member.id, batch: batch)
            }
        } else {
            activateMember(key, batch: batch)
        }
        if batch.pending == 0 { recordRefresh(batch.result) }
    }

    func isVisibleForRefresh(_ id: String) -> Bool {
        // The admitted engine snapshot retains hidden members. Visibility belongs to Settings.
        let snapshot = composition.presentedContent.snapshot
        guard let preferences = settings.editor.snapshot?.preferences else { return false }
        let visible = try? preferences.withoutUnstableMemberChoices(snapshot.subscriptions)
            .presentedSubscriptionIDs(snapshot.inputs.map(\.id))
        return visible?.contains(id) == true
    }

    func activateMember(_ id: String, batch: MemberRefreshBatch? = nil) {
        guard !terminating, !lifecyclePaused else {
            batch?.skipped(.paused)
            return
        }
        guard isVisibleForRefresh(id) else {
            batch?.skipped(.hiddenOrUnavailable)
            return
        }
        guard !memberRefreshInFlight.contains(id) else {
            batch?.skipped(.inFlight)
            return
        }
        _ = composition.dock.sweepRefresh(id)
        var handedOff = false
        defer { if !handedOff { composition.dock.resolveRefreshReadout(id) } }
        guard let member = composition.accountMembers.members.first(where: { $0.id == id && $0.isStable }),
              let delivery = composition.store.snapshot.delivery, composition.client.isCurrent(delivery) else {
            batch?.skipped(.engineUnavailable)
            return
        }
        guard let adapter = memberRefreshAdapter else {
            batch?.skipped(.unavailable)
            unavailableMemberRefreshes.insert(id); renderMenu(); return
        }
        let admission = adapter.admission(for: member, delivery: delivery, now: Date())
        guard admission == .ready else {
            batch?.skipped(admission == .deferred ? .deferred : .unavailable)
            if admission == .unavailable { unavailableMemberRefreshes.insert(id) }
            else { unavailableMemberRefreshes.remove(id) }
            renderMenu(); return
        }
        unavailableMemberRefreshes.remove(id)
        memberRefreshInFlight.insert(id)
        currentCockpitPage?()?.updateMemberRefreshInFlight(true)
        handedOff = true
        batch?.pending += 1
        Task { @MainActor [weak self, weak adapter] in
            guard let self else { return }
            var landed = true
            defer {
                self.memberRefreshInFlight.remove(id)
                self.currentCockpitPage?()?.updateMemberRefreshInFlight(!self.memberRefreshInFlight.isEmpty)
                if !landed { self.composition.dock.resolveRefreshReadout(id) }
                if let batch {
                    batch.pending -= 1
                    if batch.pending == 0, self.composition.store.snapshot.delivery == delivery,
                       self.composition.client.isCurrent(delivery) {
                        self.recordRefresh(batch.started > 0 ? Self.startedRefreshes(batch.started) : batch.result)
                    }
                }
            }
            guard let adapter, !self.terminating, !self.lifecyclePaused,
                  self.composition.client.isCurrent(delivery),
                  self.isVisibleForRefresh(id),
                  self.composition.accountMembers.members.contains(where: {
                      $0.id == id && $0.isStable && $0.rowID == member.rowID && $0.source == member.source &&
                      $0.account.subscriptionRef == member.account.subscriptionRef && $0.account.accountLocator == member.account.accountLocator
                  }),
                  adapter.admission(for: member, delivery: delivery, now: Date()) == .ready else {
                batch?.skipped(.changed)
                landed = false; return
            }
            do {
                if let batch, let adapter = adapter as? AppServerMemberRefreshAdapter {
                    let started = batch.started
                    try await adapter.request(member: member, delivery: delivery) { batch.started += 1 }
                    if batch.started == started { batch.skipped(.deferred) }
                } else {
                    try await adapter.request(member: member, delivery: delivery)
                    batch?.started += 1
                }
            }
            catch {
                landed = false
                batch?.skipped(.failed)
                guard !self.terminating, self.composition.client.isCurrent(delivery),
                      self.isVisibleForRefresh(id) else { return }
                self.unavailableMemberRefreshes.insert(id); self.renderMenu()
            }
        }
    }

    func handleNotificationPermission(_ request: SettingsHostRequest, current: SettingsSnapshot) {
        let effect = request.intent == .requestNotificationPermission
            ? notificationConsumer.requestPermission(snapshot: current)
            : notificationConsumer.committedConsent(request, snapshot: current)
        if case .requestAuthorization(let token) = effect, let service = notificationAuthorizationService {
            Task { [weak self] in
                let observed = await service.requestAuthorization()
                guard let self, !self.terminating else { return }
                self.notificationConsumer.receivedAuthorization(observed, request: token)
                var context = self.settings.editor.context
                context.notificationAuthorization = self.notificationConsumer.policy.authorization
                self.settings.update(context: context)
            }
        }
    }
}
