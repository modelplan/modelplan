// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import WebKit
import QuartzCore

/// Why a page ended. Recovery contract (G3-96, G3-116): only these end a page. A late receipt, a refused update, a
/// JavaScript exception or a full delivery queue never does; the page then keeps what it shows, the reading is marked
/// delayed and the page is probed (`CockpitPageHealth`). `recovery` says what each asks of the host.
public enum CockpitWindowFailure: String {
  /// The page's bridge is gone (it unloaded itself, or a call found no bridge).
  case pageAPIUnavailable
  /// The page refused its load message.
  case messageRejected
  /// The load call itself failed (the page module did not import).
  case javascriptFailed
  case navigationFailed, provisionalNavigationFailed, contentTerminated
  /// A privacy clear was not acknowledged in time: the page is disposed instead.
  case clearDeadline
  /// A privacy clear was refused, or could not be built: the page is disposed instead.
  case clearRejected
  /// The load message could not be built.
  case localEncoding
  /// G3-95: the bundled cockpit could not serve a file it admitted earlier (removed or changed since). A reinstall problem.
  case bundleResource
  /// The page speaks another contract version than this host.
  case unsupportedPageContract
  /// 30 active seconds without any answer, with at least two unanswered probes (`CockpitPageHealth`).
  case unresponsive
}

// WebKit's module CORS fetch requires NSHTTPURLResponse header fields, even
// for a custom scheme. Only public, hash-pinned static files use this response;
// private DTOs never have a scheme route. No credentialed CORS is enabled.
enum CockpitSchemeResponse {
  /// The production scheme and no-window checks share this verified asset path.
  static func load(request: URLRequest, bundle: VerifiedCockpitBundle) throws
    -> (response: HTTPURLResponse, data: Data)
  {
    guard let url = request.url, url.scheme == "modelplan-cockpit", url.host == "bundle",
      url.user == nil, url.password == nil, url.port == nil, request.httpMethod == "GET"
    else { throw CockpitBundleError.unsafePath }
    let data = try bundle.resource(path: String(url.path.dropFirst()))
    let mime = [
      "html": "text/html", "js": "text/javascript", "css": "text/css",
      "json": "application/json", "png": "image/png", "svg": "image/svg+xml",
      "woff2": "font/woff2", "woff": "font/woff", "txt": "text/plain", "md": "text/plain",
    ][url.pathExtension] ?? "application/octet-stream"
    return (make(url: url, mime: mime, bytes: data.count), data)
  }
  static func make(url: URL, mime: String, bytes: Int) -> HTTPURLResponse {
    HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
      "Content-Type": mime + (mime.hasPrefix("text/") ? "; charset=utf-8" : ""),
      "Content-Length": String(bytes), "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    ])!
  }
}

/// How an open enters. CKP-SHELL-33 (D186/D188, replaces D88's grow): from the menu bar icon the launch rack's
/// visible part extends first and the attached cockpit then comes out from under the menu bar; every other entry (the
/// widget ignition, a shortcut, a menu item) keeps the plain fade, with the rack simply there when attached.
public enum CockpitEntrance: Equatable, Sendable { case fade, fromIcon }

/// D88: where the one-time detach / put-back hint points, in screen coordinates.
public struct CockpitAttachmentHintAnchor: Equatable {
  public let attached: Bool
  public let frame: CGRect
  public let sharing: NSWindow.SharingType
  public let collection: NSWindow.CollectionBehavior
}

/// Native-shell spec item 2: the system edges the cockpit reacts to, from the app's single `SystemEvents` source.
public enum CockpitSystemSignal: Equatable, Sendable {
  case wake, unlock, clockChanged
  /// Every display-parameter notification (relayout at once).
  case displaysChanged
  /// 750 ms after the last one (relayout on settled frames).
  case displaysSettled
}
/// Subscribes a handler and returns its cancel. CockpitWeb takes a closure, not a `ModelPlanShell` dependency.
public typealias CockpitSystemSignalSource = @MainActor (@escaping @MainActor (CockpitSystemSignal) -> Void) -> (() -> Void)

public enum CockpitBridgeDiagnostic: String {
  case rejectedMessage = "cockpit.bridge.message-rejected"
}

final class BundleScheme: NSObject, WKURLSchemeHandler {
  let bundle: VerifiedCockpitBundle
  let observed: ((String) -> Void)?
  /// Called on the main thread when a request for a bundled file failed.
  var failed: (() -> Void)?
  init(_ bundle: VerifiedCockpitBundle, observed: ((String) -> Void)? = nil) { self.bundle = bundle; self.observed = observed }
  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    do {
      let result = try CockpitSchemeResponse.load(request: task.request, bundle: bundle)
      if let url = task.request.url { observed?(String(url.path.dropFirst())) }
      task.didReceive(result.response)
      task.didReceive(result.data)
      task.didFinish()
    } catch { task.didFailWithError(CockpitBundleError.integrity); failed?() }
  }
  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

/// D204: whether the user can see the cockpit window, from the window's own facts.
public struct CockpitUserVisibility: Equatable, Sendable {
  public var onScreen: Bool, miniaturized: Bool, onActiveSpace: Bool, occluded: Bool, appHidden: Bool
  public init(onScreen: Bool, miniaturized: Bool, onActiveSpace: Bool, occluded: Bool, appHidden: Bool) {
    self.onScreen = onScreen; self.miniaturized = miniaturized; self.onActiveSpace = onActiveSpace
    self.occluded = occluded; self.appHidden = appHidden
  }
  /// Partly covered is visible; only a fully covered window (occlusion state without `.visible`) is not.
  public var visible: Bool { onScreen && !miniaturized && onActiveSpace && !occluded && !appHidden }
}
