// SPDX-License-Identifier: MIT
// Shared edge-case evidence. Staged by the Design-captures registry into the integration target.
import AppKit
import CryptoKit
#if MODELPLAN_HELD_PREVIEW
@_spi(DockResourceChecks) import ModelPlanDock // the held preview reads the widget's time-strip instant
#endif
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanSettings
@testable import ModelPlanTEShell
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

@MainActor
private final class EdgeCaptureUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)?
    var lastUpdateCheckDate: Date?
    func start(automaticChecks: Bool, channel: UpdateChannel) {}
    func apply(automaticChecks: Bool, channel: UpdateChannel) {}
    func checkNow() {}
}

/// The tool names of the Deck fixture (`deckTools` in te-edge-fixture.mjs).
private struct EdgeDeckTools: Decodable {
    struct Tool: Decodable { let id: String, name: String, detected: Bool, quotaSources: [String] }
    let second: String
    let waiting: [Tool]
}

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
    func testHostedDesignCapture2487Usage() async throws { try await edgeCaptures("usage") }
    func testHostedDesignCapture2487Settings() async throws { try await edgeCaptures("settings") }
    func testHostedDesignCaptureSettingsAboutNative() async throws { try await edgeCaptures("settings-about-native") }
    func testHostedDesignCapture2487Alerts() async throws { try await edgeCaptures("alerts") }
    func testHostedDesignCapture2487Deck() async throws { try await edgeCaptures("deck") }
    func testHostedDesignCapture2487DeckWaiting() async throws { try await edgeCaptures("deck-waiting") }
    /// #2083: the light of the Deck away from its opening place. English only: the words are not the subject.
    func testHostedDesignCapture2083DeckLight() async throws { try await edgeCaptures("deck-light") }

    func testHostedDesignCapture2400QuotaCounts() async throws { try await edgeCaptures("quota-counts") }
    func testHostedDesignCapture2400LocalCounts() async throws { try await edgeCaptures("local-counts") }
    func testHostedDesignCapture2400MixedCounts() async throws { try await edgeCaptures("mixed-counts") }
    func testHostedDesignCapture3635UnsubscribedCounts() async throws { try await edgeCaptures("unsubscribed-counts") }

    #if MODELPLAN_HELD_PREVIEW
    func testHostedDesignCaptureHeldPreview() async throws { try await edgeCaptures("held-preview") }
    #endif
    func testHostedDesignCapture3576() async throws { try await edgeCaptures("quota-status") }
    func testHostedDesignCapture3582() async throws { try await edgeCaptures("quota-rows") }
    func testHostedDesignCapture3691() async throws { try await edgeCaptures("no-usage-source") }
    func testHostedDesignCapture3593() async throws { try await edgeCaptures("kiro-format") }
    func testHostedDesignCapture3028() async throws { try await edgeCaptures("mcp") }
    func testHostedDesignCapture3313() async throws { try await edgeCaptures("cause-words") }
    func testHostedDesignCaptureModels2525() async throws { try await edgeCaptures("models-nine") }

    private func edgeCaptures(_ area: String) async throws {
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
                if area == "quota-status" {
                    for variant in ["quota-all-named-countdown", "quota-all-failed", "quota-all-spare-resets"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "quota-rows" {
                    for variant in ["rows-top", "rows-long-plan", "rows-old", "rows-failed", "rows-reading"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "kiro-format" {
                    #if MODELPLAN_CAUSE_HELPERS
                    let states = try [("none", causeRows("schema_changed", kept: false)),
                                      ("old", causeRows("schema_changed", kept: true))]
                    try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                        .drawKiroSettings(states, tool: try DesignCapture3051.providerID(for: "schema_changed"),
                                          into: capture.output, dark: dark, locale: locale)
                    #endif
                    for variant in ["kiro-format-update", "kiro-format-no-updater"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "cause-words" {
                    #if MODELPLAN_CAUSE_HELPERS
                    try await DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates")).drawCauseCards(into: capture.output, dark: dark, locale: locale)
                    #endif
                    for variant in ["unread-retired", "unread-retired-kept", "unread-keychain", "unread-network"] {
                        images += try await edgeDeck(capture, area: variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "mcp" {
                    for variant in ["all-fresh-3", "all-fresh-1000", "all-kept-3", "all-kept-1000",
                                    "single-3", "single-0", "single-1000", "single-percentage", "single-window-kept"] {
                        images += try await edgeDeck(capture, area: "mcp-" + variant, suffix: suffix, locale: locale, dark: dark)
                    }
                } else if area == "settings" {
                    images += try await edgeSettings(capture, suffix: suffix, locale: locale, dark: dark)
                    images += try await manualSettings(capture, suffix: suffix, locale: locale, dark: dark, native: false)
                } else if area == "settings-about-native" {
                    images += try await manualSettings(capture, suffix: suffix, locale: locale, dark: dark, native: true)
                } else {
                    images += try await edgeDeck(capture, area: area, suffix: suffix, locale: locale, dark: dark)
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

    /// The Settings window with the content of the TE build (`SettingsStructure.te`). `entry` returns before the factory
    /// installs `makeTEWindow`, and without it the window shows the other structure whatever the skin is.
    private func teSettings(_ app: EngineDockMenuApplication, pane: String) async throws -> NSWindow {
        app.settingsHost.makeTEWindow = { nil }
        let window = try await settings(app, pane: pane)
        let controller = try XCTUnwrap(window.windowController as? SettingsWindowController)
        XCTAssertTrue(controller.usesTESettingsContent, "\(pane) shows the TE Settings content")
        window.appearance = NSApplication.shared.appearance
        window.center()
        return window
    }

    private func edgeSettings(_ capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let skin: SettingsSkin = dark ? .teBlack : .teSilver
        let cases: [(String, SettingsUpdateState, Bool)] = [
            ("about-current", .current, true), ("about-checking", .checking, true),
            ("about-available", .available, true), ("about-automatic-off", .notChecked, false),
            ("about-updater-unavailable", .unavailable, false)
        ]
        var images: [[String: Any]] = []
        for (name, state, automatic) in cases {
            let updater = state == .unavailable ? nil : EdgeCaptureUpdater()
            let app = try await entry(locale: locale, updateService: updater, automaticUpdates: automatic, captureSkin: skin)
            let preferences = await app.foundationStore.snapshot().preferences
            XCTAssertEqual(preferences.skin, skin)
            updater?.onStateChange?(state, state == .available ? AppUpdateOffer(buildVersion: "980", displayVersion: "9.8.7") : nil)
            let window = try await teSettings(app, pane: "about")
            defer { window.orderOut(nil) }
            let button = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? NSButton }.first {
                $0.accessibilityIdentifier() == "settings.updateStatus" && !$0.isHiddenOrHasHiddenAncestor
            })
            XCTAssertEqual(button.isEnabled, state != .checking && state != .unavailable)
            images.append(try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: 1))
        }
        let app = try await entry(locale: locale, captureSkin: skin)
        let editor = app.settingsHost.application.editor
        var context = editor.context
        context.readerDiagnostics = [
            .init(name: .init("Synthetic reader", "合成读取器"), source: .init("Local runtime", "本地运行时"),
                  lastRead: Date(timeIntervalSince1970: 1_797_768_000), nextRefresh: nil, state: .init("OK", "正常")),
            .init(name: .init("Hidden reader", "隐藏读取器"), source: nil, lastRead: nil, nextRefresh: nil,
                  state: .init("Hidden · reading paused", "隐藏 · 不读"))
        ]
        let refreshed = SettingsText("Refresh started: 1", "开始刷新 1 项")
        context.refreshHistory = [.init(at: Date(timeIntervalSince1970: 1_797_768_000), result: refreshed)]
        editor.update(context: context)
        let window = try await teSettings(app, pane: "diagnostics")
        defer { window.orderOut(nil) }
        let labels = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            .compactMap { ($0 as? NSTextField)?.stringValue }
        let shown = locale == "zh-CN" ? "开始刷新 1 项" : "Refresh started: 1"
        XCTAssertTrue(labels.contains { $0.contains(shown) }, "Diagnostics lists the refresh")
        images.append(try await capture.capture(window, scenario: "diagnostics-\(suffix)", locale: locale, scale: 1))
        return images
    }

    /// The former Settings window draws SettingsNativeRow. The new window draws TEAboutSection and TEDiagnosticsSection.
    private func manualSettings(_ capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool,
                                native: Bool) async throws -> [[String: Any]] {
        let updater = EdgeCaptureUpdater()
        let app = try await entry(locale: locale, discoveredMembers: native ? 0 : 3, updateService: updater,
                                  automaticUpdates: false, captureSkin: dark ? .teBlack : .teSilver)
        let editor = app.settingsHost.application.editor
        let language: SettingsLanguage = locale == "zh-CN" ? .chinese : .english
        try await editor.commit(SettingsB21Edit.language(language))
        try await editor.commit(TESurfaceEdit.appearance(dark ? .night : .day))
        app.settingsHost.opensNewWindow = !native
        defer { app.settingsHost.suspend() }
        let window: NSWindow
        if native {
            window = try await teSettings(app, pane: "about")
        } else {
            await app.settingsHost.present(paneID: "about", origin: .userInitiated)
            window = try XCTUnwrap(app.settingsHost.window)
            let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
            XCTAssertEqual(frame.selectedSection, "section-about")
            XCTAssertEqual(frame.finish, dark ? .black : .silver)
            window.center()
        }
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        var images: [[String: Any]] = []
        // A check just pressed for: every result carries today's date. The offer comes last, because a failed check
        // keeps a version already found.
        let states: [SettingsUpdateState] = native ? [.current, .failed, .available] : [.current, .failed]
        for state in states {
            updater.lastUpdateCheckDate = today
            updater.onStateChange?(state, state == .available ? AppUpdateOffer(buildVersion: "980", displayVersion: "9.8.7") : nil)
            let result: SettingsText
            switch state {
            case .current: result = .init("Up to date", native ? "已是最新版本" : "已是最新")
            case .available: result = .init("Available: 9.8.7", "可用版本：9.8.7")
            default: result = .init("Could not check for updates", native ? "无法检查更新" : "没能检查更新")
            }
            let note = result.value(language) + " · " + editor.context.updateCheckDateText(language: language, automatic: false)
            let content = try XCTUnwrap(window.contentView)
            content.layoutSubtreeIfNeeded()
            let line = try XCTUnwrap(flatten(content).compactMap { $0 as? NSTextField }.first { $0.stringValue == note }, note)
            // The former window is night only in every normal-entry build: each redraw puts darkAqua back. As
            // teSettings does for the older pictures of this window, repaint it for the finish after the last redraw,
            // so that the silver pictures show the line on light. A user of this window sees only the dark one.
            if native { window.appearance = NSApplication.shared.appearance }
            let scenario = "about-automatic-off-\(state.rawValue)-\(suffix)"
            images.append(try await capture.capture(window, scenario: scenario, locale: locale, scale: 2))
            guard state == .available else { continue }
            // Measured after the capture: the row has settled its wrapping width by then.
            let button = try XCTUnwrap(flatten(content).compactMap { $0 as? NSButton }.first {
                $0.accessibilityIdentifier() == "settings.updateStatus" && !$0.isHiddenOrHasHiddenAncestor
            })
            XCTAssertEqual(button.title, locale == "zh-CN" ? "安装更新" : "Install update")
            XCTAssertLessThan(line.frame.height, 24, "\(note) stays on one line")
            XCTAssertFalse(line.convert(line.bounds, to: nil).intersects(button.convert(button.bounds, to: nil)),
                           "\(note) is clear of the button")
        }
        guard !native else { return images }
        await app.settingsHost.present(paneID: "diagnostics", origin: .userInitiated)
        let diagnostics = try XCTUnwrap(app.settingsHost.window)
        let frame = try XCTUnwrap(diagnostics.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-diag")
        diagnostics.center()
        for (name, count) in [("diagnostics-deck-refresh-all", 3), ("diagnostics-single-refresh", 1)] {
            let result = SettingsText("Refresh started: \(count)", "开始刷新 \(count) 项")
            var context = editor.context
            context.refreshHistory = [.init(at: today, result: result)]
            editor.update(context: context)
            frame.layoutSubtreeIfNeeded()
            let labels = flatten(frame).compactMap { $0.accessibilityLabel() }
            XCTAssertEqual(labels.filter { $0.contains(result.value(language)) }.count, 1)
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
    // review data in the trusted harness and exercise it independently in the plan test.
    private static let reviewScenes = """
    function reviewScene(teEdgeFixture, scene, clock, vendor, title) {
      const now = Date.parse(clock);
      const at = minutes => new Date(now + minutes * 60000).toISOString();
      if (scene === 'extreme' || scene === 'none') {
        const data = teEdgeFixture('models-five', clock);
        const { publishedModels, publication, effortComparisons, recentSessions } = data.details;
        const levels = [
          ['low', 'Low', 30, 1], ['medium', 'Medium', 40, 2], ['high', 'High', 50, 3],
          ['xhigh', 'Extra high', 55, 4], ['max', 'Max', 60, 5],
        ].map(([effort, label, ability, cost]) => ({ effort, label, ability, cost, time: 60, star: effort === 'high' }));
        const compared = { effort: scene, label: scene === 'none' ? 'None' : 'Extreme',
          ability: scene === 'none' ? 20 : 65, cost: scene === 'none' ? 0.5 : 6, time: 15, star: false };
        if (scene === 'none') levels.unshift(compared);
        else levels.push(compared);
        for (const model of [publishedModels[0], publication.models[0]]) {
          model.efforts = levels;
          model.recommended = 'high';
        }
        const id = publishedModels[0].id;
        for (const range of ['today', 'recent7d', 'recent30d']) {
          for (const scope of effortComparisons[range]) {
            for (const entry of scope.models) if (entry.model === id && entry.current) entry.current.effort = scene;
          }
        }
        recentSessions.find(session => session.model === id).effort = scene;
        for (const ladder of effortComparisons.ladders.filter(item => item.model === id)) {
          ladder.current = scene;
          ladder.efforts = levels.map(level => level.effort);
          ladder.targets = levels.map(level => {
            const delta = level.ability - compared.ability;
            return { effort: level.effort, abilityBaseline: compared.ability, abilityTarget: level.ability,
              abilityDelta: delta, abilityRelative: delta / compared.ability, abilityRatio: level.ability / compared.ability,
              abilityPercent: Math.round(delta / compared.ability * 100), costCurrent: compared.cost, costTarget: level.cost,
              costRatio: level.cost / compared.cost, timeCurrent: compared.time, timeTarget: level.time,
              speedRatio: compared.time / level.time };
          });
        }
        return data;
      }

      const data = teEdgeFixture('deck', clock);
      const rows = data.projection.rows;
      const held = scene === 'held-preview';
      const single = scene.startsWith('rows-') || held;
      const noUsage = scene === 'no-usage-source';
      rows.length = single ? 1 : scene === 'quota-all-named-countdown' ? 2 : scene === 'quota-all-spare-resets' ? 3 : 4;
      if (noUsage) rows.length = 2;
      const plans = ['Pro', 'Pro 200', 'Pro 200 Extended Research and Development Subscription'];
      const reserve = !held && (single || scene === 'quota-all-spare-resets');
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
        for (const key of ['activity', 'today', 'credits', 'widgetRefill', 'refreshNotBefore', 'resetCards']) delete account[key];
        account.plan = { id: 'plan-' + index, name: { en: plan, zh: plan } };
        const failed = scene === 'rows-failed' || scene === 'quota-all-failed' && index < 3;
        const kept = failed || scene === 'rows-old';
        const age = scene === 'quota-all-failed' ? [20, 1440, 4320, 1][index] : kept ? 80 : 1;
        const observed = at(-age);
        const code = index === 2 ? 'login_expired' : 'network';
        Object.assign(account, { observedAt: observed, freshUntil: at(kept ? -1 : 60),
          valueState: kept ? 'retained' : 'current', lastFailure: failed ? { code, at: at(-1) } : null });
        if (kept) {
          row.state = failed ? 'failed' : 'stale';
          row.reason = { code: failed ? code : 'stale_reading', text: { en: 'Showing the last reading', zh: '显示的是上次读到的数' } };
        }
        const windows = account.windows.slice(0, 2);
        if (!held && (single || scene === 'quota-all-named-countdown')) {
          const third = { ...windows[0], id: 'extra', poolKey: 'models', label: { en: 'Extra model', zh: '专项型号' } };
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
        account.windows = windows;
        if (held) {
          windows.splice(0, 1);
          const window = windows[0];
          window.resetsAt = at(240);
          window.validUntil = window.displayUntil = window.resetsAt;
          account.freshUntil = at(10);
          const forecast = { source: row.id, subscriptionRef: account.subscriptionRef, windowId: window.id,
            observedAt: observed, runsOutAt: at(180), pace: 'tight', basis: 'recent-rate' };
          data.details.forecasts = [forecast];
          data.projection.forecasts = [forecast];
        }
        const limiting = windows.at(-1).id;
        const display = account.quotaDisplay[0];
        Object.assign(display, { state: kept ? 'stale' : single || windows.length === 2 ? 'normal' : 'used_up',
          limitingWindowId: limiting, tightestWindowId: limiting, cells: held ? [{}, { windowId: limiting }] :
            windows.slice(0, 2).map(w => ({ windowId: w.id })),
          windows: windows.map(w => ({ id: w.id, state: kept ? 'stale' : w.remainingPercent === 0 ? 'used_up' : 'normal' })) });
        account.quotaDisplay = [display];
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
        let module = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/tests/cockpit/te-edge-fixture.mjs")
        let script = Self.reviewScenes + """

        const { teEdgeFixture } = await import(process.argv[1]);
        process.stdout.write(JSON.stringify(reviewScene(teEdgeFixture, process.argv[2], process.argv[3], process.argv[4], { en: process.argv[5], zh: process.argv[6] })));
        """
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        let vendor = name == "no-usage-source" ? SettingsConnectionTool.kiro.rawValue : ReaderKeyProvider.zai.rawValue
        let title = SettingsScopeConsentView.toolName(vendor)
        process.arguments = ["node", "--input-type=module", "-e", script, module.absoluteString, name, clock,
                             vendor, title.english, title.chinese]
        process.standardOutput = pipe
        try process.run()
        let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        let result = try WireDecoder.decode(WireCockpitData.self, from: bytes)
        XCTAssertEqual(result.projection.invalidRowCount, 0)
        return result
    }

    // MODELPLAN_CAUSE_HELPERS marks the scenarios that stage DesignCapture3051.swift and SettingsWindowCaptureTests.swift.
    // Without it this file compiles against a subject head that has neither file's helpers, and a failure cause is an error.
    private func causeRows(_ code: String, kept: Bool) throws -> WireRowsSnapshot {
        #if MODELPLAN_CAUSE_HELPERS
        return try DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates")).failureRows(code, kept: kept)
        #else
        XCTFail("\(code): this scenario does not set MODELPLAN_CAUSE_HELPERS")
        throw CocoaError(.featureUnsupported)
        #endif
    }

    // Keep the wire fixture in the harness. Older decoders ignore the optional call count.
    private func quotaFixture(_ area: String, clock: String) throws -> WireCockpitData {
        let bytes = try edgeOutput(["deck", clock])
        var data = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        let codes = ["kiro-format-update": "schema_changed", "kiro-format-no-updater": "schema_changed",
                     "unread-retired": "unsupported_client", "unread-retired-kept": "unsupported_client",
                     "unread-keychain": "keychain_denied", "unread-network": "network"]
        var rows: [[String: Any]]
        if let code = codes[area] {
            let kept = code == "schema_changed" || area.hasSuffix("-kept") || code == "network"
            let snapshot = try causeRows(code, kept: kept)
            let encoded = try JSONEncoder().encode(snapshot.projection.rows)
            rows = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [[String: Any]])
            if !kept {
                // A previously known subscription with no surviving reading still owns a key on the Deck.
                let display: [String: Any] = ["state": "failed", "available": false, "payAsYouGo": false,
                    "readingUsable": false, "order": "110000000000000000.00", "cells": [[String: String](), [:]], "windows": []]
                let account: [String: Any] = [
                    "kind": "subscription", "route": "unknown", "subscriptionRef": NSNull(), "accountLocator": NSNull(),
                    "plan": ["id": "unknown"], "beta": false, "valueState": "none", "windows": [],
                    "observedAt": NSNull(), "freshUntil": NSNull(), "credits": NSNull(),
                    "lastFailure": ["code": code, "at": clock],
                    "quotaDisplay": [display]
                ]
                rows[0]["accounts"] = [account]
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
            if kept { account["lastFailure"] = ["code": "network", "at": stamp(-5)] }
            if kept {
                row["state"] = "failed"
                row["reason"] = ["code": "network", "text": ["en": "Can't reach the service", "zh": "连不上服务"]]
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
            if let count { mcp["mcpRemaining"] = count }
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
    func edgeDeck(_ capture: HostedDesignCapture, area: String, suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let now = Date()
        let noon = Date(timeIntervalSince1970: floor(now.timeIntervalSince1970 / 86400) * 86400 + 43200)
        // The fixture uses the ISO date. Local noon keeps its counted day stable across midnight.
        let localNoon = Calendar.current.startOfDay(for: now).addingTimeInterval(43200)
        let clock = ISO8601DateFormatter().string(from: area == "held-preview" ? noon : area == "unsubscribed-counts" ? localNoon : now)
        let first = ["where": "where-eight", "usage": "usage-unpublished", "alerts": "alerts-unread",
                     "quota-counts": "local-counts", "mixed-counts": "local-counts-mixed", "deck-light": "deck",
                     "unsubscribed-counts": "local-counts-unsubscribed"][area] ?? area
        let quota = area.hasPrefix("kiro-") || area.hasPrefix("mcp-") || area.hasPrefix("unread-")
        let review = area.hasPrefix("quota-all-") || area.hasPrefix("rows-") || area == "held-preview" || area == "no-usage-source"
        var fixture: WireCockpitData
        if review { fixture = try reviewFixture(area, clock: clock) }
        else if quota { fixture = try quotaFixture(area, clock: clock) }
        else { fixture = try edgeData(first, clock: clock) }
        let rows = try WireRowsSnapshot(sequence: 1, projection: fixture.projection)
        let updater = area == "kiro-format-update" ? EdgeCaptureUpdater() : nil
        let app = try await entry(locale: locale, updateService: updater, captureSkin: dark ? .teBlack : .teSilver, captureRows: rows)
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.verifiedBundle = bundle
        owner.appearance = .init(theme: dark ? .night : .day, locale: locale == "en-US" ? .en : .zhCN,
                                 profile: .full, reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver,
                                 teCanUpdate: app.updateService != nil)
        owner.hasSubscriptions = { true }
        /// Where the menu-bar icon stands, and with it the opening place under it (`deck-light` alone).
        var icon: CGRect?
        if area == "deck-light" {
            // The stored setting by its name, so that this file also builds with an app that does not have it.
            UserDefaults.standard.set(true, forKey: "experimentalDeckLightFollows")
            owner.anchor = { icon }
        }
        defer { if area == "deck-light" { UserDefaults.standard.removeObject(forKey: "experimentalDeckLightFollows") } }
        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            let page = owner.makePage(context: context, verified: bundle)
            page.verificationIgnoreDesktopOcclusion = true
            page.verificationApplicationActive = { true }
            return page
        }
        owner.coordinator = coordinator
        coordinator.updateAppearance(owner.appearance)
        if area == "held-preview" || area == "unsubscribed-counts" {
            coordinator.rangeState = CockpitRangeState()
            coordinator.rangeState?.select(.today)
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
        #if MODELPLAN_HELD_PREVIEW
        if area == "held-preview" {
            deck.verificationNoWindowClock = { UInt64(noon.timeIntervalSince1970 * 1000) }
        }
        #endif
        let window = try XCTUnwrap(deck.window)
        let web = try XCTUnwrap(deck.verificationWebView)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        try await g1Wait("official Deck render", seconds: 30) { coordinator.presentedPageRendered }
        let mount = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
        func press(_ id: String) async throws {
            let part = try XCTUnwrap(mount.input.parts[id])
            try await g1Wait("\(id) ready") { mount.input.canUse(part) && !deck.engineBusy }
            XCTAssertTrue(part.accessibilityPerformPress())
        }
        func waitDOM(_ expression: String) async throws {
            try await g1Wait(expression, seconds: 20) {
                (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
            }
        }
        func image(_ name: String, hullCovered: Bool = false) async throws -> [String: Any] {
            try await waitDOM("document.querySelector('[data-role=te-deck]')?.dataset.finish === '\(dark ? "black" : "silver")'")
            _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
            try await edgeLampsSettled(window, mount, web, scenario: "\(name)-\(suffix)", hullCovered: hullCovered)
            let scale: CGFloat = area == "no-usage-source" || area == "unsubscribed-counts" ? 2 : 1
            var result = try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: scale)
            let renderedFinish = try await web.evaluateJavaScript("document.querySelector('[data-role=te-deck]').dataset.finish") as? String
            result["teFinish"] = try XCTUnwrap(renderedFinish)
            return result
        }
        /// Waits for one state of the count-only fixtures (`edgeCountsShown`).
        func waitCounts(_ state: String) async throws { try await edgeWaitCounts(state, in: web) }
        var images: [[String: Any]] = []
        switch area {
        #if MODELPLAN_HELD_PREVIEW
        case "held-preview":
            let widget = DesignCaptureWidget(selector: NSSelectorFromString("testHostedDesignCapture2088WidgetFace"))
            defer { owner.deckTape = nil }
            let tape = "document.querySelector('[data-role=quota-tape]')"
            /// Shift and an arrow key on the Deck's time strip: one hour on or back on Today.
            func stepStrip(_ arrow: String, _ keyCode: UInt16) async throws {
                window.makeFirstResponder(web)
                _ = try await web.evaluateJavaScript("\(tape).focus(); true") // no result would trap
                for type in [NSEvent.EventType.keyDown, .keyUp] {
                    let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: .shift,
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                        characters: arrow, charactersIgnoringModifiers: arrow, isARepeat: false, keyCode: keyCode))
                    if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
                }
            }
            try await widget.heldPreview(suffix: suffix, dark: dark, locale: locale, out: capture.output, noon: noon) { dock, feed in
                owner.deckTape = { date in dock.setTETapePreview(date) }
                // As the app wires its own feed: a preview that cannot be refreshed returns the Deck to now too.
                feed.onPreviewFailure = { [weak owner] at in
                    owner?.deckTape?(nil)
                    owner?.currentPage?.endFailedPreview(at: at)
                }
                deck.verificationFreshnessTick(.clockChange)
                try await waitDOM("\(tape)?.dataset.range === 'today'")
                // An earlier round leaves the strip one hour on; at now this changes nothing.
                try await stepStrip("\u{f702}", 123)
                try await waitDOM("\(tape)?.dataset.range === 'today' && document.querySelector('[data-role=reading-number]')?.textContent === '60%'")
                try await stepStrip("\u{f703}", 124)
                try await waitDOM("!document.querySelector('[data-role=tape-handle]').hidden")
                try await g1Wait("the held time reaches the widget") { dock.dockView.teTapeTimeForChecks == noon.addingTimeInterval(3600) }
            } display: { image in
                // The page hears of the failed preview after the widget does.
                try await waitDOM("document.querySelector('[data-role=tape-handle]').hidden")
                _ = try await web.callAsyncJavaScript("await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); return true", arguments: [:], in: nil, contentWorld: .page)
                try await edgeLampsSettled(window, mount, web, scenario: "widget-held-preview-dropped-display-\(suffix)")
                try await Task.sleep(for: .milliseconds(400))
                let screen = try XCTUnwrap(window.screen)
                let bounds = screen.frame
                let deckImage = try await captureSingleWindow(window, scale: 1)
                let frame = window.frame.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
                let size = CGSize(width: CGFloat(image.width) / 2, height: CGFloat(image.height) / 2)
                let x = frame.maxX + size.width <= bounds.width ? frame.maxX : frame.minX - size.width
                let widgetFrame = CGRect(origin: CGPoint(x: x, y: frame.midY - size.height / 2), size: size)
                XCTAssertTrue(CGRect(origin: .zero, size: bounds.size).contains(widgetFrame))
                let canvas = try XCTUnwrap(CGContext(data: nil, width: Int(bounds.width), height: Int(bounds.height),
                    bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                canvas.setFillColor(CGColor(gray: 0.52, alpha: 1))
                canvas.fill(CGRect(origin: .zero, size: bounds.size))
                canvas.draw(deckImage, in: frame)
                canvas.draw(image, in: widgetFrame)
                return try XCTUnwrap(canvas.makeImage())
            }
        #endif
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
        case "quota-all-named-countdown", "quota-all-failed", "quota-all-spare-resets":
            let count = fixture.projection.rows.count
            try await waitDOM("document.querySelectorAll('.te-quota-home-row').length === \(count)")
            images.append(try await image(area))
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
        case "kiro-format-update", "kiro-format-no-updater", "unread-retired", "unread-retired-kept",
             "unread-keychain", "unread-network":
            try await press("key-sub-1")
            try await waitDOM("!!document.querySelector('[data-role=te-screen] h2') && !!document.querySelector('[data-primary]')")
            images.append(try await image("deck-" + area))
            #if MODELPLAN_CAUSE_HELPERS
            if area == "kiro-format-update" {
                try await captureManager(app, bundle: bundle, capture: capture, suffix: suffix, locale: locale, dark: dark)
            }
            #endif
        case let name where name.hasPrefix("mcp-"):
            if name.hasPrefix("mcp-single") {
                try await press("key-sub-1")
                try await waitDOM("[...document.querySelectorAll('.te-window-row [role=rowheader]')].some(el => el.textContent.includes('MCP'))")
            } else {
                try await waitDOM("!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')")
            }
            images.append(try await image("deck-" + name))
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
        case "usage":
            try await press("key-sub-1")
            try await press("key-page-usage")
            try await waitDOM("document.querySelector('[data-role=te-usage-rows]')?.textContent.includes('Aurora Frontier Research Preview Extended 2026')")
            images.append(try await image(first))
        case "deck":
            let tools = try JSONDecoder().decode(EdgeDeckTools.self, from: edgeOutput(["deck-tools"]))
            let screen = "document.querySelector('[data-role=te-screen]')"
            try await waitDOM("!!\(screen)?.querySelector('[data-role=quota-value]')")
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
            func js(_ script: String) async throws {
                _ = try await web.callAsyncJavaScript(script + "; return true", arguments: [:], in: nil, contentWorld: .page)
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
            // The More list lives in WebKit, so send Return to its focused ninth model.
            window.makeFirstResponder(web)
            try await js("document.querySelector('[data-act=\"extra:5\"]').focus()")
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
                if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
            }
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
            images.append(try await image("deck-models-preview-restored"))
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
            images.append(try await image("deck-models-compare-close"))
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
            let empty = locale == "en-US" ? "No models used in this range" : "范围内没有型号记录"
            try await waitDOM("\(chart)?.textContent === '\(empty)'")
            images.append(try await image("deck-models-empty-range"))
            fixture = try edgeData("models-unscored-range", clock: clock)
            coordinator.refresh()
            let unscored = locale == "en-US" ? "No published tiers for models used in this range" : "这个范围内用过的型号没有已发布的档位"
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
            for below in [false, true] {
                fixture = try tierFixture(clock: clock, below: below)
                try await press("key-model-1")
                coordinator.refresh()
                let mark = below ? "NONE" : "EXTR"
                try await waitDOM("document.querySelector('[data-role=te-base]')?.textContent.includes('Model 1') && !document.querySelector('[data-role=te-preview-point]') && document.querySelector('[data-model-id=comparison-0]')?.dataset.cost === '3'")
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
            try await waitDOM("!!document.querySelector('[data-role=te-reminder-list]') && \(count)?.textContent === '1.7M'")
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

    #if MODELPLAN_CAUSE_HELPERS
    private func captureManager(_ app: EngineDockMenuApplication, bundle: VerifiedCockpitBundle,
                                capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool) async throws {
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let layout = try TELayout.decode(Data(contentsOf: url))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        SettingsFramePreview.configureTypography()
        let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
        defer { panel.close() }
        let editor = app.settingsHost.application.editor
        var context = editor.context
        context.capabilities.updateServiceAvailable = true
        editor.update(context: context)
        await editor.reload()
        let tool = try DesignCapture3051.providerID(for: "schema_changed")
        let manager = TEManagedSubscriptions(entry: app.scopeConsentEntry, editor: editor, focus: tool)
        var state = manager.snapshot()
        state.merge(["version": 1, "locale": locale, "theme": dark ? "night" : "day", "appearance": dark ? "night" : "day",
                     "reduceMotion": true, "motion": "on", "contrast": false, "channel": "stable", "canUpdate": true,
                     "keySounds": false, "haptics": false, "selfTest": false, "appVersion": "1.0.0"]) { _, new in new }
        XCTAssertTrue(panel.show(state: state))
        let window = try XCTUnwrap(panel.window)
        let browser = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? WKWebView }.first)
        try await g1Wait("the subscription manager's failed reading") {
            (try? await browser.evaluateJavaScript("!!document.querySelector('[data-role=te-sub-manager] [data-sub-action=update]')")) as? Bool == true
        }
        _ = try await capture.capture(window, scenario: "subscriptions-manager-kiro-format-" + suffix, locale: locale, scale: 1)
    }
    #endif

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
    private func edgeLampsSettled(_ window: NSWindow, _ mount: NativeDeckMount, _ web: WKWebView, scenario: String,
                                  hullCovered: Bool = false, seconds: Double = 10) async throws {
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
            if !mount.input.pressed.isEmpty { return "a key is still pressed" }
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
                let draws = mount.metal.drawCount
                mount.metal.needsDisplay = true
                try await Task.sleep(for: .seconds(1))
                let after = await difference() == nil ? "agree" : "still differ"
                XCTFail("\(scenario): lamps not settled after \(seconds) s: \(last). Hull draws: \(draws); after one more redraw request: \(mount.metal.drawCount), lamps \(after)")
                throw HostedDesignCapture.CaptureError.invalidImage
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    /// The lamp colours in a 1x window image. A lit lamp has a near-white centre, and an orange one a red rim.
    private func edgeDrawnLamps(_ image: NSBitmapImageRep, _ window: NSWindow, _ mount: NativeDeckMount) -> [String: String] {
        var lamps: [String: String] = [:]
        for part in mount.surface.parts where part.id.hasPrefix("key-") && part.id.hasSuffix("-lamp") {
            let rect = mount.controls.convert(CGRect(x: part.rect.x, y: part.rect.y, width: part.rect.w, height: part.rect.h), to: nil)
            let x = Int(rect.midX), y = Int(window.frame.height - rect.midY)
            func colour(_ dx: Int, _ dy: Int) -> NSColor? { image.colorAt(x: x + dx, y: y + dy)?.usingColorSpace(.deviceRGB) }
            guard let centre = colour(0, 0) else { continue }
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

private actor EdgeRouteClient: EngineClient {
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
