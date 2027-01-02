// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanWire
import WebKit

/// The printed tier and its lamp form a release target separate from the knob's rim.
struct DeckTierTarget {
    let level: TEEffortLevel
    let bounds: CGRect

    init(level: TEEffortLevel, lamp: CGRect) {
        typealias Print = TEDesignParams.DeckPrint
        let size = (level.code as NSString).size(withAttributes: [
            .font: NSFont.systemFont(ofSize: Print.tierSize, weight: .medium)
        ])
        let label = CGRect(x: lamp.midX + Print.tierDX[level.rawValue] - size.width / 2,
                           y: lamp.midY + Print.tierDY[level.rawValue] - size.height / 2,
                           width: size.width, height: size.height)
        let pad = TEDesignParams.KnobAddendum.Values.hitPadPt
        self.level = level
        bounds = lamp.union(label).insetBy(dx: -pad, dy: -pad)
    }

    func contains(_ point: CGPoint, center: CGPoint) -> Bool {
        bounds.contains(point) && hypot(point.x - center.x, point.y - center.y) >= TEDesignParams.KnobAddendum.Values.hitInnerPt
    }
}

@MainActor final class DeckPartView: NSView {
    let part: ShellLayout.Part
    unowned let input: DeckInput
    var enabled = false
    private var tracking: NSTrackingArea?
    private var hintTimer: Timer?
    fileprivate var offersLockHint: Bool { id == "key-next" || id.hasPrefix("key-sub-") }
    var id: String { part.id }
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { input.canUse(self) }
    override var canBecomeKeyView: Bool { input.canUse(self) && !isHiddenOrHasHiddenAncestor }

    init(_ part: ShellLayout.Part, input: DeckInput) {
        self.part = part
        self.input = input
        let r = part.rect
        super.init(frame: CGRect(x: r.x, y: r.y, width: r.w, height: r.h))
        setAccessibilityElement(true)
        setAccessibilityEnabled(false)
        setAccessibilityIdentifier(id)
        setAccessibilityRole(part.kind == .knob ? .incrementor : (part.kind == .slider ? .slider : .button))
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        guard offersLockHint else { return }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        guard offersLockHint, !enabled else { return }
        hintTimer?.invalidate()
        hintTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.input.showLockHint(self)
            }
        }
    }

    override func mouseExited(with event: NSEvent) {
        hintTimer?.invalidate()
        hintTimer = nil
    }

    private func location(_ event: NSEvent) -> CGPoint {
        guard part.kind == .knob else { return convert(event.locationInWindow, from: nil) }
        let deck = input.deck
        let logical = deck.controls.layoutPoint(inParent: deck.convert(event.locationInWindow, from: nil))
        let rect = part.rect
        return CGPoint(x: bounds.midX + logical.x - (rect.x + rect.w / 2),
                       y: bounds.midY + logical.y - (rect.y + rect.h / 2))
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        // The event number says nothing about the press: AppKit's counter is 16 bits wide, so it turns negative on a Mac
        // that has been up for long, and a press made by software can carry 0.
        guard event.type == .leftMouseDown, event.window === window else { return }
        hintTimer?.invalidate()
        hintTimer = nil
        input.begin(self, at: location(event), forceTouch: event.associatedEventsMask.contains(.pressure))
    }
    override func mouseDragged(with event: NSEvent) { input.move(self, to: location(event)) }
    override func mouseUp(with event: NSEvent) { input.end(self, at: location(event)) }
    override func scrollWheel(with event: NSEvent) {
        guard part.kind == .knob, enabled else { super.scrollWheel(with: event); return }
        input.scroll(event)
    }
    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        input.focus(id)
        return true
    }
    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        input.lostFocus(self)
        return true
    }
    override func cancelOperation(_ sender: Any?) { input.cancel(.lostCapture) }
    override func accessibilityPerformPress() -> Bool { input.activate(self) }
    override func accessibilityPerformIncrement() -> Bool { input.step(self, forward: true) }
    override func accessibilityPerformDecrement() -> Bool { input.step(self, forward: false) }
}

extension HardwareFrame {
    private func level(at index: Int?, printed: HardwareTier?) -> TEEffortLevel? {
        if let index, let stops = knobLadder?.stops, stops.indices.contains(index) {
            return stops[index].level(at: index)
        }
        return printed.flatMap { TEEffortLevel(code: $0.rawValue) }
    }

    var currentLevel: TEEffortLevel? { level(at: knobLadder?.currentIndex, printed: currentTier) }
    var previewLevel: TEEffortLevel? { level(at: knobLadder?.previewIndex, printed: previewTier) }
}

private extension HardwareKnobStop {
    func level(at index: Int) -> TEEffortLevel? {
        if let tier { return TEEffortLevel(code: tier.rawValue) }
        return .unmarked(index: index, label: label ?? "", angle: angle)
    }
}

@MainActor final class DeckInput {
    unowned let deck: NativeDeckMount
    let clock: TEControlClock
    private let feedback: TEFeedbackCenter
    var hapticsEnabled: () -> Bool = { false }
    private var forceTouchSequence = false
    private var tapeContact = false
    private static let params: TEControlParameters = {
        typealias K = TEDesignParams.KnobAddendum.Values
        typealias L = TEDesignParams.Tok26.Slider
        var value = TEControlParameters.d26
        value.press.minHoldFromDownMs = TEDesignParams.Tok26.Press.minHoldFromDown
        value.knob.degreesPerLevel = K.detentDeg
        value.knob.capPtPerLevel = K.centreDragPtPerDetent
        value.knob.rimInnerRadiusPt = K.grabInnerPt
        value.knob.rimOuterRadiusPt = K.grabOuterPt
        value.knob.changeAt = K.changeAtDetents
        value.knob.backAt = K.backAtDetents
        value.knob.dragStartPt = K.dragStartPt
        value.knob.centreFreezeRadiusPt = K.centreFreezePt
        value.knob.centreResumeRadiusPt = K.centreResumePt
        value.knob.scrollFirstPt = K.wheelFirstPt
        value.knob.scrollNextPt = K.wheelNextPt
        value.knob.scrollGapMs = K.wheelGapMs
        value.knob.scrollNoisePt = K.wheelNoisePt
        value.knob.scrollIdleMs = K.wheelIdleMs
        value.knob.keyRepeatMinMs = K.keyRepeatMinMs
        value.knob.abHoldMs = K.abHoldMs
        value.knob.hapticMergeMs = K.hapticMergeMs
        value.knob.settleMs = K.snapMs
        value.knob.settleSnapDegrees = K.snapDirectDeg
        value.knob.endStopMs = K.stopMs
        value.knob.endStopPushDegrees = K.stopOutDeg
        value.knob.endStopKickDegrees = K.stopBackoffDeg
        value.lever.changeAt = L.change
        value.lever.backAt = L.back
        value.lever.dragStartPt = L.dragPx
        value.lever.adjacentMs = L.adj
        value.lever.shortMs = L.short
        value.lever.twoMs = L.two
        value.lever.seatPt = L.seatPx
        return value
    }()
    private func makeKeys(params: TEControlParameters.Press) -> TEPressMachine {
        let machine = TEPressMachine(params: params, clock: clock)
        machine.onRelease = { [weak feedback] id in feedback?.pressReleased(id) }
        return machine
    }
    lazy var keys = makeKeys(params: Self.params.press)
    lazy var knob = TEKnobMachine(real: .high, params: Self.params, clock: clock)
    lazy var lever = TELeverMachine(selected: 0, params: Self.params.lever, clock: clock)
    var parts: [String: DeckPartView] = [:]
    private var order: [String] = []
    private var focused: String?
    // A frame can move the responder into the LCD while the native controls are locked.
    private var beforeOverlay: String?
    private var beforeSuspend: String?
    // Frames still arrive during a close fade; subsequent repaints need not repeat their directive.
    private var suspendedFocus: HardwareFocus?
    // AppKit can assign a first responder when a panel opens. Keep that focus for
    // routing and accessibility, but wait for navigation before drawing its ring.
    private enum FocusMode { case opening, keyboard, pointer }
    private var focusMode = FocusMode.opening
    var fullKeyboardAccess: () -> Bool = { NSApp?.isFullKeyboardAccessEnabled == true }
    private var held: DeckPartView?
    private var gen = 0
    private var mode: TEKnobDragMode?
    private var heldTier: TEEffortLevel?
    private let targets: [DeckTierTarget]

    private func printedTier(at point: CGPoint) -> TEEffortLevel? {
        guard !deck.launch.showsButton, let knob = parts["knob"] else { return nil }
        let rect = knob.part.rect
        let center = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
        return targets.first(where: { $0.contains(point, center: center) })?.level
    }
    func tier(at point: CGPoint) -> TEEffortLevel? {
        printedTier(at: point).flatMap { knob.offered.contains($0) ? $0 : nil }
    }
    /// A printed tier the model lacks. It releases nothing: a press or hover only says why.
    func missingTier(at point: CGPoint) -> TEEffortLevel? {
        printedTier(at: point).flatMap { knob.offered.contains($0) ? nil : $0 }
    }
    private var hoveredMissingTier: TEEffortLevel?
    private var tierHintTimer: Timer?
    /// A hover waits as long as it does on a locked key. Nil ends it.
    func hoverTier(at point: CGPoint?) {
        let level = point.flatMap { missingTier(at: $0) }
        guard level != hoveredMissingTier else { return }
        hoveredMissingTier = level
        tierHintTimer?.invalidate()
        tierHintTimer = nil
        guard let level else { return }
        // AppKit can still be tracking the pointer after a press. Use the same run-loop modes as the controls.
        let timer = Timer(timeInterval: 0.35, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.showLockHint(missing: level) }
        }
        tierHintTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }
    private var suspended = false
    private var hasSheet: Bool { deck.window?.hasDeckInputSheet == true }
    private var inputLock: HardwareInputLock? {
        guard let frame = deck.lastFrame else { return nil }
        return frame.inputLock ?? frame.tour.map { tour in
            .init(reason: tour.lockReason, allowedParts: parts.keys.filter { !tour.lockedParts.contains($0) }.sorted())
        }
    }
    var ownsDeckInput: Bool { hasSheet || inputLock != nil }

    func canUse(_ view: DeckPartView) -> Bool {
        !suspended && !hasSheet && view.enabled && deck.lastFrame != nil
    }

    func setSuspended(_ value: Bool) {
        guard suspended != value else { return }
        suspended = value
        if value {
            beforeSuspend = focused
            tapeContact = false
            // Only termination messages may leave during teardown. Keep the picture for the fade.
            cancel(.lostCapture)
            timer?.invalidate()
            timer = nil
            focusMode = .opening
            for view in parts.values {
                view.enabled = false
                view.setAccessibilityEnabled(false)
            }
            #if DEBUG && !MODELPLAN_E2E_JOURNEY
            tuningPanel?.close()
            #endif
            keys = makeKeys(params: keys.params)
            endTimedPreview(enabled: false)
            lever = TELeverMachine(selected: deck.lastFrame?.sliderPosition ?? lever.selected,
                                   params: lever.params, clock: clock)
            if let frame = deck.lastFrame { deck.paint(frame) }
        } else if let frame = deck.lastFrame {
            update(frame, previous: nil, resuming: true)
            beforeSuspend = nil
            suspendedFocus = nil
        }
    }

    /// #4295: a preview resting on the current tier ends by the knob's clock, which only the shell has. Whatever stops that
    /// clock early ends the preview in the page too. A preview of another tier has no clock and stays with the page.
    /// No gesture may be held here: call `cancel` first.
    private func endTimedPreview(enabled: Bool) {
        let timed = knob.previewActive && knob.shown == knob.real
        _ = knob.resetSubject(real: knob.real, enabled: enabled, offered: knob.offered)
        if timed { send(.knobPreviewExit(.init(partId: "knob"))) }
    }

    /// Sleep and a change of the display leave the Deck running, but not a comparison that was about to end.
    private func endRestingPreview() {
        guard !suspended, held == nil, !knob.holdingSpace, knob.previewActive, knob.shown == knob.real else { return }
        endTimedPreview(enabled: knob.enabled)
        refresh()
    }

    #if DEBUG && !MODELPLAN_E2E_JOURNEY
    private var tuningPanel: ModelPlanTEFeelTuningPanel?

    var feelTuningDefaults: TEFeelTuningValues {
        .init(controls: Self.params, feedback: TEFeedbackParameters())
    }

    func applyFeelTuning(_ values: TEFeelTuningValues, previewSound: Bool) {
        keys.params = values.controls.press
        knob.params = values.controls
        lever.params = values.controls.lever
        feedback.params.hapticCoalesceMs = values.feedback.hapticCoalesceMs
        feedback.params.releaseConflictMs = values.feedback.releaseConflictMs
        feedback.params.startBudgetMs = values.feedback.startBudgetMs
        feedback.debugPreviewsSound = previewSound
        refresh()
    }
    #endif

    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var sleepObserver: NSObjectProtocol?
    private var wakeObserver: NSObjectProtocol?

    private var page: WKWebView? { deck.lcd.subviews.first as? WKWebView }

    init(deck: NativeDeckMount, clock: TEControlClock = TESystemClock(),
         haptics: TEHapticPerforming = TEAppKitHaptics(), sound: TESoundPlaying = TEBundledSoundPlayer()) {
        self.deck = deck
        self.clock = clock
        feedback = TEFeedbackCenter(haptics: haptics, sound: sound, clock: clock)
        feedback.soundEnabled = deck.controls.presentation?.teKeySounds == true
        targets = deck.surface.parts.compactMap { part in
            guard part.lampStyle == .tier,
                  let level = TEEffortLevel(code: part.id.dropFirst("tier-lamp-".count).uppercased()) else { return nil }
            let r = part.rect
            return DeckTierTarget(level: level, lamp: CGRect(x: r.x, y: r.y, width: r.w, height: r.h))
        }
        for part in deck.surface.parts.filter({ $0.focusIndex != nil }).sorted(by: { $0.focusIndex! < $1.focusIndex! }) {
            order.append(part.id)
            if part.kind == .lcd { continue }
            let view = DeckPartView(part, input: self)
            if part.kind == .knob {
                // The knob is the responder for the cap and the printed tiers. Its
                // AppKit frame must contain both, even at a reduced Deck size.
                view.frame = targets.reduce(view.frame) { $0.union($1.bounds) }
            }
            parts[part.id] = view
            deck.controls.addSubview(view)
        }
    }
    deinit {
        timer?.invalidate()
        if let sleepObserver { NSWorkspace.shared.notificationCenter.removeObserver(sleepObserver) }
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
        for token in observers { NotificationCenter.default.removeObserver(token) }
    }

    func setKeySounds(_ enabled: Bool) { feedback.soundEnabled = enabled }

    private func send(_ event: HardwareInputEvent) {
        guard let frame = deck.lastFrame else { return }
        deck.onInput?(.init(context: frame.context, viewRevision: frame.viewRevision, event: event))
    }
    private func key(_ id: String) -> TEPressControl {
        // The launch button counts on release, so a press can still slide off it.
        if id == "knob" { return .init(id: id, kind: .knob, activation: .onRelease) }
        let kind: TEPressKind = id.hasPrefix("key-sub-") ? .dark :
            (id.hasPrefix("key-page-") ? .light : (id.hasPrefix("key-model-") ? .model : .grey))
        return .init(id: id, kind: kind, activation: id == "key-close" ? .onRelease : .onPress)
    }
    /// The knob part answers as a plain button while it is the launch button (#4273).
    private func kind(_ view: DeckPartView) -> ShellLayout.Kind {
        view.part.kind == .knob && deck.launch.showsButton ? .key : view.part.kind
    }
    /// A press or a turn belongs to the face it began on.
    func knobFaceChanges() {
        hoverTier(at: nil)
        if held?.part.kind == .knob || knob.holdingSpace { cancel(.controlDisabled) }
    }
    func describeLaunch() {
        guard deck.launch.showsButton, let view = parts["knob"] else { return }
        let lang: TEControlStrings.Language = deck.controls.presentation?.locale == .en ? .en : .zh
        view.setAccessibilityLabel(TEControlStrings.launchLabel(lang))
        view.setAccessibilityValue(TEControlStrings.launchValue(deck.metal.launchDisplay, lang))
    }
    private func activated(_ view: DeckPartView, pointerGen: Int) {
        if kind(view) == .key, view.part.kind == .knob { deck.launch.press() }
        else { send(.commit(.init(partId: view.id, pointerGen: pointerGen))) }
    }
    private func turn(_ batch: [TEKnobEvent], _ cause: TEKnobInputs.Cause = .step) {
        for event in TEKnobInputs.events(for: batch, cause: cause) { send(event) }
    }
    private func shift(_ batch: [TELeverEvent]) {
        for event in batch {
            switch event {
            case .select(let index): send(.slider(.init(partId: "range-lever", phase: .committed, position: index)))
            case .detentCrossed(let index): send(.slider(.init(partId: "range-lever", phase: .detentCrossed, position: index)))
            default: break
            }
        }
    }

    func clear() {
        hoverTier(at: nil)
        tapeContact = false
        cancel(.formChanged)
        timer?.invalidate()
        timer = nil
        if deck.window?.firstResponder is DeckPartView { deck.window?.makeFirstResponder(nil) }
        focused = nil
        beforeOverlay = nil
        beforeSuspend = nil
        suspendedFocus = nil
        focusMode = .opening
        for view in parts.values {
            view.enabled = false
            view.setAccessibilityEnabled(false)
            view.setAccessibilityLabel(nil)
            view.setAccessibilityValue(nil)
            view.setAccessibilityHelp(nil)
        }
        deck.lcd.setAccessibilityLabel(nil)
    }

    func update(_ frame: HardwareFrame, previous: HardwareFrame?, resuming: Bool = false,
                again: Bool = false) {
        guard !suspended else {
            if let directive = frame.focus { suspendedFocus = directive }
            return
        }
        let lang: TEControlStrings.Language = deck.controls.presentation?.locale == .en ? .en : .zh
        let disabled = Set(frame.disabled.map(\.partId))
        let tourLocked = Set(frame.tour?.lockedParts ?? [])
        let lock = inputLock
        if lock != nil, previous?.inputLock == nil, previous?.tour == nil, beforeOverlay == nil {
            beforeOverlay = resuming ? beforeSuspend : focused
        }

        if lock != nil && (previous?.inputLock != frame.inputLock || previous?.tour?.lockReason != frame.tour?.lockReason) {
            cancel(.controlDisabled)
        }
        // `reduceMotion` is already the effective value; `teMotionOff` means the user chose motion (#2608).
        let reduce = deck.controls.presentation?.reduceMotion == true
        knob.reduceMotion = reduce
        lever.reduceMotion = reduce
        let offered = frame.knobLadder?.stops.enumerated().compactMap { $0.element.level(at: $0.offset) }
            ?? TEEffortLevel.allCases.filter { !disabled.contains("knob-tier-" + $0.code.lowercased()) }
        let current = frame.currentLevel
        let recommended = frame.recommendedTier.flatMap { TEEffortLevel(code: $0.rawValue) }.flatMap { offered.contains($0) ? $0 : nil }
        let fallback = frame.fallbackTier.flatMap { TEEffortLevel(code: $0.rawValue) }.flatMap { offered.contains($0) ? $0 : nil }
        let real = current ?? recommended ?? fallback ?? (offered.contains(.high) ? .high : offered.first ?? .high)
        let sameView = previous?.context == frame.context && previous?.viewRevision == frame.viewRevision
        let sameSubject = sameView && previous?.currentLevel == current
            && previous?.recommendedTier == frame.recommendedTier && previous?.fallbackTier == frame.fallbackTier
        let launches = deck.launch.showsButton
        let available = !launches && !tourLocked.contains("knob") && !disabled.contains("knob") && offered.contains(real)
        let enabled = available && (lock == nil || lock?.allowedParts?.contains("knob") == true)
        if sameView, let held, let previous {
            let old = previous.legends?.first { $0.partId == held.id }
            let new = frame.legends?.first { $0.partId == held.id }
            if frame.legends != nil && old != new { cancel(.formChanged, reason: .objectChanged) }
        }
        if !launches, held?.part.kind == .knob, !sameSubject || real != knob.real || !enabled || offered != knob.offered {
            cancel(.controlDisabled)
        }
        let preview = frame.previewLevel
        let sameKnob = sameSubject && real == knob.real && offered == knob.offered
        if sameKnob, enabled, previous?.inputLock != nil, lock == nil {
            knob.unlockPreview(ifShowing: preview)
        }
        if !sameKnob || enabled != knob.enabled {
            // A frame rebuild suppresses the machine's previewEnded. Only a resting comparison
            // still on this tier needs an exit, even if the overlay has locked the knob.
            let endsRest = sameView && preview == real && real == knob.real && knob.previewActive
                && knob.shown == real && held?.part.kind != .knob && !knob.holdingSpace
            turn(knob.resetSubject(real: real, enabled: enabled, offered: offered), .frame)
            if endsRest { send(.knobPreviewExit(.init(partId: "knob"))) }
        }
        if !launches, !knob.comparing, !knob.dragging, knob.shown != (preview ?? real),
           knob.holdingSpace || held?.part.kind == .knob {
            cancel(.formChanged, reason: .objectChanged)
        }
        knob.reconcile(preview: preview, showWhileLocked: available && frame.inputLock != nil)
        if let index = frame.sliderPosition, !lever.isDragging, lever.selected != index { lever.setSelected(index) }
        if let held, tourLocked.contains(held.id) || disabled.contains(held.id) && kind(held) == held.part.kind { cancel(.controlDisabled) }
        for (id, view) in parts {
            let legend = deck.controls.legends.first { $0.partId == id }
            let launcher = launches && view.part.kind == .knob
            let reason = (tourLocked.contains(id) ? frame.tour?.lockReason : nil)
                ?? (lock?.allowedParts?.contains(id) == true ? nil : lock?.reason)
                ?? (launcher ? nil : frame.disabled.first { $0.partId == id }?.reason)
            view.enabled = reason == nil && (view.part.kind != .knob || launcher || enabled)
            view.setAccessibilityEnabled(canUse(view))

            view.setAccessibilityHelp(reason)
            switch view.part.kind {
            case .knob where launcher:
                view.setAccessibilityRole(.button)
                describeLaunch()
            case .knob:
                view.setAccessibilityRole(.incrementor)
                view.setAccessibilityLabel(TEControlStrings.knobLabel(lang))
                view.setAccessibilityValue(TEControlStrings.knobValue(shown: knob.shown, real: real, enabled: enabled, lang,
                                                                      currentKnown: current != nil, recommended: recommended))
            case .slider:
                view.setAccessibilityLabel(TEControlStrings.leverLabel(lang))
                view.setAccessibilityValue(TEControlStrings.leverValue(lever.selected, lang))
            default:
                let brand = id.hasPrefix("key-sub-") ? legend?.icon : nil
                let joinedLegend = legend?.text?.replacingOccurrences(of: "-\n", with: "-")
                let modelName = id.hasPrefix("key-model-") ? joinedLegend?.replacingOccurrences(of: "\n", with: " ") : nil
                var name = [modelName ?? legend?.text, brand, legend?.detail].compactMap { $0 }.joined(separator: " ")
                if name.isEmpty, id.hasPrefix("key-model-"), let index = Int(id.dropFirst("key-model-".count)) {
                    let section = deck.controls.legends.first { $0.partId == "key-page-models" }?.text
                    name = [section, String(index)].compactMap { $0 }.joined(separator: " ")
                }
                if name.isEmpty, id == "key-model-more" { name = TEControlStrings.moreModelsLabel(lang) }
                view.setAccessibilityLabel(name)
                if id.hasPrefix("key-model-") {
                    view.toolTip = modelName
                } else if id == "key-alert" {
                    let quiet = frame.lamps.contains { $0.partId == "key-alert-lamp" && $0.state == .off }
                    view.toolTip = quiet && view.enabled
                        ? WireCatalogue.sentence("alerts.none", locale: lang == .en ? "en" : "zh-CN") : nil
                }
                view.setAccessibilityValue(frame.lamps.contains { $0.partId == id + "-lamp" && $0.state == .orange } ? 1 : 0)
            }
        }
        deck.lcd.setAccessibilityLabel(frame.a11ySummary)
        // A late LCD directive must never take focus from an attached sheet.
        guard !hasSheet else { refresh(); return }
        let overlayReturn = lock == nil ? beforeOverlay : nil
        if lock == nil { beforeOverlay = nil }
        // A frame that is only read again has had its directive.
        switch resuming ? suspendedFocus : again ? nil : frame.focus {
        case .focusExit(let exit):
            focusMode = .keyboard
            advance(from: exit.partId, backwards: exit.direction == .prev)
        case .focusRequest(let request): choose(request.partId)
        case nil:
            if lock != nil, focused != "lcd-main" || resuming { choose("lcd-main") }
            else if let target = overlayReturn ?? (resuming ? beforeSuspend : nil) { choose(target) }
            else if let view = deck.window?.firstResponder as? DeckPartView, !view.enabled {
                advance(from: view.id, backwards: false)
            }
        }
        refresh()
    }

    func lostFocus(_ view: DeckPartView) {
        if focused == view.id { focused = nil }
        if held != nil || knob.holdingSpace { cancel(.lostCapture) }
    }

    func focus(_ id: String?) {
        guard !suspended else { return }
        if let held, held.id != id { cancel(.lostCapture) }
        focused = id
        send(.focusChanged(.init(partId: id)))
        refresh()
    }

    private func choose(_ id: String) {
        guard let window = deck.window else { return }
        if let held, held.id != id { cancel(.lostCapture) }
        if id == "lcd-main", let page {
            if window.makeFirstResponder(page) { focus(id) }
        } else if let view = parts[id], view.enabled {
            if window.firstResponder === view { focus(id) }
            else { window.makeFirstResponder(view) }
        } else { advance(from: id, backwards: false) }
    }

    func advance(from id: String?, backwards: Bool) {
        let stops = order.filter { $0 == "lcd-main" || parts[$0]?.enabled == true }
        guard !stops.isEmpty else { return }
        let current = id.flatMap { order.firstIndex(of: $0) } ?? (backwards ? 0 : -1)
        for offset in 1...order.count {
            let next = order[(current + (backwards ? -offset : offset) + order.count) % order.count]
            if stops.contains(next) { choose(next); return }
        }
    }

    private func refresh() {
        guard !suspended, let frame = deck.lastFrame else { return }
        deck.paint(frame)
        // A new gesture can replace a long preview timeout with a short settling animation.
        timer?.invalidate()
        timer = nil
        let deadlines = [keys.nextDeadlineMs, lever.nextDeadlineMs, knob.nextDeadlineMs].compactMap { $0 }
        guard let next = deadlines.min() else { return }
        let tick = 1.0 / Double(max(1, deck.window?.screen?.maximumFramesPerSecond ?? 60))
        let remaining = max(0, next - clock.nowMs) / 1000
        let moving = lever.nextDeadlineMs != nil || remaining <= max(knob.params.knob.settleMs, knob.params.knob.endStopMs) / 1000
        let delay = moving ? min(tick, remaining) : remaining
        let nextTick = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.suspended else { return }
                self.timer = nil
                self.keys.poll()
                self.lever.poll()
                self.turn(self.knob.poll())
                self.refresh()
            }
        }
        timer = nextTick
        RunLoop.main.add(nextTick, forMode: .common)
    }

    var pressed: [String: TEPressKind] {
        var values = [String: TEPressKind]()
        for id in parts.keys where keys.isPressed(id) { values[id] = key(id).kind }
        if knob.capPressed { values["knob"] = .knob }
        return values
    }
    var focusRing: String? {
        switch focusMode {
        case .opening: return fullKeyboardAccess() ? focused : nil
        case .keyboard: return focused
        case .pointer: return nil
        }
    }

    func pointerPressed() {
        deck.dismissKnobHint()
        guard !suspended else { return }
        if held != nil || knob.holdingSpace { cancel(.lostCapture) }
        hideFocusRing()
    }

    private func hideFocusRing() {
        guard focusMode != .pointer else { return }
        focusMode = .pointer
        refresh()
    }

    private func point(_ p: CGPoint, in view: NSView) -> TEPoint {
        TEPoint(p.x - view.bounds.midX, p.y - view.bounds.midY)
    }
    private func tierPoint(_ p: CGPoint, in view: DeckPartView) -> CGPoint {
        let rect = view.part.rect
        return CGPoint(x: rect.x + rect.w / 2 + p.x - view.bounds.midX,
                       y: rect.y + rect.h / 2 + p.y - view.bounds.midY)
    }
    private func outside(_ p: CGPoint, in view: DeckPartView) -> Double {
        // The knob's view also holds the printed tiers; the round button ends at its socket.
        if view.part.kind == .knob { return max(0, point(p, in: view).length - view.part.rect.w / 2) }
        return hypot(max(0, -p.x, p.x - view.bounds.width), max(0, -p.y, p.y - view.bounds.height))
    }
    func showLockHint(_ view: DeckPartView) {
        guard !suspended, !hasSheet, inputLock == nil, view.offersLockHint, !view.enabled,
              let window = view.window, window.isKeyWindow else { return }
        send(.lockedKeyHint(.init(partId: view.id)))
    }
    /// A printed tier is no part: the event names it as the frame's disabled list does.
    func showLockHint(missing level: TEEffortLevel) {
        guard !suspended, !hasSheet, inputLock == nil, let view = parts["knob"], view.enabled,
              !knob.offered.contains(level), let window = view.window, window.isKeyWindow else { return }
        send(.lockedKeyHint(.init(partId: "knob-tier-" + level.code.lowercased())))
    }

    func begin(_ view: DeckPartView, at p: CGPoint, forceTouch: Bool = false) {
        if !view.enabled { showLockHint(view); return }
        guard canUse(view) else { return }
        pointerPressed()
        if view.part.kind == .knob, point(p, in: view).length > Self.params.knob.rimOuterRadiusPt {
            guard kind(view) == .knob else { return }
            let printed = tierPoint(p, in: view)
            guard let level = tier(at: printed) else {
                // The press ends this hover. A later hover on the same tier needs a fresh timer.
                hoverTier(at: nil)
                if let missing = missingTier(at: printed) { showLockHint(missing: missing) }
                return
            }
            gen = deck.nextPointer()
            let batch = knob.labelDown(level, button: .primary, pointerId: gen)
            guard batch.isEmpty else { return }
            held = view
            heldTier = level
            return
        }
        gen = deck.nextPointer()
        forceTouchSequence = forceTouch
        held = view
        switch kind(view) {
        case .knob:
            let frame = deck.lastFrame
            let fallback = frame?.fallbackTier?.rawValue == knob.real.code ? knob.real : nil
            let tier = frame?.previewLevel ?? frame?.currentLevel
                ?? frame?.recommendedTier.flatMap { TEEffortLevel(code: $0.rawValue) } ?? fallback
            let animating = knob.nextDeadlineMs != nil
            turn(knob.pointerDown(at: point(p, in: view), button: .primary, pointerId: gen,
                                  displayedAngle: deck.metal.displayedKnobAngle,
                                  displayedTier: animating ? nil : tier))
        case .slider: shift(lever.pointerDown(x: p.x, trackWidth: view.bounds.width, button: .primary, pointerId: gen))
        default:
            let events = keys.pointerDown(key(view.id), button: .primary, pointerId: gen, at: TEPoint(p.x, p.y))
            feedback.handle(events)
            if events.contains(.activated(view.id)) {
                refresh()
                activated(view, pointerGen: gen)
                return
            }
        }
        refresh()
    }
    func move(_ view: DeckPartView, to p: CGPoint) {
        guard canUse(view), held === view, heldTier == nil else { return }
        switch kind(view) {
        case .knob:
            let events = knob.pointerMove(to: point(p, in: view), pointerId: gen)
            if knob.dragging, let drag = knob.dragMode {
                if forceTouchSequence && hapticsEnabled() { feedback.handle(events) }
                if mode == nil {
                    mode = drag
                    send(.knobDrag(.init(partId: view.id, pointerGen: gen, mode: drag == .rim ? .rim : .capCentre, phase: .began)))
                }
                turn(events, .drag(pointerGen: gen, mode: drag))
            } else { turn(events) }
        case .slider: shift(lever.pointerMove(x: p.x, pointerId: gen))
        default:
            let events = keys.pointerMove(pointerId: gen, to: TEPoint(p.x, p.y), outsideDistance: outside(p, in: view))
            if events.contains(.commitDropped(view.id, .slidOff)) { cancel(.pointerCancel, reason: .slidOff) }
        }
        refresh()
    }
    func end(_ view: DeckPartView, at p: CGPoint) {
        guard held === view else { return }
        guard canUse(view) else { cancel(.controlDisabled); return }
        held = nil
        defer {
            forceTouchSequence = false
            feedback.endKnobPush()
        }
        if let level = heldTier {
            heldTier = nil
            let same = tier(at: tierPoint(p, in: view)) == level
            turn(knob.labelUp(pointerId: gen, insideSameLabel: same))
            refresh()
            return
        }
        switch kind(view) {
        case .knob:
            let events = knob.pointerUp(pointerId: gen, insideTarget: point(p, in: view).length <= Self.params.knob.rimOuterRadiusPt)
            if let mode {
                turn(events, .drag(pointerGen: gen, mode: mode))
                send(.knobDrag(.init(partId: view.id, pointerGen: gen, mode: mode == .rim ? .rim : .capCentre, phase: .ended)))
                self.mode = nil
            } else { turn(events) }
        case .slider:
            let events = lever.pointerUp(pointerId: gen)
            if forceTouchSequence && hapticsEnabled() { feedback.handle(events) }
            shift(events)
        default:
            let events = keys.pointerUp(pointerId: gen, outsideDistance: outside(p, in: view), enabled: view.enabled)
            if events.contains(.activated(view.id)) { activated(view, pointerGen: gen) }
            else if key(view.id).activation == .onRelease {
                send(.cancel(.init(partId: view.id, pointerGen: gen, reason: .releasedOutside)))
            }
        }
        refresh()
    }

    func cancel(_ source: TECancelSource, reason: HardwareCancelReason? = nil) {
        deck.dismissKnobHint()
        let target = held
        forceTouchSequence = false
        feedback.endKnobPush()
        held = nil
        mode = nil
        heldTier = nil
        let cancelled = keys.cancel(source)
        if !suspended { feedback.handle(cancelled) }
        shift(lever.cancel(source))
        turn(knob.cancel(source), .cancel)
        if let target, target.part.kind != .key || key(target.id).activation == .onRelease {
            send(.cancel(.init(partId: target.id, pointerGen: gen,
                               reason: reason ?? HardwareCancelReason(rawValue: source.rawValue) ?? .pointerCancel)))
        }
        refresh()
    }
    func scroll(_ event: NSEvent) {
        deck.dismissKnobHint()
        guard let view = parts["knob"], canUse(view), kind(view) == .knob else { return }
        // The preview moves the keyboard responder to the knob. Keep its ring visible
        // for keyboard navigation, even when the preview starts with a wheel or trackpad.
        if focusMode != .keyboard { hideFocusRing() }
        if event.hasPreciseScrollingDeltas {
            let phase: TEScrollPhase = !event.momentumPhase.isEmpty ? .momentum :
                event.phase.contains(.began) ? .began : event.phase.contains(.ended) ? .ended :
                event.phase.contains(.cancelled) ? .cancelled : .changed
            turn(knob.scrollContinuous(dx: event.scrollingDeltaX, dy: event.scrollingDeltaY, phase: phase), .scroll(.trackpad))
        } else { turn(knob.scrollNotches(Int(event.deltaY.rounded(.awayFromZero))), .scroll(.wheel)) }
        refresh()
    }

    func activate(_ view: DeckPartView) -> Bool {
        guard canUse(view) else { return false }
        if kind(view) == .knob { return step(view, forward: true) }
        if view.part.kind == .slider { return false }
        let events = keys.keyActivate(key(view.id), isRepeat: false)
        feedback.handle(events)
        guard events.contains(.activated(view.id)) else { return false }
        activated(view, pointerGen: deck.nextPointer())
        refresh()
        return true
    }

    func step(_ view: DeckPartView, forward: Bool) -> Bool {
        guard canUse(view) else { return false }
        switch kind(view) {
        case .knob:
            let key: TEKnobKey = forward ? .up : .down
            turn(knob.keyDown(key, isRepeat: false).events)
            turn(knob.keyUp(key).events)
        case .slider: shift(lever.keyDown(forward ? .right : .left))
        default: return false
        }
        refresh()
        return true
    }

    func routeScroll(_ event: NSEvent) {
        guard !suspended, deck.lastFrame != nil, let page, page.pageZoom > 0 else { return }
        let point = deck.lcd.convert(event.locationInWindow, from: nil)
        let dx = event.scrollingDeltaX / page.pageZoom
        let dy = event.scrollingDeltaY / page.pageZoom
        let delta = abs(dx) > abs(dy) ? dx : dy
        let onLCD = deck.lcd.bounds.contains(point)
        let phase: HardwareTapeScrollPhase
        if !event.momentumPhase.isEmpty {
            guard onLCD else { return }
            phase = .momentum
        } else if !event.hasPreciseScrollingDeltas {
            guard onLCD else { return }
            phase = .wheel
        } else if event.phase.contains(.ended) || event.phase.contains(.cancelled) {
            guard tapeContact else { return }
            tapeContact = false
            phase = .ended
        } else {
            guard onLCD else { return }
            phase = tapeContact ? .changed : .began
            tapeContact = true
        }
        send(.tapeScroll(.init(phase: phase, x: Int(point.x / page.pageZoom), y: Int(point.y / page.pageZoom),
                              delta: Int((delta * 1000).rounded()))))
    }

    func route(_ event: NSEvent) -> Bool {
        // Consume key events during the fade so they cannot fall through to the LCD.
        if suspended || hasSheet { return true }
        guard let window = deck.window, deck.lastFrame != nil else { return false }
        #if DEBUG && !MODELPLAN_E2E_JOURNEY
        if event.type == .keyDown, event.charactersIgnoringModifiers?.lowercased() == "t",
           event.modifierFlags.intersection([.command, .option, .shift, .control]) == [.command, .option] {
            if !event.isARepeat {
                let panel = tuningPanel ?? ModelPlanTEFeelTuningPanel(input: self)
                tuningPanel = panel
                panel.show(for: window)
            }
            return true
        }
        #endif
        let responder = window.firstResponder as? NSView
        let inLCD = responder?.isDescendant(of: deck.lcd) == true
        let target = responder as? DeckPartView
        let down = event.type == .keyDown
        let flags = event.modifierFlags
        let command = flags.contains(.command)
        let modifiers: [(NSEvent.ModifierFlags, HardwareModifier)] = [(.command,.meta),(.shift,.shift),(.option,.alt),(.control,.control)]
        let pressedModifiers = modifiers.compactMap { flags.contains($0.0) ? $0.1 : nil }
        let names: [UInt16: String] = [53:"Escape", 36:"Enter", 76:"Enter", 49:" ", 48:"Tab",
                                      123:"ArrowLeft", 124:"ArrowRight", 125:"ArrowDown", 126:"ArrowUp", 115:"Home", 119:"End"]
        // Shift hides the question mark from charactersIgnoringModifiers.
        let typed = event.characters == "?" ? "?" : event.charactersIgnoringModifiers?.lowercased()
        guard let key = names[event.keyCode] ?? typed else { return false }
        if inputLock != nil && deck.lastFrame?.tour == nil {
            // WebKit handles trusted navigation and activation within the focused overlay. The page arbitrates
            // Escape and command keys even if a stale native responder still holds focus.
            if !command && key != "Escape" { return !inLCD }
            guard down else { return true }
            if TESurfaceRule.overlayShortcut(key, command: command, tour: false) {
                send(.key(.init(key: key, code: key, modifiers: pressedModifiers, isRepeat: event.isARepeat)))
                return true
            }
            return false
        }
        if !down, key == " ", knob.holdingSpace {
            turn(knob.keyUp(.space).events)
            refresh()
            return true
        }
        if down, deck.lastFrame?.tour != nil, TESurfaceRule.overlayShortcut(key, command: command, tour: true) {
            if key == "Escape", held != nil { cancel(.escape) }
            send(.key(.init(key: key, code: key, modifiers: pressedModifiers, isRepeat: event.isARepeat)))
            return true
        }
        if down, key == "Escape", held != nil { cancel(.escape); return true }
        if down, key == "Escape", flags.intersection([.command, .option, .control]).isEmpty, knob.settlingAfterDrag {
            turn(knob.keyDown(.escape, isRepeat: event.isARepeat).events)
            refresh()
            return true
        }
        if !command && inLCD && key != "Escape" && !(key == "Tab" && focused != "lcd-main") { return false }
        if flags.contains(.control) || flags.contains(.function) && key.count == 1 { return false }
        if down, flags.intersection([.command, .option]).isEmpty, key == "Tab" {
            let start = focusMode == .keyboard || knob.holdingSpace ? target?.id : nil
            focusMode = .keyboard
            advance(from: start, backwards: flags.contains(.shift))
            refresh()
            return true
        }
        if down, !command, !flags.contains(.option), key.hasPrefix("Arrow"), focusMode != .keyboard {
            focusMode = .keyboard
            refresh()
        }
        if !command, let target, canUse(target) {
            let dial: [String: TEKnobKey] = ["ArrowUp":.up,"ArrowDown":.down,"ArrowLeft":.left,"ArrowRight":.right,
                                            "Home":.home,"End":.end,"Escape":.escape," ":.space]
            if target.part.kind == .knob, kind(target) == .key, ["Home", "End"].contains(key) || key.hasPrefix("Arrow") {
                return true // The button has no steps, and the page must not turn the hidden dial.
            }
            if kind(target) == .knob, let button = dial[key] {
                let result = down ? knob.keyDown(button, isRepeat: event.isARepeat) : knob.keyUp(button)
                turn(result.events)
                refresh()
                if result.handled { return true }
            }
            if target.part.kind == .slider, down {
                let moves: [String: TELeverKey] = ["ArrowLeft":.left,"ArrowRight":.right,"Home":.home,"End":.end]
                if let move = moves[key] { shift(lever.keyDown(move)); refresh(); return true }
            }
            if kind(target) == .key, key == " " || key == "Enter" {
                if down, !event.isARepeat { _ = activate(target) }
                return true
            }
        }
        if key == "?" {
            // The keyboard help is the page's dialog; the page opens it from this key like from its own.
            guard down, !command, !flags.contains(.option) else { return false }
            send(.key(.init(key: "?", code: "Slash", modifiers: [.shift], isRepeat: event.isARepeat)))
            return true
        }
        guard down, TESurfaceRule.pageShortcut(key, command: command) else { return false }
        let code = Int(key) != nil ? "Digit" + key : key.count == 1 ? "Key" + key.uppercased() : key
        send(.key(.init(key: key, code: code, modifiers: pressedModifiers,
                        isRepeat: event.isARepeat)))
        return true
    }

    func attach(to window: NSWindow) {
        guard observers.isEmpty else { return }
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.willBeginSheetNotification,
            object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.cancel(.lostCapture)
                    self?.parts.values.forEach { $0.setAccessibilityEnabled(false) }
                }
            })
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.didEndSheetNotification,
            object: window, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, !self.hasSheet, !self.suspended else { return }
                    for view in self.parts.values { view.setAccessibilityEnabled(self.canUse(view)) }
                    if self.inputLock != nil { self.choose("lcd-main") }
                }
            })
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification,
            object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.cancel(.windowResignedKey) }
            })
        observers.append(NotificationCenter.default.addObserver(forName: NSApplication.willResignActiveNotification,
            object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.cancel(.windowResignedKey) }
            })
        // The displays changed, or the Deck moved to another one.
        for (name, object) in [(NSApplication.didChangeScreenParametersNotification, nil),
                               (NSWindow.didChangeScreenNotification, window)] as [(Notification.Name, NSWindow?)] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.endRestingPreview() }
            })
        }
        sleepObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification,
            object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.cancel(.systemSleep)
                    self?.endRestingPreview()
                }
            }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification,
            object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.deck.controls.suppressAlertAfterWake() }
            }
    }
}
