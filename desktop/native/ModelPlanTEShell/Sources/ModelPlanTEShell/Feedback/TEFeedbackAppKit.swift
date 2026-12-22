// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// NSHapticFeedbackManager behind the haptic protocol (the only place AppKit is touched by the feedback layer).
public final class TEAppKitHaptics: TEHapticPerforming {
  private let performer: NSHapticFeedbackPerformer
  public init(performer: NSHapticFeedbackPerformer = NSHapticFeedbackManager.defaultPerformer) { self.performer = performer }

  public func perform(_ kind: TEHapticKind) {
    let pattern: NSHapticFeedbackManager.FeedbackPattern
    switch kind {
    case .detent: pattern = .levelChange
    case .endStop: pattern = .generic
    case .leverSeat: pattern = .alignment
    }
    performer.perform(pattern, performanceTime: .now)
  }
}

/// Plays samples bundled as te-press-1 … te-press-N and te-release (wav, aiff or caf). With none bundled it reports no
/// latency for every cue, so the feedback center stays silent.
public final class TEBundledSoundPlayer: TESoundPlaying {
  private var sounds: [String: NSSound] = [:]
#if DEBUG
  var debugPreviewsSystemSounds = false {
    didSet {
      if debugPreviewsSystemSounds && !oldValue {
        previewPress = NSSound(named: .init("Tink"))
        previewRelease = NSSound(named: .init("Pop"))
      }
    }
  }
  private var previewPress: NSSound?
  private var previewRelease: NSSound?
#endif

  public init(bundle: Bundle = .main, pressSamples: Int = TEFeedbackParameters().pressSamples) {
    for name in (1...max(1, pressSamples)).map({ "te-press-\($0)" }) + ["te-release"] {
      for ext in ["wav", "aiff", "caf"] {
        if let url = bundle.url(forResource: name, withExtension: ext), let s = NSSound(contentsOf: url, byReference: false) {
          sounds[name] = s
          break
        }
      }
    }
  }

  private func key(_ cue: TESoundCue) -> String {
    switch cue {
    case .press(let i): return "te-press-\(i + 1)"
    case .release: return "te-release"
    }
  }

  private func sound(for cue: TESoundCue) -> NSSound? {
    let bundled = sounds[key(cue)]
#if DEBUG
    if bundled == nil && debugPreviewsSystemSounds {
      switch cue {
      case .press: return previewPress
      case .release: return previewRelease
      }
    }
#endif
    return bundled
  }

  /// Samples are preloaded, so a present sample starts at once.
  public func startLatencyMs(for cue: TESoundCue) -> Double? { sound(for: cue) == nil ? nil : 0 }

  public func play(_ cue: TESoundCue) {
    guard let s = sound(for: cue) else { return }
    s.stop()
    s.play()
  }
}
#endif
