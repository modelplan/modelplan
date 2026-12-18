// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import Security
import LocalAuthentication
import ModelPlanCredentialAgent
import ModelPlanEngineClient
import ModelPlanSettings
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
}
