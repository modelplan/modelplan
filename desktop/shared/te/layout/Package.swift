// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
import PackageDescription

let package = Package(
    name: "ModelPlanTEWindowLayout",
    products: [.library(name: "ModelPlanTEWindowLayout", targets: ["ModelPlanTEWindowLayout"])],
    dependencies: [.package(path: "../../swift-resources")],
    targets: [.target(name: "ModelPlanTEWindowLayout", dependencies: [.product(name: "ModelPlanResourceLookup", package: "swift-resources")], path: ".",
        exclude: ["README.md", "glance.layout.json", "layout.schema.json", "widget.layout.json"],
        sources: ["TEWindowLayoutResource.swift"], resources: [.copy("windows.layout.json"), .copy("deck.layout.json")])]
)
