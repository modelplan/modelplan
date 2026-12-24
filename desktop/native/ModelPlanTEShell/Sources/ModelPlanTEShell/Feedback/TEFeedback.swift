// SPDX-License-Identifier: MIT
import Foundation

/// The three places that vibrate (merged spec 二·7): the knob passing a detent, the knob hitting an end stop, the time lever seating.
public enum TEHapticKind: Sendable, Equatable {
  case detent, endStop, leverSeat
}

/// Performs one haptic. The AppKit adapter is TEAppKitHaptics; tests use a fake.
public protocol TEHapticPerforming: AnyObject {
  func perform(_ kind: TEHapticKind)
}

/// A sound cue: one of the rotating press samples (index 0 ..< pressSamples) or the release sound.
public enum TESoundCue: Sendable, Equatable {
  case press(Int)
  case release
}

/// Plays a cue. A player with no sample for a cue reports nil and nothing sounds (the shipped state until samples are bundled).
public protocol TESoundPlaying: AnyObject {
  /// Estimated milliseconds until this cue would start; nil when no sample is bundled for it.
  func startLatencyMs(for cue: TESoundCue) -> Double?
  func play(_ cue: TESoundCue)
}

/// Feedback numbers, read from the shared parameter table (P2-11, feedback section); never written here.
public struct TEFeedbackParameters: Equatable, Sendable {
  public var hapticsEnabled: Bool
  public var hapticCoalesceMs: Double
  public var soundEnabled: Bool
  public var pressSamples: Int
  public var releaseConflictMs: Double
  public var startBudgetMs: Double

  public init(
    hapticsEnabled: Bool = TEDesignParams.Feedback.Haptic.enabledDefault,
    hapticCoalesceMs: Double = TEDesignParams.Feedback.Haptic.coalesceMs,
    soundEnabled: Bool = TEDesignParams.Feedback.Sound.enabledDefault,
    pressSamples: Int = Int(TEDesignParams.Feedback.Sound.pressSamples),
    releaseConflictMs: Double = TEDesignParams.Feedback.Sound.releaseConflictMs,
    startBudgetMs: Double = TEDesignParams.Feedback.Sound.startBudgetMs
  ) {
    self.hapticsEnabled = hapticsEnabled
    self.hapticCoalesceMs = hapticCoalesceMs
    self.soundEnabled = soundEnabled
    self.pressSamples = pressSamples
    self.releaseConflictMs = releaseConflictMs
    self.startBudgetMs = startBudgetMs
  }
}

/// Turns the outputs of the control machines into haptics and sound (merged spec 二·7 and 二·8). Pure logic: the host
/// forwards each machine's events to `handle`; the performer and player are injected, the clock is the machines' clock.
///
/// Haptics: a detent and an end stop within the coalescing window give one haptic in all; an end stop is not repeated
/// while the push continues (it re-arms on the next detent, a shown level, a preview end or `endKnobPush`); the lever
/// vibrates only on its final seat. Sound is off by default; a press cue rotates through the samples without random pitch,
/// a release cue that comes within the conflict window of a press cue is dropped, and a cue that cannot start within the
/// start budget is skipped.
public final class TEFeedbackCenter {
  public var params: TEFeedbackParameters
#if DEBUG
  public var debugPreviewsSound = false {
    didSet {
      #if canImport(AppKit)
      (player as? TEBundledSoundPlayer)?.debugPreviewsSystemSounds = debugPreviewsSound
      #endif
    }
  }
#endif
  private let haptics: TEHapticPerforming
  private let player: TESoundPlaying
  private let clock: TEControlClock

  private var lastHapticAt = -Double.infinity
  private var endStopLatched = false
  private var nextPressSample = 0
  private var lastPressSoundAt = -Double.infinity

  public init(haptics: TEHapticPerforming, sound: TESoundPlaying, clock: TEControlClock, params: TEFeedbackParameters = TEFeedbackParameters()) {
    self.haptics = haptics
    self.player = sound
    self.clock = clock
    self.params = params
  }

  public var hapticsEnabled: Bool {
    get { params.hapticsEnabled }
    set { params.hapticsEnabled = newValue }
  }
  public var soundEnabled: Bool {
    get {
#if DEBUG
      if debugPreviewsSound { return true }
#endif
      return params.soundEnabled
    }
    set { params.soundEnabled = newValue }
  }

  /// The knob's push ended (pointer up, key up, scroll ended): the next end stop may vibrate again.
  public func endKnobPush() { endStopLatched = false }

  public func handle(_ events: [TEKnobEvent]) { events.forEach(handle) }
  public func handle(_ events: [TELeverEvent]) { events.forEach(handle) }
  public func handle(_ events: [TEPressEvent]) { events.forEach(handle) }

  public func handle(_ event: TEKnobEvent) {
    switch event {
    case .haptic(.detent):
      endStopLatched = false
      perform(.detent)
    case .haptic(.endStop):
      guard !endStopLatched else { return }
      if perform(.endStop) { endStopLatched = true }
    case .shown, .previewEnded:
      endStopLatched = false
    default:
      break
    }
  }

  public func handle(_ event: TELeverEvent) {
    if case .haptic = event { perform(.leverSeat) }
  }

  public func handle(_ event: TEPressEvent) {
    switch event {
    case .pressed:
      guard soundEnabled, params.pressSamples > 0 else { return }
      let cue = TESoundCue.press(nextPressSample % params.pressSamples)
      if start(cue) {
        nextPressSample = (nextPressSample + 1) % params.pressSamples
        lastPressSoundAt = clock.nowMs
      }
    case .cancelled:
      releaseCue()
    case .activated, .commitDropped, .superseded, .ignored:
      // the rebound follows the real pointer-up (pressReleased), not the activation: a press-down key activates at once
      break
    }
  }

  /// The pointer came up on a held press (wire `TEPressMachine.onRelease` to this): the rebound cue, dropped when it
  /// falls within the conflict window of the press cue.
  public func pressReleased(_ controlId: String) { releaseCue() }

  private func releaseCue() {
    guard soundEnabled, clock.nowMs - lastPressSoundAt >= params.releaseConflictMs else { return }
    _ = start(.release)
  }

  @discardableResult
  private func perform(_ kind: TEHapticKind) -> Bool {
    guard params.hapticsEnabled, clock.nowMs - lastHapticAt >= params.hapticCoalesceMs else { return false }
    lastHapticAt = clock.nowMs
    haptics.perform(kind)
    return true
  }

  private func start(_ cue: TESoundCue) -> Bool {
    guard let latency = player.startLatencyMs(for: cue), latency <= params.startBudgetMs else { return false }
    player.play(cue)
    return true
  }
}
