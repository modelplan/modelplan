// SPDX-License-Identifier: MIT
import ModelPlanShellInterface

/// P2-22: which te-hardware v1 inputs the page gets for one batch of `TEKnobMachine` events.
///
/// Invariant (TEKnobInputsTests): the page hears a tier, or the end of a preview, only when the user turned or left the
/// knob. A tier that comes back with a comparison, a cancel or a frame the machine follows is the machine's own
/// book-keeping: the page knows it already, and after a change of subject it would bring the old preview back.
///
/// The caller passes each batch whole, adds `knobDrag began`, `ended` and `cancelled` or `cancel` itself, and stamps the
/// result with the view of the frame on show.
public enum TEKnobInputs {
  /// What made the machine report the batch.
  public enum Cause: Equatable, Sendable {
    case drag(pointerGen: Int, mode: TEKnobDragMode)
    case scroll(HardwareScrollSource)
    /// A short press, a label, a key, or the machine's own clock (`poll`).
    case step
    case cancel
    /// `setReal`, `setEnabled`, `resetSubject`: the knob follows the page.
    case frame
  }

  public static func events(for batch: [TEKnobEvent], cause: Cause, partId: String = "knob") -> [HardwareInputEvent] {
    let echoes = cause == .cancel || cause == .frame || batch.contains(.compareStarted) || batch.contains(.compareEnded)
    return batch.compactMap { event in
      switch event {
      case .shown(let level): return echoes ? nil : turn(level, cause, partId)
      case .previewEnded: return echoes ? nil : .knobPreviewExit(.init(partId: partId))
      // A hold always ends, also when a frame or a cancel ended it.
      case .compareStarted: return .knobHold(.init(partId: partId, phase: .started))
      case .compareEnded: return .knobHold(.init(partId: partId, phase: .ended))
      case .endStop(let direction): return .knobEndStop(.init(partId: partId, direction: direction > 0 ? .increase : .decrease))
      case .haptic, .ignored: return nil
      }
    }
  }

  private static func turn(_ level: TEEffortLevel, _ cause: Cause, _ partId: String) -> HardwareInputEvent {
    let tier = level.hardwareTier
    let index: Int? = if case .unmarked(let position, _, _) = level { position } else { nil }
    switch cause {
    case .drag(let pointerGen, let mode):
      return .knobDrag(.init(partId: partId, pointerGen: pointerGen, mode: mode == .rim ? .rim : .capCentre,
                             phase: .changed, ladderIndex: index, tier: tier))
    case .scroll(let source): return .knobScroll(.init(partId: partId, source: source, ladderIndex: index, tier: tier))
    case .step, .cancel, .frame: return .knobStep(.init(partId: partId, ladderIndex: index, tier: tier))
    }
  }
}

extension TEEffortLevel {
  public var hardwareTier: HardwareTier {
    switch self {
    case .low: return .l
    case .medium: return .m
    case .high: return .h
    case .xhigh: return .xh
    case .max: return .max
    case .unmarked: return .unmarked
    }
  }
}
