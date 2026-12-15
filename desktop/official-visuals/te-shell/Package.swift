// swift-tools-version: 5.9
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
// Official TE Deck shell material: shader source and scene files. The MIT renderer is desktop/native/ModelPlanTEShell.
import PackageDescription

let package = Package(
  name: "ModelPlanTEShellVisuals", platforms: [.macOS(.v14)],
  products: [.library(name: "ModelPlanTEShellVisuals", targets: ["ModelPlanTEShellVisuals"])],
  dependencies: [.package(path: "../te"), .package(path: "../../shared/te/layout")],
  targets: [.target(name: "ModelPlanTEShellVisuals",
                    dependencies: [.product(name: "ModelPlanTEMarks", package: "te"),
                                   .product(name: "ModelPlanTEWindowLayout", package: "layout")],
                    resources: [.copy("Scenes")])]
)
