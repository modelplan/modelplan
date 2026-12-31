// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import OSLog
import WebKit

@MainActor private final class TEAuxiliaryMessages: NSObject, WKScriptMessageHandler {
    weak var panel: TEAuxiliaryPanel?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        panel?.receive(message)
    }
}

/// Hosts the glass of Subscriptions, or of the one-page first run, in the shared native TE window.
@MainActor public final class TEAuxiliaryPanel: NSObject, WKNavigationDelegate, NSWindowDelegate {
    public enum Kind: Sendable { case subscriptions, firstRun }
    public enum Intent: Equatable {
        case manage(tool: String, action: String), move(tool: String, target: String), subscriptions, retryEngine
    }
    struct Request: Decodable {
        let action: String
        let key: String?
        let value: String?
    }
    public let kind: Kind
    private let bundle: VerifiedCockpitBundle
    private let surface: TELayout.Surface
    private let glassRect: NSRect
    private var frame: TEWindowFrame?
    private var addKey: NSButton?
    private var footer: NSTextField?
    private var adding = false
    private var changingMode = false
    private var pageAcceptedState = false
    private var browser: WKWebView?
    private var page: URL?
    private var loaded = false
    private var deliveredJSON: String?
    private var state: [String: Any] = [:]
    public private(set) var window: NSWindow?
    public var onIntent: ((Intent) -> Void)?
    public var onClose: ((NSWindow) -> Void)?

    public init?(bundle: VerifiedCockpitBundle, surface: TELayout.Surface, kind: Kind = .subscriptions) {
        guard let glass = surface.parts.first(where: { $0.id == "lcd-main" })?.rect else { return nil }
        self.kind = kind
        self.bundle = bundle
        self.surface = surface
        self.glassRect = NSRect(x: glass.x, y: glass.y, width: glass.w, height: glass.h)
        super.init()
    }

    private func finish(for state: [String: Any]) -> TEWindowFrame.Finish {
        state["theme"] as? String == "night" ? .black : .silver
    }

    private var chinese: Bool { state["locale"] as? String == "zh-CN" }
    private var title: String {
        switch kind {
        case .subscriptions: chinese ? "订阅" : "Subscriptions"
        case .firstRun: chinese ? "设置 ModelPlan" : "Set up ModelPlan"
        }
    }
    static func page(_ kind: Kind) -> String { kind == .firstRun ? "first-run" : "subscriptions" }

    @discardableResult
    public func show(state: [String: Any]) -> Bool {
        if let window {
            update(state)
            window.makeKeyAndOrderFront(nil)
            return true
        }
        let frame = TEWindowFrame(surface: surface, finish: finish(for: state))
        let destination = URL(string: "modelplan-cockpit://bundle/index.html?skin=te&panel=\(Self.page(kind))&chrome=host&pageId=\(UUID())")!
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
        let proxy = TEAuxiliaryMessages()
        proxy.panel = self
        configuration.userContentController.add(proxy, name: "tePanel")
        configuration.userContentController.add(proxy, name: "tePanelReady")
        let browser = CockpitWebView(frame: glassRect, configuration: configuration)
        browser.navigationDelegate = self
        browser.underPageBackgroundColor = .clear
        browser.setValue(false, forKey: "drawsBackground")

        self.state = state
        let window = frame.makeWindow(title: title)
        window.isMovableByWindowBackground = true
        window.delegate = self
        self.browser = browser
        self.window = window
        mount(frame, browser: browser)
        window.center()
        page = destination
        update(state)
        browser.load(URLRequest(url: destination))
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(browser)
        return true
    }

    private func mount(_ frame: TEWindowFrame, browser: WKWebView) {
        self.frame = frame
        // The surface includes the title bar. AppKit supplies it outside the flipped content view.
        browser.frame = glassRect.offsetBy(dx: 0, dy: -frame.titlebarHeight)
        frame.addSubview(browser)
        // Only Subscriptions offers manual entry. Keep its button across theme changes.
        if kind == .subscriptions, addKey == nil, let window = frame.window {
            let key = TEWindowFrame.makeKey("", style: .light, finish: frame.finish)
            key.frame = NSRect(x: 0, y: 0, width: 76, height: 24)
            key.target = self
            key.action = #selector(toggleAdding)
            let accessory = NSTitlebarAccessoryViewController()
            accessory.layoutAttribute = .right
            accessory.view = key
            window.addTitlebarAccessoryViewController(accessory)
            addKey = key
        }
        addKey?.nextKeyView = browser
        let footer = NSTextField(wrappingLabelWithString: "")
        footer.font = .systemFont(ofSize: 11, weight: .medium)
        footer.textColor = .secondaryLabelColor
        let footerTop: CGFloat = browser.frame.maxY + 16
        footer.frame = NSRect(x: 20, y: footerTop, width: surface.width - 40, height: 32)
        frame.addSubview(footer)
        self.footer = footer
    }

    /// The Add key's title; other native text that names the key is checked against it.
    public static func addKeyTitle(chinese: Bool) -> String { chinese ? "接入…" : "Add…" }

    private func refreshChrome() {
        if let window, window.title != title { window.title = title }
        addKey?.title = adding ? (chinese ? "返回" : "Back") : Self.addKeyTitle(chinese: chinese)
        addKey?.isEnabled = pageAcceptedState && !changingMode
        footer?.stringValue = chinese
            ? "读取额度周期、余量和重置时间，只在这台 Mac 上保存。\n不上传额度记录，不改任何工具的设置。"
            : "Reads quota periods, remaining amounts and reset times. Keeps them on this Mac.\nNo quota history is uploaded. Tool settings stay as they are."
    }

    @objc private func toggleAdding() {
        guard pageAcceptedState, !changingMode, let browser, window?.isKeyWindow == true else { return }
        changingMode = true
        refreshChrome()
        browser.callAsyncJavaScript("return window.modelPlanTEPanel.setAdding(adding)",
                                    arguments: ["adding": !adding], in: nil, in: .page) { [weak self, weak browser] _ in
            guard let self, let browser, self.browser === browser else { return }
            self.changingMode = false
            self.refreshChrome()
        }
    }

    public func update(_ state: [String: Any]) {
        var state = state
        state["systemWindowControls"] = true
        self.state = state
        let finish = finish(for: state)
        if let window, let browser, frame?.finish != finish {
            let next = TEWindowFrame(surface: surface, finish: finish)
            let addWasFocused = window.firstResponder === addKey
            next.install(in: window, title: title)
            mount(next, browser: browser)
            if window.isKeyWindow {
                let responder: NSResponder? = addWasFocused ? addKey : browser
                window.makeFirstResponder(responder)
            }
        }
        refreshChrome()
        guard loaded, let browser, let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8), json != deliveredJSON else { return }
        deliveredJSON = json
        browser.callAsyncJavaScript("return window.modelPlanTEPanel.receive(JSON.parse(json))",
                                    arguments: ["json": json], in: nil, in: .page) { [weak self, weak browser] result in
            guard let self, let browser, self.browser === browser else { return }
            if case .success(let accepted) = result, accepted as? Bool == true {
                self.pageAcceptedState = true
                self.refreshChrome()
                return
            }
            if self.deliveredJSON == json { self.deliveredJSON = nil }
            Logger(subsystem: "ai.modelplan.cockpit", category: "subscriptions").error("TE panel rejected its snapshot.")
        }
    }

    public func close() { window?.close() }

    public func windowWillClose(_ notification: Notification) {
        guard let window, notification.object as? NSWindow === window else { return }
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "tePanel")
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "tePanelReady")
        browser?.stopLoading()
        browser = nil
        self.window = nil
        state = [:]
        page = nil
        frame = nil
        addKey = nil
        footer = nil
        adding = false
        changingMode = false
        pageAcceptedState = false
        loaded = false
        deliveredJSON = nil
        onClose?(window)
    }

    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.targetFrame?.isMainFrame == true && navigationAction.request.url == page ? .allow : .cancel)
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.webView === browser, message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == "modelplan-cockpit",
              message.frameInfo.securityOrigin.host == "bundle", message.frameInfo.securityOrigin.port == 0,
              message.frameInfo.request.url == page, browser?.url == page,
              let raw = message.body as? String, raw.utf8.count <= 320,
              let request = try? JSONDecoder().decode(Request.self, from: Data(raw.utf8)) else { return }
        if message.name == "tePanelReady" {
            guard !loaded, request.action == "ready", request.key == nil, request.value == nil else { return }
            loaded = true
            update(state)
            return
        }
        guard message.name == "tePanel", loaded else { return }
        if kind == .subscriptions, request.action == "adding", request.key == nil, let value = request.value, ["true", "false"].contains(value) {
            adding = value == "true"
            refreshChrome()
            return
        }
        guard window?.isKeyWindow == true else { return }
        if request.action == "close", request.key == nil, request.value == nil { close() }
        else if let intent = Self.intent(request, kind: kind) { onIntent?(intent) }
    }

    /// What a page may ask for. The first-run page asks about one named tool at a time, and only for these actions.
    static func intent(_ request: Request, kind: Kind) -> Intent? {
        switch (kind, request.action, request.key, request.value) {
        case (.firstRun, "firstRunSubscriptions", nil, nil): .subscriptions
        case (.firstRun, "firstRunRetry", nil, nil): .retryEngine
        case (.firstRun, "manage", let tool?, let action?) where ["allow", "permissions", "retry", "update"].contains(action):
            .manage(tool: tool, action: action)
        case (.subscriptions, "manage", let tool?, let action?): .manage(tool: tool, action: action)
        case (.subscriptions, "move", let tool?, let target?): .move(tool: tool, target: target)
        default: nil
        }
    }
}
