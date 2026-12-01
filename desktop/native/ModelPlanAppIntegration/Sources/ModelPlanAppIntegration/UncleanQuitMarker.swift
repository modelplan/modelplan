// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanSettings

/// D534: a one-file crash marker. A launch writes it; a normal quit removes it. If it is still there at the next
/// launch, in the same boot session, the last run ended without a normal quit. The new launch replaces it, so one
/// crash asks at most once. Nothing about the crash is read or stored here.
public struct UncleanQuitMarker {
    struct Record: Codable, Equatable { var launched: Double; var boot: Double? }
    public let url: URL
    public init(directory: URL) { url = directory.appendingPathComponent("running.marker") }

    /// Seconds-resolution boot time; a reboot, shutdown or power loss changes it and is not an app crash.
    public static func systemBootTime() -> Date? {
        var value = timeval(), size = MemoryLayout<timeval>.stride
        var mib: [Int32] = [CTL_KERN, KERN_BOOTTIME]
        guard sysctl(&mib, 2, &value, &size, nil, 0) == 0 else { return nil }
        return Date(timeIntervalSince1970: Double(value.tv_sec))
    }

    /// Call once per launch. True when the previous run left its marker behind in this boot session.
    @discardableResult
    public func beginRun(now: Date = Date(), bootTime: Date? = UncleanQuitMarker.systemBootTime()) -> Bool {
        var unexpected = false
        if let data = try? Data(contentsOf: url), let old = try? JSONDecoder().decode(Record.self, from: data) {
            if let oldBoot = old.boot, let bootTime { unexpected = abs(oldBoot - bootTime.timeIntervalSince1970) < 5 }
            else { unexpected = false }
        }
        let record = Record(launched: now.timeIntervalSince1970, boot: bootTime?.timeIntervalSince1970)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(record) { try? data.write(to: url, options: .atomic) }
        return unexpected
    }
    /// Call on a normal quit.
    public func endRun() { try? FileManager.default.removeItem(at: url) }
}

public enum CrashPromptChoice: Equatable { case send, exportDiagnostics, dismiss }

public enum FeedbackCopy {
    public static let menuItem = SettingsText("Send Feedback…", "发送反馈…")
    public static let crashQuestion = SettingsText("ModelPlan quit unexpectedly last time. Send feedback?", "上次意外退出，要发送反馈吗？")
    public static let crashDetail = SettingsText("Send Feedback opens an empty issue form in your browser after you confirm. Export Diagnostics only saves a file on this Mac. Nothing is sent by the app.",
                                                 "“发送反馈”会在你确认后，在浏览器里打开一个空白问题表单；“导出诊断信息”只在本机保存文件。应用本身不会发送任何内容。")
    public static let send = SettingsText("Send Feedback", "发送反馈")
    public static let export = SettingsText("Export Diagnostics…", "导出诊断信息…")
    public static let dismiss = SettingsText("Not Now", "不用了")

    /// The one-time prompt after an unexpected quit.
    @MainActor public static func presentCrashPrompt(language: SettingsLanguage) -> CrashPromptChoice {
        NSApplication.shared.activate()
        let alert = NSAlert()
        alert.messageText = crashQuestion.value(language)
        alert.informativeText = crashDetail.value(language)
        alert.addButton(withTitle: send.value(language))
        alert.addButton(withTitle: export.value(language))
        alert.addButton(withTitle: dismiss.value(language))
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .send
        case .alertSecondButtonReturn: return .exportDiagnostics
        default: return .dismiss
        }
    }
}
