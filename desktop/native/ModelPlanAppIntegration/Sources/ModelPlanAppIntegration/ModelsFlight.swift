// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import ModelPlanCockpitWeb

/// One disposable page per flight. Only the verified bundle is shared with the Deck.
@MainActor final class ModelsFlight: NSView, WKScriptMessageHandler, WKNavigationDelegate {
    var onCount: ((Int) -> Void)?
    var onSettled: (() -> Void)?
    var onReturned: (() -> Void)?
    var onCancel: (() -> Void)?
    var onBack: (() -> Void)?
    var onFailure: (() -> Void)?

    private static let page = URL(string: "modelplan-cockpit://bundle/flight.html")!
    private(set) var renderer: WKWebView?
    private var loaded = false
    private var disposed = false

    func prepare(deck: NativeDeckMount, web: WKWebView) async throws {
        guard !disposed, let bundle = deck.controls.bundle,
              let host = deck.window, let screen = window?.frame else { throw CancellationError() }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        bundle.installResources(in: configuration)
        configuration.userContentController.add(self, name: "flight")
        let view = WKWebView(frame: bounds, configuration: configuration)
        renderer = view
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.setValue(false, forKey: "drawsBackground")
        addSubview(view)
        view.load(URLRequest(url: Self.page))

        let pictures = try await flightPictures(deck: deck, web: web)
        let data = try await web.evaluateJavaScript("window.flightData()") as? [String: Any]
        guard let models = data?["models"] as? [[String: Any]], !models.isEmpty,
              let catalogue = data?["catalogue"] as? [[String: Any]] else { throw CancellationError() }
        let rect = host.convertToScreen(deck.convert(deck.bounds, to: nil))
        let options: [String: Any] = [
            "deckPicture": pictures,
            "deckRect": ["x": rect.minX - screen.minX, "y": screen.maxY - rect.maxY,
                         "w": rect.width, "h": rect.height],
            "theme": deck.presentation.theme == .night ? "black" : "silver",
            "language": deck.presentation.locale == .en ? "en" : "zh",
            "reducedMotion": deck.presentation.reduceMotion,
            "models": models, "catalogue": catalogue
        ]
        // A missing module never posts loaded. Bound the wait and let the host close on error.
        for _ in 0..<250 where !loaded && !disposed {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard loaded, !disposed else { throw CancellationError() }
        _ = try await view.callAsyncJavaScript("await window.launch.prepare(options); return true",
                                               arguments: ["options": options], in: nil, contentWorld: .page)
        try Task.checkCancellation()
    }

    func ignite() { send("ignite") }
    func skip() { send("skip") }
    func requestBack() {
        if renderer == nil { onBack?() } else { send("requestBack") }
    }
    func back() { send("back") }

    private func send(_ action: String) {
        renderer?.evaluateJavaScript("void window.launch.\(action)()") { [weak self] _, error in
            if let self, !self.disposed, error != nil { self.onFailure?() }
        }
    }

    func dispose() {
        disposed = true
        guard let view = renderer else { return }
        renderer = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: "flight")
        view.navigationDelegate = nil
        view.stopLoading()
        view.evaluateJavaScript("window.launch?.dispose()", completionHandler: nil)
        view.removeFromSuperview()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.targetFrame?.isMainFrame == true &&
                        navigationAction.request.url == Self.page ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onFailure?() }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !disposed, message.webView === renderer, message.frameInfo.isMainFrame,
              message.frameInfo.request.url == Self.page, let value = message.body as? String else { return }
        switch value {
        case "loaded": loaded = true
        case "3", "2", "1", "0": if let count = Int(value) { onCount?(count) }
        case "settled": onSettled?()
        case "returned": onReturned?()
        case "cancel": onCancel?()
        case "back": onBack?()
        case "search":
            guard let panel = window as? ModelsLaunchPanel, let renderer else { return }
            panel.searchRequested = true
            panel.makeKey()
            panel.makeFirstResponder(renderer)
            renderer.evaluateJavaScript("document.querySelector('input').focus()", completionHandler: nil)
        case "failed": onFailure?()
        default: break
        }
    }
}
