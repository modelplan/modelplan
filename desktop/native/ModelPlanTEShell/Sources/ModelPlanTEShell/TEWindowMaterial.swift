// SPDX-License-Identifier: MIT

typealias WindowDesign = TEDesignParams.WindowFrame

/// Complete float4 lanes for the Settings-only Metal path. Other surfaces keep their deck material.
enum TEWindowMaterial {
  private static let silverInk = pack(black: false)
  private static let blackInk = pack(black: true)
  static let emptyInk = Array(repeating: Float(0), count: silverInk.count)

  static func ink(black: Bool) -> [Float] { black ? blackInk : silverInk }

  private static func pack(black: Bool) -> [Float] {
    typealias S = WindowDesign.Silver
    typealias B = WindowDesign.Black
    typealias K = WindowDesign.Key
    let plate = WindowDesign.Plate.self
    let geometry: [[Double]] = [
      [1, plate.radius, plate.edge, plate.grain],
      [K.radius, K.seam, K.highlight, black ? B.highlightOpacity : S.highlightOpacity],
      [K.shadowY, K.shadowBlur, K.lightShadowOpacity, K.insetShade],
    ]
    let colors: [[Double]] = [
      black ? B.plateTop : S.plateTop, black ? B.plateMiddle : S.plateMiddle,
      black ? B.plateBottom : S.plateBottom, black ? B.plateHi : S.plateHi,
      black ? B.plateLo : S.plateLo, black ? B.lightFace : S.lightFace,
      black ? B.sectionSeam : S.sectionSeam, black ? B.pressedFace : S.pressedFace,
      black ? B.pressedShade : S.pressedShade, WindowDesign.Lamp.on, black ? B.lampOff : S.lampOff,
    ]
    let lanes = geometry.flatMap { $0 } + colors.flatMap { $0 + [0.0] }
    return (lanes + WindowDesign.Lamp.glowCoverage).map(Float.init)
  }
}
