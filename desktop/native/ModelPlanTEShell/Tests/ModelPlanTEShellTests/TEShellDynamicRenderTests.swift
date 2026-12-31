// SPDX-License-Identifier: MIT
import Foundation
import Metal
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanTEShell

final class TEShellDynamicRenderTests: XCTestCase {
  func testUsagePrintIsCachedAcrossPressAndReleaseAtBothScales() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    var prints = 0
    renderer.printKey = { box, context in
      prints += 1
      context.setFillColor(gray: 0, alpha: 1)
      context.fill(box.insetBy(dx: 30, dy: 15))
    }
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      for scale in [1.0, 2.0] {
        let before = prints
        let rest = try renderer.render(scene, dpr: scale, layout: layout)
        _ = try renderer.render(scene, dpr: scale, layout: layout, lamp: .init(left: 440, up: 560))
        XCTAssertEqual(prints, before, "even a moving lamp needs no cap at rest")
        let clock = TEManualClock()
        let animator = TEShellAnimator(clock: clock)
        animator.setControls(pressed: [TEKeyTravel.pilot: .light], knobAngle: nil, leverPosition: nil, focus: nil)
        clock.advance(29)
        let half = try renderer.render(scene, dpr: scale, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
        clock.advance(29)
        let held = try renderer.render(scene, dpr: scale, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
        let x = Int(206 * scale), y = Int(504 * scale)
        XCTAssertEqual(held.pixel(x, y).r, 0)
        XCTAssertEqual(half.pixel(x, y).r, 0)
        XCTAssertGreaterThan(rest.pixel(x, y).r, 0)
        XCTAssertEqual(held.pixel(x - Int(84 * scale), y).r, rest.pixel(x - Int(84 * scale), y).r)
        animator.setControls(pressed: [:], knobAngle: nil, leverPosition: nil, focus: nil)
        clock.advance(50)
        let released = try renderer.render(scene, dpr: scale, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
        XCTAssertTrue(rest.rgba == released.rgba)
        XCTAssertEqual(prints, before + 1)
      }
    }
  }

  func testUsagePrintStaysNativeWhenTheSceneHasNoMatchingCap() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    let scene = try TEShellScene.bundled("silver")
    let animator = TEShellAnimator(clock: TEManualClock())
    animator.reduceMotion = true
    animator.setControls(pressed: [TEKeyTravel.pilot: .light], knobAngle: nil, leverPosition: nil, focus: nil)
    let frame = try XCTUnwrap(animator.nextFrame())
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
        width: scene.pixels[0], height: scene.pixels[1], mipmapped: false)
    descriptor.usage = .renderTarget
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = try XCTUnwrap(device.makeTexture(descriptor: descriptor))
    func takesPrint(_ scene: TEShellScene) throws -> Bool {
      let command = try XCTUnwrap(renderer.queue.makeCommandBuffer())
      let moving = try renderer.encode(scene, dpr: scene.dpr, into: pass, commandBuffer: command,
                                       frame: frame, layout: layout, lamp: .rest, compact: nil)
      command.commit()
      command.waitUntilCompleted()
      XCTAssertNil(command.error)
      return moving
    }
    XCTAssertFalse(try takesPrint(scene), "no print supplied")
    renderer.printKey = { box, context in context.fill(box) }
    renderer.invalidatePrint()
    XCTAssertTrue(try takesPrint(scene))
    var uniforms = scene.uniforms
    let key = try XCTUnwrap(layout.parts.first { $0.id == TEKeyTravel.pilot }).rect
    var boxes = try XCTUnwrap(uniforms["uB"])
    let index = try XCTUnwrap(stride(from: 0, to: boxes.count, by: 4).first {
      boxes[$0] == key.x && boxes[$0 + 1] == key.y
    })
    boxes[index] += 1
    uniforms["uB"] = boxes
    let unmatched = TEShellScene(theme: scene.theme, source: scene.source, browser: scene.browser, size: scene.size,
                                 pixels: scene.pixels, dpr: scene.dpr, uniforms: uniforms, params: scene.params)
    XCTAssertFalse(try takesPrint(unmatched), "a cached tile from a previous frame cannot take the print")
  }

  func testUsageSeamMatchesRestAtTheStartOfTravel() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      for scale in [1.0, 2.0] {
        let clock = TEManualClock()
        let animator = TEShellAnimator(clock: clock)
        let rest = try renderer.render(scene, dpr: scale, layout: layout)
        animator.setControls(pressed: [TEKeyTravel.pilot: .light], knobAngle: nil, leverPosition: nil, focus: nil)
        clock.advance(0.001)
        let frame = try XCTUnwrap(animator.nextFrame())
        XCTAssertGreaterThan(try XCTUnwrap(frame.pressDepth[TEKeyTravel.pilot]), 0)
        let moving = try renderer.render(scene, dpr: scale, frame: frame, layout: layout)
        let key = try XCTUnwrap(layout.parts.first { $0.id == TEKeyTravel.pilot }).rect
        let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
        let left = Int((origin[0] + key.x) * scale), top = Int((origin[1] + key.y) * scale)
        let width = Int(key.w * scale), height = Int(key.h * scale), margin = Int(6 * scale)
        var largest = 0
        for y in -margin..<(height + margin) {
          for x in -margin..<(width + margin) where x < 0 || x >= width || y < 0 || y >= height {
            let offset = ((top + y) * rest.width + left + x) * 4
            for channel in offset..<(offset + 3) {
              largest = max(largest, abs(Int(rest.rgba[channel]) - Int(moving.rgba[channel])))
            }
          }
        }
        XCTAssertLessThanOrEqual(largest, 1, "\(theme) at \(scale)x, including the lip and seam")
      }
    }
  }

  func testPageAndModelLampUniformsUseKeyCoordinatesAndOneSplitSlot() throws {
    let layout = try deck()
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    let ids = ["key-page-quota-lamp", "key-page-models-lamp", "key-model-1-lamp", "key-model-2-lamp"]
    animator.setHardwareLamps(ids.map { HardwareLamp(partId: $0, state: $0 == ids[1] ? .orange : .off) },
                              disabled: ["key-model-1"], blank: ["key-model-2"])
    clock.advance(1200)
    let frame = try XCTUnwrap(animator.nextFrame())
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let overlay = TEShellDynamicUniforms(scene: scene, frame: frame, layout: layout, dpr: 2).overlay
      XCTAssertEqual(overlay[0], 3)
      XCTAssertEqual(Array(overlay[8..<13]), [88.5, 420, 1.5, 2, 0])
      XCTAssertEqual(Array(overlay[16..<21]), [340.5, 420, 0.55, 5, 1])
      XCTAssertEqual(Array(overlay[24..<29]), [88.5, 475.5, 1.5, 3, 0])
      XCTAssertEqual(overlay[31], 0.30)
    }
  }

  func testMetalSingleBarAndRoundKeysUseTheCapForOffAndDisabledInk() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    let ids = ["key-page-quota-lamp", "key-model-1-lamp", "key-sub-1-lamp"]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let animator = TEShellAnimator(clock: TEManualClock())
      animator.reduceMotion = true
      let cap = try renderer.render(scene)
      animator.setHardwareLamps(ids.map { HardwareLamp(partId: $0, state: .off) }, disabled: [])
      let off = try renderer.render(scene, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
      let lamps = ids.map { HardwareLamp(partId: $0, state: .orange) }
      animator.setHardwareLamps(lamps, disabled: [])
      let lit = try renderer.render(scene, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
      animator.setHardwareLamps(lamps, disabled: ["key-model-1"])
      let disabled = try renderer.render(scene, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
      func red(_ image: TEShellImage, _ y: Int) -> Double {
        Double(image.pixel(128 + 176, 128 + y).r)
      }
      for y in [860, 880, 900, 951, 215] {
        XCTAssertLessThan(red(off, y), red(cap, y))
        XCTAssertEqual(red(lit, y), 255)
      }
      XCTAssertEqual(red(disabled, 951), 0.7 * red(cap, 951) + 0.3 * red(lit, 951), accuracy: 1)
      XCTAssertEqual(red(off, 852), red(cap, 852), "above the single bar")
      XCTAssertEqual(red(off, 906), red(cap, 906), "below the single bar")
    }
  }

  func testMetalModelsBarCrossFadesTheGrooveAtPeakAndAtTheCycleBoundary() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let clock = TEManualClock()
      let animator = TEShellAnimator(clock: clock)
      let lamps = ["key-page-models-lamp": TEShellAnimator.LampColor.orange]
      func draw() throws -> TEShellImage {
        try renderer.render(scene, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
      }
      animator.setLamps(lamps)
      let start = try draw()
      clock.advance(1200)
      let peak = try draw()
      clock.advance(1200 - 1000.0 / 60)
      let before = try draw()
      clock.advance(1000.0 / 60)
      let boundary = try draw()
      clock.advance(1000.0 / 60)
      let after = try draw()
      animator.setLamps(lamps, models3D: true)
      let full = try draw()
      // The device pixel just left of the axis samples the middle of the lens at DPR 2.
      func sample(_ image: TEShellImage, _ y: Int) -> [Int] {
        let p = image.pixel(128 + 681 - 1, 128 + 2 * (420 + y))
        return [Int(p.r), Int(p.g), Int(p.b)]
      }
      if theme == "black" { XCTAssertEqual(sample(start, 13), [255, 244, 236]) }
      else { XCTAssertGreaterThan(sample(start, 13)[0] - sample(start, 13)[2], 100) }
      XCTAssertEqual(sample(peak, 13), sample(start, 13))
      XCTAssertEqual(sample(full, 26), sample(start, 13))
      XCTAssertNotEqual(sample(full, 20), sample(full, 26), "two-point break")
      for y in 22...31 {
        let off = sample(start, y), on = sample(full, y)
        XCTAssertEqual(sample(boundary, y), off)
        for channel in 0..<3 {
          let expected = Double(off[channel]) * 0.45 + Double(on[channel]) * 0.55
          XCTAssertEqual(Double(sample(peak, y)[channel]), expected, accuracy: 1)
          XCTAssertLessThanOrEqual(abs(sample(before, y)[channel] - off[channel]), 1)
          XCTAssertLessThanOrEqual(abs(sample(after, y)[channel] - off[channel]), 1)
        }
      }
    }
  }

  func testD995SilverKeyLampsMatchTheApprovedLightAtOneAndTwoSamplesPerPoint() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    let scene = try TEShellScene.bundled("silver")
    for scale in [1, 2] {
      let dpr = Double(scale)
      let clock = TEManualClock()
      let animator = TEShellAnimator(clock: clock)
      let cap = try renderer.render(scene, dpr: dpr)
      let ids = ["key-page-quota-lamp", "key-model-1-lamp", "key-page-models-lamp"]
      func draw(_ state: HardwareLampState, steady: Bool? = nil) throws -> TEShellImage {
        animator.setHardwareLamps(ids.map {
          HardwareLamp(partId: $0, state: state, breathing: $0 == ids[2] ? steady : nil)
        }, disabled: [])
        return try renderer.render(scene, dpr: dpr, frame: XCTUnwrap(animator.nextFrame()), layout: layout)
      }
      let off = try draw(.off)
      let flat = try draw(.orange)
      clock.advance(1200)
      let peak = try draw(.orange)
      let full = try draw(.orange, steady: false)
      func check(_ image: TEShellImage, axis: Double, top: Int, rows: Range<Int>, level: Double) {
        var greatestError = 0.0
        for row in (rows.lowerBound * scale)..<(rows.upperBound * scale) {
          for col in (Int(axis - 7) * scale)..<((Int(axis) + 8) * scale) {
            let x = (Double(col) + 0.5) / dpr - axis
            let y = (Double(row) + 0.5) / dpr
            func rgb(_ image: TEShellImage) -> SIMD3<Double> {
              let p = image.pixel(col + 64 * scale, row + (top + 64) * scale)
              return SIMD3(Double(p.r), Double(p.g), Double(p.b))
            }
            let expected = silverReference(cap: rgb(cap), groove: rgb(off), x: x, y: y,
                                           dpr: dpr, lower: level, dot: top == 468, split: axis == 340.5)
            let error = rgb(image) - expected
            for channel in 0..<3 { greatestError = max(greatestError, abs(error[channel])) }
          }
        }
        XCTAssertLessThanOrEqual(greatestError, 2, "axis \(axis), scale \(scale), lower \(level)")
      }
      check(flat, axis: 88.5, top: 420, rows: 2..<38, level: 0)
      check(flat, axis: 88.5, top: 468, rows: 2..<14, level: 0)
      check(flat, axis: 340.5, top: 420, rows: 2..<38, level: 0)
      check(peak, axis: 340.5, top: 420, rows: 2..<38, level: 0.55)
      check(full, axis: 340.5, top: 420, rows: 2..<38, level: 1)
    }
  }

  // Work in encoded byte values. The separately rendered off frame supplies the groove.
  private func silverReference(cap: SIMD3<Double>, groove: SIMD3<Double>, x: Double, y: Double,
                               dpr: Double, lower: Double, dot: Bool, split: Bool) -> SIMD3<Double> {
    typealias I = TEDesignParams.LampInk
    func smooth(_ value: Double) -> Double {
      let t = min(1, max(0, value))
      return t * t * (3 - 2 * t)
    }
    func mix(_ a: SIMD3<Double>, _ b: SIMD3<Double>, _ weight: Double) -> SIMD3<Double> {
      a + (b - a) * weight
    }
    func rgb(_ ink: [Double]) -> SIMD3<Double> { SIMD3(ink[0], ink[1], ink[2]) }
    func lit(_ base: SIMD3<Double>, _ distance: Double, _ radius: Double, _ strength: Double) -> SIMD3<Double> {
      let u = max(0, distance - radius)
      let glow = I.silverGlow
      let envelope = 1 - smooth((u - glow[2]) / glow[3])
      let warm = I.silverWarm[3] * exp(-pow(u / glow[0], 2)) * envelope
      let orange = I.silverOrange[3] * exp(-pow(u / glow[1], 2)) * envelope
      let q = mix(mix(base, rgb(I.silverWarm), warm), rgb(I.silverOrange), orange)
      let edge = smooth((distance / radius - I.silverLens[3]) / I.silverEdge[3])
      let lens = mix(rgb(I.silverLens), rgb(I.silverEdge), edge)
      let middle = strength * exp(-pow(distance / (I.silverMiddle[3] * radius), 2))
      let coverage = min(1, max(0, 0.5 + dpr * (radius - distance)))
      return mix(q, mix(lens, rgb(I.silverMiddle), middle), coverage)
    }
    if dot { return lit(cap, hypot(x, y - I.dotY), I.keyLens[2], I.silverStrength[2]) }
    func bar(_ base: SIMD3<Double>, _ top: Double, _ bottom: Double) -> SIMD3<Double> {
      let radius = I.keyLens[0]
      let nearest = min(bottom - radius, max(top + radius, y))
      let g = abs(2 * y - top - bottom) / (bottom - top)
      let taper = smooth((g - I.silverLength[0]) / I.silverLength[1])
      let part = I.silverStrength[split ? 1 : 0]
      return lit(base, hypot(x, y - nearest), radius, part * (1 - I.silverStrength[3] * taper))
    }
    let edges = I.barEdges
    if !split { return bar(cap, edges[0], edges[3]) }
    let weight = lower * smooth((y - edges[1]) / (edges[2] - edges[1]))
    let base = y < edges[1] ? cap : mix(groove, bar(cap, edges[2], edges[3]), weight)
    return bar(base, edges[0], edges[1])
  }

  func testIdleDeckKeepsTheNeedleAtNoonWithoutATier() throws {
    let layout = try deck()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let idle = TEShellDynamicUniforms(scene: scene, frame: .rest, layout: layout, dpr: 2)
      XCTAssertEqual(idle.overlay[2], 1)
      XCTAssertEqual(idle.overrides["uKnob"]?[2], 0)
      for index in 0..<Int(idle.overlay[0]) {
        let lamp = 8 + index * 8
        XCTAssertEqual(idle.overlay[lamp + 4], 0, "no core")
        XCTAssertEqual(idle.overlay[lamp + 6], 0, "no glow")
      }
    }
  }

  func testD833MetalDrawsPressureNeedleLeverFocusAndSeparateLampLayers() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setControls(pressed: ["key-sub-2": .dark], knobAngle: 60, leverPosition: 2, focus: "key-sub-2")
    animator.setLamps(["key-sub-1-lamp": .orange])
    _ = animator.nextFrame()
    clock.advance(40)
    _ = animator.nextFrame()
    animator.setLamps(["key-sub-2-lamp": .orange])
    let frame = try XCTUnwrap(animator.nextFrame())
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let reference = try renderer.render(scene)
      let image = try renderer.render(scene, frame: frame, layout: layout)
      let pad = 128
      func pixel(_ image: TEShellImage, _ x: Double, _ y: Double) -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
        image.pixel(Int(x * 2) + pad, Int(y * 2) + pad)
      }
      func changed(_ x: Double, _ y: Double) -> Bool {
        let a = pixel(reference, x, y), b = pixel(image, x, y)
        return a.r != b.r || a.g != b.g || a.b != b.b
      }
      let core = pixel(image, 88.5, 155.5)
      XCTAssertGreaterThan(core.r, 230)
      XCTAssertGreaterThan(core.g, 200)
      let orangeEdge = pixel(image, 89.5, 155.5)
      XCTAssertGreaterThan(Int(orangeEdge.r) - Int(orangeEdge.b), 35)
      let glowOnly = pixel(image, 88.5, 107.5)
      XCTAssertLessThan(glowOnly.r, 100)
      XCTAssertTrue(changed(27, 155), "press depth")
      XCTAssertTrue(changed(512, 465), "knob needle")
      XCTAssertTrue(changed(408, 32), "range lever")
      XCTAssertTrue(changed(58, 149.5), "focus outline")
      XCTAssertEqual(pixel(image, -50, -50).a, 0)
    }
  }

  /// #4036 Gaussian casts at reduced height, sampled on the CPU. With a number key and the knob cap pressed to the end of their strokes, the shadow below
  /// each is the one the approved material reference draws with the same press values (mean colour of the knob ring below the cap and
  /// of the plate at the foot of the pressed key): shorter than at rest, so the metal is lighter.
  func testPressedKeyAndKnobCastTheShadowOfTheirLowerHeight() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    let layout = try deck()
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setControls(pressed: ["key-sub-2": .dark, "knob": .knob], knobAngle: nil, leverPosition: nil, focus: nil)
    _ = animator.nextFrame()
    clock.advance(400)
    let frame = try XCTUnwrap(animator.nextFrame())
    XCTAssertEqual(frame.pressDepth["key-sub-2"], 1, "the eased stroke ends exactly at the target")
    XCTAssertEqual(frame.pressDepth["knob"], 1)
    // Device pixels at DPR 2: x, y, width, height, then the mean R, G, B.
    let areas: [String: [(name: String, box: [Int], mean: [Double])]] = [
      "silver": [
        ("knob ring below the cap", [1118, 1120, 16, 6], [161.83, 163.44, 164.86]),
        ("plate at the foot of the pressed key", [188, 505, 72, 2], [153.42, 154.76, 156.31]),
      ],
      "black": [
        ("knob ring below the cap", [1118, 1120, 16, 6], [26.7, 27.2, 28.75]),
        ("plate at the foot of the pressed key", [188, 505, 72, 2], [40.21, 40.89, 43.16]),
      ],
    ]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let rest = try renderer.render(scene, frame: .rest, layout: layout)
      let pressed = try renderer.render(scene, frame: frame, layout: layout)
      func mean(_ image: TEShellImage, _ box: [Int]) -> [Double] {
        var sum = [0.0, 0.0, 0.0]
        for row in box[1]..<(box[1] + box[3]) {
          for column in box[0]..<(box[0] + box[2]) {
            let p = image.pixel(column, row)
            sum[0] += Double(p.r); sum[1] += Double(p.g); sum[2] += Double(p.b)
          }
        }
        return sum.map { $0 / Double(box[2] * box[3]) }
      }
      for area in try XCTUnwrap(areas[theme]) {
        let shown = mean(pressed, area.box), before = mean(rest, area.box)
        for channel in 0..<3 {
          XCTAssertEqual(shown[channel], area.mean[channel], accuracy: 1.5, "\(theme) \(area.name) channel \(channel)")
        }
        XCTAssertGreaterThan(shown[1], before[1] + 2.5, "\(theme) \(area.name): the pressed part casts a shorter shadow than at rest")
      }
    }
  }

  /// A model key with no model (and More with no further models) is the page key's blank disabled face: no model window.
  func testBlankModelKeysTakeTheDisabledPath() throws {
    let layout = try deck()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let boxes = try XCTUnwrap(scene.uniforms["uB"]), settled = try XCTUnwrap(scene.uniforms["uBP"])
      func material(_ id: String, _ profiles: [Double]) throws -> Double {
        let rect = try XCTUnwrap(layout.parts.first { $0.id == id }).rect
        let at = try XCTUnwrap(stride(from: 0, to: boxes.count - 3, by: 4).first {
          boxes[$0] == rect.x && boxes[$0+1] == rect.y && boxes[$0+2] == rect.w && boxes[$0+3] == rect.h
        })
        return profiles[at + 2]
      }
      let ids: Set<String> = ["key-model-3", "key-model-more"]
      let visible: Set<String> = ["key-model-2-lamp", "key-model-3-lamp", "key-model-more-lamp"]
      let orange = TEShellAnimator.LampFrame(core: .orange, glowColor: .orange, glowOpacity: 1)
      let frame = TEShellAnimator.Frame(lamps: ["key-model-3-lamp": orange],
          pressDepth: ["key-model-3": 0.6, "key-model-more": 1], knobAngle: nil, leverPosition: nil,
          focus: "key-model-3", visibleLamps: visible, disabledLampParents: ids, blankKeys: ids)
      let uniforms = TEShellDynamicUniforms(scene: scene, frame: frame, layout: layout, dpr: 2)
      let blank = try XCTUnwrap(uniforms.overrides["uBP"])
      XCTAssertEqual(uniforms.overlay[0], 1, "no lens or core for either blank model key")
      XCTAssertEqual(uniforms.overlay[1], 0, "no stale focus mark on a blank key")
      let expected = TEShellAnimator.Frame(lamps: [:], pressDepth: [:], knobAngle: nil, leverPosition: nil,
          focus: nil, visibleLamps: ["key-model-2-lamp"], disabledLampParents: ids, blankKeys: ids)
      XCTAssertEqual(blank, TEShellDynamicUniforms(scene: scene, frame: expected, layout: layout, dpr: 2).overrides["uBP"],
                     "stale press movement has no effect on the blank faces")
      let page = try material("key-next", settled)
      XCTAssertNotEqual(try material("key-model-3", settled), page, "a model key has its own material at rest")
      XCTAssertEqual(try material("key-model-3", blank), page)
      XCTAssertEqual(try material("key-model-more", blank), page)
      XCTAssertEqual(try material("key-model-1", blank), try material("key-model-1", settled))
      XCTAssertEqual(try material("key-model-2", blank), try material("key-model-2", settled))
      let rest = TEShellDynamicUniforms(scene: scene, frame: .rest, layout: layout, dpr: 2)
      XCTAssertEqual(rest.overrides["uBP"], settled)
    }
  }

  func testD833ReducedMotionAndIdleDrawRequests() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.reduceMotion = true
    animator.setControls(pressed: ["key-sub-2": .dark], knobAngle: -60, leverPosition: 0, focus: nil)
    let frame = try XCTUnwrap(animator.nextFrame())
    XCTAssertEqual(frame.pressDepth["key-sub-2"], 1)
    XCTAssertEqual(frame.knobAngle, -60)
    XCTAssertEqual(frame.leverPosition, 0)
    XCTAssertFalse(animator.isAnimating)
    for _ in 0..<60 {
      clock.advance(1000.0 / 60)
      XCTAssertNil(animator.nextFrame())
    }
  }

  private func deck() throws -> TELayout.Surface {
    let desktop = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let path = desktop.appendingPathComponent("shared/te/layout/deck.layout.json")
    return try XCTUnwrap(TELayout.decode(Data(contentsOf: path)).surfaces.first { $0.id == "range-lever" })
  }
}

extension TEShellDynamicRenderTests {
  private struct Reference: Decodable {
    struct Sample: Decodable {
      let theme, id: String
      let time: Int
      let lamps: [String: String]
    }
    let frames: [Sample]
  }

  func testD833WriteOffscreenFidelityFramesWhenRequested() throws {
    guard let referencePath = ProcessInfo.processInfo.environment["TESHELL_DYNAMIC_REFERENCE"],
          let outputPath = ProcessInfo.processInfo.environment["TESHELL_DYNAMIC_OUTPUT"] else {
      throw XCTSkip("offscreen comparison requires captured WebKit frames")
    }
    let reference = try JSONDecoder().decode(Reference.self, from: Data(contentsOf: URL(fileURLWithPath: referencePath)))
    let directory = URL(fileURLWithPath: outputPath, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let scenarioFile = try JSONDecoder().decode(TEFidelityScenarioFile.self,
      from: Data(contentsOf: package.appendingPathComponent("fidelity/scenarios.json")))
    let renderer = try TEShellRenderer()
    let layout = try deck()
    var captures: [[String: Any]] = []
    let groups = Dictionary(grouping: reference.frames) { "\($0.theme)/\($0.id)" }
    for samples in groups.values {
      let samples = samples.sorted { $0.time < $1.time }
      let first = try XCTUnwrap(samples.first)
      let scene = try TEShellScene.bundled(first.theme)
      let clock = TEManualClock()
      let animator = TEShellAnimator(clock: clock)
      let lever = TELeverMachine(selected: 1, clock: clock)
      let knob = TEKnobMachine(real: .high, clock: clock)
      let level = TEControlParameters.d26.knob
      var traces: [String: TEControlTrace] = [:]
      if var scenario = scenarioFile.scenarios.first(where: { $0.id == first.id }),
         let marker = scenario.steps.firstIndex(where: { $0.frame == true }),
         !scenario.steps.contains(where: { TEControlScenarioRunner.bandOps.contains($0.op) }) {
        scenario.steps = Array(scenario.steps[...marker])
        for tick in 0...160 {
          if tick > 0 { scenario.steps.append(TEFidelityStep(op: "advance", ms: 1)) }
          scenario.steps.append(TEFidelityStep(op: "trace", label: String(tick)))
        }
        traces = TEControlScenarioRunner().run(scenario).traces
      }
      func setLamps(_ sample: Reference.Sample) {
        animator.setLamps(sample.lamps.mapValues { $0 == "orange" ? .orange : .white })
      }
      func write(_ sample: Reference.Sample, _ frame: TEShellAnimator.Frame) throws {
        let name = "\(sample.theme)-\(sample.id)-\(sample.time)"
        let image = try renderer.render(scene, frame: frame, layout: layout)
        try image.pngData().write(to: directory.appendingPathComponent(name + ".png"))
        captures.append(["theme": sample.theme, "id": sample.id, "time": sample.time,
                         "press": frame.pressDepth, "knob": frame.knobAngle as Any? ?? NSNull(),
                         "lever": frame.leverPosition as Any? ?? NSNull(),
                         "lamps": frame.lamps.mapValues { ["core": $0.core.map { String(describing: $0) } ?? "off",
                                                           "glow": $0.glowOpacity] }])
      }
      animator.reduceMotion = true
      setLamps(first)
      animator.setControls(pressed: [:], knobAngle: 0, leverPosition: 1, focus: nil)
      var frame = try XCTUnwrap(animator.nextFrame())
      try write(first, frame)
      animator.reduceMotion = false
      if first.id == "range-lever" {
        _ = lever.pointerDown(x: 122, trackWidth: 244, button: .primary, pointerId: 1)
        _ = lever.pointerMove(x: 170, pointerId: 1)
        _ = lever.pointerUp(pointerId: 1)
      } else if first.id == "needle" {
        _ = knob.pointerDown(at: .zero, button: .primary, pointerId: 1)
        _ = knob.pointerMove(to: TEPoint(0, -26), pointerId: 1)
      }
      for tick in 0...160 {
        clock.set(Double(tick))
        knob.poll()
        let trace = traces[String(tick)]
        var pressed: [String: TEPressKind] = [:]
        for (part, down) in trace?.pressed ?? [:] where down {
          pressed[part] = part == "knob" ? .knob : TEControlScenarioRunner.control(forPart: part)?.kind ?? .grey
        }
        if first.id == "needle", knob.capPressed { pressed["knob"] = .knob }
        let angle = trace?.view.flatMap(TEEffortLevel.init(code:)).map(level.angle(of:)) ?? knob.needleAngle
        animator.setControls(pressed: pressed, knobAngle: angle, leverPosition: lever.position,
                             focus: first.id == "focus" ? "key-sub-2" : nil)
        let sample = samples.first { $0.time == tick }
        if let sample { setLamps(sample) }
        if let next = animator.nextFrame() { frame = next }
        if let sample { try write(sample, frame) }
      }
    }
    let data = try JSONSerialization.data(withJSONObject: captures, options: [.prettyPrinted, .sortedKeys])
    try data.write(to: directory.appendingPathComponent("frames.json"))
  }
}
