// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanSettings

@MainActor public final class EngineDockInteractionBinding {
    private weak var host: (any DockInteractionHostPort)?
    private let application: SettingsApplicationCoordinator
    private let controller: DockInteractionController
    /// The product adapter resolves this displayed member to an admitted refresh request.
    public var onActivate: ((String) -> Void)?
    private var active = false
    private var installed = false
    private var generation: UInt64 = 0

    public init(host: any DockInteractionHostPort, application: SettingsApplicationCoordinator,
                scheduler: any DockEdgeScheduling, clock: @escaping () -> TimeInterval) {
        self.host = host; self.application = application
        controller = DockInteractionController(clock: clock, scheduler: scheduler) { [weak host] in
            host?.interactionEnvironment() ?? .init(catalogue: [], preferences: .init(), targets: [], active: false)
        }
    }

    public func install() {
        guard !installed, let host else { return }
        installed = true
        controller.onOrderRequest = { [weak self] request in self?.submit(request) }
        controller.onActivate = { [weak self] id in
            guard let self, self.active else { return }
            self.onActivate?(id)
        }
        host.installInteraction(controller)
    }

    public func start() {
        guard !active else { return }
        install()
        guard installed else { return }
        active = true; generation &+= 1
        controller.start()
    }

    public func stop() {
        guard installed else { return }
        active = false; installed = false; generation &+= 1
        controller.onOrderRequest = nil
        controller.onActivate = nil
        controller.stop()
        host?.uninstallInteraction(controller)
    }

    // SET-9-42: Settings also lists accountless failed readers, which have no Dock card; only the Dock's own ids must match.
    private func submit(_ request: DockOrderRequest) {
        let token = generation
        Task { [weak self] in
            guard let self, self.active, self.generation == token else { return }
            let editor = self.application.editor
            // Invariant: a user's reorder is never dropped because an unrelated save is still in flight
            // (the editor refuses overlapping saves with editInProgress). Wait for it, then validate.
            // The bound is a monotonic deadline, checked on every wake-up before the editor state: a late wake-up
            // after expiry rejects the reorder even when the editor has just become idle.
            let deadline = ContinuousClock.now + .seconds(2)
            while editor.isSaving {
                try? await Task.sleep(for: .milliseconds(10))
                if ContinuousClock.now >= deadline { self.controller.orderRejected(request.id); return }
            }
            guard self.active, self.generation == token else { return }
            guard let snapshot = editor.snapshot,
                  snapshot.preferences.subscriptions == request.expected,
                  editor.context.subscriptions.map(\.id).filter(request.catalogue.contains) == request.catalogue,
                  let expectedOrder = try? request.expected.orderedIDs(in: request.catalogue) else {
                self.controller.orderRejected(request.id); return
            }
            do {
                let committed = try await editor.commit(.moveSubscription(request.movedID, to: request.position, expectedOrder: expectedOrder))
                guard self.active, self.generation == token else { return }
                guard editor.context.subscriptions.map(\.id).filter(request.catalogue.contains) == request.catalogue,
                      committed.preferences.subscriptions == request.proposed else {
                    self.controller.orderRejected(request.id); return
                }
                self.controller.orderAccepted(request.id, preferences: committed.preferences.subscriptions, catalogue: request.catalogue)
            } catch {
                guard self.active, self.generation == token else { return }
                self.controller.orderRejected(request.id)
            }
        }
    }
}
