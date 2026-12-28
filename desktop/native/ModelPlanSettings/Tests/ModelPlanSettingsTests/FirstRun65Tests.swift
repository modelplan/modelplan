// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class FirstRun65Tests: XCTestCase {
    private func file() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("modelplan-first65-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }; return dir.appendingPathComponent("preferences.json")
    }
    func testCurrentFlowIsOnePageWithoutTourOrPractice() {
        XCTAssertEqual(OnboardingDefinition.task65.steps.count, 1)
        XCTAssertEqual(OnboardingDefinition.task65.steps[0].capabilities, [])
        XCTAssertEqual(OnboardingState().step, .setup)
    }
    /// #2976: shown is remembered across launches. The page has no login choice, so none is claimed or registered.
    func testAShownPageIsRememberedAndClaimsNoLoginOrReaderChoice() async throws {
        for (login, kept) in [(LoginServiceState.notRegistered, false), (.unavailable, false), (.requiresApproval, true), (.enabled, true)] {
            let url = try file(), store = try SettingsStore(url: url), initial = await store.snapshot()
            XCTAssertFalse(initial.preferences.onboarding.completed)
            let saved = try await store.recordFirstRunShown(login: login, expectedRevision: initial.revision)
            XCTAssertTrue(saved.preferences.onboarding.completed)
            let restart = try SettingsStore(url: url), restored = await restart.snapshot()
            XCTAssertTrue(restored.preferences.onboarding.completed, "a second launch does not show the invitation again")
            XCTAssertEqual(restored.preferences.openAtLogin, kept, "\(login)")
            XCTAssertEqual(restored.preferences.readerConsent, .init()); XCTAssertFalse(restored.preferences.notifications.optedIn)
        }
    }
    func testAFailedOrStaleSaveDoesNotCountAsShown() async throws {
        let store = try SettingsStore(url: file()), initial = await store.snapshot()
        try await store.update { $0.openAtLogin = false }
        do {
            _ = try await store.recordFirstRunShown(login: .enabled, expectedRevision: initial.revision)
            XCTFail("a stale save must not count")
        } catch { XCTAssertEqual(error as? SettingsError, .staleRevision) }
        let snapshot = await store.snapshot(); XCTAssertFalse(snapshot.preferences.onboarding.completed); XCTAssertFalse(snapshot.preferences.openAtLogin)
        let brokenURL = try file(), broken = try SettingsStore(url: brokenURL)
        try FileManager.default.createDirectory(at: brokenURL, withIntermediateDirectories: true)
        do {
            _ = try await broken.recordFirstRunShown(login: .enabled, expectedRevision: 0)
            XCTFail("a failed save must not count")
        } catch {}
        let unchanged = await broken.snapshot(); XCTAssertFalse(unchanged.preferences.onboarding.completed); XCTAssertEqual(unchanged.revision, 0)
    }
    func testLegacyFinishedAndUnfinishedProgressSafelyAdoptSinglePageKeepingFalseChoice() async throws {
        for completed in [false,true] {
            let url = try file(), raw = "{\"schemaVersion\":1,\"preferences\":{\"openAtLogin\":false,\"onboarding\":{\"step\":3,\"completed\":\(completed)}}}"
            try Data(raw.utf8).write(to: url)
            let store = try SettingsStore(url: url), snapshot = await store.snapshot()
            XCTAssertEqual(snapshot.preferences.onboarding.step, .setup); XCTAssertEqual(snapshot.preferences.onboarding.completed, completed)
            XCTAssertFalse(snapshot.preferences.openAtLogin); XCTAssertEqual(snapshot.preferences.readerConsent, .init())
            XCTAssertTrue(snapshot.preferences.helpHints.seen.isEmpty); XCTAssertEqual(try String(contentsOf: url), raw)
        }
    }
    func testReaderChoicesPersistOnlyAllowedConsentWithoutClaimingReaderActivation() async throws {
        let url = try file(), store = try SettingsStore(url: url)
        try await store.update { $0.readerConsent.cursor = true; $0.openAtLogin = false }
        let restart = try SettingsStore(url: url), snapshot = await restart.snapshot()
        let rows = ReaderSetting.project(consent: snapshot.preferences.readerConsent, observations: [:])
        XCTAssertTrue(rows.allSatisfy { $0.observation == .unknown })
        XCTAssertEqual(rows.first { $0.id == .cursor }?.consent, true)
        XCTAssertFalse(snapshot.preferences.openAtLogin); XCTAssertFalse(snapshot.preferences.notifications.optedIn)
        XCTAssertEqual(try JSONDecoder().decode(ReaderConsent.self, from: Data("{}".utf8)), .init())
        XCTAssertThrowsError(try JSONDecoder().decode(ReaderConsent.self, from: Data("{\"cursor\":\"true\"}".utf8)))
    }
    func testHintStatePersistsAndResetKeepsLoginConsentAndCompletedFirstRun() async throws {
        let url = try file(), store = try SettingsStore(url: url)
        try await store.update { p in
            p.openAtLogin = false; p.readerConsent.cursor = true; p.onboarding.next()
            p.helpHints = .init(seen: Set(FirstUseHintKind.allCases), opens: 2, reveals: 2)
        }
        let restart = try SettingsStore(url: url), loaded = await restart.snapshot()
        XCTAssertEqual(loaded.preferences.helpHints.seen, Set(FirstUseHintKind.allCases))
        let reset = try await restart.resetFirstUseHints(expectedRevision: loaded.revision)
        XCTAssertEqual(reset.preferences.helpHints, .init()); XCTAssertFalse(reset.preferences.openAtLogin)
        XCTAssertTrue(reset.preferences.readerConsent.cursor); XCTAssertTrue(reset.preferences.onboarding.completed)
    }
    func testLegacyHintMigrationWritesOnlyCanonicalCountersOnNextCommit() async throws {
        let url = try file()
        let raw = #"{"schemaVersion":1,"preferences":{"openAtLogin":false,"readerConsent":{"cursor":true},"helpHints":{"seen":["ignition"],"cockpitOpens":2,"hasPinned":true}}}"#
        try Data(raw.utf8).write(to: url)
        let store = try SettingsStore(url: url), loaded = await store.snapshot()
        XCTAssertEqual(loaded.preferences.helpHints.opens, 2); XCTAssertEqual(loaded.preferences.helpHints.reveals, 0)
        XCTAssertFalse(loaded.preferences.openAtLogin); XCTAssertTrue(loaded.preferences.readerConsent.cursor)
        XCTAssertEqual(try String(contentsOf: url), raw)
        try await store.update { $0.showDock = false }
        let stored = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String:Any])
        let prefs = try XCTUnwrap(stored["preferences"] as? [String:Any])
        let hints = try XCTUnwrap(prefs["helpHints"] as? [String:Any])
        XCTAssertEqual(Set(hints.keys), ["seen","opens","reveals"])
        let reloaded = try SettingsStore(url: url), snapshot = await reloaded.snapshot()
        XCTAssertEqual(snapshot.preferences.helpHints.seen, [.ignition]); XCTAssertFalse(snapshot.preferences.openAtLogin)
        XCTAssertTrue(snapshot.preferences.readerConsent.cursor); XCTAssertFalse(snapshot.preferences.showDock)
    }
    func testLoginRequestsOnlyFollowSuccessfulExplicitCommitsNotSystemObservationOrRestore() async throws {
        let store = try SettingsStore(url: file())
        for state in [LoginServiceState.notRegistered,.requiresApproval,.unavailable,.enabled] {
            XCTAssertNil(LoginServicePolicy.request(choice: true, observed: state, reason: .systemObservation))
            XCTAssertNil(LoginServicePolicy.request(choice: true, observed: state, reason: .restoration))
        }
        var caps = SettingsCapabilities(); caps.login = .notRegistered
        let saved = try await store.commitOpenAtLogin(true, capabilities: caps, expectedRevision: 0)
        XCTAssertEqual(saved.request, .setLoginEnabled(true)); XCTAssertEqual(saved.observedState, .notRegistered)
        caps.login = .requiresApproval
        let pending = try await store.commitOpenAtLogin(true, capabilities: caps, expectedRevision: saved.revision)
        XCTAssertNil(pending.request); XCTAssertEqual(pending.observedState, .requiresApproval)
        caps.login = .unavailable
        let unavailable = try await store.commitOpenAtLogin(false, capabilities: caps, expectedRevision: pending.revision)
        XCTAssertNil(unavailable.request); XCTAssertFalse(unavailable.snapshot.preferences.openAtLogin)
        XCTAssertEqual(unavailable.observedState, .unavailable)
    }
}
