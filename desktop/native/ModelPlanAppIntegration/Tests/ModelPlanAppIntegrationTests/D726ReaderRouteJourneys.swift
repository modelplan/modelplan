// SPDX-License-Identifier: MIT
import AppKit
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

private actor JourneyCredentialAgent: CredentialAgent {
    /// What the app would hand over for a route that needs the Keychain; the Go journey uses the same values.
    static let values = ["claude-keychain": "synthetic-d726-claude",
                         "zcode-signin": "bW9kZWxwbGFuLWpvdXJuZXktc3ludGhldGljLWtleTE"]
    private var value: String
    private var requests = 0

    init(value: String) { self.value = value }

    func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult {
        requests += 1
        return try! WireCredentialResult(operationId: operation.request.operationId, outcome: .ok,
            accessToken: value,
            expiresAt: WireTimestamp(ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))))
    }

    /// A sign-in changed the Keychain item.
    func signIn(_ value: String) { self.value = value }

    func count() -> Int { requests }
}

@MainActor final class D726ReaderRouteJourneys: XCTestCase {
    private struct Route {
        let id: String
        let tool: String
        let scope: String
        var usesOpenCodeStore: Bool { scope == "opencodego.account_usage.opencode_store" }
        let quota: Quota
        let steps: [Step]
        /// #3099: the reading comes from what is already on the computer, so a step sends no request.
        let local: Bool
        /// #3099: what is read names no account.
        let noAccount: Bool
        /// #3099: the permission was refused before, so only the grant can start the first read.
        let refusedFirst: Bool
        /// An optional journey requires its named surfaces as well as those showing the first reading.
        let requiredSurfaces: [JourneySurface]
        /// The language-server and Gemini replies list quotas per model and no plan-wide window (#3206).
        var perModelOnly: Bool { id == "antigravity-language-server" || id == "gemini-saved-login" }
        /// The engine's name for such a quota. Its Gemini reader marks no model as unreviewed (G8), so that quota
        /// keeps the name of an unnamed limit.
        var modelName: String { id == "gemini-saved-login" ? "Other limit" : "Other model" }
    }

    /// What a reading must show. A case with one quota window names its number; a case with several names
    /// every window by its role, so that each number must stand under its own window.
    private struct Quota {
        let percent: Double?
        let byRole: [String: Double]?

        static let roles: [String: RowsRole] = ["session": .session, "daily": .daily,
                                                "weekly": .weekly, "monthly": .monthly]

        var values: [Double] { percent.map { [$0] } ?? byRole.map { Array($0.values) } ?? [] }
        var isValid: Bool {
            (percent == nil) != (byRole == nil) && !values.isEmpty && values.allSatisfy { (0...100).contains($0) }
                && (byRole ?? [:]).keys.allSatisfy { Quota.roles[$0] != nil }
        }
    }

    /// One later vendor answer. `state` is a row of the approved Quota page state table
    /// (desktop/tests/shared/states/quota.json); its facts are checked in the words of the widget card.
    private struct Step: Decodable {
        let answer: String
        let state: String
        let remainingPercent: Double?
        let remaining: [String: Double]?
        let lastFailure: String?
        let newSignIn: Bool?
        /// The engine reads on its own after this start, and this is the first failure, of a cause that can
        /// clear by itself: it is withheld (D202), so the app shows the old reading without a cause. The
        /// cause after a request of the user is the Go journey's to check.
        let withheldOnStart: Bool?
        /// #3099: this answer must hand the read to the route the case otherwise bypasses.
        let fallback: Bool?
        /// What the app hands over from this step on, when a sign-in changed the Keychain item.
        let keychain: String?
        /// How Settings names a subscription that left every surface (D943).
        let settingsReason: String?

        /// A cause with nothing to do on a surface, such as signed out (D943): no surface has a row or a member
        /// of the subscription, and Settings names why.
        var onNoSurface: Bool { state == "failed-no-information-no-action" }
        /// No reading of this route is still valid, so no number is left (#3099).
        var showsNoNumber: Bool { state == "failed-no-valid-reading-must-act" || onNoSurface }
        var quota: Quota { Quota(percent: remainingPercent, byRole: remaining) }
        /// What becomes of the reading on the Deck, the Glance and the widget.
        var reading: JourneyFigures.Reading {
            if onNoSurface { return .gone }
            if showsNoNumber { return .lost }
            if lastFailure == nil { return .current }
            if withheldOnStart == true { return .withheld }
            return lastFailure == "http_401" || lastFailure == "login_expired" ? .signInEnded : .kept
        }
    }

    private struct Fixture: Decodable {
        let fixture: String
        let remainingPercent: Double?
        let remaining: [String: Double]?
        let steps: [Step]?
        let local: Bool?
        let noAccount: Bool?
        let refusedFirst: Bool?
        let surfaces: [JourneySurface]?

        func route(tool: String, scope: String, needsEverySurface: Bool) -> Route {
            Route(id: fixture, tool: tool, scope: scope,
                  quota: Quota(percent: remainingPercent, byRole: remaining), steps: steps ?? [],
                  local: local == true, noAccount: noAccount == true, refusedFirst: refusedFirst == true,
                  requiredSurfaces: needsEverySurface ? JourneySurface.allCases : surfaces ?? [])
        }
    }

    private struct Registry: Decodable {
        struct Entry: Decodable {
            struct Journey: Decodable {
                let cases: [Fixture]?
                let reason: String?
            }

            let id: String
            let reader: String
            let scope: String
            let journey: Journey
            let candidate: Candidate?

            /// Only required: false with a reason leaves a route out, as in scripts/train/journey-surfaces.mjs.
            struct Candidate: Decodable {
                let required: Bool?
                let reason: String?
                var isOptional: Bool {
                    self.required == false && reason?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                }
            }
        }

        struct Supplementary: Decodable {
            let fixture: String
            let reader: String
            let scope: String
            let remainingPercent: Double
            let steps: [Step]?
            let local: Bool?
        }

        let routes: [Entry]
        let supplementaryJourneys: [Supplementary]
    }

    /// What Claude Code holds when it renders its status line: the signed-in account and the share of the
    /// week that is used. The Go journey uses the same values.
    private static let statuslines: [String: (account: String, used: Int)] = [
        "": ("journey-account", 45), "other-sign-in": ("journey-account-b", 20),
    ]

    func testD726_NativeFixtureRegistryDecodesWithCoverageForEveryRoute() async throws {
        let registryURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../cli/internal/quota/routes.registry.json").standardizedFileURL
        let registry = try loadRegistry(at: registryURL)
        for entry in registry.routes {
            let hasFixtures = entry.journey.cases?.isEmpty == false
            let hasReason = entry.journey.reason?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            XCTAssertNotEqual(hasFixtures, hasReason, entry.id)
        }

        let routes = fixtureRoutes(in: registry)
        XCTAssertEqual(Set(routes.map(\.id)).count, routes.count, "Fixture names must be unique")
        for id in ["kimi-saved-login", "kimi-api-key"] {
            let route = try XCTUnwrap(routes.first { $0.id == id })
            XCTAssertTrue(route.steps.contains { $0.withheldOnStart == true }, id + " must exercise an automatic read")
        }
        for route in routes {
            XCTAssertTrue(route.scope.hasPrefix(route.tool + "."), route.id)
            XCTAssertTrue(route.quota.isValid, route.id)
            for step in route.steps {
                XCTAssertEqual(step.settingsReason != nil, step.onNoSurface,
                               route.id + " " + step.answer + " names a Settings reason exactly when it leaves the surfaces")
                if step.showsNoNumber {
                    XCTAssertTrue(step.quota.values.isEmpty && step.lastFailure != nil,
                                  route.id + " " + step.answer + " must name a cause and no number")
                    continue
                }
                XCTAssertTrue(step.quota.isValid && step.remaining?.keys.sorted() == route.quota.byRole?.keys.sorted(),
                              route.id + " " + step.answer + " must show the windows of its case")
                XCTAssertTrue(step.keychain == nil || JourneyCredentialAgent.values[route.id] != nil,
                              route.id + " " + step.answer + " hands over a value without a Keychain route")
                if route.id == "claude-statusline" {
                    XCTAssertNotNil(Self.statuslines[step.answer], route.id + " has no status line for " + step.answer)
                }
            }
        }
        struct TableRow: Decodable { let id: String }
        let tableURL = registryURL.appendingPathComponent("../../../../desktop/tests/shared/states/quota.json").standardizedFileURL
        let table = Set(try JSONDecoder().decode([TableRow].self, from: Data(contentsOf: tableURL)).map(\.id))
        for step in routes.flatMap(\.steps) {
            XCTAssertTrue(table.contains(step.state), step.state + " is not a row of the approved state table")
        }
    }

    func testD726_ConsentToRealReaderCardByRoute() async throws {
        guard let executable = ProcessInfo.processInfo.environment["MODELPLAN_READER_JOURNEY_CLI"], !executable.isEmpty else {
            throw XCTSkip("Use desktop/native/tools/ci/run-reader-journeys.sh to build the fixture-enabled app server")
        }
        let registryPath = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_READER_JOURNEY_REGISTRY"])
        let registry = try loadRegistry(at: URL(fileURLWithPath: registryPath))
        for route in fixtureRoutes(in: registry) {
            try await replay(route, executable: executable)
        }
    }

    private func loadRegistry(at url: URL) throws -> Registry {
        let registry = try JSONDecoder().decode(Registry.self, from: Data(contentsOf: url))
        XCTAssertTrue(registry.routes.contains { $0.journey.cases?.isEmpty == false }, "The registry must supply native journeys")
        return registry
    }

    private func fixtureRoutes(in registry: Registry) -> [Route] {
        let registered = registry.routes.flatMap { entry in
            (entry.journey.cases ?? []).map { $0.route(tool: entry.reader, scope: entry.scope, needsEverySurface: entry.candidate?.isOptional != true) }
        }
        let supplementary = registry.supplementaryJourneys.map { entry in
            Fixture(fixture: entry.fixture, remainingPercent: entry.remainingPercent, remaining: nil, steps: entry.steps,
                    local: entry.local, noAccount: nil, refusedFirst: nil, surfaces: nil).route(tool: entry.reader, scope: entry.scope, needsEverySurface: true)
        }
        return registered + supplementary
    }

    private func replay(_ route: Route, executable: String) async throws {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("d726-" + route.id + "-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        // The reader refuses a sign-in file behind a link, and macOS keeps temporary files under /var -> /private/var.
        // Foundation's resolvingSymlinksInPath drops the /private again, so realpath.
        let resolved = try XCTUnwrap(realpath(temporary.path, nil))
        defer { free(resolved) }
        let root = URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
        let environment = ["HOME": root.path, "TMPDIR": root.path, "PATH": root.path + ":/usr/bin:/bin", "LANG": "C"]
        let launcher = try script("app-cli", in: root, """
            #!/bin/sh
            export MODELPLAN_TEST_READER_JOURNEY=\(quote(route.id)) MODELPLAN_VERIFY_READERS=\(quote(route.tool))
            export MODELPLAN_BASE=http://127.0.0.1:1 MODELPLAN_AIHOT_BASE=http://127.0.0.1:1
            exec \(quote(executable)) "$@"
            """)
        let agent = JourneyCredentialAgent.values[route.id].map { JourneyCredentialAgent(value: $0) }
        var (application, surfaces) = try await launch(root: root, launcher: launcher, environment: environment, agent: agent)
        let requestsBefore: Int
        let credentialRequestsBefore: Int?
        do {
            var controller = application.scopeConsentEntry.controller
            // OpenCode's stored key has its own Settings confirmation. First run can offer ZCode's sign-in.
            let separateChoice = ScopeConsentController.separateOptInScopes.contains(route.scope)
            try await wait(route, "consent controls", in: application) {
                if route.usesOpenCodeStore { return controller.openCodeStoredKeyOffer(forTool: route.tool)?.scope == route.scope }
                return controller.canMutate && controller.firstRunTools.contains {
                    $0.tool == route.tool && (separateChoice
                        ? $0.canRead && controller.quotaConsentScope(forTool: route.tool)?.scope == route.scope
                        : $0.scopes.contains(route.scope))
                }
            }
            if route.id == "claude-file" || route.refusedFirst {
                XCTAssertEqual(controller.facts?.scopes.first { $0.scope == route.scope }?.state, .denied)
            }
            if route.id == "claude-keychain" {
                await controller.allowKeychain(tool: route.tool)
            } else if route.usesOpenCodeStore {
                let choice = try XCTUnwrap(controller.requestOpenCodeStoredKey(forTool: route.tool, allow: true))
                XCTAssertEqual(choice.intent.allowIDs, [route.scope])
                let sent = await controller.confirm(choice.id)
                XCTAssertEqual(sent, .sent, route.id + " stored key confirmed")
            } else if separateChoice {
                let sent = await controller.allowQuota(forTool: route.tool)
                XCTAssertEqual(sent, .sent, route.id + " allow on the first-run page")
            } else if let choice = controller.requestToolChoice(route.tool, on: true) {
                let sent = await controller.confirm(choice.id)
                XCTAssertEqual(sent, .sent, route.id + " tool switched on")
            }
            try await wait(route, "route grant", in: application) {
                controller.canMutate && controller.facts?.scopes.first { $0.scope == route.scope }?.state == .allowed
            }
            if route.id == "claude-statusline" {
                let savedLogin = "claude.account_usage.saved_login"
                if let remote = controller.requestRevoke(savedLogin) {
                    let removed = await controller.confirm(remote.id)
                    XCTAssertEqual(removed, .sent, "switch to the local statusline route")
                }
                try await wait(route, "saved-login scope revoked", in: application) {
                    controller.facts?.scopes.first { $0.scope == savedLogin }?.state == .denied
                }
                try await captureStatusline("", root: root, launcher: launcher, environment: environment)
            }
            if route.id == "zai-claude-code-settings-key" {
                // As in the Go journey: the grant selects the environment key. The settings file is a choice of
                // its own, made with `connect --profile`, which the app server reads when it starts again.
                await quit(application, surfaces)
                try await runCLI(["connect", route.tool, "--profile", "claude-code"], input: "y\n",
                                 launcher: launcher, environment: environment)
                (application, surfaces) = try await launch(root: root, launcher: launcher, environment: environment, agent: agent)
                controller = application.scopeConsentEntry.controller
                try await wait(route, "permission kept with the settings profile", in: application) {
                    controller.canMutate && controller.facts?.scopes.first { $0.scope == route.scope }?.state == .allowed
                }
            }
            // Match the binary journey: read the route after its grant and fixture setup are visible.
            // The ZCode grant reads by itself, and a refresh sent before its Keychain answer holds that read back.
            if route.id != "zcode-signin" {
                _ = try await application.composition.client.refresh(.init(scopes: [route.scope]), timeout: nil)
            }
            try await wait(route, "rendered quota card", in: application) {
                self.shownCard(route, in: application).map { self.shows(route.quota, in: $0) } ?? false
            }
            let shownOn = try await prove(route.quota, .current, of: route, answer: 0, in: application, on: surfaces, JourneySurface.allCases)
            XCTAssertEqual(try lineCount("journey-fallback.log", in: root), 0,
                           route.id + " the first reading asked the route it has to bypass")
            if let agent {
                let requests = await agent.count()
                XCTAssertGreaterThan(requests, 0, route.id + " must use the private credential channel")
            }

            // The other tools' rows as the first reading had them: a signed-out tool must take none of them away (#3351).
            let others = Set(application.composition.store.snapshot.rows?.projection.rows.map(\.id) ?? []).subtracting([route.tool])
            var lastReading: ShownCard?
            for (number, step) in route.steps.enumerated() {
                // A step that keeps no number leaves no reading; the step after it continues from the last one.
                if let shown = shownCard(route, in: application), !shown.member.account.windows.isEmpty { lastReading = shown }
                let before = try XCTUnwrap(lastReading, route.id + " has no card to continue from")
                await quit(application, surfaces)
                if let value = step.keychain { await agent?.signIn(value) }
                // The local route has no vendor answer: its step is a new render, saved while the app is closed.
                if route.id == "claude-statusline" {
                    try await captureStatusline(step.answer, root: root, launcher: launcher, environment: environment)
                }
                // Before the start: the engine's own read may be the request that this step waits for.
                let requestsBeforeStart = try lineCount("journey-requests.log", in: root)
                let fallbacksBeforeStart = try lineCount("journey-fallback.log", in: root)
                try step.answer.write(to: root.appendingPathComponent("journey-next"), atomically: true, encoding: .utf8)
                (application, surfaces) = try await launch(root: root, launcher: launcher, environment: environment, agent: agent)
                controller = application.scopeConsentEntry.controller
                try await replay(step, of: route, after: before, in: application, root: root,
                                 requests: requestsBeforeStart, fallbacks: fallbacksBeforeStart, others: others)
                _ = try await prove(step.quota, step.reading, of: route, answer: number + 1, in: application, on: surfaces, shownOn)
            }

            requestsBefore = try lineCount("journey-requests.log", in: root)
            credentialRequestsBefore = await agent?.count()
            if !route.local {
                XCTAssertGreaterThan(requestsBefore, 0, route.id + " must invoke the fixture reader")
            }
            let confirmation = try XCTUnwrap(controller.requestRevoke(route.scope), route.id + " revoke control")
            let revoked = await controller.confirm(confirmation.id)
            XCTAssertEqual(revoked, .sent, route.id + " revoke was submitted")
            try await wait(route, "quota windows removed on revocation", in: application) {
                controller.facts?.scopes.first { $0.scope == route.scope }?.state == .denied
                    && !application.composition.accountMembers.members.contains { $0.rowID == route.tool && !$0.account.windows.isEmpty }
            }
            let store = application.composition.store
            var replies: [(WireRequestID, [WireRefreshScheduled])] = []
            let observer = store.observeRefreshReplies { replies.append(($0, $1)) }
            defer { store.removeRefreshReplyObserver(observer) }
            let refresh = try await application.composition.client.refresh(.init(scopes: [route.scope]), timeout: nil)
            let reply = try XCTUnwrap(replies.first { $0.0 == refresh.requestID }?.1.first)
            XCTAssertEqual(reply.scope, route.scope)
            XCTAssertEqual(reply.disabledReason, .readOnly, route.id + " revoked refresh must be refused")
        } catch {
            await quit(application, surfaces)
            throw error
        }
        await quit(application, surfaces)
        XCTAssertEqual(try lineCount("journey-requests.log", in: root), requestsBefore,
                       route.id + " must make no reader requests after revocation")
        let credentialRequestsAfter = await agent?.count()
        XCTAssertEqual(credentialRequestsAfter, credentialRequestsBefore, route.id + " must make no credential requests after revocation")
    }

    /// Each surface shows exactly the figures of the provider's answer, or none where no valid reading is left. Returns the
    /// surfaces that passed. Only an unnamed surface may be left out when the first reading has no row there.
    private func prove(_ quota: Quota, _ reading: JourneyFigures.Reading, of route: Route, answer: Int, in application: EngineDockMenuApplication,
                       on surfaces: JourneySurfaces, _ wanted: [JourneySurface]) async throws -> [JourneySurface] {
        let stage = answer == 0 ? "first reading" : route.steps[answer - 1].answer + " (" + route.steps[answer - 1].state + ")"
        var passed: [JourneySurface] = []
        let expected = JourneyFigures(byRole: quota.byRole ?? quota.percent.map { ["": $0] } ?? [:], reading: reading,
                                      perModel: route.perModelOnly, modelName: route.modelName)
        for surface in wanted {
            let end = ContinuousClock.now + .seconds(20)
            var problem: String?, drawn: JourneyDrawing?
            while true {
                drawn = try await surfaces.drawing(on: surface, tool: route.tool)
                if let drawing = drawn {
                    problem = expected.problem(on: surface, with: drawing)
                    if problem == nil { break }
                } else {
                    problem = "has drawn nothing"
                }
                guard ContinuousClock.now < end else { break }
                try await Task.sleep(for: .milliseconds(50))
            }
            if let problem {
                if answer == 0, !route.requiredSurfaces.contains(surface), drawn == JourneyDrawing() { continue }
                XCTFail("\(route.id), \(surface.rawValue), \(stage): \(problem). Last seen: \(lastSeen(route, in: application, after: nil))")
                throw CancellationError()
            }
            passed.append(surface)
            // The train's step reads what was proven from these lines (scripts/train/journey-surfaces.mjs). They go to the stream
            // of XCTest's own lines, so that neither cuts the other.
            FileHandle.standardError.write(Data("D726 journey \(route.id) answer \(answer) proved its figure on: \(surface.rawValue)\n".utf8))
        }
        return passed
    }

    private func quit(_ application: EngineDockMenuApplication, _ surfaces: JourneySurfaces) async {
        surfaces.close()
        await application.composition.stop()
        application.composition.dock.close()
    }

    /// #3422: a changed or a missing figure on one surface fails the check the journeys use, and no other surface hides it.
    /// The rows are an engine scene's, so this needs no engine; te-audit-fast.spec.mjs shows the same on the drawn Deck.
    func testD726_AChangedOrMissingFigureFailsItsSurface() throws {
        let name = "consent_later"
        struct Scenes: Decodable { struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }; let scenes: [Scene] }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/surfaces/scenes.json").standardizedFileURL
        let scene = try XCTUnwrap(JSONDecoder().decode(Scenes.self, from: Data(contentsOf: file)).scenes.first { $0.name == name })
        let answer = JourneyFigures(byRole: ["session": 62, "weekly": 71], reading: .current, perModel: false)

        func glance(_ edit: (inout [[String: Any]]) throws -> Void) throws -> String? {
            var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(scene.surfaces.glance)) as? [String: Any])
            var single = try XCTUnwrap(object["single"] as? [String: Any])
            var windows = try XCTUnwrap(single["windows"] as? [[String: Any]])
            try edit(&windows)
            single["windows"] = windows
            object["single"] = single
            let surface = try JSONDecoder().decode(WireSurface.self, from: JSONSerialization.data(withJSONObject: object))
            let face = TEGlanceFace(surface: surface, now: Date(timeIntervalSince1970: 1_800_000_000), chinese: false, dark: true,
                                    zaiMarkEnabled: true, panelWord: TEGlanceNativeContent.panelWord(chinese: false))
            return answer.problem(on: .glance, with: try XCTUnwrap(JourneySurfaces.drawing(of: face, tool: "codex")))
        }
        func widget(_ edit: (inout [[String: Any]]) throws -> Void) throws -> String? {
            let surface = try editedTEWidget(scene.surfaces.widget, edit)
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            try view.applyTEWidget(TEWidgetTileFace(surface, chinese: false, zaiMarkEnabled: true).tiles, rows: [],
                                   layout: TEWidgetLayout(side: 56, count: surface.rows.count), dark: true, locale: "en", topMark: nil,
                                   now: Date(timeIntervalSince1970: 1_800_000_000), deckOpen: false, font: StaticDockPreviewHost.teWidgetFont)
            return answer.problem(on: .widget, with: try XCTUnwrap(JourneySurfaces.drawing(of: view)))
        }
        func deck(_ figures: [JourneyDrawing.Figure]) -> String? { answer.problem(on: .deck, with: JourneyDrawing(figures: figures)) }
        let other = ["en": "61", "zh": "61"], nothing = ["en": "—", "zh": "—"], empty = ["en": "", "zh": ""]

        XCTAssertNil(try glance { _ in })
        XCTAssertEqual(try glance { $0[1]["value"] = other }, #"draws ["session 61%", "weekly 71%"], the provider answered ["session 62%", "weekly 71%"]"#)
        XCTAssertEqual(try glance { $0.remove(at: 1) }, #"draws ["weekly 71%"], the provider answered ["session 62%", "weekly 71%"]"#)
        XCTAssertNotNil(try glance { windows in
            let first = windows[0]["value"]
            windows[0]["value"] = windows[1]["value"]
            windows[1]["value"] = first
        }, "a figure under the other window's name")

        XCTAssertNil(try widget { _ in })
        XCTAssertNotNil(try widget { $0[0]["value"] = other })
        XCTAssertEqual(try widget { $0[0]["value"] = nothing; $0[0]["unit"] = empty }, "draws [], expected one figure")

        XCTAssertNil(deck([.init(role: "session", text: "62%"), .init(role: "weekly", text: "71%")]))
        XCTAssertNotNil(deck([.init(role: "session", text: "61%"), .init(role: "weekly", text: "71%")]))
        XCTAssertNotNil(deck([.init(role: "weekly", text: "71%")]))
    }

    private typealias ShownCard = (member: EngineAccountMember, card: DockCardContent)

    private func launch(root: URL, launcher: URL, environment: [String: String],
                        agent: JourneyCredentialAgent?) async throws -> (EngineDockMenuApplication, JourneySurfaces) {
        let surfaces = try JourneySurfaces()
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let application = EngineRowsEntry.make(configuration: .init(executableURL: launcher, applicationVersion: "synthetic-d726",
            allowedEnvironment: environment), settingsStore: settings, createsNativePanels: false,
            bundleURL: root.appendingPathComponent("Synthetic.app"), dockEnvironment: normalEntryTestEnvironment,
            makeClient: { surfaces.client($0, $1, agent: agent) }, activateSettings: {})
        await application.prepare()
        application.allowDockPresentation()
        surfaces.open(application)
        await application.composition.start()
        return (application, surfaces)
    }

    /// The app opens again after the reader's own waiting time, with the permission and the readings of the step before,
    /// and the vendor gives its next answer.
    private func replay(_ step: Step, of route: Route, after before: ShownCard, in application: EngineDockMenuApplication,
                        root: URL, requests: Int, fallbacks: Int, others: Set<String>) async throws {
        let controller = application.scopeConsentEntry.controller
        let stage = step.answer + " (" + step.state + ")"
        try await wait(route, stage + ": permission kept", in: application, after: before) {
            controller.canMutate && controller.facts?.scopes.first { $0.scope == route.scope }?.state == .allowed
        }
        let withheld = step.withheldOnStart == true
        if !withheld {
            // Exercise the app's unscoped Refresh with only OpenCode's stored key allowed.
            let scopes: [String]? = route.usesOpenCodeStore ? nil : [route.scope]
            _ = try await application.composition.client.refresh(.init(scopes: scopes), timeout: nil)
        }
        if step.showsNoNumber {
            try await wait(route, stage + ": cause without a number", in: application, after: before) {
                guard let row = self.readerRow(route, in: application), row.reason.code.rawValue == step.lastFailure else { return false }
                let members = application.composition.accountMembers.members.filter { $0.rowID == route.tool }
                // The engine keeps the row for the menu and Settings; a row that is gone from those too does not pass.
                if step.onNoSurface { return members.isEmpty && !row.surfaces.contains(.dock) && row.surfaces.contains(.settings) }
                return row.state == .needsAction && !members.contains { !$0.account.windows.isEmpty }
            }
            if step.onNoSurface {
                XCTAssertEqual(readerRow(route, in: application)?.reason.text.en, step.settingsReason, stage)
                let present = Set(application.composition.store.snapshot.rows?.projection.rows.map(\.id) ?? [])
                XCTAssertFalse(others.isEmpty, stage + " must have other tools to keep")
                XCTAssertEqual(others.subtracting(present), [], stage + " took the rows of other tools away")
                try await wait(route, stage + ": Settings names the reason", in: application, after: before) {
                    self.settingsLine(route, controller)?.hasPrefix(step.settingsReason ?? "") == true
                }
            }
            try assertAsked(step, of: route, in: root, requests: requests, fallbacks: fallbacks, stage)
            return
        }
        // The engine's record of the failed read. Until it stands, "no failure shown" would prove nothing.
        let record = root.appendingPathComponent("Library/Caches/modelplan/read-schedule/" + route.tool + ".json")
        try await wait(route, stage + ": card", in: application, after: before) {
            guard let shown = self.shownCard(route, in: application), self.shows(step.quota, in: shown) else { return false }
            let failure = shown.member.account.lastFailure?.code.rawValue
            if withheld {
                return failure == nil && (try? String(contentsOf: record, encoding: .utf8))?.contains("\"withheld\":true") == true
            }
            return failure == step.lastFailure && shown.member.account.valueState == (step.lastFailure == nil ? .current : .retained)
        }
        if withheld {
            // The record comes just before the rows that follow it. A failure that was not withheld would be here by now.
            try await Task.sleep(for: .seconds(2))
            XCTAssertNil(shownCard(route, in: application)?.member.account.lastFailure, stage)
        }
        // Use the same instant for projection and the reading-age assertion, even across a minute boundary.
        let now = Date()
        let shown = try XCTUnwrap(shownCard(route, in: application, at: now), stage)
        let view = DockCardView(frame: .zero)
        var style = DockCardStyle()
        style.width = 240
        style.teFont = StaticDockPreviewHost.teWidgetFont
        try view.apply(shown.card, style: style)
        let fields = view.subviews.compactMap { $0 as? NSTextField }
        let name = "\(route.id): \(stage)\n\(view.paintedLinesForChecks)"
        try assertAsked(step, of: route, in: root, requests: requests, fallbacks: fallbacks, name)
        if route.noAccount { XCTAssertNil(shown.member.subscriptionRef, name + " must name no account") }
        XCTAssertEqual(application.composition.accountMembers.members.filter { $0.rowID == route.tool }.count, 1, name)
        let conclusion = shown.card.rows.first { $0.id == "te.conclusion" }?.value ?? ""
        // A reply with one quota per model and no plan-wide window: the card's headline speaks of the model with the
        // least share left, under the name the engine gives it (#3206).
        let perModelOnly = route.perModelOnly
        var leastName = "", leastLeft = 0, leastID = ""
        if perModelOnly {
            XCTAssertTrue(shown.member.account.windows.allSatisfy { $0.modelScope != nil },
                          name + " is expected to read per-model windows only")
            let least = try XCTUnwrap(shown.member.account.windows
                .compactMap { window in window.remainingPercent.map { (window.label.en, $0, window.id) } }
                .min { $0.1 < $1.1 }, name)
            (leastName, leastLeft, leastID) = (least.0, Int(least.1.rounded()), least.2)
        }
        if step.lastFailure == nil {
            // A current reading says whether quota will last, or when it is expected to run out.
            let pattern = NSRegularExpression.escapedPattern(for: leastName)
            let current = perModelOnly
                ? "^(\(pattern) (lasts to its reset|\(leastLeft)% left)|! \(pattern) out ~.+ early)$"
                : "^(Can't tell yet if it will last|(5-hour|Weekly|Daily|Monthly|Extra) lasts to its reset"
                    + "|! (5-hour|Weekly|Daily|Monthly|Extra) out ~.+ early|Est\\. out in .+)$"
            XCTAssertNotNil(conclusion.range(of: current, options: .regularExpression),
                            name + " must read as a current reading: " + conclusion)
        } else {
            // card-old names the old value. A failed read that needs action leads with its cause
            // (card-failed-must-act-kept), with the kept value in the grey legend or a model row.
            XCTAssertTrue(shown.card.teDimmed, name)
            XCTAssertTrue(shown.card.stateLabel.isEmpty, name)
            let plan = shown.card.rows.first { $0.id == "te.basis" }?.value ?? ""
            let account = shown.member.account
            let accountRead = try XCTUnwrap(EngineResetTimestampContract.date(account.observedAt), name)
            XCTAssertGreaterThanOrEqual(now.timeIntervalSince(accountRead), 11 * 60, name)
            let window = account.windows.first { window in
                perModelOnly ? window.id == leastID : shown.card.teMainRowID == "quota:" + window.id
            }
            let observed = EngineResetTimestampContract.date(window?.observedAt) ?? accountRead
            // D943: an app that is simply closed is nothing_to_do, even on the
            // journey's older must-act route. The card keeps the value and names the cause.
            let notOpen = ReaderCause.notOpen(account.lastFailure?.code.rawValue, tool: route.tool)
            if !withheld && notOpen {
                let failure = try XCTUnwrap(account.lastFailure, name)
                XCTAssertEqual(failure.class, .nothingToDo, name)
                let cause = try XCTUnwrap(failure.text?.en, name)
                let stepText = try XCTUnwrap(failure.nextStep?.en, name)
                XCTAssertEqual(plan, cause + " · last ok " + TEWidgetTime.lastRead(observed, now: now, chinese: false), name)
                XCTAssertEqual(shown.card.rows.first { $0.id == "te.step" }?.value, stepText, name)
                let admitted = try XCTUnwrap(application.composition.presentedContent.snapshot.presentationRows[shown.member.id], name)
                let answer = try XCTUnwrap(admitted.surfaceCard, name)
                XCTAssertEqual(conclusion, answer.conclusion.en, name)
                XCTAssertEqual(plan, answer.basis.en, name)
                XCTAssertEqual(stepText, answer.guidance.en, name)
                XCTAssertTrue(application.composition.presentedContent.menuStatusLines?.contains(answer.menuLine.en) == true, name)
                XCTAssertTrue(answer.menuLine.en.hasSuffix(cause + " · " + stepText), name)
                XCTAssertFalse(fields.contains { $0.accessibilityIdentifier() == "dock.card.text.sign" }, name)
            }
            if !withheld && !notOpen && step.state == "failed-reading-user-must-act" {
                XCTAssertTrue(conclusion.hasPrefix("? "), name)
                XCTAssertTrue(fields.contains { $0.accessibilityIdentifier() == "dock.card.text.sign" && $0.stringValue == "?" }, name)
                XCTAssertFalse(plan.isEmpty, name)
                if step.reading == .signInEnded {
                    XCTAssertTrue(conclusion.hasPrefix("? Sign-in expired · last ok "), name)
                }
                if perModelOnly {
                    let model = try XCTUnwrap(shown.card.rows.first { $0.id == "quota:" + leastID && $0.kind == .extraQuota }, name)
                    XCTAssertEqual(model.remainingFraction.map { Int(($0 * 100).rounded()) }, leastLeft, name)
                } else {
                    let id = try XCTUnwrap(shown.card.teMainRowID, name)
                    let row = try XCTUnwrap(shown.card.rows.first { $0.id == id }, name)
                    let left = try XCTUnwrap(row.remainingFraction, name)
                    XCTAssertEqual(shown.card.teLegend?.quota, "quota left \(Int((left * 100).rounded()))%", name)
                }
            } else if perModelOnly {
                XCTAssertEqual(conclusion, "\(leastName) was \(leastLeft)%", name)
            } else {
                let kept = shown.member.account.windows.compactMap { window -> String? in
                    guard let row = shown.card.rows.first(where: { $0.id == "quota:" + window.id }),
                          let left = row.remainingFraction else { return nil }
                    // A window of no named period goes by its own label.
                    let title: String
                    switch window.role {
                    case .session: title = "5-hour"
                    case .weekly: title = "Weekly"
                    case .daily: title = "Daily"
                    case .monthly: title = "Monthly"
                    case .other, .unknown: title = row.label
                    }
                    return "\(title) was \(Int((left * 100).rounded()))%"
                }
                XCTAssertTrue(kept.contains(conclusion),
                              name + " must show a kept number as old: " + conclusion + " of \(kept)")
            }
            XCTAssertFalse(plan.contains("resets in"), name + " must give no forecast on an old reading")
            let time: String
            if withheld {
                // The engine writes the age of a kept reading; the card shows that text.
                let sent = application.composition.presentedContent.snapshot.presentationRows[shown.member.id]?.surfaceCard
                let age = try XCTUnwrap(sent?.basis.en, name)
                XCTAssertFalse(age.isEmpty, name + " must have the age of its reading from the engine")
                XCTAssertEqual(plan, age, name)
                time = age
            } else {
                time = "last ok " + TEWidgetTime.lastRead(observed, now: now, chinese: false)
                XCTAssertTrue(conclusion.hasSuffix(time) || plan.hasSuffix(time), name)
            }
            if perModelOnly {
                let number = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text.row.quota:" + leastID + ".value" }, name)
                XCTAssertEqual(number.stringValue, "\(leastLeft)%", name)
                XCTAssertEqual(number.textColor, style.muted, name)
                XCTAssertFalse(number.isHidden, name)
                XCTAssertTrue(view.bounds.contains(number.frame), name)
            }
            let reading = try XCTUnwrap(fields.first { $0.stringValue.contains(time) }, name + "\nExpected: " + time)
            XCTAssertFalse(reading.isHidden, name)
            XCTAssertTrue(view.bounds.contains(reading.frame), name)
            XCTAssertLessThanOrEqual(reading.attributedStringValue.size().width, reading.bounds.width - 4, name)
        }
        if step.newSignIn == true {
            XCTAssertNotEqual(shown.member.subscriptionRef, before.member.subscriptionRef, name)
            for row in before.card.rows where row.kind == .quota || row.kind == .extraQuota {
                guard let old = row.remainingFraction else { continue }
                XCTAssertFalse(shows(old, in: shown.card), name + " must not show a number of the sign-in before")
            }
        } else {
            XCTAssertEqual(shown.member.subscriptionRef, before.member.subscriptionRef, name)
        }
    }

    /// The step's answer was asked for again, and the bypassed route only when the step hands over to it.
    private func assertAsked(_ step: Step, of route: Route, in root: URL, requests: Int, fallbacks: Int, _ name: String) throws {
        if route.local {
            XCTAssertEqual(try lineCount("journey-requests.log", in: root), requests, name + " is local and sends no request")
        } else {
            XCTAssertGreaterThan(try lineCount("journey-requests.log", in: root), requests, name + " must come from a new request")
        }
        XCTAssertEqual(try lineCount("journey-fallback.log", in: root) > fallbacks, step.fallback == true,
                       name + " must ask the bypassed route only on a hand-off")
    }

    private func readerRow(_ route: Route, in application: EngineDockMenuApplication) -> RowsRow? {
        application.composition.store.snapshot.rows?.projection.rows.first { $0.id == route.tool }
    }

    /// The line Settings draws for a tool without a subscription, composed as the Settings view composes it.
    private func settingsLine(_ route: Route, _ controller: ScopeConsentController) -> String? {
        SubscriptionRowModel.build(subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: controller.settingsTools,
            facts: controller.toolRowFacts, isReading: { controller.isToolReading($0) }, name: { SettingsText($0, $0) })
            .row(forTool: route.tool)?.status.english
    }

    private func shownCard(_ route: Route, in application: EngineDockMenuApplication, at now: Date? = nil) -> ShownCard? {
        guard let member = application.composition.accountMembers.members.first(where: { $0.rowID == route.tool }),
              let card = try? application.composition.dock.cardContent(for: member.id, at: now) else { return nil }
        return (member, card)
    }

    private func shows(_ expected: Double, in card: DockCardContent) -> Bool {
        card.rows.contains { row in
            guard row.kind == .quota || row.kind == .extraQuota, let remaining = row.remainingFraction else { return false }
            return abs(remaining - expected) < 0.0001
        }
    }

    private func shows(_ expected: Quota, in shown: ShownCard) -> Bool {
        guard let byRole = expected.byRole else {
            return expected.percent.map { shows($0 / 100, in: shown.card) } ?? false
        }
        let windows = shown.member.account.windows
        let rows = shown.card.rows.filter { $0.kind == .quota || $0.kind == .extraQuota }
        return windows.count == byRole.count && rows.count == byRole.count && byRole.allSatisfy { role, percent in
            let matching = windows.filter { $0.role == Quota.roles[role] }
            guard matching.count == 1, let row = rows.first(where: { $0.id == "quota:" + matching[0].id }),
                  let remaining = row.remainingFraction else { return false }
            return abs(remaining - percent / 100) < 0.0001
        }
    }

    /// What a fixture recorded in one of its logs; none written yet is none.
    private func lineCount(_ name: String, in root: URL) throws -> Int {
        let log = root.appendingPathComponent(name)
        do {
            return try String(contentsOf: log, encoding: .utf8).split(separator: "\n").count
        } catch CocoaError.fileReadNoSuchFile {
            return 0
        }
    }

    private func wait(_ route: Route, _ stage: String, in application: EngineDockMenuApplication,
                      after before: ShownCard? = nil, until predicate: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(20)
        while !predicate() && ContinuousClock.now < end {
            try await Task.sleep(for: .milliseconds(25))
        }
        if !predicate() {
            XCTFail("\(route.id) timed out waiting for \(stage). Last seen: \(lastSeen(route, in: application, after: before))")
            throw CancellationError()
        }
    }

    /// What the route showed when a wait gave up. Every reading in a journey is the fixture's invented one.
    private func lastSeen(_ route: Route, in application: EngineDockMenuApplication, after before: ShownCard?) -> String {
        let cause = readerRow(route, in: application).map { "row \($0.state) \($0.reason.code.rawValue); " } ?? "no row; "
        let members = application.composition.accountMembers.members.filter { $0.rowID == route.tool }
        guard !members.isEmpty else { return cause + "no member" }
        return cause + members.map { member -> String in
            let account = member.account
            let age = account.observedAt.map { stamp -> String in
                let format = ISO8601DateFormatter()
                format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                guard let date = format.date(from: stamp.rawValue) ?? ISO8601DateFormatter().date(from: stamp.rawValue) else {
                    return "of " + stamp.rawValue
                }
                return "\(Int(Date().timeIntervalSince(date))) s"
            } ?? "none"
            let changed = before.map { String($0.member.subscriptionRef != member.subscriptionRef) } ?? "no earlier reading"
            let composition = application.composition
            let sent = composition.teSurfaces.dockRows.first { $0.memberId == member.id }?.card
            let admitted = composition.presentedContent.snapshot.presentationRows[member.id]
            let retained = composition.contentProvider.retainedWindows.filter { $0.memberID == member.id }
            let card = (try? application.composition.dock.cardContent(for: member.id))
                .map { content in content.rows.map { row in "\(row.id)=\(row.value)" }.joined(separator: "; ") } ?? "no card"
            return "valueState \(account.valueState), lastFailure \(account.lastFailure?.code.rawValue ?? "none"), "
                + "observedAt age \(age), subscriptionRef changed \(changed), "
                + "engine card windows \(sent?.windows.count ?? -1), retained proofs \(retained.count), "
                + "admitted card \(admitted?.surfaceCard != nil), card rows [\(card)]"
        }.joined(separator: " | ")
    }

    private func quote(_ value: String) -> String { "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'" }

    private func script(_ name: String, in root: URL, _ value: String) throws -> URL {
        let path = root.appendingPathComponent(name)
        try value.write(to: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path.path)
        return path
    }

    private func captureStatusline(_ answer: String, root: URL, launcher: URL,
                                   environment: [String: String]) async throws {
        let line = try XCTUnwrap(Self.statuslines[answer], "status line for " + answer)
        try #"{"oauthAccount":{"accountUuid":"\#(line.account)","organizationUuid":"journey-org"}}"#
            .write(to: root.appendingPathComponent(".claude.json"), atomically: true, encoding: .utf8)
        let reset = Int(Date().addingTimeInterval(6 * 3600).timeIntervalSince1970)
        let body = #"{"session_id":"d726-statusline-\#(line.account)","rate_limits":{"seven_day":{"used_percentage":\#(line.used),"resets_at":\#(reset)}}}"#
        try await runCLI(["statusline", "--offline", "--record-only"], input: body, launcher: launcher, environment: environment)
    }

    /// One command of the fixture-enabled CLI, run while the app is closed or beside it.
    private func runCLI(_ arguments: [String], input text: String, launcher: URL,
                        environment: [String: String]) async throws {
        let child = Process(), input = Pipe()
        child.executableURL = launcher
        child.arguments = arguments
        child.environment = environment
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        child.standardInput = input
        try child.run()
        try input.fileHandleForWriting.write(contentsOf: Data(text.utf8))
        try input.fileHandleForWriting.close()
        let end = ContinuousClock.now + .seconds(8)
        while child.isRunning && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
        if child.isRunning { child.terminate(); throw CancellationError() }
        XCTAssertEqual(child.terminationStatus, 0)
    }
}
