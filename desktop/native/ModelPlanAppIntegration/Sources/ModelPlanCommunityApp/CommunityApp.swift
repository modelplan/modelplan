// SPDX-License-Identifier: MIT
import AppKit
import Darwin
import ModelPlanSettings
import ModelPlanShell
import ModelPlanCommunityHost
import ModelPlanAppIntegration
import ModelPlanCore
import ModelPlanEngineClient
import ModelPlanCredentialAgent
import ModelPlanWire

/// Normal entry is above both packages. Probe modes remain in the shared root host and skip Settings.
@main struct CommunityApp {
    @MainActor static func main() {
        #if DEBUG && MODELPLAN_E2E_JOURNEY
        if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--catalogue-probe" {
            guard Bundle.main.bundleURL.pathExtension == "app",
                  let data = try? WireCatalogue.packagedMessages() else { exit(1) }
            FileHandle.standardOutput.write(data)
            return
        }
        #endif
        if CommandLine.arguments.dropFirst().elementsEqual(["--reset"]) {
            Task { @MainActor in
                await reset()
                exit(0)
            }
            dispatchMain()
        }
        // D164: resolve the profile before anything reads or writes a store; a fresh profile also
        // refuses to start with an engine that would not follow it.
        ProfileRoot.current.prepareLaunch(helper: Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/modelplan"))
        // Persistent diagnostics (ModelPlan.log, engine.log), before any engine child starts so its stderr is kept.
        DiagnosticsLog.shared.configure(directory: ProfileRoot.current.logs)
        // WP-17 (G3-123): the first cold-start stage, as soon as the log can hold it.
        LaunchTimingLog.shared.mark("main")
        let info = Bundle.main.infoDictionary ?? [:]
        DiagnosticsLog.shared.notice("lifecycle", "launch version=\(info["CFBundleShortVersionString"] as? String ?? "unknown") "
            + "build=\(info["CFBundleVersion"] as? String ?? "unknown") macOS=\(ProcessInfo.processInfo.operatingSystemVersion.majorVersion).\(ProcessInfo.processInfo.operatingSystemVersion.minorVersion).\(ProcessInfo.processInfo.operatingSystemVersion.patchVersion) "
            + "freshProfile=\(ProfileRoot.current.isFresh)")
        // Probe routes retain their existing explicit harness; normal launch consumes app-server rows.
        let explicitProbe = CommandLine.arguments.contains("--access-probe") || CommandLine.arguments.contains("--runtime-probe")
        if !explicitProbe && ProcessInfo.processInfo.environment["MODELPLAN_APP_SMOKE"] != "1" {
            #if DEBUG && MODELPLAN_E2E_JOURNEY
            if !CommunityJourneyCI.enabled { runEngineRows(); return }
            #else
            runEngineRows(); return
            #endif
        }

        #if DEBUG && MODELPLAN_E2E_JOURNEY
        // Headless native panels keep the real store on desktop polling, not visible-account refresh.
        let dock = ProductionDockFactory.community(createsNativePanels: !CommunityJourneyCI.enabled)
        #else
        let dock = ProductionDockFactory.community()
        #endif
        let readOnly = BundledCLI(bundle: Bundle.main.bundleURL)
        let normal = BundledCLI(bundle: Bundle.main.bundleURL, desktopReadMode: .normal)
        let transport = ConsentGatedDesktopTransport(readOnly: readOnly, normal: normal)
        // Consent inspection/mutation can overlap the runtime's startup poll. Each transport
        // owns one active child; sharing the poll's slot made first-run inspection fail busy.
        let consentTransport = BundledCLI(bundle: Bundle.main.bundleURL)
        let consent = CommunityApplicationFactory.makeConsentPort(bundle: Bundle.main.bundleURL, transport: consentTransport)
        let backend = CommunityConnectionBackend(port: consent, desktop: transport)
        let preferenceURL = ProfileRoot.current.applicationSupport.appendingPathComponent("ModelPlan/Native/community-v1.json")
        let surfaces = CommunityApplicationFactory.makeSurfaces(preferences: PreferenceFile(url: preferenceURL), openWebsite: { link in
            guard let url=URL(string:link.url),url.scheme=="https",url.host=="modelplan.ai",
                  url.user==nil,url.password==nil,url.port==nil else { return }
            NSWorkspace.shared.open(url)
        })
        let delegate = CommunityApplicationFactory.makeDelegate(surfaces: surfaces, companion: dock, consentBackend: backend, transport: transport) { gate in
            let url = ProfileRoot.current.applicationSupport.appendingPathComponent("ModelPlan/Native/settings-v1.json")
            let store = try SettingsStore(url: url)
            let context = CommunityApplicationFactory.makeSettingsContext(bundle: Bundle.main.bundleURL, availability: consent.availability)
            let application = SettingsApplicationCoordinator(store: store, context: context,
                environment: SettingsWindowController.systemEnvironment()) { transaction in
                dock.apply(transaction)
                surfaces.apply(transaction)
                // Apply the committed theme to existing neutral AppKit consumers; no OS preference is written.
                let desired: NSAppearance.Name?
                switch transaction.snapshot.preferences.theme {
                case .system: desired = nil
                case .day: desired = .aqua
                case .night: desired = .darkAqua
                }
                // Clearing the override restores real OS following, rather than reading our own old override.
                if NSApplication.shared.appearance?.name != desired {
                    NSApplication.shared.appearance = desired.flatMap { NSAppearance(named: $0) }
                }
            }
            let base = CommunitySettingsSession(application: application, canPresent: { [weak gate] in gate?.canPresent == true },
                makeHelp: { application in
                    let help = await InstrumentHelpComposition.restored(application: application)
                    surfaces.bindHelp(help)
                    return help
                })
            #if DEBUG && MODELPLAN_E2E_JOURNEY
            if CommunityJourneyCI.enabled {
                return try CommunityApplicationFactory.connectSettings(base: base, application: application, backend: backend, placementSource: dock,
                    canPresent: { [weak gate] in gate?.canPresent == true }, makeFirstRun: E2EJourney.makeFirstRun)
            }
            #endif
            return try CommunityApplicationFactory.connectSettings(base: base, application: application, backend: backend, placementSource: dock,
                canPresent: { [weak gate] in gate?.canPresent == true })
        }
        #if DEBUG && MODELPLAN_E2E_JOURNEY
        if CommunityJourneyCI.enabled {
            NSApplication.shared.delegate = delegate
            Task { @MainActor in await E2EJourney.run(delegate: delegate, dock: dock, backend: backend, consent: consent) }
            withExtendedLifetime((delegate, dock, surfaces)) { NSApplication.shared.run() }
            return
        }
        #endif
        // Inspect only the composition retained by normal Settings configuration; do not start the runtime.
        if ProcessInfo.processInfo.environment["MODELPLAN_APP_SMOKE"] == "1" {
            _ = NSApplication.shared
            Task { @MainActor in
                do {
                    @MainActor func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
                    let gate = LifecycleCoordinator(store: SnapshotStore(transport: transport))
                    delegate.configureSettings(gate)
                    let integration = delegate.settingsIntegration as? CommunityConnectionIntegration
                    await integration?.restorePreferences()
                    let application = integration?.flow.application
                    let connectionsView = application.map { SettingsConnectionsView(editor: $0.editor) }
                    let connections = application?.editor.connections, preferences = application?.editor.snapshot?.preferences
                    let bound = connections?.isBound(to: backend) == true
                    let capability: SettingsConnectionAvailability? = bound ? backend.settingsConnectionAvailability : nil
                    let actualDock = delegate.companionSurface as? StaticDockPreviewHost
                    let section = connectionsView.flatMap { views($0).first { $0.accessibilityIdentifier() == "settings.connections" } }
                    let status = section?.subviews.compactMap { $0 as? NSTextField }.dropFirst().first?.stringValue
                    let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/modelplan"), process = Process(), pipe = Pipe()
                    process.executableURL = helper; process.arguments = ["--help"]; process.standardInput = FileHandle.nullDevice
                    process.standardOutput = pipe; process.standardError = pipe; try process.run()
                    let help = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self); process.waitUntilExit()
                    let consentJSON = help.range(of: #"(?m)^\s*modelplan\s+consent\b"#, options: .regularExpression) != nil && help.contains("--json")
                    let report: [String: Any] = ["schemaVersion": 1,
                        "dockHostType": delegate.companionSurface.map { String(reflecting: type(of: $0)) as Any } ?? NSNull(),
                        "dockHostPurpose": actualDock.map { String(describing: $0.purpose) as Any } ?? NSNull(),
                        "connectionServicePresent": connections.map { $0.hasAllowanceBackend as Any } ?? NSNull(), "connectionServiceBound": bound,
                        "connectionAvailable": connections.map { $0.isAvailable as Any } ?? NSNull(), "connectionBackendAvailable": capability.map { $0.hasAnyAction as Any } ?? NSNull(),
                        "firstRunConnectionStatus": status.map { $0 as Any } ?? NSNull(), "consentPortPresent": bound,
                        "consentAPIAvailable": capability.map { $0.canInspect as Any } ?? NSNull(),
                        "connectionAvailabilityReason": capability.flatMap { $0.reason }.map { $0.rawValue as Any } ?? NSNull(),
                        "cliSupportsConsentJSON": process.terminationStatus == 0 && consentJSON, "cliHelp": help, "cliHelpExitCode": process.terminationStatus, "cliPath": helper.path,
                        "showDock": preferences.map { $0.showDock as Any } ?? NSNull(), "autoHide": preferences.map { $0.autoHide as Any } ?? NSNull(), "edge": preferences.map { $0.dockEdge.rawValue as Any } ?? NSNull(),
                        "home": NSHomeDirectory(), "visibleWindows": NSApplication.shared.windows.filter(\.isVisible).count]
                    let output = ProcessInfo.processInfo.environment["MODELPLAN_APP_SMOKE_REPORT"]!
                    try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: URL(fileURLWithPath: output), options: .atomic)
                    exit(0)
                } catch { fputs("app-smoke report FAIL \(error)\n", stderr); exit(70) }
            }
            NSApplication.shared.run(); return
        }
        NSApplication.shared.delegate = delegate
        withExtendedLifetime((delegate, dock, surfaces)) { NSApplication.shared.run() }
    }
    /// Run before opening any stores or starting an engine that could write a key back.
    @MainActor private static func reset() async {
        let language = SettingsLanguage.resolve(preferredLanguages: Locale.preferredLanguages)
        func fail(_ text: SettingsText) -> Never {
            fputs(text.value(language) + "\n", stderr)
            exit(1)
        }
        let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/modelplan").path
        guard !ProfileRoot.current.isFresh, isatty(STDIN_FILENO) == 1, isatty(STDOUT_FILENO) == 1,
              FileManager.default.isExecutableFile(atPath: helper) else {
            fail(.init("Run the installed app’s reset in Terminal on the real profile.", "请在终端中使用已安装的应用重置真实配置。"))
        }
        // Check the file plan and the bundled helper before touching any Keychain items.
        let preview = Process()
        preview.executableURL = URL(fileURLWithPath: helper)
        preview.arguments = ["app-reset-files", "--preview"]
        preview.standardInput = FileHandle.nullDevice
        do { try preview.run() } catch {
            fail(.init("Could not preview the reset.", "无法预览重置。"))
        }
        preview.waitUntilExit()
        switch AppResetConfirmation.preview(reason: preview.terminationReason, status: preview.terminationStatus) {
        case .failed(let message): fail(message)
        case .reportedByHelper: exit(1)
        case .ready(let warning): print(warning.value(language))
        }
        let confirmation = AppResetConfirmation.word
        print(SettingsText("Quit ModelPlan first. Type \(confirmation) to continue.", "请先退出 ModelPlan。输入 \(confirmation) 继续。").value(language))
        let result = await AppResetConfirmation.run(input: readLine(), language: language) {
            guard await ReaderKeyVault.installed().resetKeys() else {
                fail(.init("Keychain reset incomplete. Use the signed app and unlock the login Keychain, then retry.",
                           "钥匙串重置未完成。请使用已签名的应用并解锁登录钥匙串后重试。"))
            }
            // Replace this process so the helper's running-app check still protects other instances.
            fail(AppResetConfirmation.startFileReset(helper))
        }
        switch result {
        case .cancelled(let message):
            print(message)
        case .appOpen(let message):
            fputs(message + "\n", stderr)
            exit(1)
        case .confirmed:
            break
        }
    }

    @MainActor private static func runEngineRows() {
        let profile = ProfileRoot.current
        // SWIFT-04: a failed open is shown (Retry / Quit) instead of ending the launch silently; lock contention from
        // another copy is retried quietly first.
        _ = NSApplication.shared
        let language = SettingsLanguage.resolve(preferredLanguages: Locale.preferredLanguages)
        let folder = profile.applicationSupport.appendingPathComponent("ModelPlan", isDirectory: true)
        guard let preferences = PreferencesBootstrap.open({
            try EngineRowsEntry.makeSettingsStore(applicationSupport: profile.applicationSupport,
                                                  defaultOpenAtLogin: profile.firstRunOpenAtLogin)
        }, report: { error in
            fputs("ModelPlan preferences could not load. Existing data was preserved. \(error)\n", stderr)
            DiagnosticsLog.shared.notice("lifecycle", "preferences-open-failed error=\(DiagnosticsLog.errorName(error))")
        }, ask: { error in
            PreferencesBootstrap.ask(PreferencesBootstrap.message(for: error, directory: folder, language: language))
        }) else { return }
        var environment = profile.childEnvironment(ProcessInfo.processInfo.environment.filter { WireChildEnvironment.allows(key: $0.key, value: $0.value) })
        // Only this app says when it was closed: an inherited value never stands in for it.
        environment[AppClosedEnvironment.key] = UncleanQuitMarker(directory: profile.modelPlanSupport).takeClosedStretch()
        let app = EngineRowsEntry.make(configuration: .init(
            executableURL: Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "community",
            allowedEnvironment: environment,
            minimumServerVersion: EngineRowsEntry.minimumAppServerVersion), settingsStore: preferences,
            // The packaged widget and Deck have no resource surface. Keep the saved choice without sampling.
            // P2-54: only the installed app on the real profile has the Keychain; there is one item set per Mac user.
            readerKeyVault: profile.isFresh ? nil : ReaderKeyVault.installed(),
            credentialReader: SecurityItemReader())
        NSApplication.shared.delegate = app
        // D57: once the run loop is up, ask the person to remove a pre-rename app that is still running.
        Task { @MainActor in await LegacyAppNotice.presentIfNeeded() }
        withExtendedLifetime(app) { NSApplication.shared.run() }
    }

}
