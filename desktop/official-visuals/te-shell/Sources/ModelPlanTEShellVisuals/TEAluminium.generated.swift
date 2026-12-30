// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Generated from deck-scene.source.json. Do not edit by hand.
import AppKit

public struct TEAluminium: Sendable {
  public struct Shadow: Sendable {
    public let x, y, sigma, alpha: CGFloat
  }
  public let top, middle, bottom, glass, grip, rim, blackLit, lip, grey: NSColor
  public let key, contact, ambient: Shadow
  public static let rimGain: [CGFloat] = [1, 0.72508928, 0.72, 0.99491072]
  public static let pressedFace: CGFloat = 0.38
  public static let pressedLip: CGFloat = 0.35
  public static let pressedDepth: CGFloat = 4
  public static func finish(dark: Bool) -> Self { dark ? black : silver }
  private static let silver = TEAluminium(
    top: NSColor(srgbRed: 215 / 255, green: 217 / 255, blue: 219 / 255, alpha: 1),
    middle: NSColor(srgbRed: 213 / 255, green: 215 / 255, blue: 217 / 255, alpha: 1),
    bottom: NSColor(srgbRed: 212 / 255, green: 214 / 255, blue: 216 / 255, alpha: 1),
    glass: NSColor(srgbRed: 10 / 255, green: 10 / 255, blue: 11 / 255, alpha: 1),
    rim: NSColor(srgbRed: 62 / 255, green: 64 / 255, blue: 68 / 255, alpha: 0.46),
    blackLit: NSColor(srgbRed: 62 / 255, green: 63 / 255, blue: 67 / 255, alpha: 1),
    lip: NSColor(srgbRed: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.75),
    grip: NSColor(srgbRed: 143 / 255, green: 145 / 255, blue: 148 / 255, alpha: 1),
    grey: NSColor(srgbRed: 88.5 / 255, green: 89.5 / 255, blue: 93.5 / 255, alpha: 1),
    key: Shadow(x: 0.7, y: 1.52, sigma: 1.5, alpha: 0.2),
    contact: Shadow(x: 0.47, y: 1.01, sigma: 2.5, alpha: 0.16), ambient: Shadow(x: 3.67, y: 7.92, sigma: 13, alpha: 0.26))
  private static let black = TEAluminium(
    top: NSColor(srgbRed: 50 / 255, green: 51 / 255, blue: 54 / 255, alpha: 1),
    middle: NSColor(srgbRed: 48 / 255, green: 49 / 255, blue: 52 / 255, alpha: 1),
    bottom: NSColor(srgbRed: 46 / 255, green: 47 / 255, blue: 50 / 255, alpha: 1),
    glass: NSColor(srgbRed: 6 / 255, green: 6 / 255, blue: 7 / 255, alpha: 1),
    rim: NSColor(srgbRed: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.75),
    blackLit: NSColor(srgbRed: 48 / 255, green: 49 / 255, blue: 53 / 255, alpha: 1),
    lip: NSColor(srgbRed: 138 / 255, green: 140 / 255, blue: 145 / 255, alpha: 0.4),
    grip: NSColor(srgbRed: 12 / 255, green: 12 / 255, blue: 13 / 255, alpha: 1),
    grey: NSColor(srgbRed: 77 / 255, green: 78 / 255, blue: 82 / 255, alpha: 1),
    key: Shadow(x: 0.7, y: 1.52, sigma: 1.5, alpha: 0.42),
    contact: Shadow(x: 0.47, y: 1.01, sigma: 2.5, alpha: 0.38), ambient: Shadow(x: 3.67, y: 7.92, sigma: 13, alpha: 0.5))
}
