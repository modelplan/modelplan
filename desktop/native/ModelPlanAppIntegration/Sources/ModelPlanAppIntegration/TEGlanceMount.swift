// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanWire

extension EngineDockMenuApplication {
    /// Management links go straight to Settings even when another tool awaits consent.
    func openGlanceSubscriptions() {
        Task { await settingsHost.present(paneID: "subscriptions", origin: .userInitiated) }
    }

    /// The native face in the Glance panel, fed by the engine's rows (`TEEngineSurfaces`) and the store's unread alerts.
    func mountNativeGlance(reviewConsent: @escaping @MainActor (String) -> Void, addSubscription: @escaping @MainActor () -> Void,
                           deckPlace: @escaping @MainActor (CGRect) -> CGPoint? = { _ in nil }) {
        let surfaces = composition.teSurfaces
        let content = TEGlanceNativeContent(environment: .init(
            display: {
                let display = surfaces.display
                return (display.surfaces.glance, display.countsUsed)
            },
            want: { surfaces.setGlance(on: $0) },
            alerts: { [weak self] names, now, chinese, countsUsed in
                self?.teGlanceAlerts(names: names, now: now, chinese: chinese, countsUsed: countsUsed)
                    ?? TEGlanceAlerts(rows: [], ids: [], update: nil, chinese: chinese)
            },
            acknowledge: { [weak self] ids, update in self?.acknowledgeTEAlerts(ids, update: update) },
            chinese: { [weak self] in (self?.composition.latestSettings?.effective.language ?? .fallback) == .chinese },
            dark: { [weak self] in
                TEAppearanceRule.glanceFinish(self?.composition.latestSettings?.snapshot.preferences,
                                              systemIsDark: TEAppearanceRule.systemIsDark(NSApp.effectiveAppearance)) == .black
            },
            zaiMarkEnabled: Bundle.main.object(forInfoDictionaryKey: "zaiMarkEnabled") as? Bool ?? false,
            now: { [weak self] in self?.composition.currentDate() ?? Date() },
            retiredReset: { [weak self] subject, now in
                guard let composition = self?.composition, case .available(let events) = composition.rowEvents else { return false }
                let members = EngineAccountMemberCatalogue(rows: composition.provider.dockContent.dockRows).members
                guard let member = members.first(where: { $0.id == subject.memberId }) else { return false }
                let matching = events.filter {
                    !$0.isResetCredit && $0.rowID == member.rowID && $0.expiresAt > now &&
                    ($0.planIDs?.contains(member.account.plan.id) ?? true)
                }
                return TEGlanceFace.isRetiredReset(subject, events: matching, clock: composition.contentProvider.newsClock, now: now)
            },
            // #3188: Settings follows the Glance this press closes.
            addSubscription: { [weak self] in self?.teGlance?.surfaceFollows(); addSubscription() },
            manageSubscriptions: { [weak self] in
                self?.teGlance?.surfaceFollows()
                self?.openGlanceSubscriptions()
            },
            viewUpdate: { [weak self] in
                guard let self, self.updateService != nil else { return }
                self.teGlance?.surfaceFollows()
                Task { await self.presentSettings(paneID: "about") }
            },
            reviewConsent: reviewConsent,
            deckPlace: { [weak self] in
                guard let frame = (self?.teGlance as? TEGlanceWindow)?.placement?.frame else { return nil }
                return deckPlace(frame)
            }))
        // The medium widget listens to the same rows (#2971).
        let widget = surfaces.onChange
        surfaces.onChange = { [weak content] in widget?(); content?.refresh() }
        let provider = composition.contentProvider
        let news = provider.onNewsTick
        provider.onNewsTick = { [weak content] in news?(); content?.refresh() }
        teGlanceContent = content
    }

    private func teGlanceAlerts(names: [String: String], now: Date, chinese: Bool, countsUsed: Bool) -> TEGlanceAlerts {
        // The same facts as the menu: nothing after a privacy clear or while the presentation is withdrawn.
        let live = composition.provider.dockContent.status != .cleared
        let content = live ? composition.presentedContent.snapshot : nil
        return TEGlanceAlerts(records: live ? composition.store.snapshot.rows?.projection.unread?.records ?? [] : [],
                              hidden: composition.latestSettings?.snapshot.preferences.subscriptions.hiddenIDs ?? [],
                              update: teUpdateAlert, inputs: content?.inputs ?? [],
                              runOuts: content?.presentationRows.mapValues(\.runOutTimes) ?? [:],
                              names: names, now: now, chinese: chinese, countsUsed: countsUsed,
                              canUpdate: updateService != nil)
    }

    private func acknowledgeTEAlerts(_ ids: [String], update: UUID?) {
        if let update { acknowledgeTEUpdate(update) }
        guard !ids.isEmpty, let delivery = composition.store.snapshot.delivery,
              let params = try? WireUnreadAcknowledgeParams(ids: ids) else { return }
        let client = composition.client
        // A lost request can be tried again. The next rows of the engine drive the lamps.
        Task { _ = try? await client.acknowledgeUnread(params, in: delivery, timeout: nil) }
    }
}
