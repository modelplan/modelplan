// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// A Deck page that never loads; the coordinator opens, closes and discards it as it does the real one.
@MainActor private final class NoticePage: CockpitPageSurface {
    var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?, onRenderVerified: (() -> Void)?
    var queryTicket: CockpitQueryTicket? { nil }
    private var discarded = false
    func open() {}
    func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
    func clearPrivateViews(adopting: CockpitEngineContext?) async {}
    func discard() {
        guard !discarded else { return }
        discarded = true; onClosed?()
    }
}
@MainActor private final class NoticePages { var made: [NoticePage] = [] }

/// #4053: the real console and coordinator with the shipped notices: no injected sink, so real alerts open.
@MainActor private final class DeckNoticeRig {
    let clock: FakeRecoveryClock
    let root: URL, pages: NoticePages
    let composition: EngineDockMenuComposition, owner: CockpitConsoleOwner
    let coordinator: EngineCockpitCoordinator, surface: SharedEngineCockpitConsole
    var page: NoticePage? { pages.made.last }
    var quitting = false, feedbacks = 0, settings = 0
    init() throws {
        let clock = FakeRecoveryClock(), pages = NoticePages()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("deck-notice-" + UUID().uuidString)
        let client = RouteClient()
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root))
        let composition = EngineDockMenuComposition(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:]),
            createsNativePanels: false, makeClient: { _, _ in client })
        let coordinator = EngineCockpitCoordinator { _ in
            let page = NoticePage(); pages.made.append(page); return page
        }
        coordinator.bind(client: client); owner.coordinator = coordinator
        self.clock = clock; self.pages = pages; self.root = root; self.owner = owner
        self.composition = composition; self.coordinator = coordinator
        surface = SharedEngineCockpitConsole(owner: owner, composition: composition, isForeground: { true }, activate: {},
            now: { clock.now }, schedule: { clock.arm($0, $1) })
        owner.feedback = { [weak self] in self?.feedbacks += 1 }
        owner.settings = { [weak self] in self?.settings += 1 }
        owner.isQuitting = { [weak self] in self?.quitting == true }
    }
    func deliverContext() async {
        await coordinator.consume(.context(.init(sessionID: "s-" + UUID().uuidString.lowercased(),
            floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)))
    }
    func openDeck() async throws {
        await deliverContext()
        surface.show()
        for _ in 0..<500 where !coordinator.presented { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(coordinator.presented, "fixture: the Deck is open")
    }
    /// The engine says the Deck's data failed; the coordinator closes the page itself.
    func featureFails() async {
        await coordinator.consume(.featureFailure(.cockpit, .featureDecode(.cockpit)))
        XCTAssertFalse(surface.wantsVisible, "fixture: that close clears what the user wanted")
    }
    /// Main-actor work goes on while a question is open, so this sees it open and gone.
    func waitForQuestion(open: Bool, within seconds: Double = 20) async throws -> Bool {
        let end = ContinuousClock.now + .seconds(seconds)
        while true {
            // The look comes before the clock: a sleep that ran past the limit still gets its last look (#4477).
            if (NSApplication.shared.modalWindow != nil) == open { return true }
            guard ContinuousClock.now < end else { return false }
            try await Task.sleep(for: .milliseconds(10))
        }
    }
    /// Presses a button of the open question. Outside an event the loop looks at its answer only after the next one.
    func answer(_ code: NSApplication.ModalResponse) {
        guard NSApplication.shared.modalWindow != nil else { return }
        NSApplication.shared.stopModal(withCode: code)
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
                                         windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApplication.shared.postEvent(wake, atStart: true)
        }
    }
    func finish() async throws {
        surface.hide()
        while try await waitForQuestion(open: true, within: 0.3) { answer(.abort); _ = try await waitForQuestion(open: false) }
        await coordinator.shutdown(); await composition.stop()
        try? FileManager.default.removeItem(at: root)
    }
}

extension CommunityCockpitEntryTests {
    /// A failure closes the Deck itself and so clears `wantsVisible`; its notice still opens.
    @MainActor func testADeckNoticeOpensAfterTheCloseItsOwnFailureMade() async throws {
        for repair in [false, true] {
            let rig = try DeckNoticeRig()
            try await rig.openDeck()
            if repair {
                rig.owner.pageFailure?(.bundleResource) // the page reports it, then ends
                rig.page?.discard()
                XCTAssertFalse(rig.surface.wantsVisible)
            } else {
                await rig.featureFails()
                rig.clock.advance(by: 4_000)
            }
            let opened = try await rig.waitForQuestion(open: true)
            XCTAssertTrue(opened, repair ? "a page to repair" : "a feature failure")
            rig.answer(.alertFirstButtonReturn)
            _ = try await rig.waitForQuestion(open: false)
            try await rig.finish()
        }
    }

    /// The timer fired, the notice waits for its turn, and in that moment the Deck closes or is opened anew.
    @MainActor func testADeckNoticeIsDroppedByTheUsersCloseSleepAndANewerOpen() async throws {
        let ends: [(String, @MainActor (DeckNoticeRig) -> Void)] = [
            ("the page's own close", { $0.page?.discard() }), ("the app's close", { $0.surface.requestClose() }),
            ("sleep, lock and quitting", { $0.surface.hide() }), ("a newer open", { $0.surface.show() }),
        ]
        for (name, end) in ends {
            let rig = try DeckNoticeRig()
            try await rig.openDeck()
            rig.coordinator.onUnavailable?(.query("featureDecode"))
            rig.clock.advance(by: 4_000)
            end(rig)
            let opened = try await rig.waitForQuestion(open: true, within: 0.5)
            XCTAssertFalse(opened, name)
            try await rig.finish()
        }
    }

    /// Nobody pressed Cancel on a History notice that never opened, so the Deck stays.
    @MainActor func testADroppedHistoryNoticeLeavesTheDeckOpen() async throws {
        let rig = try DeckNoticeRig()
        try await rig.openDeck()
        rig.surface.handle(.openHistory("synthetic"))
        rig.surface.show()
        let opened = try await rig.waitForQuestion(open: true, within: 0.5)
        XCTAssertFalse(opened, "a newer open replaced it")
        XCTAssertTrue(rig.surface.wantsVisible)
        XCTAssertTrue(rig.coordinator.presented, "the Deck is still open")
        try await rig.finish()
    }

    /// The engine's first context arrives while the notice is open: the waiting open succeeds and the notice is over.
    @MainActor func testAPageThatOpensClosesTheOpenDeckNoticeAndTheQueuedOne() async throws {
        let rig = try DeckNoticeRig()
        rig.surface.show()
        for _ in 0..<500 where rig.clock.timers.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        rig.clock.advance(by: 60_000) // the slow-engine notice
        let opened = try await rig.waitForQuestion(open: true)
        XCTAssertTrue(opened, "fixture: the notice is open")
        rig.coordinator.onUnavailable?(.query("featureDecode"))
        rig.clock.advance(by: 4_000) // a different one, which would follow the answer
        await rig.deliverContext()
        let closed = try await rig.waitForQuestion(open: false)
        XCTAssertTrue(closed, "no modal window remains")
        let followed = try await rig.waitForQuestion(open: true, within: 0.5)
        XCTAssertFalse(followed, "no queued notice follows")
        XCTAssertTrue(rig.surface.wantsVisible)
        XCTAssertTrue(rig.coordinator.presented, "the Deck is open")
        XCTAssertEqual([rig.feedbacks, rig.settings], [0, 0], "no button ran")
        try await rig.finish()
    }

    @MainActor func testAPageDrawnAgainClosesTheOpenDeckNotice() async throws {
        let rig = try DeckNoticeRig()
        try await rig.openDeck()
        rig.coordinator.onUnavailable?(.query("featureDecode"))
        rig.clock.advance(by: 4_000)
        let opened = try await rig.waitForQuestion(open: true)
        XCTAssertTrue(opened, "fixture: the notice is open")
        rig.page?.onRenderVerified?()
        let closed = try await rig.waitForQuestion(open: false)
        XCTAssertTrue(closed, "the Deck shows readings, so the notice is over")
        XCTAssertTrue(rig.coordinator.presented)
        XCTAssertEqual([rig.feedbacks, rig.settings], [0, 0], "no button ran")
        try await rig.finish()
    }

    /// Send Feedback, Open Settings and Readings do what they say, but not once the app began to quit.
    @MainActor func testADeckNoticeAnsweredWhileTheAppQuitsOpensNothing() async throws {
        for quits in [false, true] {
            for (history, button) in [(false, NSApplication.ModalResponse.alertSecondButtonReturn),
                                      (true, .alertFirstButtonReturn), (true, .alertSecondButtonReturn)] {
                let rig = try DeckNoticeRig(), name = "quits=\(quits) history=\(history) button=\(button.rawValue)"
                try await rig.openDeck()
                if history { rig.surface.handle(.openHistory("synthetic")) }
                else { await rig.featureFails(); rig.clock.advance(by: 4_000) }
                let opened = try await rig.waitForQuestion(open: true)
                XCTAssertTrue(opened, "fixture: \(name)")
                rig.quitting = quits
                rig.answer(button)
                _ = try await rig.waitForQuestion(open: false)
                try await Task.sleep(for: .milliseconds(200)) // the answer is followed in the notice's own job
                let feedbacks = !quits && !history ? 1 : 0
                let settings = !quits && history && button == .alertFirstButtonReturn ? 1 : 0
                let fallback = !quits && history && button == .alertSecondButtonReturn
                try? await g1Wait("\(name): the answer is followed", seconds: 10) { // late on a busy Mac (#4477)
                    rig.feedbacks == feedbacks && rig.settings == settings && (rig.surface.fallback != nil) == fallback
                }
                XCTAssertEqual(rig.feedbacks, !quits && !history ? 1 : 0, name)
                XCTAssertEqual(rig.settings, !quits && history && button == .alertFirstButtonReturn ? 1 : 0, name)
                XCTAssertEqual(rig.surface.fallback != nil, !quits && history && button == .alertSecondButtonReturn, name)
                rig.surface.fallback?.hide()
                try await rig.finish()
            }
        }
    }

    @MainActor func testTheDeckNoticesKnowThatTheAppQuits() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("deck-quit-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let app = CommunityCockpitApplicationFactory.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:]),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root), createsNativePanels: false, activateSettings: {})
        let owner = try XCTUnwrap(CommunityCockpitApplicationFactory.ownerForChecks)
        XCTAssertFalse(owner.isQuitting())
        await app.prepareForTermination()
        XCTAssertTrue(owner.isQuitting())
    }

    /// A question the app opened takes all input, so nothing of the app may lie over it: not the Quota Bar, at rest or
    /// dragged, nor the Glance or the widget's spotlight, also when they open after it.
    @MainActor func testNoWindowOfTheAppOpensOverAQuestion() async throws {
        let rig = try DeckNoticeRig()
        try await rig.openDeck()
        await rig.featureFails()
        rig.clock.advance(by: 4_000)
        let opened = try await rig.waitForQuestion(open: true)
        XCTAssertTrue(opened, "fixture: the notice is open")
        let question = try XCTUnwrap(NSApplication.shared.modalWindow)
        defer {
            if NSApplication.shared.modalWindow === question { rig.answer(.abort) }
        }
        try await g1Wait("the modal question is above the spotlight", seconds: 0.2) {
            question.isVisible && question.level == AppDialog.level
        }
        // Reproduce a late AppKit level reset after the initial modal placement has already run.
        question.level = .modalPanel
        try await g1Wait("the same question regains its level", seconds: 0.2) {
            NSApplication.shared.modalWindow === question && question.level == AppDialog.level
        }
        let start = ContinuousClock.now
        let deadline = start + .seconds(1)
        var later: [NSPanel] = []
        defer { later.forEach { $0.close() } }
        @MainActor func sample(_ order: [Int]) -> String {
            let front = NSWorkspace.shared.frontmostApplication
            let positions = later.map { "\($0.level.rawValue)=\(order.firstIndex(of: $0.windowNumber) ?? -1)" }
            return "Question at \(ContinuousClock.now - start), "
                + "NSApp.isActive=\(NSApp.isActive), frontmost=\(front?.bundleIdentifier ?? front?.localizedName ?? "none"), "
                + "question.level=\(question.level.rawValue), NSApp.modalWindow === question: \(NSApp.modalWindow === question), "
                + "index \(order.firstIndex(of: question.windowNumber) ?? -1), panel indices \(positions)"
        }
        for level in [CockpitWindowController.widgetLevel, CockpitWindowController.aboveCockpitLevel, .statusBar, QuotaWidgetSpotlightStyle.level] {
            let panel = NSPanel(contentRect: question.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.isReleasedWhenClosed = false; panel.level = level
            panel.orderFrontRegardless()
            later.append(panel)
        }
        // Keep sampling after the first correct order. A later activation can change it again.
        var order = (NSWindow.windowNumbers(options: []) ?? []).map(\.intValue) // front to back
        var trace = sample(order)
        while ContinuousClock.now < deadline {
            try await Task.sleep(until: min(deadline, ContinuousClock.now + .milliseconds(100)), clock: .continuous)
            order = (NSWindow.windowNumbers(options: []) ?? []).map(\.intValue)
            trace = sample(order)
        }
        XCTAssertTrue(NSApplication.shared.modalWindow === question, trace)
        XCTAssertEqual(question.level, AppDialog.level, trace)
        XCTAssertGreaterThan(question.level.rawValue, CockpitWindowController.widgetLevel.rawValue, "the Quota Bar")
        let place = try XCTUnwrap(order.firstIndex(of: question.windowNumber), trace)
        for panel in later {
            let index = try XCTUnwrap(order.firstIndex(of: panel.windowNumber), "level \(panel.level.rawValue) is on screen")
            XCTAssertGreaterThan(index, place, "a window at level \(panel.level.rawValue) stays behind the question")
        }
        rig.answer(.alertFirstButtonReturn)
        let closed = try await rig.waitForQuestion(open: false)
        XCTAssertTrue(closed, "the question closes")
        try await rig.finish()
    }
}
