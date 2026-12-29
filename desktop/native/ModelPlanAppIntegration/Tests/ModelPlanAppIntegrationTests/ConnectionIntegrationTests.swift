// SPDX-License-Identifier: MIT
import Foundation
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanCommunityHost
@testable import ModelPlanAppIntegration

@MainActor private final class ConnectionSurfaceFake: SettingsWindowSurface, FirstRunFrontRaising, FirstRunClosing {
    var onClosed: (@MainActor () -> Void)?
    var prepares = 0, shows = 0, hides = 0, raises = 0
    var onShow: (() -> Void)?
    var onRaise: (() -> Void)?
    func raiseToFront() { raises += 1; onRaise?() }
    var onPrepare: (() -> Void)?
    func prepare() async { prepares += 1; onPrepare?() }
    func show(paneID: String?) { shows += 1; onShow?() }
    func hide() { hides += 1 }
}
@MainActor private final class ConnectionBackendFake: SettingsConnectionAllowing, SettingsConnectionAvailabilityProviding {
    var settingsConnectionAvailability = SettingsConnectionAvailability(canInspect: true, canGrant: true, canForget: true)
    var snapshot = try! SettingsConnectionSnapshot()
    var detects = 0, mutations = 0
    var pauseDetect = false
    var detectGate: CheckedContinuation<SettingsConnectionSnapshot, Never>?
    func detect() async throws -> SettingsConnectionSnapshot {
        detects += 1
        if pauseDetect { return await withCheckedContinuation { detectGate = $0 } }
        return snapshot
    }
    func applyStandardConsent(allow: [SettingsConnectionTool], deny: [SettingsConnectionTool], request: SettingsConnectionRequestContext) async throws -> SettingsConnectionSnapshot { mutations += 1; return snapshot }
    func connect(_ tool: SettingsConnectionTool, access: SettingsConnectionAccess, request: SettingsConnectionRequestContext) async throws -> SettingsConnectionSnapshot { mutations += 1; return snapshot }
    func disconnect(_ tool: SettingsConnectionTool, request: SettingsConnectionRequestContext) async throws -> SettingsConnectionSnapshot { mutations += 1; return snapshot }
    func installPlugin(_ tool: SettingsPluginTool, request: SettingsConnectionRequestContext) async throws -> SettingsPluginInstallResult { mutations += 1; return .init(tool: tool, status: .planned) }
}
@MainActor private final class UnwiredEntryStub: CommunitySettingsIntegration {
    var settingsMenuItem: NSMenuItem { fatalError("No menu should be constructed by a wiring check") }
    var restores = 0, pauseRestore = false
    var restoreGate: CheckedContinuation<Void, Never>?
    func restorePreferences() async {
        restores += 1
        if pauseRestore { await withCheckedContinuation { restoreGate = $0 } }
    }
    func suspend() {}
}
@MainActor final class ConnectionIntegrationTests: XCTestCase {
    private func application() throws -> SettingsApplicationCoordinator {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("connection-integration-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return SettingsApplicationCoordinator(store: try SettingsStore(url: root.appendingPathComponent("preferences.json")), apply: { _ in })
    }
    func testConstructionHasNoInspectionMutationOrSurfaceAndDefaultIsUnavailable() throws {
        let application = try application(), fake = ConnectionBackendFake(), surface = ConnectionSurfaceFake()
        var factories = 0
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected navigation") },
            makeFirstRun: { editor in XCTAssertTrue(editor === application.editor); factories += 1; return surface })
        XCTAssertEqual(application.editor.connections.phase, .unavailable)
        XCTAssertEqual(factories, 0); XCTAssertEqual(fake.detects, 0); XCTAssertEqual(fake.mutations, 0)
        flow.dispose(); XCTAssertFalse(application.editor.canPresentFirstRun)
    }
    func testFreshRestoreReachesExistingFirstRunWithSameEditorAndOnlyInspects() async throws {
        let application = try application(), backend = ConnectionBackendFake(), surface = ConnectionSurfaceFake()
        let editor = application.editor; var factories = 0, activations = 0
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true },
            showSettings: { _ in XCTFail("fresh setup should use first run") }, activate: { activations += 1 },
            makeFirstRun: { current in XCTAssertTrue(current === editor); factories += 1; return surface })
        await flow.restoreFirstRunIfNeeded()
        XCTAssertEqual(backend.detects, 1); XCTAssertEqual(backend.mutations, 0)
        // G3-37: the launch must bring the app and its key window forward together.
        XCTAssertEqual(factories, 1); XCTAssertEqual(surface.shows, 1); XCTAssertEqual(activations, 1, "the launch's first run comes to the front")
        XCTAssertEqual(surface.raises, 1, "the launch's first run window is raised above the front app")
        await flow.restoreFirstRunIfNeeded()
        // Owner 11-12 (E1): the page is already up, so a restore only refreshes admission and never re-shows it.
        XCTAssertEqual(surface.shows, 1, "a page that is already up is not re-shown"); XCTAssertEqual(activations, 1, "a restore after a wake takes no focus")
        XCTAssertEqual(surface.raises, 1, "a restore after a wake is not raised over other apps")
        await flow.openFirstRun(); XCTAssertEqual(factories, 1); XCTAssertEqual(surface.shows, 2); XCTAssertEqual(activations, 2)
        XCTAssertEqual(surface.raises, 2, "an explicit open is raised too")
        flow.dispose()
    }
    func testSecondFreshProfileActivatesOnceAfterTheWindowMakesTheAppRegular() async throws {
        // #4080: two distinct profiles, with Finder still active on the second launch.
        for start in 1...2 {
            let settings = try application(), surface = ConnectionSurfaceFake()
            var policy: NSApplication.ActivationPolicy = .accessory
            var active = start == 1
            var events: [String] = []
            surface.onShow = {
                events.append("show")
                policy = .regular
                // A policy flip can leave the window visible while another app is frontmost.
                if start == 2 { active = false }
            }
            surface.onRaise = {
                events.append("key")
                XCTAssertTrue(active, "start \(start): the app must be active when the window becomes key")
            }
            let flow = try CommunityConnectionFlow(application: settings, canPresent: { true },
                showSettings: { _ in XCTFail("unexpected Settings") }, activate: {
                    events.append("activate")
                    XCTAssertEqual(policy, .regular)
                    active = policy == .regular
                }, makeFirstRun: { _ in surface })
            await flow.presentSetupAtLaunch()
            XCTAssertEqual(events, ["show", "activate", "key"])
            XCTAssertTrue(active)
            await flow.restoreFirstRunIfNeeded()
            XCTAssertEqual(events, ["show", "activate", "key"])
            flow.dispose()
        }
    }
    func testAShownPageIsSavedAndAClosedOneIsNotShownAgain() async throws {
        let application = try application(), surface = ConnectionSurfaceFake(); var closed = 0
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        flow.onSetupClosed = { closed += 1 }
        await flow.presentSetupAtLaunch()
        XCTAssertEqual(surface.shows, 1); XCTAssertTrue(flow.isPresentingSetup)
        let saved = await application.editor.store.snapshot()
        XCTAssertTrue(saved.preferences.onboarding.completed, "saved while the page is up")
        surface.onClosed?()
        XCTAssertFalse(flow.isPresentingSetup); XCTAssertEqual(closed, 1)
        await flow.restoreFirstRunIfNeeded(); await flow.presentSetupAtLaunch()
        XCTAssertEqual(surface.shows, 1)
        flow.dispose()
        let relaunched = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        await relaunched.presentSetupAtLaunch(); await relaunched.restoreFirstRunIfNeeded()
        XCTAssertEqual(surface.shows, 1, "the invitation appears once")
        relaunched.dispose()
    }
    /// The engine's ready signal restores in the background. It must not swallow the press that is opening the page.
    func testARestoreDuringTheUsersOpenDoesNotDropThePress() async throws {
        let application = try application(), surface = ConnectionSurfaceFake()
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        await flow.presentSetupAtLaunch()
        surface.onClosed?()
        var restores = 0
        flow.admit = { [weak flow] in restores += 1; await flow?.restoreFirstRunIfNeeded(); return true }
        await flow.openFirstRun(tool: "codex")
        XCTAssertEqual(restores, 1); XCTAssertEqual(surface.shows, 2)
        // A lock during the open still ends it, and the ended press does not hold later restores back.
        surface.onClosed?()
        flow.admit = { [weak flow] in flow?.suspend(); return true }
        await flow.openFirstRun()
        XCTAssertEqual(surface.shows, 2)
        flow.admit = { true }
        await flow.openFirstRun(); flow.suspend()
        await flow.restoreFirstRunIfNeeded()
        XCTAssertEqual(surface.shows, 4, "an interrupted page still comes back")
        flow.dispose()
    }
    /// Reopening the app while the page is up inspects first. A close during that wait is the later word: it stays closed.
    func testAPageClosedWhileAReopenStillInspectsStaysClosed() async throws {
        let application = try application(), backend = ConnectionBackendFake(), surface = ConnectionSurfaceFake(); var activations = 0
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true },
            showSettings: { _ in XCTFail("unexpected") }, activate: { activations += 1 }, makeFirstRun: { _ in surface })
        await flow.presentSetupAtLaunch()
        XCTAssertEqual(surface.shows, 1)
        backend.pauseDetect = true
        let reopen = Task { await flow.reopenSetup() }
        for _ in 0..<100 where backend.detectGate == nil { await Task.yield() }
        let gate = try XCTUnwrap(backend.detectGate)
        surface.onClosed?()
        gate.resume(returning: backend.snapshot)
        await reopen.value
        XCTAssertEqual(surface.shows, 1, "the closed page stays closed")
        XCTAssertEqual(activations, 1)
        XCTAssertFalse(flow.isPresentingSetup)
        backend.pauseDetect = false
        await flow.reopenSetup()
        XCTAssertEqual(surface.shows, 2, "the next press opens it again")
        flow.dispose()
    }
    func testSleepTakesAnOpenPageAwayAndBringsItBackWithoutTakingFocus() async throws {
        let application = try application(), surface = ConnectionSurfaceFake(); var activations = 0
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            activate: { activations += 1 }, makeFirstRun: { _ in surface })
        await flow.presentSetupAtLaunch()
        flow.suspend()
        XCTAssertEqual(surface.hides, 1); XCTAssertTrue(flow.interrupted)
        await flow.restoreFirstRunIfNeeded()
        XCTAssertEqual(surface.shows, 2); XCTAssertEqual(activations, 1)
        surface.onClosed?(); flow.suspend()
        await flow.restoreFirstRunIfNeeded()
        XCTAssertEqual(surface.shows, 2, "closed before the sleep: it stays closed")
        flow.dispose()
    }
    func testAPageThatIsNotAdmittedIsNeitherShownNorCountedAsShown() async throws {
        let application = try application(), surface = ConnectionSurfaceFake(); var admitted = false
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        flow.admit = { admitted }
        await flow.presentSetupAtLaunch(); await flow.restoreFirstRunIfNeeded(); await flow.openFirstRun()
        XCTAssertEqual(surface.shows, 0); XCTAssertEqual(surface.prepares, 0)
        var saved = await application.editor.store.snapshot()
        XCTAssertFalse(saved.preferences.onboarding.completed)
        admitted = true
        await flow.reopenSetup()
        XCTAssertEqual(surface.shows, 1)
        saved = await application.editor.store.snapshot()
        XCTAssertTrue(saved.preferences.onboarding.completed)
        flow.dispose()
    }
    func testExistingFirstRunActionReachesSurfaceWithoutTakingSystemEffectReceiver() async throws {
        let application = try application(), surface = ConnectionSurfaceFake()
        await application.reload(); var hostRequests = 0
        application.editor.onHostRequest = { _ in hostRequests += 1 }
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        try application.editor.request(.previewFirstRun)
        for _ in 0..<100 where surface.shows == 0 { await Task.yield() }
        XCTAssertEqual(surface.shows, 1); XCTAssertEqual(hostRequests, 0)
        flow.dispose()
    }
    /// #2976: the page's own "shown" record, or any other save, may still be open when the user asks for the page.
    /// Opening it writes nothing, so that save does not refuse it; an action that leaves the app still waits.
    func testFirstRunOpensWhileASaveIsStillOpen() async throws {
        let application = try application(), surface = ConnectionSurfaceFake()
        await application.reload()
        let flow = try CommunityConnectionFlow(application: application, canPresent: { true }, showSettings: { _ in XCTFail("unexpected") },
            makeFirstRun: { _ in surface })
        let held = expectation(description: "save held open")
        var release: CheckedContinuation<Void, Never>?
        let observer = application.editor.observeCommittedEdits { _ in
            await withCheckedContinuation { release = $0; held.fulfill() }
        }
        let save = Task { try await application.editor.commit(SettingsB20Edit.theme(.night)) }
        await fulfillment(of: [held], timeout: 2)
        XCTAssertTrue(application.editor.isSaving)
        XCTAssertThrowsError(try application.editor.request(.openLink(.website))) {
            XCTAssertEqual($0 as? SettingsEditorError, .editInProgress)
        }
        try application.editor.request(.previewFirstRun)
        for _ in 0..<100 where surface.shows == 0 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(surface.shows, 1)
        XCTAssertTrue(application.editor.isSaving, "The page opened before the save ended")
        // Removing the observer settles the delivery, so the save ends; the held call is resumed after it.
        application.editor.removeCommitObserver(observer)
        release?.resume()
        _ = try await save.value
        flow.dispose()
    }
    func testLifecycleLossDuringPreparationDoesNotShowOrActivate() async throws {
        let application = try application(), surface = ConnectionSurfaceFake(); var active = true, activations = 0
        var flow: CommunityConnectionFlow?
        surface.onPrepare = { active = false; flow?.suspend() }
        flow = try CommunityConnectionFlow(application: application, canPresent: { active }, showSettings: { _ in XCTFail("unexpected") },
            activate: { activations += 1 }, makeFirstRun: { _ in surface })
        await flow!.openFirstRun()
        XCTAssertEqual(surface.shows, 0); XCTAssertEqual(activations, 0); XCTAssertEqual(surface.hides, 1)
        flow!.dispose()
    }
    func testCompletedSetupRoutesActionableMissingDataToConnectionsOrAbout() async throws {
        let application = try application(), surface = ConnectionSurfaceFake(), backend = ConnectionBackendFake()
        await application.reload()
        try await application.editor.recordFirstRunShown()
        var panes: [String?] = [], factories = 0
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true }, showSettings: { panes.append($0) },
            makeFirstRun: { _ in factories += 1; return surface })
        await flow.restoreFirstRunIfNeeded(); XCTAssertEqual(backend.detects, 1); XCTAssertEqual(factories, 0)
        let allow = try XCTUnwrap(CommunityConnectionNextStep.forReason(.noConsent))
        XCTAssertEqual(allow.title.chinese, "授权读取")
        let action = flow.action(for: allow); action()
        for _ in 0..<100 where panes.isEmpty { await Task.yield() }
        XCTAssertEqual(panes.count, 1); XCTAssertEqual(panes[0], "subscriptions")
        await flow.perform(.about); XCTAssertEqual(panes.last!, "about")
        XCTAssertEqual(backend.mutations, 0); XCTAssertEqual(factories, 0)
        XCTAssertNil(CommunityConnectionNextStep.forReason(.fresh)); flow.dispose()
    }
    func testFactProjectionUsesVerifiedRefsAndKeepsSamePreferencesAndSafeAboutInput() async throws {
        let application = try application(); await application.reload()
        let store = application.editor.store, surface = ConnectionSurfaceFake()
        let flow = try CommunityConnectionFlow(application: application, canPresent: { false }, showSettings: { _ in XCTFail("not visible") }, makeFirstRun: { _ in surface })
        let snapshot = try SettingsConnectionSnapshot(consentGeneration: 3,
            tools: [.init(tool: .codex, authorization: .noConsent, connection: .off, quota: .stale, binding: .verified(references: ["verified-a"]))],
            subscriptions: [.init(reference: "verified-a", tool: .codex, name: .init("Synthetic plan", "合成方案"))])
        let notice = SettingsLicenseNotice(component: "Fixture component", license: "MIT", text: "Synthetic notice")
        flow.apply(.init(connections: snapshot, about: .init(appVersion: "1.2.3"), licenseNotices: [notice]))
        XCTAssertTrue(application.editor.store === store); XCTAssertEqual(application.editor.context.subscriptions.map(\.id), ["verified-a"])
        XCTAssertEqual(application.editor.context.subscriptions.first?.source, .stale)
        XCTAssertEqual(application.editor.context.licenseNotices, [notice]); XCTAssertEqual(application.editor.context.about.version, "1.2.3")
        try await application.editor.commit(.visible("verified-a", false))
        XCTAssertEqual(application.editor.connections.snapshot, snapshot); XCTAssertEqual(application.editor.context.subscriptions.count, 1)
        flow.dispose()
    }
    func testNewerFactsCannotBeOverwrittenByStaleApplicationInput() async throws {
        let application = try application(), surface = ConnectionSurfaceFake()
        let flow = try CommunityConnectionFlow(application: application, canPresent: { false }, showSettings: { _ in }, makeFirstRun: { _ in surface })
        let current = try SettingsConnectionSnapshot(consentGeneration: 8, tools: [.init(tool: .codex, authorization: .denied)])
        flow.apply(.init(connections: current, about: .init(appVersion: "2.0.0")))
        flow.apply(.init(connections: try SettingsConnectionSnapshot(consentGeneration: 7), about: .init(appVersion: "1.0.0")))
        XCTAssertEqual(application.editor.connections.snapshot, current); XCTAssertEqual(application.editor.context.about.version, "2.0.0")
        flow.dispose()
    }
    func testActualIntegrationEntryRefusesAbsentBackendAndCheckRejectsOldEntry() throws {
        let application = try application()
        let flow = try CommunityConnectionFlow(application: application, canPresent: { false }, showSettings: { _ in })
        XCTAssertThrowsError(try CommunityConnectionIntegration(base: UnwiredEntryStub(), flow: flow)) {
            XCTAssertEqual($0 as? CommunityConnectionWiringError, .backendMissing)
        }
        XCTAssertThrowsError(try CommunityConnectionWiring.requireInstalled(UnwiredEntryStub(), application: application, backend: ConnectionBackendFake())) {
            XCTAssertEqual($0 as? CommunityConnectionWiringError, .entryMissing)
        }
        flow.dispose()
    }
    func testEntryWiringCheckUsesReturnedIntegrationAndSameApplication() throws {
        let application = try application(), backend = ConnectionBackendFake()
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { false }, showSettings: { _ in })
        let entry = try CommunityConnectionIntegration(base: UnwiredEntryStub(), flow: flow)
        XCTAssertNoThrow(try CommunityConnectionWiring.requireInstalled(entry, application: application, backend: backend))
        XCTAssertThrowsError(try CommunityConnectionWiring.requireInstalled(entry, application: self.application(), backend: backend)) {
            XCTAssertEqual($0 as? CommunityConnectionWiringError, .differentApplication)
        }
        XCTAssertThrowsError(try CommunityConnectionWiring.requireInstalled(entry, application: application, backend: ConnectionBackendFake())) {
            XCTAssertEqual($0 as? CommunityConnectionWiringError, .differentBackend)
        }
        XCTAssertEqual(backend.detects, 0); XCTAssertEqual(backend.mutations, 0)
        flow.dispose()
    }
    func testCompletedOnboardingRestartRestoresCanonicalAdmissionExactlyOnceWithoutAWindow() async throws {
        let application = try application(); await application.reload()
        try await application.editor.recordFirstRunShown()
        let backend = ConnectionBackendFake(), base = UnwiredEntryStub(); var surfaces = 0
        backend.snapshot = try .init(consentGeneration: 7, tools: [.init(tool: .codex, authorization: .allowed)], mode: .automatic)
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { false }, showSettings: { _ in XCTFail("unexpected window") },
            makeFirstRun: { _ in surfaces += 1; return ConnectionSurfaceFake() })
        let entry = try CommunityConnectionIntegration(base: base, flow: flow)
        async let first: Void = entry.restorePreferences()
        async let second: Void = entry.restorePreferences()
        _ = await (first, second); await entry.restorePreferences()
        XCTAssertEqual(base.restores, 1); XCTAssertEqual(backend.detects, 1)
        XCTAssertEqual(application.editor.connections.snapshot, backend.snapshot)
        XCTAssertEqual(application.editor.connections.snapshot?.mode, .automatic); XCTAssertEqual(surfaces, 0)
        flow.dispose()
    }
    func testIncompleteEntryRestoreInspectsOnceAndThenShowsFirstRun() async throws {
        let application = try application(), backend = ConnectionBackendFake(), base = UnwiredEntryStub(), surface = ConnectionSurfaceFake()
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true }, showSettings: { _ in }, makeFirstRun: { _ in surface })
        let entry = try CommunityConnectionIntegration(base: base, flow: flow)
        await entry.restorePreferences(); await entry.restorePreferences()
        XCTAssertEqual(backend.detects, 1); XCTAssertEqual(surface.shows, 1); XCTAssertEqual(backend.mutations, 0)
        flow.dispose()
    }
    func testSuspensionDuringBaseRestoreCannotInspectOrReopenLate() async throws {
        let application = try application(), backend = ConnectionBackendFake(), base = UnwiredEntryStub(), surface = ConnectionSurfaceFake()
        base.pauseRestore = true
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true }, showSettings: { _ in }, makeFirstRun: { _ in surface })
        let entry = try CommunityConnectionIntegration(base: base, flow: flow)
        let pending = Task { await entry.restorePreferences() }
        for _ in 0..<100 where base.restoreGate == nil { await Task.yield() }
        let gate = try XCTUnwrap(base.restoreGate); entry.suspend(); gate.resume(); await pending.value
        XCTAssertEqual(backend.detects, 0); XCTAssertEqual(surface.shows, 0)
        flow.dispose()
    }
    func testSuspensionDuringCanonicalInspectionCannotPublishOrReopenLate() async throws {
        let application = try application(), backend = ConnectionBackendFake(), surface = ConnectionSurfaceFake()
        backend.pauseDetect = true
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true }, showSettings: { _ in }, makeFirstRun: { _ in surface })
        let entry = try CommunityConnectionIntegration(base: UnwiredEntryStub(), flow: flow)
        let pending = Task { await entry.restorePreferences() }
        for _ in 0..<100 where backend.detectGate == nil { await Task.yield() }
        let gate = try XCTUnwrap(backend.detectGate); entry.suspend()
        gate.resume(returning: try .init(consentGeneration: 9, tools: [.init(tool: .codex, authorization: .allowed)], mode: .automatic))
        await pending.value
        XCTAssertEqual(backend.detects, 1); XCTAssertNil(application.editor.connections.snapshot); XCTAssertEqual(surface.shows, 0)
        flow.dispose()
    }
    func testUnavailableComponentHasOneLocalAboutActionAndNoServiceRetry() async throws {
        let application = try application(), backend = ConnectionBackendFake(), surface = ConnectionSurfaceFake()
        backend.settingsConnectionAvailability = .init(reason: .componentUnverified)
        var panes: [String?] = []
        let flow = try CommunityConnectionFlow(application: application, backend: backend, canPresent: { true }, showSettings: { panes.append($0) }, makeFirstRun: { _ in surface })
        let entry = try CommunityConnectionIntegration(base: UnwiredEntryStub(), flow: flow)
        await entry.restorePreferences(); await entry.restorePreferences()
        XCTAssertEqual(backend.detects, 0); XCTAssertEqual(backend.mutations, 0)
        XCTAssertEqual(application.editor.connections.phase, .unavailable); XCTAssertEqual(surface.shows, 1)
        XCTAssertTrue(application.editor.canPresentConnectionHelp)
        try application.editor.requestConnectionHelp()
        for _ in 0..<100 where panes.isEmpty { await Task.yield() }
        XCTAssertEqual(panes.count, 1); XCTAssertEqual(panes[0], "about")
        XCTAssertEqual(backend.detects, 0); XCTAssertEqual(backend.mutations, 0)
        flow.dispose(); XCTAssertFalse(application.editor.canPresentConnectionHelp)
    }
}
