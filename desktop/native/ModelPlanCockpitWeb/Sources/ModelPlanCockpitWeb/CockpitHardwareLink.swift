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
/// - a frame is shown only if it is of the current page and view, is the newest, and was drawn after the page had taken
///   every input sent so far (its `through`), so an answer still on its way cannot move the shell back;
/// - a focus directive outlives the frame that carried it and is handed over once, unless the user moved focus since;
/// - the end of a gesture is never lost: if it cannot be delivered, the page gets a cancel before any later input. The
///   focused part is state, so its last value is delivered late rather than never.
@MainActor final class CockpitHardwareLink {
  private let bridge: CockpitBridgeState
  private unowned let delivery: CockpitPageDelivery
  private weak var shell: (any HardwareShell)?
  private var view: CockpitBridgeState.HardwareView?
  /// Inputs whose call to the page has not completed, by host sequence.
  private var calling: [UInt64: HardwareInputEvent] = [:]
  /// Inputs that no frame has answered and that the page has not refused.
  private var unanswered: Set<UInt64> = []
  /// What the page must still hear before the next input: cancels, and at most one focus change.
  private var owed: [HardwareInputEvent] = []
  /// The newest frame, waiting for its turn, and the last one shown. Neither carries its focus.
  private var held: HardwareFrame?, shown: HardwareFrame?
  private var focus: HardwareFocus?
  /// Page sequences of the newest frame and the newest focus directive; host sequence of the last focus change sent.
  private var frameSequence: UInt64 = 0, focusSequence: UInt64 = 0, focusMoved: UInt64 = 0
  private var pointerGen = 0, sentPointerGen = 0

  init(bridge: CockpitBridgeState, delivery: CockpitPageDelivery) {
    self.bridge = bridge
    self.delivery = delivery
  }

  /// The shell that shows this page's frames. It stamps its inputs with the context and revision of the frame it shows.
  /// A frame may repeat the last one: after an input that did not count, it puts the shell back.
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
    sync()
    flush()
    if owed.isEmpty, view == .init(context: input.context, viewRevision: input.viewRevision), submit(input.event) { return }
    CockpitFailureLog.record("hardware-input skipped ready=\(bridge.ready) blocked=\(bridge.blocked) outstanding=\(delivery.outstanding)")
    lost(input.event)
    settle()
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
      if message.through >= focusMoved { focus = directive }
    }
    if message.sequence > frameSequence {
      frameSequence = message.sequence
      held = message.frame.with(focus: nil)
    }
    show()
    flush()
    return true
  }

  /// The delivery dropped its queue (hide, clear). The call in flight may still reach the page; its frame then says so.
  func queueDropped() {
    sync()
    guard !calling.isEmpty || !unanswered.isEmpty else { return }
    forgetCalls()
    settle()
  }

  /// A clear starts a new view: whatever was on its way belongs to the old one. The page's clear ended its gestures.
  private func sync() {
    let now = bridge.hardwareView
    guard now != view else { return }
    view = now
    forgetCalls()
    owed.removeAll { !$0.isFocusChange }
    held = nil
    shown = nil
    focus = nil
  }

  private func forgetCalls() {
    let dropped = calling.sorted { $0.key < $1.key }
    calling = [:]
    unanswered = []
    for (_, event) in dropped { lost(event) }
  }

  /// False: the page is not ready for input, or the queue is full. Nothing was sent.
  private func submit(_ event: HardwareInputEvent) -> Bool {
    guard let view, let (raw, sequence) = try? bridge.hardwareInput(
      .init(context: view.context, viewRevision: view.viewRevision, event: event)) else { return false }
    calling[sequence] = event
    unanswered.insert(sequence)
    let before = (focusMoved, sentPointerGen)
    if event.isFocusChange { focus = nil; focusMoved = sequence }
    sentPointerGen = max(sentPointerGen, event.pointerGen ?? 0)
    var admitted = true
    delivery.send(raw,
      onAccepted: { [weak self] in self?.called(sequence) },
      onRejected: { [weak self] in self?.called(sequence, refused: true); return true },
      onFailed: { [weak self] in self?.called(sequence, refused: true, unknown: true) },
      dropped: { admitted = false })
    guard !admitted else { return true }
    calling[sequence] = nil
    unanswered.remove(sequence)
    (focusMoved, sentPointerGen) = before
    return false
  }

  /// The page's call returned. An accepted input is answered by its frame; a refused one has none. `unknown`: the call
  /// threw, so nobody knows how far it got.
  private func called(_ sequence: UInt64, refused: Bool = false, unknown: Bool = false) {
    let event = calling.removeValue(forKey: sequence)
    if unknown, let event { lost(event) }
    if refused, unanswered.remove(sequence) != nil { settle() }
    flush()
  }

  private func lost(_ event: HardwareInputEvent) {
    switch event {
    case .focusChanged:
      focus = nil
      owed.removeAll(where: \.isFocusChange)
      owed.append(event)
    case .cancel(let cancel): owe(cancel)
    case .knobDrag(let drag) where drag.phase == .ended || drag.phase == .cancelled:
      owe(.init(partId: drag.partId, pointerGen: drag.pointerGen, reason: .superseded))
    // A hold has no number of its own. The newest one sent closes it without refusing a press that is still held.
    case .knobHold(let hold) where hold.phase == .ended:
      owe(.init(partId: hold.partId, pointerGen: sentPointerGen, reason: .superseded))
    default: break
    }
  }
  /// The first one per part counts: nothing later of that part can have reached the page.
  private func owe(_ cancel: HardwareCancel) {
    let known = owed.contains { if case .cancel(let other) = $0 { return other.partId == cancel.partId } else { return false } }
    if !known { owed.append(.cancel(cancel)) }
  }
  private func flush() {
    while let event = owed.first {
      owed.removeFirst()
      guard submit(event) else { owed.insert(event, at: 0); return }
    }
  }

  /// Shows the newest frame again if there is no newer one: the shell may have moved ahead for an input that did not count.
  private func settle() {
    if held == nil { held = shown }
    show()
  }
  private func show() {
    guard unanswered.isEmpty, let shell, let frame = held ?? (focus == nil ? nil : shown) else { return }
    let directive = focus
    held = nil
    shown = frame
    focus = nil
    shell.apply(frame.with(focus: directive))
  }
}

private extension HardwareInputEvent {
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
    .init(context: context, viewRevision: viewRevision, lamps: lamps, disabled: disabled, currentTier: currentTier,
          previewTier: previewTier, sliderPosition: sliderPosition, a11ySummary: a11ySummary, focus: focus)
  }
}
