// SPDX-License-Identifier: MIT
import CoreGraphics

extension TEShellScene {
  /// Reuse the frozen material with a quota widget's plate, key pocket and glass tiles.
  public func widget(size: CGSize, topKey: CGRect, tiles: [CGRect]) -> Self {
    let key = [topKey.minX, topKey.minY, topKey.width, topKey.height].map { Double($0) }
    let pocket = topKey.insetBy(dx: -2, dy: -2)
    let wells = [pocket] + tiles
    let plate = [Double(size.width), Double(size.height)]
    let canvas = plate.map { Int(($0 * dpr).rounded()) }
    var geometry = uniforms
    geometry["uCanvas"] = plate
    geometry["uDevice"] = plate
    geometry["uOrigin"] = [0, 0]
    geometry["uPlateR"] = [9]
    geometry["uPlateRR"] = [0]
    geometry["uKnob"] = [-128, -128, 0, 0]
    geometry["uThumb"] = [0, 0, 0, 0]
    geometry["uNB"] = [1]
    geometry["uB"] = key
    geometry["uBP"] = [4, 16.45, 2, 0]
    geometry["uNW"] = [Double(wells.count)]
    geometry["uW"] = wells.flatMap { [Double($0.minX), Double($0.minY), Double($0.width), Double($0.height)] }
    geometry["uWP"] = [6, 0, 12, 0] + tiles.flatMap { _ in [0, 0, 0, 1] }
    return Self(theme: theme, source: source, browser: browser, size: plate, pixels: canvas, dpr: dpr,
                uniforms: geometry, params: params)
  }
}
