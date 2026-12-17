// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
import PackageDescription

let package = Package(
    name: "ModelPlanResourceLookup",
    products: [.library(name: "ModelPlanResourceLookup", targets: ["ModelPlanResourceLookup"])],
    targets: [.target(name: "ModelPlanResourceLookup"),
              .testTarget(name: "ResourceLookupTests", dependencies: ["ModelPlanResourceLookup"])]
)
