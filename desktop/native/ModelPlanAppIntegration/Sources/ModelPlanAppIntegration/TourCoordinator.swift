// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings
import OSLog

/// D641: drives the first-run tour. The state machine and the text live in ModelPlanSettings (TourSession,
/// TourText); this owns the bubble, finds the real controls the circles point at, and feeds events in.
/// The one-time hint arbiter stays the only hint arbiter: while the tour runs, hints are held back through
/// `blocksHints`, and the stored tour state is saved with the hint ledger by the same host.
@MainActor final class TourCoordinator {
    struct Environment {
        var host: HintExecutionHost
        var language: @MainActor () -> SettingsLanguage
        var reduceMotion: @MainActor () -> Bool
        var cockpitEntryAvailable: @MainActor () -> Bool
        var hasSubscription: @MainActor () -> Bool
        var widgetShown: @MainActor () -> Bool
        /// Only for the invite log: the first-run quota spotlight holds the widget back from `widgetShown`.
        var spotlightHold: @MainActor () -> Bool = { false }
        var widgetTurnedOff: @MainActor () -> Bool
        var helpMapVisible: @MainActor () -> Bool
        var dragging: @MainActor () -> Bool
        var widgetFrame: @MainActor () -> CGRect?
        var launchButtonFrame: @MainActor () -> CGRect?
        var menuBarIconFrame: @MainActor () -> CGRect?
        var cockpitAttachmentKey: @MainActor () -> CockpitAttachmentHintAnchor?
        var cockpitTourFrames: @MainActor () -> [String: CGRect]
        var refreshCockpitFrames: @MainActor () -> Void
        var cockpitShowing: @MainActor () -> Bool
        var openCockpit: @MainActor () -> Void
        var windowPolicy: @MainActor () -> (NSWindow.SharingType, NSWindow.CollectionBehavior)?
    }
    /// D631 (porthole closed by default, real-time 3D) has not landed: the porthole is open on main, so step 3
    /// circles both controls at once. Flip this when D631 lands; the bubble then waits for the porthole to open.
    static let portholeClosedByDefault = false

    private let env: Environment
    private let presenter = TourPresenter()
    private let footer = TourPresenter()
    private var session = TourSession()
    private var poll: Task<Void, Never>?
    private let invitePoller = TourInvitePoller()
    private var lastInviteLog: String?
    private var inviteUnmetSince: Date?, inviteStallLogged = false
    private static let logger = Logger(subsystem: "org.modelplan.community", category: "tour")
    private var cockpitWasShowing = false, fieldWasOpen = false
    private var isRefreshing = false, again = false, disposed = false
    private(set) var inviteVisible = false
    var onReplayFromMap: (() -> Void)?
    /// Fired when the tour starts or stops holding hints back, so the hint context is recomputed at once.
    var onBlocksHintsChange: (() -> Void)?

    init(_ environment: Environment) {
        env = environment
        presenter.onAction = { [weak self] id in self?.handleAction(id) }
        presenter.onEscape = { [weak self] in self?.apply(.escape) }
        footer.handlesEscape = false
        footer.onAction = { [weak self] id in if id == "tour.replay" { self?.onReplayFromMap?() } }
    }

    /// True while an invite or a running tour holds back the one-time hints (design 4.3 rule 8).
    var blocksHints: Bool { inviteVisible || env.host.hints.preferences.tour.phase == .running }

    private func text(_ value: SettingsText) -> String { value.value(env.language()) }
    private var fieldOpen: Bool {
        NSApp.windows.contains { $0.identifier == CockpitWindowController.fieldWindowIdentifier && $0.isVisible }
    }

    // MARK: Entry points

    /// "See what's here": starts the tour at once. False when this build has no cockpit entry (no tour).
    @discardableResult func startFromFirstRun() -> Bool {
        guard !disposed, env.cockpitEntryAvailable() else { return false }
        apply(env.host.hints.preferences.tour.phase == .notStarted ? .start : .replay)
        return true
    }
    func replay() { guard !disposed, env.cockpitEntryAvailable() else { return }; apply(.replay) }
    func apply(_ event: TourEvent) {
        guard !disposed else { return }
        let blocked = blocksHints
        var effect: TourEffect?
        env.host.updateTour { preferences in effect = session.handle(event, preferences: &preferences) }
        if effect == .openCockpit { env.openCockpit() }
        refresh()
        if blocksHints != blocked { onBlocksHintsChange?() }
    }
    func suspend() { stop(); hideReplayFooter() }
    func dispose() {
        guard !disposed else { return }
        disposed = true; stop(); poll?.cancel(); poll = nil; invitePoller.cancel()
        presenter.dispose(); footer.dispose()
    }

    // MARK: Refresh

    func refresh() {
        guard !disposed else { return }
        if isRefreshing { again = true; return }
        isRefreshing = true; defer { isRefreshing = false }
        var passes = 0
        repeat { again = false; passes += 1; pass() } while again && passes < 5
    }
    private func pass() {
        observeCockpit()
        let tour = env.host.hints.preferences.tour
        switch tour.phase {
        case .notStarted: showInviteIfDue()
        case .running: showStep(tour)
        case .done, .skipped: stop()
        }
    }
    /// The cockpit and the Model Fleet open and close by themselves; the reducer decides what that means.
    private func observeCockpit() {
        let showing = env.cockpitShowing()
        if showing != cockpitWasShowing {
            cockpitWasShowing = showing
            apply(showing ? .cockpitOpened : .cockpitClosed)
        }
        let field = fieldOpen
        if field != fieldWasOpen {
            fieldWasOpen = field
            apply(field ? .modelMapOpened : .modelMapClosed)
        }
    }

    private func showInviteIfDue() {
        var gate = TourGate()
        gate.cockpitEntryAvailable = env.cockpitEntryAvailable(); gate.hasSubscription = env.hasSubscription()
        gate.widgetFirstShown = env.widgetShown(); gate.helpMapVisible = env.helpMapVisible(); gate.dragging = env.dragging()
        // The hint arbiter's capture barrier does not apply: the invite is a window of this app, not a capture target.
        gate.captureReady = true
        let widget = env.widgetFrame(), windowChoice = env.windowPolicy()
        logInviteInputs(gate, frame: widget, policy: windowChoice)
        guard gate.inviteDue(env.host.hints.preferences), let target = widget, let policy = windowChoice else {
            logInviteStall(gate, frame: widget, policy: windowChoice)
            hideInvite(); watchForInvite(gate); return
        }
        inviteUnmetSince = nil; inviteStallLogged = false
        let model = TourPanelModel(title: text(TourText.inviteTitle), body: text(TourText.inviteBody), footnote: nil, counter: nil,
                                   primary: .init(id: "tour.start", title: text(TourText.startTour)),
                                   skip: .init(id: "tour.skipInvite", title: text(TourText.skipInvite)),
                                   circles: [], target: target)
        inviteVisible = presenter.show(model, reduceMotion: env.reduceMotion(), sharing: policy.0, collection: policy.1)
        if inviteVisible { invitePoller.cancel() } else { watchForInvite(gate) }
    }
    /// Refresh is event-driven, so a gate input that turns true after the last event (first run done, the quota
    /// spotlight ending, the widget surface published) would never show the invite. Look again until it is shown,
    /// skipped or started; a build without a cockpit entry has no tour and does not poll.
    private func watchForInvite(_ gate: TourGate) {
        guard gate.cockpitEntryAvailable else { invitePoller.cancel(); return }
        invitePoller.start { [weak self] in
            guard let self, !self.disposed else { return true }
            self.refresh()
            return self.inviteVisible || self.env.host.hints.preferences.tour.phase != .notStarted
        }
    }
    private func inviteInputsLine(_ gate: TourGate, frame: CGRect?, policy: (NSWindow.SharingType, NSWindow.CollectionBehavior)?) -> String {
        "entry=\(gate.cockpitEntryAvailable) subscription=\(gate.hasSubscription) widgetShown=\(gate.widgetFirstShown) "
            + "spotlightHold=\(env.spotlightHold()) helpMap=\(gate.helpMapVisible) dragging=\(gate.dragging) "
            + "phase=\(env.host.hints.preferences.tour.phase.rawValue) widgetFrame=\(frame != nil) windowPolicy=\(policy != nil)"
    }
    /// An invite that is still not due after 5 s says so once, at notice level, with every input (D641 walk diagnosis).
    private func logInviteStall(_ gate: TourGate, frame: CGRect?, policy: (NSWindow.SharingType, NSWindow.CollectionBehavior)?) {
        let now = Date()
        guard let since = inviteUnmetSince else { inviteUnmetSince = now; return }
        guard !inviteStallLogged, now.timeIntervalSince(since) > 5 else { return }
        inviteStallLogged = true
        Self.logger.notice("invite not due after 5s: \(self.inviteInputsLine(gate, frame: frame, policy: policy), privacy: .public)")
    }
    /// Debug log of every invite input, once per change, so a walk shows which is false.
    private func logInviteInputs(_ gate: TourGate, frame: CGRect?, policy: (NSWindow.SharingType, NSWindow.CollectionBehavior)?) {
        let line = inviteInputsLine(gate, frame: frame, policy: policy)
        guard line != lastInviteLog else { return }
        lastInviteLog = line
        Self.logger.debug("invite inputs: \(line, privacy: .public)")
    }
    private func hideInvite() { if inviteVisible { presenter.hide(); inviteVisible = false } }

    private func frame(for anchor: TourCircle.Anchor) -> CGRect? {
        switch anchor {
        case .launchButton: return env.launchButtonFrame()
        case .menuBarIcon: return env.menuBarIconFrame()
        case .floatKey: return env.cockpitAttachmentKey()?.frame
        case .portholeShutter: return Self.onCockpit(env.cockpitTourFrames(), "shutter")
        case .expandKey: return Self.onCockpit(env.cockpitTourFrames(), "expand")
        case .firstEffortSliderCap: return Self.onCockpit(env.cockpitTourFrames(), "cap")
        }
    }
    /// A cockpit control's frame, or nil when it is not on the cockpit window (hidden, cropped or stale): a ring must never
    /// point at the desktop.
    static func onCockpit(_ frames: [String: CGRect], _ key: String) -> CGRect? {
        guard let frame = frames[key], let window = frames["window"], window.contains(CGPoint(x: frame.midX, y: frame.midY)) else { return nil }
        return frame
    }
    /// Where a step's bubble hangs: the solid circle; else any circle that is on screen; else the middle of the cockpit
    /// window (the controls the step names are hidden), with no ring.
    static func bubbleTarget(circles: [TourPanelModel.Circle], cockpitWindow: CGRect?) -> (target: CGRect, circles: [TourPanelModel.Circle])? {
        if let solid = circles.first(where: { !$0.dashed }) { return (solid.frame, circles) }
        if let first = circles.first { return (first.frame, circles) }
        guard let window = cockpitWindow else { return nil }
        return (CGRect(x: window.midX, y: window.midY, width: 1, height: 1), [])
    }
    private func showStep(_ tour: TourProgress) {
        inviteVisible = false; invitePoller.cancel()
        guard env.cockpitEntryAvailable() else { presenter.hide(); return }
        if tour.step == .launchButton, env.cockpitShowing() { apply(.cockpitOpened); return }
        // Steps 2 to 4 describe the open cockpit; a closed cockpit, or the open Model Fleet, pauses them.
        if tour.step != .launchButton, !env.cockpitShowing() { presenter.hide(); return }
        if fieldOpen { presenter.hide(); return }
        env.refreshCockpitFrames(); startPolling()
        var context = TourContext()
        context.gaugesOff = env.widgetTurnedOff()
        context.floating = env.cockpitAttachmentKey()?.attached == false
        context.portholeClosedByDefault = Self.portholeClosedByDefault
        let bubble = TourText.bubble(tour.step, context)
        let circles = bubble.circles.compactMap { circle in
            frame(for: circle.anchor).map { TourPanelModel.Circle(frame: $0, dashed: circle.dashed) }
        }
        let window = tour.step == .launchButton ? nil : env.cockpitTourFrames()["window"]
        guard let placed = Self.bubbleTarget(circles: circles, cockpitWindow: window), let policy = env.windowPolicy() else { presenter.hide(); return }
        let primaryID: String
        switch tour.step {
        case .launchButton: primaryID = "tour.openIt"
        case .effortSliders: primaryID = "tour.done"
        default: primaryID = "tour.next"
        }
        let model = TourPanelModel(title: text(bubble.title), body: text(bubble.body), footnote: bubble.footnote.map(text),
                                   counter: "\(bubble.step.rawValue)/\(bubble.count)",
                                   primary: .init(id: primaryID, title: text(bubble.primary)),
                                   skip: .init(id: "tour.skip", title: text(bubble.skip)),
                                   circles: placed.circles, target: placed.target)
        presenter.show(model, reduceMotion: env.reduceMotion(), sharing: policy.0, collection: policy.1)
    }
    private func stop() {
        presenter.hide(); inviteVisible = false
        poll?.cancel(); poll = nil; invitePoller.cancel()
    }
    /// The page's controls move with the cockpit and answer asynchronously, so a running tour looks again twice a second.
    private func startPolling() {
        guard poll == nil else { return }
        poll = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, !self.disposed else { return }
                self.refresh()
            }
        }
    }

    private func handleAction(_ id: String) {
        switch id {
        case "tour.start": apply(.start)
        case "tour.skipInvite", "tour.skip": apply(.skip)
        case "tour.openIt": apply(.openItForMe)
        case "tour.next", "tour.done": apply(.next)
        default: break
        }
    }

    // MARK: Help map footer (design 4.4)

    func showReplayFooter() {
        guard !disposed, env.cockpitEntryAvailable(), let policy = env.windowPolicy(), let screen = NSScreen.main else { return }
        let visible = screen.visibleFrame
        let model = TourPanelModel(title: "", body: text(TourText.keyboardRow), footnote: nil, counter: nil,
                                   primary: .init(id: "tour.replay", title: text(TourText.replayTour)), skip: nil, circles: [],
                                   target: CGRect(x: visible.midX, y: visible.minY, width: 1, height: 1))
        footer.show(model, reduceMotion: env.reduceMotion(), sharing: policy.0, collection: policy.1)
    }
    func hideReplayFooter() { footer.hide() }
}
