// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCore
import ModelPlanDock
import ModelPlanSettings
import ModelPlanShell
import ModelPlanWire
@testable import ModelPlanCommunityHost
@testable import ModelPlanAppIntegration

@MainActor final class Respin5FreshnessPreferenceTests: XCTestCase {
    private final class Scheduler: DockEdgeScheduling {
        func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
        func cancel() {}
    }
    private actor NoEffects: CLITransport, ConsentJSONTransport {
        func execute(_ command: CLICommand) async throws -> CommandResult { XCTFail("No helper"); throw TransportError.launchFailed }
        func readConsentJSON() async throws -> CommandResult { XCTFail("No consent read"); throw TransportError.launchFailed }
        func grantConsentJSON(_ data: Data) async throws -> CommandResult { XCTFail("No grant"); throw TransportError.launchFailed }
    }
    private func dock() -> StaticDockPreviewHost {
        ProductionDockFactory.community(createsNativePanels: false, nativeEnvironment: {
            .init(displays: [.init(id: "synthetic", frame: .init(x: 0,y: 0,width: 1600,height: 1000), visibleFrame: .init(x: 0,y: 0,width: 1600,height: 960))], layouts: [], primaryDisplayID: "synthetic", pointer: .init(x: 800,y: 500))
        }, elapsedClock: { 0 }, edgeScheduling: Scheduler())
    }
    private func account(_ source: String, ref: String?, remaining: Double, observed: Date?, now: Date) -> [String: Any] {
        let format = ISO8601DateFormatter()
        var value: [String: Any] = ["source": source, "via": "native", "windows": [["kind":"weekly", "remainingPercent":remaining,
            "observedAt":format.string(from:now.addingTimeInterval(-15)), "resetsAt":format.string(from:now.addingTimeInterval(3600)), "windowMinutes":10080]]]
        if let ref { value["subscription"] = ["subscriptionRef":ref,"status":"verified"] }
        if let observed { value["observedAt"] = format.string(from: observed) }
        return value
    }
    private func wire(_ accounts: [[String: Any]], now: Date) throws -> Data {
        let format = ISO8601DateFormatter()
        var raw = try GeneratedAppCLIFixtures.object("fresh-desktop.json")
        raw["generatedAt"] = format.string(from:now.addingTimeInterval(-1)); raw["validUntil"] = format.string(from:now.addingTimeInterval(600))
        raw["accounts"] = accounts; raw["sources"] = []
        return try JSONSerialization.data(withJSONObject: raw)
    }
    private func joined(_ accounts: [[String: Any]], now: Date) throws -> JoinedSnapshot {
        let personal = try FeedDecoder.personal(wire(accounts, now: now))
        var ledger = ExpiryLedger()
        return .make(personal:personal,presentation:.evaluate(personal,now:now,ledger:&ledger),publication:nil)
    }
    private var ready: StoreDiagnostics { var value = StoreDiagnostics(); value.personal = nil; return value }
    private func app(_ dock: StaticDockPreviewHost) throws -> SettingsApplicationCoordinator {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("respin5-settings-"+UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at:folder) }
        let value = SettingsApplicationCoordinator(store:try chineseSettingsStore(url:folder.appendingPathComponent("settings.json")),apply:{dock.apply($0)})
        CommunityPlacementBinding.install(on:dock,application:value)
        return value
    }
    private func ageCard(source: String, bound: Bool, observed: Bool) async throws -> DockCardContent {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("respin5-age-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["zh-CN"])
        let stamp = ISO8601DateFormatter()
        let wall = try XCTUnwrap(stamp.date(from: "2026-12-15T02:30:00Z"))
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        var window = try XCTUnwrap((account["windows"] as? [[String: Any]])?.first)
        row["id"] = source == "claude-code" ? "claude" : source
        row["state"] = "fresh"; row["surfaces"] = ["dock"]
        row["expiresAt"] = stamp.string(from: wall.addingTimeInterval(3600))
        account["subscriptionRef"] = bound ? "0123456789abcdef" : NSNull()
        account["valueState"] = "current"; account["lastFailure"] = NSNull()
        account["freshUntil"] = row["expiresAt"]
        account["observedAt"] = observed ? stamp.string(from: wall.addingTimeInterval(-7200)) : NSNull()
        window.removeValue(forKey: "source"); window.removeValue(forKey: "modelScope")
        window["id"] = "weekly:604800:main:main"; window["role"] = "weekly"
        window["limitKey"] = "main"; window["poolKey"] = "main"; window["durationSeconds"] = 604800
        window["remainingPercent"] = 75; window["current"] = true
        window["observedAt"] = stamp.string(from: wall.addingTimeInterval(-15))
        window["resetsAt"] = stamp.string(from: wall.addingTimeInterval(3600))
        window["displayUntil"] = window["resetsAt"]
        window["validUntil"] = window["resetsAt"]
        account["windows"] = [window]; row["accounts"] = [account]
        projection["rows"] = [row]; root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, target in EntrySyntheticClient(store: target, rows: rows) }, activateSettings: {})
        tearDownOnMain { await entry.composition.stop(); entry.composition.dock.close() }
        await entry.prepare(); entry.allowDockPresentation(); await entry.composition.start()
        let tool = source == "claude-code" ? "-claude" : ""
        let binding = bound ? "" : "-unbound"
        let scene = observed ? "native-hours" + tool + binding : "native-no-time"
        try teAnswerAgain(entry.composition, [scene])
        let id = try XCTUnwrap(entry.composition.presentedContent.snapshot.inputs.first?.id)
        XCTAssertEqual(id, bound ? "0123456789abcdef" : (source == "claude-code" ? "claude" : source) + "#saved_login_api")
        let host = entry.composition.dock
        try presentSyntheticHostCard(host, id: id)
        XCTAssertNil(host.nativePanel); XCTAssertNil(host.dockView.window)
        return try XCTUnwrap(host.cardContent(for: id, at: wall))
    }
    func testActualProductionCardsShowOriginalBoundAndUnboundAccountAgeInHours() async throws {
        for source in ["codex","claude-code"] { for bound in [true,false] {
            let card = try await ageCard(source: source, bound: bound, observed: true)
            // The TE layout uses the plan and the engine's conclusion on this card.
            XCTAssertEqual(card.sourceAndAge, "2 小时前更新")
            XCTAssertFalse(card.sourceAndAge.contains("7200s"))
            XCTAssertEqual(card.rows.first { $0.id == "quota:weekly:604800:main:main" }?.value, "75%")
        }}
    }
    func testBoundCardDoesNotInventAgeFromWindowOrRenderTimeWhenAccountTimeIsMissing() async throws {
        let card = try await ageCard(source: "codex", bound: true, observed: false)
        XCTAssertEqual(card.sourceAndAge, "读数时间未知")
        XCTAssertTrue(card.rows.allSatisfy { $0.kind != .quota && $0.remainingFraction == nil })
        XCTAssertEqual(card.rows.first { $0.id == "te.basis" }?.value, "读取时间未知")
    }
    func testActualFactoryMenuUsesSameHiddenAndUsedPreferencesAsDock() async throws {
        let now = Date(), host = dock();defer{host.close()}
        let application = try app(host);await application.reload()
        let fake = NoEffects(), port = CommunityCLIConsentPort(transport:fake,apiAvailable:false)
        let backend = CommunityConnectionBackend(port:port,desktop:.init(readOnly:fake,normal:fake))
        let delegate = CommunityApplicationFactory.makeDelegate(surfaces:NeutralSurfaceProvider(),companion:host,consentBackend:backend,transport:fake){_ in throw SettingsConnectionFailure.unavailable}
        let snapshot = try joined([account("codex",ref:"tight",remaining:10,observed:now,now:now),account("native:gemini",ref:"wide",remaining:60,observed:now,now:now)],now:now)
        host.render(snapshot:snapshot,diagnostics:ready)
        let button = NSButton();delegate.updateMenuBar(snapshot:snapshot,diagnostics:ready,now:now,button:button)
        XCTAssertEqual(button.title,"10%")
        try await application.editor.commit(.visible("tight",false))
        delegate.updateMenuBar(snapshot:snapshot,diagnostics:ready,now:now,button:button)
        XCTAssertEqual(button.title,"60%")
        try await application.editor.commit(.percentageMode(.used))
        delegate.updateMenuBar(snapshot:snapshot,diagnostics:ready,now:now,button:button)
        XCTAssertEqual(button.title,"40%")
        try await application.editor.commit(.visible("tight",true))
        delegate.updateMenuBar(snapshot:snapshot,diagnostics:ready,now:now,button:button)
        XCTAssertEqual(button.title,"90%", "Choose the tightest remaining row before formatting used percent")
        XCTAssertNil(button.contentTintColor);XCTAssertTrue(try XCTUnwrap(button.image).isTemplate)
        XCTAssertNil(delegate.status);XCTAssertNil(button.window)
    }
    func testMenuKeepsIconOnlyUntilRealSettingsPreferencesExist() throws {
        let now = Date(), host = dock();defer{host.close()}
        let fake = NoEffects(),port = CommunityCLIConsentPort(transport:fake,apiAvailable:false)
        let backend = CommunityConnectionBackend(port:port,desktop:.init(readOnly:fake,normal:fake))
        let delegate = CommunityApplicationFactory.makeDelegate(surfaces:NeutralSurfaceProvider(),companion:host,consentBackend:backend,transport:fake){_ in throw SettingsConnectionFailure.unavailable}
        let snapshot = try joined([account("codex",ref:"tight",remaining:10,observed:now,now:now)],now:now)
        let button = NSButton();delegate.updateMenuBar(snapshot:snapshot,diagnostics:ready,now:now,button:button)
        XCTAssertEqual(button.title,"")
    }
    func testAgeFormattingUsesMinutesHoursAndRejectsUnknownOrFutureTimes() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        for (seconds, expected) in [(15.0,"<1m"),(60,"1m"),(3599,"59m"),(3600,"1h"),(7200,"2h")] {
            XCTAssertTrue(CommunityObservationAge.text(observedAt:now.addingTimeInterval(-seconds),now:now).contains(expected))
        }
        for observed in [nil, now.addingTimeInterval(1), Date(timeIntervalSince1970: .infinity)] {
            XCTAssertEqual(CommunityObservationAge.text(observedAt:observed,now:now),CommunityObservationAge.unknown)
        }
    }
    /// A missing/zero timestamp or a far-away clock never prints an absurd age such as
    /// "632675小时前" (owner test 5, card line); older readings switch to days, then stop.
    func testAgeNeverPrintsAbsurdHours() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(CommunityObservationAge.cardText(observedAt: now.addingTimeInterval(-47 * 3600), now: now, english: false), "47小时前")
        XCTAssertEqual(CommunityObservationAge.cardText(observedAt: now.addingTimeInterval(-3 * 86_400), now: now, english: true), "3d ago")
        XCTAssertEqual(CommunityObservationAge.cardText(observedAt: now.addingTimeInterval(-3 * 86_400), now: now, english: false), "3天前")
        XCTAssertEqual(CommunityObservationAge.cardText(observedAt: now.addingTimeInterval(-400 * 86_400), now: now, english: false), "超过 30 天前")
        for zero in [Date(timeIntervalSince1970: 0), Date(timeIntervalSinceReferenceDate: 0)] {
            XCTAssertEqual(CommunityObservationAge.cardText(observedAt: zero, now: now, english: false), "读数时间未知")
            XCTAssertEqual(CommunityObservationAge.text(observedAt: zero, now: now), CommunityObservationAge.unknown)
        }
    }
    func testBoundAgeFollowsTheSelectedAccountWithoutUsingReportTime() throws {
        // The fixture serializes whole seconds; use the same precision for the
        // age boundaries so formatting cannot move an observation forward.
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var first = account("codex",ref:"shared",remaining:75,observed:now.addingTimeInterval(-120),now:now)
        var windows = try XCTUnwrap(first["windows"] as? [[String:Any]])
        windows[0]["kind"] = "five_hour"; first["windows"] = windows
        let snapshot = try joined([first,account("native:claude",ref:"shared",remaining:10,observed:now.addingTimeInterval(-7200),now:now)],now:now)
        let model = CommunityDockSnapshot(snapshot:snapshot,diagnostics:ready,now:now)
        let input = try XCTUnwrap(model.inputs.first)
        XCTAssertTrue(CommunityDockObservation.text(input:input,snapshot:snapshot,model:model,now:now).contains("2h"))
        XCTAssertTrue(CommunityDockObservation.text(input:input,snapshot:snapshot,model:model,now:now.addingTimeInterval(60)).contains("2h"))
        var preferences = SettingsPreferences()
        preferences.subscriptionSettings["shared"] = .init(percentagePin:.fiveHour)
        XCTAssertTrue(CommunityDockObservation.text(input:preferences.applying(to:input),snapshot:snapshot,model:model,now:now).contains("2m"))
    }
    private actor Feed: CLITransport {
        let data: Data
        var desktops = 0
        init(_ data: Data) {self.data=data}
        func execute(_ command: CLICommand) async throws -> CommandResult {
            if command == .desktop { desktops += 1; return .init(exitCode:0,stdout:data) }
            return .init(exitCode:1,stdout:Data())
        }
        func count() -> Int { desktops }
    }
    func testActualRetainedRuntimeReprojectsPreferencesImmediatelyWithoutAnotherCLIRead() async throws {
        let now = Date(), host = dock();defer{host.close()}
        let application = try app(host)
        let noEffects = NoEffects(), port = CommunityCLIConsentPort(transport:noEffects,apiAvailable:false)
        let backend = CommunityConnectionBackend(port:port,desktop:.init(readOnly:noEffects,normal:noEffects))
        let base = CommunitySettingsSession(application:application,canPresent:{false},environment:{.init()},activate:{XCTFail("No activation")})
        let entry = try CommunityApplicationFactory.connectSettings(base:base,application:application,backend:backend,placementSource:host,canPresent:{false})
        defer{entry.flow.dispose()}
        let feed = Feed(try wire([account("codex",ref:"tight",remaining:10,observed:now,now:now),account("native:gemini",ref:"wide",remaining:60,observed:now,now:now)],now:now))
        let delegate = CommunityApplicationFactory.makeDelegate(surfaces:NeutralSurfaceProvider(),companion:host,consentBackend:backend,transport:feed){_ in entry}
        let runtime = delegate.configureRuntime()
        addTeardownBlock { await runtime.store.stopAndWait() }
        XCTAssertTrue(delegate.configureRuntime() === runtime, "The actual delegate retains one store/runtime")
        _ = delegate.configureSettings(runtime.lifecycle); await entry.restorePreferences()
        runtime.store.start()
        for _ in 0..<500 where !runtime.store.idle {try await Task.sleep(nanoseconds:1_000_000)}
        XCTAssertTrue(runtime.store.idle)
        XCTAssertEqual(delegate.menuBarPresentation.title,"10%")
        let before = await feed.count()
        try await application.editor.commit(.visible("tight",false))
        XCTAssertEqual(delegate.menuBarPresentation.title,"60%", "Same apply receipt must update the menu without waiting60s")
        try await application.editor.commit(.percentageMode(.used))
        XCTAssertEqual(delegate.menuBarPresentation.title,"40%")
        let after = await feed.count();XCTAssertEqual(after,before)
        XCTAssertNil(delegate.status);XCTAssertNil(host.nativePanel)
        await runtime.store.stopAndWait()
    }

    func testReadingAgeUsesSelectedLanguageAndGlossaryTerms() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(CommunityObservationAge.text(observedAt: nil, now: now, language: .english), "Reading time unknown")
        XCTAssertEqual(CommunityObservationAge.text(observedAt: nil, now: now, language: .chinese), "读数时间未知")
        XCTAssertEqual(CommunityObservationAge.text(observedAt: now.addingTimeInterval(-180), now: now, language: .english), "Reading taken 3m ago")
        XCTAssertEqual(CommunityObservationAge.text(observedAt: now.addingTimeInterval(-180), now: now, language: .chinese), "读取于 3 分钟前")
    }

}
