// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import WebKit

/// The host's side of the launch button.
@MainActor protocol DeckLaunchDelegate: AnyObject {
    /// The standing button was pressed. A press during the rise arrives here once it
    /// stands with its picture; a press of the dark button does nothing. The button stays ready, so every press of it
    /// arrives here.
    func deckLaunchPressed()
}

extension DeckLaunchDelegate {
    func deckLaunchPressed() {}
}

/// #4273: decides whether the knob stands as the launch button, and tells the page what its small display shows. The change
/// itself, its light and its clock belong to `TEShellView`.
@MainActor final class DeckLaunch {
    private unowned let deck: NativeDeckMount
    weak var delegate: DeckLaunchDelegate?
    /// The host can launch what the page shows. Without it the knob stays, whatever the page asks for.
    var canLaunch = false { didSet { if canLaunch != oldValue { hostChanged() } } }
    /// The host can prepare a flight. Until then the button stands dark.
    var pictureReady = false { didSet { if pictureReady != oldValue { hostChanged() } } }
    /// The last value the page of this view was told; a new view starts at normal.
    private var told = HardwareLaunchDisplayState.normal
    private var isSuspended = false
    private(set) var controller: ModelsLaunchController?
    private(set) var flight: ModelsFlight?
    #if MODELPLAN_TEST_ONLY_SPI
    var verificationFlightClock: WKUserScript?
    #endif
    private var preparation: Task<Void, Never>?
    private var flightDisplay: HardwareLaunchDisplayState?
    private weak var hiddenDeck: NativeDeckMount?
    private weak var shadow: TEOuterShadowPanel?
    private var originalAlpha: CGFloat = 1

    var display: HardwareLaunchDisplayState { flightDisplay ?? deck.metal.launchDisplay }

    init(deck: NativeDeckMount) {
        self.deck = deck
        deck.metal.onLaunchDisplay = { [weak self] _ in self?.tellPage() }
        deck.metal.onLaunch = { [weak self] in self?.pressed() }
        deck.metal.onLaunchPrint = { [weak deck] in deck?.controls.scalePrint = $0 }
    }

    deinit { MainActor.assumeIsolated { disposeFlight() } }

    var showsButton: Bool { canLaunch && deck.lastFrame?.knobFace == .button }

    func enableFlight() {
        guard controller == nil else { return }
        let controller = ModelsLaunchController()
        self.controller = controller
        controller.onSkip = { [weak self] in self?.flight?.skip() }
        controller.onReturn = { [weak self] in self?.returnToDeck() }
        controller.onClosed = { [weak self] _ in
            guard let self else { return }
            disposeFlight()
            show(nil)
        }
        canLaunch = true
        pictureReady = true
    }

    private func pressed() {
        guard let controller else { delegate?.deckLaunchPressed(); return }
        guard showsButton, !isSuspended else { return }
        if controller.state != .idle { controller.press(.click); return }
        guard let window = deck.window, let web = deck.lcd.subviews.first as? WKWebView else { return }
        let flight = ModelsFlight(frame: .zero)
        guard controller.start(on: window, content: flight, with: .click) else { return }
        self.flight = flight
        flight.onCount = { [weak self] in self?.count($0) }
        flight.onSettled = { [weak self] in self?.settle() }
        flight.onBack = { [weak self] in self?.returnToDeck() }
        flight.onReturned = { [weak self] in self?.controller?.finishReturn() }
        flight.onCancel = { [weak self] in self?.controller?.close(.cancelled) }
        flight.onFailure = { [weak self] in self?.endFlight() }
        controller.overlay?.picture.cancelLoading = { [weak controller] in controller?.close(.cancelled) }
        show(.preparing)
        guard self.flight === flight else { return }
        preparation = Task { @MainActor [weak self, weak flight, weak web] in
            guard let self, let flight, self.flight === flight else { return }
            guard let web else { endFlight(); return }
            do {
                try await flight.prepare(deck: deck, web: web)
                guard !Task.isCancelled, self.flight === flight else { return }
                preparation = nil
                controller.overlay?.picture.cancelLoading = nil
                flight.ignite()
            } catch {
                if self.flight === flight { endFlight() }
            }
        }
    }

    private func count(_ seconds: Int) {
        guard let controller, controller.state == .count else { return }
        switch seconds {
        case 3:
            if !deck.presentation.reduceMotion { hideDeck() }
            show(.three)
        case 2: show(.two)
        case 1: show(.one)
        case 0:
            controller.ignite()
            show(deck.presentation.reduceMotion ? .back : .skip)
        default: break
        }
    }

    private func settle() {
        guard let controller, controller.state == .launched else { return }
        controller.settle()
        if deck.presentation.reduceMotion { hideDeck() }
        show(.back)
    }

    private func returnToDeck() {
        guard let controller, controller.state == .settled else { return }
        controller.beginReturn()
        if deck.presentation.reduceMotion { restoreDeck() }
        flight?.back()
    }

    // Keep the host window visible so occlusion cannot suspend the Deck's input during the flight.
    private func hideDeck() {
        guard hiddenDeck == nil else { return }
        hiddenDeck = deck
        originalAlpha = deck.alphaValue
        deck.alphaValue = 0
        deck.metal.coveredByFlight = true
        shadow = deck.window?.childWindows?.compactMap { $0 as? TEOuterShadowPanel }.first
        shadow?.alphaValue = 0
    }

    private func restoreDeck() {
        hiddenDeck?.metal.coveredByFlight = false
        hiddenDeck?.alphaValue = originalAlpha
        hiddenDeck = nil
        if let shadow { shadow.alphaValue = shadow.parent?.alphaValue ?? 1 }
        shadow = nil
    }

    private func disposeFlight() {
        preparation?.cancel()
        preparation = nil
        restoreDeck()
        guard let flight else { return }
        self.flight = nil
        flight.onCount = nil
        flight.onSettled = nil
        flight.onBack = nil
        flight.onReturned = nil
        flight.onCancel = nil
        flight.onFailure = nil
        flight.dispose()
    }

    private func show(_ display: HardwareLaunchDisplayState?) {
        flightDisplay = display
        tellPage()
    }

    func escape() -> Bool { controller?.escape() == true }
    func endFlight() { controller?.close(.page) }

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
        if !button || !sameView { endFlight() }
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
        endFlight()
        told = .normal
        deck.metal.setLaunchButton(false, ready: pictureReady, animated: false)
    }

    func setSuspended(_ suspended: Bool) {
        isSuspended = suspended
        if suspended { endFlight() }
        tellPage()
    }

    private func tellPage() {
        let display = self.display
        guard !isSuspended, let frame = deck.lastFrame, told != display else { return }
        told = display
        deck.input.describeLaunch()
        deck.onInput?(.init(context: frame.context, viewRevision: frame.viewRevision, event: .launchDisplay(.init(display: display))))
    }
}
