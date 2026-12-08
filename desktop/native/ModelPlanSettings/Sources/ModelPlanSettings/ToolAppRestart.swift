// SPDX-License-Identifier: MIT
import AppKit

/// G8 (macrevb-1407-2, coordinator ruling): the one recovery for a tool app that runs but whose local service ModelPlan
/// could not verify (Antigravity `unsupported_login`): quit it, wait until it has exited, then open it again. A tool that
/// is not running is simply opened. Every caller (the Settings row's fix button) uses this; nothing here reads or writes
/// a credential. `Ops` is the only seam, so the sequence is testable without touching real apps.
@MainActor public enum ToolAppRestart {
    public enum Outcome: Equatable, Sendable { case reopened, opened, didNotQuit, notFound }

    public struct Ops {
        /// Running instances of the app at this bundle URL.
        public var isRunning: @MainActor (URL) -> Bool
        /// Ask every running instance to quit (a normal quit, never a force quit).
        public var quit: @MainActor (URL) -> Void
        /// Wait until no instance runs, up to the timeout; false when one is still running.
        public var waitUntilExited: @MainActor (URL, TimeInterval) async -> Bool
        public var open: @MainActor (URL) -> Bool
        public init(isRunning: @escaping @MainActor (URL) -> Bool, quit: @escaping @MainActor (URL) -> Void,
                    waitUntilExited: @escaping @MainActor (URL, TimeInterval) async -> Bool, open: @escaping @MainActor (URL) -> Bool) {
            self.isRunning = isRunning; self.quit = quit; self.waitUntilExited = waitUntilExited; self.open = open
        }
    }

    public static let quitTimeout: TimeInterval = 10

    public static func restart(appAt url: URL?, ops: Ops = live) async -> Outcome {
        guard let url else { return .notFound }
        guard ops.isRunning(url) else { return ops.open(url) ? .opened : .notFound }
        ops.quit(url)
        guard await ops.waitUntilExited(url, quitTimeout) else { return .didNotQuit }
        return ops.open(url) ? .reopened : .notFound
    }

    private static func running(_ url: URL) -> [NSRunningApplication] {
        guard let id = Bundle(url: url)?.bundleIdentifier else { return [] }
        return NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { !$0.isTerminated }
    }

    public static let live = Ops(
        isRunning: { !running($0).isEmpty },
        quit: { url in for app in running(url) { _ = app.terminate() } },
        waitUntilExited: { url, timeout in
            let deadline = Date().addingTimeInterval(timeout)
            while !running(url).isEmpty {
                if Date() >= deadline { return false }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
            return true
        },
        open: { NSWorkspace.shared.open($0) })
}
