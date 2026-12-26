// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell

/// #2083 (experimental, off by default): the lamp over the native Deck goes with its window. It has no observer and no
/// timer of its own: it is asked by the window's own moves, the release watch of a system drag, the end of a window
/// motion, a layout and a change of the settings. The mount draws nothing for a lamp that did not move (`TEDeckLightFollower`).
@MainActor extension CockpitWindowController {
  func moveDeckLight(_ motion: TEDeckLight.Motion? = nil) {
    guard let deck, let window, closeTask == nil, !ending else { return }
    let unseen = !window.isVisible || appearance.reduceMotion
    guard usesTE, deckLightFollows(), !appearance.reduceMotion else {
      deckLightDrag = nil
      deck.moveLight(to: .rest, unseen ? .jump : .settle)
      return
    }
    // A drag that was taken back stands at its start, wherever the window server holds the window until the release.
    let frame = dragRegion?.putBack ?? window.frame
    guard let display = deckLightDisplay(of: frame) else { return }
    let lamp = TEDeckLight.lamp(window: frame, on: display, black: appearance.theme == .night)
    let moving = dragStart != nil || animation.isMoving
    deck.moveLight(to: lamp, unseen ? .jump : motion ?? (moving ? .follow : .settle))
  }

  /// The display a drag began on counts until the release; else the one that holds most of the Deck.
  private func deckLightDisplay(of frame: CGRect) -> TEDeckLight.Display? {
    guard let start = dragStart?.frame else { deckLightDrag = nil; return deckLightPlaces(holding: frame) }
    if let deckLightDrag, deckLightDrag.start == start { return deckLightDrag.display }
    let display = deckLightPlaces(holding: start)
    deckLightDrag = (start, display)
    return display
  }

  private func deckLightPlaces(holding frame: CGRect) -> TEDeckLight.Display? {
    guard let screen = windowLayout.display(holding: frame), let home = windowLayout.attachedHome(on: screen) else { return nil }
    return .init(frame: screen.frame, usable: screen.visibleFrame, opening: home)
  }
}
