// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanEngineClient

enum CockpitRecoveryAction: Equatable { case settings, dockReadings, cancel }
struct CockpitUnavailableNotice: Equatable {
    let history: Bool
    /// G3-95: only a bundle that cannot be admitted or read is a reinstall problem. Every other cause is a state
    /// that can pass (engine, page, query), so the copy asks for a retry and the settings check instead.
    let bundleProblem: Bool
    /// b8-owner-63: the engine did not answer within the long deadline (a busy Mac, an engine still starting or
    /// restarting). The copy names that cause and never sends the user to tool authorization.
    let slow: Bool
    let actions: [CockpitRecoveryAction] = [.settings, .dockReadings, .cancel]
    init(history: Bool, bundleProblem: Bool = false, slow: Bool = false) { self.history = history; self.bundleProblem = bundleProblem; self.slow = slow && !bundleProblem }
    func fullPanelMessage(english: Bool) -> String {
        if bundleProblem {
            return english
                ? "ModelPlan could not load the interface files used by the Deck and Glance. You can still use the Quota Bar. Reinstall ModelPlan and send feedback if the problem continues."
                : "ModelPlan 无法加载完整面板和速览所用的界面文件。额度条仍可使用。请重新安装 ModelPlan；如果问题仍然存在，请发送反馈。"
        }
        return english
            ? "The interface did not load. Glance and the Quota Bar still work.\nReopening ModelPlan usually helps. If it still won’t open, please send feedback."
            : "界面没有加载成功。速览和额度条照常工作。\n重新打开 ModelPlan 通常能解决；还不行请发送反馈。"
    }
    /// b8-owner-63: causes that mean the engine is slow, starting or restarting, not that the cockpit failed: an open that
    /// waits for the engine's first context, and a read that timed out or lost its connection. They wait the long
    /// deadline (the page stays open and says it is busy; the read is retried) before any notice.
    static func isSlow(path: String) -> Bool {
        ["open.noDelivery", "engine.stopped", "query.deadlineExceeded", "query.interrupted", "query.notReady", "query.localBusy"].contains(path)
    }
    private static let bundleErrors: Set<String> = ["unavailable", "invalidManifest", "unsafePath", "unsafeRoot", "unsafeInventory", "unsafeOpen", "unsafeRegular", "integrity", "limit"]
    /// True when a page could not be created because the bundle or its pins failed (the path ends in the error's case name).
    static func isBundleProblem(path: String) -> Bool {
        // An admitted bundle that later could not serve a file, or a page that speaks another contract than this host:
        // both are an install problem (recovery contract: the repair state).
        if path == "page.bundleResource" || path == "page.unsupportedPageContract" { return true }
        guard path.hasPrefix("open.pageCreation.") else { return false }
        return bundleErrors.contains(String(path.dropFirst("open.pageCreation.".count)))
    }
}

/// One pending console callback; `cancel()` drops it.
struct CockpitConsoleTimer { let cancel: () -> Void }

/// D800 W2. One console recovery episode owns its timers, failure classification and rebuild budget.
@MainActor final class CockpitConsoleRecovery {
    struct Host {
        var wantsVisible: @MainActor () -> Bool
        var pageOpened: @MainActor () -> Bool
        var isForeground: @MainActor () -> Bool
        var engineState: @MainActor () -> String
        var reopen: @MainActor () -> Void
        var invalidateBundle: @MainActor () -> Void
        var presentNotice: @MainActor (CockpitUnavailableNotice, Bool) -> Void
        /// The user is closing the page: a failure on the way out does not make that close its own.
        var isClosing: @MainActor () -> Bool = { false }
        /// The page closed, and neither a failure nor a rebuild closed it.
        var userClosed: @MainActor () -> Void = {}
    }

    private let host: Host
    /// G3-66: how long a failed open may still recover before the notice appears.
    static let defaultNoticeGrace: Duration = .seconds(4)
    private let noticeGrace: Duration
    /// b8-owner-63: how long a slow engine (see `CockpitUnavailableNotice.isSlow`) may take before the notice. Under a
    /// busy Mac the engine's first context or the first read can take tens of seconds; the page stays open meanwhile.
    static let defaultSlowDeadline: Duration = .seconds(60)
    private let slowDeadline: Duration
    /// Counts successful page opens; a notice is dropped when one happened after the failure it was raised for.
    private var openCount = 0
    /// True when the latest thing that happened was a page open, false when it was a failure. A grace period only ends
    /// as a recovery if the page opened and nothing failed after it: a rebuild that opens and then fails, or whose
    /// next page cannot be created, is not a recovery (macrevc-786-1).
    private var lastEventWasOpen = false
    /// The notice grace period of a failed open (G3-66); while it runs, the open may still recover.
    private var noticeTimer: CockpitConsoleTimer?
    /// The engine reported the cockpit feature failed, or the page needs a repair: the close that comes next is that
    /// failure's, and its notice outlives it. Any other close of a presented cockpit is the user's and retires the notice (audit A-5).
    private var failureClosesPage = false
    /// A dead page is being rebuilt: the coordinator's close that follows keeps the presentation.
    private(set) var rebuilding = false
    /// Recovery contract: rebuilds of dead pages, two per rolling 10 minutes, then a 60 s cooldown and a probe. Kept
    /// across clicks; only sustained verified health resets it.
    private(set) var budget = CockpitRebuildBudget()
    /// The rebuild (or cooldown probe) waiting to run.
    private var rebuildTimer: CockpitConsoleTimer?
    /// A repair notice (damaged bundle, other page contract) ended this click: later failures of it rebuild nothing.
    private var repairNoticed = false
    /// G3-95: the path that started the current grace period (named in the notice's log line) and whether the one
    /// silent retry of a non-page failure has been spent.
    private var noticePath = ""
    private var retriedOpen = false
    /// The quiet retry waiting to run, and the click it belongs to. A retry never outlives its click (hide, close, a new
    /// click), so a reopen cannot be retried by the attempt before it.
    private var retryTimer: CockpitConsoleTimer?
    private var attempt = 0
    private static let openRetryDelay: Duration = .milliseconds(700)
    /// Every console timer runs on this injected scheduler and every recovery time on this monotonic clock, so the
    /// tests drive them without sleeping.
    private let now: @MainActor () -> UInt64
    private let schedule: CockpitArm

    init(host: Host, noticeGrace: Duration, slowDeadline: Duration,
         now: @escaping @MainActor () -> UInt64, schedule: @escaping CockpitArm) {
        self.host = host
        self.noticeGrace = noticeGrace
        self.slowDeadline = max(slowDeadline, noticeGrace)
        self.now = now
        self.schedule = schedule
    }

    func beginOpen() {
        // A new click starts its own grace period and keeps the existing rebuild budget.
        attempt += 1
        cancelPresentation()
        retriedOpen = false
        repairNoticed = false
        noticePath = ""
        failureClosesPage = false
    }

    func didOpenPage() {
        openCount += 1
        lastEventWasOpen = true
        // A later close is an ordinary close. A later failure names its own cause.
        failureClosesPage = false
        cancelPresentation()
        noticePath = ""
    }

    /// A rendered receipt starts health and retires an outstanding query notice (A-5, macrevb-981-2).
    func didVerifyRender() {
        guard host.pageOpened() else { return }
        budget.rendered(at: now())
        retireNotice()
    }

    /// The engine answered that no tool may be read now: the open page's empty state is the answer, so a notice armed
    /// while the engine was awaited is void. Not a rendered receipt: the rebuild budget learns nothing from it.
    func didAnswerNothingAllowed() {
        guard host.pageOpened() else { return }
        retireNotice()
    }

    private func retireNotice() {
        if noticeTimer != nil, !rebuilding {
            lastEventWasOpen = true
            noticeTimer?.cancel()
            noticeTimer = nil
            retryTimer?.cancel()
            retryTimer = nil
            noticePath = ""
        }
    }

    /// Returns true when the console should keep the presentation for a scheduled rebuild.
    func didClosePage() -> Bool {
        // A closed page's health ends with it. The next page earns its own.
        budget.pageRetired(at: now())
        if rebuilding, host.wantsVisible() { return true }
        // The close after a feature failure or a page to repair keeps that failure's notice. A user close retires it.
        if failureClosesPage { failureClosesPage = false }
        else { cancelPresentation(); host.userClosed() }
        return false
    }

    func cancelPresentation() {
        noticeTimer?.cancel()
        noticeTimer = nil
        retryTimer?.cancel()
        retryTimer = nil
        rebuildTimer?.cancel()
        rebuildTimer = nil
        rebuilding = false
    }

    /// Recovery contract: a page that ended. Only a dead page is rebuilt, within the budget; a privacy disposal builds a
    /// fresh page at once and says nothing; a damaged bundle or another page contract asks for repair. The generic
    /// notice is only for a dead page whose budget is spent, which has nothing left to show.
    func pageFailed(_ failure: CockpitWindowFailure) {
        let path="page."+failure.rawValue,recovery=failure.recovery
        let initiatedInForeground=host.isForeground()
        lastEventWasOpen = false
        CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(host.wantsVisible()) foreground=\(initiatedInForeground) pageOpened=\(host.pageOpened()) "
            + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(host.engineState())] "
            + "recovery=\(recovery.rawValue) attempts=\(budget.attempts.count)")
        guard host.wantsVisible(), !repairNoticed else { return }
        switch recovery {
        case .repair:
            // A rebuild cannot mend the bundle: say so now, and admit the bundle afresh at the next open.
            cancelPresentation()
            repairNoticed = true
            failureClosesPage = !host.isClosing()
            noticePath=path
            host.invalidateBundle()
            presentNotice(history:false,initiatedInForeground:initiatedInForeground)
        case .privacy:
            CockpitFailureLog.record("page-rebuild privacy delayMs=0 after=\(path)")
            scheduleRebuild(afterMs:0,path:path)
        case .rebuild:
            switch budget.pageFailed(at:now()) {
            case .rebuild(let delay,let number):
                CockpitFailureLog.record("page-rebuild attempt=\(number) delayMs=\(delay) after=\(path)")
                DiagnosticsLog.shared.notice("cockpit", "rebuild n=\(number) delayMs=\(delay) cause=\(path)")
                scheduleRebuild(afterMs:delay,path:path)
            case .cooldown(let probe):
                // The budget is spent and the dead page left nothing on screen: the one case for the generic notice.
                // The cooldown probe still runs while the cockpit is wanted (Cancel in the notice retires it).
                noticeTimer?.cancel(); noticeTimer=nil; retryTimer?.cancel(); retryTimer=nil
                if !CockpitUnavailableNotice.isBundleProblem(path:noticePath) { noticePath=path }
                CockpitFailureLog.record("page-rebuild cooldown probeAfterMs=\(probe) after=\(path)")
                scheduleRebuild(afterMs:probe,path:path)
                presentNotice(history:false,initiatedInForeground:initiatedInForeground)
            }
        }
    }
    private func scheduleRebuild(afterMs delay:UInt64,path:String) {
        rebuilding=true
        rebuildTimer?.cancel()
        let scheduledFor=attempt
        rebuildTimer=CockpitConsoleTimer(cancel:schedule(delay) { [weak self] in
            guard let self,self.attempt == scheduledFor else { return }
            self.rebuildTimer=nil
            guard self.host.wantsVisible(),self.rebuilding,!self.host.pageOpened() else { return }
            self.rebuilding=false // the dead page has closed by now; what the new open reports is its own
            CockpitFailureLog.record("page-rebuild open after=\(path)")
            self.host.reopen()
        })
    }
    /// G3-66: a failed open (no page could be shown yet) is only worth a notice when it lasts. The log line is written for
    /// every failure, with the path, the time since launch and the engine's state. An open that finds no engine context
    /// yet is completed by the first context (the coordinator keeps it pending). A later successful open drops the
    /// notice; a failure that outlasts the grace period is announced. Page failures go through `pageFailed`.
    func unavailable(path:String,history:Bool=false) {
        // The open already being waited on reports again (a late open step): that says nothing new and must not
        // undo a recovery already seen. Decided before any state changes, so it cannot race the open event.
        // The coordinator closes the page right after a feature failure; that close is the failure's, not the user's.
        if host.wantsVisible(), path == CockpitUnavailableReason.featureFailure.path { failureClosesPage = !host.isClosing() }
        if noticeTimer != nil, !history {
            // macrevc-887-2: a failure that follows a pending open (open.noDelivery, then the bundle error when the first
            // context delivers it) is the more meaningful cause. It is named in the log and in the notice, without
            // restarting the grace period. A bundle problem is never replaced by a milder cause.
            // b8-owner-63: a slow cause (an engine still starting, a read that timed out) never replaces a real one; a real
            // failure that follows a slow one replaces it and gets the short grace, not what is left of the long deadline.
            let milder = CockpitUnavailableNotice.isSlow(path: path) && !CockpitUnavailableNotice.isSlow(path: noticePath)
            if host.wantsVisible(), path != noticePath, !CockpitUnavailableNotice.isBundleProblem(path: noticePath), !milder {
                CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(host.wantsVisible()) foreground=\(host.isForeground()) pageOpened=\(host.pageOpened()) "
                    + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(host.engineState())] attempts=\(budget.attempts.count) during-grace=true")
                let escalates = CockpitUnavailableNotice.isSlow(path: noticePath) && !CockpitUnavailableNotice.isSlow(path: path)
                noticePath = path
                if escalates { armNotice(grace: noticeGrace, initiatedInForeground: host.isForeground()) }
            }
            // G3-95: a pending open that started this grace period spent no retry; a retryable failure that follows it
            // (a context the bridge could not use, a page that could not be made) gets the one quiet retry.
            scheduleOpenRetry(path:path)
            return
        }
        lastEventWasOpen = false
        let initiatedInForeground=host.isForeground()
        // A failure in the background or after a close shows nothing, so the log is all there is.
        CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(host.wantsVisible()) foreground=\(initiatedInForeground) pageOpened=\(host.pageOpened()) "
            + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(host.engineState())] attempts=\(budget.attempts.count)")
        guard host.wantsVisible() else { return }
        if !history, !CockpitUnavailableNotice.isBundleProblem(path:noticePath) { noticePath=path } // a bundle cause is never replaced by a milder one; the cause that starts the grace period; a later non-page cause replaces it above
        if history { presentNotice(history:true,initiatedInForeground:initiatedInForeground); return }
        scheduleOpenRetry(path:path)
        // b8-owner-63: a slow engine gets the long deadline; the page stays open, says it is busy, and the read is retried.
        armNotice(grace: CockpitUnavailableNotice.isSlow(path: path) ? slowDeadline : noticeGrace, initiatedInForeground: initiatedInForeground)
    }
    /// The notice grace timer of the current failure episode; a later arm replaces it.
    private func armNotice(grace: Duration, initiatedInForeground: Bool) {
        noticeTimer?.cancel()
        let epoch=openCount
        noticeTimer=CockpitConsoleTimer(cancel:schedule(CockpitScheduling.milliseconds(grace)) { [weak self] in
            guard let self else { return }
            self.noticeTimer=nil; self.retryTimer?.cancel(); self.retryTimer=nil
            guard !(self.openCount != epoch && self.lastEventWasOpen) else { return } // a page opened and nothing failed after it: recovered
            self.presentNotice(history:false,initiatedInForeground:initiatedInForeground)
        })
    }
    /// G3-95: a failed open that nothing else retries (no client yet, a context the bridge could not use, a page that
    /// could not be made) gets one more open after a short wait, inside the grace period. A bundle problem will not
    /// change in 700 ms, and a no-context open is already completed by the first context.
    private func scheduleOpenRetry(path:String) {
        guard !retriedOpen,path.hasPrefix("open.") || path.hasPrefix("adopt."),path != CockpitUnavailableReason.noDelivery.path,
              !CockpitUnavailableNotice.isBundleProblem(path:path) else { return }
        retriedOpen=true
        let scheduledFor=attempt
        retryTimer=CockpitConsoleTimer(cancel:schedule(CockpitScheduling.milliseconds(Self.openRetryDelay)) { [weak self] in
            guard let self,self.attempt == scheduledFor,self.host.wantsVisible(),self.noticeTimer != nil,!self.host.pageOpened() else { return }
            self.retryTimer=nil
            CockpitFailureLog.record("open-retry after=\(path)")
            self.host.reopen()
        })
    }
    private func presentNotice(history:Bool,initiatedInForeground:Bool) {
        let bundleProblem=CockpitUnavailableNotice.isBundleProblem(path:noticePath)
        let slow = !history && CockpitUnavailableNotice.isSlow(path:noticePath)
        CockpitFailureLog.record("notice-shown cause=\(history ? "history" : noticePath.isEmpty ? "unknown" : noticePath) bundleProblem=\(bundleProblem) foreground=\(initiatedInForeground) attempts=\(budget.attempts.count) retriedOpen=\(retriedOpen) slow=\(slow)")
        let notice=CockpitUnavailableNotice(history:history,bundleProblem:bundleProblem,slow:slow)
        host.presentNotice(notice, initiatedInForeground)
    }
}
