// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import WindowTestObserver
@testable import ModelPlanSettings

/// #2997: a dialog started from a window is a sheet on that window; one with no window opens on the clicked display.
@MainActor final class AppDialogTests: XCTestCase {
    private static var plantedPanel: NSPanel?

    func testFloatingPanelCleanup() {
        _ = NSApplication.shared
        let panel = NSPanel(contentRect: .init(x: 80, y: 80, width: 200, height: 100),
                            styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.level = .floating
        panel.orderFrontRegardless()
        XCTAssertTrue(panel.isVisible)

        // Run this test alone with the flag to plant a leak. Keep the panel
        // alive through the observer's block, even if XCTest releases locals.
        if ProcessInfo.processInfo.environment["MODELPLAN_TEST_LEAVE_FLOATING_PANEL"] == "1" {
            Self.plantedPanel = panel
            return
        }
        addTeardownBlock { @MainActor in panel.close() }
    }

    func testClosedWindowDisappearsFromWindowServerAfterAppKitLetsGo() {
        _ = NSApplication.shared
        let panel = NSPanel(contentRect: .init(x: 80, y: 80, width: 200, height: 100),
                            styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.orderFrontRegardless()
        let number = NSNumber(value: panel.windowNumber)
        panel.close()
        XCTAssertFalse(panel.isVisible)

        var reads = 0
        let failure = WindowTestObserverFailure("closed", [], { reads == 0 ? [panel] : [] }, {
            reads += 1
            return reads < 3 ? [number] : []
        })
        XCTAssertNil(failure)
        XCTAssertEqual(reads, 3, "the server still listed the number after AppKit dropped the panel")
    }

    func testVisibleWindowFailsOnFirstReadingEvenWithoutAWindowServerEntry() {
        _ = NSApplication.shared
        let open = window()
        defer { open.close() }
        XCTAssertTrue(open.isVisible)
        var reads = 0
        let failure = WindowTestObserverFailure("open", [], { [open] }, {
            reads += 1
            return []
        })
        XCTAssertEqual(reads, 1)
        XCTAssertEqual(failure, "open left windows: class=NSWindow level=\(open.level.rawValue) number=\(open.windowNumber)")
    }

    private func window() -> NSWindow {
        let window = NSWindow(contentRect: .init(x: 80, y: 80, width: 480, height: 320), styleMask: [.titled, .closable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.orderFront(nil)
        return window
    }

    func testAnAlertStartedFromAWindowIsItsSheetAndBlocksNoOtherWindow() async throws {
        let calling = window(), other = window()
        let alert = NSAlert()
        alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        addTeardownBlock { @MainActor in
            let sheet = alert.window
            let windows = [sheet, calling, other]
            let numbers = windows.map(\.windowNumber)
            if calling.attachedSheet === sheet { calling.endSheet(sheet, returnCode: .cancel) }
            for window in windows {
                window.orderOut(nil)
                window.close()
            }
            // AppKit can finish closing before WindowServer drops the window numbers.
            let deadline = ContinuousClock.now + .seconds(2)
            while true {
                let listed = (NSWindow.windowNumbers(options: [.allSpaces]) ?? []).map(\.intValue)
                let remaining = numbers.filter(listed.contains)
                if remaining.isEmpty { return }
                if ContinuousClock.now >= deadline {
                    XCTFail("Dialog windows still on screen after closing: \(remaining)")
                    return
                }
                try await Task.sleep(for: .milliseconds(10))
            }
        }
        let answered = expectation(description: "answered")
        var response: NSApplication.ModalResponse?
        AppDialog.show(alert, for: calling) { response = $0; answered.fulfill() }
        XCTAssertTrue(calling.attachedSheet === alert.window, "the sheet hangs from the calling window")
        XCTAssertNil(other.attachedSheet)
        XCTAssertNil(NSApp.modalWindow, "nothing is app-modal")
        XCTAssertNil(response, "the answer comes later")
        calling.endSheet(alert.window, returnCode: .alertSecondButtonReturn)
        await fulfillment(of: [answered], timeout: 5)
        XCTAssertEqual(response, .alertSecondButtonReturn)
        XCTAssertNil(calling.attachedSheet)
    }

    @MainActor private final class Seen { var opened = false, insideAJob = false, reset = false, asked = 0 }

    /// Ends the open modal session with `code`. Outside an event the loop looks at its answer only after the next one.
    private func answer(_ code: NSApplication.ModalResponse) {
        guard NSApplication.shared.modalWindow != nil else { return }
        NSApplication.shared.stopModal(withCode: code)
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
                                         windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApplication.shared.postEvent(wake, atStart: true)
        }
    }

    /// Whether a Swift task is running on this thread right now, also further down the stack.
    private func isInsideAJob() -> Bool { withUnsafeCurrentTask { $0 != nil } }

    /// #4053: a modal session started inside a main-actor job holds the main queue until the answer. So the question opens
    /// from the run loop: while it is open, no Swift task is current on the main thread. A session started by the caller's
    /// job still has that task under it. The timer runs on the modal loop itself, so nothing here needs the main queue to be
    /// drained in this test process; CrashLaunchHookJourneyTests and the packaged measurement show that in the app.
    func testAnAwaitedQuestionWithNoWindowOpensOutsideTheCallersJob() async {
        let alert = NSAlert()
        addTeardownBlock { @MainActor in alert.window.close() }
        alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        let seen = Seen()
        let look = Timer(timeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard NSApplication.shared.modalWindow === alert.window else { return }
                seen.opened = true
                if self.isInsideAJob() { seen.insideAJob = true }
                self.answer(.alertSecondButtonReturn)
            }
        }
        RunLoop.main.add(look, forMode: .modalPanel)
        defer { look.invalidate() }
        XCTAssertTrue(isInsideAJob(), "the caller is a job, so the check below can fail")
        let response = await AppDialog.response(to: alert, for: nil)
        XCTAssertTrue(seen.opened, "the question is app-modal")
        XCTAssertFalse(seen.insideAJob, "the question does not hold the job that asked it")
        XCTAssertEqual(response, .alertSecondButtonReturn)
        XCTAssertNil(NSApplication.shared.modalWindow)
    }

    func testAnOpenQuestionRecoversItsLevelAfterALateReset() async {
        let alert = NSAlert()
        addTeardownBlock { @MainActor in alert.window.close() }
        alert.addButton(withTitle: "OK")
        let seen = Seen()
        let deadline = ContinuousClock.now + .seconds(20)
        let look = Timer(timeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard NSApp.modalWindow === alert.window else { return }
                if alert.window.level == AppDialog.level {
                    if seen.reset {
                        self.answer(.alertFirstButtonReturn)
                    } else {
                        // Simulate a level change after the initial placement, without switching the user's app.
                        seen.reset = true
                        alert.window.level = .modalPanel
                    }
                } else if ContinuousClock.now >= deadline {
                    // Only after a look: a first look that comes late still sees the level.
                    self.answer(.abort)
                }
            }
        }
        RunLoop.main.add(look, forMode: .modalPanel)
        defer { look.invalidate() }
        let response = await AppDialog.response(to: alert, for: nil)
        XCTAssertTrue(seen.reset, "The open question reached its intended level before the reset")
        XCTAssertEqual(response, .alertFirstButtonReturn, "The question recovered its level while still modal")
    }

    func testAQuestionNoLongerWantedWhenItsTurnComesIsNotOpened() async {
        let alert = NSAlert()
        let seen = Seen()
        let response = await AppDialog.response(to: alert, for: nil) { seen.asked += 1; return false }
        XCTAssertEqual(seen.asked, 1)
        XCTAssertEqual(response, .abort)
        XCTAssertFalse(alert.window.isVisible)
    }

    func testOnlyAWindowOnScreenTakesASheet() {
        let shown = window()
        addTeardownBlock { @MainActor in shown.close() }
        XCTAssertTrue(AppDialog.sheetParent(shown) === shown)
        shown.orderOut(nil)
        XCTAssertNil(AppDialog.sheetParent(shown))
        XCTAssertNil(AppDialog.sheetParent(nil))
    }

    private let displays: [(frame: CGRect, visible: CGRect)] = [
        (CGRect(x: 0, y: 0, width: 1440, height: 900), CGRect(x: 0, y: 70, width: 1440, height: 805)),
        (CGRect(x: 1440, y: -180, width: 1920, height: 1080), CGRect(x: 1440, y: -180, width: 1920, height: 1055)),
    ]

    func testADialogWithNoWindowOpensOnTheClickedDisplayInItsUpperHalf() throws {
        let size = CGSize(width: 260, height: 200)
        for (click, display) in [(CGPoint(x: 30, y: 899), 0), (CGPoint(x: 3000, y: -100), 1), (CGPoint(x: 1440, y: 500), 1)] {
            let origin = try XCTUnwrap(AppDialog.origin(of: size, clickedAt: click, displays: displays))
            let frame = CGRect(origin: origin, size: size)
            XCTAssertTrue(displays[display].visible.contains(frame), "\(click): \(frame)")
            XCTAssertEqual(frame.midX, displays[display].visible.midX, accuracy: 1)
            XCTAssertGreaterThan(frame.midY, displays[display].visible.midY)
        }
    }

    func testAClickOnNoDisplayFallsBackToTheFirstAndATallDialogStaysInReach() throws {
        let size = CGSize(width: 260, height: 2000)
        let origin = try XCTUnwrap(AppDialog.origin(of: size, clickedAt: CGPoint(x: -500, y: -500), displays: displays))
        XCTAssertEqual(origin.y + size.height, displays[0].visible.maxY, accuracy: 1, "its top, with the title, is on screen")
        XCTAssertNil(AppDialog.origin(of: size, clickedAt: .zero, displays: []))
    }

    func testTheLastClickIsRemembered() {
        AppDialog.noteClick(at: CGPoint(x: 12, y: 34))
        XCTAssertEqual(AppDialog.lastClick, CGPoint(x: 12, y: 34))
    }
}
