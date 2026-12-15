// swift-tools-version: 5.9
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
import PackageDescription

let package = Package(
  name: "ModelPlanTEMarks",
  platforms: [.macOS(.v14)],
  products: [.library(name: "ModelPlanTEMarks", targets: ["ModelPlanTEMarks"])],
  dependencies: [.package(path: "../../shared/te/layout")],
  targets: [
    .target(name: "ModelPlanTEMarks", dependencies: [.product(name: "ModelPlanTEWindowLayout", package: "layout")], path: ".",
            exclude: ["deck-black.svg", "deck-silver.svg", "deck.css", "menubar-mark-v2-16.png", "menubar-mark-v2-32.png"],
            sources: ["TEBrandMarks.swift"], resources: [.copy("logo")]),
  ]
)
