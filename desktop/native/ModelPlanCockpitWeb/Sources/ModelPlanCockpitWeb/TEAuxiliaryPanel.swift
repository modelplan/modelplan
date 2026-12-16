// SPDX-License-Identifier: MIT
import AppKit
import OSLog
import WebKit

@MainActor private final class TEAuxiliaryWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@MainActor private final class TEAuxiliaryMessages: NSObject, WKScriptMessageHandler {
    weak var panel: TEAuxiliaryPanel?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        panel?.receive(message)
    }
}

/// Hosts the TE About and Subscriptions pages in the Deck’s verified static bundle.
@MainActor public final class TEAuxiliaryPanel: NSObject, WKNavigationDelegate, NSWindowDelegate {
    public enum Kind: String { case about, subscriptions }
    public enum Link: String {
        case website, source, privacy, license
        public var url: URL {
            switch self {
            case .website: return URL(string: "https://modelplan.ai/")!
            case .source: return URL(string: "https://github.com/modelplan/modelplan")!
            case .privacy: return URL(string: "https://modelplan.ai/privacy")!
            case .license: return URL(string: "https://github.com/modelplan/modelplan/blob/main/LICENSE")!
            }
        }
    }
    public enum Intent {
        case link(Link), manage(tool: String, action: String), move(tool: String, target: String)
    }
    private struct Request: Decodable {
        let action: String
        let key: String?
        let value: String?
    }
    private let bundle: VerifiedCockpitBundle
    private var browser: WKWebView?
    private var page: URL?
    public private(set) var kind: Kind?
    private var loaded = false
    private var deliveredJSON: String?
    private var state: [String: Any] = [:]
    public private(set) var window: NSPanel?
    public var onIntent: ((Intent) -> Void)?
    public var onClose: ((NSWindow) -> Void)?

    public init(bundle: VerifiedCockpitBundle) { self.bundle = bundle }

    public func show(_ kind: Kind, state: [String: Any]) {
        if self.kind == kind, let window {
            update(state)
            window.makeKeyAndOrderFront(nil)
            return
        }
        close()
        let size: NSSize
        switch kind {
        case .about: size = NSSize(width: 360, height: 332)
        case .subscriptions: size = NSSize(width: 536, height: 448)
        }
        let frame = NSRect(origin: .zero, size: size)
        let destination = URL(string: "modelplan-cockpit://bundle/index.html?skin=te&panel=\(kind.rawValue)&pageId=\(UUID())")!
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
        let proxy = TEAuxiliaryMessages()
        proxy.panel = self
        configuration.userContentController.add(proxy, name: "tePanel")
        configuration.userContentController.add(proxy, name: "tePanelReady")
        let browser = CockpitWebView(frame: frame, configuration: configuration)
        browser.navigationDelegate = self
        browser.underPageBackgroundColor = .clear
        browser.setValue(false, forKey: "drawsBackground")

        let style: NSWindow.StyleMask = kind == .subscriptions ? [.titled, .closable, .miniaturizable] : [.borderless]
        let window = TEAuxiliaryWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        if kind == .about {
            window.isOpaque = false
            window.backgroundColor = .clear
        }
        window.hasShadow = true
        window.isMovableByWindowBackground = true
        window.delegate = self
        window.contentView = browser
        window.center()
        self.kind = kind
        self.browser = browser
        self.window = window
        page = destination
        update(state)
        browser.load(URLRequest(url: destination))
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(browser)
    }

    public func update(_ state: [String: Any]) {
        var state = state
        if kind == .subscriptions { state["systemWindowControls"] = true }
        self.state = state
        let chinese = state["locale"] as? String == "zh-CN"
        switch kind {
        case .about: window?.title = chinese ? "关于 ModelPlan" : "About ModelPlan"
        case .subscriptions: window?.title = chinese ? "订阅" : "ModelPlan Subscriptions"
        case nil: break
        }
        guard loaded, let browser, let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8), json != deliveredJSON else { return }
        deliveredJSON = json
        browser.callAsyncJavaScript("return window.modelPlanTEPanel.receive(JSON.parse(json))",
                                    arguments: ["json": json], in: nil, in: .page) { [weak self, weak browser] result in
            if case .success(let accepted) = result, accepted as? Bool == true { return }
            guard let self, let browser, self.browser === browser else { return }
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
        kind = nil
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
        guard message.name == "tePanel", loaded, window?.isKeyWindow == true else { return }
        switch request.action {
        case "close" where request.key == nil && request.value == nil: close()
        case "link" where kind == .about && request.value == nil:
            if let key = request.key.flatMap(Link.init(rawValue:)) { onIntent?(.link(key)) }
        case "move" where kind == .subscriptions:
            if let tool = request.key, let target = request.value {
                onIntent?(.move(tool: tool, target: target))
            }
        case "manage" where kind == .subscriptions:
            if let tool = request.key, let action = request.value {
                onIntent?(.manage(tool: tool, action: action))
            }
        default: break
        }
    }
}
