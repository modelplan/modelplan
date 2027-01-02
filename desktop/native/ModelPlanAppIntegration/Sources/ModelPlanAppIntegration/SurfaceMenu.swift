// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanSettings

enum SurfaceMenu {
    case deck(moved: Bool)
    case widget
    case status(hasUpdate: Bool, quotaBarOn: Bool = false, recovery: SettingsText? = nil, problem: DockMenuPresentationItem? = nil)
    case application
    case dockIcon(deckOpen: Bool)

    enum Key {
        case problem, update, recovery, refresh, openDeck, openGlance, putBack, close, size, autoCollapse, hideQuotaBar
        case showQuotaBar, findQuotaBar, settings, about, help, feedback, quit, separator, closeDeck

        var text: SettingsText? {
            switch self {
            case .problem, .update, .recovery, .separator: return nil
            case .refresh: return EngineRowsText.refresh
            case .openDeck: return EngineRowsText.openCockpit
            case .openGlance: return EngineRowsText.openGlance
            case .putBack: return EngineRowsText.putBack
            case .close: return EngineRowsText.contextClose
            case .closeDeck: return EngineRowsText.closeDeck
            case .size: return EngineRowsText.size
            case .autoCollapse: return EngineRowsText.autoCollapse
            case .hideQuotaBar: return EngineRowsText.hideQuotaWidget
            case .showQuotaBar: return EngineRowsText.showQuotaWidget
            case .findQuotaBar: return EngineRowsText.findQuotaWidget
            case .settings: return EngineRowsText.settings
            case .about: return EngineRowsText.about
            case .help: return EngineRowsText.help
            case .feedback: return FeedbackCopy.menuItem
            case .quit: return EngineRowsText.quit
            }
        }
    }

    var keys: [Key] {
        switch self {
        case .deck(let moved):
            return [.openGlance] + (moved ? [.putBack] : []) + [.close, .separator, .settings, .help]
        case .widget:
            return [.size, .autoCollapse, .hideQuotaBar, .separator, .settings, .help]
        case .application:
            return [.about, .settings, .close, .separator, .quit]
        case .dockIcon(let deckOpen):
            return deckOpen ? [.closeDeck] : []
        case .status(let hasUpdate, let quotaBarOn, let recovery, let problem):
            var rows: [Key] = recovery == nil && problem != nil ? [.problem] : []
            if hasUpdate { rows += [.update, .separator] }
            if recovery != nil { rows += [.recovery, .refresh, .separator] }
            rows += [.openDeck, .openGlance, .showQuotaBar]
            if quotaBarOn { rows.append(.findQuotaBar) }
            return rows + [.separator, .settings, .about, .help, .feedback, .separator, .quit]
        }
    }

    @MainActor func items(language: SettingsLanguage, actions: [Key: () -> Void],
                          checked: [Key: Bool] = [:], sizeMenu: NSMenu? = nil,
                          update: DockMenuPresentationItem? = nil) -> [DockMenuPresentationItem] {
        keys.map { key in
            if key == .update, let update { return update }
            if key == .problem, case .status(_, _, _, let problem?) = self { return problem }
            if key == .recovery, case .status(_, _, let recovery, _) = self {
                return .init(title: recovery?.value(language))
            }
            let title = key.text?.value(language)
            if key == .quit {
                return .init(title: title, keyEquivalent: "q", target: NSApplication.shared,
                             selector: #selector(NSApplication.terminate(_:)))
            }
            var id: String?
            var shortcut = ""
            switch self {
            case .deck, .dockIcon: break
            case .widget: id = "dock.menu.\(key)"
            case .application:
                if key == .settings { shortcut = "," }
                if key == .close {
                    // A nil target sends Close through the front window's responder chain.
                    return .init(title: title, keyEquivalent: "w", selector: #selector(NSWindow.performClose(_:)))
                }
            case .status:
                switch key {
                case .openDeck: id = "status.openDeck"
                case .openGlance: id = "status.openGlance"; shortcut = "\r"
                case .showQuotaBar: id = "status.showQuotaWidget"
                case .findQuotaBar: id = "status.findQuotaWidget"
                case .settings: shortcut = ","
                case .help: id = "status.help"
                case .feedback: id = "status.sendFeedback"
                default: break
                }
            }
            return .init(title: title, accessibilityID: id, keyEquivalent: shortcut, checked: checked[key],
                         submenu: key == .size ? sizeMenu : nil, action: actions[key])
        }
    }
}
