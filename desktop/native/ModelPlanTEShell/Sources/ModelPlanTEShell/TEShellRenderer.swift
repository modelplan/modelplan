// SPDX-License-Identifier: MIT
import CoreGraphics
import ModelPlanTEShellVisuals
import Foundation
import ImageIO
import Metal
import UniformTypeIdentifiers

/// Renders a TE Deck shell scene with Metal.
///
/// Colour pipeline (matches the WebGL2 prototype, which draws into a premultiplied, non-sRGB-encoded canvas that the
/// browser shows as sRGB):
/// - the shader works on sRGB-encoded values exactly as the prototype does (no linearisation anywhere);
/// - the target is `rgba8Unorm` (not `_srgb`), so the GPU stores the shader's values unchanged; the image is tagged sRGB;
/// - the shader returns premultiplied colour (col * cover, cover); blending is off, the target is cleared to 0, as in WebGL;
/// - the library is compiled with fast math off (IEEE float, no reassociation) to match highp GLSL.
public final class TEShellRenderer {
  public let device: MTLDevice
  public let pipeline: MTLRenderPipelineState
  public let queue: MTLCommandQueue
  var increaseContrast = false
  /// Parameter overrides applied on top of each scene's table (tuning). Debug builds start from TESHELL_PARAMS.
  public var parameterOverrides: [String: Double] = TEShellParams.debugOverrides()
  /// Size of the fragment uniform buffer as the compiled shader declares it (reflection).
  public let uniformBufferSize: Int

  public static let pixelFormat = MTLPixelFormat.rgba8Unorm

  public init(device: MTLDevice? = MTLCreateSystemDefaultDevice(), pixelFormat: MTLPixelFormat = TEShellRenderer.pixelFormat,
              source: String = TEShellVisuals.shaderSource) throws {
    guard let device else { throw TEShellError.noMetalDevice }
    self.device = device
    let options = MTLCompileOptions()
    options.fastMathEnabled = false
    options.preserveInvariance = true
    let library: MTLLibrary
    do { library = try device.makeLibrary(source: source, options: options) } catch {
      throw TEShellError.shader(String(describing: error))
    }
    let d = MTLRenderPipelineDescriptor()
    d.vertexFunction = library.makeFunction(name: TEShellVisuals.vertexFunction)
    d.fragmentFunction = library.makeFunction(name: TEShellVisuals.fragmentFunction)
    d.colorAttachments[0].pixelFormat = pixelFormat
    d.colorAttachments[0].isBlendingEnabled = false
    var reflection: MTLRenderPipelineReflection?
    do {
      pipeline = try device.makeRenderPipelineState(descriptor: d, options: [.bindingInfo, .bufferTypeInfo], reflection: &reflection)
    } catch { throw TEShellError.shader(String(describing: error)) }
    let arg = reflection?.fragmentBindings.first { $0.index == 0 && $0.type == .buffer } as? MTLBufferBinding
    uniformBufferSize = arg?.bufferDataSize ?? -1
    guard let q = device.makeCommandQueue() else { throw TEShellError.noMetalDevice }
    queue = q
  }

  /// Uniform bytes for a scene at a device pixel ratio (the scene's own when nil).
  public func uniforms(_ scene: TEShellScene, dpr: Double? = nil,
                       frame: TEShellAnimator.Frame = .rest, layout: TELayout.Surface? = nil,
                       lamp: TEDeckLight.Lamp = .rest) throws -> [Float] {
    var o = TEShellDynamicUniforms(scene: scene, frame: frame, layout: layout, dpr: dpr ?? scene.dpr, lamp: lamp).overrides
    if let dpr { o["uDpr"] = [dpr] }
    o["uTrackLineOn"] = [increaseContrast ? 1 : 0]
    return try TEShellUniforms.pack(scene.uniforms, overrides: o)
  }

  /// Encodes one full-target draw of the scene.
  public func encode(_ scene: TEShellScene, dpr: Double, into pass: MTLRenderPassDescriptor, commandBuffer: MTLCommandBuffer,
                     frame: TEShellAnimator.Frame = .rest, layout: TELayout.Surface? = nil,
                     lamp: TEDeckLight.Lamp = .rest) throws {
    try encode(scene, dpr: dpr, into: pass, commandBuffer: commandBuffer, frame: frame, layout: layout, lamp: lamp, compact: nil)
  }

  private func encode(_ scene: TEShellScene, dpr: Double, into pass: MTLRenderPassDescriptor, commandBuffer: MTLCommandBuffer,
                      frame: TEShellAnimator.Frame, layout: TELayout.Surface?, lamp: TEDeckLight.Lamp, compact: [Float]?) throws {
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    pass.colorAttachments[0].storeAction = .store
    var dynamic = TEShellDynamicUniforms(scene: scene, frame: frame, layout: layout, dpr: dpr, lamp: lamp)
    if let compact { dynamic.overlay = compact }
    dynamic.overrides["uDpr"] = [dpr]
    dynamic.overrides["uTrackLineOn"] = [increaseContrast ? 1 : 0]
    var u = try TEShellUniforms.pack(scene.uniforms, overrides: dynamic.overrides)
    var k = try TEShellParams.pack(scene.params, overrides: parameterOverrides)
    guard let enc = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else { throw TEShellError.encode("render encoder") }
    enc.setRenderPipelineState(pipeline)
    enc.setFragmentBytes(&u, length: u.count * MemoryLayout<Float>.stride, index: 0)
    enc.setFragmentBytes(&k, length: k.count * MemoryLayout<Float>.stride, index: 1)
    enc.setFragmentBytes(&dynamic.overlay, length: dynamic.overlay.count * MemoryLayout<Float>.stride, index: 2)
    TEShellDynamicUniforms.lampInk.withUnsafeBytes { ink in
      if let storage = ink.baseAddress { enc.setFragmentBytes(storage, length: ink.count, index: 3) }
    }
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    enc.endEncoding()
  }

  /// Offscreen render. Returns premultiplied RGBA8, rows top-down, plus the size in pixels.
  public func render(_ scene: TEShellScene, dpr: Double? = nil,
                     frame: TEShellAnimator.Frame = .rest, layout: TELayout.Surface? = nil,
                     lamp: TEDeckLight.Lamp = .rest) throws -> TEShellImage {
    try render(scene, dpr: dpr, frame: frame, layout: layout, lamp: lamp, compact: nil)
  }

  func render(_ scene: TEShellScene, dpr: Double? = nil, frame: TEShellAnimator.Frame = .rest,
              layout: TELayout.Surface? = nil, lamp: TEDeckLight.Lamp = .rest, compact: [Float]?) throws -> TEShellImage {
    let r = dpr ?? scene.dpr
    let c = scene.canvasPoints
    let w = Int((c.width * r).rounded()), h = Int((c.height * r).rounded())
    let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.pixelFormat, width: w, height: h, mipmapped: false)
    td.usage = [.renderTarget]
    td.storageMode = .private
    guard let tex = device.makeTexture(descriptor: td),
          let out = device.makeBuffer(length: w * h * 4, options: .storageModeShared),
          let cb = queue.makeCommandBuffer() else { throw TEShellError.encode("resources") }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = tex
    try encode(scene, dpr: r, into: pass, commandBuffer: cb, frame: frame, layout: layout, lamp: lamp, compact: compact)
    guard let blit = cb.makeBlitCommandEncoder() else { throw TEShellError.encode("blit") }
    blit.copy(from: tex, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
              sourceSize: MTLSize(width: w, height: h, depth: 1), to: out, destinationOffset: 0,
              destinationBytesPerRow: w * 4, destinationBytesPerImage: w * h * 4)
    blit.endEncoding()
    cb.commit()
    cb.waitUntilCompleted()
    if let e = cb.error { throw TEShellError.encode(String(describing: e)) }
    let bytes = [UInt8](UnsafeBufferPointer(start: out.contents().assumingMemoryBound(to: UInt8.self), count: w * h * 4))
    return TEShellImage(width: w, height: h, rgba: bytes)
  }
}

/// Premultiplied sRGB-encoded RGBA8, rows top-down.
public struct TEShellImage: Sendable {
  public let width: Int
  public let height: Int
  public let rgba: [UInt8]

  public func pixel(_ x: Int, _ y: Int) -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
    let i = (y * width + x) * 4
    return (rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])
  }

  public func cgImage() throws -> CGImage {
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let provider = CGDataProvider(data: Data(rgba) as CFData),
          let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                              space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                              provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    else { throw TEShellError.encode("CGImage") }
    return image
  }

  /// PNG tagged sRGB. ImageIO stores straight alpha, as a browser's canvas.toDataURL does.
  public func pngData() throws -> Data {
    let image = try cgImage()
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { throw TEShellError.encode("PNG") }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else { throw TEShellError.encode("PNG finalize") }
    return data as Data
  }
}
