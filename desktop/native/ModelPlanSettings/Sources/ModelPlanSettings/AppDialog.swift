// SPDX-License-Identifier: MIT
import AppKit

/// #2997: the one place ModelPlan shows an alert or a save panel.
/// Started from a window: a sheet on that window, so it is on the window's display and blocks only what it is about.
/// No window (a launch, a menu, the Quota Bar): app-modal, on the display the user last clicked, in front.
/// scripts/dialog-policy.mjs refuses `runModal` anywhere else, apart from the start and quit files.
@MainActor public enum AppDialog {
    public typealias Reply = @MainActor (NSApplication.ModalResponse) -> Void

    /// The window a sheet can hang from: the calling window, while it is on screen.
    static func sheetParent(_ window: NSWindow?) -> NSWindow? {
        guard let window, window.isVisible, !window.isMiniaturized else { return nil }
        return window
    }

    /// With a window, `reply` comes when the sheet ends; without one, before this returns.
    public static func show(_ alert: NSAlert, for window: NSWindow?, reply: @escaping Reply = { _ in }) {
        guard let parent = sheetParent(window) else { reply(run(alert)); return }
        alert.beginSheetModal(for: parent) { response in
            alert.window.orderOut(nil) // so a follow-up sheet (the save panel) attaches at once
            reply(response)
        }
    }

    public static func show(_ panel: NSSavePanel, for window: NSWindow?, reply: @escaping Reply) {
        guard let parent = sheetParent(window) else {
            reply(bringForward(panel) { panel.runModal() })
            return
        }
        panel.beginSheetModal(for: parent) { response in
            panel.orderOut(nil)
            reply(response)
        }
    }

    /// The same as `show`, for a caller that awaits the answer. The way for every question the app opens by itself:
    /// with no window it is app-modal, but the app's own work goes on (#4053). The main queue runs one job at a time, so a
    /// modal session started inside a main-actor job holds every other one until the answer. This one starts from the
    /// run loop, between two jobs, and its nested loop goes on draining the queue. In the default mode only: it waits for
    /// an open menu or another question. `wanted` is asked once more just before it opens; false opens nothing (.abort).
    public static func response(to alert: NSAlert, for window: NSWindow?,
                                ifStill wanted: @escaping @MainActor @Sendable () -> Bool = { true }) async -> NSApplication.ModalResponse {
        if let parent = sheetParent(window) { return await alert.beginSheetModal(for: parent) }
        return await withCheckedContinuation { continuation in
            RunLoop.main.perform(inModes: [.default]) {
                MainActor.assumeIsolated { continuation.resume(returning: wanted() ? run(alert) : .abort) }
            }
        }
    }

    /// A question with no window, answered before the caller goes on: for a press, and for a launch before the run loop.
    /// Inside a main-actor job it stops the app's other work, so the app never opens one by itself this way.
    @discardableResult public static func run(_ alert: NSAlert) -> NSApplication.ModalResponse {
        alert.layout()
        return bringForward(alert.window) { alert.runModal() }
    }

    /// Ends an open question that is no longer true, without a button: its answer is `.abort`. Only the innermost modal
    /// session can end, so one that lies under another question ends after that one. Outside an event the loop looks at
    /// its answer only after the next event, so one is posted.
    public static func withdraw(_ alert: NSAlert) {
        let application = NSApplication.shared, window = alert.window
        guard window.isVisible, let open = application.modalWindow else { return }
        guard open === window else {
            let again = Timer(timeInterval: 0.2, repeats: false) { _ in MainActor.assumeIsolated { withdraw(alert) } }
            RunLoop.main.add(again, forMode: .common)
            RunLoop.main.add(again, forMode: .modalPanel)
            return
        }
        application.stopModal(withCode: .abort)
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
                                         windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            application.postEvent(wake, atStart: true)
        }
    }

    /// Above every window of the app: the Quota Bar (at `.statusBar` while it is dragged), the Glance (`.statusBar`) and
    /// the widget's spotlight, one above that. A modal question takes all input, so one that is covered locks the app.
    public static let level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 2)

    private static func bringForward(_ window: NSWindow, run: () -> NSApplication.ModalResponse) -> NSApplication.ModalResponse {
        NSApplication.shared.activate()
        place(window)
        // AppKit can centre the window and set its own level on entry. A single callback can run before the
        // window becomes modal. Check after modal events, including activation changes, until the session ends.
        let loop = CFRunLoopGetMain()
        let mode = CFRunLoopMode(rawValue: RunLoop.Mode.modalPanel.rawValue as CFString)
        let activities = CFRunLoopActivity.beforeWaiting.rawValue | CFRunLoopActivity.exit.rawValue
        var placed = false
        let observer = CFRunLoopObserverCreateWithHandler(nil, activities, true, 0) { _, _ in
            MainActor.assumeIsolated {
                guard NSApplication.shared.modalWindow === window, window.isVisible else { return }
                if !placed {
                    placed = true
                    place(window)
                } else if window.level != level {
                    // Keep a question the user moved where they left it.
                    window.level = level
                    if NSApplication.shared.isActive { window.orderFrontRegardless() }
                }
            }
        }
        CFRunLoopAddObserver(loop, observer, mode)
        defer { CFRunLoopRemoveObserver(loop, observer, mode) }
        return run()
    }

    private static func place(_ window: NSWindow) {
        let displays = NSScreen.screens.map { (frame: $0.frame, visible: $0.visibleFrame) }
        if let origin = origin(of: window.frame.size, clickedAt: lastClick ?? NSEvent.mouseLocation, displays: displays) {
            window.setFrameOrigin(origin)
        }
        window.level = level
        window.orderFrontRegardless()
    }

    /// Across the middle of the clicked display, in its upper part, where macOS puts an alert.
    static func origin(of size: CGSize, clickedAt point: CGPoint, displays: [(frame: CGRect, visible: CGRect)]) -> CGPoint? {
        guard let display = displays.first(where: { NSMouseInRect(point, $0.frame, false) }) ?? displays.first else { return nil }
        let area = display.visible
        let x = max(area.minX, area.midX - size.width / 2)
        // A dialog taller than the display keeps its top, with the title, on screen.
        let y = size.height > area.height ? area.maxY - size.height : area.minY + (area.height - size.height) * 2 / 3
        return CGPoint(x: x.rounded(), y: y.rounded())
    }

    /// Where the user last clicked, in this app or another: only the point, only in memory.
    private(set) static var lastClick: CGPoint?
    private static var clickWatch: [Any] = []

    public static func noteClick(at point: CGPoint = NSEvent.mouseLocation) { lastClick = point }

    /// Call once at launch. Mouse monitors need no permission. A menu choice is seen by neither monitor while the menu
    /// tracks, so the menu's own notification records it.
    public static func watchClicks() {
        guard clickWatch.isEmpty else { return }
        let presses: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        let elsewhere = NSEvent.addGlobalMonitorForEvents(matching: presses) { _ in
            MainActor.assumeIsolated { noteClick() }
        }
        let here = NSEvent.addLocalMonitorForEvents(matching: presses) { event in
            MainActor.assumeIsolated { noteClick() }
            return event
        }
        let menus = NotificationCenter.default.addObserver(forName: NSMenu.willSendActionNotification, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated { noteClick() }
        }
        clickWatch = [elsewhere, here].compactMap { $0 } + [menus]
    }
}

/// The two dialogs a window's flow shows. Tests record the window each one is given.
public struct DialogSurface {
    public var alert: @MainActor (NSAlert, NSWindow?, @escaping AppDialog.Reply) -> Void
    /// The reply is the chosen file, or nil when the user cancels.
    public var save: @MainActor (NSSavePanel, NSWindow?, @escaping @MainActor (URL?) -> Void) -> Void

    public init(alert: @escaping @MainActor (NSAlert, NSWindow?, @escaping AppDialog.Reply) -> Void,
                save: @escaping @MainActor (NSSavePanel, NSWindow?, @escaping @MainActor (URL?) -> Void) -> Void) {
        self.alert = alert; self.save = save
    }

    public static var live: DialogSurface {
        DialogSurface(alert: { alert, window, reply in AppDialog.show(alert, for: window, reply: reply) },
                      save: { panel, window, reply in
            AppDialog.show(panel, for: window) { response in reply(response == .OK ? panel.url : nil) }
        })
    }
}
