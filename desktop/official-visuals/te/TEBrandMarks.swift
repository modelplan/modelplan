// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
import Foundation

public enum TEBrandMarks {
  /// The approved ring variant at the Deck or Glance header's logical size.
  public static func ringURL(finish: String, points: Int) -> URL? {
    guard finish == "silver" || finish == "black", points == 24 || points == 32 else { return nil }
    return Bundle.module.url(forResource: "ring-\(finish)-ink-\(points)", withExtension: "svg", subdirectory: "logo")
  }
}
