// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
import Foundation

/// #4342. The Deck's first physical key. Heights are in plate points, positive above the plate.
public enum TEKeyTravel {
  public static let pilot = "key-page-usage"
  static let wellDepth = 3.0
  public static let restHeight = 2.5
  public static let travel = 3.5
  static let eye = 400.0 * 76 / 15
  public static let downMs = 58.0
  public static let upMs = 45.382233107646684

  // Unit step of the 12 Hz, 0.72 damped spring, sampled at 240 Hz up to the first
  // crossing of the upper stop. The stop takes the remaining velocity.
  private static let rebound = [
    1.0, 0.9576616, 0.855323, 0.722876, 0.5817059, 0.4461028,
    0.3247183, 0.2219364, 0.1390807, 0.0754244, 0.0289932
  ]

  public static func remaining(_ elapsedMs: Double) -> Double {
    guard elapsedMs < upMs else { return 0 }
    let step = max(0, elapsedMs) * 0.24
    let i = Int(step)
    if i == rebound.count - 1 {
      return rebound[i] * (upMs - elapsedMs) / (upMs - Double(i) / 0.24)
    }
    return rebound[i] + (rebound[i + 1] - rebound[i]) * (step - Double(i))
  }

  public struct Pose {
    public let scale: Float
    public let cast: Float
    public let wall: Float
  }

  // Tabulate the perspective and both shadow weights once. The same height
  // determines when the cast disappears and the well starts shading the face.
  private static let poses: [Pose] = (0...140).map { step in
    let height = restHeight - Double(step) * travel / 140
    return Pose(scale: Float((eye - restHeight) / (eye - height)),
                cast: Float(max(0, height / restHeight)),
                wall: Float(max(0, -height / (travel - restHeight))))
  }

  public static func pose(_ depth: Double) -> Pose {
    let step = min(1, max(0, depth)) * 140
    let i = Int(step)
    guard i < poses.count - 1 else { return poses[i] }
    let a = poses[i], b = poses[i + 1], t = Float(step - Double(i))
    return Pose(scale: a.scale + (b.scale - a.scale) * t,
                cast: a.cast + (b.cast - a.cast) * t,
                wall: a.wall + (b.wall - a.wall) * t)
  }
}
