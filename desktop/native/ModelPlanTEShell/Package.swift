// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
// TE Deck hardware shell in Metal (D822 spike): the static D26 material (aluminium plate, key holes, porcelain caps,
// knob, range slot, LCD inset wall) for silver and black, ported from the frozen prototype shader.
import PackageDescription

let package = Package(
  name: "ModelPlanTEShell", platforms: [.macOS(.v14)],
  products: [
    .library(name: "ModelPlanTEShell", targets: ["ModelPlanTEShell"]),
    .executable(name: "te-shell-render", targets: ["te-shell-render"]),
  ],
  targets: [
    .target(name: "ModelPlanTEShell", resources: [.copy("Scenes")]),
    .executableTarget(name: "te-shell-render", dependencies: ["ModelPlanTEShell"]),
    .testTarget(name: "ModelPlanTEShellTests", dependencies: ["ModelPlanTEShell"]),
  ]
)
