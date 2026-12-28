// SPDX-License-Identifier: MIT
import Foundation

/// D87 slice 6: where one fix button on a Subscriptions row leads. The Settings rows are real, wired controls,
/// so they carry the full set; the widget card and Settings source column keep `ReaderCauseTarget`, where only
/// the Settings entry is a control (D87 slice 4 review).
public enum RowFixTarget: String, Sendable, Equatable {
    case installNode, retry, allowKeychain, openTool, openSettings, explain
    /// Open the tool's install page (kiro-cli) or reveal the manual key entry (D90).
    case installTool, addKey
    /// G8: quit the tool's running app and open it again (ToolAppRestart), for a local service that could not be verified.
    case restartTool
    /// b8-owner-56: a changed reading format is fixed by a newer ModelPlan, so the button checks for updates (D531).
    case checkUpdate
}

/// One row cause: a short reason and one fix action, in both languages.
public struct RowFixEntry: Equatable, Sendable {
    public let reason: SettingsText
    public let action: SettingsText
    public let target: RowFixTarget
    /// A plain fact with nothing to fix (the card says "No action needed"): no attention flag and no button.
    public let isInformational: Bool
    /// G8 (macrevb-1407-2): for `.openTool`, the tool whose app the button opens when it is not the row's own (Gemini's
    /// replacement is Antigravity). nil opens the row's tool.
    public let appTool: String?
    /// b8-owner-38: the row also offers the manual key entry (D90) as a second, smaller choice after its own action.
    public let alternateKey: Bool
    public init(reason: SettingsText, action: SettingsText, target: RowFixTarget, isInformational: Bool = false, appTool: String? = nil, alternateKey: Bool = false) {
        self.reason = reason; self.action = action; self.target = target; self.isInformational = isInformational; self.appTool = appTool
        self.alternateKey = alternateKey
    }
    /// The secondary choice's words.
    public static let alternateKeyAction = SettingsText("or add a key", "或添加密钥")
}

extension ReaderCauseTable {
    static func rowIsKeyProvider(_ tool: String?) -> Bool {
        ReaderKeyProvider(rawValue: SubscriptionRowModel.toolID(vendor: tool ?? "")) != nil
    }

    /// `keyEntryAvailable`: the app can show the manual key entry (D90). A missing key then offers "Add key"
    /// for the key-based providers, after auto-detect found nothing.
    public static func rowEntry(code rawCode: String, tool: String? = nil, toolName: String? = nil,
                             keyEntryAvailable: Bool = false, cause: ReaderCauseEntry? = nil) -> RowFixEntry? {
        guard let display = display(rawCode, tool), let target = RowFixTarget(rawValue: display.target) else { return nil }
        let key = keyEntryAvailable && !display.keyButton.0.isEmpty
        let button = render(key ? display.keyButton : display.button, unnamed: key ? nil : display.unnamedButton, name: toolName)
        return .init(reason: cause?.reason ?? render(display.reason, unnamed: display.unnamedReason, name: toolName),
                     action: target == .checkUpdate ? cause?.action ?? button : button,
                     target: key ? .addKey : target, isInformational: display.informational,
                     appTool: display.app.isEmpty ? nil : display.app, alternateKey: keyEntryAvailable && display.alternateKey)
    }
}
