// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import Darwin
import Foundation
import WebKit
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

#if MODELPLAN_TEST_ONLY_SPI
/// CPU time and memory of one process, read with proc_pid_rusage. Times are Mach absolute units, converted here.
struct ProcessSample {
    let cpuNanoseconds: UInt64, footprint: UInt64
    private static let timebase: (numer: UInt64, denom: UInt64) = {
        var info = mach_timebase_info_data_t(); mach_timebase_info(&info)
        return (UInt64(info.numer), UInt64(info.denom))
    }()
    static func read(_ pid: pid_t) -> ProcessSample? {
        var info = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
        }
        guard status == 0 else { return nil }
        let ticks = info.ri_user_time + info.ri_system_time
        return .init(cpuNanoseconds: ticks * timebase.numer / timebase.denom, footprint: info.ri_phys_footprint)
    }
}

/// The processes the budget counts: this App, the page's WebContent and WebKit's GPU process.
struct BudgetProcesses {
    let app: pid_t, web: pid_t?, gpu: [pid_t], gpuBasis: String
    var all: [pid_t] { [app] + (web.map { [$0] } ?? []) + gpu }

    @MainActor static func of(_ web: WKWebView) -> BudgetProcesses {
        func spi(_ name: String) -> pid_t? {
            guard web.responds(to: NSSelectorFromString(name)), let value = web.value(forKey: name) as? NSNumber,
                  value.int32Value > 0 else { return nil }
            return value.int32Value
        }
        let gpu = spi("_gpuProcessIdentifier")
        // Without the WebKit accessor, count every WebKit GPU process of this user: on a test runner that is ours.
        let named = gpu == nil ? Self.processes(named: "com.apple.WebKit.GPU") : []
        return .init(app: getpid(), web: spi("_webProcessIdentifier"), gpu: gpu.map { [$0] } ?? named,
                     gpuBasis: gpu != nil ? "_gpuProcessIdentifier" : "process name (\(named.count))")
    }
    static func processes(named name: String) -> [pid_t] {
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return [] }
        var pids = [pid_t](repeating: 0, count: Int(count) * 2)
        let filled = pids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32($0.count)) }
        let uid = getuid()
        return pids.prefix(Int(max(0, filled))).filter { pid in
            guard pid > 0 else { return false }
            var buffer = [CChar](repeating: 0, count: 256)
            guard proc_name(pid, &buffer, UInt32(buffer.count)) > 0, String(cString: buffer) == name else { return false }
            var info = proc_bsdinfo()
            guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) > 0 else { return false }
            return info.pbi_uid == uid
        }
    }
    /// Average CPU over `seconds`, in percent of one core, summed over the processes.
    func cpuPercent(over seconds: Double) async throws -> Double {
        let pids = all
        let before = pids.map { ProcessSample.read($0)?.cpuNanoseconds ?? 0 }, start = DispatchTime.now().uptimeNanoseconds
        try await Task.sleep(for: .milliseconds(Int(seconds * 1000)))
        let after = pids.map { ProcessSample.read($0)?.cpuNanoseconds ?? 0 }, end = DispatchTime.now().uptimeNanoseconds
        let used = zip(before, after).reduce(UInt64(0)) { $0 + ($1.1 > $1.0 ? $1.1 - $1.0 : 0) }
        return 100 * Double(used) / Double(end - start)
    }
}

extension CommunityCockpitEntryTests {
    /// The read-only engine reads the same consent-scoped account, rollout and binding cache on every query.
    static func seedRunningCodexBudget(home: URL, epoch: String, generation: Int) throws {
        let account = "aaaaaaaaaaaaaaaa", session = "bbbbbbbbbbbbbbbb"
        let now = Date()
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let stamp = iso.string(from: now)
        let day = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: now)
        let directory = home.appendingPathComponent(String(format: ".codex/sessions/%04d/%02d/%02d", day.year!, day.month!, day.day!))
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let log = directory.appendingPathComponent("rollout-synthetic-budget.jsonl")
        let entries: [(String, [String: String])] = [
            ("event_msg", ["type": "task_started"]),
            ("turn_context", ["model": "gpt-5.5", "effort": "high"]),
            ("response_item", ["type": "function_call"])
        ]
        var logBytes = Data()
        for (type, payload) in entries {
            logBytes.append(try JSONSerialization.data(withJSONObject: ["timestamp": stamp, "type": type, "payload": payload]))
            logBytes.append(0x0a)
        }
        try logBytes.write(to: log)
        // Keep the synthetic binding under the grant, using the cache's SHA-256 file-key format.
        let key = SHA256.hash(data: Data(log.path.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        let cache = home.appendingPathComponent("Library/Caches/modelplan/observed", isDirectory: true)
        let binding: [String: Any] = ["grantEpoch": ["storeEpoch": epoch, "revokedGeneration": 0], "firstAt": stamp,
            "lastAt": stamp, "key": key, "ref": session, "source": "codex", "subscriptionRef": account, "days": [String]()]
        let ledger: [String: Any] = ["schemaVersion": 1, "since": stamp, "rows": [String](), "sessions": [binding]]
        try JSONSerialization.data(withJSONObject: ledger).write(to: cache.appendingPathComponent("perf.json"))
        let window: [String: Any] = ["kind": "weekly", "windowMinutes": 10_080, "usedPercent": 30, "observedAt": stamp,
            "resetsAt": iso.string(from: now.addingTimeInterval(86_400)), "resetMode": "rolling", "limit": "main"]
        let reading: [String: Any] = ["schemaVersion": 1, "status": "ok", "observedAt": stamp, "subscriptionRef": account,
            "plan": "plus", "admission": ["storeEpoch": epoch, "generation": generation, "scope": "codex.runtime_usage"],
            "windows": [window]]
        try JSONSerialization.data(withJSONObject: reading).write(to: cache.appendingPathComponent("codex-account.json"))
    }

    /// CKP-SHELL-19 (C-41, U11a budget): with the real official page open on synthetic readings, this App, its
    /// WebContent and the GPU process together average at most 10% of one core; after each close the page's
    /// App's memory, plus any WebContent WebKit keeps, comes back to where it was, with no growth across cycles.
    /// Hosted-runner numbers stand in for the owner's Mac; every figure is printed as `CKP-SHELL-19` for review.
    @MainActor func testCockpitStaysWithinItsCPUAndMemoryBudgetOpenAndClosed() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path),
              !CommunityCockpitApplicationFactory.manifestPins.isEmpty,
              let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path) else {
            if ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_REQUIRED"] == "1" {
                return XCTFail("The required budget needs the official cockpit, pins and real CLI")
            }
            throw XCTSkip("Build the canonical official cockpit, its pins and synthetic-test CLI first")
        }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("ckp-shell-19-" + UUID().uuidString).resolvingSymlinksInPath()
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root.appendingPathComponent("package"),
                                           helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
        let makeEntry = try await Self.teMeasurementEntry(root: root, app: app, helper: helper, runningCodex: true)
        let originalPrewarm = CommunityCockpitApplicationFactory.verificationPrewarm
        let originalPage = CommunityCockpitApplicationFactory.verificationPage
        CommunityCockpitApplicationFactory.verificationPrewarm = false
        let originalWebShell = CommunityCockpitApplicationFactory.verificationWebShell
        // P2-26: this workload is the web hull's breathing lamp. The native deck breathes in Metal and needs its own budget.
        CommunityCockpitApplicationFactory.verificationWebShell = true
        // Hosted U11 has no key-window guarantee. Keep the real Deck active for its worst-case running-lamp workload.
        CommunityCockpitApplicationFactory.verificationPage = { page in
            page.verificationNoWindowVisibility = .init(visible: true, occluded: false, key: true)
        }
        defer {
            CommunityCockpitApplicationFactory.verificationWebShell = originalWebShell
            CommunityCockpitApplicationFactory.verificationPrewarm = originalPrewarm
            CommunityCockpitApplicationFactory.verificationPage = originalPage
        }
        let entry = makeEntry()
        addTeardownBlock { @MainActor in await entry.composition.stop() }
        await entry.prepare()
        await entry.composition.start()

        // The normal entry has started its engine. Take the baseline before any Deck page exists.
        try await Task.sleep(for: .seconds(1))
        let baseline = try XCTUnwrap(ProcessSample.read(getpid())).footprint
        var closedFootprints: [UInt64] = []
        let cycles = 5, budget = 10.0, mebibyte = Double(1 << 20)
        for cycle in 1...cycles {
            // The open part holds the only references to the page and its web view, so after it returns nothing
            // in this test keeps them alive, as the coordinator keeps nothing after a close.
            func openAndClose() async throws -> (open: Double, processes: BudgetProcesses) {
                Self.openTEDeck(entry)
                let deadline = ContinuousClock.now + .seconds(30)
                while entry.currentCockpitPage?() == nil, ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(20))
                }
                let page = try XCTUnwrap(entry.currentCockpitPage?(), "cycle \(cycle): normal entry opens the official Deck")
                let rendered = try await Self.waitForTEQuota(in: page, until: deadline)
                let web = try XCTUnwrap(rendered, "cycle \(cycle): the TE Deck draws a real quota reading")
                // D85: the real engine's verified active turn must keep the effect running for the CPU sample.
                // Hosted macOS can force Reduce Motion. Exercise the shipped lamp keyframes in this web view only,
                // with the same duration and easing as the product. Leave system settings and the rest of the page alone.
                _ = try await web.evaluateJavaScript("""
                  (() => {
                    const deck = document.querySelector('#cockpit.te-deck');
                    if (deck?.dataset.reduceMotion !== 'true' && !matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
                    const workload = new CSSStyleSheet();
                    workload.replaceSync('#cockpit.te-deck[data-active=true] .te-sub[data-running=true] .te-running-lamp { animation: te-breathe 2.8s ease-in-out infinite }');
                    document.adoptedStyleSheets = [...document.adoptedStyleSheets, workload];
                    return true;
                  })()
                  """)
                let script = """
                  (() => {
                    const lamp = document.querySelector('#cockpit.te-deck .te-sub[data-running=true] .te-running-lamp');
                    return lamp?.getAnimations().some(animation => animation.animationName === 'te-breathe' && animation.playState === 'running') ?? false;
                  })()
                  """
                let lampDeadline = ContinuousClock.now + .seconds(10)
                var breathing = false
                while !breathing, ContinuousClock.now < lampDeadline {
                    breathing = (try? await web.evaluateJavaScript(script)) as? Bool == true
                    if !breathing { try await Task.sleep(for: .milliseconds(50)) }
                }
                if !breathing {
                    let state = try? await web.evaluateJavaScript("""
                        (() => {
                          const deck = document.querySelector('#cockpit.te-deck');
                          return JSON.stringify({ active: deck?.dataset.active, reduceMotion: deck?.dataset.reduceMotion,
                            running: deck?.querySelectorAll('.te-sub[data-running=true]').length });
                        })()
                        """) as? String
                    print("CKP-SHELL-19 cycle=\(cycle) lamp=\(state ?? "unavailable")")
                }
                _ = try XCTUnwrap(breathing ? true : nil, "cycle \(cycle): the running subscription lamp must breathe while sampling")
                try await Task.sleep(for: .seconds(2)) // let the open settle, as a person reads it
                let processes = BudgetProcesses.of(web)
                XCTAssertNotNil(processes.web, "cycle \(cycle): the page's WebContent process is attributable")
                let open = try await processes.cpuPercent(over: 10)
                let stillBreathing = (try? await web.evaluateJavaScript(script)) as? Bool
                XCTAssertEqual(stillBreathing, true, "cycle \(cycle): the lamp is still breathing after the open CPU sample")
                // Memory while open, per process: the App, the page's WebContent and the GPU process(es).
                let mib = { (pid: pid_t?) in pid.flatMap { ProcessSample.read($0) }.map { String(format: "%.1f", Double($0.footprint) / mebibyte) } ?? "--" }
                print("CKP-SHELL-19 cycle=\(cycle) openAppMiB=\(mib(getpid())) openWebContentMiB=\(mib(processes.web)) openGPUMiB=\(processes.gpu.isEmpty ? "--" : processes.gpu.map { mib($0) }.joined(separator: "+"))")
                page.requestClose()
                let closedDeadline = ContinuousClock.now + .seconds(5)
                while page.window?.isVisible == true, ContinuousClock.now < closedDeadline {
                    try await Task.sleep(for: .milliseconds(20))
                }
                XCTAssertFalse(page.window?.isVisible == true, "cycle \(cycle): the Deck closes through its normal path")
                return (open, processes)
            }
            let (open, processes) = try await openAndClose()
            let webPID = processes.web
            var ended = false
            let gone = ContinuousClock.now + .seconds(10)
            while !ended && ContinuousClock.now < gone {
                ended = webPID.map { kill($0, 0) != 0 } ?? true
                if !ended { try await Task.sleep(for: .milliseconds(50)) }
            }
            try await Task.sleep(for: .seconds(2))
            let closed = try await BudgetProcesses(app: getpid(), web: nil, gpu: processes.gpu, gpuBasis: processes.gpuBasis).cpuPercent(over: 5)
            // A WebContent process WebKit keeps after the close still counts against the memory budget.
            let kept = ended ? 0 : webPID.flatMap { ProcessSample.read($0)?.footprint } ?? 0
            let footprint = try XCTUnwrap(ProcessSample.read(getpid())).footprint + kept
            closedFootprints.append(footprint)
            print(String(format: "CKP-SHELL-19 cycle=%d openCPU=%.2f%% closedCPU=%.2f%% webContentEnded=%@ gpu=%@ baselineMiB=%.1f closedMiB=%.1f",
                         cycle, open, closed, ended ? "yes" : "no", processes.gpuBasis, Double(baseline) / mebibyte, Double(footprint) / mebibyte))
            HostedRunnerTiming.enforce("cycle \(cycle): App + WebContent + GPU average at most 10% of one core while open", measured: open, atMost: budget)
            HostedRunnerTiming.enforce("cycle \(cycle): closed, the cockpit costs nothing near the open budget", measured: closed, atMost: budget)
        }
        // Memory returns to its pre-open level. The first open loads WebKit's shared code into the App once; that
        // allowance is the only one, and later cycles may not grow.
        let firstLoad = 32.0, growth = 8.0
        let last = try XCTUnwrap(closedFootprints.last), second = closedFootprints[1]
        HostedRunnerTiming.enforce("after close the App's memory is back near its pre-open level", measured: (Double(last) - Double(baseline)) / mebibyte, atMost: firstLoad)
        HostedRunnerTiming.enforce("memory does not grow across repeated open and close cycles", measured: (Double(last) - Double(second)) / mebibyte, atMost: growth)
        await entry.composition.stop()
    }
}
#endif
