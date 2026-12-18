// SPDX-License-Identifier: MIT
// te-shell-render <silver|black|scene.json> <out.png> [dpr]
// Renders the static TE Deck shell offscreen with Metal and writes a PNG (sRGB, straight alpha).
import Foundation
import ModelPlanTEShell

let args = CommandLine.arguments
guard args.count >= 3 else {
  FileHandle.standardError.write(Data("usage: te-shell-render <silver|black|scene.json> <out.png> [dpr]\n".utf8))
  exit(2)
}
do {
  let scene = TEShellScene.themes.contains(args[1]) ? try TEShellScene.bundled(args[1]) : try TEShellScene.load(URL(fileURLWithPath: args[1]))
  let renderer = try TEShellRenderer()
  let image = try renderer.render(scene, dpr: args.count > 3 ? Double(args[3]) : nil)
  try image.pngData().write(to: URL(fileURLWithPath: args[2]))
  print("\(scene.theme) \(image.width)x\(image.height) -> \(args[2])")
} catch {
  FileHandle.standardError.write(Data("te-shell-render: \(error)\n".utf8))
  exit(1)
}
