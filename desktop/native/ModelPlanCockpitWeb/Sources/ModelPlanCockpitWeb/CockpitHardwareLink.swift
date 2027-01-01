// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface

/// P2-22: te-hardware v1 between the native shell and one page, over the page's own delivery queue. It owns order,
/// identity, acknowledgement and coalescing; what an input means stays in the page (D791), what a frame looks like in the
/// shell.
///
/// Invariants (CockpitHardwareLinkTests; the page's end is bridge.ts, hardware-bridge.test.mjs):
/// - an input reaches the page at most once, in the order it was made, and only for the view whose frame the shell showed.
///   It is never sent again: one that cannot be delivered did not happen;
/// - a frame, new or kept, is shown only if it is of the page and view the bridge has at that moment (`show` is the only
///   place that shows one, and `sync` the only rule), is the newest, and was drawn after the page had taken every input
///   sent so far (its `through`), so an answer still on its way cannot move the shell back;
/// - an input made on another page's frame does nothing here, now or later: that page's numbers and focus are not ours;
/// - a focus directive outlives the frame that carried it and is handed over once, unless the user moved focus since.
///   The shell's `focusChanged` for a directive only confirms it, so it never retires a newer one;
/// - the end of a gesture is never lost: if it cannot be delivered, the page gets a cancel before any later input, as
///   soon as the queue has room. The tape has no pointer number to cancel, so it gets its end late, and so does a knob
///   preview, whose clock runs in the shell only (#4295). The focused part and launch display are state, so their last
///   value is delivered late rather than never.
@MainActor final class CockpitHardwareLink {
  private let bridge: CockpitBridgeState
  private unowned let delivery: CockpitPageDelivery
  private weak var shell: (any HardwareShell)?
  private var view: CockpitBridgeState.HardwareView?
  /// `confirms`: the `focusChanged` that answers a directive of the page, not a move by the user.
  /// `made`: its place in the order in which the shell made its inputs.
  private struct Input {
    let event: HardwareInputEvent
    var confirms = false
    var made = 0
    var accepted = false
  }
  private var made = 0
  /// Calls still in flight and accepted terminations whose frame has not arrived, by host sequence.
  private var calling: [UInt64: Input] = [:]
  /// Inputs that no frame has answered and that the page has not refused.
  private var unanswered: Set<UInt64> = []
  #if MODELPLAN_TEST_ONLY_SPI
    /// A lit key can still belong to the frame before the click, even after WebKit returned from receive().
    var verificationAwaitingFrame: Bool { !unanswered.isEmpty }
  #endif
  /// What the page must still hear before the next input: terminations, and at most one focus change and one display.
  private var owed: [Input] = []
  /// The newest frame, waiting for its turn, and the last one shown. Neither carries its focus.
  private var held: HardwareFrame?, shown: HardwareFrame?
  private var focus: HardwareFocus?
  /// The directive the shell was given and has not confirmed.
  private var unconfirmed: HardwareFocus?
  /// Page sequences of the newest frame and the newest focus directive; host sequence of the user's last focus move sent.
  private var frameSequence: UInt64 = 0, focusSequence: UInt64 = 0, focusMoved: UInt64 = 0
  private var pointerGen = 0, sentPointerGen = 0
  private var resumeInput: (() -> Void)?

  func pauseInput() { resumeInput = nil }

  /// A kept page can still be comparing after a close invalidated delivery. Send the owed terminations even
  /// when the user has made no new input, and leave the shell suspended until the page has taken them.
  func resumeAfterTerminations(_ resume: @escaping () -> Void) {
    resumeInput = resume
    deliveryAdvanced()
  }

  func deliveryAdvanced() {
    guard resumeInput != nil || owed.contains(where: { $0.event.terminatesGesture || $0.event.isLaunchDisplay }) else { return }
    sync()
    flush()
    guard !owed.contains(where: { $0.event.terminatesGesture }),
          !calling.values.contains(where: { $0.event.terminatesGesture }) else { return }
    let resume = resumeInput
    resumeInput = nil
    resume?()
  }

  init(bridge: CockpitBridgeState, delivery: CockpitPageDelivery) {
    self.bridge = bridge
    self.delivery = delivery
  }

  /// The shell that shows this page's frames. It stamps its inputs with the context and revision of the frame it shows.
  /// A frame may repeat the last one: after an input that did not count, it puts the shell back.
  /// A frame may also ask for focus without answering an input, and for the part that has it already. The shell moves
  /// focus inside `apply`, before the next key, and answers every such frame with `focusChanged`; without one the page
  /// asks again in its next view.
  ///
  /// Connect again whenever a shell that was blanked comes back on screen: the page never repeats a frame that did not
  /// change, so the link shows the last one. A frame from before a clear is never shown again.
  func connect(_ shell: any HardwareShell) {
    self.shell = shell
    shell.onInput = { [weak self] input in self?.send(input) }
    settle()
  }

  /// A number for a new pointer sequence, one series for all parts and the life of the page (the page refuses one it has
  /// seen). Return, Space and VoiceOver activations take one too.
  func nextPointerGen() -> Int {
    pointerGen += 1
    return pointerGen
  }

  func send(_ input: HardwareInput) {
    guard bridge.isOfThisPage(input) else {
      CockpitFailureLog.record("hardware-input of another page")
      settle()
      return
    }
    sync()
    flush()
    made += 1
    let made = Input(event: input.event, confirms: confirms(input.event), made: made)
    let isCurrent = view == .init(context: input.context, viewRevision: input.viewRevision)
    if owed.isEmpty, isCurrent, submit(made) { return }
    CockpitFailureLog.record("hardware-input skipped ready=\(bridge.ready) blocked=\(bridge.blocked) outstanding=\(delivery.outstanding)")
    // The page's clear ended the gestures of an earlier view; which part has the focus is still true.
    if isCurrent || made.event.isFocusChange { lost(made) }
    settle()
  }

  func menuClose() {
    guard let frame = shown else { return }
    send(.init(context: frame.context, viewRevision: frame.viewRevision,
               event: .key(.init(key: "w", code: "KeyW", modifiers: [.meta], isRepeat: false))))
  }

  /// Whether this is the shell's answer to the directive it was given. After `focusExit` the shell chooses the part.
  private func confirms(_ event: HardwareInputEvent) -> Bool {
    guard case .focusChanged(let move) = event, let directive = unconfirmed else { return false }
    unconfirmed = nil
    if case .focusRequest(let request) = directive { return request.partId == move.partId }
    return true
  }

  /// Takes a message of the page if it is a hardware frame (true even when the frame is refused); any other message is
  /// for `CockpitBridgeState.accept`.
  func receive(_ raw: String, source: CockpitMessageSource) -> Bool {
    // Inside a JSON string the quotes would be escaped, so this is the message's own type.
    guard raw.contains(#""type":"hardwareFrame""#) else { return false }
    sync()
    guard let message = try? bridge.acceptHardwareFrame(raw, source: source) else {
      CockpitFailureLog.record("hardware-frame refused")
      return true
    }
    calling = calling.filter { $0.key > message.through }
    unanswered = unanswered.filter { $0 > message.through }
    if let directive = message.frame.focus, message.sequence > focusSequence {
      focusSequence = message.sequence
      let movedSince = message.through < focusMoved || owed.contains { $0.event.isFocusChange && !$0.confirms }
      if !movedSince { focus = directive }
    }
    if message.sequence > frameSequence {
      frameSequence = message.sequence
      held = message.frame.with(focus: nil)
    }
    show()
    flush()
    deliveryAdvanced()
    return true
  }

  /// The delivery dropped its queue (hide, clear). The call in flight may still reach the page; its frame then says so.
  func queueDropped() {
    sync()
    guard !calling.isEmpty || !unanswered.isEmpty else { return }
    forgetCalls()
    settle()
  }

  /// A clear starts a new view, and the end of the page ends it: whatever was on its way or kept belongs to the old one
  /// and is dropped. The page's clear ended its gestures.
  private func sync() {
    let now = bridge.hardwareView
    guard now != view else { return }
    view = now
    forgetCalls()
    owed.removeAll { !$0.event.isFocusChange }
    held = nil
    shown = nil
    focus = nil
  }

  private func forgetCalls() {
    let dropped = calling.sorted { $0.key < $1.key }
    let lastTurn = dropped.last { $0.value.event.turnsKnob }?.key
    calling = [:]
    unanswered = []
    for (sequence, input) in dropped {
      // An accepted exit has already taken effect. A later turn can still finish across
      // invalidation, so replaying that exit could close the new preview. An undelivered
      // exit still counts: a turn queued behind it was discarded too.
      if input.event.endsPreview, input.accepted, let lastTurn, sequence < lastTurn { continue }
      lost(input)
    }
  }

  /// False: the page is not ready for input, or the queue is full. Nothing was sent.
  private func submit(_ input: Input) -> Bool {
    let event = input.event
    guard let view, let (raw, sequence) = try? bridge.hardwareInput(
      .init(context: view.context, viewRevision: view.viewRevision, event: event)) else { return false }
    calling[sequence] = input
    unanswered.insert(sequence)
    let before = (focusMoved, sentPointerGen)
    if event.isFocusChange, !input.confirms { focusMoved = sequence }
    sentPointerGen = max(sentPointerGen, event.pointerGen ?? 0)
    var admitted = true
    delivery.send(raw,
      onAccepted: { [weak self] in self?.called(sequence) },
      onRejected: { [weak self] in self?.called(sequence, refused: true); return true },
      onFailed: { [weak self] in self?.called(sequence, refused: true, unknown: true) },
      dropped: { admitted = false })
    guard !admitted else {
      if event.isFocusChange, !input.confirms { focus = nil }
      return true
    }
    calling[sequence] = nil
    unanswered.remove(sequence)
    (focusMoved, sentPointerGen) = before
    return false
  }

  /// The page's call returned. An accepted input is answered by its frame; a refused one has none. `unknown`: the call
  /// threw, so nobody knows how far it got.
  private func called(_ sequence: UInt64, refused: Bool = false, unknown: Bool = false) {
    // An accepted termination must also be reflected in the page's frame before input resumes.
    if !refused, calling[sequence]?.event.terminatesGesture == true {
      calling[sequence]?.accepted = true
      return
    }
    let input = calling.removeValue(forKey: sequence)
    // Calls complete in order, so a tape gesture still in `calling` began after this end. A second end would stop that
    // gesture; its own end releases the tape for both.
    // The same holds for a preview: a turn made after its end began a new one.
    if unknown, let input, !(input.event.endsTape && calling.values.contains { $0.event.beginsTape }),
       !(input.event.endsPreview && calling.values.contains { $0.event.turnsKnob }) { lost(input) }
    if refused, unanswered.remove(sequence) != nil { settle() }
    flush()
  }

  private func lost(_ input: Input) {
    switch input.event {
    case .focusChanged:
      if !input.confirms { focus = nil }
      owed.removeAll { $0.event.isFocusChange }
      owed.append(input)
    case .launchDisplay:
      // The newest value wins, on its way to the page or still owed. An older one on its way does not replace this one.
      guard !(calling.values + owed).contains(where: { $0.event.isLaunchDisplay && $0.made > input.made }) else { return }
      owed.removeAll { $0.event.isLaunchDisplay }
      owed.append(input)
    case .cancel(let cancel): owe(cancel)
    case .knobDrag(let drag) where drag.phase == .ended || drag.phase == .cancelled:
      owe(.init(partId: drag.partId, pointerGen: drag.pointerGen, reason: .superseded))
    // A hold has no number of its own. The newest one sent closes it without refusing a press that is still held.
    case .knobHold(let hold) where hold.phase == .ended:
      owe(.init(partId: hold.partId, pointerGen: sentPointerGen, reason: .superseded))
    case .tapeScroll(let scroll) where scroll.phase == .ended:
      if !owed.contains(where: { $0.event.endsTape }) { owed.append(input) }
    case .knobPreviewExit:
      if !owed.contains(where: { $0.event.endsPreview }) { owed.append(input) }
    default: break
    }
  }
  /// The first one per part counts: nothing later of that part can have reached the page.
  private func owe(_ cancel: HardwareCancel) {
    let known = owed.contains { if case .cancel(let other) = $0.event { return other.partId == cancel.partId } else { return false } }
    if !known { owed.append(.init(event: .cancel(cancel))) }
  }
  private func flush() {
    while let input = owed.first {
      owed.removeFirst()
      guard submit(input) else { owed.insert(input, at: 0); return }
    }
  }

  /// Shows the newest frame again if there is no newer one: the shell may have moved ahead for an input that did not count.
  private func settle() {
    if held == nil { held = shown }
    show()
  }
  /// The only call of `apply`: a connected or returning shell, a settled input and a new frame all pass the same rule.
  private func show() {
    sync()
    guard unanswered.isEmpty, let shell, let frame = held ?? (focus == nil ? nil : shown) else { return }
    let directive = focus
    held = nil
    shown = frame
    focus = nil
    if let directive { unconfirmed = directive }
    shell.apply(frame.with(focus: directive))
  }
}

private extension HardwareInputEvent {
  var terminatesGesture: Bool {
    switch self {
    case .cancel: return true
    case .knobDrag(let drag): return drag.phase == .ended || drag.phase == .cancelled
    case .knobHold(let hold): return hold.phase == .ended
    default: return endsTape || endsPreview
    }
  }
  var beginsTape: Bool { if case .tapeScroll(let scroll) = self { return scroll.phase == .began } else { return false } }
  var endsTape: Bool { if case .tapeScroll(let scroll) = self { return scroll.phase == .ended } else { return false } }
  var isLaunchDisplay: Bool { if case .launchDisplay = self { return true } else { return false } }
  var endsPreview: Bool { if case .knobPreviewExit = self { return true } else { return false } }
  var turnsKnob: Bool {
    switch self {
    case .knobStep, .knobScroll: return true
    case .knobDrag(let drag): return drag.phase == .began || drag.phase == .changed
    default: return false
    }
  }
  var isFocusChange: Bool { if case .focusChanged = self { return true } else { return false } }
  var pointerGen: Int? {
    switch self {
    case .commit(let event): return event.pointerGen
    case .cancel(let event): return event.pointerGen
    case .knobDrag(let event): return event.pointerGen
    default: return nil
    }
  }
}
private extension HardwareFrame {
  func with(focus: HardwareFocus?) -> HardwareFrame {
    .init(context: context, viewRevision: viewRevision, lamps: lamps, disabled: disabled, legends: legends,
          knobLadder: knobLadder, currentTier: currentTier, previewTier: previewTier, recommendedTier: recommendedTier,
          fallbackTier: fallbackTier, knobFace: knobFace,
          sliderPosition: sliderPosition, sliderPreview: sliderPreview, a11ySummary: a11ySummary, focus: focus, inputLock: inputLock, tour: tour)
  }
}
