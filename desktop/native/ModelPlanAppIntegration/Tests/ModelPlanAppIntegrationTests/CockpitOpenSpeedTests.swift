// SPDX-License-Identifier: MIT
import Darwin
import Foundation
import XCTest
import WebKit
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

#if MODELPLAN_TEST_ONLY_SPI
/// G3-42 / CKP-SHELL-20 (owner D50): a click on the cockpit must show it with data within a few hundred
/// milliseconds. These run the normal entry (`EngineRowsEntry.make` with `cockpitEntryEnabled: true`), the
/// production factory and console, the real CLI app-server on synthetic data and the real WKWebView page.
extension CommunityCockpitEntryTests {
    static func syntheticHome(_ root: URL, helper: URL, runningCodex: Bool = false) async throws -> [String: String] {
        let home = root.appendingPathComponent("home")
        try FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Caches/modelplan/observed"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: home.appendingPathComponent(".codex"), withIntermediateDirectories: true)
        let environment = ["HOME": home.path, "TMPDIR": home.path, "PATH": "/usr/bin:/bin", "LANG": "C"]
        func command(_ arguments: [String], input: [String: Any]? = nil) async throws -> [String: Any] {
            let process = Process(), output = Pipe()
            process.executableURL = helper
            process.arguments = arguments
            process.environment = environment
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            let stdin = input.map { _ in Pipe() }
            process.standardInput = stdin ?? FileHandle.nullDevice
            try process.run()
            if let input, let stdin {
                try stdin.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: input))
                try stdin.fileHandleForWriting.close()
            }
            // 30 s, not 5: a cold helper start on a loaded runner (train e7f13b77 on mac-gui-2) took longer than 5 s and
            // surfaced as the misleading NSCocoaErrorDomain 256 "cannot open file". A real hang still fails, with its name.
            let deadline = ContinuousClock.now + .seconds(30)
            while process.isRunning && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
            if process.isRunning {
                process.terminate()
                XCTFail("synthetic-home helper command timed out after 30 s: \(arguments.joined(separator: " "))")
                throw CocoaError(.fileReadUnknown)
            }
            XCTAssertEqual(process.terminationStatus, 0, arguments.joined(separator: " "))
            return try XCTUnwrap(JSONSerialization.jsonObject(with: output.fileHandleForReading.readDataToEndOfFile()) as? [String: Any])
        }
        _ = try await command(["consent", "init", "--json"])
        let before = try await command(["consent", "--json"])
        let epoch = try XCTUnwrap(before["storeEpoch"] as? String)
        _ = try await command(["consent", "grant", "--json"], input: [
            "requestId": UUID().uuidString.lowercased(), "expectStoreEpoch": epoch,
            "expectGeneration": try XCTUnwrap(before["generation"] as? Int),
            "consentTextVersion": try XCTUnwrap(before["consentTextVersion"] as? Int),
            "allow": runningCodex ? ["codex.local_history", "codex.runtime_usage"] : ["codex.local_history"],
            "deny": [String]()
        ])
        if runningCodex {
            let after = try await command(["consent", "--json"])
            try seedRunningCodexBudget(home: home, epoch: epoch, generation: XCTUnwrap(after["generation"] as? Int))
        }
        return environment
    }
    /// One fresh Codex reading in the synthetic home, so the real CLI emits a Codex row on the "dock" surface and the
    /// cockpit has one subscription column. Without it the synthetic home has no reading, the producer drops "dock"
    /// (G3-38, D76) and the real page shows the CKP-ENG-57 empty engine, which draws no table and so no plugin column.
    /// The record has the shape `testG313RealCLIRecoversRetainedWeeklyCard` uses.
    static func seedCodexSubscription(_ root: URL) throws {
        let day = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: Date())
        let sessions = root.appendingPathComponent(String(format: "home/.codex/sessions/%04d/%02d/%02d", day.year!, day.month!, day.day!), isDirectory: true)
        try FileManager.default.createDirectory(at: sessions, withIntermediateDirectories: true)
        let value: [String: Any] = ["timestamp": ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60)), "type": "event_msg",
            "payload": ["type": "token_count", "rate_limits": ["limit_id": "codex", "plan_type": "plus",
                "primary": ["used_percent": 30, "window_minutes": 10080,
                            "resets_at": Int(Date().addingTimeInterval(86400).timeIntervalSince1970)]]]]
        var data = try JSONSerialization.data(withJSONObject: value)
        data.append(0x0a)
        try data.write(to: sessions.appendingPathComponent("rollout-synthetic-plugins.jsonl"))
    }
    /// CKP-ENG-57: the real page draws its engine table (and so any plugin column) only with a subscription column.
    static let engineDrawnScript = "document.getElementById('cockpit')?.dataset.engineEmpty==='false'"

    /// Resident memory of the WebKit helper processes, in KiB, by process. RSS counts shared pages, so
    /// differences between two samples are the useful number, not the totals.
    static func webKitMemory() -> [Int32: Int] {
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/ps")
        process.arguments = ["-axo", "pid=,rss=,comm="]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return [:] }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        var result: [Int32: Int] = [:]
        for line in String(decoding: data, as: UTF8.self).split(separator: "\n") where line.contains("com.apple.WebKit.") {
            let fields = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
            if fields.count == 3, let pid = Int32(fields[0]), let rss = Int(fields[1]) { result[pid] = rss }
        }
        return result
    }

    /// Physical footprint (what Activity Monitor calls Memory) of one process, in KiB.
    static func footprintKiB(_ pid: Int32) -> Int {
        var usage = rusage_info_v4()
        let result = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
        }
        return result == 0 ? Int(usage.ri_phys_footprint / 1024) : -1
    }
    /// WebKit helper processes by pid, with their footprint in KiB.
    static func webKitFootprints() -> [Int32: Int] {
        Dictionary(uniqueKeysWithValues: webKitMemory().keys.map { ($0, footprintKiB($0)) })
    }
    private static func ms(_ start: ContinuousClock.Instant, _ end: ContinuousClock.Instant = .now) -> Int {
        let (seconds, attoseconds) = (end - start).components
        return Int(seconds) * 1000 + Int(attoseconds / 1_000_000_000_000_000)
    }

    /// Click to first data on a hosted runner. The PR measured 26 to 88 ms there on most runs, but a loaded
    /// runner once took 1040 ms (the query alone took 1045 ms in that run), and a cold start is about 3.3 s.
    /// This hosted gate only catches a lost prewarm. The product target on a real Mac stays under 800 ms,
    /// and that is checked by device evidence (C-01, C-36, tracked in #470), not by this bound. On a GitHub-hosted
    /// runner (`HostedRunnerTiming.isHosted`) the bound holds for the median of the runs; elsewhere for every run.
    static let hostedClickToDataBoundMs = 1500
    /// WebKit footprint while the cockpit is shown, by launch label ("prewarm", "baseline"), for the comparison
    /// printed after both launches of one test run.
    @MainActor static var shownFootprints: [String: [(kib: Int, processes: Int)]] = [:]

    private final class OpenProbe {
        typealias Render = (at: ContinuousClock.Instant, frame: CGRect, rootHeight: CGFloat?)
        var made: [CockpitWindowController] = []
        var rendered: [ObjectIdentifier: [Render]] = [:]
        var layouts: [ObjectIdentifier: [String]] = [:]
        var layoutReads: [Task<Void, Never>] = []
        var trace: [(step: String, at: ContinuousClock.Instant)] = []
        var log: [String] = []
        var timing: [(line: String, at: ContinuousClock.Instant)] = []
        func timed(_ prefix: String, after: ContinuousClock.Instant) -> String? {
            timing.first { $0.line.hasPrefix(prefix) && $0.at > after }?.line
        }
        func traced(_ step: String, after: ContinuousClock.Instant) -> ContinuousClock.Instant? {
            trace.first { $0.step == step && $0.at > after }?.at
        }
        func renders(_ page: CockpitWindowController, after: ContinuousClock.Instant) -> [Render] {
            (rendered[ObjectIdentifier(page)] ?? []).filter { $0.at > after }
        }
    }

    /// One launch of the normal entry on the real page and CLI, then three opens. With `prewarm` it asserts
    /// the CKP-SHELL-20 open; without, it only reports the open as it was before.
    @MainActor private func measureLaunch(prewarm: Bool, root: URL, official: URL, cli: URL, speedBudget: Bool = false) async throws {
        let label = prewarm ? "prewarm" : "baseline"
        let app = try Self.ownerTestShapedApp(at: root.appendingPathComponent("package"), helper: cli, ownerTest: true, official: official)
        // Click-to-data samples of the prewarmed launch on a hosted runner, enforced as a median after the runs.
        var hostedClickToDataMs: [Int] = []
        let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
        let environment = try await Self.syntheticHome(root, helper: helper)
        let probe = OpenProbe()
        let saved = (CommunityCockpitApplicationFactory.verificationPage, CommunityCockpitApplicationFactory.verificationCockpitTrace,
                     CommunityCockpitApplicationFactory.verificationConsoleNotice, CockpitFailureLog.verificationLine,
                     CommunityCockpitApplicationFactory.verificationPrewarm, CockpitTimingLog.verificationLine)
        CommunityCockpitApplicationFactory.verificationPrewarm = prewarm
        CommunityCockpitApplicationFactory.verificationCockpitTrace = { probe.trace.append((step: $0, at: ContinuousClock.now)) }
        // A failed open asks for a notice; record it instead of a modal alert.
        CommunityCockpitApplicationFactory.verificationConsoleNotice = { _ in probe.log.append("notice") }
        CockpitFailureLog.verificationLine = { probe.log.append($0) }
        CockpitTimingLog.verificationLine = { probe.timing.append((line: $0, at: ContinuousClock.now)) }
        CommunityCockpitApplicationFactory.verificationPage = { [weak probe] page in
            let id = ObjectIdentifier(page)
            probe?.made.append(page)
            // At launch a busy WebKit process can answer the hidden state late; the first hidden page must survive it.
            if prewarm, probe?.made.count == 1 { page.verificationHoldHiddenVisibilityReceipt = true }
            let built = ContinuousClock.now
            page.verificationWarmPainted = { [weak probe] painted in
                probe?.log.append("warmPaint painted=\(painted) sinceBuiltMs=\(Self.ms(built))")
            }
            page.onRendered = { [weak page, weak probe] in
                guard let page, let probe else { return }
                probe.rendered[id, default: []].append((at: ContinuousClock.now, frame: page.window?.frame ?? .zero, rootHeight: page.verificationRootHeight))
                // Read in order with the page's own messages, so each read sees the render it follows.
                probe.layoutReads.append(Task { @MainActor in
                    let layout = try? await page.verificationWebView?.evaluateJavaScript("""
                        [...document.querySelectorAll('#cockpit > *')].map(e=>{const r=e.getBoundingClientRect();
                        return [r.x,r.y,r.width,r.height].map(Math.round).join(',')}).join(';')
                        """) as? String
                    probe.layouts[id, default: []].append(layout ?? "unreadable")
                })
            }
        }
        defer {
            CommunityCockpitApplicationFactory.verificationPage = saved.0
            CommunityCockpitApplicationFactory.verificationCockpitTrace = saved.1
            CommunityCockpitApplicationFactory.verificationConsoleNotice = saved.2
            CockpitFailureLog.verificationLine = saved.3
            CommunityCockpitApplicationFactory.verificationPrewarm = saved.4
            CockpitTimingLog.verificationLine = saved.5
        }
        func kib(_ sample: [Int32: Int]) -> Int { sample.values.filter { $0 > 0 }.reduce(0, +) }
        let settings = try await completedOnboarding(try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"]))
        let memoryAtLaunch = Self.webKitFootprints()
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-g3-42",
            allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, bundleURL: app, cockpitEntryEnabled: true)
        tearDownOnMain {
            for read in probe.layoutReads { await read.value }
            probe.layoutReads.removeAll()
        }
        let launch = ContinuousClock.now
        await entry.prepare()
        await entry.composition.start()
        defer {
            print("G3-42-LOG \(label) " + probe.log.joined(separator: " | "))
            print("G3-42-TIMINGLOG \(label) " + probe.timing.map(\.line).joined(separator: " | "))
        }
        do {
            for _ in 0..<1500 where entry.composition.store.snapshot.delivery == nil { try await Task.sleep(for: .milliseconds(10)) }
            let session = try XCTUnwrap(entry.composition.store.snapshot.delivery != nil ? ContinuousClock.now : nil, "\(label): the engine session is up")
            if prewarm {
                // The only prewarm must be ready and have a last reply before the click.
                func warmPage() -> CockpitWindowController? {
                    guard let page = probe.made.last, page.verificationWebView != nil, page.bridge.ready,
                          probe.traced("warm.reply", after: launch) != nil else { return nil }
                    return page
                }
                for _ in 0..<3000 where warmPage() == nil { try await Task.sleep(for: .milliseconds(10)) }
                let warm = try XCTUnwrap(warmPage(), "the app loads a hidden page after launch and fills the last reply without a click")
                // The first page of a process may still be painting once at alpha 0, ignoring the mouse.
                for _ in 0..<800 where !warm.verificationFrozen { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertTrue(warm.verificationFrozen, "the preloaded web view is detached from the window hierarchy")
                XCTAssertEqual(probe.made.filter { $0.verificationWebView != nil }.count, 1, "one hidden page")
                XCTAssertFalse(warm.window?.isVisible ?? true, "the hidden page is out of view once its warm paint ends")
                XCTAssertFalse(warm.window?.isKeyWindow ?? true, "and never takes focus")
                XCTAssertTrue(probe.renders(warm, after: launch).isEmpty, "nothing is rendered into a hidden page")
                // G3-161: the one kept page is frozen while hidden: inactive, with no running animation or transition.
                let frozen = try await warm.verificationWebView?.evaluateJavaScript("""
                    (()=>{const c=document.getElementById('cockpit');
                    return (c?.dataset.active==='true'?'active':'inactive')+' running='+document.getAnimations().filter(a=>a.playState==='running').length})()
                    """) as? String
                XCTAssertEqual(frozen, "inactive running=0", "the hidden page runs no motion")
                // Past the 2 s visibility deadline: a late hidden-state receipt does not fail the hidden page.
                if let ready = probe.traced("warm.ready", after: launch), Self.ms(ready) < 2500 {
                    try await Task.sleep(for: .milliseconds(2500 - Self.ms(ready)))
                }
                XCTAssertFalse(probe.log.contains { $0.hasPrefix("page-failure") }, "the hidden page is not failed: \(probe.log)")
                XCTAssertTrue(probe.made.count == 1 && warm.verificationWebView != nil, "the first hidden page is kept, not rebuilt")
                XCTAssertNotNil(probe.timed("prewarm hidden-visibility-late", after: launch), "the late receipt is logged")
                XCTAssertNotNil(probe.timed("prewarm warm-paint painted=", after: launch), "the warm paint is logged")
                let memoryWarm = Self.webKitFootprints()
                print("G3-42-PREWARM sessionMs=\(Self.ms(launch, session)) launchToWarmReadyMs=\(probe.traced("warm.ready", after: launch).map { Self.ms(launch, $0) } ?? -1) "
                    + "launchToLastReplyMs=\(probe.traced("warm.reply", after: launch).map { Self.ms(launch, $0) } ?? -1) "
                    + "hiddenPagesBuilt=\(probe.made.count) webKitFootprintKiB atLaunch=\(kib(memoryAtLaunch)) warm=\(kib(memoryWarm)) "
                    + "newWebKitProcesses=\(Set(memoryWarm.keys).subtracting(memoryAtLaunch.keys).count)")
            } else {
                try await Task.sleep(for: .seconds(3))
            }
            for run in 1...(speedBudget ? 10 : 3) {
                if prewarm, run > 1 {
                    XCTAssertEqual(probe.made.count, 1, "run \(run): closing never loads another prewarm")
                    XCTAssertTrue(probe.made.last?.verificationFrozen == true, "run \(run): the same cleared page is frozen")
                    try await Task.sleep(for: .milliseconds(300))
                } else if run > 1 {
                    try await Task.sleep(for: .seconds(2))
                }
                let pagesBefore = probe.made.count
                let click = ContinuousClock.now
                entry.showConsole()
                func shown() -> CockpitWindowController? { prewarm ? probe.made.last : (probe.made.count > pagesBefore ? probe.made.last : nil) }
                for _ in 0..<5000 {
                    if let page = shown(), probe.renders(page, after: click).count >= 2 || page.verificationWebView == nil { break }
                    try await Task.sleep(for: .milliseconds(2))
                }
                // The baseline launch (no prewarm) only feeds the memory comparison. Its cold page can miss the 2 s
                // visibility deadline on a slow hosted runner and the engine then holds back the next build, so a click
                // that shows nothing is retried once after the hold-back instead of failing the whole test.
                // The prewarmed launch, which carries the speed claims, keeps the strict check.
                if !prewarm, shown() == nil {
                    print("G3-42-BASELINE run=\(run) no page after the click; retrying once after a pause")
                    try await Task.sleep(for: .seconds(6))
                    entry.showConsole()
                    for _ in 0..<5000 where shown() == nil { try await Task.sleep(for: .milliseconds(2)) }
                    if shown() == nil { continue }
                }
                let page = try XCTUnwrap(shown(), "\(label) run \(run): the click shows a page")
                let renders = probe.renders(page, after: click)
                let lastShown = probe.traced("display.last", after: click), fresh = probe.traced("query.reply", after: click)
                func at(_ value: ContinuousClock.Instant?) -> Int { value.map { Self.ms(click, $0) } ?? -1 }
                let queryStart = ContinuousClock.now
                let queried = (try? await entry.composition.client.cockpit(timeout: .seconds(10))) != nil
                let query = queried ? Self.ms(queryStart) : -1
                let shownSample = Self.webKitFootprints()
                Self.shownFootprints[label, default: []].append((kib: kib(shownSample), processes: shownSample.count))
                print("G3-42-MEMORY \(label) run=\(run) shownWebKitFootprintKiB=\(kib(shownSample)) webKitProcesses=\(shownSample.count)")
                print("G3-42-STAGES \(label) run=\(run) pageBuiltByClick=\(probe.made.count > pagesBefore) "
                    + "pageReadyMs=\(at(probe.traced("page.ready", after: click))) shownMs=\(at(probe.traced("page.shown", after: click))) "
                    + "lastReplyShownMs=\(at(lastShown)) firstDataMs=\(at(renders.first?.at)) freshReplyMs=\(at(fresh)) "
                    + "freshRenderedMs=\(at(renders.count > 1 ? renders[1].at : nil)) queryAloneMs=\(query) "
                    + "pageAlive=\(page.verificationWebView != nil) webKitFootprintKiB=\(kib(Self.webKitFootprints()))")
                if prewarm {
                    XCTAssertEqual(probe.made.count, pagesBefore, "run \(run): the click shows the prewarmed page and builds none")
                    XCTAssertNotNil(probe.traced("open.warm", after: click), "run \(run)")
                    // The packaged build's own record of the same open, measured from the click in the console.
                    XCTAssertNotNil(probe.timed("open page=warm-ready", after: click), "run \(run): \(probe.timing.map(\.line))")
                    let rendered = try XCTUnwrap(probe.timed("open rendered n=1 clickMs=", after: click), "run \(run)")
                    let renderedMs = try XCTUnwrap(Int(rendered.split(separator: "=").last ?? ""), "run \(run): \(rendered)")
                    let first = try XCTUnwrap(renders.first?.at, "run \(run): the shown page renders data")
                    let firstDataMs = Self.ms(click, first)
                    if HostedRunnerTiming.isHosted {
                        // A shared hosted Mac measured 1523 ms once (run 44395830015) on an otherwise warm open; the
                        // bound holds for the median of the runs, and one run may not reach a cold start's 2x.
                        hostedClickToDataMs.append(max(renderedMs, firstDataMs))
                        print("G3-42-HOSTED run=\(run) renderedClickMs=\(renderedMs) firstDataMs=\(firstDataMs) boundMs=\(Self.hostedClickToDataBoundMs) (median enforced)")
                        XCTAssertLessThan(max(renderedMs, firstDataMs), 2 * Self.hostedClickToDataBoundMs, "run \(run): \(rendered)")
                    } else {
                        XCTAssertLessThan(renderedMs, Self.hostedClickToDataBoundMs, "run \(run): \(rendered)")
                        XCTAssertLessThan(firstDataMs, Self.hostedClickToDataBoundMs, "run \(run): a click shows the cockpit with data without a WebKit cold start")
                    }
                    let shownLast = try XCTUnwrap(lastShown, "run \(run): the last reply is shown first")
                    let freshReply = try XCTUnwrap(fresh, "run \(run): a fresh reply follows")
                    XCTAssertLessThan(shownLast, freshReply, "run \(run)")
                    // A fresh reply that arrives before the last one has rendered replaces it; either way the
                    // last render follows the fresh reply.
                    XCTAssertGreaterThanOrEqual(try XCTUnwrap(renders.last?.at), freshReply, "run \(run): the fresh reply is rendered")
                    if renders.count >= 2 {
                        XCTAssertEqual(renders[0].frame, renders[1].frame, "run \(run): the window does not move or resize")
                        XCTAssertEqual(renders[0].rootHeight, renders[1].rootHeight, "run \(run)")
                    }
                    for _ in 0..<200 where (probe.layouts[ObjectIdentifier(page)]?.count ?? 0) < 2 { try await Task.sleep(for: .milliseconds(10)) }
                    let layouts = probe.layouts[ObjectIdentifier(page)] ?? []
                    if layouts.count >= 2 { XCTAssertEqual(layouts[0], layouts[1], "run \(run): fresh data causes no layout jump") }
                }
                if speedBudget {
                    for _ in 0..<100 where probe.timed("open stage=animation-complete", after: click) == nil {
                        try await Task.sleep(for: .milliseconds(10))
                    }
                }
                if page.verificationWebView != nil {
                    page.requestClose()
                    for _ in 0..<300 where page.verificationWebView != nil && !page.verificationFrozen {
                        try await Task.sleep(for: .milliseconds(10))
                    }
                }
                if prewarm {
                    XCTAssertTrue(page.verificationFrozen, "run \(run): the private view was cleared on the same page")
                    XCTAssertEqual(probe.made.count, pagesBefore, "run \(run): no replacement page")
                } else {
                    XCTAssertNil(page.verificationWebView, "run \(run): the cold comparison disposes the page")
                }
                if speedBudget {
                    let lines = probe.timing.filter { $0.at > click }.map(\.line)
                    XCTAssertFalse(page.window?.isVisible ?? false, "cycle \(run): the cockpit window is gone")
                    print("G3-123 cycle=\(run) " + lines.joined(separator: " | "))
                    func milliseconds(_ prefix: String) throws -> Int {
                        let line = try XCTUnwrap(lines.first { $0.hasPrefix(prefix) }, "cycle \(run): missing \(prefix)")
                        return try XCTUnwrap(Int(line.split(separator: "=").last ?? ""))
                    }
                    // Product targets: visible <=200 ms, animation <=400 ms. A 2x
                    // ceiling catches clear regressions while retaining loaded-runner evidence.
                    HostedRunnerTiming.enforce("G3-123 cycle \(run) open stage=window-visible ms", measured: Double(try milliseconds("open stage=window-visible")), atMost: 400)
                    HostedRunnerTiming.enforce("G3-123 cycle \(run) open stage=animation-complete ms", measured: Double(try milliseconds("open stage=animation-complete")), atMost: 800)
                    XCTAssertGreaterThanOrEqual(try milliseconds("open stage=page-rendered"), 0)
                    // Measured boundary: the close clock starts in closeAnimated (here reached through requestClose), so
                    // it covers the close motion and window removal, not the hop from a menu-bar click to closeAnimated.
                    // Real clicks on MacCI (wp17-measure-plan.md) carry that hop in the `close requested` log line.
                    HostedRunnerTiming.enforce("G3-123 cycle \(run) close stage=gone ms", measured: Double(try milliseconds("close stage=gone")), atMost: 800)
                }
            }
            if prewarm && !speedBudget {
                // Open again soon after a close using the same page.
                try await Task.sleep(for: .milliseconds(1000))
                let pagesBefore = probe.made.count, click = ContinuousClock.now
                entry.showConsole()
                // G3-66: a page that fails while the open is still inside its grace period is rebuilt and the open
                // continues, so the page that must show data is the latest one made, not the first.
                for _ in 0..<5000 {
                    if let page = probe.made.last, !probe.renders(page, after: click).isEmpty { break }
                    try await Task.sleep(for: .milliseconds(2))
                }
                let page = try XCTUnwrap(probe.made.last)
                print("G3-42-SOON pageBuiltByClick=\(probe.made.count > pagesBefore) "
                    + probe.timing.filter { $0.at > click }.map(\.line).joined(separator: " | "))
                XCTAssertFalse(probe.renders(page, after: click).isEmpty, "an open soon after a close still shows data")
                page.requestClose()
                for _ in 0..<300 where !page.verificationFrozen { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertTrue(page.verificationFrozen)
                XCTAssertEqual(probe.made.count, pagesBefore)
                print("G3-42-IDLE webKitFootprintKiB=\(kib(Self.webKitFootprints())) pagesBuilt=\(probe.made.count)")
            }
        } catch {
            await entry.prepareForTermination()
            throw error
        }
        await entry.prepareForTermination()
        if !hostedClickToDataMs.isEmpty {
            let median = HostedRunnerTiming.median(hostedClickToDataMs)
            print("G3-42-HOSTED median clickToDataMs=\(median) samples=\(hostedClickToDataMs) boundMs=\(Self.hostedClickToDataBoundMs)")
            XCTAssertLessThan(median, Self.hostedClickToDataBoundMs, "the median click shows the cockpit with data without a WebKit cold start: \(hostedClickToDataMs)")
        }
    }

    /// CKP-SHELL-20 (owner D50): after launch the app loads one hidden, empty page and fills the last reply;
    /// a click shows that page and the last reply at once, then the fresh reply replaces it without a layout
    /// change. Closing clears and freezes that same page. The prewarmed launch runs first, while this
    /// test process has not started WebKit, so its hidden page pays the cold start. The hosted bound
    /// (`hostedClickToDataBoundMs`, 1500 ms) is still far below a WebKit cold start (about 3.3 s there); the
    /// real-Mac target stays under 800 ms (C-01, C-36 on #470). The second launch, without prewarm, opens as
    /// main does, and the WebKit footprint while shown is compared between the two launches.
    @MainActor func testG3_42ClickToFirstDataStagesAtTheNormalEntry() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        Self.shownFootprints = [:]
        for prewarm in [true, false] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("g3-42-stages-" + UUID().uuidString).resolvingSymlinksInPath()
            defer { try? FileManager.default.removeItem(at: root) }
            // The baseline still runs when the prewarmed launch fails, so both are reported.
            do { try await measureLaunch(prewarm: prewarm, root: root, official: official, cli: URL(fileURLWithPath: path)) }
            catch { XCTFail("\(prewarm ? "prewarm" : "baseline") launch stopped: \(error)") }
        }
        // Same test process and runner: the prewarmed launch against the launch that opens as main does.
        func median(_ label: String) -> Int {
            let values = (Self.shownFootprints[label] ?? []).map(\.kib).sorted()
            return values.isEmpty ? -1 : values[values.count / 2]
        }
        let (warm, base) = (median("prewarm"), median("baseline"))
        print("G3-42-MEMORY-COMPARE shownWebKitFootprintKiB median prewarm=\(warm) baseline=\(base) deltaKiB=\(warm - base) "
            + "prewarm=\(Self.shownFootprints["prewarm"]?.map { "\($0.kib)/\($0.processes)p" } ?? []) "
            + "baseline=\(Self.shownFootprints["baseline"]?.map { "\($0.kib)/\($0.processes)p" } ?? [])")
        Self.shownFootprints = [:]
    }

    /// G3-123: real normal entry, real app-server and WKWebView; ten complete
    /// open/close cycles. Timing records also reach the existing diagnostics log.
    @MainActor func testG3_123OpenCloseBudgetTenNormalEntryCycles() async throws {
        Self.shownFootprints = [:]
        defer { Self.shownFootprints = [:] }
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"], "GUI CI must supply the synthetic-test CLI")
        XCTAssertTrue(FileManager.default.isExecutableFile(atPath: path))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("g3-123-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        try await measureLaunch(prewarm: true, root: root, official: official, cli: URL(fileURLWithPath: path), speedBudget: true)
    }
}
#endif
