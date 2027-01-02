// SPDX-License-Identifier: MIT
import AppKit
import UniformTypeIdentifiers
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire

/// The counts the app holds, set on the main thread and read off it when the file is written.
final class DiagnosticsSessionCounts: @unchecked Sendable {
    private let lock = NSLock()
    private var counts: [String: [String: Int]] = [:]
    var value: [String: [String: Int]] { lock.withLock { counts } }
    func set(_ new: [String: [String: Int]]) { lock.withLock { counts = new } }
}

/// Everything one diagnostics file is made from. Plain inputs, so a test builds a bundle from synthetic files.
public struct DiagnosticsBundleInputs: Sendable {
    /// ModelPlan.log, engine.log and their rotated generations.
    public var logFiles: [URL]
    /// ~/Library/Logs/DiagnosticReports; only ModelPlan's own reports are taken from it.
    public var crashReports: URL
    /// The bundled engine, asked for `doctor readers --json`; nil leaves that file out.
    public var helper: URL?
    /// The engine child's own environment (HOME, TMPDIR, PATH, profile root), never the app's whole environment.
    public var helperEnvironment: [String: String]
    /// Versions, macOS, reader ids and error codes: Settings' "Copy diagnostics" text.
    public var summary: String
    public var now: Date
    public var crashReportMaxAge: TimeInterval = 14 * 24 * 3600
    public var maxCrashReports = 10
    public var doctorTimeout: TimeInterval = 20
    /// b8-owner-13: the cockpit size line for versions.txt (`CockpitShellLayout.diagnosticLine`), empty when unknown.
    public var cockpitLine = ""
    /// Sessions of the last 30 days without an account, per tool and fixed reason code (`sessionCounts`).
    public var sessionsWithoutAccount: [String: [String: Int]] = [:]

    public init(logFiles: [URL], crashReports: URL, helper: URL?, helperEnvironment: [String: String], summary: String, now: Date = Date()) {
        self.logFiles = logFiles; self.crashReports = crashReports; self.helper = helper
        self.helperEnvironment = helperEnvironment; self.summary = summary; self.now = now
    }

    /// The running app's inputs: its log files (flushed), the user's crash report folder and the bundled engine.
    public static func live(helper: URL?, helperEnvironment: [String: String], summary: String, cockpitLine: String = "") -> DiagnosticsBundleInputs {
        let logs = [DiagnosticsLog.shared.app, DiagnosticsLog.shared.engine].compactMap { $0 }.flatMap(\.existingFiles)
        let reports = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DiagnosticReports", isDirectory: true)
        var inputs = DiagnosticsBundleInputs(logFiles: logs, crashReports: reports, helper: helper, helperEnvironment: helperEnvironment, summary: summary)
        inputs.cockpitLine = cockpitLine
        return inputs
    }
}

/// Builds the diagnostics zip. Every text file passes `DiagnosticsRedactor` on the way in, whatever wrote it;
/// nothing is sent anywhere: the user saves the file and decides whom to give it to.
public enum DiagnosticsBundle {
    public static let title = SettingsText("Export diagnostics", "导出诊断包")
    public static let disclosure = SettingsText(
        "Includes app and engine logs, crash reports from the last 14 days, reader states and error codes, and app, engine and macOS versions.\nExcludes API keys, tokens, account names and project names.\n\nThe file is saved where you choose. Nothing is uploaded automatically.",
        "包里有：应用和引擎日志、最近 14 天的崩溃报告、各家的读取状态和错误代码、应用、引擎和 macOS 版本号。\n没有：API 密钥、令牌、账户名、项目名。\n\n只存到你选的位置，不会自动发送，不会上传。")
    public static let chooseLocation = SettingsText("Choose Location…", "选择保存位置…")
    public static let cancel = SettingsText("Cancel", "取消")
    public static let failed = SettingsText("Could not export diagnostics. Nothing was saved.", "无法导出诊断包，未保存任何文件。")

    /// The file names inside the bundle, for the README and the tests.
    public static let readmeName = "README.txt", versionsName = "versions.txt", doctorName = "doctor-readers.json"
    public static let logsFolder = "logs", crashFolder = "crash-reports"
    public static let sessionsName = "sessions-without-account.txt"
    static let maxTextBytes = 8 * 1024 * 1024
    /// Only `.ips` JSON reports: their fields can be projected to an allowlist (`DiagnosticsBundleFilter.crashReport`).
    static let crashExtensions: Set<String> = ["ips"]

    public static func defaultName(_ date: Date = Date()) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.dateFormat = "yyyyMMdd-HHmmss"
        return "ModelPlan-diagnostics-" + formatter.string(from: date)
    }

    /// ModelPlan's own crash reports: the app (ModelPlan…) and the engine helper (modelplan…).
    static func isOurCrashReport(_ url: URL) -> Bool {
        url.lastPathComponent.lowercased().hasPrefix("modelplan") && crashExtensions.contains(url.pathExtension.lowercased())
    }

    /// Writes the bundle's files into `folder`; returns their paths relative to it, sorted.
    @discardableResult
    public static func stage(_ inputs: DiagnosticsBundleInputs, into folder: URL) throws -> [String] {
        let manager = FileManager.default
        try manager.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var written: [String] = []
        func put(_ text: String, _ relative: String) throws {
            let url = folder.appendingPathComponent(relative)
            try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(DiagnosticsRedactor.redact(text).utf8).write(to: url, options: .atomic)
            written.append(relative)
        }
        func readText(_ url: URL) -> String? {
            guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
            defer { try? handle.close() }
            guard let data = try? handle.read(upToCount: DiagnosticsBundle.maxTextBytes) else { return nil }
            return String(decoding: data, as: UTF8.self)
        }

        let stamp = ISO8601DateFormatter().string(from: inputs.now)
        try put(readme(generated: stamp), readmeName)
        let osBuild = ProcessInfo.processInfo.operatingSystemVersionString
        let info = Bundle.main.infoDictionary ?? [:]
        let bundleVersion = [info["CFBundleShortVersionString"], info["CFBundleVersion"]].compactMap { $0 as? String }.joined(separator: " ")
        #if arch(arm64)
        let architecture = "arm64"
        #else
        let architecture = "x86_64"
        #endif
        try put(DiagnosticsBundleFilter.versions("generated=\(stamp)\nappBundle=\(bundleVersion.isEmpty ? "unknown" : bundleVersion)\n\(inputs.summary)\n\(inputs.cockpitLine.isEmpty ? "" : "cockpit=\(inputs.cockpitLine)\n")macOSBuild=\(osBuild)\narch=\(architecture)\n"), versionsName)

        try put(sessionLines(inputs.sessionsWithoutAccount), sessionsName)

        var seen = Set<String>()
        for url in inputs.logFiles where seen.insert(url.lastPathComponent).inserted {
            guard let text = readText(url) else { continue }
            // Every log is reduced to its closed grammar on the way out, so a file written by an older build (or a
            // line no rule anticipated) holds no free text.
            let filtered = url.lastPathComponent.hasPrefix("engine") ? DiagnosticsBundleFilter.engineLog(text) : DiagnosticsBundleFilter.appLog(text)
            try put(filtered, logsFolder + "/" + url.lastPathComponent)
        }

        let cutoff = inputs.now.addingTimeInterval(-inputs.crashReportMaxAge)
        let keys: [URLResourceKey] = [.contentModificationDateKey, .isRegularFileKey]
        let reports = ((try? manager.contentsOfDirectory(at: inputs.crashReports, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? [])
            .filter { DiagnosticsBundle.isOurCrashReport($0) }
            .compactMap { url -> (URL, Date)? in
                guard let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true,
                      let date = values.contentModificationDate, date >= cutoff else { return nil }
                return (url, date)
            }
            .sorted { $0.1 > $1.1 }
            .prefix(inputs.maxCrashReports)
        for (url, _) in reports {
            if let text = readText(url) { try put(DiagnosticsBundleFilter.crashReport(text), crashFolder + "/" + url.lastPathComponent) }
        }

        if let helper = inputs.helper {
            let result = runDoctor(helper: helper, environment: inputs.helperEnvironment, timeout: inputs.doctorTimeout)
            if let output = result.output {
                if let kept = DiagnosticsBundleFilter.doctor(output) { try put(kept, doctorName) }
                else { try put("doctor readers unavailable: not_json\n", "doctor-readers.txt") }
            } else { try put("doctor readers unavailable: \(result.status)\n", "doctor-readers.txt") }
        }
        return written.sorted()
    }

    /// Zips a staged folder (macOS `ditto`, the Finder's own archive format) to `destination`.
    public static func zip(_ folder: URL, to destination: URL) throws {
        try zip(folder, to: destination, compress: makeZip)
    }

    /// One archive write at a time: the Save panel and a direct call can both reach the same destination.
    private static let writeLock = NSLock()

    /// Compresses into a private staging folder beside `destination` (same volume), then publishes with one atomic
    /// `rename`, so the previous archive stays whole until a complete replacement exists, even if two writers overlap.
    static func zip(_ folder: URL, to destination: URL, compress: (URL, URL) throws -> Void) throws {
        writeLock.lock(); defer { writeLock.unlock() }
        let manager = FileManager.default
        let staging = destination.deletingLastPathComponent()
            .appendingPathComponent("." + destination.lastPathComponent + "." + UUID().uuidString + ".staging", isDirectory: true)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? manager.removeItem(at: staging) }
        let partial = staging.appendingPathComponent("archive.zip")
        try compress(folder, partial)
        guard manager.fileExists(atPath: partial.path) else { throw CocoaError(.fileNoSuchFile) }
        guard rename(partial.path, destination.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    private static func makeZip(_ folder: URL, to partial: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        process.arguments = ["-c", "-k", "--sequesterRsrc", "--keepParent", folder.path, partial.path]
        process.standardInput = FileHandle.nullDevice; process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        try process.run(); process.waitUntilExit()
        guard process.terminationReason == .exit, process.terminationStatus == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    /// Stages into a private temporary folder, zips to `destination`, and removes the staging folder.
    @discardableResult
    public static func export(_ inputs: DiagnosticsBundleInputs, to destination: URL) throws -> [String] {
        let name = destination.deletingPathExtension().lastPathComponent
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("modelplan-diagnostics-" + UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let folder = scratch.appendingPathComponent(name.isEmpty ? defaultName(inputs.now) : name, isDirectory: true)
        let files = try stage(inputs, into: folder)
        try zip(folder, to: destination)
        return files
    }

    /// One line per tool and reason. Only a catalogue tool name, a fixed reason code and a number can reach the file.
    static func sessionLines(_ counts: [String: [String: Int]]) -> String {
        let tools = Set(GeneratedProviders.catalogue.providers.map(\.en))
        let lines = counts.keys.filter(tools.contains).sorted().flatMap { tool in
            TEDiagnosticsSection.sessionReasons.compactMap { reason in
                counts[tool]?[reason].map { "\(tool) \(reason): \($0)" }
            }
        }
        var text = ""
        for line in lines.isEmpty ? ["none"] : lines { print(line, to: &text) }
        return text
    }

    static func readme(generated: String) -> String {
        """
        ModelPlan diagnostics (generated \(generated))

        \(versionsName)       app, engine and macOS versions; reader ids and error codes
        \(logsFolder)/              ModelPlan.log: app events (fixed event words and key=value codes; any other word is shown as ·)
                           engine.log: engine start and exit, and only the structure of a crash (panic kind, goroutines,
                           stack frames, file:line); every other engine line and every panic message is replaced by its length
                           (both with rotated copies)
        \(crashFolder)/     ModelPlan .ips crash reports from the last 14 days, reduced to identity and versions, exception
                           type and codes, threads with stack frames, and binary images; application text and paths are dropped
        \(doctorName)  `modelplan doctor readers --json`: reader states, program kinds and fixed error codes only
        \(sessionsName)
                           sessions of the last 30 days without an account, one line per tool and reason:
                           "<tool> <reason>: <number>", the reason being signed_out_at_read, before_cutoff,
                           app_not_running, two_accounts, imported_without_session or other.
                           "none": no such session, or the app had not read them when the file was made

        Never included: API keys, tokens, cookies, prompt or reply text, account emails or ids.
        Every file was passed through a redaction step that replaces anything shaped like a key, token,
        cookie or email address, the value of any credential, account or user-text field (prompt, reply,
        message, content...), and the user folder name in paths, with [redacted], [email] or ~.
        Nothing was uploaded. This file was saved by you and goes only where you send it.

        """
    }

    /// SIGTERM, then SIGKILL after a second; never waits without a bound.
    static func stop(_ process: Process) {
        guard process.isRunning else { return }
        process.terminate()
        let until = Date().addingTimeInterval(1)
        while process.isRunning && Date() < until { Thread.sleep(forTimeInterval: 0.02) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }

    /// Runs the engine's read-only reader report. Never refreshes and never shows output on screen.
    static func runDoctor(helper: URL, environment: [String: String], timeout: TimeInterval) -> (output: String?, status: String) {
        guard FileManager.default.isExecutableFile(atPath: helper.path) else { return (nil, "helper_missing") }
        let process = Process(), pipe = Pipe()
        process.executableURL = helper
        process.arguments = ["doctor", "readers", "--json"]
        process.environment = environment
        process.standardInput = FileHandle.nullDevice; process.standardOutput = pipe; process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return (nil, "launch_failed") }
        let done = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable { var data = Data() }
        let box = Box()
        DispatchQueue.global(qos: .utility).async {
            // A pipe read returns whatever is available, so collect every chunk up to EOF (bounded); past the bound
            // keep draining so a chatty child is never blocked on a full pipe.
            while let chunk = try? pipe.fileHandleForReading.read(upToCount: 64 * 1024), !chunk.isEmpty {
                let room = DiagnosticsBundle.maxTextBytes - box.data.count
                if room > 0 { box.data.append(chunk.prefix(room)) }
            }
            done.signal()
        }
        let deadline = DispatchTime.now() + timeout
        if done.wait(timeout: deadline) == .timedOut {
            stop(process)
            _ = done.wait(timeout: .now() + 2)
            return (nil, "timeout")
        }
        // Output is complete at EOF, but a child that closed stdout may still linger: the same deadline bounds its
        // exit, then it is stopped and the complete output is kept.
        while process.isRunning && DispatchTime.now() < deadline { Thread.sleep(forTimeInterval: 0.02) }
        if process.isRunning {
            stop(process)
            guard !box.data.isEmpty else { return (nil, "timeout") }
            return (String(decoding: box.data, as: UTF8.self), "lingered")
        }
        guard process.terminationReason == .exit else { return (nil, "signal_\(process.terminationStatus)") }
        guard !box.data.isEmpty else { return (nil, "exit_\(process.terminationStatus)_no_output") }
        return (String(decoding: box.data, as: UTF8.self), "exit_\(process.terminationStatus)")
    }
}

/// Settings → Diagnostics → Export diagnostics…: say what is included, let the user pick where to save, then
/// write the file off the main thread. #2997: every dialog is a sheet on the window the export was started from, and a
/// saved file asks nothing: `saved` gets it, and Settings says so in one line.
@MainActor public enum DiagnosticsExportFlow {
    public static func present(language: SettingsLanguage, window: NSWindow?, dialogs: DialogSurface = .live,
                               inputs: @escaping @Sendable () -> DiagnosticsBundleInputs,
                               saved: @escaping @MainActor (URL) -> Void) {
        NSApplication.shared.activate()
        let alert = NSAlert()
        alert.icon = NSApplication.shared.applicationIconImage
        alert.messageText = DiagnosticsBundle.title.value(language)
        alert.informativeText = DiagnosticsBundle.disclosure.value(language)
        alert.addButton(withTitle: DiagnosticsBundle.chooseLocation.value(language))
        alert.addButton(withTitle: DiagnosticsBundle.cancel.value(language))
        dialogs.alert(alert, window) { reply in
            guard reply == .alertFirstButtonReturn else {
                DiagnosticsLog.shared.info("settings", "diagnostics export cancelled at disclosure"); return
            }
            let panel = NSSavePanel()
            panel.title = DiagnosticsBundle.title.value(language)
            panel.allowedContentTypes = [.zip]
            panel.canCreateDirectories = true
            panel.nameFieldStringValue = DiagnosticsBundle.defaultName() + ".zip"
            dialogs.save(panel, window) { destination in
                guard let destination else {
                    DiagnosticsLog.shared.info("settings", "diagnostics export cancelled at save panel"); return
                }
                write(to: destination, language: language, window: window, dialogs: dialogs, inputs: inputs, saved: saved)
            }
        }
    }

    private static func write(to destination: URL, language: SettingsLanguage, window: NSWindow?, dialogs: DialogSurface,
                              inputs: @escaping @Sendable () -> DiagnosticsBundleInputs,
                              saved: @escaping @MainActor (URL) -> Void) {
        DiagnosticsLog.shared.notice("settings", "diagnostics export started")
        Task.detached(priority: .userInitiated) {
            let started = Date()
            do {
                let files = try DiagnosticsBundle.export(inputs(), to: destination)
                let ms = Int(Date().timeIntervalSince(started) * 1000)
                await MainActor.run {
                    DiagnosticsLog.shared.notice("settings", "diagnostics export finished files=\(files.count) ms=\(ms)")
                    saved(destination)
                }
            } catch {
                await MainActor.run {
                    DiagnosticsLog.shared.error("settings", "diagnostics export failed error=\(DiagnosticsLog.errorName(error))")
                    let failure = NSAlert()
                    failure.alertStyle = .warning
                    failure.messageText = DiagnosticsBundle.failed.value(language)
                    dialogs.alert(failure, window) { _ in }
                }
            }
        }
    }
}
