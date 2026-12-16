// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ModelPlanTEShellVisuals

extension TEShellScene {
  /// The checked 24 pt artwork generated from the common mp-ring mother mark.
  public static func glanceRingMarkURL(theme: String) -> URL? {
    TEShellVisuals.ringMarkURL(finish: theme, points: 24)
  }

  /// Reuse the Deck material with the Glance plate and two physical keys.
  public func glance(size: CGSize, keys: [CGRect], lcd: CGRect) -> Self {
    let plate = [Double(size.width), Double(size.height)]
    let pockets = keys.map { $0.insetBy(dx: -2, dy: -2) }
    var geometry = uniforms
    geometry["uCanvas"] = plate
    geometry["uDevice"] = plate
    geometry["uOrigin"] = [0, 0]
    geometry["uPlateR"] = [12]
    geometry["uPlateRR"] = [12]
    geometry["uKnob"] = [-128, -128, 0, 0]
    geometry["uThumb"] = [0, 0, 0, 0]
    geometry["uNB"] = [Double(keys.count)]
    geometry["uB"] = keys.flatMap { [Double($0.minX), Double($0.minY), Double($0.width), Double($0.height)] }
    geometry["uBP"] = keys.flatMap { _ in [4, 16.45, 2, 0] }
    geometry["uNW"] = [Double(pockets.count + 1)]
    geometry["uW"] = (pockets + [lcd]).flatMap { [Double($0.minX), Double($0.minY), Double($0.width), Double($0.height)] }
    geometry["uWP"] = pockets.flatMap { _ in [6, 0, 12, 0] } + [9, 0, 0, 4]
    return Self(theme: theme, source: source, browser: browser, size: plate,
                pixels: plate.map { Int(($0 * dpr).rounded()) }, dpr: dpr, uniforms: geometry, params: params)
  }
}
