// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanTEShell
import ModelPlanWire
import WebKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

/// #3422: where a reader journey proves its figure. The check of the journeys' log uses the same names
/// (scripts/train/journey-surfaces.mjs).
enum JourneySurface: String, CaseIterable, Decodable, Sendable { case deck, glance, widget }

/// What a surface shows of a subscription now.
struct JourneyDrawing: Equatable {
    /// A drawn figure with its unit, and the role of its window where the surface writes the window beside it.
    struct Figure: Equatable, Decodable { let role: String?; let text: String }

    var figures: [Figure] = []
    /// The sentence on the subscription's row, or the Deck's consent text when the signed-out row leaves.
    var spoken: String?
    /// The subscriptions the Deck draws as a lost reading.
    var lost = 0
}

/// The figures of one provider answer and what became of the reading, held against what a surface shows.
struct JourneyFigures {
    enum Reading {
        case current, kept
        /// The first failed read, which is withheld: a surface may still draw the figure as a current one.
        case withheld
        /// The sign-in ended, the last figure is still valid.
        case signInEnded
        /// No valid reading is left, and the user must act.
        case lost
        /// The subscription left every surface.
        case gone
    }

    /// By the role of the window; a case with one window does not name it, and its role is "".
    let byRole: [String: Double]
    let reading: Reading
    /// The answer has one quota per model and no plan-wide window (#3206): the Glance and the widget then paint no number
    /// for the plan, and say the model's in the sentence of the row.
    let perModel: Bool
    /// The engine's name for that quota, which the sentence of the row says.
    var modelName = "Other model"

    private static let spokenWindows = ["": "quota", "session": "5-hour quota", "daily": "daily quota",
                                        "weekly": "weekly quota", "monthly": "monthly quota"]
    private static func text(_ percent: Double) -> String { "\(Int(percent.rounded()))%" }

    /// What is wrong with the surface, or nil.
    func problem(on surface: JourneySurface, with drawing: JourneyDrawing) -> String? {
        if surface == .deck {
            let lost = reading == .lost ? 1 : 0
            if drawing.lost != lost { return "draws \(drawing.lost) lost readings, expected \(lost)" }
            if reading == .gone {
                if let problem = nothingDrawn(drawing) { return problem }
                guard let text = drawing.spoken, text == "We ask before reading" ||
                    text.hasPrefix("Waiting for consent · select the key to review") else {
                    return "missing the consent text on Quota All after sign-out"
                }
                return nil
            }
            return reading == .lost ? nothingDrawn(drawing) : allDrawn(drawing)
        }
        guard let spoken = drawing.spoken else { return reading == .gone ? nothingDrawn(drawing) : "has no row for the subscription" }
        if reading == .gone { return "still has a row: " + spoken }
        if reading == .lost || (perModel && reading == .signInEnded) {
            return nothingDrawn(drawing) ?? (spoken.contains("can't be read") ? nil : "does not say that the quota can't be read: " + spoken)
        }
        if perModel { return perModelProblem(on: surface, drawing, spoken) }
        if surface == .glance { return allDrawn(drawing) }
        // A tile has room for one window; its sentence names which.
        guard drawing.figures.count == 1, let figure = drawing.figures.first else { return "draws \(drawing.figures.map(\.text)), expected one figure" }
        let named = byRole.contains { role, percent in
            Self.text(percent) == figure.text && spoken.contains((Self.spokenWindows[role] ?? role) + " " + figure.text + " left")
        }
        return named ? nil : "draws \(figure.text) and says \"\(spoken)\", the provider answered \(wanted)"
    }

    private var wanted: [String] {
        byRole.map { role, percent in role.isEmpty ? Self.text(percent) : role + " " + Self.text(percent) }.sorted()
    }

    private func nothingDrawn(_ drawing: JourneyDrawing) -> String? {
        drawing.figures.isEmpty ? nil : "still draws \(drawing.figures.map(\.text))"
    }

    private func allDrawn(_ drawing: JourneyDrawing) -> String? {
        let drawn = drawing.figures.map { figure in
            byRole.keys.contains("") ? figure.text : (figure.role ?? "no window") + " " + figure.text
        }.sorted()
        return drawn == wanted ? nil : "draws \(drawn), the provider answered \(wanted)"
    }

    private func perModelProblem(on surface: JourneySurface, _ drawing: JourneyDrawing, _ spoken: String) -> String? {
        let figure = byRole.values.first.map(Self.text) ?? ""
        let sentence = reading == .current ? ["\(modelName) \(figure) left"]
            : reading == .withheld ? ["\(modelName) \(figure) left", "\(modelName) was \(figure)"] : ["\(modelName) was \(figure)"]
        guard sentence.contains(where: { spoken.contains($0) }) else {
            return "says \"\(spoken)\", the provider answered \(figure) for the model"
        }
        // The Glance paints the model's window of a current reading.
        if surface == .glance, reading == .current || !drawing.figures.isEmpty { return allDrawn(drawing) }
        return nothingDrawn(drawing)
    }
}

/// The app's Deck page without a window: the official page, fed by the app's own coordinator, as `CockpitWindowController`
/// feeds the one in the Deck window. What the window adds (hull, motion, keys) shows no figure.
@MainActor final class JourneyDeckPage: NSObject, CockpitPageSurface, WKNavigationDelegate, WKScriptMessageHandler {
    var onReady: (() -> Void)?
    var onIntent: ((CockpitIntent) -> Void)?
    var onClosed: (() -> Void)?
    var queryTicket: CockpitQueryTicket? { ended ? nil : bridge.queryTicket }
    private(set) var ended = false

    private struct Message { let call: String; let raw: String; let isLoad: Bool }
    private let bridge: CockpitBridgeState
    private let web: WKWebView
    private let appearance = CockpitAppearance(theme: .night, locale: .en, profile: .full, reduceMotion: true, skin: .teBlack)
    private var scope = "all"
    // The bridge accepts only the latest display's rendered receipt and installs its member keys then.
    private var rendered = false
    private var signedOutNames: [String: String] = [:]
    private var opened = false
    private var outbox: [Message] = []
    private var sending = false
    private var clearWaiters: [CheckedContinuation<Void, Never>] = []

    init(bundle: VerifiedCockpitBundle, context: CockpitEngineContext) {
        bridge = CockpitBridgeState(context: context)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 580, height: 528), configuration: configuration)
        super.init()
        configuration.userContentController.add(self, name: "cockpit")
        web.navigationDelegate = self
    }

    /// The official bundle that `npm run build:official` wrote.
    static func officialBundle(skipIfMissing: Bool = false) throws -> VerifiedCockpitBundle {
        let root = repository.appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest: Data
        do {
            manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        } catch let error as CocoaError where skipIfMissing && error.code == .fileReadNoSuchFile {
            throw XCTSkip("Missing desktop/cockpit/.tmp/official/bundle-manifest.json. Run npm run build:official --prefix desktop/cockpit")
        }
        return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    }

    private static let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../..").standardizedFileURL

    /// What the page draws, read by the script that the browser check of the same journeys uses.
    func drawing(tool: String) async throws -> JourneyDrawing? {
        struct Reply: Decodable { let figures: [JourneyDrawing.Figure]; let lost: Int; let spoken: String? }
        guard !ended, bridge.ready, !bridge.blocked else { return nil }
        let script = try String(contentsOf: Self.repository.appendingPathComponent("desktop/tests/shared/deck-quota-figures.js"), encoding: .utf8)
        let ready = rendered && !sending && outbox.isEmpty
        let name = signedOutNames[tool] ?? ""
        let arguments: [String: Any] = ["rendered": ready, "signedOutName": name]
        guard let raw = try await web.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page) as? String,
              rendered, !sending, outbox.isEmpty else { return nil }
        let reply = try JSONDecoder().decode(Reply.self, from: Data(raw.utf8))
        return JourneyDrawing(figures: reply.figures, spoken: reply.spoken, lost: reply.lost)
    }

    func open() {
        guard !opened, !ended else { return }
        opened = true
        web.load(URLRequest(url: URL(string: "modelplan-cockpit://bundle/index.html?pageId=\(bridge.pageID.uuidString)&skin=te&form=deck")!))
    }

    func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {
        guard let raw = try? bridge.display(data, ticket: ticket) else { return }
        rendered = false
        signedOutNames.removeAll()
        for row in data.projection.rows where row.reason.code.rawValue == "not_signed_in" && row.reason.text.en == "Not signed in" {
            if row.surfaces.contains(.settings) && !row.surfaces.contains(.dock) { signedOutNames[row.id] = row.name.en }
        }
        send(raw)
    }

    func updateScope(_ key: String) {
        scope = key
        // The coordinator already knows the new keys. Hold its choice until the bridge can send it.
        guard rendered, bridge.ready, !bridge.blocked else { return }
        send(try? bridge.setShell(shell))
    }

    func clearPrivateViews(adopting context: CockpitEngineContext?) async {
        guard !ended else { return }
        // A page that has not loaded yet holds nothing; the journey opens the next one.
        guard bridge.ready, let raw = try? bridge.clear(adopting: context) else { discard(); return }
        rendered = false
        signedOutNames.removeAll()
        await withCheckedContinuation { continuation in
            clearWaiters.append(continuation)
            send(raw, call: "clear")
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(5))
                // A page that cannot say it is empty goes, as in the app.
                guard let self, !self.clearWaiters.isEmpty else { return }
                self.discard()
            }
        }
    }

    func discard() {
        guard !ended else { return }
        ended = true
        signedOutNames.removeAll()
        outbox.removeAll()
        bridge.dispose()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cockpit")
        web.navigationDelegate = nil
        web.stopLoading()
        let waiters = clearWaiters
        clearWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
        onClosed?()
    }

    private var shell: CockpitShellState {
        CockpitShellState(closed: false, attached: true, forcedClosed: false, tier: .tall, scope: scope)
    }

    private func present() {
        send(try? bridge.setAppearance(appearance))
        send(try? bridge.setVisibility(CockpitVisibility(visible: true, occluded: false, key: true)))
        onReady?()
    }

    /// One message at a time, in the order of the host: the page refuses an older one.
    private func send(_ raw: String?, call: String = "receive", isLoad: Bool = false) {
        guard let raw, !ended else { return }
        outbox.append(Message(call: call, raw: raw, isLoad: isLoad))
        deliver()
    }

    private func deliver() {
        guard !sending, !ended, !outbox.isEmpty else { return }
        let next = outbox.removeFirst()
        sending = true
        let script = (next.isLoad ? "await import('modelplan-cockpit://bundle/src/main.js');" : "")
            + "return window.modelPlanCockpit.\(next.call)(raw) === true"
        web.callAsyncJavaScript(script, arguments: ["raw": next.raw], in: nil, in: .page) { [weak self] result in
            Task { @MainActor in
                guard let self else { return }
                self.sending = false
                if next.isLoad || next.call == "clear" {
                    guard case .success(let value) = result, value as? Bool == true else { self.discard(); return }
                }
                self.deliver()
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !ended, message.frameInfo.isMainFrame, let raw = message.body as? String,
              let receipt = try? bridge.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle")) else { return }
        switch receipt {
        case .ready: present()
        case .rendered:
            rendered = true
            updateScope(scope)
        case .cleared:
            let waiters = clearWaiters
            clearWaiters.removeAll()
            for waiter in waiters { waiter.resume() }
            if bridge.queryTicket != nil { present() }
        default: break
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let raw = try? bridge.load(appearance, shell: shell) else { discard(); return }
        send(raw, isLoad: true)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { discard() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { discard() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { discard() }
}

/// The Deck, the native Glance and the widget of one launched app, read as they are drawn.
@MainActor final class JourneySurfaces {
    private let coordinator: EngineCockpitCoordinator
    private let pages: Pages
    private weak var application: EngineDockMenuApplication?

    @MainActor private final class Pages { var last: JourneyDeckPage? }

    init() throws {
        let bundle = try JourneyDeckPage.officialBundle(), pages = Pages()
        self.pages = pages
        coordinator = EngineCockpitCoordinator { context in
            let page = JourneyDeckPage(bundle: bundle, context: context)
            pages.last = page
            return page
        }
    }

    /// The app's client, with the consumers it has in the app: the store, and the coordinator of the Deck.
    func client(_ configuration: EngineClientConfiguration, _ store: EngineStore, agent: (any CredentialAgent)?) -> any EngineClient {
        let client = ProcessEngineClient(configuration: configuration, credentialAgent: agent,
                                         consumer: CockpitStoreFanout(store: store, cockpit: coordinator))
        coordinator.bind(client: client)
        return client
    }

    /// Opens the three surfaces of the started app.
    func open(_ application: EngineDockMenuApplication) {
        self.application = application
        // Only what the engine states counts, never the stand-in rows of the checks that run without an engine.
        application.composition.dock.teStatedRowsForChecks = nil
        application.mountNativeGlance(reviewConsent: { _ in }, addSubscription: {})
        application.teGlanceContent?.willShow(offersDeck: false, ready: {})
        coordinator.open()
    }

    func close() {
        application?.teGlanceContent?.didHide()
        coordinator.close()
    }

    /// What the surface shows of this tool's subscription, or nil while it has drawn nothing yet.
    func drawing(on surface: JourneySurface, tool: String) async throws -> JourneyDrawing? {
        guard let application else { return nil }
        switch surface {
        case .deck: return try await deck(tool, application)
        case .glance: return try glance(tool, application)
        case .widget: return widget(application)
        }
    }

    private func deck(_ tool: String, _ application: EngineDockMenuApplication) async throws -> JourneyDrawing? {
        // The page can go with a clear that comes while it still loads.
        guard let page = pages.last, !page.ended else { coordinator.open(); return nil }
        // Quota All draws four subscriptions at a time: show this one, as a press on its widget tile does.
        let member = application.composition.accountMembers.members.first { $0.rowID == tool && !$0.account.windows.isEmpty }
        let scope = member?.id ?? "all"
        if coordinator.selectedScope != scope { coordinator.selectScope(scope) }
        guard coordinator.selectedScope == scope else { return nil }
        return try await page.drawing(tool: tool)
    }

    private func glance(_ tool: String, _ application: EngineDockMenuApplication) throws -> JourneyDrawing? {
        guard let face = (application.teGlanceContent?.view as? TEGlanceFaceView)?.face, face.surface.state != .loading else { return nil }
        return try Self.drawing(of: face, tool: tool)
    }

    /// The figures a Glance paints: a number with its "%". The name of its window stands before it, or its column says it.
    static func drawing(of face: TEGlanceFace, tool: String) throws -> JourneyDrawing? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: 736, height: 848, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.translateBy(x: 0, y: 848)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        let lines = face.draw(plate: TECompactPlate(), scale: 2)
        let names = ["5h": "session", "Day": "daily", "Week": "weekly", "Month": "monthly"]
        var figures: [JourneyDrawing.Figure] = [], name: String?
        for (index, line) in lines.enumerated() {
            if let role = names[line.text] { name = role }
            guard line.text.allSatisfy(\.isNumber), index + 1 < lines.count, lines[index + 1].text == "%" else { continue }
            // One subscription with a current reading has a line per window. Else its row has the short window, then the long one.
            let role = face.surface.single != nil ? name : line.frame.minX < 200 ? "session" : "weekly"
            figures.append(.init(role: role, text: line.text + "%"))
        }
        let rows = face.surface.rows.filter { $0.rowId == tool && !$0.memberId.isEmpty }
        return JourneyDrawing(figures: figures, spoken: rows.isEmpty ? nil : rows.map(\.spoken.en).joined(separator: " "))
    }

    private func widget(_ application: EngineDockMenuApplication) -> JourneyDrawing? {
        guard application.composition.teSurfaces.widget.state != .loading else { return nil }
        return Self.drawing(of: application.composition.dock.dockView)
    }

    /// The figures the widget paints on its subscriptions' tiles. The journey's subscription is the only one.
    static func drawing(of view: DockInstrumentView) -> JourneyDrawing? {
        let facts = view.teTilesForChecks
        guard !facts.isEmpty else { return nil }
        var figures: [JourneyDrawing.Figure] = [], spoken: [String] = []
        for fact in facts {
            guard case .subscription(let id) = fact.tile else { continue }
            spoken.append(fact.spoken)
            let painted = view.teTileWordsForChecks(id) ?? []
            figures += painted.filter { $0.range(of: "^[0-9]+%$", options: .regularExpression) != nil }.map { .init(role: nil, text: $0) }
        }
        return JourneyDrawing(figures: figures, spoken: spoken.isEmpty ? nil : spoken.joined(separator: " "))
    }
}
