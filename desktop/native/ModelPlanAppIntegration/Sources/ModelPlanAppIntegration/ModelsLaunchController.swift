// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell

/// A pointer sends `down` and `up`; a key or an accessibility press sends one `click`.
enum ModelsLaunchPress { case down, up, click, cancel }

struct ModelsLaunchDisplay: Equatable {
    var id: CGDirectDisplayID
    var frame: NSRect

    init(id: CGDirectDisplayID, frame: NSRect) { self.id = id; self.frame = frame }
    @MainActor init?(_ screen: NSScreen?) {
        guard let screen,
              let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        else { return nil }
        self.init(id: number.uint32Value, frame: screen.frame)
    }
}

/// The Models launch from the first press to the last window: it counts down from three, ignites, and ends in `close`,
/// whatever ends it. Every input checks the state first, so inputs may arrive in any order.
/// The caller passes on key presses the Deck received; nothing here watches the keyboard.
@MainActor final class ModelsLaunchController: NSObject {
    enum State { case idle, count, launched, settled, returning }
    enum Ending {
        case cancelled, returned, escape, page
        case deckClosed, deckMoved, displayChanged
        case sleep, screensAsleep, sessionResigned, screenLocked
    }

    static let screenIsLocked = Notification.Name("com.apple.screenIsLocked")
    private static let seconds = 3
    private static let holdMs = 1000.0

    /// 3, 2, 1; zero is `onIgnite`.
    var onCount: ((Int) -> Void)?
    var onIgnite: (() -> Void)?
    var onSkip: (() -> Void)?
    var onReturn: (() -> Void)?
    /// Once per launch, when the windows and observers are gone. A new launch may start from here.
    var onClosed: ((Ending) -> Void)?
    /// Each display refresh while the overlay is up, for the content to draw.
    var onFrame: (() -> Void)?

    private(set) var state = State.idle
    private(set) var overlay: ModelsLaunchOverlay?
    private weak var deck: NSWindow?
    private var display: ModelsLaunchDisplay?
    /// The full-screen flight sends its own countdown beats. Only a separate target uses this clock.
    private var startMs: Double?
    private var shown = 0
    /// The press that started the count is still down.
    private var held = false

    private let clock: any TEControlClock
    private let workspace: NotificationCenter
    private let locks: NotificationCenter
    private let windows: NotificationCenter
    private let displays: @MainActor () -> [ModelsLaunchDisplay]
    private let displayOf: @MainActor (NSWindow) -> ModelsLaunchDisplay?
    private let hasKeyboard: @MainActor (NSWindow) -> Bool

    init(clock: any TEControlClock = TESystemClock(),
         workspace: NotificationCenter = NSWorkspace.shared.notificationCenter,
         locks: NotificationCenter = DistributedNotificationCenter.default(),
         windows: NotificationCenter = .default,
         displays: @escaping @MainActor () -> [ModelsLaunchDisplay] = { NSScreen.screens.compactMap { ModelsLaunchDisplay($0) } },
         displayOf: @escaping @MainActor (NSWindow) -> ModelsLaunchDisplay? = { ModelsLaunchDisplay($0.screen) },
         hasKeyboard: @escaping @MainActor (NSWindow) -> Bool = { $0.isKeyWindow }) {
        self.clock = clock
        self.workspace = workspace
        self.locks = locks
        self.windows = windows
        self.displays = displays
        self.displayOf = displayOf
        self.hasKeyboard = hasKeyboard
        super.init()
    }

    deinit { MainActor.assumeIsolated { removeAll() } }

    /// Opens over the Deck's display. With a separate hit target the controller counts down.
    /// Without one, the flight handles pointer input and announces ignition itself.
    /// False when a launch is already up or the Deck is not on a display.
    @discardableResult
    func start(on deck: NSWindow, content: NSView, target: NSRect? = nil, with press: ModelsLaunchPress) -> Bool {
        guard state == .idle, press == .down || press == .click, deck.isVisible,
              let display = displayOf(deck), displays().contains(display) else { return false }
        let overlay = ModelsLaunchOverlay(display: display.frame, content: content, target: target) { [weak self] in
            self?.press($0)
        }
        if target != nil { overlay.onFrame = { [weak self] in self?.frame() } }
        self.deck = deck
        self.display = display
        self.overlay = overlay
        startMs = target == nil ? nil : clock.nowMs
        shown = Self.seconds
        held = press == .down
        state = .count
        observe(deck)
        overlay.show()
        if startMs != nil { onCount?(shown) }
        return true
    }

    /// During the count: a tap's release lets it run and the next press cancels; a press held for a second cancels on
    /// release and launches when held to the end. During the flight a press asks to skip.
    func press(_ event: ModelsLaunchPress) {
        switch state {
        case .count:
            if event == .cancel { close(.cancelled); return }
            guard let startMs else {
                if event == .down || event == .click { close(.cancelled) }
                return
            }
            let ms = clock.nowMs - startMs
            // The three seconds are over although no refresh has said so yet: too late to cancel.
            if ms >= Double(Self.seconds) * 1000 { ignite(); return }
            if held {
                guard event == .up else { return }
                if ms >= Self.holdMs { close(.cancelled) } else { held = false }
            } else if event == .down || event == .click {
                close(.cancelled)
            }
        case .launched:
            if event == .down || event == .click { onSkip?() }
        case .settled:
            if event == .down || event == .click { onReturn?() }
        case .idle, .returning:
            break
        }
    }

    func tick() {
        guard state == .count, let startMs else { return }
        let left = Self.seconds - Int((clock.nowMs - startMs) / 1000)
        if left <= 0 { ignite(); return }
        guard left < shown else { return }
        shown = left
        onCount?(left)
    }

    /// The flight has arrived, on its own or after a skip.
    func settle() { if state == .launched { state = .settled } }
    /// The rockets fly back, also out of a flight that has not arrived.
    func beginReturn() { if state == .launched || state == .settled { state = .returning } }
    func finishReturn() { if state == .returning { close(.returned) } }

    /// An Escape the Deck received. At rest, ask the flight for its return. Otherwise close at once.
    func escape() -> Bool {
        guard state != .idle, let deck, hasKeyboard(deck) else { return false }
        if state == .settled, let onReturn { onReturn() }
        else { close(.escape) }
        return true
    }

    /// The one way out of every state.
    func close(_ ending: Ending) {
        guard state != .idle else { return }
        state = .idle
        removeAll()
        onClosed?(ending)
    }

    private func removeAll() {
        for center in [workspace, locks, windows] { center.removeObserver(self) }
        overlay?.close()
        overlay = nil
        deck = nil
        display = nil
    }

    func ignite() {
        guard state == .count else { return }
        state = .launched
        onIgnite?()
    }

    private func frame() {
        // Ordering out a Deck that was already covered posts no notification.
        guard let deck, deck.isVisible else { close(.deckClosed); return }
        tick()
        if state != .idle { onFrame?() }
    }

    private func observe(_ deck: NSWindow) {
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                     NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(self, selector: #selector(systemLeft(_:)), name: name, object: nil)
        }
        if let distributed = locks as? DistributedNotificationCenter {
            // By default a distributed notification waits until the app is active, which it need not be here.
            distributed.addObserver(self, selector: #selector(systemLeft(_:)), name: Self.screenIsLocked, object: nil,
                                    suspensionBehavior: .deliverImmediately)
        } else {
            locks.addObserver(self, selector: #selector(systemLeft(_:)), name: Self.screenIsLocked, object: nil)
        }
        windows.addObserver(self, selector: #selector(deckWillClose(_:)), name: NSWindow.willCloseNotification, object: deck)
        for name in [NSWindow.didChangeScreenNotification, NSWindow.didChangeOcclusionStateNotification] {
            windows.addObserver(self, selector: #selector(placeChanged(_:)), name: name, object: deck)
        }
        windows.addObserver(self, selector: #selector(placeChanged(_:)),
                            name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    @objc private func systemLeft(_ notification: Notification) {
        switch notification.name {
        case NSWorkspace.willSleepNotification: close(.sleep)
        case NSWorkspace.screensDidSleepNotification: close(.screensAsleep)
        case NSWorkspace.sessionDidResignActiveNotification: close(.sessionResigned)
        default: close(.screenLocked)
        }
    }

    @objc private func deckWillClose(_ notification: Notification) { close(.deckClosed) }

    /// A removed display also moves the Deck, and either notification may come first. A resized one no longer fits.
    @objc private func placeChanged(_ notification: Notification) {
        guard let deck, deck.isVisible else { close(.deckClosed); return }
        guard let display, displays().contains(display) else { close(.displayChanged); return }
        if displayOf(deck)?.id != display.id { close(.deckMoved) }
    }
}
