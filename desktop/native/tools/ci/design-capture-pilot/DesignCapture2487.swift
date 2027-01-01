// SPDX-License-Identifier: MIT
// Shared edge-case evidence. Staged by the Design-captures registry into the integration target.
import AppKit
import CryptoKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanSettings
@testable import ModelPlanTEShell
import QuartzCore
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

/// Like the widget strip capture, supply key status to the view even when the test process is in the background.
@MainActor
private final class TourCaptureWindow: NSWindow {
    override var isKeyWindow: Bool { true }
}

/// Read the live nodes on failure. The tour can replace its buttons while the window is changing.
private let tourCaptureState = """
(() => {
    const deck = document.querySelector('.te-deck');
    const guide = document.querySelector('.te-tour');
    const describe = node => {
        if (!node) return null;
        const style = getComputedStyle(node), box = node.getBoundingClientRect();
        return {
            tag: node.tagName, role: node.dataset.role, action: node.dataset.tour, connected: node.isConnected,
            disabled: node.matches(':disabled'), hidden: !!node.closest('[hidden]'), inert: !!node.closest('[inert]'),
            display: style.display, visibility: style.visibility, opacity: style.opacity,
            rect: [box.x, box.y, box.width, box.height], focused: node === document.activeElement,
            matchesFocus: node.matches(':focus'), outline: style.outlineStyle, width: style.outlineWidth
        };
    };
    const next = guide?.querySelector('[data-tour=next]');
    return JSON.stringify({
        ready: document.readyState, visibility: document.visibilityState, pageFocused: document.hasFocus(),
        language: document.documentElement.lang, finish: deck?.dataset.finish, active: deck?.dataset.active,
        keyboard: deck?.hasAttribute('data-kbd-nav'), step: guide?.dataset.step, fonts: document.fonts.status,
        animations: document.getAnimations().map(a => [a.effect?.target?.className, a.playState, a.currentTime]),
        focus: describe(document.activeElement), heading: describe(guide?.querySelector('h2')),
        beforeTab: describe(window.tourBeforeTab),
        tape: describe(deck?.querySelector('[data-role=quota-tape]')),
        back: describe(guide?.querySelector('[data-tour=back]')), next: describe(next), label: next?.textContent,
        matchesRule: next?.matches('#cockpit.te-deck[data-kbd-nav] .te-tour-controls button:focus'),
        focusInk: next && getComputedStyle(next).getPropertyValue('--te-focus-light'),
        events: window.tourCaptureEvents
    });
})()
"""

@MainActor
private final class EdgeCaptureUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)?
    var lastUpdateCheckDate: Date?
    func start(automaticChecks: Bool, channel: UpdateChannel) {}
    func apply(automaticChecks: Bool, channel: UpdateChannel) {}
    func checkNow() {}
}

/// Pictures and Deck states that another scenario's file adds to a run of `edgeCaptures`.
@MainActor struct EdgeAddedScenario {
    /// Deck states by area name, each over the engine rows given for it.
    let states: [(area: String, rows: WireRowsSnapshot)]
    /// The pictures that are no Deck page, drawn once per finish and language: capture, suffix, locale, dark.
    let windows: @MainActor (HostedDesignCapture, String, String, Bool) async throws -> Void
}

/// The tool names of the Deck fixture (`deckTools` in te-edge-fixture.mjs).
private struct EdgeDeckTools: Decodable {
    struct Tool: Decodable { let id: String, name: String, detected: Bool, quotaSources: [String] }
    let second: String
    let waiting: [Tool]
}

/// One state of records that match no account (`unconfirmedScenes` in te-edge-fixture.mjs): the keys to press, then
/// what the page must show.
private struct EdgeUnconfirmedScene: Decodable { let keys: [String], shown: String }

/// The lamps that the page shows, by part id: the rule of `lamps()` in skins/te/hardware.ts. te-hardware.spec.mjs runs it.
private let edgePageLamps = """
const roles = { 'te-all': ['key-all'], 'te-subscription': ['key-sub-1', 'key-sub-2', 'key-sub-3', 'key-sub-4'],
  'te-next': ['key-next'], 'te-alert': ['key-alert'],
  'te-page-key': ['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models'],
  'te-model-key': ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more'] };
const lamps = {};
for (const [role, ids] of Object.entries(roles)) {
  document.querySelectorAll('[data-role=' + role + ']').forEach((key, index) => {
    if (key.disabled && /^key-(sub|model)-/.test(ids[index])) return;
    lamps[ids[index] + '-lamp'] = key.getAttribute('aria-pressed') === 'true' ? 'orange'
      : key.dataset.running === 'true' || Number(key.dataset.unread) > 0 ? 'white' : 'off';
  });
}
return lamps;
"""

/// Whether the page shows this state of the count-only fixtures. A usage figure on Quota can only come from the local
/// counts, because those fixtures hold no other usage. It reads names and figures, not the wording
/// or the layout under review. `names` is `countTools` in te-edge-fixture.mjs. te-hardware.spec.mjs runs this too.
private let edgeCountsShown = """
const all = selector => [...document.querySelectorAll(selector)];
const text = selector => document.querySelector(selector)?.textContent ?? '';
switch (state) {
  case 'quota-all': return all('[data-role=quota-home-usage] b').filter(figure => /[0-9]/.test(figure.textContent)).length === 4;
  case 'quota-single': return text('.te-screen-title').includes(names.first)
    && /[0-9]/.test(text('[data-role=quota-home-single-usage] .te-home-usage-value b'));
  case 'usage': return text('[data-role=te-usage-rows]').includes(names.first);
  case 'where': return text('.te-screen-title').includes(names.noticed)
    && text('[data-role=te-where-sessions] .te-muted').includes(' · ');
  case 'models': return all('[data-role=te-model-key]').some(key => key.title === names.model)
    && all('[data-role=te-subscription]').every(key => key.disabled);
  default: return false;
}
"""

extension G1SettingsJourneys {
    func testHostedDesignCapture2487Where() async throws { try await edgeCaptures("where") }
    func testHostedDesignCaptureWhereUnassigned() async throws { try await edgeCaptures("where-unassigned") }
    func testHostedDesignCapture4409Where() async throws { try await edgeCaptures("where-no-project") }
    func testHostedDesignCapture4409NoTool() async throws { try await edgeCaptures("deck-no-tool") }
    func testHostedDesignCapture2487Usage() async throws { try await edgeCaptures("usage") }
    func testHostedDesignCaptureUsageKeptReadings() async throws { try await edgeCaptures("te-usage-kept-readings") }
    func testHostedDesignCapture3720UsageAll() async throws { try await edgeCaptures("usage-all-no-total") }
    func testHostedDesignCapture2487Settings() async throws { try await edgeCaptures("settings") }
    func testHostedDesignCapture2487Alerts() async throws { try await edgeCaptures("alerts") }
    func testHostedDesignCapture4210Alerts() async throws { try await edgeCaptures("half-read") }
    func testHostedDesignCapture2487Deck() async throws { try await edgeCaptures("deck") }
    func testHostedDesignCaptureDeckKeyPress() async throws { try await edgeCaptures("key-press") }

    func testHostedDesignCapture4422TourStep4() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var firstFailure: Error?
        for (finish, dark) in [("silver", false), ("black", true)] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "\(finish)-\(locale)"
                do {
                    _ = try await edgeDeck(capture, area: "tour-step4", suffix: suffix, locale: locale, dark: dark)
                } catch {
                    // Keep the other finish's evidence, then propagate the first failure.
                    if Task.isCancelled { throw error }
                    XCTFail("Tour step 4 \(suffix): \(error)")
                    if firstFailure == nil { firstFailure = error }
                }
            }
        }
        if let firstFailure { throw firstFailure }
    }

    func testHostedDesignCapture4207Range() async throws { try await edgeCaptures("range") }
    func testHostedDesignCaptureComparisonEnd() async throws { try await edgeCaptures("comparison-end") }
    func testHostedDesignCapture3857MonthStrip() async throws { try await edgeCaptures("month-strip") }
    func testHostedDesignCapture4319ModelKeys() async throws { try await edgeCaptures("model-keys") }
    #if MODELPLAN_DATE_RESET_GLANCE
    func testHostedDesignCapture4196GlanceDateReset() throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            for locale in ["en-US", "zh-CN"] {
                let name = "glance-date-reset-today-\(finish)-\(locale)"
                let png = try TEGlanceFaceTests.capturePNG("glance_date_reset_today", chinese: locale == "zh-CN", dark: dark)
                let file = name + ".png"
                try png.write(to: capture.output.appendingPathComponent(file), options: .atomic)
                images.append(["scenarioID": name, "headSHA": capture.headSHA, "locale": locale,
                    "teFinish": finish, "displayScale": 2, "runAttempt": capture.attempt,
                    "sha256": [file: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]])
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "glance-date-reset", "captures": images
        ])
    }
    #endif

    func testHostedDesignCapture4142DateReset() async throws {
        continueAfterFailure = true
        try await edgeCaptures("date-reset")
    }
    func testHostedDesignCapture2487DeckWaiting() async throws { try await edgeCaptures("deck-waiting") }
    /// #2083: the light of the Deck away from its opening place. English only: the words are not the subject.
    func testHostedDesignCapture2083DeckLight() async throws { try await edgeCaptures("deck-light") }

    func testHostedDesignCapture2400QuotaCounts() async throws { try await edgeCaptures("quota-counts") }
    func testHostedDesignCapture2400LocalCounts() async throws { try await edgeCaptures("local-counts") }
    func testHostedDesignCapture2400MixedCounts() async throws { try await edgeCaptures("mixed-counts") }
    func testHostedDesignCapture3635UnsubscribedCounts() async throws { try await edgeCaptures("unsubscribed-counts") }

    func testHostedDesignCapture3576() async throws { try await edgeCaptures("quota-status") }
    func testHostedDesignCapture3229() async throws { try await edgeCaptures("quota-counted-used") }
    func testHostedDesignCapture3582() async throws { try await edgeCaptures("quota-rows") }
    func testHostedDesignCaptureQuotaPaygSpend() async throws { try await edgeCaptures("quota-payg") }
    func testHostedDesignCapture3691() async throws { try await edgeCaptures("no-usage-source") }
    func testHostedDesignCapture3798() async throws { try await edgeCaptures("refill") }
    func testHostedDesignCapture3775UsageShare() async throws { try await edgeCaptures("usage-share") }
    func testHostedDesignCapture3593() async throws { try await edgeCaptures("kiro-format") }
    func testHostedDesignCapture3593Kept() async throws { try await edgeCaptures("kiro-kept") }
    func testHostedDesignCapture3028() async throws { try await edgeCaptures("mcp") }
    func testHostedDesignCapture3313() async throws { try await edgeCaptures("cause-words") }
    func testHostedDesignCaptureModels2525() async throws { try await edgeCaptures("models-nine") }
    func testHostedDesignCaptureModels3987() async throws { try await edgeCaptures("models-off-dock") }

    /// `added` is what a scenario with a file of its own brings, so that this file names none of its helpers.
    func edgeCaptures(_ area: String, added: EdgeAddedScenario? = nil) async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let locales = area == "no-usage-source" ? ["zh-CN"] : area == "deck-light" ? ["en-US"] : ["en-US", "zh-CN"]
            for locale in locales {
                let suffix = "\(finish)-\(locale)"
                if area == "half-read" {
                    // Give each picture its own Deck. A missing detail in one must not
                    // prevent the other finishes, languages or the closed list from being saved.
                    let pictures = locale == "en-US" ? ["alerts-half-read", "deck-half-read"] : ["alerts-half-read"]
                    for name in pictures {
                        do {
                            images += try await edgeDeck(capture, area: name, suffix: suffix, locale: locale, dark: dark)
                        } catch {
                            XCTFail("\(name)-\(suffix).png: \(error)")
                        }
                    }
                } else if area == "te-usage-kept-readings" {
                    for variant in ["usage-kept", "usage-unbound-name"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "usage-all-no-total" {
                    for variant in ["usage-all-today", "usage-all-7d-record-inside-range", "usage-all-30d-record-before-range"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "date-reset" {
                    for variant in ["date-reset-today", "date-reset-today-30d", "date-reset-confirmed-today"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "month-strip" {
                    for variant in ["30d-overage-paid", "30d-overage-off", "30d-hard-stop-then-paid", "30d-announced-monthly"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "model-keys" {
                    for variant in ["keys-history", "keys-no-history-all", "keys-no-history-one"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "quota-status" {
                    for variant in ["quota-all-named-countdown", "quota-all-failed", "quota-all-spare-resets"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "quota-payg" {
                    for variant in ["quota-payg-alone", "quota-payg-shared"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "quota-rows" {
                    for variant in ["rows-top", "rows-long-plan", "rows-old", "rows-failed", "rows-reading"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "refill" {
                    // The long name is pictured in English only. One picture that fails must not lose the others.
                    for variant in locale == "en-US" ? ["refill", "refill-long-name"] : ["refill"] {
                        do {
                            images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                        } catch {
                            XCTFail("deck-\(variant)-\(suffix).png: \(error)")
                        }
                    }
                } else if area == "usage-share" {
                    for variant in ["share-no-record", "share-local-count", "share-unassigned"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "kiro-format" {
                    let states = try [("none", causeRows("schema_changed", kept: false)),
                                      ("old", causeRows("schema_changed", kept: true))]
                    try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                        .drawKiroSettings(states, tool: try DesignCapture3051.providerID(for: "schema_changed"),
                                          into: capture.output, dark: dark, locale: locale)
                    for variant in ["kiro-format-update", "kiro-format-no-updater"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "kiro-kept" {
                    for variant in ["kiro-kept", "kiro-kept-no-updater", "parse-kept", "parse-kept-no-updater", "retired-kept", "option-rejected-kept"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "cause-words" {
                    try await DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates")).drawCauseCards(into: capture.output, dark: dark, locale: locale)
                    #if MODELPLAN_CAUSE_GLANCE
                    try TEGlanceFaceTests.drawSavedKeyScenes(into: capture.output, dark: dark, locale: locale)
                    #endif
                    for variant in ["unread-retired", "unread-retired-kept", "unread-keychain", "unread-network"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if let added {
                    try await added.windows(capture, suffix, locale, dark)
                    for state in added.states {
                        images += try await edgeDeck(capture, area: state.area, suffix: suffix, locale: locale, dark: dark, given: state.rows)
                    }
                } else if area == "mcp" {
                    for variant in ["all-fresh-3", "all-fresh-1000", "all-kept-3", "all-kept-1000",
                                    "single-3", "single-0", "single-1000", "single-percentage", "single-window-kept"] {
                        images += try await edgeDeck(capture, area: "mcp-" + variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "settings" {
                    images += try await manualSettings(capture, suffix: suffix, locale: locale, dark: dark)
                } else {
                    images += try await edgeDeck(capture, area: area, suffix: suffix, locale: locale, dark: dark)
                    #if MODELPLAN_COUNTED_USED_GLANCE
                    if area == "quota-counted-used" {
                        for size in ["four", "eight"] {
                            let name = "quota-counted-used-glance-\(size)-\(suffix)"
                            let png = try TEGlanceFaceTests.countedUsedPNG(size, chinese: locale == "zh-CN", dark: dark)
                            let file = name + ".png"
                            try png.write(to: capture.output.appendingPathComponent(file), options: .atomic)
                            images.append([
                                "scenarioID": name, "headSHA": capture.headSHA, "locale": locale,
                                "teFinish": finish, "displayScale": 2, "runAttempt": capture.attempt,
                                "sha256": [file: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]
                            ])
                        }
                    }
                    #endif
                }
                // #3293: each state of records that match no account has its own app, so that the Deck's keys match its rows.
                let unconfirmed = ["usage": ["usage-unconfirmed-mixed", "usage-unconfirmed-only", "usage-unconfirmed-all"],
                                   "where": ["where-unconfirmed-only", "where-unconfirmed-mixed",
                                             "where-unconfirmed-full-sessions", "where-unconfirmed-full-records"]]
                for variant in unconfirmed[area] ?? [] {
                    images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                }
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": area, "captures": images
        ])
    }

    private func manualSettings(_ capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let updater = EdgeCaptureUpdater()
        let app = try await entry(locale: locale, discoveredMembers: 3, updateService: updater,
                                  automaticUpdates: false, captureSkin: dark ? .teBlack : .teSilver)
        let editor = app.settingsHost.application.editor
        let language: SettingsLanguage = locale == "zh-CN" ? .chinese : .english
        try await editor.commit(SettingsB21Edit.language(language))
        try await editor.commit(TESurfaceEdit.appearance(dark ? .night : .day))
        app.settingsHost.opensNewWindow = true
        defer { app.settingsHost.suspend() }
        await app.settingsHost.present(paneID: "about", origin: .userInitiated)
        let window = try XCTUnwrap(app.settingsHost.window)
        let about = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(about.selectedSection, "section-about")
        XCTAssertEqual(about.finish, dark ? .black : .silver)
        window.center()
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        var images: [[String: Any]] = []
        let states: [SettingsUpdateState] = [.current, .failed]
        for state in states {
            updater.lastUpdateCheckDate = today
            updater.onStateChange?(state, nil)
            let result = state == .current ? SettingsText("Up to date", "已是最新") : SettingsText("Could not check for updates", "没能检查更新")
            let note = result.value(language) + " · " + editor.context.updateCheckDateText(language: language, automatic: false)
            let content = try XCTUnwrap(window.contentView)
            content.layoutSubtreeIfNeeded()
            XCTAssertTrue(flatten(content).compactMap { $0 as? NSTextField }.contains { $0.stringValue == note }, note)
            let scenario = "about-automatic-off-\(state.rawValue)-\(suffix)"
            images.append(try await capture.capture(window, scenario: scenario, locale: locale, scale: 2))
        }
        // A restart retains the date and may also retain an offer, but has no result for that check.
        for offered in [false, true] {
            try await editor.store.update { $0.automaticUpdates = !offered }
            await editor.reload()
            var context = editor.context
            context.updateState = .notChecked
            context.lastUpdateCheckDate = today
            context.availableUpdateVersion = offered ? "1.0.5" : nil
            editor.update(context: context)
            about.layoutSubtreeIfNeeded()
            let attempt = language == .english ? "Update check tried today at 10:12" : "今天 10:12 试过检查更新"
            let offer = language == .english ? "Version 1.0.5 is available" : "新版本 1.0.5 可安装"
            let note = offered ? offer + " · " + attempt : attempt
            XCTAssertTrue(flatten(about).compactMap { $0 as? NSTextField }.contains { $0.stringValue == note }, note)
            let name = offered ? "about-automatic-off-offered" : "about-restart-tried"
            images.append(try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: 2))
        }
        await app.settingsHost.present(paneID: "diagnostics", origin: .userInitiated)
        let diagnostics = try XCTUnwrap(app.settingsHost.window)
        let frame = try XCTUnwrap(diagnostics.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-diag")
        diagnostics.center()
        let skipped = EngineDockMenuApplication.MemberRefreshBatch()
        skipped.skipped(.engineUnavailable)
        skipped.skipped(.hiddenOrUnavailable)
        skipped.skipped(.changed)
        let results: [(String, SettingsText)] = [
            ("diagnostics-deck-refresh-all", .init("Refresh started: 3", "开始刷新 3 项")),
            ("diagnostics-single-refresh", .init("Refresh started: 1", "开始刷新 1 项")),
            ("diagnostics-deck-refresh-skipped", skipped.result),
        ]
        for (name, result) in results {
            var context = editor.context
            context.refreshHistory = [.init(at: today, result: result)]
            editor.update(context: context)
            frame.layoutSubtreeIfNeeded()
            let labels = flatten(frame).compactMap { $0.accessibilityLabel() }
            XCTAssertEqual(labels.filter { $0.contains(result.value(language)) }.count, 1)
            if name == "diagnostics-deck-refresh-skipped" {
                let status = try XCTUnwrap(flatten(frame).compactMap { $0 as? NSTextField }
                    .first { $0.stringValue == result.value(language) })
                XCTAssertLessThanOrEqual(try XCTUnwrap(status.cell).cellSize.width, status.bounds.width)
            }
            images.append(try await capture.capture(diagnostics, scenario: "\(name)-\(suffix)", locale: locale, scale: 2))
        }
        return images
    }

    private func edgeOutput(_ arguments: [String]) throws -> Data {
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs").path] + arguments
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        return bytes
    }

    private func edgeData(_ name: String, clock: String) throws -> WireCockpitData {
        let bytes = try edgeOutput([name, clock])
        let data = try WireDecoder.decode(WireCockpitData.self, from: bytes)
        XCTAssertNotNil(data.history?.usage)
        XCTAssertEqual(data.projection.invalidRowCount, 0)
        return data
    }

    /// Extend the compared ladder, retaining the five ordinary detents and the recommended Medium.
    private func tierFixture(clock: String, below: Bool) throws -> WireCockpitData {
        try reviewFixture(below ? "none" : "extreme", clock: clock)
    }

    // The subject's existing Deck fixture supplies the wire envelope and its history. Keep the
    // review data in the harness and exercise it independently in the plan test.
    private static let reviewScenes = """
    function reviewScene(teEdgeFixture, scene, clock, vendor, title, causes) {
      const now = Date.parse(clock);
      const at = minutes => new Date(now + minutes * 60000).toISOString();
      if (scene === 'extreme' || scene === 'none') return teEdgeFixture('models-' + scene, clock);
      // The refill's data lives in the fixture module, so that the browser spec plays the same (#3798).
      if (scene.startsWith('refill')) return teEdgeFixture(scene, clock, scene.endsWith('-long-name') ? { id: vendor, name: title } : null);

      const data = teEdgeFixture('deck', clock);
      const rows = data.projection.rows;
      if (scene === 'quota-payg-alone' || scene === 'quota-payg-shared') {
        const key = rows.find(row => row.name.en === 'Gemini CLI');
        const { subscriptionRef, observedAt, freshUntil } = key.accounts[0];
        const account = {
          kind: 'api', route: 'api_key_api', subscriptionRef, accountLocator: subscriptionRef,
          plan: { id: 'api', name: { en: 'Pay as you go', zh: '按量付费' } },
          beta: false, valueState: 'current', observedAt, freshUntil, windows: [], lastFailure: null,
          credits: { unit: 'money', balance: 12.5, currency: 'CNY', observedAt, displayUntil: at(1440) },
          quotaDisplay: [{
            state: 'normal', available: true, payAsYouGo: true, readingUsable: true,
            order: '110000000000000000.00', cells: [{}, {}], windows: [],
            balance: { label: { en: 'Wallet balance', zh: '钱包余额' }, amount: { en: '¥12.50', zh: '¥12.50' },
              read: { en: 'last read ' + observedAt.slice(11, 16), zh: '上次成功 ' + observedAt.slice(11, 16) } }
          }]
        };
        key.accounts = [account];
        const member = data.subscriptions.find(item => item.subscriptionRef === subscriptionRef);
        // The Deck fixture adds the engine display to the projected rows after copying their accounts.
        for (const row of rows) {
          const current = row.accounts[0];
          data.subscriptions.find(item => item.subscriptionRef === current.subscriptionRef).accounts[0].account = current;
        }
        const history = data.history.subscriptions.find(item => item.subscriptionRef === subscriptionRef);
        history.usage.today = { ...history.usage.today, estimatedUsd: 1.5 };
        history.usage.recent7d = { ...history.usage.recent7d, estimatedUsd: 4.25 };
        if (scene === 'quota-payg-alone') {
          data.projection.rows = [key];
          data.subscriptions = [member];
          data.history.subscriptions = [history];
          data.history.sources = [key.id];
          const today = data.history.usage.today;
          today.sessions = today.sessions.filter(session => session.subscriptionRef === subscriptionRef);
          today.sessionCount = today.sessions.length;
        }
        return data;
      }
      const countedUsed = scene === 'quota-counted-used';
      const single = scene.startsWith('rows-');
      const noUsage = scene === 'no-usage-source';
      rows.length = single ? 1 : noUsage || scene === 'quota-all-named-countdown' ? 2 :
        countedUsed || scene === 'quota-all-spare-resets' ? 3 : 4;
      const plans = ['Pro', 'Pro 200', 'Pro 200 Extended Research and Development Subscription'];
      const reserve = single || scene === 'quota-all-spare-resets';
      data.details.subscriptions = [];
      data.details.forecasts = [];
      data.projection.forecasts = [];
      data.projection.resetEvents = [];
      data.details.resetEvents = [];
      data.history.subscriptions = data.history.subscriptions.slice(0, rows.length);
      for (const [index, row] of rows.entries()) {
        const account = row.accounts[0];
        const plan = single ? plans[scene === 'rows-long-plan' ? 2 : 1] : plans[index] ?? plans[0];
        Object.assign(row, { state: 'fresh', reason: { code: 'ok', text: { en: 'Reading available', zh: '已有读数' } },
          nextStep: null, expiresAt: null, stateAfterExpiry: null });
        delete row.refreshNotBefore;
        for (const key of ['activity', 'today', 'widgetRefill', 'refreshNotBefore', 'resetCards']) delete account[key];
        account.credits = null;
        account.plan = { id: 'plan-' + index, name: { en: plan, zh: plan } };
        const failed = scene === 'rows-failed' || scene === 'quota-all-failed' && index < 3;
        const kept = failed || scene === 'rows-old' || countedUsed && index === 2;
        const age = scene === 'quota-all-failed' ? [20, 1440, 4320, 1][index] : kept ? 80 : 1;
        const observed = at(-age);
        const code = index === 2 ? 'login_expired' : 'network';
        Object.assign(account, { observedAt: observed, freshUntil: at(kept ? -1 : 60),
          valueState: kept ? 'retained' : 'current', lastFailure: null });
        if (kept) {
          row.state = failed ? 'failed' : 'stale';
          if (failed) {
            const cause = causes.find(entry => entry.code === code && entry.tools.includes(row.id));
            if (!cause) throw new Error('Missing cause for ' + row.id + ': ' + code);
            row.reason = { code, class: cause.class, text: cause.text };
            row.nextStep = { action: code === 'login_expired' ? 'open_tool' : 'refresh', text: cause.nextStep };
            account.lastFailure = { ...row.reason, at: at(-1), nextStep: cause.nextStep };
          } else {
            row.reason = { code: 'stale_reading', text: { en: 'Showing the last reading', zh: '显示的是上次读到的数' } };
          }
        }
        const windows = account.windows.slice(0, 2);
        if (single || scene === 'quota-all-named-countdown' || countedUsed && index === 0) {
          const third = { ...windows[0], id: 'extra', poolKey: 'models', label: { en: 'Extra model', zh: '专项模型' } };
          if (index === 1) {
            Object.assign(row, { id: vendor, vendorKey: vendor, name: title });
            Object.assign(third, { id: 'mcp-month', limitKey: 'mcp', poolKey: 'main', role: 'monthly',
              durationSeconds: 2592000, label: { en: 'MCP', zh: 'MCP' } });
          }
          windows.push(third);
        }
        for (const [position, window] of windows.entries()) {
          const extra = position === 2;
          const reset = at(extra && index === 1 ? 92 * 60 : position === 1 ? 7 * 1440 : 120);
          Object.assign(window, { remainingPercent: extra && !single ? 0 : [75, 60, 35][position],
            observedAt: observed, current: !kept, resetsAt: reset, validUntil: reset, displayUntil: reset });
          delete window.expiresAt;
        }
        if (countedUsed) {
          // The first subscription has a full bar, an empty extra bar and 80% left in five hours.
          const remaining = [[80, 100, 0], [62, 48], [75, 60]][index];
          windows.forEach((window, position) => { window.remainingPercent = remaining[position]; });
          windows[0].resetsAt = windows[0].validUntil = windows[0].displayUntil = at(60);
        }
        account.windows = windows;
        const limiting = windows.at(-1).id;
        const display = account.quotaDisplay[0];
        Object.assign(display, { state: kept ? 'stale' : single || windows.length === 2 ? 'normal' : 'used_up',
          limitingWindowId: limiting, tightestWindowId: limiting, cells:
            [0, 1].map(position => windows[position] ? { windowId: windows[position].id } : {}),
          windows: windows.map(w => ({ id: w.id, state: kept ? 'stale' : w.remainingPercent === 0 ? 'used_up' : 'normal' })) });
        account.quotaDisplay = [display];
        if (countedUsed && kept) Object.assign(display, { available: false, readingUsable: false });
        if (countedUsed && index === 1) {
          const forecast = { source: row.id, subscriptionRef: account.subscriptionRef, windowId: limiting,
            observedAt: observed, runsOutAt: at(180), pace: 'tight', basis: 'recent-rate' };
          data.details.forecasts = data.projection.forecasts = [forecast];
          display.state = 'runs_out';
          Object.assign(display.windows[1], { state: 'runs_out', runsOutAt: forecast.runsOutAt });
        }
        if (reserve) {
          const expiry = at(7 * 1440);
          const cards = { state: 'complete', count: 1, earliestExpiresAt: expiry, truncated: false,
            items: [{ id: String(index + 1).repeat(64), expiresAt: expiry }],
            sources: [{ source: 'codex-account', observedAt: observed }] };
          account.resetCards = cards;
          data.details.subscriptions.push({ subscriptionRef: account.subscriptionRef, credits: null, today: [], resetCounts: [], resetCards: cards });
        }
      }
      if (noUsage) {
        // Only the second tool needs a catalogue id: it has neither a reported state nor a usage source.
        Object.assign(rows[0], { id: 'synthetic-orbit', vendorKey: 'synthetic-orbit', name: { en: 'Orbit', zh: '星轨' } });
        Object.assign(rows[1], { id: vendor, vendorKey: vendor, name: { en: 'Cloud Sail', zh: '云帆' } });
        for (const row of rows) {
          delete row.localUsage;
          row.accounts[0].credits = null;
        }
        const { version, coverage, models, tools, projects } = data.history;
        data.history = { version, coverage, models, tools, projects, recordingSince: null, dailyFrom: null,
          sources: [], subscriptions: [],
          daily: [], hourly: [], cycles: [], providerHistory: [{ tool: rows[0].id, availability: 'not_offered' }] };
        delete data.details;
      }
      data.subscriptions = rows.map(row => ({ subscriptionRef: row.accounts[0].subscriptionRef,
        accounts: [{ tool: row.id, account: row.accounts[0] }] }));
      return data;
    }
    """

    private func reviewFixture(_ name: String, clock: String) throws -> WireCockpitData {
        let process = Process()
        let pipe = Pipe()
        let root = CommunityCockpitEntryTests.repoRoot()
        let module = root.appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs")
        let words = root.appendingPathComponent("desktop/tests/shared/cause-words.json")
        let script = Self.reviewScenes + """

        const { teEdgeFixture } = await import(process.argv[1]);
        const { readFileSync } = await import('node:fs');
        const { causes } = JSON.parse(readFileSync(process.argv[7], 'utf8'));
        process.stdout.write(JSON.stringify(reviewScene(teEdgeFixture, process.argv[2], process.argv[3], process.argv[4],
          { en: process.argv[5], zh: process.argv[6] }, causes)));
        """
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        let longName: SettingsConnectionTool? = name.hasSuffix("-long-name") ? .copilot : nil
        let vendor = longName?.rawValue
            ?? (name == "no-usage-source" ? SettingsConnectionTool.kiro.rawValue : ReaderKeyProvider.zai.rawValue)
        let title = longName.map { SettingsText($0.title, $0.title) } ?? SettingsScopeConsentView.toolName(vendor)
        process.arguments = ["node", "--input-type=module", "-e", script, module.absoluteString, name, clock,
                             vendor, title.english, title.chinese, words.path]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        let result = try WireDecoder.decode(WireCockpitData.self, from: bytes)
        XCTAssertEqual(result.projection.invalidRowCount, 0)
        return result
    }

    private func causeRows(_ code: String, kept: Bool) throws -> WireRowsSnapshot {
        let snapshot = try DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
            .failureRows(code, kept: kept)
        let row = try XCTUnwrap(snapshot.projection.rows.first)
        XCTAssertEqual(row.reason.code.rawValue, code)
        XCTAssertNotNil(row.reason.class)
        let step = try XCTUnwrap(row.nextStep)
        if kept {
            let failure = try XCTUnwrap(row.accounts.first?.lastFailure)
            XCTAssertEqual(failure.class, row.reason.class)
            XCTAssertEqual(failure.text?.en, row.reason.text.en)
            XCTAssertEqual(failure.text?.zh, row.reason.text.zh)
            XCTAssertEqual(failure.nextStep?.en, step.text.en)
            XCTAssertEqual(failure.nextStep?.zh, step.text.zh)
        }
        return snapshot
    }

    // Keep the wire fixture in the harness. Older decoders ignore the optional call count.
    private func quotaFixture(_ area: String, clock: String, given: WireRowsSnapshot? = nil) throws -> WireCockpitData {
        let bytes = try edgeOutput(["deck", clock])
        var data = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        let codes = ["kiro-format-update": "schema_changed", "kiro-format-no-updater": "schema_changed",
                     "kiro-kept": "schema_changed", "kiro-kept-no-updater": "schema_changed",
                     "parse-kept": "parse_error", "parse-kept-no-updater": "parse_error",
                     "retired-kept": "unsupported_client", "option-rejected-kept": "option_rejected",
                     "unread-retired": "unsupported_client", "unread-retired-kept": "unsupported_client",
                     "unread-keychain": "keychain_denied", "unread-network": "network",
                     "unconfirmed": "key_save_unconfirmed"]
        var rows: [[String: Any]]
        if given != nil || codes[area] != nil {
            let kept = area.contains("-kept") || ["network", "key_save_unconfirmed"].contains(codes[area] ?? "")
            let snapshot = try given ?? causeRows(XCTUnwrap(codes[area]), kept: kept)
            let encoded = try JSONEncoder().encode(snapshot.projection.rows)
            rows = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [[String: Any]])
            if kept && !area.hasPrefix("unread-") {
                rows[0]["state"] = "stale"
                rows[0]["reason"] = ["code": "stale_reading", "class": "reading",
                                     "text": ["en": "Showing the last reading", "zh": "显示的是上次读到的数"]]
                rows[0]["nextStep"] = ["action": "refresh", "text": ["en": "Refresh", "zh": "刷新"],
                                       "availableAt": NSNull(), "disabledReason": NSNull()]
            }
            if !kept {
                // A previously known subscription with no surviving reading still owns a key on the Deck.
                let row = try XCTUnwrap(rows.first)
                var failure = try XCTUnwrap(row["reason"] as? [String: Any])
                let step = try XCTUnwrap(row["nextStep"] as? [String: Any])
                failure["at"] = clock
                failure["nextStep"] = try XCTUnwrap(step["text"])
                failure["action"] = try XCTUnwrap(step["action"])
                let display: [String: Any] = ["state": "failed", "available": false, "payAsYouGo": false,
                    "readingUsable": false, "order": "110000000000000000.00", "cells": [[String: String](), [:]], "windows": []]
                let account: [String: Any] = [
                    "kind": "subscription", "route": "unknown", "subscriptionRef": NSNull(), "accountLocator": NSNull(),
                    "plan": ["id": "unknown"], "beta": false, "valueState": "none", "windows": [],
                    "observedAt": NSNull(), "freshUntil": NSNull(), "credits": NSNull(),
                    "lastFailure": failure,
                    "quotaDisplay": [display]
                ]
                rows[0]["accounts"] = [account]
                // The engine lists the place it holds on the Dock, which the Deck reads; the failure rows that the
                // widget's empty card takes are not on it.
                rows[0]["surfaces"] = ["dock", "menu", "settings"]
            }
        } else {
            let source = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            var row = source
            let tool = ReaderKeyProvider.zai.rawValue
            row["id"] = tool
            row["vendorKey"] = tool
            let title = SettingsScopeConsentView.toolName(tool)
            row["name"] = ["en": title.english, "zh": title.chinese]
            row["nextStep"] = NSNull()
            row["stateAfterExpiry"] = NSNull()
            row.removeValue(forKey: "refreshNotBefore")
            let base = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            var account = base
            for key in ["activity", "today", "credits", "widgetRefill", "resetCards", "quotaDisplay", "refreshNotBefore"] {
                account.removeValue(forKey: key)
            }
            let formatter = ISO8601DateFormatter()
            let now = try XCTUnwrap(formatter.date(from: clock))
            func stamp(_ seconds: TimeInterval) -> String { formatter.string(from: now.addingTimeInterval(seconds)) }
            let kept = area.contains("all-kept")
            let oldWindow = area.hasSuffix("window-kept")
            let count = oldWindow ? 3 : Int(area.components(separatedBy: "-").last ?? "")
            let observed = stamp(kept ? -1200 : -60)
            account["observedAt"] = observed
            account["freshUntil"] = stamp(kept ? -10 : 1800)
            account["valueState"] = kept ? "retained" : "current"
            account.removeValue(forKey: "lastFailure")
            if kept {
                let url = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/tests/shared/cause-words.json")
                let table = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
                let causes = try XCTUnwrap(table["causes"] as? [[String: Any]])
                let words = try XCTUnwrap(causes.first {
                    $0["code"] as? String == "network" && ($0["tools"] as? [String])?.contains(tool) == true
                })
                let kind = try XCTUnwrap(words["class"]), text = try XCTUnwrap(words["text"]), step = try XCTUnwrap(words["nextStep"])
                let reason: [String: Any] = ["code": "network", "class": kind, "text": text]
                row["state"] = "failed"
                row["reason"] = reason
                row["nextStep"] = ["action": "refresh", "text": step]
                account["lastFailure"] = reason.merging(["at": stamp(-5), "nextStep": step]) { _, new in new }
            }
            var windows = Array(try XCTUnwrap(base["windows"] as? [[String: Any]]).prefix(2))
            for index in windows.indices {
                windows[index]["remainingPercent"] = oldWindow && index == 0 ? 20 : 75
                windows[index]["current"] = !kept
                windows[index]["observedAt"] = observed
                windows[index]["validUntil"] = stamp(3600)
                windows[index].removeValue(forKey: "expiresAt")
            }
            var mcp = windows[1]
            mcp["id"] = "mcp-month"
            mcp["role"] = "monthly"
            mcp["limitKey"] = "mcp"
            mcp["durationSeconds"] = 2_592_000
            mcp["label"] = ["en": "MCP", "zh": "MCP"]
            mcp["remainingPercent"] = count == 0 ? 0 : 30
            mcp["resetsAt"] = stamp(12 * 86400)
            mcp["current"] = !kept && !oldWindow
            if oldWindow { mcp["observedAt"] = stamp(-720) }
            // The shared window can already carry a count. nil removes it for the percentage-only scene.
            mcp["mcpRemaining"] = count
            windows.append(mcp)
            account["windows"] = windows
            let windowStates = windows.map { window in
                ["id": window["id"] as? String ?? "", "state": window["current"] as? Bool == true ? "normal" : "stale"]
            }
            let limiting = oldWindow ? "five" : "mcp-month"
            let display: [String: Any] = ["state": kept ? "stale" : "normal", "available": true, "payAsYouGo": false,
                "readingUsable": true, "order": "000000000000000030.00", "tightestWindowId": limiting,
                "limitingWindowId": limiting, "cells": [["windowId": "five"], ["windowId": "week"]], "windows": windowStates]
            account["quotaDisplay"] = [display]
            row["accounts"] = [account]
            rows = [row]
        }
        projection["rows"] = rows
        projection["forecasts"] = []
        projection["resetEvents"] = []
        projection["unread"] = ["records": []]
        data["projection"] = projection
        data.removeValue(forKey: "details")
        data.removeValue(forKey: "history")
        var subscriptions: [[String: Any]] = []
        for row in rows {
            for account in try XCTUnwrap(row["accounts"] as? [[String: Any]]) {
                if let ref = account["subscriptionRef"] as? String {
                    let tool = try XCTUnwrap(row["id"] as? String)
                    let member: [String: Any] = ["tool": tool, "account": account]
                    subscriptions.append(["subscriptionRef": ref, "accounts": [member]])
                }
            }
        }
        data["subscriptions"] = subscriptions
        let result = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: data))
        XCTAssertEqual(result.projection.invalidRowCount, 0)
        XCTAssertEqual(result.projection.rows.count, 1)
        if area.hasPrefix("mcp-") {
            XCTAssertEqual(result.projection.rows.first?.accounts.first?.windows.count, 3)
        }
        return result
    }

    /// Also the Deck pictures of DesignCapture3621.swift, which stages this file beside its own.
    func edgeDeck(_ capture: HostedDesignCapture, area: String, suffix: String, locale: String, dark: Bool,
                  given: WireRowsSnapshot? = nil) async throws -> [[String: Any]] {
        let dateReset = area.hasPrefix("date-reset-")
        let fixedClock = dateReset || area == "usage-kept" || area == "usage-unbound-name"
        let now = fixedClock ? try XCTUnwrap(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 10))) : Date()
        // The fixture uses the ISO date. Local noon keeps its counted day stable across midnight.
        let localNoon = Calendar.current.startOfDay(for: now).addingTimeInterval(43200)
        let clock = ISO8601DateFormatter().string(from: area == "unsubscribed-counts" ? localNoon : now)
        let first = ["where": "where-eight", "usage": "usage-unpublished", "alerts": "alerts-unread", "deck-half-read": "alerts-half-read",
                     "quota-counts": "local-counts", "mixed-counts": "local-counts-mixed",
                     "deck-light": "deck", "range": "deck", "key-press": "deck",
                     "tour-step4": "deck", "deck-no-tool": "deck-waiting",
                     "comparison-end": "models-current-high",
                     "unsubscribed-counts": "local-counts-unsubscribed",
                     "keys-no-history-all": "keys-no-history", "keys-no-history-one": "keys-no-history"][area] ?? area
        let quota = area.hasPrefix("kiro-") || area.hasPrefix("parse-") || area == "retired-kept" || area == "option-rejected-kept"
            || area.hasPrefix("mcp-") || area.hasPrefix("unread-")
            || area == "unconfirmed"
        let review = area.hasPrefix("quota-all-") || area.hasPrefix("quota-payg-") || area.hasPrefix("rows-")
            || area == "no-usage-source" || area == "quota-counted-used" || area.hasPrefix("refill")
        var fixture: WireCockpitData
        if review { fixture = try reviewFixture(area, clock: clock) }
        else if quota { fixture = try quotaFixture(area, clock: clock, given: given) }
        // These states carry no record of the shown range, which `edgeData` asks for.
        else if first == "keys-no-history" {
            fixture = try WireDecoder.decode(WireCockpitData.self, from: edgeOutput([first, clock]))
        }
        else { fixture = try edgeData(dateReset ? "capture-" + first : first, clock: clock) }
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let updater = ["kiro-format-update", "kiro-kept", "parse-kept"].contains(area) ? EdgeCaptureUpdater() : nil
        let app = try await entry(locale: locale, updateService: updater, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: area != "key-press" && !area.hasPrefix("refill"),
                                 showUsedPercent: area == "quota-counted-used",
                                 size: .percent100, skin: dark ? .teBlack : .teSilver,
                                 // A hosted Mac has Reduce Motion on, which the page follows: the refill is motion, so
                                 // its scene says what Settings says when a person chose motion (#2608).
                                 teMotionOff: area.hasPrefix("refill"),
                                 teTour: area == "tour-step4",
                                 teCanUpdate: app.updateService != nil)
        owner.hasSubscriptions = { area != "deck-no-tool" }
        /// Where the menu-bar icon stands, and with it the opening place under it (`deck-light` alone).
        var icon: CGRect?
        if area == "deck-light" {
            // The stored setting by its name, so that this file also builds with an app that does not have it.
            UserDefaults.standard.set(true, forKey: CockpitConsoleOwner.deckLightFollowsKey)
            owner.anchor = { icon }
        }
        defer { if area == "deck-light" { UserDefaults.standard.removeObject(forKey: CockpitConsoleOwner.deckLightFollowsKey) } }
        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            let page = owner.makePage(context: context, verified: bundle)
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            #if MODELPLAN_TEST_ONLY_SPI
            if fixedClock {
                // The Deck allows one navigation. Install the clock before the first document loads.
                let milliseconds = UInt64(now.timeIntervalSince1970 * 1000)
                page.verificationNoWindowClock = { milliseconds }
                page.configureVerification = { configuration in
                    configuration.userContentController.addUserScript(WKUserScript(
                        source: "Date.now = () => \(milliseconds)", injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
            }
            #endif
            return page
        }
        owner.coordinator = coordinator
        coordinator.updateAppearance(owner.appearance)
        if area == "range" {
            coordinator.rangeState = CockpitRangeState()
        } else if area == "unsubscribed-counts" || area.hasPrefix("keys-") {
            coordinator.rangeState = CockpitRangeState()
            coordinator.rangeState?.select(.today)
        } else if dateReset {
            coordinator.rangeState = CockpitRangeState()
            coordinator.rangeState?.select(area == "date-reset-today-30d" ? .thirtyDays : .sevenDays)
        } else if area.hasPrefix("30d-") {
            coordinator.rangeState = CockpitRangeState()
            coordinator.rangeState?.select(.thirtyDays)
        }
        let client = EdgeRouteClient()
        coordinator.bind(client: client)
        let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
            floor: .init(storeEpoch: "design-capture", generation: 1), revision: 1)
        await coordinator.consume(.context(delivery))
        let reader = Task { @MainActor in
            while !Task.isCancelled {
                if await client.cockpitPending, let reply = try? WireEnvelope(sessionId: delivery.sessionID,
                    storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: fixture) {
                    await coordinator.consume(.response(requestID: .string("design-capture"), .cockpit(.init(envelope: reply, delivery: delivery))))
                    await client.finishCaptureQuery()
                }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { reader.cancel(); coordinator.close(); app.removeStatusItem() }
        addTeardownBlock { @MainActor in await coordinator.shutdown(); await client.finishCaptureQuery() }
        coordinator.open()
        let deck = try XCTUnwrap(owner.currentPage)
        let window = try XCTUnwrap(deck.window)
        let web = try XCTUnwrap(deck.verificationWebView)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        func reportTourFailure(_ stage: String, _ error: Error) async {
            guard area == "tour-step4" else { return }
            let host = web.window
            let responder = host?.firstResponder as? NSView
            let native = host?.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first
            let state = (try? await web.evaluateJavaScript(tourCaptureState)) as? String
            XCTFail("""
                Tour \(suffix) at \(stage): \(error)
                app active \(NSApp.isActive), original visible \(window.isVisible), original key \(window.isKeyWindow),
                host \(String(describing: host?.windowNumber)), key \(host?.isKeyWindow == true), visible \(host?.isVisible == true),
                on screen \(host?.occlusionState.contains(.visible) == true), alpha \(host?.alphaValue ?? 0),
                responder \(String(describing: host?.firstResponder)), on glass \(responder?.isDescendant(of: web) == true),
                WebKit hidden \(web.isHiddenOrHasHiddenAncestor), loading \(web.isLoading), rendered \(coordinator.presentedPageRendered),
                engine busy \(deck.engineBusy), native step \(String(describing: native?.lastFrame?.tour?.step)),
                DOM \(state ?? "unavailable")
                """)
        }
        func waitForDeck(_ what: String, seconds: Double, _ ready: () async -> Bool) async throws {
            do {
                try await g1Wait(what, seconds: seconds, ready)
            } catch {
                await reportTourFailure(what, error)
                throw error
            }
        }
        try await waitForDeck("official Deck render", seconds: 30) { coordinator.presentedPageRendered }
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        func press(_ id: String) async throws {
            if dateReset {
                // g1Wait records a timeout before throwing. Keep the current screen as evidence.
                guard (try? await g1Wait("\(area)-\(suffix): \(id) ready") {
                    guard let part = mount.input.parts[id] else { return false }
                    return mount.input.canUse(part) && !deck.engineBusy
                }) != nil else { return }
                XCTAssertTrue(mount.input.parts[id]?.accessibilityPerformPress() == true, "\(area)-\(suffix): \(id)")
                return
            }
            let part = try XCTUnwrap(mount.input.parts[id])
            try await g1Wait("\(id) ready") { mount.input.canUse(part) && !deck.engineBusy }
            XCTAssertTrue(part.accessibilityPerformPress())
        }
        func waitDOM(_ expression: String) async throws {
            try await waitForDeck(expression, seconds: 20) {
                (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
            }
        }
        func image(_ name: String, hullCovered: Bool = false, scale: CGFloat = 1,
                   holdingComparison: Bool = false, in captureWindow: NSWindow? = nil) async throws -> [String: Any] {
            try await waitDOM("document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(dark ? "black" : "silver")'")
            if dateReset {
                try await waitDOM("document.documentElement.lang === '\(locale == "en-US" ? "en" : "zh-CN")'")
            }
            let held = area.hasPrefix("refill") ? "a.playState === 'paused' && a.effect?.target?.matches('.te-dot')" : "false"
            if area == "tour-step4" {
                // A paused finite animation must fail with its state rather than leave a promise pending.
                try await waitDOM("""
                    document.fonts.status === 'loaded' && document.getAnimations().every(a =>
                        !Number.isFinite(a.effect?.getComputedTiming().endTime) || a.playState === 'finished' || a.playState === 'idle')
                    """)
            } else {
                _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => !(\(held)) && Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
            }
            let subject = captureWindow ?? window
            try await edgeLampsSettled(subject, mount, web, scenario: "\(name)-\(suffix)", hullCovered: hullCovered,
                                       holdingComparison: holdingComparison, allowUnsettled: dateReset)
            let captureScale: CGFloat = area == "no-usage-source" || area == "unsubscribed-counts" ? 2 : scale
            var result = try await capture.capture(subject, scenario: "\(name)-\(suffix)", locale: locale,
                                                   scale: captureScale)
            let renderedFinish = try await web.evaluateJavaScript("document.querySelector('[data-role=te-deck]').dataset.finish") as? String
            result["teFinish"] = try XCTUnwrap(renderedFinish)
            return result
        }
        /// Waits for one state of the count-only fixtures (`edgeCountsShown`).
        func waitCounts(_ state: String) async throws { try await edgeWaitCounts(state, in: web) }
        var images: [[String: Any]] = []
        switch area {
        case "alerts-half-read", "deck-half-read":
            let key = "document.querySelector('[data-role=te-alert]')"
            let list = "document.querySelector('[data-role=te-reminder-list]')"
            try await waitDOM("\(key)?.dataset.unread === '0' && \(key)?.getAttribute('aria-pressed') === 'false'")
            try await waitDOM("!!document.querySelector('[data-role=quota-value][data-remaining=\"50\"]')")
            if area == "alerts-half-read" {
                try await press("key-alert")
                let count = locale == "en-US" ? "All read" : "全部已读"
                try await waitDOM("\(list)?.querySelector('.te-unread-count')?.textContent === '\(count)'")
                try await waitDOM("\(list)?.querySelectorAll('li').length === 1 && " +
                    "\(list)?.querySelector('li[data-unread=false][data-forecast=false]')?.textContent.includes('50%')")
            } else {
                try await waitDOM("!\(list)")
            }
            images.append(try await image(area))
        case "date-reset-confirmed-today", "date-reset-today", "date-reset-today-30d":
            // Check all details together so one missing element costs at most one timeout per picture.
            func checkDetails(_ picture: String, _ script: String) async throws {
                let end = ContinuousClock.now + .seconds(20)
                while true {
                    let missing = (try? await web.callAsyncJavaScript(script, arguments: [:], in: nil,
                        contentWorld: .page)) as? [String] ?? ["DOM evaluation"]
                    if missing.isEmpty { return }
                    if ContinuousClock.now >= end {
                        for detail in missing { XCTFail("\(picture)-\(suffix): \(detail)") }
                        return
                    }
                    try await Task.sleep(for: .milliseconds(50))
                }
            }
            try await waitDOM("window.modelPlanCockpit?.state() === 'ready'")
            let monthly = area == "date-reset-today-30d"
            let range = monthly ? "30d" : "7d"
            let picture = "deck-" + area
            let confirmed = area == "date-reset-confirmed-today"
            if !confirmed {
                // g1Wait already reports the failed lever position.
                try? await g1Wait("\(picture)-\(suffix): range lever at \(range)") {
                    mount.lastFrame?.sliderPosition == (monthly ? 2 : 1)
                }
            }
            try await checkDetails(picture, """
                const missing = [];
                const check = (name, ok) => { if (!ok) missing.push(name); };
                const tape = document.querySelector('[data-role=quota-tape]');
                const mark = tape?.querySelector('.te-tape-announced');
                check('frozen clock', Date.now() === \(UInt64(now.timeIntervalSince1970 * 1000)));
                check('tape range \(range)', tape?.dataset.range === '\(range)');
                if (\(confirmed)) {
                  check('no announcement for confirmed date', !mark);
                  return missing;
                }
                check('All selected', document.querySelector('[data-role=te-all]')?.getAttribute('aria-pressed') === 'true');
                check('announced mark', mark);
                const lane = mark?.closest('.te-tape-lane');
                const label = lane?.querySelector('span');
                check('mark lane', lane);
                const heading = document.querySelector('.te-quota-conclusion');
                const announced = heading?.querySelector('[data-announced]');
                const expected = '\(locale == "en-US" ? "announced reset Wed (unconfirmed)" : "官方公告 周三 重置（待确认）")';
                check('announced text: ' + announced?.textContent, announced?.textContent === expected);
                check('lane name in heading', label && heading?.textContent.includes(label.textContent.trim()));
                check('heading width ' + heading?.scrollWidth + '/' + heading?.clientWidth,
                      heading && heading.scrollWidth <= heading.clientWidth);
                check('reset tick (.te-tape-reset)', tape?.querySelector('.te-tape-reset'));
                check('mark day 30', new Date(Number(mark?.dataset.tapeEvent)).getDate() === 30);
                const line = tape?.querySelector('.te-tape-now');
                check('now line', line);
                if (mark && lane && label && line) {
                  const box = mark.getBoundingClientRect(), bounds = lane.getBoundingClientRect();
                  check('mark clear of now line and label',
                        box.left >= Math.max(line.getBoundingClientRect().right, label.getBoundingClientRect().right));
                  check('mark inside lane', box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom);
                }
                check('Previous disabled', document.querySelector('[data-act=tape-previous]')?.disabled === true);
                check('Next enabled', document.querySelector('[data-act=tape-next]')?.disabled === false);
                return missing;
                """)
            images.append(try await image(picture))
            if area == "date-reset-today" {
                try await press("key-alert")
                let date = locale == "en-US" ? "~Dec 30" : "约 12月30日"
                try await checkDetails("alerts-date-reset-today", """
                    return document.querySelector('[data-role=te-reminder-list]')?.textContent.includes('\(date)')
                        ? [] : ['Alerts date \(date)'];
                    """)
                images.append(try await image("alerts-date-reset-today"))
            }
        case "keys-history", "keys-no-history-all", "keys-no-history-one":
            // #4078: the order of the model keys. The running model, Delta, ranks fourth in each state: "More" is lit.
            let one = area == "keys-no-history-one"
            if one { try await press("key-sub-2") }
            let names = one ? "Bravo,Charlie,Alpha" : "Alpha,Bravo,Charlie"
            let keys = "[...document.querySelectorAll('.te-models button')]"
            let shown = "\(keys).slice(0, 3).map(key => key.textContent.trim().split(/\\s+/)[0]).join() === '\(names)' && "
                + "\(keys)[3]?.getAttribute('aria-pressed') === 'true'"
            for (index, page) in [(1, "usage"), (3, "models")] {
                try await press("key-page-" + page)
                try await waitDOM("document.querySelectorAll('.te-pages button')[\(index)]?.getAttribute('aria-pressed') === 'true' && \(shown)")
                if page == "models" {
                    // The chart's comparison starts from the lit model.
                    try await waitDOM("!!document.querySelector('.te-lower')?.textContent.includes('Delta')")
                }
                images.append(try await image("\(area)-\(page)"))
            }
        case "quota-counted-used":
            try await waitDOM("document.querySelectorAll('.te-quota-home-row .te-used-percent').length === 7")
            try await waitDOM("!!document.querySelector('.te-home-usage-value .te-used-percent') && !!document.querySelector('.te-warning') && !!document.querySelector('.te-reading.stale')")
            images.append(try await image("quota-counted-used-all"))
            try await press("key-sub-1")
            try await waitDOM("document.querySelectorAll('.te-home-window-row .te-used-percent').length === 3")
            images.append(try await image("quota-counted-used-single"))
        case "no-usage-source":
            let prefix = "deck-no-usage-source-"
            try await waitDOM("document.querySelectorAll('[data-role=quota-home-usage] .te-home-line-two').length === 2")
            images.append(try await image(prefix + "quota-all"))
            for (index, variant) in ["reported", "fallback"].enumerated() {
                try await press("key-sub-\(index + 1)")
                let ref = try XCTUnwrap(fixture.projection.rows[index].accounts.first?.subscriptionRef)
                let scope = "document.querySelector('[data-role=quota-home-window-scroll]')?.dataset.scope"
                let lines = "document.querySelectorAll('[data-role=quota-home-single-usage] .te-home-usage-value .te-home-line-two')"
                try await waitDOM("\(scope) === '\(ref)' && \(lines).length === 2")
                images.append(try await image(prefix + "quota-single-" + variant))
                try await press("key-all")
                try await waitDOM("document.querySelectorAll('[data-role=quota-home-usage]').length === 2")
            }
            try await press("key-page-usage")
            try await waitDOM("document.querySelectorAll('[data-role=te-usage-rows] .te-usage-caption').length === 2")
            images.append(try await image(prefix + "usage"))
        case "30d-overage-paid", "30d-overage-off", "30d-hard-stop-then-paid", "30d-announced-monthly":
            let lever = try XCTUnwrap(mount.input.parts["range-lever"])
            let tape = "document.querySelector('[data-role=quota-tape][data-range=\"30d\"]')"
            let announced = area == "30d-announced-monthly"
            let hardStop = area == "30d-hard-stop-then-paid"
            let paid = area != "30d-overage-off"
            let lane = "\(tape)?.querySelector('.te-tape-lane:has(.te-tape-\(paid ? "metered" : "unavailable"))')"
            let boundary = announced ? 22.5 : 56.3
            func waitForStrip() async throws {
                try await g1Wait("30-day range lever") {
                    mount.input.canUse(lever) && mount.lastFrame?.sliderPosition == 2 && !deck.engineBusy
                }
                try await waitDOM("""
                    (() => {
                      const lane = \(lane);
                      const included = lane?.querySelector('.te-tape-available');
                      if (!included || Math.abs(Number(included.getAttribute('x')) - \(boundary)) > 0.1) return false;
                      const tick = lane.querySelector('.te-tape-reset');
                      if (\(announced)) {
                        return !tick && \(tape).querySelectorAll('.te-tape-announced[data-confirmed=false]').length === 2;
                      }
                      const reset = \(hardStop) ? 2.8 : 56.3;
                      return tick && Math.abs(Number(tick.getAttribute('x1')) - reset) <= 0.1;
                    })()
                    """)
            }
            if !announced {
                try await waitDOM("document.querySelectorAll('.te-quota-home-row').length === 2 && \(tape)?.dataset.lanes === '2'")
                try await waitForStrip()
                if hardStop {
                    try await waitDOM("\(lane)?.querySelector('rect')?.classList.contains('te-tape-unavailable') && Math.abs(Number(\(lane).querySelector('.te-tape-metered').getAttribute('x')) - 2.8) <= 0.1")
                }
                images.append(try await image("deck-" + area + (hardStop ? "" : "-all")))
            }
            if !hardStop {
                try await press("key-sub-1")
                try await waitDOM("!!document.querySelector('[data-role=quota-home-window-scroll]') && \(tape)?.dataset.lanes === '\(announced ? 2 : 1)'")
                try await waitForStrip()
                if area == "30d-overage-paid" && !dark {
                    _ = try await web.evaluateJavaScript("""
                        const band = \(lane).querySelector('.te-tape-metered');
                        const box = band.getBoundingClientRect();
                        localStorage.setItem('te-tape-hover-help', '1');
                        band.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse',
                          clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
                        """)
                    let legend = locale == "en-US" ? "Available, pay-as-you-go" : "按量付费可用"
                    try await waitDOM("document.querySelector('[data-role=te-tape-legend]:not([hidden])')?.textContent.includes('\(legend)')")
                }
                images.append(try await image("deck-" + area))
            }
        case "quota-payg-alone", "quota-payg-shared":
            let shared = area == "quota-payg-shared"
            let slot = shared ? 4 : 1
            try await waitDOM("document.querySelector('[data-role=te-subscription][data-act=\"\(slot - 1)\"]')?.ariaLabel.includes('Gemini CLI')")
            try await press("key-sub-\(slot)")
            try await waitDOM("!!document.querySelector('[data-role=quota-home-balance]')")
            try await waitDOM("""
                ['today', '7d'].every(range => {
                  const row = document.querySelector('[data-role=quota-home-single-usage][data-range="' + range + '"]');
                  const link = row?.querySelector('button[data-act=page1]');
                  return !!link && row.querySelector('.te-home-usage-value b')?.textContent.startsWith('$')
                    && link.parentElement.textContent.includes('%') === \(shared);
                })
                """)
            XCTAssertEqual(window.frame.size, NSSize(width: 580, height: 528))
            images.append(try await image("deck-" + area))
        case "quota-all-named-countdown", "quota-all-failed", "quota-all-spare-resets":
            let count = fixture.projection.rows.count
            try await waitDOM("document.querySelectorAll('.te-quota-home-row').length === \(count)")
            images.append(try await image(area))
        case "share-no-record", "share-local-count", "share-unassigned":
            XCTAssertEqual(fixture.projection.rows.count, 3)
            try await waitDOM("document.querySelectorAll('[data-role=quota-home-usage]').length === 3")
            try await press("key-sub-1")
            let ref = try XCTUnwrap(fixture.projection.rows.first?.accounts.first?.subscriptionRef)
            let list = "document.querySelector('[data-role=quota-home-window-scroll]')"
            let details = "[data-role=quota-home-single-usage] .te-home-usage-detail"
            try await waitDOM("\(list)?.dataset.scope === '\(ref)' && \(list).querySelectorAll('\(details)').length === 2")
            try await waitDOM("['today', '7d'].every(range => \(list).querySelector('[data-range=\"' + range + '\"] .te-home-line-two button[data-act=page1]'))")
            try await waitDOM("[...\(list).querySelectorAll('\(details)')].every(el => el.querySelector('.te-home-line-one') && el.textContent.includes('%'))")
            let fits = try await web.evaluateJavaScript("\(list).scrollHeight <= \(list).clientHeight") as? Bool
            XCTAssertEqual(fits, true, "Both usage rows must be visible in \(area)-\(suffix)")
            images.append(try await image("deck-" + area))
        case "rows-top", "rows-long-plan", "rows-old", "rows-failed", "rows-reading":
            try await press("key-sub-1")
            let list = "document.querySelector('[data-role=quota-home-window-scroll]')"
            try await waitDOM("\(list)?.querySelectorAll('.te-home-window-row').length === 6")
            if area == "rows-reading" {
                deck.setEngineBusy(true)
                defer { deck.setEngineBusy(false) }
                try await waitDOM("!!document.querySelector('.te-home-plan[role=status]')")
                images.append(try await image(area))
            } else {
                images.append(try await image(area))
                if area == "rows-top" {
                    _ = try await web.evaluateJavaScript("\(list).scrollTop = \(list).scrollHeight")
                    try await waitDOM("\(list).scrollTop > 0 && Math.abs(\(list).scrollHeight - \(list).clientHeight - \(list).scrollTop) < 2")
                    images.append(try await image("rows-end"))
                }
            }
        case "kiro-kept", "kiro-kept-no-updater", "parse-kept", "parse-kept-no-updater", "retired-kept", "option-rejected-kept":
            try await press("key-sub-1")
            let action: String
            switch area {
            case "retired-kept": action = ""
            case "option-rejected-kept": action = "retry"
            default: action = area.hasSuffix("-no-updater") ? "subscriptions" : "update"
            }
            try await waitDOM("""
                (() => {
                    const panel = document.querySelector('.te-lower');
                    if (!panel?.querySelector('h2') || !panel.querySelector('p') || panel.querySelector('.te-badge, .te-muted')) return false;
                    const buttons = panel.querySelectorAll('button');
                    if ('\(action)' === 'retry' && buttons[0]?.textContent !== '\(locale == "en-US" ? "Retry now" : "现在重试")') return false;
                    return '\(action)' ? buttons.length === 1 && buttons[0].dataset.act === '\(action)' : buttons.length === 0;
                })()
                """)
            images.append(try await image("deck-" + area))
        case "kiro-format-update", "kiro-format-no-updater", "unread-retired", "unread-retired-kept",
             "unread-keychain", "unread-network", "unconfirmed":
            try await press("key-sub-1")
            // The empty-state page also has a heading and a button, so Kiro waits for its own cause.
            let heading = area.hasPrefix("kiro-") ? "h2.te-update-cause" : "h2"
            let control = area.hasPrefix("unread-retired")
                ? "!!document.querySelector('.te-lower p') && !document.querySelector('.te-lower [data-act=retry]')"
                : "!!document.querySelector('[data-primary]')"
            try await waitDOM("!!document.querySelector('[data-role=te-screen] \(heading)') && \(control)")
            images.append(try await image("deck-" + area))
        case "unread-saved-key-kept", "unread-saved-key-no-reading", "unread-key-rejected-kimi-kept",
             "unread-key-rejected-minimax-no-reading":
            try await press("key-sub-1")
            // The picture is of the engine's step for the refused key, so it waits for those words on the glass. A kept
            // reading has its cause on the account.
            let shown = try XCTUnwrap(rows.projection.rows.first)
            let said = try XCTUnwrap(shown.accounts.first?.lastFailure?.nextStep ?? shown.nextStep?.text)
            let step = String(decoding: try JSONEncoder().encode(locale == "en-US" ? said.en : said.zh), as: UTF8.self)
            try await waitDOM("document.querySelector('[data-role=te-screen]')?.textContent.includes(\(step)) === true")
            images.append(try await image("deck-" + area))
        case let name where name.hasPrefix("mcp-"):
            if name.hasPrefix("mcp-single") {
                try await press("key-sub-1")
                try await waitDOM("[...document.querySelectorAll('.te-window-row [role=rowheader]')].some(el => el.textContent.includes('MCP'))")
                if name == "mcp-single-percentage" {
                    // A count inherited from the shared fixture also contains "MCP".
                    try await waitDOM("""
                    [...document.querySelectorAll('.te-window-row')].some(row =>
                      row.querySelector('[role=rowheader] b')?.textContent.trim() === 'MCP' &&
                      row.querySelector('[role=cell]')?.textContent.includes('%'))
                    """)
                }
            } else {
                try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')")
            }
            images.append(try await image("deck-" + name))
        case "where-no-project":
            try await press("key-page-where")
            let heading = locale == "en-US" ? "2 projects" : "2 个项目"
            let bucket = locale == "en-US" ? "No project" : "没有项目"
            try await waitDOM("""
                (() => {
                  const projects = document.querySelector('[data-role=te-where-projects]');
                  return projects?.querySelector('h2')?.textContent.includes('\(heading)') &&
                    [...projects.querySelectorAll('li')].some(row => row.textContent.includes('\(bucket)') &&
                      row.querySelector('strong')?.textContent === '6K');
                })()
                """)
            images.append(try await image(area))
        case "where-unassigned":
            try await press("key-page-where")
            let rows = "document.querySelectorAll('[data-role=te-where-sessions] [role=rowheader]')"
            try await waitDOM("\(rows).length === 4 && \(rows)[0].querySelector('.te-vendor') !== null")
            try await waitDOM("[...\(rows)].slice(1).every(row => !row.querySelector('.te-vendor'))")
            try await waitDOM("\(rows)[2].querySelector('b')?.textContent.length > 30")
            images.append(try await image("where-unassigned"))
        case "where":
            try await press("key-page-where")
            try await waitDOM("document.querySelector('[data-role=te-where-sessions]')?.textContent.includes('Session 1')")
            images.append(try await image(first))
            fixture = try edgeData("where-notices", clock: clock)
            coordinator.refresh()
            try await waitDOM("!!document.querySelector('[data-role=te-where-sessions] .te-muted, [data-role=te-where-account]')")
            images.append(try await image("where-notices"))
            fixture = try edgeData("where-other-sessions", clock: clock)
            coordinator.refresh()
            let omittedNotice = locale == "en-US" ? "More not listed" : "还有会话未列出"
            try await waitDOM("document.querySelector('[data-role=te-where-sessions] .te-muted')?.textContent.includes('\(omittedNotice)')")
            images.append(try await image("where-other-sessions"))
        case "usage-kept", "usage-unbound-name":
            if area == "usage-kept" {
                try await waitDOM("document.querySelectorAll('.te-quota-home-row').length === 4")
                images.append(try await image("quota-kept", scale: 2))
            }
            try await press("key-page-usage")
            try await waitDOM("document.querySelectorAll('.te-local-caption').length === 1")
            if area == "usage-kept" {
                try await waitDOM("document.querySelectorAll('.te-usage-row.stale').length === 3")
            } else {
                try await waitDOM("!!document.querySelector('[data-role=te-usage-unbound]')")
            }
            images.append(try await image(area, scale: 2))
        case "usage-all-today", "usage-all-7d-record-inside-range", "usage-all-30d-record-before-range":
            let range: CockpitRange = area == "usage-all-today" ? .today : area == "usage-all-7d-record-inside-range" ? .sevenDays : .thirtyDays
            try await press("key-page-usage")
            // The shipped Deck has a range lever and no range keys. As in the app, the coordinator gets the app's range
            // and sends a choice to the page; without it the next shell message puts the page back to 7d.
            coordinator.rangeState = CockpitRangeState()
            coordinator.rangeState?.select(range)
            try await waitDOM("document.querySelector('[data-role=te-usage-chart]')?.dataset.range === '\(range.rawValue)' && document.querySelectorAll('[data-role=te-usage-rows] [role=row]').length === 2")
            try await g1Wait("the range lever at \(range.rawValue)") { mount.lastFrame?.sliderPosition == CockpitRange.allCases.firstIndex(of: range) }
            images.append(try await image("deck-" + area, scale: 2))
        case "usage":
            try await press("key-sub-1")
            try await press("key-page-usage")
            try await waitDOM("document.querySelector('[data-role=te-usage-rows]')?.textContent.includes('Aurora Frontier Research Preview Extended 2026')")
            images.append(try await image(first))
            fixture = try edgeData("usage-unlisted-effort", clock: clock)
            coordinator.refresh()
            let detail = locale == "en-US" ? "H · Unlisted" : "H · 未收录"
            try await waitDOM("""
            (() => {
              const rows = Array.from(document.querySelectorAll('[data-role=te-usage-rows] .te-usage-row'));
              return ['Nova', 'Aurora Frontier Research Preview Extended 2026'].every((title, index) => {
                const row = rows.find(row => row.querySelector('.te-name')?.textContent === title);
                const name = row?.querySelector('.te-name');
                const marker = row?.querySelector('.te-unlisted');
                const tokens = row?.querySelector('.te-value');
                return marker?.textContent === '\(detail)' && tokens &&
                  (name.scrollWidth > name.clientWidth) === (index === 1) &&
                  marker.scrollWidth <= marker.clientWidth && marker.getBoundingClientRect().right <= tokens.getBoundingClientRect().left;
              });
            })()
            """)
            images.append(try await image("usage-unlisted-effort"))
        case "refill", "refill-long-name":
            try await press("key-sub-1")
            try await waitDOM("document.querySelector('[data-remaining=\"7\"] .te-bar .lit') !== null")
            // Hold the real one-second display while the bar settles and the window is photographed.
            _ = try await web.callAsyncJavaScript("""
                const animate = Element.prototype.animate;
                Element.prototype.animate = function (frames, options) {
                  const animation = animate.call(this, frames, options);
                  if (this.matches('.te-dot') && options.duration === 1000) animation.pause();
                  return animation;
                };
                return true;
                """, arguments: [:], in: nil, contentWorld: .page)
            fixture = try reviewFixture(area == "refill" ? "refilled" : "refilled-long-name", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('.te-dot svg text[y=\"56\"]')?.textContent === 'FULL'")
            if area == "refill-long-name" {
                try await waitDOM("document.querySelector('.te-dot svg text.name')?.textContent === 'GitHub Copilot'")
            }
            // At 2x the display's 1.33 pt and 0.86 pt dots can be read.
            images.append(try await image("deck-" + area, scale: 2))
        case let name where name.contains("-unconfirmed-"):
            let scenes = try JSONDecoder().decode([String: EdgeUnconfirmedScene].self, from: edgeOutput(["unconfirmed-scenes"]))
            let scene = try XCTUnwrap(scenes[name], name)
            for key in scene.keys { try await press(key) }
            try await waitDOM(scene.shown)
            images.append(try await image(name, scale: 2))
        case "range":
            try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')")
            let lever = try XCTUnwrap(mount.input.parts["range-lever"])
            let ranges = try XCTUnwrap(coordinator.rangeState)
            func photograph(_ name: String) async throws {
                for scale in [1, 2] {
                    images.append(try await image("deck-range-\(name)-\(scale)x", scale: CGFloat(scale)))
                }
            }
            func select(_ range: CockpitRange, position: Int) async throws {
                ranges.select(range)
                try await g1Wait("range \(range.rawValue)") {
                    mount.input.canUse(lever) && mount.lastFrame?.sliderPosition == position && !deck.engineBusy
                }
            }
            try await select(.sevenDays, position: 1)
            try await photograph("week")
            // A held pointer travels half a pitch. Keep the committed word bold.
            mount.input.lever.reduceMotion = false
            let centre = CGPoint(x: lever.bounds.midX, y: lever.bounds.midY)
            mount.input.begin(lever, at: centre)
            mount.input.move(lever, to: CGPoint(x: centre.x + 40, y: centre.y))
            XCTAssertEqual(mount.input.lever.position, 1.5)
            XCTAssertEqual(mount.lastFrame?.sliderPosition, 1)
            try await photograph("drag")
            mount.input.cancel(.lostCapture)
            mount.input.lever.reduceMotion = true
            try await select(.today, position: 0)
            mount.controls.paintRangePreview(500, lever: 0, reduceMotion: true)
            try await photograph("today")
            try await select(.thirtyDays, position: 2)
            mount.controls.paintRangePreview(500, lever: 2, reduceMotion: true)
            try await photograph("month")
            mount.controls.paintRangePreview(nil, lever: 2, reduceMotion: true)
            XCTAssertTrue(window.makeFirstResponder(lever))
            let right = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                characters: "\u{F703}", charactersIgnoringModifiers: "\u{F703}", isARepeat: false, keyCode: 124))
            XCTAssertTrue(mount.routeKey(right))
            XCTAssertEqual(mount.input.focusRing, "range-lever")
            try await photograph("focus")
            let appearance = owner.appearance
            coordinator.updateAppearance(.init(theme: appearance.theme, locale: appearance.locale, profile: .full,
                reduceMotion: true, size: .percent100, skin: appearance.skin, teContrast: true))
            XCTAssertTrue(mount.metal.increaseContrast)
            try await photograph("contrast")
        case "key-press":
            let key = try XCTUnwrap(mount.input.parts[TEKeyTravel.pilot])
            let point = CGPoint(x: key.bounds.midX, y: key.bounds.midY)
            let shell = mount.metal
            let send = try XCTUnwrap(mount.onInput)
            let systemClock = shell.animator.clock
            // A hosted display can put a drawable on screen without reporting a
            // presentation time. Check the cast on the live window in that case.
            // The reference is only a light measurement, never a saved picture.
            let scale = window.backingScaleFactor
            let box = key.convert(key.bounds, to: nil)
            let rect = key.part.rect
            let origin = try XCTUnwrap(shell.scene.uniforms["uOrigin"])
            let count = Int(32 * scale)
            let reference = try TEShellRenderer(device: shell.device)
            // Two points below the cap, outside the well and inside the cast.
            let strip = 2
            func shadowOnScreen() async throws -> Double {
                let image = NSBitmapImageRep(cgImage: try await captureSingleWindow(window, scale: scale))
                let left = Int((box.midX - 16) * scale)
                let y = Int((window.frame.height - box.minY + CGFloat(strip)) * scale)
                var sum = 0.0
                for x in left..<(left + count) {
                    let color = try XCTUnwrap(image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
                    sum += Double(color.greenComponent) * 255
                }
                return sum / Double(count)
            }
            func shadowInShell() throws -> Double {
                let image = try reference.render(shell.scene, dpr: Double(scale), frame: shell.frameState,
                                                layout: mount.surface, lamp: shell.light.drawn)
                let left = Int((origin[0] + rect.x + rect.w / 2 - 16) * Double(scale))
                let y = Int((origin[1] + rect.y + rect.h + Double(strip)) * Double(scale))
                return (left..<(left + count)).reduce(0.0) { $0 + Double(image.pixel($1, y).g) } / Double(count)
            }
            defer {
                mount.onInput = send
                shell.animator.clock = systemClock
            }
            try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')")
            for page in ["quota", "usage"] {
                try await g1Wait("Usage ready on \(page)") { mount.input.canUse(key) && !deck.engineBusy }
                let lamp = page == "quota" ? "off" : "orange"
                let label = locale == "en-US" ? "Usage" : "用量"
                let legend = try XCTUnwrap(mount.controls.legends.first { $0.partId == key.id })
                XCTAssertEqual(legend.text, label)
                XCTAssertEqual(legend.icon, "usage")
                var rest = try await image("usage-rest-\(page)", scale: 2)
                rest["usageLamp"] = mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }?.state.rawValue
                let resting = shell.frameState.pressDepth[key.id] ?? 0
                XCTAssertEqual(resting, 0)
                rest["keyDepth"] = resting
                images.append(rest)
                let restCast = try shadowInShell()
                let restLight = try await shadowOnScreen()
                var heldLight: Double?
                let clock = TEManualClock(startMs: systemClock.nowMs)
                shell.animator.clock = clock
                // The page key commits on down. Hold delivery to the page for this
                // sequence so its lamp cannot change before the window is photographed.
                var commit: (() -> Void)?
                mount.onInput = { event in
                    if case .commit = event.event { commit = { send(event) } }
                    else { send(event) }
                }
                func photograph(_ state: String, after ms: Double, depth: Double) async throws {
                    let before = shell.presentation?.time ?? 0
                    let draws = shell.drawCount
                    clock.advance(ms)
                    shell.sampleFrame()
                    let sampled = shell.frameState.pressDepth[key.id] ?? 0
                    XCTAssertEqual(sampled, depth, accuracy: 0.000001, "Usage \(state) on \(page)")
                    // A frozen clock supplies no later change to wake a paused MTKView.
                    if shell.redraw.isOwed { shell.draw() }
                    CATransaction.flush()
                    // The manual clock stays here through the wait and the photograph.
                    // On the return, use both live endpoints to account for the display's
                    // colour conversion. The shader blends the two receiver images by cast.
                    let change: Double
                    if let heldLight {
                        change = (heldLight - restLight) * (1 - Double(TEKeyTravel.pose(sampled).cast))
                    } else {
                        change = try shadowInShell() - restCast
                    }
                    try await g1Wait("Usage \(state) presented on \(page), sampled \(sampled), draws before \(draws)") {
                        guard shell.drawCount > draws,
                              abs((shell.frameState.pressDepth[key.id] ?? 0) - depth) < 0.000001,
                              abs(shell.submittedKeyDepth - depth) < 0.000001 else { return false }
                        if let shown = shell.presentation, shown.time > before {
                            return abs(shown.keyDepth - depth) < 0.000001
                        }
                        // A retry clears isOwed on submission. The window can show the
                        // requested frame before or after that flag changes.
                        guard let light = try? await shadowOnScreen() else { return false }
                        return (depth == 0 || change > 2) && abs((light - restLight) - change) <= 1
                    }
                    let current = mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }
                    XCTAssertEqual(current?.state.rawValue, lamp)
                    var shot = try await capture.capture(window, scenario: "usage-\(state)-\(page)-\(suffix)",
                                                         locale: locale, scale: 2, activate: false)
                    XCTAssertEqual(shell.submittedKeyDepth, depth, accuracy: 0.000001, "Usage \(state) through capture")
                    shot["teFinish"] = rest["teFinish"]
                    shot["keyDepth"] = shell.submittedKeyDepth
                    shot["usageLamp"] = current?.state.rawValue
                    images.append(shot)
                }
                mount.input.begin(key, at: point)
                XCTAssertEqual(mount.input.keys.heldControl, key.id)
                try await photograph("half-down", after: 29, depth: 0.5)
                try await photograph("held", after: 29, depth: 1)
                heldLight = try await shadowOnScreen()
                mount.input.end(key, at: point)
                try await photograph("half-up", after: 25, depth: 0.3247183)
                try await photograph("released", after: 21, depth: 0)
                shell.animator.clock = systemClock
                mount.onInput = send
                let deliver = try XCTUnwrap(commit)
                deliver()
                try await waitDOM("!!document.querySelector('[data-role=te-usage-rows]')")
                try await g1Wait("Usage lit") {
                    mount.lastFrame?.lamps.first { $0.partId == key.id + "-lamp" }?.state == .orange
                }
            }
        case "tour-step4":
            func tourPicture(_ name: String, in host: NSWindow? = nil) async throws {
                do {
                    images.append(try await image(name, hullCovered: true, scale: 2, in: host))
                } catch {
                    // Includes native lamp settling, WindowServer visibility and ScreenCaptureKit.
                    await reportTourFailure(name, error)
                    throw error
                }
            }
            // As in the Models scenes, send trusted keys to the WebKit view on the glass.
            func glassKey(_ code: UInt16, _ characters: String) throws {
                let host = try XCTUnwrap(web.window)
                for type in [NSEvent.EventType.keyDown, .keyUp] {
                    let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: host.windowNumber, context: nil,
                        characters: characters, charactersIgnoringModifiers: characters,
                        isARepeat: false, keyCode: code))
                    if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
                }
            }

            let guide = "document.querySelector('.te-tour')"
            XCTAssertTrue(window.makeFirstResponder(web))
            try await waitDOM("\(guide)?.dataset.step === '1'")
            _ = try await web.evaluateJavaScript("""
                (() => {
                    const events = window.tourCaptureEvents = [];
                    const record = reason => {
                        const el = document.activeElement;
                        events.push([reason, document.querySelector('.te-tour')?.dataset.step,
                            el?.dataset.tour ?? el?.dataset.role ?? el?.tagName, document.hasFocus()]);
                        if (events.length > 24) events.shift();
                    };
                    for (const type of ['focus', 'blur', 'focusin', 'focusout', 'visibilitychange']) {
                        window.addEventListener(type, () => record(type), true);
                    }
                    const screen = document.querySelector('.te-screen');
                    new MutationObserver(changes => {
                        if (changes.some(c => c.target.matches('.te-screen, .te-tour'))) record('tour replaced');
                    }).observe(screen, { childList: true, subtree: true });
                    record('step 1');
                })()
                """)
            /// From a tour that stands at step 1.
            func walkToStep4() async throws {
                for step in 2...4 {
                    try glassKey(124, "\u{F703}")
                    try await waitDOM("\(guide)?.dataset.step === '\(step)'")
                }
                try await waitForDeck("native Deck tour step 4", seconds: 5) { mount.lastFrame?.tour?.step == 4 }
            }
            try await walkToStep4()
            let language = locale == "en-US" ? "en" : "zh-CN"
            try await waitDOM("document.documentElement.lang === '\(language)'")
            // The native tour shade deliberately dims the hull, including its lamps.
            try await tourPicture("tour-step4-2x")

            if locale == "zh-CN" {
                // The bridge's key flag alone cannot make WebKit match :focus. Keep the original Deck
                // visible to the bridge and host its intact view hierarchy in a key window for this picture.
                let content = try XCTUnwrap(window.contentView)
                let keyWindow = TourCaptureWindow(contentRect: window.frame, styleMask: .borderless,
                                                  backing: .buffered, defer: false)
                keyWindow.isReleasedWhenClosed = false
                keyWindow.appearance = window.appearance
                keyWindow.isOpaque = false
                keyWindow.backgroundColor = .clear
                keyWindow.hasShadow = false
                keyWindow.level = window.level
                window.makeFirstResponder(nil)
                window.contentView = nil
                defer {
                    keyWindow.makeFirstResponder(nil)
                    keyWindow.contentView = nil
                    window.contentView = content
                    keyWindow.close()
                }
                // Outside a window the page is hidden, and a hidden Deck closes its tour. See that close
                // before the move, so that it cannot arrive late and take a step or the focus back.
                try await waitDOM("document.visibilityState === 'hidden' && !\(guide)")
                keyWindow.contentView = content
                keyWindow.orderFrontRegardless()
                XCTAssertTrue(keyWindow.makeFirstResponder(web))
                XCTAssertTrue(web.window === keyWindow)
                try await waitForDeck("tour glass in the key window", seconds: 20) {
                    keyWindow.occlusionState.contains(.visible) && !web.isHiddenOrHasHiddenAncestor &&
                        (keyWindow.firstResponder as? NSView)?.isDescendant(of: web) == true
                }
                // Shown again, the tour opens at its first step. Walk it to the fourth in this window.
                try await waitDOM("""
                    document.visibilityState === 'visible' && document.hasFocus() &&
                    document.querySelector('.te-deck')?.dataset.active === 'true' && \(guide)?.dataset.step === '1'
                    """)
                try await waitForDeck("native Deck tour reopened", seconds: 5) { mount.lastFrame?.tour?.step == 1 }
                try await walkToStep4()
                try await waitDOM("""
                    document.hasFocus() && document.querySelector('.te-deck')?.dataset.active === 'true' &&
                    \(guide)?.dataset.step === '4' && \(guide).querySelector('[data-tour=next]')?.getClientRects().length > 0
                    """)
                let next = "document.querySelector('.te-tour [data-tour=next]')"
                // Follow the tour's own Tab order from the live focus. The tape can have extra stops.
                // Wait for each move before sending another key, within one deadline for the whole walk.
                let send = try XCTUnwrap(mount.onInput)
                var tabs = 0
                try await waitForDeck("tour Tab order to Chinese Next", seconds: 20) {
                    guard let frame = mount.lastFrame, frame.tour?.step == 4 else { return false }
                    let action = (try? await web.evaluateJavaScript("""
                        (() => {
                            const deck = document.querySelector('.te-deck');
                            const active = document.activeElement;
                            if (!document.hasFocus() || deck?.dataset.active !== 'true' || \(guide)?.dataset.step !== '4') return 'wait';
                            if (active && active === \(next) && deck.hasAttribute('data-kbd-nav')) return 'next';
                            if (active === window.tourBeforeTab) return 'wait';
                            window.tourBeforeTab = active;
                            window.tourCaptureEvents.push(['hardware Tab', active?.dataset.tour ?? active?.dataset.role ?? active?.tagName]);
                            return 'tab';
                        })()
                        """)) as? String
                    if action == "next" { return true }
                    if action == "tab", tabs < 20 {
                        tabs += 1
                        send(.init(context: frame.context, viewRevision: frame.viewRevision,
                                   event: .key(.init(key: "Tab", code: "Tab", modifiers: [], isRepeat: false))))
                    }
                    return false
                }
                try await waitDOM("""
                    document.activeElement === \(next) &&
                    document.querySelector('.te-deck').hasAttribute('data-kbd-nav') &&
                    \(next).textContent.includes('下一步') &&
                    getComputedStyle(\(next)).outlineStyle === 'solid' &&
                    parseFloat(getComputedStyle(\(next)).outlineWidth) > 0
                    """)
                try await tourPicture("tour-step4-next-focus-2x", in: keyWindow)
            }
        #if MODELPLAN_TEST_ONLY_SPI
        case "comparison-end":
            let knob = try XCTUnwrap(mount.input.parts["knob"])
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            let higher = CGPoint(x: center.x, y: center.y - 26)
            let selected = "document.querySelector('[data-role=te-model-key][aria-pressed=true]')"
            let values = "document.querySelectorAll('.te-lower [data-role=comparison-value]').length"
            let quota = """
                \(values) === 0 && !!document.querySelector('.te-lower .te-quota-conclusion') &&
                !!document.querySelector('.te-lower [data-role=quota-tape]')
                """
            try await waitDOM(quota + " && !!" + selected)
            let title = try await web.evaluateJavaScript(selected + ".title") as? String
            let model = try XCTUnwrap(title)

            func turn(back: Bool) async throws {
                try await g1Wait("High ready for a turn") {
                    mount.lastFrame?.currentTier == .h && mount.lastFrame?.previewTier == nil &&
                    mount.input.canUse(knob) && mount.input.knob.shown == .high && !deck.engineBusy
                }
                // Direct input bypasses the window's mouse dispatch. Move focus before holding
                // the cap so the first preview's focus request cannot cancel the drag.
                XCTAssertTrue(window.makeFirstResponder(knob))
                mount.input.begin(knob, at: center)
                mount.input.move(knob, to: higher)
                try await g1Wait("Extra high comparison") { mount.lastFrame?.previewTier == .xh }
                XCTAssertTrue(mount.input.knob.dragging, "The XH frame must leave the drag held")
                if back { mount.input.move(knob, to: center) }
                XCTAssertEqual(mount.input.knob.shown, back ? .high : .xhigh, "Tier before release")
                mount.input.end(knob, at: back ? center : higher)
                XCTAssertTrue(mount.input.knob.previewActive, "The knob must keep the preview on release")
                try await g1Wait("released comparison on \(back ? "H" : "XH") for \(suffix)") {
                    mount.lastFrame?.previewTier == (back ? .h : .xh) && mount.input.knob.previewActive
                }
            }

            func photograph(_ state: String, otherTier: Bool = false) async throws {
                let comparing = otherTier || state == "resting"
                try await waitDOM(comparing ? "\(values) === 3" : quota)
                let pressed = try await web.evaluateJavaScript(selected + ".title") as? String
                XCTAssertEqual(pressed, model)
                XCTAssertEqual(mount.lastFrame?.currentTier, .h)
                XCTAssertEqual(mount.input.knob.shown, otherTier ? .xhigh : .high)
                XCTAssertEqual(mount.input.knob.previewActive, comparing)
                XCTAssertEqual(mount.input.knob.needleAngle, mount.input.knob.params.knob.angle(of: otherTier ? .xhigh : .high),
                               accuracy: 0.01)
                XCTAssertTrue(mount.lastFrame?.lamps.contains { $0.partId == "key-model-1-lamp" && $0.state == .orange } == true)
                images.append(try await image("deck-comparison-" + state))
            }

            try await turn(back: true)
            try await photograph("resting")
            XCTAssertTrue(mount.input.knob.previewActive, "The Deck must be covered before the deadline")
            deck.verificationSetHostVisibility(.init(visible: true, occluded: true, key: false))
            XCTAssertTrue(web.isHidden)
            try await Task.sleep(for: .milliseconds(4200))
            deck.verificationSetHostVisibility(.init(visible: true, occluded: false, key: true))
            try await g1Wait("uncovered Quota") {
                mount.input.canUse(knob) && mount.lastFrame?.previewTier == nil
            }
            try await photograph("after-cover")

            for otherTier in [false, true] {
                try await turn(back: !otherTier)
                try await press("key-alert")
                try await g1Wait("Alerts locks the knob") {
                    mount.lastFrame?.inputLock != nil && !mount.input.knob.enabled
                }
                try await Task.sleep(for: .milliseconds(4200))
                if otherTier {
                    try await waitDOM("!!document.querySelector('[data-role=te-reminder-list]')")
                    XCTAssertEqual(mount.lastFrame?.previewTier, .xh)
                    XCTAssertFalse(mount.input.knob.enabled)
                    XCTAssertEqual(mount.input.knob.shown, .xhigh)
                    let angle = mount.input.knob.params.knob.angle(of: .xhigh)
                    XCTAssertEqual(mount.input.knob.needleAngle, angle, accuracy: 0.01)
                    XCTAssertEqual(try XCTUnwrap(mount.metal.displayedKnobAngle), angle, accuracy: 0.01)
                    XCTAssertEqual(mount.metal.frameState.lamps["tier-lamp-xh"]?.core, .white)
                    try await waitDOM("document.querySelectorAll('[data-role=te-dot] svg.preview rect.on').length === 4")
                    images.append(try await image("deck-comparison-other-tier-alerts-open"))
                }
                try await press("key-alert")
                try await g1Wait("Alerts closed") {
                    mount.lastFrame?.inputLock == nil && mount.input.canUse(knob) &&
                    mount.lastFrame?.previewTier == (otherTier ? .xh : nil)
                }
                try await photograph(otherTier ? "other-tier-after-alerts" : "after-alerts", otherTier: otherTier)
            }
        #endif
        case "deck":
            let tools = try JSONDecoder().decode(EdgeDeckTools.self, from: edgeOutput(["deck-tools"]))
            let screen = "document.querySelector('[data-role=te-screen]')"
            try await waitDOM("!!\(screen)?.querySelector('[data-role=quota-value]')")
            if locale == "en-US" { try checkPageAndModelLampReader(mount) }
            images.append(try await image("deck-quota-overview"))
            try await press("key-sub-2")
            try await waitDOM("\(screen)?.querySelector('.te-screen-title')?.textContent.includes('\(tools.second)')")
            images.append(try await image("deck-quota-single"))
            try await press("key-all")
            try await press("key-page-usage")
            try await waitDOM("document.querySelector('[data-role=te-usage-rows]')?.textContent.includes('\(tools.second)')")
            images.append(try await image("deck-usage"))
            try await press("key-page-where")
            try await waitDOM("document.querySelector('[data-role=te-where-sessions]')?.textContent.includes('Session 1')")
            images.append(try await image("deck-where"))
            try await press("key-page-models")
            try await waitDOM("!!\(screen)?.querySelector('[data-role=te-effort-map]')")
            images.append(try await image("deck-models"))
            try await press("key-page-quota")
            try await waitDOM("!!\(screen)?.querySelector('[data-role=quota-value]')")
            try await edgeLampsSettled(window, mount, web, scenario: "before deck-keyboard-help-\(suffix)")
            let help = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .shift,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                characters: "?", charactersIgnoringModifiers: "/", isARepeat: false, keyCode: 44))
            XCTAssertTrue(mount.routeKey(help), "The Deck accepted the key that opens the keyboard help")
            try await waitDOM("!!document.querySelector('dialog[open]')")
            images.append(try await image("deck-keyboard-help", hullCovered: true))
        case "after-remove":
            // #3621: two tools had local history and the fixture's second tool was removed. No page names it.
            let tools = try JSONDecoder().decode(EdgeDeckTools.self, from: edgeOutput(["deck-tools"]))
            let gone = "!document.querySelector('[data-role=te-deck]').textContent.includes('\(tools.second)')"
            try await press("key-page-usage")
            try await waitDOM("document.querySelectorAll('[data-role=te-usage-rows] .te-usage-row').length === 1 && \(gone)")
            images.append(try await image("after-remove-usage"))
            try await press("key-page-where")
            try await waitDOM("document.querySelector('[data-role=te-where-sessions]')?.textContent.includes('Session 1') && \(gone)")
            images.append(try await image("after-remove-where"))
            try await press("key-page-models")
            try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=te-effort-map]') && \(gone)")
            images.append(try await image("after-remove-models"))
        case "deck-light":
            try await waitDOM("!!document.querySelector('[data-role=te-screen]')?.querySelector('[data-role=quota-value]')")
            // Taken out without a flight; then with motion, which the light needs, and a steady run lamp: only the light draws.
            let top = window.frame.maxY
            deck.setAttached(false)
            owner.appearance = .init(theme: dark ? .night : .day, locale: .en, profile: .full, reduceMotion: false,
                                     size: .percent100, skin: dark ? .teBlack : .teSilver, teSteadyLamp: true)
            coordinator.updateAppearance(owner.appearance)
            let screen = try XCTUnwrap(window.screen), usable = screen.visibleFrame, size = window.frame.size
            let left = usable.minX.rounded(.up), right = (usable.maxX - size.width).rounded(.down), middle = ((left + right) / 2).rounded()
            // The icon stands at the other side (for "low" straight above), so the Deck is a full display away from its opening place.
            let places: [(name: String, opening: CGFloat, origin: CGPoint)] = [
                ("deck-light-far-left", right, CGPoint(x: left, y: top - size.height)),
                ("deck-light-far-right", left, CGPoint(x: right, y: top - size.height)),
                ("deck-light-low", middle, CGPoint(x: middle, y: usable.minY.rounded(.up))),
            ]
            for place in places {
                let draws = mount.metal.drawCount
                icon = CGRect(x: place.opening + size.width / 2 - 12, y: usable.maxY, width: 24, height: max(1, screen.frame.maxY - usable.maxY))
                window.setFrameOrigin(place.origin)
                deck.fitToDropDisplay(window)
                XCTAssertEqual(window.frame.origin, place.origin, "\(place.name): the Deck stands where the picture says")
                try await g1Wait("the light of \(place.name)") { mount.metal.drawCount > draws }
                try await Task.sleep(for: .milliseconds(600)) // its way takes 300 ms
                images.append(try await image(place.name))
            }
        case "models-nine":
            let chart = "document.querySelector('[data-role=te-effort-map]')"
            let compare = "document.querySelector('[data-role=te-model-comparison]')"
            let usedCount = "document.querySelectorAll('.used-model, [data-role=te-selected-used-point]').length"
            let ringCount = "document.querySelectorAll('.unused-model').length"
            @MainActor func js(_ script: String) async throws {
                _ = try await web.callAsyncJavaScript(script + "; return true", arguments: [:], in: nil, contentWorld: .page)
            }
            // WebKit requires a trusted key event for the controls on the glass.
            @MainActor func pressOnGlass(_ selector: String) async throws {
                window.makeFirstResponder(web)
                try await js("document.querySelector('\(selector)').focus()")
                for type in [NSEvent.EventType.keyDown, .keyUp] {
                    let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                        characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
                    if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
                }
            }
            // #3008: this scene runs against main's Models page and the entry view of #2855 (#2098). A wait that differs takes
            // the value of the view the page drew; only the entry view has a verdict. Drop the old values once #2855 is on main.
            let entry = "!!document.querySelector('[data-role=te-verdict]')"
            try await press("key-page-models")
            try await waitDOM("\(usedCount) === (\(entry) ? 9 : 8) && \(ringCount) === 0")
            images.append(try await image("deck-models-nine-used"))
            try await press("key-model-more")
            try await waitDOM("!!document.querySelector('[data-act=\"extra:5\"]')")
            images.append(try await image("deck-models-overflow"))
            try await pressOnGlass("[data-act=\"extra:5\"]")
            try await waitDOM("\(chart)?.querySelector(\(entry) ? 'g.lit .model-name' : 'g.focus .model-name')?.textContent.includes('Model 9')")
            images.append(try await image("deck-models-ninth-selected"))
            // Supply the display-only appearance flag to the synthetic page, without editing Settings.
            let allModels = CockpitAppearance(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                profile: .full, reduceMotion: true, showAllModels: true, size: .percent100, skin: dark ? .teBlack : .teSilver)
            coordinator.updateAppearance(allModels)
            try await waitDOM("\(usedCount) === 9 && \(ringCount) === 6 && !!document.querySelector('[data-model-id=comparison-14]')")
            images.append(try await image("deck-models-show-all"))
            coordinator.updateAppearance(owner.appearance)
            // The entry view keeps one ring: the stronger model that its answers name.
            try await waitDOM("\(ringCount) === (\(entry) ? 1 : 0)")
            try await press("key-model-1")
            fixture = try edgeData("models-five", clock: clock)
            coordinator.refresh()
            try await waitDOM("\(usedCount) === 5 && \(ringCount) === 3")
            images.append(try await image("deck-models-five-used-rings"))
            let knob = try XCTUnwrap(mount.input.parts["knob"])
            for tier in ["H", "XH", "MAX"] {
                try await g1Wait("knob ready") { mount.input.canUse(knob) && !deck.engineBusy }
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                try await waitDOM("document.querySelector('.te-compare-head .te-badge')?.textContent.includes('\(tier)')")
            }
            if locale == "en-US" {
                try await waitDOM("document.querySelector('.te-compare-head small')?.textContent === 'compare only, nothing changes'")
            }
            images.append(try await image("deck-models-preview-max"))
            let used = "document.querySelector('[data-role=te-model-point]:has(.used-model)')"
            let ring = "document.querySelector('[data-role=te-model-point]:has(.unused-model)')"
            try await js("\(used).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))")
            try await waitDOM("!!\(compare) && !\(compare).querySelector('.te-compare-unused') && document.querySelectorAll('[data-role=comparison-now]').length === 3")
            images.append(try await image("deck-models-compare-hover-preview"))
            try await js("\(used).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))")
            try await waitDOM("!\(compare) && document.querySelector('.te-compare-head .te-badge')?.textContent.includes('MAX')")
            try await press("key-model-1")
            try await js("\(used).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))")
            try await waitDOM("!!\(compare)")
            images.append(try await image("deck-models-compare-hover"))
            try await js("\(used).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })); \(ring).focus()")
            try await waitDOM("!!\(compare)?.querySelector('.te-compare-unused')")
            images.append(try await image("deck-models-compare-ring-focus"))
            try await js("\(ring).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))")
            try await waitDOM("!!\(chart)?.querySelector('[data-role=te-selected-model-ring]')")
            images.append(try await image("deck-models-ring-selected"))
            try await press("key-model-1")
            try await press("key-page-models")
            try await waitDOM("\(chart)?.dataset.view === 'wireframe'")
            images.append(try await image("deck-models-3d"))
            try await press("key-page-models")
            fixture = try edgeData("models-capped", clock: clock)
            coordinator.refresh()
            try await waitDOM("\(usedCount) === 5 && \(ringCount) === 0")
            images.append(try await image("deck-models-capped"))
            fixture = try edgeData("models-close", clock: clock)
            coordinator.refresh()
            try await waitDOM("\(usedCount) === 5 && \(ringCount) === 3")
            let peer = "document.querySelector('[data-role=te-model-point][data-model-id=comparison-1]')"
            try await waitDOM("!!\(peer) && !!\(chart)?.querySelector(\(entry) ? 'g.lit .model-name' : 'g.focus .model-name')")
            try await js("\(peer).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))")
            let close = locale == "en-US" ? "Similar" : "接近"
            try await waitDOM("\(compare)?.textContent.includes('Model 2') && document.querySelector('[data-role=comparison-value]')?.textContent === '\(close)'")
            if !dark { images.append(try await image("deck-models-compare-close")) }
            fixture = try edgeData("models-unlisted", clock: clock)
            coordinator.refresh()
            try await waitDOM("!!document.querySelector('[data-role=te-model-key][title=Aurora]')")
            try await press("key-model-1")
            try await waitDOM("\(chart)?.getAttribute('aria-label').includes('Experimental Deep Reasoning 6.2')")
            images.append(try await image("deck-models-long-name"))
            try await press("key-model-2")
            try await waitDOM("document.querySelector('.te-lower .te-unlisted') !== null && document.querySelector('.te-dot text.note') !== null")
            images.append(try await image("deck-models-unlisted"))
            try await press("key-model-more")
            try await waitDOM("Array.from(document.querySelectorAll('[data-act^=\"extra:\"] .te-unlisted')).length === 1")
            images.append(try await image("deck-models-unlisted-more"))
            try await press("key-model-more")
            fixture = try edgeData("models-key-break", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-role=te-model-key][data-act=model2]')?.title === 'Aurora Frontier Research Preview Extended 2026'")
            try await press("key-model-3")
            let unlistedMarker = locale == "en-US" ? "· Unlisted" : "· 未收录"
            try await waitDOM("""
            (() => {
              const dot = document.querySelector('.te-dot');
              const caption = dot?.querySelector('text.name');
              return caption?.textContent.endsWith('…') && caption.getComputedTextLength() <= 58 &&
                dot.querySelector('text.note')?.textContent === '\(unlistedMarker)' && !dot.querySelector('circle.on');
            })()
            """)
            images.append(try await image("deck-models-unlisted-long"))
            try await press("key-model-2")
            try await waitDOM("""
            (() => {
              const keys = document.querySelectorAll('[data-role=te-model-key]');
              return keys[1]?.getAttribute('aria-pressed') === 'true' &&
                [['GLM-5.3-Flash', 'GLM-5.3', 'Flash', ''], ['Nova 4 Max', 'Nova', '4 Max', 'H']].every(([title, ...words], index) => {
                  const parts = keys[index].querySelectorAll('.te-model-window > span:first-child, .te-model-bottom > *');
                  return keys[index].title === title && parts.length === 3 && words.every((word, i) =>
                    parts[i].textContent === word && parts[i].scrollWidth <= parts[i].clientWidth) &&
                    parts[1].getBoundingClientRect().right <= parts[2].getBoundingClientRect().left;
                });
            })()
            """)
            images.append(try await image("deck-models-key-break"))
            fixture = try edgeData("models-provisional", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-role=te-model-key][title=\"Model 1\"]') !== null")
            try await press("key-model-1")
            let provisional = locale == "en-US" ? "provisional" : "暂定"
            // The entry view compares from MAX here and draws no "provisional": its plate and verdict are the value.
            let costMore = locale == "en-US" ? "Stronger ones all cost more" : "更强的都更贵"
            let vs = locale == "en-US" ? "vs " : "比 "
            let verdict = "document.querySelector('[data-role=te-verdict]')?.textContent"
            let plate = "document.querySelector('[data-role=te-base]')?.textContent"
            try await waitDOM("\(entry) ? \(verdict) === '\(costMore)' && \(plate) === '\(vs)Model 1 MAX' : document.querySelector('.te-comparison')?.textContent.includes('\(provisional)')")
            images.append(try await image("deck-models-provisional"))
            fixture = try edgeData("models-recommended", clock: clock)
            coordinator.refresh()
            let recommended = locale == "en-US" ? "Recommended" : "推荐"
            try await waitDOM("\(entry) ? \(verdict) === '\(costMore)' && \(plate) === '\(vs)Model 1 ★M' : document.querySelector('[data-role=comparison-now]')?.textContent.includes('\(recommended)') && document.querySelector('[data-role=comparison-value]')?.textContent === '±0%'")
            images.append(try await image("deck-models-recommended"))
            fixture = try edgeData("models-empty-range", clock: clock)
            coordinator.refresh()
            let empty = locale == "en-US" ? "No models used in this range" : "这段时间没有模型记录"
            try await waitDOM("\(chart)?.textContent === '\(empty)'")
            images.append(try await image("deck-models-empty-range"))
            fixture = try edgeData("models-unscored-range", clock: clock)
            coordinator.refresh()
            let unscored = locale == "en-US" ? "No published tiers for models used in this range" : "这段时间用过的模型没有公开的档位数据"
            try await waitDOM("\(chart)?.textContent === '\(unscored)'")
            images.append(try await image("deck-models-unscored-range"))
            fixture = try edgeData("models-no-chart", clock: clock)
            coordinator.refresh()
            let noChart = locale == "en-US" ? "No chart data for these tiers" : "这些档位没有图表数据"
            try await waitDOM("\(chart)?.textContent === '\(noChart)'")
            images.append(try await image("deck-models-no-chart"))
            // #3270: the second tool's history waits for permission. The wait holds both before and after #3217, which
            // changes how that tool's models are drawn: the waiting line, and the answer and point that name one of them.
            fixture = try edgeData("models-mixed", clock: clock)
            coordinator.refresh()
            let named = "[...\(chart)?.querySelectorAll('g.answer title') ?? []].some(title => title.textContent.includes('Model 5'))"
            try await waitDOM("!!document.querySelector('[data-role=te-map-waiting]') && !!document.querySelector('[data-role=te-answer][data-model-id=mixed-5]') && \(named)")
            images.append(try await image("deck-models-mixed-history"))
            fixture = try edgeData("models-two-accounts", clock: clock)
            coordinator.refresh()
            let unknown = "document.querySelector('[data-role=te-model-point][data-model-id=mixed-5]')"
            let legend = locale == "en-US" ? "○ not used" : "○ 没用过"
            try await waitDOM("""
                \(usedCount) === 1 && \(ringCount) === 1 &&
                !!document.querySelector('[data-model-id=mixed-4] .unused-model') &&
                !!\(unknown)?.querySelector('.unknown-model') &&
                document.querySelector('[data-role=te-entry-note]')?.textContent === '\(legend)' &&
                !document.querySelector('[data-role=te-map-waiting]')
                """)
            try await js("\(unknown).focus()")
            try await waitDOM("""
                \(compare)?.querySelector('.te-compare-name')?.textContent === 'Model 5' &&
                !\(compare)?.querySelector('.te-compare-unused')
                """)
            images.append(try await image("deck-models-two-accounts-one-history"))
            for below in [false, true] {
                fixture = try tierFixture(clock: clock, below: below)
                try await press("key-model-1")
                coordinator.refresh()
                let mark = below ? "NONE" : "EXTR"
                // The lit point is read-only. Its High tier costs 3, like Model 3, whose selectable point
                // carries the absolute cost. Both must show the same multiplier against the lit tier.
                let lit = "\(chart)?.querySelector('[data-role=te-lit-model]')"
                let equalCost = "document.querySelector('[data-model-id=comparison-2]')"
                try await waitDOM("""
                    \(plate) === '\(vs)Model 1 ★H' && !document.querySelector('[data-role=te-preview-point]') &&
                    \(lit)?.dataset.cost === '3' && \(lit)?.getAttribute('aria-label')?.includes('×1.0') &&
                    \(equalCost)?.dataset.cost === '3' && \(equalCost)?.getAttribute('aria-label')?.includes('×1.0')
                    """)
                XCTAssertEqual(fixture.details?.effortComparisons?.ladders.first?.current, below ? "none" : "extreme")
                if !below { images.append(try await image("deck-models-outside-tier-entry")) }
                // An outside tier has no physical detent. Start from the native knob's actual
                // position and finish on High, even when the needle rests there at entry.
                try await g1Wait("knob ready") { mount.input.canUse(knob) && !deck.engineBusy }
                let start = mount.input.knob.shown
                let steps = start == .high ? [TEEffortLevel.medium, .high] :
                    TEEffortLevel.allCases.filter { start < .high ? $0 > start && $0 <= .high : $0 < start && $0 >= .high }
                let path = start > .high ? Array(steps.reversed()) : steps
                for tier in path {
                    try await g1Wait("knob ready") { mount.input.canUse(knob) && !deck.engineBusy }
                    let increase = tier > mount.input.knob.shown
                    XCTAssertTrue(increase ? knob.accessibilityPerformIncrement() : knob.accessibilityPerformDecrement())
                    try await waitDOM("document.querySelector('.te-compare-head .te-badge')?.textContent.endsWith('\(tier.code)')")
                }
                try await waitDOM("!!\(chart)?.querySelector('circle.preview') && document.querySelector('[data-role=comparison-now]')?.textContent.includes('\(mark)')")
                if !below {
                    images.append(try await image("deck-models-outside-tier-preview"))
                    try await press("key-page-models")
                    try await waitDOM("\(chart)?.dataset.view === 'wireframe'")
                    images.append(try await image("deck-models-outside-tier-3d"))
                    try await press("key-page-models")
                    try await waitDOM("\(chart)?.dataset.view !== 'wireframe'")
                } else {
                    images.append(try await image("deck-models-below-low-tier-preview"))
                }
            }
            func comparisonTable(_ scene: String, gain: String, columns: Int, reasons: Int) async throws {
                fixture = try edgeData(scene, clock: clock)
                coordinator.refresh()
                try await press("key-model-1")
                let figures = "document.querySelectorAll('.te-entry-figure[data-deciding]')"
                try await waitDOM("""
                    \(plate) === '\(vs)Model 1 ★M' && !document.querySelector('[data-role=te-preview-point]') &&
                    document.querySelectorAll('.te-entry-columns > span').length === \(columns) &&
                    document.querySelector('[data-role=te-answer-gain]')?.textContent === '\(gain)' &&
                    \(figures).length === \(reasons) &&
                    document.querySelectorAll('[data-role=te-answer-why]:not([hidden])').length === \(reasons)
                    """)
            }
            try await comparisonTable("models-combined-reasons", gain: "+100%", columns: 3, reasons: 3)
            images.append(try await image("deck-models-combined-reasons"))
            try await comparisonTable("models-wide-gain", gain: "+200%", columns: 3, reasons: 1)
            images.append(try await image("deck-models-wide-gain"))
            try await comparisonTable("models-no-speed", gain: "+3%", columns: 2, reasons: 2)
            images.append(try await image("deck-models-no-speed"))
            fixture = try edgeData("models-current-high", clock: clock)
            coordinator.refresh()
            try await g1Wait("current H ready for preview") {
                mount.lastFrame?.currentTier?.rawValue == "H" && mount.input.knob.shown == .high &&
                mount.input.canUse(knob) && !deck.engineBusy
            }
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            let marker = locale == "en-US" ? "now H" : "当前 H"
            try await waitDOM("""
                document.querySelector('.te-compare-head .te-badge')?.textContent.endsWith('XH') &&
                document.querySelectorAll('.te-comparison > div').length === 3 &&
                Array.from(document.querySelectorAll('.te-comparison > div')).every(column =>
                    column.querySelector('em')?.textContent === '\(marker)' &&
                    column.querySelector('small')?.textContent.startsWith('\(vs)H · '))
                """)
            images.append(try await image("deck-models-current-h-preview-xh"))
            let sentence = locale == "en-US" ? "No current score. Its usage still counts." : "暂无当前评分，用量照常统计。"
            let missingScore = "document.querySelector('[data-role=te-no-score]')?.textContent === '\(sentence)'"
            fixture = try edgeData("models-unscored-levels", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-act=model0]')?.title === 'Astra 6.2'")
            try await press("key-model-1")
            try await g1Wait("unscored levels ready for preview") {
                mount.lastFrame?.currentTier?.rawValue == "M" && mount.input.knob.shown == .medium &&
                mount.input.canUse(knob) && !deck.engineBusy
            }
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            try await waitDOM("document.querySelector('.te-dial-lamp.preview')?.dataset.level === 'H' && \(missingScore)")
            images.append(try await image("deck-models-unscored-levels-turned"))
            fixture = try edgeData("models-pending", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-act=model0]')?.title === 'Astra 6.2'")
            try await press("key-model-1")
            try await waitDOM(missingScore)
            images.append(try await image("deck-models-pending"))
            if !dark {
                try await press("key-page-models")
                try await waitDOM("\(chart)?.dataset.view === 'wireframe' && document.querySelector('[data-role=te-undrawn] button')?.textContent === 'Astra 6.2'")
                images.append(try await image("deck-models-undrawn-3d"))
                try await press("key-page-models")
                try await waitDOM("\(chart)?.dataset.view === 'ladder'")
            }
            try await pressOnGlass(".te-map-header [data-act=chart-more]")
            let modelsTitle = locale == "en-US" ? "Models" : "模型"
            try await waitDOM("document.querySelector('.te-lower h2')?.textContent === '\(modelsTitle)' && !!document.querySelector('[data-act=\"extra:4\"]')")
            images.append(try await image("deck-models-undrawn-more"))
            try await press("key-model-1")
            try await waitDOM(missingScore)
            // These scenes set the lineage and the earlier score on a publication fixture and give it
            // directly to the bundled Models page inside the live Deck.
            let scoreScene = String(decoding: try edgeOutput(["models-score-scene"]), as: UTF8.self)
            @MainActor func renderScore(_ state: String, fixture: String = "models-pending", threeD: Bool = false) async throws {
                let data = try JSONSerialization.jsonObject(with: edgeOutput([fixture, clock]))
                _ = try await web.callAsyncJavaScript(scoreScene, arguments: [
                    "data": data, "state": state, "locale": locale == "en-US" ? "en" : "zh-CN",
                    "now": now.timeIntervalSince1970 * 1000, "threeD": threeD
                ], in: nil, contentWorld: .page)
            }
            let noLevel = locale == "en-US" ? "Cost, speed, effort level and the former recommendation were not published." : "未公布成本、速度、档位和当时的推荐档。"
            let newer = "document.querySelector('.te-lower button[data-act^=\"chart-model:\"]')?.textContent === 'Astra 6.3'"
            let earlierScore = "!!document.querySelector('.te-earlier-scores [stroke-dasharray]') && document.querySelector('.te-lower').textContent.includes('2026-10-01')"
            try await renderScore("successor")
            try await waitDOM(newer)
            images.append(try await image("deck-models-successor"))
            try await renderScore("earlier-score")
            try await waitDOM(earlierScore)
            images.append(try await image("deck-models-earlier-score"))
            try await renderScore("earlier-score-successor")
            try await waitDOM("\(earlierScore) && \(newer) && document.querySelector('.te-lower').textContent.includes('\(noLevel)')")
            images.append(try await image("deck-models-earlier-score-successor"))
            let overflow = """
                ((row, total) => {
                  if (!row) return false;
                  const visible = row.querySelectorAll('span:not([hidden])').length;
                  const more = row.querySelector('[data-act=chart-more]');
                  return visible > 0 && visible < total && !more.hidden &&
                    more.textContent === '+' + (total - visible) && row.scrollWidth <= row.clientWidth;
                })
                """
            let many = "document.querySelector('.te-earlier-scores')"
            let undrawn = "document.querySelector('[data-role=te-undrawn]')"
            fixture = try edgeData("models-earlier-scores-many", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-act=model1]')?.title === 'Sol 6.1'")
            try await renderScore("earlier-scores-many", fixture: "models-earlier-scores-many")
            try await waitDOM("\(chart)?.dataset.view === 'ladder' && \(undrawn)?.textContent.includes('Aurora') && \(overflow)(\(many), 4)")
            images.append(try await image("deck-models-earlier-scores-many"))
            try await renderScore("earlier-scores-many", fixture: "models-earlier-scores-many", threeD: true)
            try await waitDOM("\(chart)?.dataset.view === 'wireframe' && \(undrawn)?.textContent.includes('Aurora') && \(overflow)(\(many), 4)")
            images.append(try await image("deck-models-earlier-scores-many-3d"))
            fixture = try edgeData("models-pending", clock: clock)
            coordinator.refresh()
            try await waitDOM("document.querySelector('[data-act=model1]')?.title === 'Astra 6.3'")
            try await press("key-sub-1")
            try await waitDOM("document.querySelector('[data-role=te-subscription][aria-pressed=true]') !== null")
            try await renderScore("earlier-score-history-offer")
            try await waitDOM("""
                (() => {
                  const offer = document.querySelector('.te-top .te-focused-consent');
                  return !!offer?.querySelector('[data-act=subscriptions]') && !!\(many) &&
                    offer.nextElementSibling === \(many) && offer.parentElement.scrollHeight <= offer.parentElement.clientHeight;
                })()
                """)
            images.append(try await image("deck-models-earlier-score-history-offer"))
            try await renderScore("undrawn-history-offer", fixture: "models-earlier-scores-many")
            try await waitDOM("""
                !!\(undrawn) && !!\(many) && !!document.querySelector('.te-top .te-focused-consent') &&
                \(chart)?.getBoundingClientRect().height === 116 && \(chart)?.getScreenCTM().a === 1
                """)
            images.append(try await image("deck-models-undrawn-history-offer"))
            // The injected page bypasses the Deck's cached HTML. Invalidate both halves before the next live render.
            try await js("delete document.querySelector('.te-top').dataset.html; delete document.querySelector('.te-lower').dataset.html")
            try await press("key-all")
            fixture = try edgeData("models-undrawn-overflow", clock: clock)
            coordinator.refresh()
            try await waitDOM("\(chart)?.dataset.view === 'ladder' && \(overflow)(\(undrawn), 6) && \(missingScore)")
            images.append(try await image("deck-models-undrawn-overflow"))
            try await press("key-page-models")
            try await waitDOM("\(chart)?.dataset.view === 'wireframe' && \(overflow)(\(undrawn), 6) && \(missingScore)")
            images.append(try await image("deck-models-undrawn-overflow-3d"))
            fixture = try edgeData("models-no-speed-unscored", clock: clock)
            coordinator.refresh()
            let noSpeed = locale == "en-US" ? "○ no speed" : "○ 无速度"
            try await waitDOM("""
                \(chart)?.dataset.view === 'wireframe' &&
                document.querySelector('[data-role=te-entry-note]')?.textContent === '\(noSpeed)' &&
                !!document.querySelector('.te-screen-title[data-wrap-legend] .te-map-header > small') &&
                !!document.querySelector('[data-role=te-model-count]') && \(missingScore)
                """)
            images.append(try await image("deck-models-no-speed-unscored-3d"))
        case "models-off-dock":
            try await press("key-page-models")
            let knob = try XCTUnwrap(mount.input.parts["knob"])
            let dot = "document.querySelector('[data-role=te-dot]')"
            let selected = "document.querySelector('[data-role=te-model-key][aria-pressed=true]')"
            let recommended = locale == "en-US" ? "Recommended" : "推荐"
            try await waitDOM("""
                Array.from(document.querySelectorAll('[data-role=te-model-key]'), key => key.title).slice(0, 3)
                    .join(',') === 'Model A,Model B,Model C' &&
                document.querySelector('[data-act=model3]').textContent.endsWith('+1') &&
                \(selected)?.title === 'Model A' && \(dot)?.getAttribute('aria-label')?.endsWith(' M') &&
                document.querySelector('[data-role=te-lit-model] .model-name')?.getAttribute('aria-label') === 'Model A'
                """)
            try await g1Wait("the recommended tier on the knob and the first model key") {
                mount.lastFrame?.currentTier == nil && mount.lastFrame?.recommendedTier?.rawValue == "M" &&
                mount.lastFrame?.legends?.first { $0.partId == "key-model-1" }?.recommended == true
            }
            images.append(try await image("deck-models-off-dock-order"))

            // Turning unfolds the levels. Holding Space returns to the baseline without folding the bars away.
            func space(_ type: NSEvent.EventType) throws {
                let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    characters: " ", charactersIgnoringModifiers: " ", isARepeat: false, keyCode: 49))
                XCTAssertTrue(mount.routeKey(event))
            }
            func holdComparison(_ name: String, tier: String) async throws {
                try await g1Wait("knob ready for \(name)") { mount.input.canUse(knob) && !deck.engineBusy }
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                try await g1Wait("preview for \(name)") { mount.lastFrame?.previewTier != nil }
                XCTAssertTrue(window.makeFirstResponder(knob))
                try space(.keyDown)
                try await waitDOM("""
                    document.querySelector('.te-compare-name')?.textContent === '\(name)' &&
                    document.querySelector('.te-compare-head .te-badge')?.textContent === '★M' &&
                    \(selected)?.title === '\(name)' && \(dot)?.getAttribute('aria-label')?.endsWith(' \(tier)') &&
                    document.querySelector('[data-level=high] circle')?.classList.contains('current') === ('\(tier)' === 'H') &&
                    Array.from(document.querySelectorAll('[data-role=comparison-now]'), mark => mark.textContent)
                        .filter(text => text === '\(recommended) ★M').length === 3
                    """)
            }
            try await holdComparison("Model A", tier: "M")
            images.append(try await image("deck-models-off-dock-history-level", holdingComparison: true))
            try space(.keyUp)
            try await g1Wait("the preview returns after the hold") { mount.lastFrame?.previewTier != nil }
            try await press("key-model-2")
            try await g1Wait("the session's High on the knob and the second model key") {
                mount.lastFrame?.currentTier?.rawValue == "H" && mount.lastFrame?.recommendedTier?.rawValue == "M" &&
                mount.lastFrame?.legends?.first { $0.partId == "key-model-2" }?.detail == "H"
            }
            try await holdComparison("Model B", tier: "H")
            images.append(try await image("deck-models-off-dock-session-level", holdingComparison: true))
            try space(.keyUp)
        case "deck-no-tool":
            let tools = try JSONDecoder().decode(EdgeDeckTools.self, from: edgeOutput(["deck-tools"]))
            coordinator.detectedTools = tools.waiting.map {
                .init(id: $0.id, name: $0.name, detected: false, quotaSources: [])
            }
            coordinator.detectedIdle = true
            let local = locale == "en-US" ? "Local sign-in" : "本机登录"
            let action = locale == "en-US" ? "Subscriptions ⏎" : "订阅管理 ⏎"
            try await waitDOM("""
                (() => {
                  const block = document.querySelector('[data-role=te-no-tool]');
                  return block?.textContent.includes('\(local)') &&
                    block.querySelector('button')?.textContent === '\(action)' &&
                    block.querySelector('code')?.textContent === 'modelplan doctor';
                })()
                """)
            images.append(try await image(area))
        case "deck-waiting":
            // The Deck of the app always manages its subscriptions. Its keys open a disclosure there only since #2416.
            let tools = try JSONDecoder().decode(EdgeDeckTools.self, from: edgeOutput(["deck-tools"]))
            let waiting = try XCTUnwrap(tools.waiting.first)
            coordinator.detectedTools = tools.waiting.map {
                .init(id: $0.id, name: $0.name, detected: $0.detected, quotaSources: $0.quotaSources)
            }
            for name in ["usage", "where", "models"] {
                try await press("key-page-\(name)")
                try await press("key-sub-1")
                try await waitDOM("document.querySelector('[data-role=consent-title]')?.textContent.includes('\(waiting.name)')")
                images.append(try await image("deck-waiting-\(name)"))
                try await press("key-all")
                try await waitDOM("!document.querySelector('[data-role=consent-title]')")
            }
        case "quota-counts":
            try await waitCounts("quota-all")
            images.append(try await image("deck-counts-quota-all"))
            try await press("key-sub-1")
            try await waitCounts("quota-single")
            images.append(try await image("deck-counts-quota-single"))
        case "mixed-counts":
            try await waitCounts("quota-all")
            images.append(try await image("deck-mixed-quota"))
            try await press("key-page-usage")
            try await waitDOM("!!document.querySelector('[data-role=te-usage-local-excluded]')")
            images.append(try await image("deck-mixed-usage"))
            try await press("key-page-where")
            try await waitDOM("!!document.querySelector('[data-role=te-where-local]')")
            images.append(try await image("deck-mixed-where"))
        case "local-counts":
            try await press("key-page-usage")
            try await waitCounts("usage")
            images.append(try await image("deck-counts-usage"))
            // The third subscription's history is incomplete, so its notice stands beside the one about local counts.
            try await press("key-sub-3")
            try await press("key-page-where")
            try await waitCounts("where")
            images.append(try await image("deck-counts-where"))
            try await press("key-all")
            try await press("key-page-models")
            fixture = try edgeData("local-counts-unsubscribed", clock: clock)
            coordinator.refresh()
            try await waitCounts("models")
            images.append(try await image("deck-counts-models-unsubscribed"))
        case "unsubscribed-counts":
            let count = "document.querySelector('.te-top .te-usage-row [data-role=reading-number]')"
            let notice = "document.querySelector('.te-top .te-where-empty')"
            let action = "document.querySelector('.te-lower [data-act=subscriptions]')"
            let today = locale == "en-US" ? "Nothing recorded today yet" : "还没有今天的记录"
            let off = ["en": "Tool readers are disabled", "zh": "工具读取器已停用"]
            let disabled = try XCTUnwrap(off[locale == "en-US" ? "en" : "zh"])
            try await press("key-page-usage")
            try await waitDOM("\(count)?.textContent === '412.6K'")
            images.append(try await image("deck-unsubscribed-usage-today"))

            let earlier = ISO8601DateFormatter().string(from: localNoon.addingTimeInterval(-3 * 86400))
            fixture = try edgeData(first, clock: earlier)
            coordinator.rangeState?.select(.sevenDays)
            coordinator.refresh()
            try await waitDOM("\(count)?.textContent === '1.7M' && !!document.querySelector('[data-role=te-usage-retained]')")
            images.append(try await image("deck-unsubscribed-usage-stale-7d"))
            try await press("key-alert")
            try await waitDOM("!!document.querySelector('[data-role=te-reminder-list]') && \(count)?.textContent === '1.7M' && !!document.querySelector('.te-top [data-role=te-usage-retained]')")
            images.append(try await image("deck-unsubscribed-usage-stale-7d-alerts"))
            try await press("key-alert")
            fixture = try edgeData(first, clock: clock)
            coordinator.refresh()
            try await waitDOM("!!document.querySelector('.te-usage-chart') && !document.querySelector('[data-role=te-usage-retained]')")
            try await press("key-page-where")
            try await waitDOM("!!\(notice) && !document.querySelector('[data-role=te-where-retained]')")
            images.append(try await image("deck-unsubscribed-where"))

            let originalAppearance = owner.appearance
            fixture = try edgeData("local-counts", clock: clock)
            owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                     profile: .full, reduceMotion: true, size: .percent100,
                                     hiddenMembers: fixture.subscriptions.map(\.subscriptionRef), skin: dark ? .teBlack : .teSilver)
            coordinator.updateAppearance(owner.appearance)
            coordinator.refresh()
            try await press("key-page-usage")
            try await waitDOM("!!document.querySelector('[data-role=te-all-hidden]') && !!\(action)")
            images.append(try await image("deck-all-hidden-counts-usage"))
            try await press("key-page-where")
            try await waitDOM("!!document.querySelector('[data-role=te-all-hidden]') && !!\(action)")
            images.append(try await image("deck-all-hidden-counts-where"))

            fixture = try edgeData(first, clock: clock)
            owner.appearance = originalAppearance
            coordinator.updateAppearance(originalAppearance)
            coordinator.refresh()
            try await waitDOM("!!\(notice) && !document.querySelector('[data-role=te-all-hidden]')")
            coordinator.readersOffText = off
            try await press("key-page-usage")
            try await waitDOM("document.querySelector('.te-lower h2')?.textContent === '\(disabled)' && !!\(action)")
            images.append(try await image("deck-readers-off-counts-usage"))
            try await press("key-page-where")
            try await waitDOM("document.querySelector('.te-lower h2')?.textContent === '\(disabled)' && !!\(action)")
            images.append(try await image("deck-readers-off-counts-where"))
            coordinator.readersOffText = nil

            fixture = try edgeData("unsubscribed-nothing-today", clock: clock)
            coordinator.rangeState?.select(.today)
            coordinator.refresh()
            try await press("key-page-usage")
            try await waitDOM("document.querySelector('.te-top > p')?.textContent === '\(today)'")
            images.append(try await image("deck-unsubscribed-nothing-today-usage"))
            try await press("key-page-where")
            try await waitDOM("\(notice)?.textContent === '\(today)'")
            images.append(try await image("deck-unsubscribed-nothing-today-where"))

            fixture = try edgeData("unsubscribed-unattributed-only", clock: clock)
            coordinator.rangeState?.select(.sevenDays)
            coordinator.refresh()
            try await press("key-page-usage")
            let empty = locale == "en-US" ? "No figures to total yet" : "还没有能加总的数据"
            try await waitDOM("document.querySelector('.te-top > p')?.textContent === '\(empty)'")
            images.append(try await image("deck-unsubscribed-unattributed-only-usage"))
            fixture = try edgeData(first, clock: clock)
            coordinator.refresh()
            try await waitDOM("\(count)?.textContent === '1.7M'")
            try await press("key-page-where")
            try await waitDOM("!!\(notice) && !document.querySelector('.te-where-labels')")
            images.append(try await image("deck-unsubscribed-counts-only-where"))

            fixture = try edgeData("unsubscribed-unassigned", clock: clock)
            let tool = try XCTUnwrap(fixture.projection.rows.first?.name)
            let toolName = locale == "en-US" ? tool.en : tool.zh
            coordinator.refresh()
            try await press("key-page-usage")
            try await waitDOM("\(count)?.textContent === '12K' && document.querySelector('.te-usage-name')?.textContent === '\(toolName)' && document.querySelector('.te-usage-chart h2')?.textContent.includes('12K')")
            images.append(try await image("deck-unsubscribed-unassigned-usage-7d"))
            try await press("key-page-where")
            try await waitDOM("document.querySelectorAll('.te-where-session [data-reading-owner=unbound]').length === 2 && document.querySelector('.te-where-tool')?.textContent === '\(toolName)'")
            images.append(try await image("deck-unsubscribed-unassigned-where-7d"))
        default:
            app.usesPackagedTEDeck = true
            app.installStatusItem()
            app.renderMenu()
            XCTAssertTrue(EngineDockMenuApplication.teStatusUnread(app.composition.store.snapshot.rows?.projection.unread, hidden: []))
            let key = "document.querySelector('[data-role=te-alert]')"
            try await waitDOM("\(key)?.dataset.unread === '1' && \(key)?.getAttribute('aria-pressed') === 'false'")
            images.append(try await image(first))
            images.append(try await edgeMenuBar(capture, app, scenario: "menu-unread-\(suffix)", locale: locale, dark: dark))
            try await press("key-alert")
            try await waitDOM("!!document.querySelector('[data-role=te-reminder-list]')")
            try await press("key-alert")
            try await g1Wait("unread acknowledgement") { await client.acknowledged == [String(repeating: "a", count: 32)] }
            fixture = try edgeData("alerts-acknowledged", clock: clock)
            let updated = try WireRowsSnapshot(sequence: 2, projection: fixture.projection)
            let settingsDelivery = EngineDeliveryContext(sessionID: "g1-settings", floor: .init(storeEpoch: "g1-settings", generation: 1), revision: 1)
            await app.composition.store.consume(.rowsChanged(.init(envelope: try .init(sessionId: settingsDelivery.sessionID,
                storeEpoch: settingsDelivery.floor.storeEpoch, consentGeneration: 1, data: updated), delivery: settingsDelivery), invalidRowCount: 0))
            coordinator.refresh()
            try await waitDOM("\(key)?.dataset.unread === '0' && \(key)?.getAttribute('aria-pressed') === 'false'")
            app.renderMenu()
            XCTAssertFalse(EngineDockMenuApplication.teStatusUnread(app.composition.store.snapshot.rows?.projection.unread, hidden: []))
            images.append(try await image("alerts-acknowledged"))
            images.append(try await edgeMenuBar(capture, app, scenario: "menu-acknowledged-\(suffix)", locale: locale, dark: dark))
        }
        return images
    }

    private func edgeWaitCounts(_ state: String, in web: WKWebView) async throws {
        let names = try JSONSerialization.jsonObject(with: edgeOutput(["count-tools"]))
        try await g1Wait("the \(state) page with local counts", seconds: 20) {
            (try? await web.callAsyncJavaScript(edgeCountsShown, arguments: ["state": state, "names": names],
                                                in: nil, contentWorld: .page)) as? Bool == true
        }
    }
}

extension G1SettingsJourneys {
    /// Waits until the page, the native frame and the hull on screen show the same lamps. The hull is a paused Metal view:
    /// it can keep an older drawing after the page and the native frame moved on, and no DOM wait sees that.
    /// `hullCovered`: a page dialog lies over some lamps, so only the page and the native frame are compared.
    func edgeLampsSettled(_ window: NSWindow, _ mount: NativeDeckMount, _ web: WKWebView, scenario: String,
                                  hullCovered: Bool = false, holdingComparison: Bool = false,
                                  seconds: Double = 10, allowUnsettled: Bool = false) async throws {
        /// What differs now; nil when all lamps agree.
        func difference() async -> String? {
            let page = (try? await web.callAsyncJavaScript(edgePageLamps, arguments: [:], in: nil, contentWorld: .page)) as? [String: String]
            guard let page, let frame = mount.lastFrame else { return "no lamps from the page or the native Deck yet" }
            let native = Dictionary(frame.lamps.map { ($0.partId, $0.state.rawValue) }, uniquingKeysWith: { $1 })
            func list(_ seen: [String: String], _ wanted: [String: String]) -> String {
                Set(seen.keys).union(wanted.keys).sorted().filter { seen[$0] != wanted[$0] }
                    .map { "\($0) \(seen[$0] ?? "absent"), not \(wanted[$0] ?? "absent")" }.joined(separator: "; ")
            }
            if native != page { return "native frame has " + list(native, page) }
            // Space keeps the cap down throughout A/B. Wait for the needle to settle at A and require
            // the held cap alone. Releasing it here would restore the preview before the picture.
            if holdingComparison {
                let knob = mount.input.knob
                guard knob.holdingSpace, knob.comparing, knob.shown == knob.real, knob.nextDeadlineMs == nil,
                      frame.previewTier == nil, mount.input.pressed == ["knob": .knob] else {
                    return "the knob alone must be held at the comparison tier"
                }
            } else if !mount.input.pressed.isEmpty { return "a key is still pressed" }
            if hullCovered { return nil }
            guard let image = try? await captureSingleWindow(window, scale: 1) else { return "no window image yet" }
            // A disabled key dims its lamp, so its colour is not compared.
            let dimmed = Set(frame.disabled.map { $0.partId + "-lamp" })
            let expected = native.filter { !dimmed.contains($0.key) }
            let drawn = edgeDrawnLamps(NSBitmapImageRep(cgImage: image), window, mount).filter { expected[$0.key] != nil }
            return drawn == expected ? nil : "hull on screen has " + list(drawn, expected)
        }
        let end = ContinuousClock.now + .seconds(seconds)
        while let last = await difference() {
            if ContinuousClock.now >= end {
                // One redraw request, only to name the cause: the capture fails either way.
                let draws = mount.metal.drawCount, owed = mount.metal.redraw.isOwed
                mount.metal.needsDisplay = true
                try await Task.sleep(for: .seconds(1))
                let after = await difference() == nil ? "agree" : "still differ"
                XCTFail("\(scenario): lamps not settled after \(seconds) s: \(last). Hull draws: \(draws), isOwed: \(owed); after one more redraw request: \(mount.metal.drawCount), lamps \(after)")
                if allowUnsettled { return }
                throw HostedDesignCapture.CaptureError.invalidImage
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    /// Check the 1x reader against the actual Metal ink once per finish, independently of the page.
    private func checkPageAndModelLampReader(_ mount: NativeDeckMount) throws {
        let scene = mount.metal.scene
        let renderer = try TEShellRenderer()
        let animator = TEShellAnimator(clock: TEManualClock())
        animator.reduceMotion = true
        let ids = ["key-page-quota-lamp", "key-page-models-lamp", "key-model-1-lamp"]
        for lit in [true, false] {
            animator.setLamps(lit ? Dictionary(uniqueKeysWithValues: ids.map { ($0, TEShellAnimator.LampColor.orange) }) : [:])
            let frame = try XCTUnwrap(animator.nextFrame())
            let image = try renderer.render(scene, dpr: 1, frame: frame, layout: mount.surface)
            let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
            for id in ids {
                let rect = try XCTUnwrap(mount.surface.parts.first { $0.id == id }).rect
                let x = Int(origin[0] + rect.x + rect.w / 2)
                let y = Int(origin[1] + rect.y + rect.h / 2) + (id.hasPrefix("key-page-") ? 6 : 0)
                let centre = image.pixel(x, y), right = image.pixel(x + 1, y)
                let state = pageOrModelLamp(centre: (CGFloat(centre.r) - CGFloat(centre.b)) / 255,
                                            right: (CGFloat(right.r) - CGFloat(right.b)) / 255)
                XCTAssertEqual(state, lit ? "orange" : "off", "\(scene.theme) \(id): \(centre), \(right)")
            }
        }
    }

    // These keys only send orange or off. At 1x the silver groove can exceed the white
    // cutoff, and the black lens has a pale centre. Its right rim carries the orange.
    private func pageOrModelLamp(centre: CGFloat, right: CGFloat) -> String {
        max(centre, right) > 0.25 ? "orange" : "off"
    }

    /// Sample the steady upper bar on page keys and the lens centre on round keys.
    private func edgeDrawnLamps(_ image: NSBitmapImageRep, _ window: NSWindow, _ mount: NativeDeckMount) -> [String: String] {
        var lamps: [String: String] = [:]
        for part in mount.surface.parts where part.id.hasPrefix("key-") && part.id.hasSuffix("-lamp") {
            let rect = mount.controls.convert(CGRect(x: part.rect.x, y: part.rect.y, width: part.rect.w, height: part.rect.h), to: nil)
            let page = part.id.hasPrefix("key-page-")
            let yOffset: CGFloat = page ? 6 : 0
            let x = Int(rect.midX), y = Int(window.frame.height - rect.midY + yOffset)
            func colour(_ dx: Int, _ dy: Int) -> NSColor? { image.colorAt(x: x + dx, y: y + dy)?.usingColorSpace(.deviceRGB) }
            guard let centre = colour(0, 0) else { continue }
            if page || part.id.hasPrefix("key-model-") {
                guard let right = colour(1, 0) else { continue }
                lamps[part.id] = pageOrModelLamp(centre: centre.redComponent - centre.blueComponent,
                                                  right: right.redComponent - right.blueComponent)
                continue
            }
            let lit = min(centre.redComponent, centre.greenComponent, centre.blueComponent) > 0.87
            let red = [(-1, 0), (1, 0), (0, -1), (0, 1)].compactMap { colour($0.0, $0.1) }
                .contains { $0.redComponent - $0.blueComponent > 0.2 }
            lamps[part.id] = lit ? (red ? "orange" : "white") : "off"
        }
        return lamps
    }

    /// The menu-bar item's own image at 1x, tinted as the menu bar tints a template. A hosted runner does not place the
    /// status item's window on screen (it stays below the display), so there is no window to capture. That window still has
    /// its size: the image is drawn at that measured size, and the metadata reports it.
    private func edgeMenuBar(_ capture: HostedDesignCapture, _ app: EngineDockMenuApplication, scenario: String,
                             locale: String, dark: Bool) async throws -> [String: Any] {
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let image = try XCTUnwrap(button.image)
        try await g1Wait("the \(scenario) status item window to hold its image") {
            (button.window?.frame.width ?? 0) >= image.size.width
        }
        let size = try XCTUnwrap(button.window).frame.size
        let mark = NSImage(size: image.size, flipped: false) { rect in
            image.draw(in: rect)
            (dark ? NSColor.white : NSColor.black).set()
            rect.fill(using: .sourceIn)
            return true
        }
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width),
            pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        (dark ? NSColor(white: 0.12, alpha: 1) : NSColor(white: 0.93, alpha: 1)).setFill()
        CGRect(origin: .zero, size: size).fill()
        mark.draw(in: CGRect(x: (size.width - image.size.width) / 2, y: (size.height - image.size.height) / 2,
                             width: image.size.width, height: image.size.height))
        NSGraphicsContext.restoreGraphicsState()
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let name = "\(scenario).png"
        try FileManager.default.createDirectory(at: capture.output, withIntermediateDirectories: true)
        try png.write(to: capture.output.appendingPathComponent(name), options: .atomic)
        let pixels = ["width": Int(size.width), "height": Int(size.height)]
        return [
            "scenarioID": scenario, "headSHA": capture.headSHA, "runAttempt": capture.attempt, "locale": locale,
            "displayScale": 1.0, "windowSizePoints": ["width": Double(size.width), "height": Double(size.height)],
            "imageSizePixels": pixels,
            "sha256": [name: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]
        ]
    }
}

actor EdgeRouteClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { false }
    var stops=0
    var holdCockpit=true
    var acknowledged: [String] = []
    func acknowledgeUnread(_ request: WireUnreadAcknowledgeParams, in context: EngineDeliveryContext, timeout: Duration?) -> EngineRequestCompletion {
        acknowledged = request.ids
        return .init(requestID: .string("edge-ack"))
    }
    func finishCaptureQuery() { cockpitWaiter?.resume(returning: .init(requestID: .string("design-capture"))); cockpitWaiter = nil }
    var cockpitWaiter:CheckedContinuation<EngineRequestCompletion,Error>?
    var cockpitPending:Bool { cockpitWaiter != nil }
    func suspendCockpit(){holdCockpit=true}
    func failCockpit(){cockpitWaiter?.resume(throwing:EngineClientError.featureDecode(.cockpit));cockpitWaiter=nil}
    func start() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func retry() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func stop() { stops += 1 }
    func cockpit(timeout:Duration?) async throws -> EngineRequestCompletion {
        if holdCockpit { return try await withCheckedThrowingContinuation { cockpitWaiter=$0 } }
        throw EngineClientError.unsupportedCapability
    }
    func subscribeRows(timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request:WireConsentGrantParams,userAction:EngineUserAction?,timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request:WireRefreshRequestParams,timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ query:WireHistoryQueryParams,timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request:WirePluginInstallParams,timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout:Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
