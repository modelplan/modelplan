// SPDX-License-Identifier: MIT
import AppKit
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

/// Host for the signed-off TE Settings and About layouts in the same verified static bundle as the Deck.
@MainActor public final class TEAuxiliaryPanel: NSObject, WKNavigationDelegate, NSWindowDelegate {
    public enum Kind: String { case settings, about, subscriptions }
    public enum Setting: String { case appearance, motion, contrast, channel, keySounds, haptics, selfTest }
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
        case set(Setting, String), subscriptions, replayTour, link(Link), manage(tool: String, action: String)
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
        case .settings: size = NSSize(width: 456, height: 416)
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
        let browser = CockpitWebView(frame: frame, configuration: configuration)
        browser.navigationDelegate = self
        browser.underPageBackgroundColor = .clear
        browser.setValue(false, forKey: "drawsBackground")

        let window = TEAuxiliaryWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.isMovableByWindowBackground = true
        switch kind {
        case .settings: window.title = "ModelPlan Settings"
        case .about: window.title = "About ModelPlan"
        case .subscriptions: window.title = "ModelPlan Subscriptions"
        }
        window.delegate = self
        window.contentView = browser
        window.center()
        self.kind = kind
        self.state = state
        self.browser = browser
        self.window = window
        page = destination
        browser.load(URLRequest(url: destination))
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(browser)
    }

    public func update(_ state: [String: Any]) {
        self.state = state
        guard loaded, let browser else { return }
        browser.callAsyncJavaScript("return window.modelPlanTEPanel.receive(snapshot)",
                                    arguments: ["snapshot": state], in: nil, in: .page, completionHandler: nil)
    }

    public func close() { window?.close() }

    public func windowWillClose(_ notification: Notification) {
        guard let window, notification.object as? NSWindow === window else { return }
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "tePanel")
        browser?.stopLoading()
        browser = nil
        self.window = nil
        state = [:]
        page = nil
        kind = nil
        loaded = false
        onClose?(window)
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard browser === webView, webView.url == page else { return }
        loaded = true
        update(state)
    }

    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.targetFrame?.isMainFrame == true && navigationAction.request.url == page ? .allow : .cancel)
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard loaded, window?.isKeyWindow == true, message.webView === browser, message.frameInfo.isMainFrame,
              message.frameInfo.request.url == page, let raw = message.body as? String, raw.utf8.count <= 256,
              let request = try? JSONDecoder().decode(Request.self, from: Data(raw.utf8))
        else { return }
        switch request.action {
        case "close" where request.key == nil && request.value == nil: close()
        case "subscriptions" where kind == .settings && request.key == nil && request.value == nil: onIntent?(.subscriptions)
        case "replayTour" where kind == .settings && request.key == nil && request.value == nil: onIntent?(.replayTour)
        case "link" where kind == .about && request.value == nil:
            if let key = request.key.flatMap(Link.init(rawValue:)) { onIntent?(.link(key)) }
        case "manage" where kind == .subscriptions:
            if let tool = request.key, let action = request.value {
                onIntent?(.manage(tool: tool, action: action))
            }
        case "set" where kind == .settings:
            if let key = request.key.flatMap(Setting.init(rawValue:)), let value = request.value { onIntent?(.set(key, value)) }
        default: break
        }
    }
}
