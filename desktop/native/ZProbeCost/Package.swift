// swift-tools-version: 5.9
// SPDX-License-Identifier: MIT
// Throwaway GPU cost probe. Never merged.
import PackageDescription

let package = Package(
  name: "ZProbeCost", platforms: [.macOS(.v14)],
  targets: [.target(name: "ZProbeCost"), .testTarget(name: "ZProbeCostTests", dependencies: ["ZProbeCost"])]
)
