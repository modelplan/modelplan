// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanSettings

/// D534: a one-file crash marker. A launch writes it; a normal quit removes it. If it is still there at the next
/// launch, in the same boot session, the last run ended without a normal quit. The new launch replaces it, so one
/// crash asks at most once. Nothing about the crash is read or stored here.
/// A normal quit also leaves its time, and the next launch writes down for its engine that the app was closed from then
/// until the launch (#4574). The engine cannot tell this itself: the app stops it for a locked or sleeping screen and can quit before it starts
/// another one.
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
    public func endRun(now: Date = Date()) {
        try? FileManager.default.removeItem(at: url)
        try? Data(ISO8601DateFormatter().string(from: now).utf8).write(to: quitTime, options: .atomic)
    }

    private var quitTime: URL { url.deletingLastPathComponent().appendingPathComponent("quit.time") }

    /// The file the engine reads: "<quit>,<launch>" (cli/internal/speed/perf_app_runs.go).
    public var closedStretch: URL { url.deletingLastPathComponent().appendingPathComponent("closed.span") }

    /// Call once per launch, before an engine starts. After a crash, a forced quit or a power loss there is no quit
    /// time, and no stretch is claimed as closed.
    public func noteClosedStretch(launched: Date = Date()) {
        try? FileManager.default.removeItem(at: closedStretch)
        // A time that cannot be removed would be read again after a later crash.
        guard let text = try? String(contentsOf: quitTime, encoding: .utf8),
              (try? FileManager.default.removeItem(at: quitTime)) != nil else { return }
        let times = ISO8601DateFormatter()
        guard let quit = times.date(from: text), quit < launched else { return }
        try? Data((times.string(from: quit) + "," + times.string(from: launched)).utf8).write(to: closedStretch, options: .atomic)
    }
}

public enum CrashPromptChoice: Equatable { case send, exportDiagnostics, dismiss }

public enum FeedbackCopy {
    public static let menuItem = SettingsText("Send Feedback…", "发送反馈…")
    public static let crashQuestion = SettingsText("ModelPlan quit unexpectedly last time", "ModelPlan 上次意外退出")
    public static let crashDetail = SettingsText("Send feedback? You’ll first see what will go into the public form (versions, reader IDs and error codes). The browser opens after you confirm. Export Diagnostics saves the file on this Mac.",
                                                 "要发送反馈吗？发送前会先列出要填进公开表单的内容（版本、读取器标识、错误代码），你确认后才打开浏览器。导出诊断包只存在本机。")
    public static let send = menuItem
    public static let export = SettingsText("Export Diagnostics…", "导出诊断包…")
    public static let dismiss = SettingsText("Not Now", "不用了")

    /// The one-time prompt after an unexpected quit. It opens by itself, so the app works on while it is open (#4053).
    @MainActor public static func presentCrashPrompt(language: SettingsLanguage,
                                                     ifStill wanted: @escaping @MainActor @Sendable () -> Bool) async -> CrashPromptChoice {
        let alert = NSAlert()
        alert.icon = NSApplication.shared.applicationIconImage
        alert.messageText = crashQuestion.value(language)
        alert.informativeText = crashDetail.value(language)
        alert.addButton(withTitle: send.value(language))
        alert.addButton(withTitle: export.value(language))
        alert.addButton(withTitle: dismiss.value(language))
        switch await AppDialog.response(to: alert, for: nil, ifStill: wanted) {
        case .alertFirstButtonReturn: return .send
        case .alertSecondButtonReturn: return .exportDiagnostics
        default: return .dismiss
        }
    }
}
