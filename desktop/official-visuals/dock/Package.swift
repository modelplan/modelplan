// swift-tools-version: 6.0
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
import PackageDescription

let package = Package(name: "ModelPlanOfficialDock", platforms: [.macOS(.v14)],
    products: [.library(name: "ModelPlanOfficialDock", targets: ["ModelPlanOfficialDock"])],
    dependencies: [.package(path: "../../shared/swift-resources"),
        .package(path: "../../../clients/swift/ModelPlanWire")],
    targets: [
        .target(name: "ModelPlanOfficialDock", dependencies: [.product(name: "ModelPlanResourceLookup", package: "swift-resources")],
                path: ".", exclude: ["Tests", "README.md"],
                sources: ["T2BundledArtwork.swift", "QuotaWidgetCardGeometry.swift", "QuotaWidgetCardMaterial.swift"],
                resources: [.copy("Resources")]),
        .testTarget(name: "ModelPlanOfficialDockTests", dependencies: ["ModelPlanOfficialDock",
            .product(name: "ModelPlanWire", package: "ModelPlanWire")], path: "Tests")
    ])
