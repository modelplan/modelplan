// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
import CryptoKit
import WebKit
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanDock
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Owner D39/D-E (#611 Q1/Q2): an owner test package must actually load the cockpit page, not only enable the menu item.
/// The bundle is shaped exactly as `package-neutral.sh --owner-test` writes it: unverified consent identity, real CLI
/// as the bundled helper with both pins, the canonical official page in Resources/Cockpit, the entry flag and the
/// owner-test marker. The release shape is the same bundle without the marker; its page must be refused.
extension CommunityCockpitEntryTests {
    static func repoRoot() -> URL {
        var repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<8 where !FileManager.default.fileExists(atPath: repo.appendingPathComponent("desktop/cockpit/build.mjs").path) {
            repo.deleteLastPathComponent()
        }
        return repo
    }

    static func ownerTestShapedApp(at root: URL, helper: URL, ownerTest: Bool, official: URL, edition: String = "official") throws -> URL {
        let app = root.appendingPathComponent("ModelPlan Community.app"), contents = app.appendingPathComponent("Contents")
        let fm = FileManager.default
        for dir in ["MacOS", "Helpers", "Resources"] {
            try fm.createDirectory(at: contents.appendingPathComponent(dir), withIntermediateDirectories: true)
        }
        let bundled = contents.appendingPathComponent("Helpers/modelplan")
        try fm.copyItem(at: helper, to: bundled)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: bundled.path)
        let digest = SHA256.hash(data: try Data(contentsOf: bundled)).map { String(format: "%02x", $0) }.joined()
        try Data((digest + "\n").utf8).write(to: contents.appendingPathComponent("Resources/modelplan.sha256"))
        try fm.copyItem(at: official, to: contents.appendingPathComponent("Resources/Cockpit"))
        try JSONSerialization.data(withJSONObject: ["edition": edition, "stage": "owner-test"])
            .write(to: contents.appendingPathComponent("Resources/build-edition.json"))
        var info: [String: Any] = ["CFBundleIdentifier": "org.modelplan.community.swift.scaffold", "CFBundleExecutable": "ModelPlanCommunity",
                                   "CFBundlePackageType": "APPL", "ModelPlanCockpitEntryEnabled": true,
                                   "ModelPlanPublicSource": String(repeating: "a", count: 40), "ModelPlanBundledHelperSHA256": digest]
        if ownerTest { info[CommunityConsentBundleIdentity.ownerTestKey] = true }
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
        return app
    }

    /// D770: the official package `package-neutral.sh --beta-cockpit` writes for the beta channel: the release consent
    /// identity (helper version, source pins, bundled helper pin), the canonical page in Resources/Cockpit, the entry
    /// flag and `ModelPlanUpdateChannel`, and NO owner-test marker. `channel: "stable", entryOpen: false` is the stable
    /// package's shape (`package-neutral.sh` without a mode, updater on), which ships no page.
    static func betaReleaseShapedApp(at root: URL, helper: URL, official: URL?, channel: String = "beta", entryOpen: Bool = true) throws -> URL {
        let app = root.appendingPathComponent("ModelPlan.app"), contents = app.appendingPathComponent("Contents")
        let fm = FileManager.default
        for dir in ["MacOS", "Helpers", "Resources"] {
            try fm.createDirectory(at: contents.appendingPathComponent(dir), withIntermediateDirectories: true)
        }
        let bundled = contents.appendingPathComponent("Helpers/modelplan")
        try fm.copyItem(at: helper, to: bundled)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: bundled.path)
        let digest = SHA256.hash(data: try Data(contentsOf: bundled)).map { String(format: "%02x", $0) }.joined()
        try Data((digest + "\n").utf8).write(to: contents.appendingPathComponent("Resources/modelplan.sha256"))
        if let official {
            try fm.copyItem(at: official, to: contents.appendingPathComponent("Resources/Cockpit"))
            try JSONSerialization.data(withJSONObject: ["edition": "official", "stage": "beta"])
                .write(to: contents.appendingPathComponent("Resources/build-edition.json"))
        }
        let info: [String: Any] = ["CFBundleIdentifier": "ai.modelplan.app", "CFBundleExecutable": "ModelPlan", "CFBundlePackageType": "APPL",
                                   "ModelPlanEdition": "official", "ModelPlanCockpitEntryEnabled": entryOpen, "ModelPlanUpdateChannel": channel,
                                   "SUFeedURL": "https://updates.modelplan.ai/macos/appcast.xml",
                                   "ModelPlanPublicSource": String(repeating: "a", count: 40), "ModelPlanBundledHelperSHA256": digest,
                                   "ModelPlanHelperVersion": CommunityConsentBundleIdentity.version,
                                   "ModelPlanSourceHelperSHA256ByArchitecture": CommunityConsentBundleIdentity.sourceSHA256ByArchitecture]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
        return app
    }

    /// Identity gate only: no CLI, no window. Runs in every leg.
    func testOwnerTestIdentityAdmitsOnlyTheMarkedPinnedBundle() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("owner-test-identity-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let helper = root.appendingPathComponent("helper"), page = root.appendingPathComponent("page")
        try FileManager.default.createDirectory(at: page, withIntermediateDirectories: true)
        try Data("synthetic helper".utf8).write(to: helper)
        try Data("synthetic page".utf8).write(to: page.appendingPathComponent("index.html"))
        for ownerTest in [true, false] {
            let app = try Self.ownerTestShapedApp(at: root.appendingPathComponent(String(ownerTest)), helper: helper, ownerTest: ownerTest, official: page)
            XCTAssertEqual(CommunityConsentBundleIdentity.matchesOwnerTest(bundle: app), ownerTest)
            XCTAssertFalse(CommunityConsentBundleIdentity.matches(bundle: app), "an owner test build stays unverified for consent")
            guard ownerTest else { continue }
            // A tampered helper, a closed entry or a missing pin each refuse the page.
            let plist = app.appendingPathComponent("Contents/Info.plist")
            let original = try Data(contentsOf: plist)
            var info = try XCTUnwrap(PropertyListSerialization.propertyList(from: original, format: nil) as? [String: Any])
            info["ModelPlanCockpitEntryEnabled"] = false
            try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: plist)
            XCTAssertFalse(CommunityConsentBundleIdentity.matchesOwnerTest(bundle: app))
            try original.write(to: plist)
            let bundled = app.appendingPathComponent("Contents/Helpers/modelplan")
            let bytes = try Data(contentsOf: bundled)
            try Data("tampered".utf8).write(to: bundled)
            XCTAssertFalse(CommunityConsentBundleIdentity.matchesOwnerTest(bundle: app))
            try bytes.write(to: bundled)
            try FileManager.default.removeItem(at: app.appendingPathComponent("Contents/Resources/modelplan.sha256"))
            XCTAssertFalse(CommunityConsentBundleIdentity.matchesOwnerTest(bundle: app))
        }
    }

    @MainActor func testD709ReleasePackageKeepsOriginalGreyOrDefaultGraphiteAtOpenAndLive() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("release-skin-" + UUID().uuidString)
            .resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let helper = root.appendingPathComponent("synthetic-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let official = root.appendingPathComponent("synthetic-page")
        try FileManager.default.createDirectory(at: official, withIntermediateDirectories: true)

        for expected in [CockpitAppearance.Skin.graphite, .grey] {
            let fixture = root.appendingPathComponent(expected.rawValue)
            let bundle = try Self.ownerTestShapedApp(at: fixture, helper: helper, ownerTest: false, official: official)
            let support = fixture.appendingPathComponent("support")
            if expected == .grey {
                let oldStore = try EngineRowsEntry.makeSettingsStore(applicationSupport: support, preferredLanguages: ["en"])
                _ = try await oldStore.update { $0.skin = .grey }
            }
            let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: support, preferredLanguages: ["en"])
            let owner = CockpitConsoleOwner(bundle: bundle, settingsStore: settings)
            let snapshot = await settings.snapshot()
            XCTAssertEqual(snapshot.preferences.skin.rawValue, expected.rawValue)
            let rows = try SettingsCatalogue.rows(preferences: snapshot.preferences, context: .init(), pane: .appearance)
            XCTAssertFalse(rows.contains { $0.key == .skin })
            owner.adoptAppearance(snapshot, applied: nil)
            XCTAssertEqual(owner.appearance.skin, expected, "saved appearance at open")

            let coordinator = SettingsApplicationCoordinator(store: settings) { _ in }
            _ = try await settings.update { $0.language = .chinese }
            await coordinator.reload()
            let applied = try XCTUnwrap(coordinator.latest)
            let live = owner.cockpitAppearance(applied)
            XCTAssertEqual(live.locale, .zhCN)
            XCTAssertEqual(live.skin, expected, "saved appearance after an unrelated Settings update")
        }
    }

    #if MODELPLAN_TEST_ONLY_SPI
    /// The production page factory (`CockpitConsoleOwner.makePage`, which every menu and Dock route reaches through
    /// the coordinator) on the packaged shapes, then the real WKWebView page from the canonical official build.
    @MainActor func testOwnerTestPackageLoadsTheRealCockpitPageAndReleaseShapeRefusesIt() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path) else { throw XCTSkip("The real synthetic-test CLI is not available") }
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path),
              !CommunityCockpitApplicationFactory.manifestPins.isEmpty else { // pins exist only in a build that generated them
            throw XCTSkip("Build the canonical official cockpit and generate its pins (check-bundle-pins.py) first")
        }
        for ownerTest in [true, false] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("owner-test-page-" + UUID().uuidString)
                .resolvingSymlinksInPath()
            defer { try? FileManager.default.removeItem(at: root) }
            let app = try Self.ownerTestShapedApp(at: root, helper: URL(fileURLWithPath: path), ownerTest: ownerTest, official: official)
            let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
            let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
            let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic-owner-test", generation: 1)
            let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
            guard ownerTest else {
                XCTAssertThrowsError(try owner.makePage(context: context, executable: helper),
                                     "a release-shaped unverified bundle must not get a cockpit page")
                continue
            }
            let page = try owner.makePage(context: context, executable: helper)
            page.open()
            var state = "none"
            let deadline = ContinuousClock.now + .seconds(30)
            while ContinuousClock.now < deadline {
                if let web = page.verificationWebView {
                    let result: Any? = try? await web.evaluateJavaScript(
                        "document.querySelector('#cockpit[data-role=te-deck]')&&window.modelPlanCockpit?window.modelPlanCockpit.state():'none'")
                    if let value = result as? String, value != "none" { state = value; break }
                }
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTAssertNotEqual(state, "none", "the official page must load from Resources/Cockpit and mount the cockpit")
            page.discard()
        }
    }

    /// G3-42: the second open reuses the launch's check, so a stray file added later is not read again by the
    /// click; served files keep their own check, and a tampered one is still refused. A click right after
    /// `prepare()` is safe too: it either finds the finished check or checks on the spot.
    @MainActor func testG3_42BundleIsCheckedOncePerLaunchAndServedFilesStayChecked() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path),
              !CommunityCockpitApplicationFactory.manifestPins.isEmpty else { // pins exist only in a build that generated them
            throw XCTSkip("Build the canonical official cockpit and generate its pins (check-bundle-pins.py) first")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("g3-42-once-" + UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let synthetic = root.appendingPathComponent("synthetic-helper")
        try Data("synthetic helper".utf8).write(to: synthetic)
        let app = try Self.ownerTestShapedApp(at: root.appendingPathComponent("app"), helper: synthetic, ownerTest: true, official: official)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
        let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
        func context() throws -> CockpitEngineContext { try .init(sessionID: UUID(), storeEpoch: "synthetic-owner-test", generation: 1) }
        owner.prepare()
        for _ in 0..<500 where owner.verifiedBundle == nil { try await Task.sleep(for: .milliseconds(10)) }
        let verified = try XCTUnwrap(owner.verifiedBundle, "the launch check finishes without a click")
        let cockpit = app.appendingPathComponent("Contents/Resources/Cockpit")
        try Data("stray".utf8).write(to: cockpit.appendingPathComponent("stray.txt"))
        _ = try owner.makePage(context: context(), executable: helper)
        XCTAssertTrue(owner.verifiedBundle === verified, "the click reuses the launch check")
        XCTAssertThrowsError(try owner.makePage(context: context(), executable: synthetic), "the helper path is still checked on every open")
        try Data("tampered".utf8).write(to: cockpit.appendingPathComponent("index.html"))
        XCTAssertThrowsError(try verified.resource(path: "index.html"), "a served file is checked as it loads")
    }

    /// G3-42: where the time goes from a click to a ready page, on the production factory and the real
    /// WKWebView. Hosted-runner numbers are rough; compare stages and runs, never absolute targets.
    @MainActor func testG3_42OpenStageTimings() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path),
              !CommunityCockpitApplicationFactory.manifestPins.isEmpty else { // pins exist only in a build that generated them
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("g3-42-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root, helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
        let helper = app.appendingPathComponent("Contents/Helpers/modelplan")
        func ms(_ start: ContinuousClock.Instant) -> Int {
            let (seconds, attoseconds) = (ContinuousClock.now - start).components
            return Int(seconds) * 1000 + Int(attoseconds / 1_000_000_000_000_000)
        }
        for run in 1...4 {
            let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic-owner-test", generation: 1)
            let click = ContinuousClock.now
            let page = try owner.makePage(context: context, executable: helper)
            let factory = ms(click)
            var ready: Int?
            page.onReady = { if ready == nil { ready = ms(click) } }
            page.open()
            let opened = ms(click)
            let deadline = ContinuousClock.now + .seconds(30)
            while ready == nil, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(2)) }
            let resources = (try? await page.verificationWebView?.evaluateJavaScript("performance.getEntriesByType('resource').length")) as? Int
            print("G3-42-TIMING run=\(run) factoryMs=\(factory) openMs=\(opened) pageReadyMs=\(ready.map(String.init) ?? "timeout") resources=\(resources ?? -1)")
            XCTAssertNotNil(ready)
            page.discard()
        }
    }

    /// CKP-SHELL-25 / owner review 11-08 on the real page and panel: the cockpit window is clear around the hull. The
    /// panel and the web view paint no backing, and the web view's own rendering of the window is transparent at
    /// the corners outside the hull silhouette (the owner saw an opaque #1e1e1e slab).
    @MainActor func testCockpitWindowIsClearOutsideTheHull() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("clear-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root, helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic-owner-test", generation: 1)
        let page = try owner.makePage(context: context, executable: app.appendingPathComponent("Contents/Helpers/modelplan"))
        defer { page.discard() }
        page.verificationPlacement = (usable: CGRect(x: 0, y: 0, width: 1680, height: 1026), anchor: CGRect(x: 1100, y: 1026, width: 28, height: 24))
        page.open()
        let window = try XCTUnwrap(page.window), web = try XCTUnwrap(page.verificationWebView)
        let deadline = ContinuousClock.now + .seconds(30)
        var painted = false
        while !painted, ContinuousClock.now < deadline {
            painted = ((try? await web.evaluateJavaScript("!!document.documentElement.dataset.profile")) as? Bool) == true
            if !painted { try await Task.sleep(for: .milliseconds(50)) }
        }
        XCTAssertTrue(painted, "the page must be painted")
        XCTAssertFalse(window.isOpaque, "the panel is not opaque")
        XCTAssertEqual(window.backgroundColor?.alphaComponent ?? 1, 0, "the panel background is clear")
        XCTAssertFalse(window.hasShadow, "no window shadow around the hull, as in the study")
        XCTAssertFalse(web.isOpaque, "the web view paints no backing")
        XCTAssertEqual(web.value(forKey: "drawsBackground") as? Bool, false, "WebKit draws no backing of its own")
        XCTAssertEqual(web.underPageBackgroundColor.alphaComponent, 0, "nothing under the page")
        // The web view's own rendering of the window: corners and the reserve beside the bells are transparent.
        let image = try await web.takeSnapshot(configuration: nil)
        let rep = try XCTUnwrap(image.representations.compactMap { $0 as? NSBitmapImageRep }.first
            ?? image.cgImage(forProposedRect: nil, context: nil, hints: nil).map { NSBitmapImageRep(cgImage: $0) })
        let w = rep.pixelsWide, h = rep.pixelsHigh
        for (x, y) in [(1, 1), (w - 2, 1), (1, h - 2), (w - 2, h - 2)] {
            XCTAssertEqual(rep.colorAt(x: x, y: y)?.alphaComponent ?? 1, 0, accuracy: 0.01, "alpha at \(x),\(y) of \(w)x\(h)")
        }
    }


    /// D500: Auto fits the TE Deck on a short screen and restores full scale on a larger display.
    @MainActor func testD66AutoSizeFollowsTheScreenTheCockpitOpensOn() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("d66-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root, helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
        let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic-owner-test", generation: 1)
        let page = try owner.makePage(context: context, executable: app.appendingPathComponent("Contents/Helpers/modelplan"))
        defer { page.discard() }
        let air = CGRect(x: 0, y: 0, width: 1470, height: 490), external = CGRect(x: 0, y: 0, width: 2560, height: 1415)
        page.verificationPlacement = (usable: air, anchor: CGRect(x: 1100, y: air.maxY, width: 28, height: 24))
        page.open()
        let window = try XCTUnwrap(page.window), web = try XCTUnwrap(page.verificationWebView)
        for (screen, expected) in [(air, CGFloat(480) / 528), (external, 1), (air, CGFloat(480) / 528)] {
            page.verificationPlacement = (usable: screen, anchor: CGRect(x: 1100, y: screen.maxY, width: 28, height: 24))
            XCTAssertEqual(page.verificationLayout?.usesTE, true)
            XCTAssertEqual(page.verificationLayout?.scale, expected, "\(Int(screen.width)) pt wide")
            XCTAssertEqual(page.verificationLayout?.scale ?? 0, expected, accuracy: 1e-9, "\(Int(screen.width)) pt wide")
            XCTAssertEqual(window.frame.width, 580 * expected, accuracy: 1)
            XCTAssertEqual(web.pageZoom, expected, accuracy: 1e-6)
            XCTAssertEqual(page.verificationShellState?.tier, .tall)
        }
    }

    /// CKP-SHELL-07 / D66 through the normal entry (re-review of #712): the Settings "Full Panel size" a person commits
    /// reaches the real cockpit. The setting goes through the settings store and SettingsApplicationCoordinator into the
    /// console's applySettings, the page is opened by the coordinator, and the drawn scale and page zoom follow it, at
    /// open and live when the setting changes on an open cockpit.
    @MainActor func testCockpitSizeSettingReachesTheRealCockpitAtOpenAndLive() async throws {
        let official = Self.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path),
              FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("The real page needs the canonical official cockpit and the synthetic-test CLI")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("size-setting-" + UUID().uuidString).resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: root) }
        let app = try Self.ownerTestShapedApp(at: root, helper: URL(fileURLWithPath: path), ownerTest: true, official: official)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("support"), preferredLanguages: ["en"])
        _ = try await settings.update { $0.cockpitSize = .percent90 }
        var applied: [SettingsApplication] = []
        let settingsApp = SettingsApplicationCoordinator(store: settings) { applied.append($0) }
        await settingsApp.reload()
        let client = RouteClient(); await client.suspendCockpit()
        let composition = EngineDockMenuComposition(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:]), createsNativePanels: false, makeClient: { _, _ in client })
        let owner = CockpitConsoleOwner(bundle: app, settingsStore: settings)
        // A screen with room for the full TE Deck lets the saved preference alone set the scale.
        let air = CGRect(x: 0, y: 0, width: 1470, height: 1100)
        var page: CockpitWindowController?
        let coordinator = EngineCockpitCoordinator { context in
            let made = try owner.makePage(context: context, executable: app.appendingPathComponent("Contents/Helpers/modelplan"))
            made.verificationPlacement = (usable: air, anchor: CGRect(x: 1100, y: air.maxY, width: 28, height: 24))
            page = made; return made
        }
        coordinator.bind(client: client); owner.coordinator = coordinator
        let surface = SharedEngineCockpitConsole(owner: owner, composition: composition, isForeground: { true }, activate: {})
        surface.applySettings(try XCTUnwrap(applied.last))
        let sessionID = UUID()
        await coordinator.consume(.context(EngineDeliveryContext(sessionID: "s-" + sessionID.uuidString.lowercased(), floor: .init(storeEpoch: "synthetic-owner-test", generation: 1), revision: 1)))
        surface.show()
        for _ in 0..<500 where page?.window == nil { try await Task.sleep(for: .milliseconds(10)) }
        let opened = try XCTUnwrap(page, "the coordinator opens the real page")
        let window = try XCTUnwrap(opened.window), web = try XCTUnwrap(opened.verificationWebView)
        XCTAssertEqual(opened.verificationLayout?.usesTE, true)
        XCTAssertEqual(opened.verificationLayout?.scale, 0.9, "the committed 90 % draws the cockpit at 90 %, not Auto's 100 %")
        XCTAssertEqual(window.frame.width, 580 * 0.9, accuracy: 1)
        XCTAssertEqual(web.pageZoom, 0.9, accuracy: 1e-6)
        // Live: a change on the open cockpit redraws it without reopening.
        _ = try await settings.update { $0.cockpitSize = .percent100 }
        await settingsApp.reload()
        surface.applySettings(try XCTUnwrap(applied.last))
        XCTAssertTrue(page === opened, "the same page, not a new one")
        XCTAssertEqual(opened.verificationLayout?.scale, 1, "100 % applies to the open cockpit")
        XCTAssertEqual(window.frame.width, 580, accuracy: 1)
        XCTAssertEqual(web.pageZoom, 1, accuracy: 1e-6)
        _ = try await settings.update { $0.cockpitSize = .automatic }
        await settingsApp.reload()
        surface.applySettings(try XCTUnwrap(applied.last))
        XCTAssertEqual(opened.verificationLayout?.scale, 1, "back to Auto: 100 % on this screen (D500)")
        XCTAssertEqual(window.frame.width, 580, accuracy: 1)
        surface.hide(); await coordinator.shutdown(); await composition.stop()
    }




    #endif
}
