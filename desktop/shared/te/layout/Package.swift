// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
import PackageDescription

let package = Package(
    name: "ModelPlanTEWindowLayout",
    products: [.library(name: "ModelPlanTEWindowLayout", targets: ["ModelPlanTEWindowLayout"])],
    targets: [.target(name: "ModelPlanTEWindowLayout", path: ".",
        exclude: ["README.md", "glance.layout.json", "layout.schema.json", "widget.layout.json"],
        sources: ["TEWindowLayoutResource.swift"], resources: [.copy("windows.layout.json"), .copy("deck.layout.json")])]
)
