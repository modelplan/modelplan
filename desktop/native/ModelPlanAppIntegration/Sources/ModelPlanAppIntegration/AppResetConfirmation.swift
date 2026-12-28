// SPDX-License-Identifier: MIT
import AppKit
import Darwin
import ModelPlanSettings

public enum AppResetConfirmation: Equatable {
    public static let word = "reset"
    case cancelled(String), appOpen(String), confirmed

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
