// SPDX-License-Identifier: MIT
import AppKit
import Darwin
import ModelPlanSettings

public enum AppResetConfirmation: Equatable {
    public static let word = "reset"
    case cancelled(String), appOpen(String), confirmed

    public enum Preview: Equatable {
        case failed(SettingsText), reportedByHelper, ready(SettingsText)
    }

    public static func preview(reason: Process.TerminationReason, status: Int32) -> Preview {
        guard reason == .exit else {
            return .failed(.init("Could not preview the reset.", "无法预览重置。"))
        }
        guard status == 0 else { return .reportedByHelper }
        return .ready(.init(
            "This deletes ModelPlan’s saved read permissions, settings, history, caches and pasted API keys, including its Keychain items. There is no undo.",
            "这会删除 ModelPlan 保存的读取权限、设置、历史记录、缓存和粘贴的 API 密钥，包括钥匙串中的项目。无法撤销。"))
    }

    /// A successful exec replaces the app. Both preparation and exec failures return the startup error.
    public static func startFileReset(_ helper: String,
                                     duplicate: (String) -> UnsafeMutablePointer<CChar>? = { strdup($0) }) -> SettingsText {
        let failure = SettingsText("Could not start the file reset.", "无法启动文件重置。")
        let command = [helper, "app-reset-files", "--confirm"]
        var arguments = command.map(duplicate)
        defer { for argument in arguments { free(argument) } }
        guard arguments.allSatisfy({ $0 != nil }) else { return failure }
        arguments.append(nil)
        _ = execv(helper, arguments)
        return failure
    }

    /// Both generations share the same files. Check before either deletion can start.
    @MainActor public static func run(
        input: String?, language: SettingsLanguage,
        currentID: String? = Bundle.main.bundleIdentifier, processID: pid_t = getpid(),
        running: (String) -> [pid_t] = { id in
            NSRunningApplication.runningApplications(withBundleIdentifier: id).map(\.processIdentifier)
        },
        confirmed: () async -> Void
    ) async -> Self {
        guard input == word else {
            return .cancelled(SettingsText("Reset cancelled. Nothing changed.", "已取消重置。未做任何更改。").value(language))
        }
        let identifiers = [currentID, LegacyAppNotice.legacyBundleIdentifier].compactMap { $0 }
        for id in identifiers {
            if running(id).contains(where: { $0 != processID }) {
                return .appOpen(SettingsText("Quit ModelPlan first.", "请先退出 ModelPlan。").value(language))
            }
        }
        await confirmed()
        return .confirmed
    }
}
