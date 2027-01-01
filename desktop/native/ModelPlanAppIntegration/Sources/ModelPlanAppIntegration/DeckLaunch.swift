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
    /// The host has the 3D picture. Until then the button stands dark.
    var pictureReady = false { didSet { if pictureReady != oldValue { hostChanged() } } }
    /// The last value the page of this view was told; a new view starts at normal.
    private var told = HardwareLaunchDisplayState.normal
    private var isSuspended = false
    private let clock: TEControlClock
    private(set) var controller: ModelsLaunchController?
    private var flight: ModelsFlight?
    private var flightDisplay: HardwareLaunchDisplayState?
    private var started = 0.0
    private var progress: CGFloat = 0
    private var returnFrom: CGFloat = 1
    private var capture: Task<Void, Never>?
    var display: HardwareLaunchDisplayState { flightDisplay ?? deck.metal.launchDisplay }

    init(deck: NativeDeckMount, clock: TEControlClock) {
        self.deck = deck
        self.clock = clock
        deck.metal.onLaunchDisplay = { [weak self] _ in self?.tellPage() }
        deck.metal.onLaunch = { [weak self] in self?.pressed() }
        deck.metal.onLaunchPrint = { [weak deck] in deck?.controls.scalePrint = $0 }
    }

    var showsButton: Bool { canLaunch && deck.lastFrame?.knobFace == .button }

    func enableFlight() {
        let controller = ModelsLaunchController(clock: clock)
        self.controller = controller
        controller.onCount = { [weak self] seconds in
            self?.show(seconds == 3 ? .three : seconds == 2 ? .two : .one)
        }
        controller.onIgnite = { [weak self] in
            guard let self, let flight, flight.ready else { self?.endFlight(); return }
            started = clock.nowMs
            progress = 0
            show(deck.presentation.reduceMotion ? .back : .skip)
            animate()
        }
        controller.onFrame = { [weak self] in self?.animate() }
        controller.onSkip = { [weak self] in
            guard let self else { return }
            if deck.presentation.reduceMotion { beginReturn() } else { settle() }
        }
        controller.onReturn = { [weak self] in self?.flight?.goBack() }
        controller.onEscape = { [weak self] in
            guard let self else { return }
            switch self.controller?.state {
            case .settled: flight?.goBack()
            case .launched: beginReturn()
            default: self.controller?.close(.escape)
            }
        }
        controller.onClosed = { [weak self] _ in
            guard let self else { return }
            capture?.cancel()
            capture = nil
            flight = nil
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
        flight.configure(english: deck.presentation.locale == .en, dark: deck.presentation.skin == .teBlack)
        flight.onReturn = { [weak self] in self?.beginReturn() }
        guard controller.start(on: window, content: flight, target: .zero, with: .click) else { return }
        self.flight = flight
        capture = Task { @MainActor [weak self, weak web] in
            let ready: Bool
            if let web { ready = await flight.capture(web) } else { ready = false }
            guard let self, self.flight === flight, !Task.isCancelled else { return }
            if !ready { endFlight() }
        }
    }

    private func animate() {
        guard let controller, let flight else { return }
        let returning = controller.state == .returning
        guard returning || controller.state == .launched else { return }
        let reduced = deck.presentation.reduceMotion
        let duration = reduced ? 150.0 : returning ? 700.0 : 1400.0
        let elapsed = CGFloat(min(1, max(0, (clock.nowMs - started) / duration)))
        progress = returning ? returnFrom * (1 - elapsed) : elapsed
        if elapsed >= 1 {
            if returning { controller.finishReturn() } else { settle() }
            return
        }
        flight.present(progress, reduced: reduced)
    }

    private func beginReturn() {
        guard let controller else { return }
        controller.beginReturn()
        controller.overlay?.stopGestures()
        flight?.setSettled(false)
        returnFrom = progress
        started = clock.nowMs
        show(.back)
    }

    private func settle() {
        guard let controller, let flight else { return }
        controller.settle()
        progress = 1
        flight.present(progress, reduced: deck.presentation.reduceMotion)
        flight.setSettled(true)
        controller.overlay?.receiveGestures(for: flight)
        show(.back)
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
