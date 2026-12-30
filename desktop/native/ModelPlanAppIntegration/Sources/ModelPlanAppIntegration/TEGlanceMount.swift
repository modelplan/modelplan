// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanTEShell
import ModelPlanWire

/// A press owns the outline until cancellation or the Deck's arrival. The panel never takes focus or input.
@MainActor final class TEPlaceCue {
    // Both finishes use the same Deck geometry. Read its plate once, before the first outline is drawn.
    private static let radiusPerPoint: CGFloat = {
        guard let scene = try? TEShellScene.bundled("silver"),
              let radius = scene.uniforms["uPlateR"]?.first, let width = scene.size.first, width > 0 else { return 0 }
        return CGFloat(radius / width)
    }()
    private(set) var outline: NSPanel?
    private var held: TEDeckArrival?
    private var wait: Task<Void, Never>?
    /// The subscription the waiting Deck will show. A tile can change it before the window exists.
    var pendingScope: TEDeckScope?
    private var ticket = 0
    var waiting: Bool { wait != nil }
    var pressed: TEDeckArrival? { held }

    func press(_ arrival: TEDeckArrival?) {
        guard !waiting else { return }
        cancel()
        held = arrival
        guard let arrival, arrival.far else { return }
        let panel = NSPanel(contentRect: arrival.target, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.level = .floating
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
        panel.contentView?.wantsLayer = true
        if let layer = panel.contentView?.layer {
            layer.cornerRadius = Self.radiusPerPoint * arrival.target.width
            layer.borderWidth = 1
            layer.borderColor = NSColor.black.cgColor
            let inner = CALayer()
            inner.frame = layer.bounds.insetBy(dx: 1, dy: 1)
            inner.cornerRadius = max(0, layer.cornerRadius - 1)
            inner.borderWidth = 1
            inner.borderColor = NSColor.white.cgColor
            layer.addSublayer(inner)
        }
        outline = panel
        panel.orderFrontRegardless()
    }

    func cancel() {
        ticket += 1
        wait?.cancel()
        wait = nil
        pendingScope = nil
        held = nil
        outline?.orderOut(nil)
        outline = nil
    }

    func release(open: @escaping @MainActor (TEDeckArrival?) -> Void) {
        release(scope: nil) { arrival, _ in open(arrival) }
    }

    func release(scope: TEDeckScope?, open: @escaping @MainActor (TEDeckArrival?, TEDeckScope?) -> Void) {
        wait?.cancel()
        wait = nil
        var arrival = held
        held = nil
        guard let delay = arrival?.delay, delay > .zero else {
            cancel()
            open(arrival, scope)
            return
        }
        pendingScope = scope
        let current = ticket
        arrival?.finished = { [weak self] in
            if self?.ticket == current { self?.cancel() }
        }
        wait = Task { @MainActor [weak self, arrival] in
            do { try await Task.sleep(for: delay) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.wait = nil
            if arrival?.keepsOutline != true { self.outline?.orderOut(nil); self.outline = nil }
            let selected = self.pendingScope
            self.pendingScope = nil
            open(arrival, selected)
        }
    }
}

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
            // #3188: Settings follows the Glance this press closes.
            addSubscription: { [weak self] in self?.teGlance?.surfaceFollows(); addSubscription() },
            manageSubscriptions: { [weak self] in
                self?.teGlance?.surfaceFollows()
                self?.openGlanceSubscriptions()
            },
            reviewConsent: reviewConsent,
            deckPlace: { [weak self] in
                guard let frame = (self?.teGlance as? TEGlanceWindow)?.placement?.frame else { return nil }
                return deckPlace(frame)
            }))
        // The medium widget listens to the same rows (#2971).
        let widget = surfaces.onChange
        surfaces.onChange = { [weak content] in widget?(); content?.refresh() }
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
                              names: names, now: now, chinese: chinese, countsUsed: countsUsed)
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
