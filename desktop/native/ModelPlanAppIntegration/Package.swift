// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
import Foundation
import PackageDescription

// D531: the Sparkle updater is compiled in only for a build that asks for it (MODELPLAN_SPARKLE=1, set by the
// update release workflow). Every other build, including CI and builds from source, keeps D5: no updater, no
// framework in the app. The package itself is declared for every build so SwiftPM never prunes the committed
// Package.resolved pin (#1393); only the product link and the compile define follow the flag. The version is
// exact; bump it only in a reviewed PR, together with Package.resolved.
let sparkleUpdater = ProcessInfo.processInfo.environment["MODELPLAN_SPARKLE"] == "1"
let sparkleProduct: [Target.Dependency] = sparkleUpdater ? [.product(name: "Sparkle", package: "Sparkle")] : []
let sparkleDefine: [SwiftSetting] = sparkleUpdater ? [.define("MODELPLAN_SPARKLE")] : []

// Composition lives above both packages: Settings already depends on the native Dock product.
let package = Package(
    name: "ModelPlanAppIntegration", platforms: [.macOS(.v14)],
    products: [
        .library(name: "ModelPlanAppIntegration", targets: ["ModelPlanAppIntegration"]),
        .executable(name: "ModelPlanCommunityApp", targets: ["ModelPlanCommunityApp"]),
        .executable(name: "S1Gallery", targets: ["S1Gallery"]),
    ],
    dependencies: [
        .package(name: "ModelPlanNative", path: ".."),
        .package(path: "../verification/StatusMenu"),
        .package(name: "ModelPlanSettings", path: "../ModelPlanSettings"),
        .package(path: "../ModelPlanCockpitWeb"),
        .package(path: "../ModelPlanTEShell"),
        .package(path: "../../shared/te/layout"),
        .package(path: "../ModelPlanEngineStore"),
        .package(path: "../ModelPlanCredentialAgent"),
        .package(path: "../ModelPlanResources"),
        .package(path: "../../../clients/swift/ModelPlanEngineClient"),
        .package(path: "../../../clients/swift/ModelPlanWire"),
        .package(path: "../../official-visuals/dock"),
        .package(path: "../../third-party/dock-resources"),
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.9.6"),
    ],
    targets: [
        .target(name: "ModelPlanAppIntegration", dependencies: [
            .product(name: "ModelPlanMenuVerification", package: "StatusMenu"),
            .product(name: "ModelPlanTEShell", package: "ModelPlanTEShell"),
            .product(name: "ModelPlanShellInterface", package: "ModelPlanTEShell"),
            .product(name: "ModelPlanTEWindowLayout", package: "layout"),
            .product(name: "ModelPlanCockpitWeb", package: "ModelPlanCockpitWeb"),
            .product(name: "ModelPlanEngineStore", package: "ModelPlanEngineStore"),
            .product(name: "ModelPlanResources", package: "ModelPlanResources"),
            .product(name: "ModelPlanEngineClient", package: "ModelPlanEngineClient"),
            .product(name: "ModelPlanCredentialAgent", package: "ModelPlanCredentialAgent"),
            .product(name: "ModelPlanWire", package: "ModelPlanWire"),
            .product(name: "ModelPlanCore", package: "ModelPlanNative"),
            .product(name: "ModelPlanShell", package: "ModelPlanNative"),
            .product(name: "ModelPlanAssembly", package: "ModelPlanNative"),
            .product(name: "ModelPlanDock", package: "ModelPlanNative"),
            .product(name: "ModelPlanPrimitives", package: "ModelPlanNative"),
            .product(name: "ModelPlanInstruments", package: "ModelPlanNative"),
            .product(name: "ModelPlanCockpitShell", package: "ModelPlanNative"),
            .product(name: "ModelPlanField", package: "ModelPlanNative"),
            .product(name: "ModelPlanCommunityHost", package: "ModelPlanNative"),
            .product(name: "ModelPlanSettings", package: "ModelPlanSettings"),
            .product(name: "ModelPlanOfficialDock", package: "dock"),
            .product(name: "ModelPlanDockResources", package: "dock-resources"),
        ] + sparkleProduct, resources: [.copy("Resources")], swiftSettings: sparkleDefine),
        .executableTarget(name: "ModelPlanCommunityApp", dependencies: [
            .product(name: "ModelPlanCockpitWeb", package: "ModelPlanCockpitWeb"),
            .product(name: "ModelPlanEngineClient", package: "ModelPlanEngineClient"),
            .product(name: "ModelPlanCredentialAgent", package: "ModelPlanCredentialAgent"),
            .product(name: "ModelPlanWire", package: "ModelPlanWire"),
            "ModelPlanAppIntegration",
            .product(name: "ModelPlanCommunityHost", package: "ModelPlanNative"),
            .product(name: "ModelPlanShell", package: "ModelPlanNative"),
            .product(name: "ModelPlanSettings", package: "ModelPlanSettings"),
        ]),
        .target(name: "S1GalleryCore", dependencies: ["ModelPlanAppIntegration",
            .product(name: "ModelPlanDock", package: "ModelPlanNative"),
            .product(name: "ModelPlanPrimitives", package: "ModelPlanNative"),
            .product(name: "ModelPlanOfficialDock", package: "dock"),
            .product(name: "ModelPlanSettings", package: "ModelPlanSettings"),
            .product(name: "ModelPlanDockResources", package: "dock-resources")]),
        .executableTarget(name: "S1Gallery", dependencies: ["S1GalleryCore"]),
        .testTarget(name: "ModelPlanAppCLIConsentContractTests", dependencies: [
            "ModelPlanAppIntegration",
            .product(name: "ModelPlanWire", package: "ModelPlanWire"),
            .product(name: "ModelPlanCore", package: "ModelPlanNative"),
            .product(name: "ModelPlanSettings", package: "ModelPlanSettings"),
        ], path: "AppCLIContractTests"),
        .testTarget(name: "ModelPlanAppIntegrationTests", dependencies: ["ModelPlanAppIntegration", "S1GalleryCore",
            .product(name: "WindowTestObserver", package: "ModelPlanNative"),
            .product(name: "ModelPlanCredentialAgent", package: "ModelPlanCredentialAgent"),
            .product(name: "ModelPlanEngineStore", package: "ModelPlanEngineStore"),
            .product(name: "ModelPlanResources", package: "ModelPlanResources"),
            .product(name: "ModelPlanTEShell", package: "ModelPlanTEShell"),
            .product(name: "ModelPlanDock", package: "ModelPlanNative"),
            .product(name: "ModelPlanPrimitives", package: "ModelPlanNative"),
            .product(name: "ModelPlanOfficialDock", package: "dock"),
            .product(name: "ModelPlanDockResources", package: "dock-resources")], resources: [.process("Fixtures")]),
    ]
)
