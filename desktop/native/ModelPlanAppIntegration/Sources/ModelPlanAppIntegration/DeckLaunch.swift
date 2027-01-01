// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell

/// The host's side of the launch button.
@MainActor protocol DeckLaunchDelegate: AnyObject {
    /// The standing button was pressed. A press during the rise arrives here once it
    /// stands with its picture; a press of the dark button does nothing. The button stays ready, so every press of it
    /// arrives here.
    func deckLaunchPressed()
}

extension DeckLaunchDelegate {
    /// Nothing is launched yet (#4126).
    func deckLaunchPressed() {}
}

/// #4273: decides whether the knob stands as the launch button, and tells the page what its small display shows. The change
/// itself, its light and its clock belong to `TEShellView`.
@MainActor final class DeckLaunch {
    private unowned let deck: NativeDeckMount
    weak var delegate: DeckLaunchDelegate?
    /// The host can launch what the page shows. Without it the knob stays, whatever the page asks for.
    var canLaunch = false { didSet { if canLaunch != oldValue { hostChanged() } } }
    /// The host has the 3D picture. Until then the button stands dark.
    var pictureReady = false { didSet { if pictureReady != oldValue { hostChanged() } } }
    /// The last value the page of this view was told; a new view starts at normal.
    private var told = HardwareLaunchDisplayState.normal
    private var isSuspended = false

    init(deck: NativeDeckMount) {
        self.deck = deck
        deck.metal.onLaunchDisplay = { [weak self] _ in self?.tellPage() }
        deck.metal.onLaunch = { [weak self] in self?.delegate?.deckLaunchPressed() }
        deck.metal.onLaunchPrint = { [weak deck] in deck?.controls.scalePrint = $0 }
    }

    var showsButton: Bool { canLaunch && deck.lastFrame?.knobFace == .button }

    private func hostChanged() {
        guard let frame = deck.lastFrame else { return }
        turn(sameView: true)
        deck.input.update(frame, previous: frame, again: true)
    }

    /// The mount has a new frame. A new view has no picture to move from: it opens with its own face, and no change or
    /// press of the old view goes on in it.
    func frameApplied(previous: HardwareFrame?) {
        let sameView = previous?.context == deck.lastFrame?.context && previous?.viewRevision == deck.lastFrame?.viewRevision
        if !sameView { told = .normal }
        turn(sameView: sameView)
        tellPage()
    }

    private func turn(sameView: Bool) {
        let button = showsButton
        let changes = button != deck.metal.showsLaunchButton
        if changes { deck.dismissKnobHint() }
        if changes || button && !sameView { deck.input.knobFaceChanges() }
        deck.metal.setLaunchButton(button, ready: pictureReady, animated: sameView)
    }

    func press() {
        guard showsButton else { return }
        deck.metal.pressLaunch()
    }

    func clear() {
        told = .normal
        deck.metal.setLaunchButton(false, ready: pictureReady, animated: false)
    }

    func setSuspended(_ suspended: Bool) {
        isSuspended = suspended
        tellPage()
    }

    private func tellPage() {
        let display = deck.metal.launchDisplay
        guard !isSuspended, let frame = deck.lastFrame, told != display else { return }
        told = display
        deck.input.describeLaunch()
        deck.onInput?(.init(context: frame.context, viewRevision: frame.viewRevision, event: .launchDisplay(.init(display: display))))
    }
}
