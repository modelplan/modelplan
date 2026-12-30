// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import WebKit

/// The window owns the web page and its delivery queue. Composition supplies the physical shell.
@MainActor public protocol CockpitDeckMount: HardwareShell {
  /// Visible hull geometry in the window's coordinate system.
  var shadowHull: (frame: CGRect, radius: CGFloat)? { get }
  /// During the hidden warm paint, prepare the plate while the window is ordered in.
  func prepareFirstFrame()
  /// A current prepared plate can answer synchronously. Other native plates need a presentation.
  func requestFirstFrame(_ presented: @escaping @MainActor () -> Void)
  func cancelFirstFrame()
  func install(_ web: WKWebView, in root: NSView)
  func place(in bounds: CGRect, scale: CGFloat)
  func update(_ appearance: CockpitAppearance)
  var nextPointer: () -> Int { get set }
  var ownsDeckInput: Bool { get }
  func routeKey(_ event: NSEvent) -> Bool
  func routeScroll(_ event: NSEvent)
  func setInputSuspended(_ suspended: Bool)
  func pointerPressed()
  func clear()
  /// #2083: the lamp over the metal goes with the window.
  func moveLight(to lamp: TEDeckLight.Lamp, _ motion: TEDeckLight.Motion)
}

public extension CockpitDeckMount {
  var shadowHull: (frame: CGRect, radius: CGFloat)? { nil }
  func prepareFirstFrame() {}
  func requestFirstFrame(_ presented: @escaping @MainActor () -> Void) { presented() }
  func cancelFirstFrame() {}
  var ownsDeckInput: Bool { false }
  func moveLight(to lamp: TEDeckLight.Lamp, _ motion: TEDeckLight.Motion) {}
}

/// An AppKit sheet takes input before the page or the hull can handle it.
@MainActor extension NSWindow {
  public var hasDeckInputSheet: Bool {
    attachedSheet != nil || NSApp?.keyWindow?.sheetParent != nil ||
      (NSApp?.modalWindow).map { $0 !== self } == true
  }
}

/// Coordinates in the shared layout have a top-left origin.
@MainActor public final class LCDHostView: NSView {
  public override var isFlipped: Bool { true }
  public let envelope: CGRect
  private let glass: [CGRect]
  private weak var page: WKWebView?

  public init(surface: ShellLayout.Surface) {
    let rects = surface.parts.filter { $0.kind == .lcd }.map {
      CGRect(x: $0.rect.x, y: $0.rect.y, width: $0.rect.w, height: $0.rect.h)
    }
    envelope = rects.reduce(CGRect.null) { $0.union($1) }
    glass = rects
    super.init(frame: envelope)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { nil }

  public func attach(_ web: WKWebView) {
    if page !== web {
      page = web
      web.setValue(false, forKey: "drawsBackground")
      web.underPageBackgroundColor = .clear
      let origin = envelope.origin
      let script = """
      document.documentElement.style.overflow = 'hidden';
      const deck = document.getElementById('cockpit');
      if (deck) deck.style.translate = '-\(origin.x)px -\(origin.y)px';
      """
      web.configuration.userContentController.addUserScript(
        WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }
    if web.superview !== self { addSubview(web) }
  }

  public func place(scale: CGFloat) {
    frame = envelope.applying(CGAffineTransform(scaleX: scale, y: scale))
    page?.frame = bounds
    page?.pageZoom = scale
  }

  public override func hitTest(_ point: NSPoint) -> NSView? {
    guard let parent = superview, bounds.width > 0 else { return nil }
    let p = convert(point, from: parent)
    let layoutPoint = CGPoint(x: envelope.minX + p.x * envelope.width / bounds.width,
                              y: envelope.minY + p.y * envelope.height / bounds.height)
    guard glass.contains(where: { $0.contains(layoutPoint) }) else { return nil }
    return super.hitTest(point)
  }
}
