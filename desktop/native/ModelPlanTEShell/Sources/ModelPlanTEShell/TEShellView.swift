// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import MetalKit

/// A static TE Deck shell in an MTKView (spike: no text, no interaction). The view is sized to the prototype canvas in
/// points; it redraws only when its size or backing scale changes.
public final class TEShellView: MTKView, MTKViewDelegate {
  public private(set) var scene: TEShellScene
  private let renderer: TEShellRenderer

  public init(scene: TEShellScene, device: MTLDevice? = MTLCreateSystemDefaultDevice()) throws {
    self.scene = scene
    // On screen the drawable is BGRA; still a non-sRGB format, so the shader's sRGB-encoded values pass through as is.
    renderer = try TEShellRenderer(device: device, pixelFormat: .bgra8Unorm)
    let c = scene.canvasPoints
    super.init(frame: NSRect(x: 0, y: 0, width: c.width, height: c.height), device: renderer.device)
    colorPixelFormat = .bgra8Unorm
    colorspace = CGColorSpace(name: CGColorSpace.sRGB)
    framebufferOnly = true
    isPaused = true
    enableSetNeedsDisplay = true
    autoResizeDrawable = true
    layer?.isOpaque = false   // the plate is drawn premultiplied over a transparent pad; the window server composites it
    delegate = self
  }

  @available(*, unavailable) required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

  public func show(_ scene: TEShellScene) { self.scene = scene; needsDisplay = true }

  public func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { needsDisplay = true }

  public func draw(in view: MTKView) {
    guard let pass = currentRenderPassDescriptor, let drawable = currentDrawable,
          let cb = renderer.queue.makeCommandBuffer() else { return }
    let dpr = Double(drawableSize.width) / scene.canvasPoints.width
    try? renderer.encode(scene, dpr: dpr, into: pass, commandBuffer: cb)
    cb.present(drawable)
    cb.commit()
  }
}
#endif
