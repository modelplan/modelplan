// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings

/// SWIFT-04: opening the preferences at launch never ends the app without a visible reason and a way to try again.
/// Another copy holding the settings lock (it is publishing or restoring the document) is waited on quietly; anything
/// else, or a lock that stays taken, asks Retry or Quit. Existing data is never changed by a failed open.
@MainActor public enum PreferencesBootstrap {
    public enum Choice: Equatable, Sendable { case retry, quit }
    public struct Message: Equatable, Sendable {
        public let title: String, body: String, retry: String, quit: String
    }
    /// About 3 s of quiet retries: a lock holder publishes one small file, so a longer hold is another app's problem.
    public static let busyAttempts = 10
    public static let busyDelay: TimeInterval = 0.3

    public static func isTransient(_ error: Error) -> Bool { (error as? FoundationPreferenceError) == .busy }

    /// Returns the opened value, or nil once the person chose Quit.
    public static func open<T>(attempts: Int = busyAttempts, delay: TimeInterval = busyDelay, _ open: () throws -> T,
                               wait: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) },
                               report: (Error) -> Void = { _ in }, ask: (Error) -> Choice) -> T? {
        while true {
            var tries = 0
            while true {
                do { return try open() } catch {
                    tries += 1
                    if isTransient(error), tries < attempts { wait(delay); continue }
                    report(error)
                    if ask(error) == .quit { return nil }
                    break // Retry: a fresh round, with its own quiet retries.
                }
            }
        }
    }

    public static func message(for error: Error, directory: URL, language: SettingsLanguage) -> Message {
        let chinese = language == .chinese
        let body: String
        if isTransient(error) {
            body = chinese ? "另一个 ModelPlan 正在使用设置文件。请退出其他正在运行的 ModelPlan，然后点“重试”。已有数据没有改动。"
                : "Another copy of ModelPlan is using the settings file. Quit the other copy, then click Retry. Existing data is unchanged."
        } else {
            body = chinese ? "ModelPlan 无法创建或读取设置文件夹：\(directory.path)。请检查这个文件夹的权限和磁盘空间，然后点“重试”。已有数据没有改动。"
                : "ModelPlan could not create or read its settings folder: \(directory.path). Check the folder’s permissions and free disk space, then click Retry. Existing data is unchanged."
        }
        return .init(title: chinese ? "ModelPlan 打不开设置" : "ModelPlan can’t open its settings", body: body,
                     retry: chinese ? "重试" : "Retry", quit: chinese ? "退出" : "Quit")
    }

    /// The live question: a native alert before the run loop starts (the menu bar item does not exist yet).
    public static func ask(_ message: Message) -> Choice {
        let alert = NSAlert()
        alert.messageText = message.title
        alert.informativeText = message.body
        alert.alertStyle = .warning
        alert.addButton(withTitle: message.retry)
        alert.addButton(withTitle: message.quit)
        NSApplication.shared.activate()
        return AppDialog.run(alert) == .alertFirstButtonReturn ? .retry : .quit
    }
}
