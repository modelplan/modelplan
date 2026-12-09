// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's Metal renderer (owner D644, design porthole-3d-1208 section 4.2). Static parts (deck, orbit lines,
// pads, drop lines, planets and the instanced fleet round-four rockets) are drawn once per scene change into a cached
// image with 4x multisampling; each frame then copies that image and draws the flames in one instanced call, so an idle
// frame is two GPU commands. Rockets are instanced per vehicle (one draw each, at most eight); the maker's head colour
// rides on the instance. No environment map, shadows or bloom. Shaders compile from source at creation (10-30 ms).
import Foundation
import Metal
import MetalKit
import QuartzCore
import simd

@MainActor final class PortholeRenderer {
  struct Frame { var viewProjection: simd_float4x4; var view: simd_float4x4; var projection: simd_float4x4; var light: SIMD4<Float>; var rim: SIMD4<Float> }
  struct RocketInstance { var posScale: SIMD4<Float>; var head: SIMD4<Float> }
  struct Sprite { var centre: SIMD4<Float>; var colour: SIMD4<Float>; var params: SIMD4<Float> }
  struct LineVertex { var p: SIMD3<Float>; var c: SIMD4<Float> }

  let device: MTLDevice
  private let queue: MTLCommandQueue
  private let rocketPipeline: MTLRenderPipelineState, linePipeline: MTLRenderPipelineState
  private let planetPipeline: MTLRenderPipelineState, flamePipeline: MTLRenderPipelineState
  private let solidDepth: MTLDepthStencilState, testDepth: MTLDepthStencilState
  private let sampler: MTLSamplerState
  private var meshes: [PortholeVehicle: (vertices: MTLBuffer, indices: MTLBuffer, count: Int, mesh: PortholeMesh)] = [:]
  private var atlases: [PortholeVehicle: MTLTexture] = [:]
  private let loadAtlas: (PortholeVehicle) -> Data?
  private var cache: MTLTexture?, msaaColour: MTLTexture?, msaaDepth: MTLTexture?
  private var flames: MTLBuffer?, flameCount = 0
  private var cachedFrame: Frame?
  /// Draw and copy commands encoded by the last frame (test hook: 2 on the cached path).
  private(set) var lastDrawCalls = 0
  private(set) var framesDrawn = 0

  static let shaders = """
  #include <metal_stdlib>
  using namespace metal;
  struct Frame { float4x4 viewProjection; float4x4 view; float4x4 projection; float4 light; float4 rim; };
  struct RIn { float3 pos [[attribute(0)]]; float3 nrm [[attribute(1)]]; float2 uv [[attribute(2)]]; float head [[attribute(3)]]; };
  struct Inst { float4 posScale; float4 head; };
  struct ROut { float4 pos [[position]]; float3 nrm; float2 uv; float head; float3 headRGB; };
  vertex ROut rocket_vs(RIn v [[stage_in]], constant Frame& f [[buffer(1)]], const device Inst* inst [[buffer(2)]], uint iid [[instance_id]]) {
    Inst i = inst[iid]; float3 w = v.pos * i.posScale.w + i.posScale.xyz;
    ROut o; o.pos = f.viewProjection * float4(w, 1); o.nrm = v.nrm; o.uv = v.uv; o.head = v.head; o.headRGB = i.head.rgb; return o;
  }
  fragment float4 rocket_fs(ROut in [[stage_in]], constant Frame& f [[buffer(1)]], texture2d<float> albedo [[texture(0)]], sampler s [[sampler(0)]]) {
    float3 base = albedo.sample(s, in.uv).rgb;
    float lum = dot(base, float3(0.299, 0.587, 0.114));
    base = mix(base, in.headRGB * (0.55 + 0.6 * lum), saturate(in.head));
    float3 n = normalize(in.nrm);
    float diff = max(dot(n, normalize(f.light.xyz)), 0.0);
    float earth = pow(saturate(-n.x * 0.5 + 0.5), 3.0);
    return float4(base * (0.30 + 0.85 * diff) + f.rim.rgb * earth * f.rim.a, 1.0);
  }
  struct LIn { float3 pos [[attribute(0)]]; float4 col [[attribute(1)]]; };
  struct LOut { float4 pos [[position]]; float4 col; };
  vertex LOut line_vs(LIn v [[stage_in]], constant Frame& f [[buffer(1)]]) { LOut o; o.pos = f.viewProjection * float4(v.pos, 1); o.col = v.col; return o; }
  fragment float4 line_fs(LOut in [[stage_in]]) { return float4(in.col.rgb * in.col.a, in.col.a); }
  struct Sprite { float4 centre; float4 colour; float4 params; };
  struct SOut { float4 pos [[position]]; float2 uv; float4 col; };
  // A camera-facing quad. Planets: a soft disc (params.w = 0). Flames: from the nozzle downward, length params.x, flicker
  // period params.y, phase params.z, time in light.w (params.w = 1).
  vertex SOut sprite_vs(uint vid [[vertex_id]], uint iid [[instance_id]], constant Frame& f [[buffer(1)]], const device Sprite* sp [[buffer(2)]]) {
    const float2 corners[6] = { float2(-1, -1), float2(1, -1), float2(-1, 1), float2(-1, 1), float2(1, -1), float2(1, 1) };
    Sprite s = sp[iid]; float2 c = corners[vid]; float4 v = f.view * float4(s.centre.xyz, 1);
    float2 half_ = float2(s.centre.w, s.centre.w);
    if (s.params.w > 0.5) {
      float flick = s.params.y > 0.0 ? 1.0 + 0.12 * sin(6.2831853 * (f.light.w / s.params.y + s.params.z)) : 1.0;
      half_ = float2(s.centre.w, s.params.x * 0.5 * flick);
      v.y -= half_.y;
    }
    v.xy += c * half_;
    SOut o; o.pos = f.projection * v; o.uv = c; o.col = s.colour; return o;
  }
  fragment float4 sprite_fs(SOut in [[stage_in]]) {
    float d = length(in.uv);
    float a = in.col.a * smoothstep(1.0, 0.55, d);
    float3 core = mix(in.col.rgb, float3(1.0, 0.96, 0.85), smoothstep(0.6, 0.0, d));
    return float4(core * a, a);
  }
  """

  init?(atlas: @escaping (PortholeVehicle) -> Data?, fleet: [PortholeVehicle: PortholeMesh]) {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(),
      let library = try? device.makeLibrary(source: Self.shaders, options: nil) else { return nil }
    self.device = device; self.queue = queue; self.loadAtlas = atlas
    func pipeline(_ vs: String, _ fs: String, vertex: MTLVertexDescriptor?, samples: Int, depth: Bool, blend: (MTLBlendFactor, MTLBlendFactor)?) -> MTLRenderPipelineState? {
      let d = MTLRenderPipelineDescriptor()
      d.vertexFunction = library.makeFunction(name: vs); d.fragmentFunction = library.makeFunction(name: fs)
      d.vertexDescriptor = vertex; d.rasterSampleCount = samples
      d.colorAttachments[0].pixelFormat = .bgra8Unorm
      if let blend {
        d.colorAttachments[0].isBlendingEnabled = true
        d.colorAttachments[0].sourceRGBBlendFactor = blend.0; d.colorAttachments[0].destinationRGBBlendFactor = blend.1
        d.colorAttachments[0].sourceAlphaBlendFactor = blend.0; d.colorAttachments[0].destinationAlphaBlendFactor = blend.1
      }
      if depth { d.depthAttachmentPixelFormat = .depth32Float }
      return try? device.makeRenderPipelineState(descriptor: d)
    }
    let rv = MTLVertexDescriptor()
    for (i, (format, offset)) in [(MTLVertexFormat.float3, 0), (.float3, 12), (.float2, 24), (.float, 32)].enumerated() {
      rv.attributes[i].format = format; rv.attributes[i].offset = offset; rv.attributes[i].bufferIndex = 0
    }
    rv.layouts[0].stride = PortholeMesh.stride
    let lv = MTLVertexDescriptor()
    lv.attributes[0].format = .float3; lv.attributes[0].offset = 0; lv.attributes[0].bufferIndex = 0
    lv.attributes[1].format = .float4; lv.attributes[1].offset = MemoryLayout<LineVertex>.offset(of: \LineVertex.c)!; lv.attributes[1].bufferIndex = 0
    lv.layouts[0].stride = MemoryLayout<LineVertex>.stride
    let premultiplied = (MTLBlendFactor.one, MTLBlendFactor.oneMinusSourceAlpha)
    guard let rocket = pipeline("rocket_vs", "rocket_fs", vertex: rv, samples: 4, depth: true, blend: nil),
      let line = pipeline("line_vs", "line_fs", vertex: lv, samples: 4, depth: true, blend: premultiplied),
      let planet = pipeline("sprite_vs", "sprite_fs", vertex: nil, samples: 4, depth: true, blend: premultiplied),
      let flame = pipeline("sprite_vs", "sprite_fs", vertex: nil, samples: 1, depth: false, blend: (.one, .one)) else { return nil }
    rocketPipeline = rocket; linePipeline = line; planetPipeline = planet; flamePipeline = flame
    let solid = MTLDepthStencilDescriptor(); solid.depthCompareFunction = .less; solid.isDepthWriteEnabled = true
    let test = MTLDepthStencilDescriptor(); test.depthCompareFunction = .lessEqual; test.isDepthWriteEnabled = false
    guard let s1 = device.makeDepthStencilState(descriptor: solid), let s2 = device.makeDepthStencilState(descriptor: test) else { return nil }
    solidDepth = s1; testDepth = s2
    let sd = MTLSamplerDescriptor(); sd.minFilter = .linear; sd.magFilter = .linear; sd.mipFilter = .notMipmapped
    guard let samp = device.makeSamplerState(descriptor: sd) else { return nil }
    sampler = samp
    for (vehicle, mesh) in fleet {
      guard let vb = mesh.vertices.withUnsafeBytes({ device.makeBuffer(bytes: $0.baseAddress!, length: mesh.vertices.count) }),
        let ib = mesh.indices.withUnsafeBytes({ device.makeBuffer(bytes: $0.baseAddress!, length: mesh.indices.count) }) else { return nil }
      meshes[vehicle] = (vb, ib, mesh.indexCount, mesh)
    }
  }

  private func atlasTexture(_ vehicle: PortholeVehicle) -> MTLTexture? {
    if let t = atlases[vehicle] { return t }
    guard let data = loadAtlas(vehicle) else { return nil }
    let options: [MTKTextureLoader.Option: Any] = [.SRGB: false, .textureUsage: MTLTextureUsage.shaderRead.rawValue,
      .textureStorageMode: MTLStorageMode.private.rawValue, .generateMipmaps: false]
    let t = try? MTKTextureLoader(device: device).newTexture(data: data, options: options)
    atlases[vehicle] = t
    return t
  }

  private func targets(_ width: Int, _ height: Int) -> Bool {
    if let cache, cache.width == width, cache.height == height { return true }
    func texture(_ format: MTLPixelFormat, samples: Int, usage: MTLTextureUsage) -> MTLTexture? {
      let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
      if samples > 1 { d.textureType = .type2DMultisample; d.sampleCount = samples }
      d.usage = usage; d.storageMode = .private
      return device.makeTexture(descriptor: d)
    }
    cache = texture(.bgra8Unorm, samples: 1, usage: [.renderTarget, .shaderRead])
    msaaColour = texture(.bgra8Unorm, samples: 4, usage: .renderTarget)
    msaaDepth = texture(.depth32Float, samples: 4, usage: .renderTarget)
    return cache != nil && msaaColour != nil && msaaDepth != nil
  }

  /// Draws the static scene into the cache. Called on every scene change or resize, never per frame.
  func compose(_ spec: PortholeSceneSpec, layout: PortholeLayout, width: Int, height: Int) {
    guard width > 0, height > 0, targets(width, height), let cache, let msaaColour, let msaaDepth,
      let cb = queue.makeCommandBuffer() else { return }
    let cam = layout.camera, s = layout.scale
    var frame = Frame(viewProjection: cam.viewProjection, view: cam.view, projection: cam.projection,
      light: SIMD4(-0.45, 0.8, 0.55, 0), rim: SIMD4(0.35, 0.55, 1.0, 0.35))
    cachedFrame = frame
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = msaaColour; pass.colorAttachments[0].resolveTexture = cache
    pass.colorAttachments[0].loadAction = .clear; pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    pass.colorAttachments[0].storeAction = .multisampleResolve
    pass.depthAttachment.texture = msaaDepth; pass.depthAttachment.loadAction = .clear; pass.depthAttachment.clearDepth = 1
    pass.depthAttachment.storeAction = .dontCare
    guard let enc = cb.makeRenderCommandEncoder(descriptor: pass) else { return }
    enc.setVertexBytes(&frame, length: MemoryLayout<Frame>.stride, index: 1)
    enc.setFragmentBytes(&frame, length: MemoryLayout<Frame>.stride, index: 1)
    // Rockets: one instanced draw per vehicle.
    enc.setRenderPipelineState(rocketPipeline); enc.setDepthStencilState(solidDepth); enc.setCullMode(.back); enc.setFrontFacing(.counterClockwise)
    enc.setFragmentSamplerState(sampler, index: 0)
    for vehicle in PortholeVehicle.allCases {
      let group = spec.rockets.filter { $0.vehicle == vehicle }
      guard !group.isEmpty, let m = meshes[vehicle], let atlas = atlasTexture(vehicle) else { continue }
      var inst = group.map { RocketInstance(posScale: SIMD4($0.position, s), head: SIMD4($0.head, 1)) }
      enc.setVertexBuffer(m.vertices, offset: 0, index: 0)
      enc.setVertexBytes(&inst, length: MemoryLayout<RocketInstance>.stride * inst.count, index: 2)
      enc.setFragmentTexture(atlas, index: 0)
      enc.drawIndexedPrimitives(type: .triangle, indexCount: m.count, indexType: .uint32, indexBuffer: m.indices, indexBufferOffset: 0, instanceCount: inst.count)
    }
    enc.setCullMode(.none)
    // Deck grid, axes, orbit lines, drop lines and pad rings: one line list.
    var lines = Self.lines(spec, layout: layout, meshes: meshes)
    if !lines.isEmpty, let buffer = device.makeBuffer(bytes: &lines, length: MemoryLayout<LineVertex>.stride * lines.count) {
      enc.setRenderPipelineState(linePipeline); enc.setDepthStencilState(testDepth)
      enc.setVertexBuffer(buffer, offset: 0, index: 0)
      enc.drawPrimitives(type: .line, vertexStart: 0, vertexCount: lines.count)
    }
    var planets = spec.orbits.compactMap { o -> Sprite? in
      guard let body = o.body else { return nil }
      return Sprite(centre: SIMD4(PortholeScene.planetCentre(o), 0.32), colour: Self.planet(body), params: .zero)
    }
    if !planets.isEmpty {
      enc.setRenderPipelineState(planetPipeline)
      enc.setVertexBytes(&planets, length: MemoryLayout<Sprite>.stride * planets.count, index: 2)
      enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: planets.count)
    }
    enc.endEncoding()
    cb.commit()
    var sprites = spec.rockets.enumerated().map { i, r -> Sprite in
      let nozzle = (meshes[r.vehicle]?.mesh.nozzleY ?? PortholeLayout.nozzle) * s
      return Sprite(centre: SIMD4(r.position + SIMD3(0, nozzle, 0), 0.16 * s), colour: SIMD4(1.0, 0.55, 0.18, 0.9),
        params: SIMD4(0.9 * s, spec.reduceMotion ? 0 : r.period, Float(i % 3) * -0.13, 1))
    }
    flameCount = sprites.count
    flames = sprites.isEmpty ? nil : device.makeBuffer(bytes: &sprites, length: MemoryLayout<Sprite>.stride * sprites.count)
  }

  /// One frame: copy the cached scene, then the flames (additive). Two commands; nothing else is encoded per frame.
  func draw(into layer: CAMetalLayer, time: Float) -> Bool {
    guard let cache, var frame = cachedFrame, let drawable = layer.nextDrawable(), let cb = queue.makeCommandBuffer() else { return false }
    guard drawable.texture.width == cache.width, drawable.texture.height == cache.height else { return false }
    var calls = 0
    if let blit = cb.makeBlitCommandEncoder() { blit.copy(from: cache, to: drawable.texture); blit.endEncoding(); calls += 1 }
    if let flames, flameCount > 0 {
      let pass = MTLRenderPassDescriptor()
      pass.colorAttachments[0].texture = drawable.texture; pass.colorAttachments[0].loadAction = .load; pass.colorAttachments[0].storeAction = .store
      if let enc = cb.makeRenderCommandEncoder(descriptor: pass) {
        frame.light.w = time
        enc.setRenderPipelineState(flamePipeline)
        enc.setVertexBytes(&frame, length: MemoryLayout<Frame>.stride, index: 1)
        enc.setVertexBuffer(flames, offset: 0, index: 2)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: flameCount)
        enc.endEncoding(); calls += 1
      }
    }
    cb.present(drawable)
    cb.commit()
    lastDrawCalls = calls; framesDrawn += 1
    return true
  }

  static func planet(_ body: String) -> SIMD4<Float> {
    switch body {
    case "moon": SIMD4(0.78, 0.78, 0.80, 1)
    case "mars": SIMD4(0.80, 0.38, 0.24, 1)
    case "jupiter": SIMD4(0.82, 0.68, 0.52, 1)
    default: SIMD4(0.88, 0.80, 0.58, 1)
    }
  }

  static func lines(_ spec: PortholeSceneSpec, layout: PortholeLayout, meshes: [PortholeVehicle: (vertices: MTLBuffer, indices: MTLBuffer, count: Int, mesh: PortholeMesh)]) -> [LineVertex] {
    let d = PortholeCamera.deck, grid = SIMD4<Float>(0.47, 0.67, 1.0, 0.22), cost = SIMD4<Float>(0.95, 0.62, 0.25, 0.9)
    let time = SIMD4<Float>(1, 1, 1, 0.7), orbit = SIMD4<Float>(1, 1, 1, 0.3)
    var out: [LineVertex] = []
    func seg(_ a: SIMD3<Float>, _ b: SIMD3<Float>, _ c: SIMD4<Float>) { out.append(LineVertex(p: a, c: c)); out.append(LineVertex(p: b, c: c)) }
    var x = d.x0
    while x < d.x1 - 0.01 { seg(SIMD3(x, 0, d.zb), SIMD3(x, 0, d.zf), grid); x += 1.5 }
    var z = d.zb
    while z < d.zf - 0.01 { seg(SIMD3(d.x0, 0, z), SIMD3(d.x1, 0, z), grid); z += 1.5 }
    seg(SIMD3(d.x0, 0, d.zf), SIMD3(d.x1, 0, d.zf), cost)
    seg(SIMD3(d.x1, 0, d.zb), SIMD3(d.x1, 0, d.zf), time)
    for o in spec.orbits { seg(SIMD3(d.x0, o.y, -2.4), PortholeScene.planetCentre(o) - SIMD3(0.35, 0, 0), orbit) }
    for r in spec.rockets {
      let nozzle = (meshes[r.vehicle]?.mesh.nozzleY ?? PortholeLayout.nozzle) * layout.scale, c = SIMD4(r.head, 0.6)
      seg(SIMD3(r.position.x, 0, r.position.z), r.position + SIMD3(0, nozzle, 0), c)
      let n = 20, radius: Float = 0.45
      for k in 0..<n {
        let a0 = Float(k) / Float(n) * 2 * .pi, a1 = Float(k + 1) / Float(n) * 2 * .pi
        seg(SIMD3(r.position.x + radius * cos(a0), 0.01, r.position.z + radius * sin(a0)),
          SIMD3(r.position.x + radius * cos(a1), 0.01, r.position.z + radius * sin(a1)), SIMD4(r.head, 0.85))
      }
    }
    return out
  }
}
