// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
// TE Deck hardware shell in Metal (D822): the renderer, MTKView, CLI and tests. The official material itself (shader
// source and scene files) is a reserved visual in desktop/official-visuals/te-shell.
import PackageDescription

let package = Package(
  name: "ModelPlanTEShell", platforms: [.macOS(.v14)],
  products: [
    .library(name: "ModelPlanShellInterface", targets: ["ModelPlanShellInterface"]),
    .library(name: "ModelPlanTEShell", targets: ["ModelPlanTEShell"]),
    .executable(name: "te-shell-render", targets: ["te-shell-render"]),
  ],
  dependencies: [
    .package(path: "../../official-visuals/te-shell"),
    .package(path: "../../../clients/swift/ModelPlanWire"),
  ],
  targets: [
    .target(name: "ModelPlanShellInterface"),
    .target(name: "ModelPlanTEShell", dependencies: [
      "ModelPlanShellInterface",
      .product(name: "ModelPlanTEShellVisuals", package: "te-shell"),
      .product(name: "ModelPlanWire", package: "ModelPlanWire"),
    ]),
    .executableTarget(name: "te-shell-render", dependencies: ["ModelPlanTEShell"]),
    .testTarget(name: "ModelPlanTEShellTests", dependencies: ["ModelPlanTEShell", "ModelPlanShellInterface", .product(name: "ModelPlanTEShellVisuals", package: "te-shell")]),
  ]
)
