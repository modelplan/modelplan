// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanSettings
import ModelPlanWire

/// #3761: the offer of the two tool plugins at the end of the first run, one line per tool. It lives as long as the
/// first-run page and installs through the consent controller, as Settings does: nothing is sent before the confirmation.
@MainActor final class FirstRunPluginOffer {
    private static let tools: [WirePluginTool] = [.codex, .claudeCode]
    private enum State {
        case confirm(UUID), sending, unverified, result(WirePluginInstallStatus)
        var confirmation: UUID? { if case .confirm(let id) = self { id } else { nil } }
    }
    private let controller: ScopeConsentController
    /// False when the first run was shown before: the offer does not come back.
    private let eligible: Bool
    /// Whether the tool's plugin is installed. Nil where the app cannot tell, and then nothing is offered.
    private let installed: @MainActor (WirePluginTool) -> Bool?
    /// The lines that have stood on the page. A line stays, also once its plugin is installed.
    private var offered: Set<String> = []
    private var states: [String: State] = [:]
    /// The tool whose request the controller's plugin phase is about; nil when it is about none of this page's.
    private var asked: WirePluginTool?
    private var confirmed = false

    init(controller: ScopeConsentController, eligible: Bool, installed: @escaping @MainActor (WirePluginTool) -> Bool?) {
        self.controller = controller
        self.eligible = eligible
        self.installed = installed
    }

    /// Takes over what the controller says of this page's own request.
    func observe() {
        guard let tool = asked else { return }
        let key = tool.rawValue
        switch controller.pluginPhase {
        // After the confirming press the question stands until the controller starts to send.
        case .confirmation(let id, let other) where other == tool && (!confirmed || states[key]?.confirmation == id):
            states[key] = .confirm(id)
        case .sending where confirmed: states[key] = .sending
        case .unverified where confirmed: states[key] = .unverified
        case .result(let other, let status) where other == tool && confirmed: states[key] = .result(status)
        case .idle:
            // A privacy clear while the request is on its way leaves no answer that could confirm it.
            if case .sending? = states[key] { states[key] = .unverified }
            else if states[key]?.confirmation != nil { states[key] = nil }
            asked = nil
        default:
            // Another request, from Settings, has taken the controller over.
            if states[key]?.confirmation != nil { states[key] = nil }
            asked = nil
        }
    }

    /// One press on an offer line. `id` is the plugin's wire name.
    func perform(id: String, step: String) {
        guard offered.contains(id), let tool = Self.tools.first(where: { $0.rawValue == id }) else { return }
        switch step {
        case "install":
            if case .result(.installed)? = states[id] { return }
            guard controller.canRequestPlugin, states[id]?.confirmation == nil else { return }
            states = states.filter { $0.value.confirmation == nil }
            asked = tool
            confirmed = false
            controller.requestPluginInstall(tool)
            observe()
        case "confirm":
            guard asked == tool, !confirmed, controller.canRequestPlugin,
                  let request = states[id]?.confirmation else { return }
            confirmed = true
            Task { [controller] in await controller.confirmPluginInstall(request) }
        case "cancel":
            guard asked == tool, states[id]?.confirmation != nil else { return }
            controller.cancelPluginConfirmation()
            observe()
        default: return
        }
    }

    /// The page closes: an unanswered question goes with it, so that Settings does not show it.
    func close() {
        guard let tool = asked, states[tool.rawValue]?.confirmation != nil else { return }
        controller.cancelPluginConfirmation()
        asked = nil
    }

    /// The lines of the page. `ready` names the tools that are on this Mac with an allowed sign-in, and is empty until
    /// the first run is at its end.
    func lines(ready: Set<String>, language: SettingsLanguage) -> [[String: Any]] {
        Self.tools.compactMap { tool -> [String: Any]? in
            let id = tool.rawValue
            guard let provider = GeneratedProviders.catalogue.provider(idOrAlias: id)?.id, ready.contains(provider) else { return nil }
            if !offered.contains(id) {
                guard eligible, controller.canRequestPlugin, installed(tool) == false else { return nil }
                offered.insert(id)
            }
            var text = PluginWords.note(tool)
            var keys: [[String: Any]] = []
            let install: [String: Any] = ["step": "install",
                "label": WireCatalogue.sentence("general.install", locale: language.rawValue)!,
                "spoken": PluginWords.installName(tool).value(language), "enabled": controller.canRequestPlugin]
            switch states[id] {
            case nil: keys = [install]
            case .confirm?:
                text = PluginWords.question(tool)
                keys = [["step": "confirm", "label": PluginWords.confirm.value(language), "enabled": controller.canRequestPlugin],
                        ["step": "cancel", "label": PluginWords.cancel.value(language), "enabled": true]]
            case .sending?: text = PluginWords.sending
            case .unverified?: text = PluginWords.unverified; keys = [install]
            case .result(let status)?:
                text = PluginWords.result(tool, status)
                if status != .installed { keys = [install] }
            }
            return ["tool": id, "text": text.value(language), "keys": keys]
        }
    }
}
