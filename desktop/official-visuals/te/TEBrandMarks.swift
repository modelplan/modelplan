// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
import Foundation
import ModelPlanResourceLookup

public enum TEBrandMarks {
  /// The approved ring variant at the Deck or Glance header's logical size.
  public static func ringURL(finish: String, points: Int, main: Bundle = .main) -> URL? {
    guard finish == "silver" || finish == "black", points == 24 || points == 32 else { return nil }
    return ResourceLookup.file("ModelPlanTEMarks", path: "logo/ring-\(finish)-ink-\(points).svg", appURL: main.bundleURL, module: .module)
  }
}
