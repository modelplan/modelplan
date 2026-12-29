// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import Security
import LocalAuthentication
import ModelPlanCredentialAgent
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanShell
@testable import ModelPlanAppIntegration

private struct SyntheticKeychain: ItemMatching {
    func copyMatching(_ attributes: [String: Any]) -> ItemMatch {
        XCTAssertEqual((attributes[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed, true)
        if attributes[kSecReturnData as String] as? Bool == true {
            XCTAssertEqual(attributes[kSecValuePersistentRef as String] as? Data, Data([1]))
            return .init(status: errSecSuccess, value: Data(#"{"claudeAiOauth":{"accessToken":"SYNTHETIC_FACTORY_CANARY","expiresAt":4102444800000,"scopes":["user:profile"]}}"#.utf8))
        }
        XCTAssertEqual(attributes[kSecAttrService as String] as? String, "Claude Code-credentials")
        return .init(status: errSecSuccess, value: [[kSecAttrService as String: "Claude Code-credentials", kSecValuePersistentRef as String: Data([1])]])
    }
}

/// The Keychain service is unavailable until `ready` exists; afterwards it answers like `SyntheticKeychain`.
private struct RecoveringKeychain: ItemMatching {
    let ready: URL
    func copyMatching(_ attributes: [String: Any]) -> ItemMatch {
        guard FileManager.default.fileExists(atPath: ready.path) else { return .init(status: errSecNotAvailable) }
        return SyntheticKeychain().copyMatching(attributes)
    }
}

@MainActor final class CredentialNormalEntryTests: XCTestCase {
    func testInstalledFactoryNegotiatesCredentialsAndReadsSyntheticItemWithoutPrompt() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("credential-factory-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let peer = root.appendingPathComponent("peer")
        // The peer accepts only an advertised capability and a successful synthetic result.
        // It writes a boolean marker, never the token or the request body.
        let script = #"""
        #!/usr/bin/python3
        import json, pathlib, sys
        scope = 'claude.account_usage.saved_login'
        facts = {'consentTextVersion': 2, 'scopes': [{'scope': scope, 'tool': 'claude',
            'route': 'saved_login_api', 'detected': True, 'retired': False, 'state': 'allowed',
            'defaultCheck': False, 'keychain': 'allow', 'cleanupPending': False}]}
        def envelope(data):
            return {'sessionId': session, 'storeEpoch': 'synthetic-epoch', 'consentGeneration': 1, 'data': data}
        def send(message):
            print(json.dumps(dict(jsonrpc='2.0', **message)), flush=True)
        requested = False
        for line in sys.stdin:
            rpc = json.loads(line)
            method = rpc['method']
            if method == 'initialize':
                session = rpc['params']['sessionId']
                capabilities = ['consent']
                negotiated = 'credentials' in rpc['params']['capabilities']
                if negotiated:
                    capabilities.append('credentials')
                send({'id': rpc['id'], 'result': envelope({'protocolVersion': '1.0',
                    'serverVersion': 'synthetic', 'capabilities': capabilities})})
            elif method == 'consent/get':
                send({'id': rpc['id'], 'result': envelope(facts)})
                if negotiated and not requested:
                    requested = True
                    send({'method': 'credentials/request', 'params': envelope({'operationId': 'synthetic-operation',
                        'provider': 'claude', 'scope': scope, 'interactive': False})})
            elif method == 'credentials/result':
                result = rpc['params']
                if (result['operationId'] == 'synthetic-operation' and result['outcome'] == 'ok'
                    and result.get('accessToken') == 'SYNTHETIC_FACTORY_CANARY' and result.get('expiresAt')):
                    pathlib.Path(__file__).with_name('success').touch()
                send({'id': rpc['id'], 'result': envelope({})})
            elif method == 'shutdown':
                break
        """#
        try script.write(to: peer, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: peer.path)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root)
        try FileManager.default.createDirectory(at: settings.directory, withIntermediateDirectories: true)
        try CockpitPluginPreferences().bridgeJSON().write(
            to: settings.directory.appendingPathComponent(CockpitPluginStore.fileName), options: .atomic)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: peer, applicationVersion: "synthetic",
            allowedEnvironment: ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin"], offline: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: false,
            credentialReader: SecurityItemReader(matcher: SyntheticKeychain()))
        let client = app.composition.client
        addTeardownBlock { await client.stop() }
        _ = try await client.start()
        let negotiated = await client.supportsCapability("credentials")
        XCTAssertTrue(negotiated)
        let success = root.appendingPathComponent("success")
        let deadline = ContinuousClock.now + .seconds(10)
        while !FileManager.default.fileExists(atPath: success.path) && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: success.path), "The peer must receive the synthetic credential through the installed factory")
        await client.stop()
    }

    /// Issue #2157, L5: a passing Keychain failure crosses as its own outcome, the unlock starts a new engine, and that
    /// engine hears of the unlock after its handshake and gets the credential without a prompt or a user action.
    func testTemporaryKeychainFailureRetriesAfterUnlock() async throws {
        let (app, root) = try recoveryApp(advertised: ["consent", "credentials", "systemSignalsV1", "credentialRecoveryV1"])
        let lockEvents = NotificationCenter()
        await startLifecycle(app, lockEvents: lockEvents)
        try await waitFor("first-outcome", in: root)
        XCTAssertEqual(try contents("first-outcome", in: root), "temporarily_unavailable")

        lockEvents.post(name: SystemEvents.screenLockedNotification, object: nil)
        try await waitFor("stopped", in: root)
        try Data().write(to: root.appendingPathComponent("keychain-ready"))
        XCTAssertFalse(exists("success", in: root), "Nothing is read while the Mac is locked")
        lockEvents.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        try await waitFor("success", in: root)
        XCTAssertTrue(exists("unlock-signal", in: root))
        XCTAssertFalse(exists("unlock-in-initialize", in: root), "An older engine refuses a handshake with a kind it does not know")
        await app.stopLifecycle()
    }

    /// An engine without credentialRecoveryV1 gets the outcome it always had, and never the unlock.
    func testAnOlderEngineGetsNeitherTheTemporaryOutcomeNorTheUnlock() async throws {
        let (app, root) = try recoveryApp(advertised: ["consent", "credentials", "systemSignalsV1"])
        let lockEvents = NotificationCenter()
        await startLifecycle(app, lockEvents: lockEvents)
        try await waitFor("first-outcome", in: root)
        XCTAssertEqual(try contents("first-outcome", in: root), "error")

        lockEvents.post(name: SystemEvents.screenLockedNotification, object: nil)
        try await waitFor("stopped", in: root)
        lockEvents.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        try await waitFor("second-session", in: root)
        // The client sends what it kept as soon as the handshake is accepted, so a later wake report comes after it.
        await app.composition.client.system(.wake, at: .now)
        try await waitFor("wake-signal", in: root)
        XCTAssertFalse(exists("unlock-signal", in: root))
        XCTAssertFalse(exists("unlock-in-initialize", in: root))
        await app.stopLifecycle()
    }

    private func exists(_ name: String, in root: URL) -> Bool {
        FileManager.default.fileExists(atPath: root.appendingPathComponent(name).path)
    }
    private func contents(_ name: String, in root: URL) throws -> String {
        try String(contentsOf: root.appendingPathComponent(name), encoding: .utf8)
    }
    private func waitFor(_ name: String, in root: URL, line: UInt = #line) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while !exists(name, in: root), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(exists(name, in: root), "The synthetic engine never recorded \(name)", line: line)
    }
    private func startLifecycle(_ app: EngineDockMenuApplication, lockEvents: NotificationCenter) async {
        app.firstRunConsentGate = nil // the stand-in engine keeps no permission store that could be prepared
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: lockEvents,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
    }
    private func recoveryApp(advertised: [String]) throws -> (EngineDockMenuApplication, URL) {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("credential-recovery-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let peer = root.appendingPathComponent("peer")
        // One process per engine session; what an earlier session saw stays in marker files. It records outcome names
        // and fixed markers, never a token or a request body.
        let script = #"""
        #!/usr/bin/python3
        import json, pathlib, sys
        here = pathlib.Path(__file__).parent
        advertised = json.loads((here / 'advertised').read_text())
        scope = 'claude.account_usage.saved_login'
        facts = {'consentTextVersion': 2, 'scopes': [{'scope': scope, 'tool': 'claude',
            'route': 'saved_login_api', 'detected': True, 'retired': False, 'state': 'allowed',
            'defaultCheck': False, 'keychain': 'allow', 'cleanupPending': False}]}
        def envelope(data):
            return {'sessionId': session, 'storeEpoch': 'synthetic-epoch', 'consentGeneration': 1, 'data': data}
        def send(message):
            print(json.dumps(dict(jsonrpc='2.0', **message)), flush=True)
        def record(name, text=''):
            part = here / (name + '.part')
            part.write_text(text)
            part.replace(here / name)
        def ask(operation):
            send({'method': 'credentials/request', 'params': envelope({'operationId': operation,
                'provider': 'claude', 'scope': scope, 'interactive': False})})
        retry = (here / 'first-outcome').exists()
        unlocked = answered = asked = False
        for line in sys.stdin:
            rpc = json.loads(line)
            method = rpc['method']
            if method == 'initialize':
                session = rpc['params']['sessionId']
                if any(s['kind'] == 'unlock' for s in rpc['params'].get('signals') or []):
                    record('unlock-in-initialize')
                send({'id': rpc['id'], 'result': envelope({'protocolVersion': '1.0',
                    'serverVersion': 'synthetic', 'capabilities': advertised})})
                if retry:
                    record('second-session')
            elif method == 'consent/get':
                send({'id': rpc['id'], 'result': envelope(facts)})
                answered = True
            elif method == 'system/signal':
                record(rpc['params']['kind'] + '-signal')
                unlocked = unlocked or rpc['params']['kind'] == 'unlock'
                send({'id': rpc['id'], 'result': envelope({})})
            elif method == 'credentials/result':
                result = rpc['params']
                if result['operationId'] == 'first-operation':
                    record('first-outcome', result['outcome'])
                elif result['outcome'] == 'ok' and result.get('accessToken') == 'SYNTHETIC_FACTORY_CANARY':
                    record('success')
                send({'id': rpc['id'], 'result': envelope({})})
            elif method == 'shutdown':
                break
            if answered and not asked and (unlocked or not retry):
                asked = True
                ask('second-operation' if retry else 'first-operation')
        record('stopped')
        """#
        try script.write(to: peer, atomically: true, encoding: .utf8)
        try JSONEncoder().encode(advertised).write(to: root.appendingPathComponent("advertised"))
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: peer.path)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root)
        try FileManager.default.createDirectory(at: settings.directory, withIntermediateDirectories: true)
        try CockpitPluginPreferences().bridgeJSON().write(
            to: settings.directory.appendingPathComponent(CockpitPluginStore.fileName), options: .atomic)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: peer, applicationVersion: "synthetic",
            allowedEnvironment: ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin"], offline: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: false,
            credentialReader: SecurityItemReader(matcher: RecoveringKeychain(ready: root.appendingPathComponent("keychain-ready"))))
        addTeardownBlock { @MainActor in
            await app.stopLifecycle()
            await app.composition.client.stop()
            try? FileManager.default.removeItem(at: root)
        }
        return (app, root)
    }
}
