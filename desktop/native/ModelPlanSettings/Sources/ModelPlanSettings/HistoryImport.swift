// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanWire

/// The engine's local usage-history import (metadata only), as Settings needs it. The engine owns
/// consent, dedupe and writes; this layer only asks and shows.
@MainActor public protocol HistoryImportCommands: AnyObject {
    var ready: Bool { get }
    func start(days: Int) async throws
    func status() async throws
    func cancel() async throws
    func remove() async throws
}

/// HIST-IMP-02/03 presentation state: the day count (7 / 30 / 90, default 30), progress, cancel and
/// "remove imported". The accepted engine status is the only input; nothing is guessed locally.
@MainActor public final class HistoryImportModel {
    public static let dayChoices = [7, 30, 90]
    public static let defaultDays = 30
    public private(set) var status: WireHistoryImportStatus?
    public var days = HistoryImportModel.defaultDays
    public private(set) var failed = false
    /// A start, cancel or removal failed. A status read that failed changes nothing, so the page says nothing about it.
    public var actionFailed: Bool { actionFailure != nil }
    fileprivate var actionFailure: SettingsText?
    private let commands: any HistoryImportCommands
    private var observers: [UUID: @MainActor () -> Void] = [:]
    /// The first status request went out and the engine took it; reset by a failure or an invalidation.
    private var asked = false
    /// The page wanted the status; a request that could not go out (engine not ready) retries on readiness.
    private var wanted = false
    private var wasReady: Bool?
    private var poll: Task<Void, Never>?
    private let pollInterval: Duration

    public init(commands: any HistoryImportCommands, pollInterval: Duration = .milliseconds(700)) {
        self.commands = commands; self.pollInterval = pollInterval
    }
    @discardableResult public func observe(_ body: @escaping @MainActor () -> Void) -> UUID {
        let id = UUID(); observers[id] = body; return id
    }
    public func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }
    private func changed() { for body in Array(observers.values) { body() } }

    public var isRunning: Bool { status?.phase == .running }
    /// Rows or a recorded coverage span: either is imported history that Remove can delete.
    public var hasImported: Bool { (status?.importedRows ?? 0) > 0 || status?.coverage.isEmpty == false }
    public var canStart: Bool { commands.ready && !isRunning }
    public var canRemove: Bool { commands.ready && !isRunning && hasImported }
    /// 0...1 while running; nil until the engine has counted the files.
    public var fraction: Double? {
        guard let status, status.phase == .running, status.filesTotal > 0 else { return nil }
        return min(1, Double(status.filesDone) / Double(status.filesTotal))
    }

    /// Only call from the owner's accepted-event fanout, on the main actor.
    public func receive(_ value: WireHistoryImportStatus) {
        // A running poll cannot acknowledge a failed cancellation.
        if value.phase != .running || actionFailure != HistoryImportText.cancelFailed {
            actionFailure = nil
        }
        status = value
        failed = actionFailed
        if value.phase == .running { schedulePoll() } else { poll?.cancel(); poll = nil }
        changed()
    }
    public func refresh() async {
        _ = await requestStatus()
    }
    private func requestStatus() async -> Bool {
        guard commands.ready else { return false }
        do { try await commands.status(); return true } catch { failed = true; changed(); return false }
    }
    /// The first look at the page asks once; later changes arrive as accepted events. The latch is
    /// taken only by a request the engine accepted: before readiness nothing is consumed, and a
    /// failed request lets the next look (or the engine becoming ready) ask again.
    public func refreshIfNeeded() async {
        guard status == nil, !asked else { return }
        wanted = true
        guard commands.ready else { return }
        asked = true
        if !(await requestStatus()) { asked = false }
    }
    /// The owner calls this on every accepted snapshot fanout. When the engine becomes ready, a page
    /// that asked before readiness gets its status, and the row re-renders its availability.
    public func readinessChanged() {
        let ready = commands.ready
        guard ready != wasReady else { return }
        wasReady = ready
        changed()
        if ready, wanted, status == nil, !asked { Task { [weak self] in await self?.refreshIfNeeded() } }
    }
    /// Clear on the owner's synchronous privacy-invalidation turn: the previous engine's counts,
    /// coverage and errors go, polling stops, and the status is asked again once the engine is ready.
    public func invalidate() {
        poll?.cancel(); poll = nil
        status = nil; failed = false; actionFailure = nil; asked = false; wasReady = nil
        changed()
    }
    public func start() async {
        guard canStart else { return }
        do { try await commands.start(days: days) } catch { actionDidFail(HistoryImportText.failed) }
    }
    public func cancel() async {
        guard isRunning else { return }
        if actionFailure == HistoryImportText.cancelFailed {
            actionFailure = nil
            failed = false
            changed()
        }
        do { try await commands.cancel() } catch {
            if isRunning { actionDidFail(HistoryImportText.cancelFailed) }
        }
    }
    public func remove() async {
        guard canRemove else { return }
        do { try await commands.remove() } catch { actionDidFail(.init("Could not remove imported history.", "无法删除已导入的记录。")) }
    }
    private func actionDidFail(_ message: SettingsText) { failed = true; actionFailure = message; changed() }
    private func schedulePoll() {
        guard poll == nil else { return }
        let interval = pollInterval
        poll = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let self else { return }
                await self.refresh()
                if !self.isRunning { return }
            }
        }
    }
    public func stop() { poll?.cancel(); poll = nil }
}

/// All copy of the feature in one place (English, Chinese).
public enum HistoryImportText {
    public static let title = SettingsText("Import usage history", "导入用量记录")
    public static let subtitle = SettingsText("Reads older Claude Code and Codex sessions on this Mac: times, models, effort and token counts, plus each project's folder name per day while project names are shown (never the full path). Never prompts or replies. It stays on this Mac.",
                                              "读取本机较早的 Claude Code 和 Codex 会话：只取时间、模型、档位和令牌数；显示项目名称时，另按天记下项目的文件夹名（不含完整路径）。不读提示词或回复，数据只留在本机。")
    public static let importButton = SettingsText("Import now", "立即导入")
    public static let cancelButton = SettingsText("Cancel", "取消")
    public static let cancelFailed = SettingsText("Could not cancel the import.", "无法取消导入。")
    public static let removeButton = SettingsText("Remove imported history", "删除已导入的记录")
    public static let daysLabel = SettingsText("Days back", "往回导入几天")
    public static func dayChoice(_ days: Int) -> SettingsText { .init("\(days) days", "\(days) 天") }
    public static func running(days: Int) -> SettingsText { .init("Importing \(days) days of local history…", "正在导入 \(days) 天的本机记录…") }
    public static let unavailable = SettingsText("Not available yet.", "暂时不能导入。")
    public static let failed = SettingsText("The import could not run. Nothing was changed.", "导入没有运行，未做任何改动。")
    @MainActor public static func line(_ model: HistoryImportModel) -> SettingsText {
        if let failure = model.actionFailure { return failure }
        guard let s = model.status else { return model.canStart ? .init("", "") : unavailable }
        switch s.phase {
        case .running: return running(days: s.days)
        case .cancelled: return .init("Import cancelled; nothing was changed.", "导入已取消，未做任何改动。")
        case .failed: return failed
        case .unknown: return .init("", "")
        case .idle, .done:
            if let source = s.sources.first(where: { $0.status == .incomplete }) {
                switch source.reason {
                case "listing":
                    return .init("Some session folders could not be opened. Press Import now to try again.", "有些会话文件夹打不开。请点“立即导入”再试。")
                case "read":
                    return .init("Some sessions could not be read. Press Import now to try again.", "有些会话读不出来。请点“立即导入”再试。")
                case "migration":
                    return .init("Older days without sessions keep their old numbers. Nothing to do.", "找不到会话的旧日期保留原数字，无需操作。")
                default:
                    return .init("Import incomplete.", "导入未完成。")
                }
            }
            let dates = s.coverage.filter { !$0.from.isEmpty && !$0.through.isEmpty && $0.from != "0001-01-01" }
            if dates.isEmpty {
                if s.importedRows > 0 {
                    return .init("Imported \(s.importedRows) daily rows.", "已导入 \(s.importedRows) 条每日记录。")
                }
                let skipped = s.sources.contains { $0.status == .skippedNoConsent }
                return skipped ? .init("Skipped tools without history access. Allow them in Settings › Subscriptions.", "未授权读取历史的工具已跳过。可在 设置 › 订阅 中允许。")
                    : .init("Nothing imported yet.", "还没导入过。")
            }
            let rows = s.importedRows
            let span = dates.map(\.from).min()! + " – " + dates.map(\.through).max()!
            return .init("Imported \(rows) daily rows, \(span).", "已导入 \(rows) 条每日记录，\(span)。")
        }
    }
}
