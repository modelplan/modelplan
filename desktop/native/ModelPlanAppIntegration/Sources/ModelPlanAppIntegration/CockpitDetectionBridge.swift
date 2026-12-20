// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanSettings

/// b8-owner-55 (D549): the host side of the cockpit's `detected` message. The engine's consent facts say which supported
/// tools this Mac has; they arrive even when no subscription exists yet (the cockpit query is refused until one is read),
/// so the empty cockpit can say "Codex detected, not connected" and open that tool's Settings row. Detected tools that
/// already read (waiting for their first account) are left out: they are connected, not something to set up.
@MainActor final class CockpitDetectionBridge {
    private weak var coordinator: EngineCockpitCoordinator?
    private let controller: ScopeConsentController
    init(coordinator: EngineCockpitCoordinator, controller: ScopeConsentController) {
        self.coordinator = coordinator; self.controller = controller
        // The bridge lives as long as the app's cockpit; the observer holds it weakly.
        controller.observe { [weak self] in self?.refresh() }
        refresh()
    }
    /// Detected tools first, then the supported ones this Mac lacks, each in engine order; at most 32. Nil before any facts.
    static func tools(settingsTools: [(tool: String, detected: Bool)], hasFacts: Bool, isReading: (String) -> Bool) -> [CockpitDetectedTool]? {
        guard hasFacts else { return nil }
        var seen = Set<String>(), result = [CockpitDetectedTool]()
        let ordered = settingsTools.filter { $0.detected } + settingsTools.filter { !$0.detected }
        for tool in ordered {
            let id = tool.tool.lowercased()
            guard seen.insert(id).inserted, !(tool.detected && isReading(tool.tool)) else { continue }
            let value = CockpitDetectedTool(id: id, name: SettingsScopeConsentView.toolName(tool.tool).english, detected: tool.detected)
            guard value.isValidForPage else { continue }
            result.append(value)
            if result.count == 32 { break }
        }
        return result
    }
    /// No tool reads, so the engine refuses the cockpit query (it needs at least one allowed scope) and no display will come.
    static func isIdle(settingsTools: [String], isReading: (String) -> Bool) -> Bool { !settingsTools.contains(where: isReading) }
    func refresh() {
        let entries: [(tool: String, detected: Bool)] = controller.settingsTools.map { (tool: $0.tool, detected: $0.detected) }
        guard let tools = Self.tools(settingsTools: entries, hasFacts: controller.facts != nil,
                                     isReading: { [controller] in controller.isToolReading($0) && ($0 != "antigravity" || controller.undecidedHistoryScope(forTool: $0) == nil) }) else {
            // A consent or store clear dropped the facts: the page forgets the tools it could name until new facts arrive.
            if coordinator?.detectedTools != nil { coordinator?.detectedTools = [] }
            coordinator?.detectedIdle = false
            return
        }
        coordinator?.detectedTools = tools.map { tool in
            guard tool.detected else { return tool }
            let routes = controller.facts?.scopes.compactMap { scope -> String? in
                guard scope.tool == tool.id, scope.detected, !scope.retired, scope.disabledReason == nil,
                      !scope.cleanupPending, scope.state != .denied else { return nil }
                switch scope.route {
                case .runtimeRpc: return "runtime"
                case .statusLine: return "status"
                case .savedLoginApi: return "saved-login"
                default: return nil
                }
            } ?? []
            return CockpitDetectedTool(id: tool.id, name: tool.name, detected: true,
                                       quotaSources: controller.deckQuotaSources(forTool: tool.id),
                                       quotaLocations: Set(routes).sorted(),
                                       historyConsentPending: tool.id == "antigravity" && controller.isToolReading(tool.id) && controller.undecidedHistoryScope(forTool: tool.id) != nil)
        }
        coordinator?.detectedIdle = Self.isIdle(settingsTools: entries.map(\.tool), isReading: { [controller] in controller.isToolReading($0) })
    }
}
