// SPDX-License-Identifier: MIT
import AppKit
import Metal
@testable import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

/// P2-26. Invariants:
/// - a TE page has the native deck, whatever an old preference or launch argument says;
/// - where a part of the deck is missing or unreadable the window keeps the web shell, drawn and whole: never an empty
///   window, never a crash, one log line per reason.
@MainActor final class NativeDeckDefaultTests: XCTestCase {
    private static let parts = ["ModelPlanTEWindowLayout": "layout", "ModelPlanTEShellVisuals": "scene", "ModelPlanTEMarks": "mark"]

    private func folder() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("p2-26-" + UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root
    }

    /// An .app holding copies of this build's TE resource bundles, in the flat or the nested SwiftPM layout.
    private func app(without missing: String? = nil, nested: Bool = false, change: ((URL) throws -> Void)? = nil) throws -> Bundle {
        let files = FileManager.default
        let app = try folder().appendingPathComponent("ModelPlan.app")
        let resources = app.appendingPathComponent("Contents/Resources")
        try files.createDirectory(at: resources, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier": "ai.modelplan.test", "CFBundlePackageType": "APPL"],
                                           format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
        var built = try XCTUnwrap(TEWindowLayoutResource.deckURL)
        while built.pathExtension != "bundle", built.path != "/" { built.deleteLastPathComponent() }
        guard built.pathExtension == "bundle" else { throw CocoaError(.fileNoSuchFile) }
        for name in Self.parts.keys where name != missing {
            let bundle = "\(name)_\(name).bundle"
            var source = built.deletingLastPathComponent().appendingPathComponent(bundle)
            let inner = source.appendingPathComponent("Contents/Resources")
            if files.fileExists(atPath: inner.path) { source = inner }
            var target = resources.appendingPathComponent(bundle)
            if nested {
                try files.createDirectory(at: target.appendingPathComponent("Contents"), withIntermediateDirectories: true)
                target.appendPathComponent("Contents/Resources")
            }
            try files.copyItem(at: source, to: target)
        }
        try change?(resources)
        return try XCTUnwrap(Bundle(url: app))
    }

    private func cockpit(_ edition: String) throws -> VerifiedCockpitBundle {
        let root = try folder()
        let html = Data("<!doctype html><div id=cockpit>synthetic</div>".utf8)
        try html.write(to: root.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": edition, "interfaceOnly": true,
                                                                   "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
        return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    }

    private func makeOwner() throws -> CockpitConsoleOwner {
        _ = NSApplication.shared
        let root = try folder()
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: try SettingsStore(url: root.appendingPathComponent("settings.json")))
        owner.appearance = .init(theme: .day, locale: .en, profile: .full, skin: .teSilver)
        return owner
    }

    /// The hidden page, built as the prewarm builds it.
    private func built(_ owner: CockpitConsoleOwner, edition: String = "official") throws -> CockpitWindowController {
        let page = owner.makePage(context: try .init(sessionID: UUID(), storeEpoch: "test", generation: 1), verified: try cockpit(edition))
        page.prewarm()
        tearDownOnMain { page.discard() }
        return page
    }

    private func assertWebShell(_ page: CockpitWindowController, _ note: String) throws {
        XCTAssertFalse(page.hasNativeDeck, note)
        XCTAssertFalse(page.pageURL.absoluteString.contains("hardware"), "the page draws its own hull: " + note)
        let root = try XCTUnwrap(page.window?.contentView, note)
        XCTAssertFalse(root.subviews.contains { $0 is NativeDeckMount }, note)
        XCTAssertTrue(root.subviews.contains { $0 is WKWebView }, "the page itself is in the window: " + note)
        XCTAssertTrue(page.window?.childWindows?.isEmpty ?? true, note)
    }

    private func needsMetal() throws {
        guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("no Metal device on this runner") }
    }

    func testOpenDeckReceivesTheLocalizedOfferOnEveryLanguageSwitch() async throws {
        let owner = try makeOwner()
        let settings = SettingsApplicationCoordinator(store: owner.settingsStore) { owner.applySettingsAppearance($0) }
        await settings.reload()
        try await settings.editor.commit(SettingsB21Edit.language(.english))
        var reminder = AppUpdateReminder()
        reminder.automaticChecks = true
        reminder.observe(.available, offer: .init(buildVersion: "9", displayVersion: "1.0.0-beta.9",
                                                  summaries: ["en": "One change", "zh": "一项改动"]))
        let id = try XCTUnwrap(reminder.unreadID)
        owner.teUpdateAlert = { [weak settings] in
            guard let language = settings?.editor.snapshot?.preferences.language else { return nil }
            return reminder.alert(language: language)
        }
        let page = owner.makePage(context: try .init(sessionID: UUID(), storeEpoch: "test", generation: 1),
                                  verified: try cockpit("official"))
        defer { page.discard() }
        XCTAssertEqual(page.bridge.teUpdateAlert?.version, "1.0 Beta 9")
        for language in [SettingsLanguage.chinese, .english] {
            try await settings.editor.commit(SettingsB21Edit.language(language))
            let english = language == .english
            XCTAssertEqual(owner.appearance.locale, english ? .en : .zhCN)
            XCTAssertEqual(page.bridge.teUpdateAlert, .init(id: id, read: false,
                                                            version: english ? "1.0 Beta 9" : "1.0 测试版 9",
                                                            summary: english ? "One change" : "一项改动"))
        }
    }

    func testD695DeckPageDefaultsToNativeRegardlessOfObsoleteShellSettings() throws {
        try needsMetal()
        let defaults = UserDefaults.standard, key = "teNativeShell"
        let arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        let suiteName = "ai.modelplan.test.native-default." + UUID().uuidString
        let stored = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.addSuite(named: suiteName)
        func launch(_ domain: [String: Any]) {
            // Setting a volatile domain that exists already raises.
            defaults.removeVolatileDomain(forName: UserDefaults.argumentDomain)
            defaults.setVolatileDomain(domain, forName: UserDefaults.argumentDomain)
        }
        defer {
            defaults.removeSuite(named: suiteName)
            stored.removePersistentDomain(forName: suiteName)
            launch(arguments)
        }
        for (note, old, argument) in [("none", nil, nil), ("stored", false, nil), ("argument", nil, "NO")] as [(String, Bool?, String?)] {
            stored.set(old, forKey: key)
            var domain = arguments
            domain[key] = argument
            launch(domain)
            let owner = try makeOwner(), page = try built(owner)
            XCTAssertTrue(page.hasNativeDeck, note)
            XCTAssertTrue(page.pageURL.absoluteString.hasSuffix("&skin=te&hardware=native"), note)
            XCTAssertEqual(owner.nativeDeckRefusals, [], note)
        }
    }

    func testAPackagedAppFindsEveryPartInBothBundleLayouts() throws {
        for nested in [false, true] {
            let resources = try NativeDeckResources(main: try app(nested: nested))
            XCTAssertEqual(resources.scene(.day).theme, "silver")
            XCTAssertEqual(resources.scene(.night).theme, "black")
            XCTAssertNotNil(TEWindowLayoutResource.url(main: try app(nested: nested)), "the Settings frame's layout")
        }
    }

    func testNativeDeckUsesTheCustomShadowForBothFinishes() throws {
        try needsMetal()
        let package = try app()
        let finishes: [(CockpitAppearance.Theme, CockpitAppearance.Skin)] = [(.day, .teSilver), (.night, .teBlack)]
        for (theme, skin) in finishes {
            let owner = try makeOwner()
            owner.appearance = .init(theme: theme, locale: .en, profile: .full, skin: skin)
            owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, resources: package) }
            let page = try built(owner)
            let window = try XCTUnwrap(page.window)
            let shadow = try XCTUnwrap(window.childWindows?.first as? TEOuterShadowPanel)
            XCTAssertTrue(page.hasNativeDeck)
            XCTAssertEqual(window.childWindows?.count, 1)
            XCTAssertFalse(window.hasShadow)
            window.hasShadow = true
            XCTAssertFalse(window.hasShadow, "the custom Deck shadow excludes the system window shadow")
            XCTAssertFalse(shadow.hasShadow)
            XCTAssertTrue(shadow.ignoresMouseEvents)

            // Leave room in the docked parent for a rack or margins around the actual Deck.
            XCTAssertTrue(page.isAttached)
            let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
            deck.place(in: CGRect(x: 14, y: 12, width: 290, height: 264), scale: 0.5)
            page.windowDidResize(Notification(name: NSWindow.didResizeNotification, object: window))
            XCTAssertEqual(shadow.casts.map(\.shadowOpacity), theme == .night ? [0.38, 0.50] : [0.16, 0.26])
            let visibleHull = window.convertToScreen(deck.convert(deck.bounds, to: nil))
            XCTAssertNotEqual(visibleHull, window.frame)
            let path = try XCTUnwrap(shadow.casts.first?.shadowPath)
            XCTAssertEqual(shadow.convertToScreen(path.boundingBoxOfPath), visibleHull)
        }
    }

    func testEachMissingBundleAloneKeepsTheWebShellAndIsLoggedOnce() throws {
        for (name, reason) in Self.parts {
            let package = try app(without: name), owner = try makeOwner()
            owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, resources: package) }
            var lines: [String] = []
            owner.recordDeckRefusal = { lines.append($0) }
            for _ in 0..<2 { try assertWebShell(try built(owner), name) }
            XCTAssertEqual(lines, ["native-deck unavailable reason=\(reason) shell=web"], name)
        }
    }

    func testAnUnreadablePartKeepsTheWebShellToo() throws {
        let broken = [
            ("ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle/deck.layout.json", "layout"),
            ("ModelPlanTEShellVisuals_ModelPlanTEShellVisuals.bundle/Scenes/silver.scene.json", "scene"),
            // The theme that is not on show: the deck would lose its body at the next change of theme.
            ("ModelPlanTEShellVisuals_ModelPlanTEShellVisuals.bundle/Scenes/black.scene.json", "scene"),
            ("ModelPlanTEMarks_ModelPlanTEMarks.bundle/logo/ring-black-ink-32.svg", "mark"),
        ]
        for (file, reason) in broken {
            let package = try app { try Data("{".utf8).write(to: $0.appendingPathComponent(file)) }
            let owner = try makeOwner()
            owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, resources: package) }
            try assertWebShell(try built(owner), file)
            XCTAssertEqual(owner.nativeDeckRefusals, [reason], file)
        }
    }

    /// A scene that decodes but lacks geometry the plate is drawn by (the packer would zero-fill it) is refused too, so the
    /// window keeps the complete web shell instead of mounting a deck with an undrawn hull.
    func testADecodableSceneWithoutRequiredGeometryKeepsTheWebShell() throws {
        for (theme, uniform) in [("silver", "uDevice"), ("silver", "uOrigin"), ("black", "uDevice"), ("silver", "uRecK")] {
            let package = try app { resources in
                let url = resources.appendingPathComponent("ModelPlanTEShellVisuals_ModelPlanTEShellVisuals.bundle/Scenes/\(theme).scene.json")
                var scene = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
                var uniforms = try XCTUnwrap(scene["uniforms"] as? [String: Any])
                XCTAssertNotNil(uniforms.removeValue(forKey: uniform), "the bundled scene sets \(uniform)")
                scene["uniforms"] = uniforms
                try JSONSerialization.data(withJSONObject: scene).write(to: url)
            }
            XCTAssertNoThrow(try TEShellScene.bundled(theme, main: package), "the scene still decodes")
            let owner = try makeOwner()
            owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, resources: package) }
            try assertWebShell(try built(owner), "\(theme) without \(uniform)")
            XCTAssertEqual(owner.nativeDeckRefusals, ["scene"], "\(theme) without \(uniform)")
        }
    }

    /// The shader is compiled on the Mac that runs it: there is no Metal library file to lose, only a device or a compile.
    func testAMacWithoutMetalKeepsTheWebShell() throws {
        let owner = try makeOwner()
        owner.makeDeck = { try NativeDeckMount(appearance: $0, bundle: $1, device: nil) }
        try assertWebShell(try built(owner), "no device")
        XCTAssertEqual(owner.nativeDeckRefusals, ["device"])
    }

    func testTheCommunityPageNeverAsksForTheDeck() throws {
        let owner = try makeOwner()
        owner.makeDeck = { _, _ in XCTFail("a community page has no TE deck"); throw NativeDeckResources.Failure.layout }
        let page = try built(owner, edition: "community")
        XCTAssertNil(page.window, "prewarm must not mount a community page")
        page.open()
        XCTAssertNil(page.window, "a Deck request must not fall back to the retired web shell")
        XCTAssertFalse(page.hasNativeDeck)
        XCTAssertEqual(owner.nativeDeckRefusals, [])
    }
}
