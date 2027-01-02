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
  private let tilePipeline: MTLRenderPipelineState
  private let transparent: MTLTexture
  private var tile: KeyTile?
  private var printTexture: MTLTexture?
  var printKey: ((CGRect, CGContext) -> Void)?

  func invalidatePrint() {
    printTexture = nil
    tile = nil
  }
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
    do {
      library = try device.makeLibrary(source: source, options: options)
    } catch {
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
    d.fragmentFunction = library.makeFunction(name: "teKeyTile")
    d.colorAttachments[0].pixelFormat = .rgba16Float
    tilePipeline = try device.makeRenderPipelineState(descriptor: d)
    let empty = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 1, height: 1, mipmapped: false)
    guard let transparent = device.makeTexture(descriptor: empty) else { throw TEShellError.encode("empty-ink") }
    var zero: UInt32 = 0
    transparent.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: &zero, bytesPerRow: 4)
    self.transparent = transparent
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
    _ = try encode(scene, dpr: dpr, into: pass, commandBuffer: commandBuffer, frame: frame, layout: layout, lamp: lamp, compact: nil)
  }

  /// Only a pass that encoded the moving cap can take the print from AppKit.
  func encode(_ scene: TEShellScene, dpr: Double, into pass: MTLRenderPassDescriptor, commandBuffer: MTLCommandBuffer,
              frame: TEShellAnimator.Frame, layout: TELayout.Surface?, lamp: TEDeckLight.Lamp, compact: [Float]?) throws -> Bool {
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    pass.colorAttachments[0].storeAction = .store
    var dynamic = TEShellDynamicUniforms(scene: scene, frame: frame, layout: layout, dpr: dpr, lamp: lamp)
    if let compact { dynamic.overlay = compact }
    dynamic.overrides["uDpr"] = [dpr]
    dynamic.overrides["uTrackLineOn"] = [increaseContrast ? 1 : 0]
    var u = try TEShellUniforms.pack(scene.uniforms, overrides: dynamic.overrides)
    var k = try TEShellParams.pack(scene.params, overrides: parameterOverrides)
    var bounds = SIMD4<Float>.zero
    var travel = SIMD4<Float>(-1, 1, 1, 0)
    var texture = transparent
    let depth = frame.pressDepth[TEKeyTravel.pilot] ?? 0
    if depth > 0,
       let part = layout?.parts.first(where: { $0.id == TEKeyTravel.pilot }),
       let boxes = scene.uniforms["uB"],
       let index = stride(from: 0, to: boxes.count - 3, by: 4).first(where: {
         boxes[$0..<$0+4].elementsEqual([part.rect.x, part.rect.y, part.rect.w, part.rect.h])
       }) {
      let rect = CGRect(x: part.rect.x, y: part.rect.y, width: part.rect.w, height: part.rect.h)
      let key = try keyTile(rect: rect, index: index / 4, theme: scene.theme, dpr: dpr, lamp: lamp,
                            uniforms: u, params: k, commandBuffer: commandBuffer)
      let pose = TEKeyTravel.pose(depth)
      bounds = key.bounds
      travel = SIMD4(Float(index / 4), pose.scale, pose.cast, pose.wall)
      texture = key.texture
    }
    guard let enc = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else { throw TEShellError.encode("render encoder") }
    enc.setRenderPipelineState(pipeline)
    enc.setFragmentBytes(&u, length: u.count * MemoryLayout<Float>.stride, index: 0)
    enc.setFragmentBytes(&k, length: k.count * MemoryLayout<Float>.stride, index: 1)
    enc.setFragmentBytes(&dynamic.overlay, length: dynamic.overlay.count * MemoryLayout<Float>.stride, index: 2)
    enc.setFragmentBytes(&bounds, length: 16, index: 4)
    enc.setFragmentBytes(&travel, length: 16, index: 5)
    enc.setFragmentTexture(texture, index: 0)
    TEShellDynamicUniforms.lampInk.withUnsafeBytes { ink in
      if let storage = ink.baseAddress { enc.setFragmentBytes(storage, length: ink.count, index: 3) }
    }
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    enc.endEncoding()
    return travel.x >= 0 && printTexture != nil
  }

  private struct KeyTile {
    let rect: CGRect
    let dpr: Double
    let theme: String
    let lamp: TEDeckLight.Lamp
    let bounds: SIMD4<Float>
    let texture: MTLTexture
  }

  private func keyTile(rect: CGRect, index: Int, theme: String, dpr: Double, lamp: TEDeckLight.Lamp,
                       uniforms: [Float], params: [Float], commandBuffer: MTLCommandBuffer) throws -> KeyTile {
    if let tile, tile.rect == rect, tile.dpr == dpr, tile.theme == theme, tile.lamp == lamp { return tile }
    // Include the full cast cutoff (lip plus four sigmas) within the gap to the next key.
    let area = rect.insetBy(dx: -7, dy: -7)
    let width = Int((area.width * dpr).rounded()), height = Int((area.height * dpr).rounded())
    var bounds = SIMD4(Float(area.minX), Float(area.minY), Float(width) / Float(dpr), Float(height) / Float(dpr))
    if tile?.rect != rect || tile?.dpr != dpr || tile?.theme != theme { printTexture = nil }
    if printTexture == nil, let printKey {
      let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: width, height: height, mipmapped: false)
      guard let ink = device.makeTexture(descriptor: descriptor),
            let space = CGColorSpace(name: CGColorSpace.sRGB),
            let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
            let pixels = ctx.data else { throw TEShellError.encode("key-print") }
      ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
      ctx.translateBy(x: 0, y: CGFloat(height))
      ctx.scaleBy(x: dpr, y: -dpr)
      ctx.translateBy(x: -area.minX, y: -area.minY)
      printKey(rect, ctx)
      ink.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: pixels, bytesPerRow: width * 4)
      printTexture = ink
    }
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: width * 3, height: height, mipmapped: false)
    descriptor.usage = [.renderTarget, .shaderRead]
    descriptor.storageMode = .private
    guard let texture = device.makeTexture(descriptor: descriptor) else { throw TEShellError.encode("key-tile") }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = texture
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let enc = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else { throw TEShellError.encode("key-tile-encoder") }
    var stop = SIMD4<Float>(Float(index), 1, Float(TEKeyTravel.travel - TEKeyTravel.restHeight), 0)
    enc.setRenderPipelineState(tilePipeline)
    enc.setFragmentBytes(uniforms, length: uniforms.count * 4, index: 0)
    enc.setFragmentBytes(params, length: params.count * 4, index: 1)
    enc.setFragmentBytes(&bounds, length: 16, index: 4)
    enc.setFragmentBytes(&stop, length: 16, index: 5)
    enc.setFragmentTexture(printTexture ?? transparent, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    enc.endEncoding()
    let result = KeyTile(rect: rect, dpr: dpr, theme: theme, lamp: lamp, bounds: bounds, texture: texture)
    tile = result
    return result
  }

  /// Offscreen render. Returns premultiplied RGBA8, rows top-down, plus the size in pixels.
  public func render(_ scene: TEShellScene, dpr: Double? = nil,
                     frame: TEShellAnimator.Frame = .rest, layout: TELayout.Surface? = nil,
                     lamp: TEDeckLight.Lamp = .rest) throws -> TEShellImage {
    try render(scene, dpr: dpr, frame: frame, layout: layout, lamp: lamp, compact: nil)
  }

  func render(_ scene: TEShellScene, dpr: Double? = nil, frame: TEShellAnimator.Frame = .rest,
              layout: TELayout.Surface? = nil, lamp: TEDeckLight.Lamp = .rest, compact: [Float]?) throws -> TEShellImage {
    let (cb, readback) = try encodeImage(scene, dpr: dpr, frame: frame, layout: layout, lamp: lamp, compact: compact)
    cb.commit()
    cb.waitUntilCompleted()
    return try readback.image(cb)
  }

  /// Live compact surfaces read the shared buffer only after the GPU finishes the blit.
  func submit(_ scene: TEShellScene, compact: [Float]?, completion: @escaping @Sendable (TEShellImage?) -> Void) throws {
    let (cb, readback) = try encodeImage(scene, dpr: nil, frame: .rest, layout: nil, lamp: .rest, compact: compact)
    cb.addCompletedHandler { buffer in completion(try? readback.image(buffer)) }
    cb.commit()
  }

  private struct Readback: @unchecked Sendable {
    let buffer: MTLBuffer
    let width: Int
    let height: Int

    func image(_ cb: MTLCommandBuffer) throws -> TEShellImage {
      if let error = cb.error { throw TEShellError.encode(String(describing: error)) }
      let pixels = UnsafeBufferPointer(start: buffer.contents().assumingMemoryBound(to: UInt8.self), count: width * height * 4)
      return TEShellImage(width: width, height: height, rgba: Array(pixels))
    }
  }

  private func encodeImage(_ scene: TEShellScene, dpr: Double?, frame: TEShellAnimator.Frame,
                           layout: TELayout.Surface?, lamp: TEDeckLight.Lamp, compact: [Float]?) throws -> (MTLCommandBuffer, Readback) {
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
    _ = try encode(scene, dpr: r, into: pass, commandBuffer: cb, frame: frame, layout: layout, lamp: lamp, compact: compact)
    guard let blit = cb.makeBlitCommandEncoder() else { throw TEShellError.encode("blit") }
    blit.copy(from: tex, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
              sourceSize: MTLSize(width: w, height: h, depth: 1), to: out, destinationOffset: 0,
              destinationBytesPerRow: w * 4, destinationBytesPerImage: w * h * 4)
    blit.endEncoding()
    return (cb, Readback(buffer: out, width: w, height: h))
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
